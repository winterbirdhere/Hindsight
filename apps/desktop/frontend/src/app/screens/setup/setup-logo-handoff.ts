import { createLogoHandoff, type CarriedLogo } from "../../components/logo/logo-handoff";

/**
 * Where the setup screen drew its logo when Let's go was pressed, and when the logo's intro began, so the Library
 * welcome can take the logo over in place. Only fresh for a moment after the setup screen leaves.
 */
const setup = createLogoHandoff();

export function recordSetupLogo(logo: CarriedLogo): void {
  setup.record(logo);
}

export function markSetupLeft(now?: number): void {
  setup.markLeft(now);
}

/** The setup logo while the setup screen is still showing or left at most `HANDOFF_FRESH_MS` ago. */
export function readSetupLogo(now?: number): CarriedLogo | undefined {
  return setup.read(now);
}

/** For tests. */
export function resetSetupLogo(): void {
  setup.reset();
}
