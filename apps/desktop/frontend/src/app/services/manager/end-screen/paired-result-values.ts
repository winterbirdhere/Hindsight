import { REWIND_COLORS as c } from "../../../styles/tokens";
import { accuracyText } from "../../../utils/client-accuracy";
import { formatStarRating } from "../../../utils/format-star-rating";
import { lazerAccuracy, niceDate, stableAccuracy } from "./end-screen-format";
import type { EndScreenScore } from "./end-screen-score";
import type { CardOptions } from "./hindsight-card";

type Comparison = NonNullable<CardOptions["comparison"]>;
const decimal = (n?: number) => n !== undefined && Number.isFinite(n) ? n.toFixed(1) : "—";
const count = (n?: number) => n !== undefined && Number.isFinite(n) ? n.toLocaleString("en-US") : "—";

function participant(play: EndScreenScore, id: "A" | "B", rate: number) {
  const { stable: s, lazer: z, recordedLazer, client, sliderErrors, playedAt } = play;
  const stable = client === "stable";
  const saved = stable ? s : z ?? recordedLazer;
  const accuracy = stable ? s && stableAccuracy(s) : z && lazerAccuracy(z);
  const date = playedAt !== undefined && Number.isFinite(new Date(playedAt).getTime())
    ? niceDate(playedAt).replace(", ", "   ·   ") : "";
  return {
    play, id, rate, date,
    stars: formatStarRating(play.map.stars),
    mods: [play.mods.filter(m => m !== "NM").join(" "), rate === 1 ? "" : rate + "×"].filter(Boolean).join("  "),
    score: count(saved?.score),
    caption: stable ? "Stable score" : "lazer score",
    sliderLabel: stable ? "Slider breaks" : "Slider ticks",
    sliderValue: count(stable ? sliderErrors?.breaks : sliderErrors?.ticks),
    ends: count(sliderErrors?.ends),
    accuracy: accuracy !== undefined && Number.isFinite(accuracy) ? accuracyText(accuracy, client) : "—",
    combo: count(saved?.combo), pp: decimal(play.pp), ur: decimal(play.ur),
    great: count(stable ? s?.n300 : z?.great), ok: count(stable ? s?.n100 : z?.ok),
    meh: count(stable ? s?.n50 : z?.meh), miss: count(stable ? s?.miss : z?.miss),
  };
}

const fields = [
  ["accuracy", "Accuracy", c.textSecondary, 350, 72, "%", 1],
  ["combo", "Max combo", c.textSecondary, 447, 47, "×", 1],
  ["pp", "PP", c.textSecondary, 525, 45, "", 1],
  ["ur", "UR", c.textSecondary, 603, 45, "", -1],
  ["great", "300", c.judgement300, 725, 45, "", 1],
  ["ok", "100", c.judgement100, 807, 45, "", -1],
  ["meh", "50", c.judgement50, 889, 45, "", -1],
  ["miss", "Miss", c.judgementMiss, 971, 45, "", -1],
] as const;

export function pairedResultValues(a: EndScreenScore, b: EndScreenScore, { rates, swapped }: Comparison) {
  const sides = [participant(a, "A", rates[0]), participant(b, "B", rates[1])];
  if (swapped) sides.reverse();
  const [left, right] = sides;
  const stars = left.stars === right.stars && left.stars !== "—" ? left.stars : undefined;
  // Stable UR uses map time, lazer UR uses real time. Keep incompatible clocks neutral.
  const sameClock = rates[0] === rates[1] && (rates[0] === 1 || a.client === b.client);
  const rows = fields.map(([key, label, color, y, size, unit, direction]) => {
    const values = [left[key], right[key]];
    // Rank only what viewers can actually see, including client-specific accuracy rounding.
    const [l, r] = values.map(value => Number(value.replace(/,/g, "")));
    const delta = key === "ur" && !sameClock ? 0 : (l - r) * direction;
    return { label, color, y, size, unit, values, best: delta > 0 ? 0 : delta < 0 ? 1 : undefined };
  });
  return { sides, rows, stars };
}
