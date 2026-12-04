/**
 * The transform gizmo's arithmetic: a pointer drag on the preview becomes a
 * change to an element's x/y, scale or rotate in the spec. No DOM here, so it
 * is tested directly; the overlay component only feeds it pointer positions.
 *
 * A change lands where the property lives: on a keyframe at the playhead when
 * a track animates it, otherwise on the element's static value (setPropAt).
 */
import { setPropAt, valueAt } from "./ops.js";
import { ELEMENT_PROPS, type MographSpec } from "./spec.js";

export type GizmoMode = "move" | "scale" | "rotate";

export interface Point {
  x: number;
  y: number;
}

/** What is fixed for the length of one drag. */
export interface GizmoDrag {
  mode: GizmoMode;
  id: string;
  /** Where the pointer went down, in stage pixels. */
  from: Point;
  /** The point scaling and turning are measured around (the box's centre), in stage pixels. */
  pivot: Point;
  /** Stage pixels to the element's own parent space: [a, b, c, d] of a 2x2 matrix (identity for a top-level element). */
  toLocal: [number, number, number, number];
  /** The element's values when the drag began. */
  start: { x: number; y: number; scale: number; rotate: number };
}

export const IDENTITY: GizmoDrag["toLocal"] = [1, 0, 0, 1];
export const MIN_SCALE = 0.05;

const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Which gizmo handles an element supports (3D elements have none: they are placed in scene units). */
export function gizmoModes(spec: MographSpec, id: string): GizmoMode[] {
  const el = spec.elements.find((e) => e.id === id);
  const props = el ? ELEMENT_PROPS[el.type] : undefined;
  if (!el || !props || el.type === "mesh" || el.type === "light" || el.type === "camera") return [];
  const out: GizmoMode[] = [];
  if (props.x && props.y) out.push("move");
  if (props.scale) out.push("scale");
  if (props.rotate) out.push("rotate");
  return out;
}

export function beginDrag(spec: MographSpec, id: string, mode: GizmoMode, from: Point, box: { x: number; y: number; w: number; h: number }, ms: number, toLocal: GizmoDrag["toLocal"] = IDENTITY): GizmoDrag {
  return {
    mode,
    id,
    from,
    pivot: { x: box.x + box.w / 2, y: box.y + box.h / 2 },
    toLocal,
    start: {
      x: num(valueAt(spec, id, "x", ms), 0),
      y: num(valueAt(spec, id, "y", ms), 0),
      scale: num(valueAt(spec, id, "scale", ms), 1),
      rotate: num(valueAt(spec, id, "rotate", ms), 0),
    },
  };
}

const angleOf = (p: Point, pivot: Point): number => (Math.atan2(p.y - pivot.y, p.x - pivot.x) * 180) / Math.PI;

/** The values a drag has reached with the pointer at `to`. `snap` (Shift) turns in 15 degree steps and moves along one axis. */
export function dragValues(drag: GizmoDrag, to: Point, snap = false): Partial<GizmoDrag["start"]> {
  if (drag.mode === "move") {
    let dx = to.x - drag.from.x;
    let dy = to.y - drag.from.y;
    if (snap) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    const [a, b, c, d] = drag.toLocal;
    return { x: Math.round(drag.start.x + a * dx + c * dy), y: Math.round(drag.start.y + b * dx + d * dy) };
  }
  if (drag.mode === "scale") {
    const d0 = Math.hypot(drag.from.x - drag.pivot.x, drag.from.y - drag.pivot.y);
    const d1 = Math.hypot(to.x - drag.pivot.x, to.y - drag.pivot.y);
    if (d0 < 1) return {};
    return { scale: Math.max(MIN_SCALE, Math.round(((drag.start.scale * d1) / d0) * 100) / 100) };
  }
  let turn = angleOf(to, drag.pivot) - angleOf(drag.from, drag.pivot);
  if (turn > 180) turn -= 360;
  if (turn < -180) turn += 360;
  const rotate = drag.start.rotate + turn;
  return { rotate: snap ? Math.round(rotate / 15) * 15 : Math.round(rotate) };
}

/** The spec with a drag's values applied at an instant. Unchanged values write nothing. */
export function applyDrag(spec: MographSpec, drag: GizmoDrag, to: Point, ms: number, snap = false): MographSpec {
  let next = spec;
  for (const [property, value] of Object.entries(dragValues(drag, to, snap))) {
    if (value === undefined || value === num(valueAt(next, drag.id, property, ms), NaN)) continue;
    next = setPropAt(next, drag.id, property, value, ms);
  }
  return next;
}
