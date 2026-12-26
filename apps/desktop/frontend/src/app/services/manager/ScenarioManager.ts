import { inject, injectable, optional } from "inversify";
import { NOOP_VIEWER_LIFECYCLE, VIEWER_LIFECYCLE_OBSERVER, ViewerLifecycleObserver } from "../common/ViewerLifecycleObserver";
import { BehaviorSubject, Subject } from "rxjs";
import { Texture } from "pixi.js";
import {
  Beatmap,
  Blueprint,
  BlueprintMetadata,
  buildBeatmap,
  modsToBitmask,
  isHitCircle,
  parseBlueprint,
  parseStoryboardSampleEvents,
  StoryboardSampleInfo,
} from "@osujs/core";
import { hitWindowsForOD } from "@osujs/math";
import { GameSimulator } from "../common/game/GameSimulator";
import { AudioService, disposeLoadedAudio, SongUnavailableError } from "../common/audio/AudioService";
import { ReplayService } from "../common/local/ReplayService";
import { BeatmapManager } from "./BeatmapManager";
import { ReplayManager } from "./ReplayManager";
import { AnalysisSceneKeys, AnalysisSceneManager } from "./AnalysisSceneManager";
import { AudioEngine } from "../common/audio/AudioEngine";
import { GameplayClock } from "../common/game/GameplayClock";
import { GameLoop } from "../common/game/GameLoop";
import { PixiRendererManager } from "../renderers/PixiRendererManager";
import { basename, join } from "path";
import { createHash } from "crypto";
import { pathToFileURL } from "url";
import { readFile, readdir } from "fs/promises";
import { BlueprintLocatorService } from "../common/local/BlueprintLocatorService";
import { OsuFolderService } from "../common/local/OsuFolderService";
import { BeatmapBackgroundSettingsStore } from "../common/beatmap-background";
import { TextureManager } from "../textures/TextureManager";
import { ReplayFileWatcher } from "../common/local/ReplayFileWatcher";
import { ModSettingsService } from "../analysis/mod-settings";
import { HitSoundEngine } from "../common/audio/HitSoundEngine";
import { OnlineBeatmapLookupService } from "../common/OnlineBeatmapLookupService";
import { PerformanceTimelineService } from "../analysis/performance/PerformanceTimelineService";
import { SliderTextureManager } from "../renderers/components/sliders/SliderTextureManager";
import { isLazerReplay } from "../../model/OsuReplay";
import { findCursorIntroSkip } from "./replay-cursor-frames";
import { formatReplayMods, IDLE_LOAD_STATE, LoadedMap, ReplayLoadState } from "./replay-load-state";
import type { LazerMapResources, LibraryReplayResources } from "../library/library-replay-resources";
import { LibraryAssetUnavailableError, LibraryResourceCleanupError } from "../library/library-replay-resources";
import { isLibraryCurrentReplayReceipt } from "../../../../../shared/library-current-replay";
import type { LibraryCurrentReplayReceipt } from "../../../../../shared/library-current-replay";
import type { LibraryComboIdentity } from "../../../../../shared/library-query";
import { LIBRARY_STORYBOARD_MAX_BYTES } from "../../../../../shared/library-resources";
import { currentReplayBinding } from "../library/library-current-replay-publisher";
import type { LibraryCurrentReplayPublisher } from "../library/library-current-replay-publisher";

function firstObjectTime(beatmap: Beatmap): number | undefined {
  const first = beatmap.hitObjects[0];
  if (!first) return undefined;
  return isHitCircle(first) ? first.hitTime : first.startTime;
}

interface LibraryReplaySource {
  open(id: string, signal: AbortSignal): Promise<LibraryReplayResources>;
  openLazerMap?(md5: string, signal: AbortSignal): Promise<LazerMapResources | undefined>;
  acquireForeground(): () => void;
}

interface LibraryCandidate {
  controller: AbortController;
  opening: Promise<LibraryReplayResources>;
  retirement?: Promise<void>;
  installed?: boolean;
}
interface PreparedLibraryReplay {
  attempt: number;
  owner: LibraryCandidate;
  resources: LibraryReplayResources;
  replay: Awaited<ReturnType<LibraryReplayResources["replay"]>>;
  rawBlueprint: string;
  blueprint: Blueprint;
}
interface PreparedFileReplay {
  attempt: number;
  replay: Awaited<ReturnType<ReplayService["retrieveReplay"]>>;
  rawBlueprint: string;
  blueprint: Blueprint;
  absoluteFolderPath: string;
  beatmapContentSha256: string;
}

interface Scenario {
  status: "LOADING" | "ERROR" | "DONE" | "INIT";
  errorMessage?: string;
  beatmapUrl?: string;
}

const cleanText = (value: string | undefined) => (value && value.trim() ? value.trim() : undefined);

async function externalStoryboardSamples(folder: string): Promise<StoryboardSampleInfo[]> {
  let filenames: string[];
  try {
    filenames = (await readdir(folder)).filter((filename) => filename.toLowerCase().endsWith(".osb")).sort();
  } catch (error) {
    console.warn(`Could not inspect external storyboards in '${folder}'`, error);
    return [];
  }

  const samples: StoryboardSampleInfo[] = [];
  for (const filename of filenames) {
    try {
      samples.push(...parseStoryboardSampleEvents(await readFile(join(folder, filename), "utf-8")));
    } catch (error) {
      console.warn(`Could not read storyboard samples from '${filename}'`, error);
    }
  }
  return samples;
}

@injectable()
export class ScenarioManager {
  public scenario$: BehaviorSubject<Scenario>;
  /** What the stage, inspector and dock show while a replay loads; `scenario$` is unchanged. */
  public readonly loadState$ = new BehaviorSubject<ReplayLoadState>(IDLE_LOAD_STATE);
  readonly externalReplayCommitted$ = new Subject<void>();
  readonly notice$ = new Subject<string>();
  private pendingArrival?: string;
  private loadSequence = 0;
  private loadAttemptSequence = 0;
  private comparisonLoadSequence = 0;
  private comparisonController?: AbortController;

  cancelComparisonLoad() {
    this.comparisonController?.abort();
    this.comparisonController = undefined;
    if (this.gameSimulator.replayComparison$?.value.status === "LOADING") this.gameSimulator.clearReplayComparison();
    return ++this.comparisonLoadSequence;
  }
  private currentBlueprint?: Blueprint;
  private currentMapText?: string;

  comparisonMapText() {
    return this.currentMapText;
  }
  private currentBeatmapMd5?: string;
  private fullMapComboIdentity?: Readonly<LibraryComboIdentity>;
  private initialized = false;
  private beforeReplayChange?: () => Promise<void>;
  private librarySource?: LibraryReplaySource;
  private libraryOwner?: { controller: AbortController; opening: Promise<LibraryReplayResources | LazerMapResources | undefined> };
  private libraryCandidate?: LibraryCandidate;
  private candidateSequence = 0;
  private candidateRetirement: Promise<void> = Promise.resolve();
  private resourceRetirement: Promise<void> = Promise.resolve();
  private libraryCleanupFailure?: Error;
  /** The background on screen. Every loaded image belongs to one replay and is released with it. */
  private ownedBackground?: Texture;
  private currentReplayPublisher?: Pick<LibraryCurrentReplayPublisher, "attach" | "clear" | "discard">;
  private readonly lifecycle: ViewerLifecycleObserver;

  constructor(
    private readonly gameClock: GameplayClock,
    private readonly renderer: PixiRendererManager,
    private readonly gameLoop: GameLoop,
    private readonly gameSimulator: GameSimulator,
    private readonly modSettingsService: ModSettingsService,
    private readonly blueprintLocatorService: BlueprintLocatorService,
    private readonly osuFolderService: OsuFolderService,
    private readonly audioService: AudioService,
    private readonly textureManager: TextureManager,
    private readonly replayService: ReplayService,
    private readonly beatmapBackgroundSettingsStore: BeatmapBackgroundSettingsStore,
    private readonly beatmapManager: BeatmapManager,
    private readonly replayManager: ReplayManager,
    private readonly sceneManager: AnalysisSceneManager,
    private readonly replayWatcher: ReplayFileWatcher,
    private readonly audioEngine: AudioEngine,
    private readonly hitSoundEngine: HitSoundEngine,
    private readonly onlineBeatmapLookupService: OnlineBeatmapLookupService,
    private readonly performanceTimeline: PerformanceTimelineService,
    private readonly sliderTextures: SliderTextureManager,
    @inject(VIEWER_LIFECYCLE_OBSERVER) @optional() lifecycle?: ViewerLifecycleObserver,
  ) {
    this.lifecycle = lifecycle === undefined ? NOOP_VIEWER_LIFECYCLE : lifecycle;
    this.scenario$ = new BehaviorSubject<Scenario>({ status: "INIT" });
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-created", this);
  }

  public initialize() {
    if (this.initialized) return;
    this.initialized = true;
    this.replayWatcher.newReplays$.subscribe((replayId) => {
      void this.loadReplay(replayId, { automatic: true });
    });
  }

  getBeatmapMetadata(): Readonly<BlueprintMetadata> | undefined {
    return this.currentBlueprint?.blueprintInfo.metadata;
  }
  getFullMapComboIdentity(): Readonly<LibraryComboIdentity> | undefined {
    return this.fullMapComboIdentity;
  }

  /** Finish cancelling an export before releasing the replay/audio it owns. */
  setBeforeReplayChange(callback: () => Promise<void>) {
    this.beforeReplayChange = callback;
  }

  setLibraryReplaySource(source: LibraryReplaySource): void { this.librarySource = source; }
  setCurrentReplayPublisher(publisher: Pick<LibraryCurrentReplayPublisher, "attach" | "clear" | "discard">): void { this.currentReplayPublisher = publisher; }

  async clearReplay() {
    const candidates = this.cancelLibraryCandidate();
    const sequence = ++this.loadSequence;
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-clear-attempt", this, { sequence });
    this.currentReplayPublisher?.clear();
    if (this.beforeReplayChange) await this.beforeReplayChange();
    if (sequence !== this.loadSequence) return;
    await this.resetPlayback();
    await candidates;
    if (sequence !== this.loadSequence) return;
    this.scenario$.next({ status: "INIT" });
    this.loadState$.next(IDLE_LOAD_STATE);
  }

  /** Merge into the state of the load that still owns the sequence; a superseded load publishes nothing. */
  private updateLoadState(loadSequence: number, patch: Partial<ReplayLoadState>) {
    if (loadSequence !== this.loadSequence) return;
    const next: ReplayLoadState = { ...this.loadState$.getValue(), ...patch };
    // An unknown field is absent, not undefined.
    for (const key of Object.keys(next) as (keyof ReplayLoadState)[]) if (next[key] === undefined) delete next[key];
    this.loadState$.next(next);
  }

  private async resetPlayback() {
    const resetSequence = this.loadSequence;
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-reset-attempt", this, { sequence: resetSequence });
    this.currentReplayPublisher?.clear();
    this.audioService.cancelPendingLoads();
    this.performanceTimeline.clear();
    this.cancelComparisonLoad();
    this.gameClock.clear();
    this.replayManager.setMainReplay(null);
    this.modSettingsService.setHidden(false);
    this.modSettingsService.setFlashlight(false);
    this.replayManager.setComparisonCursorSource(null);
    this.audioEngine.destroy();
    this.hitSoundEngine.clear();
    this.renderer.getRenderer()?.clear();
    this.sliderTextures.clear();
    this.beatmapManager.setBeatmap(Beatmap.EMPTY_BEATMAP);
    this.gameSimulator.clear();
    this.currentBlueprint = undefined;
    this.currentMapText = undefined;
    this.currentBeatmapMd5 = undefined;
    this.fullMapComboIdentity = undefined;
    this.gameLoop.stopTicker();
    // Export cancellation has completed before this method. Detach consumers before
    // revoking source URLs; route hiding deliberately does not call this method.
    if (this.ownedBackground) {
      this.beatmapBackgroundSettingsStore.texture$.next(Texture.EMPTY);
      this.ownedBackground.destroy(true); this.ownedBackground = undefined;
    }
    const owner = this.libraryOwner; this.libraryOwner = undefined;
    if (owner) {
      owner.controller.abort();
      const retiring = owner.opening.then(resources => resources?.close(), error => {
        if (error instanceof LibraryResourceCleanupError) throw error;
        // The resource client releases even a failed/stalled open. Keep that failure
        // observable while allowing replacement after the cancelled acquisition settles.
        console.warn("Library acquisition ended during retirement", error);
      });
      this.resourceRetirement = Promise.all([this.resourceRetirement, retiring]).then(() => undefined).catch(error => {
        this.libraryCleanupFailure = error instanceof Error ? error : new Error("Library resource cleanup failed");
        console.error("Library resource cleanup failed; restart Hindsight before opening another library replay", error);
      });
    }
    await this.resourceRetirement;
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-reset-completed", this, { sequence: resetSequence });
  }

  private retireLibraryCandidate(owner: LibraryCandidate): Promise<void> {
    if (owner.installed) return Promise.resolve();
    if (!owner.retirement) {
      owner.controller.abort();
      owner.retirement = owner.opening.then(async resources => {
        const receipt = "currentReplay" in resources.handle ? resources.handle.currentReplay : undefined;
        if (isLibraryCurrentReplayReceipt(receipt)) this.currentReplayPublisher?.discard(receipt);
        await resources.close();
      }, error => { if (error instanceof LibraryResourceCleanupError) throw error; }).catch(error => {
        this.libraryCleanupFailure = error instanceof Error ? error : new Error("Library resource cleanup failed");
      });
    }
    return owner.retirement;
  }

  private cancelLibraryCandidate(): Promise<void> {
    this.candidateSequence += 1;
    const owner = this.libraryCandidate; this.libraryCandidate = undefined;
    if (owner) this.candidateRetirement = Promise.all([this.candidateRetirement, this.retireLibraryCandidate(owner)]).then(() => undefined);
    return this.candidateRetirement;
  }

  // Keep only the newest arrival. A manual choice always supersedes a queued watcher event.
  resumeArrival() {
    if (!this.pendingArrival || this.gameClock.controlsLocked) return;
    const id = this.pendingArrival;
    this.pendingArrival = undefined;
    void this.loadReplay(id, { automatic: true });
  }

  private deferIfLocked(id: string, automatic: boolean): boolean {
    if (!this.gameClock.controlsLocked) return false;
    if (automatic) this.pendingArrival = id;
    this.notice$.next(automatic ? "New replay detected. It will open after export." : "Finish or cancel the export before opening a replay.");
    return true;
  }

  async loadReplay(replayId: string, options?: { automatic?: boolean }) {
    const automatic = !!options?.automatic;
    if (this.deferIfLocked(replayId, automatic)) return false;
    this.pendingArrival = undefined;
    if (this.loadState$.value.phase === "ready" && !this.osuFolderService.lazerOnly) return this.replaceFile(replayId, automatic);
    const candidates = this.cancelLibraryCandidate();
    const result = await this.loadReplayEntry(replayId, false);
    await candidates;
    return result;
  }

  /** Folder arrivals may be incomplete or have no installed map; keep the active viewer until verified. */
  private async replaceFile(replayId: string, automatic: boolean): Promise<boolean> {
    const retiring = this.cancelLibraryCandidate();
    const candidate = this.candidateSequence, active = this.loadSequence;
    const current = () => candidate === this.candidateSequence && active === this.loadSequence;
    const attempt = ++this.loadAttemptSequence;
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-load-attempt", this, { sequence: attempt, source: "file" });
    let committed = false;
    let cancellingExport = false;
    try {
      await retiring;
      if (!current()) return false;
      await this.osuFolderService.whenReady();
      if (!current()) return false;
      const replay = await this.replayService.retrieveReplay(replayId);
      if (!current()) return false;
      if (replay.gameMode !== undefined && replay.gameMode !== 0) throw new Error("Unsupported automatic replay mode");
      const map = await this.readExactFileMap(replay.beatmapMd5.trim().toLowerCase(), current);
      if (!current()) return false;
      if (!map) throw new Error("The automatic replay's exact beatmap is unavailable");
      const blueprint = parseBlueprint(map.rawBlueprint);
      if (this.deferIfLocked(replayId, automatic)) return false;
      cancellingExport = true;
      if (this.beforeReplayChange) await this.beforeReplayChange();
      cancellingExport = false;
      if (!current() || this.deferIfLocked(replayId, automatic)) return false;
      committed = true;
      return await this.loadReplayEntry(replayId, false, undefined, { attempt, replay, blueprint, ...map });
    } catch (error) {
      if (!committed && current()) {
        this.notice$.next(cancellingExport && error instanceof Error ? error.message : automatic ? "New replay couldn’t be opened. The current play is still loaded." :
          "Couldn’t open that replay. Check the recording and install the exact beatmap, then try again.");
        console.warn("Replay preparation failed", error);
        if (this.lifecycle.enabled) this.lifecycle.record("scenario-load-rejected", this, { sequence: attempt, current: true });
      }
      return false;
    } finally {
      if (!committed && this.lifecycle.enabled) this.lifecycle.record("scenario-load-settled", this, { sequence: attempt, current: current() });
    }
  }

  private async readExactFileMap(checksum: string, current: () => boolean) {
    let info = await this.blueprintLocatorService.getBlueprintByMD5(checksum);
    if (!current()) return undefined;
    for (let attempt = 0; attempt < 2 && info; attempt += 1) {
      const absoluteFolderPath = join(this.osuFolderService.songsFolder$.getValue(), info.folderName);
      try {
        const bytes = await readFile(join(absoluteFolderPath, info.osuFileName));
        if (!current()) return undefined;
        // osu!.db is only a locator; consume the verified bytes even if the file changes afterwards.
        if (createHash("md5").update(bytes).digest("hex") === checksum)
          return { absoluteFolderPath, rawBlueprint: bytes.toString("utf8"), beatmapContentSha256: createHash("sha256").update(bytes).digest("hex") };
      } catch (error) {
        if (!current()) return undefined;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (attempt === 0) {
        info = await this.blueprintLocatorService.getBlueprintByMD5(checksum, true);
        if (!current()) return undefined;
      }
    }
    return undefined;
  }

  /** Verify a candidate before retiring the installed viewer. Failed preflight leaves its generation valid. */
  async loadLibraryReplay(replayId: string): Promise<boolean> {
    if (this.deferIfLocked(replayId, false)) return false;
    this.pendingArrival = undefined;
    const retiring = this.cancelLibraryCandidate();
    const sequence = this.candidateSequence;
    const release = this.librarySource?.acquireForeground();
    const attempt = ++this.loadAttemptSequence;
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-load-attempt", this, { sequence: attempt, source: "library" });
    let owner: LibraryCandidate | undefined;
    let committed = false;
    let opened = false;
    let installedSequence: number | undefined;
    try {
      await retiring;
      if (sequence !== this.candidateSequence) return false;
      if (this.libraryCleanupFailure) throw this.libraryCleanupFailure;
      if (!this.librarySource) throw new Error("Library replay source is not ready");
      const controller = new AbortController();
      owner = { controller, opening: this.librarySource.open(replayId, controller.signal) };
      this.libraryCandidate = owner;
      const resources = await owner.opening;
      if (sequence !== this.candidateSequence) return false;
      const replay = await resources.replay();
      if (sequence !== this.candidateSequence) return false;
      if (replay.gameMode !== undefined && replay.gameMode !== 0) throw Error(`Unsupported replay mode ${replay.gameMode}; only osu!standard replays can be analysed`);
      const rawBlueprint = await resources.map();
      if (sequence !== this.candidateSequence) return false;
      const blueprint = parseBlueprint(rawBlueprint);
      if (this.deferIfLocked(replayId, false)) return false;
      if (this.beforeReplayChange) await this.beforeReplayChange();
      if (sequence !== this.candidateSequence) return false;
      committed = true;
      installedSequence = this.loadSequence + 1;
      opened = (await this.loadReplayEntry(replayId, true, { attempt, owner, resources, replay, rawBlueprint, blueprint })) === true;
    } catch (error) {
      if (!committed && this.lifecycle.enabled) this.lifecycle.record("scenario-load-rejected", this, { sequence: attempt, current: sequence === this.candidateSequence });
      if (sequence !== this.candidateSequence) return false;
      throw error;
    } finally {
      if (owner) {
        const retiring = this.retireLibraryCandidate(owner);
        this.candidateRetirement = Promise.all([this.candidateRetirement, retiring]).then(() => undefined);
        if (this.libraryCandidate === owner) this.libraryCandidate = undefined;
        await retiring;
      }
      release?.();
      if (!committed && this.lifecycle.enabled) this.lifecycle.record("scenario-load-settled", this, { sequence: attempt, current: sequence === this.candidateSequence });
    }
    return opened && installedSequence === this.loadSequence && sequence === this.candidateSequence;
  }

  private async loadReplayEntry(replayId: string, fromLibrary: boolean, prepared?: PreparedLibraryReplay, preparedFile?: PreparedFileReplay) {
    const loadSequence = ++this.loadSequence;
    const attempt = prepared?.attempt ?? preparedFile?.attempt ?? ++this.loadAttemptSequence;
    if (!prepared && !preparedFile && this.lifecycle.enabled) this.lifecycle.record("scenario-load-attempt", this, { sequence: attempt, source: "file" });
    this.currentReplayPublisher?.clear();
    const loadStartedAt = performance.now();
    let mayReplace = false;
    let issuedReceipt: LibraryCurrentReplayReceipt | undefined;
    let captureAttached = false;
    try {
      if (!prepared && !preparedFile && this.beforeReplayChange) await this.beforeReplayChange();
      mayReplace = true;
      if (loadSequence !== this.loadSequence) return false;
      console.log(`ScenarioManager loading replay with id = ${replayId}`);
      await this.resetPlayback();
      if (loadSequence !== this.loadSequence) return false;
      if (prepared?.owner.controller.signal.aborted) return false;
      this.scenario$.next({ status: "LOADING" });
      this.loadState$.next({ phase: "loading", step: "read-replay", ...(fromLibrary ? {} : { fileName: basename(replayId) }) });
      let resources: LibraryReplayResources | LazerMapResources | undefined;
      if (fromLibrary) {
        if (this.libraryCleanupFailure) throw this.libraryCleanupFailure;
        if (!prepared) throw new Error("Library replay was not prepared");
        prepared.owner.installed = true;
        this.libraryOwner = prepared.owner;
        if (this.libraryCandidate === prepared.owner) this.libraryCandidate = undefined;
        resources = prepared.resources;
        const offered = "currentReplay" in resources.handle ? resources.handle.currentReplay : undefined;
        if (isLibraryCurrentReplayReceipt(offered)) issuedReceipt = offered;
      } else if (!preparedFile) await this.osuFolderService.whenReady();
      if (loadSequence !== this.loadSequence) return false;
      const replay = prepared?.replay ?? preparedFile?.replay ?? await this.replayService.retrieveReplay(replayId);
      if (loadSequence !== this.loadSequence) return false;
      if (replay.gameMode !== undefined && replay.gameMode !== 0) {
        throw Error(`Unsupported replay mode ${replay.gameMode}; only osu!standard replays can be analysed`);
      }
      this.updateLoadState(loadSequence, {
        step: "find-beatmap",
        player: cleanText(replay.player),
        mods: formatReplayMods(replay.mods, replay.lazerMods),
        ruleset: isLazerReplay(replay) ? "Lazer" : "Stable",
      });

      const checksum = replay.beatmapMd5.trim().toLowerCase();
      let absoluteFolderPath = "";
      let rawBlueprint: string | undefined;
      let beatmapContentSha256: string | undefined;
      if (resources) {
        rawBlueprint = prepared?.rawBlueprint;
        beatmapContentSha256 = resources.handle.mapSha256;
      } else if (this.osuFolderService.lazerOnly) {
        if (this.libraryCleanupFailure) throw this.libraryCleanupFailure;
        if (!this.librarySource?.openLazerMap) throw new Error("The osu!lazer map source is unavailable.");
        if (!/^[a-f0-9]{32}$/.test(checksum)) throw new Error("The replay has an invalid beatmap checksum.");
        // Own the pending lookup before yielding. A new file or Clear can cancel it along with the media.
        const controller = new AbortController();
        const opening = this.librarySource.openLazerMap(checksum, controller.signal);
        this.libraryOwner = { controller, opening };
        try {
          resources = await opening;
        } catch (error) {
          if (loadSequence !== this.loadSequence) return false;
          if (error instanceof LibraryResourceCleanupError) throw error;
          const message = error instanceof Error ? error.message : "";
          if (/source-busy|source is busy/.test(message)) throw new Error("Close osu!lazer and try opening the replay again.");
          if (message.includes("map-ambiguous")) throw new Error("Multiple osu!lazer beatmaps match this replay. Check your installed copies.");
          throw new Error("Couldn’t verify the beatmap in osu!lazer. Check the data folder in Library → Sources and try again.");
        }
        if (loadSequence !== this.loadSequence) return false;
        if (resources) {
          rawBlueprint = await resources.map();
          beatmapContentSha256 = resources.handle.mapSha256;
        } else this.libraryOwner = undefined;
      } else {
        const map = preparedFile ?? await this.readExactFileMap(checksum, () => loadSequence === this.loadSequence);
        if (loadSequence !== this.loadSequence) return false;
        if (map) ({ absoluteFolderPath, rawBlueprint, beatmapContentSha256 } = map);
      }
      if (rawBlueprint === undefined) {
        await this.showMissingBeatmap(replay.beatmapMd5, loadSequence, replayId);
        return false;
      }
      if (loadSequence !== this.loadSequence) return false;
      const blueprint = prepared?.blueprint ?? preparedFile?.blueprint ?? parseBlueprint(rawBlueprint);
      if (resources) {
        for (const name of resources.handle.storyboards) {
          const bytes = await resources.optionalAsset(name, LIBRARY_STORYBOARD_MAX_BYTES);
          if (loadSequence !== this.loadSequence) return false;
          if (bytes) {
            const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
            for (const sample of parseStoryboardSampleEvents(text)) blueprint.blueprintInfo.storyboardSamples.push(sample);
          }
        }
      } else blueprint.blueprintInfo.storyboardSamples.push(...(await externalStoryboardSamples(absoluteFolderPath)));
      if (loadSequence !== this.loadSequence) return false;
      const { metadata } = blueprint.blueprintInfo;
      const backgroundHref = resources ? (metadata.backgroundFile ? await resources.backgroundUrl(metadata.backgroundFile) : undefined)
        : pathToFileURL(join(absoluteFolderPath, metadata.backgroundFile)).href;
      if (loadSequence !== this.loadSequence) return false;
      // A map without a background file would otherwise publish its folder as an image URL.
      const backgroundUrl = metadata.backgroundFile ? backgroundHref : undefined;
      const map: LoadedMap = {
        artist: cleanText(metadata.artist),
        title: cleanText(metadata.title) ?? "Unknown beatmap",
        difficulty: cleanText(metadata.difficultyName),
        mapper: cleanText(metadata.creator),
      };
      this.updateLoadState(loadSequence, { step: "simulate", map, backgroundUrl });

      const background = backgroundHref ? await this.textureManager.loadTexture(backgroundHref) : Texture.EMPTY;
      if (loadSequence !== this.loadSequence) {
        if (background !== Texture.EMPTY) background.destroy(true);
        return false;
      }
      if (background !== Texture.EMPTY) this.ownedBackground = background;
      this.beatmapBackgroundSettingsStore.texture$.next(background);

      const replayEnd = replay.frames.reduce((latest, frame) => Math.max(latest, frame.time), 0);
      let withoutMusic = false;
      const audio = await (resources ? this.audioService.loadAudioResource(metadata.audioFile, () => resources.asset(metadata.audioFile))
        : this.audioService.loadAudio(pathToFileURL(join(absoluteFolderPath, metadata.audioFile)).href)).catch(error => {
        if (loadSequence !== this.loadSequence || !(error instanceof SongUnavailableError || error instanceof LibraryAssetUnavailableError)) throw error;
        console.warn("The song can't be played; opening the replay without music", error);
        withoutMusic = true;
        return this.audioService.loadSilence(replayEnd);
      });
      if (loadSequence !== this.loadSequence) {
        disposeLoadedAudio(audio);
        return false;
      }
      this.audioEngine.setSong(audio);

      // If building becomes too slow, this can move to a WebWorker. Keep the
      // existing builder so stacking/mod transforms remain shared with Rewind.
      const beatmap = buildBeatmap(blueprint, {
        addStacking: true,
        mods: replay.mods,
        lazerMods: replay.lazerMods,
      });
      const lateWindow =
        Math.max(
          hitWindowsForOD(beatmap.difficulty.overallDifficulty, false)[2],
          hitWindowsForOD(beatmap.difficulty.overallDifficulty, true)[2],
        ) + 1;
      const objectEnd = beatmap.hitObjects.reduce(
        (latest, object) => Math.max(latest, (isHitCircle(object) ? object.hitTime : object.endTime) + lateWindow),
        0,
      );
      this.gameClock.setAnalysisEnd(Math.max(objectEnd, replayEnd));
      const duration = Math.max(audio.duration * 1000, objectEnd, replayEnd);
      this.gameClock.setDuration(duration);
      this.gameSimulator.calculateDifficulties(rawBlueprint, duration, modsToBitmask(replay.mods), beatmap);
      audio.preservesPitch =
        replay.lazerMods !== undefined
          ? !(beatmap.lazerModSettings.adjustPitch ?? false)
          : !replay.mods.includes("NIGHT_CORE");

      console.log(`Beatmap built with ${beatmap.hitObjects.length} hitobjects`);
      console.log(`Replay loaded with ${replay.frames.length} frames`);
      const modHidden = replay.mods.includes("HIDDEN");
      const baseRate = beatmap.gameClockRate;

      this.modSettingsService.setHidden(modHidden);
      this.modSettingsService.setFlashlight(replay.mods.includes("FLASH_LIGHT"));

      this.gameClock.setBaseRate(baseRate);
      this.gameClock.setSpeed(1.0);
      this.gameClock.seekTo(0);
      this.beatmapManager.setBeatmap(beatmap);
      this.replayManager.setMainReplay(replay, firstObjectTime(beatmap));
      this.currentBlueprint = blueprint;
      this.currentMapText = rawBlueprint;
      this.currentBeatmapMd5 = replay.beatmapMd5;

      // F2/drop/file loads remain unbound unless main supplied verified indexed identity.
      // Recording provenance is independent of comparison focus and playback speed.
      const indexed = prepared?.resources.handle;
      const receipt = indexed && issuedReceipt && issuedReceipt.replayId === indexed.replayId &&
        issuedReceipt.replaySha256 === indexed.replaySha256 && issuedReceipt.replaySha256 === replay.replayContentSha256 &&
        issuedReceipt.mapSha256 === beatmapContentSha256 && issuedReceipt.mapMd5 === checksum ? issuedReceipt : undefined;
      const libraryReuseBinding = receipt ? currentReplayBinding(receipt,
        isLazerReplay(replay) ? beatmap.lazerModSettings.classic ? "lazer-classic" : "lazer" : "stable",
        beatmap.gameClockRate, beatmap.hitObjects.length) : undefined;
      this.gameSimulator.simulateReplay(beatmap, replay, {
        beatmapContentSha256,
        beatmapMd5: checksum,
        preparationIdentity: "BeatmapBuilder:addStacking=true",
        ...(libraryReuseBinding ? { libraryReuseBinding } : {}),
      });
      if (loadSequence !== this.loadSequence) return false;
      const capture = libraryReuseBinding ? this.gameSimulator.getLibraryReplayContext() : undefined;
      // Counters publish independently; media and hitsounds must be ready for playback.
      // The performance service discards results when this replay is replaced or cleared.
      const performanceLoad = capture ? this.performanceTimeline.load(rawBlueprint, this.gameSimulator.getPerformanceInputs(), capture)
        : this.performanceTimeline.load(rawBlueprint, this.gameSimulator.getPerformanceInputs());
      void performanceLoad.catch((error) => {
        if (loadSequence === this.loadSequence) console.warn("Replay performance preparation failed", error);
      });
      if (resources) await this.hitSoundEngine.configureResources(beatmap, name => resources.optionalAsset(name));
      else await this.hitSoundEngine.configure(beatmap, absoluteFolderPath);
      if (loadSequence !== this.loadSequence) return false;
      await this.sceneManager.changeToScene(AnalysisSceneKeys.ANALYSIS);
      if (loadSequence !== this.loadSequence) return false;

      this.gameLoop.startTicker();
      const replaySha256 = replay.replayContentSha256;
      if (replaySha256 && /^[a-f0-9]{64}$/.test(replaySha256) && beatmapContentSha256 && /^[a-f0-9]{64}$/.test(beatmapContentSha256) &&
        /^[a-f0-9]{32}$/.test(checksum) && (!indexed || (indexed.replaySha256 === replaySha256 && indexed.beatmapMd5 === checksum))) {
        this.fullMapComboIdentity = Object.freeze({ replaySha256, mapSha256: beatmapContentSha256, mapMd5: checksum,
          ruleset: isLazerReplay(replay) ? beatmap.lazerModSettings.classic ? "lazer-classic" : "lazer" : "stable",
          ...(indexed ? { replayId: indexed.replayId } : {}) });
      }
      this.scenario$.next({ status: "DONE" });
      if (!fromLibrary) this.externalReplayCommitted$.next();
      this.loadState$.next({ phase: "ready" });
      if (withoutMusic) this.notice$.next("This map’s song is missing or can’t be played. The replay plays without music.");
      if (this.lifecycle.enabled) this.lifecycle.record("scenario-ready", this, { sequence: attempt });
      console.info(
        `[replay-load] INTERACTIVE replay=${replayId} elapsedMs=${Math.max(
          0,
          performance.now() - loadStartedAt,
        ).toFixed(2)}`,
      );
      if (receipt && capture && this.currentReplayPublisher) {
        try { this.currentReplayPublisher.attach(receipt, capture); captureAttached = true; }
        catch (error) { console.warn("Current replay library reuse unavailable", error); }
      }
      return true;
    } catch (error) {
      if (this.lifecycle.enabled) this.lifecycle.record("scenario-load-rejected", this, { sequence: attempt, current: loadSequence === this.loadSequence });
      if (!mayReplace) throw error;
      if (loadSequence !== this.loadSequence) return false;
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`Could not load replay '${replayId}': ${errorMessage}`, error);
      try { await this.resetPlayback(); }
      catch (cleanup) { console.error("Replay resource cleanup failed", cleanup); }
      if (loadSequence !== this.loadSequence) return false;
      this.scenario$.next({ status: "ERROR", errorMessage });
      this.updateLoadState(loadSequence, {
        phase: "failed",
        step: undefined,
        failure: { kind: "other", message: errorMessage },
      });
      return false;
    } finally {
      if (issuedReceipt && !captureAttached) this.currentReplayPublisher?.discard(issuedReceipt);
      if (this.lifecycle.enabled) this.lifecycle.record("scenario-load-settled", this, { sequence: attempt, current: loadSequence === this.loadSequence });
    }
  }

  private async showMissingBeatmap(md5: string, loadSequence: number, replayId: string) {
    const result = await this.onlineBeatmapLookupService.lookupResult(md5);
    if (loadSequence !== this.loadSequence) return;
    const beatmap = result.status === "FOUND" ? result.beatmap : undefined;
    const beatmapUrl = beatmap
      ? `https://osu.ppy.sh/beatmapsets/${beatmap.beatmapsetId}#osu/${beatmap.beatmapId}`
      : undefined;
    this.scenario$.next(
      beatmapUrl
        ? {
            status: "ERROR",
            errorMessage:
              "This beatmap isn't installed. Download and install it from osu!, then open the replay again.",
            beatmapUrl,
          }
        : { status: "ERROR", errorMessage: "Beatmap not found online" },
    );
    this.updateLoadState(loadSequence, {
      phase: "failed",
      step: undefined,
      retry: async () => { if (loadSequence === this.loadSequence) await this.loadReplay(replayId); },
      failure: beatmapUrl
        ? { kind: "beatmap-not-found", lookup: "found", beatmapUrl }
        : { kind: "beatmap-not-found", lookup: result.status === "NOT_FOUND" ? "not-found" : "unavailable" },
    });
  }

  // This is just the NM view of a beatmap
  async loadBeatmap(blueprintId: string) {
    const sequence = ++this.loadSequence;
    await this.cancelLibraryCandidate();
    if (sequence !== this.loadSequence) return;
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-beatmap-attempt", this);
    this.currentReplayPublisher?.clear();
    if (this.beforeReplayChange) await this.beforeReplayChange();
    if (sequence !== this.loadSequence) return;
    this.fullMapComboIdentity = undefined;
    this.gameSimulator.clearMissExplanations();
    // Set speed to 1.0
    this.gameClock.setBaseRate(1.0);
    this.gameClock.setSpeed(1.0);
    this.gameClock.seekTo(0);
    this.modSettingsService.setHidden(false);
    this.modSettingsService.setFlashlight(false);
    this.replayManager.setMainReplay(null);
    this.clearReplayComparison();
  }

  /** A comparison owns its own short-lived file handle. Never retire the playing source. */
  private async readComparison(id: string, fromLibrary: boolean, signal: AbortSignal) {
    if (!fromLibrary) return this.replayService.retrieveReplay(id);
    if (!this.librarySource) throw new Error("The Library is not ready.");
    if (this.libraryCleanupFailure) throw this.libraryCleanupFailure;
    const release = this.librarySource.acquireForeground();
    try {
      const resources = await this.librarySource.open(id, signal);
      try {
        // Only A publishes current-replay analysis. B never needs a publication slot.
        const receipt = resources.handle.currentReplay;
        if (isLibraryCurrentReplayReceipt(receipt)) this.currentReplayPublisher?.discard(receipt);
        if (signal.aborted) throw new Error("Comparison cancelled");
        if (this.fullMapComboIdentity && this.fullMapComboIdentity.mapSha256 !== resources.handle.mapSha256) {
          throw new Error("The recordings use different revisions of this beatmap.");
        }
        return await resources.replay();
      } finally {
        await resources.close().catch(error => {
          this.libraryCleanupFailure = new Error("Could not release the comparison replay. Restart Hindsight.");
          throw error;
        });
      }
    } catch (error) {
      if (error instanceof LibraryResourceCleanupError)
        this.libraryCleanupFailure = new Error("Could not release the comparison replay. Restart Hindsight.");
      throw error;
    } finally {
      release();
    }
  }

  async loadComparisonReplay(replayId: string, fromLibrary = false) {
    if (this.deferIfLocked(replayId, false)) return;
    const sequence = this.cancelComparisonLoad();
    const controller = this.comparisonController = new AbortController();
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-comparison-attempt", this, { sequence, action: "load" });
    const previous = this.gameSimulator.replayComparison$?.value.status === "READY";
    try {
      if (this.beforeReplayChange) await this.beforeReplayChange();
      if (sequence !== this.comparisonLoadSequence) return;
      this.gameSimulator.setReplayComparisonLoading("replay");
      const primaryReplay = this.replayManager.getMainReplay();
      if (!primaryReplay || !this.currentBlueprint || !this.currentBeatmapMd5) {
        throw Error("Load a primary replay before adding a comparison replay");
      }

      const replay = await this.readComparison(replayId, fromLibrary, controller.signal);
      if (sequence !== this.comparisonLoadSequence) return;
      // A capture can acquire the transport while the disk read is pending.
      if (this.deferIfLocked(replayId, false)) { this.cancelComparisonLoad(); return; }
      if (this.beforeReplayChange) await this.beforeReplayChange();
      if (sequence !== this.comparisonLoadSequence) return;
      if (replay.gameMode !== 0) {
        throw Error("The comparison replay must be an osu!standard replay");
      }
      if (replay.beatmapMd5.toLowerCase() !== this.currentBeatmapMd5.toLowerCase()) {
        throw Error("The comparison replay belongs to a different beatmap");
      }

      const beatmap = buildBeatmap(this.currentBlueprint, {
        addStacking: true,
        mods: replay.mods,
        lazerMods: replay.lazerMods,
      });
      if (!replay.frames?.length) throw new Error("This replay contains no recorded frames.");
      if (this.deferIfLocked(replayId, false)) { this.cancelComparisonLoad(); return; }
      const state = this.gameSimulator.compareReplay(beatmap, replay, this.gameSimulator.getRulesetFocus());
      if (sequence !== this.comparisonLoadSequence) return;

      if (state.status === "READY") {
        this.replayManager.setComparisonCursorSource({
          id: state.secondary.id,
          label: state.secondary.label,
          kind: state.secondary.kind,
          frames: state.secondary.cursorFrames,
          excludedRanges: state.secondary.cursorExcludedRanges ?? [],
          coordinateComparable: state.result.compatibility.sameCoordinateTransform,
        }, findCursorIntroSkip(replay, firstObjectTime(beatmap)));
        this.gameSimulator.comparisonLayout$?.next({ mode: "split", swapped: false });
      } else if (previous && state.status === "ERROR" && !fromLibrary) this.notice$.next(state.message);
      return state;
    } catch (error) {
      if (sequence !== this.comparisonLoadSequence) return;
      const message = error instanceof Error ? error.message : "Could not load the comparison replay";
      if (previous && !fromLibrary) this.notice$.next(message);
      return this.gameSimulator.setReplayComparisonError("replay", message);
    } finally {
      if (this.comparisonController === controller) this.comparisonController = undefined;
    }
  }

  compareWithAutoplayReference() {
    this.cancelComparisonLoad();
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-comparison-attempt", this, { sequence: this.comparisonLoadSequence, action: "autoplay" });
    if (this.gameClock.controlsLocked) return;
    const previous = this.gameSimulator.replayComparison$?.value.status === "READY";
    this.gameSimulator.setReplayComparisonLoading("autoplay-reference");
    const state = this.gameSimulator.compareAutoplayReference();
    if (state.status === "READY") {
      this.replayManager.setComparisonCursorSource({
        id: state.secondary.id,
        label: state.secondary.label,
        kind: state.secondary.kind,
        frames: state.secondary.cursorFrames,
        excludedRanges: state.secondary.cursorExcludedRanges ?? [],
        coordinateComparable: state.result.compatibility.sameCoordinateTransform,
      });
      this.gameSimulator.comparisonLayout$?.next({ mode: "split", swapped: false });
    } else if (previous && state.status === "ERROR") this.notice$.next(state.message);
    return state;
  }

  clearReplayComparison() {
    this.cancelComparisonLoad();
    if (this.lifecycle.enabled) this.lifecycle.record("scenario-comparison-attempt", this, { sequence: this.comparisonLoadSequence, action: "clear" });
    this.replayManager.setComparisonCursorSource(null);
    this.gameSimulator.clearReplayComparison();
  }
}
