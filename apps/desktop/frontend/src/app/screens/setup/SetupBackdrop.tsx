import { useEffect, useRef } from "react";
import { advanceTriangles, continueTriangles, drawTriangles, keepTriangles } from "./setup-triangles";

const MAX_STEP_S = 0.1;

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)")?.matches === true;

/**
 * Faint upright triangles drifting slowly up behind the setup screen and the Library welcome. The welcome continues
 * the field the setup screen left, so the triangles carry across Let's go. The loop runs only while mounted and the
 * window is visible; under reduced motion they are drawn once and stay still.
 */
export function SetupBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return undefined;

    let triangles = continueTriangles(Math.random, performance.now());
    keepTriangles(triangles, performance.now());
    let width = 0;
    let height = 0;
    const size = () => {
      const ratio = window.devicePixelRatio || 1;
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const draw = () => drawTriangles(ctx, triangles, width, height);

    size();
    draw();
    const onResize = () => {
      size();
      draw();
    };
    window.addEventListener("resize", onResize);

    if (prefersReducedMotion()) {
      return () => {
        keepTriangles(triangles, performance.now());
        window.removeEventListener("resize", onResize);
      };
    }

    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      const seconds = last === 0 ? 0 : Math.min(MAX_STEP_S, Math.max(0, (now - last) / 1000));
      last = now;
      triangles = advanceTriangles(triangles, seconds);
      keepTriangles(triangles, now);
      draw();
      frame = window.requestAnimationFrame(tick);
    };
    const start = () => {
      if (frame !== 0 || document.visibilityState !== "visible") return;
      last = 0;
      frame = window.requestAnimationFrame(tick);
    };
    const stop = () => {
      if (frame === 0) return;
      window.cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.visibilityState === "visible" ? start() : stop());

    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      stop();
      keepTriangles(triangles, performance.now());
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ position: "fixed", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
    />
  );
}
