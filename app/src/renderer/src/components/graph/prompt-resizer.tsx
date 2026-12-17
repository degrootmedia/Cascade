/**
 * The resize controls of a prompt node (feature #71) and the two facts its
 * view needs about its own size: whether it was given one, and how short it
 * may get. The limits and the save rules live in `prompt-size.ts`.
 */
import { useCallback, useLayoutEffect, useState, type RefObject } from "react";
import { NodeResizer, useStore, type ReactFlowState } from "@xyflow/react";
import { PROMPT_NODE_MAX_HEIGHT, PROMPT_NODE_MAX_WIDTH, PROMPT_NODE_MIN_HEIGHT, PROMPT_NODE_MIN_WIDTH, explicitNodeSize, promptNodeMinHeight } from "./prompt-size.js";

/**
 * `sized`: the node has a given size (a resize drag, or its saved size) — the
 * view then fills it and its Content box scrolls, instead of the node growing
 * with its text. Read from React Flow's own node, so it is true from the first
 * pointer move of the first drag.
 *
 * `minHeight`: the least height the resizer offers — everything in the node
 * but the Content box, plus the Content box at its minimum — measured from the
 * node, so a node with its Style and Brand boxes showing cannot be dragged
 * shorter than they need.
 */
export function usePromptNodeSizing(id: string, rootRef: RefObject<HTMLElement | null>): { sized: boolean; minHeight: number } {
  const sized = useStore(useCallback((s: ReactFlowState) => {
    const node = s.nodeLookup.get(id);
    return !!node && explicitNodeSize(node) !== null;
  }, [id]));
  const [minHeight, setMinHeight] = useState(PROMPT_NODE_MIN_HEIGHT);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const content = root?.querySelector<HTMLElement>(".prompt-content-editor");
    if (!root || !content || typeof ResizeObserver === "undefined") return;
    const measure = (): void => setMinHeight(promptNodeMinHeight(root.offsetHeight - content.offsetHeight));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(content);
    return () => observer.disconnect();
  }, [rootRef]);
  return { sized, minHeight };
}

/** Edge and corner resize controls for a prompt node: an edge drag changes
 *  one dimension, a corner drag both. Either way the node then has a chosen
 *  width AND height (React Flow sets both on the first resize, the untouched
 *  one at what the node measured), so it no longer grows with its text: the
 *  text box scrolls instead. Always present (the stylesheet shows them on
 *  hover or selection, and the bottom-right grip always), so a node can be
 *  resized without selecting it first. React Flow keeps the corner handles
 *  from getting smaller on screen when the canvas is zoomed out. */
export function PromptNodeResizer({ minHeight }: { minHeight: number }) {
  return (
    <NodeResizer
      isVisible
      minWidth={PROMPT_NODE_MIN_WIDTH}
      minHeight={minHeight}
      maxWidth={PROMPT_NODE_MAX_WIDTH}
      maxHeight={PROMPT_NODE_MAX_HEIGHT}
      lineClassName="prod-graph-resize-line prod-graph-prompt-resize"
      handleClassName="prod-graph-resize-handle prod-graph-prompt-resize"
    />
  );
}
