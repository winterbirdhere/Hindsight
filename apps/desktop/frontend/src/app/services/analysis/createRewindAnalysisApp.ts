import { Container } from "inversify";
import { AnalysisApp } from "./AnalysisApp";
import { PixiRendererManager } from "../renderers/PixiRendererManager";
import { GameplayClock } from "../common/game/GameplayClock";
import { BeatmapManager } from "../manager/BeatmapManager";
import { ReplayManager } from "../manager/ReplayManager";
import { GameSimulator } from "../common/game/GameSimulator";
import { AnalysisSceneManager } from "../manager/AnalysisSceneManager";
import { SceneManager } from "../common/scenes/SceneManager";
import { GameLoop } from "../common/game/GameLoop";
import { AnalysisScene } from "./scenes/AnalysisScene";
import { BeatmapBackgroundFactory } from "../renderers/components/background/BeatmapBackground";
import { TextureManager } from "../textures/TextureManager";
import { AnalysisStage } from "../renderers/components/stage/AnalysisStage";
import { ForegroundHUDPreparer } from "../renderers/components/hud/ForegroundHUDPreparer";
import { PlayfieldFactory } from "../renderers/components/playfield/PlayfieldFactory";
import { PlayfieldBorderFactory } from "../renderers/components/playfield/PlayfieldBorderFactory";
import { HitObjectsContainerFactory } from "../renderers/components/playfield/HitObjectsContainerFactory";
import { HitCircleFactory } from "../renderers/components/playfield/HitCircleFactory";
import { SliderFactory } from "../renderers/components/playfield/SliderFactory";
import { SpinnerFactory } from "../renderers/components/playfield/SpinnerFactory";
import { SliderTextureManager } from "../renderers/components/sliders/SliderTextureManager";
import { CursorPreparer } from "../renderers/components/playfield/CursorPreparer";
import { JudgementPreparer } from "../renderers/components/playfield/JudgementPreparer";
import { FlashlightPreparer } from "../renderers/components/playfield/FlashlightPreparer";
import { ErrorOutlinePreparer } from "../renderers/components/playfield/ErrorOutlinePreparer";
import { ErrorOutlineStore } from "../common/error-outline";
import { AudioEngine } from "../common/audio/AudioEngine";
import { HitSoundEngine } from "../common/audio/HitSoundEngine";
import { ScenarioManager } from "../manager/ScenarioManager";
import { ReplayFileWatcher } from "../common/local/ReplayFileWatcher";
import { ClipRecorder } from "../manager/ClipRecorder";
import { IdleScene } from "./scenes/IdleScene";
import { KeyPressWithNoteSheetPreparer } from "../renderers/components/keypresses/KeyPressOverlay";
import { ModSettingsService } from "./mod-settings";
import { ScreenshotTaker } from "./screenshot";
import { PerformanceTimelineService } from "./performance/PerformanceTimelineService";
import { ReplayDisplaySettingsStore } from "./replay-display-settings";
import { ClipExportSettingsStore } from "./clip-export-settings";
import { InspectorLayoutSettingsStore } from "./inspector-layout-settings";

/**
 * This is a Rewind specific constructor of the "Analysis" tool (not to be used outside of Rewind).
 *
 * Reason is that many "Rewind" tools share the same services in order to provide smoother experiences.
 *
 * Example: If I use the "Cutter" tool then I want to use the same preferred skin that is used across Rewind.
 *
 * The analysis tool can be used as a standalone app though.
 */
export function createRewindAnalysisApp(commonContainer: Container) {
  const container = new Container({ defaultScope: "Singleton" });
  container.parent = commonContainer;

  container.bind(ReplayManager).toSelf();
  container.bind(BeatmapManager).toSelf();
  container.bind(GameplayClock).toSelf();
  container.bind(ScenarioManager).toSelf();
  container.bind(ModSettingsService).toSelf();
  container.bind(GameSimulator).toSelf();
  container.bind(PerformanceTimelineService).toSelf();
  container.bind(ReplayDisplaySettingsStore).toSelf();
  container.bind(ErrorOutlineStore).toSelf();
  container.bind(ClipExportSettingsStore).toSelf();
  container.bind(InspectorLayoutSettingsStore).toSelf();
  container.bind(PixiRendererManager).toSelf();

  // Plugins ?
  container.bind(ScreenshotTaker).toSelf();
  container.bind(ClipRecorder).toSelf();
  container.bind(ReplayFileWatcher).toSelf();

  // Assets
  container.bind(TextureManager).toSelf();
  container.bind(AudioEngine).toSelf();
  container.bind(HitSoundEngine).toSelf();

  // Scenes
  container.bind(AnalysisSceneManager).toSelf();
  container.bind(SceneManager).toSelf();

  // Skin is given by above
  // container.bind(SkinManager).toSelf();

  // AnalysisScenes
  container.bind(AnalysisScene).toSelf();
  container.bind(IdleScene).toSelf();

  // Sliders
  container.bind(SliderTextureManager).toSelf();

  container.bind(AnalysisStage).toSelf();
  container.bind(BeatmapBackgroundFactory).toSelf();
  container.bind(ForegroundHUDPreparer).toSelf();
  container.bind(KeyPressWithNoteSheetPreparer).toSelf();
  container.bind(PlayfieldFactory).toSelf();
  container.bind(PlayfieldBorderFactory).toSelf();
  container.bind(HitObjectsContainerFactory).toSelf();
  container.bind(HitCircleFactory).toSelf();
  container.bind(SliderFactory).toSelf();
  container.bind(SpinnerFactory).toSelf();

  container.bind(CursorPreparer).toSelf();
  container.bind(JudgementPreparer).toSelf();
  container.bind(ErrorOutlinePreparer).toSelf();
  container.bind(FlashlightPreparer).toSelf();

  container.bind(GameLoop).toSelf();

  container.bind(AnalysisApp).toSelf();
  const app = container.get(AnalysisApp);
  const stage = container.get(AnalysisStage);
  const simulator = container.get(GameSimulator);
  stage.configureComparison(simulator, container.get(ClipExportSettingsStore), () => {
    // Share the renderer, skin and one map clock. Mutable object pools, replays and results are per play.
    const second = new Container({ defaultScope: "Singleton" });
    second.parent = container;
    second.bind(ReplayManager).toSelf();
    second.bind(BeatmapManager).toSelf();
    second.bind(ModSettingsService).toSelf();
    second.bind(GameSimulator).toSelf();
    second.bind(ErrorOutlineStore).toSelf();
    second.bind(SliderTextureManager).toSelf();
    second.bind(PlayfieldFactory).toSelf();
    second.bind(ForegroundHUDPreparer).toSelf();
    second.bind(KeyPressWithNoteSheetPreparer).toSelf();
    second.bind(HitObjectsContainerFactory).toSelf();
    second.bind(HitCircleFactory).toSelf();
    second.bind(SliderFactory).toSelf();
    second.bind(SpinnerFactory).toSelf();
    second.bind(CursorPreparer).toSelf();
    second.bind(JudgementPreparer).toSelf();
    second.bind(ErrorOutlinePreparer).toSelf();
    second.bind(FlashlightPreparer).toSelf();
    return {
      field: second.get(PlayfieldFactory).createPlayfield(),
      simulator: second.get(GameSimulator), maps: second.get(BeatmapManager),
      replays: second.get(ReplayManager), mods: second.get(ModSettingsService), primaryMods: container.get(ModSettingsService),
      textures: second.get(SliderTextureManager),
      hud: second.get(ForegroundHUDPreparer), keys: second.get(KeyPressWithNoteSheetPreparer),
      performance: PerformanceTimelineService.forComparison(),
      errorOutline: second.get(ErrorOutlineStore),
      mapText: () => app.scenarioManager.comparisonMapText(),
    };
  });
  simulator.replayComparison$.subscribe(state => {
    if (state.status !== "READY") {
      container.get(ReplayManager).setComparisonCursorSource(null);
      stage.releaseComparison();
    }
  });
  return app;
}
