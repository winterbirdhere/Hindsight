import { inject, injectable, optional, postConstruct } from "inversify";
import { NOOP_VIEWER_LIFECYCLE, VIEWER_LIFECYCLE_OBSERVER, ViewerLifecycleObserver } from "../ViewerLifecycleObserver";
import { AudioSettings, AudioSettingsStore } from "./settings";
import { STAGE_TYPES } from "../../types";
import { GameplayClock } from "../game/GameplayClock";
import { AudioContextLike } from "./AudioContextLike";
import { AudioPresentationClock } from "./AudioPresentationClock";
import { disposeLoadedAudio, loadedSong, loadedWave } from "./AudioService";
import type { ClipMix } from "./clip-sound";
import { CUE_AHEAD_SECONDS, SongPlayer } from "./song-player";
import { configuredSongStreams } from "./song-streams";

// At normal speed the song's media element plays the decoded song as it is. Its own way of changing the speed moves
// drum beats by up to 10 ms, so SongPlayer plays every other speed. The media element is the fallback.
// Audio cues follow the song's input position; graphics follow the destination's output clock.

// "AudioEngine"
@injectable()
export class AudioEngine {
  // Just like in osu!, we can change the volume of music and samples separately
  musicGain: GainNode;
  samplesGain: GainNode;
  masterGain: GainNode;

  musicUrl?: string;
  musicBuffer?: AudioBuffer;

  song?: MediaElementAudioSourceNode;
  /** Silences the media element once the player has taken over from it. */
  private songGain?: GainNode;
  private player?: SongPlayer;
  private playerFailed = false;
  private handover?: ReturnType<typeof setTimeout>;
  private readonly presentationClock = new AudioPresentationClock();
  private silentTail?: { timeInMs: number; contextTime: number; rate: number };
  private readonly handleSongEnded = () => {
    // The media input can finish while its last samples are still queued at
    // the output. Keep ticking until those samples have reached presentation.
    const endTime = this.currentTime();
    if (!this.silentTail && this.gameClock.isPlaying) this.beginSilentTail(endTime);
    if (endTime > 0 && Number.isFinite(endTime)) this.gameClock.setDuration(endTime);
    if (this.presentationTime() >= this.gameClock.durationInMs) this.gameClock.pause();
  };
  private readonly handleMediaEnded = () => {
    if (!this.player) this.handleSongEnded();
  };
  private readonly handleSongDurationChanged = () => {
    const duration = this.durationInMs;
    if (Number.isFinite(duration) && duration > 0) this.gameClock.setDuration(duration);
  };
  private activeSamples = new Map<AudioBufferSourceNode, GainNode>();
  private loopingSamples = new Map<string, AudioBufferSourceNode>();

  // In seconds
  sampleWindow = 0.1;
  schedulePointer = 0;
  private readonly lifecycle: ViewerLifecycleObserver;

  constructor(
    private readonly audioSettingService: AudioSettingsStore,
    @inject(STAGE_TYPES.AUDIO_CONTEXT) private readonly audioContext: AudioContextLike,
    private readonly gameClock: GameplayClock,
    @inject(VIEWER_LIFECYCLE_OBSERVER) @optional() lifecycle?: ViewerLifecycleObserver,
  ) {
    this.lifecycle = lifecycle === undefined ? NOOP_VIEWER_LIFECYCLE : lifecycle;
    this.masterGain = this.audioContext.createGain();
    this.musicGain = this.audioContext.createGain();
    this.musicGain.connect(this.masterGain);
    this.samplesGain = this.audioContext.createGain();
    this.samplesGain.connect(this.masterGain);
    this.masterGain.connect(this.audioContext.destination);
    if (this.lifecycle.enabled) this.lifecycle.record("audio-engine-created", this, {
      contextId: this.lifecycle.id(audioContext), masterGainId: this.lifecycle.id(this.masterGain),
      musicGainId: this.lifecycle.id(this.musicGain), samplesGainId: this.lifecycle.id(this.samplesGain),
    });

    // this.handleAudioSettingsChanged(this.audioSettingService.getSettings());
  }

  @postConstruct()
  postConstruct() {
    console.log("Initializing AudioEngine");
    this.setupListeners();
  }

  // async loadSong(songUrl: string) {
  //   // Disconnect other one?
  //   const audio = new HTMLAudioElement();
  //   audio.crossOrigin = "anonymous";
  //   audio.src = songUrl;
  //   this.song = this.audioContext.createMediaElementSource(audio);
  //   this.song.connect(this.musicGain);
  // }
  //
  setSong(audio: HTMLAudioElement) {
    if (this.lifecycle.enabled) this.lifecycle.record("audio-song-attempt", this, { mediaId: this.lifecycle.id(audio) });
    this.destroy();
    this.song = this.audioContext.createMediaElementSource(audio);
    if (this.lifecycle.enabled) this.lifecycle.record("audio-source-created", this, { sourceId: this.lifecycle.id(this.song), mediaId: this.lifecycle.id(audio) });
    this.songGain = this.audioContext.createGain();
    this.song.connect(this.songGain);
    this.songGain.connect(this.musicGain);
    audio.addEventListener("ended", this.handleMediaEnded);
    audio.addEventListener("durationchange", this.handleSongDurationChanged);
    this.changePlaybackRate(this.gameClock.playbackRate);
    this.seekTo(this.gameClock.timeElapsedInMs);
    this.gameClock.setTimeSource(() => this.presentationTime());
    if (this.gameClock.isPlaying) this.start();
  }

  setupListeners() {
    this.gameClock.seeked$.subscribe(this.seekTo.bind(this));
    this.gameClock.isPlaying$.subscribe((isPlaying: boolean) => {
      if (isPlaying) this.start();
      else this.pause();
    });
    this.gameClock.playbackRate$.subscribe(this.changePlaybackRate.bind(this));

    this.audioSettingService.settings$.subscribe((value) => this.handleAudioSettingsChanged(value));
  }

  start() {
    const song = this.song;
    if (!song) return;
    this.stopPlayer();
    if (this.silentTail) this.beginSilentTail(this.gameClock.timeElapsedInMs);
    const rate = this.gameClock.playbackRate;
    this.player = this.silentTail ? undefined : this.createPlayer(rate);
    this.player?.start(this.gameClock.timeElapsedInMs, rate);
    void Promise.all([
      this.audioContext.resume(),
      this.silentTail || this.player ? Promise.resolve() : this.playMedia(song.mediaElement),
    ]).catch((error) => {
      if (this.song !== song || !this.gameClock.isPlaying) return;
      console.warn("Could not start song playback", error);
      this.gameClock.pause();
    });
  }

  private playMedia(media: HTMLMediaElement): Promise<void> {
    media.playbackRate = this.gameClock.playbackRate;
    if (this.songGain) {
      this.songGain.gain.cancelScheduledValues(0);
      this.songGain.gain.value = 1;
    }
    return media.play();
  }

  /** Nothing when the media element can play this speed itself, or has to. */
  private createPlayer(rate: number): SongPlayer | undefined {
    const media = this.song?.mediaElement;
    const streams = configuredSongStreams();
    if (!media || !streams || this.playerFailed || Math.abs(rate - 1) < 1e-6 || media.preservesPitch === false) return;
    const wave = loadedWave(media);
    if (!wave) return;
    const player: SongPlayer = new SongPlayer(this.audioContext, this.musicGain, streams, wave, this.durationInMs, {
      ended: this.handleSongEnded,
      failed: (error) => {
        if (this.player !== player) return;
        console.warn("Could not play the song at this speed, so the browser does it", error);
        this.playerFailed = true;
        const position = this.currentTime();
        this.stopPlayer();
        media.currentTime = position / 1000;
        this.start();
      },
    });
    return player;
  }

  private takeOverMedia(media: HTMLMediaElement, rate: number): boolean {
    const player = (this.player = this.createPlayer(rate));
    player?.takeOver(media.currentTime * 1000, media.playbackRate, rate, (time, fadeSeconds) => {
      this.songGain?.gain.setValueAtTime(1, time);
      this.songGain?.gain.linearRampToValueAtTime(0, time + fadeSeconds);
      const silentInMs = (time + fadeSeconds - this.audioContext.currentTime) * 1000;
      this.handover = setTimeout(() => media.pause(), silentInMs + 50);
    });
    return player !== undefined;
  }

  private stopPlayer(): boolean {
    if (!this.player) return false;
    clearTimeout(this.handover);
    this.song?.mediaElement.pause();
    this.player.stop();
    this.player = undefined;
    return true;
  }

  pause() {
    if (this.song) {
      const position = this.currentTime();
      const wasPlayer = this.stopPlayer();
      this.song.mediaElement.pause();
      this.schedulePointer = 0;
      // Freeze the displayed position, then restart music and cues from that
      // same point on resume instead of jumping over queued audio.
      if (wasPlayer || Math.abs(position - this.gameClock.timeElapsedInMs) > 0.001) {
        this.gameClock.realignAudio();
      } else {
        this.presentationClock.reset(this.gameClock.timeElapsedInMs);
      }
    }
    this.stopSamples();
  }

  changePlaybackRate(newPlaybackRate: number) {
    if (this.silentTail) this.beginSilentTail(this.inputTime(), newPlaybackRate);
    const media = this.song?.mediaElement;
    if (!media) return;
    if (this.player) this.player.changeRate(newPlaybackRate);
    else if (media.paused || !this.takeOverMedia(media, newPlaybackRate)) media.playbackRate = newPlaybackRate;
  }

  currentTime() {
    if (this.player) return this.player.positionAt(this.audioContext.currentTime);
    return (this.song?.mediaElement.currentTime ?? 0) * 1000;
  }

  /** Playback was asked for, but it is not known yet when the song starts. */
  get isSongPending(): boolean {
    return this.player !== undefined && !this.player.isReady;
  }

  /** The player while it gives the song's time, so not after the end of the music. */
  private get exactPlayer(): SongPlayer | undefined {
    return this.silentTail ? undefined : this.player;
  }

  /** The moment that the hit sounds at `cueTime` belong to. */
  private get cueMoment(): number {
    return this.audioContext.currentTime + (this.exactPlayer ? CUE_AHEAD_SECONDS : 0);
  }

  /** Music input time for samples that will enter the same audio output queue. */
  cueTime() {
    if (!this.song || !this.gameClock.isPlaying) return this.gameClock.timeElapsedInMs;
    return this.exactPlayer?.positionAt(this.cueMoment) ?? this.inputTime();
  }

  private beginSilentTail(timeInMs: number, rate = this.gameClock.playbackRate) {
    this.silentTail = { timeInMs, contextTime: this.audioContext.currentTime, rate };
  }

  private inputTime() {
    if (!this.silentTail) return this.currentTime();
    if (!this.gameClock.isPlaying) return this.gameClock.timeElapsedInMs;
    return (
      this.silentTail.timeInMs +
      Math.max(0, this.audioContext.currentTime - this.silentTail.contextTime) * this.silentTail.rate * 1000
    );
  }

  private presentationTime() {
    if (!this.song) return this.gameClock.timeElapsedInMs;
    let outputTimestamp: AudioTimestamp | undefined;
    try {
      outputTimestamp = this.audioContext.getOutputTimestamp?.();
    } catch {
      // A changing output device can temporarily make its timestamp unavailable.
    }
    const { exactPlayer: player } = this;
    return this.presentationClock.read({
      mediaTimeInMs: this.inputTime(),
      contextTime: this.audioContext.currentTime,
      outputTimestamp,
      performanceTime: performance.now(),
      playbackRate: player?.rateAt(this.audioContext.currentTime) ?? this.gameClock.playbackRate,
      isPlaying: this.gameClock.isPlaying,
      isSeeking: !this.silentTail && !player && this.song.mediaElement.seeking,
      isInputStopped:
        player?.isWaiting ??
        (!this.silentTail &&
          (this.song.mediaElement.paused || this.song.mediaElement.ended || this.song.mediaElement.readyState < 3)),
      baseLatency: this.audioContext.baseLatency,
      outputLatency: this.audioContext.outputLatency,
      contextState: this.audioContext.state,
    });
  }

  seekTo(toInMs: number) {
    this.presentationClock.reset(toInMs);
    if (this.song) {
      const duration = this.durationInMs;
      const beyondMusic = Number.isFinite(duration) && toInMs >= duration;
      const wasSilent = this.silentTail !== undefined;
      const wasPlayer = this.stopPlayer();
      this.silentTail = undefined;
      this.song.mediaElement.currentTime = Math.min(toInMs, Number.isFinite(duration) ? duration : toInMs) / 1000;
      if (beyondMusic) {
        this.song.mediaElement.pause();
        this.beginSilentTail(toInMs);
      } else if ((wasSilent || wasPlayer) && this.gameClock.isPlaying) {
        this.start();
      }
    }
  }

  get isPlaying() {
    return Boolean(this.song) && this.gameClock.isPlaying;
  }

  togglePlaying(): boolean {
    this.gameClock.toggle();
    return this.isPlaying;
  }

  get durationInMs() {
    return (this.song?.mediaElement.duration ?? 1) * 1000;
  }

  /** What a clip needs to build its own copy of this mix. Nothing is played or recorded. */
  async clipMix(): Promise<ClipMix> {
    const media = this.song?.mediaElement;
    return {
      sampleRate: this.audioContext.sampleRate,
      song: media && (await loadedSong(media)),
      keepsPitch: media?.preservesPitch !== false,
      music: this.musicGain.gain.value,
      effects: this.samplesGain.gain.value,
    };
  }

  destroy() {
    if (this.lifecycle.enabled) this.lifecycle.record("audio-destroy-attempt", this, { sourceId: this.lifecycle.id(this.song) });
    this.gameClock.setTimeSource(undefined);
    this.stopSamples();
    this.stopPlayer();
    this.playerFailed = false;
    if (this.song) {
      this.song.mediaElement.removeEventListener("ended", this.handleMediaEnded);
      this.song.mediaElement.removeEventListener("durationchange", this.handleSongDurationChanged);
      this.song.mediaElement.pause();
      this.song.disconnect();
      this.songGain?.disconnect();
      this.songGain = undefined;
      disposeLoadedAudio(this.song.mediaElement as HTMLAudioElement);
      if (this.lifecycle.enabled) this.lifecycle.record("audio-source-released", this, { sourceId: this.lifecycle.id(this.song), mediaId: this.lifecycle.id(this.song.mediaElement) });
      this.song = undefined;
    }
    this.presentationClock.reset(this.gameClock.timeElapsedInMs);
    this.silentTail = undefined;
    // this.pause();
    // this.audioContext.close().then(() => {
    //   console.log("Audio context closed.");
    // });
  }

  playSample(buffer: AudioBuffer, volume = 1, playbackRate = 1, timeInMs?: number): void {
    const moment = timeInMs === undefined ? undefined : this.exactPlayer?.timeOf(timeInMs);
    this.startSample(buffer, volume, playbackRate, undefined, 0, moment);
  }

  playLoopingSample(id: string, buffer: AudioBuffer, volume = 1, playbackRate = 1, fadeInMs = 0): void {
    if (this.loopingSamples.has(id)) return;
    this.startSample(buffer, volume, playbackRate, id, fadeInMs);
  }

  stopLoopingSample(id: string, fadeOutMs = 0): void {
    const source = this.loopingSamples.get(id);
    if (!source) return;
    if (fadeOutMs <= 0) {
      if (this.exactPlayer && this.gameClock.isPlaying) {
        this.loopingSamples.delete(id);
        source.stop(this.cueMoment);
      } else this.stopSampleSource(source);
      return;
    }

    const gain = this.activeSamples.get(source);
    if (!gain) return;
    const now = this.cueMoment;
    const duration = fadeOutMs / 1000;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + duration);
    this.loopingSamples.delete(id);
    source.stop(now + duration);
  }

  setLoopingSamplePlaybackRate(id: string, playbackRate: number): void {
    const source = this.loopingSamples.get(id);
    if (source) source.playbackRate.value = Math.max(0.01, playbackRate);
  }

  private startSample(
    buffer: AudioBuffer,
    volume: number,
    playbackRate: number,
    loopId?: string,
    fadeInMs = 0,
    moment = this.cueMoment,
  ): void {
    const source = this.audioContext.createBufferSource();
    const gain = this.audioContext.createGain();
    const targetVolume = Math.max(0, Math.min(1, volume));
    source.buffer = buffer;
    source.playbackRate.value = Math.max(0.01, playbackRate);
    source.loop = loopId !== undefined;
    if (fadeInMs > 0) {
      gain.gain.setValueAtTime(0, moment);
      // osu!'s spinner sample uses an OutQuint fade. A value curve keeps the
      // same shape in Web Audio instead of approximating it with a hard start.
      const curve = new Float32Array(32);
      for (let index = 0; index < curve.length; index++) {
        const progress = index / (curve.length - 1);
        curve[index] = targetVolume * (1 - Math.pow(1 - progress, 5));
      }
      gain.gain.setValueCurveAtTime(curve, moment, fadeInMs / 1000);
    } else {
      gain.gain.value = targetVolume;
    }
    source.connect(gain);
    gain.connect(this.samplesGain);
    this.activeSamples.set(source, gain);
    if (loopId !== undefined) this.loopingSamples.set(loopId, source);
    source.onended = () => {
      this.releaseSampleSource(source, loopId);
    };
    if (this.exactPlayer) {
      // Between two samples, the sound card's clock would blur the hit.
      const { currentTime, sampleRate } = this.audioContext;
      source.start(Math.max(currentTime, Math.round(moment * sampleRate) / sampleRate));
    } else source.start();
  }

  private releaseSampleSource(source: AudioBufferSourceNode, loopId?: string): void {
    const gain = this.activeSamples.get(source);
    this.activeSamples.delete(source);
    if (loopId !== undefined && this.loopingSamples.get(loopId) === source) this.loopingSamples.delete(loopId);
    source.disconnect();
    gain?.disconnect();
  }

  private stopSampleSource(source: AudioBufferSourceNode): void {
    const gain = this.activeSamples.get(source);
    source.onended = null;
    try {
      source.stop();
    } catch {
      // A source may have naturally ended between lookup and stop().
    }
    this.activeSamples.delete(source);
    for (const [id, loopingSource] of this.loopingSamples) {
      if (loopingSource === source) this.loopingSamples.delete(id);
    }
    source.disconnect();
    gain?.disconnect();
  }

  stopSamples(): void {
    for (const source of Array.from(this.activeSamples.keys())) this.stopSampleSource(source);
    this.activeSamples.clear();
    this.loopingSamples.clear();
  }

  private handleAudioSettingsChanged(settings: AudioSettings) {
    const { muted, volume } = settings;
    this.masterGain.gain.value = muted ? 0 : volume.master;
    this.musicGain.gain.value = volume.music;
    this.samplesGain.gain.value = volume.effects;
  }
}
