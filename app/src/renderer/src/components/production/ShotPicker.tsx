import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Production } from "../../../../shared/ipc.js";
import { shotThumbUrl } from "./outdated.js";
import { resolveShotDisplay } from "../../../../shared/selected-output.js";

/**
 * Choose one of the production's shots, for a suite's result that goes on the storyboard (Mograph Suite's "Use in
 * storyboard", Image Suite's "Use as frame for shot"). Shots are listed as the storyboard shows them: number, picture and what we see, under their scene when
 * there is more than one. Typing filters; arrows move, Enter picks, Escape cancels. The pick runs while the picker
 * stays open: an error shows in it, and the caller closes it when the pick is done.
 */
export interface PickableShot {
  id: string;
  number: string;
  visual: string;
  scene: string;
  /** Its frame (or its clip's poster) as a small picture; null before it has one. */
  thumb: string | null;
  /** It plays a clip now (what it shows, whichever node feeds it). */
  hasClip: boolean;
}

/** The production's shots, in storyboard order. */
export function pickableShots(prod: Production): PickableShot[] {
  return (prod.scenes ?? []).flatMap((sc) =>
    sc.shots.map((s) => ({ id: s.id, number: s.number, visual: (s.visual ?? "").trim(), scene: (sc.title ?? "").trim(), thumb: shotThumbUrl(prod, s), hasClip: resolveShotDisplay(s).media === "clip" }))
  );
}

const clean = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

export function ShotPicker({
  title,
  note,
  shots,
  onPick,
  onCancel,
}: {
  title: string;
  /** One line under the title: what happens to the shot. */
  note?: string;
  shots: PickableShot[];
  onPick: (shot: PickableShot) => Promise<void>;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const busyRef = useRef(false);

  useEffect(() => searchRef.current?.focus(), []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? shots.filter((s) => `shot ${s.number} ${s.visual} ${s.scene}`.toLowerCase().includes(q)) : shots;
  }, [shots, query]);
  const scenes = new Set(shots.map((s) => s.scene)).size > 1;

  const pick = (s: PickableShot) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(s.id);
    setError(null);
    onPick(s).catch((e: unknown) => {
      busyRef.current = false;
      setBusy(null);
      setError(clean(e));
    });
  };
  const cancel = () => {
    if (!busyRef.current) onCancel();
  };
  const tiles = (): HTMLButtonElement[] => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button.shot-pick-tile") ?? []);
  const move = (by: number) => {
    const all = tiles();
    if (!all.length) return;
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[at < 0 ? (by > 0 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, at + by))].focus();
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
        aria-label={title}
        aria-busy={!!busy}
        data-testid="shot-picker"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            cancel();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            move(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter" && e.target === searchRef.current && shown.length) {
            e.preventDefault();
            pick(shown[0]);
          }
        }}
      >
        <h3>{title}</h3>
        {note && <p className="shot-pick-note">{note}</p>}
        <input
          ref={searchRef}
          className="name-prompt-input"
          type="search"
          value={query}
          placeholder="Find a shot by number or what we see"
          aria-label="Find a shot"
          onChange={(e) => setQuery(e.target.value)}
        />
        {shown.length === 0 ? (
          <p className="shot-pick-empty">{shots.length ? "No shot matches." : "This production has no shots yet."}</p>
        ) : (
          <ul className="shot-pick-list" ref={listRef}>
            {shown.map((s, i) => (
              <li key={s.id}>
                {scenes && (i === 0 || shown[i - 1].scene !== s.scene) && <h4 className="shot-pick-scene">{s.scene || "Untitled scene"}</h4>}
                <button type="button" className="shot-pick-tile" data-shot={s.id} disabled={!!busy} onClick={() => pick(s)}>
                  {s.thumb ? <img src={s.thumb} alt="" loading="lazy" draggable={false} /> : <span className="shot-pick-blank" aria-hidden="true" />}
                  <span className="shot-pick-words">
                    <strong>Shot {s.number}</strong>
                    {s.hasClip && <span className="shot-pick-tag">Has a clip</span>}
                    <span className="shot-pick-visual">{busy === s.id ? "Putting it on this shot…" : s.visual || "No description yet."}</span>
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
