// Holds the replays
import { injectable } from "inversify";
import { OsuReplay } from "../../model/OsuReplay";
import { CursorFramesAtTime, findCursorIntroSkip } from "./replay-cursor-frames";
import { BehaviorSubject } from "rxjs";
import type { ReplayFrame } from "@osujs/core";
import type { CursorExcludedTimeRange } from "../analysis/replay-comparison";

export interface ComparisonCursorSource {
  id: string;
  label: string;
  kind: "replay" | "autoplay-reference";
  frames: readonly ReplayFrame[];
  excludedRanges: readonly CursorExcludedTimeRange[];
  coordinateComparable: boolean;
}

@injectable()
export class ReplayManager {
  private mainIntroSkip?: CursorFramesAtTime;
  private comparisonIntroSkip?: CursorFramesAtTime;
  mainReplay$: BehaviorSubject<OsuReplay | null>;
  comparisonCursorSource$: BehaviorSubject<ComparisonCursorSource | null>;

  constructor() {
    this.mainReplay$ = new BehaviorSubject<OsuReplay | null>(null);
    this.comparisonCursorSource$ = new BehaviorSubject<ComparisonCursorSource | null>(null);
  }

  getMainReplay() {
    return this.mainReplay$.value;
  }

  getMainCursorFrames(time: number) {
    return this.mainIntroSkip?.(time) ?? this.getMainReplay()?.frames;
  }

  setMainReplay(replay: OsuReplay | null, firstObjectTime?: number) {
    this.mainIntroSkip = replay ? findCursorIntroSkip(replay, firstObjectTime) : undefined;
    this.mainReplay$.next(replay);
  }

  getComparisonCursorSource(time?: number) {
    const source = this.comparisonCursorSource$.value;
    return source && this.comparisonIntroSkip && time !== undefined
      ? { ...source, frames: this.comparisonIntroSkip(time) }
      : source;
  }

  setComparisonCursorSource(source: ComparisonCursorSource | null, introSkip?: CursorFramesAtTime) {
    this.comparisonIntroSkip = introSkip;
    this.comparisonCursorSource$.next(source);
  }
}
