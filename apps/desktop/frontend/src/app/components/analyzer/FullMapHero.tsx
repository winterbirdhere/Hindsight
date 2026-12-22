import { Box } from "@mui/material";
import { Fragment } from "react";
import type { LibraryComboScore } from "../../../../../shared/library-query";
import type { FullMapAnalysisViewModel } from "../../services/analysis/full-map-analysis-view-model";
import type { FullMapPerformance } from "../../services/analysis/performance/PerformanceTimelineService";
import type { ReplaySimulationValidation } from "../../services/common/game/GameSimulator";
import { REWIND_COLORS } from "../../styles/tokens";
import { FullMapPerformanceSummary } from "./FullMapPerformanceSummary";
import { canCompareSavedScore } from "./FullMapJudgements";
import { ReplayModIcons } from "./ReplayModIcons";
import { finite, formatDifficulty, formatDuration } from "./full-map-format";
import { accuracyText } from "../../utils/client-accuracy";
import { fullMapFigure, fullMapFigureLabel, fullMapFigureUnit, fullMapStat, inSmallWindow } from "./full-map-styles";

const textShadow = "0 1px 8px rgba(0,0,0,0.7)";
const truncate = { minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } as const;

function MapFacts({ footer }: Pick<FullMapAnalysisViewModel, "footer">) {
  const facts = [
    ["CS", formatDifficulty(footer.cs)],
    ["AR", formatDifficulty(footer.ar)],
    ["OD", formatDifficulty(footer.od)],
    ["HP", formatDifficulty(footer.hp)],
    ["BPM", finite(footer.bpm) ? Math.round(footer.bpm) : "—"],
    ["Length", formatDuration(footer.durationMs)],
    ["Circles", footer.hitCircleCount ?? "—"],
    ["Sliders", footer.sliderCount ?? "—"],
    ["Spinners", footer.spinnerCount ?? "—"],
  ] as const;
  return (
    <Box
      component="dl"
      aria-label="Map facts"
      sx={{
        m: "14px 0 0",
        display: "flex",
        flexWrap: "wrap",
        gap: "6px 18px",
        fontSize: 13,
        textShadow,
        "& dt": { color: REWIND_COLORS.textTertiary },
        "& dd": { m: 0, color: REWIND_COLORS.textPrimary, fontWeight: 500, fontVariantNumeric: "tabular-nums" },
      }}
    >
      {facts.map(([label, value]) => (
        <Fragment key={label}>
          {(label === "BPM" || label === "Circles") && (
            <Box
              component="span"
              aria-hidden="true"
              sx={{
                width: "1px",
                alignSelf: "stretch",
                m: "1px 2px",
                backgroundColor: REWIND_COLORS.hairline,
              }}
            />
          )}
          <Box sx={{ display: "flex", gap: "6px", alignItems: "baseline" }}>
            <dt title={label === "Length" ? "Drain time at replay speed, excluding breaks" : undefined}>{label}</dt>
            <dd>{value}</dd>
          </Box>
        </Fragment>
      ))}
    </Box>
  );
}

export function FullMapHero({
  viewModel,
  replayValidation,
  comboEvidence,
  performance,
}: {
  viewModel: FullMapAnalysisViewModel;
  replayValidation?: ReplaySimulationValidation;
  comboEvidence?: LibraryComboScore;
  performance?: FullMapPerformance;
}) {
  const { summary, context, footer } = viewModel;
  // The saved max combo is set beside Hindsight's when the saved score is shown beside it and the two combos differ.
  const savedMaxCombo = replayValidation?.expectedMaxCombo;
  const comparing =
    canCompareSavedScore(viewModel, replayValidation) &&
    typeof savedMaxCombo === "number" &&
    Number.isFinite(savedMaxCombo) &&
    savedMaxCombo !== summary.maxComboObtained;
  const accuracy = finite(summary.accuracy) ? accuracyText(summary.accuracy, summary.ruleset) : undefined;
  const failed = viewModel.completionStatus === "failed";
  const grade = viewModel.grade ?? "—";
  // Failed grades need a readable foreground on the neutral dark surface.
  const gradeColor = grade === "F" ? "#c5cad3" : viewModel.rankColor ?? REWIND_COLORS.textTertiary;
  const maxCombo = finite(summary.maxComboObtained) ? summary.maxComboObtained : "—";
  const mapMaxCombo = finite(summary.mapMaxCombo) ? summary.mapMaxCombo : undefined;
  const sameScore =
    !failed &&
    !viewModel.completionConflict &&
    !comparing &&
    summary.ruleset === viewModel.sourceRuleset &&
    replayValidation?.maxComboMatch !== false &&
    replayValidation?.missCountMatch !== false &&
    comboEvidence?.combo === maxCombo &&
    comboEvidence.misses === 0 &&
    summary.judgements.countMiss === 0 &&
    (!finite(savedMaxCombo) || savedMaxCombo === maxCombo) &&
    (replayValidation?.expectedCounts?.[3] == null || replayValidation.expectedCounts[3] === 0) &&
    (comboEvidence.mapMaxCombo === null || mapMaxCombo === undefined || comboEvidence.mapMaxCombo === mapMaxCombo) &&
    viewModel.sliderMetric.value === 0;
  const tier =
    sameScore &&
    comboEvidence &&
    (comboEvidence.comboTier !== "pfc" ||
      (comboEvidence.mapMaxCombo !== null && comboEvidence.mapMaxCombo > 0 && comboEvidence.mapMaxCombo === maxCombo))
      ? comboEvidence.comboTier
      : "none";
  const comboName = `Max combo ${maxCombo}${mapMaxCombo === undefined ? "" : ` / ${mapMaxCombo}`}${
    tier === "pfc" ? ". Perfect full combo" : tier === "fc" ? ". Full combo" : ""
  }`;
  // The artist and its dash are set quieter than the title, so the name is kept in two parts.
  const titleLabel = [context?.title, context?.difficulty ? `[${context.difficulty}]` : undefined]
    .filter(Boolean)
    .join(" ");
  const artistLabel = context?.artist ? `${context.artist}${context.title ? " - " : " "}` : "";
  const mapLabel = `${artistLabel}${titleLabel}`.trim();
  const comparedComboName = comparing
    ? `Max combo: saved ${savedMaxCombo ?? "unavailable"}, Hindsight ${summary.maxComboObtained ?? "unavailable"}`
    : undefined;
  return (
    <Box
      component="section"
      aria-label="Result"
      sx={{
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) auto",
        alignItems: "end",
        columnGap: "30px",
        pt: "22px",
        ...inSmallWindow({ gridTemplateColumns: "auto minmax(0, 1fr)", rowGap: "22px" }),
      }}
    >
      <Box
        role="img"
        aria-label={`Rank ${grade}${failed ? ", failed replay" : ""}`}
        sx={{
          fontSize: 148,
          lineHeight: 0.74,
          fontWeight: 600,
          letterSpacing: "-0.05em",
          color: gradeColor,
          textShadow: "0 4px 22px rgba(0,0,0,0.45)",
          pb: "2px",
        }}
      >
        {grade}
      </Box>
      <Box sx={{ minWidth: 0 }}>
        {(context?.artist || context?.title) && (
          <Box
            component="h2"
            title={mapLabel}
            sx={{
              ...truncate,
              m: 0,
              fontSize: 30,
              fontWeight: 600,
              lineHeight: 1.12,
              letterSpacing: "-0.02em",
              textShadow: "0 2px 12px rgba(0,0,0,0.5)",
            }}
          >
            {artistLabel && (
              <Box component="span" sx={{ color: REWIND_COLORS.textSecondary, fontWeight: 400 }}>
                {artistLabel}
              </Box>
            )}
            {context.title}
          </Box>
        )}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: "10px",
            mt: "9px",
            minWidth: 0,
            whiteSpace: "nowrap",
            fontSize: 15.5,
            fontWeight: 500,
            lineHeight: 1.2,
            color: REWIND_COLORS.textBright,
            textShadow,
            overflowX: "auto",
            ...inSmallWindow({ flexWrap: "wrap" }),
          }}
        >
          {context?.difficulty && (
            <Box component="span" title={context.difficulty} sx={{ ...truncate, maxWidth: "100%", flexShrink: 0 }}>
              [{context.difficulty}]
            </Box>
          )}
          <FullMapPerformanceSummary metric="sr" layout="inline" performance={performance} />
          {context?.player && (
            <>
              <Box
                component="span"
                aria-hidden="true"
                sx={{
                  width: 3,
                  height: 3,
                  borderRadius: "50%",
                  flexShrink: 0,
                  backgroundColor: REWIND_COLORS.textQuaternary,
                }}
              />
              <Box
                component="span"
                sx={{
                  flexShrink: 0,
                  fontWeight: 400,
                  color: REWIND_COLORS.textTertiary,
                  ...inSmallWindow({ maxWidth: "100%", whiteSpace: "normal", overflowWrap: "anywhere" }),
                }}
              >
                played by{" "}
                <Box component="b" sx={{ fontWeight: 500, color: REWIND_COLORS.textPrimary }}>
                  {context.player}
                </Box>
              </Box>
            </>
          )}
          <ReplayModIcons mods={viewModel.mods} height={20} />
          {failed && <span>Failed</span>}
          {viewModel.completionConflict && <span>Saved rank and health disagree</span>}
        </Box>
        <MapFacts footer={footer} />
      </Box>
      <Box
        sx={{
          display: "flex",
          gap: "46px",
          pb: "2px",
          textShadow,
          ...inSmallWindow({ gridColumn: "1 / -1", flexWrap: "wrap" }),
        }}
      >
        <Box sx={fullMapStat}>
          <Box aria-label={`Accuracy ${accuracy === undefined ? "—" : `${accuracy}%`}`} sx={fullMapFigure}>
            {accuracy ?? "—"}
            {accuracy !== undefined && (
              <Box component="span" sx={fullMapFigureUnit}>
                %
              </Box>
            )}
          </Box>
          <Box component="span" sx={fullMapFigureLabel}>
            Accuracy
          </Box>
        </Box>
        <FullMapPerformanceSummary metric="pp" performance={performance} failed={failed} />
        <Box component={comparing ? "section" : "div"} aria-label={comparedComboName} sx={fullMapStat}>
          <Box
            role={comparing ? undefined : "img"}
            aria-label={comparing ? undefined : comboName}
            title={comparing ? undefined : comboName}
            sx={{ ...fullMapFigure, "& [data-tier=pfc]": { textShadow: "none" } }}
          >
            <span className="lib-combo-number" data-tier={tier}>
              {maxCombo}
            </span>
            {mapMaxCombo !== undefined && (
              <Box component="span" sx={{ ...fullMapFigureUnit, color: REWIND_COLORS.textTertiary }}>
                / {mapMaxCombo}
              </Box>
            )}
          </Box>
          <Box
            component="span"
            title={mapMaxCombo === undefined ? undefined : `Map maximum: ${mapMaxCombo}`}
            sx={fullMapFigureLabel}
          >
            {comparing ? `Max combo · saved ${savedMaxCombo}` : "Max combo"}
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
