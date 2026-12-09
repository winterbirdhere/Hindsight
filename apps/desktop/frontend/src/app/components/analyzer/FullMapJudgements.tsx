import { Box, Tooltip } from "@mui/material";
import { type ReactNode, useRef } from "react";
import type { FullMapAnalysisViewModel } from "../../services/analysis/full-map-analysis-view-model";
import type { FullMapPerformance } from "../../services/analysis/performance/PerformanceTimelineService";
import { replayResultDifferences } from "../../services/analysis/replay-result-differences";
import type { ReplaySimulationValidation } from "../../services/common/game/GameSimulator";
import { REWIND_COLORS, REWIND_FOCUS_RING, REWIND_FONTS } from "../../styles/tokens";
import { ReplayResultNotice } from "./ReplayResultNotice";
import { FullMapHoverCard, fullMapHoverCardSlotProps } from "./FullMapHoverCard";
import { finite, formatEffectiveMiss, formatPercent } from "./full-map-format";
import { fullMapLabel, fullMapPanel, fullMapPanelHead, fullMapSectionLabel } from "./full-map-styles";

/** Name, count, share; with the saved score beside Rewind's, a column for each count. */
const COLUMNS = "minmax(0, 1fr) auto 72px";
const COMPARISON_COLUMNS = "minmax(0, 1fr) 56px 56px 76px";

const countStyle = {
  fontFamily: REWIND_FONTS.ui,
  fontSize: 27,
  fontWeight: 500,
  lineHeight: 1.15,
  letterSpacing: "-0.01em",
  color: REWIND_COLORS.textPrimary,
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
} as const;
const comparisonCountStyle = { ...countStyle, fontSize: 21 } as const;
const shareStyle = {
  fontSize: 14,
  lineHeight: 1.3,
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
  color: REWIND_COLORS.textTertiary,
} as const;
const columnNameStyle = { ...fullMapLabel, textAlign: "right" } as const;

/** One line of the list. To add a row, add one of these where it belongs in `rows`. */
interface JudgementRow {
  label: string;
  color: string;
  /** Written as given: a whole number, or already formatted text (a dash when it is not known). */
  count: number | string;
  /**
   * Given (even as `null`, when unknown) for the four judgements: they have a share and, in a comparison, the saved
   * count beside Rewind's. Left out for a row that is only a count.
   */
  share?: number | null;
  saved?: number;
  savedTitle?: string;
  /** Makes the row focusable and shows this card on hover and on focus. */
  tooltip?: ReactNode;
}

/**
 * Whether the saved score can be set beside Rewind's: only in the replay's own ruleset (another ruleset is a
 * reconstruction, not a disagreement), and only when the two differ.
 */
export function canCompareSavedScore(
  viewModel: FullMapAnalysisViewModel,
  replayValidation: ReplaySimulationValidation | undefined,
): boolean {
  return (
    viewModel.summary.ruleset === viewModel.sourceRuleset &&
    replayResultDifferences(replayValidation).differences.length > 0
  );
}

/** Every judgement by result: the four shares as one bar, then a row each, the slider metrics last. */
export function FullMapJudgements({
  viewModel,
  replayValidation,
  performance,
}: {
  viewModel: FullMapAnalysisViewModel;
  replayValidation?: ReplaySimulationValidation;
  /** Where the official pp algorithm's effective miss count comes from. */
  performance?: FullMapPerformance;
}) {
  const { summary, resultPercentages } = viewModel;
  // The count of each row that has a card: the card points at it, not at the middle of the row.
  const countCells = useRef<Record<string, HTMLElement | null>>({});
  const { postFailureMissCount } = replayResultDifferences(replayValidation);
  // The saved score is set beside Hindsight's whenever the two differ; there is nothing to switch on.
  const comparing = canCompareSavedScore(viewModel, replayValidation);
  const stable = summary.ruleset === "stable";
  // Only the count of a finished PP calculation; while it loads, or if it failed, there is no number to show. The
  // Miss row explains it on hover, and only when there is a miss and a number to explain.
  const effectiveMiss = performance?.status === "ready" ? performance.effectiveMissCount : undefined;
  const showEffectiveMiss = summary.judgements.countMiss > 0 && finite(effectiveMiss) && effectiveMiss >= 0;
  const rows: JudgementRow[] = [
    {
      label: "300",
      color: REWIND_COLORS.judgement300,
      count: summary.judgements.count300,
      share: resultPercentages.count300,
      saved: replayValidation?.expectedCounts?.[0],
    },
    {
      label: "100",
      color: REWIND_COLORS.judgement100,
      count: summary.judgements.count100,
      share: resultPercentages.count100,
      saved: replayValidation?.expectedCounts?.[1],
    },
    {
      label: "50",
      color: REWIND_COLORS.judgement50,
      count: summary.judgements.count50,
      share: resultPercentages.count50,
      saved: replayValidation?.expectedCounts?.[2],
    },
    {
      label: "Miss",
      color: REWIND_COLORS.judgementMiss,
      count: summary.judgements.countMiss,
      share: resultPercentages.countMiss,
      saved: replayValidation?.expectedCounts?.[3],
      savedTitle:
        postFailureMissCount === undefined ? undefined : `Saved includes ${postFailureMissCount} misses after failure.`,
      tooltip: showEffectiveMiss ? (
        <FullMapHoverCard rows={[{ label: "Effective miss", value: formatEffectiveMiss(effectiveMiss) }]} />
      ) : undefined,
    },
    {
      label: stable ? "Break" : "Tick",
      color: REWIND_COLORS.sliderBreak,
      count: viewModel.sliderMetric.value,
    },
    {
      label: "End",
      color: REWIND_COLORS.sliderEnd,
      count: viewModel.sliderEndMissCount,
    },
  ];
  const shares = rows.filter((row) => row.share !== undefined);
  const columns = comparing ? COMPARISON_COLUMNS : COLUMNS;

  return (
    <Box component="section" aria-label="Judgements" sx={{ ...fullMapPanel, display: "block" }}>
      <Box sx={{ ...fullMapPanelHead, flexWrap: "wrap", rowGap: "4px", mb: "12px" }}>
        <Box component="h2" sx={{ ...fullMapSectionLabel, m: 0 }}>
          Judgements
        </Box>
        {comparing && replayValidation && (
          <Box sx={{ minWidth: 0, ml: "auto" }}>
            <ReplayResultNotice
              validation={replayValidation}
              ruleset={summary.ruleset}
              sourceRuleset={viewModel.sourceRuleset}
            />
          </Box>
        )}
      </Box>
      <Box>
        {shares.every(({ share }) => finite(share)) && (
          <Box
            data-testid="judgement-share"
            aria-hidden="true"
            sx={{ display: "flex", height: 6, gap: "2px", m: "4px 0 14px" }}
          >
            {shares.map(({ label, share, color }) =>
              finite(share) && share > 0 ? (
                <Box
                  key={label}
                  style={{ flex: share * 100, backgroundColor: color }}
                  sx={{ minWidth: 3, borderRadius: "2px" }}
                />
              ) : null,
            )}
          </Box>
        )}
        {/* Without a comparison the columns are self-evident; with one, they need their names. */}
        {comparing && (
          <Box
            aria-hidden="true"
            sx={{ display: "grid", gridTemplateColumns: columns, alignItems: "baseline", mb: "2px" }}
          >
            <span />
            <Box sx={columnNameStyle}>Saved</Box>
            <Box sx={columnNameStyle}>Hindsight</Box>
            <Box title="Share of Hindsight judgements" sx={columnNameStyle}>
              Share
            </Box>
          </Box>
        )}
        {rows.map((row) => {
          const judgement = row.share !== undefined;
          const empty = row.count === 0 && (!comparing || !judgement || row.saved === 0);
          const region = (
            <Box
              component="section"
              key={row.label}
              aria-label={
                comparing && judgement
                  ? `${row.label}: saved ${row.saved ?? "unavailable"}, Hindsight ${row.count}`
                  : `${row.label}: ${row.count}`
              }
              data-zero={empty || undefined}
              {...(row.tooltip ? { tabIndex: 0 } : {})}
              sx={{
                display: "grid",
                gridTemplateColumns: columns,
                alignItems: "baseline",
                "&[data-zero]": { opacity: 0.55 },
                "& > span": { py: "10px", borderBottom: "1px solid " + REWIND_COLORS.hairlineSoft },
                "&:focus-visible": { ...REWIND_FOCUS_RING, outlineOffset: -2 },
              }}
            >
              <Box
                component="span"
                data-testid="result-row-label"
                sx={{
                  minWidth: 0,
                  gridColumn: comparing && !judgement ? "span 2" : undefined,
                  color: row.color,
                  fontSize: judgement ? 19 : 17,
                  fontWeight: 600,
                  lineHeight: 1.3,
                }}
              >
                {row.label}
              </Box>
              {comparing && judgement && (
                <Box
                  component="span"
                  title={row.savedTitle}
                  // A saved count that is Hindsight's is quiet; the ones that differ stand out.
                  {...(row.saved !== undefined && row.saved !== row.count ? { "data-differs": "true" } : {})}
                  sx={
                    row.saved !== undefined && row.saved !== row.count
                      ? { ...comparisonCountStyle, color: REWIND_COLORS.white, fontWeight: 600 }
                      : { ...comparisonCountStyle, color: REWIND_COLORS.textTertiary, fontWeight: 400 }
                  }
                >
                  {row.saved ?? "—"}
                </Box>
              )}
              <Box
                component="span"
                data-testid="result-row-count"
                ref={
                  row.tooltip ? (cell: HTMLElement | null) => void (countCells.current[row.label] = cell) : undefined
                }
                sx={comparing ? comparisonCountStyle : countStyle}
              >
                {row.count}
              </Box>
              {judgement ? (
                <Box component="span" data-testid="result-row-percentage" sx={shareStyle}>
                  {formatPercent(row.share ?? null)}
                </Box>
              ) : (
                <Box component="span" aria-hidden="true" sx={shareStyle}>
                  &nbsp;
                </Box>
              )}
            </Box>
          );
          return row.tooltip ? (
            <Tooltip
              key={row.label}
              arrow
              describeChild
              // The whole row is the target; the card sits under the count (Rewind's, beside the saved one).
              placement="bottom"
              slotProps={{
                ...fullMapHoverCardSlotProps,
                popper: { anchorEl: () => countCells.current[row.label] as HTMLElement },
              }}
              title={row.tooltip}
            >
              {region}
            </Tooltip>
          ) : (
            region
          );
        })}
      </Box>
    </Box>
  );
}
