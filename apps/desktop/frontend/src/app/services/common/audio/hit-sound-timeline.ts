import { Beatmap, GameState, ReplayAnalysisRuleset, spinnerBonusProgress, spinnerProgressForState } from "@osujs/core";
import { HitSoundCue } from "./hit-sound-cues";

export interface PreparedSample {
  buffer: AudioBuffer;
  volume: number;
}

export interface PreparedHitSoundCue extends HitSoundCue {
  preparedSamples: PreparedSample[];
}

/** Where hit sounds go: the speakers, or a clip. */
export interface HitSoundOutput {
  /** `timeInMs` is the sound's own moment, when it has one. */
  playSample(buffer: AudioBuffer, volume?: number, playbackRate?: number, timeInMs?: number): void;
  playLoopingSample(id: string, buffer: AudioBuffer, volume?: number, playbackRate?: number, fadeInMs?: number): void;
  stopLoopingSample(id: string, fadeOutMs?: number): void;
  setLoopingSamplePlaybackRate(id: string, playbackRate: number): void;
}

export interface HitSoundSource {
  readonly beatmap: Beatmap;
  readonly cues: readonly PreparedHitSoundCue[];
  readonly sliderLoops: ReadonlyMap<string, PreparedSample[]>;
  readonly spinnerLoops: ReadonlyMap<string, PreparedSample>;
  readonly spinnerBonusSamples: ReadonlyMap<string, PreparedSample>;
  readonly playbackRate: number;
  stateAt(time: number): GameState | undefined;
  ruleset(): ReplayAnalysisRuleset;
  spinnerPitchRises(): boolean;
}

/** Walks through a replay and plays its hit sounds in order. Playback and clips each have their own. */
export class HitSoundTimeline {
  private cueIndex = 0;
  private lastTime = 0;
  private pendingSeekBoundary?: number;
  private activeSliderLoopIds = new Set<string>();
  private activeSpinnerLoopIds = new Set<string>();
  private spinnerAngles = new Map<string, number>();
  private spinnerLastMovementTimes = new Map<string, number>();
  private spinnerBonusTriggers = new Map<string, { ruleset: ReplayAnalysisRuleset; count: number }>();

  /** `currentSource` is asked again each time, because sounds can be reloaded during playback. */
  constructor(private readonly currentSource: () => HitSoundSource, private readonly output: HitSoundOutput) {}

  private get source(): HitSoundSource {
    return this.currentSource();
  }

  /** Playback is paused at `time`. */
  rest(time: number): void {
    this.stopLoops();
    this.lastTime = time;
  }

  /** False when `time` is a jump rather than the next moment. */
  canAdvance(time: number): boolean {
    this.startFromBoundary();
    return time >= this.lastTime && time - this.lastTime <= 500;
  }

  advance(time: number): void {
    this.startFromBoundary();
    const { cues } = this.source;
    while (this.cueIndex < cues.length && cues[this.cueIndex].time <= time + 0.5) {
      const cue = cues[this.cueIndex++];
      if (cue.time <= this.lastTime + 0.5) continue;
      for (const sample of cue.preparedSamples) {
        this.output.playSample(sample.buffer, sample.volume, this.samplePlaybackRate(), cue.time);
      }
    }
    const state = this.source.stateAt(time);
    this.syncSliderLoops(state);
    this.syncSpinnerLoops(time, state);
    this.lastTime = time;
  }

  seek(time: number, includeBoundary = false): void {
    this.positionTimeline(time, includeBoundary);
    this.pendingSeekBoundary = includeBoundary ? time : undefined;
    this.stopLoops();
    this.forgetSpinners();
  }

  /** Continues from `time` with new cues, without stopping or repeating anything. */
  carryOn(time: number): void {
    this.positionTimeline(this.pendingSeekBoundary ?? time, this.pendingSeekBoundary !== undefined);
    this.forgetSpinners();
    for (const [spinnerId, spinnerState] of this.source.stateAt(time)?.spinnerState ?? []) {
      this.spinnerAngles.set(spinnerId, spinnerState.totalSpunAngle);
      const ruleset = this.source.ruleset();
      this.spinnerBonusTriggers.set(spinnerId, {
        ruleset,
        count: spinnerBonusProgress(this.source.beatmap.getSpinner(spinnerId), spinnerState, ruleset).soundTriggers,
      });
      if (spinnerState.tracking) this.spinnerLastMovementTimes.set(spinnerId, time);
    }
  }

  clear(): void {
    this.cueIndex = 0;
    this.lastTime = 0;
    this.pendingSeekBoundary = undefined;
    this.activeSliderLoopIds.clear();
    this.activeSpinnerLoopIds.clear();
    this.forgetSpinners();
  }

  private forgetSpinners(): void {
    this.spinnerAngles.clear();
    this.spinnerLastMovementTimes.clear();
    this.spinnerBonusTriggers.clear();
  }

  private startFromBoundary(): void {
    if (this.pendingSeekBoundary === undefined) return;
    // A hit exactly at the seek target or clip in-point belongs to this pass. Pausing
    // after seeking must not consume it before playback actually starts.
    this.lastTime = this.pendingSeekBoundary - 0.501;
    this.pendingSeekBoundary = undefined;
  }

  private positionTimeline(time: number, includeBoundary = false): void {
    this.lastTime = time;
    let low = 0;
    let high = this.source.cues.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (includeBoundary ? this.source.cues[middle].time < time : this.source.cues[middle].time <= time + 0.5)
        low = middle + 1;
      else high = middle;
    }
    this.cueIndex = low;
  }

  private sliderLoopKey(sliderId: string, sampleIndex: number): string {
    return `slider-loop:${sliderId}:${sampleIndex}`;
  }

  private spinnerLoopKey(spinnerId: string): string {
    return `spinner-loop:${spinnerId}`;
  }

  private samplePlaybackRate(): number {
    return this.source.beatmap.samplesMatchPlaybackRate ? this.source.playbackRate : 1;
  }

  stopLoops(): void {
    this.stopSliderLoops();
    this.stopSpinnerLoops();
  }

  private stopSliderLoops(): void {
    for (const sliderId of this.activeSliderLoopIds) {
      const samples = this.source.sliderLoops.get(sliderId) ?? [];
      samples.forEach((_, index) => this.output.stopLoopingSample(this.sliderLoopKey(sliderId, index)));
    }
    this.activeSliderLoopIds.clear();
  }

  private stopSpinnerLoops(): void {
    for (const spinnerId of this.activeSpinnerLoopIds) {
      this.output.stopLoopingSample(this.spinnerLoopKey(spinnerId));
    }
    this.activeSpinnerLoopIds.clear();
  }

  private syncSliderLoops(state: GameState | undefined): void {
    const trackedSliderIds = new Set<string>();
    for (const [sliderId, bodyState] of state?.sliderBodyState ?? []) {
      if (bodyState.isTracking && this.source.sliderLoops.has(sliderId)) trackedSliderIds.add(sliderId);
    }

    for (const sliderId of Array.from(this.activeSliderLoopIds)) {
      if (trackedSliderIds.has(sliderId)) continue;
      const samples = this.source.sliderLoops.get(sliderId) ?? [];
      samples.forEach((_, index) => this.output.stopLoopingSample(this.sliderLoopKey(sliderId, index)));
      this.activeSliderLoopIds.delete(sliderId);
    }

    for (const sliderId of trackedSliderIds) {
      const samples = this.source.sliderLoops.get(sliderId) ?? [];
      if (this.activeSliderLoopIds.has(sliderId)) {
        samples.forEach((_, index) =>
          this.output.setLoopingSamplePlaybackRate(this.sliderLoopKey(sliderId, index), this.samplePlaybackRate()),
        );
        continue;
      }
      samples.forEach((sample, index) =>
        this.output.playLoopingSample(
          this.sliderLoopKey(sliderId, index),
          sample.buffer,
          sample.volume,
          this.samplePlaybackRate(),
        ),
      );
      if (samples.length > 0) this.activeSliderLoopIds.add(sliderId);
    }
  }

  private syncSpinnerLoops(time: number, state: GameState | undefined): void {
    const spinningIds = new Set<string>();

    for (const [spinnerId, spinnerState] of state?.spinnerState ?? []) {
      const spinner = this.source.beatmap.getSpinner(spinnerId);
      const angle = spinnerState.totalSpunAngle;
      const previousAngle = this.spinnerAngles.get(spinnerId);
      if (previousAngle !== undefined && angle > previousAngle + 0.001) {
        this.spinnerLastMovementTimes.set(spinnerId, time);
      }
      this.spinnerAngles.set(spinnerId, angle);

      const ruleset = this.source.ruleset();
      const { soundTriggers } = spinnerBonusProgress(spinner, spinnerState, ruleset);
      const previousBonusTriggers = this.spinnerBonusTriggers.get(spinnerId);
      // Switching rulesets can reconstruct more spins at the same playback
      // time. Establish that ruleset's baseline without replaying past awards.
      if (previousBonusTriggers?.ruleset === ruleset && soundTriggers > previousBonusTriggers.count) {
        const bonusSample = this.source.spinnerBonusSamples.get(spinnerId);
        if (bonusSample) {
          for (let bonus = previousBonusTriggers.count; bonus < soundTriggers; bonus++) {
            this.output.playSample(bonusSample.buffer, bonusSample.volume, this.samplePlaybackRate());
          }
        }
      }
      this.spinnerBonusTriggers.set(spinnerId, { ruleset, count: soundTriggers });

      const lastMovement = this.spinnerLastMovementTimes.get(spinnerId);
      if (
        time >= spinner.startTime &&
        time < spinner.endTime &&
        spinnerState.tracking &&
        lastMovement !== undefined &&
        time - lastMovement <= 240 &&
        this.source.spinnerLoops.has(spinnerId)
      ) {
        spinningIds.add(spinnerId);
      }
    }

    for (const spinnerId of Array.from(this.activeSpinnerLoopIds)) {
      if (spinningIds.has(spinnerId)) continue;
      // Matches osu!'s spinner sample fade-out duration. Pausing and seeking
      // still use stopSpinnerLoops(), which intentionally stops immediately.
      this.output.stopLoopingSample(this.spinnerLoopKey(spinnerId), 240);
      this.activeSpinnerLoopIds.delete(spinnerId);
    }

    for (const spinnerId of spinningIds) {
      const prepared = this.source.spinnerLoops.get(spinnerId);
      const spinner = this.source.beatmap.getSpinner(spinnerId);
      const spinnerState = state?.spinnerState.get(spinnerId);
      if (!prepared || !spinnerState) continue;
      const progress = spinnerProgressForState(spinner, spinnerState);
      const modulation = this.source.spinnerPitchRises()
        ? Math.min(100_000 / 44_100, 20_000 / 44_100 + progress * (40_000 / 44_100))
        : 1;
      const playbackRate = modulation * this.samplePlaybackRate();
      const key = this.spinnerLoopKey(spinnerId);
      if (this.activeSpinnerLoopIds.has(spinnerId)) {
        this.output.setLoopingSamplePlaybackRate(key, playbackRate);
      } else {
        // DrawableSpinner fades spinnerspin in over 300 ms using OutQuint.
        this.output.playLoopingSample(key, prepared.buffer, prepared.volume, playbackRate, 300);
        this.activeSpinnerLoopIds.add(spinnerId);
      }
    }
  }
}
