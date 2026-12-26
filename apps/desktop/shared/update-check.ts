export type UpdateCheckResult = { status: "NEWER"; version: string } | { status: "CURRENT" } | { status: "UNAVAILABLE" };

/** The parts of "0.9.8" or "1.0.0-beta.2", or undefined for any other text. */
export function parseVersion(text: string): { numbers: number[]; suffix: string } | undefined {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,40}))?$/.exec(text);
  return match ? { numbers: match.slice(1, 4).map(Number), suffix: match[4] ?? "" } : undefined;
}

/** False when either text is not a version. "1.0.0-beta.2" comes before "1.0.0". */
export function isNewerVersion(candidate: string, than: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(than);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] > b.numbers[i];
  if (!a.suffix || !b.suffix) return !a.suffix && !!b.suffix;
  return a.suffix.localeCompare(b.suffix, "en", { numeric: true }) > 0;
}

export const releasePageURL = (version: string) =>
  `https://github.com/winterbirdhere/Hindsight/releases/tag/v${version}`;
