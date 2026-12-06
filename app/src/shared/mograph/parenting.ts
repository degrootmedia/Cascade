/**
 * Parenting: an object moves, turns and scales with the object it names as its `parent`, and is hidden and trimmed
 * with it; a `group` parent also passes on its opacity, blur and clip (spec.ts, `parentKindError`). In 2D a child's
 * (0,0) is its parent's top-left corner before the parent turns or scales; in 3D, the parent's middle.
 *
 * Pure. What may be whose parent, and how to change a parent without the object jumping: the stage, which knows
 * where everything is drawn, gives the frames (where the old and the new parent's space lie on the stage at the
 * playhead); this turns the object's values and keyframes into the new space (`keepInPlace`). After Effects does
 * the same: exact at that instant, and at every instant when the parents do not move; animated values follow along.
 */
import { tweenTargets } from "./gsap-block.js";
import { findTrack, frameMs, sampleTrack } from "./ops.js";
import { ELEMENT_PROPS, is3dElement, parentKindError, staticValue, type Keyframe, type MographElement, type MographSpec, type MographTrack, type PropValue } from "./spec.js";

/**
 * Where a space lies on the stage. 2D: [a, b, c, d, e, f] as a DOMMatrix (x' = a·x + c·y + e, y' = b·x + d·y + f), in
 * stage pixels. 3D: the 16 numbers of a three.js Matrix4, column by column, in scene units.
 */
export type Frame = number[];

/** What `keepInPlace` needs to know from the stage, for one object. */
export interface Keep {
  /** The space of the parent it has now (the stage for none). */
  from: Frame;
  /** The space of the parent it gets. */
  to: Frame;
  /** The playhead, in ms: where it must be exactly where it was, also when keyframes are mixed. */
  at?: number;
  /** 2D: the point it turns and scales about, in its own box (its `origin`), in pixels, at the playhead. */
  origin?: [number, number];
  /** 2D, for a box whose size is animated: that point, [t, x, y], at each instant `originTimes` gives. */
  origins?: Array<[number, number, number]>;
}

/** What could not be kept exactly, for the notice. */
export interface KeepNotes {
  /** Right at its keyframes and at the playhead, but between keyframes it may move a little differently. */
  between: boolean;
  /** Not right even at the playhead: its new parent stretches it unevenly while it is turned, or mirrors it. */
  inexact: boolean;
  /** Keyframes were added (a turned parent mixes x and y). */
  added: boolean;
  /** GSAP tweens move it: their values are not converted. */
  gsap: boolean;
}

/** The objects `id` is inside, nearest first. */
export function ancestorsOf(spec: MographSpec, id: string): MographElement[] {
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const out: MographElement[] = [];
  for (let p = byId.get(byId.get(id)?.parent ?? ""); p && !out.includes(p); p = byId.get(p.parent ?? "")) out.push(p);
  return out;
}

const label = (el: MographElement): string => `"${el.name ?? el.id}"`;

/** Why `childId` cannot have `parentId` as its parent, said for a person; null when it can. None (`null`) always can. */
export function parentProblem(spec: MographSpec, childId: string, parentId: string | null): string | null {
  if (parentId === null) return null;
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const child = byId.get(childId);
  const parent = byId.get(parentId);
  if (!child || !parent) return "That object is no longer in the video.";
  if (child === parent) return `Can't put ${label(child)} inside itself.`;
  if (child.type === "particles") return "A particle layer cannot be put inside another object.";
  if (ancestorsOf(spec, parentId).includes(child)) return `Can't put ${label(child)} inside ${label(parent)}: ${label(parent)} is already inside ${label(child)}.`;
  if (parent.type === "particles") return "A particle layer cannot hold other objects.";
  if (is3dElement(child) !== is3dElement(parent)) return is3dElement(child) ? "A 3D object can only be put inside a 3D shape or model." : "A 2D object can only be put inside another 2D object.";
  return parentKindError(child, parent);
}

// ---- 2D ---------------------------------------------------------------------------------------------------------

const EPS = 1e-6;
const near = (a: number, b: number, tol = EPS): boolean => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

function invert2(m: Frame): Frame | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < EPS) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** m·n: n first, then m. */
const times2 = (m: Frame, n: Frame): Frame => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** A space that maps nowhere (a parent scaled to 0): nothing can be kept in it. */
export const singular = (m: Frame): boolean => (m.length === 16 ? invert3(m) === null : invert2(m) === null);

/**
 * 2D: the space an element gives its children, inside the space `outer` it is in: its CSS transform about the point
 * the browser resolved its origin to. (A group's children are in its box; another element's are in a holder that
 * copies those two values.)
 */
export function spaceWithin(outer: Frame, transform: Frame, origin: [number, number]): Frame {
  const [ox, oy] = origin;
  return times2(outer, times2([1, 0, 0, 1, ox, oy], times2(transform, [1, 0, 0, 1, -ox, -oy])));
}

/** What makes a 2D box larger or smaller, and so moves a point it turns about that is not its top-left corner. */
const BOX_SIZE = ["width", "height", "fontSize", "letterSpacing"];

/**
 * 2D: the instants at which the stage says where object `id`'s origin is (`Keep.origins`), when its size has
 * keyframes: every keyframe of its place and size, and the playhead. null when its size is not animated: the
 * origin at the playhead is then the origin at every instant.
 */
export function originTimes(spec: MographSpec, id: string, playhead: number): number[] | null {
  const track = (p: string): MographTrack | undefined => spec.tracks[ownTrack(spec, id, p)];
  if (!BOX_SIZE.some((p) => track(p))) return null;
  return [...new Set([playhead, ...["x", "y", ...BOX_SIZE].flatMap((p) => track(p)?.keyframes.map((k) => k.t) ?? [])])].sort((a, b) => a - b);
}

// ---- 3D ---------------------------------------------------------------------------------------------------------

/** Column-major 4x4 affine inverse (three.js order), or null when it maps nowhere. */
function invert3(m: Frame): Frame | null {
  const [a, b, c, , d, e, f, , g, h, i, , tx, ty, tz] = m;
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
  if (!Number.isFinite(det) || Math.abs(det) < EPS) return null;
  // Rows of the inverse 3x3 (as columns of the original's cofactors).
  const r = [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
  // r is column-major: r[0..2] is column 0.
  const ntx = -(r[0] * tx + r[3] * ty + r[6] * tz);
  const nty = -(r[1] * tx + r[4] * ty + r[7] * tz);
  const ntz = -(r[2] * tx + r[5] * ty + r[8] * tz);
  return [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, ntx, nty, ntz, 1];
}

const times3 = (m: Frame, n: Frame): Frame => {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) out[col * 4 + row] += m[k * 4 + row] * n[col * 4 + k];
  return out;
};

const RAD = Math.PI / 180;

/** Rows of the rotation three.js makes from Euler angles in degrees, order XYZ. */
export function eulerMatrix(rx: number, ry: number, rz: number): number[][] {
  const [a, b, c, d, e, f] = [Math.cos(rx * RAD), Math.sin(rx * RAD), Math.cos(ry * RAD), Math.sin(ry * RAD), Math.cos(rz * RAD), Math.sin(rz * RAD)];
  const [ae, af, be, bf] = [a * e, a * f, b * e, b * f];
  return [
    [c * e, -c * f, d],
    [af + be * d, ae - bf * d, -b * c],
    [bf - ae * d, be + af * d, a * c],
  ];
}

/** Euler angles in degrees (order XYZ) of a rotation given by its rows, as three.js reads them. */
export function matrixEuler(m: number[][]): [number, number, number] {
  const y = Math.asin(Math.min(1, Math.max(-1, m[0][2])));
  const [x, z] = Math.abs(m[0][2]) < 0.9999999 ? [Math.atan2(-m[1][2], m[2][2]), Math.atan2(-m[0][1], m[0][0])] : [Math.atan2(m[2][1], m[1][1]), 0];
  return [x / RAD, y / RAD, z / RAD];
}

/** The same angle, turned by whole turns to lie nearest `to`: keyframes then still turn the short way. */
const unwrap = (deg: number, to: number): number => deg + 360 * Math.round((to - deg) / 360);

/** The same angle, from -180 to 180. */
const wrap = (deg: number): number => deg - 360 * Math.round(deg / 360);

/** Rows of p·q (q first, then p). */
const rowsTimes = (p: number[][], q: number[][]): number[][] => p.map((row) => [0, 1, 2].map((j) => row[0] * q[0][j] + row[1] * q[1][j] + row[2] * q[2][j]));

/** How far apart two turns are, in degrees. */
function turnBetween(p: number[][], q: number[][]): number {
  const trace = p.reduce((sum, row, i) => sum + row[0] * q[i][0] + row[1] * q[i][1] + row[2] * q[i][2], 0);
  return Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) / RAD;
}

/**
 * Euler angles (order XYZ) of a turn given by its rows, the ones nearest `toward`, angle by angle. Every turn has two
 * sets of angles, (x, y, z) and (x + 180, 180 − y, z + 180), each also by whole turns more or less: the set nearest
 * is kept. At y = ±90 only x + z (or x − z) shows: what is left over is split evenly between them.
 */
function eulerNear(m: number[][], toward: number[]): number[] {
  const [x, y, z] = matrixEuler(m);
  if (Math.abs(m[0][2]) >= 0.9999999) {
    const sign = Math.sign(m[0][2]);
    const rest = wrap(x - (toward[0] + sign * toward[2]));
    return [toward[0] + rest / 2, unwrap(y, toward[1]), toward[2] + (sign * rest) / 2];
  }
  const sets = [
    [x, y, z],
    [x + 180, 180 - y, z + 180],
  ].map((set) => set.map((v, i) => unwrap(v, toward[i])));
  const off = (set: number[]): number => set.reduce((sum, v, i) => sum + Math.abs(v - toward[i]), 0);
  return off(sets[1]) < off(sets[0]) ? sets[1] : sets[0];
}

/** A turn given by its rows as a turn about one axis (0: X, 1: Y, 2: Z) by an angle in degrees; null when it turns about no single axis. */
function axisTurn(m: number[][]): [number, number] | null {
  const angles = [Math.atan2(m[2][1], m[1][1]), Math.atan2(m[0][2], m[0][0]), Math.atan2(m[1][0], m[0][0])].map((a) => a / RAD);
  for (let axis = 0; axis < 3; axis++) {
    const [rx, ry, rz] = [0, 1, 2].map((i) => (i === axis ? angles[axis] : 0));
    if (eulerMatrix(rx, ry, rz).every((row, i) => row.every((v, j) => near(v, m[i][j])))) return [axis, angles[axis]];
  }
  return null;
}

// ---- converting an object's values ----------------------------------------------------------------------------

/** The tracks of the object itself (not of an html part, nor per unit of a split text). */
const ownTrack = (spec: MographSpec, id: string, property: string): number => findTrack(spec, id, property);

function valueOf(spec: MographSpec, el: MographElement, property: string, t: number): number {
  const i = ownTrack(spec, el.id, property);
  const v = i >= 0 ? sampleTrack(spec.tracks[i], t) : staticValue(el, property);
  return typeof v === "number" ? v : 0;
}

/** Map one property's static value and keyframe values. */
function mapProp(spec: MographSpec, id: string, property: string, fn: (v: number) => number): MographSpec {
  const el = spec.elements.find((e) => e.id === id)!;
  if (!ELEMENT_PROPS[el.type][property]) return spec;
  const i = ownTrack(spec, id, property);
  const num = (v: PropValue): PropValue => (typeof v === "number" ? round(fn(v)) : v);
  const had = el.props?.[property];
  const next = had !== undefined || i < 0 ? num(staticValue(el, property)) : undefined;
  const elements = next === undefined ? spec.elements : spec.elements.map((e) => (e.id === id ? { ...e, props: { ...e.props, [property]: next } } : e));
  const tracks = i < 0 ? spec.tracks : spec.tracks.map((t, j) => (j === i ? { ...t, keyframes: t.keyframes.map((k) => ({ ...k, value: num(k.value) })) } : t));
  return { ...spec, elements, tracks };
}

/** Values that come out of the maths with float dust (12.000000000001) are kept short. */
const round = (v: number): number => Math.round(v * 1e6) / 1e6;

/**
 * Several properties that mix (x and y under a turned parent): their keyframes are put at the times any of them has
 * one, each worked out from all of them, at that instant. `more.timing`: other properties whose keyframes count too
 * (the size of a box, which moves the point it turns about). `added`: keyframes were added. `exact`: the tracks
 * there were already had keyframes at the same times with the same eases, so a mix that is linear (a place) is right
 * between keyframes too; when not, keyframes also go at `more.extra` (the playhead) between them, to be right there.
 */
function mapTogether(
  spec: MographSpec,
  id: string,
  props: string[],
  fn: (values: number[], t: number) => number[],
  more: { timing?: string[]; extra?: number[] } = {}
): { spec: MographSpec; added: boolean; exact: boolean } {
  const el = spec.elements.find((e) => e.id === id)!;
  const used = props.filter((p) => ELEMENT_PROPS[el.type][p]);
  const tracks = [...used, ...(more.timing ?? [])].map((p) => ownTrack(spec, id, p)).filter((i) => i >= 0);
  let times = [...new Set(tracks.flatMap((i) => spec.tracks[i].keyframes.map((k) => k.t)))].sort((a, b) => a - b);
  if (!times.length) {
    // Nothing animated: the static values only.
    const statics = fn(used.map((p) => valueOf(spec, el, p, 0)), 0);
    const props2: Record<string, PropValue> = { ...el.props };
    used.forEach((p, n) => (props2[p] = round(statics[n])));
    return { spec: { ...spec, elements: spec.elements.map((e) => (e.id === id ? propsOf(e, props2) : e)) }, added: false, exact: true };
  }
  const sameEase = (x: Keyframe["ease"], y: Keyframe["ease"]): boolean => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  const first = spec.tracks[tracks[0]].keyframes;
  const exact = tracks.every((i) => spec.tracks[i].keyframes.length === times.length && spec.tracks[i].keyframes.every((k, j) => k.t === times[j] && sameEase(k.ease, first[j].ease)));
  if (!exact && more.extra) {
    const [start, end] = [times[0], times[times.length - 1]];
    const inside = more.extra.filter((t) => t > start && t < end && !times.some((k) => Math.abs(k - t) < 1e-3));
    times = [...new Set([...times, ...inside])].sort((a, b) => a - b);
  }
  const easeAt = (t: number): Keyframe["ease"] => {
    for (const i of tracks) {
      const k = spec.tracks[i].keyframes.find((kf) => kf.t === t);
      if (k) return k.ease;
    }
    return undefined;
  };
  const keys = times.map((t) => ({ t, values: fn(used.map((p) => valueOf(spec, el, p, t)), t), ease: easeAt(t) }));
  return { ...setKeys(spec, id, used, keys), exact };
}

/**
 * Give the object's `props` these keyframes (a track is made for one that has none), values in the order of
 * `props`; no ease is linear. `added`: keyframes were added.
 */
function setKeys(spec: MographSpec, id: string, props: string[], keys: Array<{ t: number; values: number[]; ease?: Keyframe["ease"] }>): { spec: MographSpec; added: boolean } {
  const el = spec.elements.find((e) => e.id === id)!;
  const rest: Record<string, PropValue> = { ...el.props };
  let added = false;
  let tracks = [...spec.tracks];
  props.forEach((p, n) => {
    const keyframes: Keyframe[] = keys.map(({ t, values, ease }) => ({ t, value: round(values[n]), ...(ease !== undefined ? { ease } : {}) }));
    const i = ownTrack(spec, id, p);
    if (i >= 0) {
      if (keyframes.length > tracks[i].keyframes.length) added = true;
      tracks[i] = { ...tracks[i], keyframes };
    } else {
      added = true;
      tracks = [...tracks, { target: id, property: p, keyframes } satisfies MographTrack];
    }
    // A track holds its first value before its first keyframe: a static value would only be ignored now.
    delete rest[p];
  });
  return { spec: { ...spec, tracks, elements: spec.elements.map((e) => (e.id === id ? propsOf(e, rest) : e)) }, added };
}

/** The element with these props (none at all: no `props` key). */
function propsOf(el: MographElement, props: Record<string, PropValue>): MographElement {
  const { props: _old, ...rest } = el;
  return Object.keys(props).length ? { ...rest, props } : rest;
}

const TRANSFORM_VARS = ["x", "y", "z", "rotate", "rotation", "rotX", "rotY", "rotZ", "scale", "scaleX", "scaleY", "scaleZ", "motionPath"];

/** GSAP tweens that move, turn or scale the object (their values are left as they are). */
function movedByGsap(spec: MographSpec, id: string): boolean {
  return (spec.gsap?.tweens ?? []).some((tw) => !tw.split && !tw.part && tweenTargets(tw).includes(id) && [tw.to, tw.from].some((v) => v && TRANSFORM_VARS.some((k) => k in v)));
}

/**
 * Turn the values of object `id` from the space `keep.from` into `keep.to`, so that at the playhead it is drawn
 * exactly where it was: C = to⁻¹ · from, applied to its place, turn and scale, static and keyframed.
 */
export function keepInPlace(spec: MographSpec, id: string, keep: Keep): { spec: MographSpec; notes: KeepNotes } {
  const el = spec.elements.find((e) => e.id === id);
  const notes: KeepNotes = { between: false, inexact: false, added: false, gsap: false };
  // (A space that maps nowhere cannot be kept: the caller says so. The same space twice: nothing to do.)
  if (!el || singular(keep.from) || singular(keep.to) || keep.from.every((v, i) => near(v, keep.to[i]))) return { spec, notes };
  notes.gsap = movedByGsap(spec, id);
  return is3dElement(el) ? keep3d(spec, el, keep, notes) : keep2d(spec, el, keep, notes);
}

function keep2d(spec: MographSpec, el: MographElement, keep: Keep, notes: KeepNotes): { spec: MographSpec; notes: KeepNotes } {
  const inv = invert2(keep.to);
  if (!inv) return { spec, notes };
  const [a, b, c, d, e, f] = times2(inv, keep.from);
  const [ox, oy] = keep.origin ?? [0, 0];
  const id = el.id;
  let s = spec;
  // Its place: p' = Cl·p + ct + (Cl − I)·o (the origin it turns about moves with it).
  const tx = e + (a - 1) * ox + c * oy;
  const ty = f + b * ox + (d - 1) * oy;
  const origins = keep.origins ?? [];
  const sizeMovesOrigin = origins.some(([, x, y]) => Math.abs(x - ox) > 0.01 || Math.abs(y - oy) > 0.01);
  const onlyMoved = near(a, 1) && near(b, 0) && near(c, 0) && near(d, 1);
  if (sizeMovesOrigin && !onlyMoved) {
    // Its box grows or shrinks, and the origin with it: x and y are worked out with the origin where it is at each
    // instant the stage said, at every keyframe of its place and size.
    const originAt = (t: number): number[] => origins.reduce((best, o) => (Math.abs(o[0] - t) < Math.abs(best[0] - t) ? o : best)).slice(1);
    const r = mapTogether(
      s,
      id,
      ["x", "y"],
      ([x, y], t) => {
        const [px, py] = originAt(t);
        return [a * x + c * y + e + (a - 1) * px + c * py, b * x + d * y + f + b * px + (d - 1) * py];
      },
      { timing: BOX_SIZE, extra: [...origins.map(([t]) => t), ...atPlayhead(keep)] }
    );
    s = r.spec;
    if (r.added) notes.added = true;
    if (!r.exact) notes.between = true;
  } else if (near(b, 0) && near(c, 0)) {
    s = mapProp(s, id, "x", (x) => a * x + tx);
    s = mapProp(s, id, "y", (y) => d * y + ty);
  } else {
    const r = mapTogether(s, id, ["x", "y"], ([x, y]) => [a * x + c * y + tx, b * x + d * y + ty], { extra: atPlayhead(keep) });
    s = r.spec;
    if (r.added) notes.added = true;
    if (!r.exact) notes.between = true;
  }
  // Its turn and scale: Cl = R(φ)·[[kx, shear], [0, ky]].
  const kx = Math.hypot(a, b);
  const ky = (a * d - b * c) / kx;
  const shear = (a * c + b * d) / kx;
  const phi = Math.atan2(b, a) / RAD;
  const mirror = ky < 0;
  if (!near(phi, 0) || mirror) s = mapProp(s, id, "rotate", (r) => (mirror ? phi - r : r + phi));
  const turned = valueOf(spec, el, "rotate", 0) !== 0 || ownTrack(spec, id, "rotate") >= 0;
  const stretchable = !!ELEMENT_PROPS[el.type].scaleX;
  // What cannot follow its new parent is not right even at the playhead.
  if (near(kx, Math.abs(ky)) && near(shear, 0, 1e-6)) {
    if (!near(kx, 1)) s = mapProp(s, id, "scale", (v) => v * kx);
    if (mirror) {
      if (stretchable) s = mapProp(s, id, "scaleY", (v) => -v);
      else notes.inexact = true;
    }
  } else if (stretchable) {
    s = mapProp(s, id, "scaleX", (v) => v * kx);
    s = mapProp(s, id, "scaleY", (v) => v * ky);
    if (turned || !near(shear, 0, 1e-6)) notes.inexact = true;
  } else {
    s = mapProp(s, id, "scale", (v) => v * Math.sqrt(Math.abs(kx * ky)));
    notes.inexact = true;
  }
  return { spec: s, notes };
}

function keep3d(spec: MographSpec, el: MographElement, keep: Keep, notes: KeepNotes): { spec: MographSpec; notes: KeepNotes } {
  const inv = invert3(keep.to);
  if (!inv) return { spec, notes };
  const m = times3(inv, keep.from);
  // Rows of the linear part, and the translation.
  const L = [
    [m[0], m[4], m[8]],
    [m[1], m[5], m[9]],
    [m[2], m[6], m[10]],
  ];
  const [tx, ty, tz] = [m[12], m[13], m[14]];
  const k = [0, 1, 2].map((col) => Math.hypot(L[0][col], L[1][col], L[2][col]));
  // Its turn. Stretched unevenly while turned, the space's axes are not square to each other and no turn matches it:
  // the nearest one is taken (and the notice says so, below).
  const R = nearestTurn(L.map((row) => row.map((v, col) => v / k[col])));
  const unturned = R.every((row, i) => row.every((v, j) => near(v, i === j ? 1 : 0)));
  // A space seen in a mirror has no turn that matches it (only a negative scale would).
  const det = R[0][0] * (R[1][1] * R[2][2] - R[1][2] * R[2][1]) - R[0][1] * (R[1][0] * R[2][2] - R[1][2] * R[2][0]) + R[0][2] * (R[1][0] * R[2][1] - R[1][1] * R[2][0]);
  if (det < 0) notes.inexact = true;
  const id = el.id;
  let s = spec;
  if (unturned) {
    s = mapProp(s, id, "x", (x) => L[0][0] * x + tx);
    s = mapProp(s, id, "y", (y) => L[1][1] * y + ty);
    s = mapProp(s, id, "z", (z) => L[2][2] * z + tz);
  } else {
    const r = mapTogether(s, id, ["x", "y", "z"], ([x, y, z]) => [0, 1, 2].map((i) => L[i][0] * x + L[i][1] * y + L[i][2] * z + [tx, ty, tz][i]), { extra: atPlayhead(keep) });
    s = r.spec;
    if (r.added) notes.added = true;
    if (!r.exact) notes.between = true;
    if (ELEMENT_PROPS[el.type].rotX) s = turn3d(spec, s, el, R, det < 0, keep.at, notes);
  }
  if (ELEMENT_PROPS[el.type].scale) {
    if (near(k[0], k[1]) && near(k[1], k[2])) {
      if (!near(k[0], 1)) s = mapProp(s, id, "scale", (v) => v * k[0]);
    } else {
      s = mapProp(s, id, "scaleX", (v) => v * k[0]);
      s = mapProp(s, id, "scaleY", (v) => v * k[1]);
      s = mapProp(s, id, "scaleZ", (v) => v * k[2]);
      // Stretched along the new parent's axes, it is only the same along its own when neither is turned.
      const ownTurn = TURNS.some((p) => valueOf(spec, el, p, 0) !== 0 || ownTrack(spec, id, p) >= 0);
      if (!unturned || ownTurn) notes.inexact = true;
    }
  }
  return { spec: s, notes };
}

const TURNS = ["rotX", "rotY", "rotZ"];

/**
 * How far a worked-out turn may stray from the one the object had, at any frame, in degrees. (Only frames are drawn;
 * between two frames of a fast turn it can stray further, keys being at most one a frame.)
 */
const TURN_TOLERANCE = 0.25;

/** The playhead, as the instant a mix of keyframes must also be right at. */
const atPlayhead = (keep: Keep): number[] => (keep.at === undefined ? [] : [keep.at]);

/**
 * The turn nearest to `m` (3×3, columns of length 1 but maybe not square to each other), mirrored if `m` is: the
 * orthogonal factor of its polar decomposition, by Newton's iteration Q ← (Q + Q⁻ᵀ) / 2.
 */
function nearestTurn(m: number[][]): number[][] {
  let q = m;
  for (let n = 0; n < 30; n++) {
    const col = (j: number): number[] => [q[0][j], q[1][j], q[2][j]];
    const cross = (u: number[], v: number[]): number[] => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    // Q⁻ᵀ, column by column: the cross products of the other two columns over the determinant.
    const [c0, c1, c2] = [cross(col(1), col(2)), cross(col(2), col(0)), cross(col(0), col(1))];
    const det = c2[0] * q[0][2] + c2[1] * q[1][2] + c2[2] * q[2][2];
    const next = [0, 1, 2].map((i) => [c0[i], c1[i], c2[i]].map((v, j) => (q[i][j] + v / det) / 2));
    const moved = Math.max(...next.flatMap((row, i) => row.map((v, j) => Math.abs(v - q[i][j]))));
    q = next;
    if (moved < 1e-13) break;
  }
  return q;
}

/**
 * Its turn, into the new space: R, the turn from the new parent's space into the old one's, comes before its own.
 * Exact when adding R's angle to one of its angles is all it takes: R turns about X; or about Y, and it never turns
 * about X; or about Z, and it turns about neither X nor Y. Exact when its turn does not change over time. Otherwise
 * worked out anew at its keyframes and, between them, wherever the new angles going straight would stray more than
 * TURN_TOLERANCE from the turn it had, at most once a frame; whole turns carry over, so a spin keeps spinning.
 * `mirrored`: R is seen in a mirror, which no turn can match; it is turned as if flipped along its own z. `at`: the
 * playhead, which gets a key of its own when the turn is worked out anew, so it is right there.
 */
function turn3d(spec: MographSpec, s: MographSpec, el: MographElement, R: number[][], mirrored: boolean, at: number | undefined, notes: KeepNotes): MographSpec {
  const id = el.id;
  const tracks = TURNS.map((p): MographTrack | undefined => spec.tracks[ownTrack(spec, id, p)]);
  /** Never turned about this axis: 0, or whole turns, at every keyframe (and so in between). */
  const still = (n: number): boolean => {
    const values = tracks[n]?.keyframes.map((k) => k.value) ?? [staticValue(el, TURNS[n])];
    return values.every((v) => v === values[0] && typeof v === "number" && near(wrap(v), 0));
  };
  const axis = mirrored ? null : axisTurn(R);
  if (axis && (axis[0] === 0 || (axis[0] === 1 && still(0)) || (axis[0] === 2 && still(0) && still(1)))) return mapProp(s, id, TURNS[axis[0]], (v) => v + axis[1]);

  const anglesAt = (t: number): number[] => TURNS.map((p) => valueOf(spec, el, p, t));
  /** Where it faces in the new space with these angles in the old. */
  const facing = (angles: number[]): number[][] => {
    const m = rowsTimes(R, eulerMatrix(angles[0], angles[1], angles[2]));
    return mirrored ? m.map(([x, y, z]) => [x, y, -z]) : m;
  };
  if (!tracks.some((tr) => tr?.keyframes.some((k) => k.value !== tr.keyframes[0].value))) {
    const now = anglesAt(0);
    const angles = eulerNear(facing(now), now);
    return TURNS.reduce((acc, p, n) => mapProp(acc, id, p, () => angles[n]), s);
  }

  type Key = { t: number; was: number[]; values: number[] };
  const keyAt = (t: number, last: Key | null): Key => {
    const was = anglesAt(t);
    // Whole turns carry over: each angle goes on from the last key by as much as the angle it had did.
    return { t, was, values: eulerNear(facing(was), last ? last.values.map((v, i) => v + was[i] - last.was[i]) : was) };
  };
  const frame = frameMs(spec);
  const ms = (t: number): number => Math.round(t * 1000) / 1000;
  /** Whether going straight from key `a` to key `b` strays from the turn it had, at a frame between them. */
  const strays = (a: Key, b: Key): boolean => {
    for (let n = Math.floor(a.t / frame) + 1; ms(n * frame) < b.t; n++) {
      const t = ms(n * frame);
      const u = (t - a.t) / (b.t - a.t);
      if (t > a.t && turnBetween(facing(anglesAt(t)), eulerMatrix(...(a.values.map((v, i) => v + (b.values[i] - v) * u) as [number, number, number]))) > TURN_TOLERANCE) return true;
    }
    return false;
  };
  const keyed = tracks.flatMap((tr) => tr?.keyframes.map((k) => k.t) ?? []);
  const inside = at !== undefined && at > Math.min(...keyed) && at < Math.max(...keyed) ? [ms(at)] : [];
  const times = [...new Set([...keyed, ...inside])].sort((a, b) => a - b);
  const keys = [keyAt(times[0], null)];
  for (const end of times.slice(1)) {
    // On to the next keyframe; while the way there strays, first to the frame halfway.
    const ends = [end];
    while (ends.length) {
      const last = keys[keys.length - 1];
      const next = keyAt(ends[ends.length - 1], last);
      const half = ms(Math.round((last.t + next.t) / 2 / frame) * frame);
      if (half > last.t && half < next.t && strays(last, next)) ends.push(half);
      else {
        keys.push(next);
        ends.pop();
      }
    }
  }
  const r = setKeys(s, id, TURNS, keys);
  if (r.added) notes.added = true;
  return r.spec;
}
