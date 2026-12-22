import { Box } from "@mui/material";
import { useRef, useState } from "react";
import { useOpenReplay } from "../../hooks/open-replay";
import {
  loadFraction,
  loadStepRows,
  type LoadStepRow,
  type ReplayLoadState,
} from "../../services/manager/replay-load-state";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";
import { RewindLogo } from "../logo/RewindLogo";
import { CarriedLogoLanding } from "../logo/CarriedLogoLanding";
import type { CarriedLogo } from "../logo/logo-handoff";
import { useLibraryUi, useLibraryWelcomeReady, usePrefersReducedMotion } from "../replay-library-host";
import { GhostButton, GlowButton } from "./GlowButton";

const COLUMN = { display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" } as const;

function Heading({ title, body }: { title: string; body?: string }) {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: "6px", alignItems: "center" }}>
      <Box
        component="h2"
        sx={{
          m: 0,
          font: `600 22px/1.2 ${REWIND_FONTS.ui}`,
          letterSpacing: "-0.01em",
          color: REWIND_COLORS.textPrimary,
        }}
      >
        {title}
      </Box>
      {body && (
        <Box component="span" sx={{ fontSize: 13.5, color: REWIND_COLORS.textSecondary, textWrap: "pretty", overflowWrap: "anywhere" }}>
          {body}
        </Box>
      )}
    </Box>
  );
}

/** Arriving from Let's go: the column fades in as the carried logo lands, and the whole screen fades in behind it. */
export const STAGE_ARRIVAL = { textDelayMs: 500, textFadeMs: 300, screenFadeMs: 400 } as const;
const EMPTY_LOGO = 92;

/**
 * 7d: no replay is open. Arriving from Let's go (`carried`), the setup logo glides into this logo's place before it
 * shows, and the rest of the column fades in. Reduced motion: no glide, everything at once.
 */
export function StageEmpty({ carried }: { carried?: CarriedLogo } = {}) {
  const { open, disabled, shortcut, lazerOnly } = useOpenReplay();
  const library = useLibraryUi();
  const reducedMotion = usePrefersReducedMotion();
  const libraryReady = useLibraryWelcomeReady();
  // Read once: the logo lands when this screen opens, never again on a later render.
  const [from] = useState(() => (reducedMotion ? undefined : carried));
  const [landed, setLanded] = useState(from === undefined);
  const logoSlot = useRef<HTMLDivElement>(null);
  return (
    <Box
      sx={{
        ...COLUMN,
        position: "relative",
        gap: "18px",
        maxWidth: 420,
        ...(from && {
          "& > :not([data-testid='stage-empty-logo'])": {
            animation: `stageArrive ${STAGE_ARRIVAL.textFadeMs}ms ease ${STAGE_ARRIVAL.textDelayMs}ms both`,
          },
          "@keyframes stageArrive": { from: { opacity: 0, transform: "translateY(6px)" }, to: { opacity: 1, transform: "none" } },
        }),
      }}
    >
      <Box
        ref={logoSlot}
        data-testid="stage-empty-logo"
        style={landed ? undefined : { visibility: "hidden" }}
        sx={{ mb: "6px", display: "flex" }}
      >
        <RewindLogo size={EMPTY_LOGO} {...(from ? { variant: "animated" as const, startedAt: from.startedAt } : {})} />
      </Box>
      {from && !landed && (
        <CarriedLogoLanding from={from} target={logoSlot} size={EMPTY_LOGO} onLanded={() => setLanded(true)} />
      )}
      {disabled && library ? (
        <>
          <Heading title="No replay open" body="Choose a play in your Library or import replay files from Sources." />
          <GlowButton aria-keyshortcuts="Control+L" onClick={() => void library.enterLibrary()}>
            Open Library
          </GlowButton>
        </>
      ) : (
        <>
          <Heading
            title="No replay open"
            body={lazerOnly ? "Drop an .osr file anywhere in this window, or choose a file from your computer."
              : "Drop an .osr file anywhere in this window, or open one from your Replays folder."}
          />
          <GlowButton
            aria-label="Open replay"
            aria-keyshortcuts={shortcut}
            disabled={disabled}
            onClick={() => void open()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <svg width="16" height="14" viewBox="0 0 14 12" aria-hidden>
              <rect x="1" y="1" width="5" height="3" rx="0.8" fill={REWIND_COLORS.accentSoft} />
              <rect
                x="1"
                y="3"
                width="12"
                height="8"
                rx="1.2"
                fill="none"
                stroke={REWIND_COLORS.accentSoft}
                strokeWidth="1.4"
              />
            </svg>
            Open replay
            <Box component="span" sx={{ font: `500 12px ${REWIND_FONTS.mono}`, color: REWIND_COLORS.textSecondary }}>
              {shortcut}
            </Box>
          </GlowButton>
          <Box component="span" sx={{ fontSize: 12.5, color: REWIND_COLORS.textTertiary, textWrap: "pretty" }}>
            {lazerOnly ? "Install the matching beatmap in osu!lazer before opening the replay."
              : "In osu!, press F2 on a score or fail screen to send the replay here."}
          </Box>
          {library && <LibraryReadyLine ready={libraryReady} reducedMotion={reducedMotion} />}
        </>
      )}
    </Box>
  );
}

/** Opening the Library never depends on its welcome artwork or the size of the collection. */
function LibraryReadyLine({ ready, reducedMotion }: { ready: boolean; reducedMotion: boolean }) {
  const library = useLibraryUi();
  return (
    <Box
      component="button"
      type="button"
      aria-keyshortcuts="Control+L"
      onClick={() => void library?.enterLibrary()}
      onKeyDown={(event) => event.stopPropagation()}
      sx={{
        // Below the column rather than in it: the column is centred, so a new row would shift everything up.
        position: "absolute",
        top: "calc(100% + 10px)",
        left: 0,
        right: 0,
        mx: "auto",
        width: "fit-content",
        whiteSpace: "nowrap",
        display: "inline-flex",
        alignItems: "center",
        gap: "8px",
        p: "4px 8px",
        border: 0,
        borderRadius: "6px",
        background: "transparent",
        cursor: "pointer",
        font: `500 12.5px ${REWIND_FONTS.ui}`,
        color: REWIND_COLORS.accentSoft,
        "&:hover": { backgroundColor: "rgba(255,156,188,.08)" },
        "&:focus-visible": { outline: `2px solid ${REWIND_COLORS.accentSoft}`, outlineOffset: "2px" },
        ...(!reducedMotion && {
          animation: "stageLibraryReady 300ms ease both",
          "@keyframes stageLibraryReady": { from: { opacity: 0 }, to: { opacity: 1 } },
        }),
      }}
    >
      {ready && <Box component="span" aria-hidden="true" sx={{ width: 6, height: 6, borderRadius: "50%", backgroundColor: REWIND_COLORS.accent }} />}
      {ready ? "Your Library is ready" : "Open Library"}
      <Box component="span" sx={{ font: `500 12px ${REWIND_FONTS.mono}`, color: REWIND_COLORS.textSecondary }}>
        Ctrl+L
      </Box>
    </Box>
  );
}

function RowMark({ status }: { status: LoadStepRow["status"] }) {
  if (status === "done") {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <polyline
          points="2,6.5 5,9 10,3"
          style={{ fill: "none", stroke: REWIND_COLORS.judgement100, strokeWidth: 1.6 }}
        />
      </svg>
    );
  }
  if (status === "active") {
    return (
      <Box
        component="span"
        sx={{ width: 8, height: 8, borderRadius: "50%", boxShadow: `inset 0 0 0 1.5px ${REWIND_COLORS.textPrimary}` }}
      />
    );
  }
  return <Box component="span" sx={{ width: 4, height: 4, borderRadius: "50%", backgroundColor: "#6a675f" }} />;
}

const ROW_STYLE: Record<LoadStepRow["status"], { color: string; fontWeight: number }> = {
  done: { color: REWIND_COLORS.textSecondary, fontWeight: 400 },
  active: { color: REWIND_COLORS.textPrimary, fontWeight: 500 },
  pending: { color: REWIND_COLORS.textDim, fontWeight: 400 },
};

/** 7e: the replay is loading; the map's background shows blurred behind the steps once it is known. */
export function StageLoading({ state }: { state: ReplayLoadState }) {
  const [failedBackground, setFailedBackground] = useState<string | undefined>();
  const percent = Math.round(loadFraction(state) * 100);
  const background = state.backgroundUrl !== failedBackground ? state.backgroundUrl : undefined;
  return (
    <Box sx={{ position: "absolute", inset: 0, overflow: "hidden", display: "grid", placeItems: "center" }}>
      {background && (
        <Box
          component="img"
          alt=""
          src={background}
          onError={() => setFailedBackground(background)}
          sx={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            filter: "blur(18px) saturate(0.6)",
            transform: "scale(1.08)",
          }}
        />
      )}
      {/* Heavier than the mock's 0.72: the mock blurred an already dimmed capture, the app blurs the raw background. */}
      <Box data-testid="loading-veil" sx={{ position: "absolute", inset: 0, backgroundColor: "rgba(11,11,13,0.86)" }} />
      <Box sx={{ position: "relative", width: 300, display: "flex", flexDirection: "column", gap: "16px" }}>
        <Box sx={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <Box component="span" sx={{ font: `600 18px ${REWIND_FONTS.ui}`, color: REWIND_COLORS.textPrimary }}>
            Loading replay
          </Box>
          <Box
            role="progressbar"
            aria-label="Loading replay"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            sx={{ height: 2, backgroundColor: "rgba(255,255,255,0.13)" }}
          >
            <Box sx={{ width: `${percent}%`, height: 2, backgroundColor: REWIND_COLORS.textPrimary }} />
          </Box>
        </Box>
        <Box
          component="ol"
          sx={{ m: 0, p: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "9px" }}
        >
          {loadStepRows(state).map((row) => (
            <Box
              component="li"
              key={row.label}
              data-status={row.status}
              aria-current={row.status === "active" ? "step" : undefined}
              sx={{
                display: "grid",
                gridTemplateColumns: "14px minmax(0, 1fr)",
                alignItems: "center",
                gap: "10px",
                fontSize: 13,
                ...ROW_STYLE[row.status],
              }}
            >
              <Box component="span" sx={{ display: "grid", placeItems: "center" }}>
                <RowMark status={row.status} />
              </Box>
              {row.label}
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  );
}

/** 7f: the replay could not be loaded. */
export function StageError({ state }: { state: ReplayLoadState }) {
  const { open, disabled, lazerOnly } = useOpenReplay();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const pending = useRef(false);
  const retry = async () => {
    if (!state.retry || pending.current) return;
    pending.current = true;
    setRetrying(true);
    setRetryError(false);
    try {
      await state.retry();
    } catch {
      setRetryError(true);
    } finally {
      pending.current = false;
      setRetrying(false);
    }
  };
  const failure = state.failure;
  const notFound = failure?.kind === "beatmap-not-found";
  const beatmapUrl =
    failure?.kind === "beatmap-not-found" && failure.lookup === "found" ? failure.beatmapUrl : undefined;
  const title = notFound ? "Beatmap not found" : "Replay couldn't be loaded";
  let body: string | undefined;
  if (failure?.kind === "other") body = failure.message;
  else if (notFound && lazerOnly) body = "Check that osu!lazer is enabled in Library → Sources and install the matching beatmap in osu!lazer.";
  else if (beatmapUrl) body = "It isn't in your Songs folder.";
  else if (failure?.lookup === "unavailable") body = "It isn't in your Songs folder and Hindsight couldn't check online.";
  else if (failure) body = "It isn't in your Songs folder and couldn't be found online.";
  const openAnother = (Button: typeof GlowButton | typeof GhostButton) => (
    <Button disabled={disabled} onClick={() => void open()} onKeyDown={(event) => event.stopPropagation()}>
      Open another replay
    </Button>
  );
  return (
    <Box sx={{ ...COLUMN, gap: "22px", maxWidth: 440 }}>
      <RewindLogo variant="broken" size={104} />
      <Heading title={title} body={body} />
      <Box sx={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", justifyContent: "center" }}>
        {notFound && state.retry && (
          <GhostButton disabled={disabled || retrying} onClick={() => void retry()}>
            {retrying ? "Trying again…" : "Retry replay"}
          </GhostButton>
        )}
        {beatmapUrl ? (
          <>
            <GlowButton href={beatmapUrl}>
              Find beatmap on osu! web
              <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden>
                <path
                  d="M3 1.5 H9.5 V8 M9.5 1.5 L1.5 9.5"
                  style={{ fill: "none", stroke: REWIND_COLORS.accentSoft, strokeWidth: 1.5 }}
                />
              </svg>
            </GlowButton>
            {openAnother(GhostButton)}
          </>
        ) : (
          openAnother(GlowButton)
        )}
      </Box>
      {retryError && <Box role="alert">Couldn’t retry this replay. Open the file again.</Box>}
    </Box>
  );
}
