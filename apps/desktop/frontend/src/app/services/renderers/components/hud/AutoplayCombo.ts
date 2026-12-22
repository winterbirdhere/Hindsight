import { type Beatmap, isHitCircle, isSlider, type ReplayAnalysisRuleset } from "@osujs/core";

/** One map-time entry per perfect combo increment. Shared by the skinned counter and Flashlight. */
export function autoplayComboTimes(map: Beatmap, ruleset: ReplayAnalysisRuleset): readonly number[] {
  const times: number[] = [];
  const stable = ruleset === "stable";
  for (const object of map.hitObjects) {
    if (isHitCircle(object)) times.push(object.hitTime);
    else if (isSlider(object)) {
      times.push(object.startTime);
      const points = stable ? object.stableCheckPoints ?? object.checkPoints : object.checkPoints;
      for (const point of points) {
        if (stable || point.type !== "LAST_LEGACY_TICK") times.push(point.hitTime);
      }
      // Stable already counted the legacy tick. Lazer awards one final increment at the end.
      if (!stable) times.push(object.endTime);
    } else times.push(object.endTime);
  }
  return times.sort((a, b) => a - b);
}

/** Upper bound includes tied components, even when scrubbing backwards through overlapping objects. */
export function autoplayComboAt(times: readonly number[], time: number) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
