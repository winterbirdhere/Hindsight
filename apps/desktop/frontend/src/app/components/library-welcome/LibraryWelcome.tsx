import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Box } from "@mui/material";
import type { LibraryStatus } from "../../../../../shared/replay-library";
import type { LibraryFacetPage, LibraryQueryItem } from "../../../../../shared/library-query";
import type { LibraryMostReplayedMap } from "../../../../../shared/library-welcome";
import { RewindLogo } from "../logo/RewindLogo";
import type { CarriedLogo } from "../logo/logo-handoff";
import { SetupBackdrop } from "../../screens/setup/SetupBackdrop";
import type { WelcomeArtLookup, WelcomeArtPlay } from "./WelcomeArt";
import { WelcomeCards } from "./WelcomeCards";
import type { CardKind } from "./welcome-cards";
import { WelcomeNames, type WelcomeNameSuggestion } from "./WelcomeNames";
import { firstScanProblems, firstScanProgress, firstScanRunning, type WelcomeProgressLine } from "./welcome-rules";
import { WELCOME_CARRY, WELCOME_INTRO, WELCOME_LAYOUT, welcomeStageSx } from "./welcome-style";

export type LibraryWelcomeResult = { kind: "saved"; names: string[] } | { kind: "skipped" };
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
  /** Finishing leads into the getting-ready state rather than the Library. Defaults to a running first scan. */
  scanContinues?: boolean;
  /** The setup screen's logo after Let's go: held where it was, then glided to the brand row. Ignored under reduced motion. */
  carried?: CarriedLogo;
}

type Size = { width: number; height: number };
const SAVE_ERROR = "Couldn't save your names. Try again.";
const NAMES_REFRESH_MS = 2000;
const ART_REFRESH_MS = 6000;
const ANNOUNCE_MS = 3000;
const HIT_MS = 400;
const LOGO = 150;
const fmt = (value: number) => value.toLocaleString("en-US");
const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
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

const fromMap = (map: LibraryMostReplayedMap): WelcomeArtPlay =>
  ({ replayId: map.replayId, artist: map.artist, title: map.title, difficulty: map.difficulty, replayCount: map.replayCount });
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
 * at 3. A logo carried from the setup screen starts at 1 (the background is already up), glides on the first frame
 * after the welcome is ready and brings the column in `WELCOME_CARRY.columnAt` after that.
 */
function useIntro(ready: boolean, reducedMotion: boolean, carried: boolean): number {
  const [step, setStep] = useState(reducedMotion ? 3 : carried ? 1 : 0);
  useEffect(() => {
    if (!ready) return;
    if (reducedMotion) {
      setStep(3);
      return;
    }
    if (carried) {
      const frame = window.requestAnimationFrame(() => setStep(step => Math.max(step, 2)));
      const timer = window.setTimeout(() => setStep(step => Math.max(step, 3)), WELCOME_CARRY.columnAt);
      return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
    }
    const timers = [WELCOME_INTRO.artAt, WELCOME_INTRO.logoFlyAt, WELCOME_INTRO.columnAt]
      .map((at, index) => window.setTimeout(() => setStep(step => Math.max(step, index + 1)), at));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [ready, reducedMotion, carried]);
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
  // Read once: the host hands the logo over when the welcome opens.
  const [carried] = useState(() => (reducedMotion ? undefined : props.carried));
  const intro = useIntro(ready, reducedMotion, carried !== undefined);
  // Where the stage sits in the window, to hold the carried logo exactly where the setup screen drew it.
  const [origin, setOrigin] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const rect = carried ? rootRef.current?.getBoundingClientRect() : undefined;
    if (rect) setOrigin({ left: rect.left, top: rect.top });
  }, [carried]);
  const paused = !active || hidden;
  const scanning = firstScanRunning(status);
  const progress = useMemo(() => firstScanProgress(status), [status]);
  const problems = useMemo(() => firstScanProblems(status), [status]);

  const [suggestions, setSuggestions] = useState<WelcomeNameSuggestion[]>([]);
  const [namesLoaded, setNamesLoaded] = useState(false);
  const [extras, setExtras] = useState<{ value: string; count?: number }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [hitting, setHitting] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  // The cards' list and what it is, set together when a read lands: a pick changes `picked` at once, but its plays later.
  const [plays, setPlays] = useState<{ kind: CardKind; items: WelcomeArtPlay[] }>({ kind: "most-replayed", items: [] });
  const [artTick, setArtTick] = useState(0);
  const settled = useRef(false);
  const lookups = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const rows = useMemo<WelcomeNameSuggestion[]>(() => [...suggestions, ...extras
    .filter(extra => !suggestions.some(row => same(row.value, extra.value)))
    .map(extra => ({ value: extra.value, count: extra.count ?? 0, ...(extra.count === undefined ? { checking: true } : {}) }))], [suggestions, extras]);

  // Names: the top recorded players, refreshed while the first scan fills the Library.
  useEffect(() => {
    if (mode !== "names") return;
    let stopped = false;
    const load = () => latest.current.readTopNames().then(page => {
      if (stopped) return;
      if (page) setSuggestions(previous => mergeSuggestions(previous, page.items.map(item => ({ value: item.value, count: item.count })), settled.current));
      setNamesLoaded(true);
    }, () => { if (!stopped) setNamesLoaded(true); });
    void load();
    const timer = scanning ? window.setInterval(load, NAMES_REFRESH_MS) : undefined;
    return () => { stopped = true; if (timer !== undefined) window.clearInterval(timer); };
  }, [mode, scanning]);

  // Art: the most-replayed maps until a name is picked, then the picked names' best plays.
  const pickedKey = picked.join("\n");
  useEffect(() => {
    if (!ready) return;
    let stale = false;
    const names = pickedKey ? pickedKey.split("\n") : [];
    const read = names.length
      ? latest.current.readBestPlays(names).then(items => items.map(fromItem))
      : latest.current.readMostReplayedMaps().then(maps => maps.map(fromMap));
    read.then(next => {
      if (stale) return;
      setPlays({ kind: names.length ? "best" : "most-replayed", items: next });
      latest.current.requestArt(next.map(play => play.replayId));
    }, () => undefined);
    return () => { stale = true; };
  }, [ready, pickedKey, artTick]);
  // During the first scan the art list may still be short: look again now and then.
  const artShort = plays.items.length < 8;
  useEffect(() => {
    if (!ready || !scanning || !artShort) return;
    const timer = window.setInterval(() => setArtTick(tick => tick + 1), ART_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [ready, scanning, artShort]);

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
    lookups.current = lookups.current.then(() => latest.current.readNameCount(text)).then(count => {
      if (mounted.current) setExtras(previous => previous.map(extra => (extra.value === text ? { ...extra, count: count ?? 0 } : extra)));
    }, () => {
      if (mounted.current) setExtras(previous => previous.map(extra => (extra.value === text ? { ...extra, count: 0 } : extra)));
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

  const glowOn = carried ? intro >= 2 : intro >= 1;
  const className = ["wl-stage", intro >= 1 && "wl-bg-in", glowOn && "wl-glow-on", columnIn && "wl-in", leaving && "wl-leave",
    reducedMotion && "wl-reduced"].filter(Boolean).join(" ");
  // Pending without a carried logo: the empty stage, as before. With one: the background and the held logo.
  if (!ready && !carried) return <Box ref={rootRef} sx={welcomeStageSx} className={className} />;

  const stage = size ?? { width: 1456, height: 786 };
  const holding = carried !== undefined && intro < 2;
  const logoAt = intro >= 2
    ? `translate(${WELCOME_LAYOUT.columnLeft + 15 - LOGO / 2}px, ${WELCOME_LAYOUT.columnTop + 15 - LOGO / 2}px) scale(${30 / LOGO})`
    : carried
      ? `translate(${carried.centerX - origin.left - LOGO / 2}px, ${carried.centerY - origin.top - LOGO / 2}px) scale(${carried.size / LOGO})`
      : `translate(${stage.width / 2 - LOGO / 2}px, ${stage.height / 2 - LOGO / 2}px)`;
  const logoClass = ["wl-logo", holding && "wl-hold", intro >= 2 && (carried ? "wl-carry" : "wl-fly")].filter(Boolean).join(" ");
  const header = progress[0];

  return (
    <Box ref={rootRef} sx={welcomeStageSx} className={className}>
      <div className="wl-bg" aria-hidden="true">
        {carried && <div className="wl-glow-setup" />}
        <div className="wl-glow" />
        <SetupBackdrop />
      </div>
      {ready && <WelcomeCards plays={plays.items} art={art} kind={plays.kind} stage={stage}
        reducedMotion={reducedMotion} paused={paused} />}
      {ready && <div className="wl-col">
        <div className="wl-brand wl-reveal" style={reveal(0)}>
          <span className="wl-slot" aria-hidden="true">{reducedMotion && <RewindLogo size={30} />}</span>
          <span>Hindsight</span><span className="wl-sep" /><span className="wl-crumb">Library</span>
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
          <div className="wl-beat"><RewindLogo variant="animated" size={LOGO} startedAt={carried?.startedAt} /></div>
        </div>
      )}
      {ready && props.onReturnToViewer && (
        <button type="button" className="wl-back" onClick={() => latest.current.onReturnToViewer?.()}>Back to the viewer</button>
      )}
      {ready && <div className="wl-sr" role="status" aria-live="polite">{spoken}</div>}
    </Box>
  );
}
