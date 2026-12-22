import { OSU_PLAYFIELD_HEIGHT, OSU_PLAYFIELD_WIDTH } from "@osujs/core";
import { EXPORT_STAGE_FRAME, PLAYFIELD_SIDE_MARGIN, type StageFrame } from "./stage-frame";

export interface LocalBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StagePoint {
  x: number;
  y: number;
}

/** A right-aligned run of glyphs fits to the left and below its anchor. */
interface AccuracySlot extends StagePoint {
  width: number;
  height: number;
}

export interface HudAnchors {
  accuracy: AccuracySlot;
  accuracyWithKeys: AccuracySlot;
  combo: StagePoint;
  hitErrorBar: StagePoint;
}

export interface AnalysisStageLayout {
  playfield: { left: number; top: number; width: number; height: number; scale: number };
  keyPressOverlay?: {
    positionX: number;
    positionY: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
    scale: number;
  };
  hud: HudAnchors;
}

export function calculateAnalysisStageLayout(
  overlayBounds: LocalBounds,
  frame: StageFrame = EXPORT_STAGE_FRAME,
  minimumKeysLeft = 0,
): AnalysisStageLayout {
  const regionWidth = frame.width - frame.regionLeft;
  const sideMargin = frame.playfieldSideMargin ?? PLAYFIELD_SIDE_MARGIN;
  const playfieldScale = Math.max(
    0,
    Math.min(
      (frame.height * frame.playfieldHeightRatio) / OSU_PLAYFIELD_HEIGHT,
      (regionWidth - sideMargin * 2) / OSU_PLAYFIELD_WIDTH,
    ),
  );
  const playfieldWidth = OSU_PLAYFIELD_WIDTH * playfieldScale;
  const playfieldHeight = OSU_PLAYFIELD_HEIGHT * playfieldScale;
  const playfieldLeft = frame.regionLeft + (regionWidth - playfieldWidth) / 2;
  const playfieldTop = (frame.height - playfieldHeight) / 2;
  const playfield = {
    left: playfieldLeft,
    top: playfieldTop,
    width: playfieldWidth,
    height: playfieldHeight,
    scale: playfieldScale,
  };
  const accuracy = {
    x: Math.max(0, frame.width - 15),
    y: 25,
    width: Math.max(0, frame.width - 30),
    height: Math.max(0, playfieldTop - 25 - frame.overlayPlayfieldGap),
  };
  const hud: HudAnchors = {
    accuracy,
    accuracyWithKeys: accuracy,
    combo: { x: frame.regionLeft, y: frame.height - 50 },
    hitErrorBar: { x: frame.regionLeft + regionWidth / 2, y: frame.height - 20 },
  };

  if (overlayBounds.width <= 0 || overlayBounds.height <= 0) return { playfield, hud };

  const hudGap = 12;
  const accuracyRowHeight = 75;
  // A narrow, tall frame has room for two rows above its playfield. Keep the full key panel and put accuracy below it.
  const stacked = playfieldTop > frame.overlayTopMargin + overlayBounds.height + hudGap + accuracyRowHeight;
  const sideInset = stacked ? sideMargin : frame.overlaySideInset;
  // A split label can occupy more than the normal left margin. Keep the right margin for accuracy.
  const leftInset = Math.max(sideInset, minimumKeysLeft - frame.regionLeft);
  const availableOverlayWidth = Math.max(0, Math.min(playfieldWidth, regionWidth - leftInset - sideInset));
  const availableOverlayHeight = Math.max(0, playfieldTop - frame.overlayTopMargin - frame.overlayPlayfieldGap);
  const overlayScale = Math.min(
    availableOverlayWidth / overlayBounds.width,
    (stacked ? availableOverlayHeight - hudGap - accuracyRowHeight : availableOverlayHeight) / overlayBounds.height,
  );
  const overlayWidth = overlayBounds.width * overlayScale;
  const overlayHeight = overlayBounds.height * overlayScale;
  const overlayLeft = Math.max(minimumKeysLeft, frame.regionLeft + (regionWidth - overlayWidth) / 2);
  const overlayTop = frame.overlayTopMargin;
  if (stacked) {
    const y = overlayTop + overlayHeight + hudGap;
    hud.accuracyWithKeys = { ...accuracy, y, height: playfieldTop - y - frame.overlayPlayfieldGap };
  } else {
    hud.accuracyWithKeys = { ...accuracy, width: Math.max(0, accuracy.x - (overlayLeft + overlayWidth + hudGap)) };
  }

  return {
    playfield,
    hud,
    keyPressOverlay: {
      positionX: overlayLeft - overlayBounds.x * overlayScale,
      positionY: overlayTop - overlayBounds.y * overlayScale,
      left: overlayLeft,
      top: overlayTop,
      right: overlayLeft + overlayWidth,
      bottom: overlayTop + overlayHeight,
      scale: overlayScale,
    },
  };
}
