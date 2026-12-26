import { MAX_CLIP_VIDEO_FRAMES } from "../../../../../../shared/clip-export";
import { createClipFramePlan } from "../clip-export-types";
import type { ClipExportFrameRate } from "../clip-export-types";

export type EndScreenChoice = "off" | "client" | "hindsight";
export type EndScreenKind = "stable" | "lazer" | "hindsight";
export type EndScreenFallback = "failed" | "stable-files-missing" | "lazer-files-missing" | "score-data-missing" | "pair-assets-missing";
export type ReplayCompletion = "passed" | "failed" | "unknown";

export const END_SCREEN_SECONDS = 5;
export const END_SCREEN_FADE_SECONDS = 0.5;
export const END_SCREEN_LEAD_SECONDS: Readonly<Record<EndScreenKind, number>> = {
  stable: 2.05,
  lazer: 1,
  hindsight: 0,
};

type Client = "stable" | "lazer";
interface ClientPlay {
  client: Client;
  completion: ReplayCompletion;
  stableCountsComplete: boolean;
  playEndMs?: number;
}
export type ClientPair = readonly [
  { client: Client; playEndMs: number },
  { client: Client; playEndMs: number },
];

export interface EndScreenResolution {
  kind: EndScreenKind | "off";
  clientPair?: ClientPair;
  fallback?: EndScreenFallback;
  fallbackSide?: "A" | "B";
  off?: "chosen" | "clip-stops-early";
}

export function resolveEndScreen(input: ClientPlay & {
  choice: EndScreenChoice;
  clipReachesEnd: boolean;
  clientAssets: { stable: boolean; lazer: boolean };
  /** null is an Autoplay reference, undefined means a single replay. */
  comparison?: ClientPlay | null;
}): EndScreenResolution {
  if (input.choice === "off") return { kind: "off", off: "chosen" };
  if (!input.clipReachesEnd) return { kind: "off", off: "clip-stops-early" };
  if (input.choice === "hindsight" || input.comparison === null) return { kind: "hindsight" };
  const other = input.comparison;
  const fallback = (reason: EndScreenFallback, side: "A" | "B"): EndScreenResolution =>
    ({ kind: "hindsight", fallback: reason, ...(other && { fallbackSide: side }) });
  // A failure can skip the asset probe entirely. Report it before checking either bundle.
  if (input.completion === "failed") return fallback("failed", "A");
  if (other?.completion === "failed") return fallback("failed", "B");
  const missing = (play: ClientPlay): EndScreenFallback | undefined => {
    if (!input.clientAssets[play.client]) return play.client === "stable" ? "stable-files-missing" : "lazer-files-missing";
    // Only the solo Stable ranking panel displays Geki and Katu.
    return !other && play.client === "stable" && !play.stableCountsComplete ? "score-data-missing" : undefined;
  };
  const first = missing(input);
  if (first) return fallback(first, "A");
  if (!other) return { kind: input.client };
  if (input.playEndMs === undefined || other.playEndMs === undefined) return { kind: "off" };
  const second = missing(other);
  if (second) return fallback(second, "B");
  return {
    kind: input.client,
    clientPair: [
      { client: input.client, playEndMs: input.playEndMs },
      { client: other.client, playEndMs: other.playEndMs },
    ],
  };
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
  clientPair?: ClientPair;
  clockDurationMs: number;
}): EndScreenFramePlan {
  const { startMs, endMs, playEndMs, playbackRate, fps, kind, clockDurationMs } = input;
  const clip = createClipFramePlan(startMs, endMs, playbackRate, fps);
  if (!Number.isFinite(playEndMs) || endMs < playEndMs || !Number.isFinite(clockDurationMs) || clockDurationMs < 0) {
    throw new Error("Invalid end-screen frame plan");
  }
  const leadEnd = (at: number, style: EndScreenKind) => at + END_SCREEN_LEAD_SECONDS[style] * 1000 * playbackRate;
  // Both clients transition together on A's clock. A shorter play may already
  // have spent its entire lead in gameplay while the other one was finishing.
  const transitionMs = input.clientPair
    ? Math.max(endMs, ...input.clientPair.map((play) => leadEnd(play.playEndMs, play.client)))
    : Math.max(endMs, leadEnd(playEndMs, kind));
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
