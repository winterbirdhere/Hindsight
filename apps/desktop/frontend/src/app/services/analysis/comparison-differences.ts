import type { HitObjectJudgement, SliderBreak } from "@osujs/core";
import type { ReplayComparisonResult } from "./replay-comparison";

const priority = { Miss: 0, "Slider break": 1, Judgement: 2, Coverage: 3, Timing: 4 };
const verdictLabels = { GREAT: "300", OK: "100", MEH: "50", MISS: "Miss" };

export interface ComparisonDifference {
  readonly id: string;
  /** Seek target in beatmap milliseconds, independent of playback speed. */
  readonly time: number;
  readonly kind: keyof typeof priority;
  readonly a: string;
  readonly b: string;
}

function outcome(event: HitObjectJudgement | undefined): string {
  if (!event) return "No judgement";
  return verdictLabels[event.verdict] + (event.isSliderHead ? " · head" : "");
}

function breakOutcome(event: SliderBreak | undefined): string {
  if (!event) return "No break recorded";
  const part = event.componentType.toLowerCase();
  // Native checkpoint numbers include repeats. Do not call checkpoint 3 the third tick.
  const checkpoint = /\/(\d+)$/.exec(event.componentId);
  const stable = /\/STABLE\/(?:TICK|REPEAT)\/(\d+)\/(\d+)$/.exec(event.componentId);
  if (event.componentType === "HEAD") return "Break · head";
  if (stable) return `Break · ${part} ${Number(stable[2]) + 1} in span ${Number(stable[1]) + 1}`;
  if (checkpoint) return `Break · ${part} at checkpoint ${Number(checkpoint[1]) + 1}`;
  return `Break · ${part} (${event.componentId})`;
}

function playedOffset(offset: number | null, rate: number | null): number | undefined {
  if (offset === null || rate === null || !Number.isFinite(rate) || rate <= 0) return undefined;
  const value = offset / rate;
  return Number.isFinite(value) ? value : undefined;
}

function timingLabel(offset: number): string {
  if (offset === 0) return "On time";
  const magnitude = Math.abs(offset);
  const ms = magnitude < 0.1 ? "<0.1" : String(Number(magnitude.toFixed(1)));
  return `${ms} ms ${offset < 0 ? "early" : "late"}`;
}

/**
 * Index seekable changes only. Max combo is a whole-play summary with no
 * timestamp. Stable exposes explicit combo breaks at individual components.
 * Timing is opt-in, with an inclusive threshold in played milliseconds.
 */
export function comparisonDifferences(
  result: ReplayComparisonResult,
  timingThresholdMs?: number,
): readonly ComparisonDifference[] {
  const { canCompare, primaryRate, secondaryRate } = result.compatibility;
  if (!canCompare) return [];
  const rows: ComparisonDifference[] = [];
  // Equal map offsets can differ in played time, so start with all joined objects.
  for (const joined of result.joinedJudgements) {
    const { primary, secondary, hitObjectId } = joined;
    const time = [primary?.objectTime ?? primary?.time, secondary?.objectTime ?? secondary?.time].find(
      (value): value is number => value !== undefined && Number.isFinite(value),
    );
    if (time === undefined) continue;
    const id = `object:${hitObjectId}`;
    if (!primary || !secondary || primary.verdict !== secondary.verdict) {
      const kind = !primary || !secondary
        ? "Coverage"
        : primary.verdict === "MISS" || secondary.verdict === "MISS"
        ? "Miss"
        : "Judgement";
      rows.push({ id, time, kind, a: outcome(primary), b: outcome(secondary) });
      continue;
    }

    // retrieveEvents marks circles with false and scoring heads with true.
    // Slider parents and spinners resolve at completion. Their resolution
    // offsets cannot be interpreted as tap timing.
    if (
      timingThresholdMs === undefined ||
      !Number.isFinite(timingThresholdMs) ||
      timingThresholdMs < 0 ||
      primary.verdict === "MISS" ||
      primary.isSliderHead === undefined ||
      primary.isSliderHead !== secondary.isSliderHead
    ) continue;
    const a = playedOffset(joined.primaryTimingOffsetMs, primaryRate);
    const b = playedOffset(joined.secondaryTimingOffsetMs, secondaryRate);
    if (a === undefined || b === undefined || a === b || Math.abs(a - b) < timingThresholdMs) continue;
    rows.push({
      id,
      time,
      kind: "Timing",
      a: `${outcome(primary)} · ${timingLabel(a)}`,
      b: `${outcome(secondary)} · ${timingLabel(b)}`,
    });
  }

  if (result.ruleset === "stable") {
    for (const joined of result.joinedSliderBreaks) {
      const { primary, secondary } = joined;
      // Two resolutions of the same break are not a change in combo outcome.
      if (primary && secondary) continue;
      const event = primary ?? secondary;
      if (!event || !Number.isFinite(event.judgementTime)) continue;
      rows.push({
        id: `break:${joined.id}`,
        time: event.judgementTime,
        kind: "Slider break",
        a: breakOutcome(primary),
        b: breakOutcome(secondary),
      });
    }
  }
  return rows.sort(
    (a, b) =>
      a.time - b.time ||
      priority[a.kind] - priority[b.kind] ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
