import { MAX_CLIP_VIDEO_FRAMES } from "../../../../../../shared/clip-export";
import { createClipFramePlan } from "../clip-export-types";
import type { ClipExportFrameRate } from "../clip-export-types";

export type EndScreenChoice = "off" | "client" | "hindsight";
export type EndScreenKind = "stable" | "lazer" | "hindsight";
export type EndScreenFallback = "failed" | "stable-files-missing" | "lazer-files-missing" | "score-data-missing";
export type ReplayCompletion = "passed" | "failed" | "unknown";

export const END_SCREEN_SECONDS = 5;
export const END_SCREEN_FADE_SECONDS = 0.5;
export const END_SCREEN_LEAD_SECONDS: Readonly<Record<EndScreenKind, number>> = {
  stable: 2.05,
  lazer: 1,
  hindsight: 0,
};

export interface EndScreenResolution {
  kind: EndScreenKind | "off";
  fallback?: EndScreenFallback;
  off?: "chosen" | "clip-stops-early";
}

export function resolveEndScreen(input: {
  choice: EndScreenChoice;
  client: "stable" | "lazer";
  completion: ReplayCompletion;
  clipReachesEnd: boolean;
  clientAssets: { stable: boolean; lazer: boolean };
  stableCountsComplete: boolean;
}): EndScreenResolution {
  if (input.choice === "off") return { kind: "off", off: "chosen" };
  if (!input.clipReachesEnd) return { kind: "off", off: "clip-stops-early" };
  if (input.choice === "hindsight") return { kind: "hindsight" };
  if (input.completion === "failed") return { kind: "hindsight", fallback: "failed" };
  if (!input.clientAssets[input.client]) {
    return { kind: "hindsight", fallback: input.client === "stable" ? "stable-files-missing" : "lazer-files-missing" };
  }
  if (input.client === "stable" && !input.stableCountsComplete)
    return { kind: "hindsight", fallback: "score-data-missing" };
  return { kind: input.client };
}

export interface EndScreenFramePlan {
  frameCount: number;
  replayFrames: number;
  screenFrames: number;
  transitionMs: number;
  audioEndMs: number;
  durationSeconds: number;
  addedFrames: number;
  sceneAt(index: number): { replayMs: number; screenSeconds?: number };
}

export function createEndScreenFramePlan(input: {
  startMs: number;
  endMs: number;
  playEndMs: number;
  playbackRate: number;
  fps: ClipExportFrameRate;
  kind: EndScreenKind;
  clockDurationMs: number;
}): EndScreenFramePlan {
  const { startMs, endMs, playEndMs, playbackRate, fps, kind, clockDurationMs } = input;
  const clip = createClipFramePlan(startMs, endMs, playbackRate, fps);
  if (!Number.isFinite(playEndMs) || endMs < playEndMs || !Number.isFinite(clockDurationMs) || clockDurationMs < 0) {
    throw new Error("Invalid end-screen frame plan");
  }
  const transitionMs = Math.max(endMs, playEndMs + END_SCREEN_LEAD_SECONDS[kind] * 1000 * playbackRate);
  const replay = createClipFramePlan(startMs, transitionMs, playbackRate, fps);
  const screenFrames = Math.round(END_SCREEN_SECONDS * fps);
  const frameCount = replay.frameCount + screenFrames;
  if (frameCount > MAX_CLIP_VIDEO_FRAMES) throw new Error("The clip contains too many frames");
  return {
    frameCount,
    replayFrames: replay.frameCount,
    screenFrames,
    transitionMs,
    durationSeconds: frameCount / fps,
    audioEndMs: Math.min(clockDurationMs, transitionMs + END_SCREEN_SECONDS * 1000 * playbackRate),
    addedFrames: frameCount - clip.frameCount,
    sceneAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new Error("Invalid clip frame index");
      if (index < replay.frameCount) return { replayMs: Math.min(clockDurationMs, replay.timeAt(index)) };
      const screenSeconds = (index - replay.frameCount) / fps;
      return { screenSeconds, replayMs: Math.min(clockDurationMs, transitionMs + screenSeconds * 1000 * playbackRate) };
    },
  };
}
