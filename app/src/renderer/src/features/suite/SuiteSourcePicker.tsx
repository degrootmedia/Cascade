/**
 * Choose the image Image Suite edits or upscales: its own recent results, the storyboard's frames, the production's
 * references by category (suite-sources.ts). Typing filters by name (and a shot's description, a result's prompt);
 * arrows move between pictures, Enter picks, Escape cancels.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { refThumbUrl } from "../../components/production/thumb-url.js";
import type { SuiteSource, SuiteSourceGroup } from "./suite-sources.js";

export function SuiteSourcePicker({
  title,
  groups,
  chosenKey,
  onPick,
  onCancel,
}: {
  title: string;
  groups: SuiteSourceGroup[];
  /** The source chosen now (marked). */
  chosenKey?: string;
  onPick: (source: SuiteSource) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => searchRef.current?.focus(), []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({ ...g, sources: g.sources.filter((s) => `${s.name} ${s.detail ?? ""}`.toLowerCase().includes(q)) }))
      .filter((g) => g.sources.length > 0);
  }, [groups, query]);
  const first = shown[0]?.sources[0];

  const move = (by: number) => {
    const tiles = Array.from(bodyRef.current?.querySelectorAll<HTMLButtonElement>("button.suite-src-tile") ?? []);
    if (!tiles.length) return;
    const at = tiles.indexOf(document.activeElement as HTMLButtonElement);
    tiles[at < 0 ? (by > 0 ? 0 : tiles.length - 1) : Math.min(tiles.length - 1, Math.max(0, at + by))].focus();
  };

  return createPortal(
    <div
      className="modal-backdrop confirm-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className="modal suite-src-pick"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="suite-source-picker"
        onKeyDown={(e) => {
          const inSearch = e.target === searchRef.current;
          const next = e.key === "ArrowDown" || e.key === "ArrowRight";
          const prev = e.key === "ArrowUp" || e.key === "ArrowLeft";
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && inSearch && first) {
            e.preventDefault();
            onPick(first);
          } else if ((next || prev) && (!inSearch || e.key === "ArrowDown")) {
            // In the search box only Down leaves it (the other arrows move the caret).
            e.preventDefault();
            move(next ? 1 : -1);
          }
        }}
      >
        <h3>{title}</h3>
        <input
          ref={searchRef}
          className="name-prompt-input"
          type="search"
          value={query}
          placeholder="Find by name, shot or prompt"
          aria-label="Find an image"
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="suite-src-body" ref={bodyRef}>
          {shown.length === 0 ? (
            <p className="suite-src-empty">
              {groups.length ? "No image matches." : "Nothing to pick yet: generate an image here, or add a reference on the Design page."}
            </p>
          ) : (
            shown.map((g) => (
              <section key={g.title} className="suite-src-group" aria-label={g.title}>
                <h4>
                  {g.title} <span className="suite-src-count">{g.sources.length}</span>
                </h4>
                <ul className="suite-src-grid">
                  {g.sources.map((s) => (
                    <li key={s.key}>
                      <button
                        type="button"
                        className={"suite-src-tile" + (s.key === chosenKey ? " chosen" : "")}
                        aria-pressed={s.key === chosenKey}
                        title={s.detail ? `${s.name}: ${s.detail}` : s.name}
                        onClick={() => onPick(s)}
                      >
                        <img src={refThumbUrl(s.url)} alt="" loading="lazy" decoding="async" draggable={false} />
                        <span>{s.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <div className="modal-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
