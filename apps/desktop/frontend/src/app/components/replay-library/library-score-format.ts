import type { LibraryQueryItem } from "../../../../../shared/library-query";
import { REWIND_COLORS as c } from "../../styles/tokens";

export const libraryConfirmedFC = (item: LibraryQueryItem) => item.comboTier === "pfc" || item.comboTier === "fc";

// The timeline can have a measured peak without enough evidence for earned PP.
// This is a display choice only. Filters, ordering and result evidence use the original fields.
export function libraryPrimaryPp(item: LibraryQueryItem) {
  const peak = item.completion === "failed" ||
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

export const libraryGradeColor = (item: Pick<LibraryQueryItem, "grade" | "mods">) => {
  const grade = item.grade?.replace(/H$/, "");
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
