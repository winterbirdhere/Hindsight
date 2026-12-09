import { REWIND_COLORS as colors } from "./tokens";

export const comboNumberSx = {
  "--lib-combo-fc": "#f0a92e",
  "--lib-combo-pfc": `linear-gradient(90deg, ${colors.accentSoft}, ${colors.star} 35%, ${colors.judgement100} 65%, ${colors.judgement300})`,
  "& .lib-combo-number": { color: colors.textSecondary },
  "& .lib-combo-number[data-tier=fc]": { color: "var(--lib-combo-fc)" },
  "& .lib-combo-number[data-tier=pfc]": {
    backgroundImage: "var(--lib-combo-pfc)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
  },
  "@media (forced-colors: active)": {
    "& .lib-combo-number[data-tier=pfc]": { backgroundImage: "none", color: "CanvasText", textDecoration: "underline double" },
    "& .lib-combo-number[data-tier=fc]": { color: "CanvasText", textDecoration: "underline" },
  },
} as const;
