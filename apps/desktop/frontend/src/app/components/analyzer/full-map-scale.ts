import { useLayoutEffect, useState, type RefObject } from "react";

export const FULL_MAP_DESIGN_SIZE = { width: 1920, height: 1040 } as const;
export const FULL_MAP_MIN_SCALE = 0.72;

export function fullMapScale(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1100 || height < 700) return 1;
  return Math.max(FULL_MAP_MIN_SCALE, Math.min(1, width / FULL_MAP_DESIGN_SIZE.width, height / FULL_MAP_DESIGN_SIZE.height));
}

export function useFullMapScale(ref: RefObject<HTMLElement | null>): number {
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const viewport = ref.current;
    if (!viewport) return;
    const measure = () => setScale(fullMapScale(viewport.clientWidth, viewport.clientHeight));
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(([entry]) => {
        if (entry) setScale(fullMapScale(entry.contentRect.width, entry.contentRect.height));
      });
      observer.observe(viewport);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref]);
  return scale;
}
