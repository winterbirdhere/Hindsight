import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { useAnalysisApp } from "../providers/TheaterProvider";
import type { ReplayComparisonState } from "../services/common/game/GameSimulator";
import { summarizeReplayEvents, type ReplayError } from "../services/analysis/replay-events";
import { useErrorNavigation } from "./error-navigation";
import { useGameClockControls } from "./game-clock";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;
type Side = "A" | "B";
interface Inspection {
  pair: Ready;
  side: Side;
  bIndex: number;
  reveal: number;
  scroll: { current: number };
}
export interface ComparisonInspection extends Inspection {
  errors: ReplayError[];
  show(side: Side): void;
  selectB(index: number): void;
}

const Context = createContext<ComparisonInspection | undefined>(undefined);

/** Keep B's selection above the collapsible inspector, owned by the exact installed pair. */
export function ComparisonInspectionProvider({ pair, children }: { pair?: Ready; children: ReactNode }) {
  const app = useAnalysisApp();
  const { pause, seekTo } = useGameClockControls();
  const { clearSelection } = useErrorNavigation();
  const recording = pair?.sourceKind === "replay" ? pair : undefined;
  const errors = useMemo(() => recording?.secondary.events
    ? summarizeReplayEvents(recording.secondary.events, recording.result.secondaryRuleset).errors : [], [recording]);
  const [stored, setStored] = useState<Inspection>();
  let current = stored;
  if (stored?.pair !== recording) {
    current = recording ? { pair: recording, side: "A", bIndex: -1, reveal: 0, scroll: { current: 0 } } : undefined;
    setStored(current);
  }
  const value = useMemo<ComparisonInspection | undefined>(() => {
    if (!current) return undefined;
    const active = current;
    const canChange = () => app.gameSimulator.replayComparison$.value === active.pair &&
      !app.gameClock.controlsLocked && !app.clipRecorder?.isBusy && app.isViewerVisible?.() !== false;
    return {
      ...active, errors,
      show(side) {
        if (!canChange()) return;
        setStored(prev => prev?.pair === active.pair && prev.side !== side ? { ...prev, side } : prev);
      },
      selectB(index) {
        if (!canChange() || !errors[index]) return;
        clearSelection();
        pause();
        seekTo(errors[index].time);
        setStored(prev => prev?.pair === active.pair ?
          { ...prev, side: "B", bIndex: index, reveal: prev.reveal + 1 } : prev);
      },
    };
  }, [app, current, errors, clearSelection, pause, seekTo]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useComparisonInspection(pair: Ready) {
  const selection = useContext(Context);
  return selection?.pair === pair ? selection : undefined;
}
