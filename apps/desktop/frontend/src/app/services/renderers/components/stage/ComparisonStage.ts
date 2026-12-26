import { Beatmap, isHitCircle } from "@osujs/core";
import { autoplayComboAt, autoplayComboTimes } from "../hud/AutoplayCombo";
import type { ForegroundHUDPreparer } from "../hud/ForegroundHUDPreparer";
import type { KeyPressWithNoteSheetPreparer } from "../keypresses/KeyPressOverlay";
import type { PerformanceTimelineService } from "../../../analysis/performance/PerformanceTimelineService";
import type { ReplayDisplaySettings } from "../../../analysis/replay-display-settings";
import { Container, Graphics, Text, TextMetrics, type TextStyle } from "pixi.js";
import { GameSimulator, type ReplayComparisonState } from "../../../common/game/GameSimulator";
import type { ErrorOutlineStore } from "../../../common/error-outline";
import { ModSettingsService } from "../../../analysis/mod-settings";
import { BeatmapManager } from "../../../manager/BeatmapManager";
import { ReplayManager } from "../../../manager/ReplayManager";
import type { SliderTextureManager } from "../sliders/SliderTextureManager";
import { isLazerReplay } from "../../../../model/OsuReplay";
import type { AutoplayVisuals, Playfield } from "../playfield/PlayfieldFactory";
import { liveStageFrame, splitStageFrame, STAGE_FRAME_HEIGHT } from "./stage-frame";
import { calculateAnalysisStageLayout } from "./AnalysisStageLayout";
import type { ClipExportOptions } from "../../../manager/clip-export-types";
import { playedDateLines } from "../../../analysis/comparison-dates";
import { hexToNumber, REWIND_COLORS, REWIND_FONTS } from "../../../../styles/tokens";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;
type Cursors = Pick<ClipExportOptions, "showReplayCursor" | "showAnalysisCursor" | "showComparisonCursor">;
/** The stage canvas in CSS px; the stage container maps its height to 900 frame units. */
export interface StagePx {
  widthPx: number;
  heightPx: number;
}
interface LaneHud {
  hud: ForegroundHUDPreparer;
  keys: KeyPressWithNoteSheetPreparer;
}
export interface ComparisonScope extends LaneHud {
  performance: PerformanceTimelineService;
  mapText(): string | undefined;
  field: Playfield;
  maps: BeatmapManager;
  replays: ReplayManager;
  mods: ModSettingsService;
  primaryMods: ModSettingsService;
  simulator: GameSimulator;
  textures: SliderTextureManager;
  errorOutline: ErrorOutlineStore;
}

/**
 * What the split label says for one side: the letter, the player (or Autoplay) and the date, plus a rate other than 1x.
 * `short` is the detail without the time, for a half too narrow for both.
 */
export function stageLabelText(play: Ready, index: 0 | 1, timestamp: number | undefined) {
  const side = index === 0 ? play.primary : play.secondary;
  const letter: "A" | "B" = index === 0 ? "A" : "B";
  if (side.kind !== "replay") return { letter, name: "Autoplay", detail: "", short: "" };
  const date = playedDateLines(timestamp);
  const rate = !Number.isFinite(side.baseRate) ? "Rate unknown"
    : Math.abs(side.baseRate - 1) > 1e-9 ? Number(side.baseRate.toFixed(3)) + "×" : "";
  const detail = (day: string | undefined) => [day, rate].filter(Boolean).join(" · ");
  // The inspector retains the full date. Keep the rate intact even with both the inspector and keys open.
  const compact = rate && date && timestamp !== undefined
    ? [detail(new Date(timestamp).toLocaleDateString(undefined, { month: "numeric", day: "numeric" })), rate]
    : [];
  return { letter, name: side.label.trim() || "Unknown player", detail: detail(date?.join(" ")), short: detail(date?.[0]),
    ...(compact.length ? { compact } : {}) };
}

const LABEL = { left: 16, top: 11, chip: 18, gap: 7, line: 19, clearance: 12 } as const;
/** With the keys hidden the name stops this far (frame units) left of the right-aligned accuracy anchor. */
const ACCURACY_ROOM = 140;

function labelText(family: string, size: number, weight: "400" | "500" | "600", color: string) {
  return new Text("", { fontFamily: family, fontSize: size, fontWeight: weight, fill: hexToNumber(color),
    dropShadow: true, dropShadowAlpha: 0.6, dropShadowDistance: 1, dropShadowBlur: 3 });
}

/** Chip, name and date, drawn in CSS px inside a container that the stage scales back to frame units. */
class StageLabel {
  readonly container = new Container();
  private readonly chip = new Graphics();
  private readonly letter = labelText(REWIND_FONTS.ui, 11, "600", REWIND_COLORS.textPrimary);
  private readonly name = labelText(REWIND_FONTS.ui, 13.5, "500", REWIND_COLORS.textPrimary);
  private readonly detail = labelText(REWIND_FONTS.mono, 11.5, "400", REWIND_COLORS.textSecondary);
  private full = { name: "", lines: [] as string[] };

  constructor() {
    this.letter.anchor.set(0.5);
    this.letter.position.set(LABEL.chip / 2, LABEL.chip / 2);
    this.name.position.set(LABEL.chip + LABEL.gap, 0);
    this.detail.position.set(LABEL.chip + LABEL.gap, LABEL.line);
    this.container.addChild(this.chip, this.letter, this.name, this.detail);
  }

  set({ letter, name, detail, short, compact = [] }: ReturnType<typeof stageLabelText>) {
    this.chip.clear();
    if (letter === "A") this.chip.beginFill(hexToNumber(REWIND_COLORS.controlActive)).drawRoundedRect(0, 0, LABEL.chip, LABEL.chip, 4).endFill();
    else this.chip.lineStyle(1, 0xffffff, 0.32, 0).drawRoundedRect(0, 0, LABEL.chip, LABEL.chip, 4);
    this.letter.text = letter;
    this.full = { name, lines: [detail, short, ...compact] };
    this.name.text = name;
    this.detail.text = detail;
    this.detail.visible = detail !== "";
  }

  /**
   * Drop the time before shortening the date. Measure without rasterising so each candidate costs no texture.
   */
  fit(maxWidth: number) {
    this.name.text = ellipsize(this.full.name, this.name, maxWidth);
    const { lines } = this.full;
    const whole = lines.find((text) => measure(text, this.detail) <= maxWidth);
    this.detail.text = whole ?? ellipsize(lines[lines.length - 1], this.detail, maxWidth);
  }
}

// Text's style getter always returns its TextStyle; only the setter takes a partial.
const measure = (text: string, like: Text) => TextMetrics.measureText(text, like.style as TextStyle).width;

/** The longest prefix of `text` that fits `maxWidth` with "…" after it (binary search), or `text` when it fits whole. */
function ellipsize(text: string, like: Text, maxWidth: number) {
  if (measure(text, like) <= maxWidth) return text;
  let low = 0, high = text.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(text.slice(0, mid).trimEnd() + "…", like) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low > 0 ? text.slice(0, low).trimEnd() + "…" : "…";
}

/** Constructed once, only after the first comparison. Audio and map time always belong to A. */
export class ComparisonStage {
  private readonly extras = new Container();
  private readonly divider = new Graphics();
  private readonly sides = [0, 1].map(() => ({ mask: new Graphics(), label: new StageLabel() }));
  private play?: Ready;
  private autoplay?: AutoplayVisuals;
  private geometryKey = "";
  private liveKeys?: { length: ReplayDisplaySettings["keyOverlayLength"]; windowDuration: number };

  private syncSecondaryKeys(clip: boolean, display?: Readonly<ReplayDisplaySettings>) {
    const overlay = this.other.keys.keyPressOverlay;
    if (clip && display && !this.liveKeys) {
      this.liveKeys = { length: overlay.length, windowDuration: overlay.windowDuration };
      overlay.setLength(display.keyOverlayLength);
    } else if (!clip && this.liveKeys) {
      overlay.setLength(this.liveKeys.length, this.liveKeys.windowDuration);
      this.liveKeys = undefined;
    }
  }
  active = false;

  constructor(
    stage: Container,
    private readonly first: Playfield,
    private readonly primary: GameSimulator,
    private readonly other: ComparisonScope,
    private readonly firstHud: LaneHud,
  ) {
    this.extras.visible = false;
    other.field.container.interactiveChildren = false;
    this.extras.addChild(other.field.container, this.divider, other.hud.container, other.keys.container);
    for (const side of this.sides) this.extras.addChild(side.mask, side.label.container);
    stage.addChild(this.extras);
  }

  hide() {
    if (!this.active) return;
    this.syncSecondaryKeys(false);
    this.active = false;
    this.extras.visible = false;
    this.first.container.mask = null;
    this.first.container.visible = true;
    this.other.keys.keyPressOverlay.onMouseOut();
    this.firstHud.keys.keyPressOverlay.onMouseOut();
    this.firstHud.hud.container.scale.set(1);
    this.firstHud.hud.container.position.set(0, 0);
    this.firstHud.hud.container.visible = true;
    this.other.field.container.mask = null;
    this.geometryKey = "";
  }

  clear() {
    this.hide();
    if (!this.play) return;
    if (this.primary.comparisonReadout$.value?.result === this.play.result) {
      this.primary.comparisonReadout$.next(null);
      this.other.performance.clear();
    }
    this.play = undefined;
    this.autoplay = undefined;
    const { simulator, maps, replays, textures, errorOutline } = this.other;
    errorOutline.clear();
    simulator.clear();
    replays.setMainReplay(null);
    replays.setComparisonCursorSource(null);
    maps.setBeatmap(Beatmap.EMPTY_BEATMAP);
    textures.clear();
  }

  /** Installs `play` without showing it, so B's lane (its pp and stats) stays current in Overlay and the A view. */
  prepare(play: Ready) {
    if (this.play !== play) this.install(play);
  }

  private install(play: Ready) {
    this.clear();
    if (!play.playback) throw new Error("Comparison playback is unavailable");
    const { beatmap, replay } = play.playback;
    const { maps, replays, mods, simulator, performance, errorOutline } = this.other;
    const installed = this.primary.getPrimaryReplay();
    maps.setBeatmap(beatmap);
    if (replay) {
      const object = beatmap.hitObjects[0];
      replays.setMainReplay(replay, object && (isHitCircle(object) ? object.hitTime : object.startTime));
      mods.setHidden(replay.mods.includes("HIDDEN"));
      mods.setFlashlight(replay.mods.includes("FLASH_LIGHT"));
      simulator.simulateReplay(beatmap, replay);
      if (!simulator.setRulesetFocus(play.result.secondaryRuleset)) throw new Error("Comparison ruleset unavailable");
      const raw = this.other.mapText();
      if (raw) void performance.load(raw, simulator.getPerformanceInputs());
      this.primary.comparisonReadout$.next({ kind: "replay", simulator, result: play.result, performance, errorOutline });
    } else {
      // Analytic paths have gaps and no physical button stream or observed score.
      const source = play.secondary;
      this.autoplay = {
        map: beatmap, frames: source.cursorFrames, ruleset: play.ruleset, native: !!installed && isLazerReplay(installed),
        comboTimes: autoplayComboTimes(beatmap, play.ruleset),
      };
      replays.setComparisonCursorSource({ id: source.id, label: source.label, kind: source.kind,
        frames: source.cursorFrames, excludedRanges: source.cursorExcludedRanges ?? [], coordinateComparable: true });
      // Autoplay's pp is a perfect play of A's map, mode and mods, read at A's time.
      const raw = this.other.mapText();
      const perfect = this.primary.getPerfectPerformanceInputs();
      if (raw && perfect.length) void performance.load(raw, perfect);
      this.primary.comparisonReadout$.next({ kind: "autoplay", simulator, result: play.result, performance, errorOutline });
    }
    this.play = play;
    // Dates come only from the replays that supplied the compared frames.
    const first = installed && installed.frames === play.primary.cursorFrames ? installed.timestamp : undefined;
    const second = replay && replay.frames === play.secondary.cursorFrames ? replay.timestamp : undefined;
    this.sides[0].label.set(stageLabelText(play, 0, first));
    this.sides[1].label.set(stageLabelText(play, 1, second));
    this.geometryKey = "";
  }

  /**
   * Lays the play out with single view's rules. Split: each half is its own frame (`splitStageFrame`), with the label
   * at its top-left and combo in its bottom-left corner. Secondary: B alone, laid out as single view lays out A.
   */
  update(play: Ready, stage: StagePx, view: "split" | "secondary", swapped: boolean,
    display: Readonly<ReplayDisplaySettings>, cursors?: Cursors) {
    if (this.play !== play) this.install(play);
    const { field, simulator } = this.other;
    const time = this.primary.simulatedTimeMs;
    if (play.playback?.replay) simulator.simulate(time);
    this.extras.visible = true;
    this.active = true;
    const { widthPx, heightPx } = stage;
    const unit = heightPx > 0 ? STAGE_FRAME_HEIGHT / heightPx : 1;
    const secondary = view === "secondary";
    const frame = secondary ? liveStageFrame(widthPx, heightPx) : splitStageFrame(widthPx, heightPx);
    const xs = secondary ? [0, 0] : swapped ? [frame.width, 0] : [0, frame.width];
    const lanes = [this.first, field];
    const huds = [this.firstHud, this.other];
    this.syncSecondaryKeys(!!cursors, display);
    for (const { keys } of huds) {
      const overlay = keys.keyPressOverlay;
      if (overlay.length !== display.keyOverlayLength) overlay.setLength(display.keyOverlayLength);
    }
    // Reserve the chip and a readable name before fitting the key overlay, even with the inspector open.
    const labelRoom = (LABEL.left + LABEL.chip + LABEL.gap + 75 + LABEL.clearance) * unit;
    const minimumKeysLeft = secondary ? 0 : Math.min(labelRoom, frame.width * 0.36);
    const layouts = huds.map(({ keys }) => calculateAnalysisStageLayout(keys.keyPressOverlay.bounds, frame, minimumKeysLeft));
    const key = [widthPx, heightPx, swapped, view, display.keyOverlapEnabled, display.keyOverlayLength].join("/");
    const relabel = key !== this.geometryKey;
    if (relabel) {
      this.geometryKey = key;
      this.divider.clear();
      if (!secondary) {
        this.divider.lineStyle(2, 0xffffff, 0.25).moveTo(frame.width, 12 * unit).lineTo(frame.width, STAGE_FRAME_HEIGHT - 12 * unit);
      }
      lanes.forEach((lane, i) => {
        const { mask } = this.sides[i];
        mask.clear().beginFill(0xffffff).drawRect(xs[i], 0, frame.width, frame.height).endFill();
        lane.container.mask = mask;
      });
    }
    this.first.container.visible = !secondary;
    // Relayout can restore single-play coordinates without changing the frame size.
    lanes.forEach((lane, i) => {
      const { left, top, scale } = layouts[i].playfield;
      lane.container.position.set(xs[i] + left, top);
      lane.container.scale.set(scale);
      if (scale) lane.setFlashlightBounds(-left / scale, -top / scale, frame.width / scale, frame.height / scale);
    });
    // The B view hides A's field; it catches up when it is shown again.
    if (!secondary) this.first.updatePlayfield({ ...cursors, showComparisonCursor: false });
    if (this.autoplay) {
      // The reference uses A's map and follows its live Hidden and Flashlight switches.
      const { mods, primaryMods } = this.other;
      const { hidden, flashlight } = primaryMods.modSettings;
      if (mods.modSettings.hidden !== hidden) mods.setHidden(hidden);
      if (mods.modSettings.flashlight !== flashlight) mods.setFlashlight(flashlight);
      field.updatePlayfield({ autoplay: this.autoplay, showReplayCursor: false, showAnalysisCursor: false,
        showComparisonCursor: cursors?.showReplayCursor ?? true });
    } else {
      field.updatePlayfield({ ...cursors, showComparisonCursor: false });
    }
    this.sides.forEach(({ label }, i) => {
      const x = xs[i];
      const layout = layouts[i];
      const { hud, keys } = huds[i];
      const shown = !(secondary && i === 0);
      const recorded = i === 0 || !!play.playback?.replay;
      const overlay = layout.keyPressOverlay;
      const showKeys = shown && recorded && display.keyOverlapEnabled && !!overlay;
      label.container.visible = !secondary;
      if (!secondary && relabel) {
        label.container.position.set(x + LABEL.left * unit, LABEL.top * unit);
        label.container.scale.set(unit);
        const limit = showKeys && overlay ? overlay.left : layout.hud.accuracy.x - ACCURACY_ROOM;
        label.fit((limit - LABEL.clearance * unit) / unit - LABEL.left - LABEL.chip - LABEL.gap);
      }
      hud.container.visible = shown && (recorded || display.currentComboEnabled);
      if (!showKeys && keys.container.visible) keys.keyPressOverlay.onMouseOut();
      keys.container.visible = showKeys;
      if (!hud.container.visible) return;
      // Reuse Hindsight's skin glyphs, timing index and keyboard note sheet. Anchors are in this half's frame units.
      hud.container.position.set(x, 0);
      hud.container.scale.set(1);
      hud.setHudAnchors({
        accuracy: layout.hud.accuracy,
        accuracyWithKeys: layout.hud.accuracyWithKeys,
        combo: secondary ? layout.hud.combo : { x: LABEL.left * unit, y: layout.hud.combo.y },
        hitErrorBar: layout.hud.hitErrorBar,
      });
      hud.hitErrorBar.container.visible = recorded && display.hitErrorBarEnabled;
      if (i === 1 && this.autoplay) {
        hud.updateAutoplayCombo(autoplayComboAt(this.autoplay.comboTimes, time));
        return;
      }
      hud.updateHUD(display);
      if (showKeys && overlay) {
        keys.container.scale.set(overlay.scale);
        keys.container.position.set(x + overlay.positionX, overlay.positionY);
        keys.update();
      }
    });
  }
}
