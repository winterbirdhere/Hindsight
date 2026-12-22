import { useCallback, useLayoutEffect, useMemo, useReducer, useState } from "react";
import { useObservable } from "rxjs-hooks";
import { useAnalysisApp } from "../providers/TheaterProvider";
import type { ReplayComparisonState } from "../services/common/game/GameSimulator";
import { summarizeReplayEvents } from "../services/analysis/replay-events";
import { aStopKey, comparisonStops, stepStop, type ComparisonStop } from "../services/analysis/comparison-stops";
import { useErrorNavigation } from "./error-navigation";
import { useComparisonInspection } from "./comparison-inspection";
import { useGameClockControls } from "./game-clock";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;

/**
 * Previous / Next over both plays' errors. A stop A erred on inspects A's error, as a click in A's list does; a stop
 * only B erred on inspects B. A shared stop respects the side the user is inspecting.
 */
export function useComparisonStepper(state: Ready): { stops: ComparisonStop[]; index: number; step(step: -1 | 1): void } {
  const app = useAnalysisApp();
  const { gameClock: clock, gameSimulator } = app;
  const nav = useErrorNavigation();
  const inspection = useComparisonInspection(state);
  const { pause, seekTo } = useGameClockControls();
  const playing = useObservable(() => clock.isPlaying$, clock.isPlaying);
  const duration = useObservable(() => clock.durationInMs$, clock.durationInMs);
  const bErrors = useMemo(
    () => inspection?.errors ?? (state.sourceKind === "replay" ? summarizeReplayEvents(state.secondary.events, state.result.secondaryRuleset).errors : []),
    [state, inspection?.errors],
  );
  const stops = useMemo(() => comparisonStops(nav.errors, bErrors, duration, state.primary.events, state.secondary.events),
    [nav.errors, bErrors, duration, state]);
  // The stop the last step landed on, for this comparison only.
  const [picked, setPicked] = useState<{ state: Ready; key: string }>();
  // A seek moves the playhead without other state; re-render so the parked test reads the new time.
  const [, seeked] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    // navigation$ fires before the clock's time changes and forgets the stop; seeked$ fires after it, so the re-render
    // reads the new time whether or not React batches the two. Playback ticks need no React updates.
    const sub = clock.navigation$.subscribe(() => setPicked(undefined));
    sub.add(clock.seeked$.subscribe(() => seeked()));
    sub.add(clock.isPlaying$.subscribe(on => {
      if (on) setPicked(undefined);
    }));
    return () => sub.unsubscribe();
  }, [clock]);

  const now = clock.timeElapsedInMs;
  let index = -1;
  if (inspection?.side === "B" && !playing && bErrors[inspection.bIndex]?.time === now) {
    index = stops.findIndex(stop => stop.bIndex === inspection.bIndex);
  } else if (picked?.state === state) index = stops.findIndex(stop => stop.key === picked.key);
  else if (!playing) {
    // An error picked in A's list counts while the playhead is parked on it.
    const inspected = nav.errors[nav.selectedIndex];
    if (inspected && inspected.time === now) index = stops.findIndex(stop => stop.key === aStopKey(inspected));
  }
  if (index >= 0 && stops[index].time !== now &&
      !(inspection?.side === "B" && stops[index].bIndex === inspection.bIndex && bErrors[inspection.bIndex]?.time === now)) index = -1;

  const { selectError, clearSelection } = nav;
  const step = useCallback((direction: -1 | 1) => {
    if (!stops.length || clock.controlsLocked || app.clipRecorder?.isBusy ||
        gameSimulator.replayComparison$.value !== state || app.isViewerVisible?.() === false) return;
    // A shared stop can have two judgement times. Advance by identity at either anchor.
    const anchor = index >= 0 && bErrors[inspection?.bIndex ?? -1]?.time === clock.timeElapsedInMs &&
      inspection?.side === "B" && stops[index].bIndex === inspection.bIndex ? stops[index].time : clock.timeElapsedInMs;
    const stop = stops[stepStop(stops, anchor, index, direction)];
    if (!stop) return;
    if (inspection && stop.bIndex !== undefined && (stop.aIndex === undefined || inspection.side === "B")) {
      inspection.selectB(stop.bIndex);
    } else if (stop.aIndex !== undefined) {
      inspection?.show("A");
      selectError(stop.aIndex);
    } else {
      clearSelection();
      pause();
      seekTo(stop.time);
    }
    setPicked({ state, key: stop.key });
  }, [stops, clock, app, gameSimulator, state, index, selectError, clearSelection, pause, seekTo, inspection, bErrors]);

  return { stops, index, step };
}
