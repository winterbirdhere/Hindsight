import { BehaviorSubject } from "rxjs";
import type {
  LibraryQuery,
  LibraryQueryBandPage,
  LibraryQueryDetail,
  LibraryQueryPage,
  LibraryQueryPageWithBands,
  LibrarySnapshotReference,
  LibrarySort,
} from "../../../../../shared/library-query";
import { LIBRARY_SORTS, validateLibraryQuery } from "../../../../../shared/library-query";
import { libraryFiltersKey } from "../../../../../shared/library-saved-filters";
import { LibraryQueryClient, libraryQueryErrorCode } from "./library-query-client";
import { normalizeLibraryPreferences, type LibraryPreferences, type LibraryRememberSelection, type LibraryRulesBadge } from "./library-preferences";

export type LibraryFocusRequest = ({ kind: "item"; id: string } | { kind: "first-result" | "search" }) & {
  sequence: number;
};
/** `leave-saved` goes to the given view with the search and filters a saved filter set aside. */
export type LibraryQueryAction = "review-failures" | "leave-saved" | { savedFilter: string };
/** An open saved filter, with the search and filters that were on before the first one was opened. The sort beside them is
 * the shared one, which every view but Recent and the saved filters uses. */
export interface LibraryOpenSavedFilter { id: string; returnQuery: LibraryQuery }
export interface LibraryViewSnapshot {
  route: "viewer" | "library";
  query: LibraryQuery;
  /** The whole-library failure shortcut temporarily sets aside the current search and filters. */
  failureReturnQuery?: LibraryQuery;
  /** The saved filter failureReturnQuery goes back to. */
  failureReturnSaved?: LibraryOpenSavedFilter;
  savedFilter?: LibraryOpenSavedFilter;
  page: (LibraryQueryPage & { joinedBands?: LibraryQueryBandPage }) | null;
  pageStart: number;
  selectedId: string | null;
  selected: LibraryQueryDetail | null;
  detailLoading: boolean;
  view: "grid" | "list";
  sidebarShown: boolean;
  rulesBadge: LibraryRulesBadge;
  rememberSelection: LibraryRememberSelection;
  welcomeSkipped: boolean;
  width: number;
  scrollTop: number;
  scrollLeft: number;
  loading: boolean;
  loadingMore: boolean;
  loadingDirection: "before" | "after" | null;
  paginationError: { direction: "before" | "after"; message: string } | null;
  updating: boolean;
  error: string | null;
  announcement: string | null;
  focusRequest: LibraryFocusRequest | null;
  revealRequest: { id: string; position: number; sequence: number } | null;
  /** `passed`: the last replay a step reached but could not open; the replay on screen is still at `position`. */
  navigation: (LibrarySnapshotReference & { passed?: { id: string; position: number } }) | null;
  nowPlayingId: string | null;
  /** Renderer presentation only; never replaces ScenarioManager's installed replay or raw load state. */
  openingId: string | null;
  waitingForIndex?: boolean;
}
export interface LibraryViewStateOptions {
  width?: number;
  sidebarShown?: boolean;
  persistSidebar?: (shown: boolean) => void;
  preferences?: Partial<LibraryPreferences>;
  persistPreferences?: (preferences: LibraryPreferences) => void;
  /** Existing app opener owns cancellation, file/resource resolution and viewer readiness. */
  openReplay: (id: string, options: { fullMap?: boolean }) => Promise<void>;
  viewerVisibility?: (visible: boolean) => void;
  savedFilterName?: (id: string) => string | undefined;
  waitForIndex?: (signal: AbortSignal, delay: number, purpose?: "detail") => Promise<void>;
}
type PendingAppend = {
  intent: string;
  direction: "before" | "after";
  waiting: boolean;
  retryInvalidated: boolean;
  invalidatedRevision?: string;
};
function selectedReturnWindow(state: LibraryViewSnapshot, id: string | null) {
  if (!id || state.route !== "library" || id !== state.selectedId) return undefined;
  const index = state.page?.items.findIndex(item => item.id === id) ?? -1;
  if (index < 0) return undefined;
  return { id, query: state.query, pageStart: state.pageStart, index };
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** Rows with the bands read at their revision; bands from another revision are left out. */
const withBands = (pair: LibraryQueryPageWithBands): LibraryViewSnapshot["page"] =>
  pair.bands.revision !== undefined && pair.bands.revision === pair.page.revision ? { ...pair.page, joinedBands: pair.bands } : pair.page;
/** The query with Me in place of any Player filter, other filters kept: the first-time names setup's result. */
export function libraryMeQuery(query: LibraryQuery): LibraryQuery {
  return { ...query, filters: [...(query.filters ?? []).filter(filter => filter.field !== "player"), { field: "player", values: [], me: true }] };
}
const sameOrder = (a: LibraryQuery, b: LibraryQuery) => a.sort === b.sort && a.direction === b.direction;
function normalized(input: LibraryQuery, preferences: LibraryPreferences, current?: LibraryQuery): LibraryQuery {
  validateLibraryQuery(input);
  const recent = input.scope?.kind === "recent";
  const saved = recent ? { sort: preferences.recentSort, direction: preferences.recentDirection } : preferences;
  // Sidebar and failure-review navigation copy the departing view's sort into the new query.
  const carried = current && recent !== (current.scope?.kind === "recent") && sameOrder(input, current);
  const order: LibraryQuery = carried ? {} : input;
  return copy({
    search: input.search ?? "",
    filters: input.filters ?? [],
    scope: input.scope ?? { kind: "all" },
    sort: order.sort ?? saved.sort,
    direction: order.direction ?? (order.sort ? LIBRARY_SORTS[order.sort].direction : saved.direction),
    limit: input.limit ?? 64,
  });
}
function matchingKey(query: LibraryQuery): string {
  const scope = query.scope ?? { kind: "all" };
  return JSON.stringify([query.search ?? "", libraryFiltersKey(query.filters), scope.kind, "id" in scope ? scope.id : null]);
}
/** The query without the deleted collections; a filter left with none of its collections goes too. */
function withoutCollections(query: LibraryQuery, deleted: ReadonlySet<string>): LibraryQuery {
  const filters = (query.filters ?? []).flatMap((filter) => {
    if (filter.field !== "collection") return [filter];
    const values = filter.values.filter((value) => !deleted.has(value));
    return values.length ? [{ ...filter, values }] : [];
  });
  const scope = query.scope?.kind === "collection" && deleted.has(query.scope.id) ? { kind: "all" as const } : query.scope;
  return { ...query, scope, filters };
}

/** One renderer-session owner outside Library React mounts. The settings adapter
 * restores layout, sort and the specific filters the user chose to remember. */
export class LibraryViewState {
  readonly state$: BehaviorSubject<LibraryViewSnapshot>;
  private closed = false;
  private visited = false;
  private querySequence = 0;
  private interactivePage?: Promise<LibraryQueryPage | undefined>;
  private selectionSequence = 0;
  private detailWait?: AbortController;
  private navigationSequence = 0;
  private indexWait?: AbortController;
  private nextNavigation(): number {
    this.detailWait?.abort();
    this.indexWait?.abort();
    this.indexWait = undefined;
    return ++this.navigationSequence;
  }
  private focusSequence = 0;
  private revealSequence = 0;
  private openingItem: string | null = null;
  private pageCommandSequence = 0;
  private appendWork?: { intent: string; promise: Promise<void> };
  private pendingAppend?: PendingAppend;
  private windowRefresh?: { intent: string; promise: Promise<void> };
  private returnWindow: ReturnType<typeof selectedReturnWindow>;
  private preferences: LibraryPreferences;
  constructor(private readonly client: LibraryQueryClient, private readonly options: LibraryViewStateOptions) {
    this.preferences = normalizeLibraryPreferences({ ...options.preferences,
      sidebarShown: options.preferences?.sidebarShown ?? options.sidebarShown });
    this.state$ = new BehaviorSubject<LibraryViewSnapshot>({
      route: "viewer",
      query: normalized({ filters: this.preferences.rememberedFilters }, this.preferences),
      page: null,
      pageStart: 0,
      selectedId: null,
      selected: null,
      detailLoading: false,
      view: this.preferences.view,
      sidebarShown: this.preferences.sidebarShown,
      rulesBadge: this.preferences.rulesBadge,
      rememberSelection: this.preferences.rememberSelection,
      welcomeSkipped: this.preferences.welcomeSkipped,
      width: options.width ?? 1280,
      scrollTop: 0,
      scrollLeft: 0,
      loading: false,
      loadingMore: false,
      loadingDirection: null,
      paginationError: null,
      updating: false,
      error: null,
      announcement: null,
      focusRequest: null,
      revealRequest: null,
      navigation: null,
      nowPlayingId: null,
      openingId: null,
    });
  }
  snapshot(): LibraryViewSnapshot {
    return this.state$.value;
  }
  get activeFilterCount(): number {
    return this.snapshot().query.filters?.length ?? 0;
  }
  private patch(patch: Partial<LibraryViewSnapshot>): void {
    if (!this.closed) this.state$.next({ ...this.snapshot(), ...patch });
  }
  private persistPreferences(): void {
    if (this.closed) return;
    const { query, view, sidebarShown, rulesBadge, rememberSelection, welcomeSkipped, failureReturnQuery, failureReturnSaved, savedFilter } = this.snapshot();
    const order = savedFilter || (failureReturnQuery && query.scope?.kind === "recent") ? {} : query.scope?.kind === "recent"
      ? { recentSort: query.sort, recentDirection: query.direction }
      : { sort: query.sort, direction: query.direction };
    const next = normalizeLibraryPreferences({ ...this.preferences, ...order, view, sidebarShown, rulesBadge,
      // A saved filter's own Mods and Player are never remembered, only the ones it set aside.
      rememberSelection, rememberedFilters: ((savedFilter ?? failureReturnSaved)?.returnQuery ?? failureReturnQuery ?? query).filters, welcomeSkipped });
    if (JSON.stringify(next) === JSON.stringify(this.preferences)) return;
    this.preferences = next;
    try { this.options.persistPreferences?.(next); }
    catch { /* A storage failure must not interrupt a committed user choice. */ }
  }
  private live(sequence: number): boolean {
    return !this.closed && sequence === this.querySequence;
  }
  private failed(error: unknown): void {
    if (libraryQueryErrorCode(error) === "library-query-updating")
      this.patch({ loading: false, updating: true, error: null });
    else
      this.patch({
        loading: false,
        updating: false,
        error: error instanceof Error ? error.message : "Library query failed",
      });
  }
  /** Undo should keep the working results and preferences if the original query cannot be read. */
  async restoreSearch(input: LibraryQuery, failureReturnQuery?: LibraryQuery) {
    const prior = this.snapshot(), intent = this.pageIntent();
    if (this.closed || prior.route !== "library") return;
    const query = normalized(input, this.preferences, prior.query);
    const current = () => !this.closed && intent === this.pageIntent() && this.snapshot().route === "library" &&
      this.snapshot().query === prior.query && this.snapshot().selectedId === prior.selectedId;
    const pair = await this.client.recoveryPage(query);
    if (!current() || !pair || pair.page.revision !== pair.bands.revision) return;
    const match = prior.selectedId ? await this.client.reveal(query, prior.selectedId) : undefined;
    if (!current() || (prior.selectedId && !match)) return;
    this.cancelAppend();
    this.querySequence++;
    this.pageCommandSequence++;
    if (match?.state === "not-found") this.deselect();
    this.patch({ query, failureReturnQuery, page: withBands(pair), pageStart: pair.pageStart,
      scrollTop: 0, scrollLeft: 0, revealRequest: null, loading: false, loadingMore: false,
      error: null, updating: false, announcement: "Previous search and filters restored.",
      focusRequest: { kind: "search", sequence: ++this.focusSequence } });
    this.persistPreferences();
    return { query, bands: pair.bands };
  }
  async commitQuery(input: LibraryQuery, action?: LibraryQueryAction): Promise<void> {
    this.cancelAppend();
    this.pageCommandSequence++;
    const before = this.snapshot();
    const opening = typeof action === "object" ? action.savedFilter : undefined;
    const shortcut = action === "review-failures";
    if (action === "leave-saved" && before.savedFilter)
      input = { ...before.savedFilter.returnQuery, scope: input.scope, sort: input.sort, direction: input.direction };
    // A saved filter names its own sort, even when the view it is opened from happens to use the same one.
    let query = normalized(input, this.preferences, opening === undefined ? before.query : undefined);
    const changed = matchingKey(query) !== matchingKey(before.query);
    const setAside = before.savedFilter ?? before.failureReturnSaved;
    const returned = !shortcut && !!before.failureReturnQuery && matchingKey(query) === matchingKey(before.failureReturnQuery);
    const savedFilter = opening !== undefined
      ? { id: opening, returnQuery: { ...(setAside?.returnQuery ?? before.failureReturnQuery ?? before.query),
          sort: this.preferences.sort, direction: this.preferences.direction } }
      : action === "leave-saved" || (shortcut && changed) || query.scope?.kind !== "all" ? undefined
      : before.savedFilter ?? (returned ? before.failureReturnSaved : undefined);
    // Its sort stays with it: leaving goes back to the sort of the next view, and coming back brings its own again.
    if (before.savedFilter && !savedFilter && sameOrder(input, before.query))
      query = normalized({ ...input, sort: undefined, direction: undefined }, this.preferences);
    else if (!before.savedFilter && savedFilter && returned)
      query = { ...query, sort: before.failureReturnQuery?.sort, direction: before.failureReturnQuery?.direction };
    const keepsReturn = opening === undefined && (!changed || shortcut);
    this.patch({
      query,
      savedFilter,
      failureReturnQuery: !keepsReturn ? undefined : changed ? before.failureReturnQuery ?? before.query : before.failureReturnQuery,
      failureReturnSaved: !keepsReturn ? undefined : changed ? setAside : before.failureReturnSaved,
      scrollTop: 0,
      // Sorting should keep the activated right-side column in view while the
      // page refreshes. A different matching set still starts at its left edge.
      scrollLeft: changed ? 0 : this.snapshot().scrollLeft,
      // A panel-close command belongs to the prior result interaction, not a
      // future React mount or a newly committed query.
      focusRequest: null,
      revealRequest: null,
      announcement: null,
      error: null,
      loadingMore: false,
      // A retained page belongs only to its original query. Same-query refreshes
      // keep it; changed filters/order must never display that page as new results.
      ...(JSON.stringify(query) !== JSON.stringify(this.snapshot().query) ? { page: null, pageStart: 0 } : {}),
    });
    this.persistPreferences();
    await this.refresh(changed, undefined, true);
  }
  async setSort(sort: LibrarySort): Promise<void> {
    if (!Object.prototype.hasOwnProperty.call(LIBRARY_SORTS, sort)) throw new Error("Invalid library sort");
    await this.commitQuery({ ...this.snapshot().query, sort, direction: LIBRARY_SORTS[sort].direction });
  }
  async toggleDirection(): Promise<void> {
    await this.commitQuery({
      ...this.snapshot().query,
      direction: this.snapshot().query.direction === "asc" ? "desc" : "asc",
    });
  }
  async clearFilters(): Promise<void> {
    await this.commitQuery({ ...this.snapshot().query, filters: [] });
  }
  setRememberSelection(field: keyof LibraryRememberSelection, enabled: boolean): void {
    if (this.closed) return;
    if ((field !== "mods" && field !== "player") || typeof enabled !== "boolean") throw new Error("Invalid selection preference");
    const { rememberSelection } = this.snapshot();
    if (rememberSelection[field] === enabled) return;
    this.patch({ rememberSelection: { ...rememberSelection, [field]: enabled } });
    this.persistPreferences();
  }
  setRulesBadge(value: LibraryRulesBadge): void {
    if (this.closed) return;
    if (value !== "stable" && value !== "lazer") throw new Error("Invalid rules badge");
    if (value === this.snapshot().rulesBadge) return;
    this.patch({ rulesBadge: value });
    this.persistPreferences();
  }
  skipWelcome(): void {
    if (this.closed || this.snapshot().welcomeSkipped) return;
    this.patch({ welcomeSkipped: true });
    this.persistPreferences();
  }
  setView(view: "grid" | "list"): void {
    if (view !== "grid" && view !== "list") throw new Error("Invalid library view");
    this.patch({ view });
    this.persistPreferences();
  }
  setWidth(width: number): void {
    if (!Number.isFinite(width) || width < 1) throw new Error("Invalid library width");
    this.patch({ width });
  }
  setSidebarShown(shown: boolean): void {
    if (typeof shown !== "boolean") throw new Error("Invalid sidebar preference");
    if (this.snapshot().width < 900) return;
    if (shown !== this.snapshot().sidebarShown) {
      this.options.persistSidebar?.(shown);
      this.patch({ sidebarShown: shown });
      this.persistPreferences();
    }
  }
  saveScroll(scrollTop: number, scrollLeft = this.snapshot().scrollLeft): void {
    if (!Number.isFinite(scrollTop) || scrollTop < 0 || !Number.isFinite(scrollLeft) || scrollLeft < 0)
      throw new Error("Invalid library scroll position");
    this.patch({ scrollTop, scrollLeft });
  }
  private async readInteractivePage(query: LibraryQuery, sequence: number): Promise<LibraryQueryPage | undefined> {
    // A utility read already sent cannot be recalled. Admit only the newest
    // input when that read settles; local query state changes immediately.
    if (this.interactivePage) {
      await this.interactivePage.catch(() => undefined);
      if (!this.live(sequence)) return undefined;
    }
    const page = this.client.page(query);
    this.interactivePage = page;
    try { return await page; }
    finally { if (this.interactivePage === page) this.interactivePage = undefined; }
  }
  async refresh(reconcileSelection = false, retainedLimit?: number, interactive = false): Promise<void> {
    if (this.closed) return;
    const sequence = ++this.querySequence,
      query = { ...copy(this.snapshot().query), ...(retainedLimit ? { limit: retainedLimit } : {}) },
      selectedId = this.snapshot().selectedId;
    this.patch({ loading: true, error: null });
    try {
      const page = await (interactive ? this.readInteractivePage(query, sequence) : this.client.page(query));
      if (!this.live(sequence) || page === undefined) return;
      this.patch({ page, pageStart: 0, loading: false, updating: false, error: null });
      if (reconcileSelection && selectedId && this.snapshot().selectedId === selectedId) {
        const match = await this.client.reveal(query, selectedId);
        if (!this.live(sequence) || this.snapshot().selectedId !== selectedId || !match) return;
        if (match.state === "not-found") this.deselect("The selected replay is no longer in the results.");
      }
    } catch (error) {
      if (this.live(sequence)) this.failed(error);
    }
  }
  async refreshPreservingWindow(): Promise<void> {
    const intent = this.pageIntent();
    if (this.windowRefresh?.intent === intent) return this.windowRefresh.promise;
    const append = this.appendWork?.intent === intent ? this.appendWork.promise : undefined;
    const promise = (async () => {
      if (append) await append;
      if (this.closed || this.pageIntent() !== intent) return;
      await this.refreshWindow();
    })();
    const work = { intent, promise };
    this.windowRefresh = work;
    try { await promise; }
    finally { if (this.windowRefresh === work) this.windowRefresh = undefined; }
  }
  async repairPageBands(): Promise<LibraryQueryBandPage | undefined> {
    const prior = this.snapshot(), sequence = this.querySequence, intent = this.pageIntent();
    if (prior.route !== "library" || !prior.page || prior.loading || prior.loadingMore) return undefined;
    const limit = Math.min(128, Math.max(prior.query.limit ?? 64, prior.page.items.length));
    const awayFromHead = prior.pageStart > 0 || prior.scrollTop > 0;
    const anchorId = awayFromHead ? prior.page.items[0]?.id : undefined;
    const pair = await this.client.pageWithBands({ ...prior.query, limit }, anchorId);
    const current = this.snapshot();
    if (!pair || !this.live(sequence) || intent !== this.pageIntent() || current.route !== "library" ||
      current.query !== prior.query || current.page !== prior.page || current.loadingMore ||
      (current.pageStart > 0 || current.scrollTop > 0) !== awayFromHead ||
      pair.page.revision !== pair.bands.revision) return undefined;
    const lostAnchor = anchorId !== undefined && pair.anchorFound === false;
    this.patch({ page: { ...pair.page, joinedBands: pair.bands }, pageStart: pair.pageStart,
      ...(lostAnchor ? { scrollTop: 0, scrollLeft: 0 } : {}) });
    return pair.bands;
  }
  private pageIntent(): string {
    return `${this.pageCommandSequence}:${this.navigationSequence}`;
  }
  private async refreshWindow(): Promise<void> {
    const previous = this.snapshot(),
      anchor = previous.page?.items[0]?.id,
      limit = Math.min(128, Math.max(previous.query.limit ?? 64, previous.page?.items.length ?? 0));
    // At the head, new higher-ranked records belong before the old first ID.
    // Away from the head retain the existing bounded-window/scroll anchor.
    if (!anchor || (previous.pageStart === 0 && previous.scrollTop === 0)) {
      await this.refresh(false, limit);
      return;
    }
    const sequence = ++this.querySequence,
      query = { ...copy(this.snapshot().query), limit };
    this.patch({ loading: true, error: null });
    try {
      // While calculation publishes, rows above this window move it down one place at a time.
      // Its bands come with it, so the rail and band counts never drop out in between.
      const result = await this.client.revealWithBands(query, anchor);
      if (!this.live(sequence) || !result) return;
      if (result.anchorFound === false) {
        this.patch({ scrollTop: 0, scrollLeft: 0 });
        await this.refresh();
        return;
      }
      this.patch({ page: withBands(result), pageStart: result.pageStart, loading: false, updating: false, error: null });
    } catch (error) {
      if (this.live(sequence)) this.failed(error);
    }
  }
  async loadMore(): Promise<void> {
    await this.loadPage("after");
  }
  async loadPrevious(): Promise<void> {
    await this.loadPage("before");
  }
  private async loadPage(direction: "before" | "after"): Promise<void> {
    const intent = this.pageIntent();
    if (this.appendWork?.intent === intent) return this.appendWork.promise;
    if (this.pendingAppend?.intent === intent) return;
    const refresh = this.windowRefresh?.intent === intent ? this.windowRefresh.promise : undefined;
    const current = this.snapshot();
    if (this.closed || (direction === "after" ? !current.page?.next : current.pageStart <= 0 || !current.page?.items.length) ||
      (current.loading && !refresh)) return;
    const command = { intent, direction, waiting: false, retryInvalidated: true };
    this.pendingAppend = command;
    this.patch({ loadingMore: true, loadingDirection: direction, paginationError: null, error: null });
    await this.runAppend(command, refresh);
  }
  /** Called only after the coordinator's ready-driven retained-window refresh.
   * Busy replies leave one intent parked; edge notifications and elapsed time never retry it. */
  async resumePendingAppend(): Promise<void> {
    const command = this.pendingAppend;
    if (!command?.waiting || !this.appendCurrent(command) || this.snapshot().route !== "library") return;
    if (this.snapshot().updating) return;
    if (this.snapshot().error) { this.cancelAppend(); return; }
    await this.runAppend(command);
  }
  private appendCurrent(command: PendingAppend): boolean {
    return !this.closed && this.pendingAppend === command && this.pageIntent() === command.intent;
  }
  private cancelAppend(): void {
    if (!this.pendingAppend && !this.snapshot().paginationError) return;
    this.pendingAppend = undefined;
    // Retire an admitted page read as well as an intent parked between reads.
    if (this.appendWork) this.querySequence++;
    this.patch({ loadingMore: false, loadingDirection: null, paginationError: null, ...(this.appendWork ? { loading: false } : {}) });
  }
  private async runAppend(command: PendingAppend, refresh?: Promise<void>): Promise<void> {
    command.waiting = false;
    const promise = (async () => {
      if (refresh) await refresh;
      if (!this.appendCurrent(command)) return;
      if (refresh && this.snapshot().error) return;
      command.waiting = await this.appendPage(command);
    })();
    const work = { intent: command.intent, promise };
    this.appendWork = work;
    try { await promise; }
    finally {
      if (this.appendWork === work) this.appendWork = undefined;
      if (this.pendingAppend === command && !command.waiting) {
        this.pendingAppend = undefined;
        this.patch({ loadingMore: false, loadingDirection: null });
      }
    }
  }
  private async appendPage(command: PendingAppend): Promise<boolean> {
    const previous = this.snapshot(),
      cursor = previous.page?.next;
    if (!this.appendCurrent(command)) return false;
    if (previous.updating) return true;
    if ((command.direction === "after" ? !cursor : previous.pageStart <= 0 || !previous.page?.items.length) || previous.loading) return false;
    const sequence = ++this.querySequence;
    this.patch({ loading: true, error: null });
    try {
      const earlier = command.direction === "before";
      // Under live reranking the replacement cursor can already have expired
      // by the time we use it. Spend the single retry on one indexed window
      // containing both the last retained row and its successors.
      const reranked = command.invalidatedRevision !== undefined && previous.page?.revision !== undefined &&
        command.invalidatedRevision !== previous.page.revision;
      if (earlier || reranked) {
        const rows = previous.page?.items ?? [];
        const anchor = rows[earlier ? 0 : rows.length - 1]?.id;
        if (!anchor) return false;
        const before = earlier ? 64 : Math.min(63, rows.length - 1);
        const result = await this.client.window({ ...previous.query, limit: 128 }, anchor, { before });
        if (!this.live(sequence) || !this.appendCurrent(command) || !result) return false;
        if (result.state === "not-found") throw new Error("The replay window changed. Try loading it again.");
        const overlap = result.page.items.findIndex(item => item.id === anchor);
        const blocked = earlier ? result.pageStart > 0 && overlap === 0 :
          result.page.next && overlap === result.page.items.length - 1;
        if (overlap < 0 || blocked)
          throw new Error(earlier ? "Earlier replays could not be loaded. Try again." : "More replays could not be loaded. Try again.");
        this.patch({ page: result.page, pageStart: result.pageStart, loading: false, updating: false, paginationError: null });
        return false;
      }
      const page = await this.client.page({ ...previous.query, cursor });
      if (!this.live(sequence) || !this.appendCurrent(command) || !page) return false;
      const retained = new Set(previous.page?.items.map(item => item.id)),
        additional = page.items.filter(item => !retained.has(item.id));
      if (page.next && (page.next === cursor || !additional.length))
        throw new Error("More replays could not be loaded. Try again.");
      const joined = [...(previous.page?.items ?? []), ...additional],
        drop = Math.max(0, joined.length - 128);
      this.patch({
        page: { ...page, items: joined.slice(drop) },
        pageStart: previous.pageStart + drop,
        loading: false,
        updating: false,
        paginationError: null,
      });
      return false;
    } catch (error) {
      if (!this.live(sequence) || !this.appendCurrent(command)) return false;
      if (libraryQueryErrorCode(error) === "library-query-invalidated" && command.retryInvalidated) {
        // Refresh the bounded window, then honour this one pending edge request.
        // A second invalidation remains visible rather than spinning on a busy index.
        command.retryInvalidated = false;
        command.invalidatedRevision = previous.page?.revision;
        await this.refreshWindow();
        const current = this.snapshot();
        if (!this.appendCurrent(command)) return false;
        if (current.updating) return true;
        if (current.page !== previous.page && !current.error) return this.appendPage(command);
      }
      const updating = libraryQueryErrorCode(error) === "library-query-updating";
      this.failed(error);
      if (!updating) this.patch({ paginationError: { direction: command.direction, message: this.snapshot().error ?? "Replays could not be loaded. Try again." } });
      return updating;
    }
  }
  async select(id: string | null): Promise<void> {
    if (id === null) {
      this.closePanel();
      return;
    }
    if (typeof id !== "string" || !id.length || id.length > 512) throw new Error("Invalid selected replay");
    if (id === this.snapshot().selectedId && (this.snapshot().selected || this.snapshot().detailLoading)) return;
    this.openingItem = id;
    this.patch({ selectedId: id, selected: null, detailLoading: true, announcement: null, focusRequest: null });
    await this.loadDetail(id, true);
  }
  private async loadDetail(id: string, initial = false): Promise<void> {
    if (!initial && this.snapshot().detailLoading) return;
    this.detailWait?.abort();
    const sequence = ++this.selectionSequence;
    const current = () => !this.closed && sequence === this.selectionSequence && this.snapshot().selectedId === id;
    const deadline = Date.now() + 5000;
    try {
      for (let attempt = 0; current(); attempt++) {
        try {
          const selected = await this.client.detail(id);
          if (!current() || selected === undefined) return;
          if (selected === null) this.deselect("The selected replay is no longer available in the library.");
          else this.patch({ selected, detailLoading: false, error: null });
          return;
        } catch (error) {
          const code = libraryQueryErrorCode(error);
          if (!initial || !this.options.waitForIndex || attempt >= 12 || Date.now() >= deadline ||
              (code !== "library-query-updating" && code !== "library-query-invalidated")) throw error;
          if (!current() || this.snapshot().route !== "library") return;
          const wait = this.detailWait = new AbortController();
          await this.options.waitForIndex(wait.signal, Math.min(50 * 2 ** attempt, 500), "detail");
          if (wait.signal.aborted || this.snapshot().route !== "library") return;
        }
      }
    } catch (error) {
      if (current()) this.failed(error);
    } finally {
      if (current()) {
        this.detailWait = undefined;
        if (initial && this.snapshot().detailLoading) this.patch({ detailLoading: false });
      }
    }
  }
  private deselect(announcement: string | null = null): void {
    this.detailWait?.abort();
    this.detailWait = undefined;
    this.selectionSequence++;
    this.patch({ selectedId: null, selected: null, detailLoading: false, announcement });
  }
  closePanel(visibleIds?: string[]): void {
    const ids = visibleIds ?? this.snapshot().page?.items.map((item) => item.id) ?? [],
      id = this.openingItem;
    this.deselect();
    const focus: LibraryFocusRequest =
      id && ids.includes(id)
        ? { kind: "item", id, sequence: ++this.focusSequence }
        : ids.length
        ? { kind: "first-result", sequence: ++this.focusSequence }
        : { kind: "search", sequence: ++this.focusSequence };
    this.patch({ focusRequest: focus });
  }
  async refreshAfterSelectedEdit(): Promise<void> {
    const id = this.snapshot().selectedId;
    await this.refreshPreservingWindow();
    if (id && this.snapshot().selectedId === id) await this.loadDetail(id);
  }
  async refreshSelectedDetail(): Promise<void> {
    const id = this.snapshot().selectedId;
    if (id) await this.loadDetail(id);
  }
  async collectionsDeleted(ids: string[]): Promise<void> {
    const deleted = new Set(ids),
      { query: current, savedFilter } = this.snapshot();
    if (savedFilter) {
      // Its own filters stay as they were saved. Dropping one would quietly show more replays.
      this.patch({ savedFilter: { ...savedFilter, returnQuery: withoutCollections(savedFilter.returnQuery, deleted) } });
      return this.refreshAfterSelectedEdit();
    }
    const next = withoutCollections(current, deleted);
    // Nothing the list shows depended on it, so refresh in place instead of going back to the top.
    if (next.scope === current.scope && JSON.stringify(next.filters) === JSON.stringify(current.filters ?? []))
      return this.refreshAfterSelectedEdit();
    await this.commitQuery(next);
  }
  async reveal(id: string): Promise<boolean | undefined> {
    // A deliberate jump supersedes an append queued for the previous window.
    // Passive anchor reads use refreshWindow and do not retire that intent.
    this.cancelAppend();
    this.pageCommandSequence++;
    const sequence = ++this.querySequence,
      query = copy(this.snapshot().query);
    this.patch({ loading: true, loadingMore: false, error: null });
    try {
      const result = await this.client.revealWithBands(query, id);
      if (!this.live(sequence) || !result) return undefined;
      if (result.anchorFound === false) {
        this.patch({ loading: false });
        return false;
      }
      this.patch({
        page: withBands(result),
        pageStart: result.pageStart,
        loading: false,
        updating: false,
        revealRequest: { id, position: result.pageStart, sequence: ++this.revealSequence },
      });
      return true;
    } catch (error) {
      if (this.live(sequence)) this.failed(error);
      return undefined;
    }
  }
  /** Selecting/bookmarking never calls this. Only an explicit open action enters the viewer. */
  async openInViewer(id: string, options: { fullMap?: boolean } = {}, canResume = () => true): Promise<boolean> {
    if (this.closed) return false;
    this.cancelAppend();
    const sequence = this.nextNavigation(),
      before = this.snapshot(),
      query = copy(before.query);
    // Route and presentation enter together before even the passive membership read.
    // Candidate preflight still belongs to the existing opener and retains the old viewer.
    this.querySequence++;
    // Fence page publications without invalidating a selected inspector read
    // that still belongs to the retained Library if preflight fails.
    this.patch({ route: "viewer", openingId: id, waitingForIndex: false, loading: false, loadingMore: false, error: null, focusRequest: null, revealRequest: null });
    this.options.viewerVisibility?.(true);
    let created: LibrarySnapshotReference | undefined;
    let opening = false;
    let installed = false;
    try {
      // Only the two passive reads can be retried. A publication can invalidate
      // the frozen order between them, so repeat the membership check as well.
      const deadline = Date.now() + 15_000;
      for (let attempt = 0; ; attempt++) {
        try {
          const match = await this.client.reveal(query, id);
          if (this.closed || sequence !== this.navigationSequence || !match) return false;
          if (match.state === "found") {
            created = await this.client.createSnapshot(query, id);
            if (!created) return false;
          } else if (this.snapshot().selectedId !== id)
            throw new Error("Replay is no longer in these results; refresh before opening it.");
          break;
        } catch (error) {
          if (this.closed || sequence !== this.navigationSequence) return false;
          const code = libraryQueryErrorCode(error);
          const remaining = deadline - Date.now();
          if ((code !== "library-query-updating" && code !== "library-query-invalidated") ||
            !this.options.waitForIndex || attempt >= 32 || remaining <= 0 || !canResume()) throw error;
          const wait = this.indexWait = new AbortController();
          this.patch({ waitingForIndex: true });
          await this.options.waitForIndex(wait.signal, Math.min(remaining, 50 * 2 ** attempt, 500));
          if (this.closed || sequence !== this.navigationSequence || wait.signal.aborted) return false;
          this.indexWait = undefined;
          if (!canResume()) throw new Error("The selected replay or its source changed. Select the replay again.");
        }
      }
      if (this.closed || sequence !== this.navigationSequence) return false;
      if (this.snapshot().waitingForIndex) {
        if (!canResume()) throw new Error("The selected replay or its source changed. Select the replay again.");
        this.patch({ waitingForIndex: false });
      }
      opening = true;
      await this.options.openReplay(id, options);
      if (this.closed || sequence !== this.navigationSequence) return false;
      const prior = this.snapshot().navigation;
      // The index only knows the filters. The list the player came from is the saved filter.
      const savedName = before.savedFilter && this.options.savedFilterName?.(before.savedFilter.id);
      if (created && savedName) created = { ...created, scopeLabel: savedName };
      this.querySequence++;
      this.client.invalidate();
      this.visited = true;
      installed = true;
      this.returnWindow = created ? selectedReturnWindow(before, id) : undefined;
      this.patch({ route: "viewer", openingId: null, navigation: created ?? null, nowPlayingId: id, loading: false, loadingMore: false, error: null, focusRequest: null });
      if (prior && prior.snapshotId !== created?.snapshotId)
        void this.client.releaseSnapshot(prior.snapshotId).catch(() => undefined);
      return true;
    } catch (error) {
      if (this.closed || sequence !== this.navigationSequence) return false;
      if (!opening) this.failed(error);
      throw error;
    } finally {
      if (!installed && created) void this.client.releaseSnapshot(created.snapshotId).catch(() => undefined);
      if (!installed && !this.closed && sequence === this.navigationSequence) {
        this.patch({ route: before.route, openingId: null, waitingForIndex: false, focusRequest: before.focusRequest });
        this.options.viewerVisibility?.(before.route === "viewer");
      }
    }
  }
  async step(direction: -1 | 1, onAttempt?: (replayId: string) => void): Promise<boolean> {
    if (direction !== -1 && direction !== 1) throw new Error("Invalid library navigation step");
    const navigation = this.snapshot().navigation;
    if (this.closed || !navigation) return false;
    // A replay that could not be opened is stepped over. At the end of the list it is tried again.
    const { passed, ...reference } = navigation;
    const beyond = passed && Math.sign(passed.position - navigation.position) === direction ? passed.position : undefined;
    let position = (beyond ?? navigation.position) + direction;
    if (position < 0 || position >= navigation.total) {
      if (beyond === undefined) return false;
      position = beyond;
    }
    this.cancelAppend();
    const sequence = this.nextNavigation();
    this.patch({ openingId: null, waitingForIndex: false });
    let attempted: string | undefined;
    try {
      const response = await this.client.neighbors(navigation.snapshotId, { position, before: 0, after: 0 });
      if (this.closed || sequence !== this.navigationSequence || !response) return false;
      const target = response.items.find((item) => item.position === position);
      if (!target) throw new Error("Navigation snapshot no longer contains that position");
      attempted = target.id;
      onAttempt?.(target.id);
      await this.options.openReplay(target.id, {});
      if (this.closed || sequence !== this.navigationSequence) return false;
      this.returnWindow = undefined;
      this.patch({ navigation: { ...reference, position }, nowPlayingId: target.id, error: null });
      return true;
    } catch (error) {
      if (this.closed || sequence !== this.navigationSequence) return false;
      if (attempted !== undefined) this.patch({ navigation: { ...reference, passed: { id: attempted, position } } });
      throw error;
    }
  }
  async returnToLibrary(): Promise<void> {
    if (this.closed) return;
    this.cancelAppend();
    this.nextNavigation();
    const wasOpening = this.snapshot().openingId !== null;
    const firstVisit = !this.visited;
    this.visited = true;
    const id = this.snapshot().nowPlayingId;
    const savedWindow = this.returnWindow;
    this.returnWindow = undefined;
    this.patch({ route: "library", openingId: null, waitingForIndex: false, error: null });
    this.options.viewerVisibility?.(false);
    if (firstVisit) {
      await this.refresh();
      return;
    }
    if (!id || wasOpening) {
      // An externally loaded viewer does not select a Library replay. Keep the
      // bounded result window that owns the saved scroll instead of shrinking it.
      await this.refreshPreservingWindow();
      return;
    }
    if (savedWindow?.id === id && savedWindow.query === this.snapshot().query && this.snapshot().selectedId === id) {
      const intent = this.pageIntent();
      await this.refreshPreservingWindow();
      const current = this.snapshot();
      if (this.closed || this.pageIntent() !== intent || current.selectedId !== id || current.error || current.updating) return;
      // Reopening the same inspector should keep the cards above it in view.
      // A moved or missing score still uses the indexed reveal below.
      if (current.pageStart === savedWindow.pageStart && current.page?.items[savedWindow.index]?.id === id) return;
    }
    const found = await this.reveal(id);
    if (this.closed || found === undefined) return;
    if (found) await this.select(id);
    else if (!this.snapshot().updating && !this.snapshot().error) {
      this.deselect("The replay is no longer in the results.");
      await this.refresh();
    }
  }
  showViewer(): void {
    if (this.closed) return;
    this.cancelAppend();
    this.nextNavigation();
    this.querySequence++;
    this.client.invalidate();
    const state = this.snapshot();
    if (state.route === "library") this.returnWindow = selectedReturnWindow(state, state.nowPlayingId);
    this.patch({ route: "viewer", openingId: null, waitingForIndex: false, loading: false, loadingMore: false, error: null, focusRequest: null, revealRequest: null });
    this.options.viewerVisibility?.(true);
  }
  /** Called when F2/drop/current-viewer loading changes the replay outside this snapshot. */
  setNowPlaying(id: string | null): void {
    this.cancelAppend();
    this.returnWindow = undefined;
    const prior = this.snapshot().navigation;
    this.nextNavigation();
    this.patch({ nowPlayingId: id, navigation: null, openingId: null, waitingForIndex: false });
    if (prior) void this.client.releaseSnapshot(prior.snapshotId).catch(() => undefined);
  }
  dispose(): void {
    if (this.closed) return;
    this.cancelAppend();
    const navigation = this.snapshot().navigation;
    this.closed = true;
    this.querySequence++;
    this.selectionSequence++;
    this.nextNavigation();
    if (navigation) void this.client.releaseSnapshot(navigation.snapshotId).catch(() => undefined);
    this.state$.complete();
  }
}
