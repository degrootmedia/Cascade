/**
 * Shot-graph types and tween-keyframe helpers (master plan step 03–05).
 *
 * Domain module of `shared/ipc.ts` (step 06 T1); the barrel re-exports
 * everything here, so `../shared/ipc.js` import paths are unchanged.
 *
 * Nodes and edges are the wiring truth; prompt text and the legacy `graph*`
 * flags are only read to materialize the graph once, then never for wiring.
 */

/** A per-node/per-block model-option bag. Values are CLI-ready strings keyed
 *  by canonical flag (e.g. `{ variant: "sunburst", aspect_ratio: "16:9" }`). */
export type GenParams = Record<string, string>;

/** Step 3 node graph: saved canvas state for one shot's graph, so it reopens
 *  the way the user left it. */
export interface GraphLayout {
  /** Node positions keyed by graph node id (ref/composer/style/brand/output). */
  positions?: Record<string, { x: number; y: number }>;
  /** Node sizes keyed by graph node id (the frame output + reference nodes —
   *  the generation nodes size themselves from their content). */
  sizes?: Record<string, { width: number; height: number }>;
  /** Reference nodes collapsed to a name-only tile, keyed by graph node id. */
  collapsed?: Record<string, boolean>;
  /** Edge waypoints (bend points) keyed by edge id, in canvas coordinates.
   *  Layout-only: they route connection lines visually and are never graph
   *  nodes; classic view ignores them. */
  waypoints?: Record<string, { x: number; y: number; id?: string }[]>;
  /** Canvas pan/zoom as last left by the user. */
  viewport?: { x: number; y: number; zoom: number };
  /** Layout-only frames/groups keyed by frame id. */
  frames?: Record<string, GraphFrame>;
  /** Wire rendering style; absent = curved. */
  wireStyle?: "curved" | "straight";
}

/** A named, colored frame around canvas nodes (layout only). */
export interface GraphFrame {
  id: string;
  name: string;
  color: string;
  members: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed?: boolean;
  deactivated?: boolean;
}

/** A partial canvas-state update for the `production:updateGraphLayout`
 *  command. Layout is renderer-owned, so the merge is per-key — two windows
 *  moving different nodes fold together instead of last-write-wins on the
 *  whole object. */
export interface GraphLayoutPatch {
  positions?: Record<string, { x: number; y: number }>;
  sizes?: Record<string, { width: number; height: number }>;
  collapsed?: Record<string, boolean>;
  /** Edge waypoints by edge id. An explicit empty list deletes the entry
   *  (edge deleted, or Tidy clearing all bends). */
  waypoints?: Record<string, { x: number; y: number; id?: string }[]>;
  viewport?: { x: number; y: number; zoom: number };
  /** Frames by id; null deletes the frame. */
  frames?: Record<string, GraphFrame | null>;
  wireStyle?: "curved" | "straight";
  /** Node ids whose positions/sizes/collapsed entries should be dropped
   *  (the node was deleted — absence alone can't express a delete in a
   *  per-key merge). */
  remove?: string[];
}

export type GraphNodeKind =
  | "composer"
  | "style"
  | "brand"
  | "imagegen"
  | "videogen"
  | "editgen"
  | "editvideo"
  | "tween"
  | "ref"
  | "output"
  | "videoprompt"
  | "editprompt"
  | "editvideoprompt"
  | "cameraGrid"
  | "upscale";

/** Media flowing over a connection. Declared on the port — never inferred
 *  from a node label or prompt text. */
export type GraphMedia = "image" | "video" | "audio" | "text" | "number";

export interface GraphPort {
  id: string;
  label: string;
  media: GraphMedia;
}

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  pos: { x: number; y: number };
  /** Per-kind payload the graph owns. Step 03 owns topology + positions only,
   *  so this stays minimal (a ref node's display label); prompts, gens, and
   *  params remain on the shot until steps 04–05 move them — no shadow copies. */
  data?: { label?: string };
}

export interface GraphEdge {
  id: string;
  from: { node: string; port: string };
  to: { node: string; port: string };
}

export interface Graph {
  version: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Set by the one-time flag→graph migration (step 03). */
  migrated?: boolean;
}

/** What feeds a generation node's source input. `imagegen` = the image node's
 *  selected frame, `editgen` = an edit node's selected edit, `ref` = a
 *  reference's artwork, `video` = another video node's selected clip (an
 *  edit-video node's source). */
export type GraphSource =
  | { kind: "imagegen" }
  | { kind: "editgen"; nodeId: string }
  | { kind: "ref"; refId: string }
  | { kind: "video"; nodeId: string };

/** One panel rect on a camera-grid sheet, in normalized [0..1] sheet
 *  coordinates (row-major). Stored generically for any cols x rows grid. */
export interface CameraGridPanel {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The camera-grid node's state (one per shot). It generates a cols x rows
 *  sheet of camera angles (4x4 / 3x3 / 2x2) from a source image (+ optional
 *  references), then lets the user marquee panels out into standalone
 *  references. Its wiring (source image + reference sockets) lives here rather
 *  than in `GraphNode.data`, which owns topology + positions only. */
export interface CameraGridData {
  /** Production-relative path of the grid sheet image. Absent before the
   *  first generation (the node shows a broken-media state + Regenerate CTA). */
  sheetPath?: string;
  /** ISO timestamp of the last sheet write — a generation (main-side) or a
   *  grid-image import (renderer-side). The save merge uses it to decide which
   *  side's `sheetPath` is newer, so a generation landing concurrently can
   *  never revert a just-imported grid image (and vice versa). */
  sheetAt?: string;
  /** Grid geometry (4x4 / 3x3 / 2x2; also settable to match an imported
   *  grid image). The prompt and the export editor's division follow it. */
  cols: number;
  rows: number;
  /** Panel rects in normalized sheet coordinates, row-major. Optional: when
   *  absent the renderer derives them as cols x rows cells. */
  panels?: CameraGridPanel[];
  /** Labels shown on hover / used to name exported references (e.g. "Front").
   *  Absent entries fall back to "Angle N". */
  panelLabels?: string[];
  /** What feeds the source-image socket (`in-image`). Absent = the shot's
   *  current frame, or text-only when neither exists. */
  source?: GraphSource;
  /** What feeds the grid-image socket (`in-grid`): an already-made grid image
   *  to cut panels out of instead of generating one (the manual fallback when
   *  the auto download fails). When set, `sheetPath` points at a copy of that
   *  image written into the references folder. */
  gridSource?: GraphSource;
  /** Reference ids wired into the reference sockets, in socket order. */
  refIds?: string[];
  /** Whether the style node is plugged into the node's style socket
   *  (`in-style`). When set, the shot's effective style is prepended to the
   *  camera-grid prompt (`Style: …`, mirroring every other prompt). */
  styleConnected?: boolean;
  /** The node's own model pick (per-node; wins over the media default). */
  model?: string;
  /** The node's own resolution tier. */
  resolution?: string;
  /** Schema-driven advanced params (keyed by canonical flag). Optional. */
  params?: GenParams;
  /** Proportion (0..0.45) each exported panel is shrunk by on every edge, so
   *  the gutters/borders between generated cells are cropped out. */
  inset?: number;
  /** The prompt/model used, for provenance and the regenerate form's seed. */
  generation?: { provider: string; model: string; prompt: string };
}

/** The node-graph upscale node's state (one per shot). A generator with a
 *  source-image input and an image output: it upscales whatever image feeds
 *  its `in-image` socket (falling back to the shot's current frame) through an
 *  upscale-capable model. Its wiring and picks live here rather than in
 *  `GraphNode.data`, which owns topology + positions only. */
export interface UpscaleData {
  /** What feeds the source-image socket (`in-image`). Absent = the shot's
   *  current frame. */
  source?: GraphSource;
  /** The node's own model pick (an upscale-capable id; wins over the media
   *  default). */
  model?: string;
  /** The node's own resolution tier. */
  resolution?: string;
  /** Schema-driven advanced params (keyed by canonical flag). Optional. */
  params?: GenParams;
  /** Stored upscaled outputs (newest first) + the selected index. */
  gens?: GraphGenItem[];
  genIndex?: number;
  /** The provider/model used, for provenance. */
  generation?: { provider: string; model: string };
}

/** One node-graph edit-image node. A shot may hold several and daisy-chain
 *  them (an edit node's output feeds another's source). The list is the source
 *  of truth; the legacy flat `graphEdit*` fields migrate into `edit0`. */
export interface GraphEditNode {
  /** Stable identity within the shot: "edit0", "edit1", …. */
  id: string;
  /** The node's own edit instructions (its `editprompt` node's text). */
  prompt: string;
  /** Stored edits (newest first) + the selected index. */
  gens?: GraphGenItem[];
  genIndex?: number;
  /** What feeds this node's source input. Absent = the shot's current frame. */
  source?: GraphSource;
  /** Whether the style node is plugged into this node's prompt node. */
  styleConnected?: boolean;
  /** The node's own model/resolution picks (per-node, win over the global
   *  media-default; unset falls back to it). */
  model?: string;
  resolution?: string;
  /** Schema-driven advanced/variant params for this edit node (keyed by
   *  canonical flag). Optional/additive. */
  params?: GenParams;
}

/** One node-graph video-generation node. A shot may hold several; each owns
 *  its motion prompt, clip history, source frame, references, and model picks.
 *  The list is the source of truth; the legacy flat `graphVideo*` fields
 *  migrate into a single `vid0` entry on load. Mirrors `GraphEditNode`.
 *  An `edit`-mode entry is an edit-video node (id `ev0`, `ev1`, …) that rides
 *  the same list machinery; its `source` is a video-node clip or a reference,
 *  absent = the shot's own clip. */
/** The role a `GraphVideoNode` plays: a video-generation node
 *  ("generate"), an edit-video node ("edit"), or a Higgsfield Genjutsu
 *  node ("genjutsu-motion" = Motion Transfer, "genjutsu-swap" = Object
 *  Swap). The three non-generate modes are one family: one source video
 *  in (`in-video`), references via the prompt node, one clip out — they
 *  share the canvas kinds, submit channel, and provider path. Genjutsu
 *  nodes differ only in their locked model pair, an optional prompt, and
 *  the >=1 image-reference requirement. Absent `mode` = "generate". */
export type GraphVideoNodeMode = "generate" | "edit" | "genjutsu-motion" | "genjutsu-swap";

/** The Genjutsu modes (Higgsfield-only edit-family nodes). */
export type GenjutsuMode = "genjutsu-motion" | "genjutsu-swap";

/** True for the edit-family modes (an edit-video or Genjutsu node): the
 *  modes that take a source video instead of a source frame. Every
 *  dispatch that asks `mode === "edit"` but means "a video-edit node"
 *  goes through here, so Genjutsu nodes inherit the whole family
 *  machinery (canvas ids/kinds, source/output wiring, take history). */
export function isVideoEditFamilyMode(mode: GraphVideoNodeMode | undefined): boolean {
  return mode === "edit" || mode === "genjutsu-motion" || mode === "genjutsu-swap";
}

/** True for the two Genjutsu modes. */
export function isGenjutsuMode(mode: GraphVideoNodeMode | undefined): mode is GenjutsuMode {
  return mode === "genjutsu-motion" || mode === "genjutsu-swap";
}

export interface GraphVideoNode {
  /** Stable identity within the shot: "vid0", "vid1", … for generate nodes
   *  "ev0", "ev1", … for edit nodes, "gm0"… / "gs0"… for Genjutsu
   *  Motion Transfer / Object Swap nodes. Absent `mode` = "generate". */
  id: string;
  /** "generate" (default) or "edit" (an edit-video node). */
  mode?: GraphVideoNodeMode;
  /** The node's own motion prompt (its `videoprompt` node's text). */
  prompt: string;
  /** Stored clips (newest first) + the selected index. */
  gens?: GraphGenItem[];
  genIndex?: number;
  /** The node's own model/resolution/length picks (per-node, win over the
   *  global media-default; unset falls back to it). */
  model?: string;
  resolution?: string;
  durationSec?: number;
  /** Schema-driven advanced/variant params for this node (keyed by canonical
   *  flag). Optional/additive. */
  params?: GenParams;
  /** What feeds this node's source input (`in-image` for generate nodes,
   *  `in-video` for edit nodes). Absent = the shot's current frame/clip. */
  source?: GraphSource;
  /** Reference ids feeding this node's extra reference sockets, in order. */
  refIds?: string[];
  /** Whether the style node is plugged into this node's prompt node. */
  styleConnected?: boolean;
  /** Proactive 720p downsample: at submit, oversize (>720p) video
   *  references taking part are swapped to their `<name>_720p` duplicates
   *  (created on first use) for that submission only — the same substitution
   *  the manual 720p retry applies, without waiting for a failure. Ignored
   *  for Genjutsu modes, whose single source clip always uploads as-is. */
  downsampleVideoRefs?: boolean;
}

/** One timed shot segment of a sequence node's timeline. A shot sequence is
 *  ONE generated clip built from its member shots in order; each segment binds
 *  a member shot's frame, a duration, and a prompt. */
export interface SequenceSegment {
  /** The member shot this segment renders; its frame is the segment input. */
  shotId: string;
  /** How many seconds this shot plays (editable; whole seconds, min 1). */
  durationSec: number;
  /** The segment's prompt override. Empty = use the frame's effective prompt
   *  (Magic when on, else the storyboard prompt) — see `sequenceSegmentPrompt`. */
  prompt: string;
}

/** The sequence node's timeline state, stored on `ProductionShot.graphSequence`
 *  (only on a shot sequence's shot-shaped facade). The generator node, take
 *  history, picks, output binding, and edit-video machinery are the ordinary
 *  video-generation node's — this adds the timed multi-shot prompt structure. */
export interface SequenceGraphData {
  /** One segment per member shot, in reading order. */
  segments?: SequenceSegment[];
  /** Which prompt the sequence prompt node shows and submits. Absent =
   *  "scenes" (every sequence made before the toggle). */
  mode?: SequencePromptMode;
  /** The Magic Sequence Prompt's chosen length and when it was last written.
   *  Kept while Scene References shows. */
  magic?: SequenceMagicInfo;
  /** The mode NOT showing: its prompt text and reference wires, put aside by
   *  the toggle and put back when it shows again. The showing mode's content
   *  is always the prompt node itself (vid0's prompt + its `in-ref-N` wires),
   *  so chips, sockets and the @ menu are the ordinary ones. */
  parked?: { scenes?: SequencePromptSlot; magic?: SequencePromptSlot };
}

/** "scenes" = Scene References (the per-scene timeline, one framing image and
 *  prompt per member shot); "magic" = Magic Sequence Prompt (one written prompt
 *  for the whole sequence, scenes separated by timecodes, general references). */
export type SequencePromptMode = "scenes" | "magic";

/** One mode's prompt-node content while the other mode shows. */
export interface SequencePromptSlot {
  /** The prompt node's text (content only, `@[Name]` chips). */
  prompt: string;
  /** Its reference-socket wires by place (index N = socket `in-ref-N`,
   *  `ref:<id>` source nodes); "" is an empty place, kept so the chips
   *  after it keep their places. */
  wires: string[];
  /** The video node's legacy plain reference ids (Scene References only). */
  refIds?: string[];
}

/** The Magic Sequence Prompt's settings. */
export interface SequenceMagicInfo {
  /** The length the prompt was written for, whole seconds. */
  targetSec?: number;
  /** ISO time the prompt was last written. */
  writtenAt?: string;
}

/** What one sequence video run submitted (on its take, and on the receipt of
 *  a job that lands late), so the history says which mode made it. */
export interface SequenceRun {
  mode: SequencePromptMode;
  /** Magic only: the length the prompt was written for. */
  targetSec?: number;
  /** The references uploaded, by name, in upload order. */
  references: string[];
}

/** Canvas node-id prefixes for the per-video-node pair. The first node keeps
 *  the historical bare ids (`videogen` / `videoprompt`) so pre-multi-node
 *  stored graphs and edges stay valid; additional nodes are suffixed
 *  (`videogen:vid1`). */
export const VIDEOGEN_NODE_PREFIX = "videogen:";
export const VIDEOPROMPT_NODE_PREFIX = "videoprompt:";
/** Canvas id for a video-generation node's generator (vid0 = bare legacy id). */
export function videoGenNodeId(nodeId: string): string {
  return nodeId === "vid0" ? "videogen" : `${VIDEOGEN_NODE_PREFIX}${nodeId}`;
}
/** Canvas id for a video-generation node's prompt node (vid0 = bare). */
export function videoPromptNodeId(nodeId: string): string {
  return nodeId === "vid0" ? "videoprompt" : `${VIDEOPROMPT_NODE_PREFIX}${nodeId}`;
}
/** The node id a canvas videogen node refers to (bare "videogen" = vid0). */
export function parseVideoGenNode(id: string): string | null {
  if (id === "videogen") return "vid0";
  return id.startsWith(VIDEOGEN_NODE_PREFIX) ? id.slice(VIDEOGEN_NODE_PREFIX.length) : null;
}
/** The node id a canvas videoprompt node refers to (bare = vid0). */
export function parseVideoPromptNode(id: string): string | null {
  if (id === "videoprompt") return "vid0";
  return id.startsWith(VIDEOPROMPT_NODE_PREFIX) ? id.slice(VIDEOPROMPT_NODE_PREFIX.length) : null;
}

/** The next unused video node id in a node list ("vid0", "vid1", …). */
export function nextVideoNodeId(nodes: { id: string }[]): string {
  let i = 0;
  while (nodes.some((n) => n.id === `vid${i}`)) i++;
  return `vid${i}`;
}

/** Canvas node-id prefixes for the per-edit-video-node pair. The first node
 *  keeps the historical bare ids (`editvideo` / `editvideoprompt`) so
 *  pre-multi-node stored graphs and edges stay valid; additional nodes are
 *  suffixed (`editvideo:ev1`). */
export const EDITVIDEO_NODE_PREFIX = "editvideo:";
export const EDITVIDEOPROMPT_NODE_PREFIX = "editvideoprompt:";
/** Canvas id for an edit-video node's generator (ev0 = bare legacy id). */
export function editVideoGenNodeId(nodeId: string): string {
  return nodeId === "ev0" ? "editvideo" : `${EDITVIDEO_NODE_PREFIX}${nodeId}`;
}
/** Canvas id for an edit-video node's prompt node (ev0 = bare). */
export function editVideoPromptNodeId(nodeId: string): string {
  return nodeId === "ev0" ? "editvideoprompt" : `${EDITVIDEOPROMPT_NODE_PREFIX}${nodeId}`;
}
/** The node id a canvas editvideo node refers to (bare = ev0). */
export function parseEditVideoGenNode(id: string): string | null {
  if (id === "editvideo") return "ev0";
  return id.startsWith(EDITVIDEO_NODE_PREFIX) ? id.slice(EDITVIDEO_NODE_PREFIX.length) : null;
}
/** The node id a canvas editvideoprompt node refers to (bare = ev0). */
export function parseEditVideoPromptNode(id: string): string | null {
  if (id === "editvideoprompt") return "ev0";
  return id.startsWith(EDITVIDEOPROMPT_NODE_PREFIX) ? id.slice(EDITVIDEOPROMPT_NODE_PREFIX.length) : null;
}
/** The next unused edit-video node id in a node list ("ev0", "ev1", …). */
export function nextEditVideoNodeId(nodes: { id: string }[]): string {
  let i = 0;
  while (nodes.some((n) => n.id === `ev${i}`)) i++;
  return `ev${i}`;
}
/** The next unused Genjutsu node id in a node list ("gm0", … for Motion
 *  Transfer, "gs0", … for Object Swap). Canvas ids ride the edit-video
 *  prefixes (`editvideo:gm0` — only `ev0` keeps the bare legacy id). */
export function nextGenjutsuNodeId(nodes: { id: string }[], mode: GenjutsuMode): string {
  const prefix = mode === "genjutsu-motion" ? "gm" : "gs";
  let i = 0;
  while (nodes.some((n) => n.id === `${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

/** The edit-family entries of a video node list (edit-video + Genjutsu). */
export function videoEditFamilyNodes(nodes: GraphVideoNode[] | undefined): GraphVideoNode[] {
  return (nodes ?? []).filter((n) => isVideoEditFamilyMode(n.mode));
}

/** The Genjutsu entries of a video node list, optionally one feature only. */
export function genjutsuNodes(nodes: GraphVideoNode[] | undefined, mode?: GenjutsuMode): GraphVideoNode[] {
  return (nodes ?? []).filter((n) => isGenjutsuMode(n.mode) && (!mode || n.mode === mode));
}

/** The edit-mode entries of a video node list. */
export function editVideoNodes(nodes: GraphVideoNode[] | undefined): GraphVideoNode[] {
  return (nodes ?? []).filter((n) => n.mode === "edit");
}

/** In-betweener keyframe source sentinels that read a generation node's output
 *  instead of a production reference's artwork. They are stored in
 *  `graphTweenRefIds` (and `TweenBlock.startRefId`/`endRefId`) alongside bare
 *  reference ids — a reference id (base36 timestamp + random suffix, see
 *  `store.newId`) can never equal these node ids, so the two are
 *  unambiguous. The image node is structural and always present; each edit
 *  node is addressed as `editgen:<nodeId>` (the bare `"editgen"` is the legacy
 *  single-node form migrated to `editgen:edit0`). */
export const TWEEN_KEY_IMGGEN = "imagegen";
export const TWEEN_KEY_EDITGEN = "editgen";
export const TWEEN_KEY_EDITGEN_PREFIX = "editgen:";

/** The in-betweener keyframe source id for an edit node. */
export function editNodeKeyframe(nodeId: string): string {
  return `${TWEEN_KEY_EDITGEN_PREFIX}${nodeId}`;
}

/** The edit node id a keyframe source refers to, or null. Handles the legacy
 *  bare `"editgen"` as `"edit0"` so pre-migration wiring keeps resolving. */
export function parseEditNodeKeyframe(id: string): string | null {
  if (id === TWEEN_KEY_EDITGEN) return "edit0";
  return id.startsWith(TWEEN_KEY_EDITGEN_PREFIX) ? id.slice(TWEEN_KEY_EDITGEN_PREFIX.length) : null;
}

/** True when an in-betweener keyframe source id refers to a generation node's
 *  output rather than a production reference. */
export function isTweenGenKeyframe(id: string): boolean {
  return id === TWEEN_KEY_IMGGEN || id === TWEEN_KEY_EDITGEN || id.startsWith(TWEEN_KEY_EDITGEN_PREFIX);
}

/** The video node (generate, edit or Genjutsu) behind a direct clip wire: the
 *  source's canvas generator id, `videogen[:<id>]` or `editvideo[:<id>]`. The
 *  first node of each family is written bare on the canvas and prefixed in
 *  older stored graphs (`videogen` / `videogen:vid0`); both give `vid0`, so
 *  compare clip wires through this, never as text. Null for anything else. */
export function parseVideoClipRef(id: string): string | null {
  return (parseVideoGenNode(id) ?? parseEditVideoGenNode(id)) || null;
}

/** True when a direct generation reference is a video node's clip. */
export function isVideoClipRef(id: string): boolean {
  return parseVideoClipRef(id) !== null;
}

/** A video prompt's direct generation reference: a generation node's output
 *  wired into its reference sockets without a saved `CustomRef`. Stored in
 *  `GraphVideoNode.refIds` alongside bare reference ids, as the source node's
 *  id: the in-betweener's picture sentinels (`"imagegen"`,
 *  `"editgen:<nodeId>"`) or a video node's canvas id (`"videogen[:<id>]"`,
 *  `"editvideo[:<id>]"`, see `parseVideoClipRef`). A production reference id
 *  can never equal them, so the two are unambiguous. Resolved at submit time
 *  to the node's selected take (`genRefTakePath`), as an extra reference
 *  rather than the animated frame. */
export function isVideoGenRef(id: string): boolean {
  return isTweenGenKeyframe(id) || isVideoClipRef(id);
}

/** Two direct generation references naming the same source node (a video
 *  node's two spellings count as one). */
export function sameGenRef(a: string, b: string): boolean {
  if (a === b) return true;
  const va = parseVideoClipRef(a);
  if (va !== null) return va === parseVideoClipRef(b);
  const ea = parseEditNodeKeyframe(a);
  return ea !== null && isTweenGenKeyframe(b) && ea === parseEditNodeKeyframe(b);
}

/** What a direct generation reference is called, in the log, as the name
 *  the provider gets, and as its chip in the prompt it is wired into
 *  (`@[Image node frame]`): "Image node frame", "Edit node #2 frame",
 *  "Video node #2 clip", "Edit video node #1 clip", "Genjutsu Motion Transfer
 *  node #1 clip", "Genjutsu Object Swap node #1 clip" (named and numbered as
 *  the node's title on the canvas, so two nodes never share a chip). */
export function genRefLabel(id: string): string {
  if (id === TWEEN_KEY_IMGGEN) return "Image node frame";
  const clipId = parseVideoClipRef(id);
  if (clipId === null) {
    const editId = parseEditNodeKeyframe(id);
    const e = editId ? /(\d+)$/.exec(editId) : null;
    return `Edit node${e ? ` #${Number(e[1]) + 1}` : ""} frame`;
  }
  const n = /(\d+)$/.exec(clipId);
  const kind = parseVideoGenNode(id) !== null ? "Video"
    : /^gm\d+$/.test(clipId) ? "Genjutsu Motion Transfer"
    : /^gs\d+$/.test(clipId) ? "Genjutsu Object Swap"
    : "Edit video";
  return `${kind} node${n ? ` #${Number(n[1]) + 1}` : ""} clip`;
}

/** True for a chip naming a direct generation wire (one of `genRefLabel`'s
 *  names): it stands for the wired node's selected take, never for a saved
 *  reference, so it is never a missing reference. */
export function isGenRefChipName(name: string): boolean {
  return /^(?:image node frame|edit node(?: #\d+)? frame|(?:video|edit video|genjutsu motion transfer|genjutsu object swap) node(?: #\d+)? clip)$/i.test(name.trim());
}

/** The chips of the generators wired straight into a video node's prompt
 *  (its `refIds` sentinels), in wire order: what the storyboard's Generate
 *  video dialog counts as references beside the saved ones. */
export function wiredGenChipNames(refIds: readonly string[] | undefined): string[] {
  return (refIds ?? []).filter(isVideoGenRef).map(genRefLabel);
}

/** The take a direct generation reference sends: the selected take of the
 *  node it names, whichever kind. Undefined when the node is gone or holds no
 *  take (the wire is then not sent, and the submit says so). */
export function genRefTakePath(
  shot: { graphImageGens?: GraphGenItem[]; graphImageGenIndex?: number; graphEditNodes?: GraphEditNode[]; graphVideoNodes?: GraphVideoNode[] },
  id: string
): string | undefined {
  if (id === TWEEN_KEY_IMGGEN) return shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path;
  const editId = isTweenGenKeyframe(id) ? parseEditNodeKeyframe(id) : null;
  if (editId) {
    const node = (shot.graphEditNodes ?? []).find((n) => n.id === editId);
    return node?.gens?.[node.genIndex ?? 0]?.path;
  }
  const videoId = parseVideoClipRef(id);
  if (videoId) {
    const node = (shot.graphVideoNodes ?? []).find((n) => n.id === videoId);
    return node?.gens?.[node.genIndex ?? 0]?.path;
  }
  return undefined;
}

/** One clip a node's direct wires send. */
export interface WiredClip {
  /** The wire's id in the node's `refIds` (the source node's canvas id). */
  refId: string;
  /** What the log and the provider call it ("Video node #2 clip"). */
  name: string;
  /** Workspace-relative path of the source node's selected take. */
  relPath: string;
}

/** The clips a node's direct wires send, in wire order, one per source node.
 *  A wire whose node is gone or holds no take sends nothing and is left out.
 *  Picture wires are not listed: this is the video that will travel. */
export function wiredClips(shot: Parameters<typeof genRefTakePath>[0], refIds: unknown): WiredClip[] {
  if (!Array.isArray(refIds)) return [];
  const out: WiredClip[] = [];
  const seen = new Set<string>();
  for (const id of refIds) {
    if (typeof id !== "string") continue;
    const nodeId = parseVideoClipRef(id);
    if (nodeId === null || seen.has(nodeId)) continue;
    seen.add(nodeId);
    const relPath = genRefTakePath(shot, id);
    if (relPath) out.push({ refId: id, name: genRefLabel(id), relPath });
  }
  return out;
}

/** After nodes are deleted: every video node's `refIds` without the direct
 *  wires that named them (an Edit Image node by its id, a video node by its
 *  id). Node ids are handed out again, lowest free one first, so an id left
 *  behind would send a later node's take with no wire on the canvas. Nodes
 *  that lose nothing are returned as they are. */
export function dropGenRefsOfRemovedNodes(
  nodes: GraphVideoNode[],
  removed: { editIds?: ReadonlySet<string>; videoIds?: ReadonlySet<string> }
): GraphVideoNode[] {
  const gone = (id: string): boolean => {
    const videoId = parseVideoClipRef(id);
    if (videoId !== null) return removed.videoIds?.has(videoId) ?? false;
    if (id === TWEEN_KEY_IMGGEN || !isTweenGenKeyframe(id)) return false;
    const editId = parseEditNodeKeyframe(id);
    return editId !== null && (removed.editIds?.has(editId) ?? false);
  };
  return nodes.map((n) => {
    if (!n.refIds?.some(gone)) return n;
    return { ...n, refIds: n.refIds.filter((id) => !gone(id)) };
  });
}

/** One reference Cascade attached to a draft job: the CLI flag it rode
 *  (`--image-references`, `--start-image`, ...) and, once the provider's
 *  record of the job has been read, the provider's id of that upload. */
export interface DraftMediaInput {
  flag: string;
  uploadId?: string;
}

/** What Cascade sent when a draft was made, kept as sent. A later upgrade is
 *  built from this copy and from nothing else, so an edit to the node, the
 *  frame or the settings after the draft cannot reach the upgrade. */
export interface DraftSubmission {
  /** The provider's own model id (`seedance_2_5`). */
  model: string;
  /** Every flag that is not a reference, in the order sent, values included
   *  (`--prompt`, the text, `--mode`, `omni_reference`, ...). */
  args: string[];
  /** The references, in the order sent. */
  media: DraftMediaInput[];
}

/** Credits of one job: what the provider quoted before it ran, and what its
 *  account history says was taken, when that could be read. */
export interface TakeCredits {
  estimated?: number;
  actual?: number;
}

/** A take that is a draft: a cheap low-resolution clip the provider can
 *  finalize as the same shot at a higher resolution, for a limited time. */
export interface TakeDraft {
  provider: "higgsfield-cli";
  /** The provider's id of the draft job: what an upgrade names. */
  jobId: string;
  /** ISO time the provider made the job. The upgrade window counts from it. */
  createdAt: string;
  /** ISO time the clip was in Cascade. */
  completedAt?: string;
  /** ISO time after which the provider no longer finalizes the draft. */
  expiresAt: string;
  /** Absent on a draft recorded before 2026-12-11: its upgrade is built
   *  from the provider's own record of the job. */
  submitted?: DraftSubmission;
  credits?: TakeCredits;
  /** The final that took this draft's place, once it was upgraded. Present
   *  on the draft kept in the final's `versions`, and on a draft the user
   *  put back. */
  replacedBy?: { path: string; jobId?: string; resolution: string; at: string };
}

/** On a final: the draft it was made from. */
export interface TakeDraftSource {
  jobId: string;
  /** The draft's file, kept in this take's `versions`. */
  path: string;
  /** The resolution the final was asked for. */
  resolution: string;
  credits?: TakeCredits;
}

/** One stored output of a node-graph generation node. */
export interface GraphGenItem {
  /** Workspace-relative path (boards JPEG for frames, videos file for clips). */
  path: string;
  /** The prompt used for this generation. */
  prompt: string;
  /** The model id used ("auto" when Cascade picked). */
  model: string;
  /** ISO timestamp. */
  at: string;
  /** Stable media-registry identity for this take's file (back-filled at
   *  load from the registry entry for `path`). The path stays as
   *  compatibility data; a file move re-points the entry, never the id. */
  mediaId?: string;
  /** Before 2026-12-11 a draft was marked by its job id alone. Read through
   *  `takeDraft` (`shared/draft.ts`), which also understands `draft`. */
  draftJobId?: string;
  /** Present while this take is a draft (Seedance 2.5 at 480p on the
   *  Higgsfield CLI). Absent on ordinary takes and on a final. */
  draft?: TakeDraft;
  /** Present on a final made from a draft. */
  fromDraft?: TakeDraftSource;
  /** The clip's measured picture size, written for drafts and finals. */
  size?: { width: number; height: number };
  /** Other versions of this same take, which share its place in the list:
   *  under a final, the draft it was made from ("Original 480p draft");
   *  under a draft that was put back, its final. Never takes of their own. */
  versions?: GraphGenItem[];
  /** Tagged as a "select": exported with the assembly even when it is not the
   *  shot's active clip. */
  select?: boolean;
  /** Stable take number within its list (T1 = the oldest), given once by
   *  `numberTakeList` and kept when newer takes arrive. Video takes only;
   *  a version kept under a take has none (it shares the take's place). */
  takeNo?: number;
  /** The provider's id of the job that made this take, when it reported one.
   *  It says which of the provider's jobs are in Cascade already, and lets a
   *  take be downloaded again when its file is gone. Absent on imports and on
   *  takes made before 2026-12-10. */
  jobId?: string;
  /** On a shot sequence's take: which prompt mode made it, its length and the
   *  references uploaded. Absent on shots' takes and on older sequence takes. */
  sequence?: SequenceRun;
}

/** One action block on the in-betweener timeline: a start keyframe, an end
 *  keyframe, and the action prompt describing the motion between them. Each
 *  block generates its own clip (start→end interpolation); the selected clips
 *  stitch into the shot's continuous output. History lives on the block so the
 *  per-block dropdown (Keyframes + previous generations) is independent. */
export interface TweenBlock {
  /** Stable identity ("tw0", "tw1", … in keyframe order). */
  id: string;
  /** Keyframe source id of the start keyframe (reference id or a
   *  `TWEEN_KEY_IMGGEN` / `TWEEN_KEY_EDITGEN` sentinel). */
  startRefId: string;
  /** Keyframe source id of the end keyframe (reference id or a
   *  `TWEEN_KEY_IMGGEN` / `TWEEN_KEY_EDITGEN` sentinel). */
  endRefId: string;
  /** Action prompt describing the motion from start to end. */
  prompt: string;
  /** Timeline position of the block start in seconds (1s grid). */
  startSec: number;
  /** Block length in seconds (1–15, 1s grid). */
  durationSec: number;
  /** Generated clips for this block (newest first). */
  gens?: GraphGenItem[];
  /** Selected generation index (0 = newest). Absent = show keyframes. */
  genIndex?: number;
}

/** How a provider's job ended when it withdraws its receipt
 *  (`onPending(null, outcome)`). Absent: the job finished inside its wait and
 *  its result is in hand. `failed`: the vendor reported the job failed or
 *  cancelled, in the vendor's words; there is nothing to fetch. */
export interface ReceiptOutcome {
  failed: string;
}

/** A provider's receipt callback. Called once with the receipt the moment the
 *  vendor accepts the job, and once more with `null` when that job is spent
 *  (finished inside the wait, or reported failed). A job whose wait runs out
 *  is never withdrawn: its receipt is how the result is fetched later. */
export type ReceiptSink<R> = (rec: R | null, outcome?: ReceiptOutcome) => void;

/** One job's receipts: made per job, never shared between two jobs. The
 *  provider's sink exists only inside `run`, so the log always knows whether
 *  the job's own call is still waiting for the result (nothing else fetches
 *  it meanwhile, or it would land twice). */
export interface JobReceipts<R> {
  /** Make the provider call that sends the job, handing it this job's sink.
   *  Settles as the call does. */
  run<T>(call: (onPending: ReceiptSink<R>) => Promise<T>): Promise<T>;
  /** The provider's id of this job, once it reported one. Written on the
   *  take the job makes (`GraphGenItem.jobId`). */
  jobId(): string | undefined;
  /** The provider accepted the job (it may have been charged). */
  submitted(): boolean;
  /** The job was accepted and its result is not in hand: its wait ran out or
   *  broke. The row in the generation log is how it is fetched later. */
  rendering(): boolean;
}

/** Where a reclaimed video clip belongs once its pending job finally
 *  downloads. The provider records the vendor job without knowing which node
 *  asked, so the call site tags the record (`production:recheckVideo` reads it
 *  to apply the clip to the right field/history). */
export type PendingVideoTarget =
  | { kind: "videoPath" }
  /** `replacesTake`: a draft finalize; the fetched clip replaces that draft
   *  take in place, as the live finalize does. */
  | { kind: "videoNode"; sourcePath?: string; nodeId?: string; replacesTake?: string }
  | { kind: "editVideoNode"; sourcePath?: string }
  | { kind: "tween"; blockId: string; replacesTake?: string }
  /** A shot sequence's video node. The job ran against the sequence's anchor
   *  member shot (providers are shot-parameterized), so its receipt sits in
   *  that shot's slot; the clip belongs to the sequence. */
  | { kind: "sequence"; sequenceId: string; nodeId: string; replacesTake?: string; run?: SequenceRun };

/** An async vendor video job that outlived the generating call — the wait
 *  timed out or the finished clip couldn't be downloaded, but the job keeps
 *  rendering server-side. Kept on the shot so the clip can be reclaimed
 *  (recheck + download) instead of paying for a second generation. */
export interface PendingVideoGen {
  /** The async job id to re-poll (OpenArt `creation_get` / CLI `generate get`). */
  historyId?: string;
  /** Direct result URL to re-download when the submission returned one
   *  (no historyId) and the first download failed. */
  url?: string;
  /** The prompt this job was submitted with. */
  prompt: string;
  /** The model id used ("auto" when Cascade picked). */
  model: string;
  /** The resolution the job was submitted at (bills like the original). */
  resolution?: string;
  /** The requested clip length in seconds (bills like the original). */
  durationSec?: number;
  /** Schema-driven options the job was submitted with (bills like the original). */
  params?: Record<string, string | number | boolean | string[]>;
  /** The frame the clip was animated from (provenance for the node output). */
  sourcePath?: string;
  /** Set when the orphaned job was a Seedance draft: its vendor job id, so a
   *  reclaimed clip is recorded as an upgradeable draft take. */
  draftJobId?: string;
  /** On a draft's receipt: what was sent, so a draft that lands late is
   *  recorded like one that landed inside its wait. */
  draftSubmitted?: DraftSubmission;
  /** On an upgrade's receipt: the draft job this job finalizes. The clip
   *  takes that draft's place wherever the draft is by then. */
  finalizesDraft?: string;
  /** The provider's quote for this job when it was sent, when there was one. */
  quotedCredits?: number;
  /** SHA-1 hashes of the submitted reference bytes (source frame + image,
   *  video and audio references). Kept so a recheck excludes an echoed input
   *  the way the submit-time wait did — a video reference comes back in the
   *  creation reply as a valid video URL and must never land as the clip. */
  refHashes?: string[];
  /** Uploaded reference URLs from the submission (same purpose as refHashes). */
  refUrls?: string[];
  /** Where a reclaimed clip belongs. Tagged by the call site (the provider
   *  only knows it generated a clip, not which node asked). */
  target?: PendingVideoTarget;
  /** ISO timestamp of when the job was orphaned. */
  at: string;
}

/** Which node a pending image job belongs to (mirrors PendingVideoTarget). */
export type PendingImageTarget =
  | { kind: "imagegen" }
  | { kind: "editgen"; nodeId: string }
  | { kind: "cameragrid" }
  | { kind: "upscale" };

/** An OpenArt async image job that outlived the generating call — the wait
 *  timed out or the finished image couldn't be downloaded, but the job keeps
 *  rendering server-side. Kept on the shot so the finished frame can be
 *  reclaimed (recheck + download) instead of paying for a second generation. */
export interface PendingImageGen {
  /** The async job id to re-poll (`openart_creation_get`/`wait`). */
  historyId?: string;
  /** Direct result URL to re-download when the submission returned one
   *  (no historyId) and the first download failed. */
  url?: string;
  /** The prompt this job was submitted with. */
  prompt: string;
  /** The model id used ("auto" when Cascade picked). */
  model: string;
  /** The resolution the job was submitted at — kept so a reclaimed frame can be
   *  billed to the ledger exactly as the original generation would have been. */
  resolution?: string;
  /** The aspect ratio the job was submitted at (same purpose as resolution). */
  aspectRatio?: string;
  /** The quality tier the job was submitted at (same purpose as resolution). */
  quality?: string;
  /** Schema-driven options the job was submitted with (same purpose as
   *  resolution) — lets a reclaimed frame bill exactly like the original. */
  params?: Record<string, string | number | boolean | string[]>;
  /** SHA-1 hashes of the submitted reference bytes (style frame + content
   *  refs). Kept so a recheck can exclude an echoed input image attachment
   *  instead of downloading the style frame as the result. */
  refHashes?: string[];
  /** Uploaded reference URLs from the submission. Kept so a recheck can
   *  exclude an echoed reference URL the same way the submit-time wait did. */
  refUrls?: string[];
  /** Where the job was initiated: a reclaimed node-view frame must stay
   *  local on reclaim, exactly as a direct completion would. Absent =
   *  classic (every pre-existing record). */
  surface?: "classic" | "node";
  /** Which node submitted the job, so a reclaimed frame lands on THAT node
   *  (an edit node's frame must not surface on the image node). Tagged by
   *  the call site; absent on pre-existing records (surface routing then). */
  target?: PendingImageTarget;
  /** ISO timestamp of when the job was orphaned. */
  at: string;
}

/** An async workflow job (`generate workflow`) that outlived the
 *  generating call — the wait timed out or a finished result couldn't be
 *  downloaded, but the vendor job keeps running server-side. Kept so the
 *  outputs can be reclaimed (`generate get` + download) instead of
 *  paying for a second run. */
export interface PendingWorkflowGen {
  /** The async job id to re-poll (CLI `generate get`). */
  historyId: string;
  /** First result URL when the job finished but a download failed. */
  url?: string;
  /** Namespaced workflow id (`higgsfield-cli:workflow:<name>`). */
  workflow: string;
  /** Output kind (the workflow's declared type). */
  kind: "image" | "video";
  /** Schema options actually sent (a reclaim bills like the original). */
  params?: Record<string, string | number | boolean | string[]>;
  /** Shot the run belongs to (ledger scoping), when there is one. */
  shotId?: string;
  /** ISO timestamp of when the job was orphaned. */
  at: string;
}