import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { retainLibraryPassiveResourceSnapshot } from "../../services/library/library-passive-resource-client";

/** A map the welcome can show as a card: a most-replayed map, or one of the picked names' best plays. */
export interface WelcomeArtPlay {
  replayId: string; artist: string | null; title: string | null; difficulty: string | null;
  pp?: number; player?: string;
  /** Most-replayed maps: how many replays this map has here. */
  replayCount?: number;
}
/** A play's art record: absent or `artworkPending` until it has loaded; then `artUrl` when there is art. */
export type WelcomeArtLookup = Readonly<Record<string, { artUrl?: string; artworkPending?: boolean } | undefined>>;
export type ShownPlay = { play: WelcomeArtPlay; url: string };

/** One key per song: several difficulties of one set share its art. */
export function songKey(play: WelcomeArtPlay): string {
  return play.artist || play.title ? `${play.artist ?? ""}\u0000${play.title ?? ""}`.toLowerCase() : play.replayId;
}

/** Plays with usable art, each song once. */
export function usable(plays: WelcomeArtPlay[], art: WelcomeArtLookup, failed: ReadonlySet<string>): ShownPlay[] {
  const seen = new Set<string>(), shown: ShownPlay[] = [];
  for (const play of plays) {
    const url = art[play.replayId]?.artUrl;
    if (!url || failed.has(url)) continue;
    const song = songKey(play);
    if (seen.has(song)) continue;
    seen.add(song);
    shown.push({ play, url });
  }
  return shown;
}

type Kept = { url: string; from: WelcomeArtLookup };
type Rec = { artUrl?: string; artworkPending?: boolean } | undefined;

/**
 * The art lookup, with each play's last loaded art kept while the Library reloads it. A Library change can clear every
 * loaded art link, and while the Library is updating nothing is read again: without this the cards would vanish until
 * the update ends. The snapshot a kept link came from stays retained so its URL isn't revoked. It is let go once fresh
 * art arrives, a reload settles with no art, or the play leaves the list.
 */
export function useHeldArt(plays: WelcomeArtPlay[], art: WelcomeArtLookup): WelcomeArtLookup {
  const kept = useRef(new Map<string, Kept>());
  const held = useMemo(() => {
    const next = new Map<string, Kept>();
    let lookup: Record<string, Rec> | undefined;
    for (const { replayId: id } of plays) {
      const record = art[id];
      if (record?.artUrl) next.set(id, { url: record.artUrl, from: art });
      else if (!record || record.artworkPending) {
        const last = kept.current.get(id);
        if (!last) continue;
        next.set(id, last);
        (lookup ??= { ...art })[id] = { artUrl: last.url };
      }
    }
    kept.current = next;
    return { lookup: lookup ?? art, sources: new Set([...next.values()].map(entry => entry.from)) };
  }, [plays, art]);
  // Retained per snapshot across renders, never released and re-taken in one commit: by then the host has let go.
  const retained = useRef(new Map<WelcomeArtLookup, () => void>());
  useLayoutEffect(() => {
    for (const source of held.sources)
      if (!retained.current.has(source)) retained.current.set(source, retainLibraryPassiveResourceSnapshot(source));
    for (const [source, release] of retained.current)
      if (!held.sources.has(source)) { release(); retained.current.delete(source); }
  }, [held]);
  useLayoutEffect(() => () => {
    for (const release of retained.current.values()) release();
    retained.current.clear();
  }, []);
  return held.lookup;
}

/**
 * `usable` over the plays, dropping art that fails to load. Until it fails, a URL counts as usable. Art the Library is
 * reloading keeps showing (`useHeldArt`).
 */
export function useUsablePlays(plays: WelcomeArtPlay[], art: WelcomeArtLookup): ShownPlay[] {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const steady = useHeldArt(plays, art);
  const list = useMemo(() => usable(plays, steady, failed), [plays, steady, failed]);
  const probed = useRef(new Set<string>());
  useEffect(() => {
    for (const { url } of list) {
      if (probed.current.has(url) || typeof Image === "undefined") continue;
      probed.current.add(url);
      const image = new Image();
      image.onerror = () => setFailed(set => new Set(set).add(url));
      image.src = url;
    }
  }, [list]);
  return list;
}
