/**
 * The magnifier in the upper-left corner of a node's media: one control for
 * every node that shows a picture or a clip (the generation nodes, the
 * reference tile, Frame output), so its look, tooltip and behavior cannot
 * drift between them. It opens the node graph's large preview; the node says
 * what to show (`onZoom`), read at click time, so it is always what the node
 * shows now.
 *
 * A node with nothing to preview does not render it. `nodrag` keeps a press
 * on it from dragging the node; it sits over the media, clear of the sockets
 * on the node's edges. Styles: `.prod-graph-ref-zoom` (the button) and
 * `.prod-graph-gen-zoom` (its place, 6px in from the media's corner).
 */
import { MagnifyIcon } from "../icons.js";

export function NodeZoomButton({ onZoom }: { onZoom: () => void }) {
  return (
    <button
      className="prod-graph-ref-zoom prod-graph-gen-zoom nodrag"
      title="View larger"
      onClick={() => onZoom()}
    >
      <MagnifyIcon size={9} />
    </button>
  );
}
