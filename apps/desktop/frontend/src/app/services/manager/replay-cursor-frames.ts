import type { ReplayFrame } from "@osujs/core";
import { isLazerReplay, OsuReplay } from "../../model/OsuReplay";

// A later (256, -500) sample can be a Stable intro-skip marker. Require a full
// second without samples so ordinary, closely recorded off-screen motion survives.
const MIN_INTRO_SKIP_GAP_MS = 1000;
export type CursorFramesAtTime = (time: number) => readonly ReplayFrame[];

function isReleasedSkipMarker(frame: ReplayFrame): boolean {
  return frame.rawButtonMask === 0 && frame.position.x === 256 && frame.position.y === -500;
}

export function findCursorIntroSkip(replay: OsuReplay, firstObjectTime?: number): CursorFramesAtTime | undefined {
  if (firstObjectTime === undefined || !Number.isFinite(firstObjectTime) || isLazerReplay(replay)) return;
  const frames = replay.frames;
  for (let i = 1; i + 1 < frames.length && frames[i].time < firstObjectTime; i++) {
    const previous = frames[i - 1];
    const marker = frames[i];
    if (
      !isReleasedSkipMarker(marker) ||
      isReleasedSkipMarker(previous) ||
      marker.time - previous.time < MIN_INTRO_SKIP_GAP_MS
    ) {
      continue;
    }

    let next = i + 1;
    while (next < frames.length && isReleasedSkipMarker(frames[next])) next++;
    const resume = frames[next];
    if (!resume || resume.time < marker.time || resume.time > firstObjectTime) return;

    // The renderer interpolates between adjacent frames. Give the gap two
    // identical positions, then start a fresh trail at the first real sample.
    // The original frame stream remains the input for scoring and analysis.
    const held = [previous, { ...previous, time: resume.time }];
    const resumed = frames.slice(next);
    return (time: number): readonly ReplayFrame[] => {
      if (time < previous.time) return frames;
      return time < resume.time ? held : resumed;
    };
  }
  return undefined;
}
