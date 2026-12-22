import { Box, Button, ButtonBase, IconButton, Tooltip } from "@mui/material";
import { ChevronLeft, ChevronRight, Clear, SwapHoriz } from "@mui/icons-material";
import { useLayoutEffect } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useObservable } from "rxjs-hooks";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import type { ReplayComparisonState } from "../../services/common/game/GameSimulator";
import { stopsLabel } from "../../services/analysis/comparison-stops";
import { useComparisonStepper } from "../../hooks/comparison-stepper";
import { useComparisonInspection } from "../../hooks/comparison-inspection";
import { shortcutOptions } from "../../hooks/shortcuts";
import { preventPointerFocus } from "../../utils/focus";
import { REWIND_COLORS, REWIND_FOCUS_RING, REWIND_FONTS } from "../../styles/tokens";
import { DockButtonLabel, dockIconButton, dockTextButton } from "./DockIconButtons";
import { useComparePanel } from "./compare-panel-context";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;
type Mode = "split" | "overlay" | "focus" | "secondary";

const VIEWS: ReadonlyArray<{ mode: Mode; label: string; hint: string }> = [
  { mode: "split", label: "Split", hint: "Both plays side by side" },
  { mode: "overlay", label: "Overlay", hint: "Both cursors on one playfield" },
  { mode: "focus", label: "A", hint: "A alone" },
  { mode: "secondary", label: "B", hint: "B alone" },
];
const OVERLAY_UNAVAILABLE = "Overlay unavailable because the playfields use different coordinates";

/** A segmented switch drawn like the Stable/Lazer switch. */
const track = {
  flex: "none",
  display: "grid",
  gridAutoFlow: "column",
  p: "2px",
  borderRadius: "7px",
  backgroundColor: REWIND_COLORS.inset,
  boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08)",
} as const;
const segment = (selected: boolean) => ({
  height: 24,
  px: "10px",
  borderRadius: "5px",
  fontSize: 12.5,
  fontWeight: 500,
  color: selected ? REWIND_COLORS.textPrimary : REWIND_COLORS.textSecondary,
  backgroundColor: selected ? REWIND_COLORS.controlActive : "transparent",
  boxShadow: selected ? "inset 0 1px 0 rgba(255,255,255,0.1), 0 1px 3px rgba(0,0,0,0.5)" : "none",
  "&.Mui-disabled": { color: REWIND_COLORS.textQuaternary },
  "&.Mui-focusVisible": REWIND_FOCUS_RING,
});
const counterText = { fontFamily: REWIND_FONTS.mono, fontSize: 12, whiteSpace: "nowrap", px: "6px", minWidth: 64, textAlign: "center" } as const;

/**
 * The dock while comparing: the view switch, Swap (Split only), Previous / Next over both plays' errors with the
 * counter between them, and Exit. `disabled` covers a clip export and a busy recorder.
 */
export function ComparisonDock({ state, disabled }: { state: Ready; disabled: boolean }) {
  const app = useAnalysisApp();
  const layout$ = app.gameSimulator.comparisonLayout$;
  const layout = useObservable(() => layout$, layout$.value);
  const panel = useComparePanel();
  const inspection = useComparisonInspection(state);
  const { stops, index, step } = useComparisonStepper(state);
  const { canCompare, sameCoordinateTransform } = state.result.compatibility;
  const overlayAllowed = canCompare && sameCoordinateTransform;

  useLayoutEffect(() => {
    if (!overlayAllowed && layout.mode === "overlay") layout$.next({ ...layout, mode: "split" });
  }, [layout$, layout, overlayAllowed]);

  const canStep = !disabled && stops.length > 0;
  useHotkeys("[", () => { if (canStep) step(-1); }, shortcutOptions, [canStep, step]);
  useHotkeys("]", () => { if (canStep) step(1); }, shortcutOptions, [canStep, step]);

  const label = stopsLabel(stops.length, index);
  const setMode = (mode: Mode) => {
    if (mode === "focus" || mode === "secondary") inspection?.show(mode === "secondary" ? "B" : "A");
    layout$.next({ ...layout, mode });
  };

  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: "6px", flex: "none" }}>
      <Box role="group" aria-label="Comparison view" sx={track}>
        {VIEWS.map(({ mode, label: text, hint }) => {
          const unavailable = mode === "overlay" && !overlayAllowed;
          // A disabled button gets no pointer events, so a tooltip needs a wrapper to hear the hover.
          const wrapped = disabled || unavailable;
          const button = (
            <ButtonBase
              key={mode}
              aria-pressed={layout.mode === mode}
              disabled={disabled || unavailable}
              onClick={() => setMode(mode)}
              onMouseDown={preventPointerFocus}
              sx={segment(layout.mode === mode)}
            >
              {text}
            </ButtonBase>
          );
          return (
            <Tooltip key={mode} describeChild title={unavailable ? OVERLAY_UNAVAILABLE : hint}>
              {wrapped ? <Box component="span" sx={{ display: "grid" }}>{button}</Box> : button}
            </Tooltip>
          );
        })}
      </Box>
      {layout.mode === "split" && (
        <Tooltip title="Swap sides">
          <span>
            <IconButton aria-label="Swap sides" disabled={disabled} onMouseDown={preventPointerFocus}
              onClick={() => layout$.next({ ...layout, swapped: !layout.swapped })} sx={dockIconButton}>
              <SwapHoriz sx={{ fontSize: 18 }} />
            </IconButton>
          </span>
        </Tooltip>
      )}
      <Box sx={{ display: "flex", alignItems: "center" }}>
        <Tooltip describeChild title="Previous error  [">
          <span>
            <IconButton aria-label="Previous error" disabled={!canStep} onMouseDown={preventPointerFocus}
              onClick={() => step(-1)} sx={dockIconButton}>
              <ChevronLeft sx={{ fontSize: 18 }} />
            </IconButton>
          </span>
        </Tooltip>
        {panel ? (
          <ButtonBase
            data-testid="comparison-counter"
            aria-expanded={panel.open}
            title={panel.open ? "Hide the Compare panel" : "Show the Compare panel"}
            disabled={disabled}
            onClick={() => panel.setOpen(!panel.open)}
            onMouseDown={preventPointerFocus}
            sx={{
              ...counterText,
              height: 28,
              borderRadius: "6px",
              color: REWIND_COLORS.textBright,
              backgroundColor: panel.open ? "rgba(255,255,255,0.12)" : "transparent",
              "&:hover": { color: REWIND_COLORS.white, backgroundColor: panel.open ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.07)" },
              "&.Mui-disabled": { color: REWIND_COLORS.textQuaternary },
              "&.Mui-focusVisible": REWIND_FOCUS_RING,
            }}
          >
            {label}
          </ButtonBase>
        ) : (
          <Box component="span" data-testid="comparison-counter" sx={{ ...counterText, color: REWIND_COLORS.textBright }}>
            {label}
          </Box>
        )}
        <Tooltip describeChild title="Next error  ]">
          <span>
            <IconButton aria-label="Next error" disabled={!canStep} onMouseDown={preventPointerFocus}
              onClick={() => step(1)} sx={dockIconButton}>
              <ChevronRight sx={{ fontSize: 18 }} />
            </IconButton>
          </span>
        </Tooltip>
      </Box>
      <Tooltip describeChild title={`Exit comparison with ${state.secondary.label}`}>
        <span>
          <Button size="small" aria-label="Exit replay comparison" startIcon={<Clear />} disabled={disabled}
            onMouseDown={preventPointerFocus} onClick={() => app.clearReplayComparison()} sx={dockTextButton}>
            <DockButtonLabel>Exit</DockButtonLabel>
          </Button>
        </span>
      </Tooltip>
    </Box>
  );
}
