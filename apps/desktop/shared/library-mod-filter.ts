/** Older pickers could require DT and NC together. Such a replay's displayed speed mod is NC. */
export function distinctRequiredSpeedMods(mods: string[]): string[] {
  return mods.includes("NC") && mods.includes("DT") ? mods.filter(mod => mod !== "DT") : mods;
}
