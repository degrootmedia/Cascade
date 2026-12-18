/**
 * Design references: the "Purge unused references" preview and the project
 * Trash. Both are plain dialogs over data main hands them — what is unused
 * and what is in the Trash are decided and read in main
 * (`main/reference-trash.ts`), never here.
 *
 *  - Purge shows what would move (count, total size, every name) and why any
 *    reference that looks unused in the panel is being kept; nothing moves
 *    until Confirm.
 *  - The Trash lists what was deleted, restores one item at a time, and holds
 *    the only permanent delete — Empty Trash — behind a second step that
 *    states the count, the size, and that it cannot be undone.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReferencePurgePreview, ReferencePurgeResult, ReferenceTrashItem, ReferenceTrashListing } from "../../../../shared/ipc.js";
import { TrashIcon } from "../icons.js";
import { cascadeMedia } from "./animatic.js";
import { refThumbUrl } from "./thumb-url.js";

/** "0 bytes", "812 bytes", "3.4 KB", "12.4 MB", "1.2 GB". */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1024) return `${Math.round(n)} byte${Math.round(n) === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const KIND_LABEL: Record<ReferenceTrashItem["kind"], string> = { image: "Image", video: "Video", audio: "Audio", none: "No picture" };
const REASON_LABEL: Record<ReferenceTrashItem["reason"], string> = { delete: "deleted", purge: "purged", picture: "picture replaced" };

/** What the Trash holds, in words: "3 references", "1 replaced picture",
 *  "2 references and 1 replaced picture". A replaced picture is not a deleted
 *  reference — its reference is still in the panel — so it is counted apart. */
export function trashCountWords(items: readonly Pick<ReferenceTrashItem, "reason">[]): string {
  const pictures = items.filter((i) => i.reason === "picture").length;
  const refs = items.length - pictures;
  if (!pictures) return plural(refs, "reference");
  return refs ? `${plural(refs, "reference")} and ${plural(pictures, "replaced picture")}` : plural(pictures, "replaced picture");
}

/** The frame of the references' dialogs (purge, Trash, and the selection's rename, delete and save). */
export function Backdrop({ label, className, onClose, children }: { label: string; className: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return createPortal(
    <div className="modal-backdrop confirm-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={ref}
        className={`modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        // Escape closes this dialog only, never the page under it.
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** The purge preview. `preview` null = still being worked out. Once `result`
 *  is set the purge has run and the dialog reports what was left alone. */
export function PurgePreviewDialog({ preview, busy, error, result, onConfirm, onClose }: {
  preview: ReferencePurgePreview | null;
  busy: boolean;
  error?: string | null;
  result?: Pick<ReferencePurgeResult, "purged" | "skipped"> | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const close = (): void => { if (!busy) onClose(); };
  const count = preview?.items.length ?? 0;
  const empty = preview?.emptyCards?.length ?? 0;
  return (
    <Backdrop label="Purge unused references" className="prod-ref-purge" onClose={close}>
      <h3>Purge unused references</h3>
      {result ? (
        <>
          <p role="status">
            {result.purged.length ? `Moved ${plural(result.purged.length, "reference")} to the Trash.` : "Nothing was moved."}
            {result.skipped.length ? ` ${plural(result.skipped.length, "reference")} ${result.skipped.length === 1 ? "was" : "were"} left alone:` : ""}
          </p>
          {result.skipped.length > 0 && (
            <ul className="prod-ref-purge-list">
              {result.skipped.map((s) => (
                <li key={s.id}><span className="prod-ref-purge-name">{s.name}</span><span className="prod-ref-purge-why">{s.reason}</span></li>
              ))}
            </ul>
          )}
          <div className="modal-actions"><button type="button" className="primary" onClick={onClose}>Done</button></div>
        </>
      ) : !preview ? (
        <>
          {error ? <p className="name-prompt-error" role="alert">{error}</p> : <p role="status">Checking every place a reference can be used…</p>}
          <div className="modal-actions"><button type="button" onClick={onClose}>Close</button></div>
        </>
      ) : (
        <>
          {count === 0 ? (
            <p className="prod-ref-purge-summary">Nothing to purge: every reference{empty > 0 ? " with a picture or media file" : ""} is used somewhere in this project.</p>
          ) : (
            <>
              <p className="prod-ref-purge-summary">
                <strong>{plural(count, "reference")}</strong> {count === 1 ? "is" : "are"} not used anywhere in this project, <strong>{formatBytes(preview.totalBytes)}</strong> in total.
              </p>
              <p className="hint">Purging removes {count === 1 ? "it" : "them"} from the panel and moves {count === 1 ? "its file" : "their files"} to the project Trash. Nothing is deleted: restore from the Trash at any time.</p>
              <ul className="prod-ref-purge-list" aria-label="References that will be purged">
                {preview.items.map((i) => (
                  <li key={i.id}>
                    <span className="prod-ref-purge-name">{i.name}</span>
                    <span className="prod-ref-purge-meta">{KIND_LABEL[i.kind]} · {i.category} · {formatBytes(i.sizeBytes)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {empty > 0 && (
            <p className="hint prod-ref-purge-empty" title={preview.emptyCards.map((c) => c.name).join(", ")}>
              {plural(empty, "unused card")} with no picture {empty === 1 ? "is" : "are"} left alone: purging {empty === 1 ? "it" : "them"} would free nothing. Delete {empty === 1 ? "it" : "them"} from the panel if you don't want {empty === 1 ? "it" : "them"}.
            </p>
          )}
          {preview.keptWithoutIcon.length > 0 && (
            <details className="prod-ref-purge-kept">
              <summary>{plural(preview.keptWithoutIcon.length, "reference")} without the in-use icon {preview.keptWithoutIcon.length === 1 ? "is" : "are"} kept</summary>
              <p className="hint">The purge also counts what might be a use: old prompt text, notes, the Image and 3D Suites, jobs in the queue. {preview.keptWithoutIcon.length === 1 ? "This one is" : "These are"} kept for that:</p>
              <ul className="prod-ref-purge-list" aria-label="References kept by the wider check">
                {preview.keptWithoutIcon.map((k) => (
                  <li key={k.id}><span className="prod-ref-purge-name">{k.name}</span><span className="prod-ref-purge-why">{k.reasons.join(" · ")}</span></li>
                ))}
              </ul>
            </details>
          )}
          {error && <p className="name-prompt-error" role="alert">{error}</p>}
          <div className="modal-actions">
            <button type="button" disabled={busy} onClick={close}>{count === 0 ? "Close" : "Cancel"}</button>
            {count > 0 && (
              <button type="button" className="primary" disabled={busy} onClick={onConfirm}>
                {busy ? "Moving…" : `Move ${plural(count, "reference")} to Trash`}
              </button>
            )}
          </div>
        </>
      )}
    </Backdrop>
  );
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The Trash. `busyId` is the item being restored, or "empty" while emptying. */
export function ReferenceTrashDialog({ prodId, listing, busyId, error, onRestore, onEmpty, onClose }: {
  prodId: string;
  listing: ReferenceTrashListing | null;
  busyId?: string | null;
  error?: string | null;
  onRestore: (itemId: string) => void;
  /** Permanently delete exactly these items (the ones the confirmation counted). */
  onEmpty: (itemIds: string[]) => void;
  onClose: () => void;
}) {
  // The items the user is being asked to delete for good; null = not asking.
  const [confirming, setConfirming] = useState<ReferenceTrashItem[] | null>(null);
  const items = listing?.items ?? [];
  const busy = !!busyId;
  const close = (): void => { if (!busy) onClose(); };
  // Asking is over once the Trash changed under the question (emptied, or an item restored).
  useEffect(() => { setConfirming(null); }, [listing]);
  if (confirming) {
    const bytes = confirming.reduce((sum, i) => sum + i.sizeBytes, 0);
    return (
      <Backdrop label="Empty the Trash" className="prod-ref-trash" onClose={() => { if (!busy) setConfirming(null); }}>
        <h3>Empty the Trash?</h3>
        <p className="prod-ref-trash-warning" role="alert">
          This permanently deletes <strong>{trashCountWords(confirming)}</strong> (<strong>{formatBytes(bytes)}</strong>) from this project. It cannot be undone.
        </p>
        {error && <p className="name-prompt-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={() => setConfirming(null)}>Cancel</button>
          <button type="button" className="danger" disabled={busy} onClick={() => onEmpty(confirming.map((i) => i.id))}>
            {busyId === "empty" ? "Deleting…" : `Delete ${trashCountWords(confirming)} permanently`}
          </button>
        </div>
      </Backdrop>
    );
  }
  return (
    <Backdrop label="Trash" className="prod-ref-trash" onClose={close}>
      <h3>Trash</h3>
      {!listing ? (
        <p role="status">Reading the Trash…</p>
      ) : items.length === 0 ? (
        <p className="prod-ref-trash-summary">The Trash is empty. Deleted and purged references land here, with their files, and so does a picture you replace on a card.</p>
      ) : (
        <>
          <p className="prod-ref-trash-summary">
            <strong>{trashCountWords(items)}</strong>, <strong>{formatBytes(listing.totalBytes)}</strong>. Kept in this project's <code>{listing.dir}</code> folder until you empty the Trash.
          </p>
          <ul className="prod-ref-trash-list" aria-label="Trashed references">
            {items.map((i) => (
              <li key={i.id}>
                <span className="prod-ref-trash-thumb" aria-hidden="true">
                  {i.picturePath ? <img src={refThumbUrl(cascadeMedia(prodId, i.picturePath), 96)} alt="" draggable={false} /> : <span>{KIND_LABEL[i.kind]}</span>}
                </span>
                <span className="prod-ref-trash-info">
                  <span className="prod-ref-purge-name">{i.name}</span>
                  <span className="prod-ref-purge-meta">{KIND_LABEL[i.kind]} · {formatBytes(i.sizeBytes)} · {REASON_LABEL[i.reason] ?? "deleted"}{when(i.deletedAt) ? ` ${when(i.deletedAt)}` : ""}</span>
                </span>
                <button
                  type="button"
                  className="prod-btn"
                  disabled={busy}
                  onClick={() => onRestore(i.id)}
                  title={i.reason === "picture"
                    ? "Bring this picture back: onto its card if the card has no picture, otherwise as a reference of its own"
                    : "Put this reference back in the panel, and its file back in the references folder"}
                >
                  {busyId === i.id ? "Restoring…" : "Restore"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="name-prompt-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="danger" disabled={busy || items.length === 0} onClick={() => setConfirming(items)} title="Permanently delete everything in the Trash (you confirm first)">
          <TrashIcon size={13} /> Empty Trash…
        </button>
        <button type="button" disabled={busy} onClick={close}>Close</button>
      </div>
    </Backdrop>
  );
}
