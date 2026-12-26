import { randomUUID } from "crypto";
import { copyFile, lstat, mkdir, open, readFile, rename, unlink } from "fs/promises";
import { join } from "path";
import type { LibraryFilter } from "../../../../shared/library-query";
import { validateLibraryQuery } from "../../../../shared/library-query";
import {
  LIBRARY_SAVED_FILTER_LIMIT, LIBRARY_SAVED_FILTER_NAME_LIMIT, matchingSavedFilter, savedFilterNameProblem,
  type LibraryOrder, type LibrarySavedFilter, type LibrarySavedFilterList,
} from "../../../../shared/library-saved-filters";

const MAX_BYTES = 8 * 1024 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
/** The file can be read but is not a saved-filters file, so the previous version may be used instead. */
class DamagedFile extends Error {}

/** A sort this version doesn't know is left in the file and read as none. */
function readOrder(value: unknown): LibraryOrder | undefined {
  if (!record(value) || value.sort === undefined || value.direction === undefined) return undefined;
  const order = { sort: value.sort, direction: value.direction } as LibraryOrder;
  try { validateLibraryQuery(order); } catch { return undefined; }
  return order;
}
function readEntry(value: unknown): LibrarySavedFilter | undefined {
  if (!record(value) || typeof value.id !== "string" || !/^[\w-]{1,64}$/.test(value.id) || typeof value.name !== "string" ||
    !value.name.trim() || value.name.length > LIBRARY_SAVED_FILTER_NAME_LIMIT || !Array.isArray(value.filters) || !value.filters.length) return undefined;
  try { validateLibraryQuery({ filters: value.filters }); } catch { return undefined; }
  const order = readOrder(value.order);
  return { id: value.id, name: value.name, filters: value.filters as LibraryFilter[], ...(order ? { order } : {}) };
}
function readEntries(entries: unknown[]): LibrarySavedFilter[] {
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    const item = readEntry(entry);
    if (!item || seen.has(item.id)) return [];
    seen.add(item.id);
    return [item];
  });
}

interface Contents {
  /** Every entry in the file, including ones this version can't read. They are written back as they were. */
  entries: unknown[];
  current: "good" | "damaged" | "missing";
}
/** Owns the player's saved filters: one small file in the profile's library folder, with the previous version beside it. */
export class LibrarySavedFilters {
  private readonly file: string;
  private readonly previous: string;
  private readonly damaged: string;
  private contents?: Contents;
  private work: Promise<unknown> = Promise.resolve();
  constructor(private readonly directory: string) {
    this.file = join(directory, "saved-filters.json");
    this.previous = join(directory, "saved-filters.previous.json");
    this.damaged = join(directory, "saved-filters.damaged.json");
  }
  list(): Promise<LibrarySavedFilterList> {
    return this.run(async () => this.result((await this.load()).entries));
  }
  create(name: string, filters: LibraryFilter[], order: LibraryOrder): Promise<LibrarySavedFilterList> {
    return this.change((entries, items) => {
      if (items.length >= LIBRARY_SAVED_FILTER_LIMIT) throw new Error("You have 50 saved filters. Delete one to save another.");
      this.checkName(name, items);
      this.checkView(filters, order, items);
      return [...entries, { id: randomUUID(), name: name.trim(), filters, order }];
    });
  }
  rename(id: string, name: string): Promise<LibrarySavedFilterList> {
    return this.change((entries, items) => {
      const item = this.find(items, id);
      this.checkName(name, items, id);
      return this.replace(entries, { ...item, name: name.trim() });
    });
  }
  update(id: string, filters: LibraryFilter[], order: LibraryOrder): Promise<LibrarySavedFilterList> {
    return this.change((entries, items) => {
      const item = this.find(items, id);
      this.checkView(filters, order, items, id);
      return this.replace(entries, { ...item, filters, order });
    });
  }
  remove(id: string): Promise<LibrarySavedFilterList> {
    return this.change((entries, items) => items.some((item) => item.id === id)
      ? entries.filter((entry) => readEntry(entry)?.id !== id) : entries);
  }
  /** Waits for a save already under way. */
  async close(): Promise<void> {
    await this.work.catch(() => undefined);
  }

  private find(items: LibrarySavedFilter[], id: string): LibrarySavedFilter {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw new Error("This saved filter no longer exists.");
    return item;
  }
  private checkName(name: string, items: LibrarySavedFilter[], exceptId?: string): void {
    const problem = savedFilterNameProblem(name, items, exceptId);
    if (problem) throw new Error(problem);
  }
  private checkView(filters: LibraryFilter[], order: LibraryOrder, items: LibrarySavedFilter[], exceptId?: string): void {
    if (!filters.length) throw new Error("Turn on at least one filter to save.");
    validateLibraryQuery({ filters, ...order });
    const same = matchingSavedFilter(items, { filters, order }, exceptId);
    if (same) throw new Error(`These filters and this sort are already saved as “${same.name}”.`);
  }
  private replace(entries: unknown[], item: LibrarySavedFilter): unknown[] {
    const at = entries.findIndex((entry) => readEntry(entry)?.id === item.id);
    return entries.map((entry, index) => index === at ? { ...(entry as object), ...item } : entry);
  }
  private result(entries: unknown[]): LibrarySavedFilterList {
    return { items: readEntries(entries) };
  }
  private run<T>(action: () => Promise<T>): Promise<T> {
    const next = this.work.then(action, action);
    this.work = next;
    return next;
  }
  private change(edit: (entries: unknown[], items: LibrarySavedFilter[]) => unknown[]): Promise<LibrarySavedFilterList> {
    return this.run(async () => {
      const contents = await this.load();
      const entries = edit(contents.entries, readEntries(contents.entries));
      if (entries !== contents.entries) {
        try { await this.write(entries, contents.current); }
        catch (error) {
          // The next read starts from what is really on disk.
          this.contents = undefined;
          throw new Error("Couldn’t save. Your saved filters are unchanged. Try again." +
            ((error as NodeJS.ErrnoException).code ? ` (${(error as NodeJS.ErrnoException).code})` : ""));
        }
        this.contents = { entries, current: "good" };
      }
      return this.result(entries);
    });
  }
  private async load(): Promise<Contents> {
    if (this.contents) return this.contents;
    const read = async (file: string): Promise<unknown[] | "missing" | "damaged"> => {
      try { return await this.read(file); }
      catch (error) {
        if (missing(error)) return "missing";
        if (error instanceof DamagedFile) return "damaged";
        throw error;
      }
    };
    const current = await read(this.file);
    if (typeof current !== "string") return (this.contents = { entries: current, current: "good" });
    const previous = await read(this.previous);
    return (this.contents = { entries: typeof previous === "string" ? [] : previous, current });
  }
  private async read(file: string): Promise<unknown[]> {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Saved filters can’t be read: the file is a folder or a link.");
    if (info.size > MAX_BYTES) throw new DamagedFile();
    let value: unknown;
    const text = await readFile(file, "utf8");
    try { value = JSON.parse(text); } catch { throw new DamagedFile(); }
    if (record(value) && typeof value.version === "number" && value.version > 1)
      throw new Error("Your saved filters were made by a later version of Hindsight.");
    if (!record(value) || value.version !== 1 || !Array.isArray(value.filters)) throw new DamagedFile();
    return value.filters;
  }
  private async write(entries: unknown[], current: Contents["current"]): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    if ((await lstat(this.directory)).isSymbolicLink()) throw new Error("Library directory cannot be a link");
    const temporary = join(this.directory, `saved-filters.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(temporary, "wx");
      await handle.writeFile(JSON.stringify({ version: 1, filters: entries }, null, 1));
      await handle.sync();
      await handle.close();
      handle = undefined;
      // A damaged file never replaces the good previous version. It is set aside instead.
      if (current === "good") await copyFile(this.file, this.previous);
      else if (current === "damaged") await rename(this.file, this.damaged);
      await rename(temporary, this.file);
    } finally {
      await handle?.close();
      await unlink(temporary).catch((error) => { if (!missing(error)) throw error; });
    }
  }
}
