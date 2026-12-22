import { Box, ButtonBase } from "@mui/material";
import { useEventCallback } from "@mui/material/utils";
import { type KeyboardEvent, memo, type ReactNode, type Ref, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { type ErrorNavigationState, useErrorNavigation, usePlayheadIncidentIndex } from "../../hooks/error-navigation";
import { useGameClockControls } from "../../hooks/game-clock";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { nearestIncidentIndex, summarizeIncident } from "../../services/analysis/incident-summary";
import { incidentIndexOf, type Incident } from "../../services/analysis/incidents";
import type { ReplayError } from "../../services/analysis/replay-events";
import { thinScrollbar } from "../../styles/scrollbar";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { preventPointerFocus } from "../../utils/focus";
import { ChainedGlyph } from "./ChainedGlyph";
import { GoToTime } from "./GoToTime";
import { LetterChip } from "./LetterChip";
import { usePrimaryCauseOnly } from "./use-primary-cause-only";
import { chainMessage, ERROR_TYPE_COLOR, memberLabeller, splitErrorTime, visuallyHidden } from "./incident-format";

/** Reserve two rows normally and one in short windows so the replay controls stay above the list. */
const INCIDENT_LIST_MIN_HEIGHT = 160;

/** The title and the time share this fixed line height; a row's height never depends on the playback mark. */
const ROW_TITLE_LINE_HEIGHT = "20px";
/** Wide enough that the playback mark (5 px, 3 px left of the time) never touches the title. */
const ROW_GAP = "10px";

/** Let the viewer host handle Ctrl+L from a row. Other row keys stay local. */
function handleRowKeyDown(event: KeyboardEvent) {
  if (
    event.target instanceof HTMLButtonElement &&
    event.ctrlKey && event.key.toLowerCase() === "l" &&
    !event.altKey && !event.metaKey && !event.shiftKey &&
    !event.nativeEvent.isComposing && !event.defaultPrevented
  ) return;
  event.stopPropagation();
}

interface RowProps {
  index: number;
  /** The compressed cause chain, e.g. `Late tap → Notelock ×5`. */
  title: string;
  /** The compressed types, e.g. `Miss ×6`. */
  types: string;
  /** Set when the lead's cause is an earlier mistake's: the title starts with the chain arrow, which says this. */
  chainNote?: string;
  leadType: ReplayError["type"];
  /** Lead time in displayed playback ms. */
  time: number;
  selected: boolean;
  /** Playback is at this incident. A mark, not a highlight. */
  playing: boolean;
  rowRef?: Ref<HTMLButtonElement>;
  onSelect(incidentIndex: number): void;
  children?: ReactNode;
}

// Apply the button's layout and states at its own root, after the standard ButtonBase resets.
const incidentButtonStyles = {
  position: "relative",
  width: "100%",
  display: "flex",
  flexDirection: "column",
  alignItems: "stretch",
  gap: "3px",
  textAlign: "left",
  p: "10px 18px",
  backgroundColor: "transparent",
  "&:hover": { backgroundColor: "rgba(255,255,255,0.05)" },
  '&[aria-current="true"], &[aria-current="true"]:hover': { backgroundColor: "rgba(255,255,255,0.07)" },
  "&.Mui-focusVisible": { outline: `2px solid ${REWIND_COLORS.focus}`, outlineOffset: -2 },
} as const;

// The list supplies the shared styles for its native rows and text.
const incidentListStyles = {
  listStyle: "none",
  m: 0,
  p: 0,
  overflowY: "auto",
  overflowX: "hidden",
  flex: 1,
  minHeight: 0,
  ...thinScrollbar,
  ...Object.fromEntries(Object.entries(ERROR_TYPE_COLOR).map(([type, color]) => [
    `& [data-incident-type="${type}"]`,
    { boxShadow: `inset 3px 0 0 ${color}, inset 0 -1px 0 ${REWIND_COLORS.hairlineSoft}` },
  ])),
  "& .incident-heading": { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: ROW_GAP },
  "& .incident-title": { minWidth: 0, fontWeight: 600, fontSize: 14, lineHeight: ROW_TITLE_LINE_HEIGHT, color: REWIND_COLORS.textPrimary },
  "& [data-chained]": { display: "inline-flex", verticalAlign: "-2px", mr: "5px", color: REWIND_COLORS.textMuted },
  // The mark and its accessible text stay out of flow so the clock never changes a row's height.
  "& [data-incident-time]": { flex: "none", position: "relative", height: ROW_TITLE_LINE_HEIGHT, lineHeight: ROW_TITLE_LINE_HEIGHT, whiteSpace: "nowrap" },
  "& [data-playback-position]": {
    position: "absolute", top: "7.5px", right: "calc(100% + 3px)",
    width: "5px", height: "5px", borderRadius: "50%", backgroundColor: REWIND_COLORS.textPrimary,
  },
  "& .incident-playback-label": visuallyHidden,
  "& .incident-clock": { fontFamily: REWIND_FONTS.mono, fontSize: 12, color: REWIND_COLORS.textSoft },
  '& [aria-current="true"] .incident-clock': { color: REWIND_COLORS.textPrimary },
  "& .incident-types": { fontSize: 12.5, lineHeight: "18px", color: REWIND_COLORS.textSecondary },
} as const;

// Memoised on plain values: an inspection or playback change re-renders only the rows it affects, and a
// regrouping only the rows whose text changed.
const IncidentRow = memo(function IncidentRow({ index, title, types, chainNote, leadType, time, selected, playing, rowRef, onSelect, children }: RowProps) {
  return (
    <li>
      <ButtonBase
        ref={rowRef}
        aria-current={selected ? "true" : undefined}
        data-incident-type={leadType}
        sx={incidentButtonStyles}
        onClick={() => onSelect(index)}
        // A pointer click inspects without taking the focus, so the arrow-key playback shortcuts keep working.
        onMouseDown={preventPointerFocus}
      >
        <span className="incident-heading">
          <span className="incident-title">
            {chainNote && (
              <span data-chained>
                <ChainedGlyph size={14} label={chainNote} />
              </span>
            )}
            {title}
          </span>
          <span data-incident-time>
            {playing && (
              <>
                <span aria-hidden data-playback-position />
                <span className="incident-playback-label">{" (playback position)"}</span>
              </>
            )}
            <span className="incident-clock">{splitErrorTime(time).join("")}</span>
          </span>
        </span>
        {types && <span className="incident-types">{types}</span>}
      </ButtonBase>
      {children}
    </li>
  );
});

/** A row's place on screen: the error it stands for and its distance from the top of the list's viewport. */
interface Anchor {
  errorIndex: number;
  offset: number;
}

/**
 * One row per incident, style B: a left bar in the lead type's colour and neutral text (README §4.1).
 *
 * The list scrolls on its own only after an explicit navigation (`revealToken`), never because of playback
 * or Follow. It keeps its position through hiding/showing the inspector and through a regrouping.
 */
type ListSource = Pick<ErrorNavigationState,
  "errors" | "incidents" | "selectedIndex" | "selectIncident" | "causes" | "displayMode" | "revealToken" | "listScrollTop">;
interface ListProps {
  side?: "A" | "B";
  selector?: ReactNode;
  source?: ListSource;
  detail?: ReactNode;
  status?: string;
}
export function IncidentsList({ side, selector, source, detail, status }: ListProps = {}) {
  const primaryOnly = usePrimaryCauseOnly();
  const primary = useErrorNavigation();
  const { errors, incidents, selectedIndex, selectIncident, causes, displayMode, revealToken, listScrollTop } = source ?? primary;
  const { baseRate } = useGameClockControls();
  // Re-rendered with the provider whenever a replay loads or closes.
  const primaryReplay = useAnalysisApp().gameSimulator.getPrimaryReplay();
  const hasReplay = !!source || Boolean(primaryReplay);
  // Changes when playback reaches another incident, not on every clock tick.
  const playingIncident = usePlayheadIncidentIndex(source);
  const selectedIncident = selectedIndex >= 0 ? incidentIndexOf(incidents, selectedIndex) : -1;
  const summaries = useMemo(() => {
    const labelOf = memberLabeller(errors, causes, displayMode, primaryOnly);
    return incidents.map((incident) => {
      const chain = labelOf(incident.leadIndex).chain;
      return { ...summarizeIncident(incident, labelOf), chainNote: chain && chainMessage(chain.startMs, chain.cause, baseRate) };
    });
  }, [incidents, errors, causes, displayMode, baseRate, primaryOnly]);
  // Keep unchanged rows memoized when analysis regroups incidents. Clicks use the latest committed grouping.
  const onSelect = useEventCallback((incidentIndex: number) => selectIncident(incidentIndex, { reveal: false }));
  const goToTime = useCallback(
    (displayedMs: number) => {
      // The field is in displayed playback time; errors are in map time.
      const incidentIndex = nearestIncidentIndex(incidents, errors, displayedMs * baseRate);
      if (incidentIndex < 0) return false;
      selectIncident(incidentIndex);
      return true;
    },
    [incidents, errors, baseRate, selectIncident],
  );

  const list = useRef<HTMLUListElement | null>(null);
  const selectedRow = useRef<HTMLButtonElement | null>(null);

  // Explicit navigation (arrows, density pick, time entry, member pick) brings the inspected row into view.
  const revealed = useRef(side && selectedIndex >= 0 ? -1 : revealToken);
  useEffect(() => {
    if (revealed.current === revealToken) return;
    revealed.current = revealToken;
    // B expands inline. Keep its timing with the heading. IncidentMembers reveals
    // non-lead members itself, especially when the group is taller than the list.
    const button = selectedRow.current;
    if (!button) return;
    if (detail && incidents[selectedIncident]?.leadIndex !== selectedIndex) return;
    const row = detail ? button.closest("li") : null;
    if (row && list.current && row.offsetHeight > list.current.clientHeight) {
      row.scrollIntoView?.({ block: "start" });
    } else {
      (row ?? button).scrollIntoView?.({ block: "nearest" });
    }
  }, [revealToken, detail, incidents, selectedIncident, selectedIndex]);

  /** The inspected row when it is in view, else the first row in view. */
  const measureAnchor = useCallback((): Anchor | undefined => {
    const scroller = list.current;
    if (!scroller || incidents.length === 0) return undefined;
    const view = scroller.getBoundingClientRect();
    const inView = (rect: DOMRect) => rect.bottom > view.top && rect.top < view.bottom;
    const inspected = selectedIncident >= 0 ? scroller.children[selectedIncident] : undefined;
    if (inspected) {
      const rect = inspected.getBoundingClientRect();
      if (inView(rect)) return { errorIndex: selectedIndex, offset: rect.top - view.top };
    }
    for (let index = 0; index < incidents.length; index++) {
      const row = scroller.children[index];
      if (!row) break;
      const rect = row.getBoundingClientRect();
      if (inView(rect)) return { errorIndex: incidents[index].leadIndex, offset: rect.top - view.top };
    }
    return undefined;
  }, [incidents, selectedIncident, selectedIndex]);

  // What was on screen before this render, so a regrouping can put it back.
  const laidOut = useRef<{ errors: ReplayError[]; incidents: Incident[]; anchor?: Anchor } | undefined>(undefined);
  useLayoutEffect(() => {
    const scroller = list.current;
    if (!scroller) return;
    const before = laidOut.current;
    if (!before) {
      // Shown (again): back to where the list was. The provider outlives the inspector.
      scroller.scrollTop = listScrollTop.current;
    } else if (before.errors !== errors) {
      // Another replay, profile or event stream is another list.
      scroller.scrollTop = 0;
      listScrollTop.current = 0;
    } else if (before.incidents !== incidents && before.anchor) {
      // The same errors, grouped anew (the analysis arrived): keep the anchored row where it was.
      const row = scroller.children[incidentIndexOf(incidents, before.anchor.errorIndex)];
      if (row) {
        const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        const shift = offset - before.anchor.offset;
        if (shift !== 0) {
          scroller.scrollTop = Math.max(0, scroller.scrollTop + shift);
          listScrollTop.current = scroller.scrollTop;
        }
      }
    }
    laidOut.current = { errors, incidents, anchor: measureAnchor() };
  });
  const onScroll = () => {
    if (!list.current) return;
    listScrollTop.current = list.current.scrollTop;
    if (laidOut.current) laidOut.current.anchor = measureAnchor();
  };

  return (
    <Box component="section" aria-label="Incidents" sx={{ flex: 1, minHeight: INCIDENT_LIST_MIN_HEIGHT,
      "@media (max-height: 669px)": { minHeight: 104 }, display: "flex", flexDirection: "column" }}>
      <Box sx={{ p: selector ? "10px 9px 6px" : "10px 18px 6px", display: "flex",
        justifyContent: "space-between", alignItems: "center", gap: selector ? "4px" : "8px" }}>
        <Box component="span" sx={{ display: "flex", alignItems: selector ? "center" : "baseline", gap: selector ? "4px" : "8px", minWidth: 0 }}>
          {selector ?? (side && <Box component="span" sx={{ alignSelf: "center", display: "flex" }}><LetterChip letter={side} filled /></Box>)}
          <Box component="span" sx={{ flex: "none", fontWeight: 600, fontSize: 13.5 }}>
            Incidents
          </Box>
          {incidents.length > 0 && (
            <Box component="span" sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", fontSize: 12, color: REWIND_COLORS.textTertiary, whiteSpace: "nowrap" }}>
              {incidents.length}
            </Box>
          )}
        </Box>
        {incidents.length > 0 && <GoToTime onGo={goToTime} compact={!!selector} />}
      </Box>
      {status && <Box role="status" sx={{ px: "18px", pb: "5px", fontSize: 12, color: REWIND_COLORS.textTertiary }}>{status}</Box>}
      <Box
        component="ul"
        ref={list}
        aria-label="Incidents"
        onScroll={onScroll}
        onKeyDown={handleRowKeyDown}
        sx={incidentListStyles}
      >
        {incidents.length === 0 && (
          <Box component="li" sx={{ p: "10px 18px", fontSize: 13, color: REWIND_COLORS.textTertiary }}>
            {hasReplay ? "No errors" : "—"}
          </Box>
        )}
        {incidents.map((incident, index) => (
          <IncidentRow
            key={incident.id}
            index={index}
            title={summaries[index].causeChain}
            types={source && summaries[index].typeChain === summaries[index].causeChain ? "" : summaries[index].typeChain}
            chainNote={summaries[index].chainNote}
            leadType={errors[incident.leadIndex].type}
            time={errors[incident.leadIndex].time / baseRate}
            selected={index === selectedIncident}
            playing={index === playingIncident}
            rowRef={index === selectedIncident ? selectedRow : undefined}
            onSelect={onSelect}
          >
            {index === selectedIncident ? detail : undefined}
          </IncidentRow>
        ))}
      </Box>
    </Box>
  );
}
