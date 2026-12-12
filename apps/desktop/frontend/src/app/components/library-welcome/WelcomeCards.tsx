import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  retainLibraryPassiveResourceSnapshot, selectLibraryPassiveResourceSnapshot, type LibraryPassiveDisplayResource,
} from "../../services/library/library-passive-resource-client";
import { REWIND_FONTS } from "../../styles/tokens";
import { useCardArt, type WelcomeArtLookup, type WelcomeArtPlay } from "./WelcomeArt";
import {
  CARD_AREA, CARD_SLOTS, SWAP_GAP_MS, cardAreaScale, cardCaption, stepDeck, toCards, type CardKind, type Deck, type DeckSide, type WelcomeCard,
} from "./welcome-cards";

export interface WelcomeCardsProps {
  plays: WelcomeArtPlay[];
  art: WelcomeArtLookup;
  /** What `plays` are: the most-replayed maps, or the picked names' best plays. */
  kind: CardKind;
  /** Which list `plays` are (the kind with the picked names): when it changes, every card turns over. Defaults to the kind. */
  list?: string;
  stage: { width: number; height: number };
  reducedMotion: boolean;
  /** Hidden window or viewer on top: the cards hold still. */
  paused: boolean;
}


const RING_R = 12;
const RING_C = 2 * Math.PI * RING_R;
/** The arc never closes: a full share draws 86% of the circle, like the logo's trail. */
const RING_SWEEP = 0.86;
const RING_START_DEG = -230;
const round3 = (value: number) => String(Math.round(value * 1000) / 1000);

function CardRing({ rank, share }: { rank: number; share?: number }) {
  const gradient = `wl-ring-${useId().replace(/:/g, "")}`;
  const portion = share === undefined ? undefined : Math.min(1, Math.max(0, share)) * RING_SWEEP;
  const end = portion === undefined ? 0 : ((RING_START_DEG + 360 * portion) * Math.PI) / 180;
  return (
    <svg className="wl-card-ring" viewBox="0 0 34 34" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#ff5468" stopOpacity=".15" />
          <stop offset="1" stopColor="#ff7aa0" />
        </linearGradient>
      </defs>
      <circle cx="17" cy="17" r="16" fill="rgba(12,13,16,.74)" />
      <circle cx="17" cy="17" r={RING_R} fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="2.6" />
      {portion !== undefined && (
        <>
          <circle cx="17" cy="17" r={RING_R} fill="none" stroke={`url(#${gradient})`} strokeWidth="2.6" strokeLinecap="round"
            strokeDasharray={`${(RING_C * portion).toFixed(2)} ${RING_C.toFixed(2)}`} transform={`rotate(${RING_START_DEG} 17 17)`} />
          <circle cx={(17 + RING_R * Math.cos(end)).toFixed(2)} cy={(17 + RING_R * Math.sin(end)).toFixed(2)} r="2.4" fill="#fff" />
        </>
      )}
      <text x="17" y="20.2" textAnchor="middle" fontFamily={REWIND_FONTS.mono} fontSize="9" fontWeight="500" fill="#f5f4f1">{rank}</text>
    </svg>
  );
}

function CardFace({ side, card, kind }: { side: DeckSide; card?: WelcomeCard; kind: CardKind }) {
  if (!card) return <div className={`wl-face wl-face-${side} wl-empty`} />;
  const caption = cardCaption(card, kind);
  return (
    <div className={`wl-face wl-face-${side}`}>
      <div className="wl-card-art" style={{ backgroundImage: `url("${card.url}")` }}>
        <CardRing rank={card.rank} share={card.share} />
      </div>
      <div className="wl-card-cap">
        <span className="wl-card-title">{caption.title ?? ""}</span>
        {caption.value !== undefined && (
          <span className="wl-card-num"><span className="wl-card-value">{caption.value}</span><span className="wl-card-unit">{caption.unit}</span></span>
        )}
        {caption.detail && <span className="wl-card-detail">{caption.detail}</span>}
      </div>
    </div>
  );
}

/** Art not loaded yet: no record, or one still pending. */
const artLoading = (record: WelcomeArtLookup[string]) => !record || record.artworkPending === true;

/**
 * The welcome's right side: up to four of the player's maps as tilted ticket-stub cards in a fixed composition.
 * Cards keep their slots as the list refreshes (`stepDeck`): a shown card stays, with its picture, until a song worth
 * strictly more has loaded art and takes the weakest card's slot, one swap per `SWAP_GAP_MS`, that card alone turning
 * over. Each shown picture's link is retained while any face shows it, so it never goes blank. When the list changes
 * (a name picked or unpicked), every card turns over to the new list once it has art; while its art is still
 * loading the current face stays, and a new list with nothing to show leaves no cards. Reduced motion: no drift, tilt,
 * entrance or turn animation.
 */
export function WelcomeCards({ plays, art, kind, list, stage, reducedMotion, paused }: WelcomeCardsProps) {
  const { usable, loaded, failed } = useCardArt(plays, art);
  const candidates = useMemo(() => toCards(usable, kind), [usable, kind]);
  const deckRef = useRef<Deck | undefined>(undefined);
  const lastSwap = useRef(-Infinity);
  // When a waiting swap's timer fires: the step after it may swap.
  const [clock, setClock] = useState(0);
  const step = useMemo(() => {
    // A steady clock: setting the system clock back must not stall the swaps.
    const now = Math.max(performance.now(), clock);
    const next = stepDeck(deckRef.current, {
      kind, list, candidates, plays, loading: plays.some(play => artLoading(art[play.replayId])),
      failed: url => failed.has(url), loaded: url => loaded.has(url), swap: now - lastSwap.current >= SWAP_GAP_MS,
    });
    // A swap, or the cards appearing or turning to a new list: the next swap waits a whole gap, never landing mid-turn.
    if (next.swapped || next.deck.list !== deckRef.current?.list) lastSwap.current = now;
    deckRef.current = next.deck;
    return next;
  }, [kind, list, candidates, plays, art, failed, loaded, clock]);
  const deck = step.deck;

  useEffect(() => {
    if (!step.waiting) return undefined;
    const timer = window.setTimeout(() => setClock(performance.now()), Math.max(0, lastSwap.current + SWAP_GAP_MS - performance.now()));
    return () => window.clearTimeout(timer);
  }, [step]);

  // Every picture on either face keeps its link alive until no face shows it: only that picture, not the rest of the
  // Library snapshot it came from.
  const pins = useRef(new Map<string, () => void>());
  useLayoutEffect(() => {
    const showing = new Map<string, WelcomeCard>();
    for (const slot of deck.slots)
      for (const face of [slot.front, slot.back]) if (face.card?.source) showing.set(face.card.url, face.card);
    for (const [url, card] of showing) {
      if (pins.current.has(url)) continue;
      const own = selectLibraryPassiveResourceSnapshot(card.source as Readonly<Record<string, LibraryPassiveDisplayResource | undefined>>,
        [card.play.replayId]);
      pins.current.set(url, retainLibraryPassiveResourceSnapshot(own));
    }
    for (const [url, release] of pins.current)
      if (!showing.has(url)) { release(); pins.current.delete(url); }
  }, [deck]);
  useLayoutEffect(() => () => {
    for (const release of pins.current.values()) release();
    pins.current.clear();
  }, []);

  const deckElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reducedMotion || paused) return undefined;
    const follow = (event: MouseEvent) => {
      deckElement.current?.style.setProperty("--tilt-x", round3(event.clientX / window.innerWidth - 0.5));
      deckElement.current?.style.setProperty("--tilt-y", round3(event.clientY / window.innerHeight - 0.5));
    };
    window.addEventListener("pointermove", follow);
    return () => window.removeEventListener("pointermove", follow);
  }, [reducedMotion, paused]);

  const scale = cardAreaScale(stage);
  if (scale === undefined || !deck.slots.some(slot => slot[slot.up].card)) return null;
  const left = CARD_AREA.left + Math.max(0, (stage.width - CARD_AREA.left - CARD_AREA.width * scale) / 2);
  const top = Math.max(0, (stage.height - CARD_AREA.height * scale) / 2);
  const className = ["wl-cards", reducedMotion && "wl-still", paused && "wl-paused"].filter(Boolean).join(" ");

  return (
    <div className={className} aria-hidden="true"
      style={{ left, top, width: CARD_AREA.width, height: CARD_AREA.height, transform: `scale(${scale})` }}>
      <div className="wl-deck" ref={deckElement}>
        {CARD_SLOTS.map((slot, index) => {
          const faces = deck.slots[index], front = faces.front.card, back = faces.back.card;
          if (!front && !back) return null;
          const style = {
            "--x": `${slot.left}px`, "--y": `${slot.top}px`, "--w": `${slot.width}px`, "--rx": `${slot.rx}deg`,
            "--ry": `${slot.ry}deg`, "--rz": `${slot.rz}deg`, "--z": `${slot.z}px`, "--i": index,
          } as CSSProperties;
          return (
            <figure key={index} className="wl-card" style={style}>
              <div className="wl-card-float" style={{ animationDelay: slot.drift }}>
                <div className="wl-card-turn" data-face={faces.up}>
                  <CardFace side="front" card={front} kind={faces.front.kind} />
                  <CardFace side="back" card={back} kind={faces.back.kind} />
                </div>
              </div>
            </figure>
          );
        })}
      </div>
    </div>
  );
}
