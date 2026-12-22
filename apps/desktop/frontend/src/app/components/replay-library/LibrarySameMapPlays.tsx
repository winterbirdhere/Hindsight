import { Box } from "@mui/material";
import { useId, useState } from "react";
import type { LibraryQueryItem } from "../../../../../shared/library-query";
import { REWIND_COLORS as c, REWIND_FONTS as f } from "../../styles/tokens";
import { libraryAccuracy, libraryGrade, libraryGradeColor, libraryNumber, libraryPrimaryPp, libraryRelativeDate } from "./library-score-format";
import { LibraryButton } from "./library-view-controls";
import type { ReplayLibraryViewProps } from "./library-view-types";

const comparisonStyle = {
  "& .lib-same-map-heading": { display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: "8px" },
  "& h3": { margin: 0 },
  "&& .lib-same-map-toggle": { color: c.accentSoft, fontSize: 12.5, minHeight: 24, padding: "0 6px" },
  "& .lib-same-map-rows": {
    display: "grid", marginTop: "6px", columnGap: "8px",
    gridTemplateColumns: "minmax(26px, max-content) minmax(0, 1fr) minmax(62px, max-content) minmax(28px, max-content) minmax(48px, max-content)",
  },
  "&& button.lib-same-map-row": {
    display: "grid", gridTemplateColumns: "subgrid", gridColumn: "1 / -1", alignItems: "baseline",
    padding: "6px 8px", minWidth: 0, borderRadius: "4px", font: `400 12px/1.4 ${f.mono}`,
    fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: c.textSecondary, textAlign: "right",
  },
  "&& button.lib-same-map-row:hover": { backgroundColor: c.controlHover },
  "&& button.lib-same-map-row[aria-current=true]": { backgroundColor: c.hairlineSoft, color: c.textMuted },
  "& .lib-play-actions": {
    gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: "8px", minWidth: 0,
    padding: "0 4px 6px 8px", borderBottom: `1px solid ${c.hairlineSoft}`,
  },
  "& .lib-play-actions > span": { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  "&& .lib-play-actions button": { flexShrink: 0, minHeight: 26, fontSize: 12, padding: "2px 8px", color: c.accentSoft },
  "& [data-field=grade]": { textAlign: "left", fontFamily: f.ui, fontSize: 13, fontWeight: 600 },
  "& [data-field=date]": { textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", color: c.textSoft },
  "& [data-field=pp]": { color: c.textBright },
  "& [aria-current=true] :is([data-field=date],[data-field=pp])": { color: c.textPrimary },
} as const;

type Props = Pick<ReplayLibraryViewProps, "sameMap" | "sameMapError" | "onSelect" | "onCompare" | "onShowAllPlays" | "onLoadMorePlays"> & {
  selected: LibraryQueryItem;
  mapUnavailable?: boolean;
};

export function nearbyPlayTime(date: number | null, reference?: number | null) {
  if (date === null || reference == null || !Number.isFinite(date) || !Number.isFinite(reference)) return "";
  const difference = date - reference;
  const seconds = Math.round(Math.abs(difference) / 1000);
  if (seconds >= 86400) return "";
  if (!seconds) return "Same second";
  const unit = seconds < 60 ? seconds + " s" : seconds < 3600 ? Math.floor(seconds / 60) + " min" :
    Math.floor(seconds / 3600) + " h";
  return unit + (difference < 0 ? " earlier" : " later");
}

function ComparisonRow({ play, current, onSelect, onCompare, blocked, reference }: {
  reference?: number | null;
  play: LibraryQueryItem; current: boolean; onSelect: Props["onSelect"]; onCompare?(): void; blocked?: string;
}) {
  const reasonId = useId();
  const { acc, date, miss } = play.values;
  const grade = libraryGrade(play);
  const { value: pp, peak } = libraryPrimaryPp(play);
  const showPeak = peak && pp !== null;
  const accuracy = acc === null ? "—" : `${libraryAccuracy(play)}%`;
  const fullDate = date === null ? "Date unavailable" : new Date(date).toLocaleString();
  const when = current ? "this play" : libraryRelativeDate(date);
  const player = play.player ?? "Unknown player";
  const label = [current ? "This play" : when === "—" ? "Date unavailable" : when, player,
    `Grade ${grade ?? "unavailable"}`, `Accuracy ${acc === null ? "unavailable" : accuracy}`,
    miss === null ? "Misses unavailable" : `${libraryNumber(miss)} ${miss === 1 ? "miss" : "misses"}`,
    `${showPeak ? "Peak PP" : "PP"} ${pp === null ? "unavailable" : libraryNumber(pp)}`].join(", ");
  const reason = blocked ?? (!play.available ? "Replay file unavailable" : undefined);
  const caption = [nearbyPlayTime(date, reference), player, play.mods === null ? "Mods unknown" : play.mods.join(" ") || "No Mod"]
    .filter(Boolean).join(" · ");
  return <><button type="button" className="lib-same-map-row" aria-current={current ? true : undefined}
    aria-label={label} title={`${player} · ${fullDate}`} onClick={() => onSelect(play.id)}>
    <span data-field="grade" style={{ color: libraryGradeColor(play) }} title={`Grade ${grade ?? "unavailable"}`}>
      {grade?.replace(/H$/, "") ?? "—"}
    </span>
    <span data-field="date">{when}</span>
    <span data-field="acc" title="Accuracy">{accuracy}</span>
    <span data-field="miss" title="Misses" style={{ color: miss !== null && miss > 0 ? c.judgementMiss : c.textDim }}>
      {libraryNumber(miss)}
    </span>
    <span data-field="pp" title={showPeak ? "Peak performance points" : "Performance points"}>
      {libraryNumber(pp)}{showPeak && " peak"}
    </span>
  </button>
  {onCompare && <div className="lib-play-actions">
    <span id={reasonId} className="lib-note" title={reason ?? `${caption} · ${fullDate}`}>{reason ?? caption}</span>
    <LibraryButton disabled={!!reason} aria-describedby={reasonId}
      aria-label={`Compare this play with ${player}, ${fullDate}, ${accuracy} accuracy`}
      title={reason ?? "Open both replays in the viewer"} onClick={onCompare}>
      Compare
    </LibraryButton>
  </div>}
  </>;
}

export function LibrarySameMapPlays({ selected, sameMap, sameMapError, onSelect, onCompare, mapUnavailable, onShowAllPlays, onLoadMorePlays }: Props) {
  const [expanded, setExpanded] = useState(false);
  const headingId = useId(), rowsId = useId();
  const rows = expanded ? sameMap?.items : sameMap?.first ?? sameMap?.items;
  const others = rows?.filter(play => play.id !== selected.id) ?? [];
  const blocked = !selected.available ? "Selected replay unavailable" : mapUnavailable ? "Matching beatmap unavailable" : undefined;
  return <Box component="section" aria-labelledby={headingId} className="lib-section lib-same-map-plays" sx={comparisonStyle}>
    <div className="lib-same-map-heading">
      <h3 id={headingId} className="lib-label">Plays on this map{sameMap && ` · ${sameMap.total.toLocaleString()}`}</h3>
      {sameMap && sameMap.total > 3 && <LibraryButton className="lib-same-map-toggle" aria-expanded={expanded} aria-controls={rowsId}
        onClick={() => { setExpanded(!expanded); if (!expanded) onShowAllPlays?.(selected.id); }}>
        {expanded ? "Show fewer" : `Show all ${sameMap.total.toLocaleString()} plays`}
      </LibraryButton>}
    </div>
    {sameMapError && <p role="status" className="lib-note">Couldn’t load other plays. {sameMapError}</p>}
    {expanded && !!sameMap?.skipped && <LibraryButton onClick={() => onLoadMorePlays?.(selected.id, true)}>
      Back to first plays
    </LibraryButton>}
    {!sameMap ? !sameMapError && <p className="lib-note">Loading other plays…</p> : sameMap.total === 0
      ? <p className="lib-note">No indexed plays to compare.</p>
      : <div id={rowsId} className="lib-same-map-rows">
          <ComparisonRow play={selected} current onSelect={onSelect} />
          {(expanded ? others : others.slice(0, 2)).map(play => <ComparisonRow key={play.id} play={play} current={false}
            reference={selected.values.date} onSelect={onSelect} blocked={blocked} onCompare={onCompare && (() => onCompare(selected.id, play.id))} />)}
        </div>}
    {expanded && sameMap?.next && <LibraryButton onClick={() => onLoadMorePlays?.(selected.id)}>More plays</LibraryButton>}
  </Box>;
}
