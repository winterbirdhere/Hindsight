import type { ReplayAnalysisEvent, ReplayAnalysisRuleset } from "@osujs/core";
import { matchingErrorAnalysisLookups, type ErrorAnalysisLookups } from "../../services/analysis/error-analysis-lookups";
import { matchErrorAtom } from "../../services/analysis/error-atom-match";
import type { MissExplanationSessionState } from "../../services/analysis/miss-explanation/MissExplanationSession";
import type { ReplayError } from "../../services/analysis/replay-events";

/** Only the selected reconstructed scoring result. Never infer a press, aim path, intent or correction. */
export function localErrorFact(
  error: ReplayError,
  events: readonly ReplayAnalysisEvent[],
  ruleset: ReplayAnalysisRuleset,
  session: MissExplanationSessionState,
  context?: ErrorAnalysisLookups,
): { text: string; eventId: string; resolutionId: string } | undefined {
  if (session.status !== "ready" && session.status !== "partial") return;
  const index = matchingErrorAnalysisLookups(context, events, ruleset, session);
  const match = matchErrorAtom(error, events, ruleset, session, index);
  if (!match) return;
  const { event, atom, analysis } = match;
  const { eventId } = event;
  const identity = session.identity;
  if (event.ruleset !== ruleset || !eventId?.trim() || !atom.eventId?.trim() ||
      !Number.isFinite(error.time) || !Number.isFinite(atom.resolutionTimeMs) ||
      !identity.generationKey || atom.identity.generationKey !== identity.generationKey ||
      !identity.analysisProfileFingerprint || atom.identity.analysisProfileFingerprint !== identity.analysisProfileFingerprint ||
      atom.identity.replayContentSha256 !== identity.replayContentSha256 ||
      atom.identity.beatmapContentSha256 !== identity.beatmapContentSha256 ||
      atom.identity.beatmapMd5 !== identity.beatmapMd5) return;
  const sameEvent = index ? index.eventsById.get(eventId) : events.filter((e) => e.eventId === eventId);
  const sameAtom = index ? index.atomsById.get(atom.id) : analysis.inventory.atoms.filter((a) => a.id === atom.id);
  if (sameEvent?.length !== 1 || sameAtom?.length !== 1) return;

  let text: string;
  if (event.type === "HitObjectJudgement") {
    if (error.id !== `miss:${event.hitObjectId}`) return;
    if (atom.component === "slider-parent") text = "The whole slider received a miss.";
    else if (atom.component === "spinner") text = "The spinner received a miss.";
    else if (event.missReason === "TIME_EXPIRED") text = "The hit window expired.";
    else if (event.missReason === "HIT_TOO_EARLY") text = "An early press received a miss.";
    else if (event.missReason === "INPUT_WINDOW_MISS") text = "A press received a miss.";
    else if (event.missReason === "ORDERED_POLICY_FORCE_MISS") text = "A later object was judged first.";
    else if (event.missReason === "SLIDER_FINISHED_FASTER") text = "The slider ended before the head window closed.";
    else text = atom.component === "slider-head" ? "The slider head received a miss." : "The circle received a miss.";
  } else if (event.type === "SliderBreak" || event.type === "SliderComponentMiss") {
    if (event.sliderId !== error.sliderId || event.componentType === "TAIL" ||
        (error.sliderComponentType && event.componentType !== error.sliderComponentType) ||
        (error.hitObjectId && event.componentId !== error.hitObjectId)) return;
    const part = event.componentType === "HEAD" ? "head" : event.componentType === "REPEAT" ? "repeat" : "tick";
    text = event.type === "SliderBreak" ? `Combo broke at the slider ${part}.` : `The slider ${part} was missed.`;
  } else return;
  // The display event and trace resolution have different ID namespaces.
  return { text, eventId, resolutionId: atom.eventId };
}
