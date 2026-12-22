import { Box } from "@mui/material";
import { REWIND_COLORS, REWIND_FONTS } from "../../styles/tokens";

/** A play's letter: A filled, B outlined, the same as the split stage's label. */
export function LetterChip({ letter, filled }: { letter: "A" | "B"; filled: boolean }) {
  return (
    <Box
      component="span"
      sx={{
        flex: "none",
        display: "inline-grid",
        placeItems: "center",
        width: 18,
        height: 18,
        borderRadius: "4px",
        fontFamily: REWIND_FONTS.ui,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1,
        color: REWIND_COLORS.textPrimary,
        backgroundColor: filled ? REWIND_COLORS.controlActive : "transparent",
        boxShadow: filled ? "none" : "inset 0 0 0 1px rgba(255,255,255,0.32)",
      }}
    >
      {letter}
    </Box>
  );
}
