import { Close } from "@mui/icons-material";
import { Box, ButtonBase, Dialog } from "@mui/material";
import type { ReplayAnalysisRuleset } from "@osujs/core";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { FullMapAnalysisViewModel } from "../../services/analysis/full-map-analysis-view-model";
import type { ReplaySimulationValidation } from "../../services/common/game/GameSimulator";
import type { LibraryComboScore } from "../../../../../shared/library-query";
import { comboNumberSx } from "../../styles/combo-tier";
import { RewindLogo } from "../logo/RewindLogo";
import { useFullMapScale } from "./full-map-scale";
import { FullMapHero } from "./FullMapHero";
import { FullMapAimPanel } from "./FullMapAimPanel";
import { FullMapBackdrop } from "./FullMapBackdrop";
import { FullMapErrorCauses } from "./FullMapErrorCauses";
import type { FullMapPerformance } from "../../services/analysis/performance/PerformanceTimelineService";
import {
  AverageUrOverTimeChart,
  TimingOverTimeChart,
  type FullMapChartCompanion,
} from "./FullMapAnalysisCharts";
import { FullMapJudgements } from "./FullMapJudgements";
import { FullMapTimingDistribution } from "./FullMapTimingDistribution";
import type { FullMapErrorCauses as ErrorCauses } from "./full-map-error-causes";
import {
  finite,
  formatSignedOffset,
  lastIndexAtOrBefore,
  nearestIndexByTime,
} from "./full-map-format";
import {
  FullMapSegmented,
  fullMapPanelHead,
  fullMapSectionLabel,
  inSmallWindow,
} from "./full-map-styles";
import { REWIND_COLORS, REWIND_FOCUS_RING, REWIND_FONTS } from "../../styles/tokens";
import { thinScrollbar } from "../../styles/scrollbar";
import { preventPointerFocus } from "../../utils/focus";

export interface FullMapAnalysisDialogProps {
  open: boolean;
  backgroundUrl?: string;
  backgroundDim?: number;
  viewModel: FullMapAnalysisViewModel;
  replayValidation?: ReplaySimulationValidation;
  comboEvidence?: LibraryComboScore;
  performance?: FullMapPerformance;
  /** How many errors had an Aim, Tapping or Notelock cause; without it the panel says the analysis is unavailable. */
  errorCauses?: ErrorCauses;
  canSwitchRuleset: boolean;
  onSwitchRuleset: (target: ReplayAnalysisRuleset) => void;
  /** Open the replay at a time of the map. */
  onOpenReplayAt?: (timeMs: number) => void;
  onClose: () => void;
}

const RULESET_OPTIONS = [
  { value: "stable", label: "Stable" },
  { value: "lazer", label: "Lazer" },
] as const;

/** The time series shows the unstable rate of the last 50 hits or each hit's error. */
const GRAPH_OPTIONS = [
  { value: "unstableRate", label: "Unstable rate · 50 hits" },
  { value: "hitError", label: "Hit error" },
] as const;
type Graph = typeof GRAPH_OPTIONS[number]["value"];

const NO_ERROR_CAUSES: ErrorCauses = { status: "unavailable", reason: "unavailable" };

const PANEL_RULE = "1px solid rgba(255,255,255,0.09)";

/** Mount inside the dialog portal so each open observes the current scroll viewport. */
function FullMapPage({ backgroundUrl, backgroundDim, children }: {
  backgroundUrl?: string;
  backgroundDim?: number;
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const scale = useFullMapScale(viewport);
  return (
    <>
      <FullMapBackdrop url={backgroundUrl} scale={scale} dim={backgroundDim} />
      <Box ref={viewport} sx={{ position: "absolute", inset: 0, zIndex: 1, overflowY: "auto", ...thinScrollbar }}>
        <Box
          style={{ zoom: scale } as CSSProperties}
          sx={{
            position: "relative",
            height: "100%",
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            gridTemplateRows: "min-content minmax(min-content, 1.82fr) minmax(240px, 1fr)",
            ...inSmallWindow({ height: "auto", minHeight: "100%", gridTemplateRows: "auto auto 320px" }),
          }}
        >
          {children}
        </Box>
      </Box>
    </>
  );
}

export function FullMapAnalysisDialog({
  open,
  backgroundUrl,
  backgroundDim,
  viewModel,
  replayValidation,
  comboEvidence,
  performance,
  errorCauses = NO_ERROR_CAUSES,
  canSwitchRuleset,
  onSwitchRuleset,
  onOpenReplayAt,
  onClose,
}: FullMapAnalysisDialogProps) {
  const [graph, setGraph] = useState<Graph>("unstableRate");
  const { summary, footer, hitWindows } = viewModel;
  // Named only when the page shows the ruleset the replay was not played in.
  const reconstructionLabel =
    summary.ruleset === viewModel.sourceRuleset
      ? undefined
      : `${summary.ruleset === "stable" ? "Stable" : "Lazer"} reconstruction`;
  // The page opens on the unstable rate, and each ruleset starts there again.
  useEffect(() => {
    if (open) setGraph("unstableRate");
  }, [open, summary.ruleset]);
  // The same array while the windows are the same: a new one each render would redo the hit-error chart's work.
  const { available: windowsAvailable, greatMs, okMs, mehMs } = hitWindows;
  // What each graph's hover card adds: the other graph's measure at that time. The series are sorted by time, so each
  // is a binary search, and the functions change only with their data.
  const timingSamples = summary.timing.samples;
  const urPoints = summary.timing.urOverTime;
  const hitErrorAt = useCallback(
    (timeMs: number): FullMapChartCompanion | undefined => {
      const sample = timingSamples[nearestIndexByTime(timingSamples, timeMs)];
      return sample && finite(sample.offsetMs)
        ? { label: "Hit error", value: formatSignedOffset(sample.offsetMs), unit: "ms" }
        : undefined;
    },
    [timingSamples],
  );
  const unstableRateAt = useCallback(
    (timeMs: number): FullMapChartCompanion | undefined => {
      const point = urPoints[lastIndexAtOrBefore(urPoints, timeMs)];
      return point && finite(point.unstableRate)
        ? { label: "Unstable rate", value: point.unstableRate.toFixed(1), unit: "UR" }
        : undefined;
    },
    [urPoints],
  );
  const hitWindowLines = useMemo(
    () =>
      windowsAvailable && finite(greatMs) && finite(okMs) && finite(mehMs)
        ? [
            { radiusMs: greatMs, label: "300", color: REWIND_COLORS.hitWindow300 },
            { radiusMs: okMs, label: "100", color: REWIND_COLORS.hitWindow100 },
            { radiusMs: mehMs, label: "50", color: REWIND_COLORS.hitWindow50 },
          ]
        : [],
    [windowsAvailable, greatMs, okMs, mehMs],
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullScreen
      aria-labelledby="full-map-analysis-title"
      PaperProps={{
        sx: {
          ...comboNumberSx,
          position: "relative",
          overflow: "hidden",
          backgroundColor: "#0c0d10",
          backgroundImage: "none",
          color: REWIND_COLORS.textPrimary,
          fontFamily: REWIND_FONTS.ui,
          fontSize: 13,
          lineHeight: 1.4,
          "& button:focus-visible, & svg[tabindex]:focus-visible": REWIND_FOCUS_RING,
          "& ::selection": { backgroundColor: REWIND_COLORS.controlActive, color: REWIND_COLORS.white },
        },
      }}
    >
      <FullMapPage backgroundUrl={backgroundUrl} backgroundDim={backgroundDim}>
        <Box
          component="header"
          sx={{
            position: "relative",
            isolation: "isolate",
            p: "0 32px 30px",
            minWidth: 0,
            "&::before": {
              content: '""',
              position: "absolute",
              inset: 0,
              zIndex: -1,
              pointerEvents: "none",
              background: "linear-gradient(90deg, rgba(12,13,16,0.86) 0%, rgba(12,13,16,0.42) 44%, rgba(12,13,16,0.5) 58%, rgba(12,13,16,0.84) 72%, rgba(12,13,16,0.9) 100%)",
              WebkitMaskImage: "linear-gradient(to bottom, #000 55%, transparent)",
              maskImage: "linear-gradient(to bottom, #000 55%, transparent)",
            },
          }}
        >
          <Box sx={{ display: "flex", height: 56, alignItems: "center", gap: "16px" }}>
            <Box aria-hidden="true" sx={{ flex: "none", "& svg": { filter: "drop-shadow(0 3px 8px rgba(0,0,0,0.5)) !important" } }}>
              <RewindLogo variant="static" size={26} />
            </Box>
            <Box
              id="full-map-analysis-title"
              component="h1"
              sx={{ m: 0, fontSize: 17, fontWeight: 600, lineHeight: 1, letterSpacing: "-0.005em", whiteSpace: "nowrap" }}
            >
              Full-map analysis
            </Box>
            <Box sx={{ flex: 1 }} />
            {reconstructionLabel ? (
              <Box component="span" sx={{ color: REWIND_COLORS.textTertiary, fontSize: 12, whiteSpace: "nowrap" }}>
                {reconstructionLabel}
              </Box>
            ) : null}
            <FullMapSegmented
              label="Analysis ruleset"
              value={summary.ruleset}
              options={RULESET_OPTIONS.map((option) => ({
                ...option,
                disabled: !canSwitchRuleset && option.value !== summary.ruleset,
              }))}
              onChange={onSwitchRuleset}
            />
            <ButtonBase
              aria-label="Close full-map analysis"
              onClick={onClose}
              onMouseDown={preventPointerFocus}
              sx={{
                flexShrink: 0,
                width: 28,
                height: 28,
                borderRadius: "6px",
                color: REWIND_COLORS.textBright,
                "&:hover": { color: REWIND_COLORS.white, backgroundColor: "rgba(255,255,255,0.08)" },
              }}
            >
              <Close sx={{ fontSize: 16 }} />
            </ButtonBase>
          </Box>

          <FullMapHero
            viewModel={viewModel}
            replayValidation={replayValidation}
            comboEvidence={comboEvidence}
            performance={performance}
          />
        </Box>
        <Box
          component="main"
          sx={{
            display: "grid",
            minWidth: 0,
            minHeight: 0,
            gridTemplateColumns: "400px minmax(340px, 0.7fr) minmax(0, 1fr)",
            borderTop: PANEL_RULE,
            "& > *": { p: "20px 32px 18px" },
            "& > * + *": { borderLeft: PANEL_RULE },
            ...inSmallWindow({
              gridTemplateColumns: "minmax(0, 1fr)",
              "& > * + *": { borderLeft: 0, borderTop: PANEL_RULE },
            }),
          }}
        >
          <FullMapJudgements
            viewModel={viewModel}
            replayValidation={replayValidation}
            performance={performance}
          />
          <FullMapErrorCauses
            causes={errorCauses}
            sourceRulesetLabel={viewModel.sourceRuleset === "stable" ? "Stable" : "Lazer"}
          />
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "auto minmax(0, 1fr)",
              columnGap: "36px",
              // This cell stretches to the row set by the two tables. Containing the whole band
              // would discard their intrinsic height and let them overlap the graph.
              containerType: "size",
              minWidth: 0,
              backgroundColor: "transparent",
              boxShadow: "none",
              borderRadius: "0px",
              ...inSmallWindow({ gridTemplateColumns: "minmax(0, 1fr)", rowGap: "24px", containerType: "normal" }),
            }}
          >
            <FullMapAimPanel aim={viewModel.aim} />
            <FullMapTimingDistribution
              timing={summary.timing}
              hitWindows={hitWindows}
              rulesetLabel={summary.ruleset === "stable" ? "Stable" : "Lazer"}
              od={footer.od}
            />
          </Box>
        </Box>
        <Box
          component="section"
          aria-label="Over time"
          sx={{
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
            p: "16px 32px 12px",
            borderTop: PANEL_RULE,
            backgroundColor: "rgba(8,9,11,0.22)",
          }}
        >
          <Box sx={{ ...fullMapPanelHead, justifyContent: "initial", mb: "4px", minWidth: 0 }}>
            <Box component="h2" sx={{ ...fullMapSectionLabel, m: 0, whiteSpace: "nowrap" }}>
              Over time
            </Box>
            <FullMapSegmented label="Graph" value={graph} options={GRAPH_OPTIONS} onChange={setGraph} />
            <Box sx={{ flex: 1 }} />
            {onOpenReplayAt ? (
              <Box
                component="span"
                sx={{
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  color: REWIND_COLORS.textTertiary,
                  fontSize: 12.5,
                }}
              >
                Click the graph to open the replay there
              </Box>
            ) : null}
          </Box>
          <Box
            sx={{
              position: "relative",
              minWidth: 0,
              minHeight: 0,
              flex: 1,
              // The graph is as large as its box, whatever height the box is given.
              "& > svg": { position: "absolute", inset: 0, width: "100%", height: "100%" },
            }}
          >
            {graph === "unstableRate" ? (
              <AverageUrOverTimeChart
                points={summary.timing.urOverTime}
                startTime={summary.startTime}
                duration={viewModel.chartEndTimeMs}
                rate={summary.baseRate}
                overallUr={summary.timing.unstableRate}
                mode="current"
                peak={summary.timing.peakUr}
                marks={viewModel.marks}
                onActivate={onOpenReplayAt}
                companion={hitErrorAt}
                style={{ height: "100%" }}
              />
            ) : (
              <TimingOverTimeChart
                samples={summary.timing.samples}
                startTime={summary.startTime}
                duration={viewModel.chartEndTimeMs}
                rate={summary.baseRate}
                hitWindows={hitWindowLines}
                marks={viewModel.marks}
                onActivate={onOpenReplayAt}
                companion={unstableRateAt}
                style={{ height: "100%" }}
              />
            )}
          </Box>
        </Box>
      </FullMapPage>
    </Dialog>
  );
}
