import { songKey, type ShownPlay, type WelcomeArtPlay } from "./WelcomeArt";

/** What the cards show: the most-replayed maps here, or the picked names' best plays. */
export type CardKind = "most-replayed" | "best";

export interface WelcomeCard {
  key: string;
  play: WelcomeArtPlay;
  url: string;
  /** 1–4, the card's place in the current list. */
  rank: number;
  /** The card's value against card 1's (replay count or PP), for the rank ring's arc. Absent without both values. */
  share?: number;
}

export interface CardSlot { left: number; top: number; width: number; rx: number; ry: number; rz: number; z: number; drift: string }

/** The fixed composition from the approved prototype, in px and degrees within the card area at the 1456×786 stage. */
export const CARD_SLOTS: readonly CardSlot[] = [
  { left: 150, top: 196, width: 400, rx: 9, ry: -26, rz: -4, z: 60, drift: "0s" },
  { left: 540, top: 70, width: 236, rx: 12, ry: -34, rz: 5, z: -170, drift: "-3s" },
  { left: 372, top: 478, width: 280, rx: 7, ry: -18, rz: 3, z: 40, drift: "-5.5s" },
  { left: 40, top: 520, width: 228, rx: 10, ry: -36, rz: -7, z: -130, drift: "-2s" },
];
/** The area right of the names column that holds the cards, at the 1456×786 stage. */
export const CARD_AREA = { left: 640, width: 816, height: 786 } as const;
const MIN_ROOM = 480;
const MAX_SCALE = 1.25;

const fmt = (value: number) => value.toLocaleString("en-US");
const valueOf = (play: WelcomeArtPlay, kind: CardKind) => (kind === "best" ? play.pp : play.replayCount);

/** How much to scale the card area for this stage; undefined when there's no room right of the column. */
export function cardAreaScale(stage: { width: number; height: number }): number | undefined {
  const room = stage.width - CARD_AREA.left;
  if (room < MIN_ROOM) return undefined;
  return Math.min(room / CARD_AREA.width, stage.height / CARD_AREA.height, MAX_SCALE);
}

/** The first four usable maps, ranked, each arc sized against card 1. */
export function rankCards(shown: ShownPlay[], kind: CardKind): WelcomeCard[] {
  const top = shown.slice(0, CARD_SLOTS.length);
  const first = top[0] ? valueOf(top[0].play, kind) : undefined;
  return top.map((item, index) => {
    const own = valueOf(item.play, kind);
    const share = own !== undefined && first ? own / first : undefined;
    return { key: songKey(item.play), play: item.play, url: item.url, rank: index + 1, ...(share === undefined ? {} : { share }) };
  });
}

/**
 * Four slots. A card still in the list keeps its slot (with its new rank and numbers); slots left empty take the
 * remaining cards in order. While the first scan fills the list, nothing reshuffles.
 */
export function placeCards(previous: readonly (WelcomeCard | undefined)[], next: WelcomeCard[]): (WelcomeCard | undefined)[] {
  const kept = CARD_SLOTS.map((_, index) => {
    const before = previous[index];
    return before ? next.find(card => card.key === before.key) : undefined;
  });
  const rest = next.filter(card => !kept.some(slot => slot?.key === card.key));
  return kept.map(slot => slot ?? rest.shift());
}

export interface CardCaption { title?: string; detail?: string; value?: string; unit?: string }

/** Title (or the artist), difficulty (and the player for best plays), and the replay count or PP. Missing parts drop out. */
export function cardCaption(card: WelcomeCard, kind: CardKind): CardCaption {
  const { play } = card;
  const caption: CardCaption = {};
  const title = play.title || play.artist;
  if (title) caption.title = title;
  const detail = (kind === "best" ? [play.difficulty, play.player] : [play.difficulty]).filter(Boolean).join(" · ");
  if (detail) caption.detail = detail;
  const value = valueOf(play, kind);
  if (value !== undefined) {
    caption.value = fmt(kind === "best" ? Math.round(value) : value);
    caption.unit = kind === "best" ? "pp" : value === 1 ? "replay" : "replays";
  }
  return caption;
}
