import type { OsuReplay } from "../../model/OsuReplay";
import type { ReplayComparisonState } from "../common/game/GameSimulator";
import { accuracyText } from "../../utils/client-accuracy";
import { playedDateLines } from "./comparison-dates";
import { buildFullMapReplayMods } from "./full-map-analysis-view-model";
import type { ReplayComparisonParticipantSummary, ReplayComparisonResult } from "./replay-comparison";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;

export type ResultKey = "pp" | "score" | "accuracy" | "great" | "ok" | "meh" | "miss" | "break" | "maxCombo" | "tapOffset" | "mods";
export interface ResultRow {
  key: ResultKey;
  label: string;
  a: string;
  b: string;
  /** Which side did better; "tie" when both read the same, null when the row is never ranked or a side is unknown. */
  better: "a" | "b" | "tie" | null;
  /** What qualifies a side's value (pp only), such as "Combo-based estimate". */
  notes?: { a?: string; b?: string };
  /** A shorter text for a narrow column (Score only); the full text stays the value. */
  short?: { a: string; b: string };
}
export interface ResultHead {
  letter: "A" | "B";
  /** Only when the two plays have different players. */
  name?: string;
  date?: readonly [string, string];
  autoplay?: boolean;
  ruleset?: "Stable" | "Lazer";
}
export interface ResultsInput {
  state: Ready;
  /** Each play's final pp, from the same calculation as the live readout, with what qualifies each. */
  pp: { a?: number; b?: number; notes?: { a?: readonly string[]; b?: readonly string[] } };
  timestamps: { a?: number; b?: number };
}

const UNKNOWN = "—";

/** The play's mods as the comparison dialog shows them: acronyms on the first line, then any settings. */
export function modsLabel(participant: Ready["primary"]): string {
  if (!participant.mods && !participant.lazerMods) return UNKNOWN;
  const native = participant.lazerMods;
  const mods = buildFullMapReplayMods(native === undefined ? participant.mods : [], native);
  const labels = mods.map(mod => mod.acronym);
  // Preserve any native acronym for which the badge catalogue has no entry.
  for (const mod of native ?? []) {
    if (!labels.includes(mod.acronym) && !(mod.acronym === "SV2" && labels.includes("V2"))) labels.push(mod.acronym);
  }
  if (!labels.length) return native === undefined && participant.mods.length ? participant.mods.join(" · ") : "No Mod";
  return [labels.join(" · "), ...mods.flatMap(mod => mod.details ? [`${mod.acronym} · ${mod.details}`] : [])].join("\n");
}

/**
 * Mean absolute press offset of paired successful circles and scoring heads, each at its own play's rate. Whole-slider
 * and spinner completion times are not tap timings. Null without at least one such pair.
 */
export function meanAbsoluteTapOffsets(result: ReplayComparisonResult): { a: number; b: number; taps: number } | null {
  const { primaryRate: rateA, secondaryRate: rateB } = result.compatibility;
  let taps = 0;
  let offsetA = 0;
  let offsetB = 0;
  // The comparison layer already de-duplicates judgements by scoring object ID.
  for (const row of result.joinedJudgements ?? []) {
    const one = row.primary, two = row.secondary;
    if (!one || !two) continue;
    if (one.verdict === "MISS" || two.verdict === "MISS" || one.isSliderHead === undefined ||
        one.isSliderHead !== two.isSliderHead || !rateA || !rateB || rateA <= 0 || rateB <= 0 ||
        row.primaryTimingOffsetMs === null || row.secondaryTimingOffsetMs === null) continue;
    const playedA = row.primaryTimingOffsetMs / rateA;
    const playedB = row.secondaryTimingOffsetMs / rateB;
    if (!Number.isFinite(playedA) || !Number.isFinite(playedB)) continue;
    offsetA += Math.abs(playedA);
    offsetB += Math.abs(playedB);
    taps++;
  }
  return taps ? { a: offsetA / taps, b: offsetB / taps, taps } : null;
}

/** The messages of the issues that stop these two replays from being compared. */
export function incompatibleMessages(result: ReplayComparisonResult): string[] {
  const { canCompare, issues } = result.compatibility;
  return canCompare ? [] : issues.filter(issue => issue.severity === "error").map(issue => issue.message);
}

/** Dates come only from the replays that supplied the compared frames. */
export function comparisonTimestamps(state: Ready, installed: OsuReplay | null | undefined): { a?: number; b?: number } {
  const second = state.playback?.replay;
  return {
    a: installed && installed.frames === state.primary.cursorFrames ? installed.timestamp : undefined,
    b: second && second.frames === state.secondary.cursorFrames ? second.timestamp : undefined,
  };
}

export function comparisonResultHeads({ state, timestamps }: ResultsInput): { a: ResultHead; b: ResultHead } {
  const head = (letter: "A" | "B", name: string | undefined, time: number | undefined): ResultHead => {
    const date = playedDateLines(time);
    return { letter, ...(name !== undefined ? { name } : {}), ...(date ? { date } : {}) };
  };
  const nameA = state.primary.label.trim();
  if (state.sourceKind !== "replay") return { a: head("A", undefined, timestamps.a), b: { letter: "B", autoplay: true } };
  const nameB = state.secondary.label.trim();
  const rulesB = state.result.secondaryRuleset;
  const mixed = rulesB !== state.ruleset;
  const label = (rules: Ready["ruleset"]): ResultHead["ruleset"] => rules === "lazer" ? "Lazer" : "Stable";
  const differ = nameA.toLowerCase() !== nameB.toLowerCase();
  return {
    a: { ...head("A", differ ? nameA || "Unknown player" : undefined, timestamps.a), ...(mixed && { ruleset: label(state.ruleset) }) },
    b: { ...head("B", differ ? nameB || "Unknown player" : undefined, timestamps.b), ...(mixed && { ruleset: label(rulesB) }) },
  };
}

const finite = (value: number | null | undefined): value is number => value !== null && value !== undefined && Number.isFinite(value);
const fixed = (digits: number, suffix = "") => (value: number | null | undefined) => finite(value) ? value.toFixed(digits) + suffix : UNKNOWN;
const integer = (value: number | null | undefined) => finite(value) ? Math.trunc(value).toLocaleString() : UNKNOWN;
const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });
const compact = (value: number | null | undefined) => finite(value) ? COMPACT.format(Math.trunc(value)) : UNKNOWN;
const accuracy = (summary: ReplayComparisonParticipantSummary, ruleset: Ready["ruleset"]) => {
  const value = summary.accuracy;
  return summary.counts.total > 0 && finite(value) && value >= 0 && value <= 1 ? `${accuracyText(value, ruleset)}%` : UNKNOWN;
};

/** A ranked row: raw numbers decide, equal text is a tie, and an unknown side is never ranked. */
function ranked(key: ResultKey, label: string, higherIsBetter: boolean, format: (value: number | null | undefined) => string,
  a: number | null | undefined, b: number | null | undefined, text?: { a: string; b: string }): ResultRow {
  const shown = text ?? { a: format(a), b: format(b) };
  let better: ResultRow["better"] = null;
  if (shown.a !== UNKNOWN && shown.b !== UNKNOWN && finite(a) && finite(b)) {
    better = shown.a === shown.b ? "tie" : (a > b) === higherIsBetter ? "a" : "b";
  }
  return { key, label, ...shown, better };
}

/** The Compare panel's rows: pp first, Mods last. With Autoplay as B only pp compares meaningfully. */
export function comparisonResultRows({ state, pp }: ResultsInput): ResultRow[] {
  const note = (list?: readonly string[]) => (list?.length ? list.join(" · ") : undefined);
  const notes = { a: note(pp.notes?.a), b: note(pp.notes?.b) };
  const ppRow: ResultRow = {
    ...ranked("pp", "pp", true, fixed(1), pp.a, pp.b),
    ...(notes.a || notes.b ? { notes: { ...(notes.a && { a: notes.a }), ...(notes.b && { b: notes.b }) } } : {}),
  };
  if (state.sourceKind !== "replay") return [ppRow];
  const { primarySummary: a, secondarySummary: b } = state.result;
  const taps = meanAbsoluteTapOffsets(state.result);
  const score = ranked("score", "Score", true, integer, a.scoreInput, b.scoreInput);
  if (state.result.summaryDelta?.scoreInput === null) score.better = null;
  return [
    ppRow,
    { ...score, short: { a: compact(a.scoreInput), b: compact(b.scoreInput) } },
    ranked("accuracy", "Accuracy", true, () => "", a.accuracy, b.accuracy, { a: accuracy(a, state.ruleset), b: accuracy(b, state.result.secondaryRuleset) }),
    ranked("great", "300", true, integer, a.counts.count300, b.counts.count300),
    ranked("ok", "100", false, integer, a.counts.count100, b.counts.count100),
    ranked("meh", "50", false, integer, a.counts.count50, b.counts.count50),
    ranked("miss", "Miss", false, integer, a.counts.countMiss, b.counts.countMiss),
    // Lazer reports slider breaks as misses on their components, so it has no Break count.
    ...(state.ruleset === "lazer" || state.result.secondaryRuleset === "lazer" ? [] : [ranked("break", "Break", false, integer, a.sliderBreakCount, b.sliderBreakCount)]),
    ranked("maxCombo", "Max combo", true, integer, a.maxComboInput, b.maxComboInput),
    ranked("tapOffset", "Tap offset", false, fixed(1, " ms"), taps?.a, taps?.b),
    { key: "mods", label: "Mods", a: modsLabel(state.primary).split("\n")[0], b: modsLabel(state.secondary).split("\n")[0], better: null },
  ];
}
