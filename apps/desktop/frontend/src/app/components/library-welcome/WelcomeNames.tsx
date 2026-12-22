import { useState, type KeyboardEvent, type MouseEvent } from "react";
import { Box } from "@mui/material";
import { welcomeNamesSx } from "./welcome-style";

export interface WelcomeNameSuggestion { value: string; count: number; /** A typed name whose replays are still being counted. */ checking?: boolean }
export interface WelcomeNamesProps {
  /** Rows in display order. A count of 0 marks a typed name with no replays yet. */
  suggestions: WelcomeNameSuggestion[];
  picked: string[];
  onToggle(name: string, row: HTMLElement): void;
  onAdd(name: string): void;
  error?: string;
  disabled?: boolean;
  /** The row whose mark is playing its approach ring. */
  hitting?: string;
}

/** The names editor's existing limits and copy. */
export const WELCOME_NAME_LIMITS = { names: 100, length: 256, message: "Use up to 100 names, each at most 256 characters." } as const;
const fmt = (value: number) => value.toLocaleString("en-US");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function welcomeNamesSummary(suggestions: WelcomeNameSuggestion[], picked: string[]): { names: number; replays: number } {
  const replays = suggestions.filter(row => picked.some(name => same(name, row.value))).reduce((sum, row) => sum + row.count, 0);
  return { names: picked.length, replays };
}

export function WelcomeNames(props: WelcomeNamesProps) {
  const { suggestions, picked, disabled } = props;
  const [draft, setDraft] = useState("");
  const [limit, setLimit] = useState(false);
  const max = Math.max(1, ...suggestions.map(row => row.count));
  const summary = welcomeNamesSummary(suggestions, picked);
  const isPicked = (name: string) => picked.some(value => same(value, name));
  const uncertain = suggestions.some(row => row.checking && isPicked(row.value));

  const toggle = (name: string, event: MouseEvent<HTMLButtonElement>) => {
    const row = event.currentTarget.closest("li");
    if (!isPicked(name) && picked.length >= WELCOME_NAME_LIMITS.names) return setLimit(true);
    setLimit(false);
    if (row) props.onToggle(name, row);
  };
  const add = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const name = draft.trim();
    if (!name) return;
    if (name.length > WELCOME_NAME_LIMITS.length || (!isPicked(name) && picked.length >= WELCOME_NAME_LIMITS.names)) return setLimit(true);
    setLimit(false);
    setDraft("");
    props.onAdd(name);
  };
  const message = limit ? WELCOME_NAME_LIMITS.message : props.error;

  return (
    <Box sx={welcomeNamesSx}>
      <ul className="wl-names">
        {suggestions.map(row => {
          const on = isPicked(row.value);
          return (
            <li key={row.value} data-name={row.value}
              className={`wl-row${on ? " wl-on" : ""}${props.hitting && same(props.hitting, row.value) ? " wl-hitting" : ""}`}>
              <button type="button" aria-pressed={on} disabled={disabled} onClick={event => toggle(row.value, event)}>
                <span className="wl-nm">
                  {row.value}
                  {row.count === 0 && !row.checking && <span className="wl-sub">No replays under this name yet</span>}
                </span>
                <span className="wl-ct">{row.count ? fmt(row.count) : "—"}</span>
                <span className="wl-mk" aria-hidden="true">
                  <svg className="wl-pl" viewBox="0 0 12 12"><path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  <svg className="wl-ck" viewBox="0 0 12 12"><path d="M2.5 6.3 5 8.6l4.6-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
                <span className="wl-share" aria-hidden="true"><i style={{ width: `${row.count ? Math.max(2, (row.count / max) * 100) : 0}%` }} /></span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="wl-add">
        <input aria-label="Add a name" placeholder="Add another name" maxLength={WELCOME_NAME_LIMITS.length} value={draft} disabled={disabled}
          onChange={event => { setDraft(event.target.value); setLimit(false); }} onKeyDown={add} />
        <kbd aria-hidden="true">Enter</kbd>
      </div>
      <p className="wl-summary">
        {summary.names ? <>{summary.names} {summary.names === 1 ? "name" : "names"} · {uncertain
          ? "Replay total unavailable" : <>Me matches <b>{fmt(summary.replays)}</b> replays</>}</> : "No names yet"}
      </p>
      {message && <p className="wl-error" role="alert">{message}</p>}
    </Box>
  );
}
