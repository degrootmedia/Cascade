/** The production's videos, as a menu in Mograph Suite's header: open another one, or rename or delete this one. */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { MographMeta } from "../../../shared/mograph/types.js";

export function VideoMenu({ list, currentId, title, onOpen, onRename, onDelete }: { list: MographMeta[]; currentId: string; title: string; onOpen(id: string): void; onRename(): void; onDelete(): void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // The open video's entry takes the focus, so the arrow keys and Enter work at once.
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    const outside = (e: MouseEvent): void => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape closes it wherever the focus is, and goes no further. (The editor's keys leave an open menu alone.)
    const escape = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
      wrap.current?.querySelector<HTMLButtonElement>(".mg-video-btn")?.focus();
    };
    document.addEventListener("mousedown", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  const pick = (run: () => void): void => {
    setOpen(false);
    run();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };

  return (
    <div className="mg-video-menu" ref={wrap} onKeyDown={onKeyDown}>
      <button className="mg-video-btn" aria-haspopup="menu" aria-expanded={open} title="This production's videos: open another one, or rename or delete this one" data-testid="mograph-video-menu" onClick={() => setOpen(!open)}>
        <span className="mg-video-title">{title}</span>
        <span className="mg-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="mg-video-list" role="menu" aria-label="This production's videos" ref={menu}>
          {list.map((m) => (
            <button key={m.id} role="menuitemradio" aria-checked={m.id === currentId} className={"mg-video-item" + (m.id === currentId ? " current" : "")} onClick={() => pick(() => m.id !== currentId && onOpen(m.id))}>
              {m.title}
            </button>
          ))}
          <div className="mg-video-sep" role="separator" />
          <button role="menuitem" className="mg-video-item" onClick={() => pick(onRename)}>
            Rename this video…
          </button>
          <button role="menuitem" className="mg-video-item mg-danger" onClick={() => pick(onDelete)}>
            Delete this video…
          </button>
        </div>
      )}
    </div>
  );
}
