import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { LibraryDeletionResult } from "../../../../../shared/library-deletion";
import { LibraryButton, LibraryDialog } from "./library-view-controls";
import type { LibraryDeletionOperation, LibraryDeletionPendingView, LibraryDeletionUiAction } from "./library-view-types";

type Action = (action: LibraryDeletionUiAction, anchor?: HTMLElement) => void;
const unresolved = (result?: LibraryDeletionResult) => result && ["partial", "committing", "recovery-required", "cleanup-required"].includes(result.state);
// Preview failures can arrive via Electron before an intent exists, or in a retained receipt.
// Match the strict deletion reader only. A configured Stable source is checked for every replay.
const STRICT_STABLE = /^Unsupported database version (\d{8}) \(supported builds: 20150204–20261016 and 20261118\)$/;
function deletionHold(operation: LibraryDeletionOperation): string | undefined {
  const reasons = [operation.error, ...(operation.result?.blockers ?? []), ...(operation.result?.targets.map(target => target.detail) ?? [])]
    .map(detail => detail?.replace(/^Error invoking remote method 'library:request': Error: /, ""));
  if (reasons.some(reason => reason?.includes("[source-conversion-unqualified]")))
    return "Hindsight can’t remove scores from this osu!lazer installation.";
  const stableBuild = reasons.map(reason => STRICT_STABLE.exec(reason ?? "")?.[1]).find(Boolean);
  if (stableBuild)
    return `Hindsight can’t yet check the osu!stable database (${stableBuild}) for linked scores before deletion. ` +
      "This check also applies to imports and osu!lazer replays. Check for a Hindsight update with deletion support for this build.";
  if (reasons.includes("Deletion is unavailable until Stable saves a matching score and the Library verifies it."))
    return "Hindsight found the replay file but hasn’t verified a matching osu!stable score. Once osu!stable saves the score, use Quick refresh in the Library.";
  return undefined;
}

export function LibraryDeletionNotice({ operation, pending, onAction }: {
  operation?: LibraryDeletionOperation; pending?: LibraryDeletionPendingView; onAction: Action;
}) {
  const focusedAction = useRef<{ button: HTMLButtonElement; library: HTMLElement | null } | null>(null);
  useLayoutEffect(() => {
    const previous = focusedAction.current;
    if (!previous || previous.button.isConnected && !previous.button.disabled) return;
    focusedAction.current = null;
    const doc = previous.button.ownerDocument, active = doc.activeElement;
    if (!previous.library?.isConnected || !doc.hasFocus() || doc.querySelector('[aria-modal="true"],.lib-popover')) return;
    if (active?.isConnected && active !== previous.button && active !== doc.body && active !== doc.documentElement) return;
    previous.library.querySelector<HTMLElement>('input[aria-label="Search replays"]')?.focus();
  });
  const actionFocus = {
    onFocus: (event: FocusEvent<HTMLButtonElement>) => { focusedAction.current = { button: event.currentTarget, library: event.currentTarget.closest('[data-testid="replay-library"]') }; },
    onBlur: (event: FocusEvent<HTMLButtonElement>) => {
      const doc = event.currentTarget.ownerDocument, next = event.relatedTarget;
      if (!event.currentTarget.disabled || next && next !== doc.body && next !== doc.documentElement) focusedAction.current = null;
    },
  };
  const current = operation && !operation.open && (operation.phase || operation.error || operation.uncertain || unresolved(operation.result));
  const items = pending?.items.filter(item => !current || item.intentId !== operation?.result?.intentId) ?? [];
  const previewPhase = operation?.phase === "preview" || operation?.phase === "continue-preview" || operation?.phase === "cancel";
  const checkingStatus = operation?.phase === "status" || operation?.phase === "recover";
  const phaseLabel = previewPhase ? "Deletion preview" : checkingStatus ? "Deletion status" : "Deletion outcomes";
  if (!current && !items.length && !pending?.error) return null;
  return <section className="lib-deletion-notice" aria-label={!items.length && !pending?.error ? phaseLabel : "Deletion outcomes"}>
    {current && <div className="lib-row lib-wrap">
      <span className="lib-spacer">{previewPhase || checkingStatus ? outcomeText(operation, false) : operation.phase === "cleanup" ? "Temporary cleanup in progress" : operation.phase ? "Deletion operation in progress" :
        operation.result?.state === "cleanup-required" ? "Temporary cleanup remains" : "Deletion needs attention"}</span>
      <LibraryButton {...actionFocus} onClick={event => onAction({ type: "reopen" }, event.currentTarget)}>{previewPhase ? "View preview" : checkingStatus ? "View deletion status" : "View deletion outcome"}</LibraryButton>
    </div>}
    {items.length > 0 && <details><summary>{items.length} deletion {items.length === 1 ? "outcome needs" : "outcomes need"} review</summary>
    <div className="lib-deletion-pending-list">{items.map(item => <div className="lib-row lib-wrap" key={item.intentId}>
      <div className="lib-spacer lib-deletion-name">{item.state === "cleanup-required" ? "Temporary cleanup remains" : item.state === "unknown" ? "Unconfirmed deletion" : "Unfinished deletion"}
        <span className="lib-note"> · {item.committedTargets} of {item.totalTargets} targets confirmed removed</span>
        {item.createdAt !== undefined && <div className="lib-note">{new Date(item.createdAt).toLocaleString()}</div>}
        <details><summary>Details</summary><span className="lib-deletion-path lib-mono">Replay {item.replayId}</span></details>
      </div>
      <LibraryButton {...actionFocus} onClick={event => onAction({ type: "inspect", intentId: item.intentId }, event.currentTarget)}>Review deletion</LibraryButton>
    </div>)}</div>
    {pending?.next && <LibraryButton {...actionFocus} disabled={pending.loading} onClick={() => onAction({ type: "load-more" })}>
      {pending.loading ? "Loading deletion outcomes…" : "More deletion outcomes"}
    </LibraryButton>}</details>}
    {pending?.error && <div className="lib-problem" role="alert">Pending deletion outcomes couldn't be read.
      <details><summary>Details</summary><pre>{pending.error}</pre></details>
      <LibraryButton {...actionFocus} disabled={pending.loading} onClick={() => onAction({ type: "reload-pending" })}>Check again</LibraryButton>
    </div>}
  </section>;
}

function blockedMessage(operation: LibraryDeletionOperation): string {
  const reasons = [operation.error, ...(operation.result?.blockers ?? [])];
  if (reasons.includes("Local native score deletion: unsupported-schema"))
    return "This version of Hindsight can’t remove scores from this osu!lazer database.";
  if (reasons.some(reason => reason?.startsWith("Local native score deletion: source-busy")))
    return "The osu!lazer database is busy. Try again when it’s free.";
  if (reasons.includes("A retained source is not configured; its associated local scores cannot be checked"))
    return "Open Sources to set up the missing location, then try again.";
  return "Hindsight couldn’t verify which local items to remove.";
}

function outcomeText(operation: LibraryDeletionOperation, expired: boolean, hold?: string): string {
  if (operation.phase === "preview") return "Checking local copies…";
  if (operation.phase === "continue-preview") return "Checking remaining copies…";
  if (operation.phase === "commit") return "Deleting…";
  if (operation.phase === "cleanup") return "Cleaning up temporary files…";
  if (operation.phase === "cancel") return "Cancelling preview…";
  if (operation.phase === "status" || operation.phase === "recover") return "Checking deletion status…";
  if (operation.uncertain) return operation.result?.state === "cleanup-required" ?
    (operation.result.sourceDeletionComplete ? "The selected items were removed. Cleanup is still unconfirmed." : "Deletion and cleanup are still unconfirmed. Check status before continuing.") :
    "Some items may already be gone. Check status to find out what was removed.";
  if (hold && (!operation.result || ["preview", "blocked", "expired"].includes(operation.result.state))) return hold;
  if (expired) return operation.result?.continuation ? "Confirmation expired. Review the remaining items again." : "Confirmation expired. Review again to continue.";
  switch (operation.result?.state) {
    case "preview": return operation.error || operation.result.blockers.length ? blockedMessage(operation) :
      operation.result.token ? "" : "Review again to prepare this deletion.";
    case "blocked": return blockedMessage(operation);
    case "expired": return "Confirmation expired. Review again to continue.";
    case "cancelled": return "Deletion cancelled.";
    case "committing": return "Deletion started. Check its status before continuing.";
    case "partial": return "Deletion is incomplete.";
    case "recovery-required": return "Check the deletion status before continuing.";
    case "cleanup-required": return operation.result.sourceDeletionComplete ? "The selected items were removed. Temporary files still need cleanup." : "Deletion is incomplete. Temporary files still need cleanup.";
    case "complete": return "Deletion complete.";
    default: return "Hindsight couldn’t check this replay for deletion.";
  }
}
type DeletionTarget = LibraryDeletionResult["targets"][number];

function affectedItems(targets: DeletionTarget[]): string {
  const items: string[] = [];
  for (const action of ["remove-stable-scores", "mark-native-score-deleted", "quarantine-replay"] as const) {
    const group = targets.filter(target => target.action === action);
    if (!group.length) continue;
    if (action === "quarantine-replay") {
      items.push(`${group.length} replay ${group.length === 1 ? "file" : "files"}`);
    } else {
      const count = group.every(target => target.count !== undefined) ? group.reduce((sum, target) => sum + (target.count ?? 0), 0) : undefined;
      const client = action === "remove-stable-scores" ? "osu!stable" : "osu!lazer";
      items.push(`${count ?? "matching"} ${client} ${count === 1 ? "score" : "scores"}`);
    }
  }
  return new Intl.ListFormat("en").format(items);
}

export function LibraryDeletionDialog({ operation, onAction }: {
  operation: LibraryDeletionOperation; onAction: Action;
}) {
  const summaryId = useId();
  const body = useRef<HTMLDivElement>(null);
  const focusedAction = useRef<HTMLButtonElement | null>(null);
  const [now, setNow] = useState(Date.now);
  const result = operation.result;
  const hold = deletionHold(operation);
  const continuation = result?.state === "partial" && result.continuation === true;
  const confirmation = !hold && (result?.state === "preview" || continuation);
  const expiresAt = confirmation && (result?.token || continuation) ? result?.expiresAt : undefined;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const expired = expiresAt !== undefined && Math.max(now, Date.now()) >= expiresAt;
  const hasIdentity = Boolean(operation.title?.trim()) && !operation.identity;
  const ready = hasIdentity && confirmation && Boolean(result?.token) && Boolean(result?.targets.length) && !result?.blockers.length &&
    !operation.phase && !operation.uncertain && !operation.error && !expired;
  useLayoutEffect(() => {
    const previous = focusedAction.current;
    if (!previous || previous.isConnected && !previous.disabled) return;
    focusedAction.current = null;
    const panel = body.current?.closest<HTMLElement>(".lib-dialog"), doc = panel?.ownerDocument;
    if (!panel?.isConnected || !doc?.hasFocus()) return;
    const active = doc.activeElement;
    if (active?.isConnected && active !== previous && active !== doc.body && active !== doc.documentElement) return;
    if (doc.querySelector(".lib-popover") || Array.from(doc.querySelectorAll('[aria-modal="true"]')).at(-1) !== panel) return;
    panel.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
  });
  const actionFocus = {
    onFocus: (event: FocusEvent<HTMLButtonElement>) => { focusedAction.current = event.currentTarget; },
    onBlur: (event: FocusEvent<HTMLButtonElement>) => {
      const doc = event.currentTarget.ownerDocument, next = event.relatedTarget;
      if (!event.currentTarget.disabled || next && next !== doc.body && next !== doc.documentElement) focusedAction.current = null;
    },
  };
  const checkable = operation.uncertain || unresolved(result) || !result && Boolean(operation.intentId);
  const renewable = !hold && !checkable && (!result || ["preview", "blocked", "expired", "cancelled"].includes(result.state));
  const status = ready ? "" : outcomeText(operation, expired, hold);
  const removed = !ready && result?.state === "partial" && !operation.phase && !operation.uncertain ?
    affectedItems(result.targets.filter(target => target.state === "committed")) : "";
  const close = () => onAction({ type: "close" });
  return <LibraryDialog title="Delete replay" variant="confirmation" descriptionId={summaryId} onClose={close}>
    <div ref={body} className="lib-deletion-content" aria-busy={Boolean(operation.phase) || operation.identity?.state === "loading"}>
      <div id={summaryId} className="lib-deletion-summary">
        <h2 className="lib-deletion-title lib-deletion-name">{operation.title || "Delete replay"}</h2>
        {operation.description && <p className="lib-deletion-byline lib-note lib-deletion-name">{operation.description}</p>}
        {status && <p className="lib-deletion-status" role="status" aria-live="polite">{status}</p>}
        {hold && status !== hold && <p className="lib-note">{hold}</p>}
        {!hasIdentity && result && <p className="lib-note">{operation.identity?.state === "loading" ? "Loading replay details…" :
          `Replay details are unavailable.${renewable ? " Use Review again to retry." : !hold && checkable ? " Check status to retry." : ""}`}</p>}
        {removed && <p className="lib-note">Already removed {removed}.</p>}
        {result?.state === "cleanup-required" && !operation.uncertain && !operation.phase && <p className="lib-note">Finish cleanup removes temporary files only.</p>}
        {(operation.phase === "commit" || operation.phase === "cleanup") && <p className="lib-note">Closing this dialog won't cancel the operation.</p>}
      </div>
      <div className="lib-row lib-wrap lib-deletion-actions">
        <LibraryButton {...actionFocus} data-initial-focus onClick={close}>{confirmation && Boolean(result?.token) && !operation.phase && !operation.uncertain ? "Cancel" : "Close"}</LibraryButton>
        {checkable && !ready && <LibraryButton {...actionFocus} disabled={Boolean(operation.phase)} onClick={() => onAction({ type: "check" })}>Check status</LibraryButton>}
        {!hold && result?.state === "partial" && !operation.uncertain && (!continuation || !result.token || expired) &&
          <LibraryButton {...actionFocus} disabled={Boolean(operation.phase)} onClick={() => onAction({ type: "review-remaining" })}>Review remaining</LibraryButton>}
        {result?.state === "cleanup-required" && <LibraryButton {...actionFocus} disabled={Boolean(operation.phase) || operation.uncertain} onClick={() => onAction({ type: "cleanup" })}>Finish cleanup</LibraryButton>}
        {renewable && (!ready || result?.state !== "preview") && <LibraryButton {...actionFocus} disabled={Boolean(operation.phase)} onClick={() => onAction({ type: "refresh" })}>Review again</LibraryButton>}
        {confirmation && Boolean(result?.token) && <LibraryButton {...actionFocus} className="lib-danger" disabled={!ready} onClick={() => onAction({ type: "confirm" })}>{continuation ? "Delete remaining" : "Delete"}</LibraryButton>}
      </div>
    </div>
  </LibraryDialog>;
}
