import type { DatabaseSync } from "node:sqlite";
import type { LibraryScoreSubmission } from "../../../../shared/library-query";
import { validatedContentIdentity } from "./library-content-identity";

const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const sha256=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
function json(value:unknown):Record<string,unknown>|undefined {
  if(typeof value!=="string")return;
  try{const parsed:unknown=JSON.parse(value);return record(parsed)?parsed:undefined;}catch{return;}
}
function scoreId(value:unknown):string|undefined {
  if(value==="0"||value==="-1")return "0";
  if(typeof value==="string"&&/^[1-9][0-9]{0,18}$/.test(value)&&(value.length<19||value<="9223372036854775807"))return value;
  return undefined;
}

/** Compare only identifiers in the same score namespace. A no-ID export can
 * coexist with a submitted copy. Its zero never overwrites a recorded positive. */
export function libraryScoreSubmission(observations:Iterable<Record<string,unknown>>):LibraryScoreSubmission {
  const positives=new Map<"legacy"|"online",string>();
  let offline=false,conflict=false;
  const collect=(namespace:"legacy"|"online",raw:unknown)=>{
    const id=scoreId(raw);
    if(id&&id!=="0"){
      if(positives.has(namespace)&&positives.get(namespace)!==id)conflict=true;
      positives.set(namespace,id);
    }
    return id;
  };
  for(const row of observations){
    const metadata=json(row.metadata);
    if(!metadata)continue;
    if(row.kind==="stable"&&record(metadata.savedScore)&&sha256(row.source_key)&&metadata.savedScore.sourceKey===row.source_key)
      offline=collect("legacy",metadata.savedScore.onlineId)==="0"||offline;
    const native=row.native_override===1?{legacyOnlineScoreId:row.legacy_id,onlineScoreId:row.online_id}:
      record(metadata.nativeScore)&&typeof row.source_key==="string"&&metadata.nativeScore.id===row.source_key&&sha256(metadata.schemaFingerprint)?metadata.nativeScore:undefined;
    if(row.kind==="lazer"&&native){
      const legacy=collect("legacy",native.legacyOnlineScoreId),modern=collect("online",native.onlineScoreId);
      offline=(legacy==="0"&&modern==="0")||offline;
    }
    const hash=row.sha256;
    if(!sha256(hash))continue;
    const replay=metadata.replaySubmission;
    if(record(replay)&&replay.version===1&&replay.replaySha256===hash&&(replay.format==="stable"||replay.format==="lazer")){
      const legacy=collect("legacy",replay.legacyOnlineScoreId),modern=replay.format==="lazer"?collect("online",replay.onlineScoreId):undefined;
      offline=(legacy==="0"&&(replay.format==="stable"||modern==="0"))||offline;
    }
    for(const certificate of [metadata.contentIdentity,json(row.certificate)]){
      if(certificate){
        const proof=validatedContentIdentity({...metadata,contentIdentity:certificate},hash);
        if(proof)collect("legacy",proof.onlineScoreId);
      }
    }
    if(conflict)return "unknown";
  }
  return positives.size?"online":offline?"offline":"unknown";
}

/** Only known results occupy the sparse index. An empty result is meaningful
 * after the saved cursor reaches the end; query readers check that boundary. */
export class LibraryScoreSubmissionIndex {
  static migrate(db:DatabaseSync):void {
    db.exec(`CREATE TABLE query_score_submission(replay_id TEXT PRIMARY KEY REFERENCES replays(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('online','offline'))) WITHOUT ROWID;
      CREATE INDEX query_score_submission_by_state ON query_score_submission(state,replay_id);
      CREATE TABLE query_score_native_submission(source_id TEXT NOT NULL,source_key TEXT NOT NULL,retained_sha256 TEXT NOT NULL,
        legacy_id TEXT,online_id TEXT,PRIMARY KEY(source_id,source_key),FOREIGN KEY(source_id,source_key)
        REFERENCES locations(source_id,source_key) ON DELETE CASCADE) WITHOUT ROWID;
      CREATE TABLE query_score_submission_progress(id INTEGER PRIMARY KEY CHECK(id=1),after_id TEXT NOT NULL,complete INTEGER NOT NULL,verified INTEGER NOT NULL);
      INSERT INTO query_score_submission_progress VALUES(1,'',NOT EXISTS(SELECT 1 FROM replays),0);
      PRAGMA user_version=30;`);
  }
  private readonly observations;
  private readonly remove;
  private readonly upsert;
  constructor(private readonly db:DatabaseSync){
    this.observations=db.prepare(`SELECT s.kind,l.source_key,l.sha256,l.metadata,c.payload AS certificate,
      o.source_id IS NOT NULL AS native_override,o.legacy_id,o.online_id FROM locations l
      JOIN sources s ON s.id=l.source_id AND s.enabled=1 AND s.configured=1
      JOIN replays r ON r.id=l.replay_id AND r.merged_into IS NULL
      LEFT JOIN query_score_native_submission o ON o.source_id=l.source_id AND o.source_key=l.source_key AND o.retained_sha256=l.sha256
      LEFT JOIN content_identity_certificates c ON c.sha256=l.sha256 WHERE l.replay_id=?`);
    this.remove=db.prepare("DELETE FROM query_score_submission WHERE replay_id=?");
    this.upsert=db.prepare(`INSERT INTO query_score_submission(replay_id,state) VALUES(?,?)
      ON CONFLICT(replay_id) DO UPDATE SET state=excluded.state WHERE state<>excluded.state`);
  }
  refresh(id:string):void {
    const state=libraryScoreSubmission(this.observations.iterate(id));
    if(state==="unknown")this.remove.run(id);else this.upsert.run(id,state);
  }
  /** The Store preserves verified replay metadata after a file read fails. Its
   * separately verified Realm row may already have new IDs. Keep only those
   * two fields alongside the retained file without growing its bounded JSON. */
  static observeNative(db:DatabaseSync,sourceId:string,sourceKey:string,retainedHash:string|undefined,metadata:Record<string,unknown>):boolean {
    if(!retainedHash)return db.prepare("DELETE FROM query_score_native_submission WHERE source_id=? AND source_key=?").run(sourceId,sourceKey).changes!==0;
    const native=metadata.nativeScore;
    if(!record(native)||native.id!==sourceKey||!sha256(metadata.schemaFingerprint))return false;
    return db.prepare(`INSERT INTO query_score_native_submission(source_id,source_key,retained_sha256,legacy_id,online_id) VALUES(?,?,?,?,?)
      ON CONFLICT(source_id,source_key) DO UPDATE SET retained_sha256=excluded.retained_sha256,legacy_id=excluded.legacy_id,online_id=excluded.online_id
      WHERE retained_sha256 IS NOT excluded.retained_sha256 OR legacy_id IS NOT excluded.legacy_id OR online_id IS NOT excluded.online_id`)
      .run(sourceId,sourceKey,retainedHash,scoreId(native.legacyOnlineScoreId)??null,scoreId(native.onlineScoreId)??null).changes!==0;
  }
  pending():boolean{return this.db.prepare("SELECT complete FROM query_score_submission_progress WHERE id=1").get()?.complete===0;}
  advance():{updated:number;pending:boolean} {
    const after=this.db.prepare("SELECT after_id FROM query_score_submission_progress WHERE id=1").get()?.after_id;
    const rows=this.db.prepare("SELECT id FROM replays WHERE id>? ORDER BY id LIMIT 65").all(String(after));
    const more=rows.length>64;if(more)rows.pop();
    for(const row of rows)this.refresh(String(row.id));
    this.db.prepare("UPDATE query_score_submission_progress SET after_id=?,complete=?,verified=verified+? WHERE id=1")
      .run(rows.length?String(rows[rows.length-1].id):String(after),Number(!more),rows.length);
    // Before completion no submission reader can publish a partial population.
    if(!more)this.db.exec("UPDATE query_projection_state SET revision=revision+1 WHERE id=1");
    return{updated:rows.length,pending:more};
  }
}
