import type { LazerMod, OsuClassicMod } from "@osujs/core";

const LEGACY_ACRONYMS: Readonly<Record<OsuClassicMod, string>> = {
  TOUCH_DEVICE: "TD",
  NO_FAIL: "NF",
  EASY: "EZ",
  HIDDEN: "HD",
  HARD_ROCK: "HR",
  SUDDEN_DEATH: "SD",
  PERFECT: "PF",
  DOUBLE_TIME: "DT",
  NIGHT_CORE: "NC",
  HALF_TIME: "HT",
  FLASH_LIGHT: "FL",
  AUTO_PLAY: "AT",
  AUTO_PILOT: "AP",
  RELAX: "RX",
  SPUN_OUT: "SO",
  SCORE_V2: "SV2",
};

const nativeToLegacy = new Map<string, readonly OsuClassicMod[]>();
for (const mod of Object.keys(LEGACY_ACRONYMS) as OsuClassicMod[]) nativeToLegacy.set(LEGACY_ACRONYMS[mod], [mod]);
nativeToLegacy.set("NC", ["DOUBLE_TIME", "NIGHT_CORE"]);
nativeToLegacy.set("PF", ["SUDDEN_DEATH", "PERFECT"]);
nativeToLegacy.set("DC", ["HALF_TIME"]);
nativeToLegacy.set("V2", ["SCORE_V2"]);

/** The native list replaces the legacy mask; unsupported acronyms stay in lazerMods. */
export function legacyModsFromLazerMods(lazerMods: readonly LazerMod[]): OsuClassicMod[] {
  return Array.from(new Set(lazerMods.flatMap((mod) => nativeToLegacy.get(mod.acronym.toUpperCase()) ?? [])));
}

export function legacyModDisplayAcronyms(mods: readonly OsuClassicMod[]): string[] {
  const selected = new Set(mods);
  if (selected.has("NIGHT_CORE")) selected.delete("DOUBLE_TIME");
  if (selected.has("PERFECT")) selected.delete("SUDDEN_DEATH");
  return Array.from(selected, (mod) => LEGACY_ACRONYMS[mod]);
}
