import type { LazerScoringResult } from "./GameState";

/** Native accuracy points earned / possible for one recorded judgement. */
const points: Record<LazerScoringResult, readonly [number, number]> = {
  GREAT: [300, 300],
  OK: [100, 300],
  MEH: [50, 300],
  MISS: [0, 300],
  LARGE_TICK_HIT: [30, 30],
  LARGE_TICK_MISS: [0, 30],
  SMALL_TICK_HIT: [10, 10],
  SMALL_TICK_MISS: [0, 10],
  SLIDER_TAIL_HIT: [150, 150],
  IGNORE_MISS: [0, 150],
};

/** Accepts individual live judgements or saved counts for an entire play. */
export class LazerAccuracyCounter {
  private earned = 0;
  private possible = 0;

  add(result: LazerScoringResult, count = 1): void {
    const [earned, possible] = points[result];
    this.earned += earned * count;
    this.possible += possible * count;
  }

  get accuracy(): number {
    return this.possible === 0 ? 1 : this.earned / this.possible;
  }
}
