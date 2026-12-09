import type { LibraryComboReason, LibraryComboTier } from "../../../../shared/library-query";
import type { LibraryMetricResult } from "../../../../shared/replay-library-metrics";
import { libraryManualClockCertificate, libraryRxClockCertificate } from "../../../../shared/replay-library-metrics";
import { LIBRARY_NUMERIC_PROJECTION_VERSION } from "../../../../shared/library-analysis";

/** Stored in the scalar projection only. A positive code is a confirmed FC. */
export const COMBO = {
  analysisWithRecordedPass: 1, analysisPass: 2, scoreMax: 3, recordedFlag: 4,
  breaks: 0, misses: -1, failed: -2, conflict: -3, unanalysed: -4,
} as const;

export function libraryComboPresentation(evidence: unknown): {comboTier: LibraryComboTier; comboReason: LibraryComboReason} {
  switch (evidence) {
    case COMBO.scoreMax: return {comboTier:"pfc", comboReason:"score-max"};
    case COMBO.recordedFlag: return {comboTier:"fc", comboReason:"recorded-flag"};
    case COMBO.analysisWithRecordedPass:
    case COMBO.analysisPass: return {comboTier:"fc", comboReason:"analysis"};
    case COMBO.breaks: return {comboTier:"none", comboReason:"breaks"};
    case COMBO.misses: return {comboTier:"none", comboReason:"misses"};
    case COMBO.failed: return {comboTier:"none", comboReason:"failed"};
    case COMBO.conflict: return {comboTier:"none", comboReason:"conflict"};
    case COMBO.unanalysed: return {comboTier:"none", comboReason:"unanalysed"};
    default: return {comboTier:"none", comboReason:"unknown"};
  }
}

const parse = (raw:unknown):LibraryMetricResult|undefined =>
  typeof raw === "string" ? JSON.parse(raw) as LibraryMetricResult : undefined;
function known(result:LibraryMetricResult|undefined, key:string) {
  const field=result?.fields?.[key];
  return field?.state === "known" ? field.value : undefined;
}
const count = (v:unknown):v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** H is the recorded score, P the exact map for this play, and S the numerical
 * result joined to its current target. Missing H values never borrow S for PFC. */
export function libraryComboEvidence(source:unknown, numerical:unknown, version:unknown, map:unknown,
  stablePerfect:unknown, mapMd5:unknown):number|null {
  const h=parse(source), s=parse(numerical), p=parse(map), proof=s?.provenance;
  if ([h,s].some(result=>result?.fields?.completion?.state==="unknown" && result.fields.completion.reason==="conflicting-completion-evidence"))
    return COMBO.conflict;
  const hOutcome=h?.provenance?.completionEvidence==="recorded-outcome-v1" ? known(h,"completion") : undefined;
  const sOutcome=known(s,"completion");
  if (hOutcome==="failed" || sOutcome==="failed") {
    // A recorded failure takes precedence over a reconstruction. Two opposing
    // recorded outcomes (or a recorded pass and an analysed failure) disagree.
    if (hOutcome==="passed" || (hOutcome==="failed" && sOutcome==="passed" && proof?.completionEvidence==="recorded-outcome-v1"))
      return COMBO.conflict;
    return COMBO.failed;
  }

  const savedMiss=known(h,"misses"), savedCombo=known(h,"maxCombo"), max=known(p,"exactMapMaxCombo");
  const differs=(left:unknown,right:unknown)=>typeof left==="string" && typeof right==="string" && left.toLowerCase()!==right.toLowerCase();
  if (differs(p?.provenance?.mapMd5,mapMd5) || differs(p?.provenance?.replaySha256,h?.provenance?.replaySha256) ||
    differs(proof?.mapMd5,mapMd5) || differs(proof?.replaySha256,h?.provenance?.replaySha256) ||
    differs(proof?.mapSha256,p?.provenance?.mapSha256)) return COMBO.conflict;
  const comparable=count(savedCombo) && count(max) && max>0;
  const atMax=comparable && savedCombo===max;
  const positiveFlag=stablePerfect===1;
  if (stablePerfect===-1 || (comparable && (savedCombo>max || (positiveFlag && !atMax) || (stablePerfect===0 && atMax))))
    return COMBO.conflict;

  const recordedPass=hOutcome==="passed" || (sOutcome==="passed" && proof?.completionEvidence==="recorded-outcome-v1");
  const eligibleRuleset=["stable","lazer","lazer-classic"].includes(String(proof?.ruleset));
  const breaksCovered=eligibleRuleset && proof?.completeBreakEvidence===true;
  const currentReconstruction=eligibleRuleset && version===LIBRARY_NUMERIC_PROJECTION_VERSION && proof?.projectionVersion===version &&
    proof.scoreOrigin==="reconstructed" && proof.completionEvidence==="source-domain-coverage-v1" &&
    typeof proof.mapMd5==="string" && /^[a-f0-9]{32}$/i.test(proof.mapMd5) &&
    [proof.mapSha256,proof.replaySha256].every(hash=>typeof hash==="string" && /^[a-f0-9]{64}$/i.test(hash));
  const target={slot:"numerical" as const,stage:"S" as const,producerVersion:LIBRARY_NUMERIC_PROJECTION_VERSION};
  // The producer can establish judgement counts and maximum combo even when
  // complete break coverage is unavailable. A known positive miss or break
  // can contradict a clean score; zero counts alone cannot establish an FC.
  const accurate=currentReconstruction && proof.completeAccuracyEvidence===true && (proof.coverageQualified===true ||
    (s && (libraryManualClockCertificate(target,s)?.outcome || libraryRxClockCertificate(target,s)?.outcome)));
  const reliableCounts=breaksCovered || accurate;
  if (currentReconstruction && reliableCounts && [s?.fields?.fc,s?.fields?.perfectCombo].some(field=>
    field?.state==="unknown" && field.reason==="conflicting-combo-evidence")) return COMBO.conflict;
  const misses=known(s,"misses"), analysedCombo=known(s,"maxCombo"), losses=known(s,"comboLosses");
  const breaks=known(s,"sliderBreaks"), ticks=known(s,"sliderTickMisses"), fc=known(s,"fc");
  const hasBreak=(breaksCovered && ((count(losses) && losses>0) || fc===false)) ||
    (reliableCounts && ((count(breaks) && breaks>0) || (count(ticks) && ticks>0)));
  const hasMiss=(count(savedMiss) && savedMiss>0) || (reliableCounts && count(misses) && misses>0);
  if ((reliableCounts && count(savedMiss) && count(misses) && savedMiss!==misses) ||
    (reliableCounts && count(savedCombo) && count(analysedCombo) && analysedCombo!==savedCombo) ||
    ((atMax || positiveFlag) && (hasBreak || hasMiss)) ||
    (comparable && reliableCounts && typeof known(s,"perfectCombo")==="boolean" && known(s,"perfectCombo")!==atMax)) return COMBO.conflict;
  if (hasMiss) return COMBO.misses;
  if (hasBreak) return COMBO.breaks;
  if (atMax && savedMiss===0) return COMBO.scoreMax;
  // Stable's perfect bit also requires slider ends. A false bit below capacity
  // says nothing about community FC. Lazer wrapper bits never reach this input.
  if (positiveFlag && recordedPass && savedMiss===0) return COMBO.recordedFlag;

  const zeroMiss=(savedMiss===undefined || savedMiss===0) && (misses===undefined || misses===0) && (savedMiss??misses)===0;
  // The reset counter includes all combo-breaking tick judgements in both
  // client profiles. Positive explicit ticks above also catch inconsistent S.
  const clean=breaksCovered && losses===0 && (proof?.ruleset!=="stable" || breaks===0) && zeroMiss;
  if (!clean) return (savedMiss===0 || recordedPass) && !breaksCovered ? COMBO.unanalysed : null;
  if (recordedPass) return COMBO.analysisWithRecordedPass;
  return currentReconstruction && accurate && proof.coverageQualified===true && sOutcome==="passed" && fc===true && misses===0
    ? COMBO.analysisPass : null;
}
