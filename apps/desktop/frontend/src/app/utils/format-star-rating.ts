/** Mirrors osu! FormatUtils.FormatStarRating: never round up a difficulty threshold. */
export function starHundredths(value: number): number {
  // Compare in stars so exact decimal inputs such as 4.10 do not lose a hundredth to binary multiplication.
  const nearest = Math.round(value * 100);
  return nearest / 100 > value ? nearest - 1 : nearest;
}

export function formatStarRating(starRating: number | null | undefined): string {
  return starRating != null && Number.isFinite(starRating) && starRating >= 0
    ? (starHundredths(starRating) / 100).toFixed(2) : "—";
}
