/** Presses and drags in the timeline and the graph editor. */
import type { PointerEvent as ReactPointerEvent } from "react";
import { sameKeyframe, type KeyframeRef } from "../../../shared/mograph/ops.js";

export const adds = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean => e.shiftKey || e.ctrlKey || e.metaKey;
export const has = (list: KeyframeRef[], ref: KeyframeRef): boolean => list.some((r) => sameKeyframe(r, ref));
export const without = (list: KeyframeRef[], gone: KeyframeRef[]): KeyframeRef[] => list.filter((r) => !has(gone, r));

/** What is selected once these keyframes are pressed: they are, or with Shift or Ctrl they join or leave the others. Pressing a selected one keeps them all, to be dragged together. */
export function pressed(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, selected: KeyframeRef[], refs: KeyframeRef[]): { next: KeyframeRef[]; removed: boolean } {
  const was = refs.every((r) => has(selected, r));
  if (adds(e)) return { next: was ? without(selected, refs) : [...without(selected, refs), ...refs], removed: was };
  return { next: was ? selected : refs, removed: false };
}

/**
 * Follow a pressed pointer until it is let go. `onMove` is called once it has gone 3 px.
 * Nothing hangs on what was pressed: an edit may redraw that under the pointer. `view` is what stays.
 */
export function followPointer(e: ReactPointerEvent<Element>, view: Element | null, onMove: (ev: PointerEvent) => void, onEnd: (moved: boolean, cancelled: boolean) => void): void {
  let moved = false;
  const move = (ev: PointerEvent): void => {
    if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
    // Captured only now: a captured pointer would take the double-click that adds a keyframe.
    if (!moved) view?.setPointerCapture(ev.pointerId);
    moved = true;
    onMove(ev);
  };
  const end = (ev: PointerEvent): void => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    onEnd(moved, ev.type === "pointercancel");
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}
