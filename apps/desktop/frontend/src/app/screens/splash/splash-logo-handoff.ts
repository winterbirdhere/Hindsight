import { createLogoHandoff, type CarriedLogo } from "../../components/logo/logo-handoff";

/**
 * Where the splash drew its logo and when the logo's intro began, so the setup screen can take the logo over in
 * place on a first launch. Only fresh for a moment after the splash leaves (see `createLogoHandoff`).
 */
export type SplashLogo = CarriedLogo;
export { HANDOFF_FRESH_MS } from "../../components/logo/logo-handoff";

const splash = createLogoHandoff();

export function recordSplashLogo(logo: SplashLogo): void {
  splash.record(logo);
}

export function markSplashLeft(now?: number): void {
  splash.markLeft(now);
}

/** The splash logo while the splash is still showing or left at most `HANDOFF_FRESH_MS` ago. */
export function readSplashLogo(now?: number): SplashLogo | undefined {
  return splash.read(now);
}

/** For tests. */
export function resetSplashLogo(): void {
  splash.reset();
}
