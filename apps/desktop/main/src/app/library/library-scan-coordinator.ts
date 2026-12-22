import { setImmediate } from "timers/promises";
import type { SparseObserver,SparseScan } from "./library-sparse-observation";
import { LibraryStore } from "./library-store";
import { LibrarySourceScanError, SourceScanFailureReason, trackSourceCleanup } from "./library-source-state";
import type { FileSourceObservation, ReplayFolderScanOptions } from "./sources/replays-folder-source";
import type { LibrarySourceScanProgress } from "../../../../shared/replay-library";
import type { LibraryResourceScanIntent } from "./library-update-policy";
import { catchUpContentIdentity } from "./library-content-catchup";
import { LibraryNativeDrainError } from "./library-native-admission";
import { checkpointAfterExternal } from "./library-activity-gate";

export type SourceScanState = "idle" | "queued" | "scanning" | "waiting-for-viewer" | "stopped" | "complete" | "error";
export interface SourceScanStatus { sourceId: string; state: SourceScanState; observations: number; progress?: LibrarySourceScanProgress; error?: string; failureReason?: SourceScanFailureReason }
export interface SourceScanOptions extends ReplayFolderScanOptions { resourceIntent?: LibraryResourceScanIntent; recoverMissing?: (key: string) => void }
export type SourceScanAdapter = (options: SourceScanOptions) => AsyncIterable<FileSourceObservation>;
interface ScanTask { controller: AbortController; cleanup: ReturnType<typeof trackSourceCleanup>; dirty: boolean; done: Promise<void>; resourceIntent: LibraryResourceScanIntent; generation?: string; cleanupError?: string; lastProgressAt?: number; recovered?: Set<string> }

function boundedValidationEnvelope(metadata: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const envelope: Record<string, unknown> = {};
  const stamp = metadata.stamp as Record<string, unknown> | undefined;
  if (stamp && Number.isSafeInteger(stamp.bytes) && (stamp.bytes as number) >= 0 && (stamp.bytes as number) <= 512 * 1024 * 1024 &&
      ["device", "inode", "modifiedNs", "changedNs"].every(key => typeof stamp[key] === "string" && /^-?\d{1,32}$/.test(stamp[key] as string))) {
    envelope.stamp = { bytes: stamp.bytes, device: stamp.device, inode: stamp.inode, modifiedNs: stamp.modifiedNs, changedNs: stamp.changedNs };
  }
  const md5 = (metadata.header as { beatmapMD5?: unknown } | undefined)?.beatmapMD5;
  if (typeof md5 === "string" && /^[a-f0-9]{32}$/.test(md5)) envelope.header = { beatmapMD5: md5 };
  if (metadata.validation === "header-only") envelope.validation = "header-only";
  return envelope;
}

export function indexedSourceMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  return Buffer.byteLength(JSON.stringify(metadata)) <= 64 * 1024 ? metadata : {
    ...boundedValidationEnvelope(metadata),
    fileState: typeof metadata.fileState === "string" ? metadata.fileState.slice(0, 128) : "unknown",
    metadataState: "resource-limit", reason: "Source metadata exceeds the index record limit; fresh resource resolution is required",
  };
}

/** Serial metadata admission. Viewer yielding retains the iterator; Stop invalidates its generation. */
export class LibraryScanCoordinator {
  private readonly tasks = new Map<string, ScanTask>();
  private readonly states = new Map<string, SourceScanStatus>();
  private tail: Promise<void> = Promise.resolve();
  private active?: string;
  private viewerDemand = false;
  private waitingExternal=false;
  private closed = false;
  private readonly cleanupErrors = new Set<string>();
  private drainFailure?: Error;
  private wake?: () => void;
  private readonly cacheDue = new Map<string, number>();
  private readingCache = false;
  private acknowledgements: (() => void)[] = [];

  constructor(private readonly store: LibraryStore, private readonly adapters: Readonly<Record<string, SourceScanAdapter>>,
    private readonly onStatus: (status: SourceScanStatus, statusOnly?: true, intent?: LibraryResourceScanIntent) => void = () => undefined,
    private readonly sparse?:SparseObserver,
    private readonly discoverFirst: ReadonlySet<string> = new Set(),
    private readonly cacheReaders: ReadonlyMap<string, SourceScanAdapter> = new Map()) {}

  /** Native notifications carry no trusted pathname. Coalesce to one bit per
   * admitted source. This never creates work after Stop or outside the queue. */
  cacheChanged(sourceId: string): void {
    const task = this.tasks.get(sourceId);
    if (!this.closed && task && !task.controller.signal.aborted && this.cacheReaders.has(sourceId) &&
        !this.cacheDue.has(sourceId)) this.cacheDue.set(sourceId, Date.now() + 300);
  }

  private sparseScan(sourceId:string):SparseScan {
    const status=this.status(sourceId),task=this.tasks.get(sourceId);
    return{sourceId,generation:task?.generation??null,state:status.state,observations:status.observations,
      unfinished:!!task?.generation&&!task.controller.signal.aborted&&["scanning","waiting-for-viewer"].includes(status.state),
      ...(status.progress?{progress:{...status.progress}}:{})};
  }

  status(sourceId: string): SourceScanStatus {
    const value: SourceScanStatus = this.states.get(sourceId) ?? { sourceId, state: "idle", observations: 0 };
    return { ...value, ...(value.progress ? { progress: { ...value.progress } } : {}) };
  }
  private progress(sourceId: string, task: ScanTask, value: LibrarySourceScanProgress): void {
    if (this.closed || this.tasks.get(sourceId) !== task || task.controller.signal.aborted) return;
    if (!["reading-map-metadata", "checking-replays", "committing"].includes(value.phase) ||
        !["map-records", "replay-observations", "source-records"].includes(value.unit) ||
        !Number.isSafeInteger(value.completed) || value.completed < 0 ||
        value.total !== undefined && (!Number.isSafeInteger(value.total) || value.total < value.completed))
      throw new Error("Invalid source scan progress");
    const status = this.status(sourceId), previous = status.progress;
    const transition = previous?.phase !== value.phase || previous?.unit !== value.unit;
    if (!transition && previous && value.completed < previous.completed) throw new Error("Source scan progress moved backwards");
    if (previous && !transition && previous.completed === value.completed && previous.total === value.total) return;
    const progress = { phase: value.phase, completed: value.completed, unit: value.unit,
      ...(value.total !== undefined ? { total: value.total } : {}) };
    this.states.set(sourceId, { ...status, progress });
    const now = Date.now();
    // No timer or polling owner: the existing producer/checkpoint cadence publishes
    // at most four same-phase updates/second; status() always has the actual count.
    if (transition || task.lastProgressAt === undefined || now - task.lastProgressAt >= 250) {
      task.lastProgressAt = now;
      try { this.onStatus(this.status(sourceId), true, task.resourceIntent); } catch { /* Observer does not own the scan. */ }
      if(this.sparse)this.sparse({kind:"scan",scan:this.sparseScan(sourceId)});
    }
  }
  private update(sourceId: string, state: SourceScanState, error?: string, failureReason?: SourceScanFailureReason): void {
    const status = { ...this.status(sourceId), state, error, failureReason };
    this.states.set(sourceId, status);
    // A disconnected observer must not own or poison the source queue.
    try { this.onStatus({ ...status }, undefined, this.tasks.get(sourceId)?.resourceIntent); } catch { /* State remains available through status(). */ }
    if(this.sparse)this.sparse({kind:"scan",scan:this.sparseScan(sourceId)});
  }
  private acknowledge(): void { for (const done of this.acknowledgements.splice(0)) done(); }

  setViewerDemand(demand: boolean,requestId?:string): Promise<void> {
    if(this.sparse&&requestId)this.sparse({kind:"scan-demand",requestId,active:demand,scans:[...this.states.keys()].map(sourceId=>this.sparseScan(sourceId))});
    this.viewerDemand = demand;
    // Native admission can remain pending while viewer demand changes.
    // Keep its label current without restarting work or reviving a stopping scan.
    if (this.active && this.waitingExternal && !this.closed && !this.tasks.get(this.active)?.controller.signal.aborted)
      this.update(this.active, demand ? "waiting-for-viewer" : "scanning");
    if (!demand) { this.wake?.(); this.acknowledge(); return Promise.resolve(); }
    if (!this.active || this.waitingExternal || this.status(this.active).state === "waiting-for-viewer") return Promise.resolve();
    return new Promise(resolve => this.acknowledgements.push(resolve));
  }

  private async checkpoint(sourceId: string, signal: AbortSignal): Promise<void> {
    await this.gate(sourceId, signal);
    if (this.cacheDue.size && !this.readingCache) {
      for (const [id, due] of this.cacheDue) {
        if (due > Date.now()) continue;
        const task = this.tasks.get(id);
        if (!task || task.controller.signal.aborted) { this.cacheDue.delete(id); continue; }
        if (id === sourceId && !task.generation) continue;
        if (id !== sourceId && !this.store.sourceBaselineComplete(id)) {
          this.cacheDue.set(id, Infinity);
          continue;
        }
        this.cacheDue.delete(id);
        await this.readCache(id, task, sourceId, signal);
        await this.gate(sourceId, signal);
        break;
      }
    }
  }

  /** Borrow only this queue's cooperative checkpoint. Never start a parallel
   * scanner or replace a live Stable scan generation. A queued Stable task
   * behind another source gets a short, additions-only generation. */
  private async readCache(id: string, task: ScanTask, owner: string, signal: AbortSignal): Promise<void> {
    const read = this.cacheReaders.get(id);
    if (!read) return;
    const borrowed = owner !== id;
    const cacheSignal = task.controller.signal;
    const gateSignal = borrowed ? AbortSignal.any([signal, cacheSignal]) : signal;
    const check = async () => {
      cacheSignal.throwIfAborted();
      if (task.cleanup.failure) throw task.cleanup.failure;
      await this.gate(owner, gateSignal);
      cacheSignal.throwIfAborted();
    };
    this.readingCache = true;
    try {
      if (borrowed) task.generation = this.store.beginScan(id);
      if (!task.generation) throw new Error("Missing Stable scan generation");
      const generation = task.generation;
      // Retain only missing score keys whose file actually turned up. Full
      // verification covers older records and any overflow on large restores.
      const recovered = task.recovered ??= new Set<string>();
      for await (const row of read({ signal: cacheSignal, checkpoint: check,
        recoverMissing: key => { if (recovered.size < 256) recovered.add(key); } })) {
        await check();
        if (!row.available || !row.sha256 || row.metadata.stableCache !== 1) continue;
        const replayId = this.store.upsertObservation({ ...row, metadata: indexedSourceMetadata(row.metadata),
          sourceId: id, generation, addedAt: Date.now() });
        if (row.metadata.contentIdentity) await catchUpContentIdentity(this.store, replayId, cacheSignal, check);
      }
      await check();
      if (borrowed) {
        this.store.finishQuickScan(id, generation);
        task.generation = undefined;
      }
    } catch (error) {
      // An interrupted borrow must not consume this source's own discovery.
      // Infinity parks the retry until its normal pass, even on repeated errors.
      if (borrowed && !cacheSignal.aborted) this.cacheDue.set(id, Infinity);
      if (!borrowed || signal.aborted || task.cleanup.failure) throw error;
    } finally {
      if (borrowed) {
        this.invalidate(id, task);
        task.generation = undefined;
      }
      this.readingCache = false;
    }
  }

  private async gate(sourceId: string, signal: AbortSignal): Promise<void> {
    const failure = this.tasks.get(sourceId)?.cleanup.failure;
    if (failure) throw failure;
    signal.throwIfAborted();
    await setImmediate();
    while (this.viewerDemand) {
      signal.throwIfAborted();
      this.update(sourceId, "waiting-for-viewer");
      this.acknowledge();
      await new Promise<void>(resolve => {
        const resume = () => { signal.removeEventListener("abort", resume); if (this.wake === resume) this.wake = undefined; resolve(); };
        this.wake = resume;
        signal.addEventListener("abort", resume, { once: true });
        if (signal.aborted || !this.viewerDemand) resume();
      });
    }
    signal.throwIfAborted();
    if (this.status(sourceId).state !== "scanning") this.update(sourceId, "scanning");
  }
  private async waitForNative<T>(sourceId:string,signal:AbortSignal,work:Promise<T>):Promise<T>{
    if(this.waitingExternal)throw new Error("Overlapping native admission wait");this.waitingExternal=true;
    if(this.viewerDemand){this.update(sourceId,"waiting-for-viewer");this.acknowledge();}
    return checkpointAfterExternal(work.finally(() => { this.waitingExternal = false; }), () => this.checkpoint(sourceId, signal), signal);
  }

  private async scanPass(sourceId: string, task: ScanTask, resourceIntent: LibraryResourceScanIntent): Promise<void> {
    const signal = task.controller.signal;
    await this.checkpoint(sourceId, signal);
    task.generation = this.store.beginScan(sourceId);
    if (this.cacheDue.delete(sourceId)) await this.readCache(sourceId, task, sourceId, signal);
    // A renamed deleted replay cannot be identified from its header. Wait for the
    // adapter's final digest or failure instead of creating a visible provisional alias.
    const deferHeaders=this.store.deletions.hasDeletedReplays();
    const skipKnown = resourceIntent === "quick" ? this.store.quickScanLookup(sourceId, task.generation, task.recovered) : undefined;
    this.progress(sourceId, task, { phase: "checking-replays", completed: 0, unit: "replay-observations" });
    for await (const row of this.adapters[sourceId]({ signal, resourceIntent, skipKnown, checkpoint: () => this.checkpoint(sourceId, signal),
      waitForNative:work=>this.waitForNative(sourceId,signal,work),
      onProgress: value => this.progress(sourceId, task, value),
      cached: async key => this.store.sourceObservation(sourceId, key) })) {
      await this.checkpoint(sourceId, signal);
      // Quick publishes one final observation. Recheck here after any viewer pause or
      // explicit import, even when the adapter filtered the key before reading its bytes.
      if (skipKnown && (row.metadata.fileState === "indexing" || skipKnown(row.sourceKey))) continue;
      if (deferHeaders && row.sha256===null && row.metadata.fileState==="indexing") continue;
      // A valid resource can have unusually large source JSON/header strings. Keep the
      // identity/openability, explicitly omit the whole over-budget projection, and continue
      // later records. Never truncate mod settings into different playable semantics.
      const metadata = indexedSourceMetadata(row.metadata);
      const replayId = this.store.upsertObservation({ ...row, metadata, sourceId, generation: task.generation, addedAt: Date.now() });
      const previous = this.status(sourceId);
      this.states.set(sourceId, { ...previous, observations: previous.observations + 1 });
      if (previous.progress?.unit !== "source-records") this.progress(sourceId, task,
        { phase: "checking-replays", completed: previous.observations + 1, unit: "replay-observations" });
      if (row.available && row.sha256) await catchUpContentIdentity(this.store, replayId, signal, () => this.checkpoint(sourceId, signal));
    }
    await this.checkpoint(sourceId, signal);
    const progress = this.status(sourceId).progress;
    if (progress) this.progress(sourceId, task, { ...progress, phase: "committing" });
    if (skipKnown) this.store.finishQuickScan(sourceId, task.generation);
    else this.store.finishScan(sourceId, task.generation);
    task.generation = undefined;
  }

  scan(sourceId: string, resourceIntent: LibraryResourceScanIntent = "refresh"): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Library scan coordinator is closed"));
    if (resourceIntent !== "check" && resourceIntent !== "quick") resourceIntent = "refresh";
    const existing = this.tasks.get(sourceId);
    if (existing) {
      if (resourceIntent === "refresh" && existing.resourceIntent !== "refresh" ||
          resourceIntent === "check" && existing.resourceIntent === "quick") existing.dirty = true;
      return existing.done;
    }
    if (!Object.prototype.hasOwnProperty.call(this.adapters, sourceId)) return Promise.reject(new Error("Unknown library source"));
    const controller = new AbortController();
    const task: ScanTask = { controller, cleanup: trackSourceCleanup(controller.signal), dirty: false, done: Promise.resolve(), resourceIntent };
    this.states.set(sourceId, { sourceId, state: "queued", observations: 0 });
    this.tasks.set(sourceId, task);
    if (this.cacheReaders.has(sourceId)) this.cacheDue.set(sourceId, 0);
    task.done = this.tail.then(async () => {
      this.active = sourceId;
      const signal = task.controller.signal;
      let complete = false;
      try {
        // An existing Stable catalogue can serve new plays before the map walk.
        // Both passes share this task's cancellation, queue position and viewer gate.
        // A separate generation keeps additions from certifying full-scan coverage.
        if (resourceIntent !== "quick" && this.discoverFirst.has(sourceId) && this.store.sourceBaselineComplete(sourceId)) {
          await this.scanPass(sourceId, task, "quick");
          signal.throwIfAborted();
          this.states.set(sourceId, { ...this.status(sourceId), observations: 0, progress: undefined });
        }
        await this.scanPass(sourceId, task, resourceIntent);
        complete = true;
        this.update(sourceId, "complete");
      } catch (error) {
        const failure = task.cleanup.failure ?? (error instanceof LibraryNativeDrainError ? error : undefined);
        if (failure) {
          this.drainFailure ??= failure;
          task.cleanupError = failure.message;
        }
        this.invalidate(sourceId, task);
        this.update(sourceId, signal.aborted && !task.cleanupError ? "stopped" : "error",
          task.cleanupError ?? (signal.aborted ? undefined : error instanceof Error ? error.message : "Source scan failed"),
          !signal.aborted && !task.cleanupError && error instanceof LibrarySourceScanError ? error.failureReason : undefined);
      } finally {
        this.active = undefined; this.cacheDue.delete(sourceId); this.tasks.delete(sourceId); this.acknowledge();
        // Changes coalesce once after success. A failed source requires a later event/manual retry,
        // never an immediate page-zero restart loop.
        if (complete && task.dirty && !this.closed) void this.scan(sourceId);
      }
    });
    // Preserve task rejection for its caller while allowing later independent sources to run.
    this.tail = task.done.catch(error => {
      this.drainFailure ??= error instanceof Error ? error : new Error("Source queue failed to drain");
    });
    this.update(sourceId, "queued");
    return task.done;
  }

  markDirty(sourceId: string): void {
    if (this.closed || !Object.prototype.hasOwnProperty.call(this.adapters, sourceId)) return;
    const task = this.tasks.get(sourceId);
    if (task) task.dirty = true;
    else void this.scan(sourceId);
  }
  stop(sourceId: string): void {
    const task = this.tasks.get(sourceId);
    if (!task) return;
    task.dirty = false; task.controller.abort();
    if(this.sparse)this.sparse({kind:"scan",scan:this.sparseScan(sourceId)});
    this.invalidate(sourceId, task);
  }
  private invalidate(sourceId: string, task: ScanTask): void {
    if (!task.generation) return;
    try { this.store.stopScan(sourceId, task.generation); }
    catch (error) {
      const detail = "Source cleanup failed: " + (error instanceof Error ? error.message : "unknown database error");
      task.cleanupError ??= detail;
      this.cleanupErrors.add(detail);
    }
  }
  async idle(): Promise<void> {
    for (;;) { const current = this.tail; await current; if (current === this.tail) return; }
  }
  async drain(): Promise<void> {
    await this.idle();
    if (this.drainFailure) throw this.drainFailure;
    if (this.cleanupErrors.size) throw new Error([...this.cleanupErrors].join("; "));
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const sourceId of this.tasks.keys()) this.stop(sourceId);
    await this.drain();
  }
}
