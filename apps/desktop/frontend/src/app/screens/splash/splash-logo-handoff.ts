/**
 * Where the splash drew its logo and when the logo's intro began, so the setup screen can take the logo over in
 * place on a first launch. Only fresh for a moment after the splash leaves: a setup screen opened later starts its
 * own logo. Reading never clears it, so React StrictMode's double render sees the same value.
 */
export interface SplashLogo {
  centerX: number;
  centerY: number;
  size: number;
  /** The `performance.now()` time the splash logo's intro began. */
  startedAt: number;
}

export const HANDOFF_FRESH_MS = 1000;

let recorded: SplashLogo | undefined;
let leftAt: number | undefined;

export function recordSplashLogo(logo: SplashLogo): void {
  recorded = logo;
  leftAt = undefined;
}

export function markSplashLeft(now: number = performance.now()): void {
  leftAt = now;
}

/**
 * The splash logo while the splash is still showing or left at most `HANDOFF_FRESH_MS` ago. "Still showing" matters:
 * React renders the screen that replaces the splash before the splash's cleanup runs, so that screen reads this
 * before `markSplashLeft`. Only the replacing screen can render while the splash is mounted.
 */
export function readSplashLogo(now: number = performance.now()): SplashLogo | undefined {
  if (!recorded) return undefined;
  if (leftAt === undefined) return recorded;
  return now - leftAt <= HANDOFF_FRESH_MS ? recorded : undefined;
}

/** For tests. */
export function resetSplashLogo(): void {
  recorded = undefined;
  leftAt = undefined;
}
