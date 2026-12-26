import type { StereoSamples } from "./song-stretch";

const FULL_SCALE = 1;
/** The volume starts to dip this long before a peak, and again as long before that while it eases in. */
const REACH_SECONDS = 0.005;

/**
 * Players cut off anything above full scale, which crackles. This turns both sides down smoothly for a few milliseconds
 * around such a peak instead, and passes all other sound on exactly as it is. Every block but the last must cover at
 * least four reaches.
 */
export async function* limitPeaks(
  blocks: AsyncIterable<StereoSamples>,
  sampleRate: number,
): AsyncGenerator<StereoSamples> {
  const reach = Math.round(REACH_SECONDS * sampleRate);
  const easing = easingWeights(reach);
  let before = new Float32Array(2 * reach);
  let waiting: { sides: StereoSamples; cuts: Float32Array } | undefined;
  for await (const sides of blocks) {
    const cuts = cutsFor(sides);
    if (waiting) {
      turnDown(waiting.sides, waiting.cuts, before, cuts, easing);
      yield waiting.sides;
      before = waiting.cuts.slice(-2 * reach);
    }
    waiting = { sides, cuts };
  }
  if (!waiting) return;
  turnDown(waiting.sides, waiting.cuts, before, new Float32Array(0), easing);
  yield waiting.sides;
}

/** A bell shape that adds up to one. */
function easingWeights(reach: number): Float64Array {
  const weights = Float64Array.from(
    { length: 2 * reach + 1 },
    (_, index) => Math.sin((Math.PI * (index + 1)) / (2 * reach + 2)) ** 2,
  );
  const sum = weights.reduce((total, weight) => total + weight, 0);
  return weights.map((weight) => weight / sum);
}

/** How much of its volume each moment has to lose to stay at full scale. */
function cutsFor([left, right]: StereoSamples): Float32Array {
  return left.map((value, index) => {
    const peak = Math.max(Math.abs(value), Math.abs(right[index]));
    return peak > FULL_SCALE ? 1 - FULL_SCALE / peak : 0;
  });
}

function turnDown(
  sides: StereoSamples,
  cuts: Float32Array,
  before: Float32Array,
  after: Float32Array,
  easing: Float64Array,
): void {
  const reach = (easing.length - 1) / 2;
  const near = new Float32Array(cuts.length + 4 * reach);
  near.set(before, 2 * reach - before.length);
  near.set(cuts, 2 * reach);
  near.set(after.subarray(0, 2 * reach), 2 * reach + cuts.length);
  // Hold each cut a reach to both sides, so that easing over the same reach still leaves the peak its full cut.
  const held = new Float32Array(near.length);
  near.forEach((cut, at) => {
    if (cut === 0) return;
    const end = Math.min(near.length, at + reach + 1);
    for (let index = Math.max(0, at - reach); index < end; index++) held[index] = Math.max(held[index], cut);
  });
  const eased = new Float64Array(cuts.length);
  held.forEach((cut, at) => {
    if (cut === 0) return;
    // `held` starts two reaches before the block, and the weights one reach before their middle.
    const first = at - 3 * reach;
    const end = Math.min(easing.length, cuts.length - first);
    for (let index = Math.max(0, -first); index < end; index++) eased[first + index] += cut * easing[index];
  });
  for (const side of sides)
    eased.forEach((cut, index) => {
      if (cut > 0) side[index] *= 1 - cut;
    });
}
