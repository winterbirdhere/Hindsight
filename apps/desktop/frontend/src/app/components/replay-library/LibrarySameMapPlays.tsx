import { Box } from "@mui/material";
import { useContext, useId, useRef, useState } from "react";
import { LIBRARY_SORTS, type LibraryQueryItem } from "../../../../../shared/library-query";
import { REWIND_COLORS as c, REWIND_FONTS as f } from "../../styles/tokens";
import { ReplayModIcons } from "../analyzer/ReplayModIcons";
import { libraryModDisplay, LibraryRulesBadgeContext } from "./library-rules-badge";
import { libraryAccuracy, libraryGrade, libraryGradeColor, libraryNumber, libraryPrimaryPp } from "./library-score-format";
import { LibraryButton, LibraryIcon } from "./library-view-controls";
import type { LibraryPlayOrder, ReplayLibraryViewProps } from "./library-view-types";

const comparisonStyle = {
  "& h3": { margin: 0 },
  "& .lib-plays-heading": { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "6px" },
  "&& .lib-plays-compare": {
    color: c.accentSoft, fontSize: 12, fontWeight: 550, border: `1px solid ${c.hairline}`, minHeight: 28, padding: "3px 8px",
  },
  "&& .lib-plays-compare[aria-pressed=true]": { color: c.textPrimary, background: c.controlActive },
  "& .lib-plays-picker": { marginTop: "8px", color: c.textSecondary, fontSize: 12 },
  "& .lib-plays-options": { display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "6px" },
  "&& .lib-plays-options button": { flex: 1, background: c.hairlineSoft, fontSize: 12, fontWeight: 500 },
  "& .lib-plays-grid": {
    display: "grid", marginTop: "7px", columnGap: "6px",
    gridTemplateColumns: "22px minmax(0, 1fr) minmax(56px, max-content) minmax(38px, max-content) minmax(40px, max-content)",
  },
  "& .lib-plays-columns, && button.lib-same-map-row": {
    display: "grid", gridColumn: "1 / -1", gridTemplateColumns: "subgrid", alignItems: "center", minWidth: 0,
    paddingInline: "7px", textAlign: "right",
  },
  "& .lib-plays-columns": { minHeight: 27, color: c.textTertiary, fontSize: 11.5, fontWeight: 500 },
  "& .lib-plays-columns > :first-child": { gridColumn: "2", textAlign: "left" },
  "&& .lib-plays-columns button": { minWidth: 0, textAlign: "right", padding: "4px 0", whiteSpace: "nowrap" },
  "&& .lib-plays-columns button:first-child": { textAlign: "left" },
  "&& .lib-plays-columns button:hover": { color: c.white },
  "&& .lib-plays-columns button[data-active=true]": { color: c.accentSoft },
  "&& button.lib-same-map-row": {
    paddingBlock: "6px", rowGap: "2px", borderRadius: "6px", font: `450 12.5px/1.35 ${f.ui}`,
    fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: c.textSecondary,
  },
  "&& button.lib-same-map-row:not(:disabled):hover": { background: c.controlHover },
  "&& button.lib-same-map-row[aria-current=true]": { background: c.hairlineSoft, opacity: 1, cursor: "default" },
  "&& button.lib-same-map-row[aria-current=true][data-primary=true]": { boxShadow: `inset 2px 0 ${c.accent}` },
  "&& button.lib-same-map-row:disabled:not([aria-current=true])": { opacity: 0.7 },
  "& [data-field=grade]": { textAlign: "center", fontSize: 14, fontWeight: 650 },
  "& .lib-play-name": { textAlign: "left", fontWeight: 550, color: c.textPrimary, overflow: "hidden", textOverflow: "ellipsis" },
  "& [data-field=pp]": { fontWeight: 650, color: c.textPrimary, fontSize: 13.5 },
  "& [data-field=pp] small": { color: c.textTertiary, fontSize: 10, fontWeight: 500 },
  "& .lib-play-meta": {
    gridColumn: "2 / -1", minHeight: 17, display: "flex", alignItems: "center", gap: "7px", textAlign: "left",
    color: c.textTertiary, fontSize: 11.5, minWidth: 0,
  },
  "& .lib-play-meta [data-field=date]": { overflow: "hidden", textOverflow: "ellipsis" },
  "& .lib-play-mods": { display: "flex", gap: "4px", alignItems: "center", flexShrink: 0 },
  "& .lib-play-unavailable": { gridColumn: "2 / -1", textAlign: "left", fontSize: 11.5, color: c.textSecondary },
  "&& .lib-plays-footer": { marginTop: "5px", width: "100%", color: c.textSecondary, fontSize: 12 },
  "& .lib-plays-footer[aria-expanded=true] svg": { transform: "rotate(180deg)" },
} as const;

type Props = Pick<ReplayLibraryViewProps, "sameMap" | "sameMapError" | "sameMapOrder" | "onSortPlays" |
  "onSelect" | "onCompare" | "onCompareReference" | "onShowAllPlays" | "onLoadMorePlays"> & {
  selected: LibraryQueryItem;
  mapUnavailable?: boolean;
};

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const columns = [["date", "Player / Date"], ["acc", "Acc."], ["miss", "Miss"], ["pp", "PP"]] as const;

function PlayColumns({ order = { sort: "pp", direction: "desc" }, onSort }: {
  order?: LibraryPlayOrder; onSort?: (order: LibraryPlayOrder) => void;
}) {
  return <div className="lib-plays-columns">
    {columns.map(([sort, label]) => {
      if (!onSort) return <span key={sort}>{label}</span>;
      const active = sort === order.sort;
      const direction = active ? (order.direction === "desc" ? "asc" : "desc") : LIBRARY_SORTS[sort].direction;
      const name = sort === "pp" ? "earned PP" : LIBRARY_SORTS[sort].label;
      const action = `Sort by ${name}, ${direction === "desc" ? "descending" : "ascending"}`;
      return <button key={sort} type="button" title={action} aria-label={action} data-active={active}
        onClick={() => onSort({ sort, direction })}>
        {label}{active && <span aria-hidden="true">{order.direction === "desc" ? " ↓" : " ↑"}</span>}
      </button>;
    })}
  </div>;
}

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

function PlayRow({ play, current = false, comparing, onChoose, reference }: {
  play: LibraryQueryItem; current?: boolean; comparing: boolean; onChoose?(): void; reference?: number | null;
}) {
  const reasonId = useId();
  const { acc, date, miss } = play.values;
  const grade = libraryGrade(play);
  const { value: pp, peak } = libraryPrimaryPp(play);
  const showPeak = peak && pp !== null;
  const accuracy = acc === null ? "—" : `${libraryAccuracy(play)}%`;
  const validDate = date !== null && Number.isFinite(new Date(date).getTime());
  const fullDate = validDate ? new Date(date).toLocaleString() : "Date unavailable";
  const nearby = current ? "" : nearbyPlayTime(date, reference);
  const when = validDate ? shortDate.format(date) : "—";
  const player = play.player ?? "Unknown player";
  const { badges, hidden, label: mods } = libraryModDisplay(play, useContext(LibraryRulesBadgeContext), true);
  const action = current ? (comparing ? "A, current play" : "Current play") : comparing ? "Compare this play with" : "Select";
  const label = [`${action} ${player}`, fullDate, mods, `Grade ${grade ?? "unavailable"}`,
    `Accuracy ${acc === null ? "unavailable" : accuracy}`,
    miss === null ? "Misses unavailable" : `${libraryNumber(miss)} ${miss === 1 ? "miss" : "misses"}`,
    `${showPeak ? "Peak PP" : "PP"} ${pp === null ? "unavailable" : libraryNumber(pp)}`].join(", ");
  const blocked = comparing && !current && !play.available;
  return <button type="button" className="lib-same-map-row" aria-current={current || undefined} data-primary={current && comparing}
    aria-label={label} aria-describedby={blocked ? reasonId : undefined} disabled={current || blocked}
    title={`${action} ${player} · ${fullDate} · ${mods}`} onClick={onChoose}>
    <span data-field="grade" style={{ color: libraryGradeColor(play) }} title={`Grade ${grade ?? "unavailable"}`}>
      {grade?.replace(/H$/, "") ?? "—"}
    </span>
    <span className="lib-play-name">{player}</span>
    <span data-field="acc" title="Accuracy">{accuracy}</span>
    <span data-field="miss" title="Misses" style={{ color: miss !== null && miss > 0 ? c.judgementMiss : c.textDim }}>
      {libraryNumber(miss)}
    </span>
    <span data-field="pp" title={showPeak ? "Peak performance points" : "Performance points"}>
      {libraryNumber(pp)}{showPeak && <small> peak</small>}
    </span>
    <span className="lib-play-meta">
      {current && <span style={{ color: comparing ? c.accentSoft : c.textMuted }}>{comparing ? "A · Current play" : "Current play"}</span>}
      <span data-field="date" title={fullDate}>{nearby || when}</span>
      {(badges.length > 0 || play.mods === null) && <span className="lib-play-mods" title={mods} role="group" aria-label={mods}>
        <ReplayModIcons mods={badges} height={16} />
        {hidden > 0 && <span>+{hidden}</span>}
        {play.mods === null && <span>Mods unknown</span>}
      </span>}
    </span>
    {blocked && <span className="lib-play-unavailable" id={reasonId}>Replay file unavailable</span>}
  </button>;
}

const previewCount = 4;

export function LibrarySameMapPlays({ selected, sameMap, sameMapError, sameMapOrder, onSortPlays, onSelect,
  onCompare, onCompareReference, mapUnavailable, onShowAllPlays, onLoadMorePlays }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const headingId = useId(), rowsId = useId(), statusId = useId();
  const heading = useRef<HTMLDivElement>(null);
  const rows = expanded ? sameMap?.items : sameMap?.first ?? sameMap?.items;
  const others = rows?.filter(play => play.id !== selected.id) ?? [];
  const visible = expanded ? others : others.slice(0, previewCount - 1);
  const blocked = !selected.available ? "Selected replay unavailable" : mapUnavailable ? "Matching beatmap unavailable" : undefined;
  const hasChoice = !!onCompareReference || (!!onCompare && (sameMap?.total ?? 0) > 1);
  const comparing = choosing && hasChoice && !blocked;
  const showMore = sameMap && sameMap.total > previewCount;
  const hidden = (sameMap?.items.filter(play => play.id !== selected.id).length ?? 0) - visible.length;
  const autoplayUnavailable = selected.recordingClient === "lazer";
  return <Box component="section" aria-labelledby={headingId} className="lib-section lib-same-map-plays" sx={comparisonStyle}
    onKeyDown={e => {
      if (comparing && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setChoosing(false);
        heading.current?.querySelector("button")?.focus();
      }
    }}>
    <div className="lib-plays-heading" ref={heading}>
      <h3 id={headingId} className="lib-label">Plays on this map{sameMap && ` · ${sameMap.total.toLocaleString()}`}</h3>
      {hasChoice && <LibraryButton className="lib-plays-compare" aria-pressed={comparing}
        disabled={!!blocked} aria-describedby={blocked || comparing ? statusId : undefined}
        onClick={() => setChoosing(!comparing)}>
        <LibraryIcon name={comparing ? "close" : "compare"} />{comparing ? "Cancel" : "Compare"}
      </LibraryButton>}
    </div>
    {hasChoice && blocked && <p id={statusId} className="lib-note">{blocked}</p>}
    {comparing && <div className="lib-plays-picker">
      <div id={statusId} role="status">{(sameMap?.total ?? 0) > 1
        ? "Choose another play below for B." : "Choose a comparison for the current play."}</div>
      {onCompareReference && <>
        <div className="lib-plays-options">
          <LibraryButton disabled={autoplayUnavailable} onClick={() => onCompareReference(selected.id, "autoplay")}>
            <LibraryIcon name="play" />Autoplay
          </LibraryButton>
          <LibraryButton onClick={() => onCompareReference(selected.id, "file")}>
            <LibraryIcon name="folder" />Browse replay…
          </LibraryButton>
        </div>
        {autoplayUnavailable && <div className="lib-note">Autoplay requires Stable analysis.</div>}
      </>}
    </div>}
    {sameMapError && <p role="status" className="lib-note">Couldn’t load other plays. {sameMapError}</p>}
    {expanded && !!sameMap?.skipped && <LibraryButton onClick={() => onLoadMorePlays?.(selected.id, true)}>
      Back to first plays
    </LibraryButton>}
    {!sameMap ? !sameMapError && <p className="lib-note">Loading other plays…</p> : sameMap.total === 0
      ? <p className="lib-note">No indexed plays to compare.</p>
      : <div id={rowsId} className="lib-plays-grid">
          <PlayColumns order={sameMapOrder} onSort={onSortPlays && sameMap.total > 2
            ? order => onSortPlays(selected.id, order) : undefined} />
          <PlayRow play={selected} current comparing={comparing} />
          {visible.map(play => <PlayRow key={play.id} play={play} comparing={comparing} reference={selected.values.date}
            onChoose={() => comparing ? onCompare?.(selected.id, play.id) : onSelect(play.id)} />)}
        </div>}
    {expanded && sameMap?.next && <LibraryButton className="lib-plays-footer" onClick={() => onLoadMorePlays?.(selected.id)}>
      More plays
    </LibraryButton>}
    {showMore && <LibraryButton className="lib-plays-footer" aria-expanded={expanded} aria-controls={rowsId}
      onClick={() => {
        setExpanded(!expanded);
        if (!expanded) {
          onShowAllPlays?.(selected.id);
          if (hidden <= 0 && sameMap.next) onLoadMorePlays?.(selected.id);
        } else heading.current?.scrollIntoView?.({ block: "nearest" });
      }}>
      {expanded ? "Show fewer" : sameMap.skipped || hidden <= 0 ? "Show more plays" : `Show ${hidden.toLocaleString()} more`}
      <LibraryIcon name="down" />
    </LibraryButton>}
  </Box>;
}
