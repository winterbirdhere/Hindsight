import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import type { LibraryFilter } from "../../../../../shared/library-query";

type DateFilter = Extract<LibraryFilter, { field: "played" }>;
type RelativePreset = Exclude<DateFilter["preset"], "custom">;
type Choice = DateFilter["preset"] | number;
type Bound = "from" | "to";
type Draft = { choice: Choice | null; from: string; to: string };
export type LibraryDateCounts = Partial<Record<RelativePreset, number>>;
export type LibraryDateYear = { year: number; count?: number };

interface Props {
  value: LibraryFilter | null;
  onChange: (filter: DateFilter | null) => void;
  dateCounts?: LibraryDateCounts;
  years?: readonly LibraryDateYear[];
}

const recentLabels: Record<RelativePreset, string> = { today: "Today", "7d": "Last 7 days", "30d": "Last 30 days" };
const recent = Object.keys(recentLabels) as RelativePreset[];
const empty: Draft = { choice: null, from: "", to: "" };

function wholeYear(from: string, to: string) {
  const year = from.slice(0, 4);
  return from === year + "-01-01" && to === year + "-12-31" ? Number(year) : null;
}

export function libraryDateSummary(filter: DateFilter): string {
  if (filter.preset === "custom") {
    const year = wholeYear(filter.from, filter.to);
    return year === null ? `${filter.from} – ${filter.to}` : filter.from.slice(0, 4);
  }
  return recentLabels[filter.preset].toLowerCase();
}

function readFilter(value: DateFilter | null): Draft {
  if (!value) return empty;
  if (value.preset !== "custom") return { ...empty, choice: value.preset };
  return { choice: wholeYear(value.from, value.to) ?? "custom", from: value.from, to: value.to };
}

function dateKey(filter: DateFilter | null) {
  return filter?.preset === "custom" ? filter.from + "/" + filter.to : filter?.preset ?? "";
}

function checkDate(raw: string, today: Date): { text: string } | { reason: string } {
  const digits = raw.replace(/-/g, "");
  if (/[^\d-]/.test(raw) || digits.length > 8) return { reason: "Use YYYY-MM-DD, like 2021-03-15." };
  const year = digits.slice(0, 4),
    month = digits.slice(4, 6),
    day = digits.slice(6, 8);
  const thisYear = today.getFullYear();
  if (Number(year.padEnd(4, "9")) < 2007 || Number(year.padEnd(4, "0")) > thisYear) {
    return { reason: `Use a year from 2007 to ${thisYear}.` };
  }
  if ((month.length === 1 && Number(month) > 1) || (month.length === 2 && (+month < 1 || +month > 12))) {
    return { reason: "Months go from 01 to 12." };
  }
  if (day) {
    const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
    if ((day.length === 1 && +day * 10 > lastDay) || (day.length === 2 && (+day < 1 || +day > lastDay))) {
      return { reason: `Days go from 01 to ${lastDay}.` };
    }
  }
  const text = year + (month ? "-" + month : "") + (day ? "-" + day : "");
  if (
    digits.length === 8 &&
    Number(year) === thisYear &&
    (Number(month) > today.getMonth() + 1 || (Number(month) === today.getMonth() + 1 && Number(day) > today.getDate()))
  ) {
    return { reason: "Use a date up to today." };
  }
  return { text };
}

export function LibraryDateFilterEditor({ value, onChange, dateCounts, years = [] }: Props) {
  const filter = value?.field === "played" ? value : null;
  const applied = dateKey(filter);
  const [draft, setDraft] = useState(() => readFilter(filter));
  const [observed, setObserved] = useState(applied);
  const [reason, setReason] = useState("");
  const ownChange = useRef<string | undefined>(undefined);
  const group = useRef<HTMLDivElement>(null);
  const id = useId();
  if (observed !== applied) {
    setObserved(applied);
    if (ownChange.current !== applied) {
      setDraft(readFilter(filter));
      setReason("");
    }
    ownChange.current = undefined;
  }

  const lastSelectedYear = useRef<number | null>(null);
  const sortedYears = [...years];
  // A click can precede its query echo. Keep the selected shortcut mounted
  // through that gap, even if a new inventory no longer contains this year.
  if (typeof draft.choice === "number" && draft.choice === lastSelectedYear.current &&
      !sortedYears.some(row => row.year === draft.choice)) {
    sortedYears.push({ year: draft.choice });
  }
  sortedYears.sort((a, b) => b.year - a.year);
  // A saved year with no indexed plays still opens with both of its original dates.
  const selected =
    typeof draft.choice === "number" && !sortedYears.some((row) => row.year === draft.choice) ? "custom" : draft.choice;
  const choices: Choice[] = [...recent, ...sortedYears.map((row) => row.year), "custom"];
  const yearOrder = sortedYears.map(row => row.year).join(",");

  useLayoutEffect(() => {
    lastSelectedYear.current = typeof selected === "number" ? selected : null;
  }, [selected]);

  useLayoutEffect(() => {
    group.current?.querySelector<HTMLButtonElement>("[tabindex='0']")?.focus();
  }, []);

  useLayoutEffect(() => {
    // Late year rows can push a saved year or an active input below the
    // scrollport. Keep focus and the caret in place. Counts never scroll it.
    const body = group.current?.closest<HTMLElement>(".lib-filter-body");
    const target = document.activeElement;
    if (!body || !target || !body.contains(target)) return;
    const bounds = body.getBoundingClientRect(), focused = target.getBoundingClientRect();
    if (focused.bottom > bounds.bottom) body.scrollTop += focused.bottom - bounds.bottom + 4;
    else if (focused.top < bounds.top) body.scrollTop -= bounds.top - focused.top + 4;
  }, [yearOrder]);

  function publish(next: DateFilter | null) {
    const key = dateKey(next);
    if (key !== applied) {
      ownChange.current = key;
      onChange(next);
    }
  }

  function pick(choice: Choice) {
    setReason("");
    if (choice === selected) {
      setDraft(empty);
      publish(null);
    } else if (choice === "custom") {
      setDraft({ from: draft.from, to: draft.to, choice });
    } else if (typeof choice === "number") {
      const year = String(choice).padStart(4, "0");
      const from = year + "-01-01",
        to = year + "-12-31";
      setDraft({ choice, from, to });
      publish({ field: "played", preset: "custom", from, to });
    } else {
      setDraft({ ...empty, choice });
      publish({ field: "played", preset: choice });
    }
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, choice: Choice) {
    const index = choices.indexOf(choice),
      size = choices.length;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = (index + 1) % size;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = (index + size - 1) % size;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = size - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    group.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
    if (choices[next] !== selected) pick(choices[next]);
  }

  function radio(choice: Choice, label: string, count?: number) {
    const countId = `${id}-${choice}-count`;
    return (
      <button
        type="button"
        role="radio"
        key={choice}
        className="lib-filter-tab"
        aria-checked={selected === choice}
        aria-label={label}
        aria-describedby={count === undefined ? undefined : countId}
        tabIndex={choice === (selected ?? choices[0]) ? 0 : -1}
        onClick={() => pick(choice)}
        onKeyDown={(event) => navigate(event, choice)}
      >
        {label}
        {count !== undefined && (
          <span className="lib-filter-choice-count" id={countId}>
            {count.toLocaleString()}
            <span className="lib-sr">{count === 1 ? " replay" : " replays"}</span>
          </span>
        )}
      </button>
    );
  }

  function edit(event: ChangeEvent<HTMLInputElement>, bound: Bound) {
    const input = event.currentTarget;
    const result = checkDate(input.value, new Date());
    if ("reason" in result) {
      setReason(result.reason);
      return;
    }
    setReason("");
    if (result.text !== input.value) {
      // Keep the caret beside the same digit when auto-inserting a separator in mid-string.
      const digitsBefore = input.value.slice(0, input.selectionStart ?? input.value.length).replace(/-/g, "").length;
      const offset = digitsBefore + Number(digitsBefore > 4) + Number(digitsBefore > 6);
      input.value = result.text;
      input.setSelectionRange(offset, offset);
    }
    const next: Draft = { ...draft, choice: "custom", [bound]: result.text };
    setDraft(next);
    if (!next.from && !next.to) publish(null);
    if (next.from.length === 10 && next.to.length === 10) {
      const [from, to] = next.from <= next.to ? [next.from, next.to] : [next.to, next.from];
      publish({ field: "played", preset: "custom", from, to });
    }
  }

  function swapOnBlur() {
    if (draft.from.length === 10 && draft.to.length === 10 && draft.from > draft.to) {
      setDraft({ ...draft, from: draft.to, to: draft.from });
    }
  }

  function input(bound: Bound, label: string) {
    return (
      <input
        className="lib-filter-value-input lib-filter-date-input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={label}
        aria-describedby={id + "-reason"}
        value={draft[bound]}
        onFocus={() => {
          // The year inventory can arrive after the saved range. Keep the field being edited mounted.
          if (typeof draft.choice === "number") setDraft({ ...draft, choice: "custom" });
        }}
        onChange={(event) => edit(event, bound)}
        onBlur={swapOnBlur}
      />
    );
  }

  return (
    <>
      <div className="lib-filter-date-choices" role="radiogroup" aria-label="Played" ref={group}>
        <div className="lib-filter-tabs lib-filter-date-recent">
          {recent.map((preset) => radio(preset, recentLabels[preset], dateCounts?.[preset]))}
        </div>
        <div className="lib-filter-tabs lib-filter-date-years">
          <span>Year</span>
          <div className="lib-filter-year-list">
            {!sortedYears.length && <span className="lib-filter-year-empty">No years to show yet</span>}
            {sortedYears.map((row) => radio(row.year, String(row.year), row.count))}
          </div>
        </div>
        <div className="lib-filter-tabs lib-filter-date-custom">{radio("custom", "Custom range")}</div>
      </div>
      {selected === "custom" && (
        <>
          <div className="lib-filter-value-row">
            From {input("from", "From date")} to {input("to", "To date")}
          </div>
          <div className="lib-filter-reason" id={id + "-reason"} role="status" data-refused={Boolean(reason)}>
            {reason}
          </div>
        </>
      )}
    </>
  );
}
