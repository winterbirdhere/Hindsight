import { lstat, opendir } from "fs/promises";
import { join } from "path";
import { setImmediate, setTimeout as delay } from "timers/promises";
import type { LibraryStore } from "../library-store";
import { closeSourceHandle } from "../library-source-state";
import { CACHE_NAME, CACHE_PREFIX, stableCacheDirectory, stableCacheName } from "./stable-cache-binding";
import type { FileSourceObservation, ReplayFolderScanOptions } from "./replays-folder-source";
import { fatalReplayInspectionError, freshContentIdentityMetadata, inspectReplayFile, withoutFreshContentIdentity } from "./replay-file";
import { sameSourceStamp, sourceStamp } from "./source-file";

const WEEK = 7 * 86400000;
const fileTime = (ms: number) => String(BigInt(ms) * BigInt(10000) + BigInt("116444736000000000"));
const MAX_BYTES = 128 * 1024 * 1024;
type CacheStore = Pick<LibraryStore, "stableCacheLookup" | "sourceLocations">;

/** The directory contains years of leftover files. Filter names before any
 * file operations. A known file remains tracked after it ages out of Recent. */
export async function* scanStableCache(store: CacheStore, sourceId: string, root: string,
  options: ReplayFolderScanOptions & { recoverMissing?: (key: string) => void },
  mode: "discover" | "verify" | "rebuild", now = Date.now()): AsyncGenerator<FileSourceObservation> {
  const { signal } = options;
  // One bounded group, not a timer per file. A final write can be signalled
  // before Stable has released its handle and there may be no later event.
  const retry = new Set<string>();
  const check = async () => {
    signal?.throwIfAborted();
    await (options.checkpoint?.() ?? setImmediate());
    signal?.throwIfAborted();
  };
  const inspect = async (directory: string, name: string, cached?: FileSourceObservation): Promise<FileSourceObservation | undefined> => {
    const locator = join(directory, name);
    let entry: FileSourceObservation | undefined;
    await check();
    try {
      const before = await lstat(locator, { bigint: true });
      if (!before.isFile() || before.isSymbolicLink() || before.size > BigInt(MAX_BYTES)) return;
      if (cached?.available && cached.sha256 && cached.locator === locator && cached.metadata.stableCache === 1 &&
          sameSourceStamp(cached.metadata.stamp, sourceStamp(before))) {
        return { ...cached, metadata: withoutFreshContentIdentity(cached.metadata) };
      }
      const replay = await inspectReplayFile(locator, signal, check, MAX_BYTES);
      if (stableCacheName(replay.header, replay.stamp.bytes) !== name ||
          !sameSourceStamp(replay.stamp, sourceStamp(before))) {
        const frames = replay.header.compressedFrames;
        if (!cached && retry.size < 32 && name.slice(33, -4) >= fileTime(now - 10_000) &&
            (!sameSourceStamp(replay.stamp, sourceStamp(before)) || frames.length === null ||
              frames.offset + frames.length + 8 > replay.stamp.bytes)) retry.add(name);
        return;
      }
      entry = { sourceKey: CACHE_PREFIX + name, locator, sha256: replay.sha256, available: true,
        ...(cached ? { expectedRevision: cached.expectedRevision } : {}),
        metadata: { stableCache: 1, header: replay.header, stamp: replay.stamp, fileState: "readable",
          validation: "header-only", ...freshContentIdentityMetadata(replay) } };
    } catch (error) {
      if (signal?.aborted || fatalReplayInspectionError(error)) throw error;
      if (!cached && retry.size < 32 && (["EBUSY", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "") ||
          name.slice(33, -4) >= fileTime(now - 10_000))) retry.add(name);
      return;
    }
    await check();
    if (entry && Buffer.byteLength(JSON.stringify(entry.metadata)) <= 64 * 1024) return entry;
  };

  await check();
  const directory = await stableCacheDirectory(root).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && mode !== "discover") throw error;
    return undefined;
  });
  if (!directory) return;
  if (mode !== "verify") {
    const lower = fileTime(now - WEEK), upper = fileTime(now + 5 * 60_000);
    const known = store.stableCacheLookup(sourceId, options.recoverMissing);
    const dir = await opendir(directory, { bufferSize: 256 }).catch(error => {
      if (mode !== "discover" && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    });
    if (dir) {
      try {
        let n = 0;
        for (let file = await dir.read(); file; file = await dir.read()) {
          if (++n % 256 === 0) await check();
          if (!file.isFile() || !file.name.endsWith(".osr")) continue;
          const match = CACHE_NAME.exec(file.name);
          if (!match || match[2].length !== lower.length || match[2] < lower || match[2] > upper) continue;
          if (known(join(directory, file.name))) continue;
          const row = await inspect(directory, file.name);
          if (row) yield row;
        }
      } finally { await closeSourceHandle(dir, signal); }
    }
    if (retry.size) {
      // Let playback take priority even during the short sharing-violation retry.
      for (let i = 0; i < 6; i++) {
        await delay(30, undefined, { signal });
        await check();
      }
      for (const name of retry) {
        if (known(join(directory, name))) continue;
        const row = await inspect(directory, name);
        if (row) yield row;
      }
    }
  }
  if (mode === "discover") return;
  // Keyset pagination starts beyond all raw score hashes. Do not hold a
  // SQLite cursor across an async read, a user open or a score promotion.
  let cursor = CACHE_PREFIX;
  for (;;) {
    await check();
    const page = store.sourceLocations(sourceId, cursor, 32);
    for (const cached of page) {
      cursor = cached.sourceKey;
      if (!cursor.startsWith(CACHE_PREFIX)) return;
      const name = cursor.slice(CACHE_PREFIX.length);
      if (!CACHE_NAME.test(name) || cached.metadata.stableCache !== 1 || cached.metadata.fileState === "conflict") continue;
      const row = await inspect(directory, name, cached);
      if (row) yield row;
    }
    if (page.length < 32) return;
  }
}
