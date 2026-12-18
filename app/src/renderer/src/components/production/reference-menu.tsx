/**
 * The right-click menu of the Design page's reference tiles.
 *
 * It acts on the whole selection and says how many that is ("Save 6
 * references…"); right-clicking a tile outside the selection selects just
 * that one first, so the menu never acts on something other than what is
 * highlighted. One reference gets the file actions every picture in the app
 * has (Save as… / Copy image / the external editor / Open file folder), with
 * one difference: "Save image as…" offers the reference's own name, not the
 * name of the file it is stored in.
 *
 * Drawn in the page like the storyboard's menu (`GenerationMenu`), and
 * portaled to the body for the same reason.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CustomRef, ReferenceCategory } from "../../../../shared/ipc.js";
import { MEDIA_MENU_LABELS } from "../../../../shared/menu-labels.js";
import { useExternalEditorLabel } from "../../use-external-editor-label.js";
import { useClampedMenuStyle } from "../menu-position.js";
import { cascadeMedia } from "./animatic.js";
import { VIDEO_REF_PATH_RX } from "./references.js";

/** Where the menu opened and what it acts on: the selection, in the order the page shows it. */
export interface ReferenceMenuTarget {
  x: number;
  y: number;
  ids: string[];
}

/** What one reference is, for the wording and the file actions (the tile's own reading of it: see `RefFigure`). */
export function referenceMenuKind(r: CustomRef): "image" | "video" | "audio" | "empty" {
  if (r.media === "audio" && r.mediaPath) return "audio";
  const videoPath = r.mediaPath ?? (r.imagePath && VIDEO_REF_PATH_RX.test(r.imagePath) ? r.imagePath : undefined);
  if (videoPath && (r.media === "video" || VIDEO_REF_PATH_RX.test(videoPath))) return "video";
  return r.imagePath || r.artwork ? "image" : "empty";
}

/** The menu's wording for a selection of `count` references (one reference: `kind` picks the save label). */
export function referenceMenuLabels(count: number, kind: ReturnType<typeof referenceMenuKind> = "image"): { save: string; rename: string; move: string; remove: string } {
  if (count > 1) {
    return { save: `Save ${count} references…`, rename: `Rename ${count} references…`, move: `Move ${count} references to`, remove: `Delete ${count} references…` };
  }
  const save = kind === "video" ? MEDIA_MENU_LABELS.saveVideoAs : kind === "audio" ? "Save audio as…" : MEDIA_MENU_LABELS.saveImageAs;
  return { save, rename: "Rename…", move: "Move to", remove: "Delete reference" };
}

export function ReferenceMenu({ menu, prodId, refs, categories, onClose, onSave, onRename, onMove, onMoveToNewCategory, onDelete }: {
  menu: ReferenceMenuTarget | null;
  prodId: string;
  /** The references the menu acts on (`menu.ids`, still on the page), in page order. */
  refs: CustomRef[];
  categories: ReferenceCategory[];
  onClose: () => void;
  /** Save the files to disk under the references' names. */
  onSave: (ids: string[]) => void;
  onRename: (ids: string[]) => void;
  /** Move into a category (`undefined`: Uncategorized). */
  onMove: (ids: string[], categoryId?: string) => void;
  /** Ask for a new category's name, make it, and move the references into it. */
  onMoveToNewCategory?: (ids: string[]) => void;
  onDelete: (ids: string[]) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const editorLabel = useExternalEditorLabel();
  const menuStyle = useClampedMenuStyle(menu, ref);
  const [page, setPage] = useState<"main" | "move">("main");
  useEffect(() => { setPage("main"); }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    // Capture, and stopped here: Escape closes the menu and leaves the selection it was opened on.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu, onClose]);
  if (!menu || !refs.length) return null;
  const ids = refs.map((r) => r.id);
  const one = refs.length === 1 ? refs[0] : null;
  const kind = one ? referenceMenuKind(one) : "image";
  const labels = referenceMenuLabels(refs.length, kind);
  const hasFile = refs.some((r) => referenceMenuKind(r) !== "empty");
  const act = (fn: () => void) => () => { onClose(); fn(); };
  // One picture: the same targets the app's picture menu is given everywhere else.
  const picture = one && kind === "image"
    ? { src: one.imagePath ? cascadeMedia(prodId, one.imagePath) : one.artwork, productionId: one.imagePath ? prodId : undefined, relPath: one.imagePath ?? undefined, dataUrl: one.imagePath ? undefined : one.artwork }
    : null;
  const filePath = one ? (kind === "image" ? one.imagePath : one.mediaPath ?? one.imagePath) : undefined;
  const sameCategory = refs.every((r) => (r.categoryId ?? "") === (refs[0].categoryId ?? "")) ? refs[0].categoryId ?? "" : null;
  return createPortal(
    <div
      ref={ref}
      className="session-context-menu prod-ref-menu"
      role="menu"
      aria-label={one ? `Actions for ${one.name}` : `Actions for ${refs.length} references`}
      style={{ ...menuStyle, zIndex: 300 }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      {page === "main" ? (
        <>
          <button className="ctx-item" role="menuitem" disabled={!hasFile} title={hasFile ? (one ? `Save a copy named after the reference (“${one.name}”)` : "Save a copy of each one to a folder, named after the reference") : "Nothing to save: no picture, video or audio yet"} onClick={act(() => onSave(ids))}>
            {labels.save}
          </button>
          {picture?.src && (
            <>
              <button className="ctx-item" role="menuitem" onClick={act(() => void window.cascade.copyImage({ src: picture.src, productionId: picture.productionId, relPath: picture.relPath, dataUrl: picture.dataUrl, x: menu.x, y: menu.y }))}>
                {MEDIA_MENU_LABELS.copyImage}
              </button>
              <button className="ctx-item" role="menuitem" onClick={act(() => void window.cascade.editImageExternally({ src: picture.src, productionId: picture.productionId, relPath: picture.relPath, dataUrl: picture.dataUrl }))}>
                {editorLabel}
              </button>
            </>
          )}
          {one && filePath && (
            <button className="ctx-item" role="menuitem" onClick={act(() => void window.cascade.showInFolder({ productionId: prodId, relPath: filePath }))}>
              {MEDIA_MENU_LABELS.openFolder}
            </button>
          )}
          <div className="ctx-sep" />
          <button className="ctx-item" role="menuitem" onClick={act(() => onRename(ids))}>{labels.rename}</button>
          <button className="ctx-item prod-ref-menu-more" role="menuitem" aria-haspopup="menu" onClick={() => setPage("move")}>
            <span>{labels.move}</span><span aria-hidden="true">▸</span>
          </button>
          <div className="ctx-sep" />
          <button className="ctx-item danger" role="menuitem" onClick={act(() => onDelete(ids))}>{labels.remove}</button>
        </>
      ) : (
        <>
          <button className="ctx-item prod-ref-menu-back" role="menuitem" onClick={() => setPage("main")}>‹ {labels.move}</button>
          <div className="ctx-sep" />
          {[{ id: "", name: "Uncategorized" }, ...categories].map((c) => (
            <button key={c.id || "uncategorized"} className="ctx-item" role="menuitem" disabled={sameCategory === c.id} title={sameCategory === c.id ? "Already there" : undefined} onClick={act(() => onMove(ids, c.id || undefined))}>
              {c.name}
            </button>
          ))}
          {onMoveToNewCategory && (
            <>
              <div className="ctx-sep" />
              <button className="ctx-item" role="menuitem" onClick={act(() => onMoveToNewCategory(ids))}>New category…</button>
            </>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}
