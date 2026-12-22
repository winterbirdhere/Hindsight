import { Box, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import { formatGameTime } from "@osujs/math";
import type { ReplayComparisonResult, PhysicalInputMetrics } from "../../services/analysis/replay-comparison";
import { comparisonDifferences } from "../../services/analysis/comparison-differences";

function inputs(value: PhysicalInputMetrics) {
  if (!value.available) return "No input stream";
  const { K1, K2, M1, M2 } = value.perButton;
  const presses = value.source === "raw-mask"
    ? ["K1 " + K1.intervalCount, "K2 " + K2.intervalCount, "M1 " + M1.intervalCount, "M2 " + M2.intervalCount]
    : value.source === "mixed" ? ["Mixed input evidence"] : ["Left " + K1.intervalCount, "Right " + K2.intervalCount];
  return presses.join("   ·   ");
}

/** Side-specific distributions use only the same matched, successfully judged taps. */
export function timingBins(result: ReplayComparisonResult) {
  const rates = [result.compatibility.primaryRate, result.compatibility.secondaryRate];
  const bins = [Array(13).fill(0) as number[], Array(13).fill(0) as number[]];
  for (const row of result.joinedJudgements) {
    if (row.primary?.isSliderHead === undefined || row.secondary?.isSliderHead !== row.primary.isSliderHead ||
        row.primary.verdict === "MISS" || row.secondary.verdict === "MISS") continue;
    const offsets = [row.primaryTimingOffsetMs, row.secondaryTimingOffsetMs];
    if (offsets.some(v => v === null || !Number.isFinite(v)) || rates.some(r => !r || !Number.isFinite(r) || r <= 0)) continue;
    offsets.forEach((value, i) => {
      const played = Number(value) / Number(rates[i]);
      const index = Math.max(0, Math.min(12, Math.floor((played + 5) / 10) + 6));
      bins[i][index]++;
    });
  }
  return bins;
}

export function ComparisonDetails({ result, onSeek }: {
  result: ReplayComparisonResult;
  onSeek: (time: number, id: string) => void;
}) {
  const { cursorSeparation: cursor, compatibility, physicalInputs: keys } = result;
  const [expanded, setExpanded] = useState(false);
  const details = useMemo(() => {
    if (!result.joinedJudgements || !result.joinedSliderBreaks) return;
    const bins = timingBins(result);
    const changes = comparisonDifferences(result);
    const misses = result.joinedJudgements.filter(row => row.primary && row.secondary &&
      (row.primary.verdict === "MISS" || row.secondary.verdict === "MISS"));
    return { bins, changes,
      both: misses.filter(row => row.primary?.verdict === row.secondary?.verdict).length,
      onlyA: misses.filter(row => row.secondary?.verdict !== "MISS").length,
      onlyB: misses.filter(row => row.primary?.verdict !== "MISS").length };
  }, [result]);
  if (!details) return null;
  const { bins, changes } = details;
  const max = Math.max(...bins[0], ...bins[1]);
  const rate = compatibility.primaryRate;
  return (
    <Box component="details" onToggle={(event: React.SyntheticEvent<HTMLDetailsElement>) => setExpanded(event.currentTarget.open)} sx={{ mt: 1.25, fontSize: 13, "& summary": { cursor: "pointer", fontWeight: 600, py: 1 } }}>
      <summary>Timing, inputs and changes across the map</summary>
      <Typography variant="body2">Misses on matched objects · A only {details.onlyA} · Both {details.both} · B only {details.onlyB}</Typography>
      {max > 0 && (
        <Box sx={{ py: 1.5 }}>
          <Box aria-label="Matched tap offsets in played milliseconds" role="img"
            sx={{ display: "grid", gridTemplateColumns: "repeat(13, 1fr)", gap: "4px" }}>
            {bins[0].map((_, i) => {
              const lower = (i - 6) * 10 - 5;
              const range = i === 0 ? "Earlier than −55" : i === 12 ? "55 or later" : lower + " to <" + (lower + 10);
              return (
                <Box key={i} title={range + " ms · A " + bins[0][i] + " · B " + bins[1][i]} sx={{ textAlign: "center" }}>
                  <Box sx={{ height: 62, display: "flex", alignItems: "flex-end", justifyContent: "center", gap: "2px" }}>
                    {bins.map((values, j) => <Box key={j} sx={{ width: "36%", borderRadius: "2px 2px 0 0",
                      bgcolor: j ? "#74ddff" : "#ff99c9", height: (values[i] * 100 / max) + "%" }} />)}
                  </Box>
                  <Box sx={{ fontSize: 11, mt: "3px" }}>{i === 0 ? "<−55" : i === 12 ? "≥55" : lower + 5}</Box>
                </Box>
              );
            })}
          </Box>
          <Typography variant="caption">Early to late · 10 ms bins at each play’s rate · A in pink, B in blue</Typography>
        </Box>
      )}
      {keys && [keys.primary, keys.secondary].map((value, i) => value && (
        <Box key={i} sx={{ color: i ? "#74ddff" : "#ff99c9", py: 0.25 }}>{i ? "B" : "A"} · {inputs(value)}</Box>
      ))}
      {cursor?.available && cursor.meanDistance !== null && compatibility.sameCoordinateTransform && (
        <Typography variant="caption">Mean distance between cursors · {cursor.meanDistance.toFixed(1)} osu! pixels over {cursor.sampleCount.toLocaleString("en-US")} synchronized samples</Typography>
      )}
      {expanded && !!changes.length && (
        <Box sx={{ mt: 1, maxHeight: 170, overflow: "auto" }} aria-label="Jump to a changed object">
          {changes.map(change => (
            <Box component="button" key={change.id} type="button" onClick={() => onSeek(change.time, change.id)}
              sx={{ display: "grid", boxSizing: "border-box", width: "100%", textAlign: "left", overflowWrap: "anywhere",
                gridTemplateColumns: "1fr 1.2fr 1fr 1fr",
                gap: 1, color: "inherit", background: "none", border: 0, p: 1, font: "inherit", cursor: "pointer",
                "&:hover, &:focus-visible": { backgroundColor: "rgba(255,255,255,.1)" } }}>
              <span>{rate ? formatGameTime(change.time / rate, true) : change.time + " map ms"}</span>
              <span>{change.kind}</span><span>A · {change.a}</span><span>B · {change.b}</span>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
