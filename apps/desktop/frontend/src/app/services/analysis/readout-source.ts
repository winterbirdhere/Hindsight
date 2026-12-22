import type { GameSimulator } from "../common/game/GameSimulator";
import type { GameplayClock } from "../common/game/GameplayClock";
import type { ScenarioManager } from "../manager/ScenarioManager";
import type { PerformanceTimelineService } from "./performance/PerformanceTimelineService";
import { buildPerformanceBlock, buildReadoutModel, type ReadoutModel, type ReadoutSettings } from "./readout-model";

export interface ReadoutSourceDeps {
  scenarioManager: Pick<ScenarioManager, "getBeatmapMetadata">;
  gameSimulator: Pick<
    GameSimulator,
    "getPrimaryReplay" | "getRulesetFocus" | "getCurrentInfo" | "getCurrentScoreStats" | "getCurrentTimingStats"
  > & Partial<Pick<GameSimulator, "simulatedTimeMs">>;
  performanceTimeline: Pick<PerformanceTimelineService, "at">;
  gameClock: Pick<GameplayClock, "timeElapsedInMs">;
}

export function readoutAt(deps: ReadoutSourceDeps, settings: ReadoutSettings): ReadoutModel | undefined {
  const replay = deps.gameSimulator.getPrimaryReplay();
  if (!replay) return undefined;
  const ruleset = deps.gameSimulator.getRulesetFocus();
  return buildReadoutModel({
    metadata: deps.scenarioManager.getBeatmapMetadata(),
    player: replay.player,
    mods: replay.mods,
    lazerMods: replay.lazerMods,
    ruleset,
    info: deps.gameSimulator.getCurrentInfo(),
    stats: deps.gameSimulator.getCurrentScoreStats(),
    performance: deps.performanceTimeline.at(ruleset, deps.gameSimulator.simulatedTimeMs ?? deps.gameClock.timeElapsedInMs),
    timing: deps.gameSimulator.getCurrentTimingStats(),
    settings,
  });
}

/** Only expose a readout for the recording installed in the current comparison. */
export function secondaryReadout(simulator: GameSimulator, settings: ReadoutSettings): ReadoutModel | undefined {
  const lane = simulator.comparisonReadout$?.value;
  if (!lane || lane.kind !== "replay") return undefined;
  const current = simulator.replayComparison$.value;
  if (current.status !== "READY" || current.result !== lane.result) return undefined;
  return readoutAt({
    gameSimulator: lane.simulator,
    performanceTimeline: lane.performance,
    gameClock: { timeElapsedInMs: lane.simulator.simulatedTimeMs },
    scenarioManager: { getBeatmapMetadata: () => undefined },
  }, settings);
}

/** Autoplay's pp and stars at A's time, for the Autoplay half of a comparison. */
export function autoplayPerformance(simulator: GameSimulator, settings: ReadoutSettings): ReadoutModel["performance"] {
  const lane = simulator.comparisonReadout$?.value;
  if (!lane || lane.kind !== "autoplay") return undefined;
  const current = simulator.replayComparison$.value;
  if (current.status !== "READY" || current.result !== lane.result) return undefined;
  return buildPerformanceBlock(lane.performance.at(current.ruleset, simulator.simulatedTimeMs).point, settings);
}
