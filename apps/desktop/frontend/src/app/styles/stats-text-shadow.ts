/** CSS lists shadows front to back. Canvas paints the same layers in reverse order. */
export const STATS_TEXT_SHADOWS = {
  shaded: [{ y: 1, blur: 3, color: "rgba(0,0,0,0.85)" }],
  unshaded: [
    { y: 0, blur: 2, color: "rgba(0,0,0,0.95)" },
    { y: 0, blur: 2, color: "rgba(0,0,0,0.95)" },
    { y: 1, blur: 4, color: "rgba(0,0,0,0.9)" },
    { y: 0, blur: 12, color: "rgba(0,0,0,0.6)" },
  ],
} as const;

export function statsTextShadowCss(shade: boolean): string {
  const shadows = shade ? STATS_TEXT_SHADOWS.shaded : STATS_TEXT_SHADOWS.unshaded;
  return shadows.map(({ y, blur, color }) => `0 ${y ? `${y}px` : "0"} ${blur}px ${color}`).join(", ");
}
