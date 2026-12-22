import * as PIXI from "pixi.js";
import { PlayfieldBorderFactory } from "./PlayfieldBorderFactory";
import { injectable } from "inversify";
import { HitObjectsContainer, HitObjectsContainerFactory } from "./HitObjectsContainerFactory";
import { CursorPreparer } from "./CursorPreparer";
import { JudgementPreparer } from "./JudgementPreparer";
import { FlashlightPreparer } from "./FlashlightPreparer";
import { ErrorOutlinePreparer } from "./ErrorOutlinePreparer";
import { PlayfieldBorder } from "@rewind/osu-pixi/classic-components";
import type { ClipExportOptions } from "../../../manager/clip-export-types";
import type { Beatmap, ReplayAnalysisRuleset, ReplayFrame } from "@osujs/core";

/** Render-only reference data. Never installed as a replay or fed back into scoring. */
export interface AutoplayVisuals {
  map: Beatmap;
  frames: readonly ReplayFrame[];
  ruleset: ReplayAnalysisRuleset;
  comboTimes: readonly number[];
  native: boolean;
}

export class Playfield {
  public readonly container: PIXI.Container;

  constructor(
    private readonly playfieldBorder: PlayfieldBorder,
    private readonly hitObjectsContainer: HitObjectsContainer,
    private cursorPreparer: CursorPreparer,
    private judgementPreparer: JudgementPreparer,
    private errorOutlinePreparer: ErrorOutlinePreparer,
    private readonly flashlight: FlashlightPreparer,
  ) {
    this.container = new PIXI.Container();
    this.container.addChild(
      this.playfieldBorder.graphics,
      this.hitObjectsContainer.spinnerProxies,
      this.hitObjectsContainer.hitObjectContainer,
      this.hitObjectsContainer.approachCircleContainer,
      this.flashlight.container,
      // The ring around an error's object: above the objects, below its own miss ✕.
      this.errorOutlinePreparer.container,
      // Keep classic hit results above active objects so a newly resolved MISS
      // remains readable when the next object or slider break is only a frame
      // away. Cursor analysis stays topmost.
      this.judgementPreparer.getContainer(),
      this.judgementPreparer.getComponentContainer(),
      this.cursorPreparer.getContainer(),
    );
  }

  setFlashlightBounds(left: number, top: number, width: number, height: number) {
    this.flashlight.setBounds(left, top, width, height);
  }

  updatePlayfield(preview?: Pick<ClipExportOptions, "showReplayCursor" | "showAnalysisCursor" | "showComparisonCursor"> &
    { autoplay?: AutoplayVisuals }) {
    // playfieldBorder is push-based, therefore no .update()
    const active = this.hitObjectsContainer.updateHitObjects(preview?.autoplay?.map);
    this.flashlight.update(preview?.autoplay, active?.tracking, !!active?.spinner);
    this.errorOutlinePreparer.update();
    this.cursorPreparer.updateCursors(preview, active?.spinner);
    this.judgementPreparer.updateJudgements();
  }

  withCaptureCursors<T>(
    options: Pick<ClipExportOptions, "showReplayCursor" | "showAnalysisCursor" | "showComparisonCursor">,
    render: () => T,
  ): T {
    return this.cursorPreparer.withCaptureCursors(options, render);
  }
}

@injectable()
export class PlayfieldFactory {
  constructor(
    private playfieldBorderFactory: PlayfieldBorderFactory,
    private hitObjectsContainerFactory: HitObjectsContainerFactory,
    private cursorPreparer: CursorPreparer,
    private judgementPreparer: JudgementPreparer,
    private errorOutlinePreparer: ErrorOutlinePreparer,
    private readonly flashlight: FlashlightPreparer,
  ) {}

  createPlayfield() {
    return new Playfield(
      this.playfieldBorderFactory.createPlayfieldBorder(),
      this.hitObjectsContainerFactory.createHitObjectsContainer(),
      this.cursorPreparer,
      this.judgementPreparer,
      this.errorOutlinePreparer,
      this.flashlight,
    );
  }
}
