import { useId } from "react";
import { REWIND_COLORS } from "../../styles/tokens";

/** The Hindsight cursor, drawn in the plot's coordinate system. */
export function FullMapCursorHead({ cx, cy, r, testId }: { cx: number; cy: number; r: number; testId?: string }) {
  const filterId = useId();
  return (
    <g data-testid={testId}>
      <defs>
        <filter id={filterId} x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation={r * 0.7} />
        </filter>
      </defs>
      <circle cx={cx} cy={cy} r={r * 1.7} fill={REWIND_COLORS.accentGlow} opacity={0.7} filter={`url(#${filterId})`} />
      <circle cx={cx} cy={cy} r={r} fill="#fff" stroke="#ffb3c9" strokeWidth={r * 0.42} />
    </g>
  );
}
