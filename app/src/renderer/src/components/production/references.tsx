import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CSSProperties, DragEvent, MouseEvent as ReactMouseEvent } from "react";
import type { CharacterSheet, CharacterSheetGenOptions, CharacterSheetView, CliModelSchema, CustomRef, GenParams, ImageGenAspectRatio, OpenArtModelChoice, Production, ProductionShot, ReferenceCategory, ReferenceImageGenOptions } from "../../../../shared/ipc.js";
import { DEFAULT_ASPECT_RATIO, isImageModel, resolveAspectRatio } from "../../../../shared/ipc.js";
import { addRefTag, refTagNames, stripRefTags } from "../../../../shared/prompt-grammar.js";
import { inferReferencePurpose } from "../../../../shared/magic-refs.js";
import { getMediaDefault, rememberMediaDefault, rememberedModel } from "./media-defaults.js";
import { isQuotableCostModel } from "./generation-cost.js";
import { GenButtonLabel } from "./generation-cost-label.js";
import { seedModelOptionValues } from "./model-param-defaults.js";
import { cascadeMedia } from "./animatic.js";
import { importableImageDataUrl } from "./image-downsample.js";
import { ReferencePromptEditor } from "./prompt-panel.js";
import { REF_TAG_SURFACES } from "./ref-tag-menu.js";
import type { PromptContentHandle } from "../TriplePrompt.js";
import { EditIcon, FilmStripIcon, ImportIcon, MagnifyIcon, NodesIcon, PlusIcon, RegenerateIcon, TrashIcon, XIcon } from "../icons.js";
import { formatReferenceUsage, type ReferenceUsage } from "../../../../shared/reference-usage.js";
import { collisionFreeRefName } from "../../../../shared/ref-names.js";
import { useImageContextMenu } from "../image-context-menu.js";
import { ReferenceMenu, type ReferenceMenuTarget } from "./reference-menu.js";
import { usePersistedCollapsed } from "./persisted-state.js";
import { refThumbUrl } from "./thumb-url.js";
import { formatBytes } from "./reference-trash.js";
import { AudioRefTile } from "../graph/audio-ref-tile.js";
import { ModelOptionsForm, pruneModelOptionValues, type ModelOptionValues } from "../ModelOptionsForm.js";
import { ImageGenForm } from "./ImageGenForm.js";
import { ImageResolutionSelect } from "./ImageResolutionSelect.js";
import { OpenInSuiteButton } from "../common/OpenInSuiteButton.js";
import { MediaLightbox } from "../common/MediaLightbox.js";
import { useCtrlWheelZoom, zoomedSliderValue } from "../common/ctrl-wheel-zoom.js";
import { genQueue, genKeys, useGenStatus } from "./gen-queue.js";

interface RefItem {
  id: string;
  name: string;
  artwork?: string;
}

/** HTML5 drag payload types. `REF_DRAG_MIME` carries the primary tile id (the
 *  legacy single-ref payload the drop targets have always read);
 *  `REFS_DRAG_MIME` carries the whole multi-selection as a JSON id array. */
/** Video containers a reference path may carry (mirrors the main-side
 *  thumbnail module's list). Used to recognize a clip stored without the
 *  `media: "video"` flag. */
export const VIDEO_REF_PATH_RX = /\.(mp4|m4v|mov|webm|mkv|avi|mpg|mpeg|wmv|flv|3gp)$/i;

export const REF_DRAG_MIME = "application/x-cascade-reference";
export const REFS_DRAG_MIME = "application/x-cascade-references";

/** Every reference id a drop is dragging: the multi-selection when present,
 *  else the legacy single id. Order is the caller's selection order — the
 *  reorder helper re-sorts by the saved array anyway. */
export function refDragIds(dt: DataTransfer): string[] {
  const raw = dt.getData(REFS_DRAG_MIME);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const ids = parsed.filter((x): x is string => typeof x === "string");
        if (ids.length) return ids;
      }
    } catch { /* fall through to the single id */ }
  }
  const id = dt.getData(REF_DRAG_MIME);
  return id ? [id] : [];
}

/** True when a drag carries reference tile(s) — used to gate dragover
 *  preventDefault so unrelated file drags pass through to the file handler. */
export function hasRefDrag(types: readonly string[] | DOMStringList): boolean {
  return Array.from(types).includes(REF_DRAG_MIME) || Array.from(types).includes(REFS_DRAG_MIME);
}

/** Resolve a new reference's name against the existing ones: a base name that
 *  is already taken is numbered ("Gondola" → "Gondola.001", then
 *  "Gondola.002", …), by the rule main uses too (`collisionFreeRefName`).
 *  Matching is case-insensitive; the base is trimmed and falls back to
 *  "Reference" when empty. */
export function uniqueRefName(existingNames: Iterable<string>, base: string): string {
  return collisionFreeRefName(existingNames, base.trim() || "Reference");
}

/** Move `draggedId` to sit immediately before/after `targetId`, preserving
 *  every other entry's relative order. Returns the input array unchanged when
 *  either id is missing or they are equal. (Callers group by categoryId, so
 *  the helper repositions only — a caller that wants a category change sets
 *  it too.) */
export function reorderRefs<T extends { id: string }>(refs: T[], draggedId: string, targetId: string, after: boolean): T[] {
  return reorderRefGroup(refs, [draggedId], targetId, after);
}

/** Move a whole selection (`draggedIds`) to sit contiguously before/after
 *  `targetId`, preserving the group's own relative order and every non-dragged
 *  entry's. Returns the input array unchanged when the target is missing, is
 *  itself part of the group, or none of the ids exist. */
export function reorderRefGroup<T extends { id: string }>(refs: T[], draggedIds: string[], targetId: string, after: boolean): T[] {
  const group = new Set(draggedIds);
  if (group.has(targetId)) return refs;
  const rest = refs.filter((r) => !group.has(r.id));
  if (rest.length === refs.length) return refs;
  const moved = refs.filter((r) => group.has(r.id));
  let insert = rest.findIndex((r) => r.id === targetId);
  if (insert < 0) return refs;
  if (after) insert += 1;
  return [...rest.slice(0, insert), ...moved, ...rest.slice(insert)];
}

/** How long the "+ card" click waits for the vision auto-draft before
 *  falling back to manual entry — a hung provider must never block it. */
export const DESCRIBE_DRAFT_TIMEOUT_MS = 30_000;

/** Injected seams for the "+ card" flow (`runDescribeCardFlow`), so the click
 *  behavior is unit-testable without mounting the whole workspace. */
export interface DescribeCardDeps {
  /** Vision auto-draft: resolves the drafted one-liner ("" when none). */
  describe: () => Promise<string>;
  /** Open the card editor prefilled with `initial`; null = cancelled. */
  ask: (initial: string) => Promise<string | null>;
  /** Persist the confirmed card (already trimmed/capped; "" clears it). */
  save: (clean: string) => void;
  /** Drives the tile button's disabled "Drafting…" state. */
  onDraftingChange?: (drafting: boolean) => void;
  /** Auto-draft timeout; defaults to `DESCRIBE_DRAFT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/**
 * The reference-tile "+ card" click, end to end. A click always lands in the
 * editor: with no card yet and an image present, the vision auto-draft runs
 * first (Drafting state on, bounded by a timeout) and its line pre-fills the
 * editor for review — the draft is NEVER saved without being shown. A failed,
 * empty, or timed-out draft opens the editor empty for manual entry, and
 * references with no image (or a card already) go straight there. Only
 * confirming the editor saves; cancelling writes nothing.
 */
export async function runDescribeCardFlow(
  ref: Pick<CustomRef, "visualSummary" | "artwork" | "imagePath">,
  deps: DescribeCardDeps,
): Promise<void> {
  let initial = ref.visualSummary ?? "";
  if (!initial && (ref.artwork || ref.imagePath)) {
    deps.onDraftingChange?.(true);
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Reference description timed out.")), deps.timeoutMs ?? DESCRIBE_DRAFT_TIMEOUT_MS);
      });
      try {
        initial = (await Promise.race([deps.describe(), timeout])) ?? "";
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      initial = "";
    } finally {
      deps.onDraftingChange?.(false);
    }
  }
  const text = await deps.ask(initial);
  if (text === null) return;
  deps.save(text.trim().slice(0, 300));
}

/** Write a confirmed card onto its reference ("" clears it). Pure — the
 *  workspace feeds the result through its normal field save. */
/** Reference tile size bounds + default (px) for a category's "Reference
 *  size" slider: the value feeds the grid's `--ref-tile-min` minimum track
 *  width, and tile media height follows proportionally in CSS. */
export const REF_TILE_MIN = 80;
export const REF_TILE_MAX = 320;
export const REF_TILE_DEFAULT = 140;

/** A category's effective tile size: its stored `tileSize` clamped to the
 *  slider range, or the 140px default when unset (older projects). */
export function refTileSize(category: Pick<ReferenceCategory, "tileSize">): number {
  const raw = category.tileSize;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return REF_TILE_DEFAULT;
  return Math.min(REF_TILE_MAX, Math.max(REF_TILE_MIN, Math.round(raw)));
}

/** Write a slider-chosen size onto its category (clamped). Pure — the
 *  workspace feeds the result through its normal field save. */
export function applyCategoryTileSize(categories: ReferenceCategory[], categoryId: string, size: number): ReferenceCategory[] {
  const clamped = refTileSize({ tileSize: size });
  return categories.map((c) => (c.id === categoryId ? { ...c, tileSize: clamped } : c));
}

export function applyRefCard(refs: CustomRef[], refId: string, clean: string): CustomRef[] {
  return refs.map((r) => (r.id === refId ? { ...r, visualSummary: clean || undefined } : r));
}

/** Grid of named reference slots: pick a name (populated from the script) and
 *  attach an image via the native file picker. With `onAdd`, also offers a
 *  form to create a brand-new character/product the script missed. */
function RefSection({ title, items, emptyHint, onAttach, onRemove, onAdd, addKind }: {
  title: string;
  items: RefItem[];
  emptyHint: string;
  onAttach: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: (name: string, key: string) => void;
  addKind: string;
}) {
  const [picked, setPicked] = useState("");
  const [adding, setAdding] = useState(false);
  const [addName, setAddName] = useState("");
  const [addKey, setAddKey] = useState("");
  // Perf 1.5: derive the split lists once per items identity, not per render.
  const withArt = useMemo(() => items.filter((i) => i.artwork), [items]);
  const withoutArt = useMemo(() => items.filter((i) => !i.artwork), [items]);
  const submit = useCallback(() => {
    if (!addName.trim()) return;
    onAdd(addName, addKey);
    setAddName(""); setAddKey(""); setAdding(false);
  }, [addName, addKey, onAdd]);
  return (
    <div className="prod-refs">
      <label className="prod-label">{title}</label>
      {withArt.length > 0 && (
        <div className="prod-ref-grid">
          {withArt.map((i) => (
            <figure key={i.id} className="prod-ref">
              <img src={i.artwork} alt={i.name} />
              <div className="prod-ref-actions">
                <button className="prod-ref-remove" title="Remove this reference" onClick={() => onRemove(i.id)}><TrashIcon size={12} /></button>
              </div>
              <figcaption>{i.name}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {items.length === 0 ? (
        <p className="hint">{emptyHint}</p>
      ) : withoutArt.length === 0 ? (
        <p className="hint">All {items.length} have reference images.</p>
      ) : (
        <div className="prod-ref-add">
          <select value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Choose a name…</option>
            {withoutArt.map((i) => (
              <option key={i.id} value={i.id}>{i.name}</option>
            ))}
          </select>
          <button disabled={!picked} onClick={() => { onAttach(picked); setPicked(""); }}>
            Add image…
          </button>
        </div>
      )}
      <div className="prod-ref-new">
          {adding ? (
            <>
              <input className="prod-ref-new-name" placeholder={`${addKind} name`} value={addName} onChange={(e) => setAddName(e.target.value)} autoFocus />
              {addKind === "character" && (
                <input className="prod-ref-new-key" placeholder="Visual descriptor (optional)" value={addKey} onChange={(e) => setAddKey(e.target.value)} />
              )}
              <button className="prod-btn" disabled={!addName.trim()} onClick={submit}>Add {addKind}</button>
              <button className="prod-btn ghost" onClick={() => { setAdding(false); setAddName(""); setAddKey(""); }}>Cancel</button>
            </>
          ) : (
            <button className="prod-btn" onClick={() => setAdding(true)}><PlusIcon size={14} /> Add {addKind}…</button>
          )}
        </div>
    </div>
  );
}

/** Step 2: user-created references. Each reference is just a name and image;
 * any direction belongs in the storyboard frame prompt. */
function CustomRefSection({ items, onAdd, onAttach, onRemoveImage, onRemove, onUpdate }: {
  items: RefItem[];
  onAdd: (name: string) => void;
  onAttach: (id: string) => void;
  onRemoveImage: (id: string) => void;
  onRemove: (id: string) => void;
  /** Rename a reference in place. */
  onUpdate: (id: string, patch: Partial<{ name: string }>) => void;
}) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState("");
  const submit = () => {
    if (!name.trim()) return;
    onAdd(name);
    setName(""); setPicked("");
  };
  return (
    <div className="prod-refs">
      <label className="prod-label">Custom references</label>
      <p className="hint">Materials, textures, mood shots, hero props — associate each to shots in Storyboard.</p>
      <div className="prod-ref-grid">
        {items.map((i) => (
          <figure key={i.id} className="prod-ref">
            {i.artwork ? <img src={i.artwork} alt={i.name} /> : <div className="prod-ref-blank">…</div>}
            <figcaption>
              <input
                className="prod-ref-name prod-ref-edit-name"
                value={i.name}
                placeholder="Reference name"
                onChange={(e) => onUpdate(i.id, { name: e.target.value })}
                title="Rename this reference"
              />
</figcaption>
            <div className="prod-ref-actions">
              {i.artwork
                ? <button className="prod-ref-remove" title="Remove reference image" onClick={() => onRemoveImage(i.id)}><TrashIcon size={12} /></button>
                : <button className="prod-ref-addimg" title="Import a reference image" onClick={() => void onAttach(i.id)}><ImportIcon size={12} /></button>}
              <button className="prod-ref-del" title="Delete this reference" onClick={() => onRemove(i.id)}><TrashIcon size={12} /></button>
            </div>
          </figure>
        ))}
      </div>
      <div className="prod-ref-new form">
        <input className="prod-ref-new-name" placeholder="Reference name (e.g. Gondola Interior)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="prod-btn" disabled={!name.trim()} onClick={submit}><PlusIcon size={14} /> Add reference…</button>
      </div>
    </div>
  );
}

const NO_IDS: ReadonlySet<string> = new Set();

export function ReferenceCategorySection({ prodId, categories, items, usage, describingRefId, uncategorizedTileSize, onAddCategory, onSetCategoryTileSize, onRenameCategory, onAddReference, onAddMediaFile, onAttach, onRemove, onRename, onMove, onReorder, onGenerate, onEditRef, onRescan, onVideoStillSaved, onSetPurpose, onDescribe, onPurge, trash, onOpenTrash, onSaveToDisk, onRenameMany, onDeleteMany, onMoveToNewCategory }: {
  /** The tiles' right-click menu, acting on the selection (ids in page order).
   *  Save: write the files to disk under the references' names. */
  onSaveToDisk?: (ids: string[]) => void;
  /** Rename several at once (one is renamed in its tile's own field). */
  onRenameMany?: (ids: string[]) => void;
  /** Delete several with one question (one goes through `onRemove`). */
  onDeleteMany?: (ids: string[]) => void;
  /** Ask for a new category's name, make it, and move these into it. */
  onMoveToNewCategory?: (ids: string[]) => void;
  prodId: string;
  categories: ReferenceCategory[];
  items: CustomRef[];
  /** Per-reference usage (see `referenceUsage`): drives the in-use badge. */
  usage?: Map<string, ReferenceUsage>;
  /** Reference whose vision card draft is in flight (its tile button shows
   *  the disabled "Drafting…" state); null/absent when idle. */
  describingRefId?: string | null;
  onAddCategory: (name: string) => void;
  /** Stored tile size (px) for the synthesized Uncategorized group, which
   *  has no category record to carry its own `tileSize`. */
  uncategorizedTileSize?: number;
  /** Persist a category header slider's tile size (`tileSize`, px). The
   *  Uncategorized group reports under the empty id (""). */
  onSetCategoryTileSize?: (id: string, size: number) => void;
  onRenameCategory: (id: string, name: string) => void;
  onAddReference: (name: string, categoryId?: string, artwork?: string) => void;
  /** A video/audio file dropped on a category (media reference import). */
  onAddMediaFile?: (file: File, categoryId?: string) => void;
  onAttach: (id: string) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void | Promise<unknown>;
  /** Move one or more references into a category (multi-select drag). */
  onMove: (ids: string[], categoryId?: string) => void;
  /** Drop one tile before/after another to reorder (and, if they sit in
   *  different categories, move them there). `draggedIds` is the whole
   *  multi-selection when several tiles are selected. */
  onReorder: (draggedIds: string[], targetId: string, after: boolean) => void;
  /** Open the reference-image generation modal targeting a category. */
  onGenerate: (categoryId?: string) => void;
  onEditRef?: (ref: CustomRef) => void;
  onSetPurpose?: (id: string, purpose: CustomRef["purpose"]) => void;
  onDescribe?: (ref: CustomRef) => void;
  /** Rescan the production's references folder: adopt images added externally. */
  onRescan: () => Promise<void> | void;
  /** A video lightbox's saved still comes back here (the workspace applies it). */
  onVideoStillSaved?: (next: Production) => void;
  /** Open the "Purge unused references" preview (nothing is removed before its confirm). */
  onPurge?: () => void;
  /** What the project Trash holds, for the Trash button; null while unknown. */
  trash?: { count: number; bytes: number } | null;
  onOpenTrash?: () => void;
}) {
  const [categoryName, setCategoryName] = useState("");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [rescanning, setRescanning] = useState(false);
  // Which references the panel shows. View state only: never saved, and it
  // changes nothing about the references themselves.
  const [mediaFilter, setMediaFilter] = useState<RefMediaFilter>("all");
  const [usageFilter, setUsageFilter] = useState<RefUsageFilter>("all");
  const filtering = mediaFilter !== "all" || usageFilter !== "all";
  const shown = useMemo(
    () => (filtering ? items.filter((r) => referenceMatchesFilters(r, usage, mediaFilter, usageFilter)) : items),
    [filtering, items, usage, mediaFilter, usageFilter],
  );
  // Which tiles are multi-selected. Selection is UI-only (never persisted) and
  // scoped to this section: click selects one, Ctrl/Cmd toggles, Shift extends
  // from the last click, Ctrl+A takes every tile shown. The anchor is the last
  // plainly-clicked tile; a Shift-click selects from it to the clicked tile
  // in the order the page shows them (`shownRefIds`), across categories.
  //
  // The selection only ever holds references that are on the page: one a
  // filter hides or a collapsed category folds away leaves it (and the bar
  // says how many did), so nothing that acts on the selection can reach a
  // reference the person can't see.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const sectionRef = useRef<HTMLDivElement | null>(null);
  // The selected references that went out of sight since the selection was last made (the bar says how many).
  const [hiddenFromSelection, setHiddenFromSelection] = useState<ReadonlySet<string>>(NO_IDS);
  const select = useCallback((id: string, mode: "single" | "toggle" | "range") => {
    const order = shownRefIds(listRef.current);
    setHiddenFromSelection(NO_IDS);
    setSelectedIds((prev) => {
      if (mode === "toggle") {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        anchorRef.current = id;
        return next;
      }
      if (mode === "range" && anchorRef.current) {
        const from = order.indexOf(anchorRef.current);
        const to = order.indexOf(id);
        if (from >= 0 && to >= 0) {
          const lo = Math.min(from, to);
          const hi = Math.max(from, to);
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) next.add(order[i]);
          return next;
        }
      }
      anchorRef.current = id;
      return new Set([id]);
    });
  }, []);
  const clearSelection = useCallback(() => { anchorRef.current = null; setHiddenFromSelection(NO_IDS); setSelectedIds((prev) => (prev.size ? new Set() : prev)); }, []);
  const selectAllShown = useCallback(() => {
    const ids = shownRefIds(listRef.current);
    setHiddenFromSelection(NO_IDS);
    if (ids.length) setSelectedIds(new Set(ids));
  }, []);
  // The selection as the page shows it, top to bottom: what every action on it is given.
  const selectionInPageOrder = useCallback(() => shownRefIds(listRef.current).filter((id) => selectedIds.has(id)), [selectedIds]);
  // Keep only what is on the page. `stillExists` says which of the ones that
  // left are merely out of sight (a filter, a collapsed category) rather than
  // gone (deleted): only those are worth telling the person about.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const selectedRef = useRef(selectedIds);
  selectedRef.current = selectedIds;
  const keepSelectionOnPage = useCallback(() => {
    if (!selectedRef.current.size) return;
    const live = new Set(shownRefIds(listRef.current));
    const gone = Array.from(selectedRef.current).filter((id) => !live.has(id));
    if (!gone.length) return;
    // Several panels may report in one pass: each step below gives the same answer when repeated.
    const hidden = gone.filter((id) => itemsRef.current.some((r) => r.id === id));
    if (hidden.length) setHiddenFromSelection((prev) => new Set([...prev, ...hidden]));
    if (anchorRef.current && !live.has(anchorRef.current)) anchorRef.current = null;
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, []);
  // The tiles' right-click menu (reference-menu.tsx). It acts on the
  // selection; a right-click on a tile outside it selects that tile alone
  // first, so what the menu acts on is always what is highlighted.
  const [tileMenu, setTileMenu] = useState<ReferenceMenuTarget | null>(null);
  const closeTileMenu = useCallback(() => setTileMenu(null), []);
  const openTileMenu = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // An enlarged view is drawn outside the list (a portal) but its events
    // still come up through the tile: it keeps its own menu.
    if (!e.currentTarget.contains(target)) return;
    // Text fields keep the text menu (copy, paste).
    if (target.closest("input, textarea, select")) return;
    const id = target.closest<HTMLElement>("figure[data-ref-id]")?.dataset.refId;
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    let ids = [id];
    if (selectedIds.has(id)) ids = selectionInPageOrder();
    else { anchorRef.current = id; setHiddenFromSelection(NO_IDS); setSelectedIds(new Set([id])); }
    setTileMenu({ x: e.clientX, y: e.clientY, ids });
  }, [selectedIds, selectionInPageOrder]);
  // Which reference is enlarged. Held here (not in the tile) so Left/Right in
  // the enlarged view can hand it to a neighbour, the way the storyboard
  // steps between shots. It never touches the selection above.
  const [zoomId, setZoomId] = useState<string | null>(null);
  const zoomNavigate = useCallback((id: string, dir: -1 | 1) => {
    const next = adjacentZoomableRef(listRef.current, id, dir);
    if (next) setZoomId(next);
  }, []);
  // A tile asks to open or close the view. The pointer cannot reach a tile
  // while a reference is enlarged, so a request to open another one then is
  // Enter/Space landing on the magnifier that still has focus behind the view
  // (the one first clicked): it must not pull the view back from where the
  // arrows took it.
  const zoomChange = useCallback((id: string | null) => {
    setZoomId((cur) => (id && cur && cur !== id ? cur : id));
  }, []);
  useEffect(() => {
    setZoomId((z) => (z && !shown.some((r) => r.id === z) ? null : z));
  }, [shown]);
  // Drop ids whose reference disappeared (deleted, adopted elsewhere, or
  // filtered out of view) so a stale or unseen id can never be dragged into
  // a move/reorder, or reached by a menu action. A category panel calls the
  // same thing when it folds (`onShownChange`).
  useEffect(() => { keepSelectionOnPage(); }, [shown, keepSelectionOnPage]);
  // Escape clears the selection from anywhere in the page.
  useEffect(() => {
    if (!selectedIds.size) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") clearSelection(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedIds.size, clearSelection]);
  // Ctrl+A and Delete belong to the references only while the person is
  // working in them: the last press of the mouse was inside this section (a
  // press on a menu or a dialog, which are drawn outside the page, does not
  // count either way). Never while typing, while a reference is enlarged, or
  // while the menu or a dialog has the keyboard.
  const activeRef = useRef(false);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target && sectionRef.current?.contains(target)) activeRef.current = true;
      else if (typeof target?.closest === "function" && target.closest(".prod-workspace")) activeRef.current = false;
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, []);
  const deleteSelection = useCallback(() => {
    const ids = selectionInPageOrder();
    if (!ids.length) return;
    // The key always asks first, also for one: a stray press must not delete.
    if (onDeleteMany) onDeleteMany(ids);
    else for (const id of ids) onRemove(id);
  }, [selectionInPageOrder, onDeleteMany, onRemove]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const selectAll = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a";
      const del = e.key === "Delete" && !e.ctrlKey && !e.metaKey && !e.altKey;
      if ((!selectAll && !del) || e.defaultPrevented || !activeRef.current || zoomId || tileMenu) return;
      const focus = document.activeElement as HTMLElement | null;
      if (focus && focus !== document.body) {
        if (focus.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(focus.tagName)) return;
        if (!sectionRef.current?.contains(focus)) return; // a dialog, or another part of the page
      }
      if (selectAll) { e.preventDefault(); selectAllShown(); return; }
      if (!selectedIds.size) return;
      e.preventDefault();
      deleteSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomId, tileMenu, selectedIds.size, selectAllShown, deleteSelection]);
  // A click on empty space in the section clears the selection. Tiles select
  // themselves; fields, buttons and sliders keep their own click.
  const clearOnEmptyClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target)) return; // a dialog or an enlarged view, drawn outside
    if (target.closest("figure[data-ref-id], input, button, textarea, select, a, label, .prod-ref-selection")) return;
    clearSelection();
  }, [clearSelection]);
  const rescan = useCallback(async () => {
    if (rescanning) return;
    setRescanning(true);
    try { await onRescan(); } finally { setRescanning(false); }
  }, [rescanning, onRescan]);
  const add = useCallback(() => { if (name.trim()) { onAddReference(name, categoryId || undefined); setName(""); } }, [name, categoryId, onAddReference]);
  // Perf 1.5: stable group list per categories identity; per-category item
  // slices are memoized below so a rename keystroke doesn't rebuild them.
  const groups = useMemo(() => [{ id: "", name: "Uncategorized", tileSize: uncategorizedTileSize }, ...categories], [categories, uncategorizedTileSize]);
  const itemsByCategory = useMemo(() => {
    const map = new Map<string, CustomRef[]>();
    for (const g of groups) map.set(g.id, []);
    for (const r of shown) {
      const key = r.categoryId ?? "";
      const list = map.get(key) ?? map.get("")!;
      list.push(r);
    }
    return map;
  }, [groups, shown]);
  // While a filter is on, a category with nothing to show steps aside.
  const shownGroups = useMemo(
    () => (filtering ? groups.filter((g) => (itemsByCategory.get(g.id)?.length ?? 0) > 0) : groups),
    [filtering, groups, itemsByCategory],
  );
  // What the open menu acts on: its references that are still on the page.
  const menuRefs = useMemo(
    () => (tileMenu ? tileMenu.ids.map((id) => shown.find((r) => r.id === id)).filter((r): r is CustomRef => !!r) : []),
    [tileMenu, shown],
  );
  // One reference is renamed where its name is: in the tile's own field.
  const renameFromMenu = useCallback((ids: string[]) => {
    if (ids.length > 1) { onRenameMany?.(ids); return; }
    const field = Array.from(listRef.current?.querySelectorAll<HTMLElement>("figure[data-ref-id]") ?? [])
      .find((el) => el.dataset.refId === ids[0])
      ?.querySelector<HTMLInputElement>(".prod-ref-edit-name");
    field?.focus();
    field?.select();
  }, [onRenameMany]);
  const deleteFromMenu = useCallback((ids: string[]) => {
    if (ids.length > 1 && onDeleteMany) onDeleteMany(ids);
    else for (const id of ids) onRemove(id);
  }, [onDeleteMany, onRemove]);
  return (
    <div className="prod-refs" ref={sectionRef} onClick={clearOnEmptyClick}>
      <label className="prod-label">Reference images</label>
      <div className="prod-category-new">
        <input className="prod-ref-new-name" value={categoryName} placeholder="New category name" onChange={(e) => setCategoryName(e.target.value)} />
        <button className="prod-btn" disabled={!categoryName.trim()} onClick={() => { onAddCategory(categoryName); setCategoryName(""); }}><PlusIcon size={14} /> Add category</button>
        <button className="prod-btn ghost" disabled={rescanning} onClick={() => void rescan()} title="Rescan the production's references folder and adopt images added outside the app">
          <RegenerateIcon size={14} /> {rescanning ? "Scanning…" : "Rescan folder"}
        </button>
        {(onPurge || onOpenTrash) && <span className="prod-ref-tools-gap" />}
        {onPurge && (
          <button className="prod-btn ghost prod-ref-purge-btn" onClick={onPurge} title="Find the references nothing in this project uses and move them to the Trash. You see the list and confirm first.">
            <TrashIcon size={14} /> Purge unused references…
          </button>
        )}
        {onOpenTrash && (
          <button className="prod-btn ghost prod-ref-trash-btn" onClick={onOpenTrash} title="Deleted and purged references, kept in the project's Trash folder until you empty it">
            <TrashIcon size={14} /> Trash{trash ? ` (${trash.count}${trash.count ? ` · ${formatBytes(trash.bytes)}` : ""})` : ""}
          </button>
        )}
      </div>
      <div className="prod-ref-filters" role="group" aria-label="Filter references">
        <span className="prod-ref-filter-label">Show</span>
        <div className="prod-ref-seg" role="radiogroup" aria-label="Media type">
          {REF_MEDIA_FILTERS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={mediaFilter === f.id} className={mediaFilter === f.id ? "active" : ""} title={f.title} onClick={() => setMediaFilter(f.id)}>{f.label}</button>
          ))}
        </div>
        <div className="prod-ref-seg" role="radiogroup" aria-label="Usage">
          {REF_USAGE_FILTERS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={usageFilter === f.id} className={usageFilter === f.id ? "active" : ""} title={f.title} onClick={() => setUsageFilter(f.id)}>{f.label}</button>
          ))}
        </div>
        {filtering && (
          <>
            <span className="prod-ref-filter-count" role="status">{shown.length} of {items.length} shown</span>
            <button type="button" className="prod-btn ghost" onClick={() => { setMediaFilter("all"); setUsageFilter("all"); }}>Clear filters</button>
          </>
        )}
      </div>
      {filtering && shown.length === 0 && <p className="hint prod-ref-filter-empty">No references match these filters.</p>}
      <div className="prod-category-list" ref={listRef} onContextMenu={openTileMenu}>
        {shownGroups.map((category) => (
          <CategoryPanel key={category.id || "uncategorized"} prodId={prodId} category={category} items={itemsByCategory.get(category.id) ?? []} usage={usage} describingRefId={describingRefId} selectedIds={selectedIds} onSelect={select} onShownChange={keepSelectionOnPage} zoomId={zoomId && (itemsByCategory.get(category.id) ?? []).some((r) => r.id === zoomId) ? zoomId : null} onZoomChange={zoomChange} onZoomNavigate={zoomNavigate} onSetCategoryTileSize={onSetCategoryTileSize} onAddReference={onAddReference} onAddMediaFile={onAddMediaFile} onAttach={onAttach} onRemove={onRemove} onRename={onRename} onRenameCategory={onRenameCategory} onMove={onMove} onReorder={onReorder} onGenerate={onGenerate} onEditRef={onEditRef} onVideoStillSaved={onVideoStillSaved} onSetPurpose={onSetPurpose} onDescribe={onDescribe} />
        ))}
      </div>
      <ReferenceMenu
        menu={tileMenu}
        prodId={prodId}
        refs={menuRefs}
        categories={categories}
        onClose={closeTileMenu}
        onSave={(ids) => onSaveToDisk?.(ids)}
        onRename={renameFromMenu}
        onMove={onMove}
        onMoveToNewCategory={onMoveToNewCategory}
        onDelete={deleteFromMenu}
      />
      {(selectedIds.size > 0 || hiddenFromSelection.size > 0) && (
        <div className="prod-ref-selection" role="status">
          <span>
            {selectedIds.size > 0 && (
              <>
                <strong className="prod-ref-selection-count">{selectedIds.size} selected</strong>
                {" — right-click for actions, drag to reorder or move, Esc to clear."}
              </>
            )}
            {hiddenFromSelection.size > 0 && (
              <span className="prod-ref-selection-hidden">{selectedIds.size > 0 ? " " : ""}{hiddenFromSelection.size === 1 ? "1 reference left the selection because it is" : `${hiddenFromSelection.size} references left the selection because they are`} no longer shown.</span>
            )}
          </span>
          <button className="prod-btn ghost" onClick={clearSelection}>{selectedIds.size > 0 ? "Clear" : "Dismiss"}</button>
        </div>
      )}
      <div className="prod-ref-new form">
        <input className="prod-ref-new-name" placeholder="Reference name" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="prod-openart-select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Uncategorized</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <button className="prod-btn" disabled={!name.trim()} onClick={add}><PlusIcon size={14} /> Add reference</button>
      </div>
    </div>
  );
}


/** The enlargeable reference shown before (`dir` -1) or after (+1) `id` on
 *  the Design page, or null at either end (no wraparound: the storyboard's
 *  shot stepping stops at its ends too). The order is the page's own — the
 *  tiles as they are rendered inside `list` — so it follows every category
 *  top to bottom and each grid left to right, and leaves out what the page
 *  is not showing (a collapsed category) or cannot enlarge (audio, a card
 *  with no picture). */
/** The references the Design page is showing, in the page's own order: every
 *  category top to bottom, each grid left to right. What a filter hides or a
 *  collapsed category folds away is not on the page, so it is not here: the
 *  selection and everything that acts on it are read from this list, and can
 *  never reach a reference the person can't see. */
export function shownRefIds(list: ParentNode | null): string[] {
  return Array.from(list?.querySelectorAll<HTMLElement>("figure[data-ref-id]") ?? []).map((el) => el.dataset.refId ?? "").filter(Boolean);
}

export function adjacentZoomableRef(list: ParentNode | null, id: string, dir: -1 | 1): string | null {
  const ids = Array.from(list?.querySelectorAll<HTMLElement>("[data-ref-zoom]") ?? []).map((el) => el.dataset.refZoom ?? "");
  const at = ids.indexOf(id);
  if (at < 0) return null;
  return ids[at + dir] || null;
}

/** One collapsible category panel in the reference grid. Drop targets accept
 *  existing references (move) or pasted/dropped image files (create).
 *
 *  Perf 1.5: memoized with a data-only comparator — the parent passes fresh
 *  inline callbacks every render, so function identity is ignored and only
 *  prodId + category fields + per-item data decide re-render. */
const CategoryPanel = memo(function CategoryPanel({ prodId, category, items, usage, describingRefId, selectedIds, onSelect, onShownChange, zoomId, onZoomChange, onZoomNavigate, onSetCategoryTileSize, onAddReference, onAddMediaFile, onAttach, onRemove, onRename, onRenameCategory, onMove, onReorder, onGenerate, onEditRef, onVideoStillSaved, onSetPurpose, onDescribe }: {
  prodId: string;
  category: ReferenceCategory;
  items: CustomRef[];
  usage?: Map<string, ReferenceUsage>;
  /** Reference whose vision card draft is in flight; see the section prop. */
  describingRefId?: string | null;
  selectedIds: Set<string>;
  /** Identity-stable, as the two below: the comparator ignores functions. */
  onSelect: (id: string, mode: "single" | "toggle" | "range") => void;
  /** This panel folded or unfolded: its tiles left or joined the page. */
  onShownChange?: () => void;
  /** The enlarged reference when it is one of this panel's, else null. */
  zoomId: string | null;
  /** Both must be identity-stable: the comparator below ignores functions. */
  onZoomChange: (id: string | null) => void;
  onZoomNavigate: (id: string, dir: -1 | 1) => void;
  /** Persist this category's header-slider tile size (`tileSize`, px). */
  onSetCategoryTileSize?: (id: string, size: number) => void;
  onAddReference: (name: string, categoryId?: string, artwork?: string) => void;
  onAddMediaFile?: (file: File, categoryId?: string) => void;
  onAttach: (id: string) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void | Promise<unknown>;
  onRenameCategory: (id: string, name: string) => void;
  onMove: (ids: string[], categoryId?: string) => void;
  onReorder: (draggedIds: string[], targetId: string, after: boolean) => void;
  /** Open the reference-image generation modal targeting this category. */
  onGenerate: (categoryId?: string) => void;
  onEditRef?: (ref: CustomRef) => void;
  /** A video lightbox's saved still comes back here (the workspace applies it). */
  onVideoStillSaved?: (next: Production) => void;
  onSetPurpose?: (id: string, purpose: CustomRef["purpose"]) => void;
  onDescribe?: (ref: CustomRef) => void;
}) {
  const [collapsed, setCollapsed] = usePersistedCollapsed(`cascade.prod.${prodId}.refcat.${category.id || "uncategorized"}`);
  const open = !collapsed;
  const tileSize = refTileSize(category);
  // Ctrl+wheel over the panel steps this category's own "Reference size"
  // slider (same range, same persist path); the ref mirror lets a fast
  // wheel burst accumulate before the saved tileSize prop comes back.
  const tileSizeRef = useRef(tileSize);
  tileSizeRef.current = tileSize;
  const panelZoomRef = useCtrlWheelZoom<HTMLElement>(onSetCategoryTileSize ? (factor) => {
    const next = zoomedSliderValue(tileSizeRef.current, factor, REF_TILE_MIN, REF_TILE_MAX);
    if (next === tileSizeRef.current) return;
    tileSizeRef.current = next;
    onSetCategoryTileSize(category.id, next);
  } : null);
  // A folded panel's tiles are not on the page: the section drops them from the selection.
  useEffect(() => { onShownChange?.(); }, [collapsed, onShownChange]);
  return (
    <section ref={panelZoomRef} className="prod-category" onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add("dragover"); }} onDragLeave={(e) => e.currentTarget.classList.remove("dragover")} onDrop={(e) => {
      e.preventDefault(); e.currentTarget.classList.remove("dragover");
      const ids = refDragIds(e.dataTransfer);
      if (ids.length) { onMove(ids, category.id || undefined); return; }
      for (const file of Array.from(e.dataTransfer.files)) {
        if (file.type.startsWith("video/") || file.type.startsWith("audio/")) { onAddMediaFile?.(file, category.id || undefined); continue; }
        if (!file.type.startsWith("image/")) continue;
        // Oversize images get the convert-to-JPEG offer (null = cancelled).
        void importableImageDataUrl(file).then((dataUrl) => {
          if (dataUrl) onAddReference(file.name.replace(/\.[^.]+$/, ""), category.id || undefined, dataUrl);
        }).catch((e) => { console.error(`[reference-import] Dropped image "${file.name}" couldn't be read or shrunk: ${String(e).replace(/^Error:\s*/, "")}`); });
      }
    }}>
      <div className="prod-category-head">
        <button className="prod-category-toggle" onClick={() => setCollapsed(!collapsed)} aria-expanded={open} title={open ? "Collapse category" : "Expand category"}>
          <span className={"prod-caret" + (open ? " open" : "")}>▸</span>
        </button>
        <input className="prod-category-name" value={category.name} disabled={!category.id} onChange={(e) => onRenameCategory(category.id, e.target.value)} />
        <div className="prod-category-tools">
          <span className="hint prod-category-count">({items.length})</span>
          {onSetCategoryTileSize && (
            <label className="prod-category-size">
              <span>Size</span>
              <input type="range" min={REF_TILE_MIN} max={REF_TILE_MAX} step={4} value={tileSize} aria-label="Reference size" title="Reference size" onChange={(e) => onSetCategoryTileSize(category.id, Number(e.target.value))} />
            </label>
          )}
          <button className="prod-ref-gen-btn" title={`Generate a new reference image into "${category.name}"`} onClick={() => onGenerate(category.id || undefined)}>✨</button>
        </div>
      </div>
      {open && (
        <div className="prod-ref-grid" style={{ "--ref-tile-min": `${tileSize}px` } as CSSProperties}>
          {items.map((r) => (
            <RefFigure key={r.id} prodId={prodId} refItem={r} describing={describingRefId === r.id} inUseTitle={inUseTitleFor(usage, r.id)} categoryName={category.name} categoryKind={category.kind} selected={selectedIds.has(r.id)} selectedIds={selectedIds} onSelect={onSelect} zoomed={zoomId === r.id} onZoomChange={onZoomChange} onZoomNavigate={onZoomNavigate} onAttach={onAttach} onRemove={onRemove} onRename={onRename} onReorder={onReorder} onEditRef={onEditRef} onVideoStillSaved={onVideoStillSaved} onSetPurpose={onSetPurpose} onDescribe={onDescribe} />
          ))}
          {!items.length && <span className="hint">Drop references here.</span>}
        </div>
      )}
    </section>
  );
}, areCategoryPanelsEqual);

/** Data-only equality for a category panel: function identities are ignored
 *  (the parent recreates them per render); only visible data matters. */
function areCategoryPanelsEqual(
  prev: { prodId: string; category: ReferenceCategory; items: CustomRef[]; usage?: Map<string, ReferenceUsage>; describingRefId?: string | null; selectedIds: Set<string>; zoomId: string | null },
  next: { prodId: string; category: ReferenceCategory; items: CustomRef[]; usage?: Map<string, ReferenceUsage>; describingRefId?: string | null; selectedIds: Set<string>; zoomId: string | null },
): boolean {
  if (prev.prodId !== next.prodId) return false;
  // Only the panels the enlarged view enters or leaves repaint.
  if (prev.zoomId !== next.zoomId) return false;
  if (prev.category.id !== next.category.id || prev.category.name !== next.category.name) return false;
  // The size slider + grid track repaint live while the slider moves.
  if (refTileSize(prev.category) !== refTileSize(next.category)) return false;
  // Selection is a fresh Set on every change, so identity covers any tile
  // entering/leaving the selection (the panel must repaint its highlights).
  if (prev.selectedIds !== next.selectedIds) return false;
  // The Drafting button state repaints when the in-flight draft changes.
  if ((prev.describingRefId ?? null) !== (next.describingRefId ?? null)) return false;
  if (!areRefItemListsEqual(prev.items, next.items)) return false;
  // The in-use badge repaints when any tile's usage verdict changes.
  for (const item of next.items) {
    if (inUseTitleFor(prev.usage, item.id) !== inUseTitleFor(next.usage, item.id)) return false;
  }
  return true;
}

function areRefItemListsEqual(a: CustomRef[], b: CustomRef[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!areRefItemsEqual(a[i], b[i])) return false;
  }
  return true;
}

function areRefItemsEqual(a: CustomRef, b: CustomRef): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    (a.imagePath ?? null) === (b.imagePath ?? null) &&
    (a.artwork ?? null) === (b.artwork ?? null) &&
    (a.media ?? null) === (b.media ?? null) &&
    (a.mediaPath ?? null) === (b.mediaPath ?? null) &&
    (a.categoryId ?? "") === (b.categoryId ?? "") &&
    (a.purpose ?? "") === (b.purpose ?? "") &&
    (a.visualSummary ?? "") === (b.visualSummary ?? "")
  );
}

/** The in-use marker shared by every reference surface (Design tiles,
 *  character sheets, moodboard, node-editor shelf): a small node icon shown
 *  while the reference is tag-cited or wired into a node, so it isn't
 *  deleted by accident. Renders nothing without a title. */
export function RefInUseBadge({ title, drag }: {
  title?: string;
  /** Design tiles: the chip lies over the picture, so a press on it picks the tile up as the picture does. */
  drag?: { draggable: boolean; onDragStart: (e: DragEvent<HTMLElement>) => void } | null;
}) {
  if (!title) return null;
  return <span className="prod-ref-inuse" title={title} {...drag}><NodesIcon size={11} /></span>;
}

/** Tooltip for a tile's in-use badge, or undefined when the ref is unused. */
export function inUseTitleFor(usage: Map<string, ReferenceUsage> | undefined, id: string): string | undefined {
  const u = usage?.get(id);
  return u ? `In use — ${formatReferenceUsage(u)}` : undefined;
}

/** The panel's filters. View state: they hide tiles, nothing else. */
export type RefMediaFilter = "all" | "image" | "video";
export type RefUsageFilter = "all" | "used" | "unused";
const REF_MEDIA_FILTERS: ReadonlyArray<{ id: RefMediaFilter; label: string; title: string }> = [
  { id: "all", label: "All", title: "Every reference: pictures, videos, audio" },
  { id: "image", label: "Images", title: "Picture references (and cards still waiting for a picture)" },
  { id: "video", label: "Videos", title: "Video references" },
];
const REF_USAGE_FILTERS: ReadonlyArray<{ id: RefUsageFilter; label: string; title: string }> = [
  { id: "all", label: "All", title: "Used and unused references" },
  { id: "used", label: "Used", title: "References carrying the in-use icon" },
  { id: "unused", label: "Unused", title: "References with no in-use icon" },
];

/** Does a reference pass both filters? "Used" is read from the very verdict
 *  that draws a tile's in-use icon (`inUseTitleFor`), so a reference showing
 *  the icon can never appear under Unused, nor one without it under Used. */
export function referenceMatchesFilters(r: CustomRef, usage: Map<string, ReferenceUsage> | undefined, media: RefMediaFilter, use: RefUsageFilter): boolean {
  if (media === "image" && r.media) return false;
  if (media === "video" && r.media !== "video") return false;
  if (use !== "all" && (inUseTitleFor(usage, r.id) !== undefined) !== (use === "used")) return false;
  return true;
}

/** Which half of a tile a drag is over: the left half inserts before it, the
 *  right half after. Grid is a horizontal wrap flow, so X is the axis. */
function dropSideFor(e: DragEvent<HTMLElement>): "before" | "after" {
  const rect = e.currentTarget.getBoundingClientRect();
  return e.clientX < rect.left + rect.width / 2 ? "before" : "after";
}

/** Perf 1.5 + 2.4: one reference tile. Memoized on data (never on callback
 *  identity) so a rename keystroke re-renders O(1) tile, not O(all). Zoom is
 *  fully local state so it never bubbles to the parent. `contentVisibility`
 *  bounds off-screen layout cost without a virtualization dependency, and
 *  video refs lazy-mount (poster glyph until hover/expand) so N videos don't
 *  open N media elements + metadata loads. */
export const RefFigure = memo(function RefFigure({ prodId, refItem, describing = false, categoryName, categoryKind, selected = false, selectedIds, onSelect, zoomed = false, onZoomChange, onZoomNavigate, onAttach, onRemove, onRename, onReorder, onEditRef, onVideoStillSaved, onSetPurpose, onDescribe, variant = "row", thumbEdge, inUseTitle }: {
  prodId: string;
  refItem: CustomRef;
  /** The vision card draft is in flight for this tile: the card button shows
   *  a disabled "Drafting…" state so the click never looks dead. */
  describing?: boolean;
  categoryName?: string;
  categoryKind?: string;
  onSetPurpose?: (id: string, purpose: CustomRef["purpose"]) => void;
  onDescribe?: (ref: CustomRef) => void;
  /** This tile is part of the section's multi-selection. */
  selected?: boolean;
  /** The whole multi-selection — dragging a selected tile drags all of them. */
  selectedIds?: Set<string>;
  /** Report a click's selection intent. Row variant only. */
  onSelect?: (id: string, mode: "single" | "toggle" | "range") => void;
  /** With `onZoomChange`, the enlarged view is the parent's (the Design
   *  page, which steps it between tiles with Left/Right): `zoomed` says
   *  whether this tile is the one enlarged. Without it the tile opens and
   *  closes its own, as the moodboard's does. */
  zoomed?: boolean;
  onZoomChange?: (id: string | null) => void;
  /** Left/Right in the enlarged view: hand it to the neighbouring tile. */
  onZoomNavigate?: (id: string, dir: -1 | 1) => void;
  onAttach: (id: string) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void | Promise<unknown>;
  onReorder: (draggedIds: string[], targetId: string, after: boolean) => void;
  onEditRef?: (ref: CustomRef) => void;
  /** A video lightbox's saved still comes back here (the workspace applies it). */
  onVideoStillSaved?: (next: Production) => void;
  /** "row" (default) is the sidebar tile — byte-identical to before. "node"
   *  fills its parent (the moodboard canvas) and drops the HTML5 reorder
   *  drag. The artwork is served at full resolution — the board is a working
   *  surface, like the node graph canvas. Every `ref-*` class is reused either
   *  way. */
  variant?: "row" | "node";
  /** Node variant only: LOD thumbnail long-edge for the canvas bitmap
   *  (0/undefined = full resolution). The moodboard derives it from the
   *  settled zoom so a zoomed-out board decodes screen-sized bitmaps;
   *  zoom/lightbox/context-menu keep the full-res URL regardless. */
  thumbEdge?: number;
  /** When set, the in-use node badge shows with this tooltip (the reference
   *  is tag-cited or wired into a node — see `referenceUsage`). */
  inUseTitle?: string;
}) {
  const isNode = variant === "node";
  const r = refItem;
  const imgUrl = r.imagePath ? cascadeMedia(prodId, r.imagePath) : r.artwork;
  // A video is the stored media flag OR a video-container path: refs adopted
  // before the flag existed (or hand-placed files) can carry the clip under
  // `imagePath`/`mediaPath` with no `media`, and must still play as video
  // rather than render as a broken <img>. Audio keeps its own treatment.
  const videoPath = r.mediaPath ?? (r.imagePath && VIDEO_REF_PATH_RX.test(r.imagePath) ? r.imagePath : undefined);
  const isVideo = r.media !== "audio" && !!videoPath && (r.media === "video" || VIDEO_REF_PATH_RX.test(videoPath));
  const hasImage = !!imgUrl && !isVideo;
  // Perf: the sidebar/grid tile is 140px wide, so the row variant paints the
  // compressed `?thumb=1` JPEG instead of decoding the full-resolution file
  // (a large library otherwise holds one full-size bitmap per visible tile).
  // The node variant is a working canvas: full resolution by default, or
  // the canvas-supplied LOD tier (`thumbEdge`) when zoomed out. Zoom and
  // the context menu also use the full-res `imgUrl` below.
  const displayUrl = isNode ? (thumbEdge ? refThumbUrl(imgUrl ?? "", thumbEdge) : imgUrl) : refThumbUrl(imgUrl ?? "");
  const videoUrl = isVideo ? cascadeMedia(prodId, videoPath!) : undefined;
  const isAudio = r.media === "audio" && !!r.mediaPath;
  const audioUrl = isAudio ? cascadeMedia(prodId, r.mediaPath!) : undefined;
  const [zoom, setZoom] = useState<{ name: string; url: string; video: boolean; rel?: string } | null>(null);
  // Which edge a dragged tile currently hovers — drives the insert marker.
  const [dropSide, setDropSide] = useState<"before" | "after" | null>(null);
  // Perf 2.4: video element mounts only on first hover/expand; before that a
  // static glyph stands in (no metadata fetch storm for large libraries).
  const [videoActive, setVideoActive] = useState(false);
  const activateVideo = useCallback(() => setVideoActive(true), []);
  // A clip that fails to load/decode (missing file, codec Chromium can't
  // play) drops to the poster fallback instead of a permanent black box.
  const [videoFailed, setVideoFailed] = useState(false);
  const retryVideo = useCallback(() => { setVideoFailed(false); setVideoActive(true); }, []);


  // The canvas (node variant) draws a middle-frame poster instead of playing.
  // The poster is generated on demand main-side (ffmpeg), so a slow or
  // transient failure must not stick: the film glyph sits behind the image as
  // a placeholder and the image retries a couple of times before giving up.
  const [posterAttempt, setPosterAttempt] = useState(0);
  const [posterGaveUp, setPosterGaveUp] = useState(false);
  useEffect(() => {
    setPosterAttempt(0);
    setPosterGaveUp(false);
    setVideoFailed(false);
  }, [videoUrl]);
  const menu = useImageContextMenu({
    src: imgUrl ?? undefined,
    productionId: r.imagePath ? prodId : undefined,
    relPath: r.imagePath ?? undefined,
    dataUrl: r.imagePath ? undefined : (r.artwork ?? undefined),
  });
  const zoomUrl = isVideo ? videoUrl : imgUrl;
  const handleZoom = useCallback(() => {
    if (!zoomUrl) return;
    if (onZoomChange) onZoomChange(r.id);
    else setZoom({ name: r.name, url: zoomUrl, video: isVideo, rel: isVideo ? videoPath : undefined });
  }, [r.id, r.name, videoPath, zoomUrl, isVideo, onZoomChange]);
  const handleCloseZoom = useCallback(() => { if (onZoomChange) onZoomChange(null); else setZoom(null); }, [onZoomChange]);
  const handleZoomNavigate = useCallback((dir: -1 | 1) => onZoomNavigate?.(r.id, dir), [onZoomNavigate, r.id]);
  // The enlarged view: the parent's when it holds it (see `zoomed`), else this tile's own.
  const zoomView = onZoomChange
    ? (zoomed && zoomUrl ? { name: r.name, url: zoomUrl, video: isVideo, rel: isVideo ? videoPath : undefined } : null)
    : zoom;

  const handleAttach = useCallback(() => void onAttach(r.id), [onAttach, r.id]);
  const handleRemove = useCallback(() => onRemove(r.id), [onRemove, r.id]);
  // Rename commits once (on blur/Enter), not per keystroke: main rewrites the
  // reference's `@[name]` tags across every prompt store in one atomic op, so
  // the node graph follows the new name rather than breaking on a half-typed
  // intermediate. The draft keeps typing snappy and local to this tile.
  const [nameDraft, setNameDraft] = useState(r.name);
  useEffect(() => { setNameDraft(r.name); }, [r.name]);
  const nameNow = useRef(r.name);
  nameNow.current = r.name;
  const commitRename = useCallback(() => {
    const next = nameDraft.trim();
    if (!next || next === r.name) { setNameDraft(r.name); return; }
    // Main settles the name: it may number it, or leave the reference called
    // what it was (a character's name stays with the character's reference).
    // Once it has answered and the page has drawn, a field still showing what
    // was typed shows the name the reference has.
    void Promise.resolve(onRename(r.id, next)).catch(() => undefined).then(() => {
      setTimeout(() => setNameDraft((draft) => (draft.trim() === next ? nameNow.current : draft)), 0);
    });
  }, [nameDraft, onRename, r.id, r.name]);
  const handleEditRef = useCallback(() => onEditRef?.(r), [onEditRef, r]);
  // Dragging a selected tile carries the whole selection; dragging an
  // unselected one carries just itself and selects it first, so the drop
  // always sees the intended group.
  const handleDragStart = useCallback((e: DragEvent<HTMLElement>) => {
    const multi = selected && selectedIds && selectedIds.size > 1;
    if (!selected) onSelect?.(r.id, "single");
    e.dataTransfer.setData(REF_DRAG_MIME, r.id);
    if (multi) e.dataTransfer.setData(REFS_DRAG_MIME, JSON.stringify(Array.from(selectedIds!)));
    e.dataTransfer.effectAllowed = "copyMove";
    // Picked up by something lying over the picture (a hover button, the
    // in-use chip): the picture is still what travels with the pointer.
    const media = e.currentTarget.closest("figure")?.firstElementChild;
    if (media && media !== e.currentTarget && typeof e.dataTransfer.setDragImage === "function") {
      const box = media.getBoundingClientRect();
      e.dataTransfer.setDragImage(media, e.clientX - box.left, e.clientY - box.top);
    }
  }, [r.id, selected, selectedIds, onSelect]);
  // What a press can pick the tile up by: the picture in every state it has
  // (image, video, its placeholder and poster, audio, the empty card) and
  // everything drawn over it. The hover buttons cover most of a small tile,
  // so a press on one that turns into a move must drag the tile too; without
  // a move it is the button's click, as before. The name field and the
  // purpose row stay out: text has to be selectable there. The board (node
  // variant) moves its tiles itself.
  const dragProps = isNode ? null : { draggable: true, onDragStart: handleDragStart };
  // Tile-level drop: dropping another reference tile on an edge inserts it
  // (or the whole selection) before/after this one. stopPropagation keeps the
  // category panel from also treating the drop as a plain move-to-category.
  const handleTileDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (!hasRefDrag(e.dataTransfer.types)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setDropSide(dropSideFor(e));
  }, []);
  const handleTileDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    // Ignore bubbling leaves as the pointer moves onto a child element.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDropSide(null);
  }, []);
  const handleTileDrop = useCallback((e: DragEvent<HTMLElement>) => {
    const ids = refDragIds(e.dataTransfer);
    if (!ids.length) return;
    e.preventDefault();
    e.stopPropagation();
    setDropSide(null);
    if (!ids.includes(r.id)) onReorder(ids, r.id, dropSideFor(e) === "after");
  }, [onReorder, r.id]);
  // Click selects; interactive controls (name field, action buttons) keep their
  // own behavior. Modifiers choose toggle vs. shift-range.
  const handleSelectClick = useCallback((e: ReactMouseEvent) => {
    if (!onSelect) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, button, textarea, select, a")) return;
    onSelect(r.id, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single");
  }, [onSelect, r.id]);
  // Poster fallback for a failed row preview: the middle-frame still over the
  // film glyph (same treatment as the canvas node); a click retries the video.
  const videoPosterWithRetry = (
    <div className="prod-ref-video-thumb" title="Video preview unavailable — click to retry, or use the magnifier to play" onClick={retryVideo} {...dragProps}>
      <span className="prod-ref-video-placeholder"><FilmStripIcon size={14} /></span>
      {!posterGaveUp && videoUrl && (
        <img
          key={posterAttempt}
          src={refThumbUrl(videoUrl) + (posterAttempt ? `&r=${posterAttempt}` : "")}
          alt={r.name}
          draggable={false}
          onError={() => {
            if (posterAttempt < 2) window.setTimeout(() => setPosterAttempt((a) => a + 1), 1500);
            else setPosterGaveUp(true);
          }}
        />
      )}
      <FilmStripIcon size={14} className="prod-ref-video-badge" />
    </div>
  );
  return (
    <figure
      className={"prod-ref" + (isNode ? " prod-ref-node" : "") + (selected && !isNode ? " selected" : "") + (dropSide ? ` drop-${dropSide}` : "")}
      style={isNode ? undefined : { contentVisibility: "auto", containIntrinsicSize: "220px 240px" }}
      aria-selected={isNode ? undefined : selected}
      data-ref-id={isNode ? undefined : r.id}
      data-ref-zoom={!isNode && (hasImage || isVideo) ? r.id : undefined}
      onClick={isNode ? undefined : handleSelectClick}
      onDragOver={isNode ? undefined : handleTileDragOver}
      onDragLeave={isNode ? undefined : handleTileDragLeave}
      onDrop={isNode ? undefined : handleTileDrop}
    >
      {hasImage
        ? <img src={displayUrl} alt={r.name} decoding="async" draggable={false} {...dragProps} onContextMenu={isNode ? menu.onContextMenu : undefined} />
        : isVideo
          ? (isNode
            ? <div className="prod-ref-video-thumb" title="Video reference — use the magnifier to play">
                <span className="prod-ref-video-placeholder"><FilmStripIcon size={14} /></span>
                {!posterGaveUp && videoUrl && (
                  <img
                    key={posterAttempt}
                    src={refThumbUrl(videoUrl, thumbEdge) + (posterAttempt ? `&r=${posterAttempt}` : "")}
                    alt={r.name}
                    draggable={false}
                    onError={() => {
                      if (posterAttempt < 2) window.setTimeout(() => setPosterAttempt((a) => a + 1), 1500);
                      else setPosterGaveUp(true);
                    }}
                  />
                )}
                <FilmStripIcon size={14} className="prod-ref-video-badge" />
              </div>
            : (videoFailed
              ? videoPosterWithRetry
              : videoActive
              ? <video className="prod-ref-video" src={videoUrl} poster={videoUrl ? refThumbUrl(videoUrl) : undefined} muted loop playsInline preload="metadata" autoPlay onLoadedMetadata={(e) => { try { if (e.currentTarget.currentTime < 0.05) e.currentTarget.currentTime = 0.05; } catch {} }} onMouseEnter={(e) => { try { void e.currentTarget.play().catch(() => {}); } catch {} }} onMouseLeave={(e) => { try { e.currentTarget.pause(); } catch {} }} onError={() => setVideoFailed(true)} {...dragProps} />
              : <div className="prod-ref-blank" title="Hover to load video preview" onMouseEnter={activateVideo} onClick={activateVideo} {...dragProps}><FilmStripIcon size={12} /></div>))
          : isAudio && audioUrl
            ? <div className="prod-ref-audio" {...dragProps}><AudioRefTile url={audioUrl} name={r.name} colorId={r.waveformColor} /></div>
            : <div className="prod-ref-blank" {...dragProps}>＋</div>}
      <RefInUseBadge title={inUseTitle} drag={dragProps} />
      <div className="prod-ref-actions" {...dragProps}>
        {(hasImage || isVideo) && <button className="prod-ref-zoom" title={isVideo ? "Play this reference full size" : "Enlarge this reference"} onClick={handleZoom}><MagnifyIcon size={12} /></button>}
        {!imgUrl && !isVideo && !isAudio && <button className="prod-ref-addimg" title="Import a reference image" onClick={handleAttach}><ImportIcon size={12} /></button>}
        {/* A card with a picture (a broken one too) can take a new one: same import, same card. */}
        {hasImage && !isAudio && <button className="prod-ref-replace" title="Replace this reference image (the card keeps its name, card text and links)" onClick={handleAttach}><ImportIcon size={12} /></button>}
        {hasImage && onEditRef && <button className="prod-ref-edit-ai" title="Edit this reference image with AI" onClick={handleEditRef}><EditIcon size={12} /></button>}
        {hasImage && <OpenInSuiteButton productionId={prodId} seed={{ mode: "edit", sourceRefId: r.id }} className="prod-ref-suite" label="◨" title="Open this reference in the Image Suite" />}
        <button className="prod-ref-del" title={isNode ? "Remove from board (the reference still exists)" : "Delete this reference"} onClick={handleRemove}>{isNode ? <XIcon size={12} /> : <TrashIcon size={12} />}</button>
      </div>
      <figcaption><input className="prod-ref-name prod-ref-edit-name" value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} onBlur={commitRename} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></figcaption>
      {!isNode && !isAudio && onSetPurpose && (
        <div className="prod-ref-purpose-row" title={r.visualSummary ? `Shows: ${r.visualSummary}` : "What Magic may use this reference for"}>
          <select
            className="prod-ref-purpose"
            value={r.purpose ?? inferReferencePurpose(r.name, categoryName ?? "", categoryKind, r.styleOnly)}
            onChange={(e) => onSetPurpose(r.id, e.target.value as CustomRef["purpose"])}
            title={r.purpose ? "Reference purpose (Magic casting)" : "Reference purpose — inferred, change to confirm"}
          >
            <option value="subject">Subject</option>
            <option value="environment">Environment</option>
            <option value="style">Style only</option>
            <option value="layout">Layout / blockout</option>
            <option value="inspiration">Inspiration</option>
          </select>
          {!r.purpose && <span className="prod-ref-purpose-inferred">auto</span>}
          {onDescribe && <button className="prod-ref-describe" disabled={describing} aria-busy={describing || undefined} title={describing ? "Drafting the card from the image…" : r.visualSummary ? `Shows: ${r.visualSummary} — click to edit` : "Add a one-line 'what this shows' card (helps Magic cast it correctly)"} onClick={() => onDescribe(r)}>{describing ? "Drafting…" : r.visualSummary ? "✎ card" : "+ card"}</button>}
        </div>
      )}
      {zoomView && (
        <MediaLightbox
          name={zoomView.name}
          src={zoomView.url}
          kind={zoomView.video ? "video" : "image"}
          rel={zoomView.rel}
          productionId={prodId}
          loop={zoomView.video}
          hint={onZoomNavigate ? "use ← → to move between references" : undefined}
          onClose={handleCloseZoom}
          onNavigate={onZoomNavigate ? handleZoomNavigate : undefined}
          onVideoStillSaved={onVideoStillSaved}
        />
      )}
    </figure>
  );
}, (prev, next) =>
  prev.prodId === next.prodId &&
  areRefItemsEqual(prev.refItem, next.refItem) &&
  !!prev.zoomed === !!next.zoomed &&
  prev.onZoomChange === next.onZoomChange &&
  prev.onZoomNavigate === next.onZoomNavigate &&
  prev.variant === next.variant &&
  prev.thumbEdge === next.thumbEdge &&
  prev.inUseTitle === next.inUseTitle &&
  prev.selected === next.selected &&
  !!prev.describing === !!next.describing &&
  prev.selectedIds === next.selectedIds &&
  prev.onSelect === next.onSelect &&
  prev.categoryName === next.categoryName &&
  (prev.onSetPurpose ? 1 : 0) === (next.onSetPurpose ? 1 : 0) &&
  (prev.onDescribe ? 1 : 0) === (next.onDescribe ? 1 : 0) &&
  (prev.onEditRef ? 1 : 0) === (next.onEditRef ? 1 : 0) &&
  (prev.onVideoStillSaved ? 1 : 0) === (next.onVideoStillSaved ? 1 : 0));

export interface PromptReference {
  id: string;
  name: string;
  /** Script/model names this reference also answers to (tag resolution). */
  aliases?: string[];
  artwork: string;
  media?: "video" | "audio";
  mediaPath?: string;
  /** Waveform palette id for an audio reference (CustomRef.waveformColor). */
  waveformColor?: string;
  /** Its category on the Design page, for the @ menu's category filter. Absent: Uncategorized. */
  category?: PromptRefCategory;
}

/** A Design-page category as the @ menu lists it: `rank` is its place on that page (Uncategorized, id "", first). */
export interface PromptRefCategory {
  id: string;
  name: string;
  rank: number;
}

/** Three-box prompt editor (Style / Content / Brand) with human-readable
 *  reference tags and an @ autocomplete menu on the content box. */

/** Every artwork-bearing reference in the production (characters, products,
 *  custom references), for @ autocomplete and tag previews in prompt editors
 *  that aren't tied to one shot (the reference-image generation modal). */

export function allPromptRefs(prod: Production): PromptReference[] {
  const img = (r: { artwork?: string; imagePath?: string }) => r.imagePath ? cascadeMedia(prod.meta.id, r.imagePath) : r.artwork ?? "";
  // Deduplicate by name (first occurrence wins — characters before products
  // before references): a character and its mirrored "Characters" reference
  // share a name, and the tag must resolve to one entry.
  const out: PromptReference[] = [];
  const seen = new Set<string>();
  const push = (r: PromptReference) => {
    const key = r.name.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  const category = promptRefCategories(prod);
  for (const r of prod.characters) if (r.name && (r.artwork || r.imagePath)) push({ id: r.id, name: r.name, aliases: r.aliases, artwork: img(r), category: category.ofSheet(r.name, "Characters") });
  for (const pr of prod.products) if (pr.name && (pr.artwork || pr.imagePath)) push({ id: pr.id, name: pr.name, aliases: pr.aliases, artwork: img(pr), category: category.ofSheet(pr.name, "Products") });
  for (const r of prod.references ?? []) if (r.name && (r.artwork || r.imagePath || r.media)) push({ id: r.id, name: r.name, aliases: r.aliases, artwork: img(r), media: r.media, mediaPath: r.mediaPath, waveformColor: r.waveformColor, category: category.of(r.categoryId) });
  return out;
}

/** The Design page's categories, for `allPromptRefs`: a reference's by its id (Uncategorized when it has none or an
 *  unknown one), and a character's or product's by name. A character sheet is mirrored into a reference of the same
 *  name, so it takes that reference's category; one with no mirror goes under a category of its kind's name (the
 *  production's own when it has one, else a group of its own listed last). */
function promptRefCategories(prod: Production): { of(id: string | undefined): PromptRefCategory; ofSheet(name: string, kind: "Characters" | "Products"): PromptRefCategory } {
  const cats = prod.referenceCategories ?? [];
  const uncategorized: PromptRefCategory = { id: "", name: "Uncategorized", rank: 0 };
  const byId = new Map(cats.map((c, i): [string, PromptRefCategory] => [c.id, { id: c.id, name: c.name, rank: i + 1 }]));
  const of = (id: string | undefined): PromptRefCategory => (id && byId.get(id)) || uncategorized;
  const mirrors = new Map((prod.references ?? []).map((r) => [r.name.trim().toLowerCase(), r]));
  const groups = new Map<string, PromptRefCategory>();
  const ofSheet = (name: string, kind: "Characters" | "Products"): PromptRefCategory => {
    const mirror = mirrors.get(name.trim().toLowerCase());
    if (mirror) return of(mirror.categoryId);
    const own = cats.find((c) => c.name.trim().toLowerCase() === kind.toLowerCase());
    if (own) return of(own.id);
    let group = groups.get(kind);
    if (!group) groups.set(kind, (group = { id: `@${kind.toLowerCase()}`, name: kind, rank: cats.length + (kind === "Characters" ? 1 : 2) }));
    return group;
  };
  return { of, ofSheet };
}

/** Id → citable name for EVERY character/product/custom reference, including
 *  the mirrored entries `allPromptRefs` dedupes away. Resolving a reference
 *  tile dragged onto a prompt needs this: the tile carries the CustomRef id of
 *  a mirrored character, which the name-deduped autocomplete list may not
 *  contain. */
export function referenceNamesById(prod: Production): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of prod.characters) if (r.id && r.name) map.set(r.id, r.name);
  for (const r of prod.products) if (r.id && r.name) map.set(r.id, r.name);
  for (const r of prod.references ?? []) if (r.id && r.name) map.set(r.id, r.name);
  return map;
}

export function promptRefsForShot(prod: Production, _shotId: string): PromptReference[] {
  return allPromptRefs(prod);
}

/** Select value for a shot's style dropdown: "" = None (no style text),
 *  otherwise the shot's style or the master fallback. Selection mirrors the
 *  composer's style wire — a style means plugged, None means unplugged. The
 *  graph-less heuristic still reports None for a manual prompt with no Style
 *  section. */
export function shotStyleSelectValue(shot: ProductionShot, prod: Production): string {
  if (shot.styleNone) return "";
  if (!shot.graph && !shot.style && shot.promptManual && shot.prompt && !/^Style:/m.test(shot.prompt)) return "";
  return shot.style ?? prod.styles?.[0]?.id ?? "";
}

/** Small glyph for media references that have no image thumbnail. */

export function RefMediaGlyph({ media }: { media?: "video" | "audio" }) {
  return <span className="prod-ref-chip-ico">{media === "audio" ? "♪" : <FilmStripIcon size={12} />}</span>;
}

/** Step 2 character builder: generate a character-sheet reference image via
 *  OpenArt. The user describes the character; the generation prompt always adds
 *  the sheet framing — full body shot plus a face-closeup inset, front (or
 *  front + back) view, neutral pose/expression/lighting on a plain gray
 *  background (characterSheetPrompt in pipeline.ts). The finished sheet is
 *  attached to the character (created on first build) and shown below. */
export function CharacterBuilderSection({ prodId, characters, usage, models, references, refNameById, productionQuality, onGenerate }: {
  prodId: string;
  characters: CharacterSheet[];
  /** Per-reference usage (see `referenceUsage`): drives the in-use badge. */
  usage?: Map<string, ReferenceUsage>;
  models: OpenArtModelChoice[];
  /** Artwork-bearing references for the description box's @ autocomplete +
   *  tag previews (characters, products, custom references). */
  references: PromptReference[];
  /** Raw id → name lookup (incl. mirrored refs) for resolving a dragged
   *  reference tile, whose id `references` may not carry after name-dedup. */
  refNameById: Map<string, string>;
  /** Production quality tier — sheets bill it (the provider reads it off the
   *  production), so the quote must price it too. */
  productionQuality?: string;
  onGenerate: (opts: CharacterSheetGenOptions) => Promise<void>;
}) {
  const imageModels = models.filter(isImageModel);
  const [characterId, setCharacterId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const descRef = useRef<PromptContentHandle | null>(null);
  const [view, setView] = useState<CharacterSheetView>("front");
  // Start where the user last left this dropdown (remembered globally across
  // characters and productions).
  const [model, setModel] = useState(() => getMediaDefault("character")?.model ?? imageModels[0]?.id ?? "");
  const [resolution, setResolution] = useState(() => getMediaDefault("character")?.resolution ?? "1k");
  const gen = useGenStatus(genKeys.character(characterId || "new"));
  const busy = gen.running;
  const [refining, setRefining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ name: string; url: string } | null>(null);
  const sheets = characters.filter((c) => c.imagePath || c.artwork);
  // Schema-driven model options (variant, quality, seed, … — same surface
  // pool as the other image pickers). No resolution control here (dedicated
  // Resolution above); quality renders inline and submits (nearest pick wins).
  const effCharModel = imageModels.some((m) => m.id === model) ? model : (imageModels[0]?.id ?? "");
  const [charParams, setCharParams] = useState<GenParams>({});
  const [charSchema, setCharSchema] = useState<CliModelSchema | null>(null);
  useEffect(() => {
    let live = true;
    setCharSchema(null);
    if (!effCharModel) return () => { live = false; };
    window.cascade.modelOptions(effCharModel)
      .then((s) => {
        if (!live) return;
        setCharSchema(s);
        setCharParams((prev) => seedModelOptionValues(s, effCharModel, "image:generate", pruneModelOptionValues(s, prev)) as GenParams);
      })
      .catch(() => { if (live) setCharSchema(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effCharModel]);

  const canSubmit = name.trim().length > 0 && description.trim().length > 0;
  const submit = () => {
    if (!canSubmit) return;
    setError(null);
    const opts: CharacterSheetGenOptions = {
      model, resolution, name: name.trim(), description: description.trim(), view,
      ...(Object.keys(charParams).length ? { params: { ...charParams } } : {}),
    };
    // Queue (serial) so repeated clicks build sheets one after another.
    genQueue.enqueue(genKeys.character(characterId || "new"), async () => {
      try {
        await onGenerate(opts);
      } catch (e) {
        setError(String(e).replace(/^Error:\s*/, ""));
      }
    });
  };
  // Live per-config quote (Higgsfield CLI only) for the Build button.
  const charCostReq = isQuotableCostModel(effCharModel) ? {
    model: effCharModel, kind: "image" as const, resolution, aspectRatio: "16:9",
    ...(productionQuality ? { quality: productionQuality } : {}),
    ...(Object.keys(charParams).length ? { params: { ...charParams } } : {}),
  } : null;
  const refine = async () => {
    // The LLM refines prose only — @[name] tags are stripped before the call
    // and re-attached after, so refining never drops the cited references.
    const tags = refTagNames(description);
    const plain = stripRefTags(description).trim();
    if (!plain || refining) return;
    setRefining(true); setError(null);
    try {
      const refined = await window.cascade.refineCharacterDescription(prodId, plain);
      setDescription(tags.reduce((text, tag) => addRefTag(text, tag), refined));
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    }
    setRefining(false);
  };
  /** Dropping a reference tile from the References panel cites it in the
   *  description as an @[name] tag (same tag the @ autocomplete inserts). The
   *  tile id is resolved through the raw lookup so a mirrored character's tile
   *  (a CustomRef id absent from the name-deduped `references`) still works. */
  const dropReference = (e: DragEvent<HTMLDivElement>) => {
    const id = e.dataTransfer.getData("application/x-cascade-reference");
    if (!id) return;
    const name = refNameById.get(id);
    if (!name) return;
    e.preventDefault();
    e.currentTarget.classList.remove("dragover");
    setDescription((prev) => addRefTag(prev, name));
    requestAnimationFrame(() => descRef.current?.focus());
  };
  /** Recall a character's last-used description + generation settings from the
   *  dropdown; "＋ New character…" resets the form to the remembered defaults. */
  const selectCharacter = (id: string) => {
    setCharacterId(id);
    const c = characters.find((x) => x.id === id);
    if (!c) {
      setName("");
      setDescription("");
      setView("front");
      setModel(rememberedModel("character", imageModels.map((m) => m.id), imageModels[0]?.id ?? ""));
      setResolution(getMediaDefault("character")?.resolution ?? "1k");
      setCharParams({});
      return;
    }
    setName(c.name);
    setDescription(c.builder?.description ?? "");
    setView(c.builder?.view ?? "front");
    setModel(c.builder?.model && imageModels.some((m) => m.id === c.builder!.model)
      ? c.builder!.model
      : rememberedModel("character", imageModels.map((m) => m.id), imageModels[0]?.id ?? ""));
    setResolution(c.builder?.resolution ?? getMediaDefault("character")?.resolution ?? "1k");
    setCharParams({ ...(c.builder?.params ?? {}) } as GenParams);
  };

  return (
    <div className="prod-refs">
      <div className="prod-char-form">
        <label className="prod-label">Character name
          <input className="prod-refgen-name" placeholder="e.g. Captain Mara" value={name} onChange={(e) => { setName(e.target.value); if (characterId && characters.find((c) => c.id === characterId)?.name !== e.target.value) setCharacterId(""); }} />
        </label>
        <div
          className="prod-char-desc-row"
          title="Cite references with @ — or drag one in from the References panel below. Sheets always generate 16:9."
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("application/x-cascade-reference")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            e.currentTarget.classList.add("dragover");
          }}
          onDragLeave={(e) => e.currentTarget.classList.remove("dragover")}
          onDrop={dropReference}
        >
          <ReferencePromptEditor
            className="prod-refgen-prompt prod-char-desc"
            rows={4}
            value={description}
            includeBrand={false}
            contentLabel="Description"
            contentRef={descRef}
            references={references}
            tagSurface={REF_TAG_SURFACES.characterDescription}
            placeholder="Describe the character — appearance, outfit, distinguishing features… type @ to add a reference"
            onChange={setDescription}
          />
          <button className="prod-btn prod-char-refine" title="Refine this description via the model" disabled={!stripRefTags(description).trim() || refining} onClick={() => void refine()}>
            {refining ? "Refining…" : "✨ Refine"}
          </button>
        </div>
        <div className="prod-char-view">
          <span className="prod-label">Sheet views</span>
          <div className="prod-char-view-options">
            <button className={"prod-char-view-opt" + (view === "front" ? " active" : "")} onClick={() => setView("front")}>Front + inset</button>
            <button className={"prod-char-view-opt" + (view === "front-back" ? " active" : "")} onClick={() => setView("front-back")}>Front + back + inset</button>
          </div>
        </div>
        <div className="prod-video-row">
          <label className="prod-label">Model
            <select
              className="prod-openart-select"
              value={imageModels.some((m) => m.id === model) ? model : (imageModels[0]?.id ?? "")}
              onChange={(e) => { setModel(e.target.value); rememberMediaDefault("character", { model: e.target.value }); }}
              title="Image model"
              disabled={imageModels.length === 0}
            >
              {imageModels.map((m) => (
                <option key={m.id} value={m.id} title={m.description}>{m.displayName}</option>
              ))}
            </select>
          </label>
          <label className="prod-label">Resolution
            <ImageResolutionSelect schema={charSchema} value={resolution} onChange={(r) => { if (!r) return; setResolution(r); rememberMediaDefault("character", { resolution: r }); }} />
          </label>
        </div>
        <ModelOptionsForm
          schema={charSchema}
          value={charParams as ModelOptionValues}
          onChange={(next) => setCharParams(next as GenParams)}
          exclude={["resolution"]}
          compact
          persistKey="cascade.modelOptions.advanced.character"
        />
        {error && <p className="error-text">{error}</p>}
        <button className="prod-btn" disabled={!canSubmit} title={busy ? "Generating… click to queue another" : undefined} onClick={submit}>
          <GenButtonLabel status={{ running: busy, pending: gen.pending }} idle="＋ Build character sheet" req={charCostReq} />
        </button>
      </div>
      <div className="prod-char-sheets">
        <label className="prod-label">Character references</label>
        <div className="prod-ref-grid">
          <button className="prod-char-new" title="Start a new character prompt" onClick={() => selectCharacter("")}>＋</button>
          {sheets.map((c) => (
            <figure
              key={c.id}
              className={"prod-ref prod-char-sel" + (c.id === characterId ? " selected" : "")}
              onClick={() => selectCharacter(c.id)}
              title={`Load ${c.name}'s description and generation settings`}
            >
              <img src={c.imagePath ? cascadeMedia(prodId, c.imagePath) : c.artwork} alt={c.name} />
              <RefInUseBadge title={inUseTitleFor(usage, c.id)} />
              <div className="prod-ref-actions">
                <button className="prod-ref-zoom" title="Enlarge this character sheet" onClick={(e) => { e.stopPropagation(); setZoom({ name: c.name, url: c.imagePath ? cascadeMedia(prodId, c.imagePath) : c.artwork! }); }}><MagnifyIcon size={12} /></button>
              </div>
              <figcaption>{c.name}</figcaption>
            </figure>
          ))}
        </div>
      </div>
      {zoom && (
        <MediaLightbox name={zoom.name} src={zoom.url} kind="image" onClose={() => setZoom(null)} />
      )}
    </div>
  );
}

/** Step 2: generate a new reference image (or AI-edit an existing one) via
 *  OpenArt. Offers a selectable model, resolution and aspect ratio (1:1 / 4:3
 *  / 16:9) plus a prompt; editing reuses a reference's current image as the
 *  visual source. The modal stays open while generating and reports errors
 *  inline; `onSubmit` resolves on success (the caller closes via onClose). */
export function RefGenModal({ prodId, models, editModels, categories, references, promptRefs, defaultCategoryId, initialRefId, productionQuality, onClose, onSubmit }: {
  prodId: string;
  /** Image-generation models (the `image:generate` surface). */
  models: OpenArtModelChoice[];
  /** Image-edit models (the `image:edit` surface) — the Edit tab's pool, so it
   *  matches the classic edit popup / edit node. Falls back to `models`. */
  editModels?: OpenArtModelChoice[];
  categories: ReferenceCategory[];
  references: CustomRef[];
  /** Artwork-bearing references for the prompt box's @ autocomplete + tags. */
  promptRefs: PromptReference[];
  /** Category the generate mode starts in. */
  defaultCategoryId?: string;
  /** Reference to edit — preselects edit mode with this ref as the source. */
  initialRefId?: string;
  /** Production quality tier — reference gens bill it (the provider reads it
   *  off the production), so the quote must price it too. */
  productionQuality?: string;
  onClose: () => void;
  onSubmit: (opts: ReferenceImageGenOptions) => Promise<void>;
}) {
  const generateModels = models.filter(isImageModel);
  const editImageModels = (editModels ?? models).filter(isImageModel);
  const editable = references.filter((r) => r.imagePath || r.artwork);
  const startInEdit = !!initialRefId && editable.some((r) => r.id === initialRefId);
  const [mode, setMode] = useState<"generate" | "edit">(startInEdit ? "edit" : "generate");
  // Each tab has its own model pool and its own remembered choice: Generate
  // rides the "reference" context, Edit rides the "edit" context (the same one
  // the classic edit popup uses).
  const activeModels = mode === "edit" ? editImageModels : generateModels;
  const activeCtx = mode === "edit" ? "edit" : "reference";
  const seedFor = (m: "generate" | "edit"): { model: string; resolution: string; aspectRatio: ImageGenAspectRatio } => {
    const ctx = m === "edit" ? "edit" : "reference";
    const remembered = getMediaDefault(ctx);
    const ids = (m === "edit" ? editImageModels : generateModels).map((x) => x.id);
    return {
      model: rememberedModel(ctx, ids, ids[0] ?? ""),
      resolution: remembered?.resolution ?? "1k",
      aspectRatio: (resolveAspectRatio(remembered?.aspectRatio) as ImageGenAspectRatio) || (DEFAULT_ASPECT_RATIO as ImageGenAspectRatio),
    };
  };
  const initial = seedFor(startInEdit ? "edit" : "generate");
  const [model, setModel] = useState(() => initial.model);
  const [resolution, setResolution] = useState(() => initial.resolution);
  const [aspectRatio, setAspectRatio] = useState<ImageGenAspectRatio>(() => initial.aspectRatio);
  /** Flip tabs, re-seeding the dropdowns from that tab's remembered choice. */
  const switchMode = (next: "generate" | "edit") => {
    if (next === mode) return;
    setMode(next);
    setError(null);
    const seed = seedFor(next);
    setModel(seed.model);
    setResolution(seed.resolution);
    setAspectRatio(seed.aspectRatio);
  };
  const [params, setParams] = useState<GenParams>({});
  const [schema, setSchema] = useState<CliModelSchema | null>(null);
  // Advanced/variant options for the picked model (schema-driven). Degrades
  // to nothing when the provider exposes no schema.
  useEffect(() => {
    let live = true;
    setSchema(null);
    if (!model) return () => { live = false; };
    const api = (window as unknown as { cascade?: { modelOptions?: (m: string) => Promise<CliModelSchema | null> } }).cascade;
    if (!api || typeof api.modelOptions !== "function") return () => { live = false; };
    api.modelOptions(model)
      .then((s) => {
        if (!live) return;
        setSchema(s);
        setParams((prev) =>
          seedModelOptionValues(s, model, mode === "edit" ? "image:edit" : "image:generate", pruneModelOptionValues(s, prev)) as GenParams
        );
      })
      .catch(() => { if (live) setSchema(null); });
    return () => { live = false; };
  }, [model]);
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState(defaultCategoryId ?? "");
  const [sourceRefId, setSourceRefId] = useState(
    initialRefId && editable.some((r) => r.id === initialRefId) ? initialRefId : editable[0]?.id ?? ""
  );
  const gen = useGenStatus(genKeys.reference(prodId));
  const busy = gen.running;
  const [error, setError] = useState<string | null>(null);
  const sourceRef = editable.find((r) => r.id === sourceRefId);
  const sourceUrl = sourceRef?.imagePath ? cascadeMedia(prodId, sourceRef.imagePath) : sourceRef?.artwork;

  const canSubmit = prompt.trim().length > 0 && (mode === "edit" ? !!sourceRefId : true);
  // Live per-config quote (Higgsfield CLI only) for the Generate/Edit button.
  const effRefModel = activeModels.some((m) => m.id === model) ? model : (activeModels[0]?.id ?? "");
  const refCostReq = isQuotableCostModel(effRefModel) ? {
    model: effRefModel, kind: "image" as const, resolution, aspectRatio,
    ...(productionQuality ? { quality: productionQuality } : {}),
    ...(Object.keys(params).length ? { params: { ...params } } : {}),
  } : null;
  const submit = () => {
    if (!canSubmit) return;
    setError(null);
    const opts: ReferenceImageGenOptions = {
      model,
      resolution,
      aspectRatio,
      prompt: prompt.trim(),
      ...(Object.keys(params).length ? { params } : {}),
      ...(mode === "edit"
        ? { sourceRefId }
        : { name: name.trim() || "Generated reference", categoryId: categoryId || undefined }),
    };
    // Queue (serial per reference modal) so repeated submits wait their turn.
    genQueue.enqueue(genKeys.reference(prodId), async () => {
      try {
        await onSubmit(opts);
        onClose();
      } catch (e) {
        setError(String(e).replace(/^Error:\s*/, ""));
      }
    });
  };

  return (
    <div className="prod-edit-overlay" onClick={onClose}>
      <div className="prod-edit-panel prod-refgen-panel" onClick={(e) => e.stopPropagation()}>
        <div className="prod-edit-head">
          <span className="prod-edit-title">Reference image — generate or edit with AI</span>
          <OpenInSuiteButton
            productionId={prodId}
            seed={{
              mode,
              prompt,
              model,
              resolution,
              aspectRatio,
              ...(mode === "edit" ? { sourceRefId } : {}),
              ...(Object.keys(params).length ? { params } : {}),
            }}
            onOpened={onClose}
          />
          <button className="prod-btn" onClick={onClose}>Cancel</button>
        </div>
        <div className="prod-refgen-tabs">
          <button className={"prod-refgen-tab" + (mode === "generate" ? " active" : "")} onClick={() => switchMode("generate")}>Generate</button>
          <button className={"prod-refgen-tab" + (mode === "edit" ? " active" : "")} disabled={!editable.length} title={editable.length ? "Edit an existing reference image" : "No references with images to edit yet"} onClick={() => switchMode("edit")}>Edit image</button>
        </div>

        <ImageGenForm
          models={activeModels}
          model={model}
          onModelChange={setModel}
          modelTitle={mode === "edit" ? "Image-edit model (same pool as the edit popup and edit node)" : "Image model"}
          resolution={resolution}
          onResolutionChange={setResolution}
          aspectRatio={aspectRatio}
          onAspectRatioChange={setAspectRatio}
          schema={schema}
          params={params}
          onParamsChange={setParams}
          persistKey="cascade.modelOptions.advanced.reference"
          prompt={prompt}
          onPromptChange={setPrompt}
          promptRefs={promptRefs}
          tagSurface={REF_TAG_SURFACES.referenceImage}
          promptLabel={mode === "edit" ? "Edit prompt" : "Generation prompt"}
          promptPlaceholder={mode === "edit" ? 'Describe the edit, e.g. "make it darker, add warm candlelight" — type @ to reuse another reference' : 'Describe the reference image, e.g. "a red velvet gondola interior, cinematic light" — type @ to reuse another reference'}
          onPromptKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canSubmit) void submit();
            if (e.key === "Escape") onClose();
          }}
          onRemember={(patch) => rememberMediaDefault(activeCtx, patch)}
        >
          {mode === "generate" ? (
            <>
              <label className="prod-label">Name
                <input className="prod-refgen-name" placeholder="e.g. Gondola Interior" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="prod-label">Category
                <select className="prod-openart-select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Uncategorized</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            </>
          ) : (
            <>
              <label className="prod-label">Reference to edit
                <select className="prod-openart-select" value={sourceRefId} onChange={(e) => setSourceRefId(e.target.value)}>
                  {editable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </label>
              {sourceUrl && (
                <div className="prod-refgen-source">
                  <img src={sourceUrl} alt={sourceRef?.name ?? "source"} />
                  <span>The current image is sent as the visual reference.</span>
                </div>
              )}
            </>
          )}
        </ImageGenForm>
        <p className="hint">
          {mode === "edit"
            ? "The reference's current image is uploaded as the source and replaced when the edit finishes. @ tags add other references as inputs; drag a tag to move it. Ctrl+Enter to submit."
            : "The generated image is added as a new reference in the chosen category. @ tags reuse other references as inputs; drag a tag to move it. Ctrl+Enter to submit."}
        </p>
        {error && <p className="error-text">{error}</p>}
        <button className="prod-btn prod-edit-go" disabled={!canSubmit} title={busy ? "Generating… click to queue another" : mode === "edit" ? "Edit reference (Ctrl+Enter)" : "Generate reference (Ctrl+Enter)"} onClick={submit}>
          <GenButtonLabel status={{ running: busy, pending: gen.pending }} idle={mode === "edit" ? "Edit reference" : "Generate reference"} req={refCostReq} />
        </button>
      </div>
    </div>
  );
}



