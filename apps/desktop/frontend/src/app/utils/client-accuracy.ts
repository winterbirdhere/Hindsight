import type { ReplayAnalysisRuleset } from "@osujs/core";

/**
 * Accuracy in percent with the two decimals its own client shows: stable rounds, lazer cuts off so that only a perfect
 * play reads 100.00. Every screen uses this, so one play never shows two numbers.
 */
export function accuracyPercent(accuracy: number, ruleset: ReplayAnalysisRuleset): number {
  if (ruleset === "stable") return Number((accuracy * 100).toFixed(2));
  // The nudge is far below any real step in accuracy; it only undoes products such as 0.57 * 10000 = 5699.999….
  return Math.floor(accuracy * 10_000 + 1e-6) / 100;
}

export const accuracyText = (accuracy: number, ruleset: ReplayAnalysisRuleset) => accuracyPercent(accuracy, ruleset).toFixed(2);
