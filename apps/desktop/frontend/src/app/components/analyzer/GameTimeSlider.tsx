import { Box } from "@mui/material";
import { useCallback, useMemo } from "react";
import { of } from "rxjs";
import { useObservable } from "rxjs-hooks";
import { BaseGameTimeSlider } from "./BaseGameTimeSlider";
import { useAnalysisApp, useCommonManagers } from "../../providers/TheaterProvider";
import { useGameClockControls } from "../../hooks/game-clock";
import { DEFAULT_PLAY_BAR_SETTINGS } from "../../services/common/playbar";
import { buildTimelineMarkerGroups, timelineTracks } from "./timeline-markers";
import { ClipRangeOverlay } from "./ClipRangeOverlay";
import { useClipExportRange } from "../../hooks/clip-export";
import { useInspector } from "../../providers/InspectorProvider";
import { useTimelineSection } from "../../hooks/timeline-section";
import { MAX_DRAG_SECTION_MS } from "../../services/common/timeline-section";

const EMPTY_DIFFICULTIES: number[] = [];

export function GameTimeSlider({ disabled = false }: { disabled?: boolean }) {
  const { seekTo, duration, baseRate } = useGameClockControls();
  const analyzer = useAnalysisApp();
  const { gameSimulator, gameClock, replayDisplaySettingsStore } = analyzer;
  const { playbarSettingsStore } = useCommonManagers();
  const { exportSession, mode } = useInspector();
  const { range, setRange, durationMs } = useClipExportRange();
  const replayEvents = useObservable(() => gameSimulator.replayEvents$, []);
  const rulesetFocus = useObservable(() => gameSimulator.rulesetFocus$, "stable");
  const difficulties = useObservable(() => gameSimulator.difficulties$, []);
  const playbarSettings = useObservable(() => playbarSettingsStore.settings$, DEFAULT_PLAY_BAR_SETTINGS);
  const displaySettings = useObservable(
    () => replayDisplaySettingsStore.settings$,
    replayDisplaySettingsStore.settings,
  );

  const comparison = useObservable(() => gameSimulator.replayComparison$ ?? of(undefined), gameSimulator.replayComparison$?.value);
  const layout = useObservable(() => gameSimulator.comparisonLayout$ ?? of(undefined), gameSimulator.comparisonLayout$?.value);
  const preview = useObservable(() => analyzer.clipExportSettingsStore?.preview$ ?? of(undefined), undefined);
  // The range picker follows the actual clip layout, including a split override from B view.
  const view = exportSession && preview
    ? preview.splitComparison ? "split" : preview.secondaryComparison ? "secondary" : "focus"
    : layout?.mode;
  const ready = comparison?.status === "READY" ? comparison : undefined;
  const secondary = view === "secondary" ? ready : undefined;
  const pair = (view === "split" || view === "overlay") && ready?.sourceKind === "replay" ? ready : undefined;
  const swapped = view === "split" && (exportSession && preview ? preview.swapComparison : layout?.swapped);
  const { events, errorTimes } = useMemo(() => {
    if (secondary) return timelineTracks(secondary.sourceKind === "replay"
      ? buildTimelineMarkerGroups(secondary.secondary.events, secondary.result.secondaryRuleset, displaySettings) : []);
    if (!pair) return timelineTracks(buildTimelineMarkerGroups(replayEvents, rulesetFocus, displaySettings));
    return timelineTracks(
      buildTimelineMarkerGroups(pair.primary.events, pair.ruleset, displaySettings),
      buildTimelineMarkerGroups(pair.secondary.events, pair.result.secondaryRuleset, displaySettings),
      swapped,
    );
  }, [replayEvents, rulesetFocus, displaySettings, pair, secondary, swapped]);

  const zoom = useTimelineSection({ enabled: !exportSession && !disabled, escape: mode === "incidents", errorTimes });

  // During an export session the timeline is the range picker: a seek stays inside the clip's range.
  const handleSeek = useCallback(
    (value: number) => seekTo(exportSession ? Math.min(range.endMs, Math.max(range.startMs, value)) : value),
    [seekTo, exportSession, range],
  );

  return (
    // The lane box is the containing block of the range overlay, so its percentages refer to the lane.
    <Box sx={{ position: "relative", flex: "1 1 auto", minWidth: 0 }}>
      {pair && (swapped ? ["B", "A"] : ["A", "B"]).map((side, index) => (
        <Box key={side} aria-hidden sx={{
          position: "absolute", left: -12, top: index ? 30 : 8, pointerEvents: "none",
          color: side === "A" ? "#ff99c9" : "#74ddff", fontSize: "10px", lineHeight: "14px", fontWeight: 700,
        }}>{side}</Box>
      ))}
      <BaseGameTimeSlider
        comparisonDescription={pair ? (swapped ? "B above, A below" : "A above, B below") : undefined}
        backgroundEnable
        duration={duration}
        currentTime={gameClock.timeElapsedInMs}
        playback={analyzer}
        playbackRate={baseRate}
        onChange={handleSeek}
        events={events}
        difficulties={playbarSettings.difficultyGraphEnabled ? difficulties : EMPTY_DIFFICULTIES}
        disabled={disabled}
        section={zoom.section}
        noteTimes={zoom.noteTimes}
        {...(exportSession
          ? {}
          : {
              onSectionAt: zoom.showAt,
              onSectionDrag: zoom.showDrag,
              onSectionZoom: zoom.zoom,
              onSectionExit: zoom.exit,
              sectionDragLimitMs: MAX_DRAG_SECTION_MS,
            })}
      />
      {exportSession && (
        <ClipRangeOverlay range={range} durationMs={durationMs} locked={disabled} onChange={setRange} />
      )}
    </Box>
  );
}
