import { Beatmap, HitSampleInfo, isSlider, isSpinner, ReplayAnalysisEvent } from "@osujs/core";
import { inject, injectable, postConstruct } from "inversify";
import { access, readFile } from "fs/promises";
import { constants } from "fs";
import { extname, isAbsolute, resolve } from "path";
import { GameSimulator } from "../game/GameSimulator";
import { GameplayClock } from "../game/GameplayClock";
import { AudioEngine } from "./AudioEngine";
import { SkinLoader } from "../local/SkinLoader";
import { SkinHolder, SkinSettingsStore } from "../skin";
import { stringToSkinId } from "../../../model/SkinId";
import { STAGE_TYPES } from "../../types";
import { buildHitSoundCues, buildStoryboardPlaybackStateResolver } from "./hit-sound-cues";
import { HitSoundOutput, HitSoundSource, HitSoundTimeline, PreparedHitSoundCue, PreparedSample } from "./hit-sound-timeline";
import { AudioContextLike } from "./AudioContextLike";

/** osu! never plays a hit sound more quietly than this, even on a muted timing point. */
const MINIMUM_SAMPLE_VOLUME_PERCENT = 5;

function descriptorKey(sample: HitSampleInfo): string {
  return [
    sample.customFilename ?? "",
    sample.bank ?? "",
    sample.name,
    sample.suffix ?? "",
    sample.customSampleBank,
    sample.volume,
    sample.isLayered,
  ].join("|");
}

function fileUrlSafePath(baseFolder: string, relativeFilename: string): string | null {
  if (!relativeFilename || isAbsolute(relativeFilename)) return null;
  const base = resolve(baseFolder);
  const candidate = resolve(base, relativeFilename);
  const prefix = `${base.toLocaleLowerCase()}\\`;
  return candidate.toLocaleLowerCase().startsWith(prefix) ? candidate : null;
}

async function firstReadable(paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    try {
      await access(path, constants.R_OK);
      return path;
    } catch {
      // Continue through beatmap, selected-skin, and bundled fallback candidates.
    }
  }
  return null;
}

export function usesBeatmapSampleOverride(sample: HitSampleInfo): boolean {
  return sample.customSampleBank > 0 || Boolean(sample.suffix);
}

@injectable()
export class HitSoundEngine {
  private beatmap: Beatmap = Beatmap.EMPTY_BEATMAP;
  private beatmapFolder = "";
  private readBeatmapSample?: (name: string) => Promise<Uint8Array | undefined>;
  private resourceEpoch = 0;
  private skinRevision = 0;
  private preparedSkinRevision = 0;
  private preparation?: Promise<void>;
  private cues: PreparedHitSoundCue[] = [];
  private generation = 0;
  private sliderLoops = new Map<string, PreparedSample[]>();
  private spinnerLoops = new Map<string, PreparedSample>();
  private spinnerBonusSamples = new Map<string, PreparedSample>();
  private sampleCache = new Map<string, Promise<PreparedSample | null>>();
  private customCache = new Map<string, Promise<PreparedSample | null>>();
  private readonly timeline: HitSoundTimeline;

  constructor(
    private readonly gameSimulator: GameSimulator,
    private readonly gameClock: GameplayClock,
    private readonly audioEngine: AudioEngine,
    private readonly skinLoader: SkinLoader,
    private readonly skinSettingsStore: SkinSettingsStore,
    @inject(STAGE_TYPES.AUDIO_CONTEXT) private readonly audioContext: AudioContextLike,
    private readonly skinHolder: SkinHolder = new SkinHolder(),
  ) {
    this.timeline = new HitSoundTimeline(() => this.sounds(this.gameClock.playbackRate), audioEngine);
  }

  @postConstruct()
  initialize(): void {
    this.gameClock.seeked$.subscribe((time) => this.resetTimeline(time, true));
    const refresh = () => {
      if (this.beatmap === Beatmap.EMPTY_BEATMAP) return;
      this.preparation = this.prepare(this.gameSimulator.replayEvents$.getValue(), true);
      void this.preparation.catch(error => console.warn("Could not refresh hitsounds", error));
    };
    this.gameSimulator.replayEvents$.subscribe(refresh);
    this.skinHolder.changed$.subscribe(() => {
      this.skinRevision++;
      this.sampleCache.clear();
      refresh();
    });
  }

  private async prepareMap(): Promise<void> {
    const epoch = this.resourceEpoch;
    this.sampleCache.clear();
    this.customCache.clear();
    this.preparation = this.prepare(this.gameSimulator.replayEvents$.getValue(), false);
    await this.prepared(epoch);
  }

  /** A skin or ruleset change during loading can replace the awaited work. */
  private async prepared(epoch = this.resourceEpoch): Promise<void> {
    while (epoch === this.resourceEpoch && this.preparation) {
      const pending: Promise<void> = this.preparation;
      await pending;
      if (pending === this.preparation) return;
    }
  }

  async configure(beatmap: Beatmap, beatmapFolder: string): Promise<void> {
    this.resourceEpoch++;
    this.readBeatmapSample = undefined;
    this.beatmap = beatmap;
    this.beatmapFolder = resolve(beatmapFolder);
    await this.prepareMap();
  }

  async configureResources(beatmap: Beatmap, read: (name: string) => Promise<Uint8Array | undefined>): Promise<void> {
    this.resourceEpoch++;
    this.beatmap = beatmap;
    this.beatmapFolder = "";
    this.readBeatmapSample = read;
    await this.prepareMap();
  }

  clear(): void {
    this.resourceEpoch++;
    this.preparation = undefined;
    this.customCache.clear();
    this.readBeatmapSample = undefined;
    this.generation += 1;
    this.beatmap = Beatmap.EMPTY_BEATMAP;
    this.beatmapFolder = "";
    this.cues = [];
    this.sliderLoops.clear();
    this.spinnerLoops.clear();
    this.spinnerBonusSamples.clear();
    this.sampleCache.clear();
    this.timeline.clear();
    this.audioEngine.stopSamples();
  }

  update(time: number): void {
    if (!this.gameClock.isPlaying) {
      this.timeline.rest(this.gameClock.timeElapsedInMs);
      return;
    }
    if (this.audioEngine.isSongPending) return;
    if (!this.timeline.canAdvance(time)) {
      this.resetTimeline(time);
      return;
    }
    this.timeline.advance(time);
  }

  /** The hit sounds of a clip, played into `output` only. Playback in the app neither moves nor changes them. */
  async clipTimeline(output: HitSoundOutput, startMs: number, playbackRate: number): Promise<HitSoundTimeline> {
    // A failed refresh was reported when it happened. The sounds that were playing until then still work.
    await this.prepared().catch(() => undefined);
    const sounds = this.sounds(playbackRate);
    const timeline = new HitSoundTimeline(() => sounds, output);
    timeline.seek(startMs, true);
    return timeline;
  }

  private sounds(playbackRate: number): HitSoundSource {
    return {
      beatmap: this.beatmap,
      cues: this.cues,
      sliderLoops: this.sliderLoops,
      spinnerLoops: this.spinnerLoops,
      spinnerBonusSamples: this.spinnerBonusSamples,
      playbackRate,
      stateAt: (time) => this.gameSimulator.getStateAt(time),
      ruleset: () => this.gameSimulator.getRulesetFocus(),
      spinnerPitchRises: () => this.skinHolder.getSkin().config.general.spinnerFrequencyModulate,
    };
  }

  private resetTimeline(time: number, includeBoundary = false): void {
    this.timeline.seek(time, includeBoundary);
    this.audioEngine.stopSamples();
  }

  private async prepare(events: readonly ReplayAnalysisEvent[], preservePlayback: boolean): Promise<void> {
    const generation = ++this.generation;
    const storyboardState = buildStoryboardPlaybackStateResolver(
      this.beatmap,
      events,
      this.gameSimulator.getPrimaryReplay()?.lifeBar,
    );
    const rawCues = buildHitSoundCues(this.beatmap, events, storyboardState);
    const load = (sample: HitSampleInfo) => {
      const key = descriptorKey(sample);
      // Only explicit filenames are guaranteed to have no skin fallback.
      const cache = sample.customFilename ? this.customCache : this.sampleCache;
      let promise = cache.get(key);
      if (!promise) {
        promise = this.loadSample(sample);
        cache.set(key, promise);
      }
      return promise;
    };
    const prepared = await Promise.all(
      rawCues.map(
        async (cue): Promise<PreparedHitSoundCue> => ({
          ...cue,
          preparedSamples: (
            await Promise.all(cue.samples.map(load))
          ).filter((sample): sample is PreparedSample => sample !== null),
        }),
      ),
    );
    if (generation !== this.generation) return;
    const preparedSliderLoops = await Promise.all(
      this.beatmap.hitObjects
        .filter(isSlider)
        .map(
          async (slider) =>
            [
              slider.id,
              (
                await Promise.all(slider.loopSamples.map(load))
              ).filter((sample): sample is PreparedSample => sample !== null),
            ] as const,
        ),
    );
    if (generation !== this.generation) return;
    const preparedSpinnerSamples = await Promise.all(
      this.beatmap.hitObjects.filter(isSpinner).map(async (spinner) => {
        const reference = spinner.samples[0];
        if (!reference) return [spinner.id, null, null] as const;
        const spinDescriptor = new HitSampleInfo(
          HitSampleInfo.SPINNER_SPIN,
          reference.bank,
          reference.suffix,
          reference.volume,
          null,
          reference.customSampleBank,
        );
        const bonusDescriptor = new HitSampleInfo(
          HitSampleInfo.SPINNER_BONUS,
          reference.bank,
          reference.suffix,
          reference.volume,
          null,
          reference.customSampleBank,
        );
        const [spin, bonus] = await Promise.all([load(spinDescriptor), load(bonusDescriptor)]);
        return [spinner.id, spin, bonus] as const;
      }),
    );
    if (generation !== this.generation) return;
    const time = this.gameClock.isPlaying ? this.audioEngine.cueTime() : this.gameClock.timeElapsedInMs;
    // Finish the old cue list through the current audio position before replacing
    // it, so an asynchronous ruleset refresh neither repeats nor skips that gap.
    if (preservePlayback && this.gameClock.isPlaying) this.update(time);
    if (this.preparedSkinRevision !== this.skinRevision) {
      // Stop using the old loop keys before swapping in the new sample arrays.
      this.timeline.stopLoops();
      this.preparedSkinRevision = this.skinRevision;
    }
    this.cues = prepared;
    this.sliderLoops = new Map(preparedSliderLoops);
    this.spinnerLoops = new Map();
    this.spinnerBonusSamples = new Map();
    for (const [id, spin, bonus] of preparedSpinnerSamples) {
      if (spin) this.spinnerLoops.set(id, spin);
      if (bonus) this.spinnerBonusSamples.set(id, bonus);
    }
    if (preservePlayback) this.timeline.carryOn(time);
    else this.resetTimeline(time);
  }

  private async loadSample(sample: HitSampleInfo): Promise<PreparedSample | null> {
    const epoch = this.resourceEpoch, read = this.readBeatmapSample;
    const revision = this.skinRevision;
    const current = () => epoch === this.resourceEpoch && (!!sample.customFilename || revision === this.skinRevision);
    const percent = sample.name === "storyboard" ? sample.volume : Math.max(sample.volume, MINIMUM_SAMPLE_VOLUME_PERCENT);
    const volume = Math.max(0, Math.min(1, percent / 100));
    // Verification/cancellation failures must propagate. Only an explicitly absent sample
    // permits the existing skin fallback; an explicit custom filename remains map-only.
    if (read) {
      const stems = [`${sample.bank ?? "normal"}-${sample.name}`, sample.name];
      if (!sample.customFilename && stems.some(stem => extname(stem))) return null;
      const names = sample.customFilename ? [sample.customFilename] : usesBeatmapSampleOverride(sample)
        ? stems.flatMap(stem => [".wav", ".ogg", ".mp3"].map(extension => `${stem}${sample.suffix ?? ""}${extension}`)) : [];
      for (const name of names) {
        if (!current()) return null;
        const bytes = await read(name);
        if (!current()) return null;
        if (bytes !== undefined) {
          try {
            const buffer = await this.audioContext.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
            return current() ? { buffer, volume } : null;
          } catch (error) { console.warn(`Could not decode hitsound '${name}'`, error); return null; }
        }
      }
      if (sample.customFilename) return null;
    }
    const path = await this.resolveSamplePath(sample);
    if (!path || !current()) return null;
    try {
      const bytes = await readFile(path);
      if (!current()) return null;
      const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const buffer = await this.audioContext.decodeAudioData(data as ArrayBuffer);
      return current() ? { buffer, volume } : null;
    } catch (error) {
      console.warn(`Could not load hitsound '${path}'`, error);
      return null;
    }
  }

  private async resolveSamplePath(sample: HitSampleInfo): Promise<string | null> {
    if (!this.beatmapFolder && !this.readBeatmapSample) return null;
    if (sample.customFilename) {
      const custom = fileUrlSafePath(this.beatmapFolder, sample.customFilename);
      return custom ? firstReadable([custom]) : null;
    }

    const bank = sample.bank ?? "normal";
    const suffix = sample.suffix ?? "";
    const stems = [`${bank}-${sample.name}`, sample.name];
    const extensions = [".wav", ".ogg", ".mp3"];
    const beatmapCandidates = this.beatmapFolder && usesBeatmapSampleOverride(sample)
      ? stems.flatMap((stem) =>
          extensions.map((extension) => resolve(this.beatmapFolder, `${stem}${suffix}${extension}`)),
        )
      : [];
    const preferredSkin = this.skinLoader.resolveToPath(
      this.skinHolder.skinId ?? stringToSkinId(this.skinSettingsStore.settings.preferredSkinId),
    );
    const defaultSkin = this.skinLoader.resolveToPath({ source: "rewind", name: "OsuDefaultSkin" });
    const skipSkin = sample.isLayered && !this.skinHolder.getSkin().config.general.layeredHitSounds;
    const skinCandidates = skipSkin ? [] : [preferredSkin, defaultSkin].flatMap((folder) =>
      stems.flatMap((stem) => extensions.map((extension) => resolve(folder, `${stem}${extension}`))),
    );

    // Explicitly reject an extension embedded in a generated name; only the
    // fixed osu! sample extensions above are considered.
    if (stems.some((stem) => extname(stem))) return null;
    return firstReadable([...beatmapCandidates, ...skinCandidates]);
  }
}
