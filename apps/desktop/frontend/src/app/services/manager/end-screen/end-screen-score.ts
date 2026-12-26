import type { OsuReplay } from "../../../model/OsuReplay";
import { legacyModDisplayAcronyms } from "../../../model/replay-mod-acronyms";
import type { FullMapPerformance } from "../../analysis/performance/PerformanceTimelineService";
import type { ReplayCompletion } from "./end-screen-plan";

type HitPair = readonly [number, number];

export interface EndScreenScore {
  client: "stable" | "lazer";
  map: { artist: string; title: string; version: string; creator: string; maxCombo?: number; stars?: number };
  background?: CanvasImageSource;
  player: string;
  playedAt?: number;
  mods: readonly string[];
  failedAtMs?: number;
  pp?: number;
  ur?: number;
  /** Reconstructed HUD misses, independent of saved judgement totals. */
  sliderErrors?: { breaks?: number; ticks?: number; ends?: number };
  /** Independent saved evidence for native replays lacking the complete judgement/header pair. */
  recordedLazer?: { rank?: string; score?: number; combo?: number };
  stable?: {
    n300: number;
    n100: number;
    n50: number;
    geki?: number;
    katu?: number;
    miss: number;
    score: number;
    combo: number;
    perfect: boolean;
    life: ReadonlyArray<readonly [number, number]>;
  };
  lazer?: {
    great: number;
    ok: number;
    meh: number;
    miss: number;
    tick?: HitPair;
    smallTick?: HitPair;
    tail?: HitPair;
    score: number;
    combo: number;
    rank?: string;
    /** The saved slider statistics do not establish an accuracy denominator. */
    accuracyUnavailable?: true;
  };
}

export interface EndScreenScoreInput {
  replay: OsuReplay;
  completion: ReplayCompletion;
  beatmap: Omit<EndScreenScore["map"], "stars">;
  fullMap: FullMapPerformance;
  unstableRate?: number;
  lastFrameTimeMs: number;
  /** Simulator's terminal scoring cutoff, after any Easy retries. */
  failureTimeMs?: number;
}

export const STABLE_MOD_ORDER: readonly string[] = [
  "TD",
  "PF",
  "SD",
  "EZ",
  "HD",
  "HR",
  "NC",
  "DT",
  "NM",
  "SV2",
  "TP",
  "SO",
  "RX",
  "NF",
  "HT",
  "AP",
  "AT",
];

export function endScreenClient(replay: OsuReplay): EndScreenScore["client"] {
  return replay.sourceClient ?? (replay.lazerScoreMetadata ? "lazer" : "stable");
}

function displayMods(replay: OsuReplay, client: EndScreenScore["client"]): string[] {
  if (client === "lazer" && replay.lazerMods !== undefined) return replay.lazerMods.map((mod) => mod.acronym);
  const acronyms = legacyModDisplayAcronyms(replay.mods);
  if (client === "lazer") return acronyms;
  // Flashlight is absent from the reference ranking order, but still determines the silver grade.
  return [
    ...STABLE_MOD_ORDER.filter((mod) => acronyms.includes(mod)),
    ...acronyms.filter((mod) => !STABLE_MOD_ORDER.includes(mod)),
  ];
}

export function buildEndScreenScore({
  replay,
  completion,
  beatmap,
  fullMap,
  unstableRate,
  lastFrameTimeMs,
  failureTimeMs,
}: EndScreenScoreInput): EndScreenScore {
  const client = endScreenClient(replay);
  const failed = completion === "failed";
  const ready = fullMap.status === "ready";
  const score: EndScreenScore = {
    client,
    map: { ...beatmap, stars: ready ? fullMap.sr : undefined },
    player: replay.player,
    playedAt: replay.timestamp,
    mods: displayMods(replay, client),
    pp: ready && !failed ? fullMap.pp : undefined,
    ur: unstableRate,
  };
  if (failed) score.failedAtMs = failureTimeMs ?? lastFrameTimeMs;

  const header = replay.statistics;
  if (client === "lazer" && (!header || !replay.lazerScoreMetadata?.statistics)) {
    score.recordedLazer = { rank: replay.lazerScoreMetadata?.rank, score: header?.score, combo: header?.maxCombo };
    return score;
  }
  if (!header) return score;
  if (client === "stable") {
    score.stable = {
      n300: header.count300,
      n100: header.count100,
      n50: header.count50,
      geki: header.countGeki,
      katu: header.countKatu,
      miss: header.countMiss,
      score: header.score,
      combo: header.maxCombo,
      perfect: header.perfectCombo,
      life: replay.lifeBar?.map(({ time, health }) => [time, health] as const) ?? [],
    };
  } else {
    const native = replay.lazerScoreMetadata;
    const counts = native?.statistics;
    if (!counts) return score;
    // Native dictionaries encode only nonzero results. A missing maximum cannot establish a pair.
    const maxima = native.maximumStatistics;
    const pair = (key: string): HitPair | undefined => {
      const max = maxima?.[key];
      return max === undefined ? undefined : [counts[key] ?? 0, max];
    };
    score.lazer = {
      great: counts.great ?? 0,
      ok: counts.ok ?? 0,
      meh: counts.meh ?? 0,
      miss: counts.miss ?? 0,
      tick: pair("large_tick_hit"),
      smallTick: pair("small_tick_hit"),
      tail: pair("slider_tail_hit"),
      score: header.score,
      combo: header.maxCombo,
      rank: native.rank,
    };
    if (
      !maxima ||
      ["large_tick_hit", "small_tick_hit", "slider_tail_hit"].some((key) => (counts[key] ?? 0) > (maxima[key] ?? 0))
    ) {
      score.lazer.accuracyUnavailable = true;
    }
  }
  return score;
}

export function findPlayEndMs(judgementTimesMs: Iterable<number>): number | undefined {
  let latest: number | undefined;
  for (const time of judgementTimesMs) {
    if (Number.isFinite(time) && (latest === undefined || time > latest)) latest = time;
  }
  return latest;
}
