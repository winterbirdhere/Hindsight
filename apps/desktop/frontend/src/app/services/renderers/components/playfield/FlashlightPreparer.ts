import { injectable } from "inversify";
import { Container, Sprite, Texture } from "pixi.js";
import type { Beatmap } from "@osujs/core";
import { isLazerReplay, OsuReplay } from "../../../../model/OsuReplay";
import { ModSettingsService } from "../../../analysis/mod-settings";
import { GameplayClock } from "../../../common/game/GameplayClock";
import { GameSimulator } from "../../../common/game/GameSimulator";
import { ReplayManager } from "../../../manager/ReplayManager";
import type { AutoplayVisuals } from "./PlayfieldFactory";
import { autoplayLightEvents, flashlightOpacity, flashlightPosition, flashlightRadiusAt } from "./flashlight";
import { sliderBallVisibleAt } from "./SliderVisualState";

function maskTexture() {
  const side = 512;
  const pixels = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const radius = (Math.hypot(x + 0.5 - side / 2, y + 0.5 - side / 2) * 2.8) / side;
      pixels[(y * side + x) * 4 + 3] = Math.round(255 * flashlightOpacity(radius));
    }
  }
  return Texture.fromBuffer(pixels, side, side);
}

@injectable()
export class FlashlightPreparer {
  readonly container = new Container();
  private mask?: Sprite;
  private panels: Sprite[] = [];
  private bounds = { left: 0, top: 0, right: 512, bottom: 384 };
  private cached?: { map: Beatmap; replay: OsuReplay | AutoplayVisuals; focus: string; radius: (time: number) => number };

  constructor(
    private readonly clock: GameplayClock,
    private readonly simulator: GameSimulator,
    private readonly replays: ReplayManager,
    private readonly mods: ModSettingsService,
  ) {
    this.container.visible = false;
    this.replays.mainReplay$.subscribe(() => {
      this.cached = undefined;
      this.container.visible = false;
    });
  }

  setBounds(left: number, top: number, width: number, height: number) {
    this.bounds = { left, top, right: left + width, bottom: top + height };
  }

  update(autoplay?: AutoplayVisuals, tracking = false, spinning = false) {
    const map = autoplay?.map ?? this.simulator.getPrimaryBeatmap();
    const replay = autoplay ?? this.replays.getMainReplay();
    if (!this.mods.modSettings.flashlight || !map || !replay) {
      this.container.visible = false;
      return;
    }
    const focus = autoplay?.ruleset ?? this.simulator.getRulesetFocus();
    if (this.cached?.map !== map || this.cached.replay !== replay || this.cached.focus !== focus) {
      this.cached = {
        map,
        replay,
        focus,
        radius: "map" in replay
          ? flashlightRadiusAt(map, autoplayLightEvents(replay), replay.native)
          : flashlightRadiusAt(map, this.simulator.getComboJudgements(), isLazerReplay(replay)),
      };
    }
    if (!this.mask) {
      this.mask = this.container.addChild(new Sprite(maskTexture()));
      this.panels = Array.from({ length: 5 }, () => {
        const sprite = this.container.addChild(new Sprite(Texture.WHITE));
        sprite.tint = 0;
        return sprite;
      });
    }
    const time = this.clock.timeElapsedInMs;
    const radius = this.cached.radius(time);
    const frames = autoplay?.frames ?? this.replays.getMainCursorFrames(time) ?? [];
    const { x, y } = spinning ? { x: 256, y: 192 } :
      flashlightPosition(frames, time, map.lazerModSettings.flashlight?.followDelay ?? 120);
    const edge = 1.4 * radius;
    const { left, top, right, bottom } = this.bounds;
    const rect = (sprite: Sprite, l: number, t: number, r: number, b: number) => {
      sprite.position.set(l, t);
      sprite.width = Math.max(0, r - l);
      sprite.height = Math.max(0, b - t);
    };
    rect(this.mask, x - edge, y - edge, x + edge, y + edge);
    // Overlap the opaque edge slightly to avoid pixel rounding seams at fractional scales.
    rect(this.panels[0], left, top, x - edge + 0.5, bottom);
    rect(this.panels[1], x + edge - 0.5, top, right, bottom);
    rect(this.panels[2], left, top, right, y - edge + 0.5);
    rect(this.panels[3], left, y + edge - 0.5, right, bottom);
    const state = autoplay ? undefined : this.simulator.getCurrentState();
    if (state)
      for (const id of state.aliveSliderIds) {
        if (state.sliderBodyState.get(id)?.isTracking && sliderBallVisibleAt(map.getSlider(id), time)) {
          tracking = true;
          break;
        }
      }
    const dim = this.panels[4];
    rect(dim, left, top, right, bottom);
    dim.alpha = tracking ? 0.8 : 0;
    this.container.visible = true;
  }
}
