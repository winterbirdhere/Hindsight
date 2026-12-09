import { readFile } from "fs/promises";
import { join } from "path";

const SEPARATOR = " = ";

/**
 * The value of one key's line in the text of an osu! user config. `osuUserConfigParse` (libs/osu-local/utils) cannot
 * be used here: it splits a line on every `" = "` and keeps only the part before the second one, so it would cut a
 * skin named `a = b` to `a`. This reads the line the same way (comments skipped, key and value split at the first
 * `" = "`) but keeps the whole rest of the line.
 */
function configLine(text: string, key: string): string | undefined {
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (line.startsWith("#")) continue;
    const at = line.indexOf(SEPARATOR);
    if (at !== -1 && line.slice(0, at) === key) return line.slice(at + SEPARATOR.length);
  }
  return undefined;
}

/**
 * One key's trimmed value from `osu!.<userName>.cfg`, or undefined when the file or the line is missing or empty.
 * Only the asked key is returned: the file also holds a password line, which must never leave this function. Never
 * throws.
 */
async function readOsuConfigValue(osuFolder: string, userName: string, key: "Skin" | "Username"): Promise<string | undefined> {
  if (osuFolder.trim() === "" || userName.trim() === "") return undefined;
  try {
    const text = await readFile(join(osuFolder, `osu!.${userName}.cfg`), "utf8");
    const value = configLine(text, key)?.trim();
    return value ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The `Skin = …` value of `osu!.<userName>.cfg`, or undefined when the file or the line is missing or empty. */
export function readOsuSkinInUse(osuFolder: string, userName: string): Promise<string | undefined> {
  return readOsuConfigValue(osuFolder, userName, "Skin");
}

/** The `Username = …` value of `osu!.<userName>.cfg`: the osu! account last signed in, when osu! saved it. */
export function readOsuConfigUsername(osuFolder: string, userName: string): Promise<string | undefined> {
  return readOsuConfigValue(osuFolder, userName, "Username");
}
