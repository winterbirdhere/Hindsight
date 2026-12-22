import type { FontMeasure } from "../clip-side-panel-canvas";
import type { ClientFonts } from "./end-screen-assets";
import { drawEndScreenBackground, imageSize } from "./end-screen-background";
import { stableAccuracy, stableDate, stableGrade, MOD_FILE, STABLE_MOD_ORDER } from "./end-screen-format";
import { seg } from "./end-screen-motion";
import type { EndScreenScore } from "./end-screen-score";
import type { StableSkinImages } from "./end-screen-skin";
import type { EndScreenPart } from "./hindsight-card";

const WIDTH = 1365.333,
  SCALE = 1080 / 768;
const SPLIT_WIDTH = 820;
const ALLER = '"Aller", "Segoe UI", sans-serif';
const nativeFont = (size: number) => `400 ${size}px ${ALLER}`;
const DIGIT: Record<string, string> = { ".": "dot", "%": "percent", x: "x" };
const digitFile = (ch: string) => "score-" + (DIGIT[ch] ?? ch);
const cssPx = (value: number) => Math.trunc(value * 64) / 64;
const modsFor = (score: EndScreenScore) => STABLE_MOD_ORDER.filter((mod) => score.mods.includes(mod) && MOD_FILE[mod]);
type StableScore = NonNullable<EndScreenScore["stable"]>;
const rows = (s: StableScore) =>
  [
    ["300", "hit300", s.n300],
    ["geki", "hit300g", s.geki],
    ["100", "hit100", s.n100],
    ["katu", "hit100k", s.katu],
    ["50", "hit50", s.n50],
    ["miss", "hit0", s.miss],
  ] as const;
const accuracy = (s: StableScore) => {
  const ratio = stableAccuracy(s);
  return Number.isFinite(ratio) ? (ratio * 100).toFixed(2) + "%" : "";
};

export function stableSkinNames(score: EndScreenScore): string[] {
  const s = score.stable;
  if (!s) return [];
  const names = new Set(["ranking-panel"]);
  const digits = (value: string) => {
    for (const ch of value) names.add(digitFile(ch));
  };
  digits(String(s.score).padStart(8, "0"));
  for (const [, file, value] of rows(s)) {
    names.add(file);
    if (value !== undefined) digits(value + "x");
  }
  digits(s.combo + "x");
  digits(accuracy(s));
  names.add("ranking-graph");
  if (s.perfect) names.add("ranking-perfect");
  const grade = stableGrade(score);
  if (grade) names.add("ranking-" + grade);
  for (const mod of modsFor(score)) names.add("selection-mod-" + MOD_FILE[mod]);
  names.add("pause-replay");
  return [...names];
}

/** Required artwork is derived from this play, including only its displayed grade, mods and perfect badge. */
export function hasRequiredStableSkinImages(score: EndScreenScore, images: StableSkinImages): boolean {
  return (
    Boolean(score.stable) &&
    stableSkinNames(score).every((name) => {
      const sprite = images.get(name);
      return (
        sprite !== undefined &&
        imageSize(sprite.image).every((dimension) => Number.isFinite(dimension) && dimension > 0)
      );
    })
  );
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Paint =
  | ({ kind: "sprite"; key: string } & Box)
  | { kind: "text"; text: string; x: number; baseline: number; font: string; tracking: number }
  | { kind: "hp" | "back" };
interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  colour: string;
}
export interface StableRankingLayout {
  viewport: "solo" | "compact" | "wide";
  backdrop?: HTMLCanvasElement;
  parts: EndScreenPart[];
  paint: Paint[];
  hp: Segment[];
}

/** The HP graph is the only moving element inside stable's ranking screen. */
export function stableHpClipWidth(u: number) {
  return Number((8 + 296 * seg(u, 0.76, 4.59)).toFixed(2));
}
function lifeSegments(life: StableScore["life"]): Segment[] {
  if (life.length < 2) return [];
  const first = life[0][0],
    span = life[life.length - 1][0] - first;
  if (!(span > 0)) return [];
  const x = (t: number) => Number((8 + ((t - first) / span) * 296).toFixed(1));
  const y = (v: number) => Number((9 + (1 - v) * 137).toFixed(1));
  const lines: Segment[] = [];
  for (let i = 1; i < life.length; i++) {
    const [a, va] = life[i - 1],
      [b, vb] = life[i];
    if ([a, va, b, vb].every(Number.isFinite))
      lines.push({ x1: x(a), y1: y(va), x2: x(b), y2: y(vb), colour: (va + vb) / 2 >= 0.5 ? "#a0dc28" : "#e61414" });
  }
  return lines;
}

export function layoutStableRanking(
  score: EndScreenScore,
  images: StableSkinImages,
  measure: FontMeasure,
  comparison = false,
): StableRankingLayout {
  const parts: EndScreenPart[] = [],
    paint: Paint[] = [];
  const s = score.stable;
  if (!s) return { parts, paint, hp: [], viewport: "solo" };
  const grade = stableGrade(score);
  // Some skins paint the entire scene into ranking-panel, including a frame
  // for an offset letter in ranking-X. Moving either sprite breaks that pair.
  const [panelWidth, panelHeight] = size("ranking-panel", 1);
  const [gradeWidth, gradeHeight] = grade ? size("ranking-" + grade, 1) : [0, 0];
  const wide = comparison && (panelWidth > 664 || panelHeight > 774 || gradeWidth > 512 || gradeHeight > 640);
  const compact = comparison && !wide;
  const width = compact ? SPLIT_WIDTH : WIDTH;
  const ratio = comparison ? 960 / width : SCALE;

  const part = (name: string, { x, y, w, h }: Box, text?: string, font?: string) => {
    parts.push({ name, x: x * ratio, y: y * ratio, w: w * ratio, h: h * ratio, text, font });
  };
  function size(key: string, scale: number): [number, number] {
    const sprite = images.get(key);
    if (!sprite) return [0, 0];
    const [w, h] = imageSize(sprite.image);
    const factor = scale / (sprite.hd ? 2 : 1);
    return [cssPx(w * factor), cssPx(h * factor)];
  }
  function sprite(name: string, key: string, anchorX: number, anchorY: number, originX = 0, originY = 0, scale = 1) {
    const [w, h] = size(key, scale);
    if (!w || !h) return;
    const box = { x: anchorX - originX * w, y: anchorY - originY * h, w, h };
    paint.push({ kind: "sprite", key, ...box });
    part(name, box);
  }
  function digitRun(name: string, value: string, x: number, centreY: number, scale: number, pitch?: number) {
    let left = x,
      right = x,
      height = 0;
    for (const ch of value) {
      const key = digitFile(ch);
      const [w, h] = size(key, scale);
      paint.push({ kind: "sprite", key, x: left, y: centreY - h / 2, w, h });
      height = Math.max(height, h);
      right = left + w;
      left = pitch === undefined ? right - (images.scoreOverlap ?? 8) * scale : left + pitch;
    }
    part(name, { x, y: centreY - height / 2, w: right - x, h: height }, value);
  }
  function textLine(name: string, value: string, size: number, top: number) {
    const font = nativeFont(size),
      m = measure(font, value);
    const lineHeight = cssPx(size);
    const baseline = top + Math.floor((lineHeight - m.ascent - m.descent) / 2 + m.ascent);
    const x = cssPx(5.3);
    paint.push({ kind: "text", text: value, x, baseline, font, tracking: 0 });
    part(name, { x, y: top, w: m.width, h: lineHeight }, value, font);
    return { x, baseline, width: m.width };
  }

  part("bar", { x: 0, y: 0, w: width, h: 96 });
  textLine("title", score.map.artist + " - " + score.map.title + " [" + score.map.version + "]", 30, 2.5);
  textLine("mapper", "Beatmap by " + score.map.creator, 21.9, cssPx(33.6));
  const { playedAt } = score;
  const date =
    playedAt !== undefined && Number.isFinite(new Date(playedAt).getTime()) ? stableDate(playedAt) + "." : "";
  const prefix = "Played by " + score.player + (date ? " on " : "");
  const player = textLine("player", prefix, 21.9, 56);
  if (date) {
    const text = date;
    const font = nativeFont(16.5),
      m = measure(font, text);
    const x = player.x + player.width,
      tracking = 1.71,
      w = m.width + tracking * text.length;
    const line = parts[parts.length - 1];
    line.w += w * ratio;
    line.text = prefix + text;
    part("date", { x, y: player.baseline - m.ascent, w, h: m.ascent + m.descent }, text, font);
    paint.push({ kind: "text", text, x, baseline: player.baseline, font, tracking });
  }
  sprite("panel", "ranking-panel", 0, 102);
  digitRun("score", String(s.score).padStart(8, "0"), cssPx(170.6), 150.6, 1.27, 45.6);
  rows(s).forEach(([name, key, value], i) => {
    const y = 256 + Math.floor(i / 2) * 96,
      x = i % 2 ? 384 : 64;
    sprite("icon-" + name, key, x, y, 0.5, 0.5, 0.5);
    if (value !== undefined) digitRun("count-" + name, value + "x", x + 64, y, 1.1);
  });
  digitRun("combo", s.combo + "x", 24, 553.5, 1.1);
  digitRun("accuracy", accuracy(s), 312, 553.5, 1.1);
  sprite("graph", "ranking-graph", 256, 608);
  paint.push({ kind: "hp" });
  if (s.perfect) sprite("perfect", "ranking-perfect", 416, 688, 0.5, 0.5);
  // Keep the skin's panel, digits and HP graph together at their native
  // proportions. Fit the right-hand artwork into the remaining column.
  const fit = (key: string, w: number, h: number) => {
    const [sw, sh] = size(key, 1);
    return compact ? Math.min(1, w / sw, h / sh) : 1;
  };
  if (grade) {
    const key = "ranking-" + grade;
    sprite("grade", key, compact ? 738 : width - 192, compact ? 265 : 320, 0.5, 0.5, fit(key, 148, 240));
  }
  sprite("replay", "pause-replay", width, compact ? 688 : 576, 1, 0.5, fit("pause-replay", 207, 82));
  part("back", { x: 0, y: 710.5, w: 91, h: 43 });
  paint.push({ kind: "back" });
  const backFont = nativeFont(21),
    back = measure(backFont, "back");
  part("back-label", { x: 40, y: 739 - back.ascent, w: back.width, h: back.ascent + back.descent }, "back", backFont);
  paint.push({ kind: "text", text: "back", x: 40, baseline: 739, font: backFont, tracking: 0 });
  // The mod layer is in front of the other sprites. Each following mod overlaps to the left.
  modsFor(score).forEach((mod, i) => {
    const key = "selection-mod-" + MOD_FILE[mod];
    const x = compact ? width - 48 - 31 * (i % 3) : width - 64 - 32 * i;
    const y = compact ? 430 + 58 * Math.floor(i / 3) : 416;
    sprite("mod-" + i, key, x, y, 0.5, 0.5, fit(key, 84, 54));
  });
  return { parts, paint, hp: lifeSegments(s.life), viewport: wide ? "wide" : compact ? "compact" : "solo" };
}

function drawBack(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.translate(0, 710.5);
  ctx.fillStyle = "#ed3298";
  ctx.fill(new Path2D("M0 0H33L27 43H0Z M33 0H91L85 43H27Z"));
  ctx.strokeStyle = "#c42a80";
  ctx.lineWidth = 1;
  ctx.stroke(new Path2D("M33 0L27 43"));
  ctx.beginPath();
  ctx.arc(14.4, 21.2, 10.9, 0, 2 * Math.PI);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = "#ed3298";
  ctx.lineWidth = 2.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D("M16.6 15.8L11.2 21.2L16.6 26.6"));
  ctx.restore();
}

function drawHp(ctx: CanvasRenderingContext2D, layout: StableRankingLayout, u: number) {
  ctx.save();
  ctx.translate(256, 608);
  ctx.beginPath();
  ctx.rect(0, 0, stableHpClipWidth(u), 177);
  ctx.clip();
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  for (const line of layout.hp) {
    ctx.strokeStyle = line.colour;
    ctx.beginPath();
    ctx.moveTo(line.x1, line.y1);
    ctx.lineTo(line.x2, line.y2);
    ctx.stroke();
  }
  ctx.restore();
}

// Blur the map once at reduced resolution. Only the space above and below
// the native ranking viewport is visible, even on a tall scrollable skin.
function mapBackdrop(score: EndScreenScore) {
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 270;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The results backdrop canvas is unavailable.");
  ctx.translate(240, 135);
  ctx.scale(0.275, 0.275);
  ctx.translate(-960, -540);
  ctx.filter = "blur(4px) brightness(.45)";
  drawEndScreenBackground(ctx, score.background);
  return canvas;
}

export function drawStableRanking(
  ctx: CanvasRenderingContext2D,
  layout: StableRankingLayout,
  score: EndScreenScore,
  u: number,
  images: StableSkinImages,
  fonts: ClientFonts,
): void {
  if (!fonts.stable) throw new Error("The stable results font is unavailable.");
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    const compact = layout.viewport === "compact";
    if (layout.viewport === "wide") {
      layout.backdrop ??= mapBackdrop(score);
      ctx.drawImage(layout.backdrop, 0, 0, 1920, 1080);
      ctx.translate(480, 54 + (1080 - 54 - 540) / 2);
      ctx.scale(0.5, 0.5);
      ctx.beginPath();
      ctx.rect(0, 0, 1920, 1080);
      ctx.clip();
    }
    drawEndScreenBackground(ctx, score.background);
    if (compact) {
      ctx.translate(480, 54);
      ctx.scale(960 / SPLIT_WIDTH, 960 / SPLIT_WIDTH);
    } else ctx.scale(SCALE, SCALE);
    ctx.fillStyle = "rgba(0,0,0,.8)";
    ctx.fillRect(0, 0, compact ? SPLIT_WIDTH : WIDTH, 96);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    for (const op of layout.paint) {
      switch (op.kind) {
        case "sprite": {
          const sprite = images.get(op.key);
          if (sprite && op.w > 0 && op.h > 0) ctx.drawImage(sprite.image, op.x, op.y, op.w, op.h);
          break;
        }
        case "text":
          ctx.font = op.font;
          ctx.fillStyle = "#fff";
          (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = op.tracking + "px";
          if (layout.viewport !== "solo") ctx.fillText(op.text, op.x, op.baseline, Math.max(1, (compact ? SPLIT_WIDTH : WIDTH) - op.x - 6));
          else ctx.fillText(op.text, op.x, op.baseline);
          break;
        case "back":
          drawBack(ctx);
          break;
        case "hp":
          drawHp(ctx, layout, u);
          break;
      }
    }
  } finally {
    ctx.restore();
  }
}
