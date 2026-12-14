import type { DatabaseSync } from "node:sqlite";
import type { LibraryAnalysisSettings } from "../../../../shared/replay-library-metrics";
import type { LibraryStatusAnalysis } from "../../../../shared/replay-library";
import { libraryKnownNonstandardSql } from "./library-recorded-evidence";
import { LIBRARY_NUMERIC_PROJECTION_VERSION, LIBRARY_TIMELINE_PROJECTION_VERSION, LIBRARY_RECONSTRUCTED_FC_VERSION } from "../../../../shared/library-analysis";
import { LIBRARY_P_PRODUCER_VERSION } from "./library-performance-versions";
import { legacyMapFailure } from "./library-preparation-store";

/** A map source still on its first check: osu!lazer before its first completed scan, or osu! stable
 * before both its first scan and its map list. Map failures recorded meanwhile are re-queued once those
 * finish, so status counts them as awaiting inputs rather than failed. */
const MAP_SOURCE_FIRST_CHECK = `SELECT 1 FROM sources s WHERE s.enabled=1 AND s.configured=1 AND (s.kind='lazer' AND s.baseline_complete=0
  OR s.kind='stable' AND (s.baseline_complete=0 OR NOT EXISTS(SELECT 1 FROM map_scans g WHERE g.source_id=s.id AND g.current_generation IS NOT NULL))) LIMIT 1`;

/** Registers a per-replay refresh whose statements are compiled once. Nested statements
 * run inside the calling trigger's statement and transaction; they write only TEMP rows. */
function refreshFunction(db: DatabaseSync, name: string, sql: string[]): void {
  const statements = sql.map(text => db.prepare(text));
  db.function(name, { useBigIntArguments: true }, id => {
    for (const statement of statements) statement.run(id);
    return null;
  });
}
/** A row trigger's calls: the old key when an update moves the row, then the current key. */
function calls(name: string, event: string, key: string): string {
  if (event === "DELETE") return `SELECT ${name}(OLD.${key});`;
  return (event === "UPDATE" ? `SELECT ${name}(OLD.${key}) WHERE OLD.${key}<>NEW.${key}; ` : "") + `SELECT ${name}(NEW.${key});`;
}

/** Connection-local, transactionally maintained summaries. No persistent schema or
 * work admission changes. Initialization reads existing intents once; status reads
 * only fixed-cardinality summaries, plus the small sources table while a map
 * failure is counted. Mutation refreshes use replay PK indexes.
 *
 * Triggers on stored tables make one function call per changed row; the function runs
 * the replay's refresh through statements compiled once here. A trigger body is compiled
 * into every statement that writes its table, so inline refresh SQL made each such write
 * also compile the status queries. The calls run inside the writing statement, so a
 * failed statement or rolled-back transaction also undoes the refresh. */
export class LibraryAnalysisActivityStore {
  constructor(private readonly db: DatabaseSync) {
    db.function("library_activity_map_failure", { deterministic: true },
      (stage, error) => (stage === "P" || stage === "S") && legacyMapFailure(stage, error) ? 1 : 0);
    // The first-check retry policy also covers timeouts and failed reads. Only
    // definitive absence can be described as a missing map in the Library.
    db.function("library_activity_failure_kind", { deterministic: true }, (stage, error) => {
      if ((stage === "P" && error === "Exact library map is unavailable for performance calculation") ||
          (stage === "S" && error === "Exact beatmap is unavailable in enabled sources")) return "missing-map";
      return error === "Replay has no embedded frames" ? "no-frames" : "other";
    });
    const eligibility = (id: string) => `CASE WHEN NOT EXISTS(SELECT 1 FROM replays r WHERE r.id=${id}
      AND r.merged_into IS NULL AND NOT ${libraryKnownNonstandardSql("r.id", "r.metadata")}) THEN 0
      WHEN EXISTS(SELECT 1 FROM locations l JOIN sources s ON s.id=l.source_id
        WHERE l.replay_id=${id} AND s.enabled=1 AND s.configured=1) THEN 2 ELSE 1 END`;
    db.exec(`CREATE TEMP TABLE analysis_activity_work(kind TEXT, replay_id TEXT, slot TEXT,
      stage TEXT, state TEXT, reason TEXT, eligibility INTEGER, map_failure INTEGER, failure_kind TEXT, PRIMARY KEY(kind,replay_id,slot));
      CREATE INDEX temp.analysis_activity_replay ON analysis_activity_work(replay_id);
      CREATE TEMP TABLE analysis_failure_counts(checking INTEGER PRIMARY KEY,replays INTEGER,missing_map INTEGER,no_frames INTEGER);
      INSERT INTO analysis_failure_counts VALUES(0,0,0,0),(1,0,0,0);
      CREATE TEMP TABLE analysis_activity_counts(kind TEXT,stage TEXT,state TEXT,reason TEXT,eligibility INTEGER,map_failure INTEGER,n INTEGER NOT NULL,
        PRIMARY KEY(kind,stage,state,reason,eligibility,map_failure));
      CREATE TEMP TRIGGER activity_count_insert AFTER INSERT ON analysis_activity_work BEGIN
        INSERT INTO analysis_activity_counts VALUES(NEW.kind,NEW.stage,NEW.state,NEW.reason,NEW.eligibility,NEW.map_failure,1)
          ON CONFLICT(kind,stage,state,reason,eligibility,map_failure) DO UPDATE SET n=n+1;
      END;
      CREATE TEMP TRIGGER activity_count_delete AFTER DELETE ON analysis_activity_work BEGIN
        UPDATE analysis_activity_counts SET n=n-1 WHERE kind=OLD.kind AND stage=OLD.stage AND state=OLD.state
          AND reason=OLD.reason AND eligibility=OLD.eligibility AND map_failure=OLD.map_failure;
      END;
      CREATE TEMP VIEW analysis_activity_intents AS
        SELECT 'preparation' AS kind,a.replay_id,a.stage AS slot,a.stage,a.state,a.reason,${eligibility("a.replay_id")} AS eligibility,
          CASE WHEN a.state='failed' THEN library_activity_map_failure(a.stage,a.error) ELSE 0 END AS map_failure,
          CASE WHEN a.state='failed' THEN library_activity_failure_kind(a.stage,a.error) END AS failure_kind
        FROM main.analysis_requests a INDEXED BY sqlite_autoindex_analysis_requests_1
        WHERE a.stage IN ('P','S') AND a.state IN ('queued','running','failed')
        UNION ALL
        SELECT 'metric',j.replay_id,j.slot,j.stage,j.state,j.reason,${eligibility("j.replay_id")},0,
          CASE WHEN j.state='failed' THEN library_activity_failure_kind(j.stage,j.error) END
        FROM main.metric_jobs j JOIN main.metric_targets t ON t.replay_id=j.replay_id AND t.slot=j.slot
          AND t.stage=j.stage AND t.input_key=j.input_key AND t.producer_version=j.producer_version AND t.generation=j.generation
        WHERE j.stage IN ('P','S') AND j.slot<>'incidents' AND j.state IN ('queued','running','failed')
          AND (j.reason IN ('strip-repair','clock-enrichment') OR NOT EXISTS(SELECT 1 FROM main.metric_results c WHERE c.replay_id=j.replay_id AND c.slot=j.slot
            AND c.stage=j.stage AND c.input_key=j.input_key AND c.producer_version=j.producer_version));`);
    // Maintain both views of a first map check so its completion requires no
    // per-replay refresh. Remove the old contribution, then add the new one.
    // MIN is 1 only if every counted failure for this replay has that cause.
    for (const event of ["INSERT", "DELETE"]) {
      const ref = event === "INSERT" ? "NEW" : "OLD";
      for (const timing of ["BEFORE", "AFTER"]) {
        const delta = timing === "BEFORE" ? "-" : "+";
        db.exec(`CREATE TEMP TRIGGER activity_failure_${timing}_${event} ${timing} ${event} ON analysis_activity_work
          WHEN ${ref}.state='failed' AND ${ref}.eligibility<>0 BEGIN
          UPDATE analysis_failure_counts SET (replays,missing_map,no_frames)=(
            SELECT replays ${delta} (count(*)>0),
              missing_map ${delta} coalesce(min(failure_kind='missing-map'),0),
              no_frames ${delta} coalesce(min(failure_kind='no-frames'),0)
            FROM analysis_activity_work WHERE replay_id=${ref}.replay_id AND state='failed' AND eligibility<>0
              AND NOT (checking=1 AND eligibility=2 AND map_failure=1)
          );
        END;`);
      }
    }
    db.exec("INSERT INTO analysis_activity_work SELECT * FROM analysis_activity_intents");
    refreshFunction(db, "library_activity_refresh", ["DELETE FROM analysis_activity_work WHERE replay_id=?",
      "INSERT INTO analysis_activity_work SELECT * FROM analysis_activity_intents WHERE replay_id=?"]);
    for (const table of ["analysis_requests", "metric_jobs", "metric_targets", "metric_results", "locations"]) {
      for (const event of ["INSERT", "DELETE", "UPDATE"]) {
        db.exec(`CREATE TEMP TRIGGER activity_${table}_${event} AFTER ${event} ON main.${table} BEGIN
          ${calls("library_activity_refresh", event, "replay_id")} END;`);
      }
    }
    db.exec(`CREATE TEMP TRIGGER activity_replay_update AFTER UPDATE OF merged_into,metadata ON main.replays BEGIN
      SELECT library_activity_refresh(NEW.id); END;
      CREATE TEMP TRIGGER activity_source_update AFTER UPDATE OF enabled,configured ON main.sources
        WHEN OLD.enabled<>NEW.enabled OR OLD.configured<>NEW.configured BEGIN
        DELETE FROM analysis_activity_work WHERE replay_id IN (SELECT replay_id FROM main.locations WHERE source_id=NEW.id);
        INSERT INTO analysis_activity_work SELECT * FROM analysis_activity_intents
          WHERE replay_id IN (SELECT replay_id FROM main.locations WHERE source_id=NEW.id);
      END;`);
    // Coverage is a separate per-replay population, never the changing number of
    // preparation/metric jobs. Cache reverse owner lookups locally: the durable
    // presentation-owner table deliberately has no owner_id index.
    db.exec(`CREATE TEMP TABLE analysis_progress_replays(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,completed INTEGER NOT NULL);
      CREATE INDEX temp.analysis_progress_owner ON analysis_progress_replays(owner_id);
      CREATE TEMP TABLE analysis_progress_counts(completed INTEGER PRIMARY KEY,n INTEGER NOT NULL);
      INSERT INTO analysis_progress_counts VALUES(0,0),(1,0);
      CREATE TEMP TRIGGER progress_count_insert AFTER INSERT ON analysis_progress_replays BEGIN
        UPDATE analysis_progress_counts SET n=n+1 WHERE completed=NEW.completed;
      END;
      CREATE TEMP TRIGGER progress_count_delete AFTER DELETE ON analysis_progress_replays BEGIN
        UPDATE analysis_progress_counts SET n=n-1 WHERE completed=OLD.completed;
      END;
      CREATE TEMP TRIGGER progress_count_update AFTER UPDATE OF completed ON analysis_progress_replays
        WHEN OLD.completed<>NEW.completed BEGIN
        UPDATE analysis_progress_counts SET n=n-1 WHERE completed=OLD.completed;
        UPDATE analysis_progress_counts SET n=n+1 WHERE completed=NEW.completed;
      END;
      CREATE TEMP VIEW analysis_progress_population AS SELECT r.id,coalesce(o.owner_id,r.id) AS owner_id,
        (SELECT count(*) FROM main.metric_targets t JOIN main.metric_results c ON c.replay_id=t.replay_id AND c.slot=t.slot
          AND c.stage=t.stage AND c.input_key=t.input_key AND c.producer_version=t.producer_version
          WHERE t.replay_id=coalesce(o.owner_id,r.id) AND (
            t.stage='P' AND t.producer_version='${LIBRARY_P_PRODUCER_VERSION}' AND t.slot IN ('calculated-map','aggregate-pp','fc-pp')
            OR t.stage='S' AND (t.slot='numerical' AND t.producer_version='${LIBRARY_NUMERIC_PROJECTION_VERSION}'
              OR t.slot='timeline-pp' AND t.producer_version='${LIBRARY_TIMELINE_PROJECTION_VERSION}'
              OR t.slot='fc-pp' AND t.producer_version='${LIBRARY_RECONSTRUCTED_FC_VERSION}')))=5 AS completed
        FROM main.replays r LEFT JOIN main.content_identity_metric_owners o ON o.replay_id=r.id
        WHERE r.merged_into IS NULL AND NOT EXISTS(SELECT 1 FROM main.deleted_replays x WHERE x.replay_id=r.id)
          AND NOT ${libraryKnownNonstandardSql("r.id", "r.metadata")};
      INSERT INTO analysis_progress_replays SELECT * FROM analysis_progress_population;`);
    refreshFunction(db, "library_progress_refresh", ["DELETE FROM analysis_progress_replays WHERE id=?",
      "INSERT INTO analysis_progress_replays SELECT * FROM analysis_progress_population WHERE id=?"]);
    refreshFunction(db, "library_progress_owner_refresh", [`UPDATE analysis_progress_replays SET completed=(SELECT completed
      FROM analysis_progress_population p WHERE p.id=analysis_progress_replays.id) WHERE owner_id=?`]);
    for(const [table,key] of [["replays","id"],["locations","replay_id"],["deleted_replays","replay_id"],["content_identity_metric_owners","replay_id"]]){
      for(const event of ["INSERT","DELETE","UPDATE"]){
        db.exec(`CREATE TEMP TRIGGER progress_${table}_${event} AFTER ${event} ON main.${table} BEGIN
          ${calls("library_progress_refresh",event,key)} END;`);
      }
    }
    for(const table of ["metric_targets","metric_results"]){
      for(const event of ["INSERT","DELETE","UPDATE"]){
        db.exec(`CREATE TEMP TRIGGER progress_${table}_${event} AFTER ${event} ON main.${table} BEGIN
          ${calls("library_progress_owner_refresh",event,"replay_id")} END;`);
      }
    }
  }
  read(settings: LibraryAnalysisSettings): LibraryStatusAnalysis {
    const value: LibraryStatusAnalysis = { unit: "work-items", queued: 0, awaitingInputs: 0, deferred: 0,
      failed: 0, running: 0, held: 0, retiring: 0, mode: settings.mode, userPaused: settings.userPaused,
      viewerHold: false, batteryHold: false, resumePending: false };
    const progress=this.db.prepare("SELECT sum(n) AS total,sum(CASE WHEN completed=1 THEN n ELSE 0 END) AS completed FROM analysis_progress_counts").get();
    value.progress={unit:"replays",total:Number(progress?.total),completed:Number(progress?.completed),ready:false};
    let mapSourceChecking: boolean | undefined;
    for (const row of this.db.prepare("SELECT kind,stage,state,reason,eligibility,map_failure,n FROM analysis_activity_counts WHERE n>0").all()) {
      if (row.eligibility === 0) continue;
      const n = Number(row.n);
      if (row.state === "failed") {
        if (row.map_failure === 1 && row.eligibility === 2 && (mapSourceChecking ??= !!this.db.prepare(MAP_SOURCE_FIRST_CHECK).get()))
          value.awaitingInputs += n;
        else value.failed += n;
        continue;
      }
      if (row.eligibility === 1 || row.stage === "S" && (settings.mode === "off" || settings.mode === "demand" && ["background","strip-repair","clock-enrichment"].includes(String(row.reason))))
        value.deferred += n;
      else if (row.state === "running") value.running += n;
      else if (row.kind === "preparation") value.awaitingInputs += n;
      else value.queued += n;
    }
    const failures = value.failed ? this.db.prepare("SELECT replays,missing_map,no_frames FROM analysis_failure_counts WHERE checking=?")
      .get(mapSourceChecking ? 1 : 0) : undefined;
    const replays = Number(failures?.replays ?? 0), missingMap = Number(failures?.missing_map ?? 0), noFrames = Number(failures?.no_frames ?? 0);
    value.failureSummary = { replays, missingMap, noFrames, other: replays - missingMap - noFrames };
    return value;
  }
}
