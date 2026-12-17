/**
 * The media color of a node view: `data-media` and the color itself, spread
 * onto the node's root element. The stylesheet draws the border, the title
 * and the top bar from `--node-media` (`.prod-graph-node[data-media]`); a
 * neutral node gets neither and keeps the default look. The rule and the
 * colors live in `shared/graph/` (one palette with the wires).
 */
import type { CSSProperties } from "react";
import type { GraphMedia, GraphNodeKind } from "../../../../shared/ipc.js";
import { MEDIA_COLORS } from "../../../../shared/graph/edge-style.js";
import { nodeMediaKind } from "../../../../shared/graph/node-media.js";

export interface NodeMediaProps {
  "data-media"?: "image" | "video";
  style?: CSSProperties;
}

/** `current` is for the kinds whose media changes (a reference's own media,
 *  what is piped into Frame output); it is ignored for every other kind. */
export function nodeMediaProps(kind: GraphNodeKind, current?: GraphMedia | null): NodeMediaProps {
  const media = nodeMediaKind(kind, current);
  if (media === "other") return {};
  return { "data-media": media, style: { "--node-media": MEDIA_COLORS[media] } as CSSProperties };
}
