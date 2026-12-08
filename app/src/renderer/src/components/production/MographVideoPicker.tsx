import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MographMeta } from "../../../../shared/mograph/types.js";

/**
 * Choose one of the production's Mograph videos, for a result that goes into it ("Add to Mograph video…" from Image
 * Suite or 3D Suite): it lands in the video's assets, ready to place. Newest first; arrows move, Enter picks, Escape
 * cancels. The pick runs while the picker stays open: an error shows in it, and the caller closes it when done.
 */
const clean = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

export function MographVideoPicker({
  productionId,
  what,
  onPick,
  onCancel,
}: {
  productionId: string;
  /** What goes in, for the title ("this image", "treasure-chest"). */
  what: string;
  onPick: (video: MographMeta) => Promise<void>;
  onCancel: () => void;
}) {
  const [videos, setVideos] = useState<MographMeta[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    let live = true;
    window.cascade
      .listMographs(productionId)
      .then((list) => {
        if (!live) return;
        setVideos([...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
        // The newest video is ready for Enter.
        requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
      })
      .catch((e: unknown) => live && setError(clean(e)));
    return () => {
      live = false;
    };
  }, [productionId]);

  const pick = (v: MographMeta) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(v.id);
    setError(null);
    onPick(v).catch((e: unknown) => {
      busyRef.current = false;
      setBusy(null);
      setError(clean(e));
    });
  };
  const cancel = () => {
    if (!busyRef.current) onCancel();
  };
  const move = (by: number) => {
    const all = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (!all.length) return;
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[Math.min(all.length - 1, Math.max(0, at + by))].focus();
  };

  return createPortal(
    <div
      className="modal-backdrop confirm-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancel();
      }}
    >
      <div
        className="modal shot-pick"
        role="dialog"
        aria-modal="true"
        aria-label="Add to Mograph video"
        aria-busy={!!busy}
        data-testid="mograph-video-picker"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            cancel();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            move(e.key === "ArrowDown" ? 1 : -1);
          }
        }}
      >
        <h3>Add {what} to a Mograph video</h3>
        <p className="shot-pick-note">It goes into the video's assets, ready to place on the stage or to name to the assistant.</p>
        {videos === null && !error ? (
          <p className="shot-pick-empty">Loading the videos…</p>
        ) : videos?.length === 0 ? (
          <p className="shot-pick-empty">This production has no Mograph video yet: make one in Mograph Suite first.</p>
        ) : (
          <ul className="shot-pick-list" ref={listRef}>
            {(videos ?? []).map((v) => (
              <li key={v.id}>
                <button type="button" className="shot-pick-tile" data-video={v.id} disabled={!!busy} onClick={() => pick(v)}>
                  <span className="shot-pick-words">
                    <strong>{v.title}</strong>
                    <span className="shot-pick-visual">
                      {busy === v.id ? "Adding it…" : `Changed ${new Date(v.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="name-prompt-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" disabled={!!busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
