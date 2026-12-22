import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { useMemo } from "react";
import { ComparisonDetails } from "./ComparisonDetails";
import type { ReplayAnalysisRuleset } from "@osujs/core";
import type { ReplayComparisonState } from "../../services/common/game/GameSimulator";
import type { OsuReplay } from "../../model/OsuReplay";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { meanAbsoluteTapOffsets, modsLabel as modsOf } from "../../services/analysis/comparison-results";
import type {
  ComparisonParticipantKind,
  ReplayComparisonParticipantSummary,
} from "../../services/analysis/replay-comparison";
import { accuracyText } from "../../utils/client-accuracy";
import { AnalysisStatsColors } from "../../utils/constants";

type ReadyReplayComparison = Extract<ReplayComparisonState, { status: "READY" }>;

const PRIMARY_TRACE_COLOR = "#e4e9ef";
const comparisonTraceColor = (kind: ComparisonParticipantKind) =>
  kind === "autoplay-reference" ? "#ffd166" : "#59d9ff";

export interface ReplayComparisonDialogProps {
  open: boolean;
  state: ReadyReplayComparison;
  onClose: () => void;
  onClear: () => void;
}

interface ReplayComparisonValuesProps {
  primaryLabel: string;
  secondaryLabel: string;
  secondaryKind: ComparisonParticipantKind;
  primary: ReplayComparisonParticipantSummary;
  secondary: ReplayComparisonParticipantSummary;
  ruleset: ReplayAnalysisRuleset;
  contextRows?: readonly ComparisonRow[];
}

interface ComparisonRow {
  key: string;
  label: string;
  primary: string;
  secondary: string;
}

function recordedAt(replay?: OsuReplay): string {
  const time = replay?.timestamp;
  if (time === undefined || !Number.isFinite(time) || time <= 0 || time > 8.64e15) return "—";
  return new Date(time).toISOString().replace("T", " ").slice(0, 19);
}

function rateLabel(rate: number | null): string {
  return rate !== null && Number.isFinite(rate) && rate > 0 ? `${rate}×` : "—";
}

function accuracyLabel(summary: ReplayComparisonParticipantSummary, ruleset: ReplayAnalysisRuleset): string {
  const value = summary.accuracy;
  return summary.counts.total > 0 && value !== null && Number.isFinite(value) && value >= 0 && value <= 1
    ? `${accuracyText(value, ruleset)}%` : "—";
}

function summaryFor(state: ReadyReplayComparison, installed?: OsuReplay | null) {
  const { primary, secondary, result } = state;
  const { primarySummary: a, secondarySummary: b, compatibility, joinedJudgements } = result;
  // Read dates and byte identity only from the replays that supplied these exact frame arrays.
  const left = installed && installed.frames === primary.cursorFrames ? installed : undefined;
  const candidate = state.playback?.replay;
  const right = candidate && candidate.frames === secondary.cursorFrames ? candidate : undefined;
  const hash = left?.replayContentSha256;
  const identical = !!hash && /^[a-f0-9]{64}$/i.test(hash) &&
    hash.toLowerCase() === right?.replayContentSha256?.toLowerCase();
  const sameName = !!primary.label.trim() && primary.label.trim().toLowerCase() === secondary.label.trim().toLowerCase();
  const rows: ComparisonRow[] = [
    { key: "recorded", label: "Recorded (UTC)", primary: recordedAt(left), secondary: recordedAt(right) },
    { key: "mods", label: "Mods", primary: modsOf(primary), secondary: modsOf(secondary) },
    { key: "rate", label: "Replay rate", primary: rateLabel(compatibility.primaryRate), secondary: rateLabel(compatibility.secondaryRate) },
    { key: "accuracy", label: "Accuracy", primary: accuracyLabel(a, state.ruleset), secondary: accuracyLabel(b, result.secondaryRuleset) },
  ];
  let shared = 0;
  let changed = 0;
  let leftOnly = 0;
  let rightOnly = 0;
  // The comparison layer already de-duplicates judgements by scoring object ID.
  // A slider head and a Classic slider parent can legitimately have different IDs.
  for (const row of joinedJudgements ?? []) {
    const one = row.primary, two = row.secondary;
    if (!one || !two) {
      if (one) leftOnly++;
      if (two) rightOnly++;
      continue;
    }
    shared++;
    if (one.verdict !== two.verdict) changed++;
  }
  // Only successful paired circles and scoring heads carry comparable press offsets.
  const offsets = meanAbsoluteTapOffsets(result);
  const taps = offsets?.taps ?? 0;
  if (joinedJudgements) {
    rows.push(
      { key: "coverage", label: "Object IDs judged", primary: resultValue(shared + leftOnly), secondary: resultValue(shared + rightOnly) },
      { key: "unpaired", label: "Only in this replay", primary: resultValue(leftOnly), secondary: resultValue(rightOnly) },
    );
    if (offsets) rows.push({
      key: "tap-offset", label: "Mean absolute tap offset",
      primary: `${offsets.a.toFixed(2)} ms`, secondary: `${offsets.b.toFixed(2)} ms`,
    });
  }
  return { rows, identical, sameName, shared, changed, taps, leftOnly, rightOnly };
}

function integerValue(value: number | null): string {
  return value === null ? "—" : Math.trunc(value).toLocaleString();
}

function resultValue(value: number): string {
  return Math.max(0, Math.trunc(value)).toLocaleString();
}

function MissSliderBreakLabel({ ruleset }: { ruleset: ReplayAnalysisRuleset }) {
  if (ruleset === "lazer") {
    return (
      <Box component="span" sx={{ color: AnalysisStatsColors.MISS }}>
        Miss
      </Box>
    );
  }

  return (
    <>
      <Box component="span" sx={{ color: AnalysisStatsColors.MISS }}>
        Miss
      </Box>
      <Box component="span" sx={{ color: "text.secondary" }}>
        {" / "}
      </Box>
      <Box component="span" sx={{ color: AnalysisStatsColors.SLIDER_BREAK }}>
        Slider Break
      </Box>
    </>
  );
}

export function ReplayComparisonValues({
  primaryLabel,
  secondaryLabel,
  secondaryKind,
  primary,
  secondary,
  ruleset,
  contextRows = [],
}: ReplayComparisonValuesProps) {
  const missValue = (summary: ReplayComparisonParticipantSummary) =>
    ruleset === "stable"
      ? `${resultValue(summary.counts.countMiss)} / ${resultValue(summary.sliderBreakCount)}`
      : resultValue(summary.counts.countMiss);
  const rows = [
    ...contextRows,
    {
      key: "score",
      label: <Box component="span">Score</Box>,
      primary: integerValue(primary.scoreInput),
      secondary: integerValue(secondary.scoreInput),
    },
    {
      key: "300",
      label: (
        <Box component="span" sx={{ color: AnalysisStatsColors.GREAT }}>
          300
        </Box>
      ),
      primary: resultValue(primary.counts.count300),
      secondary: resultValue(secondary.counts.count300),
    },
    {
      key: "100",
      label: (
        <Box component="span" sx={{ color: AnalysisStatsColors.OK }}>
          100
        </Box>
      ),
      primary: resultValue(primary.counts.count100),
      secondary: resultValue(secondary.counts.count100),
    },
    {
      key: "50",
      label: (
        <Box component="span" sx={{ color: AnalysisStatsColors.MEH }}>
          50
        </Box>
      ),
      primary: resultValue(primary.counts.count50),
      secondary: resultValue(secondary.counts.count50),
    },
    {
      key: "miss-sb",
      label: <MissSliderBreakLabel ruleset={ruleset} />,
      primary: missValue(primary),
      secondary: missValue(secondary),
    },
    {
      key: "max-combo",
      label: <Box component="span">Max Combo</Box>,
      primary: integerValue(primary.maxComboInput),
      secondary: integerValue(secondary.maxComboInput),
    },
  ];

  return (
    <Table size="small" aria-label="Replay score comparison" sx={{
      tableLayout: "fixed",
      "& td": { fontVariantNumeric: "tabular-nums", whiteSpace: "pre-line", overflowWrap: "anywhere" },
      "& th": { overflowWrap: "anywhere" },
    }}>
      <TableHead>
        <TableRow>
          <TableCell sx={{ width: "29%" }} />
          <TableCell align="right" sx={{ width: "35.5%" }}>
            <Typography
              variant="caption"
              title={primaryLabel}
              sx={{ color: PRIMARY_TRACE_COLOR, fontWeight: 700, overflowWrap: "anywhere" }}
            >
              A · {primaryLabel}
            </Typography>
          </TableCell>
          <TableCell align="right" sx={{ width: "35.5%" }}>
            <Typography
              variant="caption"
              title={secondaryLabel}
              sx={{ color: comparisonTraceColor(secondaryKind), fontWeight: 700, overflowWrap: "anywhere" }}
            >
              B · {secondaryLabel}
            </Typography>
          </TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key} data-comparison-metric={row.key}>
            <TableCell component="th" scope="row" sx={{ py: 0.7, fontWeight: 700 }}>
              {row.label}
            </TableCell>
            <TableCell align="right" sx={{ py: 0.7, color: "rgba(255, 255, 255, 0.94)", fontWeight: 650 }}>
              {row.primary}
            </TableCell>
            <TableCell align="right" sx={{ py: 0.7, color: "rgba(255, 255, 255, 0.94)", fontWeight: 650 }}>
              {row.secondary}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function ReplayComparisonDialog({ open, state, onClose, onClear }: ReplayComparisonDialogProps) {
  const { gameSimulator, gameClock } = useAnalysisApp();
  const installed = open ? gameSimulator.getPrimaryReplay?.() : undefined;
  const summary = useMemo(() => open ? summaryFor(state, installed) : undefined, [open, state, installed]);
  const secondaryColor = comparisonTraceColor(state.secondary.kind);
  const warnings = Array.from(
    new Set([
      ...state.result.compatibility.issues
        .filter((issue) => issue.severity === "warning")
        .map((issue) => issue.message),
      ...state.result.participantLimitations.primary.map((limitation) => limitation.message),
      ...state.result.participantLimitations.secondary.map((limitation) => limitation.message),
    ]),
  );
  const clear = () => {
    onClear();
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" aria-labelledby="replay-comparison-title">
      <DialogTitle component="div" sx={{ pb: 1 }}>
        <Typography id="replay-comparison-title" component="h2" variant="h6">
          {state.ruleset === "lazer" ? "Lazer" : "Stable"} replay comparison
        </Typography>
        <Stack direction="row" alignItems="center" gap={1.25} mt={0.35}>
          <Stack direction="row" alignItems="center" gap={0.55}>
            <Box sx={{ width: 20, height: 3, borderRadius: 2, backgroundColor: PRIMARY_TRACE_COLOR }} />
            <Typography variant="caption" color="text.secondary">
              A · Primary
            </Typography>
          </Stack>
          <Stack direction="row" alignItems="center" gap={0.55}>
            <Box sx={{ width: 20, height: 3, borderRadius: 2, backgroundColor: secondaryColor }} />
            <Typography variant="caption" color="text.secondary">
              B · Comparison
            </Typography>
          </Stack>
        </Stack>
      </DialogTitle>
      <DialogContent dividers sx={{ py: 1 }}>
        {summary && state.sourceKind === "replay" && (
          <Stack gap={0.65} sx={{ py: 1 }}>
            {summary.identical ? (
              <Typography variant="body2" role="status" color="warning.main">
                A and B contain the same replay file. Choose another attempt to compare different plays.
              </Typography>
            ) : summary.sameName && (
              <Typography variant="body2" role="status">
                Both replays show the same player name. A is the original selection and B is the comparison.
              </Typography>
            )}
            {state.result.joinedJudgements && (
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {summary.shared === 0
                  ? "No matching object IDs to compare."
                  : `${resultValue(summary.changed)} of ${resultValue(summary.shared)} shared objects have different judgements.`}
              </Typography>
            )}
            {(summary.leftOnly > 0 || summary.rightOnly > 0) && (
              <Typography variant="caption" color="text.secondary">
                Unpaired IDs are excluded from the shared total. A missing judgement does not count as a miss.
                {state.ruleset === "lazer" && " Classic slider results and native slider heads can use different IDs."}
              </Typography>
            )}
            {summary.taps > 0 && (
              <Typography variant="caption" color="text.secondary">
                Timing uses {resultValue(summary.taps)} paired successful taps. Each offset is measured at that replay’s own rate.
              </Typography>
            )}
          </Stack>
        )}
        {open && state.sourceKind === "replay" && (
          <ComparisonDetails result={state.result} onSeek={(time, id) => {
            if (gameClock.controlsLocked || gameSimulator.replayComparison$.value !== state ||
                time < 0 || time > gameClock.durationInMs) return;
            gameClock.pause();
            gameClock.seekTo(time);
            gameSimulator.comparisonJump$.next({ result: state.result, id });
            onClose();
          }} />
        )}
        <ReplayComparisonValues
          contextRows={summary?.rows}
          primaryLabel={state.primary.label}
          secondaryLabel={state.secondary.label}
          secondaryKind={state.secondary.kind}
          primary={state.result.primarySummary}
          secondary={state.result.secondarySummary}
          ruleset={state.ruleset}
        />
        <Typography variant="caption" component="p" color="text.secondary" sx={{ mt: 1 }}>
          Score is the saved point total. Accuracy, judgements and max combo are reconstructed under the selected rules.
          Coverage counts scoring object IDs and does not establish completion. A dash means unavailable.
        </Typography>
        {state.sourceKind === "replay" && warnings.length > 0 && (
          <Typography variant="caption" component="p" sx={{ mt: 1, mb: 0, color: "text.secondary", lineHeight: 1.35 }}>
            Comparison limits: {warnings.join(" · ")}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={clear}>
          Exit comparison
        </Button>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
