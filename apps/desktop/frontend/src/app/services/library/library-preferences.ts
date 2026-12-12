import { LIBRARY_SORTS, validateLibraryFilter, type LibraryFilter, type LibrarySort } from "../../../../../shared/library-query";
import { compatibleRequiredMods } from "../../../../../shared/library-mod-filter";

export type LibraryRememberSelection = Readonly<Record<"mods" | "player", boolean>>;
export type LibraryRulesBadge = "stable" | "lazer";
type RememberedFilter = Extract<LibraryFilter, { field: keyof LibraryRememberSelection }>;

export interface LibraryPreferences {
  view: "grid" | "list";
  /** All replays, Favourites and collections share the original sort. */
  sort: LibrarySort;
  direction: "asc" | "desc";
  recentSort: LibrarySort;
  recentDirection: "asc" | "desc";
  /** Read from earlier builds. New writes use rememberSelection and rememberedFilters. */
  me?: boolean;
  sidebarShown: boolean;
  rulesBadge: LibraryRulesBadge;
  rememberSelection: LibraryRememberSelection;
  rememberedFilters: RememberedFilter[];
  /** Set once the player saved names or skipped the Library welcome. */
  welcomeSkipped: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readSelections(values: unknown, enabled: LibraryRememberSelection): RememberedFilter[] {
  if (!Array.isArray(values) || (!enabled.mods && !enabled.player)) return [];
  // Keep chip order. An ambiguous duplicate invalidates only that field.
  const candidates = new Map<keyof LibraryRememberSelection, unknown>();
  for (const value of values) {
    const field = record(value).field;
    if ((field === "mods" || field === "player") && enabled[field]) {
      candidates.set(field, candidates.has(field) ? undefined : value);
    }
  }
  const result: RememberedFilter[] = [];
  for (const filter of candidates.values()) {
    if (filter === undefined) continue;
    try { validateLibraryFilter(filter); } catch { continue; }
    // Rebuild from the query's allowed selection properties. The stored object may contain unrelated data.
    if (filter.field === "player") {
      result.push({ field: "player", values: [...filter.values], ...(filter.me ? { me: true } : {}) });
    } else if (filter.field === "mods" && (filter.match === null || filter.match === "any" || filter.match === "all")) {
      const mods = filter.mode === "excludes" || filter.match === "any" ? filter.mods : compatibleRequiredMods(filter.mods);
      result.push({ field: "mods", mode: filter.mode, match: filter.match, mods: [...mods],
        ...(filter.excludedMods ? { excludedMods: [...filter.excludedMods] } : {}) });
    }
  }
  return result;
}

function readSort(value: unknown, fallback: LibrarySort): LibrarySort {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LIBRARY_SORTS, value)
    ? value as LibrarySort : fallback;
}

function readDirection(value: unknown, sort: LibrarySort): "asc" | "desc" {
  return value === "asc" || value === "desc" ? value : LIBRARY_SORTS[sort].direction;
}

export function normalizeLibraryPreferences(value: unknown): LibraryPreferences {
  const saved = record(value);
  const sort = readSort(saved.sort, "pp");
  const recentSort = readSort(saved.recentSort, "date");
  const legacyMe = !Object.prototype.hasOwnProperty.call(saved, "rememberSelection") && saved.me === true;
  const flags = record(saved.rememberSelection);
  const rememberSelection = {
    mods: flags.mods === undefined || flags.mods === true,
    player: flags.player === undefined || flags.player === true,
  };
  return {
    view: saved.view === "list" ? "list" : "grid",
    sort,
    direction: readDirection(saved.direction, sort),
    recentSort,
    recentDirection: readDirection(saved.recentDirection, recentSort),
    sidebarShown: saved.sidebarShown !== false,
    rulesBadge: saved.rulesBadge === "lazer" ? "lazer" : "stable",
    rememberSelection,
    rememberedFilters: legacyMe ? [{ field: "player", values: [], me: true }] : readSelections(saved.rememberedFilters, rememberSelection),
    welcomeSkipped: saved.welcomeSkipped === true,
  };
}
export function readLibraryPreferences(): LibraryPreferences {
  try { return normalizeLibraryPreferences(JSON.parse(window.localStorage.getItem("library-layout") ?? "null")); }
  catch { return normalizeLibraryPreferences(null); }
}
export function saveLibraryPreferences(preferences: LibraryPreferences): void {
  try { window.localStorage.setItem("library-layout", JSON.stringify(normalizeLibraryPreferences(preferences))); }
  catch { /* Unavailable preference storage must not prevent using the library. */ }
}
