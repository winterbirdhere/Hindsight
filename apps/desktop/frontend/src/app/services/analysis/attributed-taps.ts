import type { ReplayAnalysisEvent, ReplayAnalysisRuleset } from "@osujs/core";
import type { CircleMechanism } from "../../../../../../../libs/osu/core/src/gameplay/error-analysis/CircleMechanisms";
import type { ComponentMechanism } from "../../../../../../../libs/osu/core/src/gameplay/error-analysis/ComponentMechanisms";
import type { ErrorAnalysis } from "../../../../../../../libs/osu/core/src/gameplay/error-analysis/ErrorAnalysis";
import type { ParentCauseEvidence } from "../../../../../../../libs/osu/core/src/gameplay/error-analysis/ParentCause";
import type { ReplayTrace } from "../../../../../../../libs/osu/core/src/gameplay/trace/ReplayTrace";
import { type ErrorAtomMatch, matchErrorAtom } from "./error-atom-match";
import type { MissExplanationSessionState } from "./miss-explanation/MissExplanationSession";
import type { ReplayError } from "./replay-events";

/** A tap the analysis ties to an error's own object, as the replay trace recorded it. */
export interface AttributedTap {
  inputId: string;
  /** Map time of the input. */
  timeMs: number;
  /** Where the cursor was, in osu! pixels. */
  position: { x: number; y: number };
  /** Attributed: the analysis calls the input relevant to this object. Ambiguous: it could be a neighbour's. */
  certainty: "attributed" | "ambiguous";
  /**
   * Set on the tap the error's cause is about, so that what is shown is the tap the sidebar means: `timing` when the
   * cause is that it came early or late, `place` for any other cause that names a tap.
   */
  blamed?: "timing" | "place";
}

/** Only circle and slider-head mechanisms carry diagnostics; the classification list is typed by the base. */
const hasDiagnostics = (mechanism: ComponentMechanism): mechanism is CircleMechanism => "diagnostics" in mechanism;

type InputRecord = Extract<ReplayTrace["records"][number], { kind: "input" }>;
// A session's trace is sealed, so its inputs are indexed once.
const inputIndexes = new WeakMap<ReplayTrace, Map<string, InputRecord>>();
function inputsById(trace: ReplayTrace): Map<string, InputRecord> {
  let index = inputIndexes.get(trace);
  if (!index) {
    index = new Map();
    for (const record of trace.records) if (record.kind === "input") index.set(record.id, record);
    inputIndexes.set(trace, index);
  }
  return index;
}

/** The one cause the analysis supports for a component, if it has exactly one. */
function supportedMechanism(analysis: ErrorAnalysis, atomId: string): ComponentMechanism | undefined {
  const classified = analysis.classifications.filter((entry) => entry.atomId === atomId);
  if (classified.length !== 1) return undefined;
  const mechanism = classified[0].mechanism;
  return mechanism.status === "supported" ? mechanism : undefined;
}

function matched(
  error: ReplayError,
  events: readonly ReplayAnalysisEvent[],
  ruleset: ReplayAnalysisRuleset,
  session: MissExplanationSessionState | undefined,
): ErrorAtomMatch | undefined {
  if (!session || (session.status !== "ready" && session.status !== "partial")) return undefined;
  return matchErrorAtom(error, events, ruleset, session);
}

/** The one cause the analysis supports for this error's own component, if it has exactly one. */
function ownMechanism(match: ErrorAtomMatch | undefined): ComponentMechanism | undefined {
  return match?.atom.role === "primary" ? supportedMechanism(match.analysis, match.atom.id) : undefined;
}

/**
 * For a slider missed as a whole: what its miss is summed up from. Its own atom has no input of its own; the analysis
 * says which of its parts caused it, and the tap is with its start.
 */
function sliderEvidence(match: ErrorAtomMatch | undefined): ParentCauseEvidence | undefined {
  return match?.atom.component === "slider-parent" ? supportedMechanism(match.analysis, match.atom.id)?.parentEvidence : undefined;
}

/** The cause of a missed slider's start, when the analysis counts that start among what caused the miss. */
function sliderHeadMechanism(match: ErrorAtomMatch | undefined): ComponentMechanism | undefined {
  const evidence = sliderEvidence(match);
  if (!match || !evidence) return undefined;
  const contributing = new Set(evidence.contributions.map((entry) => entry.atomId));
  const heads = match.analysis.inventory.atoms.filter(
    (atom) => contributing.has(atom.id) && atom.component === "slider-head" && atom.parentId === match.atom.componentId,
  );
  return heads.length === 1 && heads[0].role === "primary" ? supportedMechanism(match.analysis, heads[0].id) : undefined;
}

// The causes that are about where the cursor was: on a circle, and along a slider.
const AIM_CODES: ReadonlySet<string> = new Set([
  "overshoot",
  "undershoot",
  "wide-aim",
  "misaim",
  "aim-late",
  "left-early",
  "between-passes",
  "off-target",
  "edge-miss",
  "off-track",
  "late-pickup",
  "turned-early",
  "ran-ahead",
  "fell-behind",
]);

/**
 * Whether the cause the analysis gives this error is about aim or about something else (timing, a tap that never
 * came, a notelock). Undefined when the analysis supports no single cause for it: then nothing is known.
 */
export function analysisCauseKind(
  error: ReplayError,
  events: readonly ReplayAnalysisEvent[],
  ruleset: ReplayAnalysisRuleset,
  session: MissExplanationSessionState | undefined,
): "aim" | "other" | undefined {
  const codes = ownMechanism(matched(error, events, ruleset, session))?.codes;
  if (!Array.isArray(codes) || codes.length === 0) return undefined;
  return codes.some((code) => AIM_CODES.has(code)) ? "aim" : "other";
}

/**
 * The inputs the cause the player reads first is about. The cause picked them, so with two keys pressed for one note
 * these are the presses it means, even one the game used to hit the note before. None when the cause names no input,
 * and none when it is an earlier note's tap: that says nothing about this note's.
 */
function causeInputs(mechanism: CircleMechanism): readonly string[] {
  if (mechanism.chain?.chained) return [];
  const { codes } = mechanism;
  const primary = mechanism.diagnostics?.primary;
  // The analysis keeps every comparison it made, in this order. The one it took has the mechanism's own causes.
  const comparisons = [primary?.rawOpportunityComparison?.ranking, primary?.unconsumedContextComparison?.ranking, primary?.ranking];
  const taken = comparisons.find((ranking) => {
    const selected = ranking?.selected ?? [];
    return selected.length > 0 && selected.length === codes.length && selected.every((candidate, index) => candidate.code === codes[index]);
  });
  return taken?.selected[0].inputIds ?? [];
}

/**
 * Whether the analysis itself says the object was never tapped. An error without a tap to show is not enough: the
 * analysis may have found none it can tie to the object, which says nothing about the player.
 */
export function analysisFoundNoTap(
  error: ReplayError,
  events: readonly ReplayAnalysisEvent[],
  ruleset: ReplayAnalysisRuleset,
  session: MissExplanationSessionState | undefined,
): boolean {
  const match = matched(error, events, ruleset, session);
  if (ownMechanism(match)?.codes.includes("no-tap")) return true;
  return sliderEvidence(match)?.groups.some((group) => group.family === "head" && group.code === "no-tap") ?? false;
}

/**
 * The taps the analysis attributes to this error, oldest first. They are read only from the error's own supported
 * mechanism, or its start's for a slider missed as a whole: never from a time, a distance or a neighbouring error. An
 * input the analysis gave to another note is not returned, however close it is, unless the error's cause is about it.
 * Then it stands alone: the cause was not found in the taps the analysis gave this note. An error with no such input
 * returns nothing.
 */
export function analysisAttributedTaps(
  error: ReplayError,
  events: readonly ReplayAnalysisEvent[],
  ruleset: ReplayAnalysisRuleset,
  session: MissExplanationSessionState | undefined,
): AttributedTap[] {
  if (!session || (session.status !== "ready" && session.status !== "partial")) return [];
  const match = matched(error, events, ruleset, session);
  const mechanism = ownMechanism(match) ?? sliderHeadMechanism(match);
  if (!mechanism || !hasDiagnostics(mechanism)) return [];
  const association = mechanism.diagnostics?.primary?.association;
  if (!association || !Array.isArray(association.associations)) return [];
  // The analysis itself withdraws the diagnosis when its input association does not fit the trace.
  const limitations = Array.isArray(association.limitations) ? association.limitations : [];
  if (limitations.includes("trace-identity-mismatch") || limitations.includes("invalid-trace-index")) return [];

  const inputs = inputsById(session.trace);
  const recorded = (inputId: string, certainty: AttributedTap["certainty"]): AttributedTap | undefined => {
    const record = inputs.get(inputId);
    const position = record?.position;
    if (!record || !Number.isFinite(record.timeMs) || !Number.isFinite(position?.x) || !Number.isFinite(position?.y)) {
      return undefined;
    }
    return { inputId, timeMs: record.timeMs, position: { x: record.position.x, y: record.position.y }, certainty };
  };
  const taps = new Map<string, AttributedTap>();
  for (const entry of association.associations) {
    if (entry?.role !== "relevant" && entry?.role !== "ambiguous") continue;
    // Listed under both roles: the weaker claim stands.
    const ambiguous = entry.role === "ambiguous" || taps.get(entry.inputId)?.certainty === "ambiguous";
    const tap = recorded(entry.inputId, ambiguous ? "ambiguous" : "attributed");
    if (tap) taps.set(tap.inputId, tap);
  }
  const blamed = mechanism.codes[0] === "early-tap" || mechanism.codes[0] === "late-tap" ? "timing" : "place";
  const named = causeInputs(mechanism).flatMap((inputId) => taps.get(inputId) ?? recorded(inputId, "attributed") ?? []);
  if (named.length > 0 && !named.some((tap) => taps.has(tap.inputId))) taps.clear();
  for (const tap of named) taps.set(tap.inputId, { ...tap, blamed });
  return [...taps.values()].sort((a, b) => a.timeMs - b.timeMs);
}
