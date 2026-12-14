import { useEffect, useReducer, useRef } from "react";
import type { LibraryFilter, LibraryQuery, LibraryQueryPage } from "../../../../../shared/library-query";
import { libraryQueryErrorCode } from "../../services/library/library-query-client";

type DateFilter = Extract<LibraryFilter, { field: "played" }>;
type RelativeDate = Exclude<DateFilter["preset"], "custom">;
type DateCounts = Partial<Record<RelativeDate, number>>;
type YearOption = { year: number; count?: number };
type YearReceipt = YearOption & { remaining: number };
type PageReader = (query: LibraryQuery) => Promise<LibraryQueryPage | undefined>;

interface DateOptionsInput {
  open: boolean;
  ready: boolean;
  scanning?: boolean;
  revision?: string;
  query: LibraryQuery;
  readPage?: PageReader;
}
interface DateOptions {
  years: readonly YearOption[];
  dateCounts?: DateCounts;
}

const relativeDates = ["today", "7d", "30d"] as const;
const yearText = (year: number) => String(year).padStart(4, "0");
const dateRange = (from: number, to: number): DateFilter => ({
  field: "played", preset: "custom", from: yearText(from) + "-01-01", to: yearText(to) + "-12-31",
});
function observedYear(page: Pick<LibraryQueryPage, "items">, upper: number) {
  const time = page.items[0]?.values.date;
  if (typeof time !== "number") return;
  const year = new Date(time).getFullYear();
  return Number.isInteger(year) && year >= 0 && year <= upper ? year : undefined;
}

export function useLibraryFilterDateOptions({ open, ready, scanning, revision, query, readPage }: DateOptionsInput): DateOptions {
  const [, publish] = useReducer((sequence: number) => sequence + 1, 0);
  const filters = query.filters?.filter(filter => filter.field !== "played");
  const base: LibraryQuery = {
    ...(query.search ? { search: query.search } : {}),
    ...(query.scope && query.scope.kind !== "all" ? { scope: query.scope } : {}),
    ...(filters?.length ? { filters } : {}),
  };
  const zone = open ? Intl.DateTimeFormat().resolvedOptions().timeZone : "";
  const day = open ? new Date().toDateString() : "";
  const catalogKey = JSON.stringify([revision, zone]);
  const contextKey = JSON.stringify([catalogKey, day, base]);
  const latest = useRef({ base, readPage });
  latest.current = { base, readPage };
  // The open editor can keep calendar shortcuts through a page refresh. These
  // labels carry no counts and never participate in a new revision's arithmetic.
  const shortcuts = useRef<{ zone: string; years: YearOption[] } | undefined>(undefined);
  const scan = useRef<{ years: YearOption[]; running: boolean; done: boolean } | undefined>(undefined);
  const catalog = useRef<{ key: string; years: YearReceipt[]; complete: boolean } | undefined>(undefined);
  const scoped = useRef<{ key: string; dates: DateCounts; years: Map<number, number> } | undefined>(undefined);
  const pending = useRef<Promise<LibraryQueryPage | undefined> | undefined>(undefined);
  const available = !!readPage;

  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const now = new Date();
      if (day !== now.toDateString() || zone !== Intl.DateTimeFormat().resolvedOptions().timeZone) publish();
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      clearTimeout(timer);
      timer = setTimeout(check, midnight.getTime() - now.getTime());
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [open, day, zone]);

  useEffect(() => {
    if (!open || shortcuts.current?.zone !== zone) shortcuts.current = undefined;
    // Reopening can immediately render a matching cached inventory even if
    // the page is temporarily busy. Keep those visible labels as well.
    if (open && catalog.current?.key === catalogKey && catalog.current.complete) {
      shortcuts.current = { zone, years: catalog.current.years.map(({ year }) => ({ year })) };
    }
  }, [open, catalogKey, zone]);

  useEffect(() => {
    // A cold scan can change visible pages faster than one probe completes.
    // Keep the walk alive only for this open editor, scan and local time zone.
    if (open && scanning && available) scan.current = { years: [], running: false, done: !!shortcuts.current?.years.length };
    return () => { scan.current = undefined; };
  }, [open, scanning, available, zone]);

  useEffect(() => {
    const { base: population, readPage: reader } = latest.current;
    if (!open || !ready || !revision || !reader) return;
    const walk = scan.current;
    if (walk?.running || walk?.done) return;
    let active = true;
    const current = () => (walk ? scan.current === walk : active && day === new Date().toDateString()) &&
      zone === Intl.DateTimeFormat().resolvedOptions().timeZone;
    const invalidate = () => {
      catalog.current = undefined;
      scoped.current = undefined;
      publish();
    };
    const read = async (scope: LibraryQuery, filter: DateFilter) => {
      // Let the previous scope's one dispatched request finish. Closed or superseded
      // editors never send the rest of their batch into the shared utility.
      if (pending.current) await pending.current.catch(() => undefined);
      if (!current()) return;
      const request = reader({ ...scope, sort: "date", direction: "desc", limit: 1, filters: [...(scope.filters ?? []), filter] });
      pending.current = request;
      try {
        const page = await request;
        if (!current() || !page) return undefined;
        if (!page.revision || (!walk && page.revision !== revision)) {
          invalidate();
          return undefined;
        }
        if (Number.isSafeInteger(page.total) && page.total >= 0) return page;
        return undefined;
      } catch (error) {
        if (current() && ["library-query-updating", "library-query-invalidated"].includes(libraryQueryErrorCode(error) ?? "")) invalidate();
        throw error;
      } finally {
        if (pending.current === request) pending.current = undefined;
      }
    };
    if (walk) {
      // Every global probe proves one year independently of the visible query.
      // Never subtract totals across scan revisions or reuse them for counts.
      const discover = async () => {
        while (current()) {
          const last = walk.years[walk.years.length - 1];
          const upper = last ? last.year - 1 : 9999;
          const page = upper < 0 ? { total: 0, items: [] } : await read({}, dateRange(0, upper));
          if (!page) return;
          if (!page.total) {
            walk.done = !!walk.years.length;
            return;
          }
          const year = observedYear(page, upper);
          if (year === undefined) return;
          walk.years.push({ year });
        }
      };
      walk.running = true;
      void discover().catch(() => undefined).finally(() => {
        walk.running = false;
        if (current() && walk.years.length) {
          // A busy query parks the walk. A later ready signal can resume at
          // the next year, while the confirmed shortcuts remain usable.
          shortcuts.current = { zone, years: [...walk.years] };
          publish();
        }
      });
      return;
    }
    const load = async () => {
      let global = catalog.current?.key === catalogKey ? catalog.current : { key: catalogKey, years: [], complete: false };
      const cached = global.complete;
      // Each probe jumps over every replay in the last observed year, including
      // gaps. Differences of successive cumulative totals are exact year counts.
      while (!global.complete) {
        const last = global.years[global.years.length - 1];
        const upper = last ? last.year - 1 : 9999;
        const page = upper < 0 ? { total: 0, items: [] } : await read({}, dateRange(0, upper));
        if (!page || (last && page.total >= last.remaining)) return;
        const years: YearReceipt[] = [...global.years];
        if (last) years[years.length - 1] = { ...last, count: last.remaining - page.total };
        if (page.total > 0) {
          const year = observedYear(page, upper);
          if (year === undefined) return;
          years.push({ year, remaining: page.total });
        }
        global = { key: catalogKey, years, complete: page.total === 0 };
        catalog.current = global;
      }
      // Publish one complete set. Rendering each cumulative query used to
      // move Custom range and its inputs down the panel one row at a time.
      if (!cached) {
        shortcuts.current = { zone, years: global.years.map(({ year }) => ({ year })) };
        publish();
      }
      // Recent moves continuously. Separate reads have no common as-of receipt.
      if (population.scope?.kind === "recent") return;
      const counts = scoped.current?.key === contextKey ? scoped.current : { key: contextKey, dates: {} as DateCounts, years: new Map<number, number>() };
      scoped.current = counts;
      for (const preset of relativeDates) {
        if (counts.dates[preset] !== undefined) continue;
        const page = await read(population, { field: "played", preset });
        if (!page) return;
        counts.dates[preset] = page.total;
        publish();
      }
      if (!Object.keys(population).length) return;
      for (const { year } of global.years) {
        if (counts.years.has(year)) continue;
        const page = await read(population, dateRange(year, year));
        if (!page) return;
        counts.years.set(year, page.total);
        publish();
      }
    };
    // A failed optional read leaves that count unavailable. A later open or
    // readiness/revision transition resumes from the last confirmed receipt.
    void load().catch(() => undefined);
    return () => { active = false; };
  }, [available, open, ready, scanning, revision, catalogKey, contextKey, day, zone]);

  const global = catalog.current?.key === catalogKey && catalog.current.complete ? catalog.current : undefined;
  const counts = scoped.current?.key === contextKey ? scoped.current : undefined;
  const showCounts = open && ready && !scanning && available && !!revision && query.scope?.kind !== "recent";
  const all = !Object.keys(base).length;
  const visible = global?.years ?? (shortcuts.current?.zone === zone ? shortcuts.current.years : []);
  const years = visible.map(({ year, count }) => ({ year, count: showCounts && global ? (all ? count : counts?.years.get(year)) : undefined }));
  const selected = query.filters?.find((filter): filter is Extract<DateFilter, { preset: "custom" }> =>
    filter.field === "played" && filter.preset === "custom");
  if (selected && /^\d{4}-01-01$/.test(selected.from) && selected.to === selected.from.slice(0, 4) + "-12-31") {
    const year = Number(selected.from.slice(0, 4));
    if (!years.some(option => option.year === year)) {
      years.push({ year, count: showCounts && global?.complete ? 0 : undefined });
      years.sort((a, b) => b.year - a.year);
    }
  }
  return { years, dateCounts: showCounts && counts ? { ...counts.dates } : undefined };
}
