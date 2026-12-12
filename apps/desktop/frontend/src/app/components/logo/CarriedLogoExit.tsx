import { useEffect, useState } from "react";
import { Box, Portal } from "@mui/material";
import { RewindLogo } from "./RewindLogo";
import type { CarriedLogo } from "./logo-handoff";

export const CARRIED_EXIT_MS = 300;

/**
 * The setup screen's logo when Let's go can't land it (the main screen isn't showing its empty stage): it stays where
 * the setup screen drew it, still animating, and fades out. Then it removes itself. Portalled, so no clipping parent
 * cuts it off.
 */
export function CarriedLogoExit({ logo }: { logo: CarriedLogo }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(false), CARRIED_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <Portal>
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
        zIndex: 1300,
        animation: `carriedLogoOut ${CARRIED_EXIT_MS}ms ease forwards`,
        "@keyframes carriedLogoOut": { from: { opacity: 1 }, to: { opacity: 0 } },
      }}
    >
      <RewindLogo variant="animated" size={logo.size} startedAt={logo.startedAt} />
    </Box>
    </Portal>
  );
}
