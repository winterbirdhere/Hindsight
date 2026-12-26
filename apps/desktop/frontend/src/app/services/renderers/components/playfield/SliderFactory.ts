import { Skin } from "../../../../model/Skin";
import { type Beatmap, Slider, SliderCheckPoint } from "@osujs/core";
import { Container, DisplayObject, Graphics, Sprite, Texture } from "pixi.js";
import {
  OsuClassicSliderBall,
  OsuClassicSliderBody,
  OsuClassicSliderRepeat,
  OsuClassicSliderTick,
  SliderBodySettings,
} from "@rewind/osu-pixi/classic-components";
import { sliderRepeatAngle, Vec2 } from "@osujs/math";
import { GameplayClock } from "../../../common/game/GameplayClock";
import { injectable } from "inversify";
import { TemporaryObjectPool } from "../../../../utils/pooling/TemporaryObjectPool";
import { SliderTextureManager } from "../sliders/SliderTextureManager";
import { GameSimulator } from "../../../common/game/GameSimulator";
import { BeatmapRenderService } from "../../../common/beatmap-render";
import { ModSettingsService } from "../../../analysis/mod-settings";
import { SkinHolder } from "../../../common/skin";
import { resolveSliderBodyColor, toRgb } from "../sliders/SliderColorResolver";
import { sliderBallVisibleAt, sliderCheckpointVisualHit } from "./SliderVisualState";
import { classicNotelockShakeOffset } from "./HitObjectVisualState";
import { HIT_OBJECT_FADE_OUT_MS } from "./HitObjectVisibilityIndex";
import { comboColorIndex } from "./ComboColorIndex";

const DEBUG_FOLLOW_CIRCLE_COLOR = 0xff0000;
const DEBUG_PIXEL_BALL_COLOR = 0x00ff00;
const SIXTY_FRAME_TIME = 1000 / 60;

@injectable()
export class SliderFactory {
  graphicsPool: TemporaryObjectPool<Graphics>;

  constructor(
    private readonly gameClock: GameplayClock,
    private readonly gameSimulator: GameSimulator,
    private readonly modSettingsService: ModSettingsService,
    private readonly beatmapRenderSettingsStore: BeatmapRenderService,
    private readonly stageSkinService: SkinHolder,
    private readonly sliderTextureService: SliderTextureManager,
  ) {
    // TODO: Inject
    this.graphicsPool = new TemporaryObjectPool<Graphics>(
      () => new Graphics(),
      (g) => g.clear(),
      { initialSize: 10 },
    );
  }

  private getSliderBody(id: string) {
    return new OsuClassicSliderBody();
  }

  private fadesWithHidden(beatmap?: Beatmap) {
    return this.modSettingsService.modSettings.hidden && !beatmap?.lazerModSettings.onlyFadeApproachCircles;
  }

  private prepareSliderBody(slider: Slider, autoplayMap?: Beatmap) {
    const { skin, time: gameTime } = this;
    const beatmap = autoplayMap ?? this.gameSimulator.getPrimaryBeatmap();
    const modHidden = this.fadesWithHidden(beatmap);
    const texture = this.sliderTextureService.getTexture({
      id: slider.id,
      points: slider.path.calculatedPath,
      resolution: 2.25, // TODO: Dynamic
      radius: slider.radius,
      borderColor: toRgb(skin.config.colors.sliderBorder),
      bodyColor: resolveSliderBodyColor(skin.config.colors, comboColorIndex(beatmap, slider.head)),
    });
    const setting = sliderBodySetting({ gameTime, skin, modHidden, slider, texture });
    const body = this.getSliderBody(slider.id);
    body.prepare(setting);
    return body.container;
  }

  private prepareSliderTail(slider: Slider) {
    // The rendered slider body already includes its rounded end cap. Stable
    // skins normally make the separate slider-end texture invisible, and this
    // renderer does not load that texture. Drawing a hit-circle sandwich here
    // creates a duplicate, oversized-looking ring over the endpoint.
    return new Container();
  }

  // Only for DEBUG option
  private prepareSliderLastLegacyTick(checkpoint: SliderCheckPoint) {
    const delta = checkpoint.hitTime - this.time;
    if (!(delta >= 0 && delta < 500)) return undefined;
    const [lastTick] = this.graphicsPool.allocate(checkpoint.id + "/raw");
    lastTick.clear();
    // The marker is pooled. Restore the absolute-drawing origin before reusing
    // it so a prior consumer cannot leak transforms into repeated renders or seeks.
    lastTick.position.set(0, 0);
    lastTick.beginFill(0xff0000);
    lastTick.drawCircle(checkpoint.position.x, checkpoint.position.y, 2);
    lastTick.endFill();
    return lastTick;
  }

  private prepareSliderTicks(ticks: SliderCheckPoint[], slider: Slider, autoplayMap?: Beatmap) {
    if (ticks.length === 0) return [];
    const { time: gameTime, skin } = this;
    const autoplay = !!autoplayMap;
    const currentState = autoplay ? undefined : this.gameSimulator.getCurrentState();
    const modHidden = this.fadesWithHidden(autoplayMap ?? this.gameSimulator.getPrimaryBeatmap());
    const sprites: Sprite[] = [];
    ticks.forEach((t) => {
      // See SliderTick.cs
      const { spanIndex, spanStartTime, position, scale } = t;
      const offset = spanIndex > 0 ? 200 : slider.head.approachDuration * 0.66;
      const approachDuration = (t.hitTime - spanStartTime) / 2 + offset;
      const graphic = new OsuClassicSliderTick();
      const time = gameTime - t.hitTime;
      const hit = sliderCheckpointVisualHit(t, gameTime, currentState, autoplay);
      const texture = skin.getTexture("SLIDER_TICK");
      graphic.prepare({ time, position, scale, hit, approachDuration, texture, modHidden });
      sprites.push(graphic.sprite);
    });
    return sprites;
  }

  private prepareSliderRepeats(repeats: SliderCheckPoint[], slider: Slider, autoplay: boolean) {
    const { time: gameTime, skin } = this;
    const currentState = autoplay ? undefined : this.gameSimulator.getCurrentState();
    const first_end_circle_preempt_adjust = 2 / 3;
    // This is a bit different if there is snaking
    const rotationAngels = [false, true].map((b) => sliderRepeatAngle(slider.path.calculatedPath, b));
    let isAtEnd = 1;
    const sprites: Sprite[] = [];
    repeats.forEach((r) => {
      const { position, scale, hitTime } = r;
      const approachDuration =
        r.spanIndex > 0
          ? slider.spanDuration * 2
          : hitTime - slider.startTime + slider.head.approachDuration * first_end_circle_preempt_adjust;

      const rotationAngle = rotationAngels[isAtEnd];
      isAtEnd = 1 - isAtEnd;

      if (gameTime < r.hitTime - approachDuration || r.hitTime + approachDuration < gameTime) return;
      const repeat = new OsuClassicSliderRepeat();
      // See DrawableSliderRepeat -> `animDuration`
      const fadeInOutDuration = Math.min(300, slider.spanDuration);
      const time = gameTime - hitTime;
      const texture = skin.getTexture("SLIDER_REPEAT");
      repeat.prepare({
        position,
        scale,
        time,
        approachDuration,
        texture,
        fadeInOutDuration,
        hit: sliderCheckpointVisualHit(r, gameTime, currentState, autoplay),
        rotationAngle,
      });
      sprites.push(repeat.sprite);
    });
    return sprites;
  }

  private get sliderDevMode() {
    return this.beatmapRenderSettingsStore.settings.sliderDevMode;
  }

  private prepareSliderBall(slider: Slider, autoplay: boolean) {
    const { time: gameTime, skin } = this;
    if (!sliderBallVisibleAt(slider, gameTime)) return [];
    let hit = true;

    const currentState = autoplay ? undefined : this.gameSimulator.getCurrentState();
    if (currentState) {
      // In case the slider body state of slider.id has not been found, it means that tracking hasn't even started yet.
      hit = currentState.sliderBodyState.get(slider.id)?.isTracking ?? false;
    }

    const sliderAnalysis = this.sliderDevMode;

    const progress = (gameTime - slider.startTime) / slider.duration;
    const position = slider.ballPositionAt(progress);
    const displayObjects: DisplayObject[] = [];

    // See LegacySliderBall.cs: slow sliders also slow the ball's animation down.
    const ballFrames = skin.getTextures("SLIDER_BALL");
    const frameDuration = SIXTY_FRAME_TIME * Math.max(0.15 / slider.velocity, 1);
    const sliderBall = new OsuClassicSliderBall();
    sliderBall.prepare({
      ballTint: null, // TODO
      ballTexture: ballFrames[Math.floor((gameTime - slider.startTime) / frameDuration) % ballFrames.length],
      ballRotation: sliderBallAngle(slider, progress),
      followCircleTexture: hit ? skin.getTexture("SLIDER_FOLLOW_CIRCLE") : Texture.EMPTY,
      position,
      scale: slider.scale,
    });
    displayObjects.push(sliderBall.container);

    if (sliderAnalysis) {
      {
        const [rawFollowCircle] = this.graphicsPool.allocate(slider.id + "/rawFollowCircle");
        rawFollowCircle.clear();
        rawFollowCircle.lineStyle(1, DEBUG_FOLLOW_CIRCLE_COLOR);
        // TODO: Depending on if inside or not
        rawFollowCircle.drawCircle(position.x, position.y, slider.radius * (hit ? 2.4 : 1));
        displayObjects.push(rawFollowCircle);
      }
      {
        const [pixelBall] = this.graphicsPool.allocate(slider.id + "/pixelBall");
        pixelBall.clear();
        pixelBall.beginFill(DEBUG_PIXEL_BALL_COLOR);
        pixelBall.drawCircle(position.x, position.y, 1);
        pixelBall.endFill();
        displayObjects.push(pixelBall);
      }
    }
    return displayObjects;
  }

  get time() {
    return this.gameClock.timeElapsedInMs;
  }

  get skin() {
    return this.stageSkinService.getSkin();
  }

  create(slider: Slider, autoplayMap?: Beatmap) {
    const { time, sliderDevMode } = this;

    const isVisible = slider.spawnTime <= time && time <= slider.endTime + HIT_OBJECT_FADE_OUT_MS;
    if (!isVisible) {
      // VERY IMPORTANT, otherwise there will too many textures in the cache.
      this.sliderTextureService.removeFromCache(slider.id);
      return undefined;
    }

    const container = new Container();

    const addChildren = (displayObjects: DisplayObject[]) =>
      displayObjects.length > 0 ? container.addChild(...displayObjects) : undefined;

    // Order: Body, Tail, Tick, Repeat, Ball, Head (?)
    container.addChild(this.prepareSliderBody(slider, autoplayMap));

    const ticks: SliderCheckPoint[] = [];
    const repeats: SliderCheckPoint[] = [];
    let legacyTick;
    slider.checkPoints.forEach((c) => {
      if (c.type === "TICK") ticks.push(c);
      if (c.type === "REPEAT") repeats.push(c);
      if (c.type === "LAST_LEGACY_TICK") legacyTick = c; // can only be one
    });

    container.addChild(this.prepareSliderTail(slider));
    addChildren(this.prepareSliderTicks(ticks, slider, autoplayMap));

    if (legacyTick && sliderDevMode) {
      const tick = this.prepareSliderLastLegacyTick(legacyTick);
      if (tick) container.addChild(tick);
    }
    addChildren(this.prepareSliderRepeats(repeats, slider, !!autoplayMap));

    // Rewind's Stable view keeps slider artwork fixed on a rejected head input,
    // matching the captured Stable replay. Preserve lazer's forwarded body,
    // tick, and repeat shake; its moving ball remains independent.
    if (!autoplayMap && this.gameSimulator.getRulesetFocus() === "lazer") {
      const currentState = this.gameSimulator.getCurrentState();
      const shakeOffset = classicNotelockShakeOffset(time, currentState?.lastNotelockShakeTime[slider.head.id]);
      for (const child of container.children) child.position.x += shakeOffset;
    }

    addChildren(this.prepareSliderBall(slider, !!autoplayMap));
    return container;
  }

  // TODO: ...
  postUpdate() {
    this.graphicsPool.releaseUntouched();
    this.sliderTextureService.releaseUntouched();
  }
}

/** The direction the ball travels in, in radians. See DrawableSliderBall.cs. */
function sliderBallAngle(slider: Slider, progress: number): number {
  const step = 0.1 / slider.path.distance;
  const from = slider.ballPositionAt(Math.max(0, Math.min(1 - step, progress)));
  const to = slider.ballPositionAt(Math.min(1, progress + step));
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  return Number.isFinite(angle) ? angle : 0;
}

export function sliderBodySetting(s: {
  skin: Skin;
  modHidden: boolean;
  slider: Slider;
  gameTime: number;
  texture: Texture;
}): SliderBodySettings {
  const { texture, modHidden, slider, gameTime } = s;
  const headPositionInRectangle = Vec2.scale(slider.path.boundaryBox[0], -1).add({
    x: slider.radius,
    y: slider.radius,
  });

  return {
    modHidden,
    duration: slider.duration,
    position: slider.head.position,
    approachDuration: slider.head.approachDuration,
    time: gameTime - slider.startTime,
    texture,
    headPositionInRectangle,
  };
}
