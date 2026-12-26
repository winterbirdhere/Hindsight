import { MAX_CLIP_VIDEO_FRAMES } from "../../../../../shared/clip-export";
import type { ReplayDisplaySettings } from "../analysis/replay-display-settings";
import type { EndScreenChoice, EndScreenKind, EndScreenFallback } from "./end-screen/end-screen-plan";

export const CLIP_EXPORT_WIDTHS = [1920, 2560, 3840] as const;
export const CLIP_EXPORT_FRAME_RATES = [60, 120, 144, 240] as const;
export const MIN_CLIP_DURATION_MS = 250;
export type ClipExportWidth = typeof CLIP_EXPORT_WIDTHS[number];
export type ClipExportFrameRate = typeof CLIP_EXPORT_FRAME_RATES[number];

export interface ClipExportOptions {
  endScreen?: EndScreenChoice;
  startMs: number;
  endMs: number;
  width: ClipExportWidth;
  fps: ClipExportFrameRate;
  audio: boolean;
  preset: "replay" | "analysis";
  showKeys: boolean;
  showTiming: boolean;
  showStats: boolean;
  showHitErrorBar?: boolean;
  showReplayCursor?: boolean;
  showAnalysisCursor?: boolean;
  showComparisonCursor?: boolean;
  splitComparison?: boolean;
  secondaryComparison?: boolean;
  swapComparison?: boolean;
  displaySettings?: Partial<ReplayDisplaySettings>;
  /** Viewer multiplier; the replay's original modded rate is applied separately. */
  speed: number;
  /** The folder the save dialog opens in; absent or empty means the system Videos folder. */
  saveFolder?: string;
}

export interface ClipRecorderState {
  status: "idle" | "preparing" | "recording" | "rendering" | "saving" | "done" | "cancelled" | "error";
  progress: number;
  path?: string;
  error?: string;
}

export type ClipExportState = ClipRecorderState;

/** What the running (or last) export is doing, published once its frame plan exists. */
export interface ClipRunSummary {
  endScreen?: { kind: EndScreenKind; fallback?: EndScreenFallback; addedFrames: number };
  startMs: number;
  endMs: number;
  width: ClipExportWidth;
  fps: ClipExportFrameRate;
  audio: boolean;
  /** options.speed */
  speed: number;
  /** plan.frameCount */
  frameCount: number;
  /** plan.durationSeconds */
  durationSeconds: number;
}

/** A fixed video sample grid. Producer speed never changes its times or count. */
export function createClipFramePlan(startMs: number, endMs: number, playbackRate: number, fps: ClipExportFrameRate) {
  if (
    !Number.isFinite(startMs) ||
    startMs < 0 ||
    !Number.isFinite(endMs) ||
    endMs <= startMs ||
    !Number.isFinite(playbackRate) ||
    playbackRate <= 0 ||
    !CLIP_EXPORT_FRAME_RATES.includes(fps)
  )
    throw new Error("Invalid clip frame plan");
  const requestedDurationSeconds = (endMs - startMs) / (1000 * playbackRate);
  // Ignore only floating-point noise at an exact integer frame boundary.
  const frameCount = Math.max(1, Math.ceil(requestedDurationSeconds * fps - 1e-9));
  if (!Number.isSafeInteger(frameCount) || frameCount > MAX_CLIP_VIDEO_FRAMES)
    throw new Error("The clip contains too many frames");
  return {
    frameCount,
    requestedDurationSeconds,
    durationSeconds: frameCount / fps,
    timeAt(index: number): number {
      if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new Error("Invalid clip frame index");
      return startMs + (index * 1000 * playbackRate) / fps;
    },
  };
}

export interface ClipExportFormat {
  mimeType: string;
  extension: "mp4" | "webm";
  label: string;
}

function isValidDisplaySetting(key: string, value: unknown): boolean {
  if (key === "statsStyle") return value === "classic" || value === "compact";
  if (key === "errorCauseDisplay") return value === "concise" || value === "brief";
  if (key === "keyOverlayLength") return value === "short" || value === "medium" || value === "long";
  if (key === "errorOutline") return value === "off" || value === "selected" || value === "all";
  if (key === "hitErrorBarScale") return typeof value === "number" && Number.isFinite(value) && value > 0;
  return typeof value === "boolean";
}

export function validateClipOptions(options: ClipExportOptions, duration: number): void {
  if (
    !Number.isFinite(options.startMs) ||
    !Number.isFinite(options.endMs) ||
    options.startMs < 0 ||
    options.endMs - options.startMs < MIN_CLIP_DURATION_MS ||
    options.endMs > duration
  ) {
    throw new Error("Choose a clip of at least 0.25 seconds inside the replay");
  }
  if (
    !CLIP_EXPORT_WIDTHS.includes(options.width) ||
    !CLIP_EXPORT_FRAME_RATES.includes(options.fps) ||
    !Number.isFinite(options.speed) ||
    options.speed < 0.1 ||
    options.speed > 4 ||
    !["replay", "analysis"].includes(options.preset) ||
    (options.endScreen !== undefined && !["off", "client", "hindsight"].includes(options.endScreen)) ||
    (options.saveFolder !== undefined && typeof options.saveFolder !== "string")
  ) {
    throw new Error("The clip export settings are invalid");
  }
  const requiredVisibility = [options.audio, options.showKeys, options.showTiming, options.showStats];
  const optionalVisibility = [
    options.showHitErrorBar,
    options.showReplayCursor,
    options.showAnalysisCursor,
    options.showComparisonCursor,
    options.splitComparison,
    options.secondaryComparison,
    options.swapComparison,
  ];
  const displaySettings = options.displaySettings;
  if (
    (options.secondaryComparison && options.splitComparison) ||
    requiredVisibility.some((value) => typeof value !== "boolean") ||
    optionalVisibility.some((value) => value !== undefined && typeof value !== "boolean") ||
    (displaySettings !== undefined &&
      (!displaySettings ||
        typeof displaySettings !== "object" ||
        Array.isArray(displaySettings) ||
        Object.entries(displaySettings).some(([key, value]) => !isValidDisplaySetting(key, value))))
  ) {
    throw new Error("The clip display settings are invalid");
  }
}
