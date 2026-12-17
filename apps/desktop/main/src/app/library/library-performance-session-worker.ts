import type { PerformanceRequest, PerformanceResponse } from "@rewind/osu-performance/protocol";
import { PerformanceWorker } from "../performance-worker";
import { LibraryNativeAdmission, LibraryNativeDrainError, LibraryNativeMapLease } from "./library-native-admission";
import type { LibraryWarmPerformanceEngine } from "./library-warm-performance-engine";

type Worker = Pick<PerformanceWorker, "calculate" | "cancel" | "disposeAndDrain"> & Partial<Pick<PerformanceWorker,"hasReusableProcess">>;
export function assertCompactMapRequest(request:PerformanceRequest):void {
  if(!request||typeof request.beatmap!=="string"||!Array.isArray(request.calculations)||request.calculations.length<1||request.calculations.length>3||
    request.calculations.some(item=>!item||item.scope!=="full-map"||!Array.isArray(item.states)||item.states.length>1))
    throw new Error("Library P requires bounded full-map calculations");
}
function assertTimelineRequest(request:PerformanceRequest):void {
  if(!request||typeof request.beatmap!=="string"||!Array.isArray(request.calculations)||request.calculations.length!==1||
    request.calculations.some(item=>!item||item.scope!==undefined||!Array.isArray(item.states)||item.states.length>100001))
    throw new Error("Library S requires one bounded timeline calculation");
}
// The first compact result can require a few metadata cache reads/writes before the next call.
// Return idle capacity if that step stalls. Viewer hold and session close always retire sooner.
const IDLE_REUSE_MS = 100;
/** A kept engine no session took within this span retires (warm engines, owner 2026-12-16). */
export const WARM_ENGINE_IDLE_MS = 30_000;

function notification() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return {promise, resolve};
}
function confirmation() {
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return {promise, resolve, reject};
}

interface Lease {
  admission: AbortController;
  granted: ReturnType<typeof notification>;
  release: ReturnType<typeof notification>;
  done: Promise<void>;
  worker?: Worker;
  beforeDispatch?: AbortController;
  mapLease?: LibraryNativeMapLease;
  submitted: boolean;
  holdAck?: ReturnType<typeof confirmation>;
  step?: { send(): void; done: ReturnType<typeof confirmation>; revision: number };
  calls: number;
  active: boolean;
  retiring: boolean;
  /** An active calculation was cancelled by close: its engine is drained, never kept. */
  cancelled?: boolean;
  /** Whether the lease's last calculation succeeded. Only a lease whose last result was ok keeps its engine. */
  lastOk?: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** One native lease serves up to two compact P calls or one prefix timeline for a verified map.
 * A physically parked child retains its native permit and request. */
export class LibraryPerformanceSessionWorker {
  private lease?: Lease;
  private paused?: ReturnType<typeof notification>;
  private busy = false;
  private closed = false;
  private closing?: Promise<void>;
  private drainFailure?: LibraryNativeDrainError;
  private readonly onAbort = () => { void this.close().catch(() => undefined); };
  private readonly warm?: LibraryWarmPerformanceEngine<Worker>;

  constructor(private readonly executable: () => string, private readonly admission: LibraryNativeAdmission,
    private readonly beatmap: string, private readonly signal: AbortSignal,
    private readonly create: (executable: () => string) => Worker = path => new PerformanceWorker(path, {background:true}),
    private readonly phase: "map-performance" | "timeline-performance" = "map-performance",
    warm?: LibraryWarmPerformanceEngine<Worker>) {
    // Map and timeline leases both keep and adopt (timeline since step 2, owner 2026-12-16): a helper's one kept engine
    // serves its next calculation of either kind.
    this.warm = warm;
    if (signal.aborted) this.closed = true;
    else signal.addEventListener("abort", this.onAbort, {once:true});
  }

  private checkOpen() {
    if (this.drainFailure) throw this.drainFailure;
    this.signal.throwIfAborted();
    if (this.closed) throw new Error("Library performance session is closed");
  }

  private acquire(): Lease {
    const lease: Lease = {admission:new AbortController(), granted:notification(), release:notification(),
      done:Promise.resolve(), calls:0, active:false, submitted:false, retiring:false};
    this.lease = lease;
    const signal = lease.admission.signal;
    // With a holder every lease adopts: a grant transfers any engine the helper keeps to this lease, so a kept engine
    // and an active lease never coexist in one helper.
    const warm = this.warm;
    warm?.reserve();
    lease.done = this.admission.run(this.phase, async mapLease => {
      if (lease.retiring) { await this.drainWarm(); return; }
      lease.mapLease = mapLease;
      let worker = warm?.take();
      // A kept engine that cannot take the next request exits before any replacement starts.
      if (warm && !worker) await this.drainWarm();
      worker ??= this.create(this.executable);
      lease.worker = worker;
      lease.granted.resolve();
      await lease.release.promise;
      if (warm && mapLease && this.keepable(lease, worker)) {
        warm.put(worker);
        mapLease.keep(() => warm.retire());
        warm.idle(WARM_ENGINE_IDLE_MS);
        return;
      }
      try { await worker.disposeAndDrain(); }
      catch (error) { throw new LibraryNativeDrainError(error instanceof Error ? error.message : "Performance helper exit not confirmed"); }
    }, signal, this.phase === "timeline-performance" ? true : undefined, warm ? {adopt:true} : undefined).catch(error => {
      if (error instanceof LibraryNativeDrainError) {
        this.drainFailure = error;
        this.paused?.resolve();
      }
      if (!signal.aborted || error !== signal.reason) throw error;
    }).finally(() => {
      warm?.unreserve();
      if (this.lease === lease) this.lease = undefined;
    });
    return lease;
  }

  /** Keep only an engine whose last calculation succeeded, with no hold, cancellation or failure, that can take more. */
  private keepable(lease: Lease, worker: Worker): boolean {
    return lease.lastOk === true && !lease.cancelled && !this.paused && !this.drainFailure && worker.hasReusableProcess !== false;
  }

  private async drainWarm(): Promise<void> {
    try { await this.warm?.retire(); }
    catch (error) { throw new LibraryNativeDrainError(error instanceof Error ? error.message : "Performance helper exit not confirmed"); }
  }

  private updateStep(lease: Lease): void {
    const step = lease.step;
    if (!step) return;
    const revision = ++step.revision;
    const held = !!this.paused;
    const permit = lease.mapLease;
    if (!permit) { step.done.reject(new Error("Compact checkpoint has no owned native permit")); return; }
    const permission = held ? permit.park() : permit.resume();
    void permission.then(() => {
      if (lease.step !== step || step.revision !== revision || this.closed || lease.retiring) return;
      if (held) { lease.holdAck?.resolve(); return; }
      lease.step = undefined;
      step.send(); step.done.resolve();
    }).catch(error => {
      if (lease.step !== step || step.revision !== revision) return;
      lease.step = undefined; lease.holdAck?.reject(error); step.done.reject(error);
    });
  }

  private async advance(lease: Lease, send: () => void): Promise<void> {
    this.checkOpen();
    // The same JS turn checks the local hold and sends GO. No extra main-process
    // round trip is needed for uninterrupted official calculation chunks.
    if (!this.paused) { send(); return Promise.resolve(); }
    const step = lease.step = { send, done: confirmation(), revision: 0 };
    this.updateStep(lease);
    return step.done.promise;
  }

  private retire(lease: Lease, cancelActive = false): Promise<void> {
    clearTimeout(lease.idleTimer);
    lease.retiring = true;
    // Cancel only an ungranted acquisition. Once a worker exists the callback owns its exit.
    if (!lease.worker && !lease.admission.signal.aborted) lease.admission.abort(new Error("Performance grant withdrawn"));
    if (cancelActive && lease.active) {
      lease.cancelled = true;
      try { lease.worker?.cancel(1); } catch { /* Disposal still owns confirmation of actual exit. */ }
      lease.step?.done.resolve(); lease.step = undefined;
    }
    if (!lease.active || cancelActive) lease.release.resolve();
    return lease.done;
  }

  setHeld(held: boolean): Promise<void> {
    if (this.closing) return this.closing;
    if (this.drainFailure) return Promise.reject(this.drainFailure);
    if (held) {
      const changed = !this.paused;
      this.paused ??= notification();
      const lease = this.lease;
      if (!lease) return Promise.resolve();
      if (lease.submitted && lease.active && !lease.retiring) {
        lease.holdAck ??= confirmation();
        if (changed && lease.step) this.updateStep(lease);
        return Promise.race([lease.holdAck.promise, lease.done]);
      }
      lease.beforeDispatch?.abort(new Error("Unsubmitted map calculation held"));
      return this.retire(lease);
    }
    const changed = !!this.paused;
    this.paused?.resolve();
    this.paused = undefined;
    if (changed && this.lease) {
      this.lease.holdAck?.resolve(); this.lease.holdAck = undefined;
      if (this.lease.step) this.updateStep(this.lease);
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.signal.removeEventListener("abort", this.onAbort);
    this.paused?.resolve();
    this.closing = this.drainFailure ? Promise.reject(this.drainFailure) :
      this.lease ? this.retire(this.lease, true) : Promise.resolve();
    return this.closing;
  }

  async calculate(request: PerformanceRequest): Promise<PerformanceResponse> {
    const validate = this.phase === "timeline-performance" ? assertTimelineRequest : assertCompactMapRequest;
    validate(request);
    if(this.phase==="timeline-performance" && Buffer.byteLength(JSON.stringify(request))>32*1024*1024)
      throw new Error("Library timeline input is too large");
    if (request.beatmap !== this.beatmap) throw new Error("Performance session map changed");
    const input = {beatmap:this.beatmap, calculations:request.calculations};
    this.checkOpen();
    if (this.busy) throw new Error("Performance session calculation is already pending");
    this.busy = true;
    try {
      for (;;) {
        this.checkOpen();
        if (this.paused) { await this.paused.promise; continue; }
        const lease = this.lease ?? this.acquire();
        if (lease.retiring) { await lease.done; continue; }
        await Promise.race([lease.granted.promise, lease.done]);
        this.checkOpen();
        if (this.paused || lease.retiring || !lease.worker) continue;
        // No yield between checking the idle process and issuing the request. A retired idle
        // process must close before any replacement acquires its own permit.
        if (lease.calls && !lease.worker.hasReusableProcess) { await this.retire(lease); continue; }
        clearTimeout(lease.idleTimer);
        lease.calls++;
        lease.active = true;
        lease.submitted = false;
        const beforeDispatch = lease.beforeDispatch = new AbortController();
        let result: PerformanceResponse;
        try {
          validate(input);
          result = await lease.worker.calculate(1, input, { beforeDispatch: beforeDispatch.signal,
            protocol: this.phase === "timeline-performance" ? "timeline" : "map",
            submitted: () => { lease.submitted = true; }, advance: send => this.advance(lease, send) });
        }
        catch (error) {
          lease.active = false;
          lease.lastOk = false;
          await this.retire(lease);
          if (beforeDispatch.signal.aborted && error === beforeDispatch.signal.reason) continue;
          throw error;
        } finally {
          lease.step?.done.resolve(); lease.step = undefined;
          lease.beforeDispatch = undefined;
          lease.active = false;
          if (lease.retiring) lease.release.resolve();
        }
        lease.lastOk = result.ok;
        if (this.phase === "timeline-performance" || lease.retiring || this.paused || lease.calls >= 2 || !result.ok) await this.retire(lease);
        else {
          lease.idleTimer = setTimeout(() => { void this.retire(lease).catch(() => undefined); }, IDLE_REUSE_MS);
          lease.idleTimer.unref();
        }
        this.checkOpen();
        return result;
      }
    } catch (error) {
      if (this.closing) await this.closing;
      throw error;
    } finally { this.busy = false; }
  }
}
