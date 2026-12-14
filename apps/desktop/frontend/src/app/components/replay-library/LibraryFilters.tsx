import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { FULL_MAP_MOD_ICONS, LAZER_RULES_BADGE_ICON } from "../../../assets/full-map-mod-icons";
import {
  LIBRARY_FILTER_FIELDS,
  formatLibraryQueryText,
  validateLibraryFilter,
  type LibraryFilter,
  type LibraryFilterField,
  type LibraryFacetPage,
} from "../../../../../shared/library-query";
import { parseLibraryFilterInput } from "../../../../../shared/library-mod-filter";
import type { ReplayLibraryViewProps } from "./library-view-types";
import { ANALYSIS_LABELS, REVIEW_LABELS, SOURCE_LABELS } from "./library-view-types";
import { LibraryButton, LibraryIcon, LibraryPopover } from "./library-view-controls";
import { LibraryChoiceFilterEditor, formatLibraryModsSummary } from "./LibraryChoiceFilterEditor";
import { LibraryNumericFilterEditor, libraryValueSummary } from "./LibraryFilterValues";
import { useLibraryFilterDateOptions } from "./library-filter-date-options";
import { libraryQueryErrorCode } from "../../services/library/library-query-client";

// Only user edits enter this queue. Closing flushes; unmounting cancels.
function useFilterPublication<T>(publish: (value: T) => void) {
  const latest = useRef(publish);
  latest.current = publish;
  const mounted = useRef(true);
  const pending = useRef<{ value: T } | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    pending.current = undefined;
  }, []);
  const flush = useCallback(() => {
    const next = pending.current;
    cancel();
    if (next && mounted.current) latest.current(next.value);
  }, [cancel]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; cancel(); };
  }, [cancel]);
  return { cancel, flush, queue(value: T, typed = false) {
    if (!mounted.current) return;
    cancel();
    pending.current = { value };
    if (typed) timer.current = setTimeout(flush, 250);
    else flush();
  } };
}

function filterValue(draft: LibraryFilter): LibraryFilter | null {
  if ("values" in draft && !draft.values.length && draft.field !== "grade" && !(draft.field === "player" && draft.me)) return null;
  if ("min" in draft && draft.min === null && draft.max === null) return null;
  if (draft.field === "mods" && draft.mode !== "exactly" && !draft.mods.length && !draft.excludedMods?.length) return null;
  validateLibraryFilter(draft);
  return draft;
}

function replaceFilter(query: Props["query"], field: LibraryFilterField, filter: LibraryFilter | null) {
  const filters = (query.filters ?? []).flatMap(current => current.field === field ? filter ? [filter] : [] : [current]);
  if (filter && !query.filters?.some(current => current.field === field)) filters.push(filter);
  return filters;
}

export const FILTER_LABELS: Record<LibraryFilterField, string> = {
  stars: "Star rating",
  mods: "Mods",
  acc: "Accuracy",
  miss: "Misses",
  pp: "PP",
  played: "Date played",
  bpm: "BPM",
  len: "Length",
  status: "Ranked status",
  mapper: "Mapper",
  grade: "Grade",
  result: "Result",
  submission: "Score submission",
  player: "Player",
  playedon: "Played on",
  ur: "UR",
  bias: "Timing bias",
  source: "Source",
  collection: "Collection",
  review: "Review state",
  astate: "Analysis state",
};
export const FILTER_DIRECTORY_DESCRIPTION = `${LIBRARY_FILTER_FIELDS.length} filters for beatmap, replay, analysis and library`;
const staticFacets: Partial<Record<LibraryFilterField, string[]>> = {
  source: ["stable", "replays", "lazer", "imported"],
  grade: ["SS", "S", "A", "B", "C", "D", "F"],
  result: ["all", "passed", "fc", "pfc", "failed", "unknown"],
  submission: ["all", "online", "offline", "unknown"],
  playedon: ["stable", "lazer", "unknown"],
  review: ["not-reviewed", "reviewed", "needs-another-look"],
  astate: ["analysed", "none", "active", "failed"],
  status: ["ranked", "loved", "qualified", "approved", "pending", "wip", "graveyard"],
};
const FILTER_GROUPS: { label: string; fields: LibraryFilterField[] }[] = [
  { label: "Beatmap", fields: ["stars", "bpm", "len", "status", "mapper"] },
  { label: "Replay", fields: ["mods", "acc", "miss", "pp", "grade", "result", "submission", "player", "playedon", "played"] },
  { label: "Analysis", fields: ["ur", "bias"] },
  { label: "Library", fields: ["source", "collection", "review", "astate"] },
];
const COMMON: readonly LibraryFilterField[] = ["stars", "mods", "acc", "pp", "result", "grade", "played", "player"];
const MORE_GROUPS = FILTER_GROUPS.map(group => ({
  label: group.label, fields: group.fields.filter(field => !COMMON.includes(field)),
}));
const MORE_FIELDS = MORE_GROUPS.flatMap(group => group.fields);
const moreStorageKey = "hindsight.library.filters.more";
let moreWithoutStorage: boolean | undefined;

function readMoreFilters(): boolean {
  if (moreWithoutStorage !== undefined) return moreWithoutStorage;
  try {
    return window.sessionStorage.getItem(moreStorageKey) === "true";
  } catch {
    return false;
  }
}

const filterCopy: Record<LibraryFilterField, { description: string; help: string }> = {
  stars: { description: "replay or map stars", help: "" },
  bpm: { description: "beats per minute, rate included", help: "Includes rate changes: 180 BPM with DT counts as 270." },
  len: { description: "drain time, rate included", help: "Type minutes and seconds, like 3:30." },
  status: { description: "ranked, loved, qualified, graveyard", help: "The beatmap’s status on osu!." },
  mapper: { description: "who made the beatmap", help: "Pick one or more mappers." },
  mods: { description: "require or exclude mods", help: "DT and NC match separately. Choose No other mods to match just your selection." },
  acc: { description: "at least, at most or between", help: "Accuracy as shown on the result screen." },
  miss: { description: "none, at most or a range", help: "Zero misses can still include slider breaks. For full combos, use Result." },
  pp: { description: "performance points", help: "Only earned PP counts. Failed plays and plays with only a peak value are excluded." },
  grade: { description: "SS to D, F for failed", help: "The same choice as the Grade buttons beside Source." },
  result: { description: "passed, FC, PFC, failed", help: "Passed can include misses and combo breaks. FC includes PFC, and both count as Passed." },
  submission: { description: "online, offline, unknown", help: "Online scores have a saved online score ID." },
  player: { description: "who played, or Me", help: "Me matches every name you’ve listed. Other players stay separate." },
  playedon: { description: "stable, lazer, unknown", help: "The client that recorded the play, not where Hindsight found it." },
  played: { description: "today, last week, a range", help: "When the replay was set." },
  ur: { description: "tap timing spread", help: "Lower is steadier. Unanalysed replays don’t match." },
  bias: { description: "early or late on average", help: "Negative is early, positive is late. Unanalysed replays don’t match." },
  source: { description: "where Hindsight found it", help: "Where Hindsight found the replay." },
  collection: { description: "saved to a collection", help: "Replays saved to a collection." },
  review: { description: "reviewed or not", help: "Whether you’ve marked the replay as reviewed." },
  astate: { description: "analysed, queued, failed", help: "Choosing a state only filters. It doesn’t start analysis." },
};
const numericFields: LibraryFilterField[] = ["stars", "bpm", "len", "pp", "bias", "acc", "miss", "ur", "played"];
export function libraryFilterSuggestions(text: string): LibraryFilterField[] {
  if (!text.trim()) return ["stars", "mods", "acc", "miss", "pp", "played"];
  return LIBRARY_FILTER_FIELDS.filter((field) => searchWords(text).some((word) => suggestsField(word, field))).slice(
    0,
    4,
  );
}
// Keep quoted phrases intact: choosing a field consumes its matched words only.
function searchWords(text: string): string[] {
  return text.match(/"(?:\\.|[^"\\])*(?:"|$)|[^\s]+/g) ?? [];
}
function suggestsField(word: string, field: LibraryFilterField): boolean {
  const term = word.toLowerCase();
  return term.length >= 2 && !term.includes('"') && matchesFilterTerm(term, field);
}
function matchesFilterTerm(term: string, field: LibraryFilterField): boolean {
  return (
    FILTER_LABELS[field].toLowerCase().includes(term) ||
    field.startsWith(term) ||
    (field === "result" && ["fc", "pfc", "passed", "failed", "unknown"].includes(term)) ||
    (field === "submission" && ["online status", "offline", "unknown", "submitted", "status"].some(alias => alias.startsWith(term)))
  );
}
export function librarySearchWithoutFieldWords(text: string, field: LibraryFilterField): string {
  return searchWords(text)
    .filter((word) => !suggestsField(word, field))
    .join(" ");
}
function facetLabel(field: LibraryFilterField, value: string): string {
  if (field === "submission")
    return ({ all: "All", online: "Online", offline: "Offline", unknown: "Unknown" } as Record<string, string>)[value] ?? value;
  if (field === "result")
    return (
      ({ all: "All", passed: "Passed", fc: "FC (includes PFC)", pfc: "PFC", failed: "Failed", unknown: "Unknown" } as Record<string, string>)[
        value
      ] ?? value
    );
  if (field === "playedon")
    return ({ stable: "Stable", lazer: "Lazer", unknown: "Unknown" } as Record<string, string>)[value] ?? value;
  if (field === "source") return SOURCE_LABELS[value as keyof typeof SOURCE_LABELS] ?? value;
  if (field === "review") return REVIEW_LABELS[value as keyof typeof REVIEW_LABELS] ?? value;
  if (field === "status") return value === "wip" ? "WIP" : value.charAt(0).toUpperCase() + value.slice(1);
  if (field === "astate")
    return value === "active"
      ? "Queued / analysing / paused"
      : ANALYSIS_LABELS[value as keyof typeof ANALYSIS_LABELS] ?? value;
  return value;
}
function filterSummary(filter: LibraryFilter, myNames?: string[]): string {
  if (filter.field === "player")
    return [
        ...(filter.me ? [myNames?.length === 0 ? "Me · no names" : "Me"] : []),
        ...filter.values.map((name) => (name.toLowerCase() === "me" ? '"me"' : name)),
      ].join(", ") || "None";
  if ("values" in filter)
    return filter.values.map(value => facetLabel(filter.field, value)).join(", ") || "None";
  return filter.field === "mods" ? formatLibraryModsSummary(filter) : libraryValueSummary(filter);
}
export function libraryFilterLabel(filter: LibraryFilter, myNames?: string[]): string {
  return `${FILTER_LABELS[filter.field]}: ${filterSummary(filter, myNames)}`;
}
type Props = Pick<
  ReplayLibraryViewProps,
  "query" | "page" | "collections" | "scopeCounts" | "scopeCountsRevision" | "loading" | "updating" | "resultsUnavailable" |
  "onQueryChange" | "onPreview" | "onFacets" | "myNames" | "onSaveMyNames" | "onRefreshFilterPage" | "onReadFilterDatePage" |
  "rememberSelection" | "onRememberSelectionChange" | "rulesBadge" | "onRulesBadgeChange"
> & {
  sources?: ReplayLibraryViewProps["sources"];
  anchor: HTMLElement;
  placementAnchor?: HTMLElement | null;
  initialField?: LibraryFilterField;
  onClose(restoreFocus?: boolean): void;
};
export function LibraryFilters({
  query, page, scopeCounts, scopeCountsRevision, loading, updating, resultsUnavailable, sources, collections, onQueryChange, onFacets, onRefreshFilterPage,
  myNames, onSaveMyNames, onReadFilterDatePage, rememberSelection, onRememberSelectionChange,
  rulesBadge = "stable", onRulesBadgeChange, anchor, placementAnchor, initialField, onClose,
}: Props) {
  const rulesBadgeLabelId = useId();
  const [field, setField] = useState<LibraryFilterField | null>(initialField ?? null);
  const [find, setFind] = useState("");
  const [directoryFind, setDirectoryFind] = useState("");
  const [moreOpen, setMoreOpen] = useState(readMoreFilters);
  const toggleMore = () => {
    const next = !moreOpen;
    setMoreOpen(next);
    try {
      window.sessionStorage.setItem(moreStorageKey, String(next));
      moreWithoutStorage = undefined;
    } catch {
      // The renderer can retain the disclosure for its lifetime if storage is disabled.
      moreWithoutStorage = next;
    }
  };
  const [managingNames, setManagingNames] = useState(false);
  const namesOwner = useRef({ mounted: true, editor: 0, request: 0 });
  useEffect(() => {
    const owner = namesOwner.current;
    owner.mounted = true;
    return () => { owner.mounted = false; owner.editor++; };
  }, []);
  const manageNames = (open: boolean) => {
    namesOwner.current.editor++;
    setManagingNames(open);
  };
  const [savedNames, setSavedNames] = useState(myNames?.names ?? []);
  useEffect(() => {
    const next = myNames?.names ?? [];
    setSavedNames(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, [myNames?.names]);

  const active = query.filters?.find(filter => filter.field === field) ?? null;
  const activeKey = JSON.stringify([field, active]);
  const [pending, setPending] = useState<{ base: string; value: LibraryFilter | null } | null>(null);
  const draft = pending?.base === activeKey ? pending.value : active;
  useLayoutEffect(() => { setPending(null); }, [activeKey]);
  const apply = (value: LibraryFilter | null) => {
    if (!field || (value && value.field !== field)) return;
    const next = value && filterValue(value);
    if (JSON.stringify(next) === JSON.stringify(draft)) return;
    namesOwner.current.editor++;
    setPending({ base: activeKey, value: next });
    onQueryChange({ ...query, filters: replaceFilter(query, field, next), cursor: undefined });
  };
  const currentEdit = useRef({ apply, draft });
  currentEdit.current = { apply, draft };

  const editor = useRef<HTMLDivElement>(null);
  const directory = useRef<HTMLDivElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const returnField = useRef<LibraryFilterField | null>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const clearFocus = useRef(false);
  const choose = (next: LibraryFilterField) => {
    namesOwner.current.editor++;
    setPending(null);
    setField(next);
    setFind("");
  };
  const entry = useRef({ anchor, initialField });
  useLayoutEffect(() => {
    if (entry.current.anchor === anchor && entry.current.initialField === initialField) return;
    entry.current = { anchor, initialField };
    namesOwner.current.editor++;
    setManagingNames(false);
    setPending(null);
    setField(initialField ?? null);
    setFind("");
    setDirectoryFind("");
  }, [anchor, initialField]);
  const back = () => {
    if (managingNames) { manageNames(false); return; }
    if (!field) { onClose(true); return; }
    namesOwner.current.editor++;
    returnField.current = field;
    setPending(null);
    setField(null);
    setFind("");
  };
  useEffect(() => {
    if (managingNames) return;
    if (field) {
      const body = editor.current;
      const target = body?.querySelector<HTMLElement>("[data-initial-focus]") ??
        body?.querySelector<HTMLElement>("input[type=radio]:checked,button[role=radio][aria-checked=true]") ??
        body?.querySelector<HTMLElement>("input:not(:disabled),button:not(:disabled),summary");
      target?.focus({ preventScroll: true });
    } else {
      const previous = returnField.current;
      returnField.current = null;
      const row = previous && (directory.current?.querySelector<HTMLElement>(`[data-field="${previous}"]`) ??
        directory.current?.querySelector<HTMLElement>(".lib-filter-disclosure"));
      (row || directoryInput.current)?.focus();
    }
  }, [field, managingNames]);
  useLayoutEffect(() => {
    if (!draft && clearFocus.current) {
      clearFocus.current = false;
      doneButton.current?.focus();
    }
  }, [draft]);

  const readsFacets = !!field && field !== "mods" && !numericFields.includes(field);
  const [facets, setFacets] = useState<{ value: string; label?: string; parentLabel?: string | null; count?: number }[]>([]);
  const [facetNext, setFacetNext] = useState<string | undefined>();
  const [facetLoading, setFacetLoading] = useState(false);
  const [facetError, setFacetError] = useState<unknown>();
  const relativeDate = query.filters?.some(filter => filter.field === "played" && filter.preset !== "custom") === true;
  const [localDay, setLocalDay] = useState(() => new Date().toDateString());
  const dayPage = useRef<{ day: string; stale?: Props["page"] }>({ day: localDay, stale: relativeDate ? page : undefined });
  const checkInitialPage = useRef(relativeDate);
  const latestPage = useRef({ page, onRefreshFilterPage });
  latestPage.current = { page, onRefreshFilterPage };
  useEffect(() => {
    if (!relativeDate) { checkInitialPage.current = false; return; }
    if (field && checkInitialPage.current) {
      checkInitialPage.current = false;
      latestPage.current.onRefreshFilterPage?.();
    }
  }, [relativeDate, field]);
  useEffect(() => {
    if (!relativeDate) return;
    let timer: ReturnType<typeof setTimeout>;
    const checkDay = () => {
      const now = new Date();
      const day = now.toDateString();
      if (day !== dayPage.current.day) {
        dayPage.current = { day, stale: latestPage.current.page };
        setLocalDay(day);
        latestPage.current.onRefreshFilterPage?.();
      }
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      clearTimeout(timer);
      timer = setTimeout(checkDay, midnight.getTime() - now.getTime());
    };
    checkDay();
    window.addEventListener("focus", checkDay);
    document.addEventListener("visibilitychange", checkDay);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", checkDay);
      document.removeEventListener("visibilitychange", checkDay);
    };
  }, [relativeDate]);
  const facetFind = find.trim();
  const facetPopulation = JSON.stringify([field, relativeDate ? localDay : null, { ...query, cursor: undefined,
    filters: query.filters?.filter(filter => filter.field !== field) }]);
  const facetScope = JSON.stringify([facetPopulation, facetFind]);
  const sourceStatus = sources?.status;
  const updatingCounts = !resultsUnavailable && (sourceStatus?.rebuild.state === "scanning" ||
    sourceStatus?.sources.some(source => source.enabled && source.state === "scanning") === true);
  const previousLabels = useRef<{ population: string; items: typeof facets } | null>(null);
  const facetBatch = useRef<{ cancelled: boolean; running: boolean; pages: number; cursorRevision?: string } | null>(null);
  const [facetRead, setFacetRead] = useState<{ scope: string; revision?: string } | null>(null);
  const [facetSource, setFacetSource] = useState<{ scope: string; revision?: string } | null>(null);
  const facetReader = useRef(onFacets);
  facetReader.current = onFacets;
  useEffect(() => {
    const batch = { cancelled: false, running: false, pages: 1 };
    facetBatch.current = batch;
    setFacets([]);
    setFacetNext(undefined);
    setFacetError(undefined);
    setFacetSource(null);
    setFacetRead(null);
    setFacetLoading(false);
    return () => { batch.cancelled = true; };
  }, [facetScope]);
  const readFacetRange = async (batch: NonNullable<typeof facetBatch.current>, depth: number) => {
    if (!field) return;
    const items: LibraryFacetPage["items"] = [];
    let next: string | undefined, revision: string | undefined, pages = 0;
    // Rebuild only the range explicitly opened by the user. A cursor and all
    // pages preceding it belong to one service revision; never retag a cursor.
    do {
      if (batch.cancelled) return;
      const result = await facetReader.current(field, facetFind, next);
      if (batch.cancelled || !result) return;
      if (pages && revision !== result.revision) throw new Error("Filter options changed while reading. Try again.");
      revision = result.revision;
      items.push(...result.items);
      next = result.next;
      pages++;
    } while (next && pages < depth);
    return { items, next, revision, pages };
  };
  const publishFacets = (batch: NonNullable<typeof facetBatch.current>, result: LibraryFacetPage & { append?: boolean }, pages: number) => {
    if (batch.cancelled) return;
    batch.pages = pages;
    batch.cursorRevision = result.revision ?? page.revision;
    setFacetError(undefined);
    // Keep the open menu's order and loaded choices stable. Refresh the loaded
    // counts and the continuation cursor together after a coherent range read.
    setFacets(previous => [
      ...previous.map(row => result.items.find(next => next.value === row.value) ?? (result.append ? row : { ...row, count: undefined })),
      ...result.items.filter(row => !previous.some(prior => prior.value === row.value)),
    ]);
    setFacetSource({ scope: facetScope, revision: result.revision });
    setFacetNext(result.next);
  };
  useEffect(() => {
    const batch = facetBatch.current;
    if (!readsFacets || managingNames || !batch || batch.cancelled || batch.running) return;
    // Fixed lists already have labels. Read dynamic lists once per search while
    // scanning, then refresh the whole open range when the source settles.
    if (updatingCounts && field && (staticFacets[field] || (facetSource?.scope === facetScope && !facetError))) return;
    if (facetRead?.scope === facetScope && facetRead.revision === page.revision) return;
    batch.running = true;
    setFacetLoading(true);
    readFacetRange(batch, batch.pages)
      .then((result) => {
        if (result) publishFacets(batch, result, result.pages);
      })
      .catch((reason) => {
        if (!batch.cancelled) setFacetError(reason);
      })
      .finally(() => {
        batch.running = false;
        if (!batch.cancelled) {
          setFacetLoading(false);
          setFacetRead({ scope: facetScope, revision: page.revision });
        }
      });
    // Same-scope revisions coalesce behind the active read; only a new editor
    // scope cancels it. Reader function identities do not restart work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facetScope, page.revision, facetRead, facetLoading, readsFacets, managingNames, updatingCounts]);
  const moreFacets = () => {
    const batch = facetBatch.current;
    if (!field || !facetNext || facetLoading || !batch || batch.cancelled || batch.running) return;
    batch.running = true;
    const depth = batch.pages + 1;
    setFacetLoading(true);
    void (async () => {
      if (batch.cursorRevision !== page.revision) return readFacetRange(batch, depth);
      try {
        const result = await facetReader.current(field, facetFind, facetNext);
        return result && { ...result, pages: depth, append: true };
      } catch (reason) {
        if (batch.cancelled || libraryQueryErrorCode(reason) !== "library-query-invalidated") throw reason;
        // One bounded restart for a revision racing this explicit click. A
        // second invalidation keeps the usable menu and allows a later retry.
        return readFacetRange(batch, depth);
      }
    })()
      .then((result) => {
        if (result) publishFacets(batch, result, result.pages);
      })
      .catch((reason) => {
        if (!batch.cancelled) setFacetError(reason);
      })
      .finally(() => {
        batch.running = false;
        if (!batch.cancelled) setFacetLoading(false);
      });
  };
  const livePage = !loading && !updating && !resultsUnavailable && (!relativeDate || page !== dayPage.current.stale);
  const dateOptions = useLibraryFilterDateOptions({
    open: field === "played", query, revision: page.revision, ready: livePage, scanning: updatingCounts, readPage: onReadFilterDatePage,
  });
  const canShowFacets = !updatingCounts && livePage && query.scope?.kind !== "recent" && !facetError;
  const freshFacets = canShowFacets && facetSource?.scope === facetScope &&
    !!facetSource.revision && facetSource.revision === page.revision;
  // The editor already narrows names locally. Keep those matches mounted
  // through the round trip, without carrying a count or cursor across searches.
  useLayoutEffect(() => {
    if (previousLabels.current?.population !== facetPopulation) previousLabels.current = null;
    if ((field === "player" || field === "mapper") && facetSource?.scope === facetScope &&
        (!facetFind || !previousLabels.current)) previousLabels.current = { population: facetPopulation, items: facets };
  }, [field, facetFind, facetScope, facetPopulation, facetSource, facets]);
  const currentRows = facetSource?.scope === facetScope ? facets :
    !facetError && previousLabels.current?.population === facetPopulation ? previousLabels.current.items : [];
  const facetCounts = new Map(currentRows.map(row => [row.value, freshFacets ? row.count : undefined]));
  // Player matching ignores case, but the indexed facet groups original spellings.
  // Until the search's last page arrives, another spelling can still contribute.
  const previousPlayers = useRef<{ population: string; revision: string; counts: Map<string, number> } | null>(null);
  let allPlayerCounts: Map<string, number> | null = null;
  if (field === "player" && freshFacets && !facetNext && !facetFind) {
    allPlayerCounts = new Map<string, number>();
    for (const row of currentRows) {
      if (row.count !== undefined) {
        const name = row.value.toLowerCase();
        allPlayerCounts.set(name, (allPlayerCounts.get(name) ?? 0) + row.count);
      }
    }
  } else if (canShowFacets && previousPlayers.current?.population === facetPopulation && previousPlayers.current.revision === page.revision) {
    allPlayerCounts = previousPlayers.current.counts;
  }
  useLayoutEffect(() => {
    if (allPlayerCounts && page.revision !== undefined)
      previousPlayers.current = { population: facetPopulation, revision: page.revision, counts: allPlayerCounts };
  }, [allPlayerCounts, facetPopulation, page.revision]);
  const meCount = allPlayerCounts && savedNames.length
    ? [...new Set(savedNames.map(name => name.toLowerCase()))].reduce((sum, name) => sum + (allPlayerCounts.get(name) ?? 0), 0)
    : null;
  let staticValues = field ? staticFacets[field] : undefined;
  if (field === "grade" && draft?.field === "grade" && staticValues) {
    staticValues = [...staticValues, ...draft.values.filter(value => !staticValues?.includes(value))];
  }
  const rows = field && staticValues ? staticValues.map(value => ({ value, label: facetLabel(field, value),
    count: facetCounts.get(value) ?? (freshFacets && !facetNext && !facetFind ? 0 : undefined) }))
    : field === "collection" && !currentRows.length ? collections.map(collection => ({
      value: collection.id,
      label: collection.parentId ? `${collections.find(parent => parent.id === collection.parentId)?.name ?? "Collection"} › ${collection.name}` : collection.name,
    }))
    : currentRows.map(row => ({
      value: row.value, label: row.parentLabel ? `${row.parentLabel} › ${row.label ?? row.value}` : row.label ?? row.value,
      count: field === "player" ? allPlayerCounts?.get(row.value.toLowerCase()) : facetCounts.get(row.value),
    }));
  const preparing = libraryQueryErrorCode(facetError) === "library-query-updating";
  const count = !updatingCounts && livePage && !preparing && JSON.stringify(draft) === JSON.stringify(active) ? page.total : undefined;
  const groupLabel = FILTER_GROUPS.find(group => field && group.fields.includes(field))?.label;
  const directoryTerm = directoryFind.trim().toLowerCase();
  const setMore = MORE_FIELDS.filter(key => query.filters?.some(filter => filter.field === key));
  const hiddenCount = MORE_FIELDS.length - setMore.length;
  const directoryGroups = directoryTerm ? FILTER_GROUPS.map(group => ({
    ...group, fields: group.fields.filter(key => matchesFilterTerm(directoryTerm, key) ||
      filterCopy[key].description.toLowerCase().includes(directoryTerm)),
  })).filter(group => group.fields.length) : moreOpen ? MORE_GROUPS : [];
  const directoryRow = (key: LibraryFilterField) => {
    const applied = query.filters?.find(filter => filter.field === key);
    const summary = applied && filterSummary(applied, savedNames);
    return <LibraryButton className="lib-filter-dir-row" key={key} data-field={key} data-set={!!applied}
      aria-label={summary ? `${FILTER_LABELS[key]}, ${summary}` : FILTER_LABELS[key]} onClick={() => choose(key)}>
      <span className="lib-filter-dir-name">{FILTER_LABELS[key]}</span>
      <span className={applied ? "lib-filter-dir-value" : "lib-filter-dir-description"}>{summary ?? filterCopy[key].description}</span>
      <LibraryIcon name="chevron" />
    </LibraryButton>;
  };
  const close = () => { namesOwner.current.editor++; onClose(true); };
  const title = managingNames ? "My names" : field ? FILTER_LABELS[field] : "Filters";
  return <LibraryPopover title={title} variant="filter" placementAnchor={placementAnchor} anchor={anchor}
    onEscape={back} onClose={close} onOutsideClose={() => { namesOwner.current.editor++; onClose(false); }}>
    <div className="lib-filter-heading">
      {field && !managingNames && <LibraryButton className="lib-filter-back" aria-label="Back to all filters" onClick={back}>
        <LibraryIcon name="chevron" />
      </LibraryButton>}
      <strong>{title}</strong>
      {field && !managingNames && <span className="lib-filter-group-label">{groupLabel}</span>}
      {!managingNames && (field === "mods" || field === "player") && onRememberSelectionChange && (
        <label className="lib-filter-choice-row lib-filter-remember" data-checked={!!rememberSelection?.[field]}>
          <input type="checkbox" checked={!!rememberSelection?.[field]}
            onChange={event => onRememberSelectionChange(field, event.currentTarget.checked)} />
          <span className="lib-filter-choice-label">Remember selection</span>
        </label>
      )}
      {!field && !!query.filters?.length && <span className="lib-filter-active-count">{query.filters.length} {query.filters.length === 1 ? "filter" : "filters"} on</span>}
      <LibraryButton className="lib-filter-close" aria-label="Close filters" onClick={close}><LibraryIcon name="close" /></LibraryButton>
    </div>
    {managingNames ? <div className="lib-filter-body">
      <LibraryMyNames names={savedNames} allPlayerCounts={allPlayerCounts} scope={facetScope}
        revision={updatingCounts ? undefined : page.revision} ready={updatingCounts || livePage}
        onFacets={onFacets} onBack={() => manageNames(false)}
        onSave={async names => {
          if (!onSaveMyNames) throw new Error("My names settings are unavailable.");
          const owner = namesOwner.current.editor, request = ++namesOwner.current.request;
          const firstSetup = savedNames.length === 0;
          const saved = await onSaveMyNames(names);
          if (!namesOwner.current.mounted || request !== namesOwner.current.request) return;
          setSavedNames(saved);
          if (owner !== namesOwner.current.editor) return;
          manageNames(false);
          const current = currentEdit.current;
          if (firstSetup && saved.length) current.apply({ field: "player", values: current.draft?.field === "player" ? current.draft.values : [], me: true });
        }} />
    </div> : !field ? <>
      <div className="lib-filter-find-wrap">
        <LibraryIcon name="search" />
        <input ref={directoryInput} data-initial-focus className="lib-filter-find" aria-label="Find a filter" placeholder="Find a filter"
          value={directoryFind} onChange={event => setDirectoryFind(event.target.value)} />
      </div>
      <div className="lib-filter-body lib-filter-directory" ref={directory}>
        {!directoryTerm && <>
          {COMMON.map(directoryRow)}
          {!moreOpen && setMore.map(directoryRow)}
          <LibraryButton className="lib-filter-disclosure" aria-expanded={moreOpen}
            aria-label={moreOpen ? "Fewer filters" : `More filters, ${hiddenCount} hidden`} onClick={toggleMore}>
            <span className="lib-filter-disclosure-label">{moreOpen ? "Fewer filters" : "More filters"}</span>
            {!moreOpen && <>
              <span className="lib-filter-disclosure-count">{hiddenCount}</span>
              <span className="lib-filter-disclosure-hint">BPM, length, misses, analysis…</span>
            </>}
            <LibraryIcon name="chevron" />
          </LibraryButton>
        </>}
        {directoryGroups.map(group => <section key={group.label}>
          <h3 className="lib-filter-group-label">{group.label}</h3>
          {group.fields.map(directoryRow)}
        </section>)}
        {directoryTerm && !directoryGroups.length && <p className="lib-note">No filter matches “{directoryFind}”.</p>}
      </div>
    </> : <>
      <div className="lib-filter-body" ref={editor}>
        {filterCopy[field].help && <p className="lib-filter-help">{filterCopy[field].help}</p>}
        {numericFields.includes(field)
          ? <LibraryNumericFilterEditor key={field} field={field} value={draft} onChange={apply} {...dateOptions} />
          : <LibraryChoiceFilterEditor key={field} field={field} value={draft} onChange={apply} rows={rows} find={find}
              onFind={setFind} more={!!facetNext && facetSource?.scope === facetScope} loading={facetLoading} onMore={moreFacets} myNames={myNames}
              savedNames={savedNames} meCount={meCount} canManageNames={!!onSaveMyNames} onManageNames={() => manageNames(true)} />}
        {preparing && <p className="lib-note" aria-live="polite">{field === "submission" ? "Preparing score submission counts…" : "Preparing filter counts…"}</p>}
        {!!facetError && !preparing && <div role="alert" className="lib-problem">
          <strong>Filter options couldn't be read.</strong>
          <details><summary>Details</summary><pre>{facetError instanceof Error ? facetError.message : String(facetError)}</pre></details>
        </div>}
        {count !== undefined && page.analysisExcluded > 0 && <p className="lib-note">{page.analysisExcluded.toLocaleString()} lack required analysis data.</p>}
      </div>
      {field === "mods" && !managingNames && onRulesBadgeChange && (
        <div className="lib-rules-badge" role="group" aria-labelledby={rulesBadgeLabelId} aria-describedby={`${rulesBadgeLabelId}-help`}>
          <span id={rulesBadgeLabelId}>Show a client badge</span>
          <LibraryButton className="lib-choice" aria-pressed={rulesBadge === "stable"} onClick={() => onRulesBadgeChange("stable")}>
            <img src={FULL_MAP_MOD_ICONS.CLASSIC} alt="" draggable={false} />Classic on stable plays
          </LibraryButton>
          <LibraryButton className="lib-choice" aria-pressed={rulesBadge === "lazer"} onClick={() => onRulesBadgeChange("lazer")}>
            <img src={LAZER_RULES_BADGE_ICON} alt="" draggable={false} />LZ on lazer plays
          </LibraryButton>
          <p id={`${rulesBadgeLabelId}-help`}>Classic still appears when used as a mod on lazer.</p>
        </div>
      )}
      <div className="lib-filter-footer">
        <span className="lib-filter-count" aria-live="polite" aria-atomic="true">
          {updatingCounts && "Updating counts…"}
          {count !== undefined && <><strong>{count.toLocaleString()} {count === 1 ? "replay" : "replays"}</strong>
            {scopeCounts?.all !== undefined && scopeCountsRevision !== undefined && scopeCountsRevision === page.revision &&
              ` of ${scopeCounts.all.toLocaleString()}`}</>}
        </span>
        {draft && <button className="lib-button lib-filter-clear" type="button" ref={clearButton}
          onClick={() => { clearFocus.current = clearButton.current === document.activeElement; apply(null); }}>Clear</button>}
        <button className="lib-button lib-filter-done" type="button" ref={doneButton} onClick={close}>Done</button>
      </div>
    </>}
  </LibraryPopover>;
}
function LibraryMyNames({
  names,
  allPlayerCounts,
  scope,
  revision,
  ready,
  onFacets,
  onBack,
  onSave,
}: Pick<Props, "onFacets"> & {
  names: string[];
  allPlayerCounts: Map<string, number> | null;
  scope: string;
  revision?: string;
  ready: boolean;
  onBack(): void;
  onSave(names: string[]): Promise<void>;
}) {
  const [draft, setDraft] = useState(names),
    [input, setInput] = useState("");
  const term = input.trim();
  const searchKey = JSON.stringify([scope, term]);
  const [source, setSource] = useState<{ key: string; page: LibraryFacetPage } | null>(null);
  const suggestions = source?.key === searchKey ? source.page.items : [];
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameInput.current?.focus();
  }, []);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const total = !draft.length ? 0 : allPlayerCounts &&
    [...new Set(draft.map(name => name.toLowerCase()))].reduce((sum, name) => sum + (allPlayerCounts.get(name) ?? 0), 0);
  const reader = useRef(onFacets);
  reader.current = onFacets;
  useEffect(() => {
    let current = true;
    if (term && ready) void reader.current("player", term)
      .then(result => { if (current && result) setSource({ key: searchKey, page: result }); })
      .catch(() => { if (current) setSource(null); });
    return () => {
      current = false;
    };
  }, [term, searchKey, revision, ready]);
  const add = (name: string) => {
    name = name.trim();
    if (!name) return;
    if (name.length > 256 || draft.length >= 100) {
      setError("Use up to 100 names, each at most 256 characters.");
      return;
    }
    if (!draft.some((value) => value.toLowerCase() === name.toLowerCase())) setDraft([...draft, name]);
    setInput("");
    setError("");
  };
  return (
    <>
      <LibraryButton onClick={onBack}>Back to Player</LibraryButton>
      <p>
        Me matches replays recorded under any of these names. Add current and old names. Hindsight only uses this list;
        it doesn't guess which replays are yours.
      </p>
      {draft.map((name) => {
        const count = allPlayerCounts && (allPlayerCounts.get(name.toLowerCase()) ?? 0);
        return (
        <div key={name.toLowerCase()} className="lib-name-row">
          <span className="lib-option-copy">{name}</span>
          <span className="lib-option-count lib-mono lib-muted">
            {count !== null && `${count.toLocaleString()} ${count === 1 ? "replay" : "replays"}`}
          </span>
          <LibraryButton
            aria-label={`Remove name ${name}`}
            disabled={saving}
            onClick={() => setDraft(draft.filter((value) => value !== name))}
          >
            ×
          </LibraryButton>
        </div>
      );})}
      <label>
        Add a name
        <input
          ref={nameInput}
          data-initial-focus
          aria-label="Add a name"
          value={input}
          disabled={saving}
          maxLength={256}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add(input);
            }
          }}
        />
      </label>
      {input.trim() && (
        <>
          {suggestions.map((row) => {
            const count = allPlayerCounts?.get(row.value.toLowerCase());
            return (
            <LibraryButton className="lib-menu-item" key={row.value} disabled={saving} onClick={() => add(row.value)}>
              <span className="lib-option-copy">{row.value}</span>
              <span className="lib-option-count lib-mono lib-muted">
                {count !== undefined && `${count.toLocaleString()} ${count === 1 ? "replay" : "replays"}`}
              </span>
            </LibraryButton>
          );})}
          <LibraryButton className="lib-menu-item" disabled={saving} onClick={() => add(input)}>
            <span className="lib-option-copy">Add {input.trim()}</span>
          </LibraryButton>
          {allPlayerCounts && !allPlayerCounts.has(term.toLowerCase()) && (
              <p className="lib-note">No replays under this name in the current view yet</p>
            )}
        </>
      )}
      <p className="lib-note">
        Names match exactly, ignoring capitals. Other players stay separate: pick them by name in the Player filter.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="lib-row lib-filter-footer">
        <span className="lib-spacer lib-mono">
          {total !== null && `Me would match ${total.toLocaleString()} ${total === 1 ? "replay" : "replays"}`}
        </span>
        <LibraryButton disabled={saving} onClick={onBack}>
          Cancel
        </LibraryButton>
        <LibraryButton
          className="lib-primary"
          disabled={saving || (!names.length && !draft.length)}
          onClick={() => {
            setSaving(true);
            setError("");
            void onSave(draft).catch((reason) => {
              setError(reason instanceof Error ? reason.message : "My names couldn't be saved.");
              setSaving(false);
            });
          }}
        >
          {saving ? "Saving…" : names.length ? "Save" : "Save and use Me"}
        </LibraryButton>
      </div>
    </>
  );
}
export function LibraryQueryEditor({
  query,
  onQueryChange,
  anchor,
  onClose,
}: Pick<Props, "query" | "onQueryChange" | "anchor" | "onClose">) {
  const [text, setText] = useState(() => formatLibraryQueryText(query));
  const [error, setError] = useState("");
  const composing = useRef(false);
  const publication = useFilterPublication((next: string) => {
    try {
      const parsed = parseLibraryFilterInput(next, { strict: true });
      setError("");
      if (formatLibraryQueryText(parsed) !== formatLibraryQueryText(query))
        onQueryChange({ ...query, ...parsed, cursor: undefined });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Invalid query");
    }
  });
  const edit = (next: string) => {
    setText(next);
    setError("");
    if (!composing.current) publication.queue(next, true);
  };
  const close = () => { if (!composing.current) publication.flush(); onClose(); };
  return (
    <LibraryPopover title="Edit filters as text" anchor={anchor} onClose={close}>
      <p className="lib-note">Valid edits update results automatically. An incomplete query keeps the last applied results.</p>
      <textarea
        data-initial-focus
        aria-label="Query text"
        rows={6}
        value={text}
        style={{ width: "100%" }}
        onChange={(e) => edit(e.target.value)}
        onCompositionStart={() => { composing.current = true; publication.cancel(); }}
        onCompositionEnd={(event) => { composing.current = false; edit(event.currentTarget.value); }}
      />
      {error && <p role="alert">{error}</p>}
      <LibraryButton onClick={close}>Done</LibraryButton>
    </LibraryPopover>
  );
}
