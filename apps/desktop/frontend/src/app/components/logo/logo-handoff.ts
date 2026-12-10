/**
 * Where a screen drew its logo and when the logo's intro began, so the next screen can take the logo over in place.
 * Only fresh for a moment after the screen leaves: a screen opened later starts its own logo. Reading never clears it,
 * so React StrictMode's double render sees the same value.
 */
export interface CarriedLogo {
  centerX: number;
  centerY: number;
  size: number;
  /** The `performance.now()` time the logo's intro began. */
  startedAt: number;
}

export const HANDOFF_FRESH_MS = 1000;

export interface LogoHandoff {
  record(logo: CarriedLogo): void;
  markLeft(now?: number): void;
  /**
   * The logo while its screen is still showing or left at most `HANDOFF_FRESH_MS` ago. "Still showing" matters:
   * React renders the screen that replaces it before the old screen's cleanup runs, so that screen reads this
   * before `markLeft`. Only the replacing screen can render while the old one is mounted.
   */
  read(now?: number): CarriedLogo | undefined;
  /** For tests. */
  reset(): void;
}

export function createLogoHandoff(): LogoHandoff {
  let recorded: CarriedLogo | undefined;
  let leftAt: number | undefined;
  return {
    record(logo) {
      recorded = logo;
      leftAt = undefined;
    },
    markLeft(now = performance.now()) {
      leftAt = now;
    },
    read(now = performance.now()) {
      if (!recorded) return undefined;
      if (leftAt === undefined) return recorded;
      return now - leftAt <= HANDOFF_FRESH_MS ? recorded : undefined;
    },
    reset() {
      recorded = undefined;
      leftAt = undefined;
    },
  };
}
