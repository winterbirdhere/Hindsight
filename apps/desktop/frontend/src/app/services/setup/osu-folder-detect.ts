import { execFile } from "child_process";
import { dirname, join } from "path";
import { checkOsuFolder, osuFolderReady, type OsuFolderChecks } from "./osu-folder-checks";

/** The default value of a registry key, or undefined when it is missing. */
export type RegistryQuery = (key: string) => Promise<string | undefined>;

/**
 * File-type and protocol handlers that osu!stable registers, in the order they are tried. Installs differ in which
 * ones exist: on some PCs only `osustable.File.osz` is present, so several are read.
 */
export const OSU_REGISTRY_KEYS: readonly string[] = [
  "HKCR\\osustable.File.osz\\shell\\open\\command",
  "HKCR\\osu-stable.osz\\shell\\open\\command",
  "HKCR\\osu\\shell\\open\\command",
];

const REGISTRY_TIMEOUT_MS = 3000;

/**
 * `reg query <key> /ve` through Windows' own reg.exe, without a shell. The value name is localised, so the value is
 * taken from after its type on the same line. reg prints in the console code page: a non-ASCII path may not decode,
 * in which case its candidate simply fails the folder check. Never throws.
 */
export const queryRegistryDefault: RegistryQuery = (key) =>
  new Promise((resolve) => {
    if (process.platform !== "win32") {
      resolve(undefined);
      return;
    }
    try {
      execFile(
        "reg",
        ["query", key, "/ve"],
        { windowsHide: true, timeout: REGISTRY_TIMEOUT_MS },
        (error, stdout) => {
          if (error) {
            resolve(undefined);
            return;
          }
          const match = /REG_(?:EXPAND_)?SZ[ \t]+(.*)$/m.exec(String(stdout));
          const value = match?.[1].trim();
          resolve(value ? value : undefined);
        },
      );
    } catch {
      resolve(undefined);
    }
  });

/** The folder of the first quoted `osu!.exe` path in a shell command. */
export function osuFolderFromCommand(command: string): string | undefined {
  for (const match of command.matchAll(/"([^"]+)"/g)) {
    const path = match[1];
    if (/(^|[\\/])osu!\.exe$/i.test(path)) return dirname(path);
  }
  return undefined;
}

export interface DetectDeps {
  queryRegistry?: RegistryQuery;
  /** Defaults to `%LOCALAPPDATA%`. */
  localAppData?: string;
  check?: typeof checkOsuFolder;
}

/** Possible osu!stable folders: registry handlers in key order, then `%LOCALAPPDATA%\osu!`, compared case-insensitively. */
export async function osuFolderCandidates(deps: DetectDeps = {}): Promise<string[]> {
  // The build replaces a plain `process.env` with its own constants, which have no LOCALAPPDATA.
  const queryRegistry = deps.queryRegistry ?? queryRegistryDefault;
  const localAppData = "localAppData" in deps ? deps.localAppData : globalThis.process.env.LOCALAPPDATA;
  const found: string[] = [];
  const add = (folder: string | undefined) => {
    if (!folder) return;
    if (!found.some((known) => known.toLowerCase() === folder.toLowerCase())) found.push(folder);
  };
  for (const key of OSU_REGISTRY_KEYS) {
    let command: string | undefined;
    try {
      command = await queryRegistry(key);
    } catch {
      command = undefined;
    }
    if (command) add(osuFolderFromCommand(command));
  }
  if (localAppData) add(join(localAppData, "osu!"));
  return found;
}

/** The first candidate that passes the setup checks, checked one at a time; undefined when none does. Never throws. */
export async function detectOsuFolder(
  userName: string,
  deps: DetectDeps = {},
): Promise<{ folder: string; checks: OsuFolderChecks } | undefined> {
  const check = deps.check ?? checkOsuFolder;
  for (const folder of await osuFolderCandidates(deps)) {
    let checks: OsuFolderChecks;
    try {
      checks = await check(folder, userName);
    } catch {
      continue;
    }
    if (osuFolderReady(checks)) return { folder, checks };
  }
  return undefined;
}
