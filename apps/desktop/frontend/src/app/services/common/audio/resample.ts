import type { ClipSong, StereoSamples } from "./song-stretch";

/** How many zero crossings of the filter lie on each side of a sample. */
const CROSSINGS = 16;
const STEPS = 512;
/** A Kaiser window this steep keeps unwanted sound about 90 dB down. */
const STEEPNESS = 9;

function bessel(value: number): number {
  let sum = 1;
  let term = 1;
  for (let index = 1; term > sum * 1e-12; index++) {
    term *= (value / (2 * index)) ** 2;
    sum += term;
  }
  return sum;
}

/** One half of a windowed sinc filter. The last entry is zero. */
const FILTER = Float64Array.from({ length: CROSSINGS * STEPS + 2 }, (_, index) => {
  const distance = index / STEPS;
  if (index === 0) return 1;
  if (distance >= CROSSINGS) return 0;
  const window = bessel(STEEPNESS * Math.sqrt(1 - (distance / CROSSINGS) ** 2)) / bessel(STEEPNESS);
  return (Math.sin(Math.PI * distance) / (Math.PI * distance)) * window;
});

/** How many samples on each side one value needs when moving `step` samples at a time. */
export function resampleReach(step: number): number {
  return Math.ceil(CROSSINGS * Math.max(1, step)) + 1;
}

/** The value between samples at `position`. A `step` above 1 also removes sound too high for the faster speed. */
export function resampleAt(samples: Float32Array, position: number, step: number, loop = false): number {
  if (step === 1 && Number.isInteger(position)) return samples[position] ?? 0;
  const { length } = samples;
  const cutoff = Math.min(1, 1 / step);
  const reach = CROSSINGS / cutoff;
  let sum = 0;
  for (let index = Math.ceil(position - reach); index <= position + reach; index++) {
    const sample = loop ? samples[((index % length) + length) % length] : samples[index];
    if (!sample) continue;
    const at = Math.abs(position - index) * cutoff * STEPS;
    const entry = Math.floor(at);
    sum += sample * (FILTER[entry] + (FILTER[entry + 1] - FILTER[entry]) * (at - entry));
  }
  return sum * cutoff;
}

/** The same song at another sample rate. A `speed` other than 1 changes its pitch with it, like a faster record. */
export function resampledSong(song: ClipSong, sampleRate: number, speed = 1): ClipSong {
  const step = (speed * song.sampleRate) / sampleRate;
  if (step === 1) return song;
  const reach = resampleReach(step);
  return {
    sampleRate,
    read: async (from, count) => {
      const first = Math.floor(from * step) - reach;
      const sides = await song.read(first, Math.ceil(count * step) + 2 * reach + 1);
      return sides.map((side) =>
        Float32Array.from({ length: count }, (_, index) => resampleAt(side, (from + index) * step - first, step)),
      ) as StereoSamples;
    },
  };
}
