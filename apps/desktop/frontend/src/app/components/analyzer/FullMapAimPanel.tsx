import { Box } from "@mui/material";
import { useId, useMemo } from "react";
import type { FullMapAimPoint, FullMapAimScatter } from "../../services/analysis/full-map-aim-scatter";
import { REWIND_COLORS } from "../../styles/tokens";
import { FullMapCursorHead } from "./FullMapCursorHead";
import { finite } from "./full-map-format";
import {
  FULL_MAP_HEAD_HEIGHT,
  fullMapPanel,
  fullMapPanelHead,
  fullMapSectionLabel,
  inSmallWindow,
} from "./full-map-styles";

/** The room the plot has around the circle's edge (radius 1), so a hit a little outside it still shows. */
const VIEW_EXTENT = 1.35;
const VIEW_BOX = `${-VIEW_EXTENT} ${-VIEW_EXTENT} ${VIEW_EXTENT * 2} ${VIEW_EXTENT * 2}`;
const DOT_RADIUS = 0.022;
/** A missed note's ring is a little larger than a hit's dot, and an outline so it never hides what is under it. */
const RING_RADIUS = 0.05;
/** A ring is drawn no further out than this, along its own direction: past it the cursor was simply elsewhere. */
const RING_MAX_DISTANCE = 1.3;
/** A mean under half a percent of a radius is on neither side. */
const MEAN_MIN_PERCENT = 0.5;

const HEAD_GAP = 12;
const KEY_GAP = 6;
const KEY_LINE_HEIGHT = 18.2; // 13px type at the page's 1.4 line height.
const PLOT_SIDE = `clamp(180px, calc(100cqh - ${FULL_MAP_HEAD_HEIGHT + HEAD_GAP + KEY_LINE_HEIGHT + KEY_GAP}px), 280px)`;
/** The plot's side where the band stacks and has no height of its own. */
const SMALL_WINDOW_PLOT_SIDE = 280;

// Drawn in this order: the best hits first, so the rarer 100s and 50s are not buried.
const VERDICTS = [
  { verdict: "GREAT", label: "300", color: REWIND_COLORS.judgement300 },
  { verdict: "OK", label: "100", color: REWIND_COLORS.judgement100 },
  { verdict: "MEH", label: "50", color: REWIND_COLORS.judgement50 },
] as const;

const AIM_KEY = [...VERDICTS, { label: "Miss", color: REWIND_COLORS.judgementMiss }];

function AimKey() {
  return (
    <Box
      data-testid="aim-key"
      sx={{
        display: "flex",
        justifyContent: "center",
        gap: "12px",
        mt: `${KEY_GAP}px`,
        fontSize: 13,
        lineHeight: `${KEY_LINE_HEIGHT}px`,
        color: REWIND_COLORS.textTertiary,
        whiteSpace: "nowrap",
      }}
    >
      {AIM_KEY.map(({ label, color }) => {
        const ring = label === "Miss";
        return (
          <span key={label}>
            <Box
              component="i"
              aria-hidden="true"
              sx={{
                display: "inline-block",
                width: ring ? 8 : 7,
                height: ring ? 8 : 7,
                boxSizing: "border-box",
                borderRadius: "50%",
                mr: "5px",
                verticalAlign: ring ? 0 : "1px",
                backgroundColor: ring ? "transparent" : color,
                border: ring ? `1.5px solid ${color}` : undefined,
              }}
            />
            {label}
          </span>
        );
      })}
    </Box>
  );
}

/** A circle as two arcs, drawn from its left point. */
const circleArcs = (radius: number) =>
  `a${radius} ${radius} 0 1 0 ${radius * 2} 0a${radius} ${radius} 0 1 0 ${-radius * 2} 0`;
const RING_ARCS = circleArcs(RING_RADIUS);

/** One path of small discs, a subpath each. Built with a loop: a spread of ten thousand points would overflow the stack. */
function dotsPath(points: readonly FullMapAimPoint[], radius: number): string {
  const arcs = circleArcs(radius);
  const parts: string[] = [];
  for (const point of points) parts.push(`M${(point.x - radius).toFixed(3)} ${point.y.toFixed(3)}${arcs}`);
  return parts.join("");
}

type MissPoint = FullMapAimScatter["misses"][number];

/** One path of rings, a subpath each. A ring past the clamp keeps its direction and sits at the clamp. */
function ringsPath(misses: readonly MissPoint[]): string {
  const parts: string[] = [];
  for (const miss of misses) {
    const distance = Math.hypot(miss.x, miss.y);
    const scale = distance > RING_MAX_DISTANCE ? RING_MAX_DISTANCE / distance : 1;
    parts.push(`M${(miss.x * scale - RING_RADIUS).toFixed(3)} ${(miss.y * scale).toFixed(3)}${RING_ARCS}`);
  }
  return parts.join("");
}

/** The mean's position in the plot description: along the movement first, then across it. */
function meanClause(mean: { x: number; y: number }): string {
  const along =
    Math.abs(mean.x) * 100 >= MEAN_MIN_PERCENT
      ? { percent: Math.round(Math.abs(mean.x) * 100), side: mean.x > 0 ? "ahead" : "behind" }
      : null;
  const across =
    Math.abs(mean.y) * 100 >= MEAN_MIN_PERCENT
      ? { percent: Math.round(Math.abs(mean.y) * 100), side: mean.y > 0 ? "right" : "left" }
      : null;
  const parts = [along, across]
    .filter((part): part is NonNullable<typeof part> => part !== null)
    // Only the first figure says what it is a percentage of.
    .map((part, index) =>
      index === 0 ? `${part.percent}% of a radius ${part.side}` : `${part.percent}% ${part.side}`,
    );
  return parts.length ? `mean ${parts.join(" and ")} of the path` : "mean at the centre";
}

/** The misses with the cursor on the note (a radius or less from the centre, before any clamp) and off it. */
function missClause(misses: readonly MissPoint[]): string {
  if (misses.length === 0) return "";
  const on = misses.filter((miss) => Math.hypot(miss.x, miss.y) <= 1).length;
  return `, ${misses.length} ${misses.length === 1 ? "miss" : "misses"}: ${on} with the cursor on the note, ${
    misses.length - on
  } off it`;
}

function accessibleName(
  count: number,
  mean: FullMapAimScatter["mean"],
  misses: readonly MissPoint[],
  { omittedCount, omittedMissCount }: FullMapAimScatter,
): string {
  const hits = `${count} ${count === 1 ? "hit" : "hits"} around the circle's centre`;
  const sentences = [
    `Aim: ${hits}${mean ? `, ${meanClause(mean)}` : ""}${missClause(misses)}.`,
    "Offsets are turned so the movement into each note runs left to right.",
  ];
  if (misses.length || omittedMissCount) {
    sentences.push("Rings show where the cursor was when each missed note was due.");
  }
  if (omittedMissCount) {
    sentences.push(`${omittedMissCount} ${omittedMissCount === 1 ? "miss" : "misses"} could not be placed.`);
  }
  if (omittedCount) {
    const phrase = omittedCount === 1 ? "hit without a direction is" : "hits without a direction are";
    sentences.push(`${omittedCount} ${phrase} left out.`);
  }
  return sentences.join(" ");
}

/**
 * Every successful circle / slider-head hit at the cursor's place on its circle, turned so the movement runs to the
 * right, and a ring for every missed note at the cursor's place when it was due. It must sit inside a size container
 * (`container-type: size`), which sizes the square: the plot's side is `100cqh` less the panel's own parts.
 */
export function FullMapAimPanel({ aim }: { aim: FullMapAimScatter }) {
  const gradientId = useId();
  const { points } = aim;
  // A mean that is not a number is neither drawn nor named.
  const mean = aim.mean && finite(aim.mean.x) && finite(aim.mean.y) ? aim.mean : null;
  // A point that is not a number would put `NaN` into the path and spoil every dot after it.
  const dots = useMemo(() => {
    const drawable = points.filter((point) => finite(point.x) && finite(point.y));
    return VERDICTS.map(({ verdict, color }) => {
      const ofVerdict = drawable.filter((point) => point.verdict === verdict);
      const radius = verdict === "GREAT" ? DOT_RADIUS : DOT_RADIUS * 1.2;
      return { verdict, color, count: ofVerdict.length, d: dotsPath(ofVerdict, radius) };
    });
  }, [points]);
  const drawnCount = dots.reduce((total, dot) => total + dot.count, 0);
  const rings = useMemo(() => aim.misses.filter((miss) => finite(miss.x) && finite(miss.y)), [aim.misses]);
  // No hit to draw: a bare circle would read as perfect aim, and rings alone as aim evidence they are not.
  const drawable = aim.available && drawnCount > 0;
  return (
    <Box
      component="section"
      aria-label="Aim"
      sx={{ ...fullMapPanel, width: "min-content", ...inSmallWindow({ width: "auto" }) }}
    >
      <Box sx={{ ...fullMapPanelHead, mb: `${HEAD_GAP}px` }}>
        <Box component="h2" sx={{ ...fullMapSectionLabel, m: 0 }}>
          Aim
        </Box>
      </Box>
      {drawable ? (
        <Box sx={{ flex: "1 1 0", minHeight: 0, display: "grid", placeItems: "center", ...inSmallWindow({ flex: "none" }) }}>
          <Box
            data-testid="aim-plot"
            sx={{
              position: "relative",
              width: PLOT_SIDE,
              height: PLOT_SIDE,
              ...inSmallWindow({ width: SMALL_WINDOW_PLOT_SIDE, height: SMALL_WINDOW_PLOT_SIDE }),
            }}
          >
            <svg
              role="img"
              aria-label={accessibleName(drawnCount, mean, rings, aim)}
              viewBox={VIEW_BOX}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                display: "block",
                overflow: "visible",
              }}
            >
              <defs>
                <radialGradient id={gradientId} cx={0.45} cy={0.3} r={0.8}>
                  <stop offset={0} stopColor="#2e3039" />
                  <stop offset={1} stopColor="#0c0d10" />
                </radialGradient>
              </defs>
              <circle r={1} fill={`url(#${gradientId})`} fillOpacity={0.92} />
              {[0.89, 0.52].map((radius) => (
                <circle
                  key={radius}
                  r={radius}
                  fill="none"
                  stroke={REWIND_COLORS.hairlineSoft}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path d="M-1 0H1M0 -1V1" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <circle r={1} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
              {dots.map((dot) => (
                <path
                  key={dot.verdict}
                  data-testid={`aim-dots-${dot.verdict}`}
                  data-count={dot.count}
                  d={dot.d}
                  fill={dot.color}
                  fillOpacity={dot.verdict === "GREAT" ? 0.78 : 1}
                />
              ))}
              {rings.length > 0 ? (
                <path
                  data-testid="aim-misses"
                  data-count={rings.length}
                  d={ringsPath(rings)}
                  fill="none"
                  stroke={REWIND_COLORS.judgementMiss}
                  strokeWidth={1.6}
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {mean && <FullMapCursorHead testId="aim-mean" cx={mean.x} cy={mean.y} r={0.038} />}
            </svg>
          </Box>
        </Box>
      ) : (
        <Box role="status" sx={{ alignSelf: "center", maxWidth: 240, color: REWIND_COLORS.textTertiary }}>
          {aim.available
            ? "No hit had usable cursor evidence."
            : (aim.unavailableReason ?? "Aim positions are unavailable.")}
        </Box>
      )}
      {drawable && <AimKey />}
    </Box>
  );
}
