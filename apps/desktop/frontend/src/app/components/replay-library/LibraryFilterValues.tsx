import { useId, useLayoutEffect, useRef, useState } from "react";
import type { LibraryFilter, LibraryFilterField } from "../../../../../shared/library-query";
import { LibraryDateFilterEditor, libraryDateSummary, type LibraryDateCounts, type LibraryDateYear } from "./LibraryDateFilterEditor";

type ValueFilter = Extract<LibraryFilter, { min: number | null } | { op: string } | { field: "played" }>;
type NumberField = Exclude<ValueFilter["field"], "played">;
type Operator = Extract<ValueFilter, { op: string }>["op"];
interface Props {
  field: LibraryFilterField;
  value: LibraryFilter | null;
  onChange(value: LibraryFilter | null): void;
  dateCounts?: LibraryDateCounts;
  years?: readonly LibraryDateYear[];
}
type Preset = readonly [label: string, lower: number | null, upper: number | null];
const numbers: Record<NumberField, { label: string; unit: string; presets: Preset[] }> = {
  stars: { label: "Star rating", unit: "★", presets: [] },
  bpm: { label: "BPM", unit: "bpm", presets: [["≤ 160", null, 160], ["160–200", 160, 200], ["200–240", 200, 240], ["240 +", 240, null]] },
  len: { label: "Length", unit: "m:ss", presets: [["≤ 2:00", null, 120], ["2–4 min", 120, 240], ["≥ 4:00", 240, null]] },
  pp: { label: "PP", unit: "pp", presets: [["300 +", 300, null], ["400 +", 400, null], ["500 +", 500, null], ["700 +", 700, null]] },
  bias: { label: "Timing bias", unit: "ms", presets: [["within ±3 ms", -3, 3], ["early", null, -3], ["late", 3, null]] },
  acc: { label: "Accuracy", unit: "%", presets: [["≥ 99%", 99, null], ["≥ 98%", 98, null], ["≥ 95%", 95, null]] },
  miss: { label: "Misses", unit: "misses", presets: [["none", null, 0], ["≤ 2", null, 2], ["≤ 5", null, 5], ["10 +", 10, null]] },
  ur: { label: "UR", unit: "UR", presets: [["≤ 80", null, 80], ["≤ 100", null, 100], ["≥ 120", 120, null]] },
};
const limits: Record<Exclude<NumberField, "len">, { min: number; max: number; decimals: number }> = {
  stars: { min: 0, max: 20, decimals: 2 },
  bpm: { min: 0, max: 999, decimals: 1 },
  pp: { min: 0, max: 9999, decimals: 1 },
  bias: { min: -99.9, max: 99.9, decimals: 1 },
  acc: { min: 0, max: 100, decimals: 2 },
  miss: { min: 0, max: 99999, decimals: 0 },
  ur: { min: 0, max: 999, decimals: 1 },
};
const operators: Record<Operator, string> = { atLeast: "At least", atMost: "At most", between: "Between" };
const bases = { replay: "Replay stars, with mods", map: "Map stars, no mods" } as const;
const comparison = (field: string): field is "acc" | "miss" | "ur" => field === "acc" || field === "miss" || field === "ur";

export function formatValue(field: NumberField, value: number | null) {
  if (value === null) return "";
  const raw = String(value);
  if (field !== "len" || raw.includes("e") || !Number.isSafeInteger(Math.trunc(value))) return raw;
  const [whole, fraction] = raw.split(".");
  return `${Math.floor(value / 60)}:${String(Number(whole) % 60).padStart(2, "0")}${fraction ? "." + fraction : ""}`;
}

export function libraryValueSummary(filter: ValueFilter): string {
  if (filter.field === "played") return libraryDateSummary(filter);
  if ("op" in filter) {
    if (filter.field === "miss" && filter.op === "atMost" && filter.a === 0) return "none";
    const number = filter.op === "between" ? `${filter.a}–${filter.b}` : `${filter.op === "atLeast" ? "≥" : "≤"} ${filter.a}`;
    return number + (filter.field === "acc" ? "%" : "");
  }
  const { field, min, max } = filter;
  if (field === "len" && min === null && max !== null) return `≤ ${formatValue(field, max)}`;
  if (field === "len" && min !== null && max === null) return `≥ ${formatValue(field, min)}`;
  if (field === "bpm" && min === null && max === 160) return "≤ 160 bpm";
  const prefix = field === "stars" && filter.basis === "map" ? "map " : "";
  const suffix = field === "stars" ? "★" : field === "len" ? "" : " " + numbers[field].unit;
  const format = (n: number) => (field === "bias" && n > 0 ? "+" : "") + formatValue(field, n);
  if (min === null && max !== null) return `${prefix}up to ${format(max)}${suffix}`;
  if (min !== null && max === null) return `${prefix}${format(min)}${suffix} +`;
  return min !== null && max !== null ? `${prefix}${format(min)}–${format(max)}${suffix}` : "";
}

interface Draft {
  first: string;
  second: string;
  basis: "map" | "replay";
  op: Operator;
}
function readDraft(field: NumberField, value: LibraryFilter | null): Draft {
  const draft: Draft = { first: "", second: "", basis: "replay", op: field === "acc" ? "atLeast" : "atMost" };
  if (!value || value.field !== field) return draft;
  if ("op" in value) return { ...draft, op: value.op, first: String(value.a), second: formatValue(value.field, value.b) };
  if ("min" in value) return { ...draft, first: formatValue(value.field, value.min), second: formatValue(value.field, value.max),
    ...(value.field === "stars" && { basis: value.basis }) };
  return draft;
}

// Entry limits apply only to new text. Saved query values can have greater precision or a wider range.
function refusal(field: NumberField, text: string): string {
  if (!text) return "";
  if (field === "len") {
    if (/^\d{1,4}$/.test(text)) return Number(text) <= 5999 ? "" : "Use up to 99:59.";
    return /^\d{1,2}:(?:[0-5]\d?)?$/.test(text) ? "" : "Use m:ss, like 3:30.";
  }
  const { min, max, decimals } = limits[field];
  const digits = field === "bias" && text.startsWith("-") ? text.slice(1) : text;
  if (!decimals && !/^\d+$/.test(digits)) return "Whole numbers only.";
  if (!/^\d*(?:\.\d*)?$/.test(digits)) return "Numbers only.";
  const fraction = digits.split(".")[1];
  if (fraction && fraction.length > decimals) return decimals === 1 ? "Up to 1 decimal." : "Up to 2 decimals.";
  const value = Number(text);
  if (value > max || value < min) {
    const unit = field === "miss" ? "" : (field === "acc" || field === "stars" ? "" : " ") + numbers[field].unit;
    return "Use " + min + " to " + max.toLocaleString("en-US") + unit + ".";
  }
  return "";
}

// null is an empty bound; undefined is accepted, incomplete text that must not replace the applied filter.
function readNumber(field: NumberField, text: string): number | null | undefined {
  if (!text) return null;
  if (text.endsWith(".") || text === "-") return undefined;
  if (field === "len" && text.includes(":")) {
    const [minutes, seconds] = text.split(":");
    if (seconds.length < 2) return undefined;
    const [wholeSeconds, fraction] = seconds.split(".");
    const whole = Number(minutes) * 60 + Number(wholeSeconds);
    return fraction ? Number(String(whole) + "." + fraction) : whole;
  }
  return Number(text);
}

function evaluate(field: NumberField, draft: Draft): ValueFilter | null | undefined {
  let first = readNumber(field, draft.first), second = readNumber(field, draft.second);
  if (first === undefined || second === undefined) return undefined;
  if (first === null && second === null) return null;
  if (first !== null && second !== null && first > second) [first, second] = [second, first];
  if (comparison(field)) {
    if (first === null || (draft.op === "between" && second === null)) return undefined;
    return { field, op: draft.op, a: first, b: draft.op === "between" ? second : null };
  }
  return field === "stars" ? { field, basis: draft.basis, min: first, max: second } : { field, min: first, max: second };
}

function TextChoices<T extends string>({ label, choices, selected, onPick }: {
  label: string; choices: Record<T, string>; selected: T | null; onPick(choice: T): void;
}) {
  const keys = Object.keys(choices) as T[];
  return <div role="radiogroup" aria-label={label} className="lib-filter-tabs">
    {keys.map((key, i) => {
      return <button key={key} type="button" role="radio" className="lib-filter-tab" aria-checked={selected === key}
        aria-label={choices[key]}
        tabIndex={(selected ?? keys[0]) === key ? 0 : -1} onClick={() => onPick(key)}
        onKeyDown={event => {
          let target: number;
          switch (event.key) {
            case "ArrowRight": case "ArrowDown": target = (i + 1) % keys.length; break;
            case "ArrowLeft": case "ArrowUp": target = (i + keys.length - 1) % keys.length; break;
            case "Home": target = 0; break;
            case "End": target = keys.length - 1; break;
            default: return;
          }
          event.preventDefault();
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[target]?.focus();
          if (selected !== keys[target]) onPick(keys[target]);
        }}>
        {choices[key]}
      </button>;
    })}
  </div>;
}

export function LibraryNumericFilterEditor({ field, value, onChange, dateCounts, years }: Props) {
  if (field === "played") return <LibraryDateFilterEditor value={value} onChange={onChange} dateCounts={dateCounts} years={years} />;
  if (!Object.prototype.hasOwnProperty.call(numbers, field)) return null;
  return <ValueEditor key={field} value={value} onChange={onChange} field={field as NumberField} />;
}

function ValueEditor({ field, value, onChange }: Pick<Props, "value" | "onChange"> & { field: NumberField }) {
  const initial = readDraft(field, value);
  const applied = JSON.stringify(initial);
  const [draft, setDraft] = useState(initial);
  const [observed, setObserved] = useState(applied);
  const pendingEcho = useRef<string | undefined>(undefined);
  const container = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  const [reason, setReason] = useState("");
  // Preserve the literal under the caret on our own query echo, but accept external chip removal or replacement.
  if (observed !== applied) {
    setObserved(applied);
    if (pendingEcho.current !== applied) {
      setDraft(initial);
      setReason("");
    }
    pendingEcho.current = undefined;
  }
  useLayoutEffect(() => {
    container.current?.querySelector<HTMLElement>("input, button[tabindex='0']")?.focus();
  }, []);
  function edit(next: Draft) {
    setDraft(next);
    setReason("");
    const filter = evaluate(field, next);
    if (filter === undefined) return;
    const signature = JSON.stringify(readDraft(field, filter));
    if (signature !== applied) {
      pendingEcho.current = signature;
      onChange(filter);
    }
  }
  function commitDisplay(which: "first" | "second") {
    const first = readNumber(field, draft.first), second = readNumber(field, draft.second);
    const reversed = first != null && second != null && first > second;
    const number = which === "first" ? first : second;
    if (field === "len" && number != null) {
      const formatted = { ...draft, [which]: formatValue(field, number) };
      setDraft(reversed ? { ...formatted, first: formatted.second, second: formatted.first } : formatted);
    } else if (reversed) {
      setDraft({ ...draft, first: draft.second, second: draft.first });
    }
  }
  function input(which: "first" | "second", label: string) {
    return <input type="text" inputMode={field === "bias" ? "text" : field === "len" || field === "miss" ? "numeric" : "decimal"}
      autoComplete="off" className="lib-filter-value-input" aria-label={label} aria-describedby={reasonId}
      value={draft[which]} onChange={event => {
        const text = event.target.value.replaceAll("−", "-");
        const why = refusal(field, text);
        if (why) setReason(why);
        else edit({ ...draft, [which]: text });
      }} onBlur={() => commitDisplay(which)} />;
  }
  const config = numbers[field];
  const cmp = comparison(field);
  const showSecond = !cmp || draft.op === "between";
  function presetDraft([, min, max]: Preset): Draft {
    return { ...draft, op: min === null ? "atMost" : "atLeast", first: formatValue(field, cmp ? min ?? max : min),
      second: formatValue(field, cmp ? null : max) };
  }
  const appliedCandidate = evaluate(field, initial);
  return <div ref={container}>
    {field === "stars" && <TextChoices label="Star basis" choices={bases} selected={draft.basis}
      onPick={basis => edit({ ...draft, basis })} />}
    {cmp && <TextChoices label="Comparison" choices={operators} selected={draft.op}
      onPick={op => edit({ ...draft, op, second: op === "between" ? draft.second : "" })} />}
    <div className="lib-filter-value-row">
      {showSecond ? "From" : operators[draft.op]}
      {input("first", cmp ? config.label + " value" : "Minimum " + config.label.toLowerCase())}
      {showSecond && <>to {input("second", cmp ? config.label + " upper value" : "Maximum " + config.label.toLowerCase())}</>}
      <span className="lib-filter-value-unit">{config.unit}</span>
    </div>
    <div className="lib-filter-reason" role="status" id={reasonId} data-refused={Boolean(reason)}>{reason}</div>
    {config.presets.length > 0 && <div className="lib-filter-presets" role="group" aria-label="Quick presets">
      <span>Quick</span>
      {config.presets.map(preset => {
        const next = presetDraft(preset);
        const candidate = evaluate(field, next);
        const selected = !!appliedCandidate && JSON.stringify(appliedCandidate) === JSON.stringify(candidate);
        return <button key={preset[0]} type="button" className="lib-filter-preset" aria-pressed={selected}
          onClick={() => edit(selected ? { ...draft, first: "", second: "" } : next)}>{preset[0]}</button>;
      })}
    </div>}
  </div>;
}
