import { createHash } from "crypto";
import { lstatSync, realpathSync } from "fs";
import { join, resolve } from "path";
import type { DatabaseSync } from "node:sqlite";
import type { LibraryOpenMap } from "./library-store";
import type { LazerSourceInspection } from "./sources/lazer-source";
import { legacyMapFailure } from "./library-preparation-store";

interface Epoch {revision:number;stamp:string;token:string;generation:string;missing:string[]}
export interface NativeMapSource {id:string;directory:string;revision:number;stamp:string}
const key=(id:string)=>"native-map-catalogue-v1:"+id;
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
type FailureCursor={reason:string;replayId:string};
/** A cheap local-file invalidation hint. The native helper owns the guarded declaration token;
 * byte consumers independently verify the managed SHA and replay MD5. */
function sourceStamp(directory:string):string|undefined {
  const path=join(directory,"client.realm");
  try {
    const s=lstatSync(path,{bigint:true});
    if(!s.isFile()||s.isSymbolicLink()||realpathSync.native(path).toLowerCase()!==resolve(path).toLowerCase())return undefined;
    return [s.dev,s.ino,s.size,s.birthtimeNs,s.ctimeNs,s.mtimeNs].join(":");
  } catch(error) {
    if(["ENOENT","ENOTDIR"].includes(String((error as NodeJS.ErrnoException).code)))return undefined;
    throw error;
  }
}
export interface NativeMapMemo {items:LibraryOpenMap[]}
export class NativeMapLookupError extends Error {
  constructor(status:string,readonly chartSpecific:boolean){super("Native chart lookup: "+status);}
}
/** Positive declarations use ordinary durable map tickets. Only a bounded list of definitive
 * misses for the current native epoch is retained in the app-owned settings table. */
export class LibraryNativeMapCatalogue {
  private trackingFailures=false;
  constructor(private readonly db:DatabaseSync,private readonly transaction:<T>(work:()=>T)=>T,
    private readonly retire:(id:string,generation:string)=>void,private readonly changed:()=>void) {}
  private epoch(id:string):Epoch|undefined {
    const row=this.db.prepare("SELECT value FROM settings WHERE key=?").get(key(id));
    if(!row)return undefined;
    const value:Epoch=JSON.parse(String(row.value));
    if(!Number.isSafeInteger(value.revision)||typeof value.stamp!=="string"||
      ![value.token,value.generation].every(s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s))||
      !Array.isArray(value.missing)||value.missing.length>256||value.missing.some(s=>typeof s!=="string"||!/^[a-f0-9]{32}$/.test(s)))throw Error("Invalid native map cache epoch");
    return value;
  }
  source(id:string):NativeMapSource|undefined {
    const row=this.db.prepare("SELECT directory,config_revision FROM sources WHERE id=? AND kind='lazer' AND enabled=1 AND configured=1").get(id);
    if(!row)return undefined;
    const directory=String(row.directory),stamp=sourceStamp(directory);
    return stamp?{id,directory,revision:Number(row.config_revision),stamp}:undefined;
  }
  private current(source:NativeMapSource,epoch?:Epoch):epoch is Epoch {
    return !!epoch&&epoch.revision===source.revision&&epoch.stamp===source.stamp;
  }
  hasIndexedPositive(id:string,md5:string):boolean {
    return !!this.db.prepare(`SELECT 1 FROM maps m JOIN map_scans g ON g.source_id=m.source_id AND g.current_generation=m.generation
      JOIN sources s ON s.id=m.source_id WHERE m.source_id=? AND m.md5=? AND s.kind='lazer' AND s.enabled=1 AND s.configured=1 LIMIT 1`).get(id,md5);
  }
  private discard(id:string,epoch:Epoch):void {
    const retired=this.db.prepare("UPDATE map_scans SET current_generation=NULL WHERE source_id=? AND current_generation=?").run(id,epoch.generation);
    if(retired.changes){this.retire(id,epoch.generation);this.changed();}
    this.db.prepare("DELETE FROM settings WHERE key=?").run(key(id));
  }
  /** Call on observed file/config changes, including disappearance. No source is opened at startup. */
  synchronize(id:string,source:NativeMapSource|undefined):void {
    const epoch=this.epoch(id);
    if(epoch&&(!source||!this.current(source,epoch)))this.transaction(()=>this.discard(id,epoch));
  }
  cached(source:NativeMapSource,md5:string):NativeMapMemo|undefined {
    const epoch=this.epoch(source.id);
    if(!this.current(source,epoch))return undefined;
    if(epoch.missing.includes(md5))return {items:[]};
    const row=this.db.prepare(`SELECT m.source_key,m.locator,m.metadata FROM maps m JOIN map_scans g
      ON g.source_id=m.source_id AND g.current_generation=m.generation WHERE m.source_id=? AND m.generation=? AND m.md5=? AND m.state='unverified' LIMIT 1`)
      .get(source.id,epoch.generation,md5);
    if(!row)return undefined;
    const metadata=JSON.parse(String(row.metadata));
    return {items:[{kind:"lazer",sourceId:source.id,directory:source.directory,sourceConfigRevision:source.revision,generation:epoch.generation,
      sourceKey:String(row.source_key),md5,locator:String(row.locator),metadata}]};
  }
  /** Walk only the failed portion of the existing queue index. The page boundary never
   * splits the P/S requests for one replay and reason. Score failures do not trigger probes. */
  failurePage(after?:FailureCursor,includeResourceDigestFailure=false):{hashes:string[];next?:FailureCursor;entries?:{md5:string;after:FailureCursor;mapReadFailed:boolean}[]} {
    const rows=this.db.prepare(`WITH page AS MATERIALIZED (
      SELECT reason,replay_id,stage,error FROM analysis_requests INDEXED BY analysis_requests_queue
      WHERE state='failed' AND (reason,replay_id)>(?,?) ORDER BY reason,replay_id LIMIT 33)
      SELECT a.reason,a.replay_id,a.stage,a.error,CASE WHEN r.merged_into IS NULL
        AND NOT EXISTS(SELECT 1 FROM deleted_replays d WHERE d.replay_id=r.id)
        AND EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=r.id AND s.enabled=1 AND s.configured=1)
        THEN q.map_identity END map_identity FROM page a JOIN replays r ON r.id=a.replay_id
      LEFT JOIN query_projection q ON q.id=a.replay_id ORDER BY a.reason,a.replay_id`).all(after?.reason??"",after?.replayId??"");
    let next:FailureCursor|undefined;
    if(rows.length===33){
      const boundary=rows[32];rows.pop();
      while(rows.length&&rows[rows.length-1].reason===boundary.reason&&rows[rows.length-1].replay_id===boundary.replay_id)rows.pop();
      const tail=rows[rows.length-1];next={reason:String(tail.reason),replayId:String(tail.replay_id)};
    }
    const hashes=new Set<string>(),entries:{md5:string;after:FailureCursor;mapReadFailed:boolean}[]=[];
    for(const r of rows)if((r.stage==="P"||r.stage==="S")&&(legacyMapFailure(r.stage,r.error)||
      includeResourceDigestFailure&&r.stage==="S"&&r.error==="Library resource digest disagrees with selected source evidence")&&
      typeof r.map_identity==="string"&&/^[a-f0-9]{32}$/.test(r.map_identity)){
      hashes.add(r.map_identity);
      if(includeResourceDigestFailure)entries.push({md5:r.map_identity,after:{reason:String(r.reason),replayId:String(r.replay_id)},
        mapReadFailed:typeof r.error==="string"&&(r.error.startsWith("Exact library map is unavailable for performance calculation")||
          r.stage==="S"&&/^(?:ENOENT|ENOTDIR): [^\r\n]+\.osu'/i.test(r.error))});
    }
    return {hashes:[...hashes],next,...(includeResourceDigestFailure?{entries}:{})};
  }
  private failureRevision():string {
    if(!this.trackingFailures){
      // Installed only for a configured source's first completed scan. Ordinary successful
      // jobs do not change this watermark. Existing failed rows are covered by the first pass.
      const bump="INSERT INTO settings VALUES('native-map-failure-revision',1) ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1;";
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS native_map_failed_insert AFTER INSERT ON analysis_requests
        WHEN NEW.state='failed' AND NEW.stage IN ('P','S') BEGIN ${bump} END;
        CREATE TRIGGER IF NOT EXISTS native_map_failed_update AFTER UPDATE OF state,error,generation ON analysis_requests
        WHEN NEW.state='failed' AND NEW.stage IN ('P','S') AND (OLD.state<>NEW.state OR OLD.error IS NOT NEW.error OR OLD.generation<>NEW.generation)
        BEGIN ${bump} END;`);
      this.trackingFailures=true;
    }
    return String(this.db.prepare("SELECT value FROM settings WHERE key='native-map-failure-revision'").get()?.value??"0");
  }
  recoveryProgress(source:NativeMapSource):{done:boolean;failureRevision:string;after?:FailureCursor;chartError?:string} {
    const failureRevision=this.failureRevision();
    const data=this.db.prepare("SELECT value FROM settings WHERE key=?").get(key(source.id)+":failed");
    if(data){
      const value=JSON.parse(String(data.value));
      if(value.revision===source.revision&&value.stamp===source.stamp){
        if(typeof value.reason==="string"&&typeof value.replayId==="string"&&typeof value.failureRevision==="string")
          return{done:false,after:{reason:value.reason,replayId:value.replayId},failureRevision:value.failureRevision,
            chartError:typeof value.chartError==="string"?value.chartError.slice(0,512):undefined};
        if(value.complete===true&&value.failureRevision===failureRevision)return{done:true,failureRevision};
      }
    }
    return{done:false,failureRevision};
  }
  finishRecovery(source:NativeMapSource,failureRevision:string,next?:FailureCursor,chartError?:string):void {
    const now=this.source(source.id);
    if(!now||now.revision!==source.revision||now.stamp!==source.stamp)throw Error("Native map source changed");
    this.db.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(key(source.id)+":failed",JSON.stringify({...next,complete:!next&&!chartError,chartError,failureRevision,revision:source.revision,stamp:source.stamp}));
  }
  record(source:NativeMapSource,md5:string,result:LazerSourceInspection):NativeMapMemo {
    const token=result.cursorToken;
    if(!result.ok&&result.status!=="map-missing"){
      const stamped=[token,result.schemaFingerprint].every(value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value));
      const exact=stamped&&result.sampleOnly===false&&result.scores?.length===0&&result.errors?.length===0;
      throw new NativeMapLookupError(result.status,exact&&["map-ambiguous","resource-limit"].includes(result.status));
    }
    if(!token||!/^[a-f0-9]{64}$/.test(token)||!result.schemaFingerprint||!/^[a-f0-9]{64}$/.test(result.schemaFingerprint))throw Error("Native map epoch unavailable");
    const missing=!result.ok&&result.status==="map-missing";
    let chart:{sha:string;path:string}|undefined;
    if(!missing){
      const resource=result.resolvedMap?.beatmap;
      if(!resource||!["unverified","available"].includes(resource.status))throw new NativeMapLookupError(resource?.status??"invalid",true);
      const sha=resource.sha256,path=resource.path;
      if(!sha||!/^[a-f0-9]{64}$/.test(sha)||resource.md5!==md5||!path||
        path.toLowerCase()!==join(source.directory,"files",sha[0],sha.slice(0,2),sha).toLowerCase())throw Error("Invalid managed chart declaration");
      chart={sha,path};
    }
    return this.transaction(()=>{
      const current=this.source(source.id);
      if(!current||current.revision!==source.revision||current.stamp!==source.stamp)throw Error("Native map source changed");
      let epoch=this.epoch(source.id);
      if(!this.current(source,epoch)||epoch.token!==token) {
        if(epoch)this.discard(source.id,epoch);
        epoch={revision:source.revision,stamp:source.stamp,token,generation:digest(JSON.stringify([source.id,source.revision,source.stamp,token])),missing:[]};
      }
      const rowKey=key(source.id);
      if(!chart){epoch.missing=epoch.missing.filter(hash=>hash!==md5).slice(-255);epoch.missing.push(md5);}
      else {
        const {sha,path}=chart,sourceKey="map:"+md5+":"+sha;
        this.db.prepare(`INSERT INTO map_scans(source_id,current_generation) VALUES(?,?)
          ON CONFLICT(source_id) DO UPDATE SET current_generation=excluded.current_generation WHERE current_generation IS NOT excluded.current_generation`)
          .run(source.id,epoch.generation);
        const metadata:Record<string,unknown>={nativeMapSha256:sha,nativeMapToken:token};
        const observed=result.resolvedMap?.mapMetadata;
        if(observed)for(const field of ["title","artist","difficultyName","mapper"] as const){
          const value=observed[field];if(value===null||typeof value==="string"&&Buffer.byteLength(value)<=4096)metadata[field]=value;
        }
        const written=this.db.prepare(`INSERT INTO maps(source_id,generation,source_key,md5,locator,state,metadata)
          VALUES(?,?,?,?,?,'unverified',?) ON CONFLICT(source_id,generation,source_key) DO NOTHING`)
          .run(source.id,epoch.generation,sourceKey,md5,path,JSON.stringify(metadata));
        if(written.changes)this.changed();
      }
      this.db.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(rowKey,JSON.stringify(epoch));
      return this.cached(source,md5)??{items:[]};
    });
  }
  /** Stable tickets have no catalogue-owned key. Native tickets must still belong to the same
   * enabled source and current Realm before committing any verified bytes. */
  ticketCurrent(id:string,generation:string,sourceKey:string,sha?:string,requireSha=false):boolean {
    if(!sourceKey.startsWith("map:")||!/^map:[a-f0-9]{32}:[a-f0-9]{64}$/.test(sourceKey))return true;
    const epoch=this.epoch(id);
    if(!epoch)return !this.db.prepare("SELECT 1 FROM sources WHERE id=? AND kind='lazer'").get(id);
    const source=this.source(id);
    return !!source&&this.current(source,epoch)&&generation===epoch.generation&&(!requireSha&&!sha||!!sha&&sourceKey.endsWith(":"+sha));
  }
}
