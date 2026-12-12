import { useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Box, Portal } from "@mui/material";
import { RewindLogo } from "./RewindLogo";
import type { CarriedLogo } from "./logo-handoff";
import { GLIDE_EASE, GLIDE_MS } from "../../screens/setup/SetupWelcomeLogo";

interface Landing {
  left: number;
  top: number;
  transform: string;
  transition?: string;
}

/**
 * Glides a logo carried from the previous screen into `target`, the next screen's own logo slot, keeping the logo's
 * clock so its animation carries on. It is portalled, so a clipping parent never cuts it off mid-glide. `onLanded`
 * fires once it rests on the slot: the slot then shows its own logo in the same place and size.
 */
export function CarriedLogoLanding({
  from,
  target,
  size,
  onLanded,
}: {
  from: CarriedLogo;
  target: RefObject<HTMLElement | null>;
  size: number;
  onLanded(): void;
}) {
  const [landing, setLanding] = useState<Landing | undefined>(undefined);

  useLayoutEffect(() => {
    const slot = target.current;
    if (!slot) {
      onLanded();
      return undefined;
    }
    const rect = slot.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    setLanding({
      left: centerX - size / 2,
      top: centerY - size / 2,
      transform: `translate(${from.centerX - centerX}px, ${from.centerY - centerY}px) scale(${from.size / size})`,
    });
    // The glide is timed from the frame it starts on, not from mount: the first mount of the main screen can hold
    // that frame back, and a timer started earlier would swap in the slot's logo while the glide is still moving.
    let timer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      flushSync(() =>
        setLanding(current => current && { ...current, transform: "none", transition: `transform ${GLIDE_MS}ms ${GLIDE_EASE}` }),
      );
      timer = window.setTimeout(onLanded, GLIDE_MS);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // The glide is measured once, when the next screen opens; later renders must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!landing) return null;
  return (
    <Portal>
      <Box
        data-testid="carried-logo-landing"
        aria-hidden="true"
        style={{
          position: "fixed",
          left: landing.left,
          top: landing.top,
          width: size,
          height: size,
          transform: landing.transform,
          transition: landing.transition,
          pointerEvents: "none",
          zIndex: 1300,
        }}
      >
        <RewindLogo variant="animated" size={size} startedAt={from.startedAt} />
      </Box>
    </Portal>
  );
}
