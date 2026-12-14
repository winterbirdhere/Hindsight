import { Box } from "@mui/material";
import { useId, useState } from "react";
import type { LibraryQueryItem } from "../../../../../shared/library-query";
import { REWIND_COLORS as c, REWIND_FONTS as f } from "../../styles/tokens";
import { libraryGrade, libraryGradeColor, libraryNumber, libraryPrimaryPp, libraryRelativeDate } from "./library-score-format";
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
  "& [data-field=grade]": { textAlign: "left", fontFamily: f.ui, fontSize: 13, fontWeight: 600 },
  "& [data-field=date]": { textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", color: c.textSoft },
  "& [data-field=pp]": { color: c.textBright },
  "& [aria-current=true] :is([data-field=date],[data-field=pp])": { color: c.textPrimary },
} as const;

type Props = Pick<ReplayLibraryViewProps, "sameMap" | "sameMapError" | "onSelect" | "onShowAllPlays" | "onLoadMorePlays"> & {
  selected: LibraryQueryItem;
};

function ComparisonRow({ play, current, onSelect }: { play: LibraryQueryItem; current: boolean; onSelect: Props["onSelect"] }) {
  const { acc, date, miss } = play.values;
  const grade = libraryGrade(play);
  const { value: pp, peak } = libraryPrimaryPp(play);
  const showPeak = peak && pp !== null;
  const accuracy = acc === null ? "—" : `${libraryNumber(acc, 2)}%`;
  const fullDate = date === null ? "Date unavailable" : new Date(date).toLocaleString();
  const when = current ? "this play" : libraryRelativeDate(date);
  const player = play.player ?? "Unknown player";
  const label = [current ? "This play" : when === "—" ? "Date unavailable" : when, player,
    `Grade ${grade ?? "unavailable"}`, `Accuracy ${acc === null ? "unavailable" : accuracy}`,
    miss === null ? "Misses unavailable" : `${libraryNumber(miss)} ${miss === 1 ? "miss" : "misses"}`,
    `${showPeak ? "Peak PP" : "PP"} ${pp === null ? "unavailable" : libraryNumber(pp)}`].join(", ");
  return <button type="button" className="lib-same-map-row" aria-current={current ? true : undefined}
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
  </button>;
}

export function LibrarySameMapPlays({ selected, sameMap, sameMapError, onSelect, onShowAllPlays, onLoadMorePlays }: Props) {
  const [expanded, setExpanded] = useState(false);
  const headingId = useId(), rowsId = useId();
  const others = sameMap?.items.filter(play => play.id !== selected.id) ?? [];
  return <Box component="section" aria-labelledby={headingId} className="lib-section lib-same-map-plays" sx={comparisonStyle}>
    <div className="lib-same-map-heading">
      <h3 id={headingId} className="lib-label">Plays on this map{sameMap && ` · ${sameMap.total.toLocaleString()}`}</h3>
      {sameMap && sameMap.total > 3 && <LibraryButton className="lib-same-map-toggle" aria-expanded={expanded} aria-controls={rowsId}
        onClick={() => { setExpanded(!expanded); if (!expanded) onShowAllPlays?.(selected.id); }}>
        {expanded ? "Show fewer" : `Show all ${sameMap.total.toLocaleString()} plays`}
      </LibraryButton>}
    </div>
    {sameMapError && <p role="status" className="lib-note">Couldn’t load other plays. {sameMapError}</p>}
    {!sameMap ? !sameMapError && <p className="lib-note">Loading other plays…</p> : sameMap.total === 0
      ? <p className="lib-note">No indexed plays to compare.</p>
      : <div id={rowsId} className="lib-same-map-rows">
          <ComparisonRow play={selected} current onSelect={onSelect} />
          {(expanded ? others : others.slice(0, 2)).map(play => <ComparisonRow key={play.id} play={play} current={false} onSelect={onSelect} />)}
        </div>}
    {expanded && sameMap?.next && <LibraryButton onClick={() => onLoadMorePlays?.(selected.id)}>More plays</LibraryButton>}
  </Box>;
}
