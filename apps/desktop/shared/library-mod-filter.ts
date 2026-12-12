import { parseLibraryQueryText } from "./library-query";

// osu!standard 2026.730.0, ModUtils.CheckCompatibleSet. Each pair is listed once.
// Include the extra acronyms available via typed queries and remembered filters.
// Recheck these pairs against ModUtils.CheckCompatibleSet when upgrading the ruleset.
const incompatible: Record<string, readonly string[]> = {
  EZ: ["HR", "AC", "DA"],
  NF: ["SD", "PF", "AC", "CN"],
  HT: ["DC", "DT", "NC", "WU", "WD", "AS"],
  DC: ["DT", "NC", "WU", "WD", "AS"],
  HR: ["DA", "MR"],
  SD: ["PF", "TP", "CN"],
  PF: ["AC", "CN"],
  DT: ["NC", "WU", "WD", "AS"],
  NC: ["WU", "WD", "AS"],
  HD: ["TC", "SI", "AD", "FR", "DP"],
  TC: ["TP", "SI", "GR", "DF", "DP"],
  FL: ["BL", "BM"],
  ST: ["TP", "CL"],
  AC: ["CN"],
  TP: ["DA", "RD", "SO", "AD", "DP"],
  AL: ["SG", "AT", "CN", "RX"],
  SG: ["AT", "CN", "RX"],
  AT: ["CN", "RX", "AP", "SO", "MG", "RP", "AS", "TD"],
  CN: ["RX", "AP", "SO", "MG", "RP", "AS", "TD"],
  RX: ["AP", "MG"],
  AP: ["SO", "MG", "RP", "TD"],
  TR: ["WG", "MG", "RP", "FR", "DP"],
  WG: ["MG", "RP", "DP"],
  SI: ["GR", "DF", "AD", "DP"],
  GR: ["DF", "AD", "DP"],
  DF: ["AD", "DP"],
  WU: ["WD", "AS"],
  WD: ["AS"],
  BR: ["BU"],
  AD: ["FR"],
  NS: ["BM"],
  MG: ["RP", "BU", "DP"],
  RP: ["BU", "DP"],
  FR: ["DP"],
  BM: ["TD"],
};

export function conflictingMod(candidate: string, required: readonly string[]): string | undefined {
  return required.find(mod => incompatible[candidate]?.includes(mod) || incompatible[mod]?.includes(candidate));
}

export function requiredModsConflict(mods: readonly string[]): string | undefined {
  for (const [i, mod] of mods.entries()) {
    const other = conflictingMod(mod, mods.slice(i + 1));
    if (other) return `${mod} and ${other} cannot be required together.`;
  }
  return undefined;
}

/** Older saved filters could require conflicting mods. Prefer the displayed
 * legacy variant, then retain compatible choices in their original order. */
export function compatibleRequiredMods(mods: string[]): string[] {
  const result: string[] = [];
  for (const mod of mods) {
    if ((mod === "DT" && mods.includes("NC")) || (mod === "SD" && mods.includes("PF"))) continue;
    if (!conflictingMod(mod, result)) result.push(mod);
  }
  return result;
}

/** Check user edits before publishing. Keep the underlying query reader and recorded evidence lossless. */
export function parseLibraryFilterInput(text: string, options?: { strict?: boolean }) {
  const parsed = parseLibraryQueryText(text, options);
  for (const filter of parsed.filters ?? []) {
    if (filter.field !== "mods" || filter.mode === "excludes") continue;
    if (filter.match !== "any") {
      const conflict = requiredModsConflict(filter.mods);
      if (conflict) throw new Error(`${conflict} Remove one or use mods:includes-any(${filter.mods.join(",")}).`);
    }
    if (filter.mods.includes("PF") && filter.excludedMods?.includes("SD")) {
      throw new Error("Excluding SD also excludes PF. Remove SD from the exclusions to include PF.");
    }
  }
  return parsed;
}
