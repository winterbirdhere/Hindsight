import { lstat } from "fs/promises";
import { isAbsolute, join } from "path";
import type { ReplayHeader } from "@rewind/osu-local/osr-reader/header";

export const CACHE_PREFIX = "stable-cache:";
export const CACHE_FILE_TIME = BigInt("504911232000000000");
export const CACHE_NAME = /^([a-f0-9]{32})-([1-9]\d{16,18})\.osr$/;

// A cache file is evidence of a recording, never a fabricated scores.db row.
export function stableCacheName(header: ReplayHeader, bytes: number): string | undefined {
  const frames = header.compressedFrames;
  if (header.mode !== 0 || header.sourceFormat !== "stable" || header.nativeScoreInfo ||
      !/^[a-f0-9]{32}$/.test(header.beatmapMD5) || !/^[0-9]{17,19}$/.test(header.playedAtTicks) ||
      frames.length === null || frames.length < 13) return;
  const trailer = (header.modsBitmask & (1 << 23)) !== 0 ? 16 : 8;
  if (frames.offset + frames.length + trailer !== bytes) return;
  return header.beatmapMD5 + "-" + String(BigInt(header.playedAtTicks) - CACHE_FILE_TIME) + ".osr";
}

export async function stableCacheDirectory(root: string): Promise<string | undefined> {
  if (!isAbsolute(root)) return;
  const data = join(root, "Data"), directory = join(data, "r");
  for (const path of [data, directory]) {
    const entry = await lstat(path);
    if (!entry.isDirectory() || entry.isSymbolicLink()) return;
  }
  return directory;
}

type CacheTicket = { sourceKey: string; locator: string; directory: string; sha256: string | null; metadata: Record<string, unknown> };
export async function checkCachePath(ticket: CacheTicket): Promise<void> {
  const name = ticket.sourceKey.slice(CACHE_PREFIX.length);
  if (!ticket.sourceKey.startsWith(CACHE_PREFIX) || !CACHE_NAME.test(name) || !ticket.sha256 ||
      !/^[0-9a-f]{64}$/.test(ticket.sha256) || ticket.metadata.stableCache !== 1 || ticket.metadata.savedScore !== undefined ||
      ticket.metadata.fileState === "conflict" ||
      ticket.locator !== join(ticket.directory, "Data", "r", name) || !(await stableCacheDirectory(ticket.directory)))
    throw new Error("Invalid Stable replay cache binding");
  const stat = await lstat(ticket.locator);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Invalid Stable replay cache file");
}

export function matchesCacheFile(ticket: CacheTicket, header: ReplayHeader, size: number): boolean {
  const name = stableCacheName(header, size);
  return !!name && ticket.sourceKey === CACHE_PREFIX + name && ticket.locator === join(ticket.directory, "Data", "r", name);
}
