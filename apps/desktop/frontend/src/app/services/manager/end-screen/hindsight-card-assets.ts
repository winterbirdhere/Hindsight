import { DAYCORE_BADGE_ICON, FULL_MAP_MOD_ICONS, type FullMapModIconKey } from "../../../../assets/full-map-mod-icons";
import { legacyModDisplayAcronyms } from "../../../model/replay-mod-acronyms";
import { REWIND_TABULAR_FAMILY } from "../../../styles/tokens";

export const CARD_NUMERIC_FAMILY = REWIND_TABULAR_FAMILY;
const acronyms = new Map<string, FullMapModIconKey>([
  ["CL", "CLASSIC"],
  ["DA", "DIFFICULTY_ADJUST"],
  ["V2", "SCORE_V2"],
]);
for (const key of Object.keys(FULL_MAP_MOD_ICONS) as FullMapModIconKey[]) {
  if (key !== "CLASSIC" && key !== "DIFFICULTY_ADJUST") acronyms.set(legacyModDisplayAcronyms([key])[0], key);
}

export function cardModIconUrl(acronym: string): string | undefined {
  if (acronym === "DC") return DAYCORE_BADGE_ICON;
  const key = acronyms.get(acronym);
  return key && FULL_MAP_MOD_ICONS[key];
}

/** CSS registers the same bundled Geist faces with tabular-number metrics for Canvas. */
async function prepareTabularFaces(fonts: FontFaceSet) {
  const loaded = await Promise.all(
    [300, 600].map((weight) => fonts.load(`${weight} 16px "${CARD_NUMERIC_FAMILY}"`, "0123456789")),
  );
  if (loaded.some((faces) => !faces.length))
    throw new Error("Hindsight's interface fonts are not loaded, so the end screen cannot be exported.");
}

/** Prepare application-owned artwork once per export. The drawing loop does no asynchronous image work. */
export async function prepareCardAssets(mods: readonly string[]) {
  const images = new Map<string, HTMLImageElement>();
  await Promise.all([
    prepareTabularFaces(document.fonts),
    ...Array.from(new Set(mods), async (mod) => {
      const url = cardModIconUrl(mod);
      if (!url) return;
      const image = new Image();
      image.src = url;
      await image.decode();
      images.set(mod, image);
    }),
  ]);
  return { modIcon: (acronym: string) => images.get(acronym) };
}
