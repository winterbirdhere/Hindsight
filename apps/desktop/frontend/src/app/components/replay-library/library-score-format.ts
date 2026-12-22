import type { LibraryQueryItem } from "../../../../../shared/library-query";
import { REWIND_COLORS as c } from "../../styles/tokens";
import { accuracyPercent } from "../../utils/client-accuracy";

/** An explicit null is an unresolved result, even if a recorded outcome exists.
 * Only older rows omit result and use the former recorded/confirmed combo rule. */
export function libraryPlayResult(item: LibraryQueryItem) {
  if (item.result !== undefined) return item.result;
  if (item.completion === "passed" || item.completion === "failed") return item.completion;
  return item.comboTier === "fc" || item.comboTier === "pfc" ? "passed" : null;
}

export const libraryComboTier = (item: LibraryQueryItem) =>
  libraryPlayResult(item) === "passed" ? item.comboTier ?? "none" : "none";
export const libraryConfirmedFC = (item: LibraryQueryItem) => libraryComboTier(item) !== "none";

export const libraryFailedLabel = "Failed · no pp awarded";
export function libraryResultDescription(item: LibraryQueryItem) {
  const result = libraryPlayResult(item);
  if (!result) return { result: "unknown", evidence: undefined, label: "Unknown", reason: "Missing or conflicting evidence" };
  const evidence = item.result === undefined ? (item.completion === result ? "recorded" : "combo") : item.resultEvidence;
  const label = result === "failed" ? libraryFailedLabel : "Passed";
  const reasons = {
    recorded: "Recorded result",
    score: result === "failed" ? "Saved lazer rank F" : "Saved lazer rank",
    health: "Inferred from 0% life at the end",
    analysis: "Inferred from replay analysis",
    combo: item.comboTier === "pfc" ? "Perfect full combo"
      : item.comboReason === "analysis" ? "Full combo confirmed by replay analysis" : "Full combo confirmed by the score",
  };
  return { result, evidence, label, reason: evidence ? reasons[evidence] : undefined };
}

export function libraryGrade(item: LibraryQueryItem) {
  if (libraryPlayResult(item) === "failed") return "F";
  return item.result !== undefined && item.grade === "F" ? null : item.grade;
}

// The timeline can have a measured peak without enough evidence for earned PP.
// This is a display choice only. Filters, ordering and result evidence use the original fields.
export function libraryPrimaryPp(item: LibraryQueryItem) {
  const peak = libraryPlayResult(item) === "failed" ||
    (item.values.pp === null && item.values.peak !== null && !libraryConfirmedFC(item));
  return { value: peak ? item.values.peak : item.values.pp, peak };
}

/** A past analysis attempt is a hint, never a reason to block a fresh open. */
export function libraryPlaybackHint(item: LibraryQueryItem) {
  if (item.analysis !== "failed" && item.analysis !== "queued") return;
  if (item.analysisError === "Replay has no embedded frames") return { kind: "frames", label: "No replay frames" } as const;
  if (item.analysisError === "Exact beatmap is unavailable in enabled sources") return { kind: "map", label: "Map missing" } as const;
  return undefined;
}

export const libraryGradeColor = (item: LibraryQueryItem | Pick<LibraryQueryItem, "grade" | "mods">) => {
  const grade = ("completion" in item ? libraryGrade(item) : item.grade)?.replace(/H$/, "");
  if (
    (grade === "S" || grade === "SS") &&
    (item.grade?.endsWith("H") || item.mods?.some((m) => m === "HD" || m === "FL"))
  )
    return "#d9e1e8";
  return (
    (
      { SS: "#ffd62d", S: "#ffd62d", A: "#88da20", B: "#4b7bff", C: "#b56cff", D: "#ff5a5a", F: "#c5cad3" } as Record<
        string,
        string
      >
    )[grade ?? ""] ?? c.textTertiary
  );
};
export function libraryNumber(value: number | null | undefined, digits = 0): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? "—"
    : value.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Without its sign, or a dash; the play's own client decides how the last digit is written. */
export function libraryAccuracy({ recordingClient, values: { acc } }: LibraryQueryItem): string {
  return libraryNumber(
    acc === null ? null : accuracyPercent(acc / 100, recordingClient === "lazer" ? "lazer" : "stable"), 2);
}

export function libraryRelativeDate(value: number | null, now = Date.now()) {
  if (value === null || !Number.isFinite(value)) return "—";
  const days = (now - value) / 86400000;
  if (days < 0) return new Date(value).toLocaleDateString();
  if (days < 1 / 24) return "Just now";
  if (days < 1) return `${Math.round(days * 24)}h ago`;
  if (days < 7) return `${Math.round(days)}d ago`;
  if (days < 31) return `${Math.round(days / 7)}w ago`;
  return `${Math.round(days / 30)}mo ago`;
}
