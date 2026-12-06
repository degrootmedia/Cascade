/**
 * How the timeline is looked at: how far it is zoomed in, and which of its rows are open. Nothing here changes the
 * video.
 *
 * The wheel over the timeline zooms it, the way the wheel zooms the app's other canvases (wheel up: closer), and always
 * around the playhead: the playhead stays where it is on screen and the lanes stretch or shrink around it. A playhead
 * that is out of sight is brought to the middle of the lanes, so a zoom never leaves it out of view.
 */
import { wheelZoomFactor } from "../components/common/ctrl-wheel-zoom.js";

/** The zoom slider's range. At 1 the whole video fits the lanes. */
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 8;

/**
 * Whether a wheel zooms the timeline: up or down, with no mouse button held. Sideways (Shift, or a wheel or swipe
 * that goes sideways) it still scrolls the list along, and during a drag it scrolls as before, so what is being
 * dragged stays under the pointer. Chromium lets a page cancel only the first wheel event of a gesture: the rest of
 * one that began as a scroll come uncancellable, and they go on scrolling (zooming as well would move the playhead).
 */
export const zoomsTimeline = (e: { deltaX: number; deltaY: number; shiftKey: boolean; buttons: number; cancelable: boolean }): boolean => e.cancelable && e.deltaY !== 0 && e.deltaX === 0 && !e.shiftKey && e.buttons === 0;

/** The zoom after one wheel event, in the same steps as the app's other wheel zooms, kept to the slider's range. */
export function wheelZoom(zoom: number, e: { deltaY: number; deltaMode: number }, pageHeight: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * wheelZoomFactor(e, pageHeight)));
}

/**
 * Where in the view (px from its left edge) the playhead stays while the timeline zooms: where it is, when it shows
 * (between the names and the right edge); otherwise in the middle of the lanes.
 */
export function zoomAnchor(playheadX: number, labelW: number, viewW: number): number {
  return playheadX >= labelW && playheadX < viewW ? playheadX : labelW + (viewW - labelW) / 2;
}

/**
 * Numpad minus closes every row of the timeline, numpad plus opens every row (the workspace acts on them only with
 * the pointer over the timeline). With Ctrl they are the app's zoom keys, so any modifier but Shift leaves them alone.
 */
export function foldKey(e: { code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): "close" | "open" | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  return e.code === "NumpadSubtract" ? "close" : e.code === "NumpadAdd" ? "open" : null;
}

/** Inputs that take no typed text. */
const NO_TEXT = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "color", "file", "image"]);

/**
 * Whether keys pressed now are typed into text (a text or number field, a text area, editable text): then numpad
 * minus and plus type. A slider, a checkbox, a list or a button that has kept the focus takes no minus or plus.
 */
export function takesText(el: Element | null): boolean {
  const h = el as HTMLElement | null;
  if (!h?.tagName) return false;
  if (h.tagName === "INPUT") return !NO_TEXT.has((h as HTMLInputElement).type);
  return h.tagName === "TEXTAREA" || h.isContentEditable === true;
}
