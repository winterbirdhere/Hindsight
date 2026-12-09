import { useEffect, useMemo, useRef, useState } from "react";
import { Box } from "@mui/material";
import { WELCOME_ART, welcomeArtFilter, welcomeArtSx } from "./welcome-style";

export interface WelcomeArtPlay {
  replayId: string; artist: string | null; title: string | null; difficulty: string | null;
  pp?: number; player?: string;
}
export interface WelcomeArtProps {
  plays: WelcomeArtPlay[];
  art: Readonly<Record<string, { artUrl?: string } | undefined>>;
  reducedMotion: boolean;
  /** Hidden window or viewer on top: hold the current art. */
  paused?: boolean;
  /** The Library is taking over: brighten slightly. */
  leaving?: boolean;
}
type Shown = { play: WelcomeArtPlay; url: string };

/** osu! naming order: "Artist – Title [Difficulty]", plus the play's PP and player when showing the player's plays. */
export function welcomeNowPlaying(play: WelcomeArtPlay): string {
  const song = [play.artist, play.title].filter(Boolean).join(" – ");
  const text = `${song}${play.difficulty ? ` [${play.difficulty}]` : ""}`;
  return play.pp !== undefined && play.player ? `${text} · ${Math.round(play.pp)} pp · ${play.player}` : text;
}

/** Plays with usable art, each song once (several difficulties of one set share its art). */
function usable(plays: WelcomeArtPlay[], art: WelcomeArtProps["art"], failed: ReadonlySet<string>): Shown[] {
  const seen = new Set<string>(), shown: Shown[] = [];
  for (const play of plays) {
    const url = art[play.replayId]?.artUrl;
    if (!url || failed.has(url)) continue;
    const song = play.artist || play.title ? `${play.artist ?? ""}\u0000${play.title ?? ""}`.toLowerCase() : play.replayId;
    if (seen.has(song)) continue;
    seen.add(song);
    shown.push({ play, url });
  }
  return shown;
}

export function WelcomeArt({ plays, art, reducedMotion, paused, leaving }: WelcomeArtProps) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const list = useMemo(() => usable(plays, art, failed), [plays, art, failed]);
  const [current, setCurrent] = useState<{ url: string; step: number } | undefined>();
  const [previous, setPrevious] = useState<string | undefined>();
  const probed = useRef(new Set<string>());

  // Skip art that fails to load. Until it fails, a URL counts as usable.
  useEffect(() => {
    for (const { url } of list) {
      if (probed.current.has(url) || typeof Image === "undefined") continue;
      probed.current.add(url);
      const image = new Image();
      image.onerror = () => setFailed(set => new Set(set).add(url));
      image.src = url;
    }
  }, [list]);

  // Keep showing the current art while the list fills in; move to the first entry when it leaves the list.
  useEffect(() => {
    if (current && list.some(item => item.url === current.url)) return;
    const next = list[0]?.url;
    if (next === current?.url) return;
    setPrevious(current?.url);
    setCurrent(next ? { url: next, step: (current?.step ?? 0) + 1 } : undefined);
  }, [list, current]);

  // The list is republished as art loads and the first scan reorders maps; the 9 s timer keeps running through that.
  const latestList = useRef(list);
  latestList.current = list;
  const canCycle = list.length >= 2;
  useEffect(() => {
    if (reducedMotion || paused || !canCycle || !current) return undefined;
    const timer = window.setTimeout(() => {
      const order = latestList.current;
      if (!order.length) return;
      const index = order.findIndex(item => item.url === current.url);
      setPrevious(current.url);
      setCurrent({ url: order[(index + 1) % order.length].url, step: current.step + 1 });
    }, WELCOME_ART.cycleMs);
    return () => window.clearTimeout(timer);
  }, [current, reducedMotion, paused, canCycle]);

  const shown = current && list.find(item => item.url === current.url);
  const motion = `${reducedMotion ? " wl-still" : ""}${paused ? " wl-paused" : ""}`;
  return (
    <Box sx={welcomeArtSx} aria-hidden={shown ? undefined : true}>
      {previous && previous !== current?.url && (
        <div className={`wl-art${motion}`} data-art-layer data-visible="false"
          style={{ backgroundImage: `url("${previous}")`, filter: welcomeArtFilter(leaving) }} />
      )}
      {shown && current && (
        <div key={current.step} className={`wl-art${motion}`} data-art-layer data-visible="true"
          style={{ backgroundImage: `url("${current.url}")`, filter: welcomeArtFilter(leaving) }} />
      )}
      {shown && <div className="wl-now">{welcomeNowPlaying(shown.play)}</div>}
    </Box>
  );
}
