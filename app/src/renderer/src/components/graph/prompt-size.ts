/**
 * A prompt node's chosen size (feature #71): the limits, how a saved size
 * becomes the node's style, which sizes are saved, and how a resize drag is
 * read from React Flow's node changes.
 *
 * The size is node-view layout state: it lives in `GraphLayout.sizes` beside
 * the node's position (the store the Frame output and the reference tiles
 * already use), keyed by the prompt node's canvas id. The prompt's text,
 * wiring and generation never read it. A prompt node with no saved size is
 * the size it always was: its stylesheet width, as tall as its content.
 */
import type { GraphLayout } from "../../../../shared/ipc.js";

/** Narrower than this the socket labels' gutter (84px) leaves too little room for the text. */
export const PROMPT_NODE_MIN_WIDTH = 300;
/** The least height offered when the node's own content could not be measured;
 *  the node raises it to fit its title, labels and Style/Brand boxes
 *  (`promptNodeMinHeight`). */
export const PROMPT_NODE_MIN_HEIGHT = 240;
/** A fixed ceiling, about one large screen of canvas at 100%. */
export const PROMPT_NODE_MAX_WIDTH = 1600;
export const PROMPT_NODE_MAX_HEIGHT = 1600;
/** The Content box never gets shorter than about three lines. The stylesheet
 *  holds the same number (`.prod-graph-composer.sized .prompt-content-editor`). */
export const PROMPT_CONTENT_MIN_HEIGHT = 64;

export interface NodeSize { width: number; height: number }

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** A size inside the limits, in whole pixels. */
export function clampPromptNodeSize(size: NodeSize, minHeight = PROMPT_NODE_MIN_HEIGHT): NodeSize {
  const floor = clamp(Math.round(minHeight), PROMPT_NODE_MIN_HEIGHT, PROMPT_NODE_MAX_HEIGHT);
  return {
    width: clamp(Math.round(size.width), PROMPT_NODE_MIN_WIDTH, PROMPT_NODE_MAX_WIDTH),
    height: clamp(Math.round(size.height), floor, PROMPT_NODE_MAX_HEIGHT),
  };
}

/** The least height a prompt node can take: everything in it but the Content
 *  box (`chromeHeight`: title, labels, Style and Brand boxes, whatever sits
 *  under the Content box) plus the Content box at its minimum. */
export function promptNodeMinHeight(chromeHeight: number): number {
  if (!Number.isFinite(chromeHeight) || chromeHeight <= 0) return PROMPT_NODE_MIN_HEIGHT;
  return clamp(Math.ceil(chromeHeight) + PROMPT_CONTENT_MIN_HEIGHT, PROMPT_NODE_MIN_HEIGHT, PROMPT_NODE_MAX_HEIGHT);
}

/** The saved size of a prompt node as its node style; nothing when none is
 *  saved (the node keeps its default size). A size from outside the limits
 *  (a hand-edited or older file) is brought inside them. */
export function promptNodeSizeStyle(layout: GraphLayout | undefined, id: string): NodeSize | undefined {
  const saved = layout?.sizes?.[id];
  if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return undefined;
  return clampPromptNodeSize(saved);
}

/** The size a node was GIVEN (by a resize drag, or its saved size), never the
 *  size it merely measures: a prompt node nobody sized must not be saved as
 *  sized, or it would stop following its content. */
export function explicitNodeSize(node: { width?: number; height?: number; style?: unknown }): NodeSize | null {
  const style = (node.style ?? {}) as { width?: unknown; height?: unknown };
  const w = node.width ?? style.width;
  const h = node.height ?? style.height;
  return typeof w === "number" && typeof h === "number" ? { width: Math.round(w), height: Math.round(h) } : null;
}

/** A node with its given size taken away (an undo back to "never sized"). */
export function withoutExplicitSize<N extends { width?: number; height?: number; style?: unknown }>(node: N): N {
  const { width: _w, height: _h, ...rest } = node;
  const style = { ...((node.style ?? {}) as Record<string, unknown>) };
  delete style.width;
  delete style.height;
  return { ...rest, style: Object.keys(style).length ? style : undefined } as unknown as N;
}

/** A node given `size` (a restored layout applied to the live canvas). */
export function withExplicitSize<N extends { width?: number; height?: number; style?: unknown }>(node: N, size: NodeSize): N {
  return { ...node, width: size.width, height: size.height, style: { ...((node.style ?? {}) as Record<string, unknown>), width: size.width, height: size.height } };
}

/** The part of a React Flow node change a resize drag is read from. */
export interface ResizeChangeLike { type: string; id?: string; resizing?: boolean }

/**
 * Follow a resize drag of the nodes `tracks` names through one batch of node
 * changes. React Flow's resizer reports every pointer move as a `dimensions`
 * change with `resizing: true` and the release as one with `resizing: false`;
 * a plain re-measure carries no `resizing` at all.
 *
 *  - `"dragging"`: a drag is under way after this batch — nothing is saved, so
 *    the drag cannot leave a document step behind for every pointer move;
 *  - `"ended"`: the drag was released in this batch — save once, as one step;
 *  - `"idle"`: no drag (save as usual).
 *
 * `active` is the set of node ids mid-drag; it is updated in place.
 */
export function trackResizeDrag(active: Set<string>, changes: readonly ResizeChangeLike[], tracks: (id: string) => boolean): "dragging" | "ended" | "idle" {
  let ended = false;
  for (const c of changes) {
    if (c.type !== "dimensions" || typeof c.id !== "string" || typeof c.resizing !== "boolean" || !tracks(c.id)) continue;
    if (c.resizing) active.add(c.id);
    else if (active.delete(c.id)) ended = true;
  }
  // A removed node cannot finish its drag.
  for (const c of changes) if (c.type === "remove" && typeof c.id === "string") active.delete(c.id);
  if (active.size > 0) return "dragging";
  return ended ? "ended" : "idle";
}
