/**
 * Stored-graph → ReactFlow adapter (master plan step 03 T5).
 *
 * `graphEdgesToFlow` renders `graph.edges` as the canvas Edge objects — the
 * same ids, handles, stroke colors, and deletable flags the legacy
 * flag/text derivation produced, so the picture is identical while the source
 * of truth changes. Visual styling derives from port semantics (source kind +
 * sink port), never from edge-id patterns or prompt text.
 *
 * `promptSockets` is the single prompt-socket builder (replacing the two
 * duplicated lists in the composer/prompt node views). Handle ids and order
 * come from the shared port table; geometry matches the legacy layout.
 */
import type { Edge } from "@xyflow/react";
import type { Graph } from "../../../shared/ipc.js";
import { nodeKindForId } from "../../../shared/graph/connect.js";
import { portDecl, TWEEN_SOCKET_RE, FRAME_SOCKET_RE } from "../../../shared/graph/ports.js";
import { edgeMediaStyle } from "../../../shared/graph/edge-style.js";
import type { GraphMedia } from "../../../shared/ipc.js";

export interface SocketColors {
  ref: string;
  style: string;
  brand: string;
}

const PROMPT_KINDS = new Set(["composer", "videoprompt", "editprompt", "editvideoprompt"]);

function isPromptKind(kind: string | null): boolean {
  return kind !== null && PROMPT_KINDS.has(kind);
}

/** Stroke color for one stored edge, by port semantics. */
export function edgeStroke(fromNode: string, toPort: string, colors: SocketColors): string | undefined {
  const fromKind = nodeKindForId(fromNode);
  if (fromKind === "style") return colors.style;
  if (fromKind === "brand") return colors.brand;
  if (fromKind === "ref") return colors.ref;
  // Direct generation→video-prompt reference wires carry images like refs.
  if ((fromKind === "imagegen" || fromKind === "editgen") && /^in-ref-(\d+|open)$/.test(toPort)) return colors.ref;
  if (toPort === "in-image" || toPort === "in-video" || TWEEN_SOCKET_RE.test(toPort) || FRAME_SOCKET_RE.test(toPort)) return colors.ref;
  return undefined;
}

/** Only reference→prompt edges are keyboard-deletable; every other wire is fixed. */
export function edgeDeletable(fromNode: string, toNode: string): boolean {
  const fromKind = nodeKindForId(fromNode);
  const toKind = nodeKindForId(toNode);
  if (fromKind === "ref" && isPromptKind(toKind)) return true;
  // Direct generation→video-prompt reference wires are user wires too: a
  // picture node's frame or a video node's clip, into a video or edit-video
  // prompt. (No other wire runs from a generator into a prompt node.)
  const direct = fromKind === "imagegen" || fromKind === "editgen" || fromKind === "videogen" || fromKind === "editvideo";
  if (direct && (toKind === "videoprompt" || toKind === "editvideoprompt")) return true;
  return false;
}

/** Render stored edges as ReactFlow edges (reconnectable is always false —
 *  disconnecting is drag-off via onConnectEnd, as before). */
export function graphEdgesToFlow(
  graph: Graph,
  opts: {
    selected: Set<string>;
    colors: SocketColors;
    /** Stored edge waypoints (layout-only bend points) by edge id. */
    waypoints?: Record<string, { x: number; y: number; id?: string }[]>;
    /** Reference nodes' output media by node id (refOutputMedia results). */
    refMediaByNode?: Record<string, GraphMedia>;
  }
): Edge[] {
  return graph.edges.map((e) => {
    const stroke = edgeStroke(e.from.node, e.to.port, opts.colors);
    const edge: Edge = {
      id: e.id,
      source: e.from.node,
      target: e.to.node,
      targetHandle: e.to.port,
      type: "waypoint",
      data: { waypoints: opts.waypoints?.[e.id] ?? [] },
      reconnectable: false,
      selected: opts.selected.has(e.id),
    };
    if (!edgeDeletable(e.from.node, e.to.node)) edge.deletable = false;
    // Media typing (edge coloring): style/brand control plugs keep their
    // socket colors; every other edge is styled by the media flowing from
    // its source — the port table's declared output media, or the
    // reference's own media for ref nodes.
    const fromKind = nodeKindForId(e.from.node);
    if (fromKind === "style" || fromKind === "brand") {
      if (stroke) edge.style = { stroke };
    } else {
      const media = fromKind === "ref"
        ? (opts.refMediaByNode?.[e.from.node] ?? "image")
        : fromKind
          ? portDecl(fromKind, "out", "out")?.media
          : undefined;
      edge.style = { ...edgeMediaStyle(media) };
    }
    return edge;
  });
}

export interface PromptSocket {
  id: string;
  kind: "ref" | "style" | "brand";
  open: boolean;
  /** An empty reference place: a removed chip's place, kept so the chips
   *  after it keep theirs, until a connection is dropped onto it. */
  empty?: boolean;
  label: string;
  top: number;
}

/** Hover text for a prompt socket. */
export function promptSocketTitle(s: PromptSocket): string {
  if (s.empty) return "Empty reference place — drop a connection here to fill it";
  return s.open ? "Reference input — always open, drop a connection here" : `${s.label} input`;
}

/** Socket class from the port table: style-gated text → style, brand-gated
 *  text → brand, reference sockets → ref. */
function socketKind(portId: string): PromptSocket["kind"] {
  const decl = portDecl("composer", "in", portId);
  if (decl?.from?.includes("style")) return "style";
  if (decl?.from?.includes("brand")) return "brand";
  return "ref";
}

/**
 * The one prompt-socket list: style socket, one socket per reference place
 * (an empty place — a removed chip's — shows as an open "Empty" socket so
 * the chips after it keep their places), the always-open append socket,
 * brand socket. Geometry matches the legacy builders exactly.
 */
export function promptSockets(refHandles: string[], openHandleId: string, emptyRefHandles: readonly string[] = []): PromptSocket[] {
  const n = refHandles.length + 1;
  const total = n + 2;
  const empty = new Set(emptyRefHandles);
  return [
    { id: "in-style", kind: socketKind("in-style"), open: false, label: "Style", top: (1 / (total + 1)) * 100 },
    ...refHandles.map((id, i) => (empty.has(id)
      ? { id, kind: socketKind(id), open: true, empty: true, label: "Empty", top: ((i + 2) / (total + 1)) * 100 }
      : { id, kind: socketKind(id), open: false, label: "Reference", top: ((i + 2) / (total + 1)) * 100 })),
    { id: openHandleId, kind: socketKind("in-ref-open"), open: true as const, label: "Reference", top: ((n + 1) / (total + 1)) * 100 },
    { id: "in-brand", kind: socketKind("in-brand"), open: false, label: "Brand", top: (total / (total + 1)) * 100 },
  ];
}
