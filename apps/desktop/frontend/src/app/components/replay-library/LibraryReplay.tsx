import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import type { LibraryQueryDetail, LibraryQueryItem, LibrarySort } from "../../../../../shared/library-query";
import type { LibraryErrorStrip } from "../../../../../shared/library-error-strip";
import type { ReplayReview } from "../../../../../shared/replay-library";
import { REWIND_COLORS as c } from "../../styles/tokens";
import { formatStarRating } from "../../utils/format-star-rating";
import { libraryModDisplay, LibraryRulesBadgeContext } from "./library-rules-badge";
import { ReplayModIcons } from "../analyzer/ReplayModIcons";
import type { LibraryViewResources, ReplayLibraryViewProps } from "./library-view-types";
import { ANALYSIS_LABELS, REVIEW_LABELS, SOURCE_LABELS } from "./library-view-types";
import { LibraryButton, LibraryIcon, LibraryPopover, useLibraryFocusTrap } from "./library-view-controls";
import { LibrarySameMapPlays } from "./LibrarySameMapPlays";
import {
  libraryAccuracy, libraryComboTier, libraryConfirmedFC, libraryFailedLabel, libraryGrade, libraryGradeColor, libraryNumber,
  libraryPlaybackHint, libraryPlayResult, libraryPrimaryPp, libraryRelativeDate, libraryResultDescription,
} from "./library-score-format";
export { libraryConfirmedFC, libraryGradeColor, libraryNumber, libraryRelativeDate } from "./library-score-format";

export function libraryLength(value: number | null) {
  return value === null || !Number.isFinite(value) || value < 0
    ? "—" : `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

function libraryComboExplanation(item: LibraryQueryItem, mapMaxCombo?: number | null, sliderEndMisses?: number) {
  const tier = libraryComboTier(item);
  if (tier === "pfc") return undefined;
  if (tier === "fc") {
    if (mapMaxCombo != null && item.values.combo !== null && mapMaxCombo > item.values.combo) {
      const deficit = mapMaxCombo - item.values.combo;
      const ends = item.comboReason === "analysis" && sliderEndMisses === deficit ? ", from slider ends" : "";
      return `${libraryNumber(deficit)} below max${ends}`;
    }
    return undefined;
  }
  switch (item.comboReason) {
    case "conflict": return "Combo evidence conflicts";
    case "failed": return item.result === undefined || item.result === "failed" ? "Play failed" : "Combo evidence conflicts";
    case "misses": return "At least one miss";
    case "breaks": return "A combo break was found";
    case "unanalysed": return item.analysis === "analysed" || item.analysis === "failed"
      ? "Slider-break evidence incomplete" : "Slider breaks not analysed yet";
    default: return "Insufficient combo evidence";
  }
}
export function libraryComboLabel(item: LibraryQueryItem, mapMaxCombo?: number | null, explanation = libraryComboExplanation(item, mapMaxCombo)) {
  const value = item.values.combo === null ? "unavailable" : libraryNumber(item.values.combo);
  const maximum = mapMaxCombo === undefined ? "" : mapMaxCombo === null ? ", map maximum unknown" : ` of ${libraryNumber(mapMaxCombo)}`;
  const combo = libraryComboTier(item);
  const tier = combo === "pfc" ? "Perfect full combo" : combo === "fc" ? "Full combo" : undefined;
  return [`Combo ${value}${maximum}`, tier, explanation].filter(Boolean).join(". ");
}
export function LibraryCombo({ item, mapMaxCombo, label }: {
  item: LibraryQueryItem; mapMaxCombo?: number | null; label: string;
}) {
  return (
    <span className="lib-mono lib-combo" role="img" aria-label={label} title={label}>
      <span className="lib-combo-number" data-tier={libraryComboTier(item)}>
        {libraryNumber(item.values.combo)}{item.values.combo !== null && (mapMaxCombo === undefined ? "×" : "x")}
      </span>
      {mapMaxCombo !== undefined && <span className="lib-combo-maximum"> / {libraryNumber(mapMaxCombo)}</span>}
    </span>
  );
}
export function LibraryErrorStripView({ strip }: { strip: LibraryErrorStrip }) {
  const groups: [number[], string, number][] = [
    [strip.ok, c.judgement100, 6],
    [strip.meh, c.judgement50, 8],
    [strip.miss, c.judgementMiss, 12],
    [strip.sliderEndMiss, c.sliderEnd, 5],
    [strip.ruleset === "stable" ? strip.sliderBreak : strip.componentMiss, c.sliderBreak, 9],
  ];
  const min = Math.min(strip.mapStartMs, ...groups.flatMap(([values]) => values));
  const max = Math.max(strip.mapEndMs, strip.evaluatedThrough, ...groups.flatMap(([values]) => values));
  const x = (time: number) => (((time - min) / Math.max(1, max - min)) * 1000).toFixed(2);
  return (
    <svg
      role="img"
      aria-label="Replay judgement error strip"
      viewBox="0 0 1000 16"
      preserveAspectRatio="none"
      style={{ width: "100%", height: 16 }}
    >
      <path d="M0 8H1000" stroke="rgba(255,255,255,.2)" strokeWidth={1} />
      {groups.map(([values, color, height]) => (
        <path
          key={color}
          d={values.map((time) => `M${x(time)} ${8 - height / 2}v${height}`).join("")}
          stroke={color}
          strokeWidth={1.5}
        />
      ))}
    </svg>
  );
}
/** The URI owns its display attempt. A query/resource refresh with the same URI
 * must not retry a failed image; a replacement URI gets a fresh keyed instance. */
export function LibraryArtwork({ resource, compact = false }: { resource?: LibraryViewResources; compact?: boolean }) {
  return <LibraryArtworkAttempt key={resource?.artUrl ?? "missing"} resource={resource} compact={compact} />;
}
/** Picture URIs that have displayed this session (most recent last, bounded). A card inserted
 * above shifts the grid's rows and re-creates the cards below it; their pictures are already
 * decoded, so a re-created card shows its picture at once instead of hiding it until it loads again. */
const shownArtwork = new Set<string>();
function rememberShownArtwork(uri: string): void {
  shownArtwork.delete(uri);
  shownArtwork.add(uri);
  if (shownArtwork.size > 256) {
    const oldest = shownArtwork.values().next().value;
    if (oldest !== undefined) shownArtwork.delete(oldest);
  }
}
function LibraryArtworkAttempt({ resource, compact }: { resource?: LibraryViewResources; compact: boolean }) {
  const uri = resource?.artUrl;
  const [shownBefore] = useState(() => uri !== undefined && shownArtwork.has(uri));
  const [loaded, setLoaded] = useState(shownBefore);
  // A failed URI stays failed until replaced. Requests without a URI share a
  // placeholder, so their diagnostics must never carry over to another selection.
  const [failure, setFailure] = useState(uri ? resource?.artworkError : undefined);
  if (uri && resource?.artworkError && resource.artworkError !== failure) setFailure(resource.artworkError);
  const error = resource?.artworkError ?? failure;
  const hint = error ?? "Check the map and its background in Sources.";
  return (
    <>
      {resource?.artUrl && !error && (
        <img
          src={resource.artUrl}
          alt=""
          loading={shownBefore ? "eager" : "lazy"}
          decoding={shownBefore ? "sync" : "async"}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            visibility: loaded ? "visible" : "hidden",
          }}
          onLoad={() => {
            if (uri !== undefined) rememberShownArtwork(uri);
            setLoaded(true);
          }}
          onError={() => {
            if (uri !== undefined) shownArtwork.delete(uri);
            setFailure("Artwork could not be displayed.");
          }}
        />
      )}
      {(error || (!compact && resource && !resource.artUrl && !resource.artworkPending)) && (
        <span
          role="img"
          aria-label="Artwork unavailable"
          className="lib-note"
          title={hint}
          style={
            compact
              ? { position: "absolute", inset: 0 }
              : { position: "absolute", inset: "42% 18px auto", transform: "translateY(-50%)",
                  lineHeight: 1.35, fontSize: 12, textAlign: "center", textWrap: "balance" }
          }
        >
          {compact ? null : hint}
        </span>
      )}
    </>
  );
}
export function LibraryReplayMods({ item, height, compact = false }: { item: LibraryQueryItem; height: number; compact?: boolean }) {
  const { badges, label, hidden } = libraryModDisplay(item, useContext(LibraryRulesBadgeContext), compact);
  return (
    <div className={compact ? "lib-row lib-list-mods" : undefined} role="group" aria-label={label} title={label}>
      <ReplayModIcons mods={badges} height={height} />
      {hidden > 0 && <span className="lib-mono">+{hidden}</span>}
    </div>
  );
}
function ReplayArt({
  item,
  resource,
  panel = false,
}: {
  item: LibraryQueryItem;
  resource?: LibraryViewResources;
  panel?: boolean;
}) {
  const outcome = libraryResultDescription(item);
  return (
    <div className="lib-art" style={panel ? { height: 200 } : undefined}>
      <LibraryArtwork resource={resource} compact={!panel} />
      <div
        className="lib-card-top lib-row"
        style={panel ? { top: "auto", bottom: 42, flexWrap: "wrap" } : { right: 46, flexWrap: "wrap" }}
      >
        <span className="lib-grade" title={[outcome.label, outcome.reason].filter(Boolean).join(" · ")}
          style={{ color: libraryGradeColor(item), fontSize: panel ? 50 : undefined }}>
          {libraryGrade(item)?.replace(/H$/, "") ?? "—"}
        </span>
        {item.isNew && <span className="lib-new">NEW</span>}
        {!item.available && <span className="lib-file-unavailable">FILE UNAVAILABLE</span>}
        <span className="lib-spacer" />
        <LibraryReplayMods item={item} height={panel ? 26 : 22} />
      </div>
      {/* Owner (2026-12-14): no mark while calculation waits or runs; the activity area shows progress. */}
      {(item.analysis === "failed" || item.analysis === "none") && (
        <span className="lib-state" title={item.analysisError ?? undefined}>
          {(item.analysis === "failed" ? libraryPlaybackHint(item)?.label : undefined) ?? ANALYSIS_LABELS[item.analysis]}
        </span>
      )}
      <div className="lib-strip">
        {resource?.strip ? (
          <LibraryErrorStripView strip={resource.strip} />
        ) : (
          <div
            role={resource?.stripError ? "img" : undefined}
            aria-label={resource?.stripError ? "Error strip unavailable" : undefined}
            title={resource?.stripError}
            style={{ height: 8, borderBottom: "1px dotted rgba(255,255,255,.2)" }}
          />
        )}
      </div>
    </div>
  );
}
export interface ReplayItemProps {
  item: LibraryQueryItem;
  resource?: LibraryViewResources;
  selected: boolean;
  onSelect(): void;
  onOpen(): void;
  onSave(anchor: HTMLElement): void;
  index?: number;
  sort?: LibrarySort;
}
export function LibraryReplayCard({ item, resource, selected, onSelect, onOpen, onSave, index, sort }: ReplayItemProps) {
  const comboId = useId();
  const comboLabel = libraryComboLabel(item);
  const confirmedFC = libraryConfirmedFC(item);
  const failed = libraryPlayResult(item) === "failed";
  const primary = libraryPrimaryPp(item);
  const hint = libraryPlaybackHint(item);
  const secondary = sort === "fc" && !confirmedFC && !failed ? { label: "IF FC", value: item.values.fc }
    : sort === "ur" ? { label: "UR", value: item.values.ur }
    : !confirmedFC && !primary.peak && item.values.peak !== null &&
      (sort === "peak" || (item.values.pp !== null && item.values.peak > item.values.pp))
      ? { label: "PEAK", value: item.values.peak } : null;
  return (
    <article
      role="option"
      aria-selected={selected}
      aria-describedby={comboId}
      aria-label={`${item.title ?? "Unknown beatmap"}, ${item.player ?? "Unknown player"}${
        item.available ? "" : ", file unavailable"
      }`}
      aria-posinset={index === undefined ? undefined : index + 1}
      className="lib-card"
      tabIndex={0}
      data-replay-id={item.id}
      onClick={onSelect}
      onDoubleClick={item.available ? onOpen : onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.currentTarget === e.target) {
          e.preventDefault();
          if (selected && item.available) onOpen();
          else onSelect();
        }
      }}
    >
      <ReplayArt item={item} resource={resource} />
      <span hidden id={comboId}>
        {comboLabel}
        {failed && `. ${libraryFailedLabel}`}
        {primary.peak && primary.value !== null && `. Peak PP ${libraryNumber(primary.value)}${failed ? "" : ". Earned PP unavailable"}`}
        {hint && `. Last analysis reported ${hint.label.toLowerCase()}.`}
      </span>
      <LibraryButton
        className="lib-bookmark"
        aria-label={`Add ${item.title ?? "replay"} to collection`}
        style={{ position: "absolute", top: 10, right: 10 }}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
          onSave(e.currentTarget);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <LibraryIcon name="bookmark" filled={item.collectionCount > 0 || item.favourite} />
      </LibraryButton>
      <div className="lib-card-body">
        <div className="lib-card-title-block">
        <div className="lib-card-artist" title={item.artist ?? undefined}>
          {item.artist ?? "Unknown artist"}
        </div>
        <div className="lib-replay-title" title={item.title ?? undefined}>{item.title ?? "Unknown beatmap"}</div>
        <div className="lib-card-difficulty" title={item.difficulty ?? undefined}>{item.difficulty ? `[${item.difficulty}]` : "Beatmap details unavailable"}</div>
        </div>
        <div className={`lib-card-stats${secondary ? "" : " lib-card-stats-no-secondary"}`}>
          <div className="lib-card-pp" title={primary.peak && primary.value !== null ? "Highest PP during the replay" : undefined}>
            <span className="lib-pp">{libraryNumber(primary.value)}</span>
            {primary.value !== null && <span className="lib-pp-unit">{primary.peak ? "pp peak" : "pp"}</span>}
          </div>
            <div className="lib-card-accuracy">
              {libraryAccuracy(item)}
              {item.values.acc !== null ? "%" : ""}
            </div>
          <div className={`lib-card-secondary${sort === "peak" || sort === "fc" || sort === "ur" ? " lib-sort-stat" : ""}`}>
            {secondary && <><span>{secondary.label}</span> <strong>{libraryNumber(secondary.value, secondary.label === "UR" ? 1 : 0)}</strong></>}
          </div>
          <div className="lib-card-combo">
            <LibraryCombo item={item} label={comboLabel} />{" · "}
            <span className="lib-mono" style={{ color: item.values.miss && item.values.miss > 0 ? c.judgementMiss : c.textDim }}>
              {libraryNumber(item.values.miss)} {item.values.miss === 1 ? "miss" : "misses"}
            </span>
          </div>
        </div>
        <div className="lib-card-footer">
          <span style={{ color: c.star }}>★ {formatStarRating(item.values.sr)}</span>
          <span>{libraryNumber(item.values.bpm)} <span className="lib-footer-unit">bpm</span></span>
          <span title="Length in minutes and seconds" style={sort === "len" ? { color: c.textPrimary, fontWeight: 700 } : undefined}>
            {libraryLength(item.values.len)}
          </span>
          <span className="lib-card-date" title={item.values.date === null ? undefined : new Date(item.values.date).toLocaleString()}>
            {libraryRelativeDate(item.values.date)}
          </span>
        </div>
        {failed && <div className="lib-card-failed lib-note">{libraryFailedLabel}</div>}
      </div>
    </article>
  );
}
function knownDetail(detail: LibraryQueryDetail, key: string) {
  for (const result of detail.metrics) {
    if (key === "exactMapMaxCombo" && result.slot !== "calculated-map") continue;
    const field = result.fields[key];
    if (field?.state === "known" && typeof field.value === "number") return field.value;
  }
  return null;
}

function confirmedSliderEndMisses(detail: LibraryQueryDetail): number | undefined {
  const numerical = detail.metrics.find(result => result.slot === "numerical" && result.stage === "S");
  if (!numerical || numerical.provenance.completeBreakEvidence !== true) return;
  const { ruleset } = numerical.provenance;
  const nativeSliderEnds = ruleset === "lazer" && detail.item.mods !== null &&
    !detail.item.mods.some(mod => /^(CL|CLASSIC)$/i.test(mod.trim()));
  if (ruleset !== "stable" && !nativeSliderEnds) return;
  const { maxCombo, sliderEndMisses } = numerical.fields;
  if (maxCombo?.state === "known" && maxCombo.value === detail.item.values.combo &&
    sliderEndMisses?.state === "known" && typeof sliderEndMisses.value === "number") return sliderEndMisses.value;
  return undefined;
}
export function LibraryReplayDetails({
  selected,
  collections,
  resources,
  sameMap,
  sameMapError,
  sameMapOrder,
  onSortPlays,
  onCompareReference,
  memberships,
  onLoadMoreMemberships,
  onOpen,
  onCompare,
  onRevealFile,
  onReview,
  onRetryAnalysis,
  onSelect,
  onShowAllPlays,
  onLoadMorePlays,
  onSave,
  onClose,
  onOpenSources,
  onDelete,
  openError,
  modal,
}: Pick<
  ReplayLibraryViewProps,
  | "collections"
  | "resources"
  | "sameMap"
  | "sameMapError"
  | "sameMapOrder"
  | "onSortPlays"
  | "onCompareReference"
  | "memberships"
  | "onLoadMoreMemberships"
  | "onOpen"
  | "onCompare"
  | "openError"
  | "onRevealFile"
  | "onReview"
  | "onRetryAnalysis"
  | "onSelect"
  | "onShowAllPlays"
  | "onLoadMorePlays"
> & {
  selected: LibraryQueryDetail;
  onSave(anchor: HTMLElement): void;
  onClose(): void;
  onOpenSources(): void;
  onDelete?(anchor: HTMLElement): void;
  modal: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const headingId = useId();
  const labelId = useId();
  const unavailableId = useId();
  const openErrorId = useId();
  const retryExplanationId = useId();
  const retryFocus = useRef<{ element: HTMLButtonElement; replayId: string } | null>(null);
  const [reviewAnchor, setReviewAnchor] = useState<HTMLElement | null>(null);
  useLibraryFocusTrap(ref, modal);
  const item = selected.item;
  const cacheOnly = "stableCacheOnly" in selected && selected.stableCacheOnly === true;
  const confirmedFC = libraryConfirmedFC(item);
  const outcome = libraryResultDescription(item);
  const failed = outcome.result === "failed";
  const primary = libraryPrimaryPp(item);
  const aggregate = selected.metrics.find(metric => metric.slot === "aggregate-pp" && metric.stage === "P")?.fields.pp;
  const incompleteScore = aggregate?.state === "unknown" && aggregate.reason === "aggregate-object-coverage-incomplete";
  const mapMaxCombo = selected.exactMapMaxCombo ?? knownDetail(selected, "exactMapMaxCombo");
  const comboExplanation = libraryComboExplanation(item, mapMaxCombo, confirmedSliderEndMisses(selected));
  const retryWaitingForAnalysis = Boolean(selected.performanceFailure) && item.analysis === "analysing";
  const retryDisabled = !onRetryAnalysis || retryWaitingForAnalysis;
  const showRetryAnalysis = Boolean(selected.performanceFailure) || item.analysis === "failed" ||
    (item.analysis === "queued" && Boolean(item.analysisError));
  useLayoutEffect(() => {
    const focused = retryFocus.current;
    if (!focused) return;
    if (focused.replayId !== item.id) {
      retryFocus.current = null;
      return;
    }
    if (showRetryAnalysis && !retryDisabled) return;
    retryFocus.current = null;
    const panel = ref.current;
    if (!panel?.isConnected || (focused.element.isConnected && !focused.element.disabled)) return;
    const ownerDocument = panel.ownerDocument;
    if (!ownerDocument.hasFocus()) return;
    const active = ownerDocument.activeElement;
    // Removal or disabling can strand focus on the body or unusable control.
    // Only recover this panel's Retry focus; other controls/layers keep theirs.
    if (active?.isConnected && active !== focused.element && active !== ownerDocument.body && active !== ownerDocument.documentElement) return;
    if (ownerDocument.querySelector(".lib-popover")) return;
    const topModal = Array.from(ownerDocument.querySelectorAll<HTMLElement>('[aria-modal="true"]')).at(-1);
    if (topModal && topModal !== panel) return;
    panel.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
  }, [item.id, showRetryAnalysis, retryDisabled]);
  const actionError = openError?.replayId === item.id ? openError : undefined;
  const mapUnavailable = actionError?.reason === "exact-map-unavailable";
  // These exact decoder/preparation diagnostics describe one completed attempt.
  // A stored failure cannot disqualify another location or a newly installed map.
  const noFrames = "Replay has no embedded frames";
  const checkedOpeningFrames = actionError?.message === noFrames ||
    actionError?.message === `Error invoking remote method 'library:resource': Error: ${noFrames}`;
  const hint = libraryPlaybackHint(item);
  const analysisFrames = hint?.kind === "frames";
  const analysisMap = hint?.kind === "map";
  const performanceMap = selected.performanceFailure?.error === "Exact library map is unavailable for performance calculation";
  const playbackIssue = mapUnavailable ? "confirmed-map" : checkedOpeningFrames ? "frames" :
    actionError || !item.available ? undefined : analysisFrames ? "frames" : analysisMap ? "previous-map" : undefined;
  const explainedAnalysis = playbackIssue === "frames" ? analysisFrames : Boolean(playbackIssue && analysisMap);
  const explainedPerformance = (playbackIssue === "confirmed-map" || playbackIssue === "previous-map") && performanceMap;
  const diagnostics = [...new Set([actionError?.message, explainedAnalysis && item.analysisError,
    explainedPerformance && selected.performanceFailure?.error].filter((text): text is string => typeof text === "string"))];
  const openingUnavailable = !item.available || mapUnavailable;
  const openingDescription = !item.available ? unavailableId : playbackIssue || actionError ? openErrorId : undefined;
  const directMemberships = new Set([
    ...item.collectionIds,
    ...(memberships?.replayId === item.id ? memberships.ids : []),
  ]);
  const displayedMemberships = collections.filter((col) => directMemberships.has(col.id));
  const namedMemberships =
    memberships?.replayId === item.id && memberships.items
      ? memberships.items
      : displayedMemberships.map((col) => ({
          id: col.id,
          name: col.name,
          parentId: col.parentId,
          parentName: collections.find((parent) => parent.id === col.parentId)?.name ?? null,
        }));
  return (
    <>
      {modal && (
        <button type="button" className="lib-scrim" aria-label="Close replay details" tabIndex={-1} onClick={onClose} />
      )}
      <aside
        ref={ref}
        className="lib-panel"
        role={modal ? "dialog" : "complementary"}
        aria-modal={modal ? true : undefined}
        aria-labelledby={`${labelId} ${headingId}`}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !reviewAnchor && !document.querySelector(".lib-popover")) {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div style={{ position: "relative" }}>
          <ReplayArt item={item} resource={resources?.[item.id]} panel />
          <span id={labelId} className="lib-label" style={{ position: "absolute", top: 16, left: 20 }}>
            Replay details
          </span>
          <LibraryButton
            data-initial-focus
            aria-label="Close replay details"
            style={{ position: "absolute", right: 10, top: 10, background: "rgba(11,11,13,.7)" }}
            onClick={onClose}
          >
            <LibraryIcon name="close" />
          </LibraryButton>
        </div>
        <div className="lib-panel-body">
          <div className="lib-muted">{item.artist ?? "Unknown artist"}</div>
          <h2 id={headingId} className="lib-replay-title" style={{ margin: "2px 0" }}>
            {item.title ?? "Unknown beatmap"}
          </h2>
          <div>
            {item.difficulty ? `[${item.difficulty}]` : "Beatmap details unavailable"} ·{" "}
            {item.mapper ?? "Unknown mapper"}
          </div>
          <div className="lib-row lib-note" style={{ marginTop: 12 }}>
            <span className="lib-spacer">{item.player ?? "Unknown player"}</span>
            <span className="lib-client-tag">
              {item.recordingClient === "stable"
                ? "STABLE"
                : item.recordingClient === "lazer"
                ? "LAZER"
                : "CLIENT UNKNOWN"}
            </span>
            <span className="lib-mono" style={{ fontSize: 10 }}>
              {item.values.date === null ? "Date unavailable" : new Date(item.values.date).toLocaleString()}
            </span>
          </div>
          {cacheOnly && <p className="lib-note" role="status">
            {"stableCacheConflict" in selected && selected.stableCacheConflict === true
              ? "The cached replay disagrees with the local score. Hindsight kept them separate."
              : "Replay found in the Stable cache. No matching local score yet."}
          </p>}
          <section className="lib-section lib-panel-score">
            <div className="lib-panel-pp">
              <div className="lib-panel-earned">
                <span className="lib-pp">{libraryNumber(primary.value)}</span>
                {primary.value !== null && <span className="lib-panel-pp-unit">{primary.peak ? "pp peak" : "pp"}</span>}
              </div>
              {!failed && !confirmedFC && (!primary.peak || item.values.fc !== null) && (
                <div className="lib-panel-estimates">
                  {!primary.peak && <span title="Highest PP reached during this replay"><span className="lib-label">Peak{" "}</span>{libraryNumber(item.values.peak)}</span>}
                  <span title="Estimated PP for a full combo"><span className="lib-label">If FC{" "}</span>{libraryNumber(item.values.fc)}</span>
                </div>
              )}
            </div>
            <div className="lib-result lib-note" data-result={outcome.result} data-evidence={outcome.evidence} style={{ marginTop: 10 }}>
              <strong style={{ color: c.textPrimary }}>{outcome.label}</strong>
              {outcome.reason && ` · ${outcome.reason}`}
            </div>
            {!failed && item.values.pp === null && (primary.peak || incompleteScore) && (
              <p className="lib-note">
                {incompleteScore
                  ? "Earned PP is unavailable because the recorded judgements don’t match the map’s object count."
                  : "Earned PP is unavailable."}
                {primary.peak && " Peak PP is the highest value reached during the replay."}
              </p>
            )}
            <div className="lib-stat-grid">
              <div>
                <span className="lib-note">Accuracy</span>
                <div className="lib-mono lib-stat-value">
                  {libraryAccuracy(item)}
                  {item.values.acc !== null ? "%" : ""}
                </div>
              </div>
              <div>
                <span className="lib-note">Combo</span>
                <div className="lib-stat-value">
                  <LibraryCombo item={item} mapMaxCombo={mapMaxCombo} label={libraryComboLabel(item, mapMaxCombo, comboExplanation)} />
                </div>
              </div>
              <div>
                <span className="lib-note">UR</span>
                <div
                  className="lib-mono lib-stat-value"
                  title={item.values.ur === null ? ANALYSIS_LABELS[item.analysis] : undefined}
                >
                  {libraryNumber(item.values.ur, 1)}
                </div>
              </div>
            </div>
            <div className="lib-judgement-counts">
              {[
                ["300", "great", c.judgement300],
                ["100", "ok", c.judgement100],
                ["50", "meh", c.judgement50],
              ].map(([label, key, color]) => (
                <span key={key}>
                  <span className="lib-judgement-label" style={{ color }}>
                    {label}
                  </span>{" "}
                  <span className="lib-mono lib-judgement-value">
                    {libraryNumber(selected.savedJudgements?.[key as "great" | "ok" | "meh"])}
                  </span>
                </span>
              ))}
              <span>
                <span className="lib-judgement-label" style={{ color: c.judgementMiss }}>
                  Miss
                </span>{" "}
                <span className="lib-mono lib-judgement-value">{libraryNumber(item.values.miss)}</span>
              </span>
            </div>
            <div className="lib-map-metadata">
              <span style={{ color: c.star }}>★ {formatStarRating(item.values.sr)}</span>
              <span>{libraryNumber(item.values.bpm)} bpm</span>
              <span title="Length in minutes and seconds">Length {libraryLength(item.values.len)}</span>
            </div>
          </section>
          <section className="lib-section">
            <LibraryButton
              className="lib-glow"
              disabled={openingUnavailable}
              aria-describedby={openingDescription}
              onClick={() => onOpen(item.id)}
            >
              <LibraryIcon name="play" />
              {playbackIssue && !openingUnavailable ? "Try opening in viewer" : "Open in viewer"}
              <span className="lib-spacer" />
              <span className="lib-mono lib-muted">Enter</span>
            </LibraryButton>
            {!item.available && (
              <p id={unavailableId} role="status" className="lib-note">
                Replay file unavailable. Hindsight has no available location for this replay.{" "}
                <LibraryButton onClick={onOpenSources}>Open Sources</LibraryButton>
              </p>
            )}
            {(playbackIssue || actionError) && (
              <div role={actionError ? "alert" : "status"} className="lib-problem">
                <div id={openErrorId}>
                  {playbackIssue === "frames" ? <>
                    <strong>The recording checked {checkedOpeningFrames ? "for playback" : "during the last analysis"} has no replay frames.</strong>
                    <p>Import a playable .osr for this score in Sources.</p>
                  </> : playbackIssue ? <>
                    <strong>{mapUnavailable ? "The exact beatmap for this replay isn't available." : "The last analysis couldn't find the matching beatmap."}</strong>
                    <p>Install the matching beatmap, then scan its source in Sources.</p>
                    {selected.mapIdentity && /^[a-f0-9]{32}$/i.test(selected.mapIdentity) && (
                      <p>Required beatmap MD5 <code style={{ userSelect: "text", overflowWrap: "anywhere" }}>{selected.mapIdentity}</code></p>
                    )}
                  </> : <>
                    <strong>The replay couldn't be opened.</strong>
                    <p>Try opening it again, or check its sources.</p>
                  </>}
                </div>
                {playbackIssue && item.available && <LibraryButton onClick={onOpenSources}>Open Sources</LibraryButton>}
                {diagnostics.length > 0 && <details><summary>Details</summary><pre>{diagnostics.join("\n")}</pre></details>}
              </div>
            )}
            <div className="lib-replay-actions">
              <LibraryButton
                className="lib-raised"
                disabled={openingUnavailable}
                aria-describedby={openingDescription}
                onClick={() => onOpen(item.id, { fullMap: true })}
              >
                Full-map analysis
              </LibraryButton>
              <LibraryButton className="lib-raised" onClick={(e) => onSave(e.currentTarget)}>
                <LibraryIcon name="bookmark" />
                Add to collection
              </LibraryButton>
              <LibraryButton
                disabled={!item.available}
                aria-describedby={!item.available ? unavailableId : undefined}
                onClick={() => onRevealFile(item.id)}
              >
                <LibraryIcon name="folder" />
                Show in folder
              </LibraryButton>
              {onDelete && !cacheOnly && (
                <LibraryButton className="lib-danger" onClick={event => onDelete(event.currentTarget)}>
                  Delete replay…
                </LibraryButton>
              )}
            </div>
          </section>
          <section className="lib-section">
            <h3 className="lib-label">Saved to</h3>
            {item.favourite && <div>Favourites</div>}
            {namedMemberships.map((col) => (
              <div key={col.id} title={col.parentId ? `${col.parentName ?? "Collection"} › ${col.name}` : col.name}>
                {col.name}
                {col.parentId && <span className="lib-muted"> · in {col.parentName ?? "Collection"}</span>}
              </div>
            ))}
            {!item.favourite && item.collectionCount === 0 && <div className="lib-note">No collections yet</div>}
            {item.collectionCount > namedMemberships.length && (
              <LibraryButton
                disabled={memberships?.replayId === item.id && memberships.loading}
                onClick={onLoadMoreMemberships}
              >
                Load {item.collectionCount - namedMemberships.length} more memberships
              </LibraryButton>
            )}
          </section>
          <section className="lib-section">
            <div className="lib-row">
              <span className="lib-label lib-spacer">Review</span>
              <LibraryButton onClick={(e) => setReviewAnchor(e.currentTarget)}>
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background:
                      item.review === "reviewed"
                        ? "#8fe8af"
                        : item.review === "needs-another-look"
                        ? "#f5d27a"
                        : c.textDim,
                  }}
                />
                {REVIEW_LABELS[item.review as ReplayReview] ?? REVIEW_LABELS["not-reviewed"]}
                <LibraryIcon name="down" />
              </LibraryButton>
            </div>
          </section>
          <LibrarySameMapPlays key={item.id} selected={item} sameMap={sameMap} sameMapError={sameMapError} onSelect={onSelect}
            sameMapOrder={sameMapOrder} onSortPlays={onSortPlays} onCompareReference={onCompareReference}
            onCompare={onCompare} mapUnavailable={mapUnavailable || !selected.mapIdentity}
            onShowAllPlays={onShowAllPlays} onLoadMorePlays={onLoadMorePlays} />
          <section className="lib-section">
            <h3 className="lib-label">Analysis</h3>
            <div>{ANALYSIS_LABELS[item.analysis]}</div>
            {item.analysisError && !explainedAnalysis && (
              <div role="alert" className="lib-problem">
                <strong>Deep analysis didn't finish.</strong>
                <details>
                  <summary>Details</summary>
                  <pre>{item.analysisError}</pre>
                </details>
              </div>
            )}
            {selected.performanceFailure && !explainedPerformance && (
              <div role="alert" className="lib-problem">
                <strong>Some calculations didn't finish.</strong>
                {performanceMap && <p>The last calculation couldn't find the matching beatmap. Install it, then scan its source in Sources.</p>}
                {selected.performanceFailure.error && (
                  <details>
                    <summary>Details</summary>
                    <pre>{selected.performanceFailure.error}</pre>
                  </details>
                )}
              </div>
            )}
            {retryWaitingForAnalysis && <p id={retryExplanationId}>Wait for deep analysis to finish before retrying.</p>}
            {/* A queued dependent calculation can coexist with a failed numerical job. */}
            {showRetryAnalysis && (
              <LibraryButton
                className="lib-raised"
                disabled={retryDisabled}
                aria-describedby={retryWaitingForAnalysis ? retryExplanationId : undefined}
                onFocus={(event) => { retryFocus.current = { element: event.currentTarget, replayId: item.id }; }}
                onBlur={(event) => {
                  const button = event.currentTarget;
                  const target = event.relatedTarget;
                  // A newly disabled button may blur to body/null before layout.
                  // Preserve only that ownership, not a deliberate focus move.
                  if (!button.disabled || (target && target !== button.ownerDocument.body && target !== button.ownerDocument.documentElement))
                    retryFocus.current = null;
                }}
                onClick={() => onRetryAnalysis?.(item.id)}
              >
                Retry analysis
              </LibraryButton>
            )}
            <h3 className="lib-label">Source</h3>
            {item.sourceKinds.map((kind) => (
              <div key={kind}>{SOURCE_LABELS[kind as keyof typeof SOURCE_LABELS] ?? kind}</div>
            ))}
          </section>
        </div>
        {reviewAnchor && (
          <LibraryPopover title="Review state" anchor={reviewAnchor} onClose={() => setReviewAnchor(null)}>
            {(Object.entries(REVIEW_LABELS) as [ReplayReview, string][]).map(([state, label]) => (
              <LibraryButton
                key={state}
                className="lib-menu-item lib-choice"
                aria-pressed={item.review === state}
                onClick={() => {
                  onReview(item.id, state);
                  setReviewAnchor(null);
                }}
              >
                {label}
              </LibraryButton>
            ))}
          </LibraryPopover>
        )}
      </aside>
    </>
  );
}
