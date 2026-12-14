import { LIBRARY_NUMERIC_PROJECTION_VERSION } from "../../../../shared/library-analysis";
import {
  libraryManualClockCertificate, libraryRxClockCertificate, type LibraryMetricResult,
} from "../../../../shared/replay-library-metrics";

type Outcome = "passed" | "failed";
type Observation = {
  header?: {
    mode?: number; version?: number; sourceFormat?: string; nativeScoreInfo?: boolean; beatmapMD5?: string;
    modsBitmask?: number; compressedFrames?: { length?: number };
  };
  replayOutcome?: { version?: number; replaySha256?: string; format?: string; terminalLife?: string; rank?: string };
  replaySubmission?: { version?: number; replaySha256?: string; format?: string; scoreInfoPending?: boolean };
  schemaFingerprint?: string;
  nativeScore?: {
    ruleset?: number; rank?: number; isLegacyScore?: boolean;
    beatmap?: { md5?: string }; replay?: { sha256?: string };
  };
};

const hash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const different = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() !== b.toLowerCase();
const parse = <T>(text: unknown): T | undefined => typeof text === "string" ? JSON.parse(text) as T : undefined;
const target = { slot: "numerical", stage: "S", producerVersion: LIBRARY_NUMERIC_PROJECTION_VERSION } as const;

function completion(metric?: LibraryMetricResult): Outcome | undefined {
  const field = metric?.fields?.completion;
  return field?.state === "known" && (field.value === "passed" || field.value === "failed") ? field.value : undefined;
}

/** An exact, current result has already checked the recorded endpoint and the terminal
 * judgement. A comparison can certify the outcome even when it cannot certify timing. */
function analysedOutcome(result: LibraryMetricResult | undefined, version: unknown): Outcome | undefined {
  const p = result?.provenance;
  const value = completion(result);
  if (!result || !p || !value || version !== target.producerVersion ||
      p.projectionVersion !== version || p.scoreOrigin !== "reconstructed" || p.completionEvidence !== "source-domain-coverage-v1" ||
      !["stable", "lazer", "lazer-classic"].includes(String(p.ruleset)) ||
      !hash(p.replaySha256) || !hash(p.mapSha256) || typeof p.mapMd5 !== "string" || !/^[0-9a-f]{32}$/.test(p.mapMd5)) return;
  // A known failure here requires a verified source. Partial coverage alone
  // produces an unknown field in completionMetric.
  if (value === "failed" || p.coverageQualified === true || libraryManualClockCertificate(target, result)?.outcome === true ||
      libraryRxClockCertificate(target, result)?.outcome === true) return value;
  return undefined;
}

/** Input comes only from exact target/result joins and indexed replay locations.
 * Never read files in a query. A surviving life sample, grade, PP or combo alone
 * cannot prove that a play reached its end. Preserve the separate recorded field. */
export function libraryOutcomeEvidence(source: unknown, numerical: unknown, version: unknown, map: unknown,
  mapMd5: unknown, metadata: unknown, observations: unknown): Outcome | "conflict" | "pending" | null {
  const h = parse<LibraryMetricResult>(source), n = parse<LibraryMetricResult>(numerical);
  let recorded: Outcome | undefined;
  for (const metric of [h, n]) {
    const field = metric?.fields?.completion;
    if (field?.state === "unknown" && field.reason === "conflicting-completion-evidence") return "conflict";
    if (metric?.provenance?.completionEvidence !== "recorded-outcome-v1") continue;
    const value = completion(metric);
    if (value && recorded && recorded !== value) return "conflict";
    if (value) recorded = value;
  }
  const analysis = analysedOutcome(n, version);
  const p = parse<LibraryMetricResult>(map)?.provenance;
  const proof = analysis ? n?.provenance : undefined;
  const current = h?.provenance?.replaySha256 ?? proof?.replaySha256 ?? p?.replaySha256;
  if (different(proof?.mapMd5, mapMd5) || different(p?.mapMd5, mapMd5) ||
      different(proof?.mapSha256, p?.mapSha256) || different(proof?.replaySha256, current) ||
      different(p?.replaySha256, current)) return "conflict";

  let failure = analysis === "failed", survived = false, nativeRank = false, pending = false;
  const locations = parse<Array<{metadata?: string | Observation; sha256?: string}>>(observations);
  if (Array.isArray(locations)) for (const location of locations) {
    const sha = location?.sha256;
    if (!hash(sha)) continue;
    const data = typeof location.metadata === "string" ? parse<Observation>(location.metadata) : location.metadata;
    const header = data?.header;
    const length = header?.compressedFrames?.length;
    if (!header || header.mode !== 0 || typeof header.version !== "number" || !Number.isInteger(header.version) ||
        typeof header.beatmapMD5 !== "string" || !/^[a-f0-9]{32}$/i.test(header.beatmapMD5) ||
        different(header.beatmapMD5, mapMd5) || typeof length !== "number" || !Number.isSafeInteger(length) || length < 13) continue;
    const outcome = data?.replayOutcome;
    const bound = outcome?.version === 1 && outcome.replaySha256 === sha && outcome.format === header.sourceFormat;
    if (header.sourceFormat === "stable" && header.version >= 20070101 && header.version < 30000000 &&
        !header.nativeScoreInfo && bound) {
      const mask = header.modsBitmask;
      if (typeof mask !== "number" || !Number.isInteger(mask) || mask < 0 || (mask & 1) !== 0) continue;
      if (outcome.terminalLife === "zero") failure = true;
      if (outcome.terminalLife === "positive") survived = true;
    } else if (header.sourceFormat === "lazer" && header.version >= 30000000) {
      if (bound && outcome.rank === "F") failure = true;
      if (bound && ["XH", "X", "SSH", "SS", "SH", "S", "A", "B", "C", "D"].includes(String(outcome.rank))) nativeRank = survived = true;
      // A retryable decode or pre-upgrade location may still contain a native F.
      // A fully inspected trailer with no optional rank is different.
      const submission = data?.replaySubmission;
      if (header.nativeScoreInfo && (!bound || (submission?.scoreInfoPending === true &&
          submission.replaySha256 === sha && submission.format === "lazer" && submission.version === 1))) pending = true;
      // A native rank is usable only with its own exact replay and chart.
      // Imported stable ranks and Realm's default Passed property are not observations.
      const native = data?.nativeScore;
      if (native?.isLegacyScore === false && native.ruleset === 0 && hash(data?.schemaFingerprint) &&
          native.replay?.sha256 === sha && native.beatmap?.md5 === header.beatmapMD5) {
        if (native.rank === -1) failure = true;
        if (typeof native.rank === "number" && Number.isInteger(native.rank) && native.rank >= 0 && native.rank <= 7) nativeRank = survived = true;
      }
    }
  }

  if (failure && (survived || recorded === "passed")) return "conflict";
  if (recorded) return recorded;
  if (failure) return "failed";
  if (pending && !nativeRank && (analysis || current)) return "pending";
  if (!analysis) return null;
  const header = parse<Observation>(metadata)?.header;
  if (different(header?.beatmapMD5, proof?.mapMd5)) return "conflict";
  return "passed";
}
