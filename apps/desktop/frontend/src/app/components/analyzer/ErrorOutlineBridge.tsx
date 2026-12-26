import { useEffect } from "react";
import type { ReplayAnalysisEvent, ReplayAnalysisRuleset } from "@osujs/core";
import { of } from "rxjs";
import { useObservable } from "rxjs-hooks";
import { useSecondaryAnalysis } from "../../hooks/comparison-analysis";
import { useComparisonInspection } from "../../hooks/comparison-inspection";
import { useErrorNavigation } from "../../hooks/error-navigation";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { analysisAttributedTaps, analysisCauseKind, analysisFoundNoTap } from "../../services/analysis/attributed-taps";
import type { Incident } from "../../services/analysis/incidents";
import type { MissExplanationSessionState } from "../../services/analysis/miss-explanation/MissExplanationSession";
import type { ErrorOutlineMode } from "../../services/analysis/replay-display-settings";
import type { ReplayError } from "../../services/analysis/replay-events";
import { errorMarks, type ErrorOutlineStore, errorOutlineTargets, type MissTrailSource } from "../../services/common/error-outline";
import type { GameSimulator, ReplayComparisonState } from "../../services/common/game/GameSimulator";

type Pair = Extract<ReplayComparisonState, { status: "READY" }>;

const NO_ERRORS: ReplayError[] = [];
const NO_INCIDENTS: Incident[] = [];

/** One replay's errors, and what of them its playfield and key overlay show. */
interface Outlined {
  simulator: Pick<GameSimulator, "getPrimaryBeatmap" | "getPrimaryReplay"> | undefined;
  /** What the store was last filled for: a comparison empties replay B's when it installs another one. */
  owner?: unknown;
  errors: readonly ReplayError[];
  incidents: readonly Incident[];
  /** Read in the `selected` mode only. */
  selectedIndex: number;
  /** The error the user picked, which is drawn apart from the rest. */
  pickedErrorId: string | undefined;
  events: readonly ReplayAnalysisEvent[];
  ruleset: ReplayAnalysisRuleset;
  session: MissExplanationSessionState | undefined;
  mode: ErrorOutlineMode;
  trailEnabled: boolean;
  tapNumbersEnabled: boolean;
  marksEnabled: boolean;
}

function useErrorOutline(store: ErrorOutlineStore | undefined, outlined: Outlined) {
  const { simulator, owner, errors, incidents, selectedIndex, pickedErrorId, events, ruleset, session } = outlined;
  const { mode, trailEnabled, tapNumbersEnabled, marksEnabled } = outlined;

  useEffect(() => {
    if (!store || !simulator) return;
    const beatmap = simulator.getPrimaryBeatmap();
    const frames = simulator.getPrimaryReplay()?.frames;
    const clockRate = beatmap?.gameClockRate ?? 1;
    const trail: MissTrailSource | undefined =
      trailEnabled && frames
        ? {
            frames,
            clockRate,
            labels: tapNumbersEnabled,
            // The analysis decides which taps belong to an error; with none ready there are none to show.
            taps: (error) => analysisAttributedTaps(error, events, ruleset, session),
            noTap: (error) => analysisFoundNoTap(error, events, ruleset, session),
            // And whether the cursor's path has anything to do with the error.
            causeKind: (error) => analysisCauseKind(error, events, ruleset, session),
          }
        : undefined;
    store.setTargets(errorOutlineTargets({ mode, errors, incidents, selectedIndex, events, ruleset, beatmap, clockRate, trail }));
  }, [store, simulator, owner, mode, errors, incidents, selectedIndex, events, ruleset, session, trailEnabled, tapNumbersEnabled]);

  useEffect(() => {
    if (store && simulator) store.setMarks(marksEnabled ? errorMarks(errors, simulator.getPrimaryBeatmap()) : new Map());
  }, [store, simulator, owner, errors, marksEnabled]);

  useEffect(() => store?.setInspected(pickedErrorId), [store, owner, pickedErrorId]);

  useEffect(() => () => store?.clear(), [store]);
}

/**
 * Tells the renderer which errors to outline on the playfield and to colour in the key overlay, by the viewer's
 * `Circle missed notes` setting. With `Show cursor path and taps` on, each comes with the replay's cursor samples
 * around it and the taps the miss analysis attributes to its object. It also says which error the user picked, which
 * keeps its trail when a later error appears. The key overlay's marks are every error's, by their own `Key overlay
 * error marks` setting, whatever the outline is set to. In a comparison each replay has its own. It draws nothing itself.
 */
export function ErrorOutlineBridge() {
  const { gameSimulator, errorOutlineStore, replayDisplaySettingsStore } = useAnalysisApp();
  const { errors, incidents, selectedIndex, pickedIndex, ruleset, replayingSpeed } = useErrorNavigation();
  const events = useObservable(() => gameSimulator.replayEvents$, gameSimulator.replayEvents$.getValue());
  const session = useObservable(() => gameSimulator.missExplanations$, gameSimulator.missExplanations$.value);
  const settings = useObservable(() => replayDisplaySettingsStore.settings$, replayDisplaySettingsStore.settings);
  const comparison = useObservable(() => gameSimulator.replayComparison$ ?? of(undefined), gameSimulator.replayComparison$?.value);
  // An incident replay is an explicit request to look at that incident: its rings and trail show whatever is set,
  // and only its own, so the outline narrows to it for as long as it plays.
  const replaying = replayingSpeed !== undefined;
  const mode = replaying ? "selected" : settings.errorOutline === "off" ? "off" : "all";
  useErrorOutline(errorOutlineStore, {
    simulator: gameSimulator,
    errors,
    incidents,
    // The setting does not depend on the inspection, so inspecting something does not rebuild every ring.
    selectedIndex: mode === "selected" ? selectedIndex : -1,
    // Follow inspects every incident playback reaches. Treated as picked, rings inside a run would come and go with it.
    pickedErrorId: errors[pickedIndex]?.id,
    events,
    ruleset,
    session,
    mode,
    trailEnabled: replaying || settings.missTrailEnabled,
    tapNumbersEnabled: settings.tapNumbersEnabled,
    marksEnabled: settings.keyOverlayErrorMarksEnabled,
  });
  return comparison?.status === "READY" && comparison.sourceKind === "replay" ? <SecondaryErrorOutline pair={comparison} /> : null;
}

/** The same for replay B, from B's own errors, beatmap and analysis. */
function SecondaryErrorOutline({ pair }: { pair: Pair }) {
  const { replayDisplaySettingsStore } = useAnalysisApp();
  const settings = useObservable(() => replayDisplaySettingsStore.settings$, replayDisplaySettingsStore.settings);
  const inspection = useComparisonInspection(pair);
  const errors = inspection?.errors ?? NO_ERRORS;
  const mode = settings.errorOutline === "off" ? "off" : "all";
  // The trail and the taps come from B's analysis, which otherwise waits until B's errors are listed.
  const { lane, session } = useSecondaryAnalysis(pair, errors.length > 0 && mode === "all" && settings.missTrailEnabled);
  useErrorOutline(lane?.errorOutline, {
    simulator: lane?.simulator,
    owner: lane,
    errors,
    incidents: NO_INCIDENTS,
    selectedIndex: -1,
    pickedErrorId: errors[inspection?.bIndex ?? -1]?.id,
    events: lane ? lane.simulator.replayEvents$.value : pair.secondary.events,
    ruleset: pair.result.secondaryRuleset,
    session,
    mode,
    trailEnabled: settings.missTrailEnabled,
    tapNumbersEnabled: settings.tapNumbersEnabled,
    marksEnabled: settings.keyOverlayErrorMarksEnabled,
  });
  return null;
}
