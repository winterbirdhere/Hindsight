/** Skins without an AnimationFramerate play at 60 frames a second; -1 plays every frame within one second. */
export function animationIndex(time: number, frameCount: number, animationFrameRate = 60) {
  const eachFrameMs = 1000 / (animationFrameRate > 0 ? animationFrameRate : frameCount);
  return Math.max(0, Math.min(frameCount - 1, Math.floor(time / eachFrameMs)));
}
