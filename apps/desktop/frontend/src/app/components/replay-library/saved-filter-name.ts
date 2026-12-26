import { LIBRARY_SORTS, type LibraryFilter } from "../../../../../shared/library-query";
import { libraryFiltersKey, type LibraryOrder, type LibrarySavedFilter } from "../../../../../shared/library-saved-filters";
import { FILTER_LABELS, filterSummary, type LibraryCollectionNames } from "./LibraryFilters";
import { formatValue } from "./LibraryFilterValues";

const NAME_LENGTH = 60;
/** Short facts that read as one phrase, in this order: 6★+ HDDT FC. Everything else follows after commas. */
const PHRASE = ["stars", "mods", "result", "grade"];
const range = (min: string | null, max: string | null, unit: string) =>
  min !== null && max !== null ? `${min}–${max}${unit}` : min !== null ? `${min}+${unit}` : `up to ${max}${unit}`;
function numberPart(filter: Extract<LibraryFilter, { min: number | null }> | Extract<LibraryFilter, { op: string }>): string {
  const [min, max] = "op" in filter
    ? [filter.op === "atMost" ? null : filter.a, filter.op === "atLeast" ? null : filter.op === "atMost" ? filter.a : filter.b]
    : [filter.min, filter.max];
  if (filter.field === "miss" && min === null && max === 0) return "no misses";
  const show = (value: number | null) => value === null ? null : formatValue(filter.field, value);
  const low = show(min), high = show(max);
  // A sign sits against its number, a word after a space.
  const sign = filter.field === "stars" ? "★" : filter.field === "acc" ? "%" : "";
  if (sign) return `${filter.field === "stars" && filter.basis === "map" ? "map " : ""}${high === null ? `${low}${sign}+` : range(low, high, sign)}`;
  const unit = { bpm: " BPM", pp: " pp", ur: " UR", miss: max === 1 && min === null ? " miss" : " misses" }[filter.field as string];
  return unit ? range(low, high, unit) : `${FILTER_LABELS[filter.field]} ${filterSummary(filter)}`;
}
function modsPart(filter: Extract<LibraryFilter, { field: "mods" }>): string {
  if (filter.mode === "exactly" && !filter.mods.length) return "No Mod";
  const excluded = filter.mode === "excludes" ? filter.mods : filter.excludedMods ?? [];
  const wanted = filter.mode === "excludes" ? "" : (filter.mode === "exactly" ? "Only " : "") + filter.mods.join(filter.match === "any" ? "/" : "");
  return [wanted, excluded.length ? `no ${excluded.join("/")}` : ""].filter(Boolean).join(" ");
}
function part(filter: LibraryFilter, collections?: LibraryCollectionNames): string {
  if ("op" in filter || "min" in filter) return numberPart(filter);
  if (filter.field === "mods") return modsPart(filter);
  if (filter.field === "collection")
    return collections && filter.values.every((id) => id === "fav" || collections.items.some((item) => item.id === id))
      ? filterSummary(filter, undefined, collections) : FILTER_LABELS.collection;
  if (filter.field === "result" && filter.values[0] === "fc") return "FC";
  if (filter.field === "result" && filter.values[0] !== "unknown") return filterSummary(filter);
  if (filter.field === "grade") return `${filter.values.join("/")} grade`;
  if (filter.field === "mapper") return `by ${filterSummary(filter)}`;
  if (["player", "played", "status", "source"].includes(filter.field)) return filterSummary(filter);
  return `${FILTER_LABELS[filter.field]} ${filterSummary(filter)}`;
}
/** Tells two saved filters with the same filters apart, in the words of the sort menu and its button. */
function orderPart({ sort, direction }: LibraryOrder): string {
  const { label, direction: usual } = LIBRARY_SORTS[sort];
  const word = sort === "date" ? "date" : label.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase());
  return ` by ${word}${direction === usual ? "" : direction === "asc" ? ", low to high" : ", high to low"}`;
}
/** A free name for these filters. The player can keep it or type over it. */
export function suggestedSavedFilterName({ filters, order }: { filters: LibraryFilter[]; order: LibraryOrder }, items: LibrarySavedFilter[], collections?: LibraryCollectionNames): string {
  const key = libraryFiltersKey(filters);
  const ending = items.some((item) => libraryFiltersKey(item.filters) === key) ? orderPart(order) : "", room = NAME_LENGTH - ending.length;
  const phrase = filters.filter((filter) => PHRASE.includes(filter.field)).sort((a, b) => PHRASE.indexOf(a.field) - PHRASE.indexOf(b.field));
  const parts = [phrase.map((filter) => part(filter)).join(" "),
    ...filters.filter((filter) => !PHRASE.includes(filter.field)).map((filter) => part(filter, collections))].filter(Boolean);
  let name = parts[0]?.slice(0, room).trim() ?? "";
  for (const next of parts.slice(1)) if (name.length + 2 + next.length <= room) name += ", " + next;
  name += ending;
  const taken = new Set(items.map((item) => item.name.toLowerCase()));
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} ${n}`;
  return free;
}
