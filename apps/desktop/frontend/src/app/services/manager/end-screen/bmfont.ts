import { REWIND_FONTS } from "../../../styles/tokens";

export interface BmChar {
  x: number;
  y: number;
  w: number;
  h: number;
  xoffset: number;
  yoffset: number;
  xadvance: number;
  page: number;
}
export interface BmFont {
  chars: Map<number, BmChar>;
  kern: Map<string, number>;
  pageNames: string[];
  pages: CanvasImageSource[];
  base?: number;
}
export function parseBmFont(bytes: ArrayBuffer): Omit<BmFont, "pages"> {
  const view = new DataView(bytes),
    raw = new Uint8Array(bytes);
  if (view.byteLength < 4 || raw[0] !== 66 || raw[1] !== 77 || raw[2] !== 70 || raw[3] !== 3)
    throw Error("Invalid binary BMFont v3 descriptor.");
  const chars = new Map<number, BmChar>(),
    kern = new Map<string, number>(),
    pageNames: string[] = [];
  let base: number | undefined;
  for (let pos = 4; pos < raw.length; ) {
    if (pos + 5 > raw.length) throw Error("Truncated BMFont block.");
    const kind = raw[pos],
      start = pos + 5,
      size = view.getUint32(pos + 1, true),
      end = start + size;
    if (end > raw.length) throw Error("Truncated BMFont block.");
    if (kind === 2) {
      if (size < 15) throw Error("Invalid BMFont common block.");
      base = view.getUint16(start + 2, true);
    } else if (kind === 3) {
      for (let at = start; at < end; ) {
        const stop = raw.indexOf(0, at);
        if (stop < at || stop >= end || stop === at) throw Error("Invalid BMFont page name.");
        pageNames.push(Array.from(raw.subarray(at, stop), (cp) => String.fromCharCode(cp)).join(""));
        at = stop + 1;
      }
    } else if (kind === 4) {
      if (size % 20) throw Error("Invalid BMFont character block.");
      for (let at = start; at < end; at += 20)
        chars.set(view.getUint32(at, true), {
          x: view.getUint16(at + 4, true),
          y: view.getUint16(at + 6, true),
          w: view.getUint16(at + 8, true),
          h: view.getUint16(at + 10, true),
          xoffset: view.getInt16(at + 12, true),
          yoffset: view.getInt16(at + 14, true),
          xadvance: view.getInt16(at + 16, true),
          page: raw[at + 18],
        });
    } else if (kind === 5) {
      if (size % 10) throw Error("Invalid BMFont kerning block.");
      for (let at = start; at < end; at += 10)
        kern.set(view.getUint32(at, true) + "," + view.getUint32(at + 4, true), view.getInt16(at + 8, true));
    }
    pos = end;
  }
  if (!chars.size || !pageNames.length || [...chars.values()].some((g) => g.page >= pageNames.length))
    throw Error("Incomplete BMFont descriptor.");
  return { chars, kern, pageNames, base };
}
export const fallbackFont = (size: number) => size + "px " + REWIND_FONTS.ui;
export type MeasureFallback = (text: string, size: number) => number;
export interface BmTextOptions {
  fixedWidth?: boolean;
  spacing?: number;
  measureFallback?: MeasureFallback;
  maxWidth?: number;
}
export interface BmGlyph {
  code: number;
  x: number;
  y: number;
  w: number;
  h: number;
  page: number;
  sx: number;
  sy: number;
  fallback?: string;
}
export interface BmLine {
  glyphs: BmGlyph[];
  width: number;
  scale: number;
  top: number;
  bottom: number;
  baseline: number;
  text: string;
}
const segmenter =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;
const extender = new RegExp("[\\p{M}\\p{Emoji_Modifier}]", "u");
function* graphemes(text: string) {
  if (!/[^\x20-\x7e]/.test(text)) {
    yield* text;
    return;
  }
  if (segmenter) {
    for (const { segment } of segmenter.segment(text)) yield segment;
    return;
  }
  let cluster = "";
  for (const c of text) {
    if (cluster && c !== "\u200d" && !cluster.endsWith("\u200d") && !extender.test(c)) {
      yield cluster;
      cluster = "";
    }
    cluster += c;
  }
  if (cluster) yield cluster;
}
const proportional = ".,: \u00a0\u202f";
export function layoutBmText(font: BmFont, text: string, size: number, options: BmTextOptions = {}): BmLine {
  const scale = size / 100,
    en = font.chars.get(109)?.w,
    glyphs: BmGlyph[] = [];
  const base = font.chars.get(72) ?? font.chars.get(65);
  const baseline = font.base !== undefined ? font.base * scale : base ? (base.yoffset + base.h) * scale : size * 0.8;
  let width = 0,
    prev = -1,
    top = Infinity,
    bottom = -Infinity;
  const limit = options.maxWidth,
    used: string[] = [];
  for (const ch of graphemes(text)) {
    const code = ch.codePointAt(0) ?? 0,
      g = ch === String.fromCodePoint(code) ? font.chars.get(code) : undefined,
      fixedWidth = options.fixedWidth && en !== undefined && !proportional.includes(ch) ? en * scale : undefined;
    if (prev !== -1)
      width +=
        (options.spacing ?? 0) + (fixedWidth !== undefined ? 0 : (font.kern.get(prev + "," + code) ?? 0) * scale);
    const w = g ? g.w * scale : options.measureFallback?.(ch, size) ?? size;
    const x = width + (fixedWidth !== undefined ? (fixedWidth - w) * 0.5 : g ? g.xoffset * scale : 0),
      y = g ? g.yoffset * scale : 0,
      h = g ? g.h * scale : size;
    glyphs.push({
      code,
      x,
      y,
      w,
      h,
      page: g?.page ?? -1,
      sx: g?.x ?? 0,
      sy: g?.y ?? 0,
      ...(!g ? { fallback: ch } : {}),
    });
    if (h) {
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + h);
    }
    width += fixedWidth ?? (g ? g.xadvance * scale : w);
    prev = code;
    if (limit !== undefined) {
      if (width > limit) {
        const unbounded = { ...options, maxWidth: undefined };
        let shortened = layoutBmText(font, used.join("") + "…", size, unbounded);
        while (used.length && shortened.width > limit) {
          used.pop();
          shortened = layoutBmText(font, used.join("") + "…", size, unbounded);
        }
        return shortened.width <= limit ? shortened : layoutBmText(font, "", size, unbounded);
      }
      used.push(ch);
    }
  }
  return {
    glyphs,
    width,
    scale,
    top: Number.isFinite(top) ? top : 0,
    bottom: Number.isFinite(bottom) ? bottom : 0,
    baseline,
    text,
  };
}
