import { injectable } from "inversify";
import { isHitCircle } from "@osujs/core";
import { ImageResource, Texture } from "pixi.js";
import type { OsuReplay } from "../../model/OsuReplay";
import { DEFAULT_REWIND_SKIN_ID, stringToSkinId } from "../../model/SkinId";
import { rewindFontsReady } from "../../styles/fonts";
import { resolveReplayCompletionStatus } from "../analysis/full-map-analysis-view-model";
import { theoreticalMaxCombo } from "../common/game/ReplayNumericalFacts";
import { SkinLoader } from "../common/local/SkinLoader";
import { SkinHolder, SkinSettingsStore } from "../common/skin";
import { ScenarioManager } from "./ScenarioManager";
import { EndScreenRenderer } from "./end-screen/EndScreenRenderer";
import type { CardOptions } from "./end-screen/hindsight-card";
import {
  createEndScreenFramePlan,
  END_SCREEN_FADE_SECONDS,
  resolveEndScreen,
  type ClientPair,
  type EndScreenFallback,
  type EndScreenFramePlan,
  type EndScreenKind,
  type ReplayCompletion,
} from "./end-screen/end-screen-plan";
import { buildEndScreenScore, endScreenClient, findPlayEndMs } from "./end-screen/end-screen-score";
import { overlayAt } from "./end-screen/end-screen-motion";
import { BehaviorSubject, Subscription } from "rxjs";
import { frontendAPI } from "../../api";
import { PixiRendererManager } from "../renderers/PixiRendererManager";
import { AnalysisStage } from "../renderers/components/stage/AnalysisStage";
import { GameLoop } from "../common/game/GameLoop";
import { AudioCaptureSession, AudioEngine } from "../common/audio/AudioEngine";
import { GameplayClock } from "../common/game/GameplayClock";
import { BeatmapBackgroundSettingsStore } from "../common/beatmap-background";
import { GameSimulator } from "../common/game/GameSimulator";
import { canOverlayComparison } from "../analysis/clip-export-settings";
import { PerformanceTimelineService } from "../analysis/performance/PerformanceTimelineService";
import { ReplayDisplaySettings, ReplayDisplaySettingsStore } from "../analysis/replay-display-settings";
import { ClipExportRenderer } from "./ClipExportRenderer";
import {
  createClipFramePlan,
  ClipChunkWriter,
  ClipExportFormat,
  ClipExportOptions,
  ClipRecorderState,
  ClipRunSummary,
  validateClipOptions,
} from "./clip-export-types";
import type { ReadoutModel, ReadoutSettings } from "../analysis/readout-model";
import { MAX_CLIP_FRAME_CHUNK_BYTES } from "../../../../../shared/clip-export";
import { ClipFrameChunkBuffer } from "./clip-frame-chunks";

export type {
  ClipExportFormat,
  ClipExportOptions,
  ClipRecorderState,
  ClipExportState,
  ClipRunSummary,
} from "./clip-export-types";

interface EndScreenEvidence {
  playEndMs: number | undefined;
  mapEndMs?: number;
  failureTimeMs?: number;
  client: "stable" | "lazer";
  completion: ReplayCompletion;
  stableCountsComplete: boolean;
  skinName: string;
}

/** IPC and browser image decoding can finish after cancellation. Dispose any late owned result. */
function whileExporting<T>(promise: Promise<T>, signal: AbortSignal, discard?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("Clip export cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) discard?.(value);
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

interface ExportRun {
  abort: AbortController;
  restorePlayback: boolean;
  done?: Promise<void>;
}

@injectable()
export class ClipRecorder {
  readonly state$ = new BehaviorSubject<ClipRecorderState>({ status: "idle", progress: 0 });
  /** The running or last export's settings and frame plan; cleared when the next export starts. */
  readonly run$ = new BehaviorSubject<ClipRunSummary | undefined>(undefined);
  private active?: ExportRun;
  private readoutSource?: (settings: ReadoutSettings) => ReadoutModel | undefined;

  setReadoutSource(source: (settings: ReadoutSettings) => ReadoutModel | undefined) {
    this.readoutSource = source;
  }

  constructor(
    private readonly renderManager: PixiRendererManager,
    private readonly stage: AnalysisStage,
    private readonly gameLoop: GameLoop,
    private readonly audioEngine: AudioEngine,
    private readonly clock: GameplayClock,
    private readonly simulator: GameSimulator,
    private readonly performanceTimeline: PerformanceTimelineService,
    private readonly displaySettings: ReplayDisplaySettingsStore,
    private readonly background: BeatmapBackgroundSettingsStore,
    private readonly scenario: ScenarioManager,
    private readonly skinHolder: SkinHolder,
    private readonly skinSettings: SkinSettingsStore,
    private readonly skinLoader: SkinLoader,
  ) {}

  /** Shared with the Export panel so the displayed eligibility and the encoded timeline agree. */
  getEndScreenEvidence(): (EndScreenEvidence & { splitEndMs?: number; secondary?: EndScreenEvidence }) | undefined {
    const primary = this.playEvidence(this.simulator);
    const comparison = this.simulator.replayComparison$?.value;
    if (primary?.playEndMs === undefined || comparison?.status !== "READY" || !comparison.playback) return primary;
    const lane = this.simulator.comparisonReadout$?.value;
    const other = comparison.playback.replay;
    if (!lane || lane.result !== comparison.result || (lane.kind === "replay") !== (comparison.sourceKind === "replay")) return primary;
    if (lane.kind === "replay" && (!other || lane.simulator.getPrimaryReplay() !== other)) return primary;
    const secondary = lane.kind === "replay" ? this.playEvidence(lane.simulator) : undefined;
    // Both lanes run on the same map clock. Keep each play's own cutoff for its timing statistics.
    const last = lane.kind === "replay" ? secondary?.playEndMs : primary.mapEndMs;
    return last === undefined ? primary : { ...primary, secondary, splitEndMs: Math.max(primary.playEndMs, last) };
  }

  private playEvidence(simulator: GameSimulator): EndScreenEvidence | undefined {
    const replay = simulator.getPrimaryReplay();
    const map = simulator.getPrimaryBeatmap();
    if (!replay || !map) return undefined;
    const client = endScreenClient(replay);
    const native = client === "lazer" ? replay.lazerScoreMetadata : undefined;
    const saved = replay.statistics;
    const primaryCounts = native?.statistics;
    const count300 = primaryCounts ? primaryCounts.great ?? 0 : saved?.count300 ?? 0;
    const count100 = primaryCounts ? primaryCounts.ok ?? 0 : saved?.count100 ?? 0;
    const count50 = primaryCounts ? primaryCounts.meh ?? 0 : saved?.count50 ?? 0;
    const countMiss = primaryCounts ? primaryCounts.miss ?? 0 : saved?.countMiss ?? 0;
    const lastFrame = replay.frames[replay.frames.length - 1]?.time;
    const cutoff = simulator.getScoringFailureEndpoint();
    const completionTimeMs = map.hitObjects.reduce<number | undefined>((last, object) => {
      const time = isHitCircle(object) ? object.hitTime : object.endTime;
      return Number.isFinite(time) && (last === undefined || time > last) ? time : last;
    }, undefined);
    const completion = resolveReplayCompletionStatus(
      { judgements: { count300, count100, count50, countMiss, total: count300 + count100 + count50 + countMiss } },
      { savedRank: native?.rank, failureBasis: cutoff?.basis, lastFrameTimeMs: lastFrame,
        mods: replay.mods, lazerMods: replay.lazerMods },
      { completionTimeMs, objectCount: map.hitObjects.length },
    );
    const scoringLimit = completion === "failed" ? cutoff?.timeMs ?? lastFrame ?? Infinity : Infinity;
    const events = simulator.getEventsForRuleset(simulator.getRulesetFocus());
    const last = findPlayEndMs(
      events.map((event) => event.judgementTime ?? event.time).filter((time) => time <= scoringLimit),
    );
    return {
      client,
      completion,
      mapEndMs: completionTimeMs,
      failureTimeMs: completion === "failed" ? cutoff?.timeMs : undefined,
      playEndMs: last === undefined ? undefined : Math.min(last, this.clock.durationInMs),
      stableCountsComplete: typeof saved?.countGeki === "number" && typeof saved?.countKatu === "number",
      skinName:
        this.skinHolder.getSkin().config.general.name ||
        stringToSkinId(this.skinSettings.settings.preferredSkinId).name,
    };
  }

  private endScreenScore(
    replay: OsuReplay, evidence: EndScreenEvidence, kind: EndScreenKind,
    simulator = this.simulator, performance = this.performanceTimeline,
  ) {
    const map = simulator.getPrimaryBeatmap();
    if (!map || evidence.playEndMs === undefined) throw new Error("The replay view changed during export");
    const metadata = this.scenario.getBeatmapMetadata();
    const ur = Number(simulator.getTimingStatsAt(evidence.playEndMs).ur);
    const score = buildEndScreenScore({
      replay,
      completion: evidence.completion,
      failureTimeMs: evidence.failureTimeMs,
      lastFrameTimeMs: replay.frames[replay.frames.length - 1]?.time ?? NaN,
      beatmap: {
        artist: metadata?.artist ?? "",
        title: metadata?.title ?? "",
        version: metadata?.difficultyName ?? "",
        creator: metadata?.creator ?? "",
        maxCombo: theoreticalMaxCombo(map, evidence.client),
      },
      fullMap:
        kind === "stable"
          ? { status: "unavailable", description: "" }
          : performance.fullMap(evidence.client),
      unstableRate: Number.isFinite(ur) ? ur : undefined,
    });
    const texture = this.background.texture;
    const resource = texture && texture !== Texture.EMPTY ? texture.baseTexture.resource : undefined;
    if (resource instanceof ImageResource && resource.source instanceof HTMLImageElement)
      score.background = resource.source;
    return score;
  }

  private async prepareEndScreen(
    options: ClipExportOptions,
    evidence: EndScreenEvidence & { secondary?: EndScreenEvidence },
    replay: OsuReplay,
    signal: AbortSignal,
    checkView: () => void,
    waitForStats: () => Promise<void>,
    comparison?: CardOptions["comparison"],
  ): Promise<{ screen: EndScreenRenderer; fallback?: EndScreenFallback; clientPair?: ClientPair }> {
    const missing = { stable: false, lazer: false };
    const input = {
      choice: options.endScreen ?? "off",
      client: evidence.client,
      playEndMs: evidence.playEndMs,
      comparison: comparison ? evidence.secondary ?? null : undefined,
      completion: evidence.completion,
      clipReachesEnd: true,
      stableCountsComplete: evidence.stableCountsComplete,
    };
    const probe =
      options.endScreen === "client" && input.comparison !== null &&
        evidence.completion !== "failed" && input.comparison?.completion !== "failed"
        ? await whileExporting(
            frontendAPI.probeOsuClientAssets().catch(() => missing),
            signal,
          )
        : missing;
    checkView();
    const resolution = resolveEndScreen({ ...input, clientAssets: probe });
    if (resolution.kind === "off") throw new Error("No end screen is available for this clip.");
    if (!rewindFontsReady())
      throw new Error("Hindsight's interface fonts are not loaded, so the end screen cannot be exported.");

    let fallback = resolution.fallback;
    if (resolution.kind !== "hindsight") {
      const kind = resolution.kind;
      if (kind === "lazer") await waitForStats();
      const score = this.endScreenScore(replay, evidence, kind);
      try {
        const clientAssets = await whileExporting(frontendAPI.loadOsuClientAssets(kind), signal);
        checkView();
        const other = resolution.clientPair?.[1].client;
        const secondaryAssets = other && other !== kind
          ? await whileExporting(frontendAPI.loadOsuClientAssets(other), signal)
          : undefined;
        checkView();
        const skinFolders =
          kind === "stable" || other === "stable"
            ? {
                skin: this.skinLoader.resolveToPath(stringToSkinId(this.skinSettings.settings.preferredSkinId)),
                fallback: this.skinLoader.resolveToPath(DEFAULT_REWIND_SKIN_ID),
              }
            : undefined;
        const screen = await whileExporting(
          EndScreenRenderer.prepare({
            kind,
            score,
            width: options.width,
            clientAssets,
            secondaryAssets,
            comparison,
            skinFolders,
          }),
          signal,
          (late) => late.dispose(),
        );
        return { screen, clientPair: resolution.clientPair };
      } catch {
        checkView();
        fallback = comparison ? "pair-assets-missing" : kind === "stable" ? "stable-files-missing" : "lazer-files-missing";
      }
    }
    await waitForStats();
    const screen = await whileExporting(
      EndScreenRenderer.prepare({
        kind: "hindsight",
        score: this.endScreenScore(replay, evidence, "hindsight"),
        comparison,
        width: options.width,
      }),
      signal,
      (late) => late.dispose(),
    );
    return { screen, fallback };
  }

  get isBusy(): boolean {
    return ["preparing", "recording", "rendering", "saving"].includes(this.state$.value.status);
  }

  getFormat(): ClipExportFormat {
    // Video is encoded by the bundled native encoder, independent of a display
    // or MediaRecorder's real-time video throughput.
    return { mimeType: "video/mp4", extension: "mp4", label: "MP4 (H.264)" };
  }

  exportClip(options: ClipExportOptions): Promise<void> {
    if (this.active) return this.active.done ?? Promise.resolve();
    const run: ExportRun = { abort: new AbortController(), restorePlayback: true };
    this.active = run;
    this.run$.next(undefined);
    this.state$.next({ status: "preparing", progress: 0 });
    run.done = this.runExport(
      {
        ...options,
        ...(options.displaySettings &&
        typeof options.displaySettings === "object" &&
        !Array.isArray(options.displaySettings)
          ? { displaySettings: { ...options.displaySettings } }
          : {}),
      },
      run,
    ).finally(() => {
      if (this.active === run) this.active = undefined;
    });
    return run.done;
  }

  async cancel(options?: { restorePlayback?: boolean }): Promise<void> {
    const run = this.active;
    if (!run) return;
    if (options?.restorePlayback === false) run.restorePlayback = false;
    run.abort.abort();
    await run.done;
  }

  private createRenderer(
    canvas: HTMLCanvasElement,
    options: ClipExportOptions,
    settings: Readonly<ReplayDisplaySettings> = this.displaySettings.settings,
  ) {
    const renderer = this.renderManager.getRenderer();
    if (!renderer) throw new Error("The replay renderer is unavailable");
    return new ClipExportRenderer(
      canvas,
      renderer,
      this.stage,
      this.simulator,
      this.clock,
      this.performanceTimeline,
      options,
      {
        ...settings,
      },
      this.readoutSource,
      // The clip's stats have the shade the viewer's have.
      this.background.settings.statsShade === true,
      false,
    );
  }

  private async runExport(options: ClipExportOptions, run: ExportRun): Promise<void> {
    const signal = run.abort.signal;
    let snapshot: { time: number; speed: number; playing: boolean; boundary: number | undefined } | undefined;
    const replay = this.simulator.getPrimaryReplay();
    const ruleset = this.simulator.getRulesetFocus();
    const comparison = this.simulator.replayComparison$?.value;
    const needsPair = options.splitComparison || options.secondaryComparison;
    let pinnedLane: GameSimulator["comparisonReadout$"]["value"] = null;
    let session: { id: string; path: string } | null = null;
    let renderer: ClipExportRenderer | undefined;
    let endScreen: EndScreenRenderer | undefined;
    let audio: AudioCaptureSession | undefined;
    let writer: ClipChunkWriter | undefined;
    let offline: ReturnType<GameLoop["beginOfflineCapture"]> | undefined;
    let offlineError: Error | undefined;
    let committed = false;
    let transportChanged = false;
    let outcome: ClipRecorderState = { status: "cancelled", progress: 0 };
    let abortWrite: Promise<void> | undefined;
    const abortSession = () => {
      writer?.cancel();
      if (session && !committed && !abortWrite) {
        abortWrite = frontendAPI.abortClipExport(session.id).catch((error) => {
          console.warn("Could not discard clip export", error);
        });
      }
    };
    signal.addEventListener("abort", abortSession);
    const checkView = () => {
      if (signal.aborted) throw new Error("Clip export cancelled");
      if (offlineError) throw offlineError;
      if (
        this.simulator.getPrimaryReplay() !== replay ||
        this.simulator.getRulesetFocus() !== ruleset ||
        ((options.showComparisonCursor || needsPair) && this.simulator.replayComparison$?.value !== comparison) ||
        (pinnedLane && this.simulator.comparisonReadout$.value !== pinnedLane) ||
        !this.renderManager.getRenderer()
      )
        throw new Error("The replay view changed during export");
    };
    try {
      validateClipOptions(options, this.clock.durationInMs);
      // This is the recorder's private copy. An omitted override must not inherit a live cursor.
      if (needsPair) {
        if (comparison?.status !== "READY" || !comparison.playback) throw new Error("Load both plays before exporting a comparison.");
        if (options.secondaryComparison) options.endScreen = "off";
      }
      options.showComparisonCursor = !needsPair && options.showComparisonCursor === true && canOverlayComparison(comparison);
      if (!replay || !this.renderManager.getRenderer()) throw new Error("Load a replay before exporting a clip");
      const clipPlan = createClipFramePlan(
        options.startMs,
        options.endMs,
        this.clock.baseRate * options.speed,
        options.fps,
      );
      const capturedSettings = { ...this.displaySettings.settings, ...options.displaySettings };
      let screenPlan: EndScreenFramePlan | undefined;
      let clientPair: ClientPair | undefined;
      let fallback: EndScreenFallback | undefined;
      let settled = false;
      const waitForStats = async () => {
        if (!settled) {
          await this.performanceTimeline.waitForSettled(signal);
          checkView();
          settled = true;
        }
      };
      const evidence = options.endScreen && options.endScreen !== "off" ? this.getEndScreenEvidence() : undefined;
      const playEndMs = options.splitComparison ? evidence?.splitEndMs : evidence?.playEndMs;
      if (evidence && playEndMs !== undefined && options.endMs >= playEndMs) {
        let pair: CardOptions["comparison"];
        if (options.splitComparison) {
          // A known split ending means the stage has already installed B.
          // Resolve both layouts before committing the audio and video lengths.
          const lane = this.simulator.comparisonReadout$.value;
          if (!lane || comparison?.status !== "READY" || !comparison.playback || lane.result !== comparison.result)
            throw new Error("The comparison changed during export");
          pinnedLane = lane;
          await waitForStats();
          await lane.performance.waitForSettled(signal);
          checkView();
          const other = comparison.playback.replay;
          const reference = lane.kind === "autoplay" ? lane.performance.fullMap(comparison.ruleset) : undefined;
          const secondary = lane.kind === "autoplay"
            ? { perfect: true as const, pp: reference?.status === "ready" ? reference.pp : undefined,
                maxCombo: theoreticalMaxCombo(comparison.playback.beatmap, comparison.ruleset) }
            : other && evidence.secondary && lane.simulator.getPrimaryReplay() === other
              ? this.endScreenScore(other, evidence.secondary, "hindsight", lane.simulator, lane.performance)
              : undefined;
          if (!secondary) throw new Error("The comparison changed during export");
          pair = { secondary, swapped: !!options.swapComparison,
            rates: [comparison.primary.baseRate, comparison.secondary.baseRate] };
        }
        const prepared = await this.prepareEndScreen(options, evidence, replay, signal, checkView, waitForStats, pair);
        endScreen = prepared.screen;
        checkView();
        fallback = prepared.fallback;
        clientPair = prepared.clientPair;
        screenPlan = createEndScreenFramePlan({
          startMs: options.startMs,
          endMs: options.endMs,
          playEndMs,
          playbackRate: this.clock.baseRate * options.speed,
          fps: options.fps,
          kind: endScreen.kind,
          clientPair,
          clockDurationMs: this.clock.durationInMs,
        });
      }
      const plan = screenPlan ?? clipPlan;
      const audioEndMs = screenPlan?.audioEndMs ?? options.endMs;
      this.run$.next({
        ...(screenPlan
          ? { endScreen: { kind: endScreen?.kind ?? "hindsight", ...(fallback && { fallback }), addedFrames: screenPlan.addedFrames } }
          : {}),
        startMs: options.startMs,
        endMs: options.endMs,
        width: options.width,
        fps: options.fps,
        audio: options.audio,
        speed: options.speed,
        frameCount: plan.frameCount,
        durationSeconds: plan.durationSeconds,
      });
      const needsPerformance = !!pinnedLane ||
        (options.showStats && (capturedSettings.performancePointsEnabled || capturedSettings.starRatingEnabled));
      if (needsPerformance && !options.secondaryComparison) await waitForStats();
      snapshot = {
        time: this.clock.timeElapsedInMs,
        speed: this.clock.speed,
        playing: this.clock.isPlaying,
        boundary: this.clock.playbackBoundaryInMs,
      };
      this.clock.pause();
      transportChanged = true;
      this.clock.setPlaybackBoundary(audioEndMs);
      this.clock.setSpeed(options.speed);
      this.clock.seekTo(options.startMs);
      await this.waitForFrame(signal);
      checkView();
      // The first prepared frame installs B's performance timeline, including the perfect Autoplay input.
      if (needsPair && !pinnedLane && needsPerformance && comparison?.status === "READY") {
        const lane = this.simulator.comparisonReadout$?.value;
        const expected = comparison.sourceKind === "replay" ? "replay" : "autoplay";
        if (!lane || lane.kind !== expected || lane.result !== comparison.result)
          throw new Error("The comparison statistics are unavailable. Reopen the comparison.");
        pinnedLane = lane;
        await lane.performance.waitForSettled(signal);
        checkView();
      }
      renderer = this.createRenderer(document.createElement("canvas"), options, capturedSettings);
      if (!needsPair) renderer.render();
      const player = options.secondaryComparison && comparison?.status === "READY"
        ? comparison.sourceKind === "replay" ? comparison.secondary.label : "Autoplay"
        : replay.player;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      session = await frontendAPI.beginClipExport({
        fileName: `Hindsight ${player} ${stamp}.mp4`,
        extension: "mp4",
        ...(options.saveFolder ? { directory: options.saveFolder } : {}),
        video: {
          width: options.width,
          height: (options.width * 9) / 16,
          fps: options.fps,
          frameCount: plan.frameCount,
          audio: options.audio,
          ...(screenPlan && options.audio ? { audioFadeOutSeconds: END_SCREEN_FADE_SECONDS } : {}),
        },
      });
      if (signal.aborted) abortSession();
      checkView();
      if (!session) {
        run.abort.abort();
        checkView();
      }
      const recordingSession = session as { id: string; path: string };
      if (options.audio) {
        audio = this.audioEngine.beginCapture(true);
        this.clock.seekTo(options.startMs);
        await this.audioEngine.prepareCapture(signal);
        checkView();
        if (!audio.stream?.getAudioTracks().length) throw new Error("Clip audio capture is unavailable");
        const audioOptions = screenPlan ? { ...options, endMs: audioEndMs } : options;
        await this.recordAudio(
          audio.stream,
          audioOptions,
          signal,
          recordingSession.id,
          checkView,
          (value) => {
            writer = value;
          },
          Boolean(screenPlan),
        );
        await writer?.flush();
        checkView();
        audio.dispose();
        audio = undefined;
      }
      this.clock.pause();
      // One transport seek resets replay/audio state before acquiring the
      // render clock. Individual video frames never seek the media element.
      this.clock.seekTo(options.startMs);
      renderer.beginCapture();
      offline = this.gameLoop.beginOfflineCapture(
        (error) => {
          offlineError = error;
        },
        () => renderer!.render(),
      );
      this.state$.next({ status: "rendering", progress: 0 });
      let lastProgressAt = 0;
      const frameChunks = new ClipFrameChunkBuffer();
      let lastReplayMs: number | undefined;
      for (let index = 0; index < plan.frameCount; index++) {
        checkView();
        const deltaMs = index === 0 ? 0 : 1000 / options.fps;
        if (screenPlan && endScreen) {
          const scene = screenPlan.sceneAt(index);
          const visible = scene.screenSeconds === undefined ||
            overlayAt(endScreen.kind, scene.screenSeconds).replayOpacity > 0 ||
            (!!clientPair && overlayAt(clientPair[1].client, scene.screenSeconds).replayOpacity > 0);
          const replayMs = Math.min(scene.replayMs, this.clock.durationInMs);
          if (visible && replayMs !== lastReplayMs) {
            offline.renderFrame(replayMs, deltaMs);
            lastReplayMs = replayMs;
          }
          if (scene.screenSeconds !== undefined) renderer.renderEndScreenFrame(endScreen, scene.screenSeconds, visible);
        } else offline.renderFrame(clipPlan.timeAt(index), deltaMs);
        const pixels = renderer.readFrame();
        // One frame and one bounded IPC chunk at a time. Slow rendering or
        // encoder backpressure affects export duration, never the frame grid.
        for (let offset = 0; offset < pixels.byteLength; offset += MAX_CLIP_FRAME_CHUNK_BYTES) {
          checkView();
          const chunk = frameChunks.chunk(pixels, offset);
          await frontendAPI.appendClipExportFrame(recordingSession.id, index, offset, chunk);
        }
        checkView();
        const now = performance.now();
        if (now - lastProgressAt >= 100 || index + 1 === plan.frameCount) {
          lastProgressAt = now;
          this.state$.next({ status: "rendering", progress: (index + 1) / plan.frameCount });
        }
        // Give cancellation, UI input and view teardown a turn even if an
        // unusually fast encoder resolves every write immediately.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      checkView();
      renderer.endCapture();
      offline.dispose();
      offline = undefined;
      this.state$.next({ status: "saving", progress: 1 });
      const result = await frontendAPI.finishClipExport(recordingSession.id);
      committed = true;
      outcome = { status: "done", progress: 1, path: result.path };
    } catch (error) {
      outcome = signal.aborted
        ? { status: "cancelled", progress: 0 }
        : { status: "error", progress: 0, error: error instanceof Error ? error.message : String(error) };
    } finally {
      signal.removeEventListener("abort", abortSession);
      writer?.cancel();
      const cleanup = (action: () => void) => {
        try {
          action();
        } catch (error) {
          console.warn("Could not clean up a clip resource", error);
        }
      };
      cleanup(() => renderer?.endCapture());
      cleanup(() => offline?.dispose());
      if (transportChanged) cleanup(() => this.clock.pause());
      cleanup(() => audio?.dispose());
      cleanup(() => renderer?.destroy());
      cleanup(() => endScreen?.dispose());
      if (session && !committed) {
        abortSession();
        try {
          await writer?.flush();
        } catch {
          /* Abort discards incomplete audio too. */
        }
      }
      await abortWrite;
      const restoreSnapshot = snapshot;
      if (transportChanged && restoreSnapshot && this.simulator.getPrimaryReplay() === replay) {
        cleanup(() => this.clock.setPlaybackBoundary(restoreSnapshot.boundary));
        cleanup(() => this.clock.setSpeed(restoreSnapshot.speed));
        cleanup(() => this.clock.seekTo(restoreSnapshot.time));
        if (run.restorePlayback && this.renderManager.getRenderer()) cleanup(() => this.gameLoop.refresh());
        if (restoreSnapshot.playing && run.restorePlayback && this.renderManager.getRenderer())
          cleanup(() => this.clock.start());
      }
      this.state$.next(outcome);
    }
  }

  /** Capture the existing music/hitsound mix without the high-resolution video workload. */
  private recordAudio(
    stream: MediaStream,
    options: ClipExportOptions,
    signal: AbortSignal,
    sessionId: string,
    checkView: () => void,
    setWriter: (writer: ClipChunkWriter) => void,
    clampToClockEnd = false,
  ): Promise<void> {
    if (typeof MediaRecorder === "undefined") return Promise.reject(new Error("Audio recording is unavailable"));
    const mimeType = ["audio/webm;codecs=opus", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) return Promise.reject(new Error("Audio recording is unavailable in this runtime"));
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 192_000 });
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let stopping = false;
      let endpointReached = false;
      let failed: Error | undefined;
      let lastTime = options.startMs;
      let lastAdvanceAt = performance.now();
      let lastProgressAt = 0;
      let recordingStartedAt = 0;
      const recordedPlaybackRate = this.clock.playbackRate;
      let stopTimeout: ReturnType<typeof setTimeout> | undefined;
      const subscription = new Subscription();
      const watchdog = setInterval(() => {
        if (!stopping && performance.now() - lastAdvanceAt > 5_000)
          stop(new Error("Playback stalled while recording audio"));
      }, 500);
      const cleanup = () => {
        clearInterval(watchdog);
        if (stopTimeout) clearTimeout(stopTimeout);
        subscription.unsubscribe();
        signal.removeEventListener("abort", abort);
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (!endpointReached) failed ??= new Error("The audio encoder stopped before the clip finished");
        if (failed) reject(failed);
        else resolve();
      };
      const stop = (error?: Error) => {
        failed ??= error;
        if (stopping) return;
        stopping = true;
        this.clock.pause();
        subscription.unsubscribe();
        try {
          if (recorder.state === "inactive") {
            failed ??= new Error("The audio encoder stopped before the clip finished");
            finish();
          } else {
            stopTimeout = setTimeout(() => {
              failed ??= new Error("The audio encoder did not finish");
              finish();
            }, 10_000);
            recorder.stop();
          }
        } catch (error) {
          failed = new Error(String(error));
          finish();
        }
      };
      const abort = () => stop(new Error("Clip export cancelled"));
      const writer = new ClipChunkWriter(
        (sequence, data) => frontendAPI.appendClipExport(sessionId, sequence, data),
        stop,
      );
      setWriter(writer);
      recorder.ondataavailable = (event) => writer.push(event.data);
      recorder.onerror = () => stop(new Error("The audio encoder failed"));
      recorder.onstop = finish;
      signal.addEventListener("abort", abort, { once: true });
      subscription.add(
        this.gameLoop.frameRendered$.subscribe(() => {
          try {
            checkView();
            const time = this.clock.timeElapsedInMs;
            // The media element can report a shorter final duration at its ended event.
            const endpoint = clampToClockEnd ? Math.min(options.endMs, this.clock.durationInMs) : options.endMs;
            const now = performance.now();
            // Fixed-grid video cannot follow a delayed/stalled media element.
            // Allow the measured ~32 ms pitch-stretch/graph startup variation,
            // but fail a disrupted audio pass instead of publishing shifted sound.
            // Check before accepting B too: a late final tick can hide an overrun.
            const expectedElapsed = (time - options.startMs) / recordedPlaybackRate;
            const driftMs = now - recordingStartedAt - expectedElapsed;
            if (!Number.isFinite(driftMs) || Math.abs(driftMs) > 100) {
              stop(
                new Error(
                  `Audio playback lost sync with the clip (${Math.round(Math.abs(driftMs))} ms). Try exporting again.`,
                ),
              );
              return;
            }
            if (time > lastTime + 0.01) {
              lastTime = time;
              lastAdvanceAt = now;
            }
            if (now - lastProgressAt >= 100) {
              lastProgressAt = now;
              this.state$.next({
                status: "recording",
                progress: Math.min(1, Math.max(0, (time - options.startMs) / (endpoint - options.startMs))),
              });
            }
            if (time >= endpoint) {
              endpointReached = true;
              stop();
            } else if (!this.clock.isPlaying) stop(new Error("Playback stopped before the clip finished"));
          } catch (error) {
            stop(error instanceof Error ? error : new Error(String(error)));
          }
        }),
      );
      try {
        checkView();
        recordingStartedAt = performance.now();
        recorder.start(1000);
        this.state$.next({ status: "recording", progress: 0 });
        this.clock.start();
      } catch (error) {
        stop(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private waitForFrame(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const subscription = new Subscription();
      const cleanup = () => {
        clearTimeout(timer);
        subscription?.unsubscribe();
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(new Error("Clip export cancelled"));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("The replay view is not rendering"));
      }, 5_000);
      subscription.add(
        this.gameLoop.frameRendered$.subscribe(() => {
          cleanup();
          resolve();
        }),
      );
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }
}
