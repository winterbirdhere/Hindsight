import { Box, IconButton, Tooltip, Typography } from "@mui/material";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatGameTime } from "@osujs/math";
import { BaseCurrentTime, GameCurrentTimeHandle } from "./BaseCurrentTime";
import { useInspector } from "../../providers/InspectorProvider";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { useClipExportRange, useTransportToggle } from "../../hooks/clip-export";
import { useGameClockControls } from "../../hooks/game-clock";
import { parseTimeEntry } from "../../services/analysis/incident-summary";
import { clipElapsedSeconds, clipVideoSeconds, formatClipTime } from "../../services/manager/clip-range";
import { preventPointerFocus } from "../../utils/focus";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { observeTimelinePlayback } from "./timeline-playback";
import { PauseIcon, PlayIcon } from "./icons";

export function CurrentTime() {
  const analyzer = useAnalysisApp();
  const timeRef = useRef<GameCurrentTimeHandle>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const message = useId();
  const editing = draft !== null;
  const clock = analyzer.gameClock;
  const available = () => !clock.controlsLocked && !analyzer.clipRecorder?.isBusy &&
    analyzer.isViewerVisible?.() !== false && clock.durationInMs > 0 &&
    !trigger.current?.closest("fieldset:disabled");

  useLayoutEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.select();
    // A replacement replay must never inherit the previous replay's draft.
    const subscription = analyzer.scenarioManager?.loadState$?.subscribe(state => {
      if (state.phase !== "ready") setDraft(null);
    });
    return () => subscription?.unsubscribe();
  }, [analyzer, editing]);

  const cancel = () => {
    setDraft(null);
    setError("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!available()) {
      cancel();
      return;
    }
    const displayedMs = parseTimeEntry(event.currentTarget.value);
    if (displayedMs === undefined || !Number.isSafeInteger(displayedMs)) {
      setError("Enter seconds or m:ss, such as 84.065 or 1:24.065.");
      return;
    }
    // Displayed time follows the map's mod rate, independent of viewer speed or held Q.
    const mapMs = displayedMs * clock.baseRate;
    if (!Number.isFinite(mapMs) || mapMs > clock.durationInMs) {
      setError(`Choose a time up to ${formatGameTime(clock.durationInMs / clock.baseRate, true)}.`);
      return;
    }
    clock.pause();
    clock.seekTo(mapMs);
    cancel();
  };

  useLayoutEffect(
    () =>
      observeTimelinePlayback(analyzer, () =>
        timeRef.current?.updateTime(analyzer.gameClock.timeElapsedInMs / analyzer.gameClock.baseRate),
      ),
    [analyzer],
  );

  return (
    <Box sx={{ position: "relative", minWidth: "8ch", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
      <Box
        component="button"
        type="button"
        ref={trigger}
        title="Elapsed replay time at the modded rate"
        aria-label="Jump to exact replay time"
        onClick={() => {
          if (!available()) return;
          setError("");
          setDraft(formatGameTime(clock.timeElapsedInMs / clock.baseRate, true));
        }}
        sx={{
          display: "block", visibility: editing ? "hidden" : "visible",
          p: 0, border: 0, borderRadius: "3px", background: "transparent",
          color: "inherit", font: "inherit", fontVariantNumeric: "inherit", cursor: "text",
          "&:hover": { color: REWIND_COLORS.accentSoft, textDecoration: "underline dotted" },
          "&:focus-visible": { outline: `2px solid ${REWIND_COLORS.focus}`, outlineOffset: 3 },
        }}
      >
        <BaseCurrentTime ref={timeRef} />
      </Box>
      {editing && (
        <Box
          component="input"
          ref={field}
          type="text"
          aria-label="Exact replay time"
          aria-invalid={!!error}
          aria-describedby={error ? message : undefined}
          title="Seconds or m:ss.mmm · Enter to jump · Esc to cancel"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onChange={event => { setDraft(event.target.value); setError(""); }}
          onKeyDown={onKeyDown}
          onKeyUp={event => event.stopPropagation()}
          onBlur={cancel}
          sx={{
            position: "absolute", inset: 0, width: "100%", height: "100%", boxSizing: "border-box",
            p: 0, border: 0, borderRadius: "3px", font: "inherit", fontVariantNumeric: "inherit",
            color: REWIND_COLORS.textPrimary, backgroundColor: REWIND_COLORS.inset,
            outline: `2px solid ${error ? REWIND_COLORS.judgementMiss : REWIND_COLORS.focus}`,
          }}
        />
      )}
      {editing && error && (
        <Box id={message} role="alert" sx={{
          position: "absolute", left: 0, bottom: "calc(100% + 8px)", zIndex: 5,
          width: "max-content", maxWidth: 260, whiteSpace: "normal", p: "6px 10px",
          borderRadius: "5px", backgroundColor: REWIND_COLORS.surface, color: REWIND_COLORS.textPrimary,
          font: `500 12px ${REWIND_FONTS.ui}`,
        }}>{error}</Box>
      )}
    </Box>
  );
}

export function Duration() {
  const { duration, baseRate } = useGameClockControls();
  return (
    <Typography
      variant="inherit"
      title="Replay duration at the modded rate"
      sx={{ fontVariantNumeric: "tabular-nums" }}
    >
      {formatGameTime(duration / baseRate)}
    </Typography>
  );
}

/**
 * The dock's readout in an export session. It leads with the map time under the playhead, the same time the replay's
 * own readout shows and the Export panel's Start and End are typed in: a readout that began at 0:00 with the clip
 * made a player type clip times into fields that take map times. The time into the clip and the clip's length at the
 * playback rate follow, smaller. All of it is minutes and seconds. The two times that move are written straight into
 * their elements per frame, like `CurrentTime`, so the dock does not re-render with the playhead; the clip's length
 * only changes with the range or the rate.
 */
export function ClipTimeReadout() {
  const analyzer = useAnalysisApp();
  const { range, playbackRate } = useClipExportRange();
  const { duration } = useGameClockControls();
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const mapRef = useRef<HTMLSpanElement>(null);

  const elapsedText = (timeMs: number) => formatGameTime(clipElapsedSeconds(timeMs, range, playbackRate) * 1000, true);
  useLayoutEffect(
    () =>
      observeTimelinePlayback(analyzer, () => {
        const timeMs = analyzer.gameClock.timeElapsedInMs;
        const elapsed = formatGameTime(clipElapsedSeconds(timeMs, range, playbackRate) * 1000, true);
        // The raw map time, as the range fields have it.
        const map = formatGameTime(timeMs, true);
        if (elapsedRef.current && elapsedRef.current.textContent !== elapsed) elapsedRef.current.textContent = elapsed;
        if (mapRef.current && mapRef.current.textContent !== map) mapRef.current.textContent = map;
      }),
    [analyzer, range, playbackRate],
  );

  // Wide enough for "m:ss.mmm" up to the replay's and the clip's own length, so nothing after them moves.
  const clipSeconds = clipVideoSeconds(range, playbackRate);
  const widthFor = (seconds: number) => `${(Number.isFinite(seconds) ? String(Math.floor(Math.max(0, seconds) / 60)).length : 1) + 7}ch`;

  return (
    <Box
      role="group"
      aria-label="Clip time"
      sx={{
        display: "flex",
        alignItems: "baseline",
        flexShrink: 0,
        fontFamily: REWIND_FONTS.mono,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "pre",
      }}
    >
      <Box
        component="span"
        ref={mapRef}
        title="Map time under the playhead, as Start and End are typed"
        sx={{ minWidth: widthFor(duration / 1000), fontSize: 16, color: REWIND_COLORS.textPrimary, fontVariantNumeric: "tabular-nums" }}
      >
        {formatGameTime(analyzer.gameClock.timeElapsedInMs, true)}
      </Box>
      <Box
        component="span"
        title="Time into the clip, and the clip's length"
        sx={{ ml: "14px", fontSize: 12.5, color: REWIND_COLORS.textTertiary }}
      >
        {"clip "}
        <Box component="span" ref={elapsedRef} sx={{ display: "inline-block", minWidth: widthFor(clipSeconds) }}>
          {elapsedText(analyzer.gameClock.timeElapsedInMs)}
        </Box>
        {` / ${formatClipTime(clipSeconds * 1000)}`}
      </Box>
    </Box>
  );
}

export function PlayButton() {
  const { isPlaying } = useGameClockControls();
  const toggleTransport = useTransportToggle();

  return (
    <Tooltip title={isPlaying ? "Pause" : "Play"}>
      <IconButton
        aria-label={isPlaying ? "Pause replay" : "Play replay"}
        onClick={() => toggleTransport()}
        onMouseDown={preventPointerFocus}
        sx={{
          width: 30,
          height: 30,
          p: 0,
          borderRadius: "50%",
          background: "linear-gradient(180deg, #f4f3f0, #d8d6d0)",
          color: "#17181c",
          boxShadow: "inset 0 1px 0 rgba(255,255,255,0.6), 0 2px 8px rgba(0,0,0,0.5)",
          "&:hover": { background: "#ffffff" },
        }}
      >
        {isPlaying ? <PauseIcon /> : <PlayIcon />}
      </IconButton>
    </Tooltip>
  );
}

export function TimeReadout() {
  const { exportSession } = useInspector();
  if (exportSession) return <ClipTimeReadout />;
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "baseline",
        fontFamily: REWIND_FONTS.mono,
        fontSize: 16,
        color: REWIND_COLORS.textPrimary,
      }}
    >
      <CurrentTime />
      <Box sx={{ display: "flex", alignItems: "baseline", color: REWIND_COLORS.textTertiary, fontSize: 13, whiteSpace: "pre" }}>
        <Box component="span">{" / "}</Box>
        <Duration />
      </Box>
    </Box>
  );
}
