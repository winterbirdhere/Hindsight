import type { LibraryStatus } from "../../../../../shared/replay-library";
import { librarySourceNotFound, librarySourceProblems, librarySourceStage } from "../replay-library/LibrarySources";
import { SOURCE_LABELS } from "../replay-library/library-view-types";

type Source = LibraryStatus["sources"][number];
export type LibraryWelcomeMode = "none" | "pending" | "names" | "first-load";
export interface WelcomeProgressLine { sourceLabel: string; phaseLabel: string; completed?: number; total?: number }

const PHASE_LABELS = {
  "reading-map-metadata": "Reading map records",
  "checking-replays": "Checking replays",
  committing: "Saving to your Library",
} as const;

const firstScan = (source: Source) => source.enabled && source.hasIndexHistory === false && !librarySourceNotFound(source);
const running = (source: Source) => ["queued", "scanning", "waiting-for-viewer"].includes(source.state);

/** A source with no index history is still on its first pass. Later rescans never hold the Library. */
export function firstScanRunning(status?: LibraryStatus | null): boolean {
  return !!status?.sources.some(source => firstScan(source) && running(source));
}

/** Any enabled source with index history: the Library was indexed before, so a new source's first scan never holds it. */
export function libraryIndexedBefore(status: LibraryStatus): boolean {
  return status.sources.some(source => source.enabled && source.hasIndexHistory !== false);
}

/**
 * The names form shows only once names have loaded, empty and without error, and the player hasn't confirmed Skip.
 * It wins over the first-load state so a scan finishing mid-typing never takes the form away.
 */
export function libraryWelcomeMode(input: {
  myNames?: { names: string[]; loading?: boolean; error?: string };
  welcomeSkipped: boolean;
  status?: LibraryStatus | null;
  openedEarly: boolean;
  /** Latched from the session's first status: the Library already had index history. */
  indexedBefore?: boolean;
  /** Names were saved at some point this session: removing them all waits for the next session instead of taking over. */
  namesSeen?: boolean;
}): LibraryWelcomeMode {
  if (!input.welcomeSkipped && !input.namesSeen) {
    if (!input.myNames || input.myNames.loading) return "pending";
    if (!input.myNames.error && input.myNames.names.length === 0) return "names";
  }
  return !input.openedEarly && !input.indexedBefore && firstScanRunning(input.status) ? "first-load" : "none";
}

export function firstScanProgress(status?: LibraryStatus | null): WelcomeProgressLine[] {
  return (status?.sources ?? []).filter(source => firstScan(source) && running(source)).map(source => {
    const progress = source.state === "scanning" ? source.progress : undefined;
    return {
      sourceLabel: SOURCE_LABELS[source.kind],
      phaseLabel: progress ? PHASE_LABELS[progress.phase] : librarySourceStage(source),
      ...(progress ? { completed: progress.completed } : {}),
      ...(progress?.total !== undefined ? { total: progress.total } : {}),
    };
  });
}

export function firstScanProblems(status?: LibraryStatus | null): { sourceId: string; title: string; detail: string; raw?: string }[] {
  return (status?.sources ?? []).filter(source => firstScan(source) && source.state === "error")
    .flatMap(source => librarySourceProblems(source).map(problem => ({ sourceId: source.sourceId, ...problem })));
}
