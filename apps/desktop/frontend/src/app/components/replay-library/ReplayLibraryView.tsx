import { Box } from "@mui/material";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  LIBRARY_SORTS,
  type LibraryQuery,
  type LibraryFilterField,
  type LibraryQueryItem,
  type LibraryScope,
  type LibrarySort,
} from "../../../../../shared/library-query";
import { parseLibraryFilterInput } from "../../../../../shared/library-mod-filter";
import { matchingSavedFilter, savedViewOf } from "../../../../../shared/library-saved-filters";
import { libraryQueryErrorCode } from "../../services/library/library-query-client";
import { RewindLogo } from "../logo/RewindLogo";
import { GlowButton } from "../analyzer/GlowButton";
import { LibraryActivity } from "./LibraryActivity";
import { LibraryDeletionDialog, LibraryDeletionNotice } from "./LibraryDeletion";
import { libraryOpenButtonSx, libraryRefinementSx } from "./library-refinement-style";
import { LibraryCollections, LibraryMemberships } from "./LibraryCollections";
import { LibrarySavedFilterControls, LibrarySavedFilterList, openLibrarySavedFilter, withSharedOrder } from "./LibrarySavedFilters";
import {
  FILTER_DIRECTORY_DESCRIPTION,
  FILTER_LABELS,
  LibraryFilters,
  libraryFilterLabel,
  libraryFilterSuggestions,
  librarySearchWithoutFieldWords,
} from "./LibraryFilters";
import {
  LibraryReplayCard,
  LibraryReplayDetails,
  libraryGradeColor,
} from "./LibraryReplay";
import { LibraryReplayRow } from "./LibraryListRow";
import { LibraryRulesBadgeContext } from "./library-rules-badge";
import { libraryListLayout, LIBRARY_LIST_HEADER_HEIGHT, LIBRARY_LIST_ROW_HEIGHT } from "./library-list-layout";
import { LibrarySources, librarySourceNotFound, librarySourceProblems, librarySourceProgressText } from "./LibrarySources";
import {
  LibraryButton,
  LibraryIcon,
  useLibraryFocusTrap,
  useLibraryMediaQuery,
  useLibraryWidth,
} from "./library-view-controls";
import { LIBRARY_MEDIA, libraryViewSx } from "./library-view-style";
import { SOURCE_LABELS, type ReplayLibraryViewProps, type LibraryDeletionUiAction } from "./library-view-types";
import { REWIND_COLORS as c } from "../../styles/tokens";

const LIBRARY_QUICK_GRADES = ["SS", "S", "A", "B", "C", "D", "F"];
// Includes the 18px row gap and space for the failed-play explanation.
export const LIBRARY_CARD_ROW_HEIGHT = 384;
export function libraryCurrentBand(rows: LibraryLayoutRow[], scroll: number, resultOffset: number) {
  const headings = rows.filter(row => row.bandKey);
  return [...headings].reverse().find(row => row.top <= scroll - resultOffset + 140)?.bandKey ?? headings[0]?.bandKey;
}
// The query groups by earned PP. Some of the missing group still have timeline peaks.
const displayBand = (label: string) => label === "No PP data" ? "No earned PP" : label;
export function libraryBandRailLabel(label: string) {
  if (label.startsWith("Failed · ")) return "Failed";
  return displayBand(label.replace(/\s+(?:pp|bpm|ms|UR|stars)$/i, "").replace(/★$/, ""));
}

/** A layout row has a deterministic height; only a bounded viewport plus overscan is mounted. */
export interface LibraryLayoutRow {
  top: number;
  height: number;
  label?: string;
  bandKey?: string;
  items: { item: LibraryQueryItem; index: number }[];
}
export function libraryLayoutRows(
  items: LibraryQueryItem[],
  columns: number,
  view: "grid" | "list",
  hintBandKey?: string,
): LibraryLayoutRow[] {
  const rows: LibraryLayoutRow[] = [];
  let top = 0,
    index = 0;
  while (index < items.length) {
    const band = items[index].band;
    const height = band.key === hintBandKey ? 112 : 48;
    rows.push({ top, height, label: band.label, bandKey: band.key, items: [] });
    top += height;
    while (index < items.length && items[index].band.key === band.key) {
      const row: LibraryLayoutRow = { top, height: view === "grid" ? LIBRARY_CARD_ROW_HEIGHT : LIBRARY_LIST_ROW_HEIGHT, items: [] };
      for (
        let column = 0;
        column < (view === "grid" ? Math.max(1, columns) : 1) &&
        index < items.length &&
        items[index].band.key === band.key;
        column++, index++
      )
        row.items.push({ item: items[index], index });
      rows.push(row);
      top += row.height;
    }
  }
  return rows;
}

/** Preserve the overlapping replay while a bounded service window moves in either direction. */
export function libraryReanchorScroll(previous: LibraryLayoutRow[], next: LibraryLayoutRow[], scroll: number, prepend = false): number {
  // Before the results, the user is looking at the toolbar. Reindexing must not
  // clamp that negative result-relative position and jump down to the first row.
  if (scroll <= 0 && !prepend) return scroll;
  const anchor = previous.find((row) => row.items.length && row.top + row.height > scroll);
  const id = anchor?.items[0]?.item.id;
  const replacement = id ? next.find((row) => row.items.some((entry) => entry.item.id === id)) : undefined;
  const position = anchor && replacement ? replacement.top + scroll - anchor.top : 0;
  return prepend ? position : Math.max(0, position);
}

const searchKey = (q: LibraryQuery) => JSON.stringify([q.scope ?? { kind: "all" }, q.search ?? "", q.filters ?? []]);

export function ReplayLibraryView(props: ReplayLibraryViewProps) {
  const { query, page, selected, collections, view, sidebarShown, onQueryChange, onSelect } = props;
  const { onLoadPrevious, onLoadMore } = props;
  const hasRows = page.items.length > 0;
  const scoped = (query.scope?.kind ?? "all") !== "all";
  const filtered = !!query.search || !!query.filters?.length;
  const collectionId = query.scope?.kind === "collection" ? query.scope.id : null;
  const matchKey = searchKey(query);
  const status = props.sources.status;
  const connectedSources = status?.sources.filter(source => source.enabled && !librarySourceNotFound(source)) ?? [];
  const sourceWork = [status?.rebuild.state, ...connectedSources.map(source => source.state)];
  const scanActive = sourceWork.some(state => state === "scanning" || state === "queued" || state === "waiting-for-viewer");
  const refreshing = !!props.sources.quickRefreshPending;
  const maintenance = status?.indexMaintenance;
  const indexUpdating = maintenance?.ready === false &&
    (maintenance.state === "running" || maintenance.state === "waiting-for-viewer" || (props.updating && maintenance.state === "idle"));
  const resultsUnavailable = props.resultsUnavailable ?? (!hasRows && !status && !!props.sources.error && !props.loading && !props.updating);
  const unread = props.pendingPage ?? (!!props.initialLoading || (view === "list" && !!props.loading && !hasRows));
  // Navigation can finish before the filtered page. Once both have arrived, only join
  // counts from the same index revision. A missing collection on a partial page is unknown.
  const countRevision = collectionId === null ? props.scopeCountsRevision : props.collectionsRevision;
  const navigationCount = query.scope?.kind === "collection"
    ? collections.find(entry => entry.id === collectionId)?.count
    : props.scopeCounts?.[query.scope?.kind ?? "all"];
  const scopeCount = page.revision !== undefined && page.revision === countRevision ? navigationCount : undefined;
  const zero = !hasRows && page.total === 0 && !resultsUnavailable;
  const indexed = !unread && page.revision !== undefined;
  // Preserve a confirmed empty category while its two reads advance in either order.
  // Rows, a nonzero category count or a query change supersede that confirmation.
  const lastEmptyCategory = useRef<string | null>(null);
  const emptyCategory = scoped && zero && (
    (indexed && !filtered) || scopeCount === 0 ||
    (unread && page.revision === undefined && countRevision !== undefined && navigationCount === 0) ||
    (lastEmptyCategory.current === matchKey && (navigationCount === 0 || navigationCount === undefined))
  );
  const checkingIndex = (!status && !props.sources.error) || scanActive || refreshing || !!indexUpdating;
  // The global scan can outlive a valid result by minutes. Only wait for a missing
  // answer. Keep the existing progress view while All replays is first populated.
  const knownPage = indexed && (scoped || (filtered && (scopeCount ?? status?.replayCount ?? 0) > 0));
  const provisionalQuery = useRef<string | null>(null);
  const provisionalZero = zero && !emptyCategory && !knownPage && (
    unread || checkingIndex ||
    (provisionalQuery.current === matchKey && !!(props.loading || props.updating) && !props.error)
  );
  useLayoutEffect(() => {
    lastEmptyCategory.current = emptyCategory ? matchKey : null;
    provisionalQuery.current = provisionalZero ? matchKey : null;
  }, [emptyCategory, provisionalZero, matchKey]);
  // All replays without filters already has a detailed onboarding and scan progress view.
  const pendingPage = (unread && !emptyCategory) || (provisionalZero && (scoped || filtered));
  const pendingList = view === "list" && pendingPage && !props.initialLoading;
  const width = useLibraryWidth();
  const [overlay, setOverlay] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(!!props.initialSourcesOpen);
  const [filter, setFilter] = useState<{ anchor: HTMLElement; field?: LibraryFilterField; saving?: boolean } | null>(null);
  const [searchSuggestions, setSearchSuggestions] = useState(false);
  const searchConversion = useMemo(() => {
    try {
      const parsed = parseLibraryFilterInput(query.search ?? "");
      return parsed.filters?.length ? parsed : null;
    } catch {
      // An incomplete or invalid clause remains literal until explicitly edited.
      return null;
    }
  }, [query.search]);
  const skipSearchFocus = useRef(false);
  const [save, setSave] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  // A page and its sidebar count publish separately on each scan batch. Keep
  // an already verified recovery on screen across that gap only for the same
  // empty query and the same positive count. Never seed one from a stale count.
  const canRecover = zero && filtered && !emptyCategory && !provisionalZero;
  const confirmedRecovery = useRef<{ key: string; count: number } | null>(null);
  const previousRecovery = confirmedRecovery.current;
  const recoveryCount = scopeCount ?? (canRecover && indexed && countRevision !== undefined &&
    previousRecovery?.key === matchKey && previousRecovery.count === navigationCount ? previousRecovery.count : undefined);
  useLayoutEffect(() => {
    confirmedRecovery.current = canRecover && indexed && recoveryCount !== undefined && recoveryCount > 0
      ? { key: matchKey, count: recoveryCount } : null;
  }, [canRecover, indexed, matchKey, recoveryCount]);
  const suggestRemovals = canRecover && (!checkingIndex || recoveryCount !== undefined);
  const removalScope = JSON.stringify([query, page.total, !!filter, suggestRemovals]);
  const [removalResult, setRemovalResult] = useState<{
    scope: string;
    revision?: string;
    counts: Record<string, number | null>;
  } | null>(null);
  const removalCounts = removalResult?.scope === removalScope ? removalResult.counts : {};
  const [undo, setUndo] = useState<{
    original: LibraryQuery; previous?: LibraryQuery; target: string; busy?: boolean; failed?: boolean;
  }>();
  useEffect(() => {
    setUndo(old => old?.target === matchKey ? old : undefined);
  }, [matchKey]);
  // The same filters in another view are not the ones that were cleared.
  useEffect(() => { setUndo(undefined); }, [props.openSavedFilter]);
  const undoSearch = async () => {
    if (!undo || undo.busy || !props.onRestoreSearch) return;
    const pending = { ...undo, busy: true, failed: false };
    setUndo(pending);
    const restored = await props.onRestoreSearch({
      ...undo.original, cursor: undefined, sort: query.sort, direction: query.direction,
    }, undo.previous).catch(() => false);
    setUndo(old => old !== pending ? old : restored ? undefined : { ...undo, busy: false, failed: true });
  };
  const filters = query.filters ?? [];
  const { onSavedFilterAction } = props;
  const savedView = savedViewOf(query);
  // Outside a saved filter the shared sort is the one on screen. One without its own sort would then match every sort.
  const savedFilters = props.savedFilters && props.sharedOrder ? withSharedOrder(props.savedFilters, props.sharedOrder) : props.savedFilters;
  const openSaved = openLibrarySavedFilter(savedFilters, props.openSavedFilter, savedView);
  const saveHint = `${matchingSavedFilter(savedFilters?.items ?? [], savedView) ? "These filters and this sort are already saved. Change either one" : "Pick your filters"}, then choose “${
    openSaved ? "Save as new…" : "Save filter…"}”.`;
  const collectionNames = { items: collections, complete: props.collectionsRevision !== undefined && !props.collectionsNext };
  const clearSearch = { ...query, search: "", cursor: undefined };
  const clearAll = { ...clearSearch, filters: [] };
  const clearMultiple = filters.length > (query.search ? 0 : 1);
  const suggestions: { key: string; label: string; next: LibraryQuery; count?: number | null }[] = [];
  if (suggestRemovals) {
    for (const active of filters) suggestions.push({
      key: active.field, label: `Remove ${libraryFilterLabel(active, undefined, collectionNames)}`,
      count: !query.search && filters.length === 1 ? recoveryCount ?? removalCounts[active.field] : removalCounts[active.field],
      next: { ...query, cursor: undefined, filters: filters.filter(other => other.field !== active.field) },
    });
    if (query.search) suggestions.push({ key: "search", label: "Clear search", next: clearSearch,
      count: filters.length ? removalCounts.search : recoveryCount ?? removalCounts.search });
    if (clearMultiple) suggestions.push({ key: "clear", label: query.search ? "Clear search and filters" : "Clear all filters",
      next: clearAll, count: recoveryCount ?? removalCounts.clear });
    // During indexing, show confirmed recoveries as soon as possible. A passive
    // preview may not run until the next quiet revision. Keep the toolbar usable.
    const rank = (count?: number | null) => count === 0 ? 2 : count == null ? 1 : 0;
    // Prefer a useful one-step recovery over discarding every active filter.
    suggestions.sort((a, b) => rank(a.count) - rank(b.count) ||
      Number(a.key === "clear") - Number(b.key === "clear") || (b.count ?? 0) - (a.count ?? 0));
  }
  const visibleSuggestions = checkingIndex ? suggestions.filter(item => item.count != null && item.count > 0) : suggestions;
  const meHidesResults = filters.some(item => item.field === "player" && item.me && !item.values.length) &&
    visibleSuggestions.some(item => item.key === "player" && (item.count ?? 0) > 0);
  const previewReader = useRef(props.onPreview);
  previewReader.current = props.onPreview;
  const removalBatch = useRef<{ cancelled: boolean; started: boolean } | null>(null);
  useEffect(() => {
    if (!suggestRemovals) setRemovalResult(null);
    const batch = { cancelled: false, started: false };
    removalBatch.current = batch;
    return () => {
      batch.cancelled = true;
    };
  }, [removalScope, suggestRemovals]);
  useEffect(() => {
    const batch = removalBatch.current;
    if (!batch || batch.cancelled || batch.started) return;
    if (!suggestRemovals || props.loading || props.updating || filter) return;
    if (removalResult?.scope === removalScope && removalResult.revision === page.revision) return;
    batch.started = true;
    // Each applied field needs at most one passive indexed count.
    // Revisions may advance faster than two passive previews finish. Complete one
    // same-query batch, then coalesce newer revisions into one follow-up batch.
    void (async () => {
      const counts: Record<string, number | null> = {};
      const preview = async (key: string, next: LibraryQuery) => {
        if (batch.cancelled) return;
        try {
          const result = await previewReader.current(next);
          counts[key] = result?.count ?? null;
        } catch (error) {
          // A busy index has no replacement count. Keep the last completed
          // answer for this query. A successful zero above always supersedes it.
          const code = libraryQueryErrorCode(error);
          counts[key] = code === "library-query-updating" || code === "library-query-invalidated"
            ? removalCounts[key] ?? null : null;
        }
      };
      for (const active of query.filters ?? []) {
        if (batch.cancelled) return;
        const without: LibraryQuery = {
          ...query,
          cursor: undefined,
          filters: query.filters?.filter((filter) => filter.field !== active.field),
        };
        await preview(active.field, without);
      }
      // Only widen the batch if no single filter removal found a match.
      if (!Object.values(counts).some(count => count && count > 0)) {
        if (query.search && (filters.length || recoveryCount === undefined)) await preview("search", clearSearch);
        if (clearMultiple && recoveryCount === undefined) await preview("clear", clearAll);
      }
      // These are the last completed same-query counts, not a claim about the
      // latest revision. Replace the batch together; query/editor changes cancel it.
      batch.started = false;
      if (!batch.cancelled) setRemovalResult({ scope: removalScope, revision: page.revision, counts });
    })();
    // Losing the reason to suggest a filter change cancels outstanding previews.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removalScope, page.revision, props.loading, props.updating, suggestRemovals, removalResult]);
  const [scroll, setScroll] = useState(props.scrollTop ?? 0);
  const [columns, setColumns] = useState(3);
  const [listWidth, setListWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(900);
  const [measured, setMeasured] = useState(false);
  const reducedMotion = useLibraryMediaQuery("(prefers-reduced-motion: reduce)", false);
  const pendingBand = useRef<{ key: string; anchorId?: string } | null>(null);
  const [jumpedBand, setJumpedBand] = useState<string | null>(null);
  const [flashBand, setFlashBand] = useState<string | null>(null);
  useEffect(() => {
    if (!flashBand) return;
    const timer = setTimeout(() => setFlashBand(null), 900);
    return () => clearTimeout(timer);
  }, [flashBand]);
  const main = useRef<HTMLElement>(null),
    results = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null),
    filtersButton = useRef<HTMLButtonElement>(null),
    sidebar = useRef<HTMLElement>(null),
    toggle = useRef<HTMLButtonElement>(null),
    sourcesButton = useRef<HTMLButtonElement>(null);
  const restoreSearchFocus = useCallback(() => {
    skipSearchFocus.current = true;
    search.current?.focus();
    skipSearchFocus.current = false;
  }, []);
  const sourcesOpener = useRef<HTMLButtonElement | null>(null);
  const sourcesReturnFrame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (sourcesReturnFrame.current !== null) cancelAnimationFrame(sourcesReturnFrame.current);
      sourcesReturnFrame.current = null;
    },
    [],
  );
  const openSources = (event?: { currentTarget: HTMLButtonElement }) => {
    if (sourcesReturnFrame.current !== null) cancelAnimationFrame(sourcesReturnFrame.current);
    sourcesReturnFrame.current = null;
    sourcesOpener.current = event?.currentTarget ?? null;
    setSourcesOpen(true);
  };
  const closeSources = () => {
    props.onImportSeen?.();
    setSourcesOpen(false);
    if (sourcesReturnFrame.current !== null) cancelAnimationFrame(sourcesReturnFrame.current);
    const origin = sourcesOpener.current;
    const frame = requestAnimationFrame(() => {
      if (sourcesReturnFrame.current !== frame) return;
      sourcesReturnFrame.current = null;
      const target = origin?.isConnected ? origin : sourcesButton.current;
      if (target?.isConnected) target.focus();
    });
    sourcesReturnFrame.current = frame;
  };
  const [resultOffset, setResultOffset] = useState(220);
  const listScroll = useRef<HTMLDivElement>(null);
  const precedingLayout = useRef<{
    rows: LibraryLayoutRow[]; pageStart: number; queryKey: string; revealSequence?: number;
    gridColumns: number | null; resultOffset: number;
  } | null>(null);
  const requestedPage = useRef<{ key: string; before?: boolean; after?: boolean }>({ key: "" });
  const handledFocus = useRef<number | null>(null);
  const handledReveal = useRef<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const deletionOpener = useRef<HTMLElement | null>(null);
  const deletionRestoredFocus = useRef<HTMLElement | null>(null);
  const deletionReturnFrame = useRef<number | null>(null);
  const deletionWasOpen = useRef(false);
  const currentDeletion = useRef(props.deletion);
  currentDeletion.current = props.deletion;
  const deletionOpen = Boolean(props.deletion?.open);
  const deletionAction = (action: LibraryDeletionUiAction, anchor?: HTMLElement) => {
    if (anchor) deletionOpener.current = anchor;
    props.onDeletionAction?.(action);
  };
  useLayoutEffect(() => {
    const wasOpen = deletionWasOpen.current;
    deletionWasOpen.current = deletionOpen;
    if (deletionOpen) {
      if (deletionReturnFrame.current !== null) cancelAnimationFrame(deletionReturnFrame.current);
      deletionReturnFrame.current = null;
      deletionRestoredFocus.current = null;
      return;
    }
    // Completion/retirement can publish before this frame. Keep the owned
    // handoff and choose its destination from the newest operation state.
    if (deletionReturnFrame.current !== null) return;
    const retiredFocus = deletionRestoredFocus.current;
    if (!wasOpen && (!retiredFocus || retiredFocus.isConnected)) return;
    const frame = requestAnimationFrame(() => {
      if (deletionReturnFrame.current !== frame) return;
      deletionReturnFrame.current = null;
      deletionRestoredFocus.current = null;
      const completed = currentDeletion.current?.result?.state === "complete" || currentDeletion.current?.result?.sourceDeletionComplete;
      const doc = main.current?.ownerDocument;
      if (!doc?.hasFocus()) return;
      const active = doc.activeElement;
      if (active?.isConnected && active !== doc.body && active !== doc.documentElement && active !== retiredFocus) return;
      const target = !completed && deletionOpener.current?.isConnected ? deletionOpener.current :
        main.current?.querySelector<HTMLElement>("[data-replay-id]") ?? search.current;
      const destination = completed ? search.current : target;
      const topModal = Array.from(doc.querySelectorAll('[aria-modal="true"]')).at(-1);
      if (!destination?.isConnected || doc.querySelector(".lib-popover") || topModal && !topModal.contains(destination)) return;
      deletionRestoredFocus.current = destination;
      if (destination === search.current) restoreSearchFocus();
      else destination.focus();
    });
    deletionReturnFrame.current = frame;
  }, [deletionOpen, selected?.item.id, props.deletion?.result?.state, props.deletion?.result?.sourceDeletionComplete, restoreSearchFocus]);
  useEffect(() => () => {
    if (deletionReturnFrame.current !== null) cancelAnimationFrame(deletionReturnFrame.current);
    deletionReturnFrame.current = null;
  }, []);
  const modal = useLibraryMediaQuery(LIBRARY_MEDIA.drawer, width < 1280);
  const dockedSidebar = !useLibraryMediaQuery(LIBRARY_MEDIA.sidebar, width < 900);
  const hasSelection = selected !== null;
  const revealRequest = props.revealRequest;
  const pageStart = props.pageStart ?? 0;
  const pagingQueryKey = JSON.stringify(query);
  const pagingBoundary = JSON.stringify([pagingQueryKey, pageStart, page.items[0]?.id, page.items.at(-1)?.id, page.next]);
  const pendingSubmission = !emptyCategory && page.revision === undefined && !page.items.length && !resultsUnavailable && (props.loading || props.updating) &&
    query.filters?.some(active => active.field === "submission");
  const scrollPublisher = useRef(props.onScrollTopChange);
  useLayoutEffect(() => { scrollPublisher.current = props.onScrollTopChange; });
  const onScrollTopChange = useCallback((top: number) => scrollPublisher.current?.(top), []);
  const focusRequest = props.focusRequest;
  const membershipTarget = useRef(props.onMembershipTarget);
  membershipTarget.current = props.onMembershipTarget;
  const saveId = save?.id ?? selected?.item.id ?? null;
  const sideVisible = dockedSidebar ? sidebarShown : overlay;
  const unknownPPBand = props.bands?.find((band) => band.label === "No PP data");
  const failedCount = props.bands?.find((band) => band.key === "failed")?.count ?? 0;
  const ppHint =
    (query.sort ?? "pp") === "pp" &&
    !props.bandsNext &&
    props.bands?.reduce((sum, band) => sum + band.count, 0) === page.total &&
    unknownPPBand &&
    unknownPPBand.count > page.total / 2
      ? { key: unknownPPBand.key, known: page.total - unknownPPBand.count - failedCount }
      : undefined;
  const hintBandKey = ppHint?.key;
  const rows = useMemo(
    () => libraryLayoutRows(page.items, columns, view, hintBandKey),
    [page.items, columns, view, hintBandKey],
  );
  const totalHeight = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
  const currentBand = jumpedBand ?? libraryCurrentBand(rows, scroll, resultOffset);
  const bandQueryKey = JSON.stringify([query.scope, query.search, query.filters, query.sort, query.direction]);
  useEffect(() => { pendingBand.current = null; setJumpedBand(null); setFlashBand(null); }, [bandQueryKey]);
  useEffect(() => { if (props.error) pendingBand.current = null; }, [props.error]);
  const jumpBand = (key: string) => {
    const row = rows.find(entry => entry.bandKey === key);
    const anchor = props.bands?.find(band => band.key === key)?.anchorId;
    // A later click must supersede any outstanding service read, even when
    // the new target is still in the displayed window.
    if (!pendingBand.current && row && main.current && (!anchor || page.items.some(item => item.id === anchor))) {
      setJumpedBand(key);
      pendingBand.current = null;
      if (!reducedMotion) setFlashBand(key);
      const top = row.top + resultOffset;
      if (typeof main.current.scrollTo === "function") main.current.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
      else main.current.scrollTop = top;
      // onScroll publishes actual positions. Publishing the target here would
      // make the controlled restoration effect cancel a smooth scroll.
    } else {
      pendingBand.current = { key, anchorId: anchor };
      props.onJumpBand?.(key);
    }
  };
  const visibleRows = rows.filter(
    (row) =>
      row.top + row.height >= scroll - resultOffset - 400 && row.top <= scroll - resultOffset + viewportHeight + 400,
  );
  // Mount the existing overscan, but admit the actual viewport first. The
  // coordinator prepends the selected replay and retains the 32-item ceiling.
  const inViewport = (row: LibraryLayoutRow) => row.top + row.height > scroll - resultOffset &&
    row.top < scroll - resultOffset + viewportHeight;
  const visibleReplayKey = JSON.stringify([
    ...visibleRows.filter(inViewport),
    ...visibleRows.filter(row => !inViewport(row)),
  ].flatMap(row => row.items.map(entry => entry.item.id)));
  const visibleReplayCallback = useRef(props.onVisibleReplays);
  visibleReplayCallback.current = props.onVisibleReplays;
  useEffect(() => {
    visibleReplayCallback.current?.(JSON.parse(visibleReplayKey) as string[]);
  }, [visibleReplayKey]);
  const firstTop = visibleRows[0]?.top ?? 0;
  const last = visibleRows[visibleRows.length - 1];
  const lastBottom = last ? last.top + last.height : 0;
  const closePanel = () => {
    props.onSelect(null);
    setSave(null);
    // Rows far from the viewport are not mounted. After browsing on, the opener is gone: the list stays where it is
    // and a card already in view takes the focus.
    const inView = visibleRows.find(inViewport)?.items[0]?.item.id;
    requestAnimationFrame(() => {
      const cards = Array.from(main.current?.querySelectorAll<HTMLElement>("[data-replay-id]") ?? []);
      const target = opener.current?.isConnected
        ? opener.current
        : cards.find(card => card.dataset.replayId === inView) ?? cards[0] ?? search.current;
      target?.focus({ preventScroll: true });
    });
  };
  const closeSidebar = () => {
    setOverlay(false);
    requestAnimationFrame(() => toggle.current?.focus());
  };
  const changeScope = (scope: LibraryScope) => {
    const next = { ...query, scope, cursor: undefined };
    if (props.openSavedFilter === undefined) onQueryChange(next);
    else onQueryChange(next, "leave-saved");
    if (!dockedSidebar) closeSidebar();
  };
  const showFailures = () => {
    setSourcesOpen(false);
    setSearchSuggestions(false);
    if (sourcesReturnFrame.current !== null) cancelAnimationFrame(sourcesReturnFrame.current);
    if (selected) onSelect(null);
    onQueryChange({
      scope: { kind: "all" }, sort: query.sort, direction: query.direction,
      filters: [{ field: "astate", values: ["failed"] }],
    }, "review-failures");
    sourcesReturnFrame.current = requestAnimationFrame(() => {
      sourcesReturnFrame.current = null;
      filtersButton.current?.focus();
    });
  };
  const sort = (value: LibrarySort) =>
    onQueryChange({ ...query, sort: value, direction: LIBRARY_SORTS[value].direction, cursor: undefined });
  const activeSort = query.sort ?? "pp";
  const listLayout = useMemo(() => libraryListLayout(activeSort, listWidth), [activeSort, listWidth]);
  const activeDirection = query.direction ?? LIBRARY_SORTS[activeSort].direction;
  const sortHeader = (value: LibrarySort) => onQueryChange({
    ...query, sort: value,
    direction: value === activeSort ? (activeDirection === "asc" ? "desc" : "asc") : LIBRARY_SORTS[value].direction,
    cursor: undefined,
  });
  const quickFacet = (field: "source" | "grade", value: string | null) => {
    const previous = query.filters?.find((f) => f.field === field);
    const current = previous && "values" in previous ? previous.values : [];
    const values =
      value === null
        ? []
        : field === "source"
        ? [value]
        : current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];
    const other = (query.filters ?? []).filter((f) => f.field !== field);
    const normalizedValues =
      field === "grade"
        ? [
            ...LIBRARY_QUICK_GRADES.filter((grade) => values.includes(grade)),
            ...values.filter((grade) => !LIBRARY_QUICK_GRADES.includes(grade)),
          ]
        : values;
    const remove = normalizedValues.length === 0 ||
      (field === "grade" && normalizedValues.length === LIBRARY_QUICK_GRADES.length &&
        LIBRARY_QUICK_GRADES.every((grade) => normalizedValues.includes(grade)));
    onQueryChange({
      ...query,
      cursor: undefined,
      filters: remove ? other : [...other, { field, values: normalizedValues }],
    });
  };
  useLibraryFocusTrap(sidebar, overlay && !dockedSidebar);
  useEffect(() => {
    membershipTarget.current?.(saveId);
    return () => membershipTarget.current?.(null);
  }, [saveId]);
  useEffect(() => {
    setOverlay(false);
  }, [dockedSidebar]);
  useLayoutEffect(() => {
    const measure = () => {
      if (results.current && main.current) {
        const width = results.current.clientWidth;
        setMeasured(main.current.clientHeight > 0 && width > 0);
        setListWidth(width);
        setColumns(Math.max(1, Math.floor((width + 18) / 302)));
        setViewportHeight(main.current.clientHeight || window.innerHeight - 52);
        setResultOffset(
          results.current.getBoundingClientRect().top -
            main.current.getBoundingClientRect().top +
            main.current.scrollTop,
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (results.current) observer.observe(results.current);
    if (main.current) observer.observe(main.current);
    return () => observer.disconnect();
  }, [sidebarShown, hasSelection, width, view, query.filters?.length, hasRows, props.paginationError?.message]);
  useLayoutEffect(() => {
    const element = main.current;
    if (!element || !hasRows || props.scrollTop === undefined) return;
    // A restored window may have fewer rows or a different column count. The
    // browser can clamp the offset without ever dispatching a scroll event.
    if (Math.abs(element.scrollTop - props.scrollTop) > 1) element.scrollTop = props.scrollTop;
    const restored = element.scrollTop;
    setScroll(restored);
    if (measured && Math.abs(restored - props.scrollTop) > 1) onScrollTopChange?.(restored);
  }, [props.scrollTop, measured, hasRows, totalHeight, onScrollTopChange]);
  useLayoutEffect(() => {
    const previous = precedingLayout.current;
    const gridColumns = measured && view === "grid" ? columns : null;
    precedingLayout.current = { rows, pageStart, queryKey: pagingQueryKey, revealSequence: revealRequest?.sequence,
      gridColumns, resultOffset };
    const reflow = previous && previous.gridColumns !== null && gridColumns !== null && previous.gridColumns !== gridColumns;
    const oldFirst = previous?.rows.find(row => row.items.length)?.items[0]?.item.id;
    const newFirst = rows.find(row => row.items.length)?.items[0]?.item.id;
    if (
      !previous ||
      previous.pageStart === pageStart && oldFirst === newFirst && (!reflow || !oldFirst || scroll <= previous.resultOffset) ||
      previous.queryKey !== pagingQueryKey ||
      previous.revealSequence !== revealRequest?.sequence ||
      !main.current
    )
      return;
    const prepend = pageStart < previous.pageStart && oldFirst !== newFirst &&
      rows.some(row => row.items.some(entry => entry.item.id === oldFirst));
    // A shorter grid may have already clamped the DOM offset. Use the last observed position.
    const relative = reflow ? scroll - previous.resultOffset : main.current.scrollTop - resultOffset;
    const anchored = Math.max(0, libraryReanchorScroll(previous.rows, rows, relative, prepend) + resultOffset);
    main.current.scrollTop = anchored;
    const achieved = main.current.scrollTop;
    setScroll(achieved);
    onScrollTopChange?.(achieved);
  }, [rows, pageStart, pagingQueryKey, onScrollTopChange, revealRequest?.sequence, resultOffset, measured, view, columns, scroll]);
  useLayoutEffect(() => {
    if (listScroll.current && props.scrollLeft !== undefined) listScroll.current.scrollLeft = props.scrollLeft;
  }, [props.scrollLeft, view]);
  useEffect(() => {
    if (deletionOpen || !focusRequest || handledFocus.current === focusRequest.sequence) return;
    if (focusRequest.kind === "search") {
      restoreSearchFocus();
      handledFocus.current = focusRequest.sequence;
      return;
    }
    const requestedId = focusRequest.kind === "item" ? focusRequest.id : page.items[0]?.id;
    const row = rows.find((entry) => entry.items.some(({ item }) => item.id === requestedId));
    if (
      row &&
      main.current &&
      !Array.from(main.current.querySelectorAll<HTMLElement>("[data-replay-id]")).some(
        (node) => node.dataset.replayId === requestedId,
      )
    ) {
      main.current.scrollTop = row.top + resultOffset;
      setScroll(main.current.scrollTop);
    }
    const frame = requestAnimationFrame(() => {
      const targets = Array.from(main.current?.querySelectorAll<HTMLElement>("[data-replay-id]") ?? []);
      (targets.find((node) => node.dataset.replayId === requestedId) ?? targets[0] ?? search.current)?.focus();
      handledFocus.current = focusRequest.sequence;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, page.items, rows, resultOffset, deletionOpen, restoreSearchFocus]);
  useLayoutEffect(() => {
    if (!revealRequest || handledReveal.current === revealRequest.sequence || !main.current) return;
    const band = pendingBand.current;
    if (band && band.anchorId !== revealRequest.id) return;
    // Read the committed geometry rather than the initial measurement state:
    // this command is consumed once, including on the mount after viewer return.
    const measuredColumns = results.current?.clientWidth
      ? Math.max(1, Math.floor((results.current.clientWidth + 18) / 302))
      : columns;
    const layout = libraryLayoutRows(page.items, measuredColumns, view, hintBandKey);
    const anchorRow = layout.find(row => row.items.some(({ item }) => item.id === revealRequest.id));
    // The host can retain an earlier page while the new reveal is published.
    // A repeated band heading on that page does not identify its global anchor.
    if (!anchorRow) return;
    const bandRow = band && layout.find(row => row.bandKey === band.key);
    const row = bandRow ?? anchorRow;
    const offset = results.current
      ? results.current.getBoundingClientRect().top - main.current.getBoundingClientRect().top + main.current.scrollTop
      : resultOffset;
    // List rows are already offset by the column header in the DOM. When
    // scrolled, the pinned header occupies that same space above the target.
    main.current.scrollTop = row.top + offset;
    const achieved = main.current.scrollTop;
    handledReveal.current = revealRequest.sequence;
    setScroll(achieved);
    if (bandRow) {
      setJumpedBand(bandRow.bandKey ?? null);
      if (!reducedMotion) setFlashBand(bandRow.bandKey ?? null);
      pendingBand.current = null;
    }
    // Save the actual position for item reveals as well as band jumps.
    onScrollTopChange?.(achieved);
  }, [revealRequest, page.items, columns, view, resultOffset, hintBandKey, reducedMotion, onScrollTopChange]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "f" &&
        !sourcesOpen &&
        !deletionOpen &&
        !overlay &&
        !filter &&
        !save &&
        !(selected && modal)
      ) {
        event.preventDefault();
        if (main.current && main.current.scrollTop !== 0) {
          main.current.scrollTop = 0;
          setScroll(0);
          setJumpedBand(null);
          onScrollTopChange?.(0);
        }
        search.current?.focus({ preventScroll: true });
        setSearchSuggestions(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sourcesOpen, overlay, filter, selected, modal, deletionOpen, save, onScrollTopChange]);
  useEffect(() => {
    if (requestedPage.current.key !== pagingBoundary) requestedPage.current = { key: pagingBoundary };
    if (!measured || !main.current || !page.items.length || props.loading || props.loadingMore || props.updating ||
      props.error || props.paginationError || resultsUnavailable || deletionOpen || sourcesOpen || overlay || filter ||
      save || searchSuggestions || modal && hasSelection) return;
    // Read the actual scroll after layout reanchoring, not the prior render's offset.
    const top = main.current.scrollTop;
    const direction = pageStart > 0 && top <= resultOffset + 200 && onLoadPrevious ? "before" :
      page.next && top + viewportHeight >= resultOffset + totalHeight + (view === "list" ? LIBRARY_LIST_HEADER_HEIGHT : 0) - 400 && onLoadMore ? "after" : null;
    if (!direction || requestedPage.current[direction]) return;
    requestedPage.current[direction] = true;
    if (direction === "before") onLoadPrevious?.(); else onLoadMore?.();
  }, [pagingBoundary, measured, page.items.length, page.next, pageStart, props.loading, props.loadingMore, props.updating,
    props.error, props.paginationError, onLoadPrevious, onLoadMore, resultsUnavailable, deletionOpen,
    sourcesOpen, overlay, filter, save, searchSuggestions, modal, hasSelection, scroll, resultOffset, totalHeight, viewportHeight, view]);
  const stepBack = (event: { stopPropagation(): void }) => {
    if (filter || save || sourcesOpen || deletionOpen) return;
    if (searchSuggestions) {
      event.stopPropagation();
      setSearchSuggestions(false);
      skipSearchFocus.current = true;
      search.current?.focus();
    } else if (overlay) closeSidebar();
    else if (selected) closePanel();
  };
  const latestStepBack = useRef(stepBack);
  latestStepBack.current = stepBack;
  // Scrolling away from the focused card unmounts it and leaves the focus on the page itself, outside the view.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && event.target === document.body) latestStepBack.current(event);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const paginationFeedback = (direction: "before" | "after") => <>
    {props.loadingMore && (props.loadingDirection ?? "after") === direction &&
      <p role="status" className={direction === "before" ? "lib-sr" : "lib-note"}>{direction === "before" ? "Loading earlier replays…" : "Loading more replays…"}</p>}
    {props.paginationError?.direction === direction && <div role="alert" className="lib-problem">
      <span>{props.paginationError.message}</span>
      <LibraryButton disabled={props.loadingMore} onClick={direction === "before" ? props.onLoadPrevious : props.onLoadMore}>
        {direction === "before" ? "Retry loading earlier replays" : "Retry loading more replays"}
      </LibraryButton>
    </div>}
  </>;
  const scopeName = openSaved
    ? openSaved.item.name
    : collectionId
    ? collections.find((c) => c.id === collectionId)?.name ?? "Collection"
    : query.scope?.kind === "recent"
    ? "Recent"
    : query.scope?.kind === "favourites"
    ? "Favourites"
    : "Library";
  // Nothing was searched or changed, so there is no mistake to correct.
  const savedEmpty = !!openSaved && !openSaved.edited && !query.search && !emptyCategory;
  const relevantSources = connectedSources.filter(
    (source) => source.kind !== "imported" || source.hasIndexHistory === true || source.observations > 0,
  );
  const troubledSources = connectedSources.filter((source) => librarySourceProblems(source).length > 0);
  const sourceNoticeDetail = troubledSources
    .map(
      (source) =>
        `${SOURCE_LABELS[source.kind]}: ${librarySourceProblems(source)
          .map((problem) => problem.title)
          .join("; ")}.`,
    )
    .join(" ");
  const quickSources = connectedSources.filter(source => source.kind !== "imported" && source.quickAvailable);
  const canRefresh = !refreshing && !scanActive && quickSources.length > 0;
  const refreshHint = refreshing || scanActive ? "A scan is in progress. Open Sources for progress or to stop it."
    : !props.sources.status ? "Checking available sources…"
    : !quickSources.length ? "Open Sources and complete Scan now before using Quick refresh."
    : `Look for new scores and replay files in ${quickSources.map(source => SOURCE_LABELS[source.kind]).join(", ")}. Use Scan now in Sources for changed or removed files.`;
  // Service status already normalizes active work; pending alone can be retained dirty intent after failure.
  const emptyLibraryMessage =
    resultsUnavailable
      ? { title: "Library unavailable", detail: "The current replay count could not be read. Open Sources to review the problem." }
      : indexUpdating
      ? { title: "Updating your replay library", detail: "Your replays appear here when this update finishes." }
      : sourceWork.includes("scanning")
      ? {
          title: "Indexing your replay library",
          detail: "Your connected sources are being indexed. Replays appear as their records become available.",
        }
      : sourceWork.includes("queued")
      ? {
          title: "Preparing your replay library",
          detail: "Source indexing is queued. You can check its progress in Sources.",
        }
      : sourceWork.includes("waiting-for-viewer")
      ? {
          title: "Library indexing is waiting",
          detail: "Source indexing is waiting for the viewer. Its current status is available in Sources.",
        }
      : props.loading || props.updating || refreshing || !props.sources.status
      ? {
          title: "Reading your replay library",
          detail: "Checking the current index and source status.",
        }
      : relevantSources.length > 0 && relevantSources.every((source) => source.state === "error")
      ? { title: "Hindsight can't read your sources", detail: sourceNoticeDetail }
      : relevantSources.length
      ? {
          title: "No replays found",
          detail: "No replays are currently indexed from your connected sources. Check Sources or import replay files.",
        }
      : null;
  const saveItem = save
    ? selected?.item.id === save.id
      ? selected.item
      : page.items.find((item) => item.id === save.id)
    : undefined;
  const renderItem = ({ item, index }: LibraryLayoutRow["items"][number]) => {
    const Component = view === "grid" ? LibraryReplayCard : LibraryReplayRow;
    return (
      <Component
        key={item.id}
        item={item}
        listColumns={listLayout.columns}
        sort={query.sort}
        resource={props.resources?.[item.id]}
        index={index + (props.pageStart ?? 0)}
        selected={(selected?.item.id ?? props.pendingSelection) === item.id}
        onSelect={() => {
          opener.current =
            Array.from(main.current?.querySelectorAll<HTMLElement>("[data-replay-id]") ?? []).find(
              (el) => el.dataset.replayId === item.id,
            ) ?? null;
          onSelect(item.id);
        }}
        onOpen={() => props.openError?.replayId === item.id && props.openError.reason === "exact-map-unavailable" ? onSelect(item.id) : props.onOpen(item.id)}
        onSave={(anchor) => setSave({ id: item.id, anchor })}
      />
    );
  };
  return (
    <LibraryRulesBadgeContext.Provider value={props.rulesBadge ?? "stable"}>
    <Box
      sx={[libraryViewSx, libraryRefinementSx]}
      data-testid="replay-library"
      onFocusCapture={event => {
        if (deletionRestoredFocus.current && event.target !== deletionRestoredFocus.current) deletionRestoredFocus.current = null;
      }}
      onBlurCapture={event => {
        if (event.target === deletionRestoredFocus.current && event.relatedTarget instanceof Node && event.relatedTarget.isConnected)
          deletionRestoredFocus.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") stepBack(event);
      }}
    >
      <header className="lib-header">
        <button
          type="button"
          ref={toggle}
          className="lib-button"
          aria-label={sideVisible ? "Hide library sidebar" : "Show library sidebar"}
          aria-expanded={sideVisible}
          aria-controls="library-sidebar"
          onClick={() => (!dockedSidebar ? setOverlay(!overlay) : props.onSidebarChange(!sidebarShown))}
        >
          <LibraryIcon name="sidebar" />
        </button>
        <div className="lib-row">
          <RewindLogo size={24} />
          <strong style={{ fontSize: 15, letterSpacing: "-.02em" }}>Hindsight</strong>
        </div>
        <span className="lib-spacer lib-refresh-status" role="status" title={props.sources.quickRefreshMessage}>
          {props.sources.quickRefreshMessage}
        </span>
        {props.onQuickRefresh && (
          <button type="button" className="lib-button lib-refresh" aria-label="Quick refresh" title={refreshHint}
            aria-disabled={!canRefresh} aria-busy={refreshing}
            onClick={() => { if (canRefresh) void props.onQuickRefresh?.(); }}>
            <LibraryIcon name="refresh" />
            <span className="lib-hide-small">Quick refresh</span>
          </button>
        )}
        <button type="button" ref={sourcesButton} className="lib-button" onClick={openSources}>
          <LibraryIcon name="folder" />
          Sources
        </button>
        {!props.nowPlaying && props.onOpenReplayFile && (
          <GlowButton
            sx={{ "&&": libraryOpenButtonSx }}
            aria-label="Open replay"
            aria-keyshortcuts="F2"
            title="Open replay · F2"
            onClick={() => void props.onOpenReplayFile?.()}
          >
            <svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true"><rect x="1" y="1" width="5" height="3" rx=".8" fill={c.accentSoft} /><rect x="1" y="3" width="12" height="8" rx="1.2" fill="none" stroke={c.accentSoft} strokeWidth="1.4" /></svg>
            Open replay
            <span className="lib-open-shortcut" aria-hidden="true">F2</span>
          </GlowButton>
        )}
        {props.nowPlaying && (
          <LibraryButton
            className="lib-now"
            aria-label={`Back to ${props.nowPlaying.title} in the viewer${
              props.nowPlaying.position ? `, at ${props.nowPlaying.position}` : ""
            }`}
            onClick={props.onReturnToViewer}
          >
            <span aria-hidden="true" className="lib-now-art">
              {props.nowPlaying.artUrl && (
                <img
                  src={props.nowPlaying.artUrl}
                  alt=""
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              )}
            </span>
            <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
              <span style={{ maxWidth: 190, overflow: "hidden", textOverflow: "ellipsis" }}>
                {props.nowPlaying.title}
              </span>
              <span className="lib-mono lib-muted" style={{ fontSize: 10 }}>
                open in viewer{props.nowPlaying.position ? ` · ${props.nowPlaying.position}` : ""}
              </span>
            </span>
            <LibraryIcon name="chevron" />
          </LibraryButton>
        )}
      </header>
      {props.onDeletionAction && <LibraryDeletionNotice operation={props.deletion} pending={props.deletionPending} onAction={deletionAction} />}
      <div role="status" aria-live="polite" className="lib-sr">
        {props.pendingSelection ? "Reading replay details…" : props.announcement ?? ""}
      </div>
      <div className="lib-body">
        {sideVisible && (
          <>
            {!dockedSidebar && (
              <button
                type="button"
                className="lib-scrim"
                aria-label="Close library sidebar"
                tabIndex={-1}
                onClick={closeSidebar}
              />
            )}
            <nav
              ref={sidebar}
              id="library-sidebar"
              className="lib-sidebar"
              aria-label="Library views"
              role={!dockedSidebar ? "dialog" : undefined}
              aria-modal={!dockedSidebar ? true : undefined}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !dockedSidebar && !document.querySelector(".lib-popover")) {
                  e.stopPropagation();
                  closeSidebar();
                }
              }}
            >
              {(
                [
                  ["all", "All replays", "grid"],
                  ["recent", "Recent", "clock"],
                  ["favourites", "Favourites", "heart"],
                ] as const
              ).map(([kind, label, icon]) => (
                <LibraryButton
                  key={kind}
                  className="lib-scope"
                  aria-current={!openSaved && (query.scope?.kind ?? "all") === kind ? "page" : undefined}
                  onClick={() => changeScope({ kind })}
                >
                  <LibraryIcon name={icon} />
                  <span className="lib-spacer">{label}</span>
                  <span className="lib-mono lib-muted">
                    {props.scopeCounts?.[kind]?.toLocaleString() ?? "—"}
                  </span>
                </LibraryButton>
              ))}
              {savedFilters && onSavedFilterAction && (
                <LibrarySavedFilterList
                  view={savedFilters}
                  current={savedView}
                  collections={collectionNames}
                  openId={openSaved?.item.id}
                  onSaved={() => { if (!dockedSidebar) closeSidebar(); }}
                  onPickFilters={() => {
                    // The Filters panel takes the focus, so the narrow sidebar must not send it to its own button.
                    setOverlay(false);
                    if (filtersButton.current) setFilter({ anchor: filtersButton.current, saving: true });
                  }}
                  onAction={onSavedFilterAction}
                  onOpen={(id) => {
                    void onSavedFilterAction({ type: "open", id });
                    if (!dockedSidebar) closeSidebar();
                  }}
                />
              )}
              <LibraryCollections
                collections={collections}
                query={query}
                onScope={(id) => changeScope({ kind: "collection", id })}
                onCollectionCreate={props.onCollectionCreate}
                onCollectionRename={props.onCollectionRename}
                onCollectionDelete={props.onCollectionDelete}
              />
              {props.collectionsNext && (
                <LibraryButton onClick={props.onLoadMoreCollections}>More collections</LibraryButton>
              )}
              <p className="lib-note" style={{ margin: "26px 10px" }}>
                Save a replay with the bookmark on its card, or Add to collection in the replay panel.
              </p>
            </nav>
          </>
        )}
        <main
          ref={main}
          className="lib-main"
          aria-label="Replay library"
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop;
            setScroll(top);
            setJumpedBand(null);
            if (searchSuggestions && search.current &&
                search.current.getBoundingClientRect().bottom <= e.currentTarget.getBoundingClientRect().top)
              setSearchSuggestions(false);
            props.onScrollTopChange?.(top);
          }}
        >
          <div className="lib-main-inner">
            <div className="lib-title-row">
              <div className="lib-title-group">
              <h1 className="lib-title">{scopeName}</h1>
              {openSaved?.edited && <span className="lib-muted">· edited</span>}
              <span className="lib-mono lib-muted lib-title-count">
                {resultsUnavailable ? "Count unavailable" : pendingSubmission ? "Checking scores…" : pendingPage || provisionalZero ? "Reading replays…" : `${page.total.toLocaleString()} ${page.total === 1 ? "replay" : "replays"}`}
              </span>
              </div>
              <LibraryActivity sources={props.sources} loading={props.initialLoading} listedCount={props.scopeCounts?.all}
                announce={!sourcesOpen} onOpenSources={openSources} onShowFailures={showFailures} />
            </div>
            <div className="lib-toolbar">
              <div
                className="lib-search"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSearchSuggestions(false);
                }}
              >
                <LibraryIcon name="search" />
                <input
                  ref={search}
                  aria-label="Search replays"
                  placeholder="Search title, artist, mapper or player"
                  value={query.search ?? ""}
                  onFocus={() => {
                    if (skipSearchFocus.current) skipSearchFocus.current = false;
                    else setSearchSuggestions(true);
                  }}
                  onClick={() => setSearchSuggestions(true)}
                  onKeyDown={(event) => {
                    if (searchSuggestions && event.key === "Escape") {
                      event.stopPropagation();
                      setSearchSuggestions(false);
                    } else if (searchSuggestions && event.key === "ArrowDown") {
                      event.preventDefault();
                      event.currentTarget.parentElement
                        ?.querySelector<HTMLButtonElement>(".lib-search-suggestions button")
                        ?.focus();
                    }
                  }}
                  onChange={(e) => {
                    setSearchSuggestions(true);
                    onQueryChange({ ...query, search: e.target.value, cursor: undefined });
                  }}
                />
                <span className="lib-mono lib-muted lib-hide-small" style={{ paddingRight: 12, fontSize: 10 }}>
                  Ctrl+F
                </span>
                {searchSuggestions && !filter && (
                  <div className="lib-search-suggestions" aria-label="Filter suggestions">
                    {searchConversion && (
                      <LibraryButton
                        className="lib-menu-item"
                        onClick={() => {
                          const filters = [...(query.filters ?? [])];
                          for (const converted of searchConversion.filters ?? []) {
                            const index = filters.findIndex((active) => active.field === converted.field);
                            if (index < 0) filters.push(converted);
                            else filters[index] = converted;
                          }
                          skipSearchFocus.current = true;
                          setSearchSuggestions(false);
                          onQueryChange({ ...query, search: searchConversion.search, filters, cursor: undefined });
                          search.current?.focus();
                        }}
                      >
                        <span>
                          {searchConversion.filters?.length === 1
                            ? "Turn this into a filter"
                            : `Turn these into ${searchConversion.filters?.length} filters`}
                          <span className="lib-note" style={{ display: "block" }}>
                            {searchConversion.filters?.map((active) => libraryFilterLabel(active, undefined, collectionNames)).join(" · ")}
                          </span>
                        </span>
                      </LibraryButton>
                    )}
                    <div className="lib-label">{query.search ? "Filters" : "Common filters"}</div>
                    {libraryFilterSuggestions(query.search ?? "").map((field) => (
                      <LibraryButton
                        key={field}
                        className="lib-menu-item"
                        onClick={() => {
                          skipSearchFocus.current = true;
                          setSearchSuggestions(false);
                          onQueryChange({
                            ...query,
                            search: librarySearchWithoutFieldWords(query.search ?? "", field),
                            cursor: undefined,
                          });
                          if (search.current) setFilter({ anchor: search.current, field });
                        }}
                      >
                        {FILTER_LABELS[field]}
                      </LibraryButton>
                    ))}
                    <div className="lib-all-filters" role="group" aria-label="All filters">
                      <LibraryButton
                        className="lib-all-filters-button"
                        aria-describedby="library-all-filters-description"
                        onClick={() => {
                          skipSearchFocus.current = true;
                          setSearchSuggestions(false);
                          if (search.current) setFilter({ anchor: search.current });
                        }}
                      >
                        <LibraryIcon name="filter" />
                        <span className="lib-spacer">Browse all filters</span>
                        <LibraryIcon name="chevron" />
                      </LibraryButton>
                      <p id="library-all-filters-description" className="lib-note">{FILTER_DIRECTORY_DESCRIPTION}</p>
                    </div>
                  </div>
                )}
              </div>
              <button type="button" ref={filtersButton} className="lib-button lib-raised"
                aria-haspopup="dialog" aria-expanded={!!filter}
                onClick={(e) => setFilter(filter ? null : { anchor: e.currentTarget })}>
                <LibraryIcon name="filter" />
                Filters
              </button>
              <select
                aria-label="Sort replays"
                value={query.sort ?? "pp"}
                onChange={(e) => sort(e.target.value as LibrarySort)}
              >
                {Object.entries(LIBRARY_SORTS).map(([value, entry]) => (
                  <option key={value} value={value}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <LibraryButton
                className="lib-raised"
                aria-label="Reverse sort direction"
                onClick={() =>
                  onQueryChange({
                    ...query,
                    direction:
                      (query.direction ?? LIBRARY_SORTS[query.sort ?? "pp"].direction) === "asc" ? "desc" : "asc",
                    cursor: undefined,
                  })
                }
              >
                <LibraryIcon name="sort" />
                <span className="lib-hide-small">
                  {(query.direction ?? LIBRARY_SORTS[query.sort ?? "pp"].direction) === "asc"
                    ? "Low to high"
                    : "High to low"}
                </span>
              </LibraryButton>
              <div className="lib-row" role="group" aria-label="Replay layout" style={{ gap: 0 }}>
                {(
                  [
                    ["grid", "Grid"],
                    ["list", "List"],
                  ] as const
                ).map(([layout, label]) => (
                  <LibraryButton
                    key={layout}
                    aria-label={`${label} view`}
                    aria-pressed={view === layout}
                    className="lib-choice"
                    onClick={() => props.onViewChange(layout)}
                  >
                    <LibraryIcon name={layout} />
                  </LibraryButton>
                ))}
              </div>
            </div>
            <div className="lib-quick">
              <div
                className="lib-row"
                role="group"
                aria-label="Quick source filter"
                style={{ gap: 0, flexWrap: "wrap" }}
              >
                <span className="lib-label" style={{ fontSize: 10, marginRight: 14 }}>Source</span>
                {(
                  [
                    ["all", "All"],
                    ["stable", "osu! local"],
                    ["replays", "Replays folder"],
                    ["lazer", "osu!lazer"],
                    ["imported", "Imported"],
                  ] as const
                ).map(([kind, label]) => {
                  const active = query.filters?.find((f) => f.field === "source");
                  const isActive =
                    kind === "all" ? !active : !!active && "values" in active && active.values.includes(kind);
                  return (
                    <LibraryButton
                      key={kind}
                      title={kind === "all" ? "Unique replays across sources" : "The same replay may appear in several sources."}
                      aria-pressed={isActive}
                      className="lib-choice"
                      style={{ fontSize: 11.5, minHeight: 26, padding: "3px 7px" }}
                      onClick={() => quickFacet("source", kind === "all" ? null : kind)}
                    >
                      {label}
                      <span className="lib-mono lib-muted" style={{ fontSize: 10, minWidth: "5ch", textAlign: "right" }}>
                        {kind === "all"
                          ? props.scopeCounts?.all?.toLocaleString()
                          : props.sourceCounts?.[kind]?.toLocaleString()}
                      </span>
                    </LibraryButton>
                  );
                })}
              </div>
              <div className="lib-row" role="group" aria-label="Quick grade filter" style={{ gap: 2 }}>
                <span className="lib-label" style={{ fontSize: 10, marginRight: 12 }}>Grade</span>
                <LibraryButton className="lib-choice" aria-label="All grades"
                  aria-pressed={!query.filters?.some(f => f.field === "grade")}
                  style={{ fontSize: 11.5, minHeight: 26, padding: "3px 7px" }}
                  onClick={() => quickFacet("grade", null)}>All</LibraryButton>
                {LIBRARY_QUICK_GRADES.map((grade) => {
                  const active = query.filters?.find((f) => f.field === "grade");
                  const chosen = !!active && "values" in active && active.values.includes(grade);
                  return (
                    <LibraryButton
                      key={grade}
                      aria-label={`Grade ${grade}`}
                      aria-pressed={chosen}
                      style={{
                        minWidth: 30,
                        height: 28,
                        minHeight: 28,
                        padding: "0 5px",
                        fontSize: 13.5,
                        letterSpacing: "-.01em",
                        color: !active || chosen ? libraryGradeColor({ grade, mods: [] }) : c.textDim,
                        fontWeight: 600,
                        boxShadow: `inset 0 -2px 0 ${chosen ? "currentColor" : "transparent"}`,
                        borderRadius: 0,
                      }}
                      onClick={() => quickFacet("grade", grade)}
                    >
                      {grade}
                    </LibraryButton>
                  );
                })}
              </div>
              {(
                [
                  ["mods", "Mods"],
                  ["player", "Player"],
                ] as const
              ).map(([field, label]) => {
                const active = query.filters?.find((filter) => filter.field === field),
                  text = active
                    ? libraryFilterLabel(active, props.myNames?.names)
                    : `${label} ${field === "player" ? "Everyone" : "Any"}`;
                return (
                  <LibraryButton
                    key={field}
                    title={text}
                    onClick={(e) => setFilter({ anchor: e.currentTarget, field })}
                  >
                    <span className="lib-quick-value">{text}</span>
                    <LibraryIcon name="down" />
                  </LibraryButton>
                );
              })}
            </div>
            {(!!filters.length || openSaved?.edited) && (
              <div className="lib-row" style={{ flexWrap: "wrap" }}>
                {props.failureReturnQuery && (
                  <LibraryButton className="lib-raised" onClick={() => {
                    onQueryChange({ ...props.failureReturnQuery, sort: query.sort, direction: query.direction });
                    filtersButton.current?.focus();
                  }}>Back to previous results</LibraryButton>
                )}
                {filters.map((active) => (
                  <span className="lib-chip lib-filter-chip" key={active.field}>
                    <LibraryButton
                      className="lib-filter-chip-edit"
                      title={libraryFilterLabel(active, props.myNames?.names, collectionNames)}
                      onClick={(e) => setFilter({ anchor: e.currentTarget, field: active.field })}
                    >
                      <span>{libraryFilterLabel(active, props.myNames?.names, collectionNames)}</span>
                    </LibraryButton>
                    <LibraryButton
                      className="lib-filter-chip-remove"
                      data-library-clear-filter
                      aria-label={`Remove ${FILTER_LABELS[active.field]} filter`}
                      onClick={() =>
                        onQueryChange({
                          ...query,
                          cursor: undefined,
                          filters: query.filters?.filter((f) => f.field !== active.field),
                        })
                      }
                    >
                      <LibraryIcon name="close" />
                    </LibraryButton>
                  </span>
                ))}
                {!!filters.length && (
                  <LibraryButton data-library-clear-filter onClick={() => onQueryChange({ ...query, filters: [], cursor: undefined })}>
                    Clear filters
                  </LibraryButton>
                )}
                {savedFilters && onSavedFilterAction && (
                  <LibrarySavedFilterControls
                    view={savedFilters}
                    current={savedView}
                    collections={collectionNames}
                    openId={props.openSavedFilter}
                    onAction={onSavedFilterAction}
                    onReset={(saved) => onQueryChange({ ...query, filters: saved.filters, ...saved.order, cursor: undefined })}
                    onDone={() => filtersButton.current?.focus()}
                  />
                )}
              </div>
            )}
            {undo?.target === matchKey && props.onRestoreSearch && (
              <div className="lib-row">
                <span className="lib-note" role="status">
                  {undo.failed ? "Couldn’t restore the previous search. Your current results are unchanged."
                    : undo.busy ? "Restoring previous search…" : "Search or filters cleared."}
                </span>
                <LibraryButton className="lib-raised" aria-disabled={undo.busy} onClick={() => void undoSearch()}>
                  Undo
                </LibraryButton>
              </div>
            )}
            {page.analysisExcluded > 0 && (
              <p className="lib-note">
                {page.analysisExcluded.toLocaleString()} replays lack data needed by these filters. Filtering doesn't
                start analysis.
              </p>
            )}
            {page.resultExcluded && (
              <div className="lib-note">
                {page.resultExcluded.unknownOutcome > 0 && (
                  <p>
                    {page.resultExcluded.unknownOutcome.toLocaleString()} {page.resultExcluded.unknownOutcome === 1
                      ? "replay has an unknown result." : "replays have an unknown result."}{" "}
                    <LibraryButton
                      onClick={() =>
                        onQueryChange({
                          ...query,
                          cursor: undefined,
                          filters: [
                            ...(query.filters ?? []).filter((filter) => filter.field !== "result"),
                            { field: "result", values: ["unknown"] },
                          ],
                        })
                      }
                    >
                      Result: Unknown
                    </LibraryButton>
                  </p>
                )}
                {page.resultExcluded.missingBreakEvidence > 0 && (
                  <p>
                    {page.resultExcluded.missingBreakEvidence.toLocaleString()} passed replays lack complete
                    slider-break evidence and aren't counted as FC. Filtering doesn't start analysis.{" "}
                    <LibraryButton onClick={openSources}>Analysis settings</LibraryButton>
                  </p>
                )}
              </div>
            )}
            {props.error && props.error !== props.paginationError?.message && (
              <div role="alert" className="lib-problem">
                <strong>Library results couldn't be read.</strong>
                <details>
                  <summary>Details</summary>
                  <pre>{props.error}</pre>
                </details>
                <LibraryButton onClick={() => onQueryChange({ ...query })}>Refresh results</LibraryButton>
              </div>
            )}
            {props.problem && (
              <div role="alert" className="lib-problem">
                <strong>{props.problem.title}</strong>
                <details>
                  <summary>Details</summary>
                  <pre>{props.problem.detail}</pre>
                </details>
                <LibraryButton onClick={() => props.onDismissProblem?.()}>Dismiss</LibraryButton>
              </div>
            )}
            {props.openError && props.openError.replayId !== selected?.item.id && (
              <div role="alert" className="lib-problem">
                <strong>The replay couldn't be opened.</strong>
                <details><summary>Details</summary><pre>{props.openError.message}</pre></details>
              </div>
            )}
            {pendingPage && (
              <p role="status" className={!hasRows && !pendingList ? "lib-note" : "lib-sr"}
                style={!hasRows && !pendingList ? { textAlign: "center", padding: "48px 16px" } : undefined}>
                {/* A scan alternates between reading and committing batches. Keep one message across those cycles. */}
                {indexUpdating && !scanActive && !refreshing ? "Updating indexed results…" : "Reading indexed replays…"}
              </p>
            )}
            {!pendingPage && !emptyCategory && props.updating && !hasRows && (
              <p role="status" className="lib-sr">
                Updating indexed results…
              </p>
            )}
            {pendingSubmission && !pendingList && <p className="lib-note">Preparing score submission results…</p>}
            {!page.items.length && !pendingList && !pendingSubmission &&
              !pendingPage && (
              <div className="lib-empty">
                <h2>
                  {resultsUnavailable ? emptyLibraryMessage?.title : page.total
                    ? "This page is unavailable"
                    : savedEmpty
                    ? "No replays match yet"
                    : filtered && !emptyCategory
                    ? "No replays match"
                    : query.scope?.kind === "recent"
                    ? "No recent replays"
                    : query.scope?.kind === "favourites"
                    ? "No favourite replays yet"
                    : scoped
                    ? "This collection is empty"
                    : emptyLibraryMessage?.title ?? "Your replay library starts here"}
                </h2>
                <p className="lib-note">
                  {resultsUnavailable ? emptyLibraryMessage?.detail : page.total
                    ? "Refresh these results to continue browsing."
                    : savedEmpty
                    ? "New plays appear here by themselves."
                    : meHidesResults
                    ? "Me matches your saved names. Remove the player filter to include replays without a player name."
                    : filtered && !emptyCategory
                    ? "Try a shorter search or remove a filter."
                    : query.scope?.kind === "recent"
                    ? "Replays played in the last 7 days appear here. Browse All replays to find your other plays."
                    : query.scope?.kind === "favourites"
                    ? "Add a replay to Favourites from its bookmark or replay panel."
                    : scoped
                    ? "Save a replay to this collection with its bookmark or Add to collection in the replay panel."
                    : emptyLibraryMessage?.detail ??
                      "Connect osu! stable, its Replays folder, or osu!lazer in Sources, or import replay files."}
                </p>
                {!scoped &&
                  !query.search &&
                  !query.filters?.length &&
                  sourceWork.some((state) => state && ["scanning", "queued", "waiting-for-viewer"].includes(state)) && (
                    <ul className="lib-index-progress">
                      {connectedSources
                        .filter((source) => source.kind !== "imported")
                        .map((source) => (
                          <li key={source.sourceId}>
                            {SOURCE_LABELS[source.kind]} ·{" "}
                            {librarySourceProgressText(source)}
                          </li>
                        ))}
                    </ul>
                  )}
                {!resultsUnavailable && visibleSuggestions.length > 0 && (
                  <div className="lib-removal-suggestions">
                    {visibleSuggestions.map(({ key, label, next, count }, index) => (
                      <LibraryButton
                        key={key}
                        className={count === 0 ? "lib-muted" : count && index === 0 ? "lib-primary" : undefined}
                        onClick={() => {
                          if (props.onRestoreSearch) setUndo({ original: query, previous: props.failureReturnQuery, target: searchKey(next) });
                          onQueryChange(next);
                          restoreSearchFocus();
                        }}
                      >
                        {label} ·{" "}
                        {count === undefined && removalResult?.scope !== removalScope
                          ? "Checking…"
                          : count == null
                          ? "Count unavailable"
                          : `${count.toLocaleString()} ${count === 1 ? "replay" : "replays"}`}
                      </LibraryButton>
                    ))}
                  </div>
                )}
                {page.total ? (
                  <LibraryButton className="lib-raised" onClick={() => onQueryChange({ ...query })}>
                    Refresh results
                  </LibraryButton>
                ) : filtered && !emptyCategory ? null : scoped ? (
                  <LibraryButton className="lib-primary" onClick={() => changeScope({ kind: "all" })}>
                    Browse all replays
                  </LibraryButton>
                ) : (
                  <LibraryButton className="lib-primary" onClick={openSources}>
                    Open Sources
                  </LibraryButton>
                )}
              </div>
            )}
            {paginationFeedback("before")}
            <div className="lib-result-layout">
              <div
                ref={results}
                className="lib-results"
                role={view === "grid" ? "listbox" : undefined}
                aria-label={view === "grid" ? "Replays" : undefined}
                aria-busy={pendingPage || provisionalZero}
                style={{ position: "relative" }}
              >
                <div
                  ref={listScroll}
                  className={view === "list" ? "lib-list-scroll" : undefined}
                  style={view === "list" ? listLayout.style : undefined}
                  onScroll={(event) => props.onScrollLeftChange?.(event.currentTarget.scrollLeft)}
                >
                  <div className={view === "list" ? "lib-list-content" : undefined}
                    role={view === "list" ? "table" : undefined}
                    aria-rowcount={view === "list" ? -1 : undefined}
                    aria-label={view === "list" ? "Replays" : undefined}>
                  {view === "list" && (page.items.length > 0 || pendingList) && (
                    <div className="lib-list-row lib-list-heading" role="row"
                      style={{ transform: `translateY(${Math.max(0, Math.min(totalHeight, scroll - resultOffset))}px)` }}>
                      {listLayout.columns.map((column) => (
                        <div key={column.key} role="columnheader" data-align={column.align}
                          data-column={column.key} data-pin={column.pin}
                          aria-label={column.label}
                          aria-sort={column.sort === activeSort ? (activeDirection === "asc" ? "ascending" : "descending") : undefined}>
                        {column.sort ? (
                          <LibraryButton
                            onClick={() => sortHeader(column.sort as LibrarySort)}
                            aria-label={column.label}
                          >
                            {column.sort === activeSort && <span className="lib-sort-arrow" aria-hidden="true" style={{ transform: activeDirection === "asc" ? "rotate(180deg)" : undefined }}><LibraryIcon name="down" /></span>}
                            {column.label}
                          </LibraryButton>
                        ) : column.key === "artwork" ? null : column.label}
                        </div>
                      ))}
                    </div>
                  )}
                  {pendingList && !page.items.length && (
                    <div role="row">
                      <div role="cell" aria-colspan={listLayout.columns.length} className="lib-note" style={{ padding: "16px 8px" }}>
                        {pendingSubmission ? "Preparing score submission results…" : "Loading replays…"}
                      </div>
                    </div>
                  )}
                  <div style={{ height: firstTop }} aria-hidden="true" />
                  <div>
                    {visibleRows.map((row) =>
                      row.label ? (
                        <div role={view === "list" ? "row" : undefined} key={`band:${row.top}`}>
                        <div
                          role={view === "list" ? "cell" : undefined}
                          aria-colspan={view === "list" ? listLayout.columns.length : undefined}
                          className={`lib-band${ppHint?.key === row.bandKey ? " lib-band-with-hint" : ""}${flashBand === row.bandKey ? " lib-band-flash" : ""}`}
                          data-band-key={row.bandKey}
                          style={{ height: row.height, margin: 0 }}
                        >
                          <div className="lib-row">
                            <span className="lib-band-heading">{displayBand(row.label)}</span>
                            {props.bands?.find((band) => band.key === row.bandKey)?.count !== undefined && (
                              <span className="lib-mono lib-muted" style={{ fontWeight: 400, fontSize: 11 }}>
                                {props.bands.find((band) => band.key === row.bandKey)?.count.toLocaleString()}{" "}
                                {props.bands.find((band) => band.key === row.bandKey)?.count === 1 ? "play" : "plays"}
                              </span>
                            )}
                          </div>
                          {ppHint && ppHint.key === row.bandKey && (
                            <div className="lib-note">
                              <span>
                                Earned PP is known for {ppHint.known.toLocaleString()} of {page.total.toLocaleString()}{" "}
                                {page.total === 1 ? "replay" : "replays"}. The rest are listed last.
                              </span>
                              <LibraryButton onClick={() => sort("date")}>Sort by date played</LibraryButton>
                            </div>
                          )}
                        </div>
                        </div>
                      ) : (
                        <div
                          key={`row:${row.top}`}
                          className={view === "grid" ? "lib-grid" : undefined}
                          style={{
                            height: row.height,
                            ...(view === "grid"
                              ? { gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`, paddingBottom: 18 }
                              : {}),
                          }}
                        >
                          {row.items.map(renderItem)}
                        </div>
                      ),
                    )}
                  </div>
                  <div style={{ height: Math.max(0, totalHeight - lastBottom) }} aria-hidden="true" />
                  </div>
                </div>
                {paginationFeedback("after")}
              </div>
              {!!props.bands?.length && (
                <nav className="lib-rail" aria-label="Jump to replay band">
                  <span className="lib-rail-caption">{LIBRARY_SORTS[query.sort ?? "pp"].label}</span>
                  {props.bands.map((band) => (
                    <LibraryButton
                      key={band.key}
                      className="lib-rail-band"
                      aria-label={`Jump to ${displayBand(band.label)}, ${band.count} ${band.count === 1 ? "replay" : "replays"}`}
                      aria-current={currentBand === band.key ? "true" : undefined}
                      title={`Jump to ${displayBand(band.label)}, ${band.count} ${band.count === 1 ? "replay" : "replays"}`}
                      onClick={() => jumpBand(band.key)}
                    >
                      <span>{libraryBandRailLabel(band.label)}</span>
                    </LibraryButton>
                  ))}
                  {props.bandsNext && <LibraryButton onClick={props.onLoadMoreBands}>More bands</LibraryButton>}
                </nav>
              )}
              {/* Page and band reads settle independently. Keep the list's scrollport
                  width stable after the page arrives, until its rail can be shown. */}
              {(hasRows || pendingList) && !props.bands?.length && (
                <div className="lib-rail" aria-hidden="true" style={{ visibility: "hidden" }} />
              )}
            </div>
          </div>
        </main>
        {selected && (
          <LibraryReplayDetails
            key={selected.item.id}
            selected={selected}
            collections={collections}
            resources={props.resources}
            sameMap={props.sameMap}
            sameMapError={props.sameMapError}
            sameMapOrder={props.sameMapOrder}
            onSortPlays={props.onSortPlays}
            onCompareReference={props.onCompareReference}
            memberships={props.memberships}
            onLoadMoreMemberships={props.onLoadMoreMemberships}
            onOpen={props.onOpen}
            onCompare={props.onCompare}
            openError={props.openError}
            onRevealFile={props.onRevealFile}
            onReview={props.onReview}
            onRetryAnalysis={props.onRetryAnalysis}
            onSelect={onSelect}
            onShowAllPlays={props.onShowAllPlays}
            onLoadMorePlays={props.onLoadMorePlays}
            onSave={(anchor) => setSave({ id: selected.item.id, anchor })}
            onClose={closePanel}
            onOpenSources={openSources}
            onDelete={props.onDeletionAction ? anchor => deletionAction({ type: "preview", replayId: selected.item.id }, anchor) : undefined}
            modal={modal}
          />
        )}
      </div>
      {filter && (
        <LibraryFilters {...props} updating={props.updating || props.filterCountsUnavailable}
          anchor={filter.anchor} placementAnchor={filtersButton.current} initialField={filter.field} hint={filter.saving ? saveHint : undefined} onClose={restoreFocus => {
          if (restoreFocus && !filter.anchor.isConnected) filtersButton.current?.focus();
          setFilter(null);
        }} />
      )}
      {save && saveItem && (
        <LibraryMemberships
          item={saveItem}
          collections={collections}
          memberships={props.memberships}
          collectionsNext={props.collectionsNext}
          onLoadMoreCollections={props.onLoadMoreCollections}
          onLoadMoreMemberships={props.onLoadMoreMemberships}
          anchor={save.anchor}
          onClose={() => setSave(null)}
          onFavourite={props.onFavourite}
          onMembership={props.onMembership}
          onCollectionCreate={props.onCollectionCreate}
        />
      )}
      {sourcesOpen && (
        <LibrarySources
          sources={props.sources}
          onSourceAction={props.onSourceAction}
          onAnalysisSettings={props.onAnalysisSettings}
          onLocateStable={props.onLocateStable}
          onShowFailures={showFailures}
          onClose={closeSources}
        />
      )}
      {props.deletion?.open && props.onDeletionAction && <LibraryDeletionDialog operation={props.deletion} onAction={deletionAction} />}
    </Box>
    </LibraryRulesBadgeContext.Provider>
  );
}
