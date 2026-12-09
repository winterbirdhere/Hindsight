import * as React from "react";
import { Box } from "@mui/material";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { osuFolderReady, type OsuFolderChecks } from "../../services/setup/osu-folder-checks";
import type { OsuFolderSummary } from "../../services/setup/osu-folder-summary";

const ROW_STAGGER_MS = 60;
const FAILURE_TEXT = "#ffb3bd";

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ flex: "none" }}>
      <polyline points="2,6.5 5,9 10,3" fill="none" stroke={REWIND_COLORS.judgement100} strokeWidth="1.6" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ flex: "none" }}>
      <path d="M3 3 L9 9 M9 3 L3 9" fill="none" stroke={REWIND_COLORS.judgementMiss} strokeWidth="1.6" />
    </svg>
  );
}

/** A 4 px dot in the 12 px icon slot: information, neither a pass nor a failure. */
function NeutralDot() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ flex: "none" }}>
      <circle cx="6" cy="6" r="2" fill="#6a675f" />
    </svg>
  );
}

type RowState = "pass" | "fail" | "neutral";

function CheckRow({ state, label, value, index }: { state: RowState; label: string; value?: string; index: number }) {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "22px 1fr auto",
        alignItems: "center",
        height: 42,
        p: "0 4px",
        boxShadow: `inset 0 -1px 0 ${REWIND_COLORS.hairlineSoft}`,
        animation: `setupRowIn 300ms ease-out ${index * ROW_STAGGER_MS}ms both`,
        "@keyframes setupRowIn": { from: { opacity: 0 }, to: { opacity: 1 } },
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      {state === "pass" ? <CheckIcon /> : state === "fail" ? <CrossIcon /> : <NeutralDot />}
      <Box
        component="span"
        sx={{
          fontSize: 14,
          color:
            state === "fail" ? FAILURE_TEXT : state === "neutral" ? REWIND_COLORS.textTertiary : REWIND_COLORS.textSecondary,
          minWidth: 0,
        }}
      >
        {label}
      </Box>
      <Box
        component="span"
        sx={{
          pl: "12px",
          fontFamily: REWIND_FONTS.mono,
          fontSize: 12.5,
          color: REWIND_COLORS.textTertiary,
          textAlign: "right",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          maxWidth: 260,
        }}
      >
        {value}
      </Box>
    </Box>
  );
}

const count = (value: number) => value.toLocaleString("en-US");

/** A count when the summary has one, "found" once the summary arrived without one, nothing while it is loading. */
function countValue(value: number | undefined, summary: OsuFolderSummary | undefined, unit?: [string, string]): string {
  if (summary === undefined) return "";
  if (value === undefined) return "found";
  if (!unit) return count(value);
  return `${count(value)} ${value === 1 ? unit[0] : unit[1]}`;
}

/**
 * One row per check, in a fixed order: Beatmaps (the Songs check), Replays, osu! data (only when the core files are
 * missing) and Skin (only for a ready folder whose skin is known).
 */
export function SetupResultRows({ checks, summary }: { checks: OsuFolderChecks; summary?: OsuFolderSummary }) {
  const rows: React.ReactElement[] = [];
  const add = (key: string, state: RowState, label: string, value?: string) =>
    rows.push(<CheckRow key={key} state={state} label={label} value={value} index={rows.length} />);

  if (checks.songs) add("beatmaps", "pass", "Beatmaps", countValue(summary?.beatmapSets, summary, ["set", "sets"]));
  else add("beatmaps", "fail", "No Songs folder here");

  // Replays is optional: replay files can still be opened without the folder.
  if (checks.replays) add("replays", "pass", "Replays", countValue(summary?.replays, summary));
  else add("replays", "neutral", "No Replays folder here. You can still open replay files.");

  if (!checks.core) add("core", "fail", "osu!.db, scores.db or the Skins folder is missing");
  if (osuFolderReady(checks) && summary?.skin) add("skin", "pass", "Skin", summary.skin);

  return <Box sx={{ mt: "16px", boxShadow: `inset 0 1px 0 ${REWIND_COLORS.hairlineSoft}` }}>{rows}</Box>;
}
