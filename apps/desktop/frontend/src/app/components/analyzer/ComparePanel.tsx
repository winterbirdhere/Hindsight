import { Box } from "@mui/material";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { useComparisonPp } from "../../hooks/readout";
import type { ReplayComparisonState } from "../../services/common/game/GameSimulator";
import {
  comparisonResultHeads,
  comparisonResultRows,
  comparisonTimestamps,
  incompatibleMessages,
  type ResultHead,
  type ResultKey,
  type ResultRow,
} from "../../services/analysis/comparison-results";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { ComparisonIncidents } from "./ComparisonIncidents";
import { InspectorHeader } from "./InspectorHeader";
import { LetterChip } from "./LetterChip";

type Ready = Extract<ReplayComparisonState, { status: "READY" }>;

const LABEL_COLOR: Partial<Record<ResultKey, string>> = {
  great: REWIND_COLORS.judgement300,
  ok: REWIND_COLORS.judgement100,
  meh: REWIND_COLORS.judgement50,
  miss: REWIND_COLORS.judgementMiss,
  break: REWIND_COLORS.sliderBreak,
};
const LABEL_HINT: Partial<Record<ResultKey, string>> = {
  tapOffset: "Mean absolute offset of the taps both plays hit on the same objects, each at its own play's rate",
};
/** Geist Mono's advance is 0.6 em: 7.2 px at the values' 12 px. */
const MONO_ADVANCE_PX = 12 * 0.6;
const VALUE_COLUMN = 0.35;
const VALUE_PAD_PX = 4;
/** The results block's width (its content box, px) below which `text` no longer fits a value column whole. */
export function scoreCompactBelowPx(text: string): number {
  return (text.length * MONO_ADVANCE_PX + VALUE_PAD_PX) / VALUE_COLUMN;
}
const narrowerThan = (px: number) => `@container results (max-width: ${(px - 0.5).toFixed(1)}px)`;

const ellipsis = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
const valueColor = (row: ResultRow, side: "a" | "b") =>
  row.better === side ? REWIND_COLORS.textPrimary
    : row.better === "a" || row.better === "b" ? REWIND_COLORS.textTertiary
    : REWIND_COLORS.textSecondary;

function Head({ head }: { head: ResultHead }) {
  return (
    <Box component="th" scope="col" sx={{ textAlign: "right", verticalAlign: "bottom", pb: "6px", pl: "4px", fontWeight: 400 }}>
      <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "3px", minWidth: 0 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: "5px" }}>
          {head.ruleset && <Box component="span" sx={{ fontSize: 12, color: REWIND_COLORS.textSecondary }}>{head.ruleset}</Box>}
          <LetterChip letter={head.letter} filled={head.letter === "A"} />
        </Box>
        {head.autoplay && <Box component="span" sx={{ fontSize: 12, color: REWIND_COLORS.textSecondary }}>Autoplay</Box>}
        {head.name && <Box component="span" title={head.name} sx={{ ...ellipsis, maxWidth: "100%", fontSize: 12, color: REWIND_COLORS.textSecondary }}>{head.name}</Box>}
        {head.date?.map(line => (
          <Box key={line} component="span" title={line} sx={{ ...ellipsis, maxWidth: "100%", fontFamily: REWIND_FONTS.mono, fontSize: 11.5, lineHeight: 1.25, color: REWIND_COLORS.textTertiary }}>
            {line}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

function Value({ row, side }: { row: ResultRow; side: "a" | "b" }) {
  const text = row[side];
  const short = row.short?.[side];
  const note = row.notes?.[side];
  const narrow = short ? narrowerThan(scoreCompactBelowPx(text)) : "";
  return (
    <Box
      component="td"
      title={note ?? (row.key === "mods" || short ? text : undefined)}
      sx={{
        ...ellipsis,
        pl: "4px",
        py: "3px",
        textAlign: "right",
        fontFamily: REWIND_FONTS.mono,
        fontSize: 12,
        fontWeight: row.better === side ? 500 : 400,
        color: valueColor(row, side),
      }}
    >
      {short ? (
        <>
          <Box component="span" sx={{ [narrow]: { display: "none" } }}>{text}</Box>
          <Box component="span" sx={{ display: "none", [narrow]: { display: "inline" } }}>{short}</Box>
        </>
      ) : text}
      {note && "*"}
    </Box>
  );
}

function ResultsTable({ rows, heads }: { rows: ResultRow[]; heads: { a: ResultHead; b: ResultHead } }) {
  return (
    <Box component="table" aria-label="Results" sx={{ width: "100%", tableLayout: "fixed", borderCollapse: "collapse" }}>
      <colgroup>
        <col style={{ width: "30%" }} />
        <col style={{ width: "35%" }} />
        <col style={{ width: "35%" }} />
      </colgroup>
      <thead>
        <tr>
          <Box component="th" scope="col" />
          <Head head={heads.a} />
          <Head head={heads.b} />
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.key}>
            <Box
              component="th"
              scope="row"
              title={LABEL_HINT[row.key]}
              sx={{ whiteSpace: "normal", px: 0, py: "3px", textAlign: "left", fontFamily: REWIND_FONTS.ui, fontSize: 12, fontWeight: 400,
                color: LABEL_COLOR[row.key] ?? REWIND_COLORS.textSecondary }}
            >
              {row.label}
            </Box>
            <Value row={row} side="a" />
            <Value row={row} side="b" />
          </tr>
        ))}
      </tbody>
    </Box>
  );
}

/** The inspector while comparing: results and the chosen recording's incidents. */
export function ComparePanel({ state }: { state: Ready }) {
  const app = useAnalysisApp();
  const pp = useComparisonPp(state);
  const input = { state, pp, timestamps: comparisonTimestamps(state, app.gameSimulator.getPrimaryReplay()) };
  const blocked = incompatibleMessages(state.result);
  return (
    <>
      <InspectorHeader />
      <Box sx={{ flex: "0 1 auto", minHeight: 0, overflowY: "auto", p: "8px 18px 12px",
        "@media (max-height: 699px)": { "& tbody :is(th,td)": { py: "1px" } },
        boxShadow: `inset 0 -1px 0 ${REWIND_COLORS.hairline}`,
        containerType: "inline-size", containerName: "results" }}>
        {blocked.length ? (
          <Box role="status" sx={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: 12.5, color: REWIND_COLORS.textSecondary }}>
            {blocked.map(message => <span key={message}>{message}</span>)}
          </Box>
        ) : (
          <ResultsTable rows={comparisonResultRows(input)} heads={comparisonResultHeads(input)} />
        )}
      </Box>
      <ComparisonIncidents state={state} />
    </>
  );
}
