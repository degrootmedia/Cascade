/** The right-click menu of a track or folder: the color it is marked with on the timeline. */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { COLOR_TAGS, type ColorTag } from "../../../shared/mograph/spec.js";
import { useClampedMenuStyle } from "../components/menu-position.js";

export interface TagTarget {
  x: number;
  y: number;
  /** What is marked, for the menu's heading. */
  name: string;
  tag: ColorTag | undefined;
  /** null: the default look. */
  pick(tag: ColorTag | null): void;
}

export function TagMenu({ target, onClose }: { target: TagTarget; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const style = useClampedMenuStyle(target, ref);
  useEffect(() => {
    const outside = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  const pick = (tag: ColorTag | null): void => {
    target.pick(tag);
    onClose();
  };
  return createPortal(
    <div ref={ref} className="session-context-menu mg-tag-menu" role="menu" aria-label={`Color of ${target.name}`} data-testid="mograph-tag-menu" style={{ ...style, zIndex: 60 }} onContextMenu={(e) => e.preventDefault()}>
      <div className="mg-tag-title">{target.name}</div>
      <div className="mg-tags">
        {(Object.keys(COLOR_TAGS) as ColorTag[]).map((tag) => (
          <button key={tag} role="menuitemradio" aria-checked={tag === target.tag} aria-label={tag} title={tag} className="mg-tag" style={{ background: COLOR_TAGS[tag] }} onClick={() => pick(tag)} />
        ))}
      </div>
      <button className="ctx-item" role="menuitem" onClick={() => pick(null)}>
        Default color
      </button>
    </div>,
    document.body
  );
}
