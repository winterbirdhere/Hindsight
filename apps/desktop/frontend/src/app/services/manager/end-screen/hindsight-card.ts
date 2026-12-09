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

export interface CardOptions {
  logo: boolean;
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
  type: "text" | "rect" | "badge" | "star" | "logo" | "mod";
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
  let cut = chars.slice(0, lo).join("");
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
  const star = map.stars === undefined ? undefined : decimalFormat.format(map.stars);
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
  const author = "mapped by " + map.creator,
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
  const grade =
    score.failedAtMs !== undefined ? "F" : score.client === "stable" ? stableGrade(score) : score.lazer?.rank ?? score.recordedLazer?.rank;
  const gradeText = grade === "SH" ? "S" : grade === "XH" || grade === "X" ? "SS" : grade || "—";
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
  const accuracy =
    score.client === "stable" && score.stable
      ? stableAccuracy(score.stable)
      : score.client === "lazer" && score.lazer
      ? lazerAccuracy(score.lazer)
      : undefined;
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

function footerBlock(frame: CardFrame, score: EndScreenScore, options: CardOptions, motion: Motion) {
  const normal = ui(400, 26, c.textSecondary),
    bold = ui(500, 26, c.textBright);
  const logoText = ui(600, 32, c.white, -0.04 * 32);
  const textHeight = frame.height(normal);
  const height = Math.max(textHeight, options.logo ? 54 : 0);
  const top = HEIGHT - 76 - height,
    whoTop = top + (height - textHeight) / 2;
  const baseline = whoTop + frame.offset(normal);
  const after = score.playedAt === undefined ? "" : " · " + niceDate(score.playedAt);
  let x = LEFT;
  x += frame.text("who-prefix", "Played by ", x, baseline, normal, motion.opacity);
  x += frame.text("player", score.player, x, baseline, bold, motion.opacity);
  x += frame.text("date", after, x, baseline, normal, motion.opacity);
  frame.box("who", LEFT, whoTop, x - LEFT, textHeight, "Played by " + score.player + after);
  frame.box("footer", LEFT, top, RIGHT - LEFT, height);
  if (options.logo) {
    const width = 54 + 14 + frame.width("Hindsight", logoText);
    frame.box("logo", RIGHT - width, top, width, height);
    frame.shape(
      "logo",
      frame.box("logo-icon", RIGHT - width, top + (height - 54) / 2, 54, 54),
      c.white,
      motion.opacity,
    );
    const logoBaseline = top + (height - frame.height(logoText)) / 2 + frame.offset(logoText);
    frame.text("logo-text", "Hindsight", RIGHT - width + 68, logoBaseline, logoText, motion.opacity);
  }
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
  const map = mapBlock(frame, score, options, motion.map);
  const heroBottom = heroBlock(frame, score, map.bottom, motion);
  const statsBottom = statsBlock(frame, score, heroBottom + 64, motion.stats);
  judgeBlock(frame, score, statsBottom + 46, motion);
  footerBlock(frame, score, options, motion.footer);
  return { title: map.title, titleSize: map.titleSize, parts: frame.parts, paint: frame.paint, measure, u };
}

function drawBackdrop(ctx: CanvasRenderingContext2D, image: CanvasImageSource | undefined, shadeOpacity: number) {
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
    shade.addColorStop(at, `rgba(12,12,14,${opacity})`);
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.globalAlpha = 1;
  radial(ctx, 0.7 * WIDTH, 0.45 * HEIGHT, 1.3 * WIDTH, HEIGHT, [
    [0.55, "transparent"],
    [1, "rgba(0,0,0,.5)"],
  ]);
}

function drawLogo(ctx: CanvasRenderingContext2D, box: EndScreenPart) {
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.scale(box.w / 100, box.h / 100);
  const circle = (x: number, y: number, r: number, fill?: string | CanvasGradient, stroke?: string, line = 1) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = line;
      ctx.stroke();
    }
  };
  const disk = ctx.createRadialGradient(45.4, 31.6, 0, 45.4, 31.6, 73.6);
  disk.addColorStop(0, "#2e3039");
  disk.addColorStop(1, "#0c0d10");
  ctx.shadowColor = "rgba(0,0,0,.55)";
  ctx.shadowOffsetY = 6;
  ctx.shadowBlur = 14;
  circle(50, 50, 46, disk);
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetY = 0;
  ctx.shadowBlur = 0;
  circle(50, 50, 41, undefined, "rgba(255,255,255,.07)", 0.8);
  circle(50, 50, 24, undefined, "rgba(255,255,255,.07)", 0.8);
  const trail = ctx.createLinearGradient(38.37, 18.05, 76.05, 28.14);
  trail.addColorStop(0, "rgba(255,84,104,0)");
  trail.addColorStop(1, "#ff7aa0");
  ctx.strokeStyle = trail;
  ctx.lineWidth = 11;
  ctx.lineCap = "round";
  ctx.stroke(new Path2D("M38.37 18.05 A34 34 0 1 0 76.05 28.14"));
  ctx.save();
  ctx.filter = "blur(1.62px)";
  circle(76.05, 28.14, 11, "#ff5f8f");
  ctx.restore();
  circle(76.05, 28.14, 7.5, "#fff", "#ffb3c9", 2.5);
  circle(50, 50, 16, "#1c1d22", "#fff", 4);
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 1.15;
  ctx.lineJoin = "round";
  const arrows = new Path2D("M42.64 50l6.9-4.37v8.74z M49.54 50l6.9-4.37v8.74z");
  ctx.fill(arrows);
  ctx.stroke(arrows);
  ctx.restore();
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
    drawBackdrop(ctx, score.background, hindsightCardMotion(u).shade.opacity);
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
        case "logo":
          drawLogo(ctx, part);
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
