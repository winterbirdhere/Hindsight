import { useId, useState, type CSSProperties } from "react";
import { Tooltip } from "@mui/material";
import { FULL_MAP_MOD_ICONS } from "../../../assets/full-map-mod-icons";
import { buildFullMapReplayMods } from "../../services/analysis/full-map-analysis-view-model";
import type { LibraryFilter, LibraryFilterField } from "../../../../../shared/library-query";
import { conflictingMod, requiredModsConflict } from "../../../../../shared/library-mod-filter";
import { libraryGradeColor } from "./library-score-format";
import { LibraryIcon } from "./library-view-controls";
import type { ReplayLibraryViewProps } from "./library-view-types";

type ModFilter = Extract<LibraryFilter, { field: "mods" }>;
type FacetSelection = Extract<LibraryFilter, { values: string[] }>;
type Option = { value: string; label?: string; count?: number };
type Match = "all" | "any" | "exactly";
type Change = (filter: LibraryFilter | null) => void;

interface ChoiceEditorProps {
  field: LibraryFilterField;
  value: LibraryFilter | null;
  onChange: Change;
  rows: Option[];
  find: string;
  onFind: (text: string) => void;
  more: boolean;
  loading: boolean;
  onMore: () => void;
  myNames?: ReplayLibraryViewProps["myNames"];
  savedNames: string[];
  meCount: number | null;
  onManageNames: () => void;
  canManageNames: boolean;
}

const MOD_CODES = ["HD", "HR", "DT", "NC", "HT", "EZ", "FL", "NF", "SO", "SD", "PF", "CL", "RX", "AP"];
const GRADES = ["SS", "S", "A", "B", "C", "D", "F"];
const MATCHES = [
  ["all", "All selected mods"],
  ["any", "Any selected mod"],
] as const;

// Resolve one acronym at a time: the chooser must show both DT and NC, and SD and PF.
const modArtwork = (acronym: string) => buildFullMapReplayMods([acronym])[0];
const regularMods = MOD_CODES.map((acronym) => ({ acronym, artwork: modArtwork(acronym) }));

function modSides(filter: ModFilter | null) {
  const required = filter && filter.mode !== "excludes" ? filter.mods : [];
  const excluded = filter?.mode === "excludes" ? filter.mods : filter?.excludedMods ?? [];
  const noMod = filter?.mode === "exactly" && !required.length;
  const match: Match = filter?.mode === "exactly" ? "exactly" : filter?.match ?? "all";
  return { required, excluded, noMod, match };
}

export function formatLibraryModsSummary(filter: ModFilter | null): string {
  const { required, excluded, noMod, match } = modSides(filter);
  if (noMod) return "No Mod only";
  const parts: string[] = [];
  if (required.length) {
    const prefix = match === "exactly" ? "Only" : match === "any" ? "Any of" : "Requires";
    parts.push(`${prefix} ${required.join(match === "any" ? " or " : " + ")}`);
  }
  if (excluded.length) parts.push(`Excludes ${excluded.join(", ")}`);
  return parts.join(" · ") || "Any mods";
}

function modFilter(required: string[], excluded: string[], match: Match): ModFilter | null {
  if (!required.length)
    return excluded.length ? { field: "mods", mode: "excludes", match: null, mods: excluded } : null;
  return {
    field: "mods",
    mode: match === "exactly" ? "exactly" : "includes",
    match: match === "exactly" ? null : match,
    mods: required,
    ...(excluded.length ? { excludedMods: excluded } : {}),
  };
}

function Mods({ value, onChange }: { value: ModFilter | null; onChange: Change }) {
  const groupId = useId();
  const { required, excluded, noMod, match } = modSides(value);
  const extraMods = [...new Set([...required, ...excluded])].filter((mod) => !MOD_CODES.includes(mod));
  const mods = [...regularMods, ...extraMods.map((acronym) => ({ acronym, artwork: modArtwork(acronym) }))];
  // Offer Any before a second choice, even if that choice could never be required alongside the first.
  const showMatch = required.length >= 2 || (required.length === 1 &&
    (match === "any" || mods.some(({ acronym }) => conflictingMod(acronym, required))));
  const conflict = match === "any" ? requiredModsConflict(required) : undefined;
  return (
    <>
      <div className="lib-filter-mod-summary">
        <span>{formatLibraryModsSummary(value)}</span>
        <button
          type="button"
          aria-pressed={noMod}
          onClick={() => onChange(noMod ? null : { field: "mods", mode: "exactly", match: null, mods: [] })}
        >
          No Mod only
        </button>
      </div>
      <div role="group" aria-label="Mods" className="lib-filter-mod-grid" data-no-mod={noMod}>
        {mods.map(({ acronym, artwork }) => {
          const included = required.includes(acronym),
            omitted = excluded.includes(acronym);
          const state = included && omitted ? "both" : included ? "required" : omitted ? "excluded" : "unused";
          const other = match === "any" ? undefined : conflictingMod(acronym, required);
          // Excludes SD matches both SD and PF, including when the required side is exact.
          const wouldExcludePerfect = acronym === "SD" && required.includes("PF");
          const perfectExcluded = acronym === "PF" && excluded.includes("SD");
          const blocked = state === "unused" && !!other && wouldExcludePerfect;
          const action = state === "unused" && !other && !perfectExcluded ? "require"
            : omitted || wouldExcludePerfect ? "clear" : "exclude";
          const reason = omitted ? "" : perfectExcluded || (wouldExcludePerfect && action !== "require")
            ? "Excluding SD also excludes PF."
            : other ? `${acronym} and ${other} cannot be required together.` : "";
          const description = state === "both" ? "required and excluded" : state === "unused" ? "not used" : state;
          const name = artwork?.name ?? acronym;
          const hint = reason ? ` ${reason}` : "";
          return (
            <Tooltip key={acronym} title={`${name} (${acronym})${hint}`} describeChild disableInteractive placement="top">
              <button
                type="button"
                className="lib-filter-mod"
                data-state={state}
                aria-disabled={blocked || undefined}
                aria-label={`${name}: ${description}.${blocked ? "" : ` Click to ${action}.`}${hint}`}
                onClick={() => {
                  if (blocked) return;
                  const nextRequired =
                    action === "require" ? [...required, acronym] : required.filter((v) => v !== acronym);
                  const nextExcluded =
                    action === "exclude" ? [...excluded, acronym] : excluded.filter((v) => v !== acronym);
                  onChange(modFilter(nextRequired, nextExcluded, noMod ? "all" : match));
                }}
              >
                {artwork ? (
                  <img src={FULL_MAP_MOD_ICONS[artwork.mod]} alt="" draggable={false} />
                ) : (
                  <span aria-hidden="true" className="lib-filter-mod-fallback">
                    {acronym}
                  </span>
                )}
              </button>
            </Tooltip>
          );
        })}
      </div>
      <div className="lib-filter-mod-legend" aria-hidden="true">
        <span data-state="required">Required</span>
        <span data-state="excluded">Excluded</span>
        <span>Click again to change</span>
      </div>
      {required.length > 0 && (
        <label className="lib-filter-choice-row lib-filter-exact-mods" data-checked={match === "exactly"}>
          <input type="checkbox" checked={match === "exactly"} disabled={!!conflict}
            onChange={event => onChange(modFilter(required, excluded, event.target.checked ? "exactly" : "all"))} />
          <span className="lib-filter-choice-label">No other mods</span>
        </label>
      )}
      {showMatch && match !== "exactly" && (
        <div className="lib-filter-mod-match" role="radiogroup" aria-label="Required mods match">
          <span>Match</span>
          {MATCHES.map(([key, label]) => (
            <label key={key}>
              <input
                type="radio"
                name={groupId}
                checked={match === key}
                disabled={key === "all" && !!conflict}
                onChange={() => onChange(modFilter(required, excluded, key))}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}
      {conflict && <p className="lib-note" role="status">{conflict} Remove one to switch to All or No other mods.</p>}
    </>
  );
}

function Count({ count, id }: { count?: number; id?: string }) {
  if (count === undefined)
    return (
      <>
        <span id={id} className="lib-sr">Count unavailable</span>
        <span aria-hidden="true" className="lib-filter-choice-count-placeholder">&nbsp;</span>
      </>
    );
  return (
    <span className="lib-filter-choice-count" id={id}>
      {count.toLocaleString()}
      <span className="lib-sr">{count === 1 ? " replay" : " replays"}</span>
    </span>
  );
}

function Grades({ values, rows, onChange }: { values: string[]; rows: Option[]; onChange: Change }) {
  const id = useId();
  // Retain explicit historic silver grades without changing the seven ordinary choices.
  const shown = [...GRADES, ...values.filter((grade) => !GRADES.includes(grade))];
  return (
    <div className="lib-filter-grades" role="group" aria-label="Grades" data-empty={!values.length}>
      {shown.map((grade) => {
        const selected = values.includes(grade),
          count = rows.find((row) => row.value === grade)?.count;
        return (
          <button
            key={grade}
            type="button"
            className="lib-filter-grade"
            aria-pressed={selected}
            style={{ "--grade-color": libraryGradeColor({ grade, mods: [] }) } as CSSProperties}
            aria-label={`Grade ${grade}: ${selected ? "selected" : "not selected"}`}
            aria-describedby={`${id}-${grade}`}
            onClick={() => {
              const next = selected ? values.filter((value) => value !== grade) : [...values, grade];
              onChange(next.length ? { field: "grade", values: next } : null);
            }}
          >
            <span className="lib-filter-grade-letter">{grade}</span>
            <Count id={`${id}-${grade}`} count={count} />
          </button>
        );
      })}
    </div>
  );
}

function ChoiceRow({
  row,
  checked,
  onChange,
  radioName,
  tier,
  note,
  subline,
  accessibleName,
}: {
  row: Option;
  checked: boolean;
  onChange: () => void;
  radioName?: string;
  tier?: string;
  note?: string;
  subline?: string;
  accessibleName?: string;
}) {
  const id = useId(),
    label = row.label ?? row.value;
  const tierName = tier === "pfc" ? ", perfect full combo" : tier === "fc" ? ", full combo" : "";
  return (
    <label className="lib-filter-choice-row" data-checked={checked}>
      <input
        type={radioName ? "radio" : "checkbox"}
        name={radioName}
        checked={checked}
        onChange={onChange}
        aria-label={accessibleName ?? label + tierName}
        aria-describedby={`${subline ? `${id}-sub ` : ""}${note ? `${id}-note ` : ""}${id}-count`}
      />
      {tier && <span className="lib-combo-dot" data-tier={tier} aria-hidden="true" />}
      <span className="lib-filter-choice-label lib-option-copy">
        {label}
        {note && (
          <span id={`${id}-note`} className="lib-note">
            {note}
          </span>
        )}
        {subline && (
          <span className="lib-filter-me-names" id={`${id}-sub`}>
            {subline}
          </span>
        )}
      </span>
      <Count id={`${id}-count`} count={row.count} />
    </label>
  );
}

function SingleChoice({
  field,
  values,
  rows,
  onChange,
}: {
  field: "result" | "submission";
  values: string[];
  rows: Option[];
  onChange: Change;
}) {
  const id = useId();
  const [details, setDetails] = useState(false);
  return (
    <>
      <div role="radiogroup" aria-label={field === "result" ? "Result" : "Score submission"}>
        {rows.map((row) => (
          <ChoiceRow
            key={row.value}
            row={row}
            radioName={id}
            tier={field === "result" && (row.value === "fc" || row.value === "pfc") ? row.value : undefined}
            checked={row.value === (values[0] ?? "all")}
            onChange={() => onChange(row.value === "all" ? null : { field, values: [row.value] })}
          />
        ))}
      </div>
      <button
        type="button"
        aria-expanded={details}
        aria-controls={`${id}-rules`}
        className="lib-filter-details-link"
        onClick={() => setDetails((open) => !open)}
      >
        {details ? "Hide details" : field === "result" ? "How results are decided" : "What these mean"}
      </button>
      <div id={`${id}-rules`} className="lib-filter-choice-details" hidden={!details}>
        {field === "result" ? <>
          <p><strong>Passed</strong> includes recorded passes, confirmed full combos and passes inferred from replay analysis
            through the end of the map.</p>
          <p><strong>Failed</strong> includes recorded failures and saved lazer scores with rank F.
            Hindsight can also infer a failure when a stable replay ends at zero life without No Fail.</p>
          <p><strong>Unknown</strong> means evidence is missing or conflicting. Choose “Analysis failed” under Analysis state
            to find calculation problems.</p>
          <p>A <strong>PFC</strong> reaches maximum combo with zero misses. Below maximum combo, an <strong>FC</strong> requires
            a score record or replay analysis confirming zero misses, slider breaks and missed slider ticks.
            Missed slider ends are allowed.</p>
        </> : "Offline records explicitly report no online score ID. Unknown means the saved evidence is missing or conflicting."}
      </div>
    </>
  );
}

function MultipleChoices(
  props: ChoiceEditorProps & { field: FacetSelection["field"]; selection: FacetSelection | null },
) {
  const { field, selection, rows, onChange, find, onFind, savedNames, meCount, myNames } = props;
  const values = selection?.values ?? [],
    player = field === "player",
    hasSearch = player || field === "mapper";
  const me = selection?.field === "player" && selection.me === true;
  const write = (next: string[], useMe = me) => {
    if (player && useMe) onChange({ field: "player", values: next, me: true });
    else onChange(next.length ? { field, values: next } : null);
  };
  const folded = (value: string) => (player ? value.toLowerCase() : value);
  const knownValues = new Set(rows.map((row) => folded(row.value)));
  const options = [
    ...rows,
    ...values.filter((value) => !knownValues.has(folded(value))).map((value) => ({ value, label: value })),
  ];
  const myFolded = new Set(savedNames.map((name) => name.toLowerCase()));
  const setupHint = useId();
  return (
    <>
      {player && (
        <div className="lib-filter-me">
          {myNames?.error ? (
            <div className="lib-problem" role="alert">
              Couldn't read My names.
              <details>
                <summary>Details</summary>
                <pre>{myNames.error}</pre>
              </details>
            </div>
          ) : myNames?.loading ? (
            <span className="lib-note">Reading My names…</span>
          ) : (
            <>
              {savedNames.length > 0 || me ? (
                <>
                  <ChoiceRow
                    row={{ value: "Me", count: meCount ?? undefined }}
                    checked={me}
                    onChange={() => write(values, !me)}
                    subline={savedNames.join(", ") || "No names saved"}
                  />
                  {props.canManageNames && (
                    <button type="button" className="lib-filter-details-link" onClick={props.onManageNames}>
                      {savedNames.length ? "Manage my names" : "Add my names"}
                    </button>
                  )}
                </>
              ) : (
                // Before any names are saved, Me is a setup block: what it needs, and the one action that gives it.
                <div className="lib-filter-me-setup">
                  <span className="lib-filter-me-setup-copy">
                    <strong>Me</strong>
                    <span id={setupHint}>{props.canManageNames ? "Add your names, old ones too." : "No names saved"}</span>
                  </span>
                  {props.canManageNames && (
                    <button type="button" className="lib-filter-me-add" aria-describedby={setupHint} onClick={props.onManageNames}>
                      Add my names
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {hasSearch && (
        <label className="lib-filter-search">
          <LibraryIcon name="search" />
          <input
            className="lib-filter-find"
            aria-label={`Find ${field}`}
            value={find}
            placeholder={`Find a ${field}`}
            onChange={(event) => onFind(event.target.value)}
          />
        </label>
      )}
      {options
        .filter((row) => !hasSearch || (row.label ?? row.value).toLowerCase().includes(find.trim().toLowerCase()))
        .map((row) => {
          const key = folded(row.value),
            checked = values.some((name) => folded(name) === key);
          return (
            <ChoiceRow
              key={row.value}
              row={row}
              checked={checked}
              accessibleName={player && (key === "me" || key === "remember selection") ? `${row.label ?? row.value}, recorded player` : undefined}
              note={player && myFolded.has(key) ? " · in My names" : undefined}
              onChange={() => write(checked ? values.filter((name) => folded(name) !== key) : [...values, row.value])}
            />
          );
        })}
      {props.more && (
        <button type="button" className="lib-filter-more" aria-disabled={props.loading} onClick={() => { if (!props.loading) props.onMore(); }}>
          More options
        </button>
      )}
    </>
  );
}

export function LibraryChoiceFilterEditor(props: ChoiceEditorProps) {
  const { field, value, onChange, rows } = props;
  if (field === "mods") return <Mods value={value?.field === "mods" ? value : null} onChange={onChange} />;
  const selection = value && value.field === field && "values" in value ? value : null;
  if (field === "grade") return <Grades values={selection?.values ?? []} rows={rows} onChange={onChange} />;
  if (field === "result" || field === "submission")
    return <SingleChoice key={field} field={field} values={selection?.values ?? []} rows={rows} onChange={onChange} />;
  if (
    field === "status" ||
    field === "mapper" ||
    field === "player" ||
    field === "playedon" ||
    field === "source" ||
    field === "collection" ||
    field === "review" ||
    field === "astate"
  )
    return <MultipleChoices {...props} field={field} selection={selection} />;
  return null;
}
