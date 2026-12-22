import { useObservable } from "rxjs-hooks";
import { switchMap } from "rxjs/operators";
import { of } from "rxjs";
import { useAnalysisApp } from "../providers/TheaterProvider";
import { useGameClockTime } from "./game-clock";
import { autoplayPerformance, readoutAt, secondaryReadout } from "../services/analysis/readout-source";
import type { ReadoutIdentity, ReadoutModel } from "../services/analysis/readout-model";
import type { ReplayDisplaySettings } from "../services/analysis/replay-display-settings";
import type { ReplayComparisonState } from "../services/common/game/GameSimulator";
import type { PerformanceTimelineService } from "../services/analysis/performance/PerformanceTimelineService";
import { fullMapPpNotes } from "../services/analysis/performance/pp-notes";
import type { ResultsInput } from "../services/analysis/comparison-results";

/** Everything the readout depends on except the playback clock; returns the current display settings. */
function useReadoutSources(): ReplayDisplaySettings {
  const app = useAnalysisApp();
  useObservable(() => app.performanceTimeline.changed$, 0);
  useObservable(() => app.gameSimulator.rulesetFocus$, "stable");
  useObservable(() => app.gameSimulator.replayEvents$, []);
  useObservable(() => app.scenarioManager.scenario$, app.scenarioManager.scenario$.getValue());
  return useObservable(() => app.replayDisplaySettingsStore.settings$, app.replayDisplaySettingsStore.settings);
}

/** Re-evaluates at the HUD cadence and whenever the replay, ruleset, performance or settings change. */
export function useReadoutModel(secondary = false): ReadoutModel | undefined {
  const app = useAnalysisApp();
  useGameClockTime(15);
  const settings = useReadoutSources();
  const preview = useObservable(
    () => app.clipExportSettingsStore?.preview$ ?? of(undefined),
    app.clipExportSettingsStore?.preview$?.value,
  );
  useObservable(() => secondary && app.gameSimulator.comparisonReadout$
    ? app.gameSimulator.comparisonReadout$.pipe(switchMap(lane => lane?.performance.changed$ ?? of(0)))
    : of(0), 0);
  const display = preview?.displaySettings ?? settings;
  return secondary ? secondaryReadout(app.gameSimulator, display) : readoutAt(app, display);
}

/** Autoplay's pp and stars at the HUD cadence; it also follows Autoplay's own pp timeline as it loads. */
export function useAutoplayPerformance(): ReadoutModel["performance"] {
  const app = useAnalysisApp();
  useGameClockTime(15);
  const settings = useReadoutSources();
  const preview = useObservable(
    () => app.clipExportSettingsStore?.preview$ ?? of(undefined),
    app.clipExportSettingsStore?.preview$?.value,
  );
  useObservable(() => app.gameSimulator.comparisonReadout$
    ? app.gameSimulator.comparisonReadout$.pipe(switchMap(lane => lane?.performance.changed$ ?? of(0)))
    : of(0), 0);
  return autoplayPerformance(app.gameSimulator, preview?.displaySettings ?? settings);
}

/** Each play's final pp for the Compare panel, with its qualifiers; a side counts only once its calculation is ready. */
export function useComparisonPp(state: Extract<ReplayComparisonState, { status: "READY" }>): ResultsInput["pp"] {
  const app = useAnalysisApp();
  useObservable(() => app.performanceTimeline.changed$, 0);
  const lanes = app.gameSimulator.comparisonReadout$;
  const lane = useObservable(() => lanes ?? of(null), lanes?.value ?? null);
  useObservable(() => lanes ? lanes.pipe(switchMap(current => current?.performance.changed$ ?? of(0))) : of(0), 0);
  const final = (performance: Pick<PerformanceTimelineService, "fullMap"> | undefined, ruleset: typeof state.ruleset) => {
    const full = performance?.fullMap(ruleset);
    return full?.status === "ready" && full.pp !== undefined && Number.isFinite(full.pp)
      ? { pp: full.pp, notes: fullMapPpNotes(full) } : undefined;
  };
  const a = final(app.performanceTimeline, state.ruleset);
  const b = lane && lane.result === state.result ? final(lane.performance, state.result.secondaryRuleset) : undefined;
  return { a: a?.pp, b: b?.pp, notes: { a: a?.notes, b: b?.notes } };
}

/**
 * Map, player and mods only. It follows the same sources as `useReadoutModel` but not the clock,
 * so a component that shows nothing but the identity does not re-render at the HUD cadence.
 */
export function useReadoutIdentity(): ReadoutIdentity | undefined {
  const app = useAnalysisApp();
  const settings = useReadoutSources();
  return readoutAt(app, settings)?.identity;
}
