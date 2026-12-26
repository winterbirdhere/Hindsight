import type { AudioContextLike } from "./AudioContextLike";
import type { StereoSamples } from "./song-stretch";
import type { SongStream, SongStreams } from "./song-streams";

const PIECE_SECONDS = 0.25;
const FIRST_PIECE_SECONDS = 0.1;
/** Prepared this far ahead, so a busy moment elsewhere in the app is not heard. */
const AHEAD_SECONDS = 1;
/** A new speed is prepared for this far ahead, while the old one plays on. */
const CHANGE_AHEAD_SECONDS = 0.1;
const FADE_SECONDS = 0.005;
/** Hit sounds are looked up this far ahead, so each can start on its exact moment. */
export const CUE_AHEAD_SECONDS = 0.03;
/** Added to the sound clock's own steps, so a piece is never due before the sound card can take it. */
const MARGIN_SECONDS = 0.005;

/** A stretch of playback at one speed. Moments are whole samples of the sound clock, places are samples of the song. */
interface Part {
  /** Heard from here on. The song is at `place` then. */
  readonly from: number;
  readonly place: number;
  readonly rate: number;
  until: number;
}

interface PreparedPart extends Part {
  /** The moment that belongs to the stream's first sample, which can be before `from`. */
  readonly origin: number;
  readonly length: number;
  readonly stream: SongStream;
  readonly gain: GainNode;
  readonly sources: Set<AudioBufferSourceNode>;
  taken: number;
  wake?: () => void;
}

interface SongPlayerEvents {
  /** The last sample of the song has been played. */
  ended(): void;
  failed(error: unknown): void;
}

/**
 * Plays a song at any speed with every beat in its place. The pieces are put on the sound clock at exact moments, so
 * the place in the song is known for every moment, past and near future.
 */
export class SongPlayer {
  private readonly parts: Part[] = [];
  private readonly prepared = new Set<PreparedPart>();
  private readonly songLength: number;
  private startPlace = 0;
  private wantedRate?: number;
  private preparing?: SongStream;
  private changing = false;
  private stopped = false;
  private takenOver?: (time: number, fadeSeconds: number) => void;

  constructor(
    private readonly context: AudioContextLike,
    private readonly output: AudioNode,
    private readonly streams: SongStreams,
    private readonly wave: Blob,
    durationInMs: number,
    private readonly events: SongPlayerEvents,
  ) {
    this.songLength = Math.round((durationInMs / 1000) * context.sampleRate);
  }

  /** Starts as soon as the first piece is ready. Until then the song stays at `positionInMs`. */
  start(positionInMs: number, rate: number): void {
    this.startPlace = this.samples(positionInMs / 1000);
    this.changeRate(rate);
  }

  /** The same song already plays elsewhere. `taken` says when that has to fade out. */
  takeOver(
    positionInMs: number,
    playingRate: number,
    rate: number,
    taken: (time: number, fadeSeconds: number) => void,
  ): void {
    const place = this.samples(positionInMs / 1000);
    this.parts.push({
      from: this.context.currentTime * this.context.sampleRate,
      place,
      rate: playingRate,
      until: Infinity,
    });
    this.takenOver = taken;
    this.changeRate(rate);
  }

  /** The current speed plays on until the new one is ready. Of several changes in a row, the last one counts. */
  changeRate(rate: number): void {
    this.wantedRate = rate;
    if (this.changing || this.stopped) return;
    this.changing = true;
    void this.change()
      .catch((error) => this.fail(error))
      .finally(() => (this.changing = false));
  }

  stop(): void {
    this.stopped = true;
    this.preparing?.close();
    for (const part of this.prepared) {
      for (const source of part.sources) {
        source.onended = null;
        source.stop();
        source.disconnect();
      }
      part.sources.clear();
      part.gain.disconnect();
      part.stream.close();
    }
    this.prepared.clear();
  }

  /** The first piece is on its way, and the song stands still. */
  get isWaiting(): boolean {
    return !this.isReady || this.context.currentTime * this.context.sampleRate < this.parts[0].from;
  }

  /** It is known when the song starts, or it plays already. */
  get isReady(): boolean {
    return this.parts.length > 0;
  }

  /** The place in the song, in milliseconds, at a moment of the sound clock. */
  positionAt(time: number): number {
    return (this.placeAt(time * this.context.sampleRate) / this.context.sampleRate) * 1000;
  }

  rateAt(time: number): number {
    return this.partAt(time * this.context.sampleRate)?.rate ?? this.wantedRate ?? 1;
  }

  /** The moment of the sound clock at which this place in the song is heard. Unknown before the song has a start. */
  timeOf(positionInMs: number): number | undefined {
    const place = this.samples(positionInMs / 1000);
    for (let index = this.parts.length - 1; index >= 0; index--) {
      const { from, place: start, rate } = this.parts[index];
      const moment = from + (place - start) / rate;
      if (moment >= from || index === 0) return moment / this.context.sampleRate;
    }
    return undefined;
  }

  private samples(seconds: number): number {
    return seconds * this.context.sampleRate;
  }

  private get now(): number {
    return Math.ceil(this.samples(this.context.currentTime) - 1e-6);
  }

  /** The first moment that new sound can still be placed at. */
  private get earliest(): number {
    return this.now + Math.ceil(this.samples(MARGIN_SECONDS + 2 * (this.context.baseLatency ?? 0)));
  }

  private partAt(moment: number): Part | undefined {
    for (let index = this.parts.length - 1; index > 0; index--)
      if (this.parts[index].from <= moment) return this.parts[index];
    return this.parts[0];
  }

  private placeAt(moment: number): number {
    const part = this.partAt(moment);
    const place = part ? part.place + Math.max(0, moment - part.from) * part.rate : this.startPlace;
    return Math.min(place, this.songLength);
  }

  private async change(): Promise<void> {
    while (this.wantedRate !== undefined && !this.stopped) {
      const rate = this.wantedRate;
      this.wantedRate = undefined;
      if (this.parts[this.parts.length - 1]?.rate !== rate || this.takenOver) await this.prepare(rate);
    }
  }

  private async prepare(rate: number): Promise<void> {
    const fade = Math.round(this.samples(FADE_SECONDS));
    const last: Part | undefined = this.parts[this.parts.length - 1];
    const planned = last
      ? Math.max(this.now + Math.round(this.samples(CHANGE_AHEAD_SECONDS)), Math.ceil(last.from) + fade)
      : 0;
    const opened = Math.round(this.placeAt(planned));
    const length = Math.max(1, Math.ceil((this.songLength - opened) / rate));
    const stream = this.streams.open(this.wave, opened, rate, this.context.sampleRate);
    this.preparing = stream;

    // A late piece belongs to the past already, so take more until there is something to start with.
    const pieces: StereoSamples[] = [];
    const least = Math.round(this.samples(FIRST_PIECE_SECONDS));
    let received = 0;
    let from: number;
    let skipped: number;
    do {
      const count = Math.min(least, length - received);
      pieces.push(await stream.next(count));
      if (this.stopped) return;
      received += count;
      // Hit sounds already looked up keep the moment they were given.
      const settled = last ? this.now + Math.ceil(this.samples(CUE_AHEAD_SECONDS)) : 0;
      from = Math.max(planned, settled, this.earliest);
      skipped = last ? Math.round((this.placeAt(from) - opened) / rate) : 0;
    } while (received < length && received - skipped < least);

    const gain = this.context.createGain();
    gain.connect(this.output);
    const part: PreparedPart = {
      from,
      place: this.placeAt(from),
      rate,
      until: Infinity,
      origin: from - skipped,
      length,
      stream,
      gain,
      sources: new Set(),
      taken: 0,
    };
    const { sampleRate } = this.context;
    gain.gain.setValueAtTime(0, from / sampleRate);
    gain.gain.linearRampToValueAtTime(1, (from + fade) / sampleRate);
    if (last) this.end(last, from, fade);
    this.preparing = undefined;
    this.prepared.add(part);
    while (this.parts.length > 1 && this.parts[1].from < this.now - sampleRate) this.parts.shift();
    this.parts.push(part);
    pieces.forEach((piece) => this.place(part, piece));
    void this.feed(part).catch((error) => this.fail(error));
  }

  private end(part: Part, from: number, fade: number): void {
    const { sampleRate } = this.context;
    part.until = from + fade;
    this.takenOver?.(from / sampleRate, fade / sampleRate);
    this.takenOver = undefined;
    for (const prepared of this.prepared) {
      if (prepared !== part) continue;
      prepared.gain.gain.setValueAtTime(1, from / sampleRate);
      prepared.gain.gain.linearRampToValueAtTime(0, part.until / sampleRate);
      prepared.sources.forEach((source) => source.stop(part.until / sampleRate));
    }
  }

  private async feed(part: PreparedPart): Promise<void> {
    const ahead = this.samples(AHEAD_SECONDS);
    while (!this.stopped && part.taken < part.length && part.origin + part.taken < part.until) {
      if (part.origin + part.taken - this.now > ahead) {
        await new Promise<void>((resolve) => (part.wake = resolve));
        continue;
      }
      const count = Math.min(Math.round(this.samples(PIECE_SECONDS)), part.length - part.taken);
      const piece = await part.stream.next(count);
      if (!this.stopped) this.place(part, piece);
    }
    if (this.stopped) return;
    part.stream.close();
    this.finish(part);
  }

  private place(part: PreparedPart, sides: StereoSamples): void {
    const { sampleRate } = this.context;
    const [{ length }] = sides;
    const due = part.origin + part.taken;
    part.taken += length;
    const from = due >= this.earliest ? Math.max(due, part.from) : Math.max(this.earliest, part.from);
    if (from - due >= length) return;
    const buffer = this.context.createBuffer(2, length, sampleRate);
    sides.forEach((side, index) => buffer.copyToChannel(side, index));
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(part.gain);
    part.sources.add(source);
    source.onended = () => {
      part.sources.delete(source);
      source.disconnect();
      part.wake?.();
      this.finish(part);
    };
    source.start(from / sampleRate, (from - due) / sampleRate);
    if (part.until !== Infinity) source.stop(part.until / sampleRate);
  }

  /** Everything this part had to play has been played. */
  private finish(part: PreparedPart): void {
    const over = part.taken >= part.length || part.origin + part.taken >= part.until;
    if (!over || part.sources.size || !this.prepared.delete(part)) return;
    part.gain.disconnect();
    if (part.until === Infinity) this.events.ended();
  }

  private fail(error: unknown): void {
    if (this.stopped) return;
    this.stop();
    this.events.failed(error);
  }
}
