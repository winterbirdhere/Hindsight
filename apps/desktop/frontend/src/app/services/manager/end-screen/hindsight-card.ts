import { imageSize, radial, drawEndScreenBackground } from "./end-screen-background";
import { REWIND_COLORS as c, REWIND_FONTS } from "../../../styles/tokens";
import type { FontMeasure } from "../clip-side-panel-canvas";
import type { EndScreenScore } from "./end-screen-score";
import {
  comboTier,
  diffColour,
  diffTextColour,
  hindsightGradeColour,
  lazerAccuracy,
  niceDate,
  stableAccuracy,
  stableGrade,
} from "./end-screen-format";
import { expo, out3, seg } from "./end-screen-motion";
import { CARD_NUMERIC_FAMILY } from "./hindsight-card-assets";
import { accuracyPercent } from "../../../utils/client-accuracy";
import { formatStarRating } from "../../../utils/format-star-rating";

export interface CardOptions {
  comparison?: {
    secondary: EndScreenScore | { perfect: true; maxCombo?: number; pp?: number };
    swapped: boolean;
    rates: readonly [number, number];
  };
  modIcon?: (acronym: string) => CanvasImageSource | undefined;
}
export interface EndScreenPart {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  font?: string;
  colour?: string;
}
interface Motion {
  opacity: number;
  dy?: number;
  value?: number;
}
interface TextStyle {
  font: string;
  tracking: number;
  colour: string;
}
interface Paint extends EndScreenPart {
  type: "text" | "rect" | "badge" | "star" | "mod" | "chip" | "outline";
  opacity: number;
  baseline?: number;
  tracking?: number;
  gradient?: boolean;
  image?: CanvasImageSource;
}
export interface HindsightCardLayout {
  parts: EndScreenPart[];
  title: string;
  titleSize: number;
  u: number;
  paint: Paint[];
  measure: FontMeasure;
}

const WIDTH = 1920,
  HEIGHT = 1080,
  LEFT = 136,
  COLUMN = 1060,
  RIGHT = 1808;
const integerFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const decimalFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (n: number | undefined, scale: number, digits = 0) =>
  n !== undefined && Number.isFinite(n) ? (digits ? decimalFormat : integerFormat).format(n * scale) : "—";
// Blink stores layout geometry in sixty-fourths of a CSS pixel.
const px = (n: number) => Math.floor(n * 64 + 1e-7) / 64;
const gap = (v: number) => Math.round(v * 10) / 10;
const ui = (
  weight: number,
  size: number,
  colour: string = c.textPrimary,
  tracking = 0,
  tabular = false,
): TextStyle => ({
  font: `${weight} ${size}px ${tabular ? '"' + CARD_NUMERIC_FAMILY + '", ' : ""}${REWIND_FONTS.ui}`,
  tracking,
  colour,
});
const mono = (weight: number, size: number, colour: string = c.textPrimary, tracking = 0): TextStyle => ({
  font: `${weight} ${size}px ${REWIND_FONTS.mono}`,
  tracking,
  colour,
});

export function createCardFontMeasure(ctx: CanvasRenderingContext2D): FontMeasure {
  const cache = new Map<string, ReturnType<FontMeasure>>();
  return (font, text) => {
    const key = font + "\n" + (text ?? "");
    const cached = cache.get(key);
    if (cached) return cached;
    ctx.font = font;
    if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0px";
    const m = ctx.measureText(text ?? "0");
    const size = Number(/([\d.]+)px/.exec(font)?.[1]);
    const result = {
      width: text === undefined ? 0 : m.width,
      ascent: Number.isFinite(m.fontBoundingBoxAscent) ? m.fontBoundingBoxAscent : 0.8 * size,
      descent: Number.isFinite(m.fontBoundingBoxDescent) ? m.fontBoundingBoxDescent : 0.2 * size,
    };
    cache.set(key, result);
    return result;
  };
}

export function hindsightCardMotion(u: number): Record<string, Motion> {
  const ease = (a: number, b: number) => out3(seg(u, a, b));
  const rise = (a: number, b: number, distance: number) => {
    const opacity = ease(a, b);
    return { opacity, dy: gap(distance * (1 - opacity)) };
  };
  const count = expo(seg(u, 0.6, 1.7));
  const result: Record<string, Motion> = {
    shade: { opacity: ease(0, 0.6) },
    map: rise(0.3, 0.8, 14),
    status: { opacity: ease(0.55, 0.9) },
    grade: rise(0.5, 1.05, 18),
    accuracy: { opacity: ease(0.6, 1), value: count },
    pp: { opacity: ease(0.72, 1.12), value: count },
    stats: { opacity: ease(0.95, 1.35), value: expo(seg(u, 0.95, 1.8)) },
    divider: { opacity: ease(1.1, 1.5), value: 0.16 * ease(1.1, 1.5) },
    footer: { opacity: ease(1.45, 1.95) },
  };
  for (let i = 0; i < 6; i++) {
    const delay = 0.07 * i;
    result["judge-" + i] = { opacity: ease(1.15 + delay, 1.5 + delay), value: expo(seg(u, 1.15 + delay, 1.9 + delay)) };
  }
  return result;
}

/** Element boxes for parity and paint commands share one set of metrics. Text boxes follow CSS inline ranges. */
class CardFrame {
  readonly parts: EndScreenPart[] = [];
  readonly paint: Paint[] = [];
  constructor(readonly measure: FontMeasure) {}

  width(text: string, style: TextStyle) {
    return this.measure(style.font, text).width + Array.from(text).length * style.tracking;
  }
  height(style: TextStyle) {
    const { ascent, descent } = this.measure(style.font);
    return ascent + descent;
  }
  offset(style: TextStyle, height = this.height(style)) {
    const { ascent, descent } = this.measure(style.font);
    return Math.floor((height - ascent - descent) / 2 + ascent);
  }
  box(name: string, x: number, y: number, w: number, h: number, text?: string) {
    const part = { name, x, y, w, h, text };
    this.parts.push(part);
    return part;
  }
  text(name: string, text: string, x: number, baseline: number, style: TextStyle, opacity: number, gradient = false) {
    const { ascent, descent } = this.measure(style.font);
    const run = {
      name,
      text,
      x,
      y: baseline - ascent,
      w: this.width(text, style),
      h: ascent + descent,
      font: style.font,
      colour: style.colour,
      tracking: style.tracking,
      baseline,
      opacity,
      gradient,
    };
    this.parts.push(run);
    this.paint.push({ ...run, type: "text" });
    return run.w;
  }
  shape(type: Paint["type"], part: EndScreenPart, colour: string, opacity: number, image?: CanvasImageSource) {
    this.paint.push({ ...part, type, colour, opacity, image });
  }
}

function ellipsize(full: string, available: number, width: (text: string) => number, atWord = false) {
  if (width(full) <= available) return full;
  const chars = Array.from(full);
  let lo = 0,
    hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (width(chars.slice(0, mid).join("").trimEnd() + "…") <= available) lo = mid;
    else hi = mid - 1;
  }
  let cut = chars.slice(0, lo).join("").trimEnd();
  if (atWord) {
    const sp = cut.lastIndexOf(" ");
    if (sp >= 0 && sp > cut.length - 12) cut = cut.slice(0, sp);
    cut = cut.replace(/[\s([{\-–—:·,]+$/u, "");
  }
  return cut + "…";
}

function measureTitle(frame: CardFrame, text: string, size: number, star: string | undefined) {
  const style = ui(500, size, c.textPrimary, -0.025 * size);
  const b = 0.5758 * size;
  const starStyle = ui(600, b, c.textPrimary, -0.01 * b, true);
  const badgeHeight = px(1.526 * b),
    icon = px(0.895 * b);
  const badgeMargin = px(0.684 * b),
    padLeft = px(0.421 * b),
    iconGap = px(0.211 * b);
  const badgeWidth = star === undefined ? 0 : padLeft + icon + iconGap + frame.width(star, starStyle) + px(0.579 * b);
  const textWidth = frame.width(text, style);
  return {
    style,
    starStyle,
    b,
    icon,
    padLeft,
    iconGap,
    badgeHeight,
    badgeWidth,
    textWidth,
    badgeMargin,
    width: textWidth + (star === undefined ? 0 : badgeMargin + badgeWidth),
  };
}

function mapBlock(frame: CardFrame, score: EndScreenScore, options: CardOptions, motion: Motion) {
  const { map } = score,
    { opacity } = motion,
    top = 118 + (motion.dy ?? 0);
  const artistStyle = ui(400, 32, c.textSecondary),
    artistHeight = px(32 * 1.2);
  frame.box("artist", LEFT, top, COLUMN, artistHeight, map.artist);
  frame.text(
    "artist-text",
    ellipsize(map.artist, COLUMN, (t) => frame.width(t, artistStyle)),
    LEFT,
    top + frame.offset(artistStyle, artistHeight),
    artistStyle,
    opacity,
  );
  const titleY = top + artistHeight - 2;
  const star = map.stars === undefined ? undefined : formatStarRating(map.stars);
  let titleSize = 66,
    title = map.title;
  const natural = measureTitle(frame, title, 66, star);
  if (Math.round(natural.width) > COLUMN) {
    titleSize = Math.max(50, Math.floor(((66 * COLUMN) / Math.round(natural.width)) * 2) / 2);
    while (titleSize > 50 && Math.round(measureTitle(frame, title, titleSize, star).width) > COLUMN) titleSize -= 0.5;
    title = ellipsize(title, COLUMN + 0.499, (t) => measureTitle(frame, t, titleSize, star).width, true);
  }
  const fit = measureTitle(frame, title, titleSize, star);
  frame.box("title-box", LEFT, titleY, COLUMN, 84);
  const titleBaseline = titleY + 6 + frame.offset(fit.style, 70);
  frame.text("title", title, LEFT, titleBaseline, fit.style, opacity);
  if (star !== undefined && map.stars !== undefined) {
    const badgeX = LEFT + fit.textWidth + fit.badgeMargin;
    const badgeY = titleBaseline - px(0.171 * fit.b) - (fit.badgeHeight + fit.icon) / 2;
    const badge = frame.box("star-badge", badgeX, badgeY, fit.badgeWidth, fit.badgeHeight, star);
    const ink = diffTextColour(map.stars);
    frame.shape("badge", badge, diffColour(map.stars), opacity);
    frame.shape(
      "star",
      frame.box("star", badgeX + fit.padLeft, badgeY + (badge.h - fit.icon) / 2, fit.icon, fit.icon),
      ink,
      opacity,
    );
    const baseline = badgeY + (badge.h - fit.b) / 2 + frame.offset(fit.starStyle, fit.b);
    frame.text(
      "star-number",
      star,
      badgeX + fit.padLeft + fit.icon + fit.iconGap,
      baseline,
      { ...fit.starStyle, colour: ink },
      opacity,
    );
  }
  const diffY = titleY + 84 - 8 + 14,
    d = ui(400, 32, c.textBright),
    by = ui(400, 26, c.textTertiary);
  const images = score.mods.flatMap((acronym) => {
    const image = options.modIcon?.(acronym);
    return image ? [{ acronym, image }] : [];
  });
  const iconWidth = (40 * 30) / 23;
  const modWidth = images.length ? iconWidth * images.length + 8 * (images.length - 1) + 24 : 0;
  const author = ellipsize("mapped by " + map.creator, COLUMN / 2, t => frame.width(t, by)),
    authorWidth = frame.width(author, by);
  const available = Math.max(0, COLUMN - 18 - authorWidth - modWidth);
  const version = ellipsize("[" + map.version + "]", available, (t) => frame.width(t, d));
  const versionWidth = Math.min(available, frame.width(version, d));
  const h = Math.max(artistHeight, frame.height(by), images.length ? 40 : 0);
  const diffTextY = diffY + (h - artistHeight) / 2;
  frame.box("difficulty", LEFT, diffTextY, versionWidth, artistHeight, version);
  if (available > 0)
    frame.text("difficulty-text", version, LEFT, diffTextY + frame.offset(d, artistHeight), d, opacity);
  const authorX = LEFT + versionWidth + 18,
    authorY = diffY + (h - frame.height(by)) / 2;
  frame.box("mapper", authorX, authorY, authorWidth, frame.height(by), author);
  frame.text("mapper-text", author, authorX, authorY + frame.offset(by), by, opacity);
  images.forEach(({ acronym, image }, i) => {
    const box = frame.box(
      "mod-" + acronym,
      authorX + authorWidth + 24 + i * (iconWidth + 8),
      diffY + (h - 40) / 2,
      iconWidth,
      40,
    );
    frame.shape("mod", box, "", opacity, image);
  });
  frame.box("map", LEFT, top, COLUMN, diffY + h - top);
  return { title, titleSize, bottom: diffY + h - (motion.dy ?? 0) };
}

function resultValues(score: EndScreenScore) {
  const grade =
    score.failedAtMs !== undefined ? "F" : score.client === "stable" ? stableGrade(score) : score.lazer?.rank ?? score.recordedLazer?.rank;
  const gradeText = grade === "SH" ? "S" : grade === "XH" || grade === "X" ? "SS" : grade || "—";
  const accuracy =
    score.client === "stable" && score.stable
      ? stableAccuracy(score.stable)
      : score.client === "lazer" && score.lazer
      ? lazerAccuracy(score.lazer)
      : undefined;
  return { grade, gradeText, accuracy: accuracy && accuracyPercent(accuracy, score.client) / 100 };
}

function heroBlock(frame: CardFrame, score: EndScreenScore, top: number, motion: Record<string, Motion>) {
  if (score.failedAtMs !== undefined) {
    const time = Math.max(0, Math.floor(score.failedAtMs / 1000));
    const status = "Failed at " + Math.floor(time / 60) + ":" + String(time % 60).padStart(2, "0");
    const style = ui(500, 30, c.judgementMiss);
    top += 30;
    frame.box("status", LEFT, top, COLUMN, frame.height(style), status);
    frame.text("status-text", status, LEFT, top + frame.offset(style), style, motion.status.opacity);
    top += frame.height(style);
  }
  top += 58;
  const { grade, gradeText, accuracy } = resultValues(score);
  const gradeStyle = ui(600, 288, hindsightGradeColour(grade ?? ""), -0.06 * 288);
  const gradeHeight = px(0.74 * 288),
    gradeWidth = frame.width(gradeText, gradeStyle);
  const baseline = top + frame.offset(gradeStyle, gradeHeight);
  const gradeDy = motion.grade.dy ?? 0;
  frame.parts.push({
    name: "grade",
    x: LEFT,
    y: top + gradeDy,
    w: gradeWidth,
    h: gradeHeight,
    text: gradeText,
    colour: gradeStyle.colour,
    font: gradeStyle.font,
  });
  frame.text("grade-text", gradeText, LEFT, baseline + gradeDy, gradeStyle, motion.grade.opacity);
  const big = ui(300, 138, c.white, -0.04 * 138, true),
    readHeight = px(0.8 * 138);
  const readY = baseline - frame.offset(big, readHeight);
  let x = LEFT + gradeWidth + 54;
  function read(
    name: "accuracy" | "pp",
    value: number | undefined,
    unit: string,
    unitStyle: TextStyle,
    unitGap: number,
    places: number,
  ) {
    const opacity = motion[name].opacity;
    const number = fmt(value, motion[name].value ?? 0, places);
    const unitWidth = frame.width(unit, unitStyle),
      numberWidth = frame.width(number, big);
    const width = 104 + numberWidth + unitGap + unitWidth;
    frame.box("read-" + name, x, readY, width, readHeight);
    frame.shape("rect", frame.box("divider-" + name, x, readY - 105, 1, 213), c.statDivider, opacity);
    frame.text(name, number, x + 52, baseline, big, opacity);
    frame.text(name + "-unit", unit, x + 52 + numberWidth + unitGap, baseline, unitStyle, opacity);
    x += width;
  }
  read(
    "accuracy",
    accuracy === undefined ? undefined : 100 * accuracy,
    "%",
    ui(300, 66, c.textSecondary, -0.02 * 66),
    6,
    2,
  );
  if (score.pp !== undefined && score.failedAtMs === undefined)
    read("pp", score.pp, "pp", mono(400, 34, c.textSecondary), 12, 0);
  const bottom = Math.max(top + gradeHeight, readY + readHeight);
  frame.box("hero", LEFT, top, COLUMN, bottom - top);
  return bottom;
}

function statsBlock(frame: CardFrame, score: EndScreenScore, top: number, motion: Motion) {
  const sc = score.client === "stable" ? score.stable : score.lazer ?? score.recordedLazer;
  const labelStyle = mono(500, 18, c.textTertiary, 18 * 0.08),
    valueStyle = mono(500, 46);
  const suffixStyle = mono(400, 30, c.textDim);
  const labelHeight = frame.height(labelStyle),
    valueY = top + labelHeight + 10;
  const baseline = valueY + frame.offset(valueStyle, 46),
    height = valueY + 46 - top;
  const tier = comboTier(score);
  let x = LEFT;
  for (const [key, value] of [
    ["combo", sc?.combo],
    ["ur", score.ur],
    ["score", sc?.score],
  ] as const) {
    if (key === "ur" && !Number.isFinite(value)) continue;
    const label = key.toUpperCase(),
      number = fmt(value, motion.value ?? 0, key === "ur" ? 2 : 0);
    const labelWidth = frame.text(
      "stat-" + key + "-label",
      label,
      x,
      top + frame.offset(labelStyle),
      labelStyle,
      motion.opacity,
    );
    const style = key === "combo" && tier === "fc" ? { ...valueStyle, colour: "#f0a92e" } : valueStyle;
    let numberWidth = frame.text(
      "stat-" + key + "-value",
      number,
      x,
      baseline,
      style,
      motion.opacity,
      key === "combo" && tier === "pfc",
    );
    if (key === "combo" && score.map.maxCombo !== undefined) {
      numberWidth += frame.text(
        "stat-combo-max",
        "/" + integerFormat.format(score.map.maxCombo),
        x + numberWidth,
        baseline,
        suffixStyle,
        motion.opacity,
      );
    }
    const w = Math.max(numberWidth, labelWidth);
    frame.box("stat-" + key, x, top, w, height);
    x += w + 76;
  }
  frame.box("stats", LEFT, top, COLUMN, height);
  return top + height;
}

function judgeBlock(frame: CardFrame, score: EndScreenScore, top: number, motion: Record<string, Motion>) {
  const stable = score.client === "stable",
    s = score.stable,
    z = score.lazer;
  const entries: Array<[string, number | undefined, string, number?]> = [
    ["300", stable ? s?.n300 : z?.great, c.judgement300],
    ["100", stable ? s?.n100 : z?.ok, c.judgement100],
    ["50", stable ? s?.n50 : z?.meh, c.judgement50],
    ["Miss", stable ? s?.miss : z?.miss, c.judgementMiss],
  ];
  if (!stable)
    entries.push(["Tick", z?.tick?.[0], c.sliderBreak, z?.tick?.[1]], ["End", z?.tail?.[0], c.sliderEnd, z?.tail?.[1]]);
  frame.shape("rect", frame.box("judge-divider", LEFT, top, COLUMN, 1), c.white, motion.divider.value ?? 0);
  const valueStyle = mono(500, 46),
    maxStyle = mono(400, 30, c.textDim);
  let x = LEFT,
    rowTop = top + 35,
    rowHeight = 0;
  entries.forEach(([label, value, colour, max], i) => {
    const motionItem = motion["judge-" + i],
      key = "judge-" + label.toLowerCase();
    const text = fmt(value, motionItem.value ?? 0),
      suffix = max !== undefined ? "/" + integerFormat.format(max) : "";
    const style = ui(600, i >= 4 ? 27 : 30, colour);
    const w = frame.width(label, style) + 16 + frame.width(text, valueStyle) + frame.width(suffix, maxStyle);
    // A 100%-wide, zero-height flex item occupies its own row before Tick.
    if (i === 4 || (x > LEFT && x + w > LEFT + COLUMN)) {
      rowTop += rowHeight + (i === 4 ? 52 : 26);
      x = LEFT;
      rowHeight = 0;
    }
    const above = Math.max(frame.offset(style), frame.offset(valueStyle, 46));
    const below = Math.max(frame.height(style) - frame.offset(style), 46 - frame.offset(valueStyle, 46));
    const h = above + below,
      baseline = rowTop + above;
    frame.box(key, x, rowTop, w, h, label + " " + text + suffix);
    let cursor = x + frame.text(key + "-label", label, x, baseline, style, motionItem.opacity) + 16;
    cursor += frame.text(key + "-value", text, cursor, baseline, valueStyle, motionItem.opacity);
    if (suffix) frame.text(key + "-max", suffix, cursor, baseline, maxStyle, motionItem.opacity);
    rowHeight = Math.max(rowHeight, h);
    x += w + 58;
  });
  frame.box("judgements", LEFT, top, COLUMN, rowTop + rowHeight - top);
}

/** Same map, motion, typography and score evidence as the single-player card. Positions follow the exported stage. */
function comparisonColumn(
  frame: CardFrame,
  side: NonNullable<CardOptions["comparison"]>["secondary"],
  options: CardOptions,
  motion: Record<string, Motion>,
  letter: "A" | "B",
  left: number,
  rate: number,
) {
  const score = "perfect" in side ? undefined : side;
  const key = letter + "-";
  const width = 760;
  const text = (name: string, value: string, x: number, y: number, style: TextStyle, opacity: number, max: number, gradient = false) => {
    const display = ellipsize(value, max, t => frame.width(t, style));
    return frame.text(key + name, display, left + x, y, style, opacity, gradient);
  };
  const show = motion.status.opacity;
  const filled = letter === "A";
  frame.shape(filled ? "chip" : "outline", frame.box(key + "chip", left, 350, 42, 42),
    filled ? c.controlActive : c.white, show * (filled ? 1 : 0.35));
  const chip = ui(600, 26);
  text("letter", letter, (42 - frame.width(letter, chip)) / 2, 350 + frame.offset(chip, 42), chip, show, 42);
  const mods = score?.mods ?? [];
  const icons = mods.map(mod => options.modIcon?.(mod));
  const useIcons = icons.length > 0 && icons.length <= 6 && icons.every(Boolean);
  const modLabel = useIcons ? "" : mods.join(" ");
  const modStyle = mono(500, 25, c.textSecondary);
  const modWidth = useIcons ? icons.length * 54 : Math.min(320, frame.width(modLabel, modStyle));
  text("player", score?.player || (score ? "Unknown player" : "Autoplay"), 58, 385,
    ui(600, 40, c.white, -1), show, width - modWidth - 72);
  if (useIcons) {
    icons.forEach((image, i) => frame.shape("mod", frame.box(key + "mod-" + i,
      left + width - modWidth + i * 54, 353, 47, 36), c.white, show, image));
  } else if (modLabel) text("mods", modLabel, width - modWidth, 381, modStyle, show, modWidth);

  const failed = score?.failedAtMs;
  const seconds = failed !== undefined && Number.isFinite(failed) ? Math.max(0, Math.floor(failed / 1000)) : undefined;
  const status = seconds === undefined ? "" : "Failed at " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const info = [
    score ? score.client === "stable" ? "stable" : "lazer" : "Perfect reference",
    Number.isFinite(rate) && rate !== 1 && Number(rate.toFixed(3)) + "×",
    score?.map.stars !== undefined && "★ " + formatStarRating(score.map.stars),
    status,
    score?.playedAt !== undefined && Number.isFinite(score.playedAt) && niceDate(score.playedAt),
  ].filter(Boolean).join(" · ");
  text("detail", info, 0, 432, ui(400, 24, c.textSecondary), show, width);

  const { grade, gradeText, accuracy } = score ? resultValues(score) : { grade: undefined, gradeText: "", accuracy: 1 };
  if (score) text("grade", gradeText, 0, 576 + (motion.grade.dy ?? 0), ui(600, 132, hindsightGradeColour(grade ?? ""), -7),
    motion.grade.opacity, 164);
  const read = (name: "accuracy" | "pp", number: number, unit: string, x: number, max: number) => {
    const m = motion[name];
    const value = fmt(number, m.value ?? 0, name === "accuracy" ? 2 : 0);
    const unitStyle = ui(500, 30, c.textSecondary);
    const available = max - frame.width(unit, unitStyle) - 7;
    let size = score ? 74 : 88;
    const style = () => ui(300, size, c.white, -size * 0.04, true);
    while (size > 36 && frame.width(value, style()) > available) size -= 2;
    const w = text(name, value, x, 575, style(), m.opacity, available);
    if (Number.isFinite(number)) text(name + "-unit", unit, x + w + 7, 575, unitStyle, m.opacity, max - w - 7);
  };
  read("accuracy", (accuracy ?? NaN) * 100, "%", score ? 183 : 0, score ? 310 : 390);
  if (failed === undefined) read("pp", side.pp ?? NaN, "pp", score ? 520 : 425, score ? 240 : 335);

  const recorded = score?.stable ?? score?.lazer ?? score?.recordedLazer;
  const maximum = "perfect" in side ? side.maxCombo : side.map.maxCombo;
  const combo = score ? recorded?.combo : maximum;
  const tier = score ? comboTier(score) : "pfc";
  const stats = motion.stats;
  const stat = (name: string, label: string, value: number | undefined, x: number, max: number) => {
    text(name + "-label", label, x, 646, mono(500, 20, c.textTertiary, 1.2), stats.opacity, max);
    const display = fmt(value, stats.value ?? 0, name === "ur" ? 2 : 0);
    const suffix = name === "combo" && value !== undefined ? "×" + (maximum && score ? " / " + fmt(maximum, 1) : "") : "";
    const suffixStyle = mono(400, 23, c.textDim);
    const available = max - frame.width(suffix, suffixStyle);
    let size = 40;
    while (size > 22 && frame.width(display, mono(500, size)) > available) size -= 2;
    const w = text(name, display, x, 697, mono(500, size, name === "combo" && tier === "fc" ? "#f0a92e" : c.textPrimary),
      stats.opacity, available, name === "combo" && tier === "pfc" && value !== undefined);
    if (suffix) text("maximum", suffix, x + w, 697, suffixStyle, stats.opacity, max - w);
  };
  stat("combo", score ? "COMBO" : "MAX COMBO", combo, 0, 275);
  if (score) {
    stat("ur", "UR", score.ur, 298, 155);
    stat("score", "SCORE", recorded?.score, 480, 280);
  }
  frame.shape("rect", frame.box(key + "divider", left, 742, width, 1), c.white, motion.divider.value ?? 0);
  if (!score) {
    text("reference", "Simulated full combo with A’s mods", 0, 807, ui(400, 28, c.textSecondary), motion.footer.opacity, width);
    return;
  }
  const s = score.stable, z = score.lazer;
  const entries = [
    ["300", s?.n300 ?? z?.great, c.judgement300, 0, 202],
    ["100", s?.n100 ?? z?.ok, c.judgement100, 222, 172],
    ["50", s?.n50 ?? z?.meh, c.judgement50, 413, 148],
    ["Miss", s?.miss ?? z?.miss, c.judgementMiss, 580, 180],
    ["Tick", z?.tick?.[0], c.sliderBreak, 0, 350, z?.tick?.[1]],
    ["End", z?.tail?.[0], c.sliderEnd, 381, 379, z?.tail?.[1]],
  ] as const;
  entries.forEach(([label, value, colour, x, max, total], i) => {
    if (i >= 4 && total === undefined) return;
    const m = motion["judge-" + i], y = i < 4 ? 810 : 877;
    const w = text(label + "-label", label, x, y, ui(600, 26, colour), m.opacity, max);
    const digits = fmt(value, m.value ?? 0) + (total === undefined ? "" : " / " + fmt(total, 1));
    let size = i < 4 ? 36 : 30;
    while (size > 18 && frame.width(digits, mono(500, size)) > max - w - 12) size -= 2;
    text(label, digits, x + w + 12, y, mono(500, size), m.opacity, max - w - 12);
  });
}

function footerBlock(frame: CardFrame, score: EndScreenScore, motion: Motion) {
  const normal = ui(400, 26, c.textSecondary),
    bold = ui(500, 26, c.textBright);
  const height = frame.height(normal);
  const top = HEIGHT - 76 - height;
  const baseline = top + frame.offset(normal);
  const after = score.playedAt === undefined ? "" : " · " + niceDate(score.playedAt);
  let x = LEFT;
  x += frame.text("who-prefix", "Played by ", x, baseline, normal, motion.opacity);
  x += frame.text("player", score.player, x, baseline, bold, motion.opacity);
  x += frame.text("date", after, x, baseline, normal, motion.opacity);
  frame.box("who", LEFT, top, x - LEFT, height, "Played by " + score.player + after);
  frame.box("footer", LEFT, top, RIGHT - LEFT, height);
}

/** Layout in 1920×1080 design pixels. The animated numbers participate in the flex layout each frame. */
export function layoutHindsightCard(
  score: EndScreenScore,
  options: CardOptions,
  measure: FontMeasure,
  u = 5,
): HindsightCardLayout {
  const frame = new CardFrame(measure),
    motion = hindsightCardMotion(u);
  const pair = options.comparison;
  const shared = pair ? { ...score, mods: [], map: { ...score.map, stars: undefined } } : score;
  const map = mapBlock(frame, shared, options, motion.map);
  if (pair) {
    frame.shape("rect", frame.box("split", 960, 352, 1, 541), c.white, motion.status.opacity * 0.18);
    comparisonColumn(frame, score, options, motion, "A", pair.swapped ? 1024 : LEFT, pair.rates[0]);
    comparisonColumn(frame, pair.secondary, options, motion, "B", pair.swapped ? LEFT : 1024, pair.rates[1]);
  } else {
    const heroBottom = heroBlock(frame, score, map.bottom, motion);
    const statsBottom = statsBlock(frame, score, heroBottom + 64, motion.stats);
    judgeBlock(frame, score, statsBottom + 46, motion);
    footerBlock(frame, score, motion.footer);
  }
  return { title: map.title, titleSize: map.titleSize, parts: frame.parts, paint: frame.paint, measure, u };
}

function drawBackdrop(ctx: CanvasRenderingContext2D, image: CanvasImageSource | undefined, shadeOpacity: number, split: boolean) {
  ctx.fillStyle = c.stage;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  ctx.filter = "brightness(.78)";
  drawEndScreenBackground(ctx, image);
  ctx.restore();
  ctx.globalAlpha = shadeOpacity;
  const shade = ctx.createLinearGradient(0, 0, WIDTH, 0);
  for (const [at, opacity] of [
    [0, 0.95],
    [0.36, 0.9],
    [0.6, 0.62],
    [0.82, 0.22],
    [1, 0.12],
  ])
    shade.addColorStop(at, `rgba(12,12,14,${split ? Math.max(0.8, opacity) : opacity})`);
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.globalAlpha = 1;
  radial(ctx, 0.7 * WIDTH, 0.45 * HEIGHT, 1.3 * WIDTH, HEIGHT, [
    [0.55, "transparent"],
    [1, "rgba(0,0,0,.5)"],
  ]);
}

/** Draw on the exporter's design-space transform (1920×1080 coordinates at every resolution). */
export function drawHindsightCard(
  ctx: CanvasRenderingContext2D,
  layout: HindsightCardLayout,
  score: EndScreenScore,
  u: number,
  options: CardOptions,
): void {
  const frame = layout.u === u ? layout : layoutHindsightCard(score, options, layout.measure, u);
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    drawBackdrop(ctx, score.background, hindsightCardMotion(u).shade.opacity, !!options.comparison);
    for (const part of frame.paint) {
      if (!part.opacity) continue;
      ctx.globalAlpha = part.opacity;
      ctx.fillStyle = part.colour || c.white;
      switch (part.type) {
        case "rect":
          ctx.fillRect(part.x, part.y, part.w, part.h);
          break;
        case "text":
          ctx.font = part.font!;
          if ("letterSpacing" in ctx)
            (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = (part.tracking ?? 0) + "px";
          if (part.gradient) {
            const gradient = ctx.createLinearGradient(part.x, 0, part.x + part.w, 0);
            gradient.addColorStop(0, "#ff9cbc");
            gradient.addColorStop(0.35, "#f5d27a");
            gradient.addColorStop(0.65, "#8fe8af");
            gradient.addColorStop(1, "#7cc4f5");
            ctx.fillStyle = gradient;
          }
          ctx.fillText(part.text!, part.x, part.baseline!);
          break;
        case "chip":
        case "outline":
          ctx.beginPath();
          ctx.roundRect(part.x, part.y, part.w, part.h, 8);
          if (part.type === "chip") ctx.fill();
          else {
            ctx.lineWidth = 2;
            ctx.strokeStyle = part.colour ?? c.white;
            ctx.stroke();
          }
          break;
        case "badge":
          ctx.beginPath();
          ctx.roundRect(part.x, part.y, part.w, part.h, part.h / 2);
          ctx.fill();
          break;
        case "star":
          ctx.save();
          ctx.translate(part.x, part.y);
          ctx.scale(part.w / 24, part.h / 24);
          ctx.fill(new Path2D("M12 2.6l2.8 6 6.5.7-4.9 4.4 1.4 6.4L12 16.9l-5.8 3.2 1.4-6.4-4.9-4.4 6.5-.7z"));
          ctx.restore();
          break;
        case "mod":
          if (part.image) {
            const [w, h] = imageSize(part.image);
            if (w > 0 && h > 0) {
              const scale = Math.min(part.w / w, part.h / h);
              ctx.drawImage(
                part.image,
                part.x + (part.w - w * scale) / 2,
                part.y + (part.h - h * scale) / 2,
                w * scale,
                h * scale,
              );
            }
          }
          break;
      }
    }
  } finally {
    ctx.restore();
  }
}
