import { createContext } from "react";
import type { LibraryQueryItem } from "../../../../../shared/library-query";
import { buildFullMapReplayMods } from "../../services/analysis/full-map-analysis-view-model";
import type { LibraryRulesBadge } from "../../services/library/library-preferences";
import { LAZER_RULES_BADGE, type ReplayModBadge } from "../analyzer/ReplayModIcons";

export const LibraryRulesBadgeContext = createContext<LibraryRulesBadge>("stable");

export interface LibraryModDisplay {
  badges: readonly ReplayModBadge[];
  label: string;
  hidden: number;
}

export function libraryModDisplay(
  item: Pick<LibraryQueryItem, "mods" | "recordingClient">,
  rulesBadge: LibraryRulesBadge,
  compact: boolean,
): LibraryModDisplay {
  const recorded = item.mods ?? [];
  // Lazer stores Classic on imported stable scores to represent their original rules.
  const selected = item.recordingClient === "stable"
    ? recorded.filter(mod => !/^(CL|CLASSIC)$/i.test(mod.trim()))
    : recorded;
  const showStable = rulesBadge === "stable" && item.recordingClient === "stable";
  const showLazer = rulesBadge === "lazer" && item.recordingClient === "lazer";
  // Collapse aliases before reserving compact slots, keeping the original list for the accessible description.
  const daycore = selected.some((mod) => /^(DC|DAYCORE)$/i.test(mod.trim()));
  const seen = new Set<string>();
  const visibleMods = selected.filter((mod) => {
    const key = mod.trim().toUpperCase().replace(/^(SV2|SCORE_V2)$/, "V2");
    if (seen.has(key) || (daycore && (key === "HT" || key === "HALF_TIME"))) return false;
    seen.add(key);
    return true;
  });
  const acronyms = showStable ? [...visibleMods, "CL"] : visibleMods;
  const total = acronyms.length + (showLazer ? 1 : 0);
  const overflow = compact && total > 3;
  let visible = acronyms;
  if (overflow) {
    visible = acronyms.slice(0, showLazer ? 1 : 2);
    if (showStable) visible[1] = "CL";
  }
  const badges: ReplayModBadge[] = [...buildFullMapReplayMods(visible)];
  if (showLazer) {
    const classicIndex = badges.findIndex(badge => badge.mod === "CLASSIC");
    badges.splice(classicIndex < 0 ? badges.length : classicIndex, 0, LAZER_RULES_BADGE);
  }
  const description = item.mods === null ? "Unknown" : selected.join(", ") || "None";
  const suffix = showStable ? ". Classic rules from osu!stable" : showLazer ? ". Played on osu!lazer" : "";
  return { badges, label: `Mods: ${description}${suffix}`, hidden: overflow ? total - 2 : 0 };
}
