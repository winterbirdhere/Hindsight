import { lstat, opendir, realpath } from "fs/promises";
import { basename, dirname, extname, join, relative } from "path";
import type { LibraryMapMetadata } from "@rewind/osu-local/db-reader/library-maps";
import type { LibraryMapObservation } from "../../../../../shared/replay-library";
import type { LibraryStore } from "../library-store";
import { isLocalLibraryResourcePath, readVerifiedLibraryResource } from "../library-resource-reader";
import { sameSourceStamp, sourceStamp } from "./source-file";

type Observation = Omit<LibraryMapObservation, "sourceId" | "generation">;
type Inputs = ReturnType<LibraryStore["stableMapRecoveryInputs"]>;
type Hint = Pick<LibraryMapMetadata, "md5" | "fileName" | "folderName" | "artist" | "title">;
const fileLimit = 16 * 1024 * 1024;
const segment = (name: string) => !!name && name !== "." && name !== ".." && name === basename(name) &&
  !/[\\/<>:"|?*]/.test(name) && ![...name].some(char => char.charCodeAt(0) < 32) &&
  !/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
const family = (map: Hint) => JSON.stringify([map.artist, map.title]);
/** Recovered Stable files are direct children of immediate mapset directories.
 * A path observation can become a link after publication. Check the actual path at consumption too. */
export async function checkedStableRepairPath(songs: string, path: string): Promise<string> {
  if (!isLocalLibraryResourcePath(songs) || !isLocalLibraryResourcePath(path) ||
      relative(songs, dirname(dirname(path))) !== "" || !segment(basename(dirname(path))) ||
      !segment(basename(path)) || extname(path).toLowerCase() !== ".osu") throw Error("Invalid Stable repair locator");
  const root = await realpath(songs), actual = join(root, relative(songs, path));
  if (relative(actual, await realpath(path)) !== "" || (await lstat(dirname(path))).isSymbolicLink() ||
      (await lstat(path)).isSymbolicLink()) throw Error("Stable repair locator was redirected");
  return actual;
}
function relatedFolder(left: string, right: string): boolean {
  const [short, long] = [left.toLowerCase(), right.toLowerCase()].sort((a, b) => a.length - b.length);
  return short.length >= 3 && long.startsWith(short) && /^[\s([._-]/.test(long.slice(short.length));
}

/** One scan shares its directory, probe and byte budgets across all failed charts. */
export class StableMapRecovery {
  private readonly hints = new Map<string, Hint[]>();
  private readonly folders = new Map<string, Set<string>>();
  private entries?: string[];
  private probes = 256;
  private bytes = 32 * 1024 * 1024;
  constructor(private readonly inputs: Inputs, private readonly songs: string,
    private readonly checkpoint: () => Promise<void>, private readonly signal?: AbortSignal) {
    for (const name of inputs.families) this.folders.set(name, new Set());
  }
  observe(map: LibraryMapMetadata, locator: string | null): void {
    const wanted = this.inputs.hashes.has(map.md5) || this.inputs.previous.has(map.md5);
    if (!locator || map.mode !== 0 || !wanted && !this.folders.size) return;
    const name = family(map);
    if ((!wanted && !this.folders.has(name)) || !segment(map.folderName) || !segment(map.fileName) || extname(map.fileName).toLowerCase() !== ".osu") return;
    if (wanted) {
      const hints = this.hints.get(map.md5) ?? [];
      if (hints.length < 8) hints.push({ md5: map.md5, fileName: map.fileName, folderName: map.folderName, artist: map.artist, title: map.title });
      this.hints.set(map.md5, hints);
      if (map.artist && map.title && this.inputs.hashes.has(map.md5) && !this.folders.has(name)) this.folders.set(name, new Set());
    }
    const dirs = this.folders.get(name);
    if (dirs && dirs.size < 32) dirs.add(map.folderName);
  }
  private async rootFolders(): Promise<string[]> {
    if (this.entries) return this.entries;
    const entries: string[] = [];
    try {
      const dir = await opendir(this.songs);
      let visited = 0;
      for await (const entry of dir) {
        if (++visited > 8192) break;
        if (visited % 64 === 0) await this.checkpoint();
        if (entry.isDirectory() && segment(entry.name)) entries.push(entry.name);
      }
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(String((error as NodeJS.ErrnoException).code))) throw error;
    }
    return this.entries = entries.sort();
  }
  private async verify(path: string, digest: string, previousStamp?: unknown) {
    await this.checkpoint();
    // Refuse redirected directories and files, including a substitution during verification.
    let checkpointFailure = false;
    try {
      const actual = await checkedStableRepairPath(this.songs, path);
      const stat = await lstat(actual, { bigint: true });
      if (!stat.isFile() || stat.size <= BigInt(0) || stat.size > BigInt(fileLimit)) return;
      const stamp = sourceStamp(stat);
      if (previousStamp && sameSourceStamp(previousStamp, stamp)) return stamp;
      if (stamp.bytes > this.bytes) return;
      this.bytes -= stamp.bytes;
      const result = await readVerifiedLibraryResource(actual, { md5: digest, maxBytes: stamp.bytes }, this.signal, async () => {
        try { await this.checkpoint(); } catch (error) { checkpointFailure = true; throw error; }
      });
      if (relative(actual, await checkedStableRepairPath(this.songs, path)) === "") return result.stamp;
    } catch (error) {
      this.signal?.throwIfAborted();
      if (checkpointFailure) throw error;
      // A missing, unreadable, changed or mismatched candidate supplies no new evidence.
    }
    return undefined;
  }
  async *observations(): AsyncGenerator<Observation> {
    if (!this.hints.size || !isLocalLibraryResourcePath(this.songs)) return;
    let carried = 0;
    for (const [md5, prior] of this.inputs.previous) {
      if (++carried % 32 === 0) await this.checkpoint();
      const hints = this.hints.get(md5);
      const hint = hints?.find(map => map.fileName === basename(prior.locator));
      if (!hint || !segment(basename(dirname(prior.locator))) ||
          relative(prior.songsRoot, dirname(dirname(prior.locator))) !== "") continue;
      const path = join(this.songs, basename(dirname(prior.locator)), hint.fileName);
      const sameRoot = relative(this.songs, prior.songsRoot) === "";
      const nominal = hints!.some(map => relative(path, join(this.songs, map.folderName, map.fileName)) === "");
      // Other prior declarations retain their last observation until their turn.
      // Every byte consumer independently checks the locator and digest.
      const priorStamp = prior.active && sameRoot ? prior.stamp : undefined;
      const stamp = this.inputs.checkPrevious.has(md5) ? await this.verify(path, md5, priorStamp) : priorStamp;
      yield this.alternate(md5, path, stamp ?? prior.stamp, nominal, !!stamp);
      if (stamp || !this.inputs.hashes.has(md5)) this.hints.delete(md5);
    }
    // Rechecking prior certificates cannot consume the new discovery's byte allowance.
    this.bytes = 32 * 1024 * 1024;
    for (const [md5, hints] of this.hints) {
      if (!this.inputs.hashes.has(md5)) continue;
      if (this.probes <= 0 || this.bytes <= 0) break;
      const tried = new Set<string>();
      let match: Observation | undefined;
      for (const map of hints) {
        const nominal = join(this.songs, map.folderName, map.fileName);
        if (--this.probes < 0) break;
        const exact = await this.verify(nominal, md5);
        // A generic S digest error can also concern replay bytes. An already-exact
        // nominal file only changes admission when a map-specific failure was recorded.
        if (exact) { if (this.inputs.mapReadFailed) match = this.alternate(md5, nominal, exact, true); break; }
        tried.add(nominal);
        const search = async (dirs: Iterable<string>) => {
          for (const dir of dirs) {
            const locator = join(this.songs, dir, map.fileName);
            if (tried.has(locator)) continue;
            if (tried.size >= 32 || --this.probes < 0 || this.bytes <= 0) break;
            tried.add(locator);
            const stamp = await this.verify(locator, md5);
            if (stamp) return this.alternate(md5, locator, stamp);
          }
        };
        match = await search(this.folders.get(family(map)) ?? []);
        if (!match && this.probes > 0 && tried.size < 32 && this.bytes > 0)
          match = await search((await this.rootFolders()).filter(dir => relatedFolder(dir, map.folderName)));
        if (match) break;
      }
      if (match) yield match;
    }
  }
  private alternate(md5: string, path: string, stamp: unknown, nominal = false, active = true): Observation {
    const locator = !nominal && active ? path : null;
    return { sourceKey: "stable-repair:" + md5, md5, locator, state: "unverified",
      metadata: { songsRoot: this.songs, stableRepairStamp: stamp, ...(locator ? {} : { stableRepairPath: path }),
        ...(nominal && active ? { stableNominalVerified: true } : {}) } };
  }
}
