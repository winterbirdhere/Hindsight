import { LIBRARY_SORTS, type LibraryFilter, type LibraryQuery, type LibrarySort } from "./library-query";

export interface LibraryOrder {
  sort: LibrarySort;
  direction: "asc" | "desc";
}
/** Named Library filters with their sort. Search text is never part of it. */
export interface LibrarySavedFilter {
  id: string;
  name: string;
  filters: LibraryFilter[];
  /** Missing in ones saved before sorts were kept. They open in the shared sort until they are updated. */
  order?: LibraryOrder;
}
export type LibrarySavedView = Pick<LibrarySavedFilter, "filters" | "order">;
export interface LibrarySavedFilterList {
  items: LibrarySavedFilter[];
}
export type LibrarySavedFilterRequest =
  | { method: "saved-filters" }
  | { method: "saved-filter-create"; name: string; filters: LibraryFilter[]; order: LibraryOrder }
  | { method: "saved-filter-rename"; id: string; name: string }
  | { method: "saved-filter-update"; id: string; filters: LibraryFilter[]; order: LibraryOrder }
  | { method: "saved-filter-delete"; id: string };
export const LIBRARY_SAVED_FILTER_LIMIT = 50;
export const LIBRARY_SAVED_FILTER_NAME_LIMIT = 256;

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, canonical(item)]),
      )
    : value;
/** Equal for the same filters with the same values, whatever order they were picked in. */
export function libraryFiltersKey(filters: LibraryFilter[] = []): string {
  return JSON.stringify(canonical(filters
    .map((filter) => {
      if (filter.field === "mods")
        return { ...filter, mods: [...filter.mods].sort(), ...(filter.excludedMods ? { excludedMods: [...filter.excludedMods].sort() } : {}) };
      if (!("values" in filter)) return filter;
      // An unticked Me and no Me at all are the same Player filter.
      return { ...filter, values: [...filter.values].sort(), ...(filter.field === "player" ? { me: filter.me || undefined } : {}) };
    })
    .sort((a, b) => a.field.localeCompare(b.field))));
}
/** Equal when both would list the same replays in the same order. */
export function savedFilterKey({ filters, order }: LibrarySavedView): string {
  return JSON.stringify([libraryFiltersKey(filters), order?.sort, order?.direction]);
}
/** What saving this query would keep. */
export function savedViewOf(query: LibraryQuery): LibrarySavedView & { order: LibraryOrder } {
  const sort = query.sort ?? "pp";
  return { filters: query.filters ?? [], order: { sort, direction: query.direction ?? LIBRARY_SORTS[sort].direction } };
}
export function matchingSavedFilter(items: LibrarySavedFilter[], view: LibrarySavedView, exceptId?: string): LibrarySavedFilter | undefined {
  if (!view.filters.length) return undefined;
  const key = savedFilterKey(view);
  return items.find((item) => item.id !== exceptId && savedFilterKey(item) === key);
}
/** Why this name can't be used, in the words shown to the player. */
export function savedFilterNameProblem(name: string, items: LibrarySavedFilter[], exceptId?: string): string | undefined {
  const wanted = name.trim();
  if (!wanted) return "Enter a name.";
  if (wanted.length > LIBRARY_SAVED_FILTER_NAME_LIMIT) return "Use 256 characters or fewer.";
  if (items.some((item) => item.id !== exceptId && item.name.toLowerCase() === wanted.toLowerCase()))
    return "You already have a saved filter with this name.";
  return undefined;
}
