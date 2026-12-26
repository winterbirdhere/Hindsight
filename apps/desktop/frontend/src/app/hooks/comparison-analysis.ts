import { useEffect } from "react";
import { useObservable } from "rxjs-hooks";
import { map, of, switchMap } from "rxjs";
import { useAnalysisApp } from "../providers/TheaterProvider";
import type { ReplayComparisonState } from "../services/common/game/GameSimulator";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;

/**
 * Replay B's lane in the installed comparison, with the analysis of B's own simulator; both are undefined while the lane
 * belongs to another pair. `wanted` starts that analysis if nothing has yet.
 */
export function useSecondaryAnalysis(pair: Ready, wanted: boolean) {
  const { gameSimulator } = useAnalysisApp();
  const lanes = gameSimulator.comparisonReadout$;
  const ruleset = pair.result.secondaryRuleset;
  const update = useObservable(() => (lanes ?? of(null)).pipe(switchMap(lane =>
    lane?.kind === "replay" && lane.simulator ? lane.simulator.missExplanations$.pipe(
      map(session => ({ lane, session }))) : of(null))), null);
  const simulator = update?.lane.simulator;
  const current = update && simulator && lanes.value === update.lane && update.lane.result === pair.result &&
    pair.playback?.replay && simulator.getPrimaryReplay() === pair.playback.replay &&
    simulator.rulesetFocus$.value === ruleset && simulator.missExplanations$.value === update.session;
  const lane = current ? update.lane : undefined;
  const session = current ? update.session : undefined;
  useEffect(() => {
    // Read the status again: the error list and the outline can both ask in one commit.
    if (wanted && simulator && session?.status === "not-captured" &&
        simulator.missExplanations$.value.status === "not-captured" && simulator.hasReplayForMissAnalysis() &&
        gameSimulator.replayComparison$.value === pair && lanes.value === update?.lane &&
        simulator.getPrimaryReplay() === pair.playback?.replay && simulator.rulesetFocus$.value === ruleset) {
      void simulator.analyzeMisses();
    }
  }, [wanted, simulator, session, gameSimulator, pair, ruleset, lanes, update]);
  return { lane, session };
}
