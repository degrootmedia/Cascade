/**
 * The rows of the timeline: which objects and folders are listed, in what
 * order, and what a closed one shows in its single row. The list is the
 * stacking order: what is on top in the list is in front in the picture. An
 * object's children are listed under it and drawn just in front of it.
 */
import type { KeyframeRef } from "./ops.js";
import { parentProblem } from "./parenting.js";
import { is3dElement, type MographElement, type MographSpec, type MographTrack } from "./spec.js";

interface RowPlace {
  /** How far the row is set in: under its folder, under the object it is inside. */
  depth: number;
  /** Rows of the same list can be dragged past each other. null: the row stays where it is. */
  list: string | null;
  /** The objects that move when the row is dragged (what is inside them moves along), front first. */
  layers: string[];
}

export type TimelineRow = RowPlace &
  (
    | { kind: "folder"; name: string; members: MographElement[]; open: boolean }
    | { kind: "object"; el: MographElement; tracks: Array<{ t: MographTrack; i: number }>; open: boolean }
  );

/** What the editor remembers as closed. */
export const folderKey = (name: string): string => `folder:${name}`;
export const objectKey = (id: string): string => `object:${id}`;

export const foldersOf = (spec: MographSpec): string[] => [...new Set(spec.elements.flatMap((e) => (e.folder ? [e.folder] : [])))];

/** Every row that can be closed: each object, however deep inside others it is, and each folder. */
export const rowKeys = (spec: MographSpec): string[] => [...spec.elements.map((e) => objectKey(e.id)), ...foldersOf(spec).map(folderKey)];

/** The outermost object this one is inside, or itself. */
function outermost(spec: MographSpec, id: string): MographElement | undefined {
  const el = spec.elements.find((e) => e.id === id);
  return el?.parent ? outermost(spec, el.parent) : el;
}

/** The folder an object is listed in. What is inside another object is listed under that one. */
export const listedFolder = (spec: MographSpec, id: string): string | undefined => outermost(spec, id)?.folder;

/**
 * Front to back, with what is inside an object under it. 3D objects are behind all 2D ones, whatever their order in
 * the spec, so they come last and stay there. A folder is listed once for each run of neighbours in it: with another
 * object between two of its objects, one row could not say truly what is in front of what.
 */
export function timelineRows(spec: MographSpec, closed: ReadonlySet<string>): TimelineRow[] {
  const out: TimelineRow[] = [];
  const inside = (parent?: string): MographElement[] => spec.elements.filter((e) => e.parent === parent).reverse();
  const object = (el: MographElement, depth: number, list: string): void => {
    const tracks = spec.tracks.map((t, i) => ({ t, i })).filter(({ t }) => t.target === el.id);
    out.push({ kind: "object", el, tracks, open: !closed.has(objectKey(el.id)), depth, list: is3dElement(el) ? null : list, layers: [el.id] });
    inside(el.id).forEach((child) => object(child, depth + 1, objectKey(el.id)));
  };
  const roots = inside();
  for (const layers of [roots.filter((e) => !is3dElement(e)), roots.filter(is3dElement)]) {
    for (let i = 0; i < layers.length; ) {
      const name = layers[i].folder;
      if (!name) {
        object(layers[i++], 0, "");
        continue;
      }
      const run: MographElement[] = [];
      while (layers[i]?.folder === name) run.push(layers[i++]);
      const open = !closed.has(folderKey(name));
      const members = spec.elements.filter((e) => run.includes(outermost(spec, e.id)!));
      out.push({ kind: "folder", name, members, open, depth: 0, list: is3dElement(run[0]) ? null : "", layers: run.map((e) => e.id) });
      if (open) run.forEach((el) => object(el, 1, `${folderKey(name)}:${run[0].id}`));
    }
  }
  return out;
}

/** Where a row is drawn in the list: its whole box, or only its header strip. */
export interface RowRect {
  top: number;
  bottom: number;
}

type Landing = { frontOf: string } | { behind: string };

/**
 * What letting a dragged row go at height `y` does.
 * - `reorder`: it moves among the rows of its own list (as before parenting).
 * - `into`: over the middle half of another object's header strip: it becomes that object's frontmost child.
 * - `out`: at a gap between the rows of a list it is inside of (its parent's, its grandparent's...): it leaves for
 *   that level, at that place, in that list's folder.
 * - `refused`: over the header of something inside it: it cannot go inside itself. Letting go does nothing.
 * - `none`: where it already is.
 * `line` and `depth` place the landing line: at that height, set in as far as the rows it lands among.
 */
export type DropTarget =
  | { kind: "none" }
  | { kind: "reorder"; at: Landing; line: number; depth: number }
  | { kind: "into"; parent: string; row: number }
  | { kind: "out"; parent: string | null; from: string; at: Landing; folder: string | null; line: number; depth: number }
  | { kind: "refused"; reason: string; row: number };

/** The rows of the list `list`, in order. */
const listRows = (rows: TimelineRow[], list: string): number[] => rows.flatMap((r, i) => (r.list === list ? [i] : []));

/** The last row of row `i`'s branch (it and what is listed under it). */
function branchEnd(rows: TimelineRow[], i: number): number {
  let last = i;
  while (rows[last + 1] && rows[last + 1].depth > rows[i].depth) last++;
  return last;
}

/** The parent object of the rows of a list: "object:<id>" lists are inside <id>; the others are at the top level. */
const parentOfList = (list: string): string | null => (list.startsWith("object:") ? list.slice("object:".length) : null);

export function dropTarget(spec: MographSpec, rows: TimelineRow[], boxes: RowRect[], heads: RowRect[], dragged: number, y: number): DropTarget {
  const row = rows[dragged];
  if (!row || row.list === null) return { kind: "none" };
  const el = row.kind === "object" ? row.el : null;
  // Only an object, and not a particle layer, can change parent.
  const movable = !!el && el.type !== "particles";
  const branch = [dragged, branchEnd(rows, dragged)];
  const inBranch = (i: number): boolean => i >= branch[0] && i <= branch[1];

  /** What letting go over the middle of row `i`'s header strip does (null: that row takes nothing, the gaps decide). */
  const aim = (i: number): DropTarget | null => {
    const r = rows[i];
    if (!movable || !heads[i] || r.kind !== "object" || r.list === null || i === dragged || r.el.type === "particles") return null;
    if (r.el.id === el!.parent) return { kind: "none" };
    const problem = parentProblem(spec, el!.id, r.el.id);
    if (inBranch(i)) return { kind: "refused", reason: problem ?? "It cannot go inside itself.", row: i };
    return problem ? null : { kind: "into", parent: r.el.id, row: i };
  };
  /** The middle half of row `i`'s header strip. */
  const middle = (i: number): RowRect => {
    const quarter = (heads[i].bottom - heads[i].top) / 4;
    return { top: heads[i].top + quarter, bottom: heads[i].bottom - quarter };
  };

  // Into another object: the middle half of its header strip.
  for (let i = 0; i < rows.length; i++) {
    const m = heads[i] && middle(i);
    if (!m || y < m.top || y > m.bottom) continue;
    const target = aim(i);
    if (target) return target;
  }

  // Gaps: its own list, and (an object inside others) the lists its parent, its grandparent... are in.
  const lists = [row.list];
  if (movable && el!.parent !== undefined) {
    for (let i = dragged - 1, depth = row.depth; i >= 0 && depth > 0; i--) {
      const r = rows[i];
      if (r.depth >= depth) continue;
      if (r.kind !== "object" || r.list === null) break; // a folder: nothing above it holds the object
      lists.push(r.list);
      depth = r.depth;
      if (r.el.parent === undefined) break;
    }
  }
  type Gap = { y: number; list: string; k: number; depth: number };
  const gaps: Gap[] = lists.flatMap((list) => {
    const peers = listRows(rows, list);
    if (!peers.length) return [];
    const edges = [...peers.map((i) => boxes[i].top), boxes[branchEnd(rows, peers[peers.length - 1])].bottom];
    return edges.map((edgeY, k) => ({ y: edgeY, list, k, depth: rows[peers[0]].depth }));
  });
  if (!gaps.length) return { kind: "none" };
  // The nearest gap. Where the gaps of several lists meet at its height (the end of its own list, its parent's, the
  // top level's gap...), each of them can be reached: the band around that height in which it is the nearest (short
  // of a name's middle, which takes the row inside), as far below the line as above it, is cut into equal slices, one
  // per list, the deepest at the top. Two lists: above the line the deeper, below it the shallower.
  const nearest = gaps.reduce((a, b) => (Math.abs(b.y - y) < Math.abs(a.y - y) ? b : a));
  const meeting = gaps.filter((g) => Math.abs(g.y - nearest.y) <= 0.5).sort((a, b) => b.depth - a.depth);
  let best = meeting[0];
  if (meeting.length > 1) {
    const edge = nearest.y;
    const halfway = gaps.filter((g) => Math.abs(g.y - edge) > 0.5).map((g) => (g.y + edge) / 2);
    const middles = rows.flatMap((_, i) => (aim(i) ? [middle(i)] : []));
    const top = Math.max(...halfway.filter((m) => m < edge), ...middles.filter((m) => m.bottom <= edge).map((m) => m.bottom));
    const bottom = Math.min(...halfway.filter((m) => m > edge), ...middles.filter((m) => m.top >= edge).map((m) => m.top));
    const half = Math.min(edge - top, bottom - edge);
    const slice = half > 0 && Number.isFinite(half) ? Math.floor(((y - edge + half) / (2 * half)) * meeting.length) : y < edge ? 0 : meeting.length - 1;
    best = meeting[Math.min(meeting.length - 1, Math.max(0, slice))];
  }
  const peers = listRows(rows, best.list);
  const above = rows[peers[best.k - 1]]?.layers;
  const at: Landing = above ? { behind: above[above.length - 1] } : { frontOf: rows[peers[0]].layers[0] };
  if (best.list === row.list) {
    const from = peers.indexOf(dragged);
    return best.k === from || best.k === from + 1 ? { kind: "none" } : { kind: "reorder", at, line: best.y, depth: best.depth };
  }
  const folder = best.list.startsWith("folder:") ? (rows[peers[0]].kind === "object" ? ((rows[peers[0]] as { el: MographElement }).el.folder ?? null) : null) : null;
  return { kind: "out", parent: parentOfList(best.list), from: el!.parent!, at, folder, line: best.y, depth: best.depth };
}

/** Every instant at which these objects have a keyframe, with the keyframes at it. */
export function moments(spec: MographSpec, ids: string[]): Array<{ t: number; refs: KeyframeRef[] }> {
  const at = new Map<number, { t: number; refs: KeyframeRef[] }>();
  spec.tracks.forEach((tr, track) => {
    if (!ids.includes(tr.target)) return;
    tr.keyframes.forEach((k, index) => {
      const key = Math.round(k.t);
      (at.get(key) ?? at.set(key, { t: k.t, refs: [] }).get(key)!).refs.push({ track, index });
    });
  });
  return [...at.values()].sort((a, b) => a.t - b.t);
}
