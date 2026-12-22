import type { FullMapPerformance } from "./PerformanceTimelineService";

/**
 * What qualifies a full-map pp value, in the words the performance summary shows. A failed play's partial prefix is
 * expected, so it gets no note there.
 */
export function fullMapPpNotes(performance: FullMapPerformance, failed = false): string[] {
  return [
    performance.withoutRelax && "PP calculated without Relax",
    performance.comboEstimate && "Combo-based estimate",
    performance.partialPrefix && !failed && "Completed objects only",
  ].filter((note): note is string => typeof note === "string");
}
