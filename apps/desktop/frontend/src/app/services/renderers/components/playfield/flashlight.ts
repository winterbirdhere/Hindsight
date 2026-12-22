import { Beatmap, isHitCircle, ReplayFrame } from "@osujs/core";
import type { AutoplayVisuals } from "./PlayfieldFactory";
import type { Position } from "@osujs/math";
import { findIndexInReplayAtTime, interpolateReplayPosition } from "../../../../utils/replay";
import type { PerformanceJudgement } from "../../../analysis/performance/replay-performance-input";

const centre = { x: 256, y: 192 };

/** Replay-time samples make reverse seeks, pauses and offline renders agree.
 * Easing.Out follows a moving cursor. Sampling at t - delay would just translate its path. */
export function flashlightPosition(frames: readonly ReplayFrame[], time: number, delay: number): Position {
  if (!frames.length || !Number.isFinite(time) || time < frames[0].time || !(delay > 0)) return centre;
  const step = 8;
  // After six delay periods the weight of earlier positions is below 0.00001.
  const start = Math.max(frames[0].time, Math.floor(time / step) * step - 6 * delay);
  let index = Math.max(0, findIndexInReplayAtTime(frames, start));
  let x = centre.x,
    y = centre.y;
  let previous = start;
  for (let sample = start; ; sample = Math.min(time, (Math.floor(sample / step) + 1) * step)) {
    while (index + 1 < frames.length && frames[index + 1].time <= sample) index++;
    const current = frames[index],
      next = frames[index + 1];
    const target = next ? interpolateReplayPosition(current, next, sample) : current.position;
    const amount = Math.min((sample - previous) / delay, 1);
    const weight = sample === start ? 1 : amount * (2 - amount);
    x += (target.x - x) * weight;
    y += (target.y - y) * weight;
    if (sample >= time || sample + step === sample) return { x, y };
    previous = sample;
  }
}

type RadiusChange = { time: number; from: number; to: number; duration: number };
function valueAt(change: RadiusChange, time: number) {
  const progress = Math.min(1, Math.max(0, (time - change.time) / change.duration));
  return change.from + (change.to - change.from) * progress;
}

/** A perfect play never resets, so only the first two light thresholds matter. */
export function autoplayLightEvents({ comboTimes }: AutoplayVisuals) {
  return comboTimes.slice(0, 200).map(time => ({ time, combo: "increment" as const }));
}

/** Prepare just the combo thresholds and break edges, once per replay and ruleset. */
export function flashlightRadiusAt(
  map: Beatmap,
  events: readonly Pick<PerformanceJudgement, "time" | "combo">[],
  native: boolean,
) {
  const options = map.lazerModSettings.flashlight;
  const normal = 125 * (options?.sizeMultiplier ?? 1);
  const changes: { time: number; factor?: number; breaks?: number }[] = [];
  if (options?.comboBasedSize !== false) {
    let combo = 0;
    for (const event of events) {
      if (event.combo === "none") continue;
      const prior = combo;
      combo = event.combo === "reset" ? 0 : combo + 1;
      if (combo === 100 || combo === 200 || (!combo && prior >= 100))
        changes.push({ time: event.time, factor: combo >= 200 ? 0.625 : combo >= 100 ? 0.8125 : 1 });
    }
  }
  for (const { startTime, endTime } of map.breakPeriods) {
    if (endTime - startTime < 650) continue;
    changes.push({ time: startTime, breaks: 1 }, { time: endTime - (native ? 325 : 0), breaks: -1 });
  }
  const first = map.hitObjects[0];
  let inBreak = first ? 1 : 0;
  if (first) {
    const start = isHitCircle(first) ? first.hitTime : first.startTime;
    changes.push({ time: start - Math.max(2000, start - first.spawnTime), breaks: -1 });
    const end = map.hitObjects.reduce((last, o) => Math.max(last, isHitCircle(o) ? o.hitTime : o.endTime), start);
    changes.push({ time: end, breaks: 1 });
  }
  let comboScale = 1;
  const initial = inBreak ? 2.5 : 1;
  const keys: RadiusChange[] = [];
  for (const change of changes.sort((a, b) => a.time - b.time)) {
    inBreak += change.breaks ?? 0;
    comboScale = change.factor ?? comboScale;
    const target = inBreak > 0 ? 2.5 : comboScale;
    const previous = keys[keys.length - 1];
    if (target === (previous?.to ?? initial)) continue;
    const from = previous ? valueAt(previous, change.time) : initial;
    const duration = native ? 800 : Math.max(1, (Math.abs(target - from) * 1000) / 1.875);
    keys.push({ time: change.time, from, to: target, duration });
  }
  return (time: number) => {
    let lo = 0,
      hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (keys[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    return normal * (lo ? valueAt(keys[lo - 1], time) : initial);
  };
}

/** Black alpha from the illuminated centre to the fully obscured area. */
export function flashlightOpacity(distanceInRadii: number) {
  const x = Math.min(1, Math.max(0, (distanceInRadii - 1) / 0.4));
  return x * x * (3 - 2 * x);
}
