/**
 * Which media color a node of the node view wears: image blue, video purple,
 * or none. The rule reads the same sources the wires do (the port table, and
 * a reference's own media), so a node and the wire leaving it always agree.
 *
 *  - A node with an output port wears its output's media: the image, edit
 *    image and upscale nodes are image nodes; the video, edit video
 *    (Genjutsu included) and in-betweener nodes are video nodes. An edit node
 *    is filed by what it MAKES, never by what it takes in. The color belongs
 *    to the type, so it shows before the node has made its first take.
 *  - Text nodes (every prompt node, Style, Brand) stay neutral.
 *  - A reference wears its own media: a picture is an image node, a video
 *    file a video node, an audio file neutral.
 *  - Frame output makes nothing of its own: it wears the media piped into it
 *    (image or video) and is neutral while nothing is.
 *  - A generator with no output port (the camera grid, whose sheet is cut
 *    into references) wears the media its shelf category files it under.
 */
import type { GraphMedia, GraphNodeKind } from "../ipc.js";
import { edgeMediaKind, type EdgeMediaKind } from "./edge-style.js";
import { NODE_KIND_REGISTRY } from "./kinds.js";
import { nodeOutputs } from "./ports.js";

/** The kinds whose media is not fixed by their type: the caller passes what
 *  the node carries right now (`refOutputMedia` for a reference; the piped
 *  media for Frame output, nothing while it is empty). */
export const DYNAMIC_MEDIA_KINDS: ReadonlySet<GraphNodeKind> = new Set<GraphNodeKind>(["ref", "output"]);

export function nodeMediaKind(kind: GraphNodeKind, current?: GraphMedia | null): EdgeMediaKind {
  if (DYNAMIC_MEDIA_KINDS.has(kind)) return edgeMediaKind(current);
  const out = nodeOutputs(kind)[0];
  if (out) return edgeMediaKind(out.media);
  const category = NODE_KIND_REGISTRY[kind]?.category;
  return category === "image" || category === "video" ? category : "other";
}
