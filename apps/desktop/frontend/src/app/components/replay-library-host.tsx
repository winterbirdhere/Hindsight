import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useObservable } from "rxjs-hooks";
import { Box, Button, IconButton } from "@mui/material";
import { ChevronLeft, ChevronRight, VideoLibraryOutlined } from "@mui/icons-material";
import { ReplayLibraryView } from "./replay-library/ReplayLibraryView";
import { LibraryUiCoordinator } from "../services/library/library-ui-coordinator";
import { DockButtonLabel, dockIconButton, dockTextButton } from "./analyzer/DockIconButtons";
import { preventPointerFocus } from "../utils/focus";
import { REWIND_COLORS, REWIND_FONTS } from "../styles/tokens";
import { InspectorKeyboardScope } from "../providers/InspectorProvider";
import type { ReplayLibraryViewProps } from "./replay-library/library-view-types";
import { useOpenReplayAction } from "../hooks/open-replay";
import { ReplayOpeningContext } from "../hooks/replay-load-state";
import { LibraryWelcome, type LibraryWelcomeResult } from "./library-welcome/LibraryWelcome";
import { firstScanRunning, libraryIndexedBefore, libraryWelcomeMode, type LibraryWelcomeMode } from "./library-welcome/welcome-rules";
import { WELCOME_EXIT_MS } from "./library-welcome/welcome-style";
import { CarriedLogoExit } from "./library-welcome/CarriedLogoExit";
import { readSetupLogo } from "../screens/setup/setup-logo-handoff";

const LibraryHostContext = createContext<LibraryUiCoordinator | null>(null);
export const useLibraryUi = () => useContext(LibraryHostContext);

const replayTimelineInput = 'input[type="range"][name="replay-timeline"]';

function viewerNavigationOwnsKey(event: KeyboardEvent): boolean {
  const focus = event.target instanceof Element ? event.target : document.activeElement;
  if (
    focus?.closest(
      `input:not(${replayTimelineInput}), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="dialog"], [role="menu"], [role="listbox"], .MuiModal-root`,
    )
  )
    return false;
  // Portaled dialogs are outside the retained viewer wrapper. They keep keyboard ownership,
  // including their opening transition before focus has reached a dialog control.
  return !Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open], .MuiModal-root')).some((modal) => {
    if (modal.closest('[hidden], [inert], [aria-hidden="true"], .MuiModal-hidden')) return false;
    const style = window.getComputedStyle(modal);
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

/** Lives above both screens; StrictMode cleanup does not destroy the remounted session owner. */
export function LibraryHostProvider({
  coordinator,
  viewerActive,
  children,
}: {
  coordinator: LibraryUiCoordinator;
  viewerActive: boolean;
  children: ReactNode;
}) {
  const lifetime = useRef({ owner: coordinator, sequence: 0 });
  useEffect(() => {
    const sequence = lifetime.current.sequence + 1;
    lifetime.current = { owner: coordinator, sequence };
    coordinator.connect();
    const resize = () => coordinator.view.setWidth(window.innerWidth);
    resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      queueMicrotask(() => {
        if (lifetime.current.owner !== coordinator || lifetime.current.sequence === sequence) coordinator.dispose();
      });
    };
  }, [coordinator]);
  useEffect(() => {
    if (!viewerActive) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.isComposing &&
        !event.defaultPrevented &&
        event.key.toLowerCase() === "l" &&
        viewerNavigationOwnsKey(event)
      ) {
        event.preventDefault();
        void coordinator.enterLibrary();
      }
    };
    // A pointer seek focuses the timeline, and closing analysis restores that focus.
    // The timeline stops key bubbling to protect its transport controls.
    const timelineKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.matches(replayTimelineInput)) key(event);
    };
    window.addEventListener("keydown", timelineKey, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", timelineKey, true);
      window.removeEventListener("keydown", key);
    };
  }, [coordinator, viewerActive]);
  return <LibraryHostContext.Provider value={coordinator}>
    <ReplayOpeningContext.Provider value={coordinator.view}>{children}</ReplayOpeningContext.Provider>
  </LibraryHostContext.Provider>;
}

export function ReplayLibraryHost() {
  const coordinator = useLibraryUi();
  if (!coordinator) throw new Error("Library host is unavailable");
  return <ConnectedReplayLibrary coordinator={coordinator} />;
}
/** Visibility changes retain the viewer component and its WebGL resources. */
export function LibraryScreenSwitch({ libraryActive, children }: { libraryActive: boolean; children: ReactNode }) {
  return (
    <Box sx={{ position: "relative", width: "100%", height: "100%" }}>
      <div
        aria-hidden={libraryActive || undefined}
        inert={libraryActive || undefined}
        style={{
          position: "absolute",
          inset: 0,
          visibility: libraryActive ? "hidden" : "visible",
          pointerEvents: libraryActive ? "none" : undefined,
        }}
      >
        <InspectorKeyboardScope active={!libraryActive}>{children}</InspectorKeyboardScope>
      </div>
      {libraryActive && (
        <Box sx={{ position: "absolute", inset: 0 }}>
          <ReplayLibraryHost />
        </Box>
      )}
    </Box>
  );
}
// LibraryHost unmounts during viewer navigation. This weak receipt belongs to
// the coordinator session, so a pending changed query is never a new library.
const coordinatorsWithLibraryPage = new WeakSet<LibraryUiCoordinator>();
// "Open now" on the getting-ready screen lasts for this coordinator session only. Nothing is persisted.
const coordinatorsOpenedEarly = new WeakSet<LibraryUiCoordinator>();
// Latched from the session's first status: a Library indexed before is never held by a new source's first scan.
const coordinatorsIndexedBefore = new WeakMap<LibraryUiCoordinator, boolean>();
// Names saved at any point this session keep the names form away until the next session, so removing them all never takes over the Library.
const coordinatorsWithNames = new WeakSet<LibraryUiCoordinator>();
const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(reducedMotionQuery)?.matches === true,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(reducedMotionQuery);
    if (!list) return;
    const update = () => setReduced(list.matches);
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, []);
  return reduced;
}
function ConnectedReplayLibrary({ coordinator }: { coordinator: LibraryUiCoordinator }) {
  const openReplayFile = useOpenReplayAction();
  const state = useObservable(() => coordinator.view.state$, coordinator.view.snapshot());
  if (state.page !== null) coordinatorsWithLibraryPage.add(coordinator);
  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = coordinator.state$.subscribe(notify);
      return () => subscription.unsubscribe();
    },
    [coordinator],
  );
  const getSnapshot = useCallback(() => coordinator.snapshot(), [coordinator]);
  const auxiliary = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const reducedMotion = usePrefersReducedMotion();
  const [openedEarly, setOpenedEarly] = useState(() => coordinatorsOpenedEarly.has(coordinator));
  const [sourcesOnArrival, setSourcesOnArrival] = useState(false);
  const openEarly = (sources: boolean) => {
    coordinatorsOpenedEarly.add(coordinator);
    setSourcesOnArrival(sources);
    setOpenedEarly(true);
  };
  const status = auxiliary.sources.status;
  if (status && !coordinatorsIndexedBefore.has(coordinator)) coordinatorsIndexedBefore.set(coordinator, libraryIndexedBefore(status));
  const indexedBefore = coordinatorsIndexedBefore.get(coordinator) ?? false;
  const early = openedEarly || coordinatorsOpenedEarly.has(coordinator);
  if (auxiliary.myNames?.names?.length) coordinatorsWithNames.add(coordinator);
  const computedMode = libraryWelcomeMode({
    myNames: auxiliary.myNames,
    welcomeSkipped: state.welcomeSkipped,
    status,
    openedEarly: early,
    indexedBefore,
    namesSeen: coordinatorsWithNames.has(coordinator),
  });
  const scanContinues = !early && !indexedBefore && firstScanRunning(status);
  // While Save or Skip finishes, the welcome stays up: Me is committed behind its exit, so the Library appears already filtered.
  const [heldMode, setHeldMode] = useState<LibraryWelcomeMode | null>(null);
  const welcomeMode = heldMode ?? computedMode;
  // The setup screen's logo after Let's go, read once as the Library opens: the welcome takes it over, or, when no
  // welcome is due, it fades out while the Library fades in. Stale (or no setup screen this session): nothing.
  // Once the Library has shown, the logo is spent: a welcome that comes due later starts without it.
  const [carried] = useState(() => readSetupLogo());
  const [logoTaken, setLogoTaken] = useState(false);
  const [logoSpent, setLogoSpent] = useState(false);
  useEffect(() => {
    if (welcomeMode === "names" || welcomeMode === "first-load") setLogoTaken(true);
    else if (welcomeMode === "none") setLogoSpent(true);
  }, [welcomeMode]);
  const finishWelcome = async (result: LibraryWelcomeResult) => {
    const started = Date.now(), continues = scanContinues;
    setHeldMode(computedMode);
    try {
      await coordinator.finishWelcome(result);
      const remaining = continues ? 0 : WELCOME_EXIT_MS - (Date.now() - started);
      if (remaining > 0) await new Promise((resolve) => window.setTimeout(resolve, remaining));
    } finally {
      setHeldMode(null);
    }
  };
  const [filterPageRefreshing, setFilterPageRefreshing] = useState(false);
  const filterRefreshSequence = useRef(0);
  const refreshFilterPage = async () => {
    const request = ++filterRefreshSequence.current;
    const original = coordinator.view.snapshot();
    setFilterPageRefreshing(true);
    try {
      await coordinator.view.refreshPreservingWindow();
      // A window read already in progress may have sampled yesterday's relative date.
      // Let it settle, then take a fresh reading for the still-open query.
      const current = coordinator.view.snapshot();
      if ((original.loading || original.loadingMore) && request === filterRefreshSequence.current &&
          current.route === "library" && current.query === original.query) {
        await coordinator.view.refreshPreservingWindow();
      }
    } finally {
      if (request === filterRefreshSequence.current) setFilterPageRefreshing(false);
    }
  };
  // The publication owns pending renders; this lease owns the exact snapshot
  // used by committed DOM until React replaces or removes that view.
  useLayoutEffect(() => coordinator.retainRenderedResources(auxiliary.resources), [coordinator, auxiliary.resources]);
  const nowPlaying = auxiliary.nowPlaying;
  const pageRevision = state.page?.revision;
  const bandsCurrent = auxiliary.bands.revision === pageRevision;
  const bands = bandsCurrent ? auxiliary.bands : state.page?.joinedBands;
  const queryKey = JSON.stringify(state.query);
  type ResultView = Pick<
    ReplayLibraryViewProps,
    "page" | "pageStart" | "bands" | "bandsNext"
  >;
  const complete = useRef<{ owner: LibraryUiCoordinator; queryKey: string; reveal?: number; data: ResultView } | null>(null);
  const previous =
    complete.current?.owner === coordinator && complete.current.queryKey === queryKey &&
    complete.current.data.pageStart === state.pageStart && complete.current.reveal === state.revealRequest?.sequence
      ? complete.current.data
      : undefined;
  const coherent = !!state.page && !state.loading && bandsCurrent;
  const terminalPageFailure = state.page === null && !state.loading && (state.error !== null || !!auxiliary.sources.error);
  const current: ResultView = {
    page: state.page ?? { items: [], total: 0, analysisExcluded: 0 },
    pageStart: state.pageStart,
    bands: bands?.items ?? [],
    bandsNext: bands?.next,
  };
  // Independent indexed reads can finish on different revisions. Hold a committed,
  // coherent same-query view until its replacement is complete, without delaying
  // the first page or reusing another query's results. No read is cancelled here.
  const publish = coherent || !!state.page?.joinedBands;
  const results = publish ? current : previous ?? current;
  useLayoutEffect(() => {
    if (publish) complete.current = { owner: coordinator, queryKey, reveal: state.revealRequest?.sequence, data: current };
    else if (complete.current?.owner !== coordinator || complete.current.queryKey !== queryKey) complete.current = null;
  });
  if (welcomeMode !== "none")
    return (
      <LibraryWelcome
        mode={welcomeMode}
        status={status}
        reducedMotion={reducedMotion}
        active={state.route === "library"}
        art={auxiliary.resources}
        readTopNames={() => coordinator.welcomeTopNames()}
        readMostReplayedMaps={() => coordinator.welcomeMostReplayedMaps()}
        readBestPlays={(names) => coordinator.welcomeBestPlays(names)}
        readNameCount={(name) => coordinator.welcomeNameCount(name)}
        requestArt={(ids) => coordinator.welcomeArt(ids)}
        onFinish={finishWelcome}
        scanContinues={scanContinues}
        onOpenNow={() => openEarly(false)}
        onOpenSources={() => openEarly(true)}
        onReturnToViewer={nowPlaying ? () => coordinator.returnToViewer() : undefined}
        carried={logoSpent ? undefined : carried}
      />
    );
  const library = (
    <ReplayLibraryView
      {...results}
      initialSourcesOpen={sourcesOnArrival}
      collections={auxiliary.collections.items}
      collectionsNext={auxiliary.collections.next}
      scopeCounts={auxiliary.scopeCounts}
      scopeCountsRevision={auxiliary.countsRevision}
      filterCountsUnavailable={filterPageRefreshing || !!state.error}
      sourceCounts={auxiliary.sourceCounts}
      query={state.query}
      selected={state.selected}
      memberships={auxiliary.memberships}
      view={state.view}
      sidebarShown={state.sidebarShown}
      scrollTop={state.scrollTop}
      scrollLeft={state.scrollLeft}
      revealRequest={state.revealRequest ?? undefined}
      focusRequest={state.focusRequest ?? undefined}
      loading={state.loading || (state.page === null && !terminalPageFailure)}
      initialLoading={!coordinatorsWithLibraryPage.has(coordinator) && state.page === null && !terminalPageFailure}
      loadingMore={state.loadingMore}
      loadingDirection={state.loadingDirection}
      paginationError={state.paginationError}
      resultsUnavailable={terminalPageFailure}
      updating={!terminalPageFailure && (state.updating || auxiliary.updating || (!!previous && !coherent))}
      error={state.error ?? auxiliary.error}
      openError={auxiliary.openError}
      announcement={state.announcement ?? undefined}
      sources={auxiliary.sources}
      myNames={auxiliary.myNames}
      rememberSelection={state.rememberSelection}
      rulesBadge={state.rulesBadge}
      onRulesBadgeChange={value => coordinator.view.setRulesBadge(value)}
      onRememberSelectionChange={(field, enabled) => coordinator.view.setRememberSelection(field, enabled)}
      deletion={auxiliary.deletion}
      deletionPending={auxiliary.deletionPending}
      onDeletionAction={action => void coordinator.deletionAction(action)}
      onSaveMyNames={(names) => coordinator.saveMyNames(names)}
      resources={auxiliary.resources}
      sameMap={auxiliary.sameMap}
      nowPlaying={nowPlaying}
      onQueryChange={(query) => void coordinator.commitQuery(query)}
      onSelect={(id) => void coordinator.select(id)}
      onOpen={(id, options) => void coordinator.open(id, options)}
      onOpenReplayFile={openReplayFile.open}
      onRetryAnalysis={(id) => void coordinator.retryAnalysis(id)}
      onReturnToViewer={() => coordinator.returnToViewer()}
      onRevealFile={(id) => void coordinator.revealFile(id)}
      onViewChange={(view) => coordinator.view.setView(view)}
      onSidebarChange={(shown) => coordinator.view.setSidebarShown(shown)}
      onScrollTopChange={(top) => coordinator.view.saveScroll(top)}
      onScrollLeftChange={(left) => coordinator.view.saveScroll(state.scrollTop, left)}
      onLoadMore={() => void coordinator.view.loadMore()}
      onLoadPrevious={() => void coordinator.view.loadPrevious()}
      onJumpBand={(key) => void coordinator.jumpBand(key, results.bands, state.query)}
      onVisibleReplays={(ids) => coordinator.visibleReplays(ids)}
      onLoadMoreCollections={() => void coordinator.loadMoreCollections()}
      onLoadMoreBands={() => void coordinator.loadMoreBands(results.bandsNext, state.query)}
      onMembershipTarget={(id) => void coordinator.membershipTarget(id)}
      onLoadMoreMemberships={() => void coordinator.loadMoreMemberships()}
      onLoadMorePlays={() => void coordinator.loadMorePlays()}
      onPreview={(query, draft) => coordinator.query.preview(query, draft)}
      onFacets={(field, search, cursor) => coordinator.facets(field, search, cursor)}
      onReadFilterDatePage={query => coordinator.query.filterDatePage(query)}
      onRefreshFilterPage={refreshFilterPage}
      onReview={(replayId, review) => void coordinator.mutate({ method: "replay-review", replayId, review })}
      onFavourite={(replayId, favourite) =>
        void coordinator.mutate({ method: "replay-favourite", replayId, favourite })
      }
      onMembership={(replayId, collectionId, included) =>
        void coordinator.mutate({ method: "collection-membership", replayId, collectionId, included })
      }
      onCollectionCreate={(name, parentId, replayId) =>
        void coordinator.mutate({ method: "collection-create", name, parentId, replayId })
      }
      onCollectionRename={(collectionId, name) =>
        void coordinator.mutate({ method: "collection-rename", collectionId, name })
      }
      onCollectionDelete={(collectionId) => void coordinator.mutate({ method: "collection-delete", collectionId })}
      onSourceAction={(input) => coordinator.sourceAction(input)}
      onLocateStable={() => void coordinator.locateStable()}
      onAnalysisSettings={(settings) => void coordinator.analysisSettings(settings)}
    />
  );
  // Arriving from setup with no welcome due: the carried logo fades where it was while the Library fades in. Its
  // conditions never change while this view is up, so the wrapper never remounts the view.
  if (carried && !logoTaken && !reducedMotion)
    return (
      <>
        <Box sx={{ position: "absolute", inset: 0, animation: "libArrive .3s ease both",
          "@keyframes libArrive": { from: { opacity: 0 }, to: { opacity: 1 } } }}>{library}</Box>
        <CarriedLogoExit logo={carried} />
      </>
    );
  return library;
}

/** Inserted immediately after the existing dock Analysis action. */
export function LibraryViewerNavigation() {
  const coordinator = useLibraryUi();
  if (!coordinator) return null;
  return (
    <Button
      size="small"
      aria-label="Library"
      title="Library · Ctrl+L"
      startIcon={<VideoLibraryOutlined />}
      onClick={() => void coordinator.enterLibrary()}
      onMouseDown={preventPointerFocus}
      sx={dockTextButton}
    >
      <DockButtonLabel>Library</DockButtonLabel>
    </Button>
  );
}
export function LibraryViewerStepper() {
  const coordinator = useLibraryUi();
  return coordinator ? <ConnectedStepper coordinator={coordinator} /> : null;
}
function ConnectedStepper({ coordinator }: { coordinator: LibraryUiCoordinator }) {
  const state = useObservable(() => coordinator.view.state$, coordinator.view.snapshot()),
    navigation = state.navigation;
  if (!navigation) return null;
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: "2px",
        mt: "8px",
        mr: "-8px",
        fontFamily: REWIND_FONTS.mono,
        fontSize: 11,
        color: REWIND_COLORS.textSecondary,
      }}
    >
      <Box
        component="span"
        title={navigation.scopeLabel}
        sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {navigation.sortLabel}
      </Box>
      <IconButton
        aria-label="Previous replay in library order"
        disabled={navigation.position === 0}
        onClick={() => void coordinator.step(-1)}
        sx={dockIconButton}
      >
        <ChevronLeft fontSize="small" />
      </IconButton>
      <span>
        {navigation.position + 1} / {navigation.total}
      </span>
      <IconButton
        aria-label="Next replay in library order"
        disabled={navigation.position === navigation.total - 1}
        onClick={() => void coordinator.step(1)}
        sx={dockIconButton}
      >
        <ChevronRight fontSize="small" />
      </IconButton>
    </Box>
  );
}
