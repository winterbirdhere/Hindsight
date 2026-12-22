import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Box } from "@mui/material";
import type { LibraryStatus } from "../../../../../shared/replay-library";
import type { LibraryFacetPage, LibraryQueryItem } from "../../../../../shared/library-query";
import type { LibraryMostReplayedMap } from "../../../../../shared/library-welcome";
import { libraryQueryErrorCode } from "../../services/library/library-query-client";
import { RewindLogo } from "../logo/RewindLogo";
import { SetupBackdrop } from "../../screens/setup/SetupBackdrop";
import { playFromMap, type WelcomeArtLookup, type WelcomeArtPlay } from "./WelcomeArt";
import { WelcomeCards } from "./WelcomeCards";
import type { CardKind } from "./welcome-cards";
import { WelcomeNames, type WelcomeNameSuggestion } from "./WelcomeNames";
import { isFrequent } from "./welcome-ready";
import { firstScanProblems, firstScanProgress, firstScanRunning, type WelcomeProgressLine } from "./welcome-rules";
import { WELCOME_INTRO, WELCOME_LAYOUT, welcomeStageSx } from "./welcome-style";

export type LibraryWelcomeResult = { kind: "saved"; names: string[] } | { kind: "skipped" };
/** What the welcome last showed: the suggested names and the most-replayed cards. Its host keeps it for later visits. */
export interface WelcomeMemory { names?: WelcomeNameSuggestion[]; plays?: WelcomeArtPlay[] }
export interface LibraryWelcomeProps {
  mode: "pending" | "names" | "first-load";
  status?: LibraryStatus | null;
  reducedMotion: boolean;
  /** False while the viewer is the active screen: the cards hold still. */
  active: boolean;
  art: WelcomeArtLookup;
  readTopNames(): Promise<LibraryFacetPage | undefined>;
  readMostReplayedMaps(): Promise<LibraryMostReplayedMap[]>;
  readBestPlays(names: string[]): Promise<LibraryQueryItem[]>;
  /** Replays under a typed name, ignoring capitals; undefined when the read was superseded. */
  readNameCount(name: string): Promise<number | undefined>;
  requestArt(ids: string[]): void;
  onFinish(result: LibraryWelcomeResult): Promise<void>;
  onOpenNow(): void;
  onOpenSources(): void;
  onReturnToViewer?: () => void;
  /** A replay is open in the viewer: the way back says "viewer" rather than "main screen". */
  replayOpen?: boolean;
  /** The Library had index history when this session began: a new source's first scan shows every replay count. */
  indexedBefore?: boolean;
  /** Finishing leads into the getting-ready state rather than the Library. Defaults to a running first scan. */
  scanContinues?: boolean;
  /** What an earlier visit this session showed: a later visit opens with it rather than an empty column. Read on mount. */
  memory?: WelcomeMemory;
  /** Called with each list a read lands: the names, or the most-replayed cards. */
  onRemember?(memory: WelcomeMemory): void;
}

type Size = { width: number; height: number };
const SAVE_ERROR = "Couldn't save your names. Try again.";
const NAMES_REFRESH_MS = 2000;
/** How often the cards look again while the first scan runs. */
export const ART_REFRESH_MS = 6000;
/** How soon a read refused while the Library's index catches up is asked again. */
const REFUSED_RETRY_MS = 2000;
/** The index is catching up after a source saved its records: the same read will be answered soon. */
const refusedForNow = (error: unknown) => ["library-query-updating", "library-query-invalidated"].includes(libraryQueryErrorCode(error) ?? "");
const ANNOUNCE_MS = 3000;
const HIT_MS = 400;
const LOGO = 150;
const fmt = (value: number) => value.toLocaleString("en-US");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const reveal = (index: number) => ({ "--i": index }) as CSSProperties;

/** "Checking replays · 3,100 / 7,624": the producer's own unit, a total only when the status gives one. */
const progressText = (line: WelcomeProgressLine) =>
  line.completed === undefined ? line.phaseLabel
    : `${line.phaseLabel} · ${fmt(line.completed)}${line.total === undefined ? "" : ` / ${fmt(line.total)}`}`;
const spokenProgress = (lines: WelcomeProgressLine[]) => lines.map(line => `${line.sourceLabel}: ${line.phaseLabel}${
  line.completed === undefined ? "" : `, ${fmt(line.completed)}${line.total === undefined ? "" : ` of ${fmt(line.total)}`}`}`).join(". ");

/** Before the first interaction the list follows the counts; afterwards rows stay put, counts update and new names append. */
function mergeSuggestions(previous: WelcomeNameSuggestion[], next: WelcomeNameSuggestion[], settled: boolean) {
  if (!settled) return next;
  const counts = new Map(next.map(item => [item.value, item.count]));
  const kept = previous.map(item => ({ value: item.value, count: counts.get(item.value) ?? item.count }));
  return [...kept, ...next.filter(item => !previous.some(row => row.value === item.value))];
}

const fromItem = (item: LibraryQueryItem): WelcomeArtPlay => ({
  replayId: item.id, artist: item.artist, title: item.title, difficulty: item.difficulty,
  ...(typeof item.values?.pp === "number" ? { pp: item.values.pp } : {}), ...(item.player ? { player: item.player } : {}),
});

function useStageSize(ref: RefObject<HTMLElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setSize(previous => previous?.width === element.clientWidth && previous.height === element.clientHeight
      ? previous : { width: element.clientWidth, height: element.clientHeight });
    read();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(read);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [ref]);
  return size;
}

function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return hidden;
}

/**
 * Intro steps: 0 logo alone, 1 background, 2 logo flies to the brand row, 3 column and cards in. Reduced motion starts
 * at 3.
 */
function useIntro(ready: boolean, reducedMotion: boolean): number {
  const [step, setStep] = useState(reducedMotion ? 3 : 0);
  useEffect(() => {
    if (!ready) return;
    if (reducedMotion) {
      setStep(3);
      return;
    }
    const timers = [WELCOME_INTRO.artAt, WELCOME_INTRO.logoFlyAt, WELCOME_INTRO.columnAt]
      .map((at, index) => window.setTimeout(() => setStep(step => Math.max(step, index + 1)), at));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [ready, reducedMotion]);
  return step;
}

export function LibraryWelcome(props: LibraryWelcomeProps) {
  const { mode, status, reducedMotion, active, art } = props;
  const latest = useRef(props);
  latest.current = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const confirmTitle = useId();

  const ready = mode !== "pending";
  const size = useStageSize(rootRef);
  const hidden = useDocumentHidden();
  const intro = useIntro(ready, reducedMotion);
  const paused = !active || hidden;
  const scanning = firstScanRunning(status);
  // A Library indexed before shows every count, even while a newly added source runs its first scan.
  const frequentOnly = scanning && props.indexedBefore !== true;
  const progress = useMemo(() => firstScanProgress(status), [status]);
  const problems = useMemo(() => firstScanProblems(status), [status]);

  // A later visit opens with what the last one showed; reads refresh it as they land.
  const [suggestions, setSuggestions] = useState<WelcomeNameSuggestion[]>(() => props.memory?.names ?? []);
  const [namesLoaded, setNamesLoaded] = useState(() => props.memory?.names !== undefined);
  const [extras, setExtras] = useState<{ value: string; count?: number }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [hitting, setHitting] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  // The cards' list and what it is, set together when a read lands: a pick changes `picked` at once, but its plays later.
  // `list` names the list with the picks it was read for, so the cards turn over when the picked names change.
  const [plays, setPlays] = useState<{ kind: CardKind; list: string; items: WelcomeArtPlay[] }>(
    () => ({ kind: "most-replayed", list: "most-replayed", items: props.memory?.plays ?? [] }));
  const rememberedPlays = useRef(props.memory?.plays ?? []);
  const [artTick, setArtTick] = useState(0);
  const settled = useRef(false);
  const lookups = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const rows = useMemo<WelcomeNameSuggestion[]>(() => [...suggestions, ...extras
    .filter(extra => !suggestions.some(row => same(row.value, extra.value)))
    .map(extra => ({ value: extra.value, count: extra.count ?? 0, ...(extra.count === undefined ? { checking: true } : {}) }))], [suggestions, extras]);

  // Names: the top recorded players, refreshed while the first scan fills the Library. A read refused while the index
  // catches up is asked again soon, scan or not; whatever the welcome already shows stays meanwhile.
  useEffect(() => {
    if (mode !== "names") return;
    let stopped = false;
    let retry: number | undefined;
    const timer = scanning ? window.setInterval(() => void load(), NAMES_REFRESH_MS) : undefined;
    const load = (): Promise<void> => latest.current.readTopNames().then(page => {
      if (stopped) return;
      if (page) {
        const next = page.items.map(item => ({ value: item.value, count: item.count }));
        setSuggestions(previous => mergeSuggestions(previous, next, settled.current));
        latest.current.onRemember?.({ names: next });
      }
      setNamesLoaded(true);
    }, error => {
      if (stopped) return;
      setNamesLoaded(true);
      if (timer === undefined && refusedForNow(error)) retry = window.setTimeout(() => void load(), REFUSED_RETRY_MS);
    });
    void load();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearInterval(timer);
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [mode, scanning]);

  // A later visit opens with the cards the last one showed: ask for their art now, not after the next read lands.
  useEffect(() => {
    if (ready && rememberedPlays.current.length) latest.current.requestArt(rememberedPlays.current.map(play => play.replayId));
  }, [ready]);

  // Art: the most-replayed maps until a name is picked, then the picked names' best plays. While the first scan runs,
  // only songs played at least FREQUENT_REPLAYS times: the first one-off plays found are rarely the player's own maps.
  const pickedKey = picked.join("\n");
  useEffect(() => {
    if (!ready) return;
    let stale = false;
    let retry: number | undefined;
    const names = pickedKey ? pickedKey.split("\n") : [];
    const read = names.length
      ? latest.current.readBestPlays(names).then(items => items.map(fromItem))
      : latest.current.readMostReplayedMaps().then(maps => (frequentOnly ? maps.filter(isFrequent) : maps).map(playFromMap));
    read.then(next => {
      if (stale) return;
      setPlays(names.length ? { kind: "best", list: `best\n${pickedKey}`, items: next } : { kind: "most-replayed", list: "most-replayed", items: next });
      if (!names.length) latest.current.onRemember?.({ plays: next });
      latest.current.requestArt(next.map(play => play.replayId));
    }, error => {
      // Refused while the index catches up: the cards shown stay, and the same read is asked again soon.
      if (!stale && refusedForNow(error)) retry = window.setTimeout(() => setArtTick(tick => tick + 1), REFUSED_RETRY_MS);
    });
    return () => { stale = true; if (retry !== undefined) window.clearTimeout(retry); };
    // `scanning` too: the cards read once more when the first scan ends.
  }, [ready, pickedKey, artTick, scanning, frequentOnly]);
  // During the first scan the player's most-played maps keep arriving: look again now and then, however full the list.
  useEffect(() => {
    if (!ready || !scanning) return;
    const timer = window.setInterval(() => setArtTick(tick => tick + 1), ART_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [ready, scanning]);

  useEffect(() => {
    if (!hitting) return;
    const timer = window.setTimeout(() => setHitting(undefined), HIT_MS);
    return () => window.clearTimeout(timer);
  }, [hitting]);

  const pick = (name: string) => {
    const next = [...picked, name];
    setPicked(next);
    setError(undefined);
    if (!reducedMotion) setHitting(name);
  };
  const toggle = (name: string) => {
    settled.current = true;
    if (picked.some(value => same(value, name))) {
      setPicked(picked.filter(value => !same(value, name)));
      return;
    }
    pick(name);
  };
  const add = (text: string) => {
    settled.current = true;
    const row = rows.find(item => same(item.value, text));
    if (row) {
      if (!picked.some(value => same(value, row.value))) pick(row.value);
      return;
    }
    setExtras(previous => [...previous, { value: text }]);
    pick(text);
    // Count its replays; one lookup at a time so none is superseded.
    lookups.current = lookups.current.then(async () => {
      if (!mounted.current || latest.current.mode !== "names") return;
      const count = await latest.current.readNameCount(text).catch(() => undefined);
      if (mounted.current && count !== undefined)
        setExtras(previous => previous.map(extra => extra.value === text ? { ...extra, count } : extra));
    });
  };

  const finish = async (result: LibraryWelcomeResult) => {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    setConfirming(false);
    const continuing = latest.current.scanContinues ?? firstScanRunning(latest.current.status);
    if (!continuing) setLeaving(true);
    try {
      await latest.current.onFinish(result);
    } catch {
      if (!mounted.current) return;
      setError(SAVE_ERROR);
      setLeaving(false);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };
  const closeConfirm = () => {
    setConfirming(false);
    skipRef.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (confirming) backRef.current?.focus({ preventScroll: true });
  }, [confirming]);

  // Initial focus: the first suggestion, otherwise the field, once the column is in. Never move focus already inside the welcome.
  const focused = useRef(false);
  const columnIn = intro >= 3;
  useEffect(() => {
    const root = rootRef.current;
    if (focused.current || mode !== "names" || !columnIn || !namesLoaded || !root) return;
    focused.current = true;
    if (document.activeElement && document.activeElement !== document.body && root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>(".wl-row button, .wl-add input")?.focus({ preventScroll: true });
  }, [mode, columnIn, namesLoaded]);

  // Progress for screen readers: polite, at most every 3 s.
  const announcement = ready ? spokenProgress(progress) : "";
  const [spoken, setSpoken] = useState("");
  const spokenAt = useRef(0);
  useEffect(() => {
    if (announcement === spoken) return;
    const wait = spokenAt.current + ANNOUNCE_MS - Date.now();
    const speak = () => { spokenAt.current = Date.now(); setSpoken(announcement); };
    if (wait <= 0) {
      speak();
      return;
    }
    const timer = window.setTimeout(speak, wait);
    return () => window.clearTimeout(timer);
  }, [announcement, spoken]);

  const className = ["wl-stage", intro >= 1 && "wl-bg-in", intro >= 1 && "wl-glow-on", columnIn && "wl-in", leaving && "wl-leave",
    reducedMotion && "wl-reduced"].filter(Boolean).join(" ");
  if (!ready) return (
    <Box ref={rootRef} sx={welcomeStageSx} className={className}>
      <Box role="status" sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "text.secondary" }}>
        Opening your Library…
      </Box>
    </Box>
  );

  const stage = size ?? { width: 1456, height: 786 };
  const logoAt = intro >= 2
    ? `translate(${WELCOME_LAYOUT.columnLeft + 15 - LOGO / 2}px, ${WELCOME_LAYOUT.columnTop + 15 - LOGO / 2}px) scale(${30 / LOGO})`
    : `translate(${stage.width / 2 - LOGO / 2}px, ${stage.height / 2 - LOGO / 2}px)`;
  const logoClass = ["wl-logo", intro >= 2 && "wl-fly"].filter(Boolean).join(" ");
  const header = progress[0];

  return (
    <Box ref={rootRef} sx={welcomeStageSx} className={className}>
      <div className="wl-bg" aria-hidden="true">
        <div className="wl-glow" />
        <SetupBackdrop />
      </div>
      {ready && <WelcomeCards plays={plays.items} art={art} kind={plays.kind} list={plays.list} stage={stage}
        reducedMotion={reducedMotion} paused={paused} />}
      {ready && <div className="wl-col">
        <div className="wl-brand wl-reveal" style={reveal(0)}>
          <span className="wl-slot" aria-hidden="true">{reducedMotion && <RewindLogo size={30} />}</span>
          <span>Hindsight</span><span className="wl-sep" /><span className="wl-crumb">Library</span>
          {ready && props.onReturnToViewer && (
            <button type="button" className="wl-back" onClick={() => latest.current.onReturnToViewer?.()}>
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{props.replayOpen ? "Back to the viewer" : "Back to the main screen"}</span>
            </button>
          )}
        </div>
        {mode === "names" ? <>
          <h1 className="wl-reveal" style={reveal(1)}>Which plays <br />are yours?</h1>
          <p className="wl-lead wl-reveal" style={reveal(2)}>
            Add every name you've played under, current and old. <b>Me</b> shows the replays recorded under them.
          </p>
          <div className="wl-listhead wl-reveal" style={reveal(3)}>
            <span>Most played here</span>
            {header && <span className="wl-scan"><i className="wl-spin" aria-hidden="true" /><span>{progressText(header)}</span></span>}
          </div>
          <div className="wl-reveal" style={reveal(4)}>
            <WelcomeNames suggestions={rows} picked={picked} onToggle={toggle} onAdd={add} error={error} disabled={saving} hitting={hitting} />
          </div>
          <div className="wl-foot wl-reveal" style={reveal(7)}>
            <span className="wl-sp" />
            <button ref={skipRef} type="button" className="wl-ghost" disabled={saving} onClick={() => setConfirming(true)}>Skip for now</button>
            <button type="button" className="wl-primary" disabled={!picked.length || saving}
              onClick={() => void finish({ kind: "saved", names: picked })}>Save and use Me</button>
            {confirming && (
              <div className="wl-confirm" role="dialog" aria-labelledby={confirmTitle}
                onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeConfirm(); } }}>
                <h2 id={confirmTitle}>Skip without your names?</h2>
                <p>Me won't find your replays until you add them. You can add them later from <b>Filters → Player</b>.</p>
                <div className="wl-acts">
                  <button ref={backRef} type="button" className="wl-ghost" onClick={closeConfirm}>Go back</button>
                  <button type="button" className="wl-solid" onClick={() => void finish({ kind: "skipped" })}>Skip</button>
                </div>
              </div>
            )}
          </div>
        </> : <>
          <h1 className="wl-reveal" style={reveal(1)}>Getting your Library ready</h1>
          <p className="wl-lead wl-reveal" style={reveal(2)}>
            Hindsight is listing your replays and matching them to maps for the first time. The Library opens by itself when that's done.
          </p>
          <ul className="wl-ready wl-reveal" style={reveal(3)}>
            {progress.map(line => (
              <li key={line.sourceLabel} className="wl-step"><span>{line.sourceLabel}</span><span className="wl-step-value">{progressText(line)}</span></li>
            ))}
          </ul>
          {problems.map((problem, index) => (
            <div key={`${problem.sourceId}-${index}`} className="wl-problem wl-reveal" style={reveal(4)}>
              <h3>{problem.title}</h3>
              <p>{problem.detail}</p>
              <button type="button" className="wl-solid" onClick={() => latest.current.onOpenSources()}>Sources</button>
              {problem.raw && <details><summary>Details</summary><code>{problem.raw}</code></details>}
            </div>
          ))}
          <button type="button" className="wl-link wl-reveal" style={reveal(5)} onClick={() => latest.current.onOpenNow()}>Open now</button>
        </>}
      </div>}
      {!reducedMotion && (
        <div className={logoClass} style={{ transform: logoAt }} aria-hidden="true">
          <div className="wl-beat"><RewindLogo variant="animated" size={LOGO} /></div>
        </div>
      )}
      {ready && <div className="wl-sr" role="status" aria-live="polite">{spoken}</div>}
    </Box>
  );
}
