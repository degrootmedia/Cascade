/**
 * Graph connection ops (master plan step 03 T6): pure mapping from a canvas
 * connection to a stored edge, plus edge/node mutation helpers.
 *
 * `connectionToEdge` mirrors every effective `onConnect` branch in
 * NodeGraphModal (same edge ids as the materializer, same mutual-exclusion
 * replacements); `canConnect` (ports.ts) gates types while ReactFlow's
 * `isValidConnection` keeps the stateful rules (tween capacity, edit cycles,
 * artwork presence). Each op is unit-tested per branch — no branch is deleted
 * from the modal until its test proves the same edge.
 *
 * Legacy flag/text writes continue alongside (LEGACY-PROJECTION): generation
 * still consumes flags/text until steps 04–05 move it onto the graph. Both
 * projections derive from the same connection event, so they cannot diverge;
 * step 10 deletes the legacy side.
 */
import type { Graph, GraphEdge, GraphNode, GraphNodeKind, GraphVideoNode } from "../ipc.js";
import { genRefLabel, TWEEN_KEY_IMGGEN, TWEEN_KEY_EDITGEN_PREFIX, VIDEOGEN_NODE_PREFIX, VIDEOPROMPT_NODE_PREFIX, EDITVIDEO_NODE_PREFIX, EDITVIDEOPROMPT_NODE_PREFIX, videoGenNodeId, videoPromptNodeId, parseVideoGenNode, parseVideoPromptNode, editVideoGenNodeId, editVideoPromptNodeId, parseEditVideoGenNode, parseEditVideoPromptNode, parseVideoClipRef, isGenjutsuMode, isVideoEditFamilyMode } from "../ipc.js";
import { REF_SOCKET_RE, FRAME_SOCKET_RE } from "./ports.js";
import { syncRefTags } from "../prompt-grammar.js";

/** Structural canvas connection (ReactFlow Connection shape, no UI import). */
export interface FlowConnection {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

const EDITGEN_PREFIX = "editgen:";
const EDITPROMPT_PREFIX = "editprompt:";

const STRUCTURAL_KINDS = new Set([
  "composer", "style", "brand", "output", "imagegen",
  "videogen", "videoprompt", "tween", "editvideo", "editvideoprompt", "cameraGrid", "upscale",
]);

/** Resolve a canvas node id to its graph kind (null = unknown). */
export function nodeKindForId(id: string): GraphNodeKind | null {
  if (STRUCTURAL_KINDS.has(id)) return id as GraphNodeKind;
  if (id.startsWith(VIDEOGEN_NODE_PREFIX)) return "videogen";
  if (id.startsWith(VIDEOPROMPT_NODE_PREFIX)) return "videoprompt";
  if (id.startsWith(EDITVIDEO_NODE_PREFIX)) return "editvideo";
  if (id.startsWith(EDITVIDEOPROMPT_NODE_PREFIX)) return "editvideoprompt";
  if (id === "editgen" || id.startsWith(EDITGEN_PREFIX)) return "editgen";
  if (id === "editprompt" || id.startsWith(EDITPROMPT_PREFIX)) return "editprompt";
  if (id.startsWith("ref:")) return "ref";
  return null;
}

/** The edge id for a per-video-node wire: the first node keeps the historical
 *  bare base id, additional nodes suffix the node id. Shared with the
 *  materializer so both emit identical edges. */
export function videoEdgeId(base: string, nodeId: string): string {
  return nodeId === "vid0" ? base : `${base}:${nodeId}`;
}

/** The edge id for a per-edit-video-node wire (ev0 keeps the bare base id). */
export function editVideoEdgeId(base: string, nodeId: string): string {
  return nodeId === "ev0" ? base : `${base}:${nodeId}`;
}

/** A video node's canvas generator id (generate vs edit mode). */
export function videoNodeCanvasId(node: Pick<GraphVideoNode, "id" | "mode">): string {
  return isVideoEditFamilyMode(node.mode) ? editVideoGenNodeId(node.id) : videoGenNodeId(node.id);
}

/** A video node's canvas prompt-node id (generate vs edit mode). */
export function videoNodePromptCanvasId(node: Pick<GraphVideoNode, "id" | "mode">): string {
  return isVideoEditFamilyMode(node.mode) ? editVideoPromptNodeId(node.id) : videoPromptNodeId(node.id);
}

/** The style/brand plug edge-id suffix for a video prompt node. */
function videoPromptSuffix(target: string): string {
  const id = parseVideoPromptNode(target);
  return !id || id === "vid0" ? "-vp" : `-vp:${id}`;
}

/** The style/brand plug edge-id suffix for an edit-video prompt node. */
function editVideoPromptSuffix(target: string): string {
  const id = parseEditVideoPromptNode(target);
  return !id || id === "ev0" ? "-evp" : `-evp:${id}`;
}

/** Canonicalize legacy bare ids (`editgen`/`editprompt` = `edit0`). */
export function canonicalNodeId(id: string): string {
  if (id === "editgen") return "editgen:edit0";
  if (id === "editprompt") return "editprompt:edit0";
  return id;
}

function editPromptEditId(target: string): string {
  const c = canonicalNodeId(target);
  return c.startsWith(EDITPROMPT_PREFIX) ? c.slice(EDITPROMPT_PREFIX.length) : "edit0";
}

function refIdOf(nodeId: string): string | null {
  return nodeId.startsWith("ref:") ? nodeId.slice(4) : null;
}

function isPromptTarget(target: string): boolean {
  const kind = nodeKindForId(target);
  return kind === "composer" || kind === "videoprompt" || kind === "editvideoprompt" || kind === "editprompt";
}

/** Map a connection source to its tween keyframe id (mirror of onConnect). */
export function tweenKeyForSource(source: string): string | null {
  const id = canonicalNodeId(source);
  if (id === "imagegen") return TWEEN_KEY_IMGGEN;
  if (id.startsWith(EDITGEN_PREFIX)) return `${TWEEN_KEY_EDITGEN_PREFIX}${id.slice(EDITGEN_PREFIX.length)}`;
  const rid = refIdOf(id);
  return rid ? rid : null;
}

/**
 * Map a tween keyframe id to its canvas node. Needs the live membership sets:
 * imagegen is always present; editgen needs its edit node; refs need a node
 * (tagged or placed). Shared by the materializer and live keyframe connects
 * so both resolve identically.
 */
export function tweenKeyToNode(
  keyId: string,
  editIds: Set<string>,
  refNodeIds: Set<string>
): string | null {
  if (keyId === TWEEN_KEY_IMGGEN) return "imagegen";
  const editId = keyId === "editgen" ? "edit0" : keyId.startsWith(TWEEN_KEY_EDITGEN_PREFIX) ? keyId.slice(TWEEN_KEY_EDITGEN_PREFIX.length) : null;
  if (editId) return editIds.has(editId) ? `editgen:${editId}` : null;
  return refNodeIds.has(`ref:${keyId}`) ? `ref:${keyId}` : null;
}

/** Mirror of the modal's wireTweenKeyframe splice: move-or-insert, capped at 5. */
export function tweenKeysAfterConnect(keys: string[], keyId: string, slot: number): string[] {
  const at = Math.max(0, Math.min(4, slot));
  const ids = keys.filter((id) => id !== keyId);
  ids.splice(Math.min(at, ids.length), 0, keyId);
  return ids.slice(0, 5);
}

/**
 * Connect a keyframe (the tween branch of onConnect): compute the new ordered
 * key list and rebuild every `e-tween-*` edge positionally. Returns the new
 * graph plus the key list the caller persists to `graphTweenRefIds`
 * (LEGACY-PROJECTION — generation still reads the flags).
 */
export function connectTweenKey(
  graph: Graph,
  keyId: string,
  slot: number,
  keys: string[],
  resolveNode: (keyId: string) => string | null
): { graph: Graph; keys: string[] } {
  const nextKeys = tweenKeysAfterConnect(keys, keyId, slot);
  return { graph: applyTweenKeys(graph, nextKeys, resolveNode), keys: nextKeys };
}

export interface ConnectionEdge {
  edge: GraphEdge;
  /** Existing edge ids this connection replaces (singleton sinks, sockets). */
  dropIds: string[];
}

function mkEdge(id: string, fromNode: string, fromPort: string, toNode: string, toPort: string): GraphEdge {
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort } };
}

/** Edges currently feeding a sink (for singleton replacement). */
function edgesInto(graph: Graph, toNode: string, toPort: string): GraphEdge[] {
  return graph.edges.filter((e) => e.to.node === toNode && e.to.port === toPort);
}

/** Make the stored graph's Frame Output wire match a selection: exactly
 *  one edge into output/in-out, from `sourceNodeId` (or none when null).
 *  Returns the same graph when already matching, so callers can run it on
 *  every selection write without churning saved state. */
export function syncOutputEdge(graph: Graph, sourceNodeId: string | null, edgeId?: string): Graph {
  // A piped reference may have no stored graph node yet (its canvas tile was
  // derived from a tag or layout entry, or the pipe was set programmatically
  // by a board drop). Materialize it so the output wire has a real endpoint
  // — without it the guard below would sync the wire away as dangling even
  // though the pipe took effect. Other kinds keep the guard: a missing
  // generation node means that tool is genuinely off-canvas.
  const base = sourceNodeId?.startsWith("ref:") && !graph.nodes.some((n) => n.id === sourceNodeId)
    ? { ...graph, nodes: [...graph.nodes, { id: sourceNodeId, kind: "ref" as const, pos: { x: 0, y: 0 } }] }
    : graph;
  const current = edgesInto(base, "output", "in-out");
  const want = sourceNodeId && base.nodes.some((n) => n.id === sourceNodeId) ? sourceNodeId : null;
  if (want === null && current.length === 0) return base;
  if (want !== null && current.length === 1 && current[0].from.node === want) return base;
  const edges = base.edges.filter((e) => !(e.to.node === "output" && e.to.port === "in-out"));
  if (want !== null) edges.push(mkEdge(edgeId ?? "e-out", want, "out", "output", "in-out"));
  return { ...base, edges };
}

/** The place a new reference wire goes when dropped on the always-open
 *  socket: right after the last place in use (an empty place left by a
 *  removed chip stays empty until a wire is dropped onto it). Only the
 *  reference sockets (`in-ref-N`) count — a sequence prompt node also
 *  carries structural member-frame edges (`in-frame-N`) from
 *  `ref:seqframe:*` nodes to the same target, which must not move the
 *  append place (they once pushed the first drop onto `in-ref-2`, a socket
 *  that never exists, so the wire vanished while the tag still added its
 *  socket). */
function nextRefPlace(graph: Graph, targetNode: string): number {
  return promptRefSlots(graph, targetNode).length;
}

/** How a generation node's output lands on a prompt's reference socket:
 *  wired straight in (no saved reference), or saved as a reference first. */
export type GenRefRoute = "direct" | "reference";

/**
 * The rule for dropping a generation node's output onto a prompt node's
 * reference socket (the canvas asks it before lighting the socket up, and
 * again on the drop). Null = the socket refuses.
 *
 * - A picture node (Image, Edit Image) goes onto any prompt: wired straight
 *   into a video or edit-video prompt, saved as a reference for the image and
 *   edit-image prompts (their prompts cite references by tag).
 * - A clip node (Video, Edit Video, Genjutsu) goes only onto a video or
 *   edit-video prompt, wired straight in. Never onto an image or edit-image
 *   prompt (a picture model takes no video, and no reference is saved in its
 *   place), never onto its own prompt (each new take would become the
 *   reference for the next), never onto a Genjutsu prompt (its vendor call
 *   takes exactly one video, the source clip), and not on the sequence canvas
 *   (its loader and its submit do not carry these wires yet).
 * - A node with no take has nothing to send.
 */
export function genOutputRefRoute(args: {
  source: string;
  target: string;
  /** The source node holds a selected take. */
  hasTake: boolean;
  /** The shot's video nodes (the target prompt's mode is read from them). */
  videoNodes: readonly Pick<GraphVideoNode, "id" | "mode">[];
  /** The canvas is a shot sequence's. */
  sequenceCanvas: boolean;
}): GenRefRoute | null {
  if (!args.hasTake) return null;
  const source = canonicalNodeId(args.source);
  const target = canonicalNodeId(args.target);
  if (!isPromptTarget(target)) return null;
  const srcKind = nodeKindForId(source);
  const promptVideoId = parseVideoPromptNode(target) ?? parseEditVideoPromptNode(target);
  if (srcKind === "imagegen" || srcKind === "editgen") return promptVideoId !== null ? "direct" : "reference";
  if (srcKind !== "videogen" && srcKind !== "editvideo") return null;
  if (promptVideoId === null || args.sequenceCanvas) return null;
  if (parseVideoClipRef(source) === promptVideoId) return null;
  if (isGenjutsuMode(args.videoNodes.find((n) => n.id === promptVideoId)?.mode)) return null;
  return "direct";
}

/**
 * A generation node's output wired directly into a video or edit-video
 * prompt's reference socket (no saved reference): the take resolves at
 * submit time from the video node's gen-ref sentinels. Same place scheme
 * as ref→prompt: a numbered socket fills (or takes over) that place, the
 * open one appends after the last place. Null for any other target or
 * handle.
 */
function genRefWire(graph: Graph, source: string, target: string, handle: string): ConnectionEdge | null {
  if (parseVideoPromptNode(target) === null && parseEditVideoPromptNode(target) === null) return null;
  const slot = REF_SOCKET_RE.exec(handle);
  if (slot) {
    const idx = Number(slot[1]);
    const drop = graph.edges.find((e) => e.to.node === target && e.to.port === `in-ref-${idx}`);
    return { edge: mkEdge(`e-${source}-${target}-${idx}`, source, "out", target, `in-ref-${idx}`), dropIds: drop ? [drop.id] : [] };
  }
  if (handle !== "in-ref-open") return null;
  const idx = nextRefPlace(graph, target);
  return { edge: mkEdge(`e-${source}-${target}-${idx}`, source, "out", target, `in-ref-${idx}`), dropIds: [] };
}

/**
 * Map a canvas connection to its stored edge. Returns null when the
 * connection carries no wire (tween keyframes — routed
 * through connectTweenKey — unknown nodes/handles).
 */
export function connectionToEdge(conn: FlowConnection, graph: Graph): ConnectionEdge | null {
  const source = canonicalNodeId(conn.source);
  const target = canonicalNodeId(conn.target);
  const handle = conn.targetHandle ?? "";
  const srcKind = nodeKindForId(source);

  // Edit-video source socket (per edit-video node).
  const evId = parseEditVideoGenNode(target);
  if (evId && handle === "in-video") {
    const drop = edgesInto(graph, target, "in-video").map((e) => e.id);
    const srcVidId = parseVideoGenNode(source);
    const srcEvId = parseEditVideoGenNode(source);
    if (srcVidId || srcEvId) {
      return { edge: mkEdge(editVideoEdgeId("e-vid-ev", evId), source, "out", target, "in-video"), dropIds: drop };
    }
    const rid = refIdOf(source);
    if (rid) {
      return { edge: mkEdge(editVideoEdgeId("e-ref-ev", evId), source, "out", target, "in-video"), dropIds: drop };
    }
    return null;
  }

  // Camera-grid source socket (a single image input, like the video node's
  // frame feed), grid-image socket (a manually supplied sheet to cut up), and
  // style socket (prepends the shot's effective style to the generated prompt).
  // Reference sockets are positional and rebuilt from the node's ordered
  // `refIds` via `applyCameraGridRefs`, so they carry no single edge here
  // (mirroring tween keyframes).
  if (target === "cameraGrid" && handle === "in-style") {
    if (source === "style") {
      return { edge: mkEdge("e-style-camgrid", "style", "out", "cameraGrid", "in-style"), dropIds: edgesInto(graph, "cameraGrid", "in-style").map((e) => e.id) };
    }
    return null;
  }
  if (target === "cameraGrid" && (handle === "in-image" || handle === "in-grid")) {
    const suffix = handle === "in-grid" ? "-grid" : "";
    if (source === "imagegen") {
      return { edge: mkEdge(`e-img-camgrid${suffix}`, "imagegen", "out", "cameraGrid", handle), dropIds: edgesInto(graph, "cameraGrid", handle).map((e) => e.id) };
    }
    if (srcKind === "editgen") {
      return { edge: mkEdge(`e-edit-camgrid${suffix}`, source, "out", "cameraGrid", handle), dropIds: edgesInto(graph, "cameraGrid", handle).map((e) => e.id) };
    }
    if (srcKind === "ref") {
      return { edge: mkEdge(`e-ref-camgrid${suffix}`, source, "out", "cameraGrid", handle), dropIds: edgesInto(graph, "cameraGrid", handle).map((e) => e.id) };
    }
    return null;
  }
  if (target === "cameraGrid" && REF_SOCKET_RE.test(handle)) return null;

  // Upscale node source socket (a single image input, like the camera grid's).
  if (target === "upscale" && handle === "in-image") {
    if (source === "imagegen") {
      return { edge: mkEdge("e-img-upscale", "imagegen", "out", "upscale", "in-image"), dropIds: edgesInto(graph, "upscale", "in-image").map((e) => e.id) };
    }
    if (srcKind === "editgen") {
      return { edge: mkEdge("e-edit-upscale", source, "out", "upscale", "in-image"), dropIds: edgesInto(graph, "upscale", "in-image").map((e) => e.id) };
    }
    if (srcKind === "ref") {
      return { edge: mkEdge("e-ref-upscale", source, "out", "upscale", "in-image"), dropIds: edgesInto(graph, "upscale", "in-image").map((e) => e.id) };
    }
    return null;
  }

  // Generation pipes out of the image node.
  if (source === "imagegen") {
    const vidId = parseVideoGenNode(target);
    if (vidId && handle === "in-image") {
      return { edge: mkEdge(videoEdgeId("e-img-vid", vidId), "imagegen", "out", target, "in-image"), dropIds: edgesInto(graph, target, "in-image").map((e) => e.id) };
    }
    if (target === "output") return { edge: mkEdge("e-img-out", "imagegen", "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
    if (srcKind === null) return null;
    if (nodeKindForId(target) === "editgen" && handle === "in-image") {
      return { edge: mkEdge(`e-img-edit:${target.slice(EDITGEN_PREFIX.length)}`, "imagegen", "out", target, "in-image"), dropIds: edgesInto(graph, target, "in-image").map((e) => e.id) };
    }
    const tweenSlot = /^in-tween-(\d+)$/.exec(handle);
    // Keyframe sockets route through connectTweenKey (positional edge ids
    // need the full ordered key list, not a single edge).
    if (target === "tween" && tweenSlot) return null;
    return genRefWire(graph, source, target, handle);
  }
  const srcVidId = parseVideoGenNode(source);
  const srcEvId = parseEditVideoGenNode(source);
  // A video node's clip wires straight into another video or edit-video
  // prompt's reference sockets, like a picture node's frame. Never into its
  // own prompt: each new take would become the reference for the next.
  const srcClipId = srcVidId ?? srcEvId;
  if (srcClipId && srcClipId !== (parseVideoPromptNode(target) ?? parseEditVideoPromptNode(target))) {
    const wire = genRefWire(graph, source, target, handle);
    if (wire) return wire;
  }
  if (srcVidId && target === "output") {
    return { edge: mkEdge(videoEdgeId("e-vid-out", srcVidId), source, "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
  }
  if (srcEvId && target === "output") {
    return { edge: mkEdge(editVideoEdgeId("e-editvideo-out", srcEvId), source, "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
  }
  if (source === "tween" && target === "output") {
    return { edge: mkEdge("e-tween-out", "tween", "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
  }
  if (source === "upscale" && target === "output") {
    return { edge: mkEdge("e-upscale-out", "upscale", "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
  }

  // Edit-node outputs.
  if (srcKind === "editgen") {
    const vidId = parseVideoGenNode(target);
    if (vidId && handle === "in-image") {
      return { edge: mkEdge(videoEdgeId("e-edit-vid", vidId), source, "out", target, "in-image"), dropIds: edgesInto(graph, target, "in-image").map((e) => e.id) };
    }
    if (target === "output") {
      return { edge: mkEdge("e-edit-out", source, "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
    }
    if (nodeKindForId(target) === "editgen" && handle === "in-image") {
      return { edge: mkEdge(`e-edit-edit:${target.slice(EDITGEN_PREFIX.length)}`, source, "out", target, "in-image"), dropIds: edgesInto(graph, target, "in-image").map((e) => e.id) };
    }
    // Keyframe sockets route through connectTweenKey (see above): no edge here.
    return genRefWire(graph, source, target, handle);
  }

  // Reference outputs.
  const rid = refIdOf(source);
  if (rid) {
    if (target === "output") {
      return { edge: mkEdge("e-ref-out", source, "out", "output", "in-out"), dropIds: edgesInto(graph, "output", "in-out").map((e) => e.id) };
    }
    const tweenSlot = /^in-tween-(\d+)$/.exec(handle);
    // Keyframe sockets route through connectTweenKey (see above).
    if (target === "tween" && tweenSlot) return null;
    const vidId = parseVideoGenNode(target);
    if (vidId && handle === "in-image") {
      return { edge: mkEdge(videoEdgeId("e-ref-vid", vidId), source, "out", target, "in-image"), dropIds: edgesInto(graph, target, "in-image").map((e) => e.id) };
    }
    if (nodeKindForId(target) === "editgen" && handle === "in-image") {
      return { edge: mkEdge(`e-ref-edit:${target.slice(EDITGEN_PREFIX.length)}`, source, "out", target, "in-image"), dropIds: edgesInto(graph, target, "in-image").map((e) => e.id) };
    }
    if (isPromptTarget(target) && (handle === "in-ref-open" || /^in-ref-\d+$/.test(handle))) {
      const slot = /^in-ref-(\d+)$/.exec(handle);
      if (slot) {
        const idx = Number(slot[1]);
        const targetLabel = target === "composer" ? "composer" : target;
        const drop = graph.edges.find((e) => e.to.node === target && e.to.port === `in-ref-${idx}`);
        return { edge: mkEdge(`e-${source}-${targetLabel}-${idx}`, source, "out", target, `in-ref-${idx}`), dropIds: drop ? [drop.id] : [] };
      }
      const idx = nextRefPlace(graph, target);
      const targetLabel = target === "composer" ? "composer" : target;
      return { edge: mkEdge(`e-${source}-${targetLabel}-${idx}`, source, "out", target, `in-ref-${idx}`), dropIds: [] };
    }
    return null;
  }

  // Style / brand plugs (fixed socket ids per prompt node).
  if (source === "style" && isPromptTarget(target) && handle === "in-style") {
    const suffix = target === "composer" ? "" : nodeKindForId(target) === "videoprompt" ? videoPromptSuffix(target) : nodeKindForId(target) === "editvideoprompt" ? editVideoPromptSuffix(target) : `-ep:${editPromptEditId(target)}`;
    return { edge: mkEdge(`e-style${suffix}`, "style", "out", target, "in-style"), dropIds: edgesInto(graph, target, "in-style").map((e) => e.id) };
  }
  if (source === "brand" && isPromptTarget(target) && handle === "in-brand") {
    const suffix = target === "composer" ? "" : nodeKindForId(target) === "videoprompt" ? videoPromptSuffix(target) : nodeKindForId(target) === "editvideoprompt" ? editVideoPromptSuffix(target) : `-ep:${editPromptEditId(target)}`;
    return { edge: mkEdge(`e-brand${suffix}`, "brand", "out", target, "in-brand"), dropIds: edgesInto(graph, target, "in-brand").map((e) => e.id) };
  }

  // Prompt pipes: any prompt node may feed any generator's prompt input.
  // The paired pipe keeps its canonical edge id; a cross-wire replaces
  // whatever prompt wire the generator had (one prompt input, one wire).
  if (handle === "in-prompt" && (srcKind === "composer" || srcKind === "videoprompt" || srcKind === "editprompt" || srcKind === "editvideoprompt")) {
    const toKind = nodeKindForId(target);
    if (toKind === "imagegen" || toKind === "videogen" || toKind === "editgen" || toKind === "editvideo") {
      const pipe = promptPipeFor(target);
      const id = pipe && pipe.from === source ? pipe.id : `e-${source}-${target}-prompt`;
      return { edge: mkEdge(id, source, "out", target, "in-prompt"), dropIds: edgesInto(graph, target, "in-prompt").map((e) => e.id) };
    }
  }
  return null;
}

/** Insert an edge, first dropping replaced/conflicting edges. Idempotent by edge id.
 *  A reference-wire insert repairs its prompt node's places (collisions and
 *  edge ids) without renumbering them, so no other chip moves. */
export function applyConnection(graph: Graph, op: ConnectionEdge): Graph {
  // An append (socket index at/past the last place — the always-open
  // socket) of a source already wired into this prompt is a reconnect:
  // keep its existing place instead of moving it to the end.
  if (REF_SOCKET_RE.test(op.edge.to.port)) {
    const idx = Number(REF_SOCKET_RE.exec(op.edge.to.port)![1]);
    const slots = promptRefSlots(graph, op.edge.to.node);
    if (idx >= slots.length && slots.includes(op.edge.from.node)) return graph;
  }
  const dropped = new Set(op.dropIds);
  const isRefWire = REF_SOCKET_RE.test(op.edge.to.port);
  // A reference-socket insert also drops any other wire from the same
  // source into the same prompt node: reconnecting (or moving) a source
  // must never leave it wired twice while its single prompt tag says
  // once — the duplicate pointed at a socket past the rendered handles.
  const edges = graph.edges.filter(
    (e) =>
      !dropped.has(e.id) &&
      e.id !== op.edge.id &&
      !(isRefWire && e.from.node === op.edge.from.node && e.to.node === op.edge.to.node && REF_SOCKET_RE.test(e.to.port))
  );
  edges.push(op.edge);
  // A canvas tile can be derived (tagged in a prompt, layout-placed)
  // without a stored graph node; an edge touching it would normalize away
  // as dangling and the wire would vanish on the next save even though the
  // connection took effect. Materialize any missing endpoint — its canvas
  // position resolves from layout/defaults, never from this placeholder.
  const nodes = [...graph.nodes];
  for (const id of [op.edge.from.node, op.edge.to.node]) {
    if (nodes.some((n) => n.id === id)) continue;
    const kind = nodeKindForId(id);
    if (kind) nodes.push({ id, kind, pos: { x: 0, y: 0 } });
  }
  const next = { ...graph, nodes, edges };
  return isRefWire ? repairPromptRefEdges(next, op.edge.to.node) : next;
}

/** A place index past this is treated as damaged and re-placed after the
 *  last good place (a hand-edited or corrupt file must not grow thousands
 *  of empty sockets). */
const MAX_REF_PLACE = 63;

/** One prompt place: the source wired there, null when the place is empty. */
export type PromptRefSlot = string | null;

/**
 * Where each of one prompt node's reference wires sits. Each wire keeps the
 * socket it was put on; a collision (two wires on one socket) or a damaged
 * index moves the later wire after the last place, and a second wire from
 * the same source is dropped (a source is wired at most once per prompt).
 */
function placeRefEdges(graph: Graph, target: string): { placed: ({ edge: GraphEdge; order: number } | null)[]; dropped: Set<number> } {
  const mine: { edge: GraphEdge; idx: number; order: number }[] = [];
  graph.edges.forEach((edge, order) => {
    if (edge.to.node !== target) return;
    const m = REF_SOCKET_RE.exec(edge.to.port);
    if (m) mine.push({ edge, idx: Number(m[1]), order });
  });
  mine.sort((a, b) => a.idx - b.idx || a.order - b.order);
  const placed: ({ edge: GraphEdge; order: number } | null)[] = [];
  const overflow: { edge: GraphEdge; order: number }[] = [];
  const dropped = new Set<number>();
  const seen = new Set<string>();
  for (const entry of mine) {
    if (seen.has(entry.edge.from.node)) { dropped.add(entry.order); continue; }
    seen.add(entry.edge.from.node);
    if (entry.idx <= MAX_REF_PLACE && !placed[entry.idx]) placed[entry.idx] = { edge: entry.edge, order: entry.order };
    else overflow.push({ edge: entry.edge, order: entry.order });
  }
  for (const entry of overflow) placed.push(entry);
  return { placed: Array.from(placed, (p) => p ?? null), dropped };
}

/**
 * One prompt node's reference places, in socket order: index N is socket
 * `in-ref-N`, the value the source wired there (`ref:<id>` for a reference,
 * the generation node id — `imagegen`, `editgen:<id>`, … — for a direct
 * video-prompt wire), null for an empty place. A place belongs to its chip:
 * removing a chip leaves its place empty, and no other chip moves into it.
 * Empty places after the last wire are not kept (the always-open socket
 * follows the last place). This list is the single value the
 * connection/tag sync is computed from: sockets, prompt tags, and video
 * `refIds` sentinels all derive from it, so they cannot drift apart.
 */
export function promptRefSlots(graph: Graph, targetNode: string): PromptRefSlot[] {
  return placeRefEdges(graph, canonicalNodeId(targetNode)).placed.map((p) => p?.edge.from.node ?? null);
}

/** The sources wired into one prompt node's reference sockets, in place
 *  order, without the empty places (`promptRefSlots` keeps those). */
export function promptRefWires(graph: Graph, targetNode: string): string[] {
  return promptRefSlots(graph, targetNode).filter((s): s is string => s !== null);
}

/** Drop the empty places after the last wire. */
function trimSlots(slots: PromptRefSlot[]): PromptRefSlot[] {
  let end = slots.length;
  while (end > 0 && slots[end - 1] === null) end--;
  return slots.slice(0, end);
}

/**
 * Set one prompt node's reference wires from a place list: index N is
 * socket `in-ref-N`, null (or "") an empty place, which stays empty — the
 * list is never compacted, so a chip keeps its place when another one is
 * removed. A source listed twice keeps its first place (a source is wired
 * at most once per prompt). A `ref:` source whose node is missing from the
 * graph gets its node added, so the wire can never dangle (normalization
 * drops dangling edges on reopen, which read as the connection and its tag
 * vanishing); a missing generation source leaves its place empty. Every
 * other edge is untouched. Returns the same graph when the wires already
 * match, so callers can skip a redundant save.
 */
export function withPromptRefWires(graph: Graph, targetNode: string, slots: readonly (string | null | undefined)[]): Graph {
  const target = canonicalNodeId(targetNode);
  const nodes = [...graph.nodes];
  const have = new Set(nodes.map((n) => n.id));
  const wanted: PromptRefSlot[] = [];
  const seen = new Set<string>();
  for (const raw of slots) {
    const source = raw ? canonicalNodeId(raw) : "";
    if (!source || seen.has(source)) { wanted.push(null); continue; }
    if (!have.has(source)) {
      if (!source.startsWith("ref:")) { wanted.push(null); continue; }
      have.add(source);
      nodes.push({ id: source, kind: "ref", pos: { x: 0, y: 0 } });
    }
    seen.add(source);
    wanted.push(source);
  }
  const places = trimSlots(wanted);
  const fresh = places.flatMap((source, i) => (source ? [mkEdge(`e-${source}-${target}-${i}`, source, "out", target, `in-ref-${i}`)] : []));
  const current = graph.edges.filter((e) => e.to.node === target && REF_SOCKET_RE.test(e.to.port));
  const same = current.length === fresh.length
    && fresh.every((f) => current.some((e) => e.id === f.id && e.from.node === f.from.node && e.to.port === f.to.port));
  if (same && nodes.length === graph.nodes.length) return graph;
  const kept = graph.edges.filter((e) => !(e.to.node === target && REF_SOCKET_RE.test(e.to.port)));
  return { ...graph, nodes, edges: [...kept, ...fresh] };
}

/**
 * The place list after a prompt reference-socket connect: the always-open
 * socket appends after the last place (an already-wired source keeps its
 * place — a reconnect heals, never reorders); a numbered socket puts the
 * source on that place, filling it when empty or taking it over from the
 * chip there, and a source already wired elsewhere moves (its old place
 * is left empty — nothing shifts), so the result cites the source exactly
 * once. A place past the end appends.
 */
export function promptWiresAfterConnect(slots: readonly PromptRefSlot[], sourceNode: string, slot: number | null): PromptRefSlot[] {
  const source = canonicalNodeId(sourceNode);
  const next = trimSlots([...slots]);
  if (slot === null) return next.includes(source) ? next : [...next, source];
  const old = next.indexOf(source);
  if (old >= 0) next[old] = null;
  if (slot >= 0 && slot < next.length) next[slot] = source;
  else next.push(source);
  return trimSlots(next);
}

/** What one prompt wire change does to the prompt: the graph with the new
 *  places, the places themselves, the text edit, and (for video prompts)
 *  the direct generation sentinels in place order. */
export interface PromptWirePlan {
  graph: Graph;
  slots: PromptRefSlot[];
  /** Brings a prompt text to the new wires: removed chips go from their own
   *  spot, new ones append, a swapped place's chip is rewritten in place. */
  syncText: (text: string) => string;
  /** Direct generation sources wired into the prompt, in place order. */
  genSources: string[];
}

/**
 * The one plan for a prompt reference-wire change (connect, swap onto an
 * occupied place, fill an empty place, detach, edge Delete — from
 * references and generation nodes alike): the caller states the prompt
 * node's new place list and gets back the graph, the chip edit for the
 * prompt text, and the generation sentinels, all from that one list.
 *
 * `refs` names the references (ids → names). A direct generation wire's
 * chip is named for its node (`genRefLabel`: `@[Image node frame]`), so a
 * generator plugged straight into a prompt is cited like any reference.
 */
export function planPromptWireChange(
  graph: Graph,
  targetNode: string,
  nextSlots: readonly (string | null | undefined)[],
  refs: readonly { id: string; name: string }[]
): PromptWirePlan {
  const target = canonicalNodeId(targetNode);
  const before = promptRefSlots(graph, target);
  const nextGraph = withPromptRefWires(graph, target, nextSlots);
  const after = promptRefSlots(nextGraph, target);
  const byId = new Map(refs.map((r) => [r.id, r.name]));
  const nameOf = (source: string | null): string | null => {
    if (!source) return null;
    if (source.startsWith("ref:")) return byId.get(source.slice(4)) ?? null;
    return genRefLabel(source);
  };
  const wanted = after.flatMap((s) => { const n = nameOf(s); return n ? [n] : []; });
  const known = [...refs.map((r) => r.name), ...[...before, ...after].flatMap((s) => (s && !s.startsWith("ref:") ? [nameOf(s)].filter((n): n is string => !!n) : []))];
  // A place that changed hands (and whose old chip left the prompt) is a
  // swap: the new chip is written where the old one stood.
  const replace = new Map<string, string>();
  after.forEach((s, i) => {
    const old = before[i];
    if (!s || !old || s === old || after.includes(old)) return;
    const from = nameOf(old);
    const to = nameOf(s);
    if (from && to) replace.set(from, to);
  });
  return {
    graph: nextGraph,
    slots: after,
    syncText: (text: string) => syncRefTags(text, wanted, known, replace),
    genSources: after.filter((s): s is string => !!s && !s.startsWith("ref:")),
  };
}

/** The direct generation wires into one prompt whose chip
 *  (`@[Image node frame]`, …) is among `chipNames` — the ones a prompt text
 *  still cites. Feeds `reconcilePromptRefEdges`' `genSources`, so deleting
 *  a generator's chip from the text unwires that generator. */
export function citedGenSources(graph: Graph, targetNode: string, chipNames: Iterable<string>): string[] {
  const cited = new Set([...chipNames].map((n) => n.trim().toLowerCase()));
  return promptRefWires(graph, targetNode).filter((s) => !s.startsWith("ref:") && cited.has(genRefLabel(s).toLowerCase()));
}

/** A generator's fixed prompt pipe: the prompt node it reads from and the
 *  stable edge id (mirrors materializeGraph — the runtime add path must emit
 *  the same edge the materializer would). */
function promptPipeFor(genNode: string): { from: string; to: string; id: string } | null {
  if (genNode === "editgen" || genNode.startsWith(EDITGEN_PREFIX)) {
    const id = genNode === "editgen" ? "edit0" : genNode.slice(EDITGEN_PREFIX.length);
    return { from: `${EDITPROMPT_PREFIX}${id}`, to: `${EDITGEN_PREFIX}${id}`, id: `e-ep-edit:${id}` };
  }
  if (genNode === "imagegen") return { from: "composer", to: "imagegen", id: "e-cmp-img" };
  const vidId = parseVideoGenNode(genNode);
  if (vidId) return { from: videoPromptNodeId(vidId), to: videoGenNodeId(vidId), id: videoEdgeId("e-vp-vid", vidId) };
  const evId = parseEditVideoGenNode(genNode);
  if (evId) return { from: editVideoPromptNodeId(evId), to: editVideoGenNodeId(evId), id: editVideoEdgeId("e-evp-ev", evId) };
  return null;
}

/**
 * Ensure a placed generator's fixed prompt pipe edge exists (structural, always
 * present for a placed pair). The materializer emits these for legacy shots;
 * this is the runtime mirror for tools dragged onto the canvas mid-session, so
 * a freshly added node's prompt is connected and its wire can't be re-created
 * by hand (fixed pipes carry no user-mappable connection). No-op when either
 * endpoint node is absent or the edge already exists.
 */
export function ensurePromptPipe(graph: Graph, genNode: string): Graph {
  const pipe = promptPipeFor(canonicalNodeId(genNode));
  if (!pipe) return graph;
  if (!graph.nodes.some((n) => n.id === pipe.from) || !graph.nodes.some((n) => n.id === pipe.to)) return graph;
  if (graph.edges.some((e) => e.id === pipe.id)) return graph;
  // A cross-wired prompt already feeds this generator — never add a second
  // prompt wire over the user's plug.
  if (graph.edges.some((e) => e.to.node === pipe.to && e.to.port === "in-prompt")) return graph;
  return { ...graph, edges: [...graph.edges, mkEdge(pipe.id, pipe.from, "out", pipe.to, "in-prompt")] };
}

/** A prompt consumer that style/brand nodes can plug into. */
export type PromptNodeTarget = "composer" | "videoprompt" | "editvideoprompt" | { editprompt: string } | { videoprompt: string } | { editvideoprompt: string };

/** Canonical prompt-node id for a target. */
export function promptNodeId(target: PromptNodeTarget): string {
  if (typeof target === "string") return target;
  if ("videoprompt" in target) return videoPromptNodeId(target.videoprompt);
  if ("editvideoprompt" in target) return editVideoPromptNodeId(target.editvideoprompt);
  return `editprompt:${target.editprompt}`;
}

/** Stable edge id for a style/brand plug (same scheme the materializer and
 *  connectionToEdge use), per prompt node. */
function plugEdgeId(source: "style" | "brand", target: PromptNodeTarget): string {
  const suffix =
    target === "composer" ? "" :
    target === "videoprompt" ? "-vp" :
    target === "editvideoprompt" ? "-evp" :
    "editprompt" in target ? `-ep:${target.editprompt}` :
    "editvideoprompt" in target ? (target.editvideoprompt === "ev0" ? "-evp" : `-evp:${target.editvideoprompt}`) :
    target.videoprompt === "vid0" ? "-vp" : `-vp:${target.videoprompt}`;
  return `e-${source}${suffix}`;
}

/** Add or remove a style plug edge on one prompt node (idempotent). */
export function setStyleEdge(graph: Graph, target: PromptNodeTarget, attached: boolean): Graph {
  const node = promptNodeId(target);
  const edges = graph.edges.filter((e) => !(e.from.node === "style" && e.to.node === node && e.to.port === "in-style"));
  if (attached) edges.push({ id: plugEdgeId("style", target), from: { node: "style", port: "out" }, to: { node, port: "in-style" } });
  return { ...graph, edges };
}

/** Add or remove a brand plug edge on one prompt node (idempotent). */
export function setBrandEdge(graph: Graph, target: PromptNodeTarget, attached: boolean): Graph {
  const node = promptNodeId(target);
  const edges = graph.edges.filter((e) => !(e.from.node === "brand" && e.to.node === node && e.to.port === "in-brand"));
  if (attached) edges.push({ id: plugEdgeId("brand", target), from: { node: "brand", port: "out" }, to: { node, port: "in-brand" } });
  return { ...graph, edges };
}

/**
 * Repair one prompt node's reference wires in place: every wire keeps its
 * place (socket `in-ref-N`); a collision or a damaged index moves the later
 * wire after the last place, a second wire from the same source is dropped,
 * and each edge id is made canonical (`e-<source>-<target>-<N>`). Places are
 * never renumbered — an empty place left by a removed chip stays empty, so
 * the chips after it keep their places. Every ref-edge mutation funnels
 * through here. Returns the same graph when nothing needs repair.
 */
export function repairPromptRefEdges(graph: Graph, targetNode: string): Graph {
  const target = canonicalNodeId(targetNode);
  const { placed, dropped } = placeRefEdges(graph, target);
  const rewritten = new Map<number, GraphEdge>();
  let changed = dropped.size > 0;
  placed.forEach((entry, i) => {
    if (!entry) return;
    const port = `in-ref-${i}`;
    const id = `e-${entry.edge.from.node}-${target}-${i}`;
    if (entry.edge.to.port !== port || entry.edge.id !== id) changed = true;
    rewritten.set(entry.order, { ...entry.edge, id, to: { ...entry.edge.to, port } });
  });
  if (!changed) return graph;
  return {
    ...graph,
    edges: graph.edges.flatMap((edge, order) => (dropped.has(order) ? [] : [rewritten.get(order) ?? edge])),
  };
}

/**
 * Tag/edge symmetry for one prompt node, text → wires: the prompt's
 * `@[name]` tags (as reference ids) decide which references are wired —
 * deleting a chip empties its place (the chips after it keep theirs),
 * typing a new one wires it after the last place, and moving chips around
 * the text changes no place: a place belongs to its chip, not to the chip's
 * position in the text. Only ref-sourced sockets on THIS prompt node are
 * derived from the text; `in-frame-N` sequence sockets are not `in-ref-N`.
 * Direct generation wires (`imagegen`, `editgen:<id>`, …) keep their
 * places, unless `genSources` is given: then a generation wire not in it
 * (its chip was deleted from the text) empties its place too. With
 * `fillEmptyPlaces`, a newly tagged reference takes the first empty place
 * before going after the last one (no wired chip moves either way). Returns
 * the same graph when already in sync, so callers can skip a redundant save.
 */
export function reconcilePromptRefEdges(
  graph: Graph,
  targetNode: string,
  tagRefIds: Iterable<string>,
  opts?: { genSources?: Iterable<string>; fillEmptyPlaces?: boolean }
): Graph {
  const target = canonicalNodeId(targetNode);
  const wantedRefs: string[] = [];
  for (const id of tagRefIds) {
    const node = `ref:${id}`;
    if (id && !wantedRefs.includes(node)) wantedRefs.push(node);
  }
  const keepGen = opts?.genSources ? new Set([...opts.genSources].map(canonicalNodeId)) : null;
  const next = promptRefSlots(graph, target).map((source) => {
    if (!source) return null;
    if (source.startsWith("ref:")) return wantedRefs.includes(source) ? source : null;
    return keepGen && !keepGen.has(source) ? null : source;
  });
  for (const node of wantedRefs) {
    if (next.includes(node)) continue;
    const gap = opts?.fillEmptyPlaces ? next.indexOf(null) : -1;
    if (gap >= 0) next[gap] = node;
    else next.push(node);
  }
  return withPromptRefWires(graph, target, next);
}

/** Drop one edge by id (disconnect / Delete key). Dropping a reference wire
 *  leaves its place empty; the prompt's other wires keep theirs. */
export function removeGraphEdge(graph: Graph, edgeId: string): Graph {
  const removed = graph.edges.find((e) => e.id === edgeId);
  const next = { ...graph, edges: graph.edges.filter((e) => e.id !== edgeId) };
  return removed && REF_SOCKET_RE.test(removed.to.port) ? repairPromptRefEdges(next, removed.to.node) : next;
}

/** Canvas handle a drag-off disconnect starts from (onConnectEnd fromHandle). */
export interface DetachHandle {
  type: string;
  nodeId: string;
  handleId: string;
}

/**
 * Mirror of onConnectEnd's legacy strips: map a detached input (target)
 * handle to graph edge removals. Only input-socket drags detach — output
 * (source) drags map to nothing so the wire snaps back. Target drags drop
 * the wire on that socket; tween keyframes rebuild positionally. Returns
 * null when the handle maps to no wire (caller still runs the legacy path).
 */
export function graphEdgesForDetach(
  graph: Graph,
  from: DetachHandle,
  ctx: { tweenKeys: string[]; editIds: Set<string>; refNodeIds: Set<string> }
): Graph | null {
  const dropInto = (node: string, port: string): Graph | null => {
    const hit = graph.edges.some((e) => e.to.node === node && e.to.port === port);
    if (!hit) return null;
    const next = { ...graph, edges: graph.edges.filter((e) => !(e.to.node === node && e.to.port === port)) };
    return REF_SOCKET_RE.test(port) ? repairPromptRefEdges(next, node) : next;
  };

  if (from.type !== "target") return null;

  const kind = nodeKindForId(canonicalNodeId(from.nodeId));
  if (kind === "composer" || kind === "videoprompt" || kind === "editprompt" || kind === "editvideoprompt") {
    const node = canonicalNodeId(from.nodeId);
    if (from.handleId === "in-style" || from.handleId === "in-brand" || /^in-ref-\d+$/.test(from.handleId)) {
      return dropInto(node, from.handleId);
    }
    return null;
  }
  if (kind === "videogen" && from.handleId === "in-image") {
    return dropInto(canonicalNodeId(from.nodeId), "in-image");
  }
  if (kind === "editvideo" && from.handleId === "in-video") {
    return dropInto(from.nodeId, "in-video");
  }
  if (from.nodeId === "cameraGrid") {
    if (from.handleId === "in-style" || from.handleId === "in-image" || from.handleId === "in-grid") return dropInto("cameraGrid", from.handleId);
    // Reference sockets are positional and rebuilt from the node's refIds by
    // the caller (applyCameraGridRefs), not dropped edge-by-edge.
    return null;
  }
  if (from.nodeId === "upscale" && from.handleId === "in-image") {
    return dropInto("upscale", "in-image");
  }
  if (kind === "editgen" && from.handleId === "in-image") {
    return dropInto(canonicalNodeId(from.nodeId), "in-image");
  }
  if (from.nodeId === "tween") {
    const m = /^in-tween-(\d+)$/.exec(from.handleId);
    if (!m) return null;
    const idx = Number(m[1]);
    if (idx < 0 || idx >= ctx.tweenKeys.length) return null;
    const next = ctx.tweenKeys.filter((_, i) => i !== idx);
    return applyTweenKeys(graph, next, (k) => tweenKeyToNode(k, ctx.editIds, ctx.refNodeIds));
  }
  if (from.nodeId === "output" && from.handleId === "in-out") {
    return dropInto("output", "in-out");
  }
  return null;
}

/** Rebuild the tween keyframe edges from an ordered key list (positions are ids). */
export function applyTweenKeys(
  graph: Graph,
  keys: string[],
  resolveNode: (keyId: string) => string | null
): Graph {
  const kept = graph.edges.filter((e) => e.to.node !== "tween");
  const fresh: GraphEdge[] = [];
  keys.forEach((keyId, i) => {
    const nodeId = resolveNode(keyId);
    if (nodeId) fresh.push(mkEdge(`e-tween-${i}`, nodeId, "out", "tween", `in-tween-${i}`));
  });
  return { ...graph, edges: [...kept, ...fresh] };
}

/** Rebuild the camera-grid node's reference-socket edges from its ordered ref
 *  ids (positions are slots). Only refs with nodes on the canvas get an edge. */
export function applyCameraGridRefs(graph: Graph, refIds: string[]): Graph {
  const kept = graph.edges.filter((e) => !(e.to.node === "cameraGrid" && REF_SOCKET_RE.test(e.to.port)));
  const fresh: GraphEdge[] = [];
  refIds.forEach((refId, i) => {
    const nodeId = `ref:${refId}`;
    if (graph.nodes.some((n) => n.id === nodeId)) {
      fresh.push(mkEdge(`e-${nodeId}-cameraGrid-${i}`, nodeId, "out", "cameraGrid", `in-ref-${i}`));
    }
  });
  return { ...graph, edges: [...kept, ...fresh] };
}

/**
 * Magic Prompt is tag-authoritative: its `@[name]` citations live in the
 * effective prompt text (`magicPrompts`), not in the stored graph's ref edges,
 * so the canvas shows the tagged ref nodes but no wires. Rebuild the
 * composer's reference-socket edges from the tagged reference ids — adding a
 * ref node for each id — so the graph follows the tags. A wired reference
 * keeps its place and a removed tag empties its place, as on every prompt
 * (`reconcilePromptRefEdges`); a new one takes the first empty place, since
 * Magic rewrites its whole text and its empty places would otherwise pile up
 * rewrite after rewrite. Only ref→composer edges are touched.
 */
export function wireComposerRefs(graph: Graph, refIds: string[]): Graph {
  return reconcilePromptRefEdges(graph, "composer", refIds, { fillEmptyPlaces: true });
}

/**
 * Rebuild a sequence prompt node's member-frame edges from its timeline
 * segments (one structural socket per segment, `in-frame-<i>`), adding each
 * member's locked frame node so the wire resolves. Mirrors `materializeGraph`.
 */
export function applySequenceFrames(graph: Graph, segments: { shotId: string }[]): Graph {
  const promptId = videoPromptNodeId("vid0");
  const kept = graph.edges.filter((e) => !(e.to.node === promptId && FRAME_SOCKET_RE.test(e.to.port)));
  const nodes = [...graph.nodes];
  const have = new Set(nodes.map((n) => n.id));
  const fresh: GraphEdge[] = [];
  (segments ?? []).forEach((seg, i) => {
    if (!seg?.shotId) return;
    const nodeId = `ref:seqframe:${seg.shotId}`;
    if (!have.has(nodeId)) { have.add(nodeId); nodes.push({ id: nodeId, kind: "ref", pos: { x: 0, y: 0 } }); }
    fresh.push(mkEdge(`e-seqframe-${i}`, nodeId, "out", promptId, `in-frame-${i}`));
  });
  return { ...graph, nodes, edges: [...kept, ...fresh] };
}

/** Add a node (no-op when the id already exists). */
export function addGraphNode(graph: Graph, node: GraphNode): Graph {
  if (graph.nodes.some((n) => n.id === node.id)) return graph;
  return { ...graph, nodes: [...graph.nodes, node] };
}

/** Remove a node and every incident edge (node Delete). A prompt node that
 *  lost a reference wire to the removal keeps that place empty; its other
 *  wires keep their places. */
export function removeGraphNode(graph: Graph, nodeId: string): Graph {
  const affected = new Set(
    graph.edges
      .filter((e) => e.from.node === nodeId && REF_SOCKET_RE.test(e.to.port))
      .map((e) => e.to.node)
  );
  let next: Graph = {
    ...graph,
    nodes: graph.nodes.filter((n) => n.id !== nodeId),
    edges: graph.edges.filter((e) => e.from.node !== nodeId && e.to.node !== nodeId),
  };
  for (const target of affected) next = repairPromptRefEdges(next, target);
  return next;
}
