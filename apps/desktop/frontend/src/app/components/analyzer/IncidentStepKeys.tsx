import { useCallback, useContext } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useErrorNavigation } from "../../hooks/error-navigation";
import { ReplayOpeningContext } from "../../hooks/replay-load-state";
import { shortcutOptions } from "../../hooks/shortcuts";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { nextIncidentIndex, previousIncidentIndex } from "../../services/analysis/incident-summary";

/**
 * [ and ] step through the errors as the inspector's Previous / Next buttons do, also while the inspector is hidden.
 * The comparison dock has these keys for both plays' errors, so a comparison disables this.
 */
export function IncidentStepKeys({ disabled }: { disabled: boolean }) {
  const app = useAnalysisApp();
  const opening = useContext(ReplayOpeningContext);
  const { incidents, errors, selectIncident } = useErrorNavigation();
  const step = useCallback(
    (find: typeof nextIncidentIndex) => {
      if (disabled || opening?.snapshot().openingId || app.isViewerVisible?.() === false) return;
      if (app.scenarioManager.loadState$.getValue().phase !== "ready") return;
      if (app.clipRecorder?.isBusy || app.gameClock.controlsLocked) return;
      const index = find(incidents, errors, { timeMs: app.gameClock.timeElapsedInMs });
      if (index >= 0) selectIncident(index, { keepFollowing: true });
    },
    [app, opening, disabled, incidents, errors, selectIncident],
  );
  useHotkeys("[", () => step(previousIncidentIndex), shortcutOptions, [step]);
  useHotkeys("]", () => step(nextIncidentIndex), shortcutOptions, [step]);
  return null;
}
