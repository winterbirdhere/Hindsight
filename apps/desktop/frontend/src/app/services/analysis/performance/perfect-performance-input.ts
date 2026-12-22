import { isHitCircle, type Beatmap, type MainHitObject } from "@osujs/core";
import type { PerformanceMode } from "@rewind/osu-performance/types";
import {
  emptyPerformanceStatistics,
  type CumulativePerformanceState,
  type PerformanceJudgement,
  type PerformanceStatistics,
  type ReplayPerformanceInput,
} from "./replay-performance-input";

/** What each result becomes in a perfect play: every judgement hit, every hit a 300. */
const PERFECT_RESULT: Partial<Record<keyof PerformanceStatistics, keyof PerformanceStatistics>> = {
  miss: "great",
  ok: "great",
  meh: "great",
  large_tick_miss: "large_tick_hit",
  small_tick_miss: "small_tick_hit",
  slider_tail_miss: "slider_tail_hit",
};

const endTime = (object: MainHitObject): number => (isHitCircle(object) ? object.hitTime : object.endTime);

/**
 * `fullComboMaxCombo`'s counting rule, one judgement at a time. It is repeated here rather than exported because
 * replay-performance-input.ts is part of the Library's incident identity (tools/library/incident-semantic-identity.json):
 * editing it changes that revision. The spec checks this copy against `fullComboMaxCombo` itself.
 */
function countsTowardFullCombo(event: PerformanceJudgement, mode: PerformanceMode): boolean {
  if (event.combo !== "none") return true;
  return mode === "stable" ? event.result === undefined : event.result === "slider_tail_miss";
}

/**
 * Autoplay's pp input: the same map, mode and mods as this play, with every judgement hit perfectly and a combo that
 * never breaks. One cumulative state per object, at the object's scheduled end, so the live pp ticks as Autoplay
 * plays. It carries no ScoreV1 (as "PP if FC"), so Stable uses its combo-based estimate. Undefined when the play did
 * not complete every object: its judgements then do not describe the whole map.
 */
export function perfectPerformanceInput(
  input: ReplayPerformanceInput,
  events: readonly PerformanceJudgement[],
  beatmap: Beatmap,
): ReplayPerformanceInput | undefined {
  if (!input.fullComboState || beatmap.hitObjects.length === 0) return undefined;
  const byObject: PerformanceJudgement[][] = beatmap.hitObjects.map(() => []);
  for (const event of events) byObject[event.objectIndex]?.push(event);
  const statistics = emptyPerformanceStatistics();
  let combo = 0;
  // The engine needs times in order, and an object can end before an earlier one (a circle inside a slider).
  let time = -Infinity;
  const states: CumulativePerformanceState[] = beatmap.hitObjects.map((object, index) => {
    for (const event of byObject[index]) {
      if (event.result) statistics[PERFECT_RESULT[event.result] ?? event.result]++;
      if (countsTowardFullCombo(event, input.mode)) combo++;
    }
    time = Math.max(time, endTime(object));
    return { time, passedObjects: index + 1, maxCombo: combo, statistics: { ...statistics } };
  });
  const last = states[states.length - 1];
  states.push({ ...last, isFinal: true });
  return { mode: input.mode, mods: input.mods, states, finalReplayTime: last.time, limitations: [], limitationKinds: [] };
}
