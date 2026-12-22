import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LibraryImportSummary, LibrarySourceKind, LibraryStatus } from "../../../../../shared/replay-library";
import type { LibraryViewSources, ReplayLibraryViewProps } from "./library-view-types";
import { SOURCE_LABELS } from "./library-view-types";
import { LibraryButton, LibraryDialog, LibraryIcon } from "./library-view-controls";
import { Segmented, SwitchRow } from "../settings/controls";

export function librarySourceNotFound(source: LibraryStatus["sources"][number]) {
  return (
    source.state === "error" &&
    source.kind === "lazer" &&
    source.configuration === "automatic" &&
    source.hasIndexHistory === false &&
    source.failureReason === "source-missing"
  );
}
export function librarySourceProblems(source: LibraryStatus["sources"][number]) {
  if (
    !source.enabled ||
    librarySourceNotFound(source) ||
    ["scanning", "queued", "waiting-for-viewer"].includes(source.state)
  )
    return [];
  const problems: { title: string; detail: string; raw?: string }[] = [];
  if (source.state === "error")
    problems.push(
      source.failureReason === "source-busy"
        ? {
            title: "Source database is busy",
            detail:
              "Hindsight couldn't read the source database while it was locked. Try scanning again. Already indexed replays stay listed.",
            raw: source.error,
          }
        : source.failureReason === "source-missing"
        ? {
            title: "Source data not found",
            detail: `Hindsight couldn't find the source data for ${
              SOURCE_LABELS[source.kind]
            }. Check its location. Already indexed replays stay listed.`,
            raw: source.error,
          }
        : {
            title: "Couldn't read this source",
            detail: `Hindsight couldn't finish reading ${
              SOURCE_LABELS[source.kind]
            }. Replays already indexed from it stay listed.`,
            raw: source.error,
          },
    );
  if (source.mapError) {
    const version = /Unsupported database version (\d+)/i.exec(source.mapError)?.[1];
    problems.push(version ? {
      title: `Unsupported beatmap database version ${version}`,
      detail: "Use a Hindsight build that supports this osu!.db version. Scanning the same database again won’t fix this.",
      raw: source.mapError,
    } : {
      title: "Beatmaps couldn't be matched",
      detail: "Some replay beatmaps couldn't be matched. Scan this source again to retry.",
      raw: source.mapError,
    });
  }
  if (source.update.watchError)
    problems.push({
      title: "New replays won't appear automatically",
      detail: "Hindsight can't watch this source for changes. Use Scan now to pick up new replays.",
      raw: source.update.watchError,
    });
  return problems;
}
export function librarySourceStage(source: LibraryStatus["sources"][number]): string {
  if (source.state === "idle") return "Ready to check";
  if (source.state === "queued") return "Check queued";
  if (source.state === "waiting-for-viewer") return "Waiting for viewer";
  if (source.state === "stopped") return "Scan stopped";
  if (source.state === "error") return librarySourceNotFound(source) ? "Not found" : "Source unavailable";
  if (source.state === "complete") return "Check complete";
  if (source.progress?.phase === "reading-map-metadata") return "Reading beatmap data";
  if (source.progress?.phase === "committing") return "Saving source index";
  if (source.progress?.phase === "checking-replays")
    return source.progress.unit === "source-records" ? "Checking source records" : "Checking replay records";
  return "Checking sources";
}
export function librarySourceProgressText(source: LibraryStatus["sources"][number]): string {
  const stage = librarySourceStage(source),
    progress = source.progress;
  if (source.state !== "scanning") return stage;
  if (!progress)
    return `${stage} · ${source.observations.toLocaleString()} record${source.observations === 1 ? "" : "s"} read`;
  const count = progress.completed.toLocaleString(),
    amount = progress.total === undefined ? count : `${count} of ${progress.total.toLocaleString()}`,
    plural = (progress.total ?? progress.completed) !== 1;
  const units =
    progress.unit === "map-records"
      ? `map record${plural ? "s" : ""}`
      : progress.unit === "source-records"
      ? `source record${plural ? "s" : ""}`
      : `record${plural ? "s" : ""}`;
  return `${stage} · ${amount} ${units} ${progress.unit === "map-records" ? "read" : "checked"}`;
}
/** Source discovery and query readiness are distinct from optional numerical analysis. */
export function libraryIndexStatus(status: LibraryStatus | null): string {
  if (!status) return "Checking sources…";
  if (status.rebuild.state === "error") return "Rebuild didn't finish";
  const sources = status.sources.filter(
    (source) =>
      source.enabled &&
      !librarySourceNotFound(source) &&
      (source.kind !== "imported" || source.hasIndexHistory || source.state !== "idle"),
  );
  if (sources.some(source => librarySourceProblems(source).length > 0)) return "Source needs attention";
  if (status.indexMaintenance?.state === "error") return "Library needs attention";
  if (["scanning", "queued", "waiting-for-viewer"].includes(status.rebuild.state))
    return status.rebuild.state === "waiting-for-viewer" ? "Rebuild waiting for viewer" : "Rebuilding index";
  const scanning = sources.find(source => source.state === "scanning");
  if (scanning) return librarySourceStage(scanning);
  if (sources.some(source => source.state === "queued")) return "Library check queued";
  if (
    sources.some(source => source.state === "waiting-for-viewer") ||
    status.indexMaintenance?.state === "waiting-for-viewer"
  )
    return "Waiting for viewer";
  if (sources.some(source => source.state === "stopped") || status.rebuild.state === "stopped") return "Scan stopped";
  if (status.updateMode === "auto" && sources.some(source => source.update.stopped)) return "Automatic checks paused";
  if (status.indexMaintenance && (!status.indexMaintenance.ready || status.indexMaintenance.pending > 0))
    return "Preparing library results";
  if (sources.length && sources.every(source => source.state === "complete")) return "Source check complete";
  return "Library ready";
}

/** Work counts have no fixed denominator and never imply that missing values are queued. */
export function libraryAnalysisStatus(sources: LibraryViewSources) {
  const activity = sources.status?.analysis;
  // A scan can create provisional scores and immediately merge them into known
  // replays. Their short-lived worker reservations aren't a stop of the scan.
  const updating = sources.status?.rebuild.state === "scanning" ||
    sources.status?.sources.some(source => source.enabled && source.state === "scanning");
  const counts = activity
    ? [
        { value: activity.running, label: "running" },
        { value: activity.held, label: "held" },
        { value: activity.retiring, label: updating ? "finishing" : "stopping" },
        { value: activity.queued, label: "queued" },
        { value: activity.awaitingInputs, label: "awaiting input preparation" },
        { value: activity.deferred, label: "deferred" },
      ].filter(count => count.value > 0)
    : [];
  const result = (title: string, detail = "", warning = false, failureOnly = false) =>
    ({ title, detail, counts, warning, failureOnly, updating });
  if (!activity && sources.analysisLoading) return result("Reading analysis status…");
  if (activity?.error) return result("Analysis needs attention", "Check the error details before retrying.", true);
  const mode = activity?.mode ?? sources.analysis.mode;
  if (mode === "off")
    return result("Deep analysis Off", activity && (activity.running > 0 || activity.queued > 0 || activity.awaitingInputs > 0)
      ? "Other metric calculations can still run. Existing calculated values stay available."
      : "Existing calculated values stay available.");
  if (activity?.userPaused ?? sources.analysis.userPaused)
    return result("Deep analysis paused", "Choose Resume analysis in Sources to continue.");
  if (!activity)
    return result("Analysis status unavailable", "Current calculation activity could not be read.", true);
  if (activity.viewerHold) return result("Analysis waiting for viewer");
  if (activity.batteryHold) return result("Analysis waiting for external power");
  if (activity.resumePending) return result("Analysis resuming");
  if (updating) return result("Updating library");
  if (activity.running > 0) return result("Calculating metrics");
  if (activity.retiring > 0) return result("Stopping calculations");
  if (activity.held > 0) return result("Calculations waiting");
  if (activity.queued > 0) return result("Calculations queued");
  if (activity.awaitingInputs > 0) return result("Calculations awaiting preparation");
  if (activity.failed > 0) return result("Some calculations failed", "", true, true);
  if (activity.deferred > 0) return result("Calculations deferred", "Waiting for an enabled source or analysis mode.");
  if (mode === "demand") return result("Analysis on demand", "Select or open a replay to request its analysis.");
  return result("No calculations queued", "Missing metrics may be unavailable or not scheduled.");
}

export function LibraryAnalysisStatus({ sources, announce = true, children, onShowFailures }: {
  sources: LibraryViewSources; announce?: boolean; children?: ReactNode; onShowFailures?(): void;
}) {
  const summary = libraryAnalysisStatus(sources);
  const failed = sources.status?.analysis?.failed ?? 0;
  const reasons = sources.status?.analysis?.failureSummary;
  const { counts } = summary;
  const showWork = failed > 0 || counts.length > 0 || summary.updating;
  return (
    <>
      <section className="lib-analysis-status" aria-label="Analysis activity">
        {failed > 0 && (
          <div className="lib-analysis-failures">
            <strong className="lib-row lib-warning">
              <LibraryIcon name="warning" />
              {failed.toLocaleString()} {failed === 1 ? "calculation" : "calculations"} failed
            </strong>
            {reasons ? <>
              <div className="lib-failure-total">{reasons.replays.toLocaleString()} affected {reasons.replays === 1 ? "replay" : "replays"}</div>
              <ul>
                {reasons.missingMap > 0 && <li>{reasons.missingMap.toLocaleString()} {reasons.missingMap === 1 ? "needs" : "need"} the exact beatmap</li>}
                {reasons.noFrames > 0 && <li>{reasons.noFrames.toLocaleString()} {reasons.noFrames === 1 ? "has" : "have"} no replay frames</li>}
                {reasons.other > 0 && <li>{reasons.other.toLocaleString()} with other or multiple issues</li>}
              </ul>
              {reasons.missingMap > 0 && <p className="lib-note">A missing beatmap can block both PP and replay analysis.</p>}
            </> : <p className="lib-note">A single replay can be missing several stats.</p>}
            {onShowFailures && <LibraryButton className="lib-failure-link" onClick={onShowFailures}
              title="View failed analyses across all replays. Select a replay for recovery steps.">
              Show affected replays
            </LibraryButton>}
          </div>
        )}
        {!summary.failureOnly && <strong className={summary.warning ? "lib-warning" : undefined}>{summary.title}</strong>}
        {(children || showWork || summary.detail) && (
          <details className="lib-disclosure lib-calculation-details">
            <summary><LibraryIcon name="chevron" />Calculation details</summary>
            {summary.detail && <p className="lib-note">{summary.detail}</p>}
            {counts.length > 0 && (
              <div className="lib-analysis-counts">
                {counts.map(count => <span key={count.label}>{count.value.toLocaleString()} {count.label}</span>)}
              </div>
            )}
            {children}
            {showWork && (
              <p className="lib-note">One replay can need several calculations. Unavailable values stay blank.</p>
            )}
          </details>
        )}
      </section>
      {announce && <span role="status" aria-label="Analysis activity" className="lib-sr">{summary.title}</span>}
    </>
  );
}
export function LibraryProblem({
  title,
  children,
  raw,
  danger = false,
}: {
  title: string;
  children: ReactNode;
  raw?: string;
  danger?: boolean;
}) {
  return (
    <div className={`lib-problem${danger ? " lib-problem-danger" : ""}`} role="alert">
      <strong>{title}</strong>
      {children}
      {raw && (
        <details>
          <summary>Details</summary>
          <pre>{raw}</pre>
        </details>
      )}
    </div>
  );
}

export function LibrarySources({
  sources,
  onSourceAction,
  onAnalysisSettings,
  onLocateStable,
  onShowFailures,
  onClose,
}: Pick<ReplayLibraryViewProps, "sources" | "onSourceAction" | "onAnalysisSettings" | "onLocateStable"> & {
  onShowFailures?(): void;
  onClose(): void;
}) {
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [importResult, setImportResult] = useState<LibraryImportSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const importReplays = async () => {
    setImportResult(null);
    setImportError("");
    setImporting(true);
    try {
      const result = await onSourceAction({ method: "import-replays" });
      if (mounted.current && result) setImportResult(result);
    } catch (error) {
      if (mounted.current) setImportError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setImporting(false);
    }
  };
  const indexSection = useRef<HTMLElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirmRebuild) indexSection.current?.querySelector<HTMLElement>("[data-rebuild-cancel]")?.focus();
    else if (wasConfirming.current) indexSection.current?.querySelector<HTMLElement>("[data-rebuild-trigger]")?.focus();
    wasConfirming.current = confirmRebuild;
  }, [confirmRebuild]);
  const status = sources.status;
  const rebuilding = !!status && ["scanning", "queued", "waiting-for-viewer"].includes(status.rebuild.state);
  const scanning = status?.sources.some(
    (s) => s.state === "scanning" || s.state === "queued" || s.state === "waiting-for-viewer",
  );
  const statusText = libraryIndexStatus(status);
  const automaticPaused = status?.updateMode === "auto" &&
    status.sources.some(source => source.enabled && source.kind !== "imported" && source.update.stopped);
  const locateSource = status?.sources.some(source => source.enabled && source.state === "error" &&
    !librarySourceNotFound(source) && source.failureReason === "source-missing");
  return (
    <LibraryDialog title="Sources" onClose={onClose}>
      <section className="lib-section lib-source-overview">
        <strong>{statusText}</strong>
        <span className="lib-note">
          {status
            ? `${status.replayCount.toLocaleString()} ${status.replayCount === 1 ? "replay" : "replays"} in your library`
            : "Waiting for source information…"}
        </span>
        <LibraryAnalysisStatus sources={sources} onShowFailures={onShowFailures} />
        {status?.analysis?.error && (
          <LibraryProblem title="Analysis couldn't continue" raw={status.analysis.error}>
            <p>The last reported calculation activity is shown above. Existing results stay available.</p>
          </LibraryProblem>
        )}
        {status?.indexMaintenance?.state === "error" && (
          <LibraryProblem title="Library preparation didn't finish" raw={status.indexMaintenance.error}>
            <p>Source checks and library preparation have separate outcomes. Details show the preparation error.</p>
          </LibraryProblem>
        )}
        <div className="lib-row lib-source-actions">
          <LibraryButton
            className="lib-raised"
            disabled={!status || (!rebuilding && !status.sources.some((s) => s.enabled && s.kind !== "imported"))}
            onClick={() => {
              if (rebuilding) {
                onSourceAction({ method: "rebuild-stop" });
                return;
              }
              status?.sources
                .filter((s) => s.enabled && s.kind !== "imported")
                .forEach((s) => onSourceAction({ method: scanning ? "stop" : "scan", sourceId: s.sourceId }));
            }}
          >
            {rebuilding ? "Stop rebuild" : scanning ? "Stop scan" : "Scan now"}
          </LibraryButton>
          <LibraryButton
            disabled={sources.analysisLoading}
            onClick={() => onAnalysisSettings({ ...sources.analysis, userPaused: !sources.analysis.userPaused })}
          >
            {sources.analysisLoading
              ? "Reading analysis settings…"
              : sources.analysis.userPaused
              ? "Resume analysis"
              : "Pause analysis"}
          </LibraryButton>
        </div>
        {sources.error && (
          <LibraryProblem title="The library action didn't finish." raw={sources.error}>
            <p>Check Details for the reported error. You can retry the source connection to read its current status.</p>
            <LibraryButton className="lib-raised" onClick={() => onSourceAction({ method: "retry" })}>
              Retry source connection
            </LibraryButton>
          </LibraryProblem>
        )}
      </section>
      <section className="lib-section lib-source-settings">
        <h2>Replay sources</h2>
        {(Object.keys(SOURCE_LABELS) as LibrarySourceKind[]).map((kind) => {
          const matching = status?.sources.filter((s) => s.kind === kind) ?? [];
          return (
            <div key={kind} className="lib-source-entry">
              {matching.length > 0 && kind !== "imported" ? (
                <SwitchRow
                  focusOnPointer
                  label={SOURCE_LABELS[kind]}
                  checked={matching.some((s) => s.enabled)}
                  onChange={(enabled) =>
                    matching.forEach((s) => onSourceAction({ method: "source-enabled", sourceId: s.sourceId, enabled }))
                  }
                />
              ) : (
                <div className="lib-row">
                  <span className="lib-spacer">{SOURCE_LABELS[kind]}</span>
                  {kind === "imported" ? (
                    <LibraryButton className="lib-raised" disabled={importing} onClick={() => void importReplays()}>
                      {importing ? "Importing replays…" : "Import replays…"}
                    </LibraryButton>
                  ) : <span className="lib-note">{status ? "Not configured" : "Checking…"}</span>}
                </div>
              )}
              {matching.map((source) => (
                <div key={source.sourceId}>
                  {source.enabled && source.state !== "complete" && (source.state !== "error" || librarySourceNotFound(source)) &&
                    <p className="lib-note">{librarySourceProgressText(source)}</p>}
                  {source.enabled && automaticPaused && source.update.stopped && source.kind !== "imported" &&
                    <p className="lib-note">Automatic checks are paused for this source.</p>}
                  {source.enabled && source.quickState === "error" && source.quickError && source.quickError !== source.error && (
                    <details className="lib-note">
                      <summary>Last Quick refresh error</summary>
                      <pre>{source.quickError}</pre>
                    </details>
                  )}
                  {librarySourceProblems(source).map((problem) => (
                    <LibraryProblem key={problem.title} title={problem.title} raw={problem.raw}>
                      <p>{problem.detail}</p>
                      <LibraryButton
                        className="lib-raised"
                        onClick={() => onSourceAction({ method: "scan", sourceId: source.sourceId })}
                      >
                        Scan now
                      </LibraryButton>
                    </LibraryProblem>
                  ))}
                </div>
              ))}
              {kind === "imported" && (
                <>
                  <p className="lib-note">Copies .osr files and keeps your originals.</p>
                  <div className={importResult ? "lib-problem" : undefined}>
                    <p role="status" aria-label="Replay import" className={importResult ? undefined : "lib-sr"}>
                      {importResult && (
                        <>
                          Imported {importResult.added.toLocaleString()} {importResult.added === 1 ? "replay" : "replays"}.{" "}
                          {importResult.alreadyImported.toLocaleString()} {importResult.alreadyImported === 1 ? "was" : "were"} already in your library.{" "}
                          {importResult.failed.toLocaleString()} couldn't be imported.
                        </>
                      )}
                    </p>
                    {importResult && (
                      <>
                        {importResult.failures.map((failure, index) => (
                          <div key={index}>
                            <span>{failure.path.split(/[\\/]/).pop()} · Couldn't import this file.</span>
                            <details>
                              <summary>Details</summary>
                              <pre>{failure.error}</pre>
                            </details>
                          </div>
                        ))}
                        {importResult.truncatedFailures && <p>Further file failures aren't listed.</p>}
                      </>
                    )}
                  </div>
                  {importError && (
                    <LibraryProblem title="The import didn't finish." raw={importError}>
                      <p>Try importing the replays again.</p>
                    </LibraryProblem>
                  )}
                </>
              )}
            </div>
          );
        })}
        <details className="lib-disclosure lib-source-folders" open={locateSource || undefined}>
          <summary><LibraryIcon name="chevron" />Folder locations</summary>
          {status?.sources.map(source => (
            <div key={source.sourceId} className="lib-source-path">
              <span>{SOURCE_LABELS[source.kind]}</span>
              <div className="lib-mono lib-muted">{source.directory}</div>
            </div>
          ))}
          <div className="lib-row lib-source-actions">
            <LibraryButton className="lib-raised" onClick={onLocateStable}>Locate osu! stable…</LibraryButton>
            <LibraryButton className="lib-raised" onClick={() => onSourceAction({ method: "locate-lazer" })}>
              Locate osu!lazer…
            </LibraryButton>
          </div>
        </details>
      </section>
      <section className="lib-section lib-source-settings">
        <h2>Find new replays</h2>
        <Segmented
          focusOnPointer
          selectionAppearance="accent"
          label="Find new replays"
          value={status?.updateMode ?? "unavailable"}
          width={360}
          disabled={!status}
          options={[
            { value: "auto", label: "Automatic" },
            { value: "launch", label: "On launch" },
            { value: "manual", label: "Manual" },
          ]}
          onChange={(value) => {
            if (value === "auto" || value === "launch" || value === "manual")
              onSourceAction({ method: "update-mode", mode: value });
          }}
        />
        <p className="lib-note">
          {!status
            ? "Checking update settings…"
            : automaticPaused
            ? "Scan now resumes automatic checks. Quick refresh checks once and keeps them paused."
            : status.updateMode === "auto"
            ? "Add new replays as osu! saves them."
            : status?.updateMode === "launch"
            ? "Check connected sources when Hindsight starts."
            : "Use Quick refresh in the Library to find new scores and replay files."}
        </p>
        <p className="lib-note">
          Scan now runs a full scan. Use it for new sources, changed or missing files, and updated beatmaps.
          After the first scan, Quick refresh checks for new entries from any play date and leaves existing entries alone.
        </p>
      </section>
      <section className="lib-section lib-source-settings">
        <h2>Replay analysis</h2>
        {sources.analysisLoading && (
          <p className="lib-note" role="status">
            Reading analysis settings…
          </p>
        )}
        <div hidden={sources.analysisLoading}>
          <p className="lib-note">Calculate peak PP, unstable rate (UR) and the error timeline.</p>
          <Segmented
            focusOnPointer
            selectionAppearance="accent"
            label="Deep analysis mode"
            value={sources.analysis.mode}
            width={360}
            options={[
              { value: "bg", label: "Background" },
              { value: "demand", label: "On demand" },
              { value: "off", label: "Off" },
            ]}
            onChange={(mode) => onAnalysisSettings({ ...sources.analysis, mode })}
          />
          <p className="lib-note">
            {sources.analysis.mode === "off"
              ? "Keep existing results and skip new analysis."
              : sources.analysis.mode === "demand"
              ? "Run when you select or open a replay."
              : "Newest first. Analysis pauses during playback."}
          </p>
          <details className="lib-disclosure lib-analysis-options">
            <summary><LibraryIcon name="chevron" />Speed and battery</summary>
            <SwitchRow
              focusOnPointer
              label="Pause on battery power"
              checked={sources.analysis.pauseOnBattery}
              onChange={(pauseOnBattery) => onAnalysisSettings({ ...sources.analysis, pauseOnBattery })}
            />
            <SwitchRow
              focusOnPointer
              label="Maximum speed"
              hint="Uses up to the selected thread count and may use more CPU and memory. The viewer still takes priority."
              checked={sources.analysis.fasterProcessing === true}
              onChange={(fasterProcessing) => onAnalysisSettings({ ...sources.analysis, fasterProcessing })}
            />
            <div className="lib-row lib-analysis-workers">
              <span className="lib-spacer">Analysis threads</span>
              <Segmented
                focusOnPointer
                selectionAppearance="accent"
                label="Analysis threads"
                value={String(sources.analysis.workers)}
                width={130}
                options={[
                  { value: "1", label: "1" },
                  { value: "2", label: "2" },
                  { value: "4", label: "4" },
                ]}
                onChange={(workers) => onAnalysisSettings({ ...sources.analysis, workers: Number(workers) as 1 | 2 | 4 })}
              />
            </div>
            <p className="lib-note">Each thread can analyze one replay at a time.</p>
          </details>
        </div>
      </section>
      <section className="lib-section lib-source-settings" ref={indexSection}>
        <details className="lib-disclosure lib-index-settings" open={status?.rebuild.state === "error" || undefined}
          onToggle={event => { if (!event.currentTarget.open) setConfirmRebuild(false); }}>
          <summary><LibraryIcon name="chevron" />Library index</summary>
          <p className="lib-note">Rebuild the index if replays are still missing after a scan.</p>
          {sources.storedBytes !== undefined && <div className="lib-row">
            <span className="lib-spacer">Stored index</span>
            <span className="lib-mono">{(sources.storedBytes / 1024 / 1024).toFixed(1)} MB</span>
          </div>}
          {sources.lastFullCheck !== undefined && <div className="lib-row">
            <span className="lib-spacer">Last full check</span>
            <span className="lib-mono">{new Date(sources.lastFullCheck).toLocaleString()}</span>
          </div>}
          {confirmRebuild ? (
            <div
              role="group"
              aria-label="Confirm rebuild"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setConfirmRebuild(false);
                }
              }}
            >
              <p>Rebuild the replay index from the connected sources?</p>
              <div className="lib-row">
                <LibraryButton data-rebuild-cancel onClick={() => setConfirmRebuild(false)}>
                  Cancel
                </LibraryButton>
                <LibraryButton
                  className="lib-danger"
                  disabled={rebuilding}
                  onClick={() => {
                    onSourceAction({ method: "rebuild" });
                    setConfirmRebuild(false);
                  }}
                >
                  Rebuild index
                </LibraryButton>
              </div>
            </div>
          ) : (
            <LibraryButton
              className="lib-danger"
              data-rebuild-trigger
              disabled={rebuilding}
              style={{ marginTop: 10 }}
              onClick={() => setConfirmRebuild(true)}
            >
              Rebuild index…
            </LibraryButton>
          )}
          {status?.rebuild.state === "error" && (
            <LibraryProblem title="The last rebuild didn't finish." raw={status.rebuild.error} danger>
              <p>Hindsight couldn't finish rebuilding the index. Check Sources before trying again.</p>
            </LibraryProblem>
          )}
        </details>
      </section>
    </LibraryDialog>
  );
}
