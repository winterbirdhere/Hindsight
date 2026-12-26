import { Box } from "@mui/material";
import { REWIND_COLORS } from "../../styles/tokens";

/**
 * Marks the way to Settings → General while a newer version is unseen. Its button's title says why. The position is
 * inside that button, which MUI already makes the containing block.
 */
export function UpdateDot(position: { top: number; left?: number; right?: number }) {
  return (
    <Box
      component="span"
      aria-hidden="true"
      data-update-dot=""
      sx={{
        position: "absolute",
        ...position,
        width: 6,
        height: 6,
        borderRadius: "50%",
        backgroundColor: REWIND_COLORS.accent,
        pointerEvents: "none",
      }}
    />
  );
}
