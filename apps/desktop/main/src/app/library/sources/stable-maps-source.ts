import { createHash } from "crypto";
import { lstat, opendir } from "fs/promises";
import { join, resolve, isAbsolute, relative, sep } from "path";
import { setImmediate } from "timers/promises";
import { parseBlueprint } from "@osujs/core";
import { parseLibraryMaps } from "@rewind/osu-local/db-reader/library-maps";
import { LibraryStore } from "../library-store";
import type { LibraryMapObservation } from "../../../../../shared/replay-library";
import { readSourceDatabase, assertSourceUnchanged } from "./source-file";
import type { ReplayFolderScanOptions } from "./replays-folder-source";
import { recordSourceCleanupFailure } from "../library-source-state";
import { checkedStableRepairPath, StableMapRecovery } from "./stable-map-recovery";
import { isLocalLibraryResourcePath, readVerifiedLibraryResource } from "../library-resource-reader";

type Observation = Omit<LibraryMapObservation, "sourceId" | "generation">;
const folderKey = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;

/** Source names are untrusted relative paths. A locator is still only a hint: resource use must
 * resolve real paths/links and verify actual MD5/SHA bytes separately. */
function candidatePath(songs: string, folder: string, file: string): string | null {
  const safe = (name: string) => !!name && !isAbsolute(name) && !/[<>:"|?*]/.test(name) && ![...name].some(char => char.charCodeAt(0) < 32) &&
    name.split(/[\\/]/).every(part => part !== "" && part !== "." && part !== ".." && !/[. ]$/.test(part));
  if (!safe(folder) || !safe(file)) return null;
  const path = resolve(songs, folder, file);
  const within = relative(songs, path);
  return path.length <= 32768 && within && !within.startsWith(".." + sep) && within !== ".." && !isAbsolute(within) ? path : null;
}

/** Stable can write Data/r before it saves a freshly imported set to osu!.db.
 * Look only for requested hashes, with one shared budget for the whole scan. */
async function* unlistedMaps(songsRoot: string, pending: Map<string, string | null>, listed: Set<string>,
  checkpoint: () => Promise<void>, signal?: AbortSignal): AsyncGenerator<Observation> {
  if (!pending.size || !isLocalLibraryResourcePath(songsRoot)) return;
  let probes = 256, bytes = 32 * 1024 * 1024;
  const probe = async (locator: string): Promise<Observation | undefined> => {
    await checkpoint();
    probes--;
    let interrupted = false;
    try {
      const actual = await checkedStableRepairPath(songsRoot, locator);
      const info = await lstat(actual);
      if (!info.isFile() || !info.size || info.size > Math.min(bytes, 16 * 1024 * 1024)) return;
      bytes -= info.size;
      const file = await readVerifiedLibraryResource(actual, { maxBytes: info.size }, signal, async () => {
        try { await checkpoint(); } catch (error) { interrupted = true; throw error; }
      });
      if (!pending.has(file.md5) || relative(actual, await checkedStableRepairPath(songsRoot, locator)) !== "") return;
      // Only display metadata comes from the chart. Saved ratings, status and
      // timing caches remain unknown until Stable publishes its own record.
      const text = file.bytes.toString("utf8", 0, 128 * 1024);
      if (!/^\uFEFF?osu file format v\d+\s*(?:\n|$)/.test(text)) return;
      const { title, artist, creator, difficultyName } = parseBlueprint(text, { sectionsToRead: ["Metadata"] }).blueprintInfo.metadata;
      pending.delete(file.md5);
      return { sourceKey: "stable-repair:" + file.md5, md5: file.md5, locator, state: "unverified",
        metadata: { songsRoot, stableUnlisted: true, stableRepairStamp: file.stamp, title: title.slice(0, 2048),
          artist: artist.slice(0, 2048), mapper: creator?.slice(0, 2048), difficultyName: difficultyName?.slice(0, 2048) } };
    } catch (error) {
      signal?.throwIfAborted();
      if (interrupted) throw error;
      // An unreadable, redirected or changing candidate is not a match.
      return undefined;
    }
  };
  // Recheck previously discovered paths first, even after a saved score replaces the cache row.
  for (const path of pending.values()) {
    if (!path) continue;
    if (probes <= 0 || bytes <= 0) return;
    const match = await probe(path);
    if (match) yield match;
  }
  if (!pending.size || probes <= 0 || bytes <= 0) return;
  const root = await opendir(songsRoot, { bufferSize: 256 }).catch(() => undefined);
  if (!root) return;
  const folders: { path: string; modified: number }[] = [];
  let entries = 0;
  for await (const entry of root) {
    if (++entries > 32768 || folders.length >= 512) break;
    if (entries % 128 === 0) await checkpoint();
    if (!entry.isDirectory() || listed.has(folderKey(entry.name))) continue;
    const path = join(songsRoot, entry.name);
    const info = await lstat(path).catch(() => undefined);
    if (info?.isDirectory() && !info.isSymbolicLink()) folders.push({ path, modified: info.mtimeMs });
  }
  entries = 0;
  for (const folder of folders.sort((a, b) => b.modified - a.modified).slice(0, 32)) {
    await checkpoint();
    const dir = await opendir(folder.path).catch(() => undefined);
    if (!dir) continue;
    for await (const entry of dir) {
      if (++entries > 8192) return;
      if (entries % 128 === 0) await checkpoint();
      if (!entry.isFile() || !/\.osu$/i.test(entry.name)) continue;
      const match = await probe(join(folder.path, entry.name));
      if (match) yield match;
      if (!pending.size || probes <= 0 || bytes <= 0) return;
    }
  }
}

/** Independent of the foreground DAO. Publish only a complete consistent metadata generation. */
export async function indexStableMaps(store: LibraryStore, sourceId: string, directory: string, resolvedSongsRoot: string,
  options: Pick<ReplayFolderScanOptions, "signal" | "checkpoint" | "onProgress"> & { reuseEquivalentCatalog?: boolean } = {}): Promise<void> {
  const generation = store.beginMapScan(sourceId);
  try {
    const recovery = store.stableMapRecoveryInputs(sourceId);
    for await (const observation of scanStableMaps(directory, resolvedSongsRoot, options, recovery))
      store.upsertMap({ ...observation, sourceId, generation });
    store.finishMapScan(sourceId, generation, options.reuseEquivalentCatalog === true, recovery.cursor);
  } catch (error) {
    try { store.stopMapScan(sourceId, generation); }
    catch (cleanupError) { recordSourceCleanupFailure(options.signal, "Stable map generation cleanup failed", cleanupError); throw cleanupError; }
    throw error;
  }
}

/** Yielding this metadata does not publish it. Rebuilds stage it with their replay generation. */
export async function* scanStableMaps(directory: string, resolvedSongsRoot: string,
  options: Pick<ReplayFolderScanOptions, "signal" | "checkpoint" | "onProgress"> = {},
  recoveryInputs?: ReturnType<LibraryStore["stableMapRecoveryInputs"]>): AsyncGenerator<Observation> {
  const { signal } = options;
  const checkpoint = async () => { signal?.throwIfAborted(); await (options.checkpoint?.() ?? setImmediate()); signal?.throwIfAborted(); };
  const songsRoot = resolve(resolvedSongsRoot);
  const recovery = recoveryInputs && (recoveryInputs.hashes.size || recoveryInputs.previous.size)
    ? new StableMapRecovery(recoveryInputs, songsRoot, checkpoint, signal) : undefined;
  const pending = new Map(recoveryInputs?.pendingMaps);
  const listed = new Set<string>();
  const path = join(directory, "osu!.db");
    signal?.throwIfAborted();
    let completed = 0;
    options.onProgress?.({ phase: "reading-map-metadata", completed, unit: "map-records" });
    const database = await readSourceDatabase(path, signal, checkpoint);
    for (const parsed of parseLibraryMaps(database.bytes)) {
      await checkpoint();
      const { timingPoints, stdStarRatings, ...savedMap } = parsed;
      let metadataTruncated = false;
      const map = Object.fromEntries(Object.entries(savedMap).map(([key, value]) => {
        if (typeof value === "string" && value.length > 2048) { metadataTruncated = true; return [key, value.slice(0, 2048)]; }
        return [key, value];
      }));
      const noMod = [...new Set(stdStarRatings?.filter(row => row.modsBitmask === 0).map(row => row.stars))];
      const tempos = timingPoints.filter(point => point.uninherited && point.beatLengthMs > 0)
        .map(point => 60000 / point.beatLengthMs).filter(Number.isFinite);
      const locator = candidatePath(songsRoot, parsed.folderName, parsed.fileName);
      if (pending.size) {
        pending.delete(parsed.md5);
        listed.add(folderKey(parsed.folderName));
      }
      recovery?.observe(parsed, locator);
      options.onProgress?.({ phase: "reading-map-metadata", completed: ++completed, unit: "map-records" });
      yield {
        sourceKey: createHash("sha256").update(JSON.stringify([parsed.folderName, parsed.fileName, parsed.md5])).digest("hex"),
        md5: parsed.md5, locator, state: locator ? "unverified" : "invalid-path",
        metadata: { map, databaseSha256: database.sha256, songsRoot, metadataTruncated,
          cachedNoModStars: noMod.length === 1 ? noMod[0] : null,
          cachedTempo: tempos.length ? { min: Math.min(...tempos), max: Math.max(...tempos) } : null } };
    }
    if (recovery) yield* recovery.observations();
    if (pending.size) yield* unlistedMaps(songsRoot, pending, listed, checkpoint, signal);
    await checkpoint(); await assertSourceUnchanged(path, database.stamp); signal?.throwIfAborted();
}
