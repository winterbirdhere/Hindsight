import type { LibraryQuery, LibraryQueryPreview } from "../../../../../shared/library-query";
import {
  libraryFiltersKey, savedFilterKey, savedViewOf, type LibrarySavedFilter, type LibrarySavedFilterList, type LibrarySavedFilterRequest,
} from "../../../../../shared/library-saved-filters";
import type { LibrarySavedFilterAction, LibrarySavedFiltersView } from "../../components/replay-library/library-view-types";
import { libraryQueryErrorCode } from "./library-query-client";
import type { LibraryOpenSavedFilter, LibraryQueryAction } from "./library-view-state";

const COUNT_INTERVAL_MS = 5000;
interface Host {
  request(input: LibrarySavedFilterRequest): Promise<unknown>;
  count(query: LibraryQuery): Promise<LibraryQueryPreview | undefined>;
  commit(query: LibraryQuery, action: LibraryQueryAction): Promise<void>;
  /** `total` is the number of results on screen, once it belongs to this query and index. */
  current(): { route: "viewer" | "library"; query: LibraryQuery; savedFilter?: LibraryOpenSavedFilter; total?: number };
  /** The Library is showing and has nothing else to read. */
  idle(): boolean;
  /** Changes whenever an old count may be wrong. Undefined until the index can be read. */
  stamp(): string | undefined;
  publish(view: LibrarySavedFiltersView): void;
  report(title: string, error: unknown): void;
}
/** The main process's own words, without Electron's wrapper. */
const plain = (error: unknown) => new Error((error instanceof Error ? error.message : "Couldn’t save. Try again.")
  .replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ""));

/** The player's saved filters on the Library screen: the list, its actions and the live counts. */
export class LibrarySavedFiltersOwner {
  private view: LibrarySavedFiltersView = { loaded: false, items: [], counts: {} };
  private loading?: Promise<void>;
  private readReported = false;
  /** Per saved filter, the stamp of its last count, including one that failed. */
  private readonly counted = new Map<string, string>();
  private counting = false;
  private nextPass = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  constructor(private readonly host: Host) {}

  snapshot(): LibrarySavedFiltersView {
    return this.view;
  }
  name(id: string): string | undefined {
    return this.find(id)?.name;
  }
  load(): Promise<void> {
    if (this.view.loaded || this.closed) return Promise.resolve();
    return (this.loading ??= (async () => {
      try {
        this.apply(await this.host.request({ method: "saved-filters" }));
      } catch (error) {
        if (!this.closed && !this.readReported) this.host.report("Your saved filters couldn’t be read.", plain(error));
        this.readReported = true;
      } finally {
        this.loading = undefined;
      }
    })());
  }
  /** Saving and renaming reject to the box that asked. The others have no box, so they report. */
  async action(action: LibrarySavedFilterAction): Promise<void> {
    if (this.closed) return;
    if (action.type === "open") return this.open(action.id);
    if (action.type === "save") {
      const saved = savedViewOf(this.host.current().query);
      const items = await this.write({ method: "saved-filter-create", name: action.name, ...saved });
      const now = this.host.current();
      // New ones go last. Saving is quick, but the player may already be somewhere else.
      if (now.route === "library" && savedFilterKey(savedViewOf(now.query)) === savedFilterKey(saved)) void this.open(items[items.length - 1]?.id);
      return;
    }
    if (action.type === "rename") {
      await this.write({ method: "saved-filter-rename", id: action.id, name: action.name });
      return;
    }
    try {
      if (action.type === "update") {
        await this.write({ method: "saved-filter-update", id: action.id, ...savedViewOf(this.host.current().query) }, action.id);
        return;
      }
      await this.write({ method: "saved-filter-delete", id: action.id });
      const { query, savedFilter } = this.host.current();
      if (savedFilter?.id === action.id) await this.host.commit({ ...query, scope: { kind: "all" } }, "leave-saved");
    } catch (error) {
      this.host.report(action.type === "update" ? "The saved filter couldn’t be updated." : "The saved filter couldn’t be deleted.", error);
    }
  }
  /** Safe to call often. It does nothing while the Library is busy or every count is current. */
  countWhenIdle(): void {
    if (this.counting || this.closed || !this.stale().length || !this.host.idle()) return;
    // Only a filter that has never been counted skips the wait.
    const wait = this.view.items.every((item) => this.counted.has(item.id)) ? this.nextPass - Date.now() : 0;
    if (wait <= 0) void this.count();
    else this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.countWhenIdle();
    }, wait);
  }
  dispose(): void {
    this.closed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
  }

  private find(id: string): LibrarySavedFilter | undefined {
    return this.view.items.find((item) => item.id === id);
  }
  private async open(id: string): Promise<void> {
    const item = this.find(id);
    if (item) await this.host.commit({ search: "", filters: item.filters, scope: { kind: "all" }, ...item.order }, { savedFilter: id });
  }
  private async write(input: LibrarySavedFilterRequest, recount?: string): Promise<LibrarySavedFilter[]> {
    let result: unknown;
    try { result = await this.host.request(input); } catch (error) { throw plain(error); }
    if (recount) this.counted.delete(recount);
    return this.apply(result);
  }
  private apply(result: unknown): LibrarySavedFilter[] {
    const items = (result as LibrarySavedFilterList | null)?.items ?? [];
    if (this.closed) return items;
    const kept = new Set(items.map((item) => item.id));
    for (const id of this.counted.keys()) if (!kept.has(id)) this.counted.delete(id);
    this.publish({ loaded: true, items, counts: Object.fromEntries(Object.entries(this.view.counts).filter(([id]) => kept.has(id))) });
    this.countWhenIdle();
    return items;
  }
  private publish(view: LibrarySavedFiltersView): void {
    this.view = view;
    this.host.publish(view);
  }
  private stale(): LibrarySavedFilter[] {
    const stamp = this.host.stamp();
    return stamp === undefined ? [] : this.view.items.filter((item) => this.counted.get(item.id) !== stamp);
  }
  private async count(): Promise<void> {
    this.counting = true;
    this.nextPass = Date.now() + COUNT_INTERVAL_MS;
    try {
      // Never-counted ones first. Each is read once per pass, even if the index moves on meanwhile.
      for (const { id } of this.stale().sort((a, b) => Number(this.counted.has(a.id)) - Number(this.counted.has(b.id)))) {
        const stamp = this.host.stamp(), item = this.find(id);
        if (this.closed || stamp === undefined || !this.host.idle()) return;
        if (!item) continue;
        let total: number | undefined;
        try {
          total = this.openTotal(item) ?? (await this.host.count({ filters: item.filters }))?.count;
        } catch (error) {
          if (libraryQueryErrorCode(error)) return;
          this.counted.set(id, stamp);
          continue;
        }
        if (this.closed || total === undefined) return;
        // Updated or deleted while it was being counted.
        if (this.find(id)?.filters !== item.filters) continue;
        this.counted.set(id, stamp);
        if (this.view.counts[id] !== total) this.publish({ ...this.view, counts: { ...this.view.counts, [id]: total } });
      }
    } finally {
      this.counting = false;
    }
    this.countWhenIdle();
  }
  private openTotal(item: LibrarySavedFilter): number | undefined {
    const { query, savedFilter, total } = this.host.current();
    return savedFilter?.id === item.id && !query.search && libraryFiltersKey(query.filters) === libraryFiltersKey(item.filters) ? total : undefined;
  }
}
