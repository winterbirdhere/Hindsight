import { useId } from "react";
import { formatStarRating } from "../../utils/format-star-rating";
import {
  LibraryArtwork, LibraryCombo, LibraryReplayMods, libraryConfirmedFC, libraryComboLabel, libraryGradeColor,
  libraryLength, libraryNumber, libraryRelativeDate, type ReplayItemProps,
} from "./LibraryReplay";
import { LIBRARY_LIST_COLUMNS, type LibraryListColumn } from "./library-list-layout";
import { LibraryButton, LibraryIcon } from "./library-view-controls";
import { ANALYSIS_LABELS } from "./library-view-types";
import { libraryAccuracy, libraryGrade, libraryPlaybackHint, libraryPrimaryPp, libraryResultDescription } from "./library-score-format";

interface LibraryListRowProps extends ReplayItemProps {
  listColumns?: readonly LibraryListColumn[];
}

export function LibraryReplayRow({
  item, resource, selected, onSelect, onOpen, onSave, index, listColumns = LIBRARY_LIST_COLUMNS,
}: LibraryListRowProps) {
  const descriptionId = useId();
  const comboLabel = libraryComboLabel(item);
  const title = item.title ?? "Unknown beatmap";
  const hint = libraryPlaybackHint(item);
  const primary = libraryPrimaryPp(item);
  const outcome = libraryResultDescription(item);
  const failed = outcome.result === "failed";
  const subtitle = [failed && outcome.label, hint?.label, item.artist ?? "Unknown artist", `[${item.difficulty ?? "Unknown difficulty"}]`]
    .filter(Boolean).join(" · ");
  const confirmedFC = libraryConfirmedFC(item);
  const date = item.values.date === null ? null : new Date(item.values.date);
  const played = date && Number.isFinite(date.getTime()) ? date : null;

  function content({ key, pin }: LibraryListColumn) {
    switch (key) {
      case "grade": return libraryGrade(item)?.replace(/H$/, "") ?? "—";
      case "artwork": return <div className="lib-list-art"><LibraryArtwork resource={resource} compact /></div>;
      case "title": return <>
        <span id={descriptionId} hidden>
          {index !== undefined && `Replay ${index + 1} `}{comboLabel}
          {failed && `. ${outcome.label}`}
          {hint && `. Last analysis reported ${hint.label.toLowerCase()}.`}
        </span>
        <div className="lib-replay-title" title={title}>
          {title} {item.isNew && <span className="lib-new">NEW</span>}
          {!item.available && <span className="lib-file-unavailable">FILE UNAVAILABLE</span>}
        </div>
        <div className="lib-note lib-replay-subtitle" title={subtitle}>{subtitle}</div>
      </>;
      case "mods": return <LibraryReplayMods item={item} height={23} compact />;
      case "save": return <LibraryButton
        aria-label={`Add ${item.title ?? "replay"} to collection`}
        onClick={event => { event.stopPropagation(); onSelect(); onSave(event.currentTarget); }}
        onDoubleClick={event => event.stopPropagation()}
      ><LibraryIcon name="bookmark" filled={item.collectionCount > 0 || item.favourite} /></LibraryButton>;
      case "combo": return <LibraryCombo item={item} label={comboLabel} />;
      case "len": return libraryLength(item.values.len);
      case "date":
        if (!played) return "—";
        return pin
          ? <time dateTime={played.toISOString()}>{played.toLocaleDateString()}<br />{played.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>
          : libraryRelativeDate(item.values.date);
      case "miss": return libraryNumber(item.values.miss);
      case "pp":
        // On narrow tables the dedicated Peak column can be off-screen.
        if (pin && primary.peak && primary.value !== null) return `${libraryNumber(primary.value)} pp peak`;
        if (failed) return "—";
        break;
      case "peak":
      case "fc":
        if (confirmedFC || (key === "fc" && failed)) return "—";
        break;
    }
    const value = item.values[key];
    const digits = key === "ur" ? 1 : 0;
    const unit = key === "acc" ? "%" : key === "sr" ? " ★" : key === "bpm" ? " bpm" : key === "ur" ? " UR" : " pp";
    return (key === "sr" ? formatStarRating(value) : key === "acc" ? libraryAccuracy(item) : libraryNumber(value, digits)) + (pin && Number.isFinite(value) ? unit : "");
  }

  return <div
    role="row"
    aria-current={selected ? "true" : undefined}
    data-selected={selected}
    aria-label={`${title}, ${item.player ?? "Unknown player"}${item.available ? "" : ", file unavailable"}`}
    aria-describedby={descriptionId}
    className="lib-list-row"
    tabIndex={0}
    data-replay-id={item.id}
    onClick={onSelect}
    onDoubleClick={item.available ? onOpen : onSelect}
    onKeyDown={event => {
      if (event.key === "Enter" && event.currentTarget === event.target) {
        event.preventDefault();
        if (selected && item.available) onOpen();
        else onSelect();
      }
    }}
  >
    {listColumns.map(column => <div
      key={column.key}
      role="cell"
      data-column={column.key}
      data-pin={column.pin}
      data-align={column.align}
      className={column.key === "title" ? "lib-list-title" : column.key === "grade" ? "lib-grade" : undefined}
      style={column.key === "grade" ? { color: libraryGradeColor(item) } : undefined}
      title={column.key === "date" && played ? played.toLocaleString()
        : column.key === "grade" ? [outcome.label, outcome.reason].filter(Boolean).join(" · ")
        : failed && (column.key === "pp" || column.key === "fc") ? outcome.label
        : column.key === "pp" && primary.peak && primary.value !== null ? "Earned PP unavailable. Peak PP is the highest value reached during the replay."
        : column.sort && column.sort !== "title" && item.values[column.sort] === null ? ANALYSIS_LABELS[item.analysis] : undefined}
    >{content(column)}</div>)}
  </div>;
}
