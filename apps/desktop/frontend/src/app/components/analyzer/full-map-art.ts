import { clampFullMapDim } from "../../services/common/beatmap-background";

export const FULL_MAP_LOWER_RATIO = 0.7;

export function fullMapArtBrightness(dim: number): { colour: number; lower: number } {
  const colour = 1 - clampFullMapDim(dim);
  return {
    colour: Number(colour.toFixed(3)),
    lower: Number((FULL_MAP_LOWER_RATIO * colour).toFixed(3)),
  };
}

export function cssUrl(url: string): string {
  const escaped = url.replace(/["\\]/g, "\\$&").replace(/[\n\r\f]/g, character =>
    "\\" + character.charCodeAt(0).toString(16) + " ",
  );
  return 'url("' + escaped + '")';
}
