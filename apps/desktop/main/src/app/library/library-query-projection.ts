import type { DatabaseSync } from "node:sqlite";
import { LIBRARY_SORTS } from "../../../../shared/library-query";
import { LibraryQueryInvalidation, LibraryQueryInvalidationPage, LibraryQueryInvalidationScope, readLibraryMapSemanticPage } from "./library-query-invalidation";
import { LIBRARY_INCIDENT_QUERY_REVISION } from "./library-incidents-target";
import type { LibraryMetricResult, LibraryMetricTargetInput } from "../../../../shared/replay-library-metrics";
import { LIBRARY_NUMERIC_PROJECTION_VERSION } from "../../../../shared/library-analysis";
import { LIBRARY_QUERY_ALGORITHM_SOURCE_REVISION } from "../../../../shared/library-incident-semantic-revision";
import { libraryKnownNonstandardSql, libraryRecordedCompletionSql, libraryRecordingClientSql, libraryStablePerfectSql } from "./library-recorded-evidence";
import { COMBO, libraryComboEvidence } from "./library-combo-evidence";
import { libraryOutcomeEvidence } from "./library-outcome-evidence";
import { LibraryScoreSubmissionIndex } from "./library-score-submission";
import { STABLE_RELAX_SCORE_REASON } from "./library-performance-versions";
import { libraryRxClockCertificate } from "../../../../shared/replay-library-metrics";
import { LIBRARY_TIMELINE_PROJECTION_VERSION } from "../../../../shared/library-analysis";
import { PERFORMANCE_ENGINE_VERSION } from "@rewind/osu-performance/protocol";
import { libraryTimelineTarget } from "./library-timeline-target";

const slots = { h: "source-score", m: "source-map", p: "calculated-map", a: "aggregate-pp", n: "numerical", t: "timeline-pp", f: "fc-pp" };
const scalar = (slot: string, key: string) => `CASE WHEN json_extract(${slot},'$.fields.${key}.state')='known' THEN json_extract(${slot},'$.fields.${key}.value') END`;
const number = (slot: string, key: string) => `CASE WHEN json_type(${slot},'$.fields.${key}.value') IN ('integer','real') THEN ${scalar(slot, key)} END`;
function stableRelaxEarnedPp(n:unknown,t:unknown,nKey:unknown,tKey:unknown,nVersion:unknown,tVersion:unknown,mapMd5:unknown,aggregate:unknown):number|null {
  if(typeof n!=="string"||typeof t!=="string"||typeof nKey!=="string"||nVersion!==LIBRARY_NUMERIC_PROJECTION_VERSION||
    tVersion!==LIBRARY_TIMELINE_PROJECTION_VERSION)return null;
  const numerical=JSON.parse(n) as LibraryMetricResult,timeline=JSON.parse(t) as LibraryMetricResult;
  const source=numerical?.provenance,proof=timeline?.provenance,pp=timeline?.fields?.pp,outcome=numerical?.fields?.completion;
  const expected=typeof aggregate==="string"?(JSON.parse(aggregate) as LibraryMetricResult)?.provenance:undefined;
  if(!source||!proof||pp?.state!=="known"||typeof pp.value!=="number"||!Number.isFinite(pp.value)||pp.value<0||
    outcome?.state!=="known"||outcome.value!=="passed"||source.scoreOrigin!=="reconstructed"||proof.scoreOrigin!=="reconstructed"||
    source.ruleset!=="stable"||proof.ruleset!=="stable"||source.projectionVersion!==nVersion||proof.projectionVersion!==tVersion||
    proof.engineVersion!==PERFORMANCE_ENGINE_VERSION||source.completionEvidence!=="source-domain-coverage-v1"||
    ![source.replaySha256,source.mapSha256].every(v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v))||
    typeof source.mapMd5!=="string"||!/^[a-f0-9]{32}$/.test(source.mapMd5)||typeof mapMd5==="string"&&source.mapMd5!==mapMd5.toLowerCase()||
    ["replaySha256","mapSha256","mapMd5"].some(key=>source[key]!==proof[key]||expected?.[key]!==undefined&&source[key]!==expected[key])||
    proof.rate!==undefined&&proof.rate!==source.rate)return null;
  const target={replayId:"",slot:"numerical" as const,stage:"S" as const,producerVersion:nVersion,inputKey:nKey};
  const dependent=libraryTimelineTarget(target);
  if(dependent.inputKey!==tKey)return null;
  if(source.coverageQualified===true&&proof.coverageQualified===true)return pp.value;
  const numericalProof=libraryRxClockCertificate(target,numerical),timelineProof=libraryRxClockCertificate(dependent,timeline);
  return numericalProof?.outcome&&numericalProof.performance&&timelineProof?.outcome&&timelineProof.performance?pp.value:null;
}
export const libraryCompleteBreakEvidenceSql = (slot:string):string => `(json_extract(${slot},'$.provenance.completeBreakEvidence')=1 AND ${number(slot,"comboLosses")}>=0 AND
  (json_extract(${slot},'$.provenance.ruleset') IN ('lazer','lazer-classic') OR ${number(slot,"sliderBreaks")}>=0))`;
const numericalSlot="stage='S' AND slot='numerical'";
const commonFcPayload=`${numericalSlot} AND json_valid(payload) AND json_extract(payload,'$.fields.fc.value')=1
  AND json_extract(payload,'$.fields.comboLosses.value')=0`;

// The same bound observations are used for a newly indexed play and an older
// row being read during repair. Unavailable locations may retain verified data.
const observations=(id:string)=>`(SELECT json_group_array(json_object('metadata',l.metadata,'sha256',l.sha256))
  FROM locations l JOIN sources s ON s.id=l.source_id
  WHERE l.replay_id=${id} AND s.enabled=1 AND s.configured=1)`;
// Only a displayed failed play needs the distinction between a saved failure
// signal and a certified numerical failure. Keep metadata out of list rows.
export const libraryObservedFailureSql=`SELECT library_outcome_evidence(NULL,NULL,NULL,NULL,?,NULL,${observations("?")}) AS outcome`;

export const resolvedCompletionSql=(outcome:string,combo:string)=>`CASE ${outcome}
  WHEN 'conflict' THEN NULL WHEN 'pending' THEN NULL WHEN 'failed' THEN 'failed' WHEN 'passed' THEN 'passed'
  ELSE CASE WHEN ${combo}>0 THEN 'passed' END END`;
export const resolvedComboSql=(outcome:string,combo:string)=>`CASE ${outcome}
  WHEN 'conflict' THEN ${COMBO.conflict} WHEN 'pending' THEN NULL WHEN 'failed' THEN ${COMBO.failed} ELSE ${combo} END`;

/** A stale projection is read through the same classifier as the normal writer.
 * Only exact target/result joins participate, including retained metric owners. */
export function libraryCurrentComboSql(id:string,mapMd5:string,contentOwners:boolean,
  indexedPayloads=false,indexedTargets=false,positiveOnly=false,cache=false):string {
  return currentEvidenceSql("combo",id,mapMd5,contentOwners,indexedPayloads,indexedTargets,positiveOnly,cache);
}
export function libraryCurrentOutcomeSql(id:string,mapMd5:string,contentOwners:boolean,cache:boolean):string {
  return currentEvidenceSql("outcome",id,mapMd5,contentOwners,false,false,false,cache);
}
function currentEvidenceSql(kind:"combo"|"outcome",id:string,mapMd5:string,contentOwners:boolean,
  indexedPayloads:boolean,indexedTargets:boolean,positiveOnly:boolean,cache:boolean):string {
  const owner=contentOwners?`coalesce((SELECT owner_id FROM content_identity_metric_owners WHERE replay_id=${id}),${id})`:id;
  const target=(alias:string,stage:string,slot:string,replay:string,index="")=>
    `LEFT JOIN metric_targets ${alias}${index} ON ${alias}.replay_id=${replay} AND ${alias}.stage='${stage}' AND ${alias}.slot='${slot}'`;
  const result=(alias:string,t:string)=>`LEFT JOIN metric_results ${alias} ON ${alias}.replay_id=${t}.replay_id AND ${alias}.slot=${t}.slot
    AND ${alias}.stage=${t}.stage AND ${alias}.producer_version=${t}.producer_version AND ${alias}.input_key=${t}.input_key`;
  const keys="replay_id=t.replay_id AND input_key=t.input_key AND producer_version=t.producer_version";
  const payload=indexedPayloads?`coalesce((SELECT payload FROM metric_results INDEXED BY query_v2_fc_payloads WHERE ${keys} AND ${commonFcPayload}),n.payload)`:"n.payload";
  const classify=kind==="outcome"
    ? `library_outcome_evidence(h.payload,n.payload,t.producer_version,p.payload,${mapMd5},r.metadata,${observations(id)})`
    : `library_combo_evidence(h.payload,${payload},t.producer_version,p.payload,${libraryStablePerfectSql(id,"r.metadata")},${mapMd5})`;
  const classifier=cache?`library_remember_${kind}(${id},${classify})`:classify;
  // With neither a score nor a current reconstruction no positive tier is possible.
  const lookup=`(SELECT ${positiveOnly?`CASE WHEN h.payload IS NOT NULL OR t.producer_version='${LIBRARY_NUMERIC_PROJECTION_VERSION}' THEN ${classifier} END`:classifier}
    FROM replays r ${target("ht","H","source-score",id)} ${result("h","ht")}
    ${target("t","S","numerical",owner,indexedTargets?" INDEXED BY query_v2_fc_targets":"")} ${result("n","t")}
    ${target("pt","P","calculated-map",owner)} ${result("p","pt")} WHERE r.id=${id})`;
  return cache?`coalesce(library_cached_${kind}(${id}),${lookup})`:lookup;
}
export const libraryRecordedPerfectComboSql = (h:string,p:string):string => `CASE WHEN ${number(h,"maxCombo")}>=0 AND ${number(p,"exactMapMaxCombo")}>0 THEN ${number(h,"maxCombo")}=${number(p,"exactMapMaxCombo")} END`;
const registeredPlayerFolds=new WeakSet<object>();
// A read-only legacy profile can coexist with eight-row upgrade turns. Reuse
// exact scalar proofs across the page, rail, facets and previews of one revision.
// This cache never contains payloads, filesystem objects or replay frames.
const comboCaches=new WeakMap<object,{stamp:string;values:Map<string,number>;outcomes:Map<string,string>}>();
export function libraryComboCacheStamp(db:Pick<DatabaseSync,"prepare">):string {
  const state=db.prepare("SELECT revision,total_changes() AS changes FROM query_projection_state WHERE id=1").get();
  return `${db.prepare("PRAGMA data_version").get()?.data_version}:${state?.changes}:${state?.revision}`;
}
export function prepareLibraryComboCache(db:Pick<DatabaseSync,"prepare">,stamp:string):boolean {
  const cache=comboCaches.get(db);
  if(!cache)return false;
  if(cache.stamp!==stamp){cache.values.clear();cache.outcomes.clear();cache.stamp=stamp;}
  return true;
}
/** Connection-local pure function; registration neither writes SQLite nor admits work. */
export function registerLibraryPlayerFold(db:Pick<DatabaseSync,"prepare">):void {
  const full=db as DatabaseSync;
  if(typeof full.function!=="function"||registeredPlayerFolds.has(db))return;
  full.function("library_player_fold",{deterministic:true},value=>typeof value==="string"?value.toLowerCase():null);
  full.function("library_combo_evidence",{deterministic:true},libraryComboEvidence);
  full.function("library_outcome_evidence",{deterministic:true},libraryOutcomeEvidence);
  const cache={stamp:"",values:new Map<string,number>(),outcomes:new Map<string,string>()};
  comboCaches.set(db,cache);
  full.function("library_cached_combo",id=>cache.values.get(String(id))??null);
  full.function("library_cached_outcome",id=>cache.outcomes.get(String(id))??null);
  full.function("library_remember_outcome",(id,evidence)=>{
    // A known absence must also short-circuit the next exact-payload lookup.
    const value=typeof evidence==="string"?evidence:"unknown";
    if(typeof id==="string" && id.length<=128){
      if(cache.outcomes.size>=65536)cache.outcomes.delete(cache.outcomes.keys().next().value as string);
      cache.outcomes.set(id,value);
    }
    return value;
  });
  full.function("library_remember_combo",(id,evidence)=>{
    const value=typeof evidence==="number"?evidence:-5;
    // Library IDs and the number of entries have explicit memory bounds.
    if(typeof id==="string" && id.length<=128){
      if(cache.values.size>=65536)cache.values.delete(cache.values.keys().next().value as string);
      cache.values.set(id,value);
    }
    return value;
  });
  full.function("library_stable_relax_pp",{deterministic:true},stableRelaxEarnedPp);
  registeredPlayerFolds.add(db);
}
export const LIBRARY_FILTER_EVIDENCE_REVISION="result-filter-evidence-v5";
/** Names remain exactly as recorded. Native account metadata is a fallback, not
 * a replacement for a retained replay/saved-score header's nonempty text name. */
export function libraryRecordedPlayerSql(metadata:string):string {
  return `coalesce(${["header.player","savedScore.header.player","nativeScore.player"].map(path=>
    `CASE WHEN json_type(${metadata},'$.${path}')='text' THEN nullif(json_extract(${metadata},'$.${path}'),'') END`).join(",")})`;
}
const coalesce = (...values: string[]) => `coalesce(${values.join(",")})`;
const legacyMods: [string, number][] = [["NF",1],["EZ",2],["TD",4],["HD",8],["HR",16],["SD",32],["DT",64],["RX",128],["HT",256],["NC",512],["FL",1024],["AT",2048],["SO",4096],["AP",8192],["PF",16384],["4K",32768],["5K",65536],["6K",131072],["7K",262144],["8K",524288],["FI",1048576],["RD",2097152],["CN",4194304],["TP",8388608],["9K",16777216],["CO",33554432],["1K",67108864],["3K",134217728],["2K",268435456],["V2",536870912],["MR",1073741824]];
const modTable = legacyMods.map(([mod,bit]) => `SELECT '${mod}' AS mod,${bit} AS bit`).join(" UNION ALL ");
function currentDisplayMapMetadataSql(mapMd5: string): string {
  return `(SELECT m.metadata FROM maps m
    JOIN map_scans g ON g.source_id=m.source_id AND g.current_generation=m.generation
    JOIN sources s ON s.id=m.source_id AND s.enabled=1 AND s.configured=1
    WHERE m.md5=${mapMd5}
    ORDER BY CASE WHEN s.kind='stable' THEN 0 ELSE 1 END,m.source_id,m.source_key LIMIT 1)`;
}
// The map a replay is indexed under (query_projection.map_identity), read from that replay's own metadata.
const replayMapIdentitySql=(alias:string):string=>`coalesce(json_extract(${alias}.metadata,'$.nativeScore.beatmap.md5'),json_extract(${alias}.metadata,'$.header.beatmapMD5'),json_extract(${alias}.metadata,'$.savedScore.header.beatmapMD5'))`;
// Only current scalar target/results participate. No replay frames, strip payload, cause data,
// admission API, filesystem or worker is available to this read-only adapter.
export const libraryQueryLegacyCte = `WITH current_metrics AS (
  SELECT t.replay_id,${Object.entries(slots).map(([alias,slot]) => `max(CASE WHEN t.slot='${slot}' THEN r.payload END) AS ${alias}`).join(",")},
    max(CASE WHEN t.slot='numerical' AND t.stage='S' THEN t.producer_version END) AS numerical_version,
    max(CASE WHEN t.slot='numerical' AND t.stage='S' THEN t.input_key END) AS numerical_key,
    max(CASE WHEN t.slot='timeline-pp' AND t.stage='S' THEN t.producer_version END) AS timeline_version,
    max(CASE WHEN t.slot='timeline-pp' AND t.stage='S' THEN t.input_key END) AS timeline_key
  FROM metric_targets t JOIN metric_results r ON r.replay_id=t.replay_id AND r.slot=t.slot AND r.stage=t.stage
    AND r.input_key=t.input_key AND r.producer_version=t.producer_version AND t.slot<>'incidents' GROUP BY t.replay_id
), indexed AS NOT MATERIALIZED (
  SELECT r.*,cm.h,cm.m,cm.p,cm.a,cm.n,cm.t,cm.f,cm.numerical_version,cm.numerical_key,cm.timeline_version,cm.timeline_key,
    coalesce(json_extract(r.metadata,'$.header'),json_extract(r.metadata,'$.savedScore.header'),'{}') AS header,
    ${currentDisplayMapMetadataSql(replayMapIdentitySql("r"))} AS map_metadata,
    coalesce((SELECT state FROM review_edits e WHERE e.replay_id=r.id ORDER BY sequence DESC LIMIT 1),'not-reviewed') AS review,
    (SELECT json_group_array(kind) FROM (SELECT DISTINCT s.kind FROM locations l JOIN sources s ON s.id=l.source_id
      WHERE l.replay_id=r.id AND s.enabled=1 AND s.configured=1 ORDER BY s.kind)) AS source_kinds,
    (SELECT json_group_array(collection_id) FROM (SELECT DISTINCT collection_id FROM memberships x JOIN collections k ON k.id=x.collection_id WHERE x.replay_id=r.id ORDER BY collection_id LIMIT 16)) AS collection_ids,
    (SELECT count(DISTINCT collection_id) FROM memberships x JOIN collections k ON k.id=x.collection_id WHERE x.replay_id=r.id) AS collection_count,
    ${replayMapIdentitySql("r")} AS map_identity,
    EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=r.id AND s.enabled=1 AND s.configured=1 AND l.available=1) AS available
  FROM replays r LEFT JOIN current_metrics cm ON cm.replay_id=r.id WHERE r.merged_into IS NULL
    AND EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=r.id AND s.enabled=1 AND s.configured=1)
), classified AS MATERIALIZED (
  SELECT indexed.id AS outcome_id,
    library_outcome_evidence(h,n,numerical_version,p,map_identity,indexed.metadata,${observations("indexed.id")}) AS outcome,
    library_combo_evidence(h,n,numerical_version,p,${libraryStablePerfectSql("indexed.id","indexed.metadata")},map_identity) AS combo_evidence
  FROM indexed
), extracted AS (
  SELECT indexed.*,
    nullif(coalesce(json_extract(map_metadata,'$.map.title'),json_extract(map_metadata,'$.title'),json_extract(metadata,'$.nativeScore.mapMetadata.title')),'') AS title,
    nullif(coalesce(json_extract(map_metadata,'$.map.artist'),json_extract(map_metadata,'$.artist'),json_extract(metadata,'$.nativeScore.mapMetadata.artist')),'') AS artist,
    nullif(coalesce(json_extract(map_metadata,'$.map.difficulty'),json_extract(map_metadata,'$.difficultyName'),json_extract(metadata,'$.nativeScore.mapMetadata.difficultyName')),'') AS difficulty,
    nullif(coalesce(json_extract(map_metadata,'$.map.creator'),json_extract(map_metadata,'$.mapper'),json_extract(metadata,'$.nativeScore.mapMetadata.mapper')),'') AS mapper,
    ${libraryRecordedPlayerSql("metadata")} AS player,
    ${libraryRecordingClientSql("indexed.id","indexed.metadata")} AS recording_client,
    ${libraryKnownNonstandardSql("indexed.id","indexed.metadata")} AS standard_excluded,
    ${libraryRecordedCompletionSql("h","n")} AS recorded_completion,
    library_player_fold(${libraryRecordedPlayerSql("metadata")}) AS player_folded,
    CASE WHEN ${libraryCompleteBreakEvidenceSql("n")} THEN 1 ELSE 0 END AS break_evidence,
    '${LIBRARY_FILTER_EVIDENCE_REVISION}' AS filter_evidence_revision,
    ${resolvedCompletionSql("outcome","combo_evidence")} AS completion,
    ${coalesce(number("h","accuracy"),number("n","accuracy"))}*100 AS acc,
    ${coalesce(number("h","maxCombo"),number("n","maxCombo"))} AS combo,
    ${coalesce(number("h","misses"),number("n","misses"))} AS miss,
    ${number("n","ur")} AS ur,${number("n","biasMs")} AS bias,${number("n","sliderBreaks")} AS slider_breaks,
    ${resolvedComboSql("outcome","combo_evidence")} AS full_combo,
    ${libraryRecordedPerfectComboSql("h","p")} AS perfect_combo,
    NULL AS incidents,${scalar("m","mapStatus")} AS status,
    ${coalesce(number("p","mapStars"),number("m","sourceMapStars"))} AS map_stars,
    ${number("t","peakPp")} AS peak,
    CASE WHEN CAST(coalesce(json_extract(metadata,'$.nativeScore.playedAtTicks'),json_extract(header,'$.playedAtTicks')) AS INTEGER)>0
      THEN (CAST(coalesce(json_extract(metadata,'$.nativeScore.playedAtTicks'),json_extract(header,'$.playedAtTicks')) AS INTEGER)-621355968000000000)/10000 END AS date,
    CASE WHEN json_type(metadata,'$.nativeScore.mods')='array' THEN
      CASE WHEN NOT EXISTS(SELECT 1 FROM json_each(metadata,'$.nativeScore.mods') WHERE type NOT IN ('text','object') OR (type='object' AND json_type(value,'$.acronym') IS NOT 'text'))
        THEN (SELECT json_group_array(mod) FROM (SELECT DISTINCT CASE WHEN type='text' THEN value ELSE json_extract(value,'$.acronym') END AS mod FROM json_each(metadata,'$.nativeScore.mods') ORDER BY mod)) END
      WHEN json_type(metadata,'$.nativeScore')='object' OR coalesce(json_extract(header,'$.nativeScoreInfo'),0)=1 OR coalesce(json_extract(header,'$.version'),0)>=30000000 THEN NULL
      WHEN json_type(header,'$.modsBitmask')='integer' AND json_extract(header,'$.modsBitmask') BETWEEN 0 AND 2147483647 THEN
        (SELECT json_group_array(mod) FROM (${modTable}) WHERE (json_extract(header,'$.modsBitmask') & bit)<>0
          AND NOT (mod='DT' AND (json_extract(header,'$.modsBitmask') & 512)<>0) AND NOT (mod='SD' AND (json_extract(header,'$.modsBitmask') & 16384)<>0)) END AS mods
  FROM indexed JOIN classified ON outcome_id=indexed.id
), jobs AS (
  SELECT j.replay_id,j.state,j.error FROM metric_jobs j JOIN metric_targets t ON t.replay_id=j.replay_id AND t.slot=j.slot
    AND t.stage=j.stage AND t.input_key=j.input_key AND t.producer_version=j.producer_version AND t.generation=j.generation WHERE j.stage='S'
  UNION ALL SELECT replay_id,state,error FROM analysis_requests WHERE stage='S' AND state IN ('queued','running','failed')
), projected AS (
  SELECT extracted.*,full_combo AS positive_fc,
    CASE WHEN completion='failed' THEN NULL
      WHEN json_extract(a,'$.fields.pp.reason')='${STABLE_RELAX_SCORE_REASON}' OR
        (json_extract(a,'$.fields.pp.state') IS NOT 'known' AND coalesce(json_extract(a,'$.provenance.ruleset'),'stable')='stable'
          AND recording_client='stable' AND EXISTS(SELECT 1 FROM json_each(mods) WHERE value='RX')
          AND NOT EXISTS(SELECT 1 FROM json_each(mods) WHERE value IN ('V2','SV2')))
        THEN library_stable_relax_pp(n,t,numerical_key,timeline_key,numerical_version,timeline_version,map_identity,a)
      ELSE ${coalesce(number("a","pp"),number("t","pp"),`CASE WHEN completion='passed' THEN ${number("h","sourcePp")} END`)} END AS pp,
    CASE WHEN completion='failed' THEN NULL ELSE ${number("f","ppIfFc")} END AS fc,
    CASE WHEN completion='failed' THEN 'F' ELSE nullif(${scalar("h","grade")},'F') END AS grade,
    ${coalesce(number("p","replayStars"),`CASE WHEN mods='[]' THEN ${number("m","sourceMapStars")} END`)} AS sr,
    ${coalesce(number("p","bpm"),`CASE WHEN mods='[]' THEN ${number("m","cachedBpm")} END`)} AS bpm,
    ${coalesce(number("p","lengthMs"),`CASE WHEN mods='[]' THEN ${number("m","drainLengthMs")} END`)} / 1000.0 AS len,
    CASE WHEN EXISTS(SELECT 1 FROM jobs j WHERE j.replay_id=extracted.id AND j.state IN ('queued','running')) THEN
      CASE WHEN coalesce((SELECT json_extract(value,'$.userPaused') FROM settings WHERE key='analysis'),0)=1 THEN 'paused'
        WHEN EXISTS(SELECT 1 FROM jobs j WHERE j.replay_id=extracted.id AND j.state='running') THEN 'analysing' ELSE 'queued' END
      WHEN EXISTS(SELECT 1 FROM jobs j WHERE j.replay_id=extracted.id AND j.state='failed') THEN 'failed'
      WHEN n IS NOT NULL THEN 'analysed' ELSE 'none' END AS analysis,
    (SELECT error FROM jobs j WHERE j.replay_id=extracted.id AND j.state='failed' AND j.error IS NOT NULL ORDER BY error LIMIT 1) AS analysis_error
  FROM extracted WHERE standard_excluded=0
)`;

/** Keep both owner branches bounded before the UNION. Otherwise SQLite can
 * materialize every target and scan the entire payload table per repair turn. */
function contentIdentityCte(ids?:string):string {
  return libraryQueryLegacyCte
    .replace("WITH current_metrics AS (",`WITH presentation_targets AS (
      SELECT t.*,t.replay_id AS owner_id FROM metric_targets t WHERE ${ids?`t.replay_id IN (${ids}) AND `:""}
        (t.stage='H' OR NOT EXISTS(SELECT 1 FROM content_identity_metric_owners v WHERE v.replay_id=t.replay_id))
      UNION ALL SELECT v.replay_id,t.slot,t.stage,t.input_key,t.producer_version,t.generation,t.replay_id AS owner_id
        FROM content_identity_metric_owners v JOIN metric_targets t ON t.replay_id=v.owner_id
        WHERE ${ids?`v.replay_id IN (${ids}) AND `:""}t.stage<>'H'
    ), current_metrics AS (`)
    .replace("FROM metric_targets t JOIN metric_results r ON r.replay_id=t.replay_id",
      "FROM presentation_targets t CROSS JOIN metric_results r ON r.replay_id=t.owner_id");
}
export const libraryQueryContentIdentityCte=contentIdentityCte();
/** Scope every producer to the same selected replay IDs. Used for writer
 * batches and for restoring a previously masked value during a source toggle. */
export function libraryScopedScalarCte(ids:string,contentOwners:boolean,includeHidden:boolean):string {
  let cte=(contentOwners?contentIdentityCte(ids):libraryQueryLegacyCte)
    .replace("FROM extracted WHERE standard_excluded=0","FROM extracted")
    .replace("GROUP BY t.replay_id",`WHERE t.replay_id IN (${ids}) GROUP BY t.replay_id`)
    .replace("WHERE r.merged_into IS NULL",`WHERE r.id IN (${ids}) AND r.merged_into IS NULL`)
    .replace("WHERE j.stage='S'",`WHERE j.replay_id IN (${ids}) AND j.stage='S'`)
    .replace("WHERE stage='S'",`WHERE replay_id IN (${ids}) AND stage='S'`);
  if(includeHidden)cte=cte.replace("AND EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=r.id AND s.enabled=1 AND s.configured=1)","")
    .replace("WHEN coalesce((SELECT json_extract(value,'$.userPaused') FROM settings WHERE key='analysis'),0)=1 THEN 'paused'\n        WHEN EXISTS","WHEN EXISTS");
  return cte;
}

export const LIBRARY_QUERY_PROJECTION_COLUMNS=`id,title,artist,difficulty,mapper,player,mods,grade,status,completion,recorded_completion,recording_client,standard_excluded,player_folded,break_evidence,filter_evidence_revision,full_combo,perfect_combo,
  favourite,review,baseline,added_session,source_kinds,collection_ids,collection_count,analysis,analysis_error,available,
  pp,peak,fc,acc,combo,miss,ur,sr,map_stars,bpm,len,date,bias,incidents,slider_breaks,map_identity`;

const projectionColumns=LIBRARY_QUERY_PROJECTION_COLUMNS.split(",").map(value=>value.trim());
const texts=new Set(["id","title","artist","difficulty","mapper","player","mods","grade","status","completion","recorded_completion","recording_client","player_folded","filter_evidence_revision","review","added_session","source_kinds","collection_ids","analysis","analysis_error","map_identity"]);
const aggregateVisibilityKey="independent-performance-visibility-v2";
interface AggregateVisibilityState {after_id:string;complete:0|1;verified:number}
// Owner decision (2026-12-14): a replay waiting for recalculation keeps showing the values it already
// showed, without a mark, until the new ones arrive. While its P preparation waits, every kept value
// stays. Once P is done but S work still waits, new values show and only blanks are filled. A failed
// or finished calculation shows its own result, and a failed play never regains PP or If FC.
const shownWhileCalculating=["pp","peak","fc","sr","map_stars","bpm","len","acc","combo","miss","ur","bias","slider_breaks","full_combo","perfect_combo"];
const calculationWaitingSql=(id:string,stage:"P"|"S")=>`(EXISTS(SELECT 1 FROM analysis_requests a WHERE a.replay_id=${id} AND a.stage='${stage}' AND a.state IN ('queued','running'))
  OR EXISTS(SELECT 1 FROM metric_jobs j WHERE j.replay_id=${id} AND j.stage='${stage}' AND j.slot<>'incidents' AND j.state IN ('queued','running')))`;
const keepShownSql=(ids:string)=>`CREATE TEMP TABLE IF NOT EXISTS query_projection_shown(id TEXT PRIMARY KEY,preparing INTEGER,${shownWhileCalculating.join(",")});
  DELETE FROM temp.query_projection_shown;
  INSERT INTO temp.query_projection_shown SELECT q.id,${calculationWaitingSql("q.id","P")},${shownWhileCalculating.map(column=>"q."+column).join(",")}
    FROM query_projection q WHERE q.id IN (${ids}) AND (${calculationWaitingSql("q.id","P")} OR ${calculationWaitingSql("q.id","S")});`;
const restoreShownSql=`UPDATE query_projection SET (${shownWhileCalculating.join(",")})=(SELECT ${shownWhileCalculating.map(column=>
    `CASE${column==="pp"||column==="fc"?` WHEN query_projection.completion='failed' THEN query_projection.${column}`:""}
      WHEN k.preparing THEN coalesce(k.${column},query_projection.${column}) ELSE coalesce(query_projection.${column},k.${column}) END`).join(",")}
    FROM temp.query_projection_shown k WHERE k.id=query_projection.id) WHERE id IN (SELECT id FROM temp.query_projection_shown);
  DELETE FROM temp.query_projection_shown;`;

/** Keep this scalar-read qualification aligned with LibraryIncidentRecipeStore.fresh().
 * The compact receipt and source/location epochs are metadata, never a cause graph. */
export function libraryIncidentQueryFreshnessSql(replayId:string):string {
  return `EXISTS(SELECT 1 FROM incident_recipes i JOIN sources s ON s.id=i.source_id
    JOIN locations l ON l.source_id=i.source_id AND l.source_key=i.source_key
    WHERE i.replay_id=${replayId} AND l.replay_id=i.replay_id AND l.sha256=json_extract(i.evidence,'$.replaySha256')
    AND s.config_revision=i.source_config_revision AND (i.scope='unsupported-profile' OR i.scope='stable-sidecar'
    AND i.source_epoch=coalesce((SELECT epoch FROM incident_source_epochs WHERE source_id=i.source_id),0)
    AND i.location_epoch=coalesce((SELECT epoch FROM incident_location_epochs WHERE source_id=i.source_id AND source_key=i.source_key),0)))`;
}

/** Only S results, jobs and preparation requests describe library analysis state. */
export function libraryQueryAnalysisSql(replayId:string,_includeC:boolean):{state:string;error:string} {
  void _includeC; // Compatibility argument; retired C never contributes to library status.
  const jobs=`SELECT j.state,j.error FROM metric_jobs j JOIN metric_targets t ON t.replay_id=j.replay_id AND t.slot=j.slot
    AND t.stage=j.stage AND t.input_key=j.input_key AND t.producer_version=j.producer_version AND t.generation=j.generation
    WHERE j.replay_id=${replayId} AND j.stage='S'
    UNION ALL SELECT state,error FROM analysis_requests WHERE replay_id=${replayId} AND stage='S' AND state IN ('queued','running','failed')`;
  const has=(states:string)=>`EXISTS(SELECT 1 FROM (${jobs}) WHERE state IN (${states}))`;
  const result=`EXISTS(SELECT 1 FROM metric_targets t JOIN metric_results r ON r.replay_id=t.replay_id AND r.slot=t.slot AND r.stage=t.stage
    AND r.input_key=t.input_key AND r.producer_version=t.producer_version WHERE t.replay_id=${replayId}
    AND t.slot='numerical')`;
  return{state:`CASE WHEN ${has("'queued','running'")} THEN CASE WHEN ${has("'running'")} THEN 'analysing' ELSE 'queued' END
    WHEN ${has("'failed'")} THEN 'failed' WHEN ${result} THEN 'analysed' ELSE 'none' END`,
    error:`(SELECT error FROM (${jobs}) WHERE state='failed' AND error IS NOT NULL ORDER BY error LIMIT 1)`};
}

/** Independent from C target identity: changing derived status logic never admits analysis. */
export const LIBRARY_QUERY_ALGORITHM_REVISION=LIBRARY_QUERY_ALGORITHM_SOURCE_REVISION;
export const libraryQueryAnalysisCurrentSql=(alias:string):string=>`${alias}.analysis_algorithm='${LIBRARY_QUERY_ALGORITHM_REVISION}'`;
export const libraryQueryAnalysisFallbackMissingSql=(alias:string):string=>`(coalesce(${libraryQueryAnalysisCurrentSql(alias)},0)=0 OR ${alias}.analysis_without_c IS NULL)`;
export const libraryQueryAnalysisPendingSql=():string=>`(EXISTS(SELECT 1 FROM query_analysis_algorithm_state WHERE id=1 AND complete=0)
  OR EXISTS(SELECT 1 FROM query_projection INDEXED BY query_c_fallback_pending WHERE analysis_without_c IS NULL LIMIT 1))`;

/** Write-side cache of already indexed scalars. Reads never repair or populate this table.
 * Triggers collect exact affected identities; the Store flushes bounded batches before commit
 * and schedules remaining batches independently of reader demand. No replay/source I/O exists. */
export class LibraryQueryProjection {
  private readonly contentOwners:boolean;
  private readonly accelerated:boolean;
  private readonly invalidation?:LibraryQueryInvalidation;
  private readonly identity:boolean;
  private readonly algorithm:boolean;
  private readonly filterEvidence:boolean;
  private readonly submission?:LibraryScoreSubmissionIndex;
  private submissionTurn=true;
  constructor(private readonly db:DatabaseSync,private readonly options:{onMapReplay?:(id:string)=>void;onSourceReplay?:(id:string)=>void;onVisibilityReplay?:(id:string)=>void;onPerformanceReplay?:(id:string)=>void;onMetricPresentation?:(id:string)=>void;currentIncidentTarget?:(id:string)=>LibraryMetricTargetInput|undefined}={}){
    registerLibraryPlayerFold(db);
    this.contentOwners=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='content_identity_metric_owners'").get();
    this.invalidation=db.prepare("SELECT 1 FROM sqlite_master WHERE name='query_projection_scopes'").get()?new LibraryQueryInvalidation(db):undefined;
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS query_projection_work(id TEXT PRIMARY KEY${this.invalidation?",flags INTEGER NOT NULL":""})`);
    const columns=new Set(db.prepare("PRAGMA table_info(query_projection)").all().map(row=>String(row.name)));
    this.accelerated=columns.has("search_text");
    this.identity=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='query_c_identity_state'").get();
    this.algorithm=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='query_analysis_algorithm_state'").get();
    this.filterEvidence=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='query_filter_evidence_state'").get();
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='query_score_submission_progress'").get())
      this.submission=new LibraryScoreSubmissionIndex(db);
    if(this.filterEvidence){
      // Enrol completed v1 projections without dirtying metrics or synchronously
      // rewriting their population. The same eight-row evidence repair resumes.
      const predicate=`filter_evidence_revision IS NOT '${LIBRARY_FILTER_EVIDENCE_REVISION}'`;
      const upgrade=!String(db.prepare("SELECT sql FROM sqlite_master WHERE name='query_filter_evidence_pending'").get()?.sql).includes(predicate);
      if(upgrade)
        db.exec(`DROP INDEX IF EXISTS query_filter_evidence_pending;CREATE INDEX query_filter_evidence_pending ON query_projection(id) WHERE ${predicate}`);
      if(db.prepare(`SELECT 1 FROM query_projection INDEXED BY query_filter_evidence_pending
        WHERE filter_evidence_revision IS NOT '${LIBRARY_FILTER_EVIDENCE_REVISION}' LIMIT 1`).get()&&
        (upgrade||db.prepare("SELECT complete FROM query_filter_evidence_state WHERE id=1").get()?.complete===1)){
        db.exec("UPDATE query_filter_evidence_state SET after_id='',complete=0,verified=0 WHERE id=1;UPDATE query_projection_state SET revision=revision+1 WHERE id=1");
      }
      if(this.filterEvidencePending()&&db.prepare(`SELECT 1 FROM query_projection INDEXED BY query_filter_evidence_pending
        WHERE ${predicate} AND filter_evidence_revision='recorded-filter-evidence-v2' LIMIT 1`).get()){
        // The primary target key lacks the input key and producer version.
        // Keep both close to the replay ID for target-bound v2 proof lookups.
        db.exec(`CREATE INDEX IF NOT EXISTS query_v2_fc_payloads ON metric_results(replay_id,input_key,producer_version,payload)
          WHERE ${commonFcPayload};
          CREATE INDEX IF NOT EXISTS query_v2_fc_targets ON metric_targets(replay_id,input_key,producer_version)
          WHERE ${numericalSlot}`);
      }
    }
    // Optional physical access for settled analysis facets. Provision on the
    // writer only; legacy readers and filtered/live queries need no index hint.
    if(this.algorithm&&["visible","id","c_identity","analysis_algorithm","analysis","analysis_without_c"].every(column=>columns.has(column)))
      db.exec("CREATE INDEX IF NOT EXISTS query_projection_analysis_cover ON query_projection(visible,id,c_identity,analysis_algorithm,analysis,analysis_without_c)");
    if(this.algorithm&&columns.has("standard_excluded"))
      db.exec("CREATE INDEX IF NOT EXISTS query_projection_analysis_filter_cover ON query_projection(visible,standard_excluded,id,c_identity,analysis_algorithm,analysis,analysis_without_c)");
    if(columns.has("visible")&&columns.has("standard_excluded"))
      db.exec("CREATE INDEX IF NOT EXISTS query_projection_favourite_filter_cover ON query_projection(favourite,visible,standard_excluded,id)");
    if(this.filterEvidence&&columns.has("visible")){
      // Result counts and the two PP/star-sorted first pages can use just these scalars.
      // The trailing evidence also admits only viable old-profile proof lookups.
      const previous=db.prepare("PRAGMA index_info(query_projection_result_filter_cover)").all();
      if(previous.length&&!previous.some(row=>row.name==="perfect_combo"))db.exec("DROP INDEX query_projection_result_filter_cover");
      db.exec(`CREATE INDEX IF NOT EXISTS query_projection_result_filter_cover ON query_projection
        (visible,standard_excluded,id,recorded_completion,full_combo,break_evidence,sr,pp,filter_evidence_revision,miss,completion,map_identity,perfect_combo)`);
    }
    if(this.algorithm&&db.prepare("SELECT revision FROM query_analysis_algorithm_state WHERE id=1").get()?.revision!==LIBRARY_QUERY_ALGORITHM_REVISION){
      db.prepare("UPDATE query_analysis_algorithm_state SET revision=?,after_id='',complete=0,verified=0 WHERE id=1").run(LIBRARY_QUERY_ALGORITHM_REVISION);
      db.exec("UPDATE query_projection_state SET revision=revision+1 WHERE id=1");
    }
  }
  static migrateIncidentIdentity(db:DatabaseSync):void {
    db.exec(`ALTER TABLE query_projection ADD COLUMN c_identity TEXT;
      ALTER TABLE query_projection ADD COLUMN analysis_without_c TEXT;
      ALTER TABLE query_projection ADD COLUMN analysis_error_without_c TEXT;
      CREATE INDEX query_c_fallback_pending ON query_projection(id) WHERE analysis_without_c IS NULL;
      CREATE TABLE query_c_identity_state(id INTEGER PRIMARY KEY CHECK(id=1),revision TEXT NOT NULL,after_id TEXT NOT NULL,complete INTEGER NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0,fallback_initialized INTEGER NOT NULL DEFAULT 0);
      PRAGMA user_version=23;`);
    db.prepare("INSERT INTO query_c_identity_state(id,revision,after_id,complete) VALUES(1,?,'',0)").run(LIBRARY_INCIDENT_QUERY_REVISION);
  }
  static migrateAnalysisAlgorithm(db:DatabaseSync,legacyIdentity=false):void {
    db.exec(`ALTER TABLE query_projection ADD COLUMN analysis_algorithm TEXT;
      CREATE TABLE query_analysis_algorithm_state(id INTEGER PRIMARY KEY CHECK(id=1),revision TEXT NOT NULL,
        after_id TEXT NOT NULL,complete INTEGER NOT NULL,verified INTEGER NOT NULL DEFAULT 0);
      PRAGMA user_version=24;`);
    // Pre-23 upgrades already have an indexed NULL fallback queue for every legacy row.
    // Schema23 rows can contain nonNULL obsolete fallback values, so need the all-row pass.
    db.prepare("INSERT INTO query_analysis_algorithm_state(id,revision,after_id,complete) VALUES(1,?,'',?)").run(LIBRARY_QUERY_ALGORITHM_REVISION,Number(legacyIdentity));
  }
  private algorithmPending():boolean{return this.algorithm&&this.db.prepare("SELECT complete FROM query_analysis_algorithm_state WHERE id=1").get()?.complete===0;}
  private filterEvidencePending():boolean{return this.filterEvidence&&this.db.prepare("SELECT complete FROM query_filter_evidence_state WHERE id=1").get()?.complete===0;}
  private aggregateVisibilityState():AggregateVisibilityState|undefined {
    if(!this.options.onPerformanceReplay)return undefined;
    const row=this.db.prepare("SELECT value FROM settings WHERE key=?").get(aggregateVisibilityKey);
    if(!row)return{after_id:"",complete:0,verified:0};
    const state=JSON.parse(String(row.value)) as AggregateVisibilityState;
    if(!state||typeof state.after_id!=="string"||state.after_id.length>128||![0,1].includes(state.complete)||
      !Number.isSafeInteger(state.verified)||state.verified<0)throw Error("Invalid aggregate visibility cursor");
    return state;
  }
  private scalarRepairPending():boolean{return this.aggregateVisibilityState()?.complete===0||this.filterEvidencePending()||this.identity&&(this.algorithmPending()||
    !!this.db.prepare("SELECT 1 FROM query_projection WHERE analysis_without_c IS NULL LIMIT 1").get());}
  identityPending():boolean{return !!this.submission?.pending()||this.scalarRepairPending();}
  identityStatus():{phase:"identity"|"fallback"|"idle";pending:boolean;after:string;verified:number;fallbackInitialized:number} {
    const aggregate=this.aggregateVisibilityState();
    const state=this.submission?.pending()?this.db.prepare("SELECT * FROM query_score_submission_progress WHERE id=1").get():
      aggregate?.complete===0?aggregate:this.filterEvidencePending()?this.db.prepare("SELECT * FROM query_filter_evidence_state WHERE id=1").get():
      this.algorithmPending()?this.db.prepare("SELECT * FROM query_analysis_algorithm_state WHERE id=1").get():undefined;
    const fallback=this.identity?this.db.prepare("SELECT fallback_initialized FROM query_c_identity_state WHERE id=1").get():undefined;
    const pending=this.identityPending();return{phase:pending?"fallback":"idle",pending,
      after:String(state?.after_id??""),verified:Number(state?.verified??0),fallbackInitialized:Number(fallback?.fallback_initialized??0)};
  }
  /** Metadata-only verification is deliberately outside the global dirty/scope readiness fence. */
  maintainIdentityInTransaction():{updated:number;pending:boolean;publish?:boolean} {
    if(!this.identityPending())return{updated:0,pending:false};
    if(this.submission?.pending()&&(this.submissionTurn||!this.scalarRepairPending())){
      this.submissionTurn=false;
      const {updated,pending}=this.submission.advance();
      return{updated,pending:this.identityPending(),publish:!pending};
    }
    this.submissionTurn=true;
    const aggregate=this.aggregateVisibilityState();
    if(aggregate?.complete===0){
      // Resume a bounded primary-key page across restart, regardless of calculation
      // policy. This only rebinds saved qualified P scalars; it never admits work.
      const rows=this.db.prepare("SELECT replay_id,payload FROM performance_recipes WHERE replay_id>? ORDER BY replay_id LIMIT 9").all(aggregate.after_id),more=rows.length>8;
      if(more)rows.pop();
      const masked=this.db.prepare(`SELECT t.slot FROM metric_targets t JOIN metric_results r ON r.replay_id=t.replay_id AND r.slot=t.slot AND r.stage=t.stage
        AND r.input_key=t.input_key AND r.producer_version=t.producer_version WHERE t.replay_id=? AND t.stage='P' AND
        ((t.slot='aggregate-pp' AND json_extract(r.payload,'$.fields.pp.state')='unknown' AND json_extract(r.payload,'$.fields.pp.reason')='completion-unavailable')
         OR (t.slot='fc-pp' AND json_extract(r.payload,'$.fields.ppIfFc.state')='unknown' AND json_extract(r.payload,'$.fields.ppIfFc.reason')='completion-unavailable'))`);
      const retained=this.db.prepare(`SELECT 1 FROM json_each(?,'$.results') WHERE json_extract(value,'$.slot')=?
        AND json_extract(value,'$.stage')='P' AND json_extract(value,?)='known'
        AND json_type(value,?) IN ('integer','real') AND json_extract(value,?)>=0 LIMIT 1`);
      for(const row of rows)if(row.payload){
        const restore=masked.all(row.replay_id as string).some(item=>{
          const field=item.slot==="aggregate-pp"?"pp":"ppIfFc",value=`$.fields.${field}.value`;
          return!!retained.get(row.payload as string,String(item.slot),`$.fields.${field}.state`,value,value);
        });
        if(restore)this.options.onPerformanceReplay?.(String(row.replay_id));
      }
      const state:AggregateVisibilityState={after_id:rows.length?String(rows[rows.length-1].replay_id):aggregate.after_id,complete:more?0:1,verified:aggregate.verified+rows.length};
      this.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(aggregateVisibilityKey,JSON.stringify(state));
      const pending=this.identityPending();
      if(rows.length||!pending)return{updated:rows.length,pending};
      // An empty page consumed none of the eight-row budget. Continue existing
      // scalar repair in this transaction, including its cursor/revision rollback.
    }
    if(this.filterEvidencePending()){
      const cache=comboCaches.get(this.db);
      // Only this branch updates derived result scalars, temp work and cursors.
      // If the cache still matches the transaction's inputs, its proofs remain
      // valid after that bounded repair. A rollback changes the revision stamp.
      const retainsProofs=cache&&(cache.values.size>0||cache.outcomes.size>0)&&cache.stamp===libraryComboCacheStamp(this.db);
      const rows=this.db.prepare(`SELECT id,filter_evidence_revision,completion FROM query_projection INDEXED BY query_filter_evidence_pending
        WHERE filter_evidence_revision IS NOT '${LIBRARY_FILTER_EVIDENCE_REVISION}' ORDER BY id LIMIT 9`).all(),more=rows.length>8;
      if(more)rows.pop();
      // Rebuild only this bounded page using current already indexed scalar results.
      // No producer, admission, target mutation or replay/source I/O is called.
      this.db.exec("DELETE FROM temp.query_projection_work");
      const put=this.db.prepare(`INSERT INTO temp.query_projection_work(id${this.invalidation?",flags":""}) VALUES(?${this.invalidation?",1":""})`);
      for(const row of rows)put.run(row.id as string);
      // A v4 reader already resolves these outcomes. Compare its visible values
      // with the actual writer result before retaining any active page cursor.
      // Older revisions can also change names, mode visibility or other fields.
      const sameInputs=rows.length>0&&rows.every(row=>row.filter_evidence_revision==="result-filter-evidence-v4"&&row.completion!=="failed");
      const before=sameInputs?this.v4VisibleResults(!!retainsProofs):undefined;
      let publish=true;
      if(rows.length){
        // Bring v1 names forward first. Known revisions then patch only result-dependent fields.
        // Preserve the other projected fields, analysis caches and paid-for results.
        this.db.exec(`WITH names AS MATERIALIZED (SELECT r.id,${libraryRecordedPlayerSql("r.metadata")} AS player
          FROM temp.query_projection_work w JOIN replays r ON r.id=w.id JOIN query_projection q ON q.id=w.id
          WHERE q.filter_evidence_revision='recorded-filter-evidence-v1')
          UPDATE query_projection SET (player,player_folded,search_text,filter_evidence_revision)=
            (SELECT player,library_player_fold(player),lower(coalesce(query_projection.title,'')||' '||coalesce(query_projection.artist,'')||' '||coalesce(query_projection.difficulty,'')||' '||coalesce(query_projection.mapper,'')||' '||coalesce(player,'')),
              'recorded-filter-evidence-v2' FROM names WHERE names.id=query_projection.id) WHERE id IN (SELECT id FROM names);`);
        this.patchResults(`SELECT w.id FROM temp.query_projection_work w JOIN query_projection q ON q.id=w.id
          WHERE q.filter_evidence_revision IN ('recorded-filter-evidence-v2','result-filter-evidence-v3','result-filter-evidence-v4')`);
        this.db.exec(`DELETE FROM temp.query_projection_work WHERE EXISTS(SELECT 1 FROM query_projection q WHERE q.id=temp.query_projection_work.id AND q.filter_evidence_revision='${LIBRARY_FILTER_EVIDENCE_REVISION}')`);
        if(this.db.prepare("SELECT 1 FROM temp.query_projection_work LIMIT 1").get())this.rebuildScalars();
        const equivalent=before!==undefined&&before===JSON.stringify(this.db.prepare(`SELECT id,completion,full_combo,grade,pp,fc
          FROM query_projection WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify(rows.map(row=>row.id))));
        if(!equivalent)this.db.exec("UPDATE query_projection_state SET revision=revision+1 WHERE id=1");
        publish=!equivalent||!more;
      }
      this.db.prepare("UPDATE query_filter_evidence_state SET after_id=?,complete=?,verified=verified+? WHERE id=1").run(rows.length?String(rows[rows.length-1].id):"",Number(!more),rows.length);
      if(retainsProofs)cache.stamp=libraryComboCacheStamp(this.db);
      return{updated:rows.length,pending:this.identityPending(),...(!publish?{publish:false}:{})};
    }
    if(this.algorithmPending()){
      const after=String(this.db.prepare("SELECT after_id FROM query_analysis_algorithm_state WHERE id=1").get()?.after_id??"");
      const rows=this.db.prepare("SELECT id,analysis,analysis_error,analysis_without_c,analysis_error_without_c FROM query_projection WHERE id>? ORDER BY id LIMIT 9").all(after),more=rows.length>8;
      if(more)rows.pop();this.repairAnalysis(rows.map(row=>String(row.id)));
      // Merely changing the algorithm stamp leaves every visible field intact.
      // Actual status/error corrections still publish and invalidate cursors.
      const changed=rows.length>0&&JSON.stringify(rows)!==JSON.stringify(this.db.prepare(
        "SELECT id,analysis,analysis_error,analysis_without_c,analysis_error_without_c FROM query_projection WHERE id>? ORDER BY id LIMIT 8").all(after));
      this.db.prepare("UPDATE query_analysis_algorithm_state SET after_id=?,complete=?,verified=verified+? WHERE id=1")
        .run(rows.length?String(rows[rows.length-1].id):after,Number(!more),rows.length);
      if(changed)this.db.exec("UPDATE query_projection_state SET revision=revision+1 WHERE id=1");
      return{updated:rows.length,pending:this.identityPending(),...(more&&!changed?{publish:false}:{})};
    }
    // Legacy NULL status needs bounded initialization; the retired C witness never queues work.
    const rows=this.db.prepare("SELECT id FROM query_projection WHERE analysis_without_c IS NULL ORDER BY id LIMIT 8").all();
    this.repairAnalysis(rows.map(row=>String(row.id)));
    this.db.prepare("UPDATE query_c_identity_state SET fallback_initialized=fallback_initialized+? WHERE id=1").run(rows.length);
    if(rows.length)this.db.exec("UPDATE query_projection_state SET revision=revision+1 WHERE id=1");
    return{updated:rows.length,pending:this.identityPending()};
  }
  private v4VisibleResults(cache:boolean):string {
    // Same bounded target lookup, evidence veto and PP mask as the cold reader.
    // Work IDs are assigned before this read and removed by the repair below.
    return JSON.stringify(this.db.prepare(`WITH evidence AS MATERIALIZED (
      SELECT p.id,p.full_combo,p.grade,p.pp,p.fc,${libraryCurrentOutcomeSql("p.id","p.map_identity",this.contentOwners,cache)} AS outcome
      FROM query_projection p WHERE p.id IN (SELECT id FROM temp.query_projection_work))
      SELECT id,${resolvedCompletionSql("outcome","full_combo")} AS completion,${resolvedComboSql("outcome","full_combo")} AS full_combo,
        CASE WHEN outcome='failed' THEN 'F' ELSE nullif(grade,'F') END AS grade,
        CASE WHEN outcome='failed' THEN NULL ELSE pp END AS pp,CASE WHEN outcome='failed' THEN NULL ELSE fc END AS fc
      FROM evidence ORDER BY id`).all());
  }
  /** Only derived query status is written. Metric target/result/job/preparation
   * rows are untouched, including Off and viewer-held work. */
  private repairAnalysis(ids:readonly string[]):void {
    const status=libraryQueryAnalysisSql("query_projection.id",false);
    const update=this.db.prepare(`UPDATE query_projection SET analysis=${status.state},analysis_error=${status.error},
      analysis_without_c=${status.state},analysis_error_without_c=${status.error}${this.algorithm?",analysis_algorithm=?":""} WHERE id=?`);
    for(const id of ids)update.run(...(this.algorithm?[LIBRARY_QUERY_ALGORITHM_REVISION,id]:[id]));
  }
  static migrate(db:DatabaseSync):void {
    registerLibraryPlayerFold(db);
    db.exec(`CREATE TABLE query_projection(${projectionColumns.map(column=>`${column} ${texts.has(column)?"TEXT":"REAL"}${column==="id"?" PRIMARY KEY":""}`).join(",")});
      CREATE TABLE query_projection_dirty(id TEXT PRIMARY KEY);
      CREATE TABLE query_projection_state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
      INSERT INTO query_projection_state VALUES(1,0);
      CREATE INDEX query_projection_map ON query_projection(map_identity);
      CREATE INDEX query_projection_player ON query_projection(player,id);
      CREATE INDEX query_projection_mapper ON query_projection(mapper,id);
      CREATE INDEX query_projection_review ON query_projection(review,id);
      CREATE INDEX query_projection_analysis ON query_projection(analysis,id);`);
    for(const sort of Object.keys(LIBRARY_SORTS))for(const direction of ["asc","desc"]){
      const rank=`CASE WHEN ${sort} IS NOT NULL THEN 0 ${["pp","fc"].includes(sort)?"WHEN completion='failed' THEN 1":""} ELSE 2 END`;
      db.exec(`CREATE INDEX query_sort_${sort}_${direction} ON query_projection(${rank},${sort==="title"?"lower(title)":sort} ${direction},id)`);
    }
    const trigger=(name:string,event:string,table:string,body:string,when="")=>db.exec(`CREATE TRIGGER query_dirty_${name} AFTER ${event} ON ${table} ${when} BEGIN ${body} UPDATE query_projection_state SET revision=revision+1 WHERE id=1; END;`);
    // An outer UPSERT can override a trigger's legacy OR IGNORE conflict policy. A
    // targeted UPSERT clause keeps repeated IDs coalesced for that write path too.
    const mark=(expression:string)=>`INSERT INTO query_projection_dirty(id) SELECT * FROM (SELECT ${expression}) WHERE true ON CONFLICT(id) DO NOTHING;`;
    for(const table of ["replays","locations","metric_targets","metric_results","metric_jobs","analysis_requests","review_edits","memberships"]){
      const key=table==="replays"?"id":"replay_id";
      trigger(`${table}_insert`,"INSERT",table,mark(`NEW.${key}`));
      trigger(`${table}_delete`,"DELETE",table,mark(`OLD.${key}`));
      trigger(`${table}_update`,"UPDATE",table,mark(`OLD.${key}`)+mark(`NEW.${key}`));
    }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='incident_location_epochs'").get()){
      db.exec("CREATE INDEX query_incident_source ON incident_recipes(source_id,source_key)");
      for(const event of ["INSERT","DELETE","UPDATE"]){
        const prefix=event==="DELETE"?"OLD":"NEW";
        trigger(`incident_recipes_${event.toLowerCase()}`,event,"incident_recipes",mark(`${prefix}.replay_id`)+(event==="UPDATE"?mark("OLD.replay_id"):""));
        for(const table of ["incident_source_epochs","incident_location_epochs"]){
          const affected=(row:string)=>mark(`replay_id FROM incident_recipes WHERE source_id=${row}.source_id${table==="incident_location_epochs"?` AND source_key=${row}.source_key`:""}`);
          trigger(`${table}_${event.toLowerCase()}`,event,table,affected(prefix)+(event==="UPDATE"?affected("OLD"):""));
        }
      }
    }
    const affectedMap=(md5:string)=>mark(`id FROM query_projection WHERE map_identity=${md5}`);
    for(const event of ["INSERT","DELETE","UPDATE"]){
      const prefix=event==="DELETE"?"OLD":"NEW";
      trigger(`maps_${event.toLowerCase()}`,event,"maps",affectedMap(`${prefix}.md5`)+(event==="UPDATE"?affectedMap("OLD.md5"):""),
        `WHEN EXISTS(SELECT 1 FROM map_scans WHERE source_id=${prefix}.source_id AND current_generation=${prefix}.generation)${event==="UPDATE"?" OR EXISTS(SELECT 1 FROM map_scans WHERE source_id=OLD.source_id AND current_generation=OLD.generation)":""}`);
    }
    const sourceMaps=(prefix:string)=>mark(`id FROM query_projection WHERE map_identity IN (SELECT md5 FROM maps WHERE source_id=${prefix}.source_id)`);
    for(const event of ["INSERT","DELETE","UPDATE"]){
      const prefix=event==="DELETE"?"OLD":"NEW";
      trigger(`map_scans_${event.toLowerCase()}`,event==="UPDATE"?"UPDATE OF current_generation":event,"map_scans",sourceMaps(prefix)+(event==="UPDATE"?sourceMaps("OLD"):""));
    }
    const sourceRows=(prefix:string)=>mark(`replay_id FROM locations WHERE source_id=${prefix}.id`)+mark(`id FROM query_projection WHERE map_identity IN (SELECT md5 FROM maps WHERE source_id=${prefix}.id)`);
    trigger("sources_update","UPDATE OF enabled,configured,config_revision","sources",sourceRows("OLD")+sourceRows("NEW"));
    trigger("sources_delete","DELETE","sources",sourceRows("OLD"));
    // Names/parent relations influence live collection facets/scopes even with no members.
    for(const event of ["INSERT","DELETE","UPDATE"])trigger(`collections_${event.toLowerCase()}`,event,"collections","");
    const analysisRows=mark("replay_id FROM metric_jobs WHERE stage='S'")+mark("replay_id FROM analysis_requests WHERE stage='S'");
    for(const event of ["INSERT","DELETE","UPDATE"]){const prefix=event==="DELETE"?"OLD":"NEW";trigger(`settings_${event.toLowerCase()}`,event,"settings",analysisRows,`WHEN ${prefix}.key='analysis'`);}
    // Seed identities only. Existing libraries are projected in separately yielding batches.
    db.exec("INSERT INTO query_projection_dirty SELECT id FROM replays; PRAGMA user_version=19;");
  }
  static migrateAcceleration(db:DatabaseSync):void {
    db.exec(`ALTER TABLE query_projection ADD COLUMN search_text TEXT;
      ALTER TABLE query_projection ADD COLUMN source_mask INTEGER;
      ALTER TABLE query_projection ADD COLUMN mod_tokens TEXT;
      CREATE INDEX query_membership_collection ON memberships(collection_id,replay_id);
      CREATE INDEX query_collection_parent ON collections(parent_id,id);
      CREATE INDEX query_projection_favourite ON query_projection(favourite,id);
      INSERT INTO query_projection_dirty SELECT id FROM replays WHERE true ON CONFLICT(id) DO NOTHING;
      PRAGMA user_version=20;`);
  }
  /** Schema-only expansion. Existing rows are repaired in eight-row writer turns. */
  static migrateFilterEvidence(db:DatabaseSync):void {
    registerLibraryPlayerFold(db);
    const columns=new Set(db.prepare("PRAGMA table_info(query_projection)").all().map(row=>String(row.name)));
    for(const [column,type] of Object.entries({recorded_completion:"TEXT",recording_client:"TEXT NOT NULL DEFAULT 'unknown'",standard_excluded:"INTEGER NOT NULL DEFAULT 0",player_folded:"TEXT",break_evidence:"INTEGER NOT NULL DEFAULT 0",filter_evidence_revision:"TEXT"}))
      if(!columns.has(column))db.exec(`ALTER TABLE query_projection ADD COLUMN ${column} ${type}`);
    db.exec(`CREATE INDEX query_filter_evidence_pending ON query_projection(id) WHERE filter_evidence_revision IS NULL;
      CREATE INDEX query_projection_player_folded ON query_projection(player_folded,id);
      CREATE INDEX query_projection_result ON query_projection(recorded_completion,full_combo,id);
      CREATE INDEX query_projection_recording_client ON query_projection(recording_client,id);
      CREATE TABLE query_filter_evidence_state(id INTEGER PRIMARY KEY CHECK(id=1),after_id TEXT NOT NULL DEFAULT '',complete INTEGER NOT NULL,verified INTEGER NOT NULL DEFAULT 0);
      INSERT INTO query_filter_evidence_state(id,complete) SELECT 1,NOT EXISTS(SELECT 1 FROM query_projection WHERE filter_evidence_revision IS NULL LIMIT 1);
      UPDATE query_projection_state SET revision=revision+1 WHERE id=1;
      PRAGMA user_version=25;`);
  }
  /** Replace the persisted trigger without rebuilding already correct scalar rows. */
  static migrateObservationInvalidation(db:DatabaseSync):void {
    db.exec(`DROP TRIGGER query_dirty_locations_update;
      CREATE TRIGGER query_dirty_locations_update AFTER UPDATE ON locations
      WHEN OLD.source_id IS NOT NEW.source_id OR OLD.source_key IS NOT NEW.source_key OR OLD.replay_id IS NOT NEW.replay_id
        OR OLD.locator IS NOT NEW.locator OR OLD.sha256 IS NOT NEW.sha256 OR OLD.available IS NOT NEW.available OR OLD.metadata IS NOT NEW.metadata
      BEGIN
        INSERT INTO query_projection_dirty(id,flags) VALUES(OLD.replay_id,1) ON CONFLICT(id) DO UPDATE SET flags=flags|excluded.flags;
        INSERT INTO query_projection_dirty(id,flags) VALUES(NEW.replay_id,1) ON CONFLICT(id) DO UPDATE SET flags=flags|excluded.flags;
        UPDATE query_projection_state SET revision=revision+1 WHERE id=1;
      END;
      PRAGMA user_version=26;`);
  }
  static migrateInvalidation(db:DatabaseSync):void {
    LibraryQueryInvalidation.migrate(db);
    db.exec(`ALTER TABLE query_projection_dirty ADD COLUMN flags INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE query_projection_state ADD COLUMN resource_revision INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE query_projection ADD COLUMN visible INTEGER NOT NULL DEFAULT 1;
      CREATE INDEX query_projection_visible ON query_projection(visible,id);
      CREATE INDEX query_projection_map_ids ON query_projection(map_identity,id);
      CREATE INDEX query_locations_visibility ON locations(replay_id,source_id,available);
      CREATE INDEX query_locations_source_replay ON locations(source_id,replay_id);
      CREATE INDEX query_incident_source_replay ON incident_recipes(source_id,replay_id);
      CREATE INDEX query_maps_source_key ON maps(source_id,source_key,md5);`);
    for(const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'query_dirty_%'").all())
      db.exec(`DROP TRIGGER "${String(row.name).replace(/"/g,'""')}"`);
    const trigger=(name:string,event:string,table:string,body:string,when="")=>db.exec(`CREATE TRIGGER query_dirty_${name} AFTER ${event} ON ${table} ${when} BEGIN ${body} UPDATE query_projection_state SET revision=revision+1 WHERE id=1; END;`);
    const mark=(expression:string,flags=1)=>`INSERT INTO query_projection_dirty(id,flags) SELECT id,${flags} FROM (SELECT ${expression} AS id) WHERE true ON CONFLICT(id) DO UPDATE SET flags=flags|excluded.flags;`;
    const scope=(kind:string,id:string,metadata="NULL")=>LibraryQueryInvalidation.enqueueSql(kind,id,metadata)+";";
    for(const table of ["replays","locations","metric_targets","metric_results","metric_jobs","analysis_requests","review_edits","memberships","incident_recipes"]){
      const key=table==="replays"?"id":"replay_id";
      trigger(`${table}_insert`,"INSERT",table,mark(`NEW.${key}`));
      trigger(`${table}_delete`,"DELETE",table,mark(`OLD.${key}`));
      trigger(`${table}_update`,"UPDATE",table,mark(`OLD.${key}`)+mark(`NEW.${key}`));
    }
    for(const event of ["INSERT","DELETE","UPDATE"]){
      const row=event==="DELETE"?"OLD":"NEW";
      trigger(`incident_source_epochs_${event.toLowerCase()}`,event,"incident_source_epochs",scope("c-source",`${row}.source_id`)+(event==="UPDATE"?scope("c-source","OLD.source_id"):""));
      const cLocation=(value:string)=>`INSERT INTO query_projection_dirty(id,flags) SELECT replay_id,2 FROM incident_recipes WHERE source_id=${value}.source_id AND source_key=${value}.source_key
        ON CONFLICT(id) DO UPDATE SET flags=flags|excluded.flags;`;
      trigger(`incident_location_epochs_${event.toLowerCase()}`,event,"incident_location_epochs",cLocation(row)+(event==="UPDATE"?cLocation("OLD"):""));
      trigger(`maps_${event.toLowerCase()}`,event,"maps",scope("map-md5",`${row}.md5`)+(event==="UPDATE"?scope("map-md5","OLD.md5"):""),
        `WHEN EXISTS(SELECT 1 FROM map_scans WHERE source_id=${row}.source_id AND current_generation=${row}.generation)${event==="UPDATE"?" OR EXISTS(SELECT 1 FROM map_scans WHERE source_id=OLD.source_id AND current_generation=OLD.generation)":""}`);
      const oldGeneration=event==="INSERT"?"NULL":"OLD.current_generation",newGeneration=event==="DELETE"?"NULL":"NEW.current_generation";
      trigger(`map_scans_${event.toLowerCase()}`,event==="UPDATE"?"UPDATE OF current_generation":event,"map_scans",
        scope("map-publication","lower(hex(randomblob(16)))",`json_object('sourceId',${row}.source_id,'oldGeneration',${oldGeneration},'newGeneration',${newGeneration})`),
        `WHEN ${oldGeneration} IS NOT ${newGeneration}`);
      trigger(`collections_${event.toLowerCase()}`,event,"collections","");
      trigger(`settings_${event.toLowerCase()}`,event,"settings","",`WHEN ${row}.key='analysis'`);
    }
    const mapSource=(row:string,condition="1")=>`INSERT INTO query_projection_scopes(kind,scope_id) SELECT 'map-source',${row}.id WHERE (${condition}) AND EXISTS(SELECT 1 FROM maps WHERE source_id=${row}.id)
      ON CONFLICT(kind,scope_id) DO UPDATE SET desired_version=desired_version+1;`;
    const cSource=(row:string)=>`INSERT INTO query_projection_scopes(kind,scope_id) SELECT 'c-source',${row}.id WHERE EXISTS(SELECT 1 FROM incident_recipes WHERE source_id=${row}.id)
      ON CONFLICT(kind,scope_id) DO UPDATE SET desired_version=desired_version+1;`;
    const sourceRows=(row:string,condition="1")=>`INSERT INTO query_projection_scopes(kind,scope_id) SELECT 'source-locations',${row}.id WHERE (${condition}) AND EXISTS(SELECT 1 FROM locations WHERE source_id=${row}.id)
      ON CONFLICT(kind,scope_id) DO UPDATE SET desired_version=desired_version+1;`;
    trigger("sources_update","UPDATE OF enabled,configured,config_revision","sources",sourceRows("NEW","OLD.enabled IS NOT NEW.enabled OR OLD.configured IS NOT NEW.configured")+mapSource("NEW","OLD.enabled IS NOT NEW.enabled OR OLD.configured IS NOT NEW.configured")+cSource("NEW"),
      "WHEN OLD.enabled IS NOT NEW.enabled OR OLD.configured IS NOT NEW.configured OR OLD.config_revision IS NOT NEW.config_revision");
    trigger("sources_delete","DELETE","sources",sourceRows("OLD")+mapSource("OLD")+cSource("OLD"));
    const resource=(name:string,event:string,table:string,when="")=>db.exec(`CREATE TRIGGER query_resource_${name} AFTER ${event} ON ${table} ${when}
      BEGIN UPDATE query_projection_state SET resource_revision=resource_revision+1 WHERE id=1; END;`);
    for(const event of ["INSERT","DELETE","UPDATE"]){
      resource(`locations_${event.toLowerCase()}`,event,"locations",event==="UPDATE"?
        "WHEN OLD.source_id IS NOT NEW.source_id OR OLD.source_key IS NOT NEW.source_key OR OLD.replay_id IS NOT NEW.replay_id OR OLD.locator IS NOT NEW.locator OR OLD.sha256 IS NOT NEW.sha256 OR OLD.metadata IS NOT NEW.metadata OR OLD.available IS NOT NEW.available":"");
      const row=event==="DELETE"?"OLD":"NEW";
      resource(`map_scans_${event.toLowerCase()}`,event==="UPDATE"?"UPDATE OF current_generation":event,"map_scans",event==="UPDATE"?
        "WHEN OLD.current_generation IS NOT NEW.current_generation":`WHEN ${row}.current_generation IS NOT NULL`);
      resource(`maps_${event.toLowerCase()}`,event,"maps",`WHEN EXISTS(SELECT 1 FROM map_scans WHERE source_id=${row}.source_id AND current_generation=${row}.generation)${event==="UPDATE"?
        " AND (OLD.md5 IS NOT NEW.md5 OR OLD.locator IS NOT NEW.locator OR OLD.state IS NOT NEW.state OR OLD.metadata IS NOT NEW.metadata)":""}`);
    }
    resource("sources_update","UPDATE OF enabled,configured,config_revision","sources","WHEN OLD.enabled IS NOT NEW.enabled OR OLD.configured IS NOT NEW.configured OR OLD.config_revision IS NOT NEW.config_revision");
    resource("sources_delete","DELETE","sources");
    resource("replays_update","UPDATE OF metadata,merged_into","replays","WHEN OLD.metadata IS NOT NEW.metadata OR OLD.merged_into IS NOT NEW.merged_into");
    // Schema 20 already has the scalar values. Only previously hidden canonical rows
    // and paused badges need one bounded refresh; migration never rebuilds all rows.
    db.exec(`INSERT INTO query_projection_dirty(id) SELECT id FROM replays r WHERE merged_into IS NULL AND NOT EXISTS(SELECT 1 FROM query_projection q WHERE q.id=r.id)
      ON CONFLICT(id) DO UPDATE SET flags=flags|1;
      INSERT INTO query_projection_dirty(id) SELECT id FROM query_projection WHERE analysis='paused' ON CONFLICT(id) DO UPDATE SET flags=flags|1;
      PRAGMA user_version=21;`);
  }
  static migrateVisibility(db:DatabaseSync):void {
    // New kinds cannot downgrade an old untyped or semantic pass already in progress.
    const enqueue=(kind:string,table:"query_projection_scopes"|"source_admission_scopes",condition:string)=>
      `INSERT INTO ${table}(kind,scope_id) SELECT '${kind}',NEW.id WHERE ${condition}
       ON CONFLICT(kind,scope_id) DO UPDATE SET desired_version=desired_version+1;`;
    const changed="(OLD.enabled IS NOT NEW.enabled OR OLD.configured IS NOT NEW.configured)",
      locations=`${changed} AND EXISTS(SELECT 1 FROM locations WHERE source_id=NEW.id)`,
      maps=`${changed} AND EXISTS(SELECT 1 FROM maps WHERE source_id=NEW.id)`;
    db.exec(`DROP TRIGGER query_dirty_sources_update;
      CREATE TRIGGER query_dirty_sources_update AFTER UPDATE OF enabled,configured,config_revision ON sources
      WHEN ${changed} OR OLD.config_revision IS NOT NEW.config_revision BEGIN
      ${enqueue("source-visibility","query_projection_scopes",locations)}
      ${enqueue("map-source-visibility","query_projection_scopes",maps)}
      ${enqueue("c-source","query_projection_scopes","EXISTS(SELECT 1 FROM incident_recipes WHERE source_id=NEW.id)")}
      ${enqueue("source","source_admission_scopes",locations)}
      ${enqueue("map-source","source_admission_scopes",maps)}
      UPDATE query_projection_state SET revision=revision+1 WHERE id=1; END;
      PRAGMA user_version=22;`);
  }
  pendingCount():number{return Number(this.db.prepare("SELECT count(*) AS count FROM query_projection_dirty").get()?.count??0)+(this.invalidation?.pendingCount()??0);}
  revision():string{return String(this.db.prepare("SELECT revision FROM query_projection_state WHERE id=1").get()?.revision??0);}
  resourceRevision():string{return this.invalidation?String(this.db.prepare("SELECT resource_revision FROM query_projection_state WHERE id=1").get()?.resource_revision??0):"0";}
  private scopePage(scope:LibraryQueryInvalidationScope,after:string,limit:number):LibraryQueryInvalidationPage {
    if(scope.kind==="map-publication")return readLibraryMapSemanticPage(this.db,scope,after,limit);
    const sql=scope.kind==="c-source"?"SELECT replay_id AS id FROM incident_recipes WHERE source_id=? AND replay_id>? ORDER BY replay_id LIMIT ?":
      ["source-locations","source-visibility"].includes(scope.kind)?"SELECT replay_id AS id FROM locations WHERE source_id=? AND replay_id>? GROUP BY replay_id ORDER BY replay_id LIMIT ?":
      ["map-md5","map-visibility"].includes(scope.kind)?"SELECT id FROM query_projection WHERE map_identity=? AND id>? ORDER BY id LIMIT ?":
      ["map-source","map-source-visibility"].includes(scope.kind)?"SELECT m.source_key AS id,m.md5 FROM maps m JOIN map_scans g ON g.source_id=m.source_id AND g.current_generation=m.generation WHERE m.source_id=? AND m.source_key>? ORDER BY m.source_key LIMIT ?":undefined;
    if(!sql)throw Error(`Unknown library query invalidation scope: ${scope.kind}`);
    const rows=this.db.prepare(sql).all(scope.scopeId,after,limit+1),more=rows.length>limit;if(more)rows.pop();
    return{ids:rows.map(row=>String(["map-source","map-source-visibility"].includes(scope.kind)?row.md5:row.id)),...(more?{next:String(rows[rows.length-1].id)}:{})};
  }
  /** Returns the part of the replay budget already used to bring map identities up to date. */
  private expand(limit:number):number {
    const invalidation=this.invalidation;if(!invalidation)return 0;
    // Size the page for the pass the queue will claim or resume. Only a first
    // publication has a single generation to read and no old metrics to compare.
    const head=this.db.prepare(`SELECT kind,scope_id, CASE WHEN kind='map-publication' THEN
      json_type(CASE WHEN pass_version=0 THEN desired_metadata ELSE pass_metadata END,'$.oldGeneration')='null'
      END AS first_publication FROM query_projection_scopes ORDER BY sequence LIMIT 1`);
    const first=head.get();if(!first)return 0;
    const select=(scope:LibraryQueryInvalidationScope,after:string,bound:number)=>this.scopePage(scope,after,bound);
    const markIds=(ids:readonly string[],scope:LibraryQueryInvalidationScope)=>{
      // A map scope marks the indexed rows that use its map (scopePage) and binds each to it again. Queue it only when
      // an indexed row uses the map or a row waiting for a full rebuild (the only writer of map_identity) now names it:
      // rows written later are bound when written and indexed from the current map list. A first osu! stable map list
      // otherwise queues an update for each of its thousands of maps that no replay uses. CROSS JOIN keeps
      // the scan on the waiting rows; the list is built at most once per page, only when a map has no indexed row.
      if(["map-source","map-source-visibility","map-publication"].includes(scope.kind)){
        const used=new Set(this.db.prepare(`SELECT value AS md5 FROM json_each(?) WHERE EXISTS(SELECT 1 FROM query_projection WHERE map_identity=value)
          OR value IN (SELECT ${replayMapIdentitySql("r")} FROM query_projection_dirty d CROSS JOIN replays r ON r.id=d.id WHERE (d.flags & 1)<>0)`)
          .all(JSON.stringify(ids)).map(row=>String(row.md5)));
        for(const id of ids)if(used.has(id))invalidation.enqueue(scope.kind==="map-source-visibility"?"map-visibility":"map-md5",id);
      }
      else {
        const mark=this.db.prepare("INSERT INTO query_projection_dirty(id,flags) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET flags=flags|excluded.flags");
        for(const id of ids){
          if(scope.kind==="map-md5")this.options.onMapReplay?.(id);
          if(scope.kind==="source-locations")this.options.onSourceReplay?.(id);
          if(["source-visibility","map-visibility"].includes(scope.kind))this.options.onVisibilityReplay?.(id);
          mark.run(id,scope.kind==="c-source"?2:["source-locations","source-visibility"].includes(scope.kind)?8:4);
        }
      }
    };
    if(first.kind!=="map-md5"){
      const bound=first.first_publication&&limit>1?64:Math.min(limit,256);
      invalidation.expandInTransaction(bound,select,markIds);
      return 0;
    }
    // Map pages select by projected identity. Publish waiting rows first, then
    // spend any remaining capacity on maps even if new writes arrive every turn.
    // A one-row writer can still fold a map refresh into its own pending update
    // when that single replay is already indexed under this map.
    let used=0;
    const waiting=this.db.prepare("SELECT id FROM query_projection_dirty LIMIT 2").all();
    if(waiting.length){
      const sameMap=limit===1&&waiting.length===1&&this.db.prepare(
        "SELECT 1 FROM query_projection WHERE id=? AND map_identity=?").get(waiting[0].id,first.scope_id);
      if(!sameMap){
        used=this.flushRows(limit);
        if(used===limit)return used;
      }
    }
    // Bound both callback work and queue advances, including empty maps. Each
    // expansion still owns its durable cursor and any requested follow-up pass.
    const mapLimit=Math.min(limit-used,8);
    let remaining=mapLimit;
    for(let i=0;i<mapLimit&&remaining>0;i++){
      if(i>0&&head.get()?.kind!=="map-md5")break;
      remaining-=invalidation.expandInTransaction(remaining,select,markIds).processed;
    }
    return used;
  }
  flushInTransaction(limit=128,upgradeIds?:readonly string[]):{updated:number;pending:number}{
    if(!Number.isInteger(limit)||limit<1||limit>1024)throw new Error("Invalid library projection batch limit");
    const used=upgradeIds?0:this.expand(limit);
    const updated=used+(used<limit?this.flushRows(limit-used,upgradeIds):0);
    return{updated,pending:this.pendingCount()};
  }
  private flushRows(limit:number,upgradeIds?:readonly string[]):number {
    this.db.exec("DELETE FROM temp.query_projection_work");
    if(upgradeIds)this.db.prepare("INSERT INTO temp.query_projection_work SELECT value,1 FROM json_each(?)").run(JSON.stringify(upgradeIds));
    else this.db.prepare(`INSERT INTO temp.query_projection_work SELECT id${this.invalidation?",flags":""} FROM query_projection_dirty ORDER BY id LIMIT ?`).run(limit);
    // Expansion callbacks can add FULL work. Inspect the final bounded work set,
    // preserving FULL dominance independently for each row and each patch family.
    const work=this.db.prepare(`SELECT count(*) AS count${this.invalidation?`,max(flags & 1) AS full,
      max(CASE WHEN (flags & 1)=0 THEN flags & 2 ELSE 0 END) AS incidents,
      max(CASE WHEN (flags & 1)=0 THEN flags & 4 ELSE 0 END) AS display,
      max(CASE WHEN (flags & 1)=0 THEN flags & 8 ELSE 0 END) AS source`:""} FROM temp.query_projection_work`).get();
    const updated=Number(work?.count??0);
    if(!updated)return 0;
    for(const row of this.db.prepare(`SELECT id FROM temp.query_projection_work${this.invalidation?" WHERE (flags & 1)<>0":""}`).all())this.options.onMetricPresentation?.(String(row.id));
    if(!this.invalidation||Number(work?.full))this.rebuildScalars();
    if(this.invalidation)this.patchScalars(Number(work?.incidents)|Number(work?.display)|Number(work?.source));
    if(this.submission)for(const row of this.db.prepare("SELECT id FROM temp.query_projection_work WHERE (flags & 9)<>0").all())
      this.submission.refresh(String(row.id));
    if(this.identity)this.repairAnalysis(this.db.prepare(`SELECT id FROM temp.query_projection_work${this.invalidation?" WHERE (flags & 3)<>0":""}`).all().map(row=>String(row.id)));
    this.db.exec("DELETE FROM query_projection_dirty WHERE id IN (SELECT id FROM temp.query_projection_work)");
    return updated;
  }
  private patchResults(ids:string,onlyChanges=false):void {
    // A failure changes grade and suppresses PP and If FC in the presentation
    // only. Re-read those values from current targets if that evidence changes.
    this.db.exec(keepShownSql(ids));
    this.db.exec(`${libraryScopedScalarCte(ids,this.contentOwners,!!this.invalidation)}
      UPDATE query_projection SET completion=p.completion,full_combo=p.full_combo,grade=p.grade,pp=p.pp,fc=p.fc,
        filter_evidence_revision=p.filter_evidence_revision FROM projected p WHERE query_projection.id=p.id
        ${onlyChanges?"AND (query_projection.completion IS NOT p.completion OR query_projection.full_combo IS NOT p.full_combo)":""}`);
    this.db.exec(restoreShownSql);
  }
  private rebuildScalars():void {
    const ids=`SELECT id FROM temp.query_projection_work${this.invalidation?" WHERE (flags & 1)<>0":""}`;
    const cte=libraryScopedScalarCte(ids,this.contentOwners,!!this.invalidation);
    const extraColumns=(this.accelerated?",search_text,source_mask,mod_tokens":"")+(this.invalidation?",visible":"");
    const extraValues=(this.accelerated?`,lower(coalesce(title,'')||' '||coalesce(artist,'')||' '||coalesce(difficulty,'')||' '||coalesce(mapper,'')||' '||coalesce(player,'')),
      coalesce((SELECT sum(CASE value WHEN 'stable' THEN 1 WHEN 'replays' THEN 2 WHEN 'lazer' THEN 4 WHEN 'imported' THEN 8 ELSE 0 END) FROM json_each(source_kinds)),0),
      CASE WHEN mods IS NULL THEN NULL ELSE '|'||coalesce((SELECT group_concat(hex(value),'|') FROM json_each(mods)),'')||'|' END`:"")+
      (this.invalidation?",EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=projected.id AND s.enabled=1 AND s.configured=1)":"");
    this.db.exec(`${keepShownSql(ids)}
      DELETE FROM query_projection WHERE id IN (${ids});
      INSERT INTO query_projection(${LIBRARY_QUERY_PROJECTION_COLUMNS}${extraColumns}) ${cte} SELECT ${LIBRARY_QUERY_PROJECTION_COLUMNS}${extraValues} FROM projected;
      ${restoreShownSql}`);
  }
  private patchScalars(flags:number):void {
    const sourceIds="SELECT id FROM temp.query_projection_work WHERE (flags & 1)=0 AND (flags & 8)<>0";
    if(flags&8)this.patchResults(`SELECT id FROM query_projection WHERE id IN (${sourceIds}) AND filter_evidence_revision='${LIBRARY_FILTER_EVIDENCE_REVISION}'`,true);
    if(flags&8)this.db.exec(`WITH affiliation AS MATERIALIZED (SELECT id,
      (SELECT json_group_array(kind) FROM (SELECT DISTINCT s.kind FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=q.id AND s.enabled=1 AND s.configured=1 ORDER BY s.kind)) AS kinds,
      EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id WHERE l.replay_id=q.id AND s.enabled=1 AND s.configured=1 AND l.available=1) AS available
      FROM query_projection q WHERE id IN (${sourceIds}))
      UPDATE query_projection SET (source_kinds,source_mask,visible,available)=(SELECT kinds,
        coalesce((SELECT sum(CASE value WHEN 'stable' THEN 1 WHEN 'replays' THEN 2 WHEN 'lazer' THEN 4 WHEN 'imported' THEN 8 ELSE 0 END) FROM json_each(kinds)),0),json_array_length(kinds)>0,available
        FROM affiliation WHERE affiliation.id=query_projection.id) WHERE id IN (${sourceIds});`);
    const cIds="SELECT id FROM temp.query_projection_work WHERE (flags & 1)=0 AND (flags & 2)<>0";
    if(flags&2)this.db.exec(`UPDATE query_projection SET incidents=NULL WHERE id IN (${cIds});
      UPDATE query_projection SET analysis=CASE WHEN EXISTS(SELECT 1 FROM metric_targets t JOIN metric_results r ON r.replay_id=t.replay_id AND r.slot=t.slot AND r.stage=t.stage
        AND r.input_key=t.input_key AND r.producer_version=t.producer_version WHERE t.replay_id=query_projection.id AND t.slot='numerical')
        THEN 'analysed' ELSE 'none' END WHERE id IN (${cIds}) AND analysis IN ('analysed','none');`);
    const displayIds="SELECT id FROM temp.query_projection_work WHERE (flags & 1)=0 AND (flags & 4)<>0";
    if(flags&4)this.db.exec(`WITH chosen AS MATERIALIZED (SELECT r.id,r.metadata,
      ${currentDisplayMapMetadataSql("q.map_identity")} AS map_metadata
      FROM replays r JOIN query_projection q ON q.id=r.id WHERE r.id IN (${displayIds})),
      display AS (SELECT id,
        nullif(coalesce(json_extract(map_metadata,'$.map.title'),json_extract(map_metadata,'$.title'),json_extract(metadata,'$.nativeScore.mapMetadata.title')),'') AS title,
        nullif(coalesce(json_extract(map_metadata,'$.map.artist'),json_extract(map_metadata,'$.artist'),json_extract(metadata,'$.nativeScore.mapMetadata.artist')),'') AS artist,
        nullif(coalesce(json_extract(map_metadata,'$.map.difficulty'),json_extract(map_metadata,'$.difficultyName'),json_extract(metadata,'$.nativeScore.mapMetadata.difficultyName')),'') AS difficulty,
        nullif(coalesce(json_extract(map_metadata,'$.map.creator'),json_extract(map_metadata,'$.mapper'),json_extract(metadata,'$.nativeScore.mapMetadata.mapper')),'') AS mapper FROM chosen)
      UPDATE query_projection SET (title,artist,difficulty,mapper)=(SELECT title,artist,difficulty,mapper FROM display WHERE display.id=query_projection.id) WHERE id IN (${displayIds});
      UPDATE query_projection SET search_text=lower(coalesce(title,'')||' '||coalesce(artist,'')||' '||coalesce(difficulty,'')||' '||coalesce(mapper,'')||' '||coalesce(player,'')) WHERE id IN (${displayIds});`);
  }
}
