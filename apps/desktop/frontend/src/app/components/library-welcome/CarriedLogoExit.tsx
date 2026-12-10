import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { RewindLogo } from "../logo/RewindLogo";
import type { CarriedLogo } from "../logo/logo-handoff";

export const CARRIED_EXIT_MS = 300;

/**
 * The setup screen's logo when Let's go lands straight on the Library (no welcome due): it stays where the setup
 * screen drew it, still animating, and fades out while the Library fades in. Then it removes itself.
 */
export function CarriedLogoExit({ logo }: { logo: CarriedLogo }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(false), CARRIED_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <Box
      data-testid="carried-logo-exit"
      aria-hidden="true"
      sx={{
        position: "fixed",
        left: logo.centerX - logo.size / 2,
        top: logo.centerY - logo.size / 2,
        width: logo.size,
        height: logo.size,
        pointerEvents: "none",
        zIndex: 1,
        animation: `carriedLogoOut ${CARRIED_EXIT_MS}ms ease forwards`,
        "@keyframes carriedLogoOut": { from: { opacity: 1 }, to: { opacity: 0 } },
      }}
    >
      <RewindLogo variant="animated" size={logo.size} startedAt={logo.startedAt} />
    </Box>
  );
}
