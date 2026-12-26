import { useEffect, useId, useRef, useState } from "react";
import {
  LIBRARY_SAVED_FILTER_LIMIT, matchingSavedFilter, savedFilterKey, savedFilterNameProblem,
  type LibraryOrder, type LibrarySavedFilter, type LibrarySavedView,
} from "../../../../../shared/library-saved-filters";
import type { LibrarySavedFilterAction, LibrarySavedFiltersView } from "./library-view-types";
import { LibraryButton, LibraryIcon, LibraryPopover } from "./library-view-controls";
import type { LibraryCollectionNames } from "./LibraryFilters";
import { suggestedSavedFilterName } from "./saved-filter-name";

type Act = (action: LibrarySavedFilterAction) => Promise<void>;
const saveError = (error: unknown) => error instanceof Error && error.message ? error.message : "Couldn’t save. Try again.";
type Current = LibrarySavedView & { order: LibraryOrder };
/** One saved without a sort opens in the shared one, so that is the sort it is compared by. */
export function withSharedOrder(view: LibrarySavedFiltersView, order: LibraryOrder): LibrarySavedFiltersView {
  return view.items.every((item) => item.order) ? view : { ...view, items: view.items.map((item) => item.order ? item : { ...item, order }) };
}
/** The saved filter on screen and whether its filters or sort have been changed since. Search text is not a change. */
export function openLibrarySavedFilter(view: LibrarySavedFiltersView | undefined, openId: string | undefined, current: Current) {
  const item = openId === undefined ? undefined : view?.items.find((candidate) => candidate.id === openId);
  return item && { item, edited: savedFilterKey(item) !== savedFilterKey(current) };
}

/** The sidebar section. + saves the filters that are on, or goes to pick some first. */
export function LibrarySavedFilterList({ view, current, collections, openId, onOpen, onAction, onPickFilters, onSaved }: {
  view: LibrarySavedFiltersView; current: Current; collections?: LibraryCollectionNames; openId?: string;
  onOpen(id: string): void; onAction: Act; onPickFilters(): void; onSaved(): void;
}) {
  const [saveAnchor, setSaveAnchor] = useState<HTMLElement | null>(null);
  const [menu, setMenu] = useState<{ item: LibrarySavedFilter; anchor: HTMLElement; deleting?: boolean } | null>(null);
  const [rename, setRename] = useState<{ id: string; name: string; anchor: HTMLElement; saving?: boolean; error?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const errorId = useId(), deleteDescription = useId();
  const renameId = rename?.id;
  useEffect(() => {
    if (renameId) input.current?.focus();
  }, [renameId]);
  const canSave = view.items.length >= LIBRARY_SAVED_FILTER_LIMIT || (current.filters.length > 0 && !matchingSavedFilter(view.items, current));
  const problem = rename && (savedFilterNameProblem(rename.name, view.items, rename.id) ?? rename.error);
  const closeRename = (restoreFocus: boolean) => {
    const anchor = rename?.anchor;
    setRename(null);
    if (restoreFocus) requestAnimationFrame(() => anchor?.focus());
  };
  const commitRename = async (restoreFocus = false) => {
    if (!rename || busy.current || savedFilterNameProblem(rename.name, view.items, rename.id)) return;
    const name = rename.name.trim();
    if (name === view.items.find((item) => item.id === rename.id)?.name) return closeRename(restoreFocus);
    busy.current = true;
    setRename({ ...rename, saving: true, error: undefined });
    try {
      await onAction({ type: "rename", id: rename.id, name });
      closeRename(restoreFocus);
    } catch (error) {
      setRename({ ...rename, saving: false, error: saveError(error) });
    } finally {
      busy.current = false;
    }
  };
  return (
    <>
      <div className="lib-row" style={{ margin: "18px 4px 5px 10px" }}>
        <span className="lib-label lib-spacer">Saved filters</span>
        <LibraryButton
          aria-label="New saved filter"
          disabled={!view.loaded}
          onClick={(e) => canSave ? setSaveAnchor(e.currentTarget) : onPickFilters()}
        >
          <LibraryIcon name="plus" />
        </LibraryButton>
      </div>
      {saveAnchor && (
        <SaveBox
          items={view.items}
          suggestion={suggestedSavedFilterName(current, view.items, collections)}
          anchor={saveAnchor}
          onClose={() => setSaveAnchor(null)}
          onSave={async (name) => {
            await onAction({ type: "save", name });
            setSaveAnchor(null);
            onSaved();
          }}
        />
      )}
      {view.items.map((item) => (
        <div key={item.id} className="lib-row lib-collection" style={{ gap: 0 }}>
          {rename?.id === item.id ? (
            <div style={{ minWidth: 0, flex: 1, marginRight: 30 }}>
              <input
                ref={input}
                aria-label="Rename saved filter"
                value={rename.name}
                readOnly={rename.saving}
                aria-invalid={!!problem}
                aria-describedby={problem ? errorId : undefined}
                style={{ width: "100%" }}
                onChange={(e) => setRename({ ...rename, name: e.target.value, error: undefined })}
                onBlur={() => { if (!rename.error) void commitRename(); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void commitRename(true);
                  } else if (e.key === "Escape" && !busy.current) {
                    e.stopPropagation();
                    closeRename(true);
                  }
                }}
              />
              {problem && <div id={errorId} role="alert" style={{ overflowWrap: "anywhere" }}>{problem}</div>}
            </div>
          ) : (
            <LibraryButton className="lib-scope lib-spacer" aria-current={openId === item.id ? "page" : undefined} onClick={() => onOpen(item.id)}>
              <LibraryIcon name="filter" />
              <span className="lib-spacer" title={item.name} style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{item.name}</span>
              <span className="lib-mono lib-muted lib-collection-count">{view.counts[item.id]?.toLocaleString() ?? "—"}</span>
            </LibraryButton>
          )}
          <LibraryButton
            className="lib-collection-options"
            aria-label={`Options for ${item.name}`}
            aria-haspopup="dialog"
            aria-expanded={menu?.item.id === item.id}
            onClick={(e) => setMenu({ item, anchor: e.currentTarget })}
          >
            <LibraryIcon name="more" />
          </LibraryButton>
        </div>
      ))}
      {menu && (
        <LibraryPopover
          title={menu.deleting ? `Delete “${menu.item.name}”?` : menu.item.name}
          titleIcon={!menu.deleting && <span className="lib-collection-symbol"><LibraryIcon name="filter" /></span>}
          descriptionId={menu.deleting ? deleteDescription : undefined}
          variant={menu.deleting ? "confirmation" : "compact"}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
        >
          {menu.deleting ? (
            <>
              <p id={deleteDescription}>All replays stay in your library.</p>
              <div className="lib-row lib-deletion-actions">
                <LibraryButton data-initial-focus onClick={() => setMenu(null)}>Cancel</LibraryButton>
                <LibraryButton
                  className="lib-danger"
                  onClick={() => {
                    void onAction({ type: "delete", id: menu.item.id });
                    setMenu(null);
                  }}
                >
                  Delete saved filter
                </LibraryButton>
              </div>
            </>
          ) : (
            <>
              <LibraryButton
                className="lib-menu-item"
                data-initial-focus
                onClick={() => {
                  setRename({ id: menu.item.id, name: menu.item.name, anchor: menu.anchor });
                  setMenu(null);
                }}
              >
                <LibraryIcon name="edit" /> Rename
              </LibraryButton>
              <div className="lib-collection-divider" />
              <LibraryButton className="lib-menu-item lib-collection-delete" onClick={() => setMenu({ ...menu, deleting: true })}>
                <LibraryIcon name="trash" /> Delete…
              </LibraryButton>
            </>
          )}
        </LibraryPopover>
      )}
    </>
  );
}

function SaveBox({ items, suggestion, anchor, onSave, onClose }: {
  items: LibrarySavedFilter[]; suggestion: string; anchor: HTMLElement; onSave(name: string): Promise<void>; onClose(): void;
}) {
  const [name, setName] = useState(suggestion);
  const input = useRef<HTMLInputElement>(null);
  // Enter keeps the suggestion and typing replaces it.
  useEffect(() => { input.current?.select(); }, []);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string>();
  const errorId = useId(), noteId = useId();
  const busy = useRef(false);
  const blocked = items.length >= LIBRARY_SAVED_FILTER_LIMIT
    ? "You have 50 saved filters. Delete one to save another." : savedFilterNameProblem(name, items);
  // An empty box isn't a mistake yet. Save just stays unavailable.
  const problem = name.trim() || items.length >= LIBRARY_SAVED_FILTER_LIMIT ? blocked ?? failure : undefined;
  const save = async () => {
    if (busy.current || blocked) return;
    busy.current = true;
    setSaving(true);
    setFailure(undefined);
    try {
      await onSave(name.trim());
    } catch (error) {
      setFailure(saveError(error));
      setSaving(false);
    } finally {
      busy.current = false;
    }
  };
  return (
    <LibraryPopover title="Save filter" descriptionId={noteId} variant="confirmation" anchor={anchor} onClose={onClose}>
      <p id={noteId} style={{ marginBottom: 12 }}>Looks through all your replays and updates itself as you play.</p>
      <input
        ref={input}
        data-initial-focus
        aria-label="Name"
        placeholder="Name"
        value={name}
        readOnly={saving}
        aria-invalid={!!problem}
        aria-describedby={problem ? errorId : undefined}
        style={{ width: "100%" }}
        onChange={(e) => { setName(e.target.value); setFailure(undefined); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
      />
      {problem && <div id={errorId} role="alert" style={{ marginTop: 8, overflowWrap: "anywhere" }}>{problem}</div>}
      <div className="lib-row lib-deletion-actions" style={{ marginTop: 14 }}>
        <LibraryButton onClick={onClose}>Cancel</LibraryButton>
        <LibraryButton className="lib-primary" disabled={saving || !!blocked} onClick={() => void save()}>Save</LibraryButton>
      </div>
    </LibraryPopover>
  );
}

/** Beside the filter chips: save these filters and this sort, go to the one that already has them, or update the open one. */
export function LibrarySavedFilterControls({ view, current, collections, openId, onAction, onReset, onDone }: {
  view: LibrarySavedFiltersView; current: Current; collections?: LibraryCollectionNames; openId?: string; onAction: Act;
  onReset(saved: LibrarySavedView): void;
  /** The pressed button is gone, so focus needs somewhere to go. */
  onDone(): void;
}) {
  const [saveAnchor, setSaveAnchor] = useState<HTMLElement | null>(null);
  const updating = useRef(false);
  const { filters } = current;
  const open = openLibrarySavedFilter(view, openId, current);
  if (!view.loaded || (open ? !open.edited : !filters.length)) return null;
  const same = matchingSavedFilter(view.items, current, open?.item.id);
  const reset = open && (
    <LibraryButton title={`Go back to what is saved in “${open.item.name}”`} onClick={() => { onReset(open.item); onDone(); }}>
      Reset
    </LibraryButton>
  );
  if (same)
    return (
      <>
        {reset}
        <LibraryButton title={`Open “${same.name}”`} onClick={() => { void onAction({ type: "open", id: same.id }); onDone(); }}>
          <span style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Saved as “{same.name}”</span>
        </LibraryButton>
      </>
    );
  return (
    <>
      {reset}
      {open && (
        <LibraryButton
          className="lib-raised"
          disabled={!filters.length}
          title={filters.length ? `Save these filters and this sort to “${open.item.name}”` : "Turn on at least one filter to update this saved filter."}
          onClick={async () => {
            if (updating.current) return;
            updating.current = true;
            try { await onAction({ type: "update", id: open.item.id }); }
            finally { updating.current = false; }
            onDone();
          }}
        >
          Update
        </LibraryButton>
      )}
      {filters.length > 0 && (
        <LibraryButton aria-haspopup="dialog" aria-expanded={!!saveAnchor} onClick={(e) => setSaveAnchor(e.currentTarget)}>
          {open ? "Save as new…" : "Save filter…"}
        </LibraryButton>
      )}
      {saveAnchor && (
        <SaveBox
          items={view.items}
          suggestion={suggestedSavedFilterName(current, view.items, collections)}
          anchor={saveAnchor}
          onClose={() => setSaveAnchor(null)}
          onSave={async (name) => {
            await onAction({ type: "save", name });
            setSaveAnchor(null);
            onDone();
          }}
        />
      )}
    </>
  );
}
