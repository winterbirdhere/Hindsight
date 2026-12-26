import type { LibraryOrder, LibrarySavedFilter } from "../../../../../shared/library-saved-filters";
import type { LibraryRememberSelection, LibraryRulesBadge } from "../../services/library/library-preferences";
import type {
  LibraryCollectionCount,
  LibraryFacetPage,
  LibraryFilter,
  LibraryFilterField,
  LibraryMembershipPage,
  LibraryQuery,
  LibraryQueryBandPage,
  LibraryQueryDetail,
  LibraryQueryItem,
  LibraryQueryPage,
  LibraryQueryPreview,
} from "../../../../../shared/library-query";
import type {
  LibraryImportSummary,
  LibraryRequest,
  LibraryStatus,
  ReplayReview,
} from "../../../../../shared/replay-library";
import type { LibraryAnalysisSettings } from "../../../../../shared/replay-library-metrics";
import type { LibraryErrorStrip } from "../../../../../shared/library-error-strip";
import type { LibraryDeletionPending, LibraryDeletionResult } from "../../../../../shared/library-deletion";

export type LibraryDeletionUiAction =
  | { type: "preview"; replayId: string }
  | { type: "inspect"; intentId: string }
  | { type: "confirm" | "refresh" | "review-remaining" | "check" | "cleanup" | "close" | "reopen" | "load-more" | "reload-pending" };
export interface LibraryDeletionOperation {
  open: boolean;
  replayId?: string;
  intentId?: string;
  title?: string;
  description?: string;
  identity?: { state: "loading" | "unavailable"; error?: string };
  result?: LibraryDeletionResult;
  phase?: "preview" | "continue-preview" | "commit" | "cancel" | "status" | "recover" | "cleanup";
  uncertain?: boolean;
  error?: string;
}
export type LibraryDeletionAttention = Pick<LibraryDeletionPending, "intentId" | "replayId" | "committedTargets" | "totalTargets"> & {
  state: LibraryDeletionPending["state"] | "unknown";
  createdAt?: number;
};
export interface LibraryDeletionPendingView {
  items: LibraryDeletionAttention[];
  next?: string;
  loading: boolean;
  error?: string;
}

/** All persisted data and commands belong to the service. This view never admits analysis or copies a file. */
export interface LibraryViewResources {
  artUrl?: string;
  /** A partial strip update arrived before the requested artwork completed. */
  artworkPending?: boolean;
  strip?: LibraryErrorStrip;
  artworkError?: string;
  stripError?: string;
}
export interface LibraryViewSources {
  quickRefreshPending?: boolean;
  quickRefreshMessage?: string;
  status: LibraryStatus | null;
  analysis: LibraryAnalysisSettings;
  analysisLoading?: boolean;
  analysed?: number;
  storedBytes?: number;
  lastFullCheck?: number;
  error?: string;
  replayImport?: { running: boolean; result?: LibraryImportSummary; error?: string };
}
export interface LibraryReplayOpenError {
  replayId: string;
  message: string;
  reason?: "exact-map-unavailable";
}
export interface LibraryPlayOrder {
  sort: "pp" | "acc" | "miss" | "date";
  direction: "asc" | "desc";
}

/** `items` is the player's list in the order it was saved. A count is absent until it is known. */
export interface LibrarySavedFiltersView {
  loaded: boolean;
  items: LibrarySavedFilter[];
  counts: Readonly<Record<string, number>>;
}
export type LibrarySavedFilterAction =
  | { type: "open" | "update" | "delete"; id: string }
  | { type: "save"; name: string }
  | { type: "rename"; id: string; name: string };

export interface ReplayLibraryViewProps {
  query: LibraryQuery;
  page: LibraryQueryPage;
  selected: LibraryQueryDetail | null;
  collections: LibraryCollectionCount[];
  collectionsRevision?: string;
  bands?: LibraryQueryBandPage["items"];
  view: "grid" | "list";
  sidebarShown: boolean;
  scrollTop?: number;
  scrollLeft?: number;
  focusRequest?: ({ kind: "item"; id: string } | { kind: "first-result" | "search" }) & { sequence: number };
  pageStart?: number;
  revealRequest?: { id: string; position: number; sequence: number };
  loading?: boolean;
  /** The first query page is still pending; retained-page refreshes are separate. */
  initialLoading?: boolean;
  /** No page has arrived for this query. A retained empty result is a real page. */
  pendingPage?: boolean;
  loadingMore?: boolean;
  loadingDirection?: "before" | "after" | null;
  paginationError?: { direction: "before" | "after"; message: string } | null;
  /** No successful page exists after a terminal read/connection failure. */
  resultsUnavailable?: boolean;
  updating?: boolean;
  /** The results themselves could not be read. */
  error?: string;
  /** Something beside the results failed: an edit, an action or a side read. The results stay usable. */
  problem?: { title: string; detail: string };
  onDismissProblem?(): void;
  openError?: LibraryReplayOpenError;
  announcement?: string;
  pendingSelection?: string;
  scopeCounts?: Partial<Record<"all" | "recent" | "favourites", number>>;
  scopeCountsRevision?: string;
  filterCountsUnavailable?: boolean;
  sourceCounts?: Partial<Record<"stable" | "replays" | "lazer" | "imported", number>>;
  resources?: Readonly<Record<string, LibraryViewResources | undefined>>;
  sameMap?: { items: LibraryQueryItem[]; total: number; next?: string; first?: LibraryQueryItem[]; skipped?: number };
  sameMapError?: string;
  sameMapOrder?: LibraryPlayOrder;
  onSortPlays?(id: string, order: LibraryPlayOrder): void;
  onCompareReference?(primary: string, kind: "autoplay" | "file"): void;
  memberships?: {
    replayId: string;
    error?: string;
    ids: string[];
    items?: LibraryMembershipPage["items"];
    complete: boolean;
    loading?: boolean;
    next?: string;
  };
  collectionsNext?: string;
  bandsNext?: string;
  nowPlaying?: { id: string; title: string; position?: string; artUrl?: string };
  sources: LibraryViewSources;
  myNames?: { names: string[]; loading?: boolean; error?: string };
  rememberSelection?: LibraryRememberSelection;
  rulesBadge?: LibraryRulesBadge;
  onRulesBadgeChange?(value: LibraryRulesBadge): void;
  onRememberSelectionChange?(field: keyof LibraryRememberSelection, enabled: boolean): void;
  onSaveMyNames?(names: string[]): Promise<string[]>;
  failureReturnQuery?: LibraryQuery;
  onRestoreSearch?(query: LibraryQuery, failureReturnQuery?: LibraryQuery): Promise<boolean>;
  savedFilters?: LibrarySavedFiltersView;
  /** The saved filter this view is showing, with or without later edits. */
  openSavedFilter?: string;
  /** While a saved filter is open: the sort of the other views, which one saved without a sort opens in. */
  sharedOrder?: LibraryOrder;
  onSavedFilterAction?(action: LibrarySavedFilterAction): Promise<void>;
  onQueryChange(query: LibraryQuery, action?: "review-failures" | "leave-saved"): void;
  onSelect(id: string | null): void;
  onOpen(id: string, options?: { fullMap?: boolean }): void;
  onCompare?(primary: string, secondary: string): void;
  onOpenReplayFile?(): void | Promise<void>;
  onReturnToViewer(): void;
  /** The welcome's first-scan problem action: arrive with Sources open. Read once on mount. */
  initialSourcesOpen?: boolean;
  onRevealFile(id: string): void;
  onViewChange(view: "grid" | "list"): void;
  onSidebarChange(shown: boolean): void;
  onScrollTopChange?(top: number): void;
  onScrollLeftChange?(left: number): void;
  onLoadMore?(): void;
  onLoadPrevious?(): void;
  onVisibleReplays?(ids: string[]): void;
  onLoadMoreCollections?(): void;
  onLoadMoreMemberships?(): void;
  onMembershipTarget?(id: string | null): void;
  onLoadMoreBands?(): void;
  onJumpBand?(key: string): void;
  onPreview(query: LibraryQuery, draft?: LibraryFilter): Promise<LibraryQueryPreview | undefined>;
  onFacets(field: LibraryFilterField, search?: string, cursor?: string): Promise<LibraryFacetPage | undefined>;
  onReadFilterDatePage?(query: LibraryQuery): Promise<LibraryQueryPage | undefined>;
  onRefreshFilterPage?(): Promise<void>;
  onReview(id: string, review: ReplayReview): void;
  onRetryAnalysis?(id: string): void;
  deletion?: LibraryDeletionOperation;
  deletionPending?: LibraryDeletionPendingView;
  onDeletionAction?(action: LibraryDeletionUiAction): void;
  onFavourite(id: string, favourite: boolean): void;
  onMembership(id: string, collectionId: string, member: boolean): void;
  onCollectionCreate(name: string, parentId: string | null, replayId?: string): void | Promise<void>;
  onCollectionRename(id: string, name: string): void | Promise<void>;
  onCollectionDelete(id: string): void;
  onSourceAction(action: LibraryRequest): void | Promise<LibraryImportSummary | undefined>;
  onImportSeen?(): void;
  onQuickRefresh?(): Promise<void>;
  onLocateStable(): void;
  onAnalysisSettings(settings: LibraryAnalysisSettings): void;
  onShowAllPlays?(id: string): void;
  onLoadMorePlays?(id: string, fromStart?: boolean): void;
}

export const SOURCE_LABELS = {
  stable: "osu! stable · local scores",
  replays: "osu! stable · Replays folder",
  lazer: "osu!lazer",
  imported: "Imported in Hindsight",
} as const;
export const REVIEW_LABELS = {
  "not-reviewed": "Not reviewed",
  reviewed: "Reviewed",
  "needs-another-look": "Needs another look",
} as const;
export const ANALYSIS_LABELS = {
  none: "Not analysed",
  queued: "Queued",
  analysing: "Analysing",
  paused: "Paused",
  analysed: "Analysed",
  failed: "Analysis failed",
} as const;
