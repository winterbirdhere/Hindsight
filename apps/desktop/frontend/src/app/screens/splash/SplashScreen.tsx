import { Box, ButtonBase } from "@mui/material";
import { useLayoutEffect, useRef, useState } from "react";
import { RewindLogo } from "../../components/logo/RewindLogo";
import { startupCaption, STARTUP_STEPS, StartupProgress } from "../../services/startup/startup-steps";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { quietTextButton } from "../../components/analyzer/incident-format";
import { markSplashLeft, recordSplashLogo } from "./splash-logo-handoff";

const LOGO_SIZE = 220;

/** Card 7a. The bar shows completed startup steps, never a timer. */
export function SplashScreen({ progress, onRetry }: { progress: StartupProgress; onRetry?: () => void }) {
  const { label, counter, fraction } = startupCaption(progress);
  const [logoStart] = useState(() => performance.now());
  const logoBox = useRef<HTMLDivElement>(null);

  // Record where the logo sits so a first-launch setup screen can take it over in place.
  useLayoutEffect(() => {
    const record = () => {
      const box = logoBox.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      recordSplashLogo({
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2,
        size: rect.width || LOGO_SIZE,
        startedAt: logoStart,
      });
    };
    record();
    window.addEventListener("resize", record);
    return () => {
      window.removeEventListener("resize", record);
      markSplashLeft();
    };
  }, [logoStart]);

  return (
    <Box
      sx={{
        width: "100vw",
        height: "100vh",
        display: "grid",
        placeItems: "center",
        background: "radial-gradient(circle at 50% 42%, #17181d, #0b0b0d 60%)",
        color: REWIND_COLORS.textPrimary,
        fontFamily: REWIND_FONTS.ui,
      }}
    >
      <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "34px", marginTop: "-24px" }}>
        <Box ref={logoBox} sx={{ width: LOGO_SIZE, height: LOGO_SIZE, display: "grid", placeItems: "center" }}>
          <RewindLogo variant="animated" size={LOGO_SIZE} startedAt={logoStart} />
        </Box>
        <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "20px" }}>
          <Box
            component="span"
            sx={{ font: `600 34px/1 ${REWIND_FONTS.ui}`, letterSpacing: "-0.04em", color: REWIND_COLORS.textPrimary }}
          >
            Hindsight
          </Box>
          {progress.failed ? (
            <Box
              role="alert"
              sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "8px", fontSize: 13, color: REWIND_COLORS.textSecondary }}
            >
              <span>Hindsight couldn’t start. It stopped at “{label}”.</span>
              <ButtonBase onClick={onRetry} sx={quietTextButton}>
                Try again
              </ButtonBase>
            </Box>
          ) : <Box sx={{ width: 240 }}>
            <Box
              role="progressbar"
              aria-label="Starting Hindsight"
              aria-valuemin={0}
              aria-valuemax={STARTUP_STEPS.length}
              aria-valuenow={Math.min(progress.stepIndex, STARTUP_STEPS.length)}
              sx={{ height: 2, borderRadius: "1px", overflow: "hidden", background: "rgba(255,255,255,0.12)" }}
            >
              <Box
                sx={{
                  height: 2,
                  width: `${fraction * 100}%`,
                  background: REWIND_COLORS.textPrimary,
                  transition: "width 300ms ease-out",
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              />
            </Box>
            <Box
              sx={{
                marginTop: "12px",
                display: "flex",
                justifyContent: "space-between",
                font: `12px ${REWIND_FONTS.mono}`,
                color: REWIND_COLORS.textSecondary,
              }}
            >
              <span>{label}</span>
              <Box component="span" sx={{ color: REWIND_COLORS.textDim }}>
                {counter}
              </Box>
            </Box>
          </Box>}
        </Box>
      </Box>
    </Box>
  );
}
