import { Box } from "@mui/material";
import { ReactNode, useId, useRef } from "react";
import { useObservable } from "rxjs-hooks";
import { DisplayTarget, useInspector } from "../../providers/InspectorProvider";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import type { ErrorPanelOpening } from "../../services/analysis/inspector-layout-settings";
import { canOverlayComparison } from "../../services/analysis/clip-export-settings";
import type {
  KeyOverlayLength,
  ReplayDisplaySettings,
  ReplayDisplayToggleKey,
} from "../../services/analysis/replay-display-settings";
import { UR_BAR_PERCENT, urBarPercentToScale, urBarScaleToPercent } from "../../services/common/hit-error-bar";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { Segmented, SettingsSection, SliderRow, SwitchRow, TextToggle, ToggleRow, ValueRow } from "./controls";
import { DisplaySectionId, displaySections, displayToggles } from "./display-rows";

const TARGET_OPTIONS: ReadonlyArray<{ value: DisplayTarget; label: string }> = [
  { value: "viewer", label: "Viewer" },
  { value: "clip", label: "Exported clip" },
];
const ERROR_CAUSE_OPTIONS: ReadonlyArray<{ value: ReplayDisplaySettings["errorCauseDisplay"]; label: string }> = [
  { value: "concise", label: "Concise" },
  { value: "brief", label: "Brief" },
];
const KEY_OVERLAY_LENGTH_OPTIONS: ReadonlyArray<{ value: KeyOverlayLength; label: string }> = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "long", label: "Long" },
];
const SECTION_LABELS: Record<DisplaySectionId, string> = {
  timing: "Timing",
  performance: "Performance",
  liveResults: "Live results",
  timelineMarks: "Timeline marks",
  gameplayHud: "Gameplay HUD",
  cursors: "Cursors",
};
type CursorKey = "showReplayCursor" | "showAnalysisCursor" | "showComparisonCursor";
const CURSOR_TOGGLES: ReadonlyArray<{ key: CursorKey; label: string }> = [
  { key: "showReplayCursor", label: "Replay" },
  { key: "showAnalysisCursor", label: "Analysis" },
  { key: "showComparisonCursor", label: "Comparison" },
];

/**
 * The Display tab (design 17a): which readouts the live viewer shows, or which the exported clip draws. The switch
 * on top chooses which store is edited. An active export session continues previewing the clip.
 */
export function DisplayTab() {
  const analyzer = useAnalysisApp();
  const { displayTarget, setDisplayTarget } = useInspector();
  const { replayDisplaySettingsStore: viewerStore, clipExportSettingsStore: clipStore } = analyzer;
  const viewerSettings = useObservable(() => viewerStore.settings$, viewerStore.settings);
  const clipSettings = useObservable(() => clipStore.settings$, clipStore.settings);
  const comparison = useObservable(
    () => analyzer.gameSimulator.replayComparison$,
    analyzer.gameSimulator.replayComparison$.value,
  );

  const preview = useObservable(() => clipStore.preview$, clipStore.preview$.value);
  const separateFields = preview?.splitComparison || preview?.secondaryComparison;
  const clip = displayTarget === "clip";
  const settings: ReplayDisplaySettings = clip ? clipSettings.displaySettings : viewerSettings;
  const edit = (change: (draft: ReplayDisplaySettings) => void) => {
    if (clip) clipStore.changeSettings((draft) => change(draft.displaySettings));
    else viewerStore.changeSettings(change);
  };
  const setToggle = (key: ReplayDisplayToggleKey, next: boolean) => edit((draft) => void (draft[key] = next));

  const sections = displaySections(displayTarget);
  const lastSection = sections[sections.length - 1];

  const toggles = (section: Exclude<DisplaySectionId, "cursors">) => (
    <ToggleRow>
      {displayToggles(section, displayTarget).map(({ key, label, color }) => (
        <TextToggle
          key={key}
          label={label}
          color={color}
          checked={settings[key]}
          onChange={(next) => setToggle(key, next)}
        />
      ))}
    </ToggleRow>
  );

  const extras: Partial<Record<DisplaySectionId, ReactNode>> = {
    timing: (
      <>
        <ValueRow label="Key overlay length" disabled={!settings.keyOverlapEnabled}>
          <Segmented
            label="Key overlay length"
            value={settings.keyOverlayLength}
            options={KEY_OVERLAY_LENGTH_OPTIONS}
            disabled={!settings.keyOverlapEnabled}
            onChange={(next) => edit((draft) => void (draft.keyOverlayLength = next))}
          />
        </ValueRow>
        {/* The viewer's key overlay colours the marks of missed and broken objects; a clip never does. */}
        {!clip && (
          <ToggleRow>
            <TextToggle
              label="Key overlay error marks"
              checked={settings.keyOverlayErrorMarksEnabled}
              disabled={!settings.keyOverlapEnabled}
              onChange={(next) => setToggle("keyOverlayErrorMarksEnabled", next)}
            />
          </ToggleRow>
        )}
        <SliderRow
          dense
          label="UR bar size"
          // A saved size outside the range shows its real percentage; the knob rests at the nearest end.
          value={urBarScaleToPercent(settings.hitErrorBarScale)}
          min={UR_BAR_PERCENT.min}
          max={UR_BAR_PERCENT.max}
          step={UR_BAR_PERCENT.step}
          disabled={!settings.hitErrorBarEnabled}
          onChange={(next) => edit((draft) => void (draft.hitErrorBarScale = urBarPercentToScale(next)))}
        />
      </>
    ),
    timelineMarks: (
      <Box
        component="p"
        sx={{
          m: 0,
          pt: "4px",
          fontFamily: REWIND_FONTS.ui,
          fontSize: 12,
          lineHeight: "17px",
          color: REWIND_COLORS.textTertiary,
          textWrap: "pretty",
        }}
      >
        Breaks apply to Stable, ticks to Lazer, ends to both.
      </Box>
    ),
  };

  return (
    <>
      <Box sx={{ flex: "none", p: "12px 20px", boxShadow: "inset 0 -1px 0 rgba(255,255,255,0.08)" }}>
        <ValueRow label="Settings for">
          <Segmented
            label="Settings for"
            value={displayTarget}
            options={TARGET_OPTIONS}
            onChange={setDisplayTarget}
            width={190}
          />
        </ValueRow>
      </Box>
      {!clip && (
        <SettingsSection label="Error breakdown">
          <ErrorPanelSetting />
          <ValueRow label="Error cause detail">
            <Segmented
              label="Error cause detail"
              value={viewerSettings.errorCauseDisplay}
              options={ERROR_CAUSE_OPTIONS}
              onChange={(next) => viewerStore.changeSettings((draft) => void (draft.errorCauseDisplay = next))}
            />
          </ValueRow>
          <ToggleRow>
            <TextToggle
              label="Primary cause only"
              checked={viewerSettings.primaryCauseOnly}
              onChange={(next) => viewerStore.changeSettings((draft) => void (draft.primaryCauseOnly = next))}
            />
          </ToggleRow>
        </SettingsSection>
      )}
      {/* The rings on the playfield belong to the viewer; a clip never draws them. */}
      {!clip && <PlayfieldMissesSection />}
      {sections.map((section) => (
        <SettingsSection key={section} label={SECTION_LABELS[section]} variant="toggles" last={section === lastSection}>
          {section === "cursors" ? (
            <ToggleRow>
              {CURSOR_TOGGLES.map(({ key, label }) => (
                <TextToggle
                  key={key}
                  label={label}
                  checked={clipSettings[key]}
                  disabled={key === "showComparisonCursor" && (separateFields || !canOverlayComparison(comparison))}
                  onChange={(next) => clipStore.changeSettings((draft) => void (draft[key] = next))}
                />
              ))}
            </ToggleRow>
          ) : (
            toggles(section)
          )}
          {extras[section]}
          {section === "cursors" && separateFields && (
            <Box sx={{ fontSize: 12, color: REWIND_COLORS.textSecondary }}>
              {preview?.secondaryComparison ? "Replay controls B’s cursor." : "Replay controls both playfield cursors."}
            </Box>
          )}
          {section === "cursors" && !separateFields && comparison.status === "READY" && !canOverlayComparison(comparison) && (
            <Box sx={{ fontSize: 12, color: REWIND_COLORS.textSecondary }}>
              The playfields differ. This clip will omit the comparison cursor.
            </Box>
          )}
        </SettingsSection>
      ))}
    </>
  );
}

/**
 * The error outline and what goes with it. A switch that would do nothing is left out rather than dimmed: a dimmed one
 * that is still on reads as half on.
 */
function PlayfieldMissesSection() {
  const { replayDisplaySettingsStore: store } = useAnalysisApp();
  const { errorOutline, missTrailEnabled, tapNumbersEnabled } = useObservable(() => store.settings$, store.settings);
  const ring = errorOutline !== "off";
  return (
    <SettingsSection label="Misses on the playfield">
      <SwitchRow
        label="Circle missed notes"
        hint="Shows a ring on misses and slider breaks while the replay plays."
        checked={ring}
        onChange={(next) => store.changeSettings((draft) => void (draft.errorOutline = next ? "all" : "off"))}
      />
      {ring && (
        <Box sx={{ pl: "16px" }}>
          <SwitchRow
            label="Show cursor path and taps"
            hint="How the cursor moved and where it tapped."
            checked={missTrailEnabled}
            onChange={(next) => store.changeSettings((draft) => void (draft.missTrailEnabled = next))}
          />
          {/* The numbers stand beside the taps. */}
          {missTrailEnabled && (
            <SwitchRow
              label="Show numbers"
              hint="How early, late or far off the tap was, or “no tap”."
              checked={tapNumbersEnabled}
              onChange={(next) => store.changeSettings((draft) => void (draft.tapNumbersEnabled = next))}
            />
          )}
        </Box>
      )}
    </SettingsSection>
  );
}

function ErrorPanelSetting() {
  const { inspectorLayoutSettingsStore: store } = useAnalysisApp();
  const { autoOpen = "remember" } = useObservable(() => store.settings$, store.settings);
  const hint = useId();
  const byPointer = useRef(false);
  return (
    <>
      <ValueRow label="Show error sidebar">
        <Box
          component="select"
          aria-label="Show error sidebar"
          aria-describedby={hint}
          value={autoOpen}
          onPointerDown={() => { byPointer.current = true; }}
          onKeyDown={() => { byPointer.current = false; }}
          onChange={(event) => {
            const next = event.target.value as ErrorPanelOpening;
            store.changeSettings((draft) => { draft.autoOpen = next; });
            // Like the other controls: after a mouse choice, Space and the arrow keys drive playback again.
            if (byPointer.current) event.target.blur();
          }}
          sx={{
            colorScheme: "dark", color: REWIND_COLORS.textPrimary, backgroundColor: REWIND_COLORS.control,
            fontFamily: REWIND_FONTS.ui, fontSize: 12.5, border: 0, boxShadow: REWIND_COLORS.controlEdge,
            borderRadius: "6px", height: 30, px: "8px", maxWidth: "100%", cursor: "pointer",
            "&:hover": { backgroundColor: REWIND_COLORS.controlHover },
            "&:focus-visible": { outline: `2px solid ${REWIND_COLORS.focus}`, outlineOffset: 2 },
          }}
        >
          <option value="remember">Remember last state</option>
          <option value="never">Never</option>
          <option value="errors">Only with errors</option>
          <option value="always">Always</option>
        </Box>
      </ValueRow>
      <Box component="p" id={hint} sx={{ m: "4px 0 8px", fontSize: 12, lineHeight: "17px", color: REWIND_COLORS.textTertiary }}>
        {autoOpen === "errors" ? "Opens when a replay has misses or slider mistakes."
          : autoOpen === "never" ? "New replays start with the sidebar closed. Use the edge arrow to open it."
          : autoOpen === "always" ? "Opens for every new replay, even a clean play."
          : "Keeps your sidebar choice between replays."}
      </Box>
    </>
  );
}
