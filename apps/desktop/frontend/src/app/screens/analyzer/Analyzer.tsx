import { Box } from "@mui/material";
import { of } from "rxjs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useObservable } from "rxjs-hooks";
import { useClipExportTransport } from "../../hooks/clip-export";
import { useShortcuts } from "../../hooks/shortcuts";
import { useReplayLoadState } from "../../hooks/replay-load-state";
import { GameCanvas } from "../../components/analyzer/GameCanvas";
import { ErrorOutlineBridge } from "../../components/analyzer/ErrorOutlineBridge";
import { IncidentStepKeys } from "../../components/analyzer/IncidentStepKeys";
import { environment } from "../../../environments/environment";
import { InspectorProvider, useInspector } from "../../providers/InspectorProvider";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { ErrorNavigationProvider, useErrorNavigation } from "../../hooks/error-navigation";
import type { ReplayLoadState } from "../../services/manager/replay-load-state";
import type { ErrorPanelOpening } from "../../services/analysis/inspector-layout-settings";
import { Inspector } from "../../components/analyzer/Inspector";
import { InspectorBoundary } from "../../components/analyzer/InspectorBoundary";
import { InspectorDrawer, InspectorToggle } from "../../components/analyzer/InspectorDrawer";
import { InspectorSeparator } from "../../components/analyzer/InspectorSeparator";
import {
  clampInspectorWidth,
  inspectorWidthBounds,
  sanitizeInspectorLayout,
} from "../../services/analysis/inspector-layout-settings";
import { StatsOverlay } from "../../components/analyzer/StatsOverlay";
import { Dock } from "../../components/analyzer/Dock";
import { REWIND_COLORS, REWIND_LAYOUT } from "../../styles/tokens";
import { calculateAnalyzerLayout, maxColumnInspectorWidth } from "./analyzer-layout";
import { ComparePanelContext } from "../../components/analyzer/compare-panel-context";
import { ComparisonInspectionProvider } from "../../hooks/comparison-inspection";
import {
  comparisonStatsScale,
  SPLIT_LABEL_BOTTOM_PX,
  SPLIT_STATS_TOP_PX,
  splitStatsColumnShown,
} from "../../services/renderers/components/stage/stage-frame";

/** The inspector provider sits outside the shell: it is locked while a clip is exporting, as the dock is. */
export function Analyzer() {
  const analyzer = useAnalysisApp();
  const clipState = useObservable(() => analyzer.clipRecorder.state$, analyzer.clipRecorder.state$.value);
  const clipBusy = ["preparing", "recording", "rendering", "saving"].includes(clipState.status);
  return (
    <InspectorProvider locked={clipBusy}>
      <AnalyzerShell />
    </InspectorProvider>
  );
}

/** Each successful load publishes a new ready object. Canceled Library preflight can reveal the same one again. */
function ErrorPanelOnLoad({ load, preference, apply }: {
  load: ReplayLoadState;
  preference?: ErrorPanelOpening;
  apply(open: boolean): void;
}) {
  const lastReady = useRef<ReplayLoadState | null>(null);
  const hasErrors = useErrorNavigation().errors.length > 0;
  useLayoutEffect(() => {
    if (load.phase !== "ready" || load === lastReady.current) return;
    lastReady.current = load;
    if (preference === "errors") apply(hasErrors);
    else if (preference === "always" || preference === "never") apply(preference === "always");
  }, [load, preference, hasErrors, apply]);
  return null;
}

function AnalyzerShell() {
  const analyzer = useAnalysisApp();
  const loadState = useReplayLoadState();
  const comparison = useObservable(() => analyzer.gameSimulator?.replayComparison$ ?? of(undefined), undefined);
  const pairLayout = useObservable(() => analyzer.gameSimulator?.comparisonLayout$ ?? of(undefined), undefined);
  const preview = useObservable(() => analyzer.clipExportSettingsStore?.preview$ ?? of(undefined), undefined);
  const split = comparison?.status === "READY" && (preview ? preview.splitComparison : pairLayout?.mode === "split");
  // B alone, laid out as single view lays out A (a clip preview owns the stage while it is open).
  const bOnly = comparison?.status === "READY" && (preview ? preview.secondaryComparison : pairLayout?.mode === "secondary");
  const autoplayB = comparison?.status === "READY" && comparison.sourceKind === "autoplay-reference";
  const { mode, locked, exportSession, closeMode } = useInspector();
  // Settings and Export take the incidents' place; a hidden or folded inspector is shown while either is open, and
  // none of that is written to the saved layout.
  const modeOpen = mode !== "incidents";
  // Comparison owns a temporary panel state. Never persist its automatic collapse.
  const comparing = comparison?.status === "READY";
  const [pairPanelOpen, setPairPanelOpen] = useState(false);
  const wasComparing = useRef(false);
  useLayoutEffect(() => {
    if (wasComparing.current === comparing || (comparing && locked)) return;
    wasComparing.current = comparing;
    setPairPanelOpen(false);
    if (comparing && modeOpen) closeMode();
  }, [comparing, locked, modeOpen, closeMode]);
  useShortcuts();
  // Mounted once: the dock's transport follows the export session, whichever way the inspector is shown.
  useClipExportTransport();
  useEffect(() => {
    void analyzer.initialize();
    if (environment.debugAnalyzer) void analyzer.loadReplay(environment.debugAnalyzer.replayPath);
  }, [analyzer]);

  const root = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  const { inspectorLayoutSettingsStore: layoutStore } = analyzer;
  const saved = sanitizeInspectorLayout(useObservable(() => layoutStore.settings$, layoutStore.settings));
  // While the separator is dragged the width lives here; it is saved on release. A smaller window only clamps what is
  // shown (below), it never rewrites the saved preference.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  // An explicit opening policy owns visibility for this replay only, across column/drawer transitions.
  const [replayOpen, setReplayOpen] = useState<boolean | undefined>(() =>
    saved.autoOpen === "never" || saved.autoOpen === "errors" ? false : undefined,
  );
  const inspectorWanted = modeOpen || (comparing ? pairPanelOpen : replayOpen ?? saved.visible);
  const layout = calculateAnalyzerLayout(size.width, size.height, dragWidth ?? saved.width, inspectorWanted);
  const statsScale = comparisonStatsScale(layout.stageWidth, layout.stageHeight);
  const splitColumns = splitStatsColumnShown(layout.stageWidth, layout.stageHeight);
  const swapFields = preview ? preview.swapComparison : pairLayout?.swapped;
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Returning to Remember takes the current panel as the starting point, even if the user toggled it by hand.
  useLayoutEffect(() => {
    if (replayOpen === undefined || (saved.autoOpen ?? "remember") !== "remember") return;
    if (layout.inspector === "drawer") setDrawerOpen(replayOpen);
    else layoutStore.changeSettings(draft => { draft.visible = replayOpen; });
    setReplayOpen(undefined);
  }, [saved.autoOpen, replayOpen, layout.inspector, layoutStore]);
  const bounds = inspectorWidthBounds(size.width);
  // Stepping or dragging past this would fold the column into the drawer, so the range ends here.
  const separatorMax = Math.max(bounds.min, Math.min(bounds.max, maxColumnInspectorWidth(size.width, size.height)));
  const saveWidth = useCallback(
    (width: number) => {
      const next = clampInspectorWidth(width, size.width);
      layoutStore.changeSettings((draft) => {
        draft.width = next;
      });
      setDragWidth(null);
    },
    [layoutStore, size.width],
  );
  const setPanelOpen = (open: boolean) => {
    if (comparing) setPairPanelOpen(open);
    else if (replayOpen !== undefined) setReplayOpen(open);
    else if (layout.inspector === "drawer") setDrawerOpen(open);
    else layoutStore.changeSettings((draft) => { draft.visible = open; });
  };
  // The dock's counter shows and toggles the Compare panel; Settings or Export over it count as closed.
  const comparePanel = useMemo(() => ({
    open: pairPanelOpen && !modeOpen,
    setOpen: (open: boolean) => {
      if (locked) return;
      if (modeOpen) closeMode();
      setPairPanelOpen(open);
    },
  }), [pairPanelOpen, modeOpen, locked, closeMode]);
  const columnShown = layout.inspector === "column" && inspectorWanted;
  const panelShown = layout.inspector === "drawer" && !comparing ? (replayOpen ?? drawerOpen) || modeOpen : inspectorWanted;
  /** The edge handle while Settings or Export are open closes them and hides the inspector; it does nothing while locked. */
  const togglePanel = () => {
    if (locked) return;
    if (modeOpen) closeMode();
    setPanelOpen(!panelShown);
  };

  return (
    <ComparePanelContext.Provider value={comparePanel}>
    <ErrorNavigationProvider>
    <ComparisonInspectionProvider pair={comparison?.status === "READY" ? comparison : undefined}>
      <ErrorPanelOnLoad load={loadState} preference={saved.autoOpen} apply={setReplayOpen} />
      <IncidentStepKeys disabled={comparing || locked || exportSession} />
      <Box
        ref={root}
        sx={{
          display: "grid",
          height: "100%",
          gridTemplateColumns: columnShown ? `minmax(0, 1fr) ${layout.inspectorWidth}px` : "minmax(0, 1fr)",
          gridTemplateRows: `minmax(0, 1fr) ${REWIND_LAYOUT.dockHeight}px`,
          backgroundColor: REWIND_COLORS.bg,
        }}
      >
        <Box
          sx={{
            position: "relative",
            minWidth: 0,
            minHeight: 0,
            overflow: "hidden",
            backgroundColor: REWIND_COLORS.stage,
          }}
        >
          <GameCanvas />
          {/* The stage reserves the overlay's strip; it is hidden only when the stage is too narrow for it (spec: 320 px beyond the 140 px reserve). */}
          {!split && !bOnly && layout.statsOverlay && loadState.phase === "ready" && <StatsOverlay />}
          {bOnly && layout.statsOverlay && loadState.phase === "ready" && <StatsOverlay secondary autoplay={autoplayB} />}
          {/* Both halves show their column or neither, by the same test the split stage frame uses. */}
          {split && splitColumns && loadState.phase === "ready" && [false, true].map(secondary => (
              <Box key={String(secondary)} sx={{
                position: "absolute", top: 0, left: secondary !== !!swapFields ? "50%" : 0, width: 150,
                height: layout.stageHeight / statsScale, transformOrigin: "top left",
                transform: `scale(${statsScale})`, zIndex: 2, pointerEvents: "none",
              }}>
                <StatsOverlay split secondary={secondary} autoplay={secondary && autoplayB} top={SPLIT_STATS_TOP_PX / statsScale}
                  shadeTop={SPLIT_LABEL_BOTTOM_PX / statsScale} />
              </Box>
            ))}
          {/* While a clip is exporting the stage only dims: the clock and the canvas are the recorder's. z-index 3: above the stats overlay (1, 2) and the canvas vignette (1, 2), below the drawer (5) and the toggle (6). */}
          {locked && (
            <Box
              aria-hidden
              data-testid="export-dim"
              sx={{ position: "absolute", inset: 0, zIndex: 3, pointerEvents: "none", backgroundColor: "rgba(11,11,13,.45)" }}
            />
          )}
          {layout.inspector === "drawer" ? (
            <InspectorDrawer open={panelShown} width={layout.inspectorWidth} onToggle={togglePanel} />
          ) : (
            <InspectorToggle open={panelShown} onToggle={togglePanel} />
          )}
        </Box>
        {/* Outside the condition, so that it also catches an error thrown while the column is being removed. */}
        <InspectorBoundary active={columnShown} frameSx={{ position: "relative", minWidth: 0, minHeight: 0 }}>
          {columnShown && (
            <Box sx={{ position: "relative", minWidth: 0, minHeight: 0 }}>
              <Inspector />
              <InspectorSeparator
                width={layout.inspectorWidth}
                min={bounds.min}
                max={separatorMax}
                onResize={setDragWidth}
                onCommit={saveWidth}
              />
            </Box>
          )}
        </InspectorBoundary>
        <Box sx={{ gridColumn: "1 / -1", minWidth: 0 }}>
          <Dock />
        </Box>
      </Box>
      {/* Renders nothing: it hands the selection to the playfield and the key overlay. */}
      <ErrorOutlineBridge />
    </ComparisonInspectionProvider>
    </ErrorNavigationProvider>
    </ComparePanelContext.Provider>
  );
}
