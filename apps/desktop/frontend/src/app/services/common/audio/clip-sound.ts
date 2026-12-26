import type { HitSoundOutput, HitSoundTimeline } from "./hit-sound-timeline";
import { pcmWaveHeader, toStereo } from "./PcmWave";
import { limitPeaks } from "./peak-limiter";
import { resampleAt, resampledSong } from "./resample";
import { ClipSong, SongStretcher, StereoSamples } from "./song-stretch";

/** The song and volumes a clip uses. The master volume is left out, so a clip sounds the same while muted. */
export interface ClipMix {
  sampleRate: number;
  song?: ClipSong;
  /** False when the song's pitch rises and falls with its speed, as in Nightcore. */
  keepsPitch: boolean;
  music: number;
  effects: number;
}

export interface ClipSoundRange {
  startMs: number;
  rate: number;
  seconds: number;
}

/** Two sides of 32-bit samples. */
export const CLIP_SOUND_FRAME_BYTES = 8;
const BLOCK_SECONDS = 0.5;
/** Hit sounds are looked up this often. Hits still land on their exact sample; loops start and stop on this grid. */
const STEPS_PER_SECOND = 1000;

interface Voice {
  sides: StereoSamples;
  volume: number;
  step: number;
  loop: boolean;
  start: number;
  position: number;
  fadeIn: number;
  fadeOutAt: number;
  fadeOut: number;
  fadeOutFrom: number;
  nextStep?: { at: number; step: number };
}

/** Mixes hit sounds sample by sample. Positions count output samples from the clip's first moment. */
class SampleMixer implements HitSoundOutput {
  private voices: Voice[] = [];
  private readonly loops = new Map<string, Voice>();
  private readonly stereo = new Map<AudioBuffer, StereoSamples>();
  private now = 0;

  constructor(private readonly sampleRate: number, private readonly positionAt: (timeInMs: number) => number) {}

  /** Anything that starts, stops or changes without its own time does so here. */
  moveTo(position: number): void {
    this.now = position;
  }

  playSample(buffer: AudioBuffer, volume = 1, playbackRate = 1, timeInMs?: number): void {
    this.add(buffer, volume, playbackRate, false, timeInMs === undefined ? this.now : this.positionAt(timeInMs));
  }

  playLoopingSample(id: string, buffer: AudioBuffer, volume = 1, playbackRate = 1, fadeInMs = 0): void {
    if (this.loops.has(id)) return;
    this.loops.set(id, this.add(buffer, volume, playbackRate, true, this.now, (fadeInMs / 1000) * this.sampleRate));
  }

  stopLoopingSample(id: string, fadeOutMs = 0): void {
    const voice = this.loops.get(id);
    if (!voice) return;
    this.loops.delete(id);
    voice.fadeOutFrom = this.fadedIn(voice, this.now);
    voice.fadeOutAt = this.now;
    voice.fadeOut = (fadeOutMs / 1000) * this.sampleRate;
  }

  setLoopingSamplePlaybackRate(id: string, playbackRate: number): void {
    const voice = this.loops.get(id);
    if (voice) voice.nextStep = { at: this.now, step: Math.max(0.01, playbackRate) };
  }

  /** Adds every sound between two positions to `output`, whose first sample is at `origin`. */
  mix(output: StereoSamples, origin: number, from: number, to: number, level: number): void {
    this.voices = this.voices.filter((voice) => this.mixVoice(voice, output, origin, from, to, level));
  }

  private add(
    buffer: AudioBuffer,
    volume: number,
    playbackRate: number,
    loop: boolean,
    start: number,
    fadeIn = 0,
  ): Voice {
    let sides = this.stereo.get(buffer);
    if (!sides) {
      sides = toStereo(Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel)));
      this.stereo.set(buffer, sides);
    }
    const voice: Voice = {
      sides,
      volume: Math.max(0, Math.min(1, volume)),
      step: (Math.max(0.01, playbackRate) * buffer.sampleRate) / this.sampleRate,
      loop,
      start: Math.max(0, start),
      position: 0,
      fadeIn,
      fadeOutAt: Infinity,
      fadeOut: 0,
      fadeOutFrom: 1,
    };
    this.voices.push(voice);
    return voice;
  }

  /** osu! fades its spinner sound in along an OutQuint curve. */
  private fadedIn(voice: Voice, position: number): number {
    if (position >= voice.start + voice.fadeIn) return 1;
    return 1 - (1 - Math.max(0, position - voice.start) / voice.fadeIn) ** 5;
  }

  /** Returns false once the sound is over. */
  private mixVoice(
    voice: Voice,
    output: StereoSamples,
    origin: number,
    from: number,
    to: number,
    level: number,
  ): boolean {
    const [left, right] = voice.sides;
    const { length } = left;
    if (length === 0) return false;
    for (let at = Math.max(from, voice.start); at < to; at++) {
      if (voice.nextStep && at >= voice.nextStep.at) {
        voice.step = voice.nextStep.step;
        voice.nextStep = undefined;
      }
      if (at >= voice.fadeOutAt + voice.fadeOut || (!voice.loop && voice.position >= length)) return false;
      const fade =
        at >= voice.fadeOutAt
          ? voice.fadeOutFrom * (1 - (at - voice.fadeOutAt) / voice.fadeOut)
          : this.fadedIn(voice, at);
      const gain = voice.volume * fade * level;
      const value = resampleAt(left, voice.position, voice.step, voice.loop);
      output[0][at - origin] += value * gain;
      output[1][at - origin] +=
        left === right ? value * gain : resampleAt(right, voice.position, voice.step, voice.loop) * gain;
      voice.position += voice.step;
      if (voice.loop && voice.position >= length) voice.position %= length;
    }
    return true;
  }
}

function songReader(mix: ClipMix, { startMs, rate }: ClipSoundRange): (count: number) => Promise<StereoSamples> {
  const { song, sampleRate } = mix;
  if (!song) return async (count) => [new Float32Array(count), new Float32Array(count)];
  if (mix.keepsPitch) {
    const start = Math.round((startMs / 1000) * sampleRate);
    const stretcher = new SongStretcher(resampledSong(song, sampleRate), start, rate);
    return (count) => stretcher.next(count);
  }
  const source = resampledSong(song, sampleRate, rate);
  let position = Math.round((startMs / 1000 / rate) * sampleRate);
  return async (count) => {
    const sides = await source.read(position, count);
    position += count;
    return sides;
  };
}

/** The song with its hit sounds on top, block by block. */
async function* mixedSound(
  mix: ClipMix,
  range: ClipSoundRange,
  length: number,
  mixer: SampleMixer,
  timeline: Pick<HitSoundTimeline, "advance">,
): AsyncGenerator<StereoSamples> {
  const { sampleRate } = mix;
  const { startMs, rate } = range;
  // Leaves the hit sounds room on top of a song that already peaks at full scale.
  const room = 1 / Math.max(1, mix.music + mix.effects);
  const readSong = songReader(mix, range);
  const block = Math.round(BLOCK_SECONDS * sampleRate);
  const step = Math.round(sampleRate / STEPS_PER_SECOND);
  for (let origin = 0; origin < length; origin += block) {
    const count = Math.min(block, length - origin);
    const song = await readSong(count);
    const sides = song.map((side) => side.map((value) => value * mix.music * room)) as StereoSamples;
    for (let from = origin; from < origin + count; from += step) {
      const to = Math.min(from + step, origin + count);
      // Ask for everything up to the end of this step first, so that a hit inside it can start on time.
      mixer.moveTo(to);
      timeline.advance(startMs + (to / sampleRate) * 1000 * rate);
      mixer.mix(sides, origin, from, to, mix.effects * room);
    }
    yield sides;
  }
}

/**
 * Builds a clip's sound as a WAV file, piece by piece. Every sample is worked out instead of recorded, so nothing
 * depends on how fast the computer is or on what the speakers play.
 */
export async function* clipSoundBlocks(
  mix: ClipMix,
  range: ClipSoundRange,
  hitSounds: (output: HitSoundOutput) => Promise<Pick<HitSoundTimeline, "advance">>,
): AsyncGenerator<ArrayBuffer> {
  const { sampleRate } = mix;
  const { startMs, rate } = range;
  const length = Math.max(1, Math.round(range.seconds * sampleRate));
  const mixer = new SampleMixer(sampleRate, (timeInMs) =>
    Math.round(((timeInMs - startMs) / 1000 / rate) * sampleRate),
  );
  const timeline = await hitSounds(mixer);
  yield pcmWaveHeader(2, sampleRate, length);
  for await (const [left, right] of limitPeaks(mixedSound(mix, range, length, mixer, timeline), sampleRate)) {
    const samples = new Float32Array(left.length * 2);
    for (let index = 0; index < left.length; index++) {
      samples[index * 2] = left[index];
      samples[index * 2 + 1] = right[index];
    }
    yield samples.buffer;
  }
}
