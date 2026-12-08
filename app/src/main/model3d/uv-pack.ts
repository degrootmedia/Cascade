/**
 * The UVs of parts that share a material, in one 0-1 square (2026-12-08). Forma's `unwrap()` packs one part at a time,
 * so each part fills the whole square on its own. A texture belongs to a material: Tripo bakes one per part and material
 * (measured on the crash test dummy: five parts, five materials, five textures). Parts of different materials may
 * therefore each keep the whole square, and packing them together would only shrink each part's share of its texture
 * (version 1 did that: the dummy's targets kept under 1% of theirs). Parts that share a material would claim the same
 * places of its texture. Forma has no option to pack several parts together, and joining them would change the shape,
 * so Cascade packs them itself, one square per group of parts that share a material:
 *
 *   1. the UV islands of every part of the group (triangles joined by shared corners);
 *   2. each island scaled so every part gets the same texture detail per metre (its 3D area against its UV area);
 *   3. the group's islands packed into one square (skyline, lowest first, 90-degree turns allowed), with
 *      UV_PACK_MARGIN between them, at the largest scale that fits;
 *   4. only the UV numbers are written: every other byte of the file stays as it was.
 *
 * A part alone in its material keeps Forma's layout. Deterministic: the same file in always gives the same file out. It
 * runs only when parts that share a material overlap each other, and its result never does, so packing a packed model
 * changes nothing.
 */
import * as fs from "node:fs";
import { MODEL3D_UV_OVERLAP } from "../../shared/model3d.js";
import { readGlb } from "../mograph/model-import.js";
import { glbStats, uvMaterialKey } from "./glb-stats.js";
import { IDENTITY, local, mul, type GlbNode, type Mat } from "./glb-plain.js";
import { replaceFile } from "../replace-file.js";

/** The pack's version, named in the script's notes (a new version may lay the islands out differently). 2: by material. */
export const UV_PACK_VERSION = 2;
/** The gap between islands, in the square: 5 pixels of a 1K texture, 10 of a 2K one (texture bleed stays inside it). */
export const UV_PACK_MARGIN = 0.005;

interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: unknown;
  min?: number[];
  max?: number[];
}
interface Json {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<GlbNode & { name?: string }>;
  meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number>; indices?: number; material?: number; mode?: number }> }>;
  materials?: Array<{ name?: string }>;
  accessors?: Accessor[];
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers?: Array<{ uri?: string; byteLength: number }>;
}

const FLOAT = 5126;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
/** Corners closer than this (a micrometre; a millionth of the square) are one corner when islands are found. */
const WELD = 1e6;

/** One UV set (a TEXCOORD_0 accessor) and the triangles that use it. */
interface UvSet {
  accessor: number;
  /** Byte offset of each vertex's (u, v) in the BIN chunk. */
  at: (i: number) => number;
  uv: Float64Array;
  /** Corner positions in the model's world (for the 3D area). */
  world: Float64Array;
  /** The POSITION accessor the corners are read from. */
  position: number;
  triangles: number[];
  /** The materials its triangles use (uvMaterialKey): a texture of each lands on it. */
  materials: Set<string>;
}

interface Island {
  set: number;
  /** The island's first vertex: a stable order for islands of the same size. */
  first: number;
  vertices: number[];
  minU: number;
  minV: number;
  w: number;
  h: number;
  /** World units per UV unit: islands scaled by it get the same detail per metre. */
  density: number;
}

export interface UvPackResult {
  bytes: Buffer;
  /** UV sets (parts) and islands packed, all squares together. */
  parts: number;
  islands: number;
  /** Each square packed: the materials its parts share, its parts and islands, and the share of it their boxes fill. */
  squares: Array<{ materials: string[]; parts: number; islands: number; fill: number }>;
}

/** Why a file cannot be packed, in words; thrown by packUvs. */
class Unpackable extends Error {}

/** The model's UV sets, with their triangles and corners in the world. Throws Unpackable on UVs it cannot rewrite. */
function uvSets(json: Json, bin: Buffer): UvSet[] {
  const read = (index: number): { values: Float64Array; comps: number; at: (i: number) => number } => {
    const a = json.accessors?.[index];
    if (!a || a.bufferView === undefined || a.sparse) throw new Unpackable("its geometry is not kept in plain arrays");
    const v = json.bufferViews?.[a.bufferView];
    if (!v || v.buffer !== 0 || json.buffers?.[0]?.uri !== undefined) throw new Unpackable("its geometry is kept outside the .glb");
    const comps = a.type === "VEC2" ? 2 : a.type === "VEC3" ? 3 : 1;
    const size = a.componentType === FLOAT || a.componentType === 5125 ? 4 : a.componentType === 5123 || a.componentType === 5122 ? 2 : 1;
    const stride = v.byteStride || comps * size;
    const base = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const at = (i: number): number => base + i * stride;
    if (a.count > 0 && at(a.count - 1) + comps * size > bin.length) throw new Unpackable("an accessor reaches past its data");
    const values = new Float64Array(a.count * comps);
    for (let i = 0; i < a.count; i++)
      for (let k = 0; k < comps; k++) {
        const o = at(i) + k * size;
        values[i * comps + k] =
          a.componentType === FLOAT ? bin.readFloatLE(o) : a.componentType === 5125 ? bin.readUInt32LE(o) : a.componentType === 5123 ? bin.readUInt16LE(o) : a.componentType === 5121 ? bin.readUInt8(o) : NaN;
      }
    return { values, comps, at };
  };

  const sets = new Map<number, UvSet>();
  const meshesSeen = new Set<number>();
  const visit = (index: number, parent: Mat, depth: number): void => {
    const n = json.nodes?.[index];
    if (!n || depth > 64) return;
    const world = mul(parent, local(n));
    // A mesh used again (an instance) shares its layout: it is packed once, with its first use.
    const mesh = n.mesh !== undefined && !meshesSeen.has(n.mesh) ? n.mesh : undefined;
    if (mesh !== undefined) meshesSeen.add(mesh);
    for (const prim of mesh !== undefined ? (json.meshes?.[mesh]?.primitives ?? []) : []) {
      const uvIndex = prim.attributes?.TEXCOORD_0;
      const posIndex = prim.attributes?.POSITION;
      const mode = prim.mode ?? 4;
      if (uvIndex === undefined || posIndex === undefined || mode < 4) continue;
      const acc = json.accessors?.[uvIndex];
      if (!acc || acc.componentType !== FLOAT || acc.type !== "VEC2" || acc.normalized) throw new Unpackable("its UVs are not stored as plain numbers (a compressed or quantized file)");
      // Primitives over one vertex buffer (a part of several materials) share its UVs: their triangles are one set.
      const shared = sets.get(uvIndex);
      if (shared && shared.position !== posIndex) throw new Unpackable("two of its parts share UVs over different vertices");
      let set = shared;
      if (!set) {
        const uv = read(uvIndex);
        const pos = read(posIndex);
        const w = new Float64Array(pos.values.length);
        for (let i = 0; i < pos.values.length; i += 3) {
          const x = pos.values[i]!;
          const y = pos.values[i + 1]!;
          const z = pos.values[i + 2]!;
          w[i] = world[0]! * x + world[4]! * y + world[8]! * z + world[12]!;
          w[i + 1] = world[1]! * x + world[5]! * y + world[9]! * z + world[13]!;
          w[i + 2] = world[2]! * x + world[6]! * y + world[10]! * z + world[14]!;
        }
        set = { accessor: uvIndex, at: uv.at, uv: uv.values, world: w, position: posIndex, triangles: [], materials: new Set() };
        sets.set(uvIndex, set);
      }
      set.materials.add(uvMaterialKey(json, prim.material));
      const idx = prim.indices !== undefined ? read(prim.indices).values : null;
      const count = idx ? idx.length : set.uv.length / 2;
      const at = (i: number): number => (idx ? idx[i]! : i);
      const triangles = set.triangles;
      if (mode === 4) for (let i = 0; i + 2 < count; i += 3) triangles.push(at(i), at(i + 1), at(i + 2));
      else if (mode === 5) for (let i = 0; i + 2 < count; i++) triangles.push(...(i % 2 ? [at(i + 1), at(i), at(i + 2)] : [at(i), at(i + 1), at(i + 2)]));
      else if (mode === 6) for (let i = 1; i + 1 < count; i++) triangles.push(at(0), at(i), at(i + 1));
    }
    for (const c of n.children ?? []) visit(c, world, depth + 1);
  };
  for (const r of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(r, IDENTITY, 0);
  return [...sets.values()];
}

/** The islands of one UV set: its corners joined by the triangles that use them, and by sharing a place and a UV. */
function islandsOf(set: UvSet, setIndex: number): Island[] {
  const n = set.uv.length / 2;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const join = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const used = new Uint8Array(n);
  for (let t = 0; t + 2 < set.triangles.length; t += 3) {
    const [a, b, c] = [set.triangles[t]!, set.triangles[t + 1]!, set.triangles[t + 2]!];
    used[a] = used[b] = used[c] = 1;
    join(a, b);
    join(b, c);
  }
  // An unindexed file repeats each corner per triangle: one place with one UV is one corner.
  const same = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (!used[i]) continue;
    const key = `${Math.round(set.uv[i * 2]! * WELD)},${Math.round(set.uv[i * 2 + 1]! * WELD)},${Math.round(set.world[i * 3]! * WELD)},${Math.round(set.world[i * 3 + 1]! * WELD)},${Math.round(set.world[i * 3 + 2]! * WELD)}`;
    const seen = same.get(key);
    if (seen === undefined) same.set(key, i);
    else join(seen, i);
  }

  const byRoot = new Map<number, { vertices: number[]; area3d: number; areaUv: number }>();
  for (let i = 0; i < n; i++) {
    if (!used[i]) continue;
    const r = find(i);
    let g = byRoot.get(r);
    if (!g) byRoot.set(r, (g = { vertices: [], area3d: 0, areaUv: 0 }));
    g.vertices.push(i);
  }
  for (let t = 0; t + 2 < set.triangles.length; t += 3) {
    const [a, b, c] = [set.triangles[t]!, set.triangles[t + 1]!, set.triangles[t + 2]!];
    const g = byRoot.get(find(a))!;
    const P = set.world;
    const u = [P[b * 3]! - P[a * 3]!, P[b * 3 + 1]! - P[a * 3 + 1]!, P[b * 3 + 2]! - P[a * 3 + 2]!];
    const v = [P[c * 3]! - P[a * 3]!, P[c * 3 + 1]! - P[a * 3 + 1]!, P[c * 3 + 2]! - P[a * 3 + 2]!];
    g.area3d += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    const U = set.uv;
    g.areaUv += Math.abs((U[b * 2]! - U[a * 2]!) * (U[c * 2 + 1]! - U[a * 2 + 1]!) - (U[c * 2]! - U[a * 2]!) * (U[b * 2 + 1]! - U[a * 2 + 1]!)) / 2;
  }

  const out: Island[] = [];
  for (const g of byRoot.values()) {
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const i of g.vertices) {
      const u = set.uv[i * 2]!;
      const v = set.uv[i * 2 + 1]!;
      if (!Number.isFinite(u) || !Number.isFinite(v)) throw new Unpackable("some of its UVs are not numbers");
      minU = Math.min(minU, u);
      minV = Math.min(minV, v);
      maxU = Math.max(maxU, u);
      maxV = Math.max(maxV, v);
    }
    const density = g.areaUv > 1e-14 && g.area3d > 1e-14 ? Math.sqrt(g.area3d / g.areaUv) : 0;
    out.push({ set: setIndex, first: g.vertices[0]!, vertices: g.vertices, minU, minV, w: maxU - minU, h: maxV - minV, density });
  }
  return out;
}

interface Placed {
  x: number;
  y: number;
  turned: boolean;
}

/**
 * Pack rectangles into the unit square, lowest top first (a skyline). Each rectangle may turn 90 degrees. The order is
 * the caller's. Null when one does not fit.
 */
function skyline(rects: ReadonlyArray<{ w: number; h: number }>): Placed[] | null {
  let line: Array<{ x: number; y: number; w: number }> = [{ x: 0, y: 0, w: 1 }];
  const out: Placed[] = [];
  const EPS = 1e-12;
  for (const r of rects) {
    let best: { score: number; x: number; y: number; i: number; w: number; h: number; turned: boolean } | null = null;
    for (const turned of r.w === r.h ? [false] : [false, true]) {
      const w = turned ? r.h : r.w;
      const h = turned ? r.w : r.h;
      for (let i = 0; i < line.length; i++) {
        const x = line[i]!.x;
        if (x + w > 1 + EPS) break;
        // The rectangle rests on the highest segment under it.
        let y = 0;
        let span = 0;
        for (let j = i; j < line.length && span < w - EPS; j++) {
          y = Math.max(y, line[j]!.y);
          span += line[j]!.w;
        }
        if (y + h > 1 + EPS) continue;
        const score = y + h;
        if (!best || score < best.score - EPS || (Math.abs(score - best.score) <= EPS && x < best.x - EPS)) best = { score, x, y, i, w, h, turned };
      }
    }
    if (!best) return null;
    out.push({ x: best.x, y: best.y, turned: best.turned });
    // The new segment over the rectangle; the segments it covers shrink or go.
    const next: Array<{ x: number; y: number; w: number }> = [];
    const left = best.x;
    const right = best.x + best.w;
    for (const s of line) {
      const end = s.x + s.w;
      if (end <= left + EPS || s.x >= right - EPS) {
        next.push(s);
        continue;
      }
      if (s.x < left - EPS) next.push({ x: s.x, y: s.y, w: left - s.x });
      if (end > right + EPS) next.push({ x: right, y: s.y, w: end - right });
    }
    next.push({ x: left, y: best.y + best.h, w: best.w });
    next.sort((a, b) => a.x - b.x);
    line = [];
    for (const s of next) {
      const last = line[line.length - 1];
      if (last && Math.abs(last.y - s.y) <= EPS) last.w += s.w;
      else line.push({ ...s });
    }
  }
  return out;
}

/** The chunk offsets of a .glb: where its BIN chunk's bytes start in the file. */
function binStart(file: Buffer): number {
  for (let at = 12; at + 8 <= file.length; ) {
    const length = file.readUInt32LE(at);
    if (file.readUInt32LE(at + 4) === BIN_CHUNK) return at + 8;
    at += 8 + length;
  }
  throw new Unpackable("it has no binary chunk");
}

/** A .glb's chunks written again: the JSON (padded with spaces) and the BIN chunk as given. */
function writeGlb(json: unknown, bin: Buffer): Buffer {
  let text = Buffer.from(JSON.stringify(json), "utf8");
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const head = Buffer.alloc(12);
  const total = 12 + 8 + text.length + 8 + bin.length;
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const chunk = (type: number, body: Buffer): Buffer => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(body.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, body]);
  };
  return Buffer.concat([head, chunk(JSON_CHUNK, text), chunk(BIN_CHUNK, bin)]);
}

/**
 * The UV sets that share a square: sets joined by a material they use (a set of two materials joins both), each group
 * in the order of its sets, the groups in the order of their first set.
 */
function byMaterial(sets: readonly UvSet[]): number[][] {
  const parent = sets.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const first = new Map<string, number>();
  sets.forEach((s, i) => {
    for (const m of s.materials) {
      const o = first.get(m);
      if (o === undefined) first.set(m, i);
      else {
        const [a, b] = [find(o), find(i)];
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    }
  });
  const groups = new Map<number, number[]>();
  sets.forEach((_, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  });
  return [...groups.values()];
}

/**
 * Pack the UVs of parts that share a material into one square per material (parts alone in theirs keep their layout).
 * Throws, in words, when the file's UVs cannot be rewritten (compressed, quantized, kept outside the file). Null when
 * there is nothing to pack together (no material has two parts with UVs).
 */
export function packUvs(file: Buffer): UvPackResult | null {
  const glb = readGlb(file);
  if (!glb) throw new Error("This is not a .glb model (no glTF 2 header).");
  const json = glb.json as Json;
  let sets: UvSet[];
  let groups: Array<{ sets: number[]; islands: Island[] }>;
  try {
    sets = uvSets(json, glb.bin);
    groups = byMaterial(sets)
      .filter((g) => g.length > 1)
      .map((g) => ({ sets: g, islands: g.flatMap((i) => islandsOf(sets[i]!, i)) }))
      .filter((g) => g.islands.length);
  } catch (e) {
    if (e instanceof Unpackable) throw new Error(`Cascade cannot pack its UVs: ${e.message}.`);
    throw e;
  }
  if (!groups.length) return null;

  // The new UVs, written over the old ones in a copy of the file (nothing else in it moves).
  const out = Buffer.from(file);
  const bin0 = binStart(out);
  const squares = groups.map((g) => ({
    materials: [...new Set(g.sets.flatMap((i) => [...sets[i]!.materials]))].sort(),
    parts: g.sets.length,
    islands: g.islands.length,
    fill: packSquare(g.islands, sets, out, bin0),
  }));
  const packed = groups.flatMap((g) => g.sets.map((i) => sets[i]!));
  const result = { parts: packed.length, islands: squares.reduce((n, s) => n + s.islands, 0), squares };

  // An accessor that states its bounds must state the new ones, over every vertex (one no triangle uses keeps its
  // old UV): the JSON is written again (only then).
  const stated = packed.filter((s) => json.accessors?.[s.accessor]?.min || json.accessors?.[s.accessor]?.max);
  if (!stated.length) return { bytes: out, ...result };
  const copy = structuredClone(glb.json) as Json;
  for (const set of stated) {
    const min: [number, number] = [Infinity, Infinity];
    const max: [number, number] = [-Infinity, -Infinity];
    for (let i = 0; i < set.uv.length / 2; i++) {
      const at = bin0 + set.at(i);
      for (const k of [0, 1] as const) {
        const x = out.readFloatLE(at + k * 4);
        min[k] = Math.min(min[k], x);
        max[k] = Math.max(max[k], x);
      }
    }
    copy.accessors![set.accessor]!.min = min;
    copy.accessors![set.accessor]!.max = max;
  }
  const bin = out.subarray(bin0, bin0 + out.readUInt32LE(bin0 - 8));
  return { bytes: writeGlb(copy, Buffer.from(bin)), ...result };
}

/**
 * One square's islands, laid out at the largest scale that fits and written into `out` (the file's copy; its BIN chunk
 * starts at `bin0`). The share of the square their boxes fill. Throws in words when they do not fit.
 */
function packSquare(islands: readonly Island[], sets: readonly UvSet[], out: Buffer, bin0: number): number {
  // Every island at one detail per metre: an island with no area (UVs at a point) takes the middle detail of the rest.
  const densities = islands.map((i) => i.density).filter((d) => d > 0).sort((a, b) => a - b);
  const middle = densities.length ? densities[Math.floor(densities.length / 2)]! : 1;
  const sized = islands.map((i) => {
    const d = i.density > 0 ? i.density : middle;
    return { island: i, w: i.w * d, h: i.h * d };
  });
  // Largest first; ties in a fixed order (UV set, then the island's first corner), so the same file packs the same way.
  sized.sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h || a.island.set - b.island.set || a.island.first - b.island.first);

  const M = UV_PACK_MARGIN;
  const rectsAt = (k: number) => sized.map((s) => ({ w: s.w * k + M, h: s.h * k + M }));
  const area = sized.reduce((sum, s) => sum + s.w * s.h, 0);
  const longest = Math.max(...sized.map((s) => Math.max(s.w, s.h)));
  if (!(longest > 0)) throw new Error("Cascade cannot pack its UVs: every island has no size.");
  if (!skyline(rectsAt(0))) throw new Error(`Cascade cannot pack its UVs: ${sized.length} islands do not fit in one square even at the smallest size.`);
  // The largest scale that fits: never more than the square's area or its side allows.
  let lo = 0;
  let hi = Math.min(Math.sqrt(1 / Math.max(area, 1e-18)), (1 - M) / longest);
  let placed = skyline(rectsAt(0))!;
  for (let step = 0; step < 22; step++) {
    const mid = (lo + hi) / 2;
    const p = skyline(rectsAt(mid));
    if (p) {
      lo = mid;
      placed = p;
    } else hi = mid;
  }
  const atHi = skyline(rectsAt(hi));
  if (atHi) {
    lo = hi;
    placed = atHi;
  }
  const k = lo;

  const clamp = (x: number): number => Math.min(1, Math.max(0, x));
  sized.forEach((s, n) => {
    const { island } = s;
    const set = sets[island.set]!;
    const scale = (island.density > 0 ? island.density : middle) * k;
    const h = island.h * scale;
    const p = placed[n]!;
    const ox = p.x + M / 2;
    const oy = p.y + M / 2;
    for (const i of island.vertices) {
      const lu = (set.uv[i * 2]! - island.minU) * scale;
      const lv = (set.uv[i * 2 + 1]! - island.minV) * scale;
      // Turned a quarter (a rotation: the winding stays): (u, v) -> (h - v, u) inside an h x w box.
      const u = clamp(ox + (p.turned ? h - lv : lu));
      const v = clamp(oy + (p.turned ? lu : lv));
      const at = bin0 + set.at(i);
      out.writeFloatLE(u, at);
      out.writeFloatLE(v, at + 4);
    }
  });
  return sized.reduce((sum, s) => sum + s.w * k * (s.h * k), 0);
}

/** Whether parts that share a material claim the same places of its square (the pack's reason to run). */
export function partsOverlap(file: Buffer): boolean {
  try {
    return glbStats(file).uvShared > MODEL3D_UV_OVERLAP;
  } catch {
    return false;
  }
}

/**
 * After Forma writes a .glb: pack its parts' UVs together when they overlap each other (Forma's unwrap gives each part
 * the whole square). In place. `packed`: the file was rewritten; `error`: it needed packing and could not be.
 */
export function packFormaExport(abs: string): { packed: boolean; error?: string } {
  let file: Buffer;
  try {
    file = fs.readFileSync(abs);
  } catch {
    return { packed: false };
  }
  if (!partsOverlap(file)) return { packed: false };
  try {
    const r = packUvs(file);
    if (!r) return { packed: false };
    // Only the UVs may change: the shape's fingerprint (which leaves UVs out) is the same, and the parts no longer
    // share the square. Otherwise the file stays as Forma wrote it.
    const [before, after] = [glbStats(file), glbStats(r.bytes)];
    if (after.fingerprint !== before.fingerprint) throw new Error("Cascade cannot pack its UVs: packing would change more than its UVs.");
    if (after.uvShared > MODEL3D_UV_OVERLAP) throw new Error("Cascade cannot pack its UVs: its parts still overlap each other after packing.");
    // Written beside it, then renamed over it: a reader never sees half a file.
    const part = `${abs}.part`;
    try {
      fs.writeFileSync(part, r.bytes);
      replaceFile(part, abs);
    } catch (e) {
      fs.rmSync(part, { force: true });
      throw e;
    }
    return { packed: true };
  } catch (e) {
    return { packed: false, error: e instanceof Error ? e.message : String(e) };
  }
}
