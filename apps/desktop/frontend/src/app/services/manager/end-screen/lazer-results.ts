import type { ClientFonts } from "./end-screen-assets";
import { formatStarRating } from "../../../utils/format-star-rating";
import type { EndScreenScore } from "./end-screen-score";
import type { EndScreenPart } from "./hindsight-card";
import {
  comboTier,
  lazerAccuracy,
  lazerGauge,
  lazerRankColour,
  lazerStarColour,
  LZ_MOD_TEX,
} from "./end-screen-format";
import { inQuad, outBounce, outQuad, pow10, quint, seg } from "./end-screen-motion";
import { drawEndScreenBackground } from "./end-screen-background";
import { LazerScene, LazerRasterCache, type Ink, type TextOptions } from "./lazer-paint";

const WIDTH = 1920,
  HEIGHT = 1080,
  CX = 682.667,
  CY = 350.9,
  LEFT = CX - 170,
  RANK_AT = 2.25,
  GAP = 2 / 360;
const TORUS = "Torus-Regular",
  SEMI = "Torus-SemiBold",
  VENERA = "Venera-Bold";
const countStyle: TextOptions = { spacing: -2, fixedWidth: true };
const integer = new Intl.NumberFormat("en-US");
const rankOrder = ["F", "D", "C", "B", "A", "S", "X"];
const ranks = ["D", "C", "B", "A", "S", "X"];
const ends = [0, 0.7, 0.8, 0.9, 0.95, 0.99, 1];
const twoPi = 2 * Math.PI;
const baseRank = (rank: string) => ({ SH: "S", XH: "X" }[rank] ?? rank);
const rankText = (rank: string) => (baseRank(rank) === "X" ? "SS" : baseRank(rank));
const silver = (mods: readonly string[]) => mods.includes("HD") || mods.includes("FL");
const dim = (rgb: string, a: number) =>
  "rgba(" + [1, 3, 5].map((i) => parseInt(rgb.slice(i, i + 2), 16)).join(",") + "," + a + ")";
const valid = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
function rankBadges(scene: LazerScene, rank: string, mods: readonly string[], target: number | undefined, u: number) {
  const base = baseRank(rank),
    index = rankOrder.indexOf(base);
  if (index < 1 || target === undefined) return;
  for (let i = 0; i < ranks.length && i + 1 <= index; i++) {
    const r = ranks[i],
      start = i === 5 ? 1 : ends[i],
      end = i === 5 ? 1 : ends[i + 1];
    const pos = start + (end - start) * (i < 3 ? 0.5 : 0.25),
      angle = twoPi * pos;
    const x = CX + 135 * Math.sin(angle),
      y = CY - 130 * Math.cos(angle);
    const fraction = target > 0 ? Math.min(1, Math.min(0.99, start) / target) : start === 0 ? 0 : 1;
    const at = 0.75 + 3 * (1 - (1 - fraction) ** 0.1);
    scene.group(seg(u, at, at + 0.05), () => {
      const colour = lazerRankColour(r);
      scene.rect("badge-" + r, x - 14, y - 7, 28, 14, 7, colour);
      const inks: Record<string, Ink> = {
        D: "#512525",
        C: "#473625",
        B: "#553a2b",
        A: "#275227",
        S: silver(mods) ? ["#ffffff", "#afdff0"] : ["#ffe7a8", "#ffb800"],
      };
      scene.group(
        1,
        () =>
          scene.text("badge-letter-" + r, VENERA, 25, rankText(r), 32, 6, {
            spacing: -3,
            ink: inks[r] ?? inks.S,
            shadowAlpha: 0.3,
            shadowOffset: 0.08,
          }),
        x - 14,
        y - 7,
        0.4375,
      );
    });
  }
}
function drawRank(scene: LazerScene, rank: string, acc: number | undefined, u: number) {
  const base = baseRank(rank),
    ri = rankOrder.indexOf(base),
    colour = lazerRankColour(rank);
  let opacity = u >= RANK_AT ? 1 : 0,
    dy = 0,
    rotation = 0,
    scale = 1,
    flash = 0;
  if (ri < rankOrder.indexOf("A")) {
    const k = seg(u, RANK_AT, RANK_AT + 0.2);
    dy = -20 + 20 * outBounce(k);
    opacity = quint(k);
    if (base === "D") {
      const down = inQuad(seg(u, RANK_AT + 0.7, RANK_AT + 0.85));
      dy += 3 * down;
      rotation = (5 * down * Math.PI) / 180;
    }
  } else if (u >= RANK_AT) {
    flash = base === "X" ? 1 - seg(u, RANK_AT, RANK_AT + 3) : 1 - quint(seg(u, RANK_AT, RANK_AT + 1.2));
    if (ri >= rankOrder.indexOf("S")) scale = 1.05 - 0.05 * quint(seg(u, RANK_AT, RANK_AT + 3));
  }
  if (flash)
    scene.group(flash, () =>
      scene.add("", CX - 120, CY - 120, 240, 240, (ctx) => {
        const radius = 120 * Math.SQRT2,
          g = ctx.createRadialGradient(120, 120, 0, 120, 120, radius);
        g.addColorStop(0, dim(colour, 0.75));
        g.addColorStop(0.38, dim(colour, 0.3));
        g.addColorStop(0.7, dim(colour, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 240, 240);
      }),
    );
  if (valid(acc) && acc >= 0.95 && base === "A") {
    const fall = seg(u, RANK_AT, RANK_AT + 1),
      red = outQuad(seg(u, RANK_AT, RANK_AT + 0.8));
    const alpha = u < RANK_AT ? seg(u, RANK_AT - 0.2, RANK_AT) : 1 - red;
    const ink = "rgb(" + [237, 17, 33].map((channel) => Math.round(255 + (channel - 255) * red)).join(",") + ")";
    scene.group(
      alpha,
      () =>
        scene.text("falling-rank", VENERA, 76, "S", CX, CY - 38, {
          spacing: -15,
          centreInk: true,
          ink,
          glow: "#02b5c3",
        }),
      0,
      100 * inQuad(fall),
      1,
      (10 * outQuad(fall) * Math.PI) / 180,
      CX,
      CY,
    );
  }
  scene.group(
    opacity,
    () => scene.text("rank", VENERA, 76, rankText(rank), CX, CY - 38, { spacing: -15, centreInk: true, glow: colour }),
    0,
    dy,
    scale,
    rotation,
    CX,
    CY,
  );
}
export function lazerGaugeAt(acc: number | undefined, rank: string | undefined, u: number) {
  if (!valid(acc)) return undefined;
  const target = lazerGauge(acc, rank ?? "");
  const at = (time: number) => target * pow10(seg(time, 0.75, 3.75));
  let gauge = at(u);
  if (valid(acc) && acc >= 0.95 && baseRank(rank ?? "") === "A" && u >= RANK_AT) {
    const from = at(RANK_AT);
    gauge = from + (0.95 - GAP / 2 - 0.001 - from) * quint(seg(u, RANK_AT, RANK_AT + 0.07));
  }
  return gauge;
}
function accuracyRing(
  scene: LazerScene,
  score: EndScreenScore,
  rank: string | undefined,
  acc: number | undefined,
  u: number,
  badges = true,
) {
  const target = valid(acc) ? lazerGauge(acc, rank ?? "") : undefined;
  const gauge = lazerGaugeAt(acc, rank, u) ?? 0;
  scene.group(
    1,
    () => {
      scene.add("ring", CX - 150, CY - 150, 300, 300, (ctx) => {
        const arc = (r: number, w: number, ink: string | CanvasGradient, start: number, end: number) => {
          if (end <= start) return;
          ctx.beginPath();
          ctx.arc(150, 150, r, (start - 0.25) * twoPi, (end - 0.25) * twoPi);
          ctx.strokeStyle = ink;
          ctx.lineWidth = w;
          ctx.stroke();
        };
        arc(102.93, 24.15, "rgba(47,47,47,.5)", 0, 1);
        const gradient = ctx.createLinearGradient(150, 35, 150, 265);
        gradient.addColorStop(0, "#7cf6ff");
        gradient.addColorStop(1, "#baffa9");
        arc(103.5, 23, gradient, 0, gauge);
        const progress = pow10(seg(u, 0.45, 1.25));
        ranks.forEach((r, i) =>
          arc(87.26, 4.475, lazerRankColour(r), ends[i] + GAP / 2, Math.min(ends[i + 1] - GAP / 2, progress)),
        );
      });
      if (rank) {
        if (badges) rankBadges(scene, rank, score.mods, target, u);
        drawRank(scene, rank, acc, u);
      }
    },
    0,
    0,
    quint(seg(u, 0.3, 0.5)),
    0,
    CX,
    CY,
  );
}

/** Same rank artwork and gauge as the solo client scene, centred on the caller's origin. */
export function prepareLazerGrade(score: EndScreenScore, fonts?: ClientFonts) {
  const atlas = fonts?.lazer;
  if (!atlas) throw Error("The lazer results fonts are unavailable.");
  const rank = score.lazer?.rank ?? score.recordedLazer?.rank;
  const accuracy = score.lazer ? lazerAccuracy(score.lazer) : undefined;
  const cache = new LazerRasterCache();
  const lines = new LazerScene(atlas).lines;
  return (ctx: CanvasRenderingContext2D, time: number) => {
    const scene = new LazerScene(atlas, lines);
    accuracyRing(scene, score, rank, valid(accuracy) ? accuracy : undefined, time * 4.9, false);
    const scale = 300 / 230;
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-CX, -CY);
    ctx.scale(768 / 1080, 768 / 1080);
    scene.draw(ctx, cache);
    ctx.restore();
  };
}

function modColour(mod: string) {
  if (["HD", "HR", "DT", "NC", "FL", "SD", "PF"].includes(mod)) return "#ff6666";
  if (["EZ", "HT", "DC", "NF"].includes(mod)) return "#b2ff66";
  return "#8c66ff";
}
function difficultyRow(scene: LazerScene, score: EndScreenScore, y: number, h: number) {
  const stars = score.map.stars,
    show = valid(stars) && valid(score.pp);
  const text = show ? formatStarRating(stars) : "",
    opts = { fixedWidth: true, spacing: -1.4, shadow: false };
  const number = scene.line("Torus-Bold", 14.4, text, opts).width,
    cell = Math.max(25, number),
    pill = 27 + cell;
  const modsWidth = score.mods.length ? score.mods.length * 24 + (score.mods.length - 1) * 2.5 : 0;
  const left = CX - ((show ? pill + 5 : 0) + 25 + modsWidth) / 2,
    cy = y + h / 2,
    iconX = left + (show ? pill + 5 : 0);
  const colour = show ? lazerStarColour(Number(text)) : "#777";
  if (show) {
    scene.rect("star-pill", left, cy - 9.95, pill, 19.9, 9.95, colour);
    const ink = stars >= 6.5 ? "#ffd966" : "rgba(0,0,0,.75)";
    scene.icon("star-icon", "FA-Solid", 0xf005, 8, left + 12, cy, ink);
    scene.text("star-number", "Torus-Bold", 14.4, text, left + 19 + cell / 2, cy - 9.95 + 2, { ...opts, ink });
  }
  scene.rect("ruleset", iconX, cy - 10, 20, 20, 10, colour);
  scene.texture("ruleset-icon", "icons/RulesetOsu.png", iconX + 10, cy, 20, 20);
  score.mods.forEach((mod, i) => {
    const x = iconX + 25 + i * 26.5,
      background = modColour(mod),
      ink = "rgb(" + [1, 3, 5].map((k) => Math.round(parseInt(background.slice(k, k + 2), 16) * 0.1)).join(",") + ")";
    scene.texture("mod-base-" + i, "icons/mod-icon.png", x + 12, cy, 24, 24, background);
    const path = "mods/mod-" + LZ_MOD_TEX[mod === "V2" ? "SV2" : mod] + ".png";
    if (scene.fonts.textures.has(path))
      scene.texture("mod-" + i, path, x + 12, cy, (24 * 131) / 135, (24 * 92) / 135, ink);
    else scene.text("mod-" + i, SEMI, 8, mod, x + 12, cy - 4, { ink, shadow: false, maxWidth: 22 });
  });
}
function statistics(scene: LazerScene, score: EndScreenScore, acc: number | undefined, top: number, u: number) {
  const z = score.lazer,
    combo = z?.combo ?? score.recordedLazer?.combo;
  const maxCombo = score.map.maxCombo;
  const pp = valid(score.pp) && valid(score.map.stars) ? Math.round(score.pp) : undefined;
  const values = [
    acc === undefined ? undefined : acc * 100,
    combo,
    pp,
    z?.great,
    z?.ok,
    z?.meh,
    z?.miss,
    z?.tick?.[0],
    z?.tail?.[0],
  ];
  const labels = ["Accuracy", "Max Combo", "PP", "Great", "Ok", "Meh", "Miss", "Slider Tick", "Slider End"];
  const inks = ["#fff", "#fff", "#fff", "#66ccff", "#88b300", "#ffcc22", "#ed1121", "#66ccff", "#66ccff"];
  values.forEach((value, i) => {
    const row = i < 3 ? 0 : i < 7 ? 1 : 2,
      col = i - [0, 3, 7][row],
      width = 340 / [3, 4, 2][row];
    const y = top + row * 37,
      x = LEFT + col * width,
      centre = x + width / 2;
    scene.rect("header-" + i, x, y, width, 12, 6, "#222");
    scene.text("header-text-" + i, SEMI, 12, labels[i].toUpperCase(), centre, y, { ink: inks[i] });
    const at = 0.75 + 0.2 * i,
      progress = i === 0 ? outQuad(seg(u, at, at + 1.5)) : pow10(seg(u, at, at + 3));
    const text = valid(value)
      ? i === 0
        ? (Math.floor(value * progress * 100) / 100).toFixed(2) + "%"
        : String(Math.round(value * progress))
      : "-";
    const max = i === 1 ? maxCombo : i === 7 ? z?.tick?.[1] : i === 8 ? z?.tail?.[1] : undefined;
    const suffix = valid(max) && valid(value) ? "/" + max : "";
    const perfect = i === 1 && comboTier(score) === "pfc" && u >= at + 1.5;
    const currentW = scene.line(TORUS, 20, text, countStyle).width,
      maxW = scene.line(TORUS, 12, suffix, countStyle).width;
    const badgeW = perfect ? scene.line(SEMI, 11, "PERFECT").width : 0;
    const left = centre - (currentW + maxW + (perfect ? badgeW + 10 : 0)) / 2;
    scene.add("stat-cell-" + i, x, y + 12, width, 20);
    scene.group(seg(u, at, at + 0.1) * (valid(value) ? 1 : 0.5), () => {
      scene.text("value-" + i, TORUS, 20, text, left + currentW / 2, y + 12, countStyle);
      if (suffix) scene.text("max-" + i, TORUS, 12, suffix, left + currentW + maxW / 2, y + 20, countStyle);
      if (perfect)
        scene.group(seg(u, at + 1.5, at + 1.55), () =>
          scene.text("perfect", SEMI, 11, "PERFECT", left + currentW + maxW + 10 + badgeW / 2, y + 12 + 4.5, {
            ink: ["#66ffcc", "#ff9ad7"],
          }),
        );
    });
  });
}
function footer(scene: LazerScene, u: number) {
  scene.group(seg(u, 0, 0.25), () => {
    scene.rect("bar", 0, 718, 1365.333, 50, 0, "#333");
    scene.rect("replay", CX - 230, 728, 300, 30, 10, "#88b300", true);
    scene.rect("collection", CX + 75, 728, 75, 30, 10, "#444", true);
    scene.rect("favourite", CX + 155, 728, 75, 30, 10, "#444", true);
    scene.icon("download", "FA-Solid", 0xf019, 13, CX - 230 + 142, 743);
    scene.icon("check", "FA-Solid", 0xf00c, 13, CX - 230 + 158, 743);
    scene.icon("book", "FA-Solid", 0xf02d, 13, CX + 112.5, 743);
    scene.icon("heart", "FA-Regular", 0xf004, 13, CX + 192.5, 743);
  });
  scene.group(
    quint(seg(u, 0, 0.15)),
    () => {
      scene.add("back", -5, 718, 105, 50, (ctx) => {
        ctx.shadowColor = "rgba(0,0,0,.2)";
        ctx.shadowBlur = 1;
        ctx.shadowOffsetX = 2;
        ctx.fillStyle = "#ff66aa";
        for (const [x, w] of [
          [45, 60],
          [5, 40],
        ]) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x + w, 0);
          ctx.lineTo(x + w - 5, 50);
          ctx.lineTo(x - 5, 50);
          ctx.closePath();
          ctx.fill();
        }
      });
      scene.texture("back-icon", "icons/LeftCircle.png", 17.5, 743, 25, 25);
      scene.text("back-label", TORUS, 16, "back", 67.5, 735);
    },
    -70 * (1 - quint(seg(u, 0, 0.4))),
  );
}
function buildScene(score: EndScreenScore, fonts: ClientFonts, u: number, lines?: LazerScene["lines"]) {
  if (!fonts.lazer) throw Error("The lazer results fonts are unavailable.");
  const scene = new LazerScene(fonts.lazer, lines);
  const z = score.lazer,
    accuracy = z ? lazerAccuracy(z) : undefined,
    acc = valid(accuracy) ? accuracy : undefined;
  const rank = z?.rank ?? score.recordedLazer?.rank,
    total = z?.score ?? score.recordedLazer?.score;
  const part = quint(seg(u, 0.3, 0.5)),
    separation = 26.5 * (1 - part);
  scene.group(
    u >= 0.3 ? 1 : 0,
    () => {
      scene.rect("top", CX - 180, 101.3, 360, 120, 20, ["#444", "#333"], true);
      scene.add("avatar", CX - 40, 53.3, 80, 80);
      scene.texture("guest", "icons/avatar-guest.png", CX, 93.3, 80, 80, undefined, 20);
      scene.text("player", SEMI, 16, score.player, CX, 133.3, { maxWidth: 340 });
    },
    0,
    separation,
  );
  scene.group(
    1,
    () => {
      scene.rect("mid", CX - 180, 154.1, 360, 586, 20, ["#555", "#333"], true);
      scene.group(seg(u, 0.3, 0.35), () => {
        scene.text("title", SEMI, 20, score.map.title, CX, 164, { maxWidth: 340 });
        scene.text("artist", SEMI, 14, score.map.artist, CX, 184, { maxWidth: 340 });
        accuracyRing(scene, score, rank, acc, u);
        scene.text(
          "score",
          "Torus-Light",
          60,
          valid(total) ? integer.format(Math.round(total * pow10(seg(u, 0.75, 3.75)))) : "-",
          CX,
          465.33,
          { fixedWidth: true, spacing: -5 },
        );
        const h = score.mods.length ? 24 : 20,
          sr = 530.33,
          diff = sr + h;
        difficultyRow(scene, score, sr, h);
        scene.text("difficulty", SEMI, 16, score.map.version, CX, diff, { maxWidth: 340 });
        const prefix = scene.line(TORUS, 12, "mapped by ").width,
          mapperOptions = { maxWidth: 340 - prefix };
        const creator = scene.line(SEMI, 12, score.map.creator, mapperOptions).width;
        scene.text("mapped-by", TORUS, 12, "mapped by ", CX - creator / 2, diff + 16);
        scene.text("mapper", SEMI, 12, score.map.creator, CX + prefix / 2, diff + 16, mapperOptions);
        statistics(scene, score, acc, diff + 48, u);
      });
    },
    0,
    -separation,
  );
  footer(scene, u);
  return scene;
}
export interface LazerResultsLayout {
  parts: EndScreenPart[];
  u: number;
  scene: LazerScene;
  cache: LazerRasterCache;
}
export function layoutLazerResults(score: EndScreenScore, fonts: ClientFonts, u = 5): LazerResultsLayout {
  const scene = buildScene(score, fonts, u);
  return { parts: scene.parts, u, scene, cache: new LazerRasterCache() };
}
export function drawLazerResults(
  ctx: CanvasRenderingContext2D,
  layout: LazerResultsLayout,
  score: EndScreenScore,
  u: number,
  fonts: ClientFonts,
): void {
  const background = layout.cache.get("background", "map", WIDTH, HEIGHT, (off) => {
    off.translate(WIDTH / 2, HEIGHT / 2);
    off.scale(1.05, 1.05);
    off.translate(-WIDTH / 2, -HEIGHT / 2);
    off.filter = "blur(12px) brightness(.5)";
    drawEndScreenBackground(off, score.background);
  });
  ctx.drawImage(background, 0, 0);
  const scene = layout.u === u ? layout.scene : buildScene(score, fonts, u, layout.scene.lines);
  scene.draw(ctx, layout.cache);
}
