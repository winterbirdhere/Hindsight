import type { EndScreenKind } from "./end-screen-plan";
import { END_SCREEN_FADE_SECONDS, END_SCREEN_SECONDS } from "./end-screen-plan";

const unit = (x: number) => Math.max(0, Math.min(1, x));
export const seg = (t: number, start: number, end: number) => unit((t - start) / (end - start));
export const out3 = (x: number) => 1 - (1 - unit(x)) ** 3;
export const expo = (x: number) => (x >= 1 ? 1 : 1 - 2 ** (-10 * unit(x)));
export const quint = (x: number) => 1 - (1 - unit(x)) ** 5;
export const outQuad = (x: number) => 1 - (1 - unit(x)) ** 2;
export const inQuad = (x: number) => unit(x) ** 2;
export const pow10 = (x: number) => 1 - (1 - unit(x)) ** 10;
export function outBounce(value: number): number {
  const x = unit(value);
  const n = 7.5625,
    d = 2.75;
  if (x < 1 / d) return n * x ** 2;
  if (x < 2 / d) return n * (x - 1.5 / d) ** 2 + 0.75;
  if (x < 2.5 / d) return n * (x - 2.25 / d) ** 2 + 0.9375;
  return n * (x - 2.625 / d) ** 2 + 0.984375;
}

export function overlayAt(kind: EndScreenKind, u: number, paired = false) {
  const fadeOpacity = out3(seg(u, END_SCREEN_SECONDS - END_SCREEN_FADE_SECONDS, END_SCREEN_SECONDS));
  if (paired) {
    const t = seg(u, 0, 0.24);
    return { replayOpacity: 1 - t * t * (3 - 2 * t), dipOpacity: 0, fadeOpacity };
  }
  if (kind === "stable") {
    return {
      replayOpacity: u < 0.17 ? 1 : 0,
      dipOpacity: u < 0.17 ? seg(u, 0, 0.17) : 1 - seg(u, 0.32, 0.76),
      fadeOpacity,
    };
  }
  const replayOpacity = kind === "lazer" ? 1 - seg(u, 0, 0.25) : 1 - out3(seg(u, 0, 0.45));
  return { replayOpacity, dipOpacity: 0, fadeOpacity };
}
