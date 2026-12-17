/**
 * Media colors of the node view — the single palette both the wires and the
 * nodes read, so a media type never means two colors on one canvas.
 * Color encodes the type (line style separates the neutral bucket): image is
 * blue, video is purple, everything else (text, audio, unresolved) is a
 * neutral dotted gray on a wire and the default look on a node.
 *
 * A wire's media comes from the existing pipe resolution — the port table's
 * declared output media for the source kind, or `refOutputMedia` for
 * reference nodes — never from parallel bookkeeping. A node's media comes
 * from the same table (`graph/node-media.ts`).
 */
import type { GraphMedia } from "../ipc.js";

export type EdgeMediaKind = "image" | "video" | "other";

/** Image blue and video purple, for wires and nodes alike. */
export const MEDIA_COLORS: Record<Exclude<EdgeMediaKind, "other">, string> = {
  image: "#3b82c4",
  video: "#a855f7",
};

export const EDGE_MEDIA_STYLES: Record<EdgeMediaKind, { stroke: string; strokeDasharray?: string }> = {
  image: { stroke: MEDIA_COLORS.image },
  video: { stroke: MEDIA_COLORS.video },
  other: { stroke: "#8a8f98", strokeDasharray: "2 4" },
};

export function edgeMediaKind(media: GraphMedia | undefined | null): EdgeMediaKind {
  if (media === "image") return "image";
  if (media === "video") return "video";
  return "other";
}

export function edgeMediaStyle(media: GraphMedia | undefined | null): { stroke: string; strokeDasharray?: string } {
  return EDGE_MEDIA_STYLES[edgeMediaKind(media)];
}
