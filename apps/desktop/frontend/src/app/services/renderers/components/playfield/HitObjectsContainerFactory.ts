import { Container } from "pixi.js";
import { injectable } from "inversify";
import { type Beatmap, HitCircle, isHitCircle, isSlider, Slider, Spinner } from "@osujs/core";
import { HitCircleFactory } from "./HitCircleFactory";
import { SliderFactory } from "./SliderFactory";
import { SpinnerFactory } from "./SpinnerFactory";
import { BeatmapManager } from "../../../manager/BeatmapManager";
import { GameplayClock } from "../../../common/game/GameplayClock";
import { sliderBallVisibleAt } from "./SliderVisualState";
import { HitObjectVisibilityIndex } from "./HitObjectVisibilityIndex";

export class HitObjectsContainer {
  approachCircleContainer: Container;
  spinnerProxies: Container;
  hitObjectContainer: Container;
  private visibility = new HitObjectVisibilityIndex([]);

  constructor(
    private readonly beatmapManager: BeatmapManager,
    private readonly hitCircleFactory: HitCircleFactory,
    private readonly sliderFactory: SliderFactory,
    private readonly spinnerFactory: SpinnerFactory,
    private readonly gameClock: GameplayClock,
  ) {
    this.approachCircleContainer = new Container();
    this.hitObjectContainer = new Container();
    this.spinnerProxies = new Container();
    this.beatmapManager.beatmap$.subscribe((beatmap) => {
      this.visibility = new HitObjectVisibilityIndex(beatmap.hitObjects);
    });
  }

  private createHitCircle(hitCircle: HitCircle, autoplayMap?: Beatmap) {
    const { hitCircleArea, approachCircle } = this.hitCircleFactory.createHitCircle(hitCircle, autoplayMap) ?? {};
    if (hitCircleArea) this.hitObjectContainer.addChild(hitCircleArea);
    if (approachCircle) this.approachCircleContainer.addChild(approachCircle);
  }

  private createSlider(slider: Slider, autoplayMap?: Beatmap) {
    const body = this.sliderFactory.create(slider, autoplayMap);
    if (body) this.hitObjectContainer.addChild(body);
    this.createHitCircle(slider.head, autoplayMap);
  }

  private createSpinner(spinner: Spinner, autoplay: boolean) {
    const spinnerGraphic = this.spinnerFactory.create(spinner, autoplay);
    if (spinnerGraphic) this.spinnerProxies.addChild(spinnerGraphic.container);
  }

  updateHitObjects(autoplayMap?: Beatmap) {
    this.hitObjectContainer.removeChildren();
    this.spinnerProxies.removeChildren();
    this.approachCircleContainer.removeChildren();

    const time = this.gameClock.timeElapsedInMs;
    let tracking = false;
    let spinner: Spinner | undefined;
    for (const hitObject of this.visibility.at(time)) {
      if (isHitCircle(hitObject)) {
        this.createHitCircle(hitObject, autoplayMap);
      } else if (isSlider(hitObject)) {
        this.createSlider(hitObject, autoplayMap);
        if (autoplayMap && sliderBallVisibleAt(hitObject, time)) tracking = true;
      } else {
        this.createSpinner(hitObject, !!autoplayMap);
        if (autoplayMap && hitObject.startTime <= time && time <= hitObject.endTime) spinner = hitObject;
      }
    }

    this.hitCircleFactory.freeResources();
    this.sliderFactory.postUpdate();
    return autoplayMap ? { tracking, spinner } : undefined;
  }
}

@injectable()
export class HitObjectsContainerFactory {
  constructor(
    private readonly beatmapManager: BeatmapManager,
    private readonly hitCirclePreparer: HitCircleFactory,
    private readonly sliderPreparer: SliderFactory,
    private readonly spinnerPreparer: SpinnerFactory,
    private readonly gameClock: GameplayClock,
  ) {}

  createHitObjectsContainer() {
    return new HitObjectsContainer(
      this.beatmapManager,
      this.hitCirclePreparer,
      this.sliderPreparer,
      this.spinnerPreparer,
      this.gameClock,
    );
  }
}
