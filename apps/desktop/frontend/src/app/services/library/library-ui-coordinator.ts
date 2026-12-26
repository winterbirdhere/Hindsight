import { BehaviorSubject, Observable, Subject, Subscription } from "rxjs";
import { formatGameTime } from "@osujs/math";
import type {
  LibraryCollectionPage,
  LibraryFacetField,
  LibraryFacetPage,
  LibraryNavigationCounts,
  LibraryFilterField,
  LibraryMembershipPage,
  LibraryQuery,
  LibraryQueryDetail,
  LibraryQueryItem,
  LibraryQueryBandPage,
  LibraryQueryPage,
} from "../../../../../shared/library-query";
import type { LibraryMostReplayedMap } from "../../../../../shared/library-welcome";
import type {
  LibraryImportSummary,
  LibraryChangedEvent,
  LibraryPlayerNames,
  LibraryRequest,
  LibraryStatus,
} from "../../../../../shared/replay-library";
import type { LibraryAnalysisSettings } from "../../../../../shared/replay-library-metrics";
import { readLibraryResourceChanges } from "../../../../../shared/library-resource-changes";
import type { LibraryPlayOrder, LibraryReplayOpenError, LibraryViewResources, LibraryDeletionOperation, LibraryDeletionPendingView, LibraryDeletionAttention, LibraryDeletionUiAction, LibrarySavedFilterAction, LibrarySavedFiltersView } from "../../components/replay-library/library-view-types";
import { SOURCE_LABELS } from "../../components/replay-library/library-view-types";
import type { LibraryDeletionRequest, LibraryDeletionResult, LibraryDeletionPendingPage } from "../../../../../shared/library-deletion";
import { LibraryExactMapUnavailableError } from "./library-replay-resources";
import { LibraryQueryClient, libraryQueryErrorCode } from "./library-query-client";
import { LibraryViewState, libraryMeQuery, type LibraryQueryAction } from "./library-view-state";
import { LibrarySavedFiltersOwner } from "./library-saved-filters";
import type { LibraryPreferences } from "./library-preferences";
import { retainLibraryPassiveResourceSnapshot, selectLibraryPassiveResourceSnapshot } from "./library-passive-resource-client";

interface UiTransport {
  request(input: LibraryRequest): Promise<unknown>;
  setViewerVisible(visible: boolean): void;
  deferRetainedViewer?(): () => void;
  changes$?: Observable<LibraryChangedEvent>;
}
type ComparisonReference = { kind: "autoplay" } | { kind: "file"; path: string };
export interface LibraryUiOptions {
  navigate(path: "/app/analyzer" | "/app/library"): void;
  openReplay(id: string, options: { fullMap?: boolean }): Promise<void>;
  compareReplay?: (target: string | ComparisonReference) => Promise<void | "cancelled">;
  chooseComparisonFile?(): Promise<string | undefined>;
  locateStable?(): Promise<void>;
  revealFile?(id: string): Promise<void>;
  readResources?(
    ids: string[],
    selectedId?: string,
    signal?: AbortSignal,
    onUpdate?: (resources: Readonly<Record<string, LibraryViewResources | undefined>>) => void,
  ): Promise<Readonly<Record<string, LibraryViewResources | undefined>>>;
  disposeResources?(): void | Promise<void>;
  invalidateResources?(options?: { artwork?: boolean; strip?: boolean; preserveArtwork?: boolean; artworkIds?: readonly string[] }): void;
  canNavigate?(): boolean;
  viewerVisibility?(visible: boolean): void;
  readPlaybackPosition?(): number;
  sidebarShown?: boolean;
  persistSidebar?: (shown: boolean) => void;
  preferences?: Partial<LibraryPreferences>;
  persistPreferences?: (preferences: LibraryPreferences) => void;
  width?: number;
}
/** What the welcome would show now, read for the main screen's ready signal. */
export interface LibraryWelcomeReadiness {
  savedNames: string[];
  status: LibraryStatus | null;
  /** How many player names the welcome would suggest (at most one is read). */
  topNames: number;
  maps: LibraryMostReplayedMap[];
}
export interface LibraryUiSnapshot {
  deletion?: LibraryDeletionOperation;
  deletionPending: LibraryDeletionPendingView;
  myNames: LibraryPlayerNames & { loading: boolean; error?: string };
  sources: {
    status: LibraryStatus | null;
    analysis: LibraryAnalysisSettings;
    analysisLoading: boolean;
    quickRefreshPending?: boolean;
    quickRefreshMessage?: string;
    error?: string;
    /** Kept here because an import can outlast the Sources dialog and the Library screen. */
    replayImport?: { running: boolean; result?: LibraryImportSummary; error?: string };
  };
  collections: LibraryCollectionPage;
  savedFilters: LibrarySavedFiltersView;
  bands: LibraryQueryBandPage;
  sameMap?: LibraryQueryPage & { first?: LibraryQueryItem[]; skipped?: number };
  sameMapError?: string;
  sameMapOrder?: LibraryPlayOrder;
  memberships?: {
    replayId: string;
    error?: string;
    ids: string[];
    items?: LibraryMembershipPage["items"];
    complete: boolean;
    loading?: boolean;
    next?: string;
  };
  resources: Readonly<Record<string, LibraryViewResources | undefined>>;
  scopeCounts: Partial<Record<"all" | "recent" | "favourites", number>>;
  sourceCounts?: Partial<Record<"stable" | "replays" | "lazer" | "imported", number>>;
  countsRevision?: string;
  updating: boolean;
  /** A side read (counts, bands, collections, artwork) failed. The results have their own error in the view state. */
  error?: string;
  /** An action or edit of the user's failed. */
  problem?: { title: string; detail: string };
  openError?: LibraryReplayOpenError;
  nowPlaying?: { id: string; title: string; artUrl?: string; position?: string };
}
const facets = new Set<LibraryFilterField>([
  "status",
  "mapper",
  "grade",
  "result",
  "submission",
  "player",
  "playedon",
  "source",
  "collection",
  "review",
  "astate",
]);
// Controls are suppressed until persisted settings arrive; these values are never presented as a loaded preference.
const unreadSettings: LibraryAnalysisSettings = { mode: "off", workers: 1, userPaused: false, pauseOnBattery: false };
const message = (error: unknown) => (error instanceof Error ? error.message : "Library operation failed");
function deletionIdentity(item?: LibraryQueryItem): Pick<LibraryDeletionOperation, "title" | "description"> | undefined {
  if (!item?.title?.trim()) return undefined;
  return {
    title: [item.artist, item.title].filter(Boolean).join(" - ") + (item.difficulty ? ` [${item.difficulty}]` : ""),
    description: [item.player ?? "Unknown player", item.mods == null ? "Mods unavailable" : item.mods.length ? item.mods.join(" ") : "No Mod",
      item.values?.date == null ? "Date unavailable" : new Date(item.values.date).toLocaleString()].join(" · "),
  };
}
// LibraryChangeRelay prefixes the utility's decimal resource counter with its
// decimal owner generation. Unknown tokens cannot establish owner continuity.
const resourceOwner = (revision?: string) => revision?.match(/^(\d+):\d+$/)?.[1];
const navigationReadPending = (reason: unknown) =>
  ["library-query-updating", "library-query-invalidated"].includes(libraryQueryErrorCode(reason) ?? "");
const scanActive = (state: string) => ["queued", "scanning", "waiting-for-viewer"].includes(state);
const sourcesBusy = (status: LibraryStatus) => scanActive(status.rebuild.state) ||
  status.sources.some(source => source.enabled && scanActive(source.state));
interface QuickRefreshRun {
  submitting: boolean;
  accepted: string[];
  skipped: string[];
  failure?: string;
  stopped?: boolean;
}

/** Root-lifetime UI owner. Indexed reads and explicit mutations have separate paths; notifications
 * only refresh a visible library, with one refresh in flight and one coalesced pending refresh. */
export class LibraryUiCoordinator {
  readonly query: LibraryQueryClient;
  readonly view: LibraryViewState;
  readonly fullMapRequest$ = new BehaviorSubject(0);
  // The retained viewer consumes each explicit comparison once, never on a later mount.
  readonly comparisonResult$ = new Subject<{ error?: string }>();
  readonly stableSettingsRequest$ = new BehaviorSubject(0);
  readonly state$ = new BehaviorSubject<LibraryUiSnapshot>({
    deletionPending: { items: [], loading: false },
    myNames: { names: [], loading: true },
    sources: { status: null, analysis: unreadSettings, analysisLoading: true },
    collections: { items: [], total: 0 },
    savedFilters: { loaded: false, items: [], counts: {} },
    bands: { items: [] },
    resources: {},
    scopeCounts: {},
    updating: false,
  });
  private readonly savedFilters = new LibrarySavedFiltersOwner({
    request: (input) => this.transport.request(input),
    count: (query) => this.query.savedFilterCount(query),
    commit: (query, action) => this.commitQuery(query, action),
    current: () => {
      const { route, query, savedFilter, page, loading, updating } = this.view.snapshot();
      return { route, query, savedFilter,
        total: page && !loading && !updating && page.revision !== undefined && page.revision === this.snapshot().countsRevision ? page.total : undefined };
    },
    idle: () => {
      const { route, page, loading, loadingMore, detailLoading, updating } = this.view.snapshot();
      return !this.closed && this.ready && route === "library" && !!page && !loading && !loadingMore && !detailLoading && !updating &&
        !this.refreshRunning && !this.interactiveRead && this.refreshTimer === undefined && !this.dirty && !this.resultsPending;
    },
    // Me follows My names, and "Last 30 days" moves at midnight.
    stamp: () => this.snapshot().countsRevision === undefined ? undefined
      : JSON.stringify([this.snapshot().countsRevision, this.snapshot().myNames.names, new Date().toDateString()]),
    publish: (savedFilters) => this.patch({ savedFilters }),
    report: (title, error) => this.reportAction(title, error),
  });
  private readonly subscriptions = new Subscription();
  private closed = false;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshRunning = false;
  private interactiveRead?: object;
  private dirty = false;
  private ready = true;
  private waitingForReadyRead = false;
  private revisionRetryUsed = false;
  private auxiliarySequence = 0;
  private analysisChange = 0;
  private analysisUnsaved = 0;
  private analysisSaves: Promise<void> = Promise.resolve();
  private savedAnalysis?: LibraryAnalysisSettings;
  private navigationSequence = 0;
  private navigationPending = false;
  private navigationError?: string;
  private statusSequence = 0;
  private statusDirty = false;
  private statusReading = false;
  private quickRun?: QuickRefreshRun;
  private sourceError?: { owner: "action" | "auxiliary" | "status"; message: string; quick?: true };
  private selectedSequence = 0;
  private playOrder: LibraryPlayOrder = { sort: "pp", direction: "desc" };
  private pickingComparison = false;
  private selectionGeneration = 0;
  private membershipSequence = 0;
  private mutations: Promise<void> = Promise.resolve();
  private deletionSequence = 0;
  private deletionIdentitySequence = 0;
  private deletionPendingSequence = 0;
  private deletionKnown = new Map<string, LibraryDeletionAttention>();
  private connected = false;
  private navigationLocked = false;
  private resourceSequence = 0;
  private resourceController?: AbortController;
  private resourceRun?: { key: string; controller: AbortController; refresh: boolean };
  private visibleIds: string[] = [];
  /** Art the main screen's ready check wants while the Library isn't showing. */
  private welcomeArtIds: string[] = [];
  private resourceKey = "";
  private resourceRevision?: string;
  private resourceReadyOwner?: string;
  private artworkDirty = false;
  private openSequence = 0;
  private openingEvidenceSequence = 0;
  private releaseResourcePublication?: () => void;
  constructor(private readonly transport: UiTransport, private readonly options: LibraryUiOptions) {
    this.query = new LibraryQueryClient(transport);
    this.view = new LibraryViewState(this.query, {
      openReplay: options.openReplay,
      waitForIndex: (signal, delay, purpose) => this.waitForIndex(signal, delay, purpose),
      sidebarShown: options.sidebarShown,
      persistSidebar: options.persistSidebar,
      preferences: options.preferences,
      persistPreferences: options.persistPreferences,
      savedFilterName: (id) => this.savedFilters.name(id),
      width: options.width,
      viewerVisibility: (visible) => {
        transport.setViewerVisible(visible);
        options.viewerVisibility?.(visible);
        // Hiding pauses the retained viewer first, so this is its final playhead,
        // not a library snapshot index or a second ticking clock.
        if (!visible && this.snapshot().nowPlaying) this.setNowPlayingMetadata(this.snapshot().nowPlaying);
      },
    });
  }
  connect(): void {
    if (this.closed || this.connected) return;
    this.connected = true;
    let selectedId = this.view.snapshot().selectedId;
    this.subscriptions.add(
      this.view.state$.subscribe((state) => {
        if (state.selectedId !== selectedId) {
          selectedId = state.selectedId;
          this.selectionGeneration++;
          this.clearOpenError();
          // The old inspector's rows and cursor belong to that replay, even
          // while a replacement detail or its other plays are still loading.
          this.selectedSequence++;
          if (this.snapshot().sameMap || this.snapshot().sameMapError) this.patch({ sameMap: undefined, sameMapError: undefined });
        }
        if (state.route !== "library") this.visibleIds = [];
        void this.refreshResources();
        this.savedFilters.countWhenIdle();
      }),
    );
    if (this.transport.changes$)
      this.subscriptions.add(
        this.transport.changes$.subscribe((event) => {
          if (this.closed) return;
          const resourceChanged = event.resourceRevision === undefined ? !event.statusOnly : event.resourceRevision !== this.resourceRevision;
          if (event.statusOnly && !resourceChanged) {
            this.statusDirty = true;
            void this.refreshStatus();
            return;
          }
          this.statusSequence++;
          const owner = resourceOwner(event.resourceRevision);
          const previousOwner = resourceOwner(this.resourceRevision);
          if ((!event.ready && event.resourceRevision === undefined) || (previousOwner !== undefined && owner !== previousOwner))
            this.resetNavigation();
          const continuous = owner !== undefined && owner === resourceOwner(this.resourceRevision);
          if (!continuous) this.resourceReadyOwner = undefined;
          if (!event.ready || event.resourceRevision === undefined || event.resourceRevision !== this.resourceRevision) this.clearOpenError();
          this.revisionRetryUsed = false;
          this.dirty = true;
          let rereadResources = false;
          if (resourceChanged) {
            this.artworkDirty = true;
            const changes = event.resourceRevision === undefined ? undefined : readLibraryResourceChanges(event.resourceChanges, event.resourceRevision);
            const unbroken = continuous && changes !== undefined && changes.from === this.resourceRevision;
            if (unbroken && changes.scope === "replays") {
              // Fence affected admitted reads now, including while hidden. Applying
              // each interval immediately accumulates stale IDs without a deferred
              // scope queue; unaffected entries and admitted peers remain current.
              this.options.invalidateResources?.({ artwork: true, strip: false, preserveArtwork: true, artworkIds: changes.replayIds });
            } else {
              // Missing/gapped/global evidence cannot certify any retained alias.
              // Clear now so a later scoped interval cannot undo this boundary.
              // A global change that continues this library's unbroken sequence (osu! stable's
              // map list landing mid-import) still admits fresh reads, as any continuous change
              // does: read the wanted pictures again now instead of after the index settles.
              if (!unbroken) this.resourceReadyOwner = undefined;
              rereadResources = unbroken;
              this.invalidateResources(true);
              this.resourceKey = "";
            }
          }
          if (event.ready) this.resourceReadyOwner = owner;
          this.ready = event.ready;
          this.resourceRevision = event.resourceRevision;
          // Ready admits a read. Keep the previous page marked stale during
          // the coalescing delay until the replacement actually arrives.
          if (!event.ready) {
            this.waitingForReadyRead = true;
            if (!this.snapshot().updating) this.patch({ updating: true });
          }
          if (rereadResources) void this.refreshResources();
          if (event.ready) this.scheduleRefresh();
          else {
            this.statusDirty = true;
            void this.refreshStatus();
          }
        }),
      );
  }
  snapshot(): LibraryUiSnapshot {
    return this.state$.value;
  }
  /** Acquire in a React layout effect for the exact useSyncExternalStore snapshot.
   * Cleanup releases only that committed render, including after coordinator disposal. */
  retainRenderedResources(resources: LibraryUiSnapshot["resources"]): () => void {
    if (this.closed || resources !== this.snapshot().resources) return () => undefined;
    return retainLibraryPassiveResourceSnapshot(resources);
  }
  private publishResources(resources: LibraryUiSnapshot["resources"]): void {
    if (resources === this.snapshot().resources) return;
    const previous = this.releaseResourcePublication;
    this.releaseResourcePublication = retainLibraryPassiveResourceSnapshot(resources);
    this.patch({ resources });
    previous?.();
  }
  private invalidateResources(artwork: boolean): void {
    // Strip refreshes can wait for an admitted cold batch. Artwork invalidation
    // is either targeted immediately at event receipt or a hard global boundary.
    const run = this.resourceRun;
    if (run && !run.controller.signal.aborted && !artwork) {
      run.refresh = true;
      return;
    }
    // Fence a cancelled read even while the replacement page/detail is still pending.
    this.resourceSequence++;
    if (artwork) {
      this.resourceController?.abort();
      this.publishResources(Object.freeze({}));
    }
    this.options.invalidateResources?.({ artwork, strip: true });
  }
  setNavigationLocked(locked: boolean): void {
    this.navigationLocked = locked;
  }
  private waitForIndex(signal: AbortSignal, delay: number, purpose?: "detail"): Promise<void> {
    // A notification can race the rejection. A missed one must not strand the opening screen.
    return new Promise(resolve => {
      const subscription = new Subscription();
      const done = () => {
        subscription.unsubscribe();
        resolve();
      };
      const timer = setTimeout(done, delay);
      subscription.add(() => clearTimeout(timer));
      if (purpose !== "detail") subscription.add(this.transport.deferRetainedViewer?.());
      signal.addEventListener("abort", done, { once: true });
      subscription.add(() => signal.removeEventListener("abort", done));
      subscription.add(this.transport.changes$?.subscribe(change => {
        if (change.ready && !change.statusOnly) done();
      }));
      if (signal.aborted) done();
    });
  }
  private canNavigate(): boolean {
    return !this.closed && !this.navigationLocked && this.options.canNavigate?.() !== false;
  }
  private patch(patch: Partial<LibraryUiSnapshot>): void {
    if (!this.closed) this.state$.next({ ...this.snapshot(), ...patch });
  }
  private resetNavigation(): void {
    this.auxiliarySequence++;
    this.navigationSequence++;
    this.navigationPending = true;
    const error = this.snapshot().error === this.navigationError ? undefined : this.snapshot().error;
    this.navigationError = undefined;
    this.patch({ error, scopeCounts: {}, sourceCounts: undefined, countsRevision: undefined, collections: { items: [], total: 0 } });
  }
  private report(error: unknown): void {
    if (libraryQueryErrorCode(error) === "library-query-updating") this.patch({ updating: true, error: undefined });
    else this.patch({ error: message(error) });
  }
  private reportAction(title: string, error: unknown): void {
    this.patch({ problem: { title, detail: message(error) } });
  }
  dismissProblem(): void {
    this.patch({ problem: undefined, error: undefined });
  }
  private clearOpenError(): void {
    this.openingEvidenceSequence++;
    if (this.snapshot().openError) this.patch({ openError: undefined });
  }
  private canReadResources(): boolean {
    return this.ready || this.resourceReadyOwner !== undefined &&
      this.resourceReadyOwner === resourceOwner(this.resourceRevision);
  }
  private scheduleRefresh(): void {
    if (
      this.closed ||
      !this.ready ||
      this.view.snapshot().route !== "library" ||
      this.refreshRunning ||
      this.interactiveRead ||
      this.refreshTimer !== undefined
    )
      return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refreshVisible();
    }, 75);
  }
  private matchesPageRevision(value: { revision?: string }): boolean {
    return value.revision === this.view.snapshot().page?.revision;
  }
  private get resultsPending(): boolean {
    return this.waitingForReadyRead || this.navigationPending;
  }
  private refreshRevisionMismatch(): void {
    this.patch({ updating: true });
    if (this.revisionRetryUsed) return;
    this.revisionRetryUsed = true;
    this.dirty = true;
    this.scheduleRefresh();
  }
  private async refreshVisible(): Promise<void> {
    if (this.closed || !this.ready || this.interactiveRead || this.view.snapshot().route !== "library") return;
    const query = this.view.snapshot().query, navigation = this.openSequence;
    this.dirty = false;
    this.waitingForReadyRead = false;
    this.refreshRunning = true;
    try {
      const resourceRevision = this.resourceRevision;
      const refreshDisplayResources = this.artworkDirty || this.view.snapshot().selectedId !== null;
      if (refreshDisplayResources) this.invalidateResources(false);
      this.artworkDirty = false;
      await this.view.refreshPreservingWindow();
      if (!this.ownsVisibleQuery(query, navigation)) return;
      if (this.ready && this.view.snapshot().loadingMore) await this.view.resumePendingAppend();
      if (!this.ownsVisibleQuery(query, navigation)) return;
      await this.refreshAuxiliary();
      if (!this.ownsVisibleQuery(query, navigation)) return;
      const selected = this.view.snapshot().selectedId;
      if (selected) await this.refreshSelected(selected, true);
      if (!this.ownsVisibleQuery(query, navigation) || this.view.snapshot().selectedId !== selected) return;
      const owner = resourceOwner(resourceRevision);
      // Finish this admitted same-owner pass even if unrelated indexing advanced
      // the global counter; the existing dirty bit schedules one follow-up.
      if (refreshDisplayResources && this.canReadResources() && (resourceRevision === this.resourceRevision ||
        owner !== undefined && owner === resourceOwner(this.resourceRevision))) await this.refreshResources(true);
    } catch (error) {
      this.report(error);
    } finally {
      this.refreshRunning = false;
      if (this.dirty) this.scheduleRefresh();
      else this.savedFilters.countWhenIdle();
    }
  }
  private namesSequence = 0;
  private async refreshPlayerNames(): Promise<void> {
    const sequence = ++this.namesSequence;
    const current = () => !this.closed && this.namesSequence === sequence && this.view.snapshot().route === "library";
    try {
      const names = await this.transport.request({ method: "query-player-names" }) as LibraryPlayerNames;
      if (current()) this.patch({ myNames: { ...names, loading: false } });
    } catch (error) {
      if (current()) this.patch({ myNames: { ...this.snapshot().myNames, loading: false, error: message(error) } });
    }
  }

  async enterLibrary(): Promise<void> {
    if (!this.canNavigate()) return;
    const navigation = ++this.openSequence;
    this.interactiveRead = undefined;
    this.auxiliarySequence++;
    this.revisionRetryUsed = false;
    if (this.dirty) {
      this.invalidateResources(false);
      this.artworkDirty = false;
      this.resourceKey = "";
    }
    this.options.navigate("/app/library");
    void this.readDeletionPending();
    void this.savedFilters.load();
    this.dirty = false;
    this.waitingForReadyRead = !this.ready;
    const query = this.view.snapshot().query;
    const retained = this.view.snapshot().selectedId;
    const returning = this.view.returnToLibrary();
    // Saved names are independent of pagination, band and map publication.
    const names = this.snapshot().myNames.loading ? this.refreshPlayerNames() : undefined;
    await returning;
    if (!this.ownsVisibleQuery(query, navigation) || this.interactiveRead) return;
    await this.refreshAuxiliary(names);
    if (!this.ownsVisibleQuery(query, navigation)) return;
    const selected = this.view.snapshot().selectedId;
    if (selected) await this.refreshSelected(selected, selected === retained);
    this.savedFilters.countWhenIdle();
  }
  returnToViewer(): void {
    if (!this.canNavigate()) return;
    this.openSequence++;
    this.view.showViewer();
    this.options.navigate("/app/analyzer");
  }
  async restoreSearch(query: LibraryQuery, failureReturnQuery?: LibraryQuery): Promise<boolean> {
    const restored = await this.view.restoreSearch(query, failureReturnQuery);
    if (!restored || !this.ownsVisibleQuery(restored.query)) return false;
    this.auxiliarySequence++;
    this.patch({ bands: restored.bands, updating: this.resultsPending });
    if (this.snapshot().countsRevision !== restored.bands.revision) void this.refreshAuxiliary();
    return true;
  }
  savedFilterAction(action: LibrarySavedFilterAction): Promise<void> {
    return this.savedFilters.action(action);
  }
  async commitQuery(query: LibraryQuery, action?: LibraryQueryAction): Promise<void> {
    if (this.closed) return;
    const navigation = this.openSequence, owner = {};
    this.interactiveRead = owner;
    this.revisionRetryUsed = false;
    this.auxiliarySequence++;
    this.patch({ bands: { items: [] }, problem: undefined, error: undefined });
    try {
      const pending = this.view.commitQuery(query, action);
      const committed = this.view.snapshot().query;
      await pending;
      if (this.interactiveRead !== owner || !this.ownsVisibleQuery(committed, navigation)) return;
      const page = this.view.snapshot().page;
      if (page && this.snapshot().countsRevision !== page.revision) await this.refreshAuxiliary();
      else {
        // The superseded maintenance pass may have consumed the only
        // completion event for a Quick check that found no new scores.
        if (this.quickRun && !this.quickRun.submitting) {
          this.statusDirty = true;
          void this.refreshStatus();
        }
        if (!page) return;
        await this.refreshBands();
      }
      if (this.interactiveRead === owner && !this.view.snapshot().selectedId) {
        this.selectedSequence++;
        this.patch({ sameMap: undefined });
      }
    } finally {
      this.finishInteractiveRead(owner);
    }
  }
  private finishInteractiveRead(owner: object): void {
    if (this.interactiveRead !== owner) return;
    this.interactiveRead = undefined;
    if (this.dirty) this.scheduleRefresh();
    else this.savedFilters.countWhenIdle();
  }
  private ownsVisibleQuery(query: LibraryQuery, navigation = this.openSequence): boolean {
    return !this.closed && navigation === this.openSequence && this.view.snapshot().route === "library" &&
      this.view.snapshot().query === query;
  }
  async select(id: string | null): Promise<void> {
    if (id === this.view.snapshot().selectedId && (this.view.snapshot().selected || this.view.snapshot().detailLoading)) return;
    if (id !== this.view.snapshot().selectedId) this.clearOpenError();
    await this.view.select(id);
    if (this.closed || this.view.snapshot().route !== "library") return;
    if (!id) {
      this.selectedSequence++;
      this.patch({ sameMap: undefined });
      return;
    }
    if (this.view.snapshot().selectedId !== id || !this.view.snapshot().selected) return;
    await Promise.all([this.refreshSelected(id, false), this.requestAnalysis(id, "selection")]);
  }
  private async requestAnalysis(replayId: string, reason: "selection" | "open"): Promise<void> {
    try {
      await this.transport.request({ method: "analysis-request", replayId, reason });
    } catch (error) {
      this.reportAction("Analysis couldn't be started for this replay.", error);
    }
  }
  get supportsComparison(): boolean {
    return !!this.options.compareReplay;
  }
  get supportsReferenceComparison(): boolean {
    return !!this.options.compareReplay && !!this.options.chooseComparisonFile;
  }
  async compareReference(id: string, kind: "file" | "autoplay"): Promise<void> {
    if (!this.canNavigate() || !this.supportsReferenceComparison || this.pickingComparison) return;
    const view = this.view.snapshot(), selected = view.selected;
    if (view.route !== "library" || view.selectedId !== id || selected?.item.id !== id ||
        !selected.item.available || !selected.mapIdentity) return;
    if (kind === "autoplay") {
      if (selected.item.recordingClient === "lazer") return;
      return this.open(id, {}, { reference: { kind } });
    }
    // Choose B while A is still selected in the Library. A cancelled dialog must not navigate.
    const navigation = this.openSequence, generation = this.selectionGeneration;
    const current = () => {
      const next = this.view.snapshot();
      return this.canNavigate() && this.openSequence === navigation && generation === this.selectionGeneration &&
        next.route === "library" && next.selectedId === id && next.selected?.item.id === id &&
        next.selected.item.available && next.selected.mapIdentity === selected.mapIdentity;
    };
    this.pickingComparison = true;
    try {
      const path = await this.options.chooseComparisonFile?.();
      if (path && current()) await this.open(id, {}, { reference: { kind, path } });
    } catch (error) {
      if (current()) this.patch({ openError: { replayId: id, message: message(error) } });
    } finally {
      this.pickingComparison = false;
    }
  }
  async open(id: string, options: { fullMap?: boolean } = {},
    comparison?: { id: string; page: LibraryUiSnapshot["sameMap"] } | { reference: ComparisonReference }): Promise<void> {
    if (!this.canNavigate()) return;
    const compare = this.options.compareReplay;
    const selected = this.view.snapshot().selected;
    const history = comparison && "id" in comparison ? comparison : undefined;
    const pageCurrent = () => !history || this.snapshot().sameMap === history.page;
    if (comparison) {
      const { openError } = this.snapshot();
      if (history) {
        const { page, id: other } = history;
        const row = page?.items.find(item => item.id === other) ?? page?.first?.find(item => item.id === other);
        if (!other || other === id || !row?.available || !pageCurrent()) return;
      }
      if (!compare || options.fullMap ||
        this.view.snapshot().route !== "library" || this.view.snapshot().selectedId !== id ||
        !selected?.mapIdentity || selected.item.id !== id || !selected.item.available ||
        (openError?.replayId === id && openError.reason === "exact-map-unavailable")) return;
    }
    this.clearOpenError();
    const sequence = ++this.openSequence, evidence = this.openingEvidenceSequence;
    const resourceRevision = this.ready ? this.resourceRevision : undefined;
    const selection = this.view.snapshot().selectedId;
    try {
      const owner = resourceOwner(resourceRevision);
      const opening = this.view.openInViewer(id, options, () => {
        const view = this.view.snapshot();
        return sequence === this.openSequence && this.canNavigate() && view.selectedId === selection &&
          (owner === undefined || owner === resourceOwner(this.resourceRevision)) &&
          (!comparison || (pageCurrent() && view.selected?.item.id === id &&
            view.selected.item.available && view.selected.mapIdentity === selected?.mapIdentity));
      });
      this.options.navigate("/app/analyzer");
      if (await opening) {
        if (this.closed || sequence !== this.openSequence) return;
        if (options.fullMap) this.fullMapRequest$.next(this.fullMapRequest$.value + 1);
        const analysis = this.requestAnalysis(id, "open");
        if (comparison && compare) {
          const current = () => {
            const view = this.view.snapshot();
            return !this.closed && sequence === this.openSequence && view.route === "viewer" &&
              view.nowPlayingId === id && !view.openingId && view.selectedId === id &&
              pageCurrent();
          };
          // A pending Library refresh can publish a fresh detail object while A opens.
          // Keep the exact selected replay and chart, regardless of the object instance.
          const matchesSelection = () => {
            const detail = this.view.snapshot().selected;
            return detail?.item.id === id && detail.item.available && detail.mapIdentity === selected?.mapIdentity;
          };
          if (current() && !matchesSelection()) {
            this.comparisonResult$.next({ error: "The selected replay or beatmap changed. Select the pair again in the Library." });
          } else if (current()) {
            try {
              if (!this.canNavigate()) throw new Error("Finish the capture before comparing replays.");
              const result = await compare("id" in comparison ? comparison.id : comparison.reference);
              if (result !== "cancelled" && current() && matchesSelection()) this.comparisonResult$.next({});
            } catch (error) {
              // Primary is already installed. A secondary failure belongs to the viewer.
              if (current() && matchesSelection()) this.comparisonResult$.next({ error: message(error) });
            }
          }
        }
        await analysis;
      } else if (!this.closed && sequence === this.openSequence && this.view.snapshot().route === "library")
        this.options.navigate("/app/library");
    } catch (error) {
      if (this.closed || sequence !== this.openSequence) return;
      if (this.view.snapshot().route === "library") this.options.navigate("/app/library");
      if (this.view.snapshot().selectedId !== selection) return;
      const confirmed = error instanceof LibraryExactMapUnavailableError && error.replayId === id &&
        this.view.snapshot().selectedId === id && resourceRevision !== undefined && this.ready &&
        resourceRevision === this.resourceRevision && evidence === this.openingEvidenceSequence;
      this.patch({ openError: { replayId: id, message: message(error), ...(confirmed ? { reason: "exact-map-unavailable" as const } : {}) } });
    }
  }
  async step(direction: -1 | 1): Promise<void> {
    if (!this.canNavigate()) return;
    this.clearOpenError();
    const sequence = ++this.openSequence;
    // A failed lookup has no replay target. The installed replay stays current until opening succeeds.
    let attemptedId = "";
    try {
      await this.view.step(direction, id => { attemptedId = id; });
    } catch (error) {
      if (this.closed || sequence !== this.openSequence) return;
      this.patch({ openError: { replayId: attemptedId, message: message(error) } });
    }
  }
  setExternalReplay(nowPlaying?: LibraryUiSnapshot["nowPlaying"]): void {
    this.openSequence++;
    this.clearOpenError();
    this.view.setNowPlaying(null);
    this.setNowPlayingMetadata(nowPlaying);
  }
  setNowPlayingMetadata(nowPlaying?: LibraryUiSnapshot["nowPlaying"]): void {
    const time = nowPlaying ? this.options.readPlaybackPosition?.() : undefined;
    this.patch({
      nowPlaying: nowPlaying && {
        ...nowPlaying,
        ...(time !== undefined && Number.isFinite(time) ? { position: formatGameTime(Math.max(0, time)) } : {}),
      },
    });
  }
  /** Progress is display-only. Coalesce a slow read to one follow-up, without
   * invalidating pages, resource leases, or admitting analysis. */
  private async refreshStatus(): Promise<void> {
    if (this.closed || this.statusReading || this.view.snapshot().route !== "library") return;
    this.statusReading = true;
    try {
      while (this.statusDirty && !this.closed && this.view.snapshot().route === "library") {
        this.statusDirty = false;
        const sequence = ++this.statusSequence;
        try {
          const status = await this.transport.request({ method: "status" }) as LibraryStatus;
          if (!this.closed && sequence === this.statusSequence && this.view.snapshot().route === "library") {
            // A display-only read can recover its own failure, not a failed
            // settings write, source action, or a different auxiliary read.
            if (this.sourceError?.owner === "status") this.sourceError = undefined;
            this.patch({ sources: { ...this.snapshot().sources, status, error: this.sourceError?.message,
              ...this.quickFeedback(status) } });
          }
        } catch (error) {
          if (!this.closed && sequence === this.statusSequence && this.view.snapshot().route === "library") {
            if (!this.sourceError || this.sourceError.owner === "status")
              this.sourceError = { owner: "status", message: message(error) };
            const sources = this.snapshot().sources;
            this.patch({ sources: { ...sources, error: this.sourceError.message, ...this.quickFeedback(null),
              status: sources.status && { ...sources.status, analysis: undefined } } });
          }
        }
      }
    } finally { this.statusReading = false; }
  }
  private async refreshAuxiliary(earlyNames?: Promise<void>): Promise<void> {
    const sequence = ++this.auxiliarySequence, statusSequence = ++this.statusSequence;
    const query = this.view.snapshot().query;
    const analysisChange = this.analysisUnsaved ? undefined : this.analysisChange;
    this.statusDirty = false;
    const results = await Promise.allSettled([
      this.transport.request({ method: "status" }),
      this.transport.request({ method: "analysis-settings" }),
      this.query.bands(query, { limit: 100 }),
      this.refreshNavigation(),
      earlyNames ?? this.refreshPlayerNames(),
    ]);
    if (sequence !== this.auxiliarySequence || !this.ownsVisibleQuery(query)) return;
    const [status, analysis, bands] = results,
      sources = { ...this.snapshot().sources };
    if (statusSequence === this.statusSequence) {
      if (this.sourceError?.owner !== "action")
        this.sourceError = status.status === "rejected" ? { owner: "auxiliary", message: message(status.reason) } : undefined;
      if (status.status === "fulfilled") sources.status = status.value as LibraryStatus;
      else if (sources.status) sources.status = { ...sources.status, analysis: undefined };
      Object.assign(sources, this.quickFeedback(status.status === "fulfilled" ? sources.status : null));
    }
    if (analysis.status === "fulfilled") {
      // A read that began before the latest change was saved would show the old settings again.
      if (analysisChange === this.analysisChange) sources.analysis = analysis.value as LibraryAnalysisSettings;
      sources.analysisLoading = false;
    } else if (this.sourceError?.owner !== "action")
      this.sourceError = { owner: "auxiliary", message: message(analysis.reason) };
    sources.error = this.sourceError?.message;
    // More bands can supersede this read while the other requests settle.
    // A superseded response is undefined, not an empty replacement.
    const candidate = bands.status === "fulfilled" ? bands.value ?? this.snapshot().bands : undefined;
    const matchingBands = candidate && this.matchesPageRevision(candidate) ? candidate : undefined;
    this.patch({
      sources,
      bands: matchingBands ?? { items: [] },
      updating: this.resultsPending || !matchingBands,
    });
    if (bands.status === "fulfilled" && bands.value && !matchingBands) {
      const repaired = await this.repairBands(query);
      if (!repaired && sequence === this.auxiliarySequence && this.ownsVisibleQuery(query)) this.refreshRevisionMismatch();
    }
    if (bands.status === "rejected") this.report(bands.reason);
  }
  private async refreshNavigation(): Promise<void> {
    // Counts and the collection directory describe the entire library. Publish either
    // read when it settles, even if the active search or its PP bands are still loading.
    const sequence = ++this.navigationSequence, navigation = this.openSequence;
    const current = () => !this.closed && sequence === this.navigationSequence && navigation === this.openSequence &&
      this.view.snapshot().route === "library";
    if (!current()) return;
    const read = async (result: Promise<Partial<LibraryUiSnapshot> | undefined>, unavailable: Partial<LibraryUiSnapshot>) => {
      try {
        const patch = await result;
        if (patch && current()) this.patch(patch);
        return undefined;
      } catch (error) {
        if (current() && !navigationReadPending(error)) this.patch(unavailable);
        return error;
      }
    };
    const counts = this.transport.request({ method: "query-navigation-counts" }).then(raw => {
      const { revision, scopeCounts, sourceCounts } = raw as LibraryNavigationCounts;
      return { countsRevision: revision, scopeCounts, sourceCounts };
    });
    const collections = this.query.collections({ limit: 100 }).then(page => {
      if (!page) return;
      const previous = this.snapshot().collections;
      // An ordinary refresh of the same directory cannot discard a user-expanded tail.
      if (page.revision !== undefined && previous.revision === page.revision && previous.items.length > page.items.length) return;
      return { collections: page };
    });
    const errors = await Promise.all([
      read(counts, { scopeCounts: {}, sourceCounts: undefined, countsRevision: undefined }),
      read(collections, { collections: { items: [], total: 0 } }),
    ]);
    if (!current()) return;
    this.navigationPending = errors.some(navigationReadPending);
    if (this.navigationPending) this.refreshRevisionMismatch();
    const terminal = errors.find(error => error !== undefined && !navigationReadPending(error));
    if (terminal !== undefined) {
      this.navigationError = message(terminal);
      this.report(terminal);
    } else if (this.navigationError !== undefined) {
      if (this.snapshot().error === this.navigationError) this.patch({ error: undefined });
      this.navigationError = undefined;
    }
  }
  private async refreshBands(): Promise<void> {
    // A commit installs a fresh normalized query before awaiting its rows/reveal.
    // Equal database revisions alone cannot qualify a response from the old query.
    const query = this.view.snapshot().query, navigation = this.openSequence;
    try {
      const bands = await this.query.bands(query, { limit: 100 });
      if (!this.ownsVisibleQuery(query, navigation)) return;
      if (bands && this.matchesPageRevision(bands)) this.patch({ bands, updating: this.resultsPending });
      else if (bands) {
        this.patch({ bands: { items: [] }, updating: true });
        await this.repairBands(query);
      }
    } catch (error) {
      if (this.ownsVisibleQuery(query, navigation)) this.report(error);
    }
  }
  private async repairBands(query: LibraryQuery): Promise<boolean> {
    const navigation = this.openSequence;
    try {
      const bands = await this.view.repairPageBands();
      if (bands && this.ownsVisibleQuery(query, navigation) && this.matchesPageRevision(bands)) {
        this.patch({ bands, updating: this.resultsPending });
        return true;
      }
    } catch (error) {
      if (this.ownsVisibleQuery(query, navigation)) this.report(error);
    }
    return false;
  }
  async loadMoreBands(next = this.snapshot().bands.next, query = this.view.snapshot().query): Promise<void> {
    const previous = this.snapshot().bands, navigation = this.openSequence;
    if (!next || previous.next !== next || !this.ownsVisibleQuery(query) || !this.matchesPageRevision(previous)) return;
    try {
      const page = await this.query.bands(query, { limit: 100, cursor: next });
      if (!this.ownsVisibleQuery(query, navigation)) return;
      if (page && page.revision === previous.revision && this.matchesPageRevision(page))
        this.patch({ bands: { ...page, items: [...previous.items, ...page.items] } });
      else if (page) {
        this.patch({ bands: { items: [] } });
        await this.repairBands(query);
      }
    } catch (error) {
      if (this.ownsVisibleQuery(query, navigation)) this.report(error);
    }
  }
  async jumpBand(key: string, renderedBands = this.snapshot().bands.items, query = this.view.snapshot().query): Promise<void> {
    const band = renderedBands.find((item) => item.key === key);
    if (!band || !this.ownsVisibleQuery(query)) return;
    const owner = {};
    this.interactiveRead = owner;
    try { await this.view.reveal(band.anchorId); }
    finally { this.finishInteractiveRead(owner); }
  }
  async loadMoreCollections(): Promise<void> {
    const previous = this.snapshot().collections;
    if (!previous.next) return;
    const navigation = this.openSequence;
    try {
      const page = await this.query.collections({ limit: 100, after: previous.next });
      if (navigation !== this.openSequence || this.view.snapshot().route !== "library" || this.snapshot().collections !== previous) return;
      if (page && page.revision === previous.revision)
        this.patch({ collections: { ...page, items: [...previous.items, ...page.items] } });
      else if (page) {
        this.refreshRevisionMismatch();
      }
    } catch (error) {
      if (navigation !== this.openSequence || this.view.snapshot().route !== "library" || this.snapshot().collections !== previous) return;
      if (navigationReadPending(error)) this.refreshRevisionMismatch();
      else this.report(error);
    }
  }
  async membershipTarget(id: string | null): Promise<void> {
    const sequence = ++this.membershipSequence;
    if (!id) {
      this.patch({ memberships: undefined });
      return;
    }
    this.patch({ memberships: { replayId: id, ids: [], complete: false, loading: true } });
    try {
      const result = await this.query.memberships(id, { limit: 100 });
      if (this.closed || sequence !== this.membershipSequence) return;
      if (!result) throw new Error("Membership read interrupted.");
      this.patch({
        memberships: {
          replayId: id,
          ids: result.items.map((item) => item.id),
          items: result.items,
          complete: !result.next,
          next: result.next,
          loading: false,
        },
      });
    } catch (error) {
      if (sequence === this.membershipSequence) {
        this.patch({ memberships: { replayId: id, ids: [], complete: false, loading: false, error: message(error) } });
      }
    }
  }
  async loadMoreMemberships(): Promise<void> {
    const previous = this.snapshot().memberships;
    if (!previous || previous.complete || previous.loading) return;
    if (!previous.next) return this.membershipTarget(previous.replayId);
    const sequence = ++this.membershipSequence;
    this.patch({ memberships: { ...previous, loading: true, error: undefined } });
    try {
      const result = await this.query.memberships(previous.replayId, { limit: 100, after: previous.next });
      if (this.closed || sequence !== this.membershipSequence) return;
      if (!result) throw new Error("Membership read interrupted.");
      this.patch({
        memberships: {
          replayId: previous.replayId,
          ids: [...previous.ids, ...result.items.map((item) => item.id)],
          items: [...(previous.items ?? []), ...result.items],
          complete: !result.next,
          next: result.next,
          loading: false,
        },
      });
    } catch (error) {
      if (sequence === this.membershipSequence) {
        if (libraryQueryErrorCode(error) === "library-query-invalidated") return this.membershipTarget(previous.replayId);
        this.patch({ memberships: { ...previous, loading: false, error: message(error) } });
      }
    }
  }
  private appendHistory(previous: NonNullable<LibraryUiSnapshot["sameMap"]>, page: LibraryQueryPage) {
    const rows = [...previous.items, ...page.items];
    if (rows.length <= 128) return { ...page, items: rows };
    return { ...page, items: rows.slice(-128), first: previous.first ?? rows.slice(0, 4),
      skipped: (previous.skipped ?? 0) + rows.length - 128 };
  }
  async sortPlays(id: string, order: LibraryPlayOrder): Promise<void> {
    const view = this.view.snapshot();
    if (this.closed || view.route !== "library" || view.selectedId !== id) return;
    this.playOrder = order;
    await this.refreshSelected(id, false, true);
  }
  private async refreshSelected(id: string, refreshDetail: boolean, restart = false): Promise<void> {
    if (refreshDetail && this.view.snapshot().detailLoading) return;
    const sequence = ++this.selectedSequence;
    const navigation = this.openSequence;
    const current = () => !this.closed && navigation === this.openSequence && sequence === this.selectedSequence &&
      this.view.snapshot().route === "library" && this.view.snapshot().selectedId === id;
    if (refreshDetail) await this.view.refreshSelectedDetail();
    if (!current()) return;
    try {
      // Publish the order with its rows so a pending resort never blanks the section
      // or combines the old cursor with a different sort key.
      const order = this.playOrder;
      const prior = restart || this.snapshot().sameMapOrder !== order ? undefined : this.snapshot().sameMap;
      const depth = Math.max(16, (prior?.skipped ?? 0) + (prior?.items.length ?? 0));
      let history: LibraryUiSnapshot["sameMap"];
      let read = 0;
      do {
        const cursor: string | undefined = history?.next;
        const page = await this.query.sameMap(id, { ...order,
          limit: Math.min(128, depth - read), ...(cursor ? { cursor } : {}) });
        if (!current() || !page) return;
        if (!history && prior?.revision !== undefined && page.revision === prior.revision) {
          history = prior;
          break;
        }
        if (history && history.revision !== page.revision) return this.refreshRevisionMismatch();
        history = history ? this.appendHistory(history, page) : page;
        read += page.items.length;
        if (!page.items.length || page.next === cursor) break;
      } while (history.next && read < depth);
      this.patch({ sameMap: history, sameMapOrder: order, sameMapError: undefined });
      await this.refreshResources();
    } catch (error) {
      if (!current()) return;
      if (navigationReadPending(error)) this.refreshRevisionMismatch();
      else {
        this.playOrder = this.snapshot().sameMapOrder ?? this.playOrder;
        this.patch({ sameMapError: message(error) });
      }
    }
  }
  visibleReplays(ids: string[]): void {
    if (this.view.snapshot().route !== "library") return;
    this.visibleIds = [...new Set(ids)].slice(0, 32);
    void this.refreshResources();
  }
  private async refreshResources(force = false): Promise<void> {
    if (!this.options.readResources || this.closed) return;
    const state = this.view.snapshot(),
      selectedId = state.route === "library" ? state.selectedId ?? undefined : undefined,
      ids = state.route === "library"
        ? [...new Set([...(selectedId ? [selectedId] : []), ...this.visibleIds])].slice(0, 32)
        : this.welcomeArtIds,
      key = JSON.stringify([ids, selectedId]);
    if (!force && key === this.resourceKey) return;
    if (key !== this.resourceKey) this.publishResources(selectLibraryPassiveResourceSnapshot(this.snapshot().resources, ids));
    if (!this.canReadResources()) {
      this.resourceSequence++;
      this.resourceController?.abort();
      this.resourceKey = "";
      if (!ids.length) this.options.invalidateResources?.({ artwork: true, strip: true });
      return;
    }
    if (this.resourceRun?.key === key && !this.resourceRun.controller.signal.aborted) {
      this.resourceRun.refresh ||= force;
      return;
    }
    this.resourceKey = key;
    this.resourceController?.abort();
    // A viewport replacement supersedes the old batch, but not the invalidation
    // queued behind it. Apply that freshness requirement to the retained overlap.
    if (this.resourceRun?.refresh) this.invalidateResources(false);
    const sequence = ++this.resourceSequence;
    const controller = new AbortController();
    this.resourceController = controller;
    const run = { key, controller, refresh: false };
    this.resourceRun = run;
    try {
      const publish = (resources: LibraryUiSnapshot["resources"]) => {
        if (!this.closed && !controller.signal.aborted && this.canReadResources() && sequence === this.resourceSequence)
          this.publishResources(resources);
      };
      const resources = await this.options.readResources(ids, selectedId, controller.signal, publish);
      publish(resources);
    } catch (error) {
      if (!controller.signal.aborted && sequence === this.resourceSequence) {
        this.resourceKey = "";
        this.report(error);
      }
    } finally {
      if (this.resourceRun === run) {
        this.resourceRun = undefined;
        if (run.refresh && sequence === this.resourceSequence && !this.closed &&
          this.view.snapshot().route === "library" && this.canReadResources()) {
          this.invalidateResources(false);
          void this.refreshResources(true);
        }
      }
    }
  }
  async loadMorePlays(fromStart = false): Promise<void> {
    const selectedId = this.view.snapshot().selectedId,
      previous = this.snapshot().sameMap;
    if (!selectedId || this.view.snapshot().route !== "library") return;
    if (fromStart) return this.refreshSelected(selectedId, false, true);
    if (!previous?.next || this.snapshot().sameMapOrder !== this.playOrder) return;
    const sequence = this.selectedSequence, navigation = this.openSequence;
    const current = () => !this.closed && navigation === this.openSequence && sequence === this.selectedSequence &&
      this.view.snapshot().route === "library" && this.view.snapshot().selectedId === selectedId && this.snapshot().sameMap === previous;
    try {
      const page = await this.query.sameMap(selectedId, {
        ...this.playOrder,
        limit: 16,
        cursor: previous.next,
      });
      if (page && current()) {
        if (page.revision !== previous.revision) return this.refreshSelected(selectedId, false);
        this.patch({ sameMap: this.appendHistory(previous, page), sameMapError: undefined });
      }
    } catch (error) {
      if (!current()) return;
      if (libraryQueryErrorCode(error) === "library-query-invalidated") return this.refreshSelected(selectedId, false);
      this.patch({ sameMapError: message(error) });
    }
  }
  facets(field: LibraryFilterField, search?: string, cursor?: string) {
    if (!facets.has(field)) return Promise.resolve(undefined);
    return this.query.facets(this.view.snapshot().query, field as LibraryFacetField, {
      search,
      after: cursor,
      limit: 100,
    });
  }
  async mutate(
    input: Extract<
      LibraryRequest,
      {
        method:
          | "collection-create"
          | "collection-rename"
          | "collection-delete"
          | "replay-review"
          | "replay-favourite"
          | "collection-membership";
      }
    >,
  ): Promise<void> {
    const action = async () => {
      if (this.closed) return;
      const editing = input.method === "collection-create" || input.method === "collection-rename";
      let written = false;
      if (!editing) this.patch({ problem: undefined });
      try {
        const { query, savedFilter } = this.view.snapshot();
        // Also the search an open saved filter set aside, which comes back when it is left.
        const referencedIds = [
          ...new Set([query, ...(savedFilter ? [savedFilter.returnQuery] : [])].flatMap(({ scope, filters }) => [
            ...(scope?.kind === "collection" ? [scope.id] : []),
            ...(filters ?? []).flatMap((item) => item.field === "collection" ? item.values : []),
          ])),
        ];
        const result = await this.transport.request(
          input.method === "collection-delete" ? { ...input, referencedIds } : input,
        );
        written = true;
        if (input.method === "collection-delete")
          await this.view.collectionsDeleted((result as { deletedReferences: string[] }).deletedReferences);
        else await this.view.refreshAfterSelectedEdit();
        await this.refreshAuxiliary();
        const membership = this.snapshot().memberships?.replayId;
        if (membership) await this.membershipTarget(membership);
      } catch (error) {
        if (editing && !written) throw error;
        this.reportAction(written ? "The change was saved, but the Library couldn't be refreshed."
          : input.method === "collection-delete" ? "The collection couldn't be deleted." : "That change couldn't be saved.", error);
      }
    };
    this.mutations = this.mutations.then(action, action);
    await this.mutations;
  }
  /** Explicit source preview/confirmation; never called by selection, filters or analysis demand. */
  async deletionAction(action: LibraryDeletionUiAction): Promise<void> {
    if (this.closed) return;
    const current = this.snapshot().deletion;
    if (action.type === "reload-pending" || action.type === "load-more") {
      await this.readDeletionPending(action.type === "load-more"); return;
    }
    if (action.type === "close") {
      if (!current) return;
      this.deletionIdentitySequence++;
      this.patch({ deletion: { ...current, open: false, identity: current.identity?.state === "loading" ? undefined : current.identity } });
      if (!current.phase && current.result?.token && (current.result.state === "preview" || current.result.state === "partial" && current.result.continuation))
        await this.runDeletion({ method: "deletion-cancel", replayId: current.result.replayId, token: current.result.token }, "cancel");
      return;
    }
    if (action.type === "reopen") {
      if (current && current.result?.state !== "complete") {
        this.patch({ deletion: { ...current, open: true } });
        if (current.result && !current.phase) await this.readDeletionIdentity(current.result, this.deletionSequence);
      }
      return;
    }
    // A second activation cannot replace an in-flight operation or submit its token twice.
    if (current?.phase) {
      if (action.type === "preview" || action.type === "inspect") this.patch({ deletion: { ...current, open: true } });
      return;
    }
    if (action.type === "preview") {
      const selected = this.view.snapshot().selected;
      const item = selected?.item.id === action.replayId ? selected.item : undefined;
      this.patch({ deletion: { open: true, replayId: action.replayId, ...deletionIdentity(item) } });
      await this.runDeletion({ method: "deletion-preview", replayId: action.replayId }, "preview"); return;
    }
    if (action.type === "inspect") {
      const retained = (current?.result?.intentId ?? current?.intentId) === action.intentId ?
        { title: current?.title, description: current?.description } : {};
      this.patch({ deletion: { open: true, intentId: action.intentId, ...retained } });
      await this.runDeletion({ method: "deletion-status", intentId: action.intentId }, "status"); return;
    }
    if (!current) return;
    const result = current.result;
    if (action.type === "confirm") {
      if (!result?.token || !(result.state === "preview" || result.state === "partial" && result.continuation) || result.blockers.length || current.uncertain || current.error) return;
      if (Date.now() >= result.expiresAt) {
        this.patch({ deletion: { ...current, result: { ...result, state: result.state === "partial" ? "partial" : "expired", token: undefined } } }); return;
      }
      if (!current.title?.trim() || current.identity) return;
      await this.runDeletion({ method: "deletion-commit", replayId: result.replayId, token: result.token }, "commit");
    } else if (action.type === "refresh" && current.replayId && !current.uncertain &&
      (!result || ["preview", "blocked", "expired", "cancelled"].includes(result.state))) {
      await this.runDeletion({ method: "deletion-preview", replayId: current.replayId }, "preview");
    } else if (action.type === "review-remaining" && result?.state === "partial" && !current.uncertain) {
      await this.runDeletion({ method: "deletion-continue-preview", intentId: result.intentId }, "continue-preview");
    } else if (action.type === "check" && (result?.intentId || current.intentId)) {
      const intentId = result?.intentId ?? current.intentId;
      if (intentId) await this.runDeletion({ method: result ? "deletion-recover" : "deletion-status", intentId }, result ? "recover" : "status");
    } else if (action.type === "cleanup" && result?.state === "cleanup-required" && !current.uncertain) {
      await this.runDeletion({ method: "deletion-cleanup", intentId: result.intentId }, "cleanup");
    }
  }
  private async readDeletionIdentity(result: LibraryDeletionResult, operationSequence: number): Promise<void> {
    const operation = this.snapshot().deletion;
    if (this.closed || operationSequence !== this.deletionSequence || !operation?.open || operation.phase || operation.title?.trim() || operation.result?.intentId !== result.intentId) return;
    const sequence = ++this.deletionIdentitySequence;
    this.patch({ deletion: { ...operation, identity: { state: "loading" } } });
    let display: Pick<LibraryDeletionOperation, "title" | "description" | "identity">;
    try {
      // This passive read has its own ownership; it must not supersede an inspector's detail lane.
      const detail = await this.transport.request({ method: "query-detail", replayId: result.replayId }) as LibraryQueryDetail | null;
      const identity = deletionIdentity(detail?.item);
      display = identity ? { ...identity, identity: undefined } : { identity: { state: "unavailable", error:
        detail?.item ? "The replay's map title is unavailable." : "The replay is no longer available in this library." } };
    } catch (error) {
      display = { identity: { state: "unavailable", error: message(error) } };
    }
    const latest = this.snapshot().deletion;
    if (this.closed || sequence !== this.deletionIdentitySequence || operationSequence !== this.deletionSequence ||
      !latest?.open || latest.result?.intentId !== result.intentId || latest.replayId !== result.replayId) return;
    this.patch({ deletion: { ...latest, ...display } });
  }
  private rememberDeletion(result: LibraryDeletionResult, uncertain = false): void {
    if (uncertain || result.state === "committing" || result.state === "partial" || result.state === "recovery-required" || result.state === "cleanup-required")
      this.deletionKnown.set(result.intentId, { intentId: result.intentId, replayId: result.replayId,
        state: result.state === "cleanup-required" ? "cleanup-required" : uncertain ? "unknown" : result.state as "committing" | "partial" | "recovery-required",
        committedTargets: result.targets.filter(target => target.state === "committed").length, totalTargets: result.targets.length });
    else this.deletionKnown.delete(result.intentId);
    const previous = this.snapshot().deletionPending;
    const items = new Map(previous.items.filter(item => item.intentId !== result.intentId).map(item => [item.intentId, item]));
    for (const [id, item] of this.deletionKnown) items.set(id, item);
    this.patch({ deletionPending: { ...previous, items: [...items.values()] } });
  }
  private async runDeletion(input: Exclude<LibraryDeletionRequest, { method: "deletion-pending" }>, phase: NonNullable<LibraryDeletionOperation["phase"]>): Promise<void> {
    const operation = this.snapshot().deletion;
    if (!operation || this.closed) return;
    const sequence = ++this.deletionSequence;
    this.deletionIdentitySequence++;
    this.patch({ deletion: { ...operation, phase, error: undefined, identity: undefined,
      result: operation.result && (phase === "commit" || phase === "cancel" || phase === "preview" || phase === "continue-preview") ?
        { ...operation.result, token: undefined, ...(phase === "continue-preview" ? { continuation: undefined } : {}) } : operation.result } });
    try {
      const execute = () => {
        if (this.closed) throw new Error("The library is closed.");
        return this.transport.request(input) as Promise<LibraryDeletionResult>;
      };
      const response = this.mutations.then(execute, execute);
      this.mutations = response.then(() => undefined, () => undefined);
      const result = await response;
      if (this.closed || sequence !== this.deletionSequence) return;
      this.rememberDeletion(result);
      const open = result.state !== "complete" && Boolean(this.snapshot().deletion?.open);
      if ((result.state === "complete" || result.sourceDeletionComplete) && [result.replayId, operation.replayId].includes(this.view.snapshot().selectedId ?? "")) {
        this.view.closePanel([]);
        this.selectedSequence++;
        this.clearOpenError();
        this.patch({ sameMap: undefined });
      }
      this.patch({ deletion: { ...operation, open, replayId: result.replayId, intentId: result.intentId, result, phase: undefined, uncertain: false, error: undefined, identity: undefined } });
      if (phase === "commit" || phase === "recover") {
        this.query.invalidate(); this.dirty = true; this.scheduleRefresh();
      }
      void this.readDeletionPending();
      // Dismissal happened while its read was pending; cancel only this returned confirmation.
      if (!open && result.token && (phase === "preview" && result.state === "preview" || phase === "continue-preview" && result.state === "partial" && result.continuation))
        await this.runDeletion({ method: "deletion-cancel", replayId: result.replayId, token: result.token }, "cancel");
      else if (open && phase !== "cancel") await this.readDeletionIdentity(result, sequence);
    } catch (error) {
      if (this.closed || sequence !== this.deletionSequence) return;
      const latest = this.snapshot().deletion;
      if (!latest) return;
      const uncertain = phase === "commit" || phase === "cleanup" || Boolean(latest.uncertain);
      if (latest.result) this.rememberDeletion(latest.result, uncertain);
      this.patch({ deletion: { ...latest, phase: undefined, error: message(error), uncertain } });
      if (phase === "commit") { this.query.invalidate(); this.dirty = true; this.scheduleRefresh(); }
    }
  }
  private async readDeletionPending(more = false): Promise<void> {
    if (this.closed) return;
    const previous = this.snapshot().deletionPending;
    if (more && (!previous.next || previous.loading)) return;
    const sequence = ++this.deletionPendingSequence;
    this.patch({ deletionPending: { ...previous, loading: true, error: undefined } });
    try {
      const result = await this.transport.request({ method: "deletion-pending", ...(more ? { after: previous.next } : {}) }) as LibraryDeletionPendingPage;
      if (this.closed || sequence !== this.deletionPendingSequence) return;
      if (!result || !Array.isArray(result.items)) throw new Error("Pending deletion outcomes are unavailable.");
      const items = new Map((more ? previous.items : []).map(item => [item.intentId, item]));
      for (const item of result.items) items.set(item.intentId, item);
      for (const [id, item] of this.deletionKnown) items.set(id, item);
      this.patch({ deletionPending: { items: [...items.values()], next: result.next, loading: false } });
    } catch (error) {
      if (!this.closed && sequence === this.deletionPendingSequence)
        this.patch({ deletionPending: { ...this.snapshot().deletionPending, loading: false, error: message(error) } });
    }
  }
  async saveMyNames(names: string[]): Promise<string[]> {
    const action = async () => {
      if (this.closed) throw new Error("The library is closed.");
      // Fence a settings read begun before this explicit save.
      this.namesSequence++;
      this.auxiliarySequence++;
      const result = (await this.transport.request({ method: "player-names-set", names })) as LibraryPlayerNames;
      if (this.closed) return result.names;
      this.namesSequence++;
      this.patch({ myNames: { ...result, loading: false } });
      this.query.invalidate();
      if (this.view.snapshot().route === "library") {
        await this.view.refreshPreservingWindow();
        await this.refreshAuxiliary();
      } else this.dirty = true;
      return result.names;
    };
    const saved = this.mutations.then(action, action);
    this.mutations = saved.then(
      () => undefined,
      () => undefined,
    );
    return saved;
  }
  /** Welcome suggestions: the most-played names across the whole Library. */
  welcomeTopNames(limit = 4): Promise<LibraryFacetPage | undefined> {
    return this.query.welcomeFacets("player", { limit, order: "count" });
  }
  /** Replays recorded under a typed name, matched ignoring capitals as Me matches. Undefined when the read was superseded. */
  async welcomeNameCount(name: string): Promise<number | undefined> {
    const page = await this.query.welcomeNameFacets("player", { search: name, limit: 100, order: "count" });
    if (!page) return undefined;
    const wanted = name.toLowerCase();
    return page.items.filter(item => item.value.toLowerCase() === wanted).reduce((sum, item) => sum + item.count, 0);
  }
  async welcomeMostReplayedMaps(limit = 8): Promise<LibraryMostReplayedMap[]> {
    return (await this.query.mostReplayedMaps(limit))?.items ?? [];
  }
  /** Names aren't saved yet, so this filters by the picked names themselves, not Me. */
  async welcomeBestPlays(names: string[], limit = 8): Promise<LibraryQueryItem[]> {
    if (!names.length) return [];
    const page = await this.query.welcomePage({ filters: [{ field: "player", values: names }], sort: "pp", direction: "desc", limit });
    return page?.items ?? [];
  }
  welcomeArt(ids: string[]): void {
    this.visibleReplays(ids);
  }
  /**
   * For the main screen's ready signal: saved names, status, and what the welcome would show. Reads only, on any
   * screen. Undefined when the saved names or the status can't be read, so nobody guesses whether the welcome is due.
   */
  async welcomeReadiness(): Promise<LibraryWelcomeReadiness | undefined> {
    const [names, status, top, maps] = await Promise.allSettled([
      this.transport.request({ method: "query-player-names" }),
      this.transport.request({ method: "status" }),
      this.welcomeTopNames(1),
      this.welcomeMostReplayedMaps(8),
    ]);
    if (names.status === "rejected" || status.status === "rejected") return undefined;
    const saved = (names.value as { names?: unknown } | null)?.names;
    return {
      savedNames: Array.isArray(saved) ? saved.filter((name): name is string => typeof name === "string") : [],
      status: (status.value as LibraryStatus | null) ?? null,
      topNames: top.status === "fulfilled" ? top.value?.items.length ?? 0 : 0,
      maps: maps.status === "fulfilled" ? maps.value : [],
    };
  }
  /** Art for the main screen's ready check: up to 8 replays, read while the Library isn't showing. [] lets it go. */
  preloadWelcomeArt(ids: string[]): void {
    this.welcomeArtIds = [...new Set(ids)].slice(0, 8);
    if (this.view.snapshot().route !== "library") void this.refreshResources();
  }
  /**
   * Save: store the names (a failure rejects and leaves the welcome open), turn on Me as first-time setup does,
   * Saved names are what keep the welcome away afterwards. Skip remembers a confirmed skip, the only thing stored.
   */
  async finishWelcome(result: { kind: "saved"; names: string[] } | { kind: "skipped" }): Promise<void> {
    if (this.closed) return;
    if (result.kind === "skipped") {
      this.view.skipWelcome();
      return;
    }
    await this.saveMyNames(result.names);
    // The query switches to Me at once; its page keeps loading behind the welcome's exit.
    await this.commitQuery(libraryMeQuery(this.view.snapshot().query));
  }
  /** A scan command acknowledges admission only. Observe the normal status stream
   * for completion and keep the button busy until every accepted source settles. */
  private quickFeedback(status: LibraryStatus | null): Partial<LibraryUiSnapshot["sources"]> {
    const run = this.quickRun;
    if (!run) {
      const previous = this.snapshot().sources;
      return previous.quickRefreshMessage && status && sourcesBusy(status) && !(previous.status && sourcesBusy(previous.status))
        ? { quickRefreshMessage: undefined } : {};
    }
    if (run.submitting) return {};
    const sources = run.accepted.map(id => status?.sources.find(source => source.sourceId === id));
    // A watcher may already be running another scan. Its progress and outcome
    // are only a fallback for older sources without a dedicated Quick result.
    const states = sources.map(source => source?.quickState ??
      (source && (scanActive(source.state) || source.update?.active) ? "running" : source?.state));
    if (states.includes("running")) return {};
    this.quickRun = undefined;
    // A short manual check may finish before the first progress notification.
    // Reuse the shared coalescer so the current window and counts catch up.
    if (run.accepted.length) {
      this.dirty = true;
      this.scheduleRefresh();
    }
    let quickRefreshMessage = run.failure || states.includes("error") ? "Quick refresh failed. Check Sources."
      : run.stopped || states.includes("stopped") ? "Quick refresh stopped"
      : states.length && states.every(state => state === "complete") ? "Quick refresh complete"
      : "Quick refresh status unavailable";
    if (run.skipped.length) quickRefreshMessage += ` · Skipped ${run.skipped.join(", ")}`;
    if (status?.updateMode === "auto" && sources.some((source, index) => states[index] === "complete" && source?.update?.stopped))
      quickRefreshMessage += " · Automatic checks remain stopped for paused sources";
    return { quickRefreshPending: false, quickRefreshMessage };
  }
  async quickRefresh(): Promise<void> {
    if (this.closed || this.quickRun || this.view.snapshot().route !== "library") return;
    const { sources } = this.snapshot(), status = sources.status;
    const connected = status?.sources.filter(source => source.enabled && source.kind !== "imported" &&
      !(source.kind === "lazer" && source.state === "error" && source.configuration === "automatic" &&
        source.hasIndexHistory === false && source.failureReason === "source-missing")) ?? [];
    const targets = connected.filter(source => source.quickAvailable);
    if (!status || !targets.length || sourcesBusy(status)) {
      const quickRefreshMessage = !status ? "Source status unavailable" : sourcesBusy(status)
        ? "A source scan or rebuild is running" : "Run Scan now in Sources before using Quick refresh";
      this.patch({ sources: { ...sources, quickRefreshMessage } });
      return;
    }
    const skipped = connected.filter(source => !source.quickAvailable).map(source => SOURCE_LABELS[source.kind]);
    const run: QuickRefreshRun = { submitting: true, accepted: [], skipped };
    this.quickRun = run;
    if (this.sourceError?.quick) this.sourceError = undefined;
    this.patch({ sources: { ...sources, quickRefreshPending: true, quickRefreshMessage: "Checking for new replays…" } });
    for (const source of targets) {
      if (this.closed || run.stopped) break;
      try {
        await this.transport.request({ method: "scan", sourceId: source.sourceId, quick: true });
        run.accepted.push(source.sourceId);
      } catch (error) {
        run.failure ??= message(error);
      }
    }
    if (this.closed) return;
    run.submitting = false;
    if (run.failure) this.sourceError = { owner: "action", message: run.failure, quick: true };
    // Only a status sampled after the commands can confirm their outcome.
    this.statusSequence++;
    this.statusDirty = true;
    await this.refreshStatus();
  }
  private replayImport(replayImport: LibraryUiSnapshot["sources"]["replayImport"]): void {
    this.patch({ sources: { ...this.snapshot().sources, replayImport } });
  }
  /** Sources was closed: a finished import has been read, a running one is still news. */
  importSeen(): void {
    const { replayImport } = this.snapshot().sources;
    if (replayImport && !replayImport.running) this.replayImport(undefined);
  }
  async sourceAction(input: LibraryRequest): Promise<LibraryImportSummary | undefined> {
    if (input.method === "stop" && this.quickRun?.submitting) this.quickRun.stopped = true;
    const { sources } = this.snapshot();
    if (!this.quickRun && sources.quickRefreshMessage && !input.method.startsWith("analysis-"))
      this.patch({ sources: { ...sources, quickRefreshMessage: undefined } });
    const importing = input.method === "import-replays";
    if (importing) this.replayImport({ running: true });
    try {
      const result = await this.transport.request(input);
      if (input.method === "source-enabled") this.resetNavigation();
      this.sourceError = undefined;
      this.patch({ sources: { ...this.snapshot().sources, error: undefined } });
      if (importing) this.replayImport({ running: false, result: (result as LibraryImportSummary | undefined) ?? undefined });
      await this.refreshAuxiliary();
      return importing ? (result as LibraryImportSummary) : undefined;
    } catch (error) {
      if (importing) {
        this.replayImport({ running: false, error: message(error) });
        throw error;
      }
      this.sourceError = { owner: "action", message: message(error) };
      this.patch({ sources: { ...this.snapshot().sources, error: this.sourceError.message } });
      return undefined;
    }
  }
  /**
   * The panel builds each change from the settings it shows, so a change is shown at once and saved in order.
   * Otherwise a second quick change would undo the first.
   */
  async analysisSettings(settings: LibraryAnalysisSettings): Promise<void> {
    if (!this.analysisUnsaved++) this.savedAnalysis = this.snapshot().sources.analysis;
    const change = ++this.analysisChange;
    const show = (analysis: LibraryAnalysisSettings) =>
      this.patch({ sources: { ...this.snapshot().sources, analysis } });
    show(settings);
    const save = this.analysisSaves.then(async () => {
      try {
        if (this.closed) return;
        await this.transport.request({ method: "analysis-settings", settings });
        this.savedAnalysis = settings;
      } finally {
        this.analysisUnsaved--;
      }
    });
    this.analysisSaves = save.catch(() => undefined);
    try {
      await save;
      if (this.closed) return;
      this.sourceError = undefined;
      this.patch({ sources: { ...this.snapshot().sources, error: undefined } });
      await this.refreshAuxiliary();
    } catch (error) {
      this.sourceError = { owner: "action", message: message(error) };
      // A later change already includes this one, so only the last change goes back.
      if (change === this.analysisChange && this.savedAnalysis) show(this.savedAnalysis);
      this.patch({ sources: { ...this.snapshot().sources, error: this.sourceError.message } });
    }
  }
  async locateStable(): Promise<void> {
    if (!this.canNavigate()) return;
    try {
      if (this.options.locateStable) {
        await this.options.locateStable();
        this.sourceError = undefined;
        this.patch({ sources: { ...this.snapshot().sources, error: undefined } });
      }
      else {
        this.returnToViewer();
        this.stableSettingsRequest$.next(this.stableSettingsRequest$.value + 1);
      }
    } catch (error) {
      this.sourceError = { owner: "action", message: message(error) };
      this.patch({ sources: { ...this.snapshot().sources, error: this.sourceError.message } });
    }
  }
  async retryAnalysis(replayId: string): Promise<void> {
    await this.sourceAction({ method: "analysis-retry", replayId });
  }
  async revealFile(id: string): Promise<void> {
    try {
      if (!this.options.revealFile) throw new Error("The source file location is unavailable.");
      await this.options.revealFile(id);
    } catch (error) {
      this.reportAction("The replay file couldn't be shown.", error);
    }
  }
  dispose(): void {
    if (this.closed) return;
    this.publishResources(Object.freeze({}));
    this.releaseResourcePublication?.();
    this.releaseResourcePublication = undefined;
    this.closed = true;
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.savedFilters.dispose();
    this.subscriptions.unsubscribe();
    this.auxiliarySequence++;
    this.statusSequence++;
    this.selectedSequence++;
    this.membershipSequence++;
    this.resourceSequence++;
    this.resourceController?.abort();
    void Promise.resolve(this.options.disposeResources?.()).catch((error) => {
      console.error("Could not release Library display resources", error);
    });
    this.view.dispose();
    this.query.dispose();
    this.state$.complete();
    this.fullMapRequest$.complete();
    this.comparisonResult$.complete();
    this.stableSettingsRequest$.complete();
  }
}
