import { REWIND_COLORS as c, REWIND_FONTS } from "../../../styles/tokens";
import type { ClientFonts } from "./end-screen-assets";
import { drawEndScreenBackground, imageSize, radial } from "./end-screen-background";
import { hindsightGradeColour, stableGrade } from "./end-screen-format";
import { seg } from "./end-screen-motion";
import type { EndScreenScore } from "./end-screen-score";
import type { StableSkinImages, StableSkinSprite } from "./end-screen-skin";
import type { CardOptions } from "./hindsight-card";
import { prepareLazerGrade } from "./lazer-results";
import { pairedResultValues } from "./paired-result-values";

type Context = CanvasRenderingContext2D;
type Values = ReturnType<typeof pairedResultValues>;
type Paint = (ctx: Context, time: number) => void;

const ease = (t: number, start: number, duration: number) => 1 - (1 - seg(t, start, start + duration)) ** 4;
const font = (size: number, weight: number) => `${weight} ${size}px ${REWIND_FONTS.ui}`;
function width(ctx: Context, value: string, size: number, weight: number) {
  ctx.font = font(size, weight);
  return ctx.measureText(value).width;
}

function text(ctx: Context, value: string, x: number, y: number, size: number, weight: number,
  color: string = c.textPrimary, max = 1700, tracking = 0) {
  ctx.font = font(size, weight);
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const spaced = ctx as Context & { letterSpacing: string };
  spaced.letterSpacing = tracking + "px";
  ctx.fillText(value, x, y + size * 0.354, max);
  spaced.letterSpacing = "0px";
}

function backdrop(ctx: Context, image: CanvasImageSource | undefined, time: number) {
  if (!image) {
    const base = ctx.createLinearGradient(0, 0, 1800, 500);
    base.addColorStop(0, "#663946");
    base.addColorStop(0.56, "#374866");
    base.addColorStop(1, "#213452");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1920, 1080);
  } else {
    ctx.save();
    ctx.translate(0, -153 * ease(time, 0.18, 0.8));
    drawEndScreenBackground(ctx, image);
    ctx.restore();
  }
  const shade = ctx.createLinearGradient(0, 0, 0, 1080);
  shade.addColorStop(0, "rgba(9,15,33,.12)");
  shade.addColorStop(0.125, "rgba(8,14,29,.24)");
  shade.addColorStop(0.22, "rgba(9,14,25,.60)");
  shade.addColorStop(0.292, "rgba(10,14,24,.88)");
  shade.addColorStop(0.55, "rgba(11,14,22,.96)");
  shade.addColorStop(0.855, "#0b0e16");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 1920, 1080);
  radial(ctx, 960, 30, 690, 690, [[0, "rgba(8,17,38,.74)"], [0.6, "rgba(10,19,40,.44)"], [1, "rgba(12,19,38,0)"]]);
  radial(ctx, 180, 568, 603, 603, [[0, "rgba(177,77,112,.09)"], [1, "rgba(23,29,47,0)"]]);
  radial(ctx, 1720, 568, 603, 603, [[0, "rgba(57,137,207,.10)"], [1, "rgba(23,29,47,0)"]]);
}

function header(ctx: Context, map: EndScreenScore["map"], stars: string | undefined, time: number) {
  ctx.save();
  ctx.globalAlpha = ease(time, 0, 0.6);
  ctx.translate(0, 14 * (1 - ctx.globalAlpha));
  text(ctx, map.title, 960, 94, 75, 700, c.textPrimary, 1700, -2);
  text(ctx, map.artist, 960, 163, 32, 500, "#eef1fc", 1700, -0.5);
  const parts = [
    { value: stars ? "★ " + stars : "", weight: 600, color: c.star, max: 165 },
    { value: map.version, weight: 600, color: c.textPrimary, max: 870 },
    { value: map.creator && "mapped by " + map.creator, weight: 500, color: c.textMuted, max: 580 },
  ].filter(p => p.value).map(p => ({ ...p, w: Math.min(p.max, width(ctx, p.value, 27, p.weight)) }));
  let x = 960 - (parts.reduce((total, p) => total + p.w, 0) + 40 * (parts.length - 1)) / 2;
  parts.forEach(({ value, w, weight, color }, i) => {
    if (i) text(ctx, "·", x - 20, 226, 32, 700, "#98a3b6");
    text(ctx, value, x + w / 2, 226, 27, weight, color, w);
    x += w + 40;
  });
  ctx.restore();
}

export function pairedSkinNames(play: EndScreenScore) {
  const grade = stableGrade(play);
  return grade ? ["ranking-panel", "ranking-" + grade] : [];
}

function dimensions(sprite?: StableSkinSprite) {
  return sprite ? imageSize(sprite.image).map(n => sprite.hd ? n / 2 : n) : [0, 0];
}

function prepareStableGrade(play: EndScreenScore, skin?: StableSkinImages): Paint {
  const grade = stableGrade(play);
  const letter = grade && skin?.get("ranking-" + grade);
  const panel = skin?.get("ranking-panel");
  const [w, h] = dimensions(letter);
  const [pw, ph] = dimensions(panel);
  // Moonshine paints the photo and its letter on two different, offset atlases.
  // Only sample the aperture for this exact geometry. A normal grade is a standalone sprite.
  if (letter && panel && w === 1021 && h === 535 && pw === 1366 && ph === 1570) {
    return ctx => {
      ctx.scale(0.86, 0.86);
      ctx.shadowColor = "rgba(0,0,0,.45)";
      ctx.shadowBlur = 27;
      ctx.shadowOffsetY = 12;
      for (const [degrees, ink] of [[-13, "#666970"], [-6, "#93959d"], [0, "#e3e4e6"]] as const) {
        ctx.save();
        ctx.rotate(degrees * Math.PI / 180);
        ctx.fillStyle = ink;
        ctx.fillRect(-141, -165, 282, 330);
        ctx.restore();
        ctx.shadowColor = "transparent";
      }
      ctx.translate(-815, -207);
      ctx.beginPath();
      ctx.rect(685, 78, 260, 260);
      ctx.clip();
      ctx.drawImage(panel.image, 0, 0, pw, ph);
      ctx.drawImage(letter.image, 1365.333 - 192 - w / 2, 320 - h / 2 - 102, w, h);
    };
  }
  if (letter && w > 1 && h > 1 && w <= 512 && h <= 640) {
    const fit = 300 / Math.max(w, h);
    return ctx => ctx.drawImage(letter.image, -w * fit / 2, -h * fit / 2, w * fit, h * fit);
  }
  const name = grade === "SH" ? "S" : grade === "XH" || grade === "X" ? "SS" : grade ?? "—";
  return ctx => text(ctx, name, 0, 0, 230, 700, hindsightGradeColour(grade ?? ""), 300);
}

function player(ctx: Context, x: number, side: Values["sides"][number], grade: Paint, sharedStars: boolean, t: number) {
  const { id, date, play, mods, stars } = side;
  const a = id === "A";
  ctx.save();
  ctx.globalAlpha = ease(t, 0.12, 0.56);
  ctx.translate(x, 18 * (1 - ctx.globalAlpha));
  const nameWidth = Math.min(430, width(ctx, play.player, 48, 600));
  const start = -(nameWidth + 56) / 2;
  ctx.beginPath();
  ctx.roundRect(start, 318, 40, 40, 8);
  ctx.fillStyle = a ? "rgba(255,122,160,.15)" : "rgba(90,203,255,.15)";
  ctx.fill();
  ctx.strokeStyle = a ? "#cd7898" : "#75b4d3";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  text(ctx, id, start + 20, 338, 25, 600, a ? "#ff98b6" : "#80dfff");
  text(ctx, play.player, 28, 337, 48, 600, c.textPrimary, 430, -0.7);
  const tags = [!sharedStars && stars !== "—" && "★ " + stars, mods].filter(Boolean).join("   ·   ");
  text(ctx, date, 0, tags ? 382 : 392, 25, 400, c.textSecondary, 480);
  if (tags) text(ctx, tags, 0, 415, 22, 500, c.textBright, 480);

  const pop = ease(t, 0.19, 0.7);
  if (pop) {
    ctx.save();
    ctx.translate(0, 601);
    ctx.globalAlpha *= pop;
    if (play.client === "stable") ctx.scale(0.81 + 0.19 * pop, 0.81 + 0.19 * pop);
    grade(ctx, t - 0.19);
    ctx.restore();
  }
  const reveal = ease(t, 0.28, 0.53);
  ctx.globalAlpha *= reveal;
  ctx.translate(0, 20 * (1 - reveal));
  text(ctx, side.score, 0, 821, 55, 600, c.textPrimary, 490, -1);
  text(ctx, side.caption, 0, 877, 26, 500, c.textSecondary);
  text(ctx, side.sliderLabel, -115, 945, 26, 600, c.sliderBreak);
  text(ctx, "Slider ends", 115, 945, 26, 600, c.sliderEnd);
  text(ctx, side.sliderValue, -115, 994, 39, 600, c.textPrimary, 215, -0.7);
  text(ctx, side.ends, 115, 994, 39, 600, c.textPrimary, 215, -0.7);
  ctx.restore();
}

function comparisonRows(ctx: Context, rows: Values["rows"], t: number) {
  ctx.save();
  ctx.globalAlpha = ease(t, 0.36, 0.4);
  const line = ctx.createLinearGradient(635, 0, 1285, 0);
  line.addColorStop(0, "#ffffff00");
  line.addColorStop(0.2, "#ffffff40");
  line.addColorStop(0.8, "#ffffff40");
  line.addColorStop(1, "#ffffff00");
  ctx.fillStyle = line;
  ctx.fillRect(635, 661, 650, 2);
  rows.forEach(({ y, label, color, values, best, size, unit }, i) => {
    ctx.globalAlpha = ease(t, 0.2 + 0.04 * i, 0.55);
    const at = y + 15 * (1 - ctx.globalAlpha);
    text(ctx, label, 960, at, i >= 4 ? 30 : 26, i >= 4 ? 600 : 500, color, 165, -0.4);
    values.forEach((value, index) => {
      const x = index === 0 ? 732 : 1188;
      const ink = best === undefined || best === index ? c.textPrimary : c.textTertiary;
      const weight = best === index ? 700 : i === 0 ? 600 : 500;
      const suffix = value === "—" ? "" : unit;
      const uw = suffix ? width(ctx, suffix, size * 0.58, 500) + 3 : 0;
      const max = 274 - uw;
      const w = Math.min(max, width(ctx, value, size, weight) - size * 0.018 * value.length);
      text(ctx, value, x - uw / 2, at, size, weight, ink, max, -size * 0.018);
      if (suffix) text(ctx, suffix, x + w / 2 + 2, at + size * 0.102, size * 0.58, 500, ink);
    });
  });
  ctx.restore();
}

export function preparePairedResults(a: EndScreenScore, b: EndScreenScore, comparison: NonNullable<CardOptions["comparison"]>,
  skin: StableSkinImages | undefined, fonts: ClientFonts | undefined, exportWidth: number): Paint {
  const { sides, rows, stars } = pairedResultValues(a, b, comparison);
  const grades = sides.map(({ play }) => play.client === "stable" ? prepareStableGrade(play, skin) : prepareLazerGrade(play, fonts));
  const draw: Paint = (ctx, time) => {
    backdrop(ctx, a.background ?? b.background, time);
    const t = time - 0.155;
    header(ctx, a.map, stars, t);
    sides.forEach((side, i) => player(ctx, i === 0 ? 317 : 1603, side, grades[i], !!stars, t));
    comparisonRows(ctx, rows, t);
  };
  // The closing fade is composited separately. Rasterize the settled scene just once at export resolution.
  let settled: HTMLCanvasElement | undefined;
  return (ctx, time) => {
    if (time < 1.5) return draw(ctx, time);
    if (!settled) {
      const canvas = document.createElement("canvas");
      canvas.width = exportWidth;
      canvas.height = exportWidth * 9 / 16;
      const buffer = canvas.getContext("2d");
      if (!buffer) return draw(ctx, time);
      buffer.scale(exportWidth / 1920, exportWidth / 1920);
      draw(buffer, time);
      settled = canvas;
    }
    ctx.drawImage(settled, 0, 0, 1920, 1080);
  };
}
