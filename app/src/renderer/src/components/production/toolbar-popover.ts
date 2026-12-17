/**
 * A panel that opens from a timeline toolbar button (the take picker, the
 * Refresh from Storyboard preview): where it goes, and how it closes.
 *
 * The toolbar can sit low in the window (under the monitor), so the panel
 * opens upward when there is more room above, never runs past the window's
 * right edge, and limits its height to the room it has. Escape or a click
 * outside closes it; a click on its own toolbar button is left to that
 * button's toggle.
 */
import { useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

export interface PopoverPlace {
  up: boolean;
  maxH: number;
  shiftX: number;
}

export function useToolbarPopover(
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  toggleSelector: string,
  maxHeight = 360
): PopoverPlace | null {
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  useLayoutEffect(() => {
    const panel = ref.current;
    const anchor = panel?.parentElement;
    if (!anchor || !panel) return;
    const r = anchor.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 240 && above > below;
    const width = panel.getBoundingClientRect().width || 440;
    const overflowRight = r.left + width - (window.innerWidth - 8);
    setPlace({
      up,
      maxH: Math.max(160, Math.min(maxHeight, up ? above : below)),
      shiftX: overflowRight > 0 ? -Math.min(overflowRight, Math.max(0, r.left - 8)) : 0,
    });
  }, [ref, maxHeight]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!ref.current?.contains(target) && !target?.closest?.(toggleSelector)) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [ref, onClose, toggleSelector]);
  return place;
}

/** The panel's inline style for its place (none until measured). */
export function popoverStyle(place: PopoverPlace | null): CSSProperties | undefined {
  return place ? { maxHeight: place.maxH, ...(place.shiftX ? { left: place.shiftX } : {}) } : undefined;
}
