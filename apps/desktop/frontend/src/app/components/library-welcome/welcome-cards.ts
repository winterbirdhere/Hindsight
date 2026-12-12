import { songKey, type UsablePlay, type WelcomeArtPlay } from "./WelcomeArt";

/** What the cards show: the most-replayed maps here, or the picked names' best plays. */
export type CardKind = "most-replayed" | "best";

export interface WelcomeCard {
  key: string;
  play: WelcomeArtPlay;
  url: string;
  /** The Library snapshot the picture's link came from: retained while the card shows, so the link stays alive. */
  source?: object;
  /** 1–4, the card's place among the cards showing. */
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

/** At most one card swaps per this long, so the deck changes calmly while the first scan fills it. */
export const SWAP_GAP_MS = 6000;

/** Usable plays as cards, in list order, each with its picture's source snapshot. Ranks are provisional: `stepDeck` ranks what shows. */
export function toCards(usable: readonly UsablePlay[], kind: CardKind): WelcomeCard[] {
  const first = usable[0] ? valueOf(usable[0].play, kind) : undefined;
  return usable.map((item, index) => {
    const own = valueOf(item.play, kind);
    const share = own !== undefined && first ? own / first : undefined;
    return { key: songKey(item.play), play: item.play, url: item.url, source: item.source, rank: index + 1, ...(share === undefined ? {} : { share }) };
  });
}

export type DeckSide = "front" | "back";
/** One side of a card slot: which list it belongs to (for its caption), and its card, if any. */
export interface DeckFace { kind: CardKind; card?: WelcomeCard }
/** A card slot turns over on its own: `up` is the side showing. */
export interface DeckSlot { up: DeckSide; front: DeckFace; back: DeckFace }
/** The four slots, and which list the showing sides belong to. */
export interface Deck { kind: CardKind; list: string; slots: DeckSlot[] }
export interface DeckInput {
  kind: CardKind;
  /** Which list this is, such as the kind with the picked names: when it changes every slot turns over. Defaults to the kind. */
  list?: string;
  /** The current list's plays with usable art, one per song, in list order. */
  candidates: WelcomeCard[];
  /** The whole current list, for kept cards' numbers. */
  plays: readonly WelcomeArtPlay[];
  /** The current list still has art loading (a new kind waits for it before turning). */
  loading: boolean;
  failed: (url: string) => boolean;
  loaded: (url: string) => boolean;
  /** A swap is allowed now (`SWAP_GAP_MS` since the last). */
  swap: boolean;
}
/** The next deck; `swapped` when a card swapped in, `waiting` when one is due but not allowed yet. */
export interface DeckStep { deck: Deck; swapped: boolean; waiting: boolean }

const other = (side: DeckSide): DeckSide => (side === "front" ? "back" : "front");
const low = (value: number | undefined) => value ?? -Infinity;
const upCard = (slot: DeckSlot) => slot[slot.up].card;
const withUp = (slot: DeckSlot, face: DeckFace): DeckSlot => ({ ...slot, [slot.up]: face });
const turned = (slot: DeckSlot, face: DeckFace): DeckSlot => ({ ...slot, up: other(slot.up), [other(slot.up)]: face });

/** A kept card's number, from the same replay, or (most-replayed) the same song and difficulty. Its picture stays. */
function refreshed(card: WelcomeCard, { kind, plays }: DeckInput): WelcomeCard {
  const same = plays.find(play => play.replayId === card.play.replayId) ?? (kind !== "most-replayed" ? undefined
    // The same map: another mapset of the song may share the difficulty's name, so the song is only a fallback.
    : card.play.mapIdentity ? plays.find(play => play.mapIdentity === card.play.mapIdentity)
    : plays.find(play => songKey(play) === card.key && play.difficulty === card.play.difficulty));
  if (!same) return card;
  if (kind === "best") return same.pp === card.play.pp ? card : { ...card, play: { ...card.play, pp: same.pp } };
  return same.replayCount === card.play.replayCount ? card : { ...card, play: { ...card.play, replayCount: same.replayCount } };
}

/** Ranks the showing cards by value, missing values last and ties in slot order; each arc is sized against the first. */
function ranked(slots: DeckSlot[], kind: CardKind): DeckSlot[] {
  const order = slots.flatMap((slot, index) => {
    const card = upCard(slot);
    return card ? [{ index, value: valueOf(card.play, kind) }] : [];
  }).sort((x, y) => (low(y.value) > low(x.value) ? 1 : low(y.value) < low(x.value) ? -1 : 0) || x.index - y.index);
  const top = order[0]?.value;
  const ranks = new Map(order.map((entry, position) => [entry.index, position + 1]));
  return slots.map((slot, index) => {
    const card = upCard(slot);
    if (!card) return slot;
    const own = valueOf(card.play, kind);
    const share = own !== undefined && top ? own / top : undefined;
    const rank = ranks.get(index) ?? card.rank;
    if (rank === card.rank && share === card.share) return slot;
    const next: WelcomeCard = { ...card, rank };
    if (share === undefined) delete next.share;
    else next.share = share;
    return withUp(slot, { ...slot[slot.up], card: next });
  });
}

/** With every slot full: the weakest card's slot and the first loaded song worth strictly more, if there is one. */
function dueSwap(slots: DeckSlot[], { kind, candidates, loaded }: DeckInput): { weakest: number; newcomer: WelcomeCard } | undefined {
  const shown = slots.map(upCard);
  if (shown.some(card => !card)) return undefined;
  // The lowest value is weakest; a tie goes to the later slot.
  const values = shown.map(card => low(card && valueOf(card.play, kind)));
  let weakest = 0;
  values.forEach((value, index) => { if (value <= values[weakest]) weakest = index; });
  const floor = values[weakest];
  const keys = new Set(shown.flatMap(card => card?.key ?? []));
  const newcomer = candidates.find(card => {
    const value = valueOf(card.play, kind);
    return !keys.has(card.key) && loaded(card.url) && value !== undefined && value > floor;
  });
  return newcomer ? { weakest, newcomer } : undefined;
}

/**
 * The deck after the list changed. A new list (a new kind, or other picked names) turns every slot over (once it has art, or nothing loading). Within
 * a list a shown card stays, with its picture, until its own picture fails; empty slots fill in list order; and once
 * the deck is full, the first loaded song worth strictly more than the weakest card swaps into that card's slot, one
 * per step and only when `swap` allows. Nothing reshuffles.
 */
export function stepDeck(previous: Deck | undefined, input: DeckInput): DeckStep {
  const { kind, candidates } = input, list = input.list ?? kind;
  if (!previous) {
    const slots = CARD_SLOTS.map((_, index): DeckSlot => ({ up: "front", front: { kind, card: candidates[index] }, back: { kind } }));
    return { deck: { kind, list, slots: ranked(slots, kind) }, swapped: false, waiting: false };
  }
  if (list !== previous.list) {
    if (!candidates.length && input.loading) return { deck: previous, swapped: false, waiting: false };
    const slots = previous.slots.map((slot, index) => turned(slot, { kind, card: candidates[index] }));
    return { deck: { kind, list, slots: ranked(slots, kind) }, swapped: false, waiting: false };
  }
  let slots = previous.slots.map(slot => {
    const card = upCard(slot);
    if (!card) return slot;
    if (input.failed(card.url)) return withUp(slot, { kind: slot[slot.up].kind });
    const next = refreshed(card, input);
    return next === card ? slot : withUp(slot, { ...slot[slot.up], card: next });
  });
  const showing = new Set(slots.flatMap(slot => upCard(slot)?.key ?? []));
  const rest = candidates.filter(card => !showing.has(card.key));
  slots = slots.map(slot => {
    if (upCard(slot)) return slot;
    const next = rest.shift();
    return next ? withUp(slot, { kind, card: next }) : slot;
  });
  let swapped = false;
  let due = dueSwap(slots, input);
  if (due && input.swap) {
    const { weakest, newcomer } = due;
    slots = slots.map((slot, index) => (index === weakest ? turned(slot, { kind, card: newcomer }) : slot));
    swapped = true;
    // Another song may already be due: say so, so the next swap comes after the gap.
    due = dueSwap(slots, input);
  }
  const waiting = due !== undefined;
  return { deck: { kind, list, slots: ranked(slots, kind) }, swapped, waiting };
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
