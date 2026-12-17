import { randomUUID } from "crypto";
import { isIndependentLazerMap,isLocalLibraryResourcePath } from "./library-resource-reader";
import { LibraryNativeDrainError } from "./library-native-admission";
import type { LibraryMapHandle, LibraryReplayHandle, LibraryResourceChunk, LibraryResourceTransfer } from "../../../../shared/library-resources";
import type { LibraryOperation } from "./library-process-client";
import type { LibraryResourceOperation } from "./library-resource-server";
import type { LibraryOpenLocation, LibraryOpenMap, LibraryLocationTicket, LibraryMapTicket, LibraryLocationCursor, LibraryLocationRefresh, LibraryLocationRefreshResult } from "./library-store";
import { LIBRARY_REPLAY_PARSER_VERSION, LIBRARY_RESOURCE_PREPARATION_VERSION } from "../../../../shared/library-analysis";
import type { LibraryNumericalResourceDescriptor } from "../../../../shared/library-analysis";
import { isLibraryCurrentReplayReceipt } from "../../../../shared/library-current-replay";
import type { LibraryCurrentReplayReceipt } from "../../../../shared/library-current-replay";
import { currentReplayDescriptor } from "./library-current-replay-authority";

export interface LibraryCurrentReplayOpenInput {
  location: LibraryOpenLocation; observation: LibraryLocationRefresh; map?: LibraryOpenMap;
  descriptor: LibraryNumericalResourceDescriptor;
}

interface Dependencies {
  analysis?: boolean;
  observeLocation?(ticket:LibraryOpenLocation):void;
  observeMap?(ticket:LibraryOpenMap):void;
  beforeNativeMap?():Promise<void>;
  metadata(method: LibraryOperation, args?: Record<string, unknown>): Promise<unknown>;
  /** recycle, when present, hands a pooled helper back instead of closing it (warm engines step 3). */
  resources: { request(method: LibraryResourceOperation, args?: Record<string, unknown>): Promise<unknown>; close(): Promise<void>; recycle?(): Promise<void> };
  /** Internal alternate transaction for background preparation; the foreground default is unchanged. */
  publish?(input:{ticket:LibraryOpenLocation;observation:LibraryLocationRefresh;map?:LibraryOpenMap;mapSha256:string;sessionId:string}):Promise<LibraryLocationRefreshResult>;
  /** Foreground observation only: final guard must run immediately before sending the atomic bind. */
  currentReplay?: {
    bind(input: LibraryCurrentReplayOpenInput, assertCurrent: () => void): Promise<LibraryLocationRefreshResult & { currentReplay?: LibraryCurrentReplayReceipt }>;
    release(receipt: LibraryCurrentReplayReceipt): void | Promise<void>;
  };
}
interface Entry { controller: AbortController; sessionId?: string; release?: Promise<void>; ready: boolean }
interface PreparedReplay { beatmapMd5: string; receipt: LibraryLocationRefresh; nativeMap: boolean }
interface PreparedMap { md5: string; sha256: string; ticket?: LibraryOpenMap; storyboards: string[]; assetManifestComplete: boolean }
export interface LibraryRereadSelection {location:LibraryLocationTicket;map?:LibraryMapTicket}
const sameMap=(left:LibraryMapTicket,right:LibraryMapTicket)=>left.sourceId===right.sourceId&&left.sourceKey===right.sourceKey&&
  left.sourceConfigRevision===right.sourceConfigRevision&&left.locator===right.locator&&left.md5===right.md5;
const text = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 128;
const cursor = (value: unknown): value is LibraryLocationCursor => !!value && typeof value === "object" && !Array.isArray(value) &&
  "sourceId" in value && text(value.sourceId) && "sourceKey" in value && typeof value.sourceKey === "string" &&
  value.sourceKey.length > 0 && value.sourceKey.length <= 32768;
/** Only active score preparation and explicit replay opening use the native chart lookup. */
function singleNativeMap(response:unknown,md5:string):LibraryOpenMap|undefined {
  const page=response as {items:LibraryOpenMap[]};
  if(!page || !Array.isArray(page.items) || page.items.length>1 || page.items.length===1 && !page.items[0])throw new Error("Invalid native chart response");
  const map=page.items[0];
  if(map && (map.md5!==md5 || !map.metadata || typeof map.directory!=="string" || typeof map.locator!=="string" || !isIndependentLazerMap(map)))
    throw new Error("Invalid native chart ticket");
  return map;
}
export async function resolveLibraryNativeMap(metadata:Dependencies["metadata"],md5:string,signal:AbortSignal):Promise<LibraryOpenMap|undefined> {
  signal.throwIfAborted();
  const lookupId=randomUUID();
  const lookup=metadata("resolve-native-map",{md5,lookupId});
  let cancellation:Promise<unknown>|undefined;
  let rejectCancellation!:(failure:unknown)=>void;
  const cancellationFailure=new Promise<never>((_,reject)=>{rejectCancellation=reject;});
  const cancel=()=>{
    cancellation??=Promise.resolve().then(()=>metadata("cancel-native-map-lookup",{lookupId})).then(ack=>{
      if(ack!==null)throw new Error("Native chart lookup cancellation was not acknowledged");
    }).catch(error=>{
      throw new LibraryNativeDrainError(error instanceof Error?error.message:"Native chart lookup cancellation failed");
    });
    void cancellation.catch(rejectCancellation);
  };
  signal.addEventListener("abort",cancel,{once:true});
  if(signal.aborted)cancel();
  try{
    const result=await Promise.race([lookup,cancellationFailure]);
    signal.throwIfAborted();return singleNativeMap(result,md5);
  }finally{
    signal.removeEventListener("abort",cancel);
    if(cancellation)await cancellation;
  }
}
export class LibraryExactMapUnavailableError extends Error {
  constructor(readonly replayId: string, readonly beatmapMd5: string) {
    super("Exact beatmap is unavailable in enabled sources"); this.name = "LibraryExactMapUnavailableError";
  }
}

/** Indexed replay opens publish by compare-and-swap. Standalone opens only lease an exact chart. */
export class LibraryReplayOpener {
  private readonly entries = new Map<string, Entry>();
  private readonly operations = new Set<Promise<unknown>>();
  private closed = false;
  private closing?: Promise<void>;
  constructor(private readonly deps: Dependencies) {}
  open(requestId: string, replayId: string, assertCurrent: () => void, reread?:LibraryRereadSelection): Promise<LibraryReplayHandle> {
    if (!text(replayId)) return Promise.reject(new Error("Invalid library open identity"));
    return this.start(requestId, entry => this.prepare(requestId, replayId, entry, assertCurrent, reread));
  }

  /** Reuse the foreground lookup even for a map that has no score. The renderer supplies no paths. */
  openLazerMap(requestId: string, md5: string, assertCurrent: () => void): Promise<LibraryMapHandle | null> {
    if (this.deps.analysis || !/^[a-f0-9]{32}$/.test(md5)) return Promise.reject(new Error("Invalid foreground beatmap request"));
    return this.start(requestId, async entry => {
      const check = () => { entry.controller.signal.throwIfAborted(); assertCurrent(); };
      try {
        check();
        entry.sessionId = randomUUID();
        await this.deps.resources.request("begin-file-map", { sessionId: entry.sessionId, md5 });
        check();
        const candidate = await this.foregroundMap(entry, md5, check);
        check();
        if (!candidate) return null;
        const map = await this.prepareNativeMap(entry, candidate, check);
        check();
        entry.ready = true;
        return { requestId, beatmapMd5: md5, mapSha256: map.sha256, storyboards: map.storyboards,
          assetManifestComplete: map.assetManifestComplete };
      } finally {
        if (!entry.ready) {
          if (this.entries.get(requestId) === entry) this.entries.delete(requestId);
          entry.controller.abort();
          await this.releaseAttempt(entry);
        }
      }
    });
  }

  private start<T>(requestId: string, prepare: (entry: Entry) => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Library replay opener closed"));
    if (!text(requestId) || this.entries.has(requestId)) return Promise.reject(new Error("Invalid library open identity"));
    if (this.entries.size >= 2) return Promise.reject(new Error("Library resource session limit reached"));
    const entry: Entry = { controller: new AbortController(), ready: false }; this.entries.set(requestId, entry);
    const work = prepare(entry);
    this.operations.add(work); void work.finally(() => this.operations.delete(work)).catch(() => undefined);
    return work;
  }
  private async prepare(requestId: string, replayId: string, entry: Entry, assertCurrent: () => void,reread?:LibraryRereadSelection): Promise<LibraryReplayHandle> {
    const check = () => { entry.controller.signal.throwIfAborted(); assertCurrent(); if (this.closed) throw new Error("Library replay opener closed"); };
    let after: LibraryLocationCursor | undefined, attempted = 0, lastError: { value: unknown } | undefined;
    let unavailable: LibraryExactMapUnavailableError | undefined;
    let deferred: { ticket:LibraryOpenLocation; md5:string; sha256:string } | undefined;
    let canResolve=true, nativeOnly=false;
    const resolve = async (md5:string) => {
      canResolve=false;check();
      if(!this.deps.analysis)return this.foregroundMap(entry,md5,check);
      await this.deps.beforeNativeMap?.(); check();
      return resolveLibraryNativeMap(this.deps.metadata,md5,entry.controller.signal);
    };
    try {
      do {
        check();
        const page: {items:LibraryOpenLocation[]; next?:LibraryLocationCursor} = nativeOnly && deferred ? {items:[deferred.ticket]} :
          await this.deps.metadata("prepare-open", { replayId, ...(this.deps.analysis ? {analysis:true} : {}), ...(after ? { after } : {}) }) as { items: LibraryOpenLocation[]; next?: LibraryLocationCursor };
        check();
        if (!Array.isArray(page.items) || page.items.length > 8 || (page.next !== undefined &&
            (!cursor(page.next) || !page.items.length || JSON.stringify(page.next) === JSON.stringify(after))))
          throw new Error("Invalid selected replay location page");
        for (const ticket of page.items) {
          if (!nativeOnly && ++attempted > 64) throw new Error("Selected replay location attempt limit reached");
          if(reread){
            const original=reread.location;
            if(ticket.replayId!==original.replayId||ticket.sourceId!==original.sourceId||ticket.sourceKey!==original.sourceKey||
              ticket.locator!==original.locator||ticket.sha256!==original.sha256||ticket.sourceConfigRevision!==original.sourceConfigRevision)continue;
          }
          check(); entry.sessionId = randomUUID(); entry.release = undefined;
          this.deps.observeLocation?.(ticket);
          let currentReplay: LibraryCurrentReplayReceipt | undefined;
          try {
            const prepared = await this.deps.resources.request("begin", { sessionId: entry.sessionId, ticket }) as PreparedReplay; check();
            if (typeof prepared.beatmapMd5 !== "string" || !/^[a-f\d]{32}$/.test(prepared.beatmapMd5) || prepared.receipt?.available !== true ||
                typeof prepared.receipt.sha256 !== "string" || !/^[a-f\d]{64}$/.test(prepared.receipt.sha256) ||
                typeof prepared.nativeMap !== "boolean")
              throw new Error("Invalid verified replay receipt");
            if(nativeOnly && (deferred?.md5!==prepared.beatmapMd5 || deferred.sha256!==prepared.receipt.sha256))
              throw new Error("Selected replay changed during native chart lookup");
            const map = await this.prepareMap(entry, prepared, check, replayId, reread, nativeOnly, async()=>{
              if(deferred && deferred.md5!==prepared.beatmapMd5){
                canResolve=false;throw new Error("Selected replay locations disagree on exact map identity");
              }
              deferred??={ticket,md5:prepared.beatmapMd5,sha256:prepared.receipt.sha256!};
              // Follow each existing score-backed and indexed route first. Reuse the last verified session if possible.
              if(canResolve && !page.next && ticket===page.items[page.items.length-1])return resolve(prepared.beatmapMd5);
              return undefined;
            }); check();
            const publication={ticket,observation:prepared.receipt,...(map.ticket?{map:map.ticket}:{})};
            let descriptor: LibraryNumericalResourceDescriptor | undefined;
            if (this.deps.currentReplay && !this.deps.publish) {
              try {
                const value = await this.deps.resources.request("describe-analysis", { sessionId: entry.sessionId }); check();
                const candidate = currentReplayDescriptor(value as LibraryNumericalResourceDescriptor), binding = candidate.input.binding;
                if (binding.exactMapAndProfile && binding.replaySha256 === prepared.receipt.sha256 &&
                  binding.mapSha256 === map.sha256 && binding.mapMd5 === prepared.beatmapMd5) descriptor = candidate;
              } catch { check(); } // Optional unsupported numerical evidence does not prevent ordinary replay viewing.
            }
            check();
            const committed = this.deps.publish ? await this.deps.publish({...publication,mapSha256:map.sha256,sessionId:entry.sessionId})
              : descriptor && this.deps.currentReplay ? await this.deps.currentReplay.bind({ location: ticket,
                observation: prepared.receipt, ...(map.ticket ? { map: map.ticket } : {}), descriptor }, check)
                : await this.deps.metadata("commit-open", publication) as LibraryLocationRefreshResult;
            currentReplay = "currentReplay" in committed ? committed.currentReplay as LibraryCurrentReplayReceipt | undefined : undefined;
            check();
            if (committed.state !== "applied") throw new Error("Selected replay publication " + committed.state + "; retry explicitly");
            if (currentReplay && (!isLibraryCurrentReplayReceipt(currentReplay) || currentReplay.replayId !== committed.replayId ||
              currentReplay.replaySha256 !== prepared.receipt.sha256 || currentReplay.mapSha256 !== map.sha256 ||
              currentReplay.mapMd5 !== prepared.beatmapMd5 || currentReplay.numericalInputKey !== descriptor?.target.inputKey ||
              currentReplay.numericalVersion !== descriptor?.target.producerVersion || currentReplay.parserVersion !== LIBRARY_REPLAY_PARSER_VERSION ||
              currentReplay.preparationVersion !== LIBRARY_RESOURCE_PREPARATION_VERSION))
              throw new Error("Invalid current replay resource receipt");
            entry.ready = true;
            return { requestId, replayId: committed.replayId, sourceKind: ticket.kind, replaySha256: prepared.receipt.sha256 as string,
              beatmapMd5: prepared.beatmapMd5, mapSha256: map.sha256, storyboards: map.storyboards, assetManifestComplete: map.assetManifestComplete,
              ...(currentReplay ? { currentReplay } : {}) };
          } catch (error) {
            if (error instanceof LibraryExactMapUnavailableError) {
              if (unavailable && unavailable.beatmapMd5 !== error.beatmapMd5)
                lastError = { value: new Error("Selected replay locations disagree on exact map identity") };
              else unavailable = error;
            } else lastError = { value: error };
            try { if (currentReplay) await this.deps.currentReplay?.release(currentReplay); }
            finally { await this.releaseAttempt(entry); }
            if(error instanceof LibraryNativeDrainError)throw error;
            check();
            if(reread)throw error;
          }
        }
        if (page.next && !page.items.length) throw new Error("Selected replay page did not advance");
        after = page.next;
        if(nativeOnly)break;
        // Later replay locations may have failed before reading a replay. Reopen the previously verified score once.
        nativeOnly=!after && canResolve && deferred!==undefined;
      } while (after || nativeOnly);
      if (lastError) throw lastError.value;
      throw unavailable ?? new Error("No enabled source can open this replay");
    } catch (error) {
      if (this.entries.get(requestId) === entry) this.entries.delete(requestId);
      entry.controller.abort(); await this.releaseAttempt(entry); throw error;
    }
  }
  private async foregroundMap(entry:Entry,md5:string,check:()=>void):Promise<LibraryOpenMap|undefined> {
    const result=await this.deps.metadata("prepare-native-map-lookup",{md5}) as {claim?:{id:string;md5:string;sourceId:string;directory:string}};
    if(!result?.claim){check();return singleNativeMap(result,md5);}
    const {id,directory,sourceId}=result.claim;
    if(!text(id))throw new Error("Invalid foreground chart claim");
    try{
      check();
      if(result.claim.md5!==md5 || !text(sourceId) || typeof directory!=="string" || directory.length>32768 || !isLocalLibraryResourcePath(directory))
        throw new Error("Invalid foreground chart claim");
      const observation=await this.deps.resources.request("resolve-foreground-map",{sessionId:entry.sessionId,directory,md5});
      check();
      const page=await this.deps.metadata("commit-native-map-lookup",{claimId:id,result:observation});
      check();const map=singleNativeMap(page,md5);
      if(map && (map.sourceId!==sourceId || map.directory!==directory))throw new Error("Foreground chart source changed");
      return map;
    }finally{await this.deps.metadata("release-native-map-lookup",{claimId:id});}
  }
  private verifyMap(map: PreparedMap, md5: string) {
    if (map.md5 !== md5 || typeof map.sha256 !== "string" || !/^[a-f\d]{64}$/.test(map.sha256) || !Array.isArray(map.storyboards) ||
        map.storyboards.length > 8192 || !map.storyboards.every(name => typeof name === "string" && name.length <= 512) ||
        typeof map.assetManifestComplete !== "boolean") throw new Error("Invalid verified map receipt");
    return map;
  }
  private async prepareNativeMap(entry: Entry, candidate: LibraryOpenMap, check: () => void): Promise<PreparedMap> {
    this.deps.observeMap?.(candidate);
    const map = await this.deps.resources.request("prepare-map", { sessionId: entry.sessionId, candidate }) as PreparedMap;
    check();
    if (!map?.ticket || !sameMap(candidate, map.ticket) || candidate.generation !== map.ticket.generation ||
      map.sha256 !== candidate.metadata.nativeMapSha256) throw new Error("Selected native chart identity changed");
    return { ...this.verifyMap(map, candidate.md5), ticket: { ...candidate, verifiedMapSha256: map.sha256 } };
  }
  private async prepareMap(entry: Entry, replay: PreparedReplay, check: () => void, replayId: string,reread:LibraryRereadSelection|undefined,
    nativeOnly: boolean, resolveNative:()=>Promise<LibraryOpenMap|undefined>): Promise<PreparedMap> {
    const verify = (map: PreparedMap) => this.verifyMap(map, replay.beatmapMd5);
    let lastError: unknown, after: LibraryLocationCursor | undefined, attempted = 0;
    if (!nativeOnly && replay.nativeMap&&!reread?.map) {
      try { const map = await this.deps.resources.request("prepare-map", { sessionId: entry.sessionId }) as PreparedMap; check();
        if(reread&&map.ticket)throw new Error("Selected native map resource changed");
        return verify(map); }
      catch (error) { if(reread)throw error;lastError = error; check(); }
    }
    if(reread&&!reread.map)throw new Error("Selected native map is unavailable");
    while(!nativeOnly) {
      const page = await this.deps.metadata("prepare-map", { md5: replay.beatmapMd5, ...(after ? { after } : {}) }) as { items: LibraryOpenMap[]; next?: LibraryLocationCursor };
      check();
      if (!Array.isArray(page.items) || page.items.length > 8 || (page.next !== undefined &&
          (!cursor(page.next) || !page.items.length || JSON.stringify(page.next) === JSON.stringify(after))))
        throw new Error("Invalid selected map location page");
      for (const candidate of page.items) {
        if (++attempted > 64) throw new Error("Selected map location attempt limit reached");
        if(reread?.map&&!sameMap(reread.map,candidate))continue;
        try {
          this.deps.observeMap?.(candidate);
          const map = await this.deps.resources.request("prepare-map", { sessionId: entry.sessionId, candidate }) as PreparedMap;
          if(reread&&(!map.ticket||!sameMap(candidate,map.ticket)||candidate.generation!==map.ticket.generation))
            throw new Error("Selected map resource changed");
          check(); return verify(map);
        } catch (error) { if(reread)throw error;lastError = error; check(); }
      }
      after = page.next;
      if(!after)break;
    }
    const priorMap=reread?.map as LibraryOpenMap|undefined;
    if(!reread || priorMap?.kind==="lazer"){
      // A stale publication can reread its original, still-current native chart. It may not discover a replacement.
      const candidate=priorMap ? singleNativeMap(await this.deps.metadata("prepare-map",{md5:replay.beatmapMd5,cachedNativeOnly:true}),replay.beatmapMd5) :
        await resolveNative();
      check();
      if(priorMap && !candidate)throw new Error("Selected native chart is no longer available");
      if(candidate){
        if(priorMap && (!sameMap(priorMap,candidate) || priorMap.generation!==candidate.generation))
          throw new Error("Selected native chart changed during preparation");
        return this.prepareNativeMap(entry, candidate, check);
      }
    }
    if (!replay.nativeMap && attempted === 0) throw new LibraryExactMapUnavailableError(replayId, replay.beatmapMd5);
    throw lastError ?? new Error("Exact beatmap could not be verified");
  }
  private current(requestId: string): Entry {
    const entry = this.entries.get(requestId);
    if (this.closed || !entry?.ready || !entry.sessionId || entry.controller.signal.aborted) throw new Error("Library resource session expired");
    return entry;
  }
  async transfer(requestId: string, kind: "replay" | "map" | "asset", name?: string): Promise<LibraryResourceTransfer> {
    const entry = this.current(requestId);
    const result = await this.deps.resources.request("transfer", { sessionId: entry.sessionId, kind, ...(name !== undefined ? { name } : {}) });
    if (this.current(requestId) !== entry) throw new Error("Library resource session expired");
    return result as LibraryResourceTransfer;
  }
  async chunk(requestId: string, transferId: string, offset: number): Promise<LibraryResourceChunk> {
    const entry = this.current(requestId);
    const result = await this.deps.resources.request("chunk", { sessionId: entry.sessionId, transferId, offset });
    if (this.current(requestId) !== entry) throw new Error("Library resource session expired");
    return result as LibraryResourceChunk;
  }
  private releaseAttempt(entry: Entry): Promise<void> {
    const sessionId = entry.sessionId; entry.sessionId = undefined; entry.ready = false;
    if (sessionId) entry.release = this.deps.resources.request("release", { sessionId }).then(() => undefined);
    return entry.release ?? Promise.resolve();
  }
  release(requestId: string): Promise<void> {
    const entry = this.entries.get(requestId); if (!entry) return Promise.resolve();
    this.entries.delete(requestId); entry.controller.abort(); return this.releaseAttempt(entry);
  }
  async releaseDocument(): Promise<void> {
    const results = await Promise.allSettled([...this.entries.keys()].map(id => this.release(id)));
    const failed = results.find(result => result.status === "rejected"); if (failed?.status === "rejected") throw failed.reason;
  }
  /** Ends a finished job without closing its helper (warm engines step 3, 17 December 2026): releases every session,
   * waits for this opener's operations, then hands the helper back through the resources' recycle. A failed release, or
   * resources that cannot recycle, close the helper as close() does; a native drain error still rejects, after that. */
  recycle(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      const entries = [...this.entries.values()]; this.entries.clear();
      for (const entry of entries) entry.controller.abort();
      this.closing = (async () => {
        const released = await Promise.allSettled(entries.map(entry => this.releaseAttempt(entry)));
        const drained = await Promise.allSettled([...this.operations]);
        const drain = [...released, ...drained].find(result => result.status === "rejected" && result.reason instanceof LibraryNativeDrainError);
        const recycle = this.deps.resources.recycle;
        if (!drain && recycle && released.every(result => result.status === "fulfilled")) { await recycle.call(this.deps.resources); return; }
        await this.deps.resources.close();
        if (drain?.status === "rejected") throw drain.reason;
      })();
    }
    return this.closing;
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      // The utility close aborts all of its sessions. Do not enqueue individual releases and
      // immediately close their channel before those requests have even been posted.
      for (const entry of this.entries.values()) { entry.controller.abort(); entry.sessionId = undefined; entry.ready = false; }
      this.entries.clear();
      this.closing = (async () => {
        const draining=Promise.allSettled([...this.operations]).then(results=>{
          for(const item of results)if(item.status==="rejected" && item.reason instanceof LibraryNativeDrainError)throw item.reason;
        });
        const results = await Promise.allSettled([this.deps.resources.close(), draining]);
        const failed = results.find(result => result.status === "rejected"); if (failed?.status === "rejected") throw failed.reason;
      })();
    }
    return this.closing;
  }
}
