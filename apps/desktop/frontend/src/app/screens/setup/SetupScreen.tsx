import * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Box } from "@mui/material";
import username from "username";
import { useNavigate } from "react-router-dom";
import { frontendAPI } from "../../api";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { REWIND_COLORS, REWIND_FOCUS_RING, REWIND_FONTS } from "../../styles/tokens";
import { checkOsuFolder, OsuFolderChecks, osuFolderReady } from "../../services/setup/osu-folder-checks";
import { detectOsuFolder } from "../../services/setup/osu-folder-detect";
import { readOsuFolderSummary, type OsuFolderSummary } from "../../services/setup/osu-folder-summary";
import { readSplashLogo } from "../splash/splash-logo-handoff";
import { SetupBackdrop } from "./SetupBackdrop";
import { SetupHelp } from "./SetupHelp";
import { SetupResultRows } from "./SetupResultRows";
import { GLIDE_MS, SetupWelcomeLogo } from "./SetupWelcomeLogo";

const CHECK_DELAY_MS = 200;
/** Without a splash hand-off the logo plays its intro in place; the words follow shortly after. */
const CONTENT_DELAY_MS = 200;
const CONTENT_STAGGER_MS = 70;
const FORM_WIDTH = 480;
/** Let's go: the ring bursts and the form drops away for this long, then the Library takes over the logo. */
export const SETUP_EXIT_MS = 280;
/** Let's go opens the main screen; the Library waits there until the player opens it. */
export const VIEWER_ROUTE = "/app/analyzer";

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)")?.matches === true;

interface CheckResult {
  path: string;
  checks: OsuFolderChecks;
}

interface SummaryResult {
  path: string;
  summary: OsuFolderSummary;
}

/** "found": detection filled in the field; "missing": it found nothing; "off": still looking, or the player took over. */
type Detection = "off" | "found" | "missing";

async function userNameOrEmpty(): Promise<string> {
  try {
    return (await username()) ?? "";
  } catch {
    return "";
  }
}

/**
 * Fades a block up into place once the logo has landed; no movement under reduced motion. Leaving, it fades and drops
 * away instead (reduced motion never leaves: it navigates at once).
 */
const contentIn = (delayMs: number, leaving = false) => leaving ? {
  animation: `setupContentOut ${SETUP_EXIT_MS}ms ease-in forwards`,
  "@keyframes setupContentOut": {
    from: { opacity: 1, transform: "none" },
    to: { opacity: 0, transform: "translateY(12px)" },
  },
} : ({
  animation: `setupContentIn 400ms ease-out ${delayMs}ms both`,
  "@keyframes setupContentIn": {
    from: { opacity: 0, transform: "translateY(8px)" },
    to: { opacity: 1, transform: "none" },
  },
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
});

export function SetupScreen() {
  const [path, setPath] = useState("");
  const [result, setResult] = useState<CheckResult | null>(null);
  const [summary, setSummary] = useState<SummaryResult | null>(null);
  const [detection, setDetection] = useState<Detection>("off");
  const [helpOpen, setHelpOpen] = useState(false);
  const [reducedMotion] = useState(prefersReducedMotion);
  const [leaving, setLeaving] = useState(false);
  // A second Let's go or Enter during the exit must not save or navigate again.
  const leavingNow = useRef(false);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(exitTimer.current), []);
  // Read once: the splash's logo is only offered for a moment after it leaves.
  const [handoff] = useState(() => readSplashLogo());
  const helpButton = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const analyzer = useAnalysisApp();
  // Every text change and every started check takes a new number; only the newest check may publish its result,
  // and only its summary may follow it.
  const newest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  // Set by the first edit or Browse: detection must never overwrite what the player entered.
  const edited = useRef(false);

  const loadSummary = useCallback(async (request: number, candidate: string, checks: OsuFolderChecks, user: string) => {
    if (!checks.songs && !checks.replays) return;
    const next = await readOsuFolderSummary(candidate, checks, user);
    if (mounted.current && request === newest.current) setSummary({ path: candidate, summary: next });
  }, []);

  const runCheck = useCallback(
    async (candidate: string) => {
      const request = ++newest.current;
      const user = await userNameOrEmpty();
      const checks = await checkOsuFolder(candidate, user);
      if (!mounted.current || request !== newest.current) return;
      setResult({ path: candidate, checks });
      await loadSummary(request, candidate, checks, user);
    },
    [loadSummary],
  );

  const changePath = useCallback(
    (next: string, immediately: boolean) => {
      if (!mounted.current) return;
      edited.current = true;
      setDetection("off");
      clearTimeout(timer.current);
      timer.current = undefined;
      ++newest.current;
      setPath(next);
      setResult(null);
      setSummary(null);
      // Only the trimmed text is ever checked or saved; the field keeps what the user typed.
      const candidate = next.trim();
      if (candidate === "") return;
      if (immediately) void runCheck(candidate);
      else timer.current = setTimeout(() => void runCheck(candidate), CHECK_DELAY_MS);
    },
    [runCheck],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  // Look for osu! in the background; the screen never waits for it.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const user = await userNameOrEmpty();
      if (cancelled || edited.current) return;
      const found = await detectOsuFolder(user).catch(() => undefined);
      if (cancelled || !mounted.current || edited.current) return;
      if (!found) {
        setDetection("missing");
        return;
      }
      const request = ++newest.current;
      setPath(found.folder);
      setResult({ path: found.folder, checks: found.checks });
      setDetection("found");
      await loadSummary(request, found.folder, found.checks, user);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadSummary]);

  const browse = useCallback(() => {
    void frontendAPI.selectDirectory(path.trim()).then((selected: string | null) => {
      if (selected !== null) changePath(selected, true);
    });
  }, [changePath, path]);

  const trimmedPath = path.trim();
  const current = result !== null && result.path === trimmedPath ? result.checks : null;
  const currentSummary = summary !== null && summary.path === trimmedPath ? summary.summary : undefined;
  const ready = current !== null && osuFolderReady(current);
  const invalid = current !== null && !ready;
  const playerName = ready ? currentSummary?.playerName?.trim() : undefined;

  const confirm = useCallback(() => {
    if (!ready || leavingNow.current) return;
    leavingNow.current = true;
    analyzer.osuFolderService.setOsuFolder(trimmedPath);
    if (reducedMotion) {
      navigate(VIEWER_ROUTE);
      return;
    }
    setLeaving(true);
    exitTimer.current = setTimeout(() => navigate(VIEWER_ROUTE), SETUP_EXIT_MS);
  }, [analyzer.osuFolderService, navigate, trimmedPath, ready, reducedMotion]);

  const contentStart = handoff ? GLIDE_MS : CONTENT_DELAY_MS;
  const statusLine =
    detection === "found"
      ? "Found your osu! folder."
      : detection === "missing"
        ? "Couldn't find osu! automatically. Choose its folder."
        : "";

  return (
    <Box
      onKeyDown={(event: React.KeyboardEvent) => {
        if (event.key === "Escape" && helpOpen) {
          event.preventDefault();
          setHelpOpen(false);
          helpButton.current?.focus();
        }
      }}
      sx={{
        position: "relative",
        height: "100vh",
        boxSizing: "border-box",
        overflowY: "auto",
        background: [
          "radial-gradient(circle at 50% 34%, rgba(255,122,160,.13), transparent 34%)",
          "radial-gradient(circle at 50% 120%, rgba(90,120,255,.08), transparent 50%)",
          REWIND_COLORS.stage,
        ].join(", "),
        color: REWIND_COLORS.textPrimary,
        fontFamily: REWIND_FONTS.ui,
        fontSize: 13,
        lineHeight: 1.4,
      }}
    >
      <SetupBackdrop />
      <Box
        sx={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          p: "70px 24px 40px",
        }}
      >
        <SetupWelcomeLogo handoff={handoff} leaving={leaving} />

        <Box
          component="h1"
          sx={{
            m: "34px 0 8px",
            fontSize: 30,
            fontWeight: 600,
            lineHeight: 1.2,
            letterSpacing: "-0.03em",
            textAlign: "center",
            ...contentIn(contentStart, leaving),
          }}
        >
          {playerName ? `Welcome, ${playerName}` : "Welcome to Hindsight"}
        </Box>
        <Box
          component="p"
          sx={{
            m: "0 0 26px",
            fontSize: 14,
            color: REWIND_COLORS.textTertiary,
            textAlign: "center",
            ...contentIn(contentStart + CONTENT_STAGGER_MS, leaving),
          }}
        >
          {ready ? "Your replays, played back and explained." : "Let's find your osu! folder first."}
        </Box>

        <Box sx={{ width: "100%", maxWidth: FORM_WIDTH, ...contentIn(contentStart + 2 * CONTENT_STAGGER_MS, leaving) }}>
          {/* The line's space is always kept so the form doesn't jump when detection answers. */}
          <Box
            aria-live="polite"
            sx={{ m: "0 0 10px", minHeight: "18px", fontSize: 13, color: REWIND_COLORS.textTertiary }}
          >
            {statusLine}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Box
              component="input"
              type="text"
              aria-label="osu! folder"
              aria-invalid={invalid ? "true" : undefined}
              placeholder="Choose your osu! folder"
              spellCheck={false}
              autoComplete="off"
              value={path}
              onChange={(event: React.ChangeEvent<HTMLInputElement>) => changePath(event.target.value, false)}
              onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === "Enter") confirm();
              }}
              sx={{
                flex: 1,
                minWidth: 0,
                height: 38,
                boxSizing: "border-box",
                p: "0 12px",
                border: 0,
                borderRadius: "6px",
                outline: "none",
                bgcolor: REWIND_COLORS.inset,
                boxShadow: `inset 0 0 0 1px ${invalid ? REWIND_COLORS.judgementMiss : "rgba(255,255,255,0.14)"}`,
                color: REWIND_COLORS.textPrimary,
                fontFamily: REWIND_FONTS.ui,
                fontSize: 13.5,
                textOverflow: "ellipsis",
                "&::placeholder": { color: REWIND_COLORS.textDim, opacity: 1 },
                "&:focus": {
                  boxShadow: `inset 0 0 0 1px ${invalid ? REWIND_COLORS.judgementMiss : "rgba(255,255,255,0.36)"}`,
                },
              }}
            />
            <Box
              component="button"
              type="button"
              onClick={browse}
              sx={{
                height: 38,
                p: "0 14px",
                border: 0,
                borderRadius: "6px",
                cursor: "pointer",
                whiteSpace: "nowrap",
                bgcolor: REWIND_COLORS.control,
                boxShadow: REWIND_COLORS.controlEdge,
                color: REWIND_COLORS.textBright,
                fontFamily: REWIND_FONTS.ui,
                fontSize: 13,
                fontWeight: 500,
                "&:hover": { bgcolor: REWIND_COLORS.controlActive, color: REWIND_COLORS.white },
                "&:focus-visible": REWIND_FOCUS_RING,
              }}
            >
              Browse…
            </Box>
          </Box>

          {/* Always mounted so assistive technology announces the rows when they appear. */}
          <Box role="status">{current !== null && <SetupResultRows checks={current} summary={currentSummary} />}</Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: "12px", mt: "24px" }}>
            <Box
              component="button"
              type="button"
              ref={helpButton}
              aria-expanded={helpOpen}
              aria-controls={helpOpen ? "setup-help" : undefined}
              onClick={() => setHelpOpen((open) => !open)}
              sx={{
                p: 0,
                border: 0,
                background: "none",
                cursor: "pointer",
                fontFamily: REWIND_FONTS.ui,
                fontSize: 13,
                color: REWIND_COLORS.accentSoft,
                textDecoration: "none",
                "&:hover": { color: REWIND_COLORS.white, textDecoration: "underline" },
                "&:focus-visible": REWIND_FOCUS_RING,
              }}
            >
              Setup help
            </Box>
            <Box sx={{ flex: 1 }} />
            <Box
              component="button"
              type="button"
              disabled={!ready}
              onClick={confirm}
              sx={{
                height: 38,
                p: "0 18px",
                border: 0,
                borderRadius: "6px",
                cursor: "pointer",
                whiteSpace: "nowrap",
                bgcolor: "#f2f1ee",
                color: "#17181c",
                fontFamily: REWIND_FONTS.ui,
                fontSize: 14,
                fontWeight: 600,
                transition: "background-color .15s, box-shadow .3s",
                "&:hover:not(:disabled)": { bgcolor: REWIND_COLORS.white, boxShadow: "0 0 0 5px rgba(255,255,255,.06)" },
                "&:focus-visible": REWIND_FOCUS_RING,
                "&:disabled": { bgcolor: "#25262c", color: REWIND_COLORS.textQuaternary, cursor: "default" },
              }}
            >
              Let&apos;s go
            </Box>
          </Box>
          {helpOpen && (
            <Box sx={{ mt: "18px" }}>
              <SetupHelp />
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  );
}
