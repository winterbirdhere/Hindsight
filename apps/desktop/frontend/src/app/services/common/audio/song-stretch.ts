export type StereoSamples = [Float32Array, Float32Array];

/** A decoded song. Positions are sample frames, and anything outside the song is silence. */
export interface ClipSong {
  readonly sampleRate: number;
  read(from: number, count: number): Promise<StereoSamples>;
}

/** Overlapping squared Hann windows, a quarter apart, add up to this. */
const OVERLAP_SUM = 1.5;
/** A sound counts as a beat when it stands out from its surroundings over this many frames or frequency steps. */
const MEDIAN_SIZE = 31;
const MEDIAN_REACH = MEDIAN_SIZE >> 1;
/**
 * A deep drum fills only the lowest few steps (up to about 350 Hz), so the median across frequencies misses it. There,
 * whatever is louder than the held notes counts as the drum.
 */
const DEEP_BINS = 8;
const DEEP_DRUM_WEIGHT = 1.5;
/** How far a beat must rise above the 10 ms before it, in natural-log energy (about 3.5 dB). */
const BEAT_RISE = 0.8;
const BEAT_SPACING_MS = 10;
/** In a faster song beats meet sooner. Of those closer than this many milliseconds afterwards, the clearest counts. */
const FAST_BEAT_SPACING_MS = 6;
const PIN_REACH_MS = 5;
const QUIET_ENERGY = 5e-6;
/** Anything weaker than this share of the song around it is leftover, not a beat. */
const LEFTOVER_SHARE = 0.01;
/** The same two limits for the bright part of the sound, where hi-hats and drumsticks stand out. */
const QUIET_BRIGHTNESS = 1e-6;
const BRIGHT_LEFTOVER_SHARE = 0.03;
const PIN_BEFORE_MS = 5;
const PIN_AFTER_MS = 2;
/** A beat plays at normal speed from just before its start for at most this long, then the gap takes up the slack. */
const BEAT_LEAD_SECONDS = 0.004;
const BEAT_KEEP_SECONDS = 0.1;
const BEAT_SETTLE_SECONDS = 0.4;
/** Between beats a slowed song uses its short pieces more than once. Each is taken from up to this far away. */
const SCATTER_SECONDS = 0.002;
/** From this speed up, listeners heard no ring and no gain from scattering. */
const SCATTER_BELOW_RATE = 0.75;

/** A sliding piece of stereo sound, addressed by absolute position. */
class Tape {
  sides: StereoSamples = [new Float32Array(0), new Float32Array(0)];
  /** The absolute position of `sides[…][0]`. */
  first: number;
  end: number;

  constructor(start: number) {
    this.first = start;
    this.end = start;
  }

  /** Adds silence up to `end`. */
  extend(end: number): void {
    if (end <= this.end) return;
    const needed = end - this.first;
    if (needed > this.sides[0].length)
      this.sides = this.sides.map((side) => {
        const larger = new Float32Array(needed * 2);
        larger.set(side.subarray(0, this.end - this.first));
        return larger;
      }) as StereoSamples;
    this.end = end;
  }

  /** Forgets everything before `position`, once that is worth a copy. */
  discard(position: number): void {
    const drop = Math.min(position, this.end) - this.first;
    if (drop < this.sides[0].length / 2) return;
    const used = this.end - this.first;
    for (const side of this.sides) {
      side.copyWithin(0, drop, used);
      side.fill(0, used - drop, used);
    }
    this.first += drop;
  }
}

function hann(size: number): Float64Array {
  return Float64Array.from({ length: size }, (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / size));
}

type Fourier = (re: Float64Array, im: Float64Array, inverse?: boolean) => void;

function createFourier(size: number): Fourier {
  const half = size / 2;
  const cosines = Float64Array.from({ length: half }, (_, index) => Math.cos((2 * Math.PI * index) / size));
  const sines = Float64Array.from({ length: half }, (_, index) => Math.sin((2 * Math.PI * index) / size));
  const order = new Uint32Array(size);
  for (let index = 1; index < size; index++) order[index] = (order[index >> 1] >> 1) | (index & 1 ? half : 0);
  return (re, im, inverse = false) => {
    for (let index = 0; index < size; index++) {
      const other = order[index];
      if (index >= other) continue;
      let swap = re[index];
      re[index] = re[other];
      re[other] = swap;
      swap = im[index];
      im[index] = im[other];
      im[other] = swap;
    }
    const direction = inverse ? 1 : -1;
    for (let span = 2; span <= size; span *= 2) {
      const middle = span / 2;
      const stride = size / span;
      for (let block = 0; block < size; block += span)
        for (let step = 0; step < middle; step++) {
          const cosine = cosines[step * stride];
          const sine = direction * sines[step * stride];
          const a = block + step;
          const b = a + middle;
          const x = re[b] * cosine - im[b] * sine;
          const y = re[b] * sine + im[b] * cosine;
          re[b] = re[a] - x;
          im[b] = im[a] - y;
          re[a] += x;
          im[a] += y;
        }
    }
    if (!inverse) return;
    for (let index = 0; index < size; index++) {
      re[index] /= size;
      im[index] /= size;
    }
  };
}

/** A fixed number from 0 to 1 for each step, spread as if by chance, so that a clip always sounds the same. */
function scatterOf(step: number): number {
  let bits = Math.imul(step ^ (step >>> 15), 0x2c1b3c6d);
  bits = Math.imul(bits ^ (bits >>> 12), 0x297a2d39);
  return ((bits ^ (bits >>> 15)) >>> 0) / 2 ** 32;
}

/** Swaps one value of a small sorted run for another and keeps it sorted. */
function replaceSorted(values: Float32Array, base: number, old: number, next: number): void {
  const last = base + MEDIAN_SIZE - 1;
  let index = base;
  while (index < last && values[index] !== old) index++;
  if (next > old) for (; index < last && values[index + 1] < next; index++) values[index] = values[index + 1];
  else for (; index > base && values[index - 1] > next; index--) values[index] = values[index - 1];
  values[index] = next;
}

/**
 * Splits a song into held notes and sharp beats. Notes stay steady over time, beats spread over all frequencies, so a
 * running median along each direction tells them apart (Fitzgerald, 2010). The parts share each sound's power rather than
 * its height: once stretched they no longer move in step, so it is their power that adds up to the song again.
 */
class BeatSplitter {
  readonly song: Tape;
  readonly notes: Tape;
  readonly beats: Tape;
  private readonly hop: number;
  private readonly bins: number;
  private readonly window: Float64Array;
  private readonly fourier: Fourier;
  private readonly levels: Float32Array;
  private readonly sorted: Float32Array;
  private readonly across = new Float32Array(MEDIAN_SIZE);
  private readonly spectra: { re: Float64Array; im: Float64Array }[];
  private readonly beatRe: Float64Array;
  private readonly beatIm: Float64Array;
  /** The next frame to analyse. The frame being split is `MEDIAN_REACH` behind it. */
  private frame: number;
  private readonly firstSplit: number;
  /** Everything before this is split for good. */
  splitEnd: number;

  constructor(start: number, private readonly size: number) {
    this.hop = size / 4;
    this.bins = size / 2 + 1;
    this.window = hann(size);
    this.fourier = createFourier(size);
    this.levels = new Float32Array(MEDIAN_SIZE * this.bins);
    this.sorted = new Float32Array(MEDIAN_SIZE * this.bins);
    this.spectra = Array.from({ length: MEDIAN_SIZE }, () => ({
      re: new Float64Array(size),
      im: new Float64Array(size),
    }));
    this.beatRe = new Float64Array(size);
    this.beatIm = new Float64Array(size);
    // Four frames cover each moment, so the first four split frames only warm up.
    this.firstSplit = Math.floor(start / this.hop) - 4;
    this.frame = this.firstSplit - MEDIAN_REACH;
    this.song = new Tape(this.frame * this.hop - size / 2);
    this.notes = new Tape(this.firstSplit * this.hop - size / 2);
    this.beats = new Tape(this.notes.first);
    this.splitEnd = this.beats.first;
  }

  /** How much of the song must be loaded to split it up to `position`. */
  songNeeded(position: number): number {
    return position + (MEDIAN_REACH + 2) * this.hop + this.size;
  }

  splitTo(position: number): void {
    while (this.splitEnd < position) {
      this.analyse(this.frame);
      const target = this.frame - MEDIAN_REACH;
      this.frame++;
      if (target >= this.firstSplit) this.split(target);
    }
  }

  private slot(frame: number): number {
    return ((frame % MEDIAN_SIZE) + MEDIAN_SIZE) % MEDIAN_SIZE;
  }

  private analyse(frame: number): void {
    const slot = this.slot(frame);
    const { re, im } = this.spectra[slot];
    const [left, right] = this.song.sides;
    const from = frame * this.hop - this.size / 2 - this.song.first;
    // One transform carries both sides: left as the real part, right as the imaginary part.
    for (let index = 0; index < this.size; index++) {
      re[index] = left[from + index] * this.window[index];
      im[index] = right[from + index] * this.window[index];
    }
    this.fourier(re, im);
    for (let bin = 0; bin < this.bins; bin++) {
      const mirror = (this.size - bin) % this.size;
      const at = slot * this.bins + bin;
      const old = this.levels[at];
      this.levels[at] = Math.sqrt((re[bin] ** 2 + im[bin] ** 2 + re[mirror] ** 2 + im[mirror] ** 2) / 2);
      replaceSorted(this.sorted, bin * MEDIAN_SIZE, old, this.levels[at]);
    }
  }

  private split(frame: number): void {
    const slot = this.slot(frame);
    const { re, im } = this.spectra[slot];
    const { beatRe, beatIm } = this;
    const row = slot * this.bins;
    const level = (bin: number) => this.levels[row + Math.min(this.bins - 1, Math.max(0, bin))];
    for (let index = 0; index < MEDIAN_SIZE; index++) this.across[index] = level(index - MEDIAN_REACH);
    this.across.sort();
    for (let bin = 0; bin < this.bins; bin++) {
      if (bin > 0) replaceSorted(this.across, 0, level(bin - 1 - MEDIAN_REACH), level(bin + MEDIAN_REACH));
      const steady = this.sorted[bin * MEDIAN_SIZE + MEDIAN_REACH];
      const sudden = bin < DEEP_BINS ? DEEP_DRUM_WEIGHT * Math.max(0, level(bin) - steady) : 0;
      const notePower = steady ** 4;
      const beatPower = Math.max(this.across[MEDIAN_REACH], sudden) ** 4;
      const power = notePower + beatPower || 1;
      const noteShare = Math.sqrt(notePower / power);
      const beatShare = Math.sqrt(beatPower / power);
      const mirror = this.size - bin;
      for (const at of bin === 0 || mirror === bin ? [bin] : [bin, mirror]) {
        beatRe[at] = re[at] * beatShare;
        beatIm[at] = im[at] * beatShare;
        re[at] *= noteShare;
        im[at] *= noteShare;
      }
    }
    const from = frame * this.hop - this.size / 2;
    this.fourier(re, im, true);
    this.add(this.notes, from, re, im);
    this.fourier(beatRe, beatIm, true);
    this.add(this.beats, from, beatRe, beatIm);
    // The next frame starts one hop later, so nothing more is added before that.
    this.splitEnd = from + this.hop;
  }

  private add(tape: Tape, from: number, left: Float64Array, right: Float64Array): void {
    tape.extend(from + this.size);
    const at = from - tape.first;
    for (let index = 0; index < this.size; index++) {
      tape.sides[0][at + index] += (left[index] * this.window[index]) / OVERLAP_SUM;
      tape.sides[1][at + index] += (right[index] * this.window[index]) / OVERLAP_SUM;
    }
  }

  discard(position: number): void {
    this.notes.discard(position);
    this.beats.discard(position);
    this.song.discard(Math.min(position, (this.frame - 1) * this.hop - this.size / 2));
  }
}

/** Finds where each sharp sound starts, to a quarter of a millisecond. */
class BeatFinder {
  /** Beat positions in the song, in order. */
  found: number[] = [];
  private readonly step: number;
  private readonly lag: number;
  private readonly spacing: number;
  /** Loudness of the split beats, and of the song's bright part, which a deep drum's long tail cannot hide. */
  private levels: number[] = [];
  private brightLevels: number[] = [];
  private rises: number[] = [];
  /** How much louder each step gets, compared with the song around it. Decides between beats that are close. */
  private jumps: number[] = [];
  /** The song's energy per millisecond, averaged over about 50 ms. */
  private around = 0;
  private brightAround = 0;
  /** The millisecond that `levels[0]`, `brightLevels[0]`, `rises[0]` and `jumps[0]` belong to. */
  private first: number;

  constructor(private readonly splitter: BeatSplitter, sampleRate: number, rate: number) {
    this.spacing = Math.round(Math.max(BEAT_SPACING_MS, FAST_BEAT_SPACING_MS * rate));
    this.step = Math.round(sampleRate / 1000);
    this.lag = Math.max(1, Math.round(sampleRate / 48_000));
    this.first = Math.ceil((splitter.beats.first + 2 * this.lag) / this.step);
  }

  /** How much must be split to know every beat before `position`. */
  splitNeeded(position: number): number {
    return position + (this.spacing + 2 * PIN_REACH_MS + 5) * this.step;
  }

  /** Energy of a stretch of sound, scaled to one millisecond. */
  private energy(tape: Tape, from: number, count: number): number {
    let sum = 0;
    for (const side of tape.sides) {
      const at = from - tape.first;
      for (let index = at; index < at + count; index++) {
        const change = side[index] - 0.9 * side[index - this.lag];
        sum += change * change + side[index] * side[index];
      }
    }
    return (sum * 48) / count;
  }

  /** The same for the bright part only: how sharply the wave bends. */
  private brightness(tape: Tape, from: number, count: number): number {
    let sum = 0;
    for (const side of tape.sides) {
      const at = from - tape.first;
      for (let index = at; index < at + count; index++)
        sum += (side[index] - 2 * side[index - this.lag] + side[index - 2 * this.lag]) ** 2;
    }
    return (sum * 48) / count;
  }

  /** How far the levels at `at` and just after it stand above the 10 ms before. */
  private rise(levels: number[], at: number): number {
    if (at < 12) return 0;
    let before = 0;
    for (let other = at - 12; other < at - 1; other++) before += levels[other];
    return Math.max(0, (levels[at] + levels[at + 1]) / 2 - before / 11);
  }

  /** How much louder it gets at `at` than in the 6 ms before. */
  private jump(levels: number[], at: number): number {
    if (at < 6) return 0;
    let before = 0;
    for (let other = at - 6; other < at; other++) before += Math.exp(levels[other]);
    const after = Math.exp(levels[at]) + Math.exp(levels[at + 1]);
    return Math.max(0, Math.sqrt(after / 2) - Math.sqrt(before / 6));
  }

  findTo(position: number): void {
    const { beats, song, splitEnd } = this.splitter;
    for (;;) {
      const index = this.levels.length;
      const from = (this.first + index) * this.step;
      if (from + this.step > splitEnd) break;
      this.around += (this.energy(song, from, this.step) - this.around) * 0.02;
      this.levels.push(Math.log(this.energy(beats, from, this.step) + LEFTOVER_SHARE * this.around + QUIET_ENERGY));
      const bright = this.brightness(song, from, this.step);
      this.brightAround += (bright - this.brightAround) * 0.02;
      this.brightLevels.push(Math.log(bright + BRIGHT_LEFTOVER_SHARE * this.brightAround + QUIET_BRIGHTNESS));
      // The rise at one step also uses the step after it.
      const at = index - 1;
      if (at < 0) continue;
      this.rises.push(Math.max(this.rise(this.levels, at), this.rise(this.brightLevels, at)));
      this.jumps.push(
        this.jump(this.levels, at) / Math.sqrt(this.around + QUIET_ENERGY) +
          this.jump(this.brightLevels, at) / Math.sqrt(this.brightAround + QUIET_BRIGHTNESS),
      );
      this.consider(at - this.spacing);
    }
    // Anything older is only needed as the quiet before a later beat.
    const spare = this.rises.length - 4 * this.spacing;
    if (spare > 1000) {
      this.levels.splice(0, spare);
      this.brightLevels.splice(0, spare);
      this.rises.splice(0, spare);
      this.jumps.splice(0, spare);
      this.first += spare;
    }
    this.found = this.found.filter(
      (beat, index, all) => beat >= position || index === all.length - 1 || all[index + 1] >= position,
    );
  }

  private consider(index: number): void {
    if (index < 0) return;
    if (this.rises[index] < BEAT_RISE) return;
    const jump = this.jumps[index];
    for (let other = Math.max(0, index - this.spacing); other <= index + this.spacing; other++)
      if (this.jumps[other] > jump || (this.jumps[other] === jump && other < index)) return;
    const beat = this.pin((this.first + index) * this.step);
    const last = this.found[this.found.length - 1];
    if (last === undefined || beat - last > PIN_REACH_MS * this.step) this.found.push(beat);
  }

  /** The exact start of a beat: the biggest jump in the song's bright part and the beat itself together. */
  private pin(near: number): number {
    const { beats, song } = this.splitter;
    const step = this.step / 4;
    const before = PIN_BEFORE_MS * 4;
    const after = PIN_AFTER_MS * 4;
    const reach = PIN_REACH_MS * 4;
    const from = near - (reach + before) * step;
    if (from - 2 * this.lag < beats.first) return near;
    /** For each quarter millisecond, how much louder the sound after it is than the sound before it. */
    const jumps = (energyOf: (from: number, count: number) => number): number[] => {
      const energies = Array.from({ length: 2 * reach + before + after }, (_, index) =>
        energyOf(Math.round(from + index * step), Math.round(step)),
      );
      const floor = Math.max(...energies) * 0.001 + 1e-9;
      const mean = (start: number, count: number) =>
        energies.slice(start, start + count).reduce((sum, value) => sum + value, 0) / count + floor;
      return Array.from({ length: 2 * reach + 1 }, (_, index) =>
        Math.log(mean(index + before, after) / mean(index, before)),
      );
    };
    const bright = jumps((at, count) => this.brightness(song, at, count));
    const whole = jumps((at, count) => this.energy(beats, at, count));
    let best = 0;
    for (let index = 1; index < bright.length; index++)
      if (bright[index] + whole[index] > bright[best] + whole[best]) best = index;
    return Math.round(near + (best - reach) * step);
  }
}

/** Slows or speeds up held notes without changing their pitch: a phase vocoder with locked phases (Laroche, 1999). */
class NoteStretcher {
  private readonly hop: number;
  private readonly bins: number;
  private readonly window: Float64Array;
  private readonly fourier: Fourier;
  private previous: { re: Float64Array; im: Float64Array };
  private current: { re: Float64Array; im: Float64Array };
  private readonly before: { re: Float64Array; im: Float64Array };
  private turnRe: Float64Array;
  private turnIm: Float64Array;
  private nextRe: Float64Array;
  private nextIm: Float64Array;
  private readonly power: Float64Array;
  private frame = -2;

  constructor(private readonly start: number, private readonly rate: number, private readonly size: number) {
    this.hop = size / 4;
    this.bins = size / 2 + 1;
    this.window = hann(size);
    this.fourier = createFourier(size);
    const spectrum = () => ({ re: new Float64Array(size), im: new Float64Array(size) });
    this.previous = spectrum();
    this.current = spectrum();
    this.before = spectrum();
    this.turnRe = new Float64Array(this.bins).fill(1);
    this.turnIm = new Float64Array(this.bins);
    this.nextRe = new Float64Array(this.bins);
    this.nextIm = new Float64Array(this.bins);
    this.power = new Float64Array(this.bins);
  }

  /** How early the notes must start to stretch from the first moment. */
  static earliest(start: number, rate: number, size: number): number {
    return Math.floor(start - (size / 2) * rate) - size;
  }

  notesNeeded(position: number): number {
    return Math.ceil(this.start + (position + this.size) * this.rate) + this.size;
  }

  get notesInUse(): number {
    return Math.floor(this.start + this.frame * this.hop * this.rate) - this.size;
  }

  /** Adds stretched notes until everything before `position` is complete. */
  stretchTo(position: number, notes: Tape, output: Tape): void {
    while (this.frame * this.hop - this.size / 2 < position) this.addFrame(notes, output);
  }

  private load(notes: Tape, centre: number, into: { re: Float64Array; im: Float64Array }): void {
    const [left, right] = notes.sides;
    const from = centre - this.size / 2 - notes.first;
    for (let index = 0; index < this.size; index++) {
      into.re[index] = left[from + index] * this.window[index];
      into.im[index] = right[from + index] * this.window[index];
    }
    this.fourier(into.re, into.im);
  }

  private addFrame(notes: Tape, output: Tape): void {
    const { size, bins, hop, power } = this;
    const centre = Math.round(this.start + this.frame * hop * this.rate);
    this.load(notes, centre, this.current);
    // How far each note turns in one output hop, measured in the song itself one hop earlier.
    this.load(notes, centre - hop, this.before);
    const { re, im } = this.current;
    for (let bin = 0; bin < bins; bin++) {
      const mirror = (size - bin) % size;
      power[bin] = re[bin] ** 2 + im[bin] ** 2 + re[mirror] ** 2 + im[mirror] ** 2;
    }
    const peaks: number[] = [];
    for (let bin = 2; bin < bins - 2; bin++)
      if (
        power[bin] > power[bin - 1] &&
        power[bin] > power[bin - 2] &&
        power[bin] >= power[bin + 1] &&
        power[bin] >= power[bin + 2]
      )
        peaks.push(bin);
    if (peaks.length === 0) peaks.push(1);
    let low = 0;
    peaks.forEach((peak, index) => {
      const high = index + 1 < peaks.length ? (peak + peaks[index + 1] + 1) >> 1 : bins;
      const [turnRe, turnIm] = this.turn(peak);
      this.nextRe.fill(turnRe, low, high);
      this.nextIm.fill(turnIm, low, high);
      low = high;
    });
    [this.turnRe, this.nextRe] = [this.nextRe, this.turnRe];
    [this.turnIm, this.nextIm] = [this.nextIm, this.turnIm];
    const result = this.before;
    for (let bin = 0; bin < bins; bin++) {
      const x = this.turnRe[bin];
      const y = this.turnIm[bin];
      const mirror = (size - bin) % size;
      result.re[bin] = re[bin] * x - im[bin] * y;
      result.im[bin] = re[bin] * y + im[bin] * x;
      // Turning the mirrored half the other way turns both sides equally, so left and right stay in step.
      if (mirror === bin) continue;
      result.re[mirror] = re[mirror] * x + im[mirror] * y;
      result.im[mirror] = im[mirror] * x - re[mirror] * y;
    }
    this.fourier(result.re, result.im, true);
    const from = this.frame * hop - size / 2;
    output.extend(from + size);
    const [left, right] = output.sides;
    for (let index = Math.max(0, output.first - from); index < size; index++) {
      left[from + index - output.first] += (result.re[index] * this.window[index]) / OVERLAP_SUM;
      right[from + index - output.first] += (result.im[index] * this.window[index]) / OVERLAP_SUM;
    }
    [this.previous, this.current] = [this.current, this.previous];
    this.frame++;
  }

  /** The turn that joins this peak smoothly to the previous output frame. */
  private turn(peak: number): [number, number] {
    const a = this.previous;
    const b = this.before;
    let re = 0;
    let im = 0;
    for (let bin = peak - 1; bin <= peak + 1; bin++) {
      const mirror = (this.size - bin) % this.size;
      re += a.re[bin] * b.re[bin] + a.im[bin] * b.im[bin] + a.re[mirror] * b.re[mirror] + a.im[mirror] * b.im[mirror];
      im += a.im[bin] * b.re[bin] - a.re[bin] * b.im[bin] - a.im[mirror] * b.re[mirror] + a.re[mirror] * b.im[mirror];
    }
    const size = Math.hypot(re, im);
    if (size < 1e-12) return [1, 0];
    const x = (this.turnRe[peak] * re - this.turnIm[peak] * im) / size;
    const y = (this.turnRe[peak] * im + this.turnIm[peak] * re) / size;
    const drift = Math.hypot(x, y);
    return [x / drift, y / drift];
  }
}

/** How alike two pieces of stereo sound are: 1 when they match, 0 when they have nothing in common. */
function likeness(sides: StereoSamples, one: number, two: number, count: number): number {
  let shared = 0;
  let first = 0;
  let second = 0;
  for (const side of sides)
    for (let index = 0; index < count; index++) {
      shared += side[one + index] * side[two + index];
      first += side[one + index] ** 2;
      second += side[two + index] ** 2;
    }
  return Math.max(0, shared / Math.sqrt(first * second + 1e-24));
}

/** Plays a song at another speed with its pitch kept and every sharp beat at its exact time. */
export class SongStretcher {
  private readonly splitter: BeatSplitter;
  private readonly finder: BeatFinder;
  private readonly notes: NoteStretcher;
  private readonly output = new Tape(0);
  private readonly beatWindow: Float64Array;
  private readonly beatSize: number;
  private beatFrame = 0;
  private position = 0;

  /** `start` is the song position of the first sample. `rate` 0.5 is half speed. */
  constructor(private readonly song: ClipSong, private readonly start: number, private readonly rate: number) {
    if (!(rate > 0) || !Number.isFinite(rate) || !Number.isFinite(start)) throw new Error("Invalid song speed");
    const scale = 2 ** Math.max(0, Math.round(Math.log2(song.sampleRate / 48_000)));
    const noteSize = 2048 * scale;
    this.beatSize = 256 * scale;
    this.beatWindow = hann(this.beatSize);
    this.splitter = new BeatSplitter(NoteStretcher.earliest(start, rate, noteSize), 1024 * scale);
    this.finder = new BeatFinder(this.splitter, song.sampleRate, rate);
    this.notes = new NoteStretcher(start, rate, noteSize);
  }

  /** The next `count` samples of each side. */
  async next(count: number): Promise<StereoSamples> {
    const { sampleRate } = this.song;
    const end = this.position + count;
    if (this.rate === 1) {
      const from = Math.round(this.start) + this.position;
      this.position = end;
      return this.song.read(from, count);
    }
    // A beat's shape depends on the beat after it, so look ahead far enough to know that one.
    const beatsKnown = this.linear(
      end + this.beatSize + (BEAT_KEEP_SECONDS + BEAT_SETTLE_SECONDS + BEAT_LEAD_SECONDS) * sampleRate,
    );
    const beatsUsed =
      this.linear(end + this.beatSize) + (BEAT_KEEP_SECONDS + BEAT_LEAD_SECONDS) * sampleRate + this.beatSize;
    const splitNeeded = Math.ceil(
      Math.max(this.finder.splitNeeded(beatsKnown), beatsUsed, this.notes.notesNeeded(end)),
    );
    await this.load(this.splitter.songNeeded(splitNeeded));
    this.splitter.splitTo(splitNeeded);
    this.finder.findTo(this.linear(this.position) - sampleRate);
    this.notes.stretchTo(end, this.splitter.notes, this.output);
    this.addBeats(end);
    const from = this.position - this.output.first;
    const result = this.output.sides.map((side) => side.slice(from, from + count)) as StereoSamples;
    this.position = end;
    this.output.discard(end);
    this.splitter.discard(Math.min(this.notes.notesInUse, Math.floor(this.linear(end) - sampleRate)));
    return result;
  }

  private linear(position: number): number {
    return this.start + position * this.rate;
  }

  private async load(end: number): Promise<void> {
    const tape = this.splitter.song;
    while (tape.end < end) {
      const from = tape.end;
      const count = Math.min(this.song.sampleRate, end - from);
      const sides = await this.song.read(from, count);
      tape.extend(from + count);
      tape.sides.forEach((side, index) => side.set(sides[index], from - tape.first));
    }
  }

  private addBeats(end: number): void {
    const { beatWindow: window, output } = this;
    const half = this.beatSize / 2;
    const { beats } = this.splitter;
    // Each step fades from the piece centred at its start to the piece centred at its end.
    for (; (this.beatFrame - 1) * half < end; this.beatFrame++) {
      const last = Math.round(this.pieceSource(this.beatFrame - 1)) - beats.first;
      const next = Math.round(this.pieceSource(this.beatFrame)) - half - beats.first;
      const to = (this.beatFrame - 1) * half - output.first;
      output.extend(this.beatFrame * half);
      const alike = this.rate < SCATTER_BELOW_RATE && last !== next ? likeness(beats.sides, last, next, half) : 1;
      for (let index = Math.max(0, -to); index < half; index++) {
        const fadeIn = window[index];
        const fadeOut = 1 - fadeIn;
        // Two different pieces add up to less than two equal ones, so make up for that.
        const level = Math.sqrt(fadeIn ** 2 + fadeOut ** 2 + 2 * alike * fadeIn * fadeOut);
        for (let side = 0; side < 2; side++) {
          const source = beats.sides[side];
          output.sides[side][to + index] += (source[last + index] * fadeOut + source[next + index] * fadeIn) / level;
        }
      }
    }
  }

  /**
   * The place in the song that the piece of sharp sound centred at this step comes from. A much slower song takes nearly
   * the same piece several times in a row. At an even pace that rings like metal, so between beats each piece is taken
   * from a slightly different place. That never reaches back to the last beat or ahead to the next.
   */
  private pieceSource(step: number): number {
    const { source, earliest, latest } = this.beatSource((step * this.beatSize) / 2);
    const scatter = SCATTER_SECONDS * this.song.sampleRate;
    const from = Math.max(source - scatter, earliest);
    const to = Math.min(source + scatter, latest - this.beatSize / 2);
    return this.rate < SCATTER_BELOW_RATE && to > from ? from + (to - from) * scatterOf(step) : source;
  }

  /** The place in the song whose sharp sounds belong at `position`, and the stretch around it without a beat. */
  private beatSource(position: number): { source: number; earliest: number; latest: number } {
    const { sampleRate } = this.song;
    const lead = BEAT_LEAD_SECONDS * sampleRate;
    const { found } = this.finder;
    const due = (beat: number) => (beat - this.start) / this.rate;
    let index = found.length - 1;
    while (index >= 0 && due(found[index]) - lead > position) index--;
    if (index < 0) return { source: this.linear(position), earliest: -Infinity, latest: (found[0] ?? Infinity) - lead };
    const beat = found[index];
    const next = found[index + 1];
    const gap = next === undefined ? Infinity : next - beat;
    const keep = Math.min(BEAT_KEEP_SECONDS * sampleRate, 0.6 * gap, (0.6 * gap) / this.rate);
    const since = position - due(beat);
    // The beat itself plays exactly as it is.
    if (since <= keep) return { source: beat + since, earliest: beat + since, latest: beat + since };
    const free = { earliest: beat + keep / 2, latest: (next ?? Infinity) - lead };
    // Drift back to where the song should be, or to the start of the next beat if that comes first.
    const settled = keep + BEAT_SETTLE_SECONDS * sampleRate;
    const nextStart = gap / this.rate - lead;
    const [endAt, endSource] = nextStart < settled ? [nextStart, next - lead] : [settled, beat + settled * this.rate];
    if (since >= endAt) return { source: this.linear(position), ...free };
    return { source: beat + keep + ((since - keep) * (endSource - beat - keep)) / (endAt - keep), ...free };
  }
}
