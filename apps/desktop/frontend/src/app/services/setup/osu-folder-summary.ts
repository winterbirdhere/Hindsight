import { open, readdir, stat } from "fs/promises";
import { join } from "path";
import { readReplayHeader } from "@rewind/osu-local/osr-reader/header";
import { osuFolderReady, type OsuFolderChecks } from "./osu-folder-checks";
import { readOsuConfigUsername, readOsuSkinInUse } from "./osu-skin-in-use";

/** The start of `osu!.db`: how many beatmap folders (sets) osu! knows, and the player name it saved, often empty. */
export interface OsuDbHeader {
  beatmapSets: number;
  playerName: string;
}

/** What the setup screen shows about a folder. A field is missing when its check failed or it couldn't be read. */
export interface OsuFolderSummary {
  beatmapSets?: number;
  replays?: number;
  skin?: string;
  playerName?: string;
}

const HEADER_BYTES = 512;
const NEWEST_REPLAYS = 20;
const STAT_BATCH = 32;

/**
 * Reads only the first bytes of `osu!.db`: int32 version, int32 folder count, a byte, an int64, then the player name
 * as an osu! string (`0x00` for none, or `0x0b`, a ULEB128 length and UTF-8). Undefined when the file is missing or
 * too short. Never throws.
 */
export async function readOsuDbHeader(osuFolder: string): Promise<OsuDbHeader | undefined> {
  let bytes: Buffer;
  try {
    const file = await open(join(osuFolder, "osu!.db"), "r");
    try {
      const buffer = Buffer.alloc(HEADER_BYTES);
      const { bytesRead } = await file.read(buffer, 0, HEADER_BYTES, 0);
      bytes = buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
  const NAME_AT = 4 + 4 + 1 + 8;
  if (bytes.length <= NAME_AT) return undefined;
  const beatmapSets = bytes.readInt32LE(4);
  if (beatmapSets < 0) return undefined;
  const marker = bytes[NAME_AT];
  if (marker === 0x00) return { beatmapSets, playerName: "" };
  if (marker !== 0x0b) return undefined;
  let offset = NAME_AT + 1;
  let length = 0;
  let shift = 0;
  for (;;) {
    if (offset >= bytes.length || shift > 28) return undefined;
    const byte = bytes[offset++];
    length |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  if (offset + length > bytes.length) return undefined;
  return { beatmapSets, playerName: bytes.toString("utf8", offset, offset + length) };
}

async function replayFileNames(replaysFolder: string): Promise<string[] | undefined> {
  try {
    const entries = await readdir(replaysFolder, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && /\.osr$/i.test(entry.name)).map((entry) => entry.name);
  } catch {
    return undefined;
  }
}

/** The number of `.osr` files directly in the folder, or undefined when it can't be listed. Never throws. */
export async function countReplayFiles(replaysFolder: string): Promise<number | undefined> {
  return (await replayFileNames(replaysFolder))?.length;
}

/**
 * The player name on most of the newest replays (by modified time): a name wins when it is on at least half of the
 * headers that could be read; on a tie, the name with the newer replay. Undefined when no name qualifies. Never throws.
 */
export async function mostFrequentReplayPlayer(replaysFolder: string, newest = NEWEST_REPLAYS): Promise<string | undefined> {
  const names = await replayFileNames(replaysFolder);
  if (!names || names.length === 0) return undefined;

  const timed: { path: string; time: number }[] = [];
  for (let start = 0; start < names.length; start += STAT_BATCH) {
    const batch = names.slice(start, start + STAT_BATCH);
    const stats = await Promise.all(
      batch.map(async (name) => {
        const path = join(replaysFolder, name);
        try {
          return { path, time: (await stat(path)).mtimeMs };
        } catch {
          return undefined;
        }
      }),
    );
    for (const entry of stats) if (entry) timed.push(entry);
  }
  timed.sort((a, b) => b.time - a.time);

  const players: string[] = [];
  for (const { path } of timed.slice(0, newest)) {
    try {
      const player = (await readReplayHeader(path)).player?.trim();
      if (player) players.push(player);
    } catch {
      // An unreadable header neither counts for nor against a name.
    }
  }
  if (players.length === 0) return undefined;

  // Map keeps first-insertion order, and players runs newest first, so the first name with the top count wins a tie.
  const counts = new Map<string, number>();
  for (const player of players) counts.set(player, (counts.get(player) ?? 0) + 1);
  let winner: string | undefined;
  let best = 0;
  for (const [player, count] of counts) {
    if (count > best) {
      winner = player;
      best = count;
    }
  }
  return winner !== undefined && best * 2 >= players.length ? winner : undefined;
}

const settle = async <T>(read: () => Promise<T | undefined>): Promise<T | undefined> => {
  try {
    return await read();
  } catch {
    return undefined;
  }
};

/**
 * Counts only for checks that passed; the skin and the player's name only for a ready folder. The name is the first
 * non-empty of: the cfg Username, the osu!.db name, the most frequent recent replay player. Each field is read on its
 * own; one that fails is left out. Never rejects.
 */
export async function readOsuFolderSummary(osuFolder: string, checks: OsuFolderChecks, userName: string): Promise<OsuFolderSummary> {
  const ready = osuFolderReady(checks);
  const replaysFolder = join(osuFolder, "Replays");
  const [header, replays, skin, cfgName] = await Promise.all([
    checks.songs ? settle(() => readOsuDbHeader(osuFolder)) : undefined,
    checks.replays ? settle(() => countReplayFiles(replaysFolder)) : undefined,
    ready ? settle(() => readOsuSkinInUse(osuFolder, userName)) : undefined,
    ready ? settle(() => readOsuConfigUsername(osuFolder, userName)) : undefined,
  ]);

  const summary: OsuFolderSummary = {};
  if (checks.songs && header) summary.beatmapSets = header.beatmapSets;
  if (replays !== undefined) summary.replays = replays;
  if (skin) summary.skin = skin;
  if (ready) {
    const dbName = header?.playerName.trim();
    const playerName =
      cfgName || dbName || (checks.replays ? await settle(() => mostFrequentReplayPlayer(replaysFolder)) : undefined);
    if (playerName) summary.playerName = playerName;
  }
  return summary;
}
