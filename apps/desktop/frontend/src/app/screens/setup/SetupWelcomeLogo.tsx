import { Box } from "@mui/material";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { INTRO_MS } from "../../components/logo/logo-geometry";
import { RewindLogo } from "../../components/logo/RewindLogo";
import type { SplashLogo } from "../splash/splash-logo-handoff";
import { markSetupLeft, recordSetupLogo } from "./setup-logo-handoff";

export const LOGO_SIZE = 210;
export const GLIDE_MS = 800;
export const GLIDE_EASE = "cubic-bezier(.65,0,.2,1)";
const PULSE_MS = 1500;
const BURST_MS = 450;
const HIT_MS = 300;

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)")?.matches === true;

interface Glide {
  transform: string;
  transition?: string;
}

/**
 * The setup screen's logo. With a splash hand-off it continues the splash logo's animation and glides from where the
 * splash drew it; otherwise it plays its intro in place. Then two rings pulse out on a steady beat, the logo beating
 * with the first. Reduced motion: the still logo, no rings, no glide.
 *
 * Leaving (Let's go): the idle rings stop, one ring bursts outward and the logo beats once. Its place and clock are
 * recorded so the Library welcome takes the same logo over.
 */
export function SetupWelcomeLogo({ handoff, leaving = false }: { handoff?: SplashLogo; leaving?: boolean }) {
  const [reduced] = useState(prefersReducedMotion);
  // The logo's clock: the splash's when it was handed over, otherwise this screen's own start.
  const [startedAt] = useState(() => handoff?.startedAt ?? performance.now());
  const wrapper = useRef<HTMLDivElement>(null);
  const [glide, setGlide] = useState<Glide | undefined>(undefined);

  useLayoutEffect(() => {
    const box = wrapper.current;
    if (!handoff || reduced || !box) return undefined;
    const rect = box.getBoundingClientRect();
    const dx = handoff.centerX - (rect.left + rect.width / 2);
    const dy = handoff.centerY - (rect.top + rect.height / 2);
    setGlide({ transform: `translate(${dx}px, ${dy}px) scale(${handoff.size / LOGO_SIZE})` });
    const frame = window.requestAnimationFrame(() =>
      setGlide({ transform: "none", transition: `transform ${GLIDE_MS}ms ${GLIDE_EASE}` }),
    );
    return () => window.cancelAnimationFrame(frame);
    // The hand-off is read once when the screen opens; later renders must not restart the glide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const box = wrapper.current;
    if (!leaving || !box) return;
    const rect = box.getBoundingClientRect();
    recordSetupLogo({ centerX: rect.left + rect.width / 2, centerY: rect.top + rect.height / 2, size: LOGO_SIZE, startedAt });
  }, [leaving, startedAt]);
  useEffect(() => () => markSetupLeft(), []);

  // The pulse starts once the logo has landed: after the glide, or after its own intro.
  const pulseStart = handoff ? GLIDE_MS : INTRO_MS;

  return (
    <Box
      ref={wrapper}
      data-testid="setup-logo"
      style={glide}
      sx={{ position: "relative", width: LOGO_SIZE, height: LOGO_SIZE, flex: "none" }}
    >
      {!reduced && leaving && (
        <Box
          data-testid="setup-burst"
          aria-hidden="true"
          sx={{
            position: "absolute",
            inset: 0,
            borderRadius: "50%",
            boxShadow: "0 0 0 2.5px rgba(255,156,188,.9)",
            opacity: 0,
            animation: `setupBurst ${BURST_MS}ms cubic-bezier(.2,.7,.2,1) forwards`,
            "@keyframes setupBurst": {
              from: { transform: "scale(1)", opacity: 0.9 },
              to: { transform: "scale(1.6)", opacity: 0 },
            },
          }}
        />
      )}
      {!reduced &&
        !leaving &&
        [0, PULSE_MS / 2].map((offset) => (
          <Box
            key={offset}
            data-testid="setup-ring"
            aria-hidden="true"
            sx={{
              position: "absolute",
              inset: 0,
              borderRadius: "50%",
              boxShadow: "0 0 0 2px rgba(255,156,188,.5)",
              opacity: 0,
              animation: `setupRing ${PULSE_MS}ms cubic-bezier(.2,.7,.2,1) ${pulseStart + offset}ms infinite`,
              "@keyframes setupRing": {
                from: { transform: "scale(1)", opacity: 0.55 },
                to: { transform: "scale(1.7)", opacity: 0 },
              },
            }}
          />
        ))}
      <Box
        sx={{
          position: "relative",
          width: LOGO_SIZE,
          height: LOGO_SIZE,
          ...(reduced
            ? {}
            : leaving
              ? {
                  animation: `setupHit ${HIT_MS}ms ease-out`,
                  "@keyframes setupHit": { from: { transform: "scale(1.07)" }, to: { transform: "scale(1)" } },
                }
              : {
                animation: `setupBeat ${PULSE_MS}ms ease-out ${pulseStart}ms infinite`,
                "@keyframes setupBeat": {
                  "0%": { transform: "scale(1.035)" },
                  "30%": { transform: "scale(1)" },
                  "100%": { transform: "scale(1)" },
                },
              }),
        }}
      >
        <RewindLogo variant="animated" size={LOGO_SIZE} startedAt={startedAt} />
      </Box>
    </Box>
  );
}
