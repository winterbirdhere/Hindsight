import type { EndScreenScore } from "./end-screen-score";
import { LazerAccuracyCounter } from "../../../../../../../../libs/osu/core/src/gameplay/LazerAccuracy";
export { STABLE_MOD_ORDER } from "./end-screen-score";

export const MOD_FILE: Readonly<Record<string, string>> = {
  HD: "hidden",
  HR: "hardrock",
  DT: "doubletime",
  NC: "nightcore",
  FL: "flashlight",
  EZ: "easy",
  HT: "halftime",
  NF: "nofail",
  SD: "suddendeath",
  PF: "perfect",
  SO: "spunout",
  RX: "relax",
  AP: "relax2",
};
export const DIFF_BG: readonly (readonly [number, string])[] = [
  [0.1, "#4290FB"],
  [1.25, "#4FC0FF"],
  [2, "#4FFFD5"],
  [2.5, "#7CFF4F"],
  [3.3, "#F6F05C"],
  [4.2, "#FF8068"],
  [4.9, "#FF4E6F"],
  [5.8, "#C645B8"],
  [6.7, "#6563DE"],
  [7.7, "#18158E"],
  [9, "#000000"],
];
export const DIFF_TEXT: readonly (readonly [number, string])[] = [
  [9, "#F6F05C"],
  [9.9, "#FF8068"],
  [10.6, "#FF4E6F"],
  [11.5, "#C645B8"],
  [12.4, "#6563DE"],
];
export const LZ_STARS: readonly (readonly [number, string])[] = [
  [0.1, "#aaaaaa"],
  [0.1, "#4290fb"],
  [1.25, "#4fc0ff"],
  [2, "#4fffd5"],
  [2.5, "#7cff4f"],
  [3.3, "#f6f05c"],
  [4.2, "#ff8068"],
  [4.9, "#ff4e6f"],
  [5.8, "#c645b8"],
  [6.7, "#6563de"],
  [7.7, "#18158e"],
  [9, "#000000"],
];
export const LZ_MOD_TEX: Readonly<Record<string, string>> = {
  HD: "hidden",
  HR: "hard-rock",
  DT: "double-time",
  NC: "nightcore",
  HT: "half-time",
  DC: "daycore",
  EZ: "easy",
  NF: "no-fail",
  SD: "sudden-death",
  PF: "perfect",
  FL: "flashlight",
  SO: "spun-out",
  RX: "relax",
  AP: "autopilot",
  TD: "touch-device",
  CL: "classic",
  MR: "mirror",
  DA: "difficulty-adjust",
  BL: "blinds",
  ST: "strict-tracking",
  AC: "accuracy-challenge",
  TP: "target-practice",
  TC: "traceable",
  FI: "fade-in",
  CN: "cinema",
  AT: "autoplay",
  SV2: "score-v2",
};

const rgb = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));

function sampleDiff(stops: readonly (readonly [number, string])[], rating: number): string {
  if (rating <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [end, right] = stops[i];
    if (rating > end) continue;
    const [start, left] = stops[i - 1];
    const t = (rating - start) / (end - start);
    const b = rgb(right);
    const colour = rgb(left).map((v, k) => Math.round((v ** 2.2 + t * (b[k] ** 2.2 - v ** 2.2)) ** (1 / 2.2)));
    return "rgb(" + colour.join(", ") + ")";
  }
  return stops[stops.length - 1][1];
}

export const diffColour = (r: number) => (r < 0.1 ? "#AAAAAA" : r >= 9 ? "#000000" : sampleDiff(DIFF_BG, r));
export const diffTextColour = (r: number) => (r < 6.5 ? "#000000" : r < 9 ? "#F6F05C" : sampleDiff(DIFF_TEXT, r));

export function lazerStarColour(stars: number): string {
  const rounded = Math.round(stars * 100) / 100;
  if (rounded < 0.1) return "#aaaaaa";
  for (let i = 2; i < LZ_STARS.length; i++) {
    const [end, to] = LZ_STARS[i];
    if (rounded > end) continue;
    const [start, from] = LZ_STARS[i - 1];
    const amount = (rounded - start) / (end - start);
    const b = rgb(to);
    return (
      "rgb(" +
      rgb(from)
        .map((v, k) => Math.round(v + (b[k] - v) * amount))
        .join(",") +
      ")"
    );
  }
  return "#000000";
}

type Stable = NonNullable<EndScreenScore["stable"]>;
type Lazer = NonNullable<EndScreenScore["lazer"]>;

export function stableAccuracy(s: Stable): number {
  return (300 * s.n300 + 100 * s.n100 + 50 * s.n50) / (300 * (s.n300 + s.n100 + s.n50 + s.miss));
}

export function lazerAccuracy(z: Lazer): number {
  const opportunities =
    z.great + z.ok + z.meh + z.miss + (z.tick?.[1] ?? 0) + (z.smallTick?.[1] ?? 0) + (z.tail?.[1] ?? 0);
  if (z.accuracyUnavailable || !opportunities) return NaN;
  const counter = new LazerAccuracyCounter();
  counter.add("GREAT", z.great);
  counter.add("OK", z.ok);
  counter.add("MEH", z.meh);
  counter.add("MISS", z.miss);
  if (z.tick) {
    counter.add("LARGE_TICK_HIT", z.tick[0]);
    counter.add("LARGE_TICK_MISS", z.tick[1] - z.tick[0]);
  }
  if (z.smallTick) {
    counter.add("SMALL_TICK_HIT", z.smallTick[0]);
    counter.add("SMALL_TICK_MISS", z.smallTick[1] - z.smallTick[0]);
  }
  if (z.tail) {
    counter.add("SLIDER_TAIL_HIT", z.tail[0]);
    counter.add("IGNORE_MISS", z.tail[1] - z.tail[0]);
  }
  return counter.accuracy;
}

export type EndScreenGrade = "XH" | "X" | "SH" | "S" | "A" | "B" | "C" | "D" | "F";
export function stableGrade(c: EndScreenScore): EndScreenGrade | undefined {
  if (c.failedAtMs !== undefined) return "F";
  const s = c.stable;
  if (!s) return undefined;
  const n = s.n300 + s.n100 + s.n50 + s.miss;
  if (!n) return undefined;
  const r300 = s.n300 / n;
  const silver = c.mods.includes("HD") || c.mods.includes("FL");
  if (s.n300 === n) return silver ? "XH" : "X";
  if (r300 > 0.9 && s.n50 / n <= 0.01 && s.miss === 0) return silver ? "SH" : "S";
  if ((r300 > 0.8 && s.miss === 0) || r300 > 0.9) return "A";
  if ((r300 > 0.7 && s.miss === 0) || r300 > 0.8) return "B";
  return r300 > 0.6 ? "C" : "D";
}

const cardColours: Record<EndScreenGrade, string> = {
  XH: "#d9e1e8",
  SH: "#d9e1e8",
  X: "#ffd62d",
  S: "#ffd62d",
  A: "#88da20",
  B: "#4b7bff",
  C: "#b56cff",
  D: "#ff5a5a",
  F: "#c5cad3",
};
const lazerColours: Record<EndScreenGrade, string> = {
  X: "#de31ae",
  XH: "#de31ae",
  S: "#02b5c3",
  SH: "#02b5c3",
  A: "#88da20",
  B: "#e3b130",
  C: "#ff8e5d",
  D: "#ff5a5a",
  F: "#6b6b6b",
};
export const hindsightGradeColour = (g: string) => cardColours[g as EndScreenGrade] ?? "#c5cad3";
export const lazerRankColour = (g: string) => lazerColours[g as EndScreenGrade] ?? "#6b6b6b";

export function comboTier(c: EndScreenScore): "none" | "pfc" | "fc" {
  if (c.failedAtMs !== undefined) return "none";
  if (c.client === "stable") return c.stable?.perfect && c.stable.miss === 0 ? "pfc" : "none";
  const z = c.lazer;
  if (
    !z ||
    !Number.isFinite(z.combo) ||
    z.combo <= 0 ||
    z.great + z.ok + z.meh <= 0 ||
    (c.map.maxCombo !== undefined && (!Number.isFinite(c.map.maxCombo) || z.combo > c.map.maxCombo)) ||
    z.accuracyUnavailable ||
    z.miss ||
    (z.tick && z.tick[0] !== z.tick[1])
  )
    return "none";
  return z.combo === c.map.maxCombo ? "pfc" : "fc";
}
export const lazerClassicScore = (standardised: number, n: number) =>
  Math.round(((n ** 2 * 32.57 + 100000) * standardised) / 1_000_000);
export function lazerGauge(acc: number, rank: string): number {
  let t = acc;
  const halfGap = 1 / 360;
  for (const cut of [0.95, 0.9, 0.8, 0.7]) {
    if (Math.abs(cut - t) <= halfGap) {
      t = cut + (t >= cut ? halfGap : -halfGap);
      break;
    }
  }
  t = rank === "X" || rank === "XH" ? 1 : Math.min(1 - 0.01 - halfGap, t);
  return t < 1 && t >= 0.001 ? t - 0.001 : t;
}

export function stableDate(ms: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ms);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return (
    Number(values.day) +
    "/" +
    Number(values.month) +
    "/" +
    values.year +
    " " +
    values.hour +
    ":" +
    values.minute +
    ":" +
    values.second
  );
}
export function niceDate(ms: number, timeZone?: string): string {
  return new Date(ms).toLocaleString("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
export const secText = (seconds: number) => (Math.round(seconds * 100) % 10 ? seconds.toFixed(2) : seconds.toFixed(1));
