import { existsSync } from "fs";
import { lstat, mkdir, readdir, rename, rm, stat, statfs } from "fs/promises";
import { join } from "path";
import { Worker } from "worker_threads";
import { DatabaseSync } from "node:sqlite";
import { LIBRARY_SCHEMA_VERSION } from "./library-store";

/**
 * Favourites, collections and review marks exist only in library.sqlite. Hindsight keeps its own copies of that file in
 * `backups` beside it: one a day (the two newest stay) and one before an update changes the database.
 */
type BackupKind = "daily" | "upgrade";
const DAILY = /^library-(\d{8}T\d{6}Z)\.sqlite$/, UPGRADE = /^before-upgrade-v\d+-(\d{8}T\d{6}Z)\.sqlite$/;
const OWN_PARTIAL = /^(?:library|before-upgrade-v\d+)-\d{8}T\d{6}Z\.sqlite\.partial(?:-journal|-wal|-shm)?$/;
const KEEP = { daily: 2, upgrade: 1 } as const;
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;

/**
 * Runs on a thread of its own: copying and checking a large Library takes seconds, and the Library keeps answering
 * meanwhile. The open read transaction gives one consistent moment, whatever is written during the copy. The copy
 * leaves write-ahead mode so that it is complete as a single file.
 */
const COPY_AND_CHECK = `
const { workerData } = require("node:worker_threads");
const { DatabaseSync, backup } = require("node:sqlite");
(async () => {
  const source = new DatabaseSync(workerData.source, { readOnly: true });
  try {
    source.exec("BEGIN");
    source.prepare("SELECT count(*) FROM sqlite_schema").get();
    await backup(source, workerData.target, { rate: 2000 });
  } finally { source.close(); }
  const copy = new DatabaseSync(workerData.target);
  try {
    copy.exec("PRAGMA journal_mode=DELETE");
    const result = Object.values(copy.prepare("PRAGMA quick_check(1)").get())[0];
    if (result !== "ok") throw new Error("The copied Library is damaged: " + result);
  } finally { copy.close(); }
})();
`;

async function copyAndCheck(source: string, target: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const worker = new Worker(COPY_AND_CHECK, { eval: true, workerData: { source, target } });
  const stop = () => void worker.terminate();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await new Promise<void>((done, fail) => {
      let failure: unknown;
      worker.once("error", error => { failure = error; });
      // Only the exit proves that the thread has let go of both files.
      worker.once("exit", code => (code === 0 && !failure ? done() : fail(failure ?? signal?.reason ?? new Error(`Library copy stopped (${code})`))));
    });
  } finally { signal?.removeEventListener("abort", stop); }
}

const stampOf = (date: Date) => date.toISOString().replace(/[-:]|\.\d+/g, "");
const timeOf = (stamp: string) => Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));

/** Newest first. Only files named by this module; anything else in the folder belongs to the person. */
async function ownBackups(folder: string, pattern: RegExp): Promise<{ name: string; time: number }[]> {
  const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
  return names.flatMap(name => { const stamp = pattern.exec(name)?.[1]; return stamp ? [{ name, time: timeOf(stamp) }] : []; })
    .sort((a, b) => b.time - a.time);
}

/** Older copies go only after the new one is complete and checked. */
export async function createLibraryBackup(directory: string, kind: BackupKind, now = new Date(), signal?: AbortSignal,
  version = LIBRARY_SCHEMA_VERSION): Promise<string> {
  const source = join(directory, "library.sqlite"), folder = join(directory, "backups");
  await mkdir(folder, { recursive: true });
  if ((await lstat(folder)).isSymbolicLink()) throw new Error("The Library backup folder cannot be a link");
  for (const name of await readdir(folder)) if (OWN_PARTIAL.test(name)) await rm(join(folder, name));
  const { size } = await stat(source), disk = await statfs(folder);
  if (disk.bavail * disk.bsize < size * 2) throw new Error("Not enough free disk space for a Library backup");
  const file = join(folder, `${kind === "daily" ? "library" : `before-upgrade-v${version}`}-${stampOf(now)}.sqlite`);
  try {
    await copyAndCheck(source, file + ".partial", signal);
    await rename(file + ".partial", file);
  } catch (error) {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) await rm(file + ".partial" + suffix, { force: true });
    throw error;
  }
  for (const old of (await ownBackups(folder, kind === "daily" ? DAILY : UPGRADE)).slice(KEEP[kind])) await rm(join(folder, old.name));
  return file;
}

/** SQLITE_CORRUPT and SQLITE_NOTADB, with their extended codes. A busy or unreadable file is not a damaged one. */
export const isDamagedDatabase = (error: unknown): boolean => [11, 26].includes(Number((error as { errcode?: number } | null)?.errcode) & 0xff);

/** Updates run inside transactions, so a failed copy is reported but doesn't keep the person out of their Library. */
export async function backUpBeforeUpgrade(directory: string, now = new Date(), signal?: AbortSignal): Promise<void> {
  const source = join(directory, "library.sqlite");
  if (!existsSync(source)) return;
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    let version: number;
    try { version = Number(db.prepare("PRAGMA user_version").get()?.user_version); } finally { db.close(); }
    if (version > 0 && version < LIBRARY_SCHEMA_VERSION) await createLibraryBackup(directory, "upgrade", now, signal, version);
  } catch (error) {
    signal?.throwIfAborted();
    console.warn("Could not back up the Library before updating it", error);
  }
}

/** A daily copy while Hindsight is open, never while a replay is on screen or a deletion runs. */
export class LibraryBackupSchedule {
  private readonly abort = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly directory: string, private readonly held: () => boolean,
    private readonly create: (directory: string, kind: "daily", now: Date, signal: AbortSignal) => Promise<unknown> = createLibraryBackup) {}

  start(): void { this.arm(MINUTE); }

  private arm(delay: number): void {
    if (this.abort.signal.aborted) return;
    this.timer = setTimeout(() => { this.running = this.check().then(next => this.arm(next)); }, delay);
    this.timer.unref?.();
  }

  private async check(): Promise<number> {
    // Often enough to use a short visit to the Library between two replays.
    if (this.held()) return 5_000;
    try {
      const newest = (await ownBackups(join(this.directory, "backups"), DAILY))[0], age = Date.now() - (newest?.time ?? 0);
      // A copy dated in the future (a changed clock) must not stop the next ones.
      if (age >= DAY || age < 0) await this.create(this.directory, "daily", new Date(), this.abort.signal);
    } catch (error) {
      if (!this.abort.signal.aborted) console.warn("Could not back up the Library", error);
    }
    return 60 * MINUTE;
  }

  /** Stops a running copy; its unfinished file is removed. */
  async close(): Promise<void> {
    clearTimeout(this.timer);
    this.abort.abort(new Error("Library is closing"));
    await this.running;
  }
}
