import type { EndScreenPart } from "./hindsight-card";
import type { LazerClientFonts } from "./end-screen-assets";
import { fallbackFont, layoutBmText, type BmFont, type BmLine, type BmTextOptions } from "./bmfont";
import { imageSize } from "./end-screen-background";

const SCALE = 1080 / 768;
type Matrix = readonly [number, number, number, number, number, number];
const identity: Matrix = [1, 0, 0, 1, 0, 0];
function compose([a, b, c, d, e, f]: Matrix, [A, B, C, D, E, F]: Matrix): Matrix {
  return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}
export type Ink = string | readonly [string, string];
function fill(ctx: CanvasRenderingContext2D, ink: Ink, h: number, y = 0) {
  if (typeof ink === "string") return ink;
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, ink[0]);
  g.addColorStop(1, ink[1]);
  return g;
}
export function corners(ctx: CanvasRenderingContext2D, w: number, h: number, r: number, superellipse = false) {
  ctx.beginPath();
  const k = superellipse ? 0.66 : 0.552285;
  const c = r * k;
  ctx.moveTo(r, 0);
  ctx.lineTo(w - r, 0);
  ctx.bezierCurveTo(w - r + c, 0, w, r - c, w, r);
  ctx.lineTo(w, h - r);
  ctx.bezierCurveTo(w, h - r + c, w - r + c, h, w - r, h);
  ctx.lineTo(r, h);
  ctx.bezierCurveTo(r - c, h, 0, h - r + c, 0, h - r);
  ctx.lineTo(0, r);
  ctx.bezierCurveTo(0, r - c, r - c, 0, r, 0);
  ctx.closePath();
}
interface CachedImage {
  key: string;
  image: HTMLCanvasElement;
}
export class LazerRasterCache {
  // Each named control retains only its current raster, including animated rank colours and rolling numbers.
  private slots = new Map<string, CachedImage>();
  get(slot: string, key: string, w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
    const old = this.slots.get(slot);
    if (old?.key === key) return old.image;
    const image = old?.image ?? document.createElement("canvas");
    image.width = Math.max(1, Math.ceil(w));
    image.height = Math.max(1, Math.ceil(h));
    const ctx = image.getContext("2d");
    if (!ctx) throw Error("Canvas 2D is unavailable.");
    draw(ctx);
    this.slots.set(slot, { key, image });
    return image;
  }
}
type Paint = (ctx: CanvasRenderingContext2D, cache: LazerRasterCache) => void;
interface Item {
  matrix: Matrix;
  alpha: number;
  x: number;
  y: number;
  paint: Paint;
}
export interface TextOptions extends BmTextOptions {
  ink?: Ink;
  shadow?: boolean;
  shadowAlpha?: number;
  shadowOffset?: number;
  maxWidth?: number;
  centreInk?: boolean;
  glow?: string;
}
function rasterText(ctx: CanvasRenderingContext2D, font: BmFont, line: BmLine, size: number, ink: Ink, dy: number) {
  ctx.fillStyle = "#fff";
  for (const g of line.glyphs) {
    if (!g.w || !g.h) continue;
    if (g.fallback) {
      ctx.font = fallbackFont(size);
      ctx.textBaseline = "alphabetic";
      ctx.fillText(g.fallback, g.x, line.baseline + dy);
    } else {
      const img = font.pages[g.page];
      if (img) ctx.drawImage(img, g.sx, g.sy, g.w / line.scale, g.h / line.scale, g.x, g.y + dy, g.w, g.h);
    }
  }
  if (ink !== "#fff") {
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = fill(ctx, ink, size);
    ctx.fillRect(-size, -size, line.width + 2 * size, 3 * size);
  }
}
export class LazerScene {
  readonly parts: EndScreenPart[] = [];
  private items: Item[] = [];
  private matrix: Matrix = identity;
  private alpha = 1;
  // Shared across frames of one export. Atlas lines and fitted metadata compete within a fixed bound.
  constructor(readonly fonts: LazerClientFonts, readonly lines = new Map<string, BmLine>()) {}
  group(alpha: number, fn: () => void, x = 0, y = 0, scale = 1, rotate = 0, cx = 0, cy = 0) {
    const previous = this.matrix,
      previousAlpha = this.alpha;
    const a = Math.cos(rotate) * scale,
      b = Math.sin(rotate) * scale;
    this.matrix = compose(previous, [a, b, -b, a, x + cx - a * cx + b * cy, y + cy - b * cx - a * cy]);
    this.alpha *= alpha;
    fn();
    this.matrix = previous;
    this.alpha = previousAlpha;
  }
  add(name: string, x: number, y: number, w: number, h: number, paint?: Paint, text?: string) {
    if (name) {
      const [a, b, c, d, e, f] = this.matrix;
      const X = (a * x + c * y + e) * SCALE,
        Y = (b * x + d * y + f) * SCALE;
      this.parts.push({
        name,
        x: X + Math.min(0, a * w * SCALE) + Math.min(0, c * h * SCALE),
        y: Y + Math.min(0, b * w * SCALE) + Math.min(0, d * h * SCALE),
        w: (Math.abs(a * w) + Math.abs(c * h)) * SCALE,
        h: (Math.abs(b * w) + Math.abs(d * h)) * SCALE,
        text,
      });
    }
    if (paint && this.alpha > 0) this.items.push({ matrix: this.matrix, alpha: this.alpha, x, y, paint });
  }
  rect(name: string, x: number, y: number, w: number, h: number, r: number, ink: Ink, squircle = false) {
    this.add(name, x, y, w, h, (ctx) => {
      corners(ctx, w, h, r, squircle);
      ctx.fillStyle = fill(ctx, ink, h);
      ctx.fill();
    });
  }
  line(key: string, size: number, text: string, options: TextOptions = {}) {
    const signature = [key, size, options.spacing, options.fixedWidth, options.maxWidth, text].join("|");
    const hit = this.lines.get(signature);
    if (hit) {
      this.lines.delete(signature);
      this.lines.set(signature, hit);
      return hit;
    }
    const font = this.fonts.bmfonts.get(key);
    if (!font) throw Error("Missing lazer font: " + key);
    const line = layoutBmText(font, text, size, { ...options, measureFallback: this.fonts.measureFallback });
    const oldest = this.lines.size >= 128 ? this.lines.keys().next().value : undefined;
    if (oldest !== undefined) this.lines.delete(oldest);
    this.lines.set(signature, line);
    return line;
  }
  text(name: string, key: string, size: number, text: string, cx: number, y: number, options: TextOptions = {}) {
    const line = this.line(key, size, text, options);
    text = line.text;
    const font = this.fonts.bmfonts.get(key),
      ink = options.ink ?? "#fff";
    if (!font) throw Error("Missing lazer font: " + key);
    const dy = options.centreInk ? (size - line.top - line.bottom) / 2 : 0;
    const signature = [key, size, text, options.spacing, !!options.fixedWidth, ink, dy].join("|");
    this.add(
      name,
      cx - line.width / 2,
      y,
      line.width,
      size,
      (ctx, cache) => {
        // Preserve glyph overhang and downsampling detail at supported video sizes.
        const pad = Math.ceil(size / 2) + 2,
          supersample = 2;
        const image = cache.get(
          "text/" + name,
          signature,
          (line.width + 2 * pad) * supersample,
          (size + 2 * pad) * supersample,
          (off) => {
            off.scale(supersample, supersample);
            off.translate(pad, pad);
            rasterText(off, font, line, size, ink, dy);
          },
        );
        if (options.glow) {
          ctx.filter = "drop-shadow(0 0 6px " + options.glow + ") drop-shadow(0 0 16px " + options.glow + "99)";
        } else if (options.shadow !== false) {
          ctx.shadowColor = "rgba(0,0,0," + (options.shadowAlpha ?? 0.2) + ")";
          ctx.shadowOffsetY =
            size * (options.shadowOffset ?? 0.06) * Math.hypot(ctx.getTransform().c, ctx.getTransform().d);
        }
        ctx.drawImage(image, -pad, -pad, image.width / supersample, image.height / supersample);
      },
      text,
    );
  }
  texture(name: string, path: string, cx: number, cy: number, w: number, h: number, colour?: string, clipRadius = 0) {
    const image = this.fonts.textures.get(path);
    if (!image) return;
    const [iw, ih] = imageSize(image),
      factor = Math.min(w / iw, h / ih),
      dw = iw * factor,
      dh = ih * factor;
    this.add(name, cx - dw / 2, cy - dh / 2, dw, dh, (ctx, cache) => {
      if (clipRadius) {
        corners(ctx, dw, dh, clipRadius, true);
        ctx.clip();
      }
      if (!colour || colour === "#fff") {
        ctx.drawImage(image, 0, 0, dw, dh);
        return;
      }
      const mask = cache.get("icon/" + name, path + colour, iw, ih, (off) => {
        off.drawImage(image, 0, 0);
        off.globalCompositeOperation = "multiply";
        off.fillStyle = colour;
        off.fillRect(0, 0, iw, ih);
        off.globalCompositeOperation = "destination-in";
        off.drawImage(image, 0, 0);
      });
      ctx.drawImage(mask, 0, 0, dw, dh);
    });
  }
  icon(name: string, key: string, code: number, box: number, cx: number, cy: number, ink = "#fff") {
    const font = this.fonts.bmfonts.get(key);
    const g = font?.chars.get(code);
    if (!g || !font) return;
    const s = box / Math.max(g.w, g.h),
      w = g.w * s,
      h = g.h * s;
    this.add(name, cx - w / 2, cy - h / 2, w, h, (ctx, cache) => {
      const image = font.pages[g.page];
      if (ink === "#fff") {
        ctx.drawImage(image, g.x, g.y, g.w, g.h, 0, 0, w, h);
        return;
      }
      const tinted = cache.get("fa/" + name, ink, g.w, g.h, (off) => {
        off.drawImage(image, g.x, g.y, g.w, g.h, 0, 0, g.w, g.h);
        off.globalCompositeOperation = "source-in";
        off.fillStyle = ink;
        off.fillRect(0, 0, g.w, g.h);
      });
      ctx.drawImage(tinted, 0, 0, w, h);
    });
  }
  draw(ctx: CanvasRenderingContext2D, cache: LazerRasterCache) {
    ctx.save();
    ctx.scale(SCALE, SCALE);
    for (const { matrix, alpha, x, y, paint } of this.items) {
      ctx.save();
      ctx.transform(...matrix);
      ctx.translate(x, y);
      ctx.globalAlpha *= alpha;
      paint(ctx, cache);
      ctx.restore();
    }
    ctx.restore();
  }
}
