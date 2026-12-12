import { BehaviorSubject, Subscription, type Observable } from "rxjs";
import type { LibraryWelcomeReadiness } from "../../services/library/library-ui-coordinator";
import { playFromMap, usable, type WelcomeArtLookup } from "./WelcomeArt";
import { firstScanRunning } from "./welcome-rules";

/** How often the main screen looks at what the welcome would show: the welcome's own refresh interval. */
export const READY_CHECK_MS = 6000;
/** The welcome looks full with four cards. */
export const READY_CARDS = 4;
/** While the first scan runs, a most-replayed card needs a song played at least this often. */
export const FREQUENT_REPLAYS = 3;
/** A map played often enough to be one of the player's own: one-off plays found first don't make a card. */
export function isFrequent(play: { replayCount?: number | null }): boolean {
  return (play.replayCount ?? 0) >= FREQUENT_REPLAYS;
}
/**
 * The welcome would look full: at least one player name to suggest, and four frequent songs with art for the cards.
 * A first scan that has finished counts too, so a small osu! folder that can never fill four cards still gets there.
 */
export function welcomeLooksReady(readiness: LibraryWelcomeReadiness, art: WelcomeArtLookup): boolean {
  if (readiness.topNames < 1) return false;
  if (usable(readiness.maps.filter(isFrequent).map(playFromMap), art, new Set()).length >= READY_CARDS) return true;
  return readiness.status !== null && !firstScanRunning(readiness.status);
}

interface ReadyState { resources: WelcomeArtLookup; myNames?: { names?: string[] }; nowPlaying?: unknown }
interface ReadyView { route: string; welcomeSkipped: boolean }
export interface WelcomeReadySource {
  welcomeReadiness(): Promise<LibraryWelcomeReadiness | undefined>;
  preloadWelcomeArt(ids: string[]): void;
  readonly state$: Observable<ReadyState>;
  snapshot(): ReadyState;
  readonly view: { readonly state$: Observable<ReadyView>; snapshot(): ReadyView };
}

/**
 * Says when the Library welcome would look full, for the main screen's ready signal. Only while the welcome is due
 * (no names saved this session, not skipped). It looks again every `READY_CHECK_MS`, skipping while a replay is open
 * (the scan waits then too) or the Library shows (the welcome reads for itself). Once ready it stays ready for the
 * session, so a Library reloading its art can't make the signal flicker, and it stops looking.
 */
export class WelcomeReadyWatch {
  readonly ready$ = new BehaviorSubject(false);
  private subscriptions?: Subscription;
  private timer?: ReturnType<typeof setInterval>;
  private generation = 0;
  private reading = false;
  private last?: LibraryWelcomeReadiness;
  private namesSeen = false;
  private latched = false;
  private preloaded = false;

  constructor(private readonly source: WelcomeReadySource, private readonly intervalMs = READY_CHECK_MS) {}

  /** Restartable: React StrictMode stops and starts it again. The first look is one interval after start. */
  start(): void {
    this.stop();
    const generation = this.generation;
    const subscriptions = new Subscription();
    this.subscriptions = subscriptions;
    subscriptions.add(this.source.state$.subscribe(state => {
      // A snapshot mid-update may not carry names yet.
      if (state.myNames?.names?.length) this.namesSeen = true;
      this.update();
    }));
    subscriptions.add(this.source.view.state$.subscribe(() => this.update()));
    this.timer = setInterval(() => void this.check(generation), this.intervalMs);
  }

  stop(): void {
    this.generation++;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.subscriptions?.unsubscribe();
    this.subscriptions = undefined;
    this.preloaded = false;
    this.source.preloadWelcomeArt([]);
  }

  private due(): boolean {
    return !this.namesSeen && !this.source.view.snapshot().welcomeSkipped;
  }

  private paused(): boolean {
    return this.source.view.snapshot().route === "library" || this.source.snapshot().nowPlaying !== undefined;
  }

  private release(): void {
    if (!this.preloaded) return;
    this.preloaded = false;
    this.source.preloadWelcomeArt([]);
  }

  private update(): void {
    if (!this.due() || this.paused()) this.release();
    if (!this.latched && this.due() && this.last && welcomeLooksReady(this.last, this.source.snapshot().resources)) this.latched = true;
    if (this.latched || !this.due()) this.stopLooking();
    const ready = this.latched && this.due();
    if (ready !== this.ready$.value) this.ready$.next(ready);
  }

  private stopLooking(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async check(generation: number): Promise<void> {
    if (this.reading || this.latched || !this.due() || this.paused()) return;
    this.reading = true;
    let readiness: LibraryWelcomeReadiness | undefined;
    try {
      readiness = await this.source.welcomeReadiness();
    } catch {
      readiness = undefined;
    } finally {
      this.reading = false;
    }
    if (generation !== this.generation || !readiness) return;
    if (readiness.savedNames.length) this.namesSeen = true;
    else {
      this.last = readiness;
      if (!this.paused()) {
        this.preloaded = true;
        this.source.preloadWelcomeArt(readiness.maps.map(map => map.replayId));
      }
    }
    this.update();
  }
}
