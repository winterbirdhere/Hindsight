/** Only these codes may cross the artwork boundary. Never render filesystem errors or paths. */
export const ARTWORK_HINTS = {
  size: "The map or image exceeds 16 MiB.",
  dimensions: "The background has invalid or oversized dimensions.",
  format: "The background isn’t a recognized PNG or JPEG.",
  decode: "The background couldn’t be decoded. Check the image file.",
  thumbnail: "The artwork preview exceeds the thumbnail limit.",
  read: "The map or image couldn’t be read. Check file access.",
  missing: "A source file is missing. Check the map folder.",
  changed: "The map or image changed. Rescan its source.",
  map: "The beatmap file couldn’t be read. Check its format.",
} as const;
export type ArtworkReason = keyof typeof ARTWORK_HINTS;
