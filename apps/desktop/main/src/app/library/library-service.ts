import { mkdir, lstat } from "fs/promises";
import { lstatSync } from "fs";
import { join, isAbsolute, resolve } from "path";
import type { LibrarySourceRegistration, LibraryUpdateMode, LibraryImportSummary, LibraryStatus } from "../../../../shared/replay-library";
import { backUpBeforeUpgrade, isDamagedDatabase, LibraryBackupSchedule } from "./library-backup";
import { LibraryStore, LibraryLocationCursor, LibraryLocationTicket, LibraryLocationRefresh, LibraryMapTicket, LibraryAnalysisLease } from "./library-store";
import { LibraryScanCoordinator, SourceScanAdapter, SourceScanOptions } from "./library-scan-coordinator";
import { ReplayImporter, ImportResult } from "./import-replays";
import { scanReplayFolder, ReplayFolderScanOptions } from "./sources/replays-folder-source";
import { scanStableScores } from "./sources/stable-scores-source";
import { scanStableCache } from "./sources/stable-cache-source";
import { indexStableMaps, scanStableMaps } from "./sources/stable-maps-source";
import { LibraryRebuildCoordinator } from "./library-rebuild-coordinator";
import { LibraryUpdatePolicy } from "./library-update-policy";
import { watchLibrarySource } from "./library-source-watch";
import { isMapInspection,LazerSource } from "./sources/lazer-source";
import type { NativeMapMemo,NativeMapSource } from "./library-native-map-catalogue";
import { NativeMapLookupError } from "./library-native-map-catalogue";
import { randomUUID } from "crypto";
import { LibraryActivityGate } from "./library-activity-gate";
import { scanLazerSource } from "./sources/lazer-scan";
import { scanImportedReplays } from "./sources/imported-source";
import { LibraryOriginIndex, LibraryOriginSnapshot, libraryOriginRevision, readLibraryOrigins } from "./library-origin-index";
import { LibraryMetricApi, LibraryMetricOperation } from "./library-metric-api";
import { LibraryPreparationApi, LibraryPreparationOperation } from "./library-preparation-api";
import type { LibraryPreparedTarget, LibraryPreparationTicket } from "./library-preparation-store";
import type { LibraryConsumedOrigin, LibraryNumericalInputRecipe } from "../../../../shared/library-analysis";
import type { LibraryMetricTicket,LibraryAnalysisSettings } from "../../../../shared/replay-library-metrics";
import type { LibraryNativeAdmission } from "./library-native-admission";
import type { ReplayBlockDecoder } from "@rewind/osu-local/osr-reader";
import { LibraryLzmaClient } from "./library-lzma-client";
import type { LibraryIncidentEvidenceReceipt } from "../../../../shared/library-incidents";
import { LibraryQueryApi,LibraryQueryOperation } from "./library-query-api";
import { LibraryUserMetadataApi,LibraryUserMetadataOperation } from "./library-user-metadata-api";
import { LibraryIndexMaintenance } from "./library-index-maintenance";
import { LibraryNativeWatch } from "./library-native-watch";
import type { LibraryResourceChanges } from "../../../../shared/library-resource-changes";
import { LibraryDeletionCoordinator } from "./library-deletion-coordinator";
import { LibraryDeletionApi,LibraryDeletionOperation } from "./library-deletion-api";
import { LibrarySourceDeletionDriver } from "./library-source-deletion-driver";

import { sparseObservation } from "./library-sparse-observation";

type LibraryServiceChange = {ready:boolean;resourceRevision?:string;resourceChanges?:LibraryResourceChanges;statusOnly?:true};
interface NativeMapRequest {
  abort:AbortController;
  done:Promise<void>;
  subscribers:Map<string,{resolve:(result:NativeMapMemo)=>void;reject:(error:unknown)=>void}>;
}

export interface LibraryConfiguredSource extends LibrarySourceRegistration { songsRoot?: string; configuration?: "automatic" | "configured" }
export interface LibraryServiceConfiguration {
  directory: string; sessionId: string; nativeExecutable: string; sources: LibraryConfiguredSource[]; originFile?: string;nativeAdmission?:boolean;
}

/** Utility-owned composition, independent of viewer managers. Main supplies an immutable validated
 * installation snapshot. Update-mode/watch registration and renderer policy are separate owners. */
export class LibraryService {
  private readonly store: LibraryStore;
  private readonly metricApi: LibraryMetricApi;
  private readonly preparationApi: LibraryPreparationApi;
  private readonly queryApi:LibraryQueryApi;
  private readonly userMetadataApi:LibraryUserMetadataApi;
  private readonly deletionCoordinator:LibraryDeletionCoordinator;
  private readonly deletionApi:LibraryDeletionApi;
  private deletionHeld=false;
  private deletionDrainFailure?: Error;
  private readonly importer: ReplayImporter;
  private readonly scans: LibraryScanCoordinator;
  private readonly rebuilds: LibraryRebuildCoordinator;
  private readonly updates: LibraryUpdatePolicy;
  private readonly sources: LibraryConfiguredSource[];
  private readonly native: LazerSource;
  private readonly submissionDecoder: LibraryLzmaClient;
  private readonly brokeredNative:boolean;
  private readonly nativeMapRequests=new Map<string,NativeMapRequest>();
  private readonly nativeMapInterests=new Map<string,NativeMapRequest>();
  private readonly nativeOpenClaims=new Map<string,{source:NativeMapSource;md5:string;expires:number}>();
  private readonly nativeRepairGate=new LibraryActivityGate();
  private nativeRepair?:{abort:AbortController;done:Promise<void>;next?:string};
  private nativeMapDrainFailure?:Error;
  private readonly sourceWatch: LibraryNativeWatch;
  private readonly origins: LibraryOriginIndex;
  private readonly indexMaintenance:LibraryIndexMaintenance;
  private readonly libraryObservers=new Set<(change:LibraryServiceChange)=>void>();
  private publishedResourceRevision?:string;
  private identityTurn=true;
  private viewerDemand=false;
  private readonly backups:LibraryBackupSchedule;
  private originSnapshot: LibraryOriginSnapshot;
  private readonly mapErrors = new Map<string, string>();
  private readonly quickResults = new Map<string, Pick<LibraryStatus["sources"][number], "quickState" | "quickError">>();
  private readonly importAbort = new AbortController();
  private readonly imports = new Set<Promise<unknown>>();
  private readonly importRecovery = { state: "pending" as "pending" | "complete" | "failed" | "stopped", completed: 0, failed: 0, failures: [] as string[], error: undefined as string | undefined };
  private recovery: Promise<void> = Promise.resolve();
  private updatesRequested = false;
  private closing?: Promise<void>;

  /** Utility callers acknowledge metadata readiness without waiting for viewer-parked recovery.
   * Direct callers may await recovery; both forms retain the same owned close/drain barrier. */
  static async open(config: LibraryServiceConfiguration, signal?: AbortSignal, onCreated: (service: LibraryService) => void = () => undefined,
    waitForRecovery = true,nativeAdmission?:LibraryNativeAdmission): Promise<LibraryService> {
    if (!isAbsolute(config.directory) || !isAbsolute(config.nativeExecutable) || !config.sessionId || config.sessionId.length > 128 ||
        (config.originFile !== undefined && (typeof config.originFile !== "string" || config.originFile.length > 32768 || !isAbsolute(config.originFile))) ||
        config.sources.length > 3 || new Set(config.sources.map(source => source.kind)).size !== config.sources.length ||
        config.sources.some(source => source.id === "imports" || source.kind === "imported" || !isAbsolute(source.directory) ||
          (source.kind === "stable" && (!source.songsRoot || !isAbsolute(source.songsRoot))))) throw new Error("Invalid library service configuration");
    await mkdir(config.directory, { recursive: true });
    if ((await lstat(config.directory)).isSymbolicLink()) throw new Error("Library directory cannot be a link");
    const ownedDirectory = join(config.directory, "imports");
    await mkdir(ownedDirectory, { recursive: true });
    if ((await lstat(ownedDirectory)).isSymbolicLink()) throw new Error("Owned import directory cannot be a link");
    // Required origin snapshot is bounded/cancellable, but never waits for viewer demand. Long
    // cached-row reconciliation is separate from metadata readiness and owns its own gate.
    const snapshot = await readLibraryOrigins(config.originFile, signal);
    await backUpBeforeUpgrade(config.directory, undefined, signal);
    let service: LibraryService;
    try { service = new LibraryService(config, snapshot,nativeAdmission); }
    catch (error) {
      if (!isDamagedDatabase(error)) throw error;
      console.error("The Library database is damaged", error);
      throw new Error(`The Library database is damaged. Close Hindsight and restore a copy from ${join(config.directory, "backups")}.`);
    }
    try {
      onCreated(service);
      signal?.throwIfAborted();
      service.indexMaintenance.wake();
      service.backups.start();
      if (!service.store.hasPendingImports()) { service.importRecovery.state = "complete"; service.origins.start(); return service; }
      const abort = () => service.importAbort.abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      service.recovery = service.importer.recover(service.importAbort.signal, result => {
        if (result.status === "failed") {
          service.importRecovery.failed++;
          if (service.importRecovery.failures.length < 50) service.importRecovery.failures.push((result.error ?? "Import recovery failed").slice(0, 2048));
        } else service.importRecovery.completed++;
      }).then(() => {
        service.importRecovery.state = "complete";
        if (!service.closing) service.origins.start();
        if (service.updatesRequested && !service.closing) service.updates.start();
      }, error => {
        service.importRecovery.state = service.importAbort.signal.aborted ? "stopped" : "failed";
        service.importRecovery.error = (error instanceof Error ? error.message : "Import recovery failed").slice(0, 2048);
        throw error;
      }).finally(() => signal?.removeEventListener("abort", abort));
      // The utility may return while recovery is pending. Status retains any failure,
      // and close still awaits the original rejecting promise before closing SQLite.
      void service.recovery.catch(() => undefined);
      if (waitForRecovery) await service.recovery;
      return service;
    }
    catch (error) { await service.close(); throw error; }
  }

  private constructor(config: LibraryServiceConfiguration, snapshot: LibraryOriginSnapshot,nativeAdmission?:LibraryNativeAdmission) {
    this.originSnapshot = snapshot;
    this.brokeredNative=!!nativeAdmission;
    this.store = new LibraryStore(join(config.directory, "library.sqlite"), config.sessionId, sha => this.originSnapshot.state === "error"
      ? { client: "unknown", provenance: "unavailable" } : this.originSnapshot.entries.get(sha));
    this.backups = new LibraryBackupSchedule(config.directory, () => this.viewerDemand || this.deletionHeld || this.rebuilds.busy);
    this.metricApi = new LibraryMetricApi(this.store.metrics);
    this.preparationApi = new LibraryPreparationApi(this.store.preparations);
    this.queryApi=new LibraryQueryApi(this.store.createQueryReader());
    this.userMetadataApi=new LibraryUserMetadataApi(this.store);
    // This capability is supplied by the trusted utility/main bridge, never a renderer flag.
    // Direct/read-only service owners without the mutation and resource span stay fail-closed.
    const deletionDriver=nativeAdmission?.runMutation&&nativeAdmission.sourceResource?new LibrarySourceDeletionDriver({directory:config.directory,
      nativeExecutable:config.nativeExecutable,admission:nativeAdmission,protectedStages:()=>this.store.deletions.protectedStages(),
      optionalNativeAbsent:id=>this.optionalNativeAbsent(id)}):undefined;
    this.deletionCoordinator=new LibraryDeletionCoordinator(this.store.deletions,deletionDriver,{acquire:()=>this.acquireDeletion()});
    this.deletionApi=new LibraryDeletionApi(this.deletionCoordinator);
    this.indexMaintenance=new LibraryIndexMaintenance(()=>{
      // Keep each synchronous page separate so viewer/Stop acknowledgement can run between them.
      if(this.store.queryProjectionPending()) {this.store.maintainQueryProjection();return true;}
      if(this.deletionHeld)return false;
      // This legacy-named lane also refreshes general query algorithms and filter
      // evidence. Retain its bounded turns after retiring library C analysis.
      if(this.store.incidentIdentityPending()&&(this.identityTurn||!this.store.sourceAdmissionPending()&&!this.store.mapGarbagePending())){
        this.identityTurn=false;this.store.maintainIncidentIdentity();return true;
      }
      this.identityTurn=true;
      if(this.store.sourceAdmissionPending()){this.store.maintainSourceAdmission();return true;}
      if(this.store.mapGarbagePending()){this.store.maintainMapGarbage(16);return this.store.mapGarbagePending()>0||this.store.incidentIdentityPending();}
      if(this.store.capabilityRecoveryPending()){
        const more=this.store.maintainCapabilityRecovery();this.publishLibraryChange(true);return more;
      }
      return false;
    });
    this.store.enableNumericalAdmission();
    this.store.enablePerformanceAdmission();
    // Recovery/explicit opens may consume the bootstrap snapshot before the watcher reread.
    if (this.store.sourceMetricRevision() !== libraryOriginRevision(snapshot)) this.store.invalidateSourceMetricRevision();
    this.origins = new LibraryOriginIndex(config.originFile, {
      publish: current => {
        const changed=current.state!==this.originSnapshot.state||current.fingerprint!==this.originSnapshot.fingerprint;
        this.originSnapshot = current;if(changed)this.store.externalAnalysisEvidenceChanged();
      }, revision: () => this.store.sourceMetricRevision(),
      invalidate: () => this.store.invalidateSourceMetricRevision(),
      // One identity per checkpoint keeps long duplicate-location chains out of a page-sized batch.
      page: after => this.store.reprojectSourceMetrics(after, 1), complete: revision => this.store.completeSourceMetricRevision(revision),
    });
    const owned = join(config.directory, "imports");
    const native = this.native = new LazerSource(() => config.nativeExecutable,nativeAdmission,true);
    this.submissionDecoder = new LibraryLzmaClient(() => config.nativeExecutable, undefined, nativeAdmission);
    const decodeSubmission: ReplayBlockDecoder = (bytes, request) => native.runAlongsideSourceReads(
      signal => this.submissionDecoder.decode(bytes, { ...request, signal }), request.signal);
    this.importer = new ReplayImporter(this.store, owned, decodeSubmission, !!nativeAdmission);
    this.sources = [...config.sources.map(source => ({ ...source })), { id: "imports", kind: "imported", directory: owned }];
    // Only a brokered decoder can acknowledge viewer priority while waiting on the external native permit.
    const withScoreMetadata = (options: ReplayFolderScanOptions): ReplayFolderScanOptions => {
      const waitForNative = nativeAdmission ? options.waitForNative : undefined;
      return { ...options, waitForNative, decodeSubmission: waitForNative
        ? (bytes, request) => waitForNative(decodeSubmission(bytes, request)) : decodeSubmission };
    };
    this.sourceWatch = new LibraryNativeWatch(() => config.nativeExecutable);
    const adapters: Record<string, SourceScanAdapter> = Object.create(null);
    try {
      this.store.reconcileSources(this.sources);
      for (const source of this.sources) {
        if (source.kind === "replays") adapters[source.id] = options => scanReplayFolder(source.directory, withScoreMetadata(options));
        else if (source.kind === "lazer") adapters[source.id] = options => scanLazerSource(native, source.directory,
          withScoreMetadata(options));
        else if (source.kind === "stable") adapters[source.id] = async function* (this: LibraryService, options: SourceScanOptions) {
          if (options.resourceIntent !== "quick") {
            try {
              await indexStableMaps(this.store, source.id, source.directory, resolve(source.songsRoot as string),
                { ...options, reuseEquivalentCatalog: options.resourceIntent === "check" });
              this.origins.refresh();
              this.mapErrors.delete(source.id);
            } catch (error) {
              if (options.signal?.aborted) throw error;
              // Missing/corrupt map metadata must not hide independently readable saved scores.
              this.mapErrors.set(source.id, error instanceof Error ? error.message : "Map metadata index failed");
            }
          }
          options.onProgress?.({ phase: "checking-replays", completed: 0, unit: "replay-observations" });
          yield* scanStableScores(source.directory, withScoreMetadata(options));
          if (options.resourceIntent !== "quick") yield* scanStableCache(this.store, source.id, source.directory, options, "verify");
        }.bind(this);
        else adapters[source.id] = options => scanImportedReplays(this.importLocations(), withScoreMetadata(options));
      }
      const scanStates = new Map<string, string>();
      this.scans = new LibraryScanCoordinator(this.store, adapters, (status, statusOnly, intent) => {
        if (statusOnly) { this.publishLibraryChange(true); return; }
        const key = JSON.stringify([status.state, status.error, status.failureReason]);
        if (scanStates.get(status.sourceId) === key) return;
        scanStates.set(status.sourceId, key);
        if(intent !== "quick" && this.sources.some(s=>s.id===status.sourceId&&s.kind==="lazer")&&["queued","complete","stopped","error"].includes(status.state)){
          this.cancelNativeMapRequests();if(status.state==="complete")this.scheduleNativeMapRecovery(status.sourceId);
        }
        this.publishLibraryChange();
      }, sparseObservation, new Set(this.sources.filter(source => source.kind === "stable").map(source => source.id)),
      new Map(this.sources.filter(source => source.kind === "stable").map(source => [source.id,
        (options: ReplayFolderScanOptions) => scanStableCache(this.store, source.id, source.directory, options, "discover")])));
      const rebuildAdapters = { ...adapters };
      const mapAdapters: ConstructorParameters<typeof LibraryRebuildCoordinator>[2] = Object.fromEntries(this.sources
        .filter(source => source.kind === "stable").map(source => [source.id,
          (options: ReplayFolderScanOptions) => scanStableMaps(source.directory, resolve(source.songsRoot as string), options,
            this.store.stableMapRecoveryInputs(source.id))]));
      for (const source of this.sources) if (source.kind === "stable") {
        const store = this.store;
        rebuildAdapters[source.id] = async function* (options) {
          yield* scanStableScores(source.directory, withScoreMetadata(options));
          yield* scanStableCache(store, source.id, source.directory, options, "rebuild");
        };
      }
      this.rebuilds = new LibraryRebuildCoordinator(this.store, rebuildAdapters, mapAdapters, async () => {
        for (const source of this.sources) this.scans.stop(source.id);
        await Promise.all([this.scans.idle(),this.drainNativeMapRequests()]);
      });
      this.updates = new LibraryUpdatePolicy(this.sources.map(source => source.id), this.store.updateMode(), {
        enabled: id => this.store.sourceEnabled(id), held: id => this.rebuilds.busy||this.deletionHeld||this.store.deletions.awaitingOutcome(id),
        scan: async (id, resourceIntent) => { await this.scans.scan(id, resourceIntent); return this.scans.status(id).state === "complete"; },
        quickSettled: (id, success, error) => {
          const scan = this.scans.status(id);
          if (success) this.quickResults.set(id, { quickState: "complete" });
          else if (success === undefined || (error === undefined && scan.state === "stopped"))
            this.quickResults.set(id, { quickState: "stopped" });
          else this.quickResults.set(id, { quickState: "error",
            quickError: (error instanceof Error ? error.message : scan.error ?? "Quick refresh failed").slice(0, 2048) });
          this.publishLibraryChange(true);
        },
        stop: id => this.scans.stop(id), saveMode: mode => this.store.setUpdateMode(mode), claimLaunch: id => this.store.claimLaunchScan(id),
        watch: (id, changed, failed) => watchLibrarySource(this.source(id), changed, error => {
          failed(error);
          // The policy records watchError without starting work. Publish that
          // status even when Off/idle leaves no later semantic event to carry it.
          this.publishLibraryChange(true);
        }, this.sourceWatch.factory, undefined, () => {
          if (this.updates.mode === "auto" && !this.updates.status(id).stopped &&
              !this.deletionHeld && !this.rebuilds.busy) this.scans.cacheChanged(id);
        }),
      });
      this.store.onMaintenanceNeeded(()=>this.indexMaintenance.wake());
      this.store.onLibraryChanged(() => this.publishLibraryChange());
    } catch (error) { this.store.close(); throw error; }
  }
  private publishLibraryChange(statusOnly?: true): void {
    if (this.closing) return;
    const changes = this.store.currentChangesSince(this.publishedResourceRevision), changed = changes.to !== this.publishedResourceRevision;
    const change:LibraryServiceChange = { ready: this.store.queryReadiness() !== "updating", resourceRevision: changes.to,
      ...(changed && this.publishedResourceRevision !== undefined ? {resourceChanges:changes} : {}), ...(statusOnly && !changed ? { statusOnly } : {}) };
    this.publishedResourceRevision = changes.to;
    for (const observer of this.libraryObservers) observer(change);
  }
  onLibraryChanged(observer:(change:LibraryServiceChange)=>void):()=>void {
    this.checkOpen();this.libraryObservers.add(observer);const resourceRevision=this.store.resourceRevision();
    this.publishedResourceRevision??=resourceRevision;
    observer({ready:this.store.queryReadiness()!=="updating",resourceRevision});
    return()=>this.libraryObservers.delete(observer);
  }
  private async *importLocations() {
    let after = "";
    for (;;) {
      const page = this.store.sourceLocations("imports", after);
      for (const row of page) yield row;
      if (page.length < 128) return;
      after = page[page.length - 1].sourceKey;
    }
  }
  private checkOpen(): void { if (this.closing) throw new Error("Library service is closed"); }
  private optionalNativeAbsent(id:string):boolean {
    const source=this.sources.find(value=>value.id===id);
    if(source?.kind!=="lazer"||source.configuration!=="automatic"||this.store.sourceHasIndexHistory(id))return false;
    const scan=this.scans.status(id);
    if(scan.state==="error"&&scan.failureReason!=="source-missing")return false;
    // The probe has no authority to dismiss access errors, links or malformed roots.
    try{
      const root=lstatSync(source.directory);
      if(!root.isDirectory()||root.isSymbolicLink())return false;
      lstatSync(join(source.directory,"client.realm"));return false;
    }catch(error){return (error as NodeJS.ErrnoException).code==="ENOENT";}
  }
  private checkSourceOutcome(id:string):void {
    if(this.store.deletions.awaitingOutcome(id))throw Error("Check the unfinished deletion outcome before updating this source.");
  }
  private checkDeletionConflicts(): void {
    this.checkOpen(); this.checkRecovered();
    if (this.viewerDemand) throw new Error("Library sources are busy while the replay viewer is active");
    if (this.imports.size) throw new Error("Library sources are busy importing replays");
    if (this.rebuilds.busy) throw new Error("Library sources are busy rebuilding the index");
    if (this.updates.hasManualScan) throw new Error("Library sources are busy with a requested scan");
  }
  private async acquireDeletion(): Promise<() => void> {
    if (this.deletionDrainFailure) throw this.deletionDrainFailure;
    if (this.deletionHeld) throw new Error("Library sources are busy with another deletion");
    this.checkDeletionConflicts();
    this.deletionHeld = true;
    this.cancelNativeMapRequests();
    const release = () => {
      this.deletionHeld = false;
      if (!this.closing) { this.updates.resumePending(); this.indexMaintenance.wake(); }
    };
    try {
      await this.updates.yieldBackgroundScans();
      await Promise.all([this.scans.drain(),this.drainNativeMapRequests()]);
    } catch (error) {
      // Neither the source adapters nor another operation may take this owner's place
      // while its scan cleanup is unverified. Preserve the original drain error.
      this.deletionDrainFailure = error instanceof Error ? error : new Error("Source cleanup could not be verified");
      throw this.deletionDrainFailure;
    }
    try { this.checkDeletionConflicts(); }
    catch (error) { release(); throw error; }
    return release;
  }
  private source(id: string): LibraryConfiguredSource {
    this.checkOpen(); const source = this.sources.find(item => item.id === id);
    if (!source) throw new Error("Unknown library source"); return source;
  }
  private quickAvailable(source: LibraryConfiguredSource, state: string): boolean {
    return source.kind !== "imported" && this.importRecovery.state === "complete" && ["idle", "complete", "stopped"].includes(state) &&
      this.updates.canQuickScan(source.id) && this.store.sourceBaselineComplete(source.id);
  }
  status() {
    this.checkOpen();
    const pending=this.store.queryProjectionPending();
    return { replayCount: this.store.replayCount(), analysis: this.store.analysisActivity(), updateMode: this.updates.mode, rebuild: this.rebuilds.status(), sourceMetrics: this.origins.status(),
      indexMaintenance:{...this.indexMaintenance.status(),pending,ready:this.store.queryReadiness()!=="updating",mapGarbagePending:this.store.mapGarbagePending(),incidentIdentity:this.store.incidentIdentityStatus(),
        capabilityRecovery:{...this.store.capabilityRecoveryStatus(),...(this.viewerDemand&&this.store.capabilityRecoveryStatus().state!=="complete"?{state:"held" as const}:{})}}, importRecovery: { ...this.importRecovery, failures: [...this.importRecovery.failures] },
      sources: this.sources.map(source => {
        const scan = this.scans.status(source.id), update = this.updates.status(source.id);
        const terminal = ["idle", "complete", "error", "stopped"].includes(scan.state);
        return { ...scan, state: terminal && update.active ? "queued" : terminal && this.updates.showStopped(source.id) ? "stopped" : scan.state, update,
          quickAvailable: this.quickAvailable(source, scan.state), ...this.quickResults.get(source.id),
          kind: source.kind, directory: source.directory, enabled: this.store.sourceEnabled(source.id), mapError: this.mapErrors.get(source.id),
          configuration:source.configuration??"configured",hasIndexHistory:this.store.sourceHasIndexHistory(source.id) };
      }) };
  }
  private checkRecovered(): void {
    if (this.importRecovery.state !== "complete") throw new Error(this.importRecovery.error ?? "Library import recovery is pending");
  }
  startUpdates(): void {
    this.checkOpen(); this.updatesRequested = true; this.origins.refresh();
    if (this.importRecovery.state === "complete") this.updates.start();
  }
  prepareOpen(replayId: string, after?: LibraryLocationCursor, limit = 8, analysis = false) {
    this.checkOpen();
    return this.store.openLocationCandidates(replayId, after, limit, analysis);
  }
  onAnalysisDirty(observer:(flags:number)=>void):()=>void{return this.store.onAnalysisDirty(observer);}
  performanceCacheRequest(method:"performance-cache-get"|"performance-cache-put"|"performance-scalar-get"|"performance-scalar-put",args:Record<string,unknown>):unknown {
    this.checkOpen();
    const inputKey=args.inputKey as string,mode=args.mode as Parameters<typeof this.store.performanceCache.get>[1];
    if(method==="performance-cache-get")return this.store.performanceCache.get(inputKey,mode);
    if(method==="performance-scalar-get")return this.store.performanceCache.getScalar(inputKey,mode);
    if(method==="performance-scalar-put"){this.store.performanceCache.putScalar(inputKey,mode,args.value as number);return null;}
    this.store.performanceCache.put(inputKey,mode,args.value as Parameters<typeof this.store.performanceCache.put>[2]);return null;
  }
  analysisEligible(lease:LibraryAnalysisLease):boolean{this.checkOpen();return this.store.analysisEligible(lease);}
  metricRequest(method: LibraryMetricOperation, args: Record<string, unknown>): unknown {
    this.checkOpen();const previousMode=method==="metric-settings"&&args.settings!==undefined?this.store.metrics.analysisSettings().mode:undefined;
    if((method==="metric-target"||method==="metric-request")&&args.target&&typeof args.target==="object"&&"replayId"in args.target&&typeof args.target.replayId==="string"&&
      this.store.deletions.deleted(this.store.resolveId(args.target.replayId)))throw new Error("Replay has been deleted");
    const result=this.metricApi.receive(method, args);
    // Scheduling controls do not change an analysis recipe. Only entering background mode
    // needs a bounded admission pass for identities that previously had no request.
    if(previousMode!==undefined&&previousMode!=="bg"&&(result as LibraryAnalysisSettings).mode==="bg"){
      this.store.invalidateSourceMetricRevision();this.origins.refresh();
    }
    return result;
  }
  preparationRequest(method: LibraryPreparationOperation, args: Record<string, unknown>): unknown {
    this.checkOpen();
    if((method==="preparation-request"||method==="preparation-claim")&&typeof args.replayId==="string"&&this.store.deletions.deleted(this.store.resolveId(args.replayId)))
      throw new Error("Replay has been deleted");
    return this.preparationApi.receive(method,args);
  }
  queryRequest(method:LibraryQueryOperation,args:Record<string,unknown>):unknown {this.checkOpen();return this.queryApi.receive(method,args);}
  userMetadataRequest(method:LibraryUserMetadataOperation,args:Record<string,unknown>):unknown {this.checkOpen();return this.userMetadataApi.receive(method,args);}
  deletionRequest(method:LibraryDeletionOperation,args:Record<string,unknown>){this.checkOpen();return this.deletionApi.receive(method,args);}
  analysisRequest(method:"analysis-settings"|"analysis-request"|"analysis-retry",args:Record<string,unknown>):unknown {
    this.checkOpen();if(method==="analysis-settings")return this.metricRequest("metric-settings",args);
    if(typeof args.replayId!=="string"||!args.replayId||args.replayId.length>128||method==="analysis-request"&&!["open","selection"].includes(String(args.reason)))throw Error("Invalid explicit analysis request");
    if(this.store.deletions.deleted(this.store.resolveId(args.replayId)))throw new Error("Replay has been deleted");
    const reason=method==="analysis-retry"?"retry":args.reason as "open"|"selection";
    this.store.preparations.request(args.replayId,"P",reason);
    this.store.preparations.request(args.replayId,"S",reason);
    return null;
  }
  bindCurrentReplay(...args:Parameters<LibraryStore["bindCurrentReplay"]>){this.checkOpen();return this.store.bindCurrentReplay(...args);}
  publishCurrentReplay(...args:Parameters<LibraryStore["publishCurrentReplay"]>){this.checkOpen();return this.store.publishCurrentReplay(...args);}
  releaseCurrentReplay(...args:Parameters<LibraryStore["releaseCurrentReplay"]>){this.checkOpen();return this.store.releaseCurrentReplay(...args);}
  resourceLeaseCurrent(...args:Parameters<LibraryStore["resourceLeaseCurrent"]>){this.checkOpen();return this.store.resourceLeaseCurrent(...args);}
  commitPreparation(ticket: LibraryPreparationTicket, location: LibraryLocationTicket, observation: LibraryLocationRefresh,
    targets: LibraryPreparedTarget[], origin: LibraryConsumedOrigin, map?: LibraryMapTicket,recipe?:LibraryNumericalInputRecipe,handoff=false,incidentEvidence?:LibraryIncidentEvidenceReceipt) {
    this.checkOpen(); return this.store.commitPreparedAnalysis(ticket,location,observation,targets,origin,map,recipe,handoff,incidentEvidence);
  }
  commitPerformance(...args:Parameters<LibraryStore["commitPreparedPerformance"]>){this.checkOpen();return this.store.commitPreparedPerformance(...args);}
  performanceContext(ticket:LibraryPreparationTicket){this.checkOpen();return this.store.preparePerformanceContext(ticket);}
  confirmAnalysisResources(ticket:LibraryMetricTicket,location:LibraryLocationTicket,observation:LibraryLocationRefresh,origin:LibraryConsumedOrigin,map?:LibraryMapTicket,recipe?:LibraryNumericalInputRecipe,incidentEvidence?:LibraryIncidentEvidenceReceipt){
    this.checkOpen();return this.store.confirmAnalysisResources(ticket,location,observation,origin,map,recipe,incidentEvidence);
  }
  prepareMap(md5: string, after?: LibraryLocationCursor, limit = 8) {
    this.checkOpen(); return this.store.openMapCandidates(md5, after, limit);
  }
  private cancelNativeMapRequests():void {
    this.nativeOpenClaims.clear();
    if(this.nativeRepair){this.nativeRepair.next=undefined;this.nativeRepair.abort.abort();}
    for(const request of this.nativeMapRequests.values())request.abort.abort(new Error("Native chart lookup superseded"));
  }
  private async drainNativeMapRequests():Promise<void> {
    await Promise.allSettled([this.nativeRepair?.done,...[...this.nativeMapRequests.values()].map(request=>request.done)]);
    if(this.nativeMapDrainFailure)throw this.nativeMapDrainFailure;
  }
  /** A successful native scan can supply a previously missing chart. Only failed exact-map
   * requests are probed on a new source epoch. Positive map rows drive paged re-admission. */
  private scheduleNativeMapRecovery(id:string):void {
    if(this.closing||this.importAbort.signal.aborted||this.deletionHeld||this.rebuilds.busy)return;
    if(this.nativeRepair){
      if(this.nativeRepair.abort.signal.aborted)this.nativeRepair.next=id;
      return;
    }
    const abort=new AbortController(),signal=abort.signal;
    const done=this.nativeRepairGate.run(async()=>{
      const source=this.store.nativeMaps.source(id);
      this.store.nativeMaps.synchronize(id,source);
      if(!source)return;
      const progress=this.store.nativeMaps.recoveryProgress(source);if(progress.done)return;
      const seen=new Set<string>();let chartError=progress.chartError;
      let pages=0,after=progress.after;
      do{
        await this.nativeRepairGate.checkpoint(signal);
        const page=this.store.nativeMaps.failurePage(after);pages++;
        for(const md5 of page.hashes){
          if(seen.has(md5))continue;
          seen.add(md5);
          await this.nativeRepairGate.checkpoint(signal);
          try{const work=this.resolveNativeMap(md5);await (this.brokeredNative?this.nativeRepairGate.waitForExternal(work,signal):work);}
          catch(error){signal.throwIfAborted();if(!(error instanceof NativeMapLookupError)||!error.chartSpecific)throw error;chartError??=error.message;}
        }
        after=page.next;
      }while(after&&pages<16&&seen.size<=128-32);
      signal.throwIfAborted();this.store.nativeMaps.finishRecovery(source,progress.failureRevision,after,chartError);
      if(after||chartError)this.mapErrors.set(id,chartError??"Additional failed chart lookups remain for the next source check");
      else this.mapErrors.delete(id);
    },signal).catch(error=>{
      if(!signal.aborted)this.mapErrors.set(id,String(error instanceof Error?error.message:error).slice(0,512));
    }).finally(()=>{
      const next=this.nativeRepair?.next;this.nativeRepair=undefined;
      if(next)this.scheduleNativeMapRecovery(next);
    });
    this.nativeRepair={abort,done};
  }
  private nativeMapSource(md5:string){
    this.checkOpen();
    if(typeof md5!=="string"||!/^[a-f0-9]{32}$/.test(md5))throw Error("Invalid exact chart identity");
    const registration=this.sources.find(source=>source.kind==="lazer");
    return registration?this.store.nativeMaps.source(registration.id):undefined;
  }
  prepareCachedNativeMap(md5:string):NativeMapMemo {
    this.checkOpen();
    if(typeof md5!=="string"||!/^[a-f0-9]{32}$/.test(md5))throw Error("Invalid exact chart identity");
    const registration=this.sources.find(source=>source.kind==="lazer");
    if(!registration||!this.store.nativeMaps.hasIndexedPositive(registration.id,md5))return{items:[]};
    const source=this.nativeMapSource(md5);
    return source?this.store.nativeMaps.cached(source,md5)??{items:[]}:{items:[]};
  }
  private lookupSource(md5:string) {
    const source=this.nativeMapSource(md5),registration=this.sources.find(s=>s.kind==="lazer");
    if(this.nativeMapDrainFailure)throw this.nativeMapDrainFailure;
    if(!registration||!this.store.sourceEnabled(registration.id))return undefined;
    this.store.nativeMaps.synchronize(registration.id,source);
    // A Stable-only install still has an automatic lazer registration. Its
    // absence must not replace the actual result of the Stable map lookup.
    if(!source && this.optionalNativeAbsent(registration.id))return undefined;
    if(!source)throw Error("Configured native chart source unavailable");
    if(this.rebuilds.busy||this.deletionHeld)throw Error("Native chart source is busy");
    return source;
  }
  /** The ordinary viewer already owns foreground demand. Its resource session queries the
   * exact map while the background native admission bridge stays held. */
  prepareNativeMapLookup(md5:string):NativeMapMemo|{claim:{id:string;md5:string;sourceId:string;directory:string}} {
    const source=this.lookupSource(md5);if(!source)return{items:[]};
    const memo=this.store.nativeMaps.cached(source,md5);if(memo)return memo;
    const now=performance.now();
    for(const [id,claim] of this.nativeOpenClaims)if(claim.expires<=now)this.nativeOpenClaims.delete(id);
    if(this.nativeOpenClaims.size>=4)throw Error("Foreground chart lookup capacity reached");
    const id=randomUUID();
    this.nativeOpenClaims.set(id,{source,md5,expires:now+30_000});
    return{claim:{id,md5,sourceId:source.id,directory:source.directory}};
  }
  commitNativeMapLookup(id:string,result:unknown):NativeMapMemo {
    this.checkOpen();
    const claim=this.nativeOpenClaims.get(id);this.nativeOpenClaims.delete(id);
    if(!claim||claim.expires<=performance.now()||this.deletionHeld||this.rebuilds.busy)throw Error("Foreground chart lookup expired");
    if(!isMapInspection(result,claim.source.directory,claim.md5))throw Error("Invalid foreground chart lookup response");
    return this.store.nativeMaps.record(claim.source,claim.md5,result);
  }
  releaseNativeMapLookup(id:string):null {this.nativeOpenClaims.delete(id);return null;}
  async resolveNativeMap(md5:string,lookupId:string=randomUUID()):Promise<NativeMapMemo> {
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(lookupId)||this.nativeMapInterests.has(lookupId))throw Error("Invalid native chart lookup identity");
    const source=this.lookupSource(md5);
    if(!source)return {items:[]};
    const memo=this.store.nativeMaps.cached(source,md5);if(memo)return memo;
    if(this.viewerDemand&&!this.brokeredNative)throw Error("Native chart source is busy");
    const key=JSON.stringify([source.id,source.revision,source.stamp,md5]);
    let request=this.nativeMapRequests.get(key);
    if(this.nativeMapInterests.size>=8||!request&&this.nativeMapRequests.size>=4)throw Error("Native chart lookup capacity reached");
    if(!request){
      const owned:NativeMapRequest={abort:new AbortController(),done:Promise.resolve(),subscribers:new Map()};
      this.nativeMapRequests.set(key,owned);request=owned;
      const retire=()=>{
        this.nativeMapRequests.delete(key);
        for(const id of owned.subscribers.keys())this.nativeMapInterests.delete(id);
      };
      owned.done=Promise.resolve().then(async()=>{
        const signal=owned.abort.signal;signal.throwIfAborted();
        const result=await this.native.resolveMap(source.directory,md5,signal);
        signal.throwIfAborted();this.checkOpen();
        const memo=this.store.nativeMaps.record(source,md5,result);
        retire();
        for(const interest of owned.subscribers.values())interest.resolve(memo);
      }).catch(error=>{
        if(error instanceof Error&&"libraryNativeOwnershipUncertain" in error&&error.libraryNativeOwnershipUncertain===true)this.nativeMapDrainFailure??=error;
        retire();
        for(const interest of owned.subscribers.values())interest.reject(error);
      }).finally(()=>owned.subscribers.clear());
    }
    request.abort.signal.throwIfAborted();
    this.nativeMapInterests.set(lookupId,request);
    return new Promise<NativeMapMemo>((resolve,reject)=>request.subscribers.set(lookupId,{resolve,reject}));
  }
  async cancelNativeMapLookup(lookupId:string):Promise<null> {
    const request=this.nativeMapInterests.get(lookupId),subscriber=request?.subscribers.get(lookupId);
    if(!request||!subscriber)return null;
    const reason=new Error("Native chart lookup cancelled");
    if(request.subscribers.size===1){
      request.abort.abort(reason);await request.done;
      if(this.nativeMapDrainFailure)throw this.nativeMapDrainFailure;
    }else{
      request.subscribers.delete(lookupId);this.nativeMapInterests.delete(lookupId);
      subscriber.reject(reason);
    }
    return null;
  }
  commitOpen(ticket: LibraryLocationTicket, observation: LibraryLocationRefresh, map?: LibraryMapTicket) {
    this.checkOpen(); return this.store.commitLocationRefresh(ticket, observation, map);
  }
  setUpdateMode(mode: LibraryUpdateMode): void { this.checkOpen(); this.updates.setMode(mode); }
  scan(id: string, quick = false): void {
    if(this.deletionHeld)throw new Error("Source deletion is active");
    this.checkSourceOutcome(id);
    this.checkRecovered();
    const source = this.source(id); if (!this.store.sourceEnabled(id)) throw new Error("Source is disabled");
    if (this.rebuilds.busy) throw new Error("Library rebuild is active");
    if (quick) {
      if (source.kind === "imported") throw new Error("Quick refresh does not scan owned imports");
      if (!this.quickAvailable(source, this.scans.status(id).state))
        throw new Error("Quick refresh needs a completed source scan. Use Scan now in Sources.");
    } else this.origins.refresh();
    this.updates.scanNow(id, quick);
    if (quick) this.quickResults.set(id, { quickState: "running" });
  }
  stop(id: string): void { if(this.source(id).kind==="lazer")this.cancelNativeMapRequests(); this.updates.stop(id); this.rebuilds.stop(); }
  rebuild(): void {
    if(this.deletionHeld)throw new Error("Source deletion is active");
    this.checkOpen(); this.checkRecovered();
    const ids=this.sources.filter(source=>this.store.sourceEnabled(source.id)&&!this.optionalNativeAbsent(source.id)).map(source=>source.id);
    for(const id of ids)this.checkSourceOutcome(id);
    this.cancelNativeMapRequests(); this.rebuilds.start(ids);
    void this.rebuilds.idle().then(() => { if (!this.closing) {
      const native=this.sources.find(source=>source.kind==="lazer");
      if(this.rebuilds.status().state==="complete"&&native&&ids.includes(native.id)&&this.store.sourceEnabled(native.id))this.scheduleNativeMapRecovery(native.id);
      this.origins.refresh(); this.updates.resumePending(); } });
  }
  stopRebuild(): void { this.checkOpen(); this.rebuilds.stop(); }
  setSourceEnabled(id: string, enabled: boolean): void {
    if(this.deletionHeld)throw new Error("Source deletion is active");
    if (this.source(id).kind === "imported") throw new Error("Explicit imports remain enabled");
    if(this.store.sourceEnabled(id)===enabled)return;
    this.checkSourceOutcome(id);
    if(this.source(id).kind==="lazer")this.cancelNativeMapRequests();
    this.updates.stop(id); this.rebuilds.stop(); this.store.setSourceEnabled(id, enabled); this.updates.sourceChanged(id);
    if(enabled&&this.source(id).kind==="lazer")this.scheduleNativeMapRecovery(id);
    // Query membership/display truth precedes separate durable availability admission.
    // Neither restarts the independent whole-library origin/version reconciliation pass.
  }
  async setViewerDemand(active: boolean,sparseRequestId?:string): Promise<void> {
    this.checkOpen(); this.viewerDemand=active;
    const directReaders=active&&!this.brokeredNative?Promise.all([...this.nativeMapRequests.values()].map(request=>request.done)):undefined;
    await Promise.all([directReaders,this.nativeRepairGate.setDemand(active),this.scans.setViewerDemand(active,sparseRequestId),this.importer.setViewerDemand(active),this.rebuilds.setViewerDemand(active),this.origins.setViewerDemand(active),this.indexMaintenance.setViewerDemand(active)]);
    if(this.nativeMapDrainFailure)throw this.nativeMapDrainFailure;
    if(!active&&this.store.capabilityRecoveryPending())this.indexMaintenance.wake();
  }
  // Source-operation idle intentionally excludes viewer-parked metric maintenance.
  async idle(): Promise<void> { await this.recovery; await this.rebuilds.idle(); await this.updates.idle(); await this.scans.idle(); }
  async settleSourceMetrics(): Promise<void> { this.checkOpen(); await this.recovery; await this.origins.drain(); }
  async settleIndexMaintenance():Promise<void> {this.checkOpen();await this.nativeRepair?.done;await this.indexMaintenance.drain();}
  async importReplays(paths: readonly string[]):Promise<LibraryImportSummary> {
    this.checkOpen();
    if(this.deletionHeld)throw new Error("Source deletion is active");
    const work = this.recovery.then(() => { this.checkOpen(); return this.importer.importReplays(paths, this.importAbort.signal); }); this.imports.add(work);
    let result: ImportResult[];
    try { result = await work; } finally { this.imports.delete(work); }
    return { added: result.filter(item => item.status === "added").length,
      alreadyImported: result.filter(item => item.status === "already-imported").length,
      failed: result.filter(item => item.status === "failed").length,
      failures: result.filter(item => item.status === "failed").slice(0, 50).map(item => ({ path: item.path.slice(0, 4096), error: item.error?.slice(0, 4096) })),
      truncatedFailures: result.filter(item => item.status === "failed").length > 50 };
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.updates.close();
      this.cancelNativeMapRequests();
      this.importAbort.abort();
      this.closing = (async () => {
        try {
          const backups = this.backups.close();
          await this.deletionCoordinator.close();
          const outcomes = await Promise.allSettled([backups,this.drainNativeMapRequests(),this.recovery,this.rebuilds.close(),this.scans.close(),this.native.close(),this.submissionDecoder.close(),this.sourceWatch.close(),this.origins.close(),this.indexMaintenance.close(),this.updates.idle(),...this.imports]);
          const failure = outcomes.find(outcome => outcome.status === "rejected" && outcome.reason?.name !== "AbortError");
          if (failure?.status === "rejected") throw failure.reason;
        }
        finally { this.libraryObservers.clear();this.queryApi.close();this.store.close(); }
      })();
    }
    return this.closing;
  }
}
