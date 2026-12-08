/**
 * What a .glb holds, measured by code (refinement loops, 2026-12-07): its parts, how many triangles each has, which of
 * them have no area, whether each part's surface is closed (edges counted on the welded positions), its box in the
 * model's world, a fingerprint, and the pictures and files it refers to.
 *
 * A part is a root node of the default scene with everything below it (Forma writes one node per named part). A root
 * that only wraps the others (no mesh, children) is looked through, so a wrapper node does not make the whole model one
 * part. The fingerprint of a part reads its geometry, its transform and its materials, never where the bytes sit in the
 * file: the same part written by another export hashes the same, and any change to its shape, place or material changes
 * it.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { readGlb } from "../mograph/model-import.js";
import { IDENTITY, NORMALIZED, local, mul, type Bounds, type GlbNode, type Mat } from "./glb-plain.js";
import { confinePath } from "./paths.js";

export interface GlbPartStats {
  /** The part's node name (made unique: "bolt", "bolt (2)"). */
  name: string;
  /** The root node it starts at. */
  node: number;
  triangles: number;
  /** Triangles with no area (a repeated corner, or three corners in a line). */
  degenerate: number;
  /** Edges used by one triangle only (the surface is open there). */
  boundaryEdges: number;
  /** Edges shared by more than two triangles. */
  nonManifoldEdges: number;
  /** In the model's world (metres for Forma), or null when the part has no geometry. */
  bounds: Bounds | null;
  materials: string[];
  fingerprint: string;
  /** Its UVs (`TEXCOORD_0`): what a texture is painted on (see PartUv). */
  uv: PartUv;
}

/**
 * A part's UVs, measured on a UV_GRID x UV_GRID grid of the 0-1 square (2026-12-08; how the parts share the square is
 * GlbStats.uvShared). `mapped` of its `triangles` have UVs; `outside` of those reach past the square; `zeroArea`
 * cover nothing in it; `coverage` is the share of the square they cover; `overlap` is the share of that covered twice
 * or more (two places of the surface would share one place of the texture).
 */
export interface PartUv {
  triangles: number;
  mapped: number;
  outside: number;
  zeroArea: number;
  coverage: number;
  overlap: number;
}

/** The grid a part's UVs are measured on: a 2K texture's islands are about four of its pixels to one of the grid's. */
export const UV_GRID = 512;
/** A UV this far past the 0-1 square is still in it (exporters round). */
const UV_SLACK = 1e-4;

/**
 * Which UV set (TEXCOORD_0 accessor) claims each cell of each material's square: -1 none, -2 two or more. A texture
 * belongs to a material (Tripo bakes one per part and material, measured 2026-12-08), so only parts that share a
 * material share a square; parts of different materials may each fill the whole square. Parts that share one UV set
 * (instances of one mesh) share its places by design and are not counted as overlapping.
 */
function sharedRaster() {
  const grids = new Map<string, Int32Array>();
  return {
    claim(i: number, set: number, material: string): void {
      let grid = grids.get(material);
      if (!grid) grids.set(material, (grid = new Int32Array(UV_GRID * UV_GRID).fill(-1)));
      const was = grid[i]!;
      if (was === -1) grid[i] = set;
      else if (was !== set) grid[i] = -2;
    },
    /** Of the cells each material's parts cover, all materials together, the share claimed by two or more UV sets. */
    shared(): number {
      let covered = 0;
      let twice = 0;
      for (const grid of grids.values())
        for (const c of grid) {
          if (c !== -1) covered++;
          if (c === -2) twice++;
        }
      return covered ? twice / covered : 0;
    },
  };
}

/** A primitive's material as the UV checks group it: its name, else its index, else glTF's default material. */
export const uvMaterialKey = (json: { materials?: Array<{ name?: string }> }, material: number | undefined): string =>
  (material !== undefined ? json.materials?.[material]?.name?.trim() : undefined) || (material !== undefined ? `material ${material}` : "default");

/**
 * Counts what a part's UV triangles cover, one grid cell at a time: a cell is covered when its centre lies strictly
 * inside a triangle, so two triangles that only share an edge never count as overlapping. `model`: the whole model's
 * raster, told which UV set covers each cell.
 */
function uvRaster(model?: ReturnType<typeof sharedRaster>) {
  let grid: Uint8Array | null = null;
  let triangles = 0;
  let mapped = 0;
  let outside = 0;
  let zeroArea = 0;
  const N = UV_GRID;
  return {
    /** A triangle of the part without UVs. */
    bare(): void {
      triangles++;
    },
    add(au: number, av: number, bu: number, bv: number, cu: number, cv: number, set = 0, material = "default"): void {
      triangles++;
      mapped++;
      if ([au, av, bu, bv, cu, cv].some((x) => !Number.isFinite(x) || x < -UV_SLACK || x > 1 + UV_SLACK)) outside++;
      const area = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (!Number.isFinite(area) || Math.abs(area) < 1e-12) {
        zeroArea++;
        return;
      }
      grid ??= new Uint8Array(N * N);
      const P = [[au * N, av * N], [bu * N, bv * N], [cu * N, cv * N]] as const;
      const s = Math.sign(area);
      const x0 = Math.max(0, Math.floor(Math.min(P[0][0], P[1][0], P[2][0])));
      const x1 = Math.min(N - 1, Math.ceil(Math.max(P[0][0], P[1][0], P[2][0])));
      const y0 = Math.max(0, Math.floor(Math.min(P[0][1], P[1][1], P[2][1])));
      const y1 = Math.min(N - 1, Math.ceil(Math.max(P[0][1], P[1][1], P[2][1])));
      const edge = (a: readonly number[], b: readonly number[], x: number, y: number): number => ((b[0]! - a[0]!) * (y - a[1]!) - (b[1]! - a[1]!) * (x - a[0]!)) * s;
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          if (edge(P[0], P[1], px, py) > 0 && edge(P[1], P[2], px, py) > 0 && edge(P[2], P[0], px, py) > 0) {
            const i = y * N + x;
            if (grid[i]! < 2) grid[i]!++;
            model?.claim(i, set, material);
          }
        }
    },
    result(): PartUv {
      let covered = 0;
      let twice = 0;
      for (const c of grid ?? []) {
        if (c) covered++;
        if (c > 1) twice++;
      }
      return { triangles, mapped, outside, zeroArea, coverage: covered / (N * N), overlap: covered ? twice / covered : 0 };
    },
  };
}

export interface GlbStats {
  parts: GlbPartStats[];
  triangles: number;
  degenerate: number;
  bounds: Bounds | null;
  /** Pictures and buffers kept in files beside the model (not in it), and those of them that are not there. */
  externalUris: string[];
  missing: string[];
  images: number;
  /**
   * Of the cells the model's UVs cover in each material's 0-1 square, the share two or more parts of that material
   * claim (by UV set). A texture made for the material lands on all of them at once there (2026-12-08: Forma's unwrap
   * gives each part the whole square). Parts of different materials do not count: each material has its own texture.
   */
  uvShared: number;
  /** Of the whole model: every part's fingerprint, in name order. */
  fingerprint: string;
}

interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: unknown;
}
interface Json {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<GlbNode & { name?: string }>;
  meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number>; indices?: number; material?: number; mode?: number }> }>;
  accessors?: Accessor[];
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers?: Array<{ uri?: string; byteLength: number }>;
  materials?: Array<Record<string, unknown> & { name?: string }>;
  textures?: Array<{ source?: number }>;
  images?: Array<{ uri?: string; bufferView?: number }>;
  extensionsRequired?: string[];
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const COMPRESSED: Record<string, string> = {
  KHR_draco_mesh_compression: "Draco compression",
  EXT_meshopt_compression: "Meshopt compression",
  KHR_meshopt_compression: "Meshopt compression",
};
/** Positions closer than this (a micrometre in a model in metres) are one corner when edges are counted. */
const WELD = 1e6;
/** A triangle whose doubled area is below this has none. */
const NO_AREA = 1e-12;

/** JSON with its keys in order, so the same object always gives the same text. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

const sha = (...parts: Array<string | Buffer>): string => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest("hex");
};

/** The stats of a .glb's bytes. `dir`: the model's folder, for the files it refers to. Throws, in words, on a file it cannot read. */
export function glbStats(file: Buffer, dir?: string): GlbStats {
  let glb: ReturnType<typeof readGlb>;
  try {
    glb = readGlb(file);
  } catch (e) {
    throw new Error(`The .glb's description cannot be read (${e instanceof Error ? e.message : String(e)}).`);
  }
  if (!glb) throw new Error("This is not a .glb model (no glTF 2 header).");
  const json = glb.json as Json;
  const compressed = (json.extensionsRequired ?? []).map((x) => COMPRESSED[x]).find(Boolean);
  if (compressed) throw new Error(`The .glb uses ${compressed}, which the checks cannot read.`);

  const externalUris: string[] = [];
  const missing: string[] = [];
  // A file beside the model is a plain relative path inside `dir`. Anything else (another scheme, a drive, an absolute
  // or network path, a way out of the folder) is never opened, as reading it could reach another machine or another
  // folder just because a model was looked at: it counts as missing.
  const external = (uri: string): Buffer | null => {
    let rel = uri;
    try {
      rel = decodeURIComponent(uri);
    } catch {
      // Not percent-encoded as it should be: taken as written.
    }
    externalUris.push(rel);
    const near = dir && !/^[a-z][a-z0-9+.-]*:/i.test(rel) ? confinePath(dir, rel) : null;
    const abs = near?.ok ? near.abs : null;
    if (!abs || !fs.existsSync(abs)) {
      missing.push(rel);
      return null;
    }
    return fs.readFileSync(abs);
  };
  const dataUri = (uri: string): Buffer | null => {
    const m = /^data:[^,]*?(;base64)?,(.*)$/s.exec(uri);
    return m ? (m[1] ? Buffer.from(m[2]!, "base64") : Buffer.from(decodeURIComponent(m[2]!), "latin1")) : null;
  };
  const buffers = (json.buffers ?? []).map((b, i): Buffer | null => {
    if (b.uri === undefined) return i === 0 ? glb!.bin : null;
    return dataUri(b.uri) ?? external(b.uri);
  });
  const viewBytes = (index: number): Buffer => {
    const v = json.bufferViews?.[index];
    if (!v) throw new Error(`The .glb refers to a missing buffer view (${index}).`);
    const b = buffers[v.buffer];
    if (!b) throw new Error(`The .glb keeps geometry in a buffer that is not there (${v.buffer}).`);
    const at = v.byteOffset ?? 0;
    return b.subarray(at, at + v.byteLength);
  };

  /** An accessor's values (de-strided), and its bytes in element order (what the fingerprint reads). */
  const accessors = new Map<number, { count: number; comps: number; values: Float64Array; bytes: Buffer }>();
  const accessor = (index: number) => {
    const known = accessors.get(index);
    if (known) return known;
    const a = json.accessors?.[index];
    if (!a) throw new Error(`The .glb refers to a missing accessor (${index}).`);
    const comps = COMPONENTS[a.type] ?? 1;
    const size = COMPONENT_BYTES[a.componentType];
    if (!size) throw new Error(`The .glb has an accessor of an unknown kind (${a.componentType}).`);
    const element = comps * size;
    const values = new Float64Array(a.count * comps);
    const bytes = Buffer.alloc(a.count * element);
    if (a.bufferView !== undefined) {
      const view = viewBytes(a.bufferView);
      const stride = json.bufferViews?.[a.bufferView]?.byteStride || element;
      const start = a.byteOffset ?? 0;
      if (start + (a.count - 1) * stride + element > view.length && a.count > 0) throw new Error(`An accessor of the .glb reaches past its data (${index}).`);
      const div = a.normalized ? (NORMALIZED[a.componentType] ?? 1) : 1;
      for (let i = 0; i < a.count; i++) {
        const at = start + i * stride;
        view.copy(bytes, i * element, at, at + element);
        for (let k = 0; k < comps; k++) {
          const o = at + k * size;
          let v: number;
          switch (a.componentType) {
            case 5120: v = view.readInt8(o); break;
            case 5121: v = view.readUInt8(o); break;
            case 5122: v = view.readInt16LE(o); break;
            case 5123: v = view.readUInt16LE(o); break;
            case 5125: v = view.readUInt32LE(o); break;
            default: v = view.readFloatLE(o);
          }
          values[i * comps + k] = a.normalized ? Math.max(v / div, -1) : v;
        }
      }
    }
    const out = { count: a.count, comps, values, bytes };
    accessors.set(index, out);
    return out;
  };

  const imagePrint = (index: number): string => {
    const img = json.images?.[index];
    if (!img) return "none";
    if (img.bufferView !== undefined) return sha(viewBytes(img.bufferView));
    if (img.uri !== undefined) {
      const bytes = dataUri(img.uri) ?? external(img.uri);
      return bytes ? sha(bytes) : `missing:${img.uri}`;
    }
    return "none";
  };
  /** A material as JSON, with each texture it uses read as its picture's bytes. */
  const materialPrints = new Map<number, string>();
  const materialPrint = (index: number | undefined): string => {
    if (index === undefined) return "default";
    const known = materialPrints.get(index);
    if (known !== undefined) return known;
    const m = json.materials?.[index];
    const pictures: string[] = [];
    const walk = (v: unknown): void => {
      if (!v || typeof v !== "object") return;
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (/texture$/i.test(k) && x && typeof x === "object" && typeof (x as { index?: unknown }).index === "number") {
          const t = json.textures?.[(x as { index: number }).index];
          pictures.push(t?.source !== undefined ? imagePrint(t.source) : "none");
        }
        walk(x);
      }
    };
    walk(m);
    const print = sha(stable(m ?? null), ...pictures);
    materialPrints.set(index, print);
    return print;
  };
  // Every image is read once, so a picture kept outside the model and missing is reported even when no material uses it.
  for (let i = 0; i < (json.images?.length ?? 0); i++) imagePrint(i);

  // The parts: the scene's roots, looking through a root that only wraps the others.
  let roots = json.scenes?.[json.scene ?? 0]?.nodes ?? [];
  for (let depth = 0; depth < 8 && roots.length === 1; depth++) {
    const only = json.nodes?.[roots[0]!];
    if (!only || only.mesh !== undefined || !only.children?.length) break;
    roots = only.children;
  }
  // The transform above the roots (the wrappers looked through) is the same for every part: it is in their world.
  const above = new Map<number, Mat>();
  const place = (index: number, parent: Mat, depth: number): void => {
    const n = json.nodes?.[index];
    if (!n || depth > 64) return;
    const m = mul(parent, local(n));
    above.set(index, m);
    for (const c of n.children ?? []) place(c, m, depth + 1);
  };
  for (const r of json.scenes?.[json.scene ?? 0]?.nodes ?? []) place(r, IDENTITY, 0);

  const names = new Map<string, number>();
  const shared = sharedRaster();
  const parts: GlbPartStats[] = roots.map((root) => {
    const base = json.nodes?.[root]?.name?.trim() || `node ${root}`;
    const seen = (names.get(base) ?? 0) + 1;
    names.set(base, seen);
    const name = seen > 1 ? `${base} (${seen})` : base;
    const h = createHash("sha256");
    let triangles = 0;
    let degenerate = 0;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const welded = new Map<string, number>();
    const edges = new Map<string, number>();
    const materials = new Set<string>();
    const uv = uvRaster(shared);
    const corner =(x: number, y: number, z: number): number => {
      const key = `${Math.round(x * WELD)},${Math.round(y * WELD)},${Math.round(z * WELD)}`;
      let id = welded.get(key);
      if (id === undefined) welded.set(key, (id = welded.size));
      return id;
    };
    const edge = (a: number, b: number): void => {
      if (a === b) return;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    };
    const walk = (index: number, depth: number): void => {
      const n = json.nodes?.[index];
      if (!n || depth > 64) return;
      const world = above.get(index) ?? local(n);
      h.update(`node ${n.name ?? ""} ${world.map((v) => v.toPrecision(12)).join(" ")}\n`);
      for (const prim of n.mesh !== undefined ? (json.meshes?.[n.mesh]?.primitives ?? []) : []) {
        const mode = prim.mode ?? 4;
        h.update(`prim ${mode} ${materialPrint(prim.material)}\n`);
        const material = uvMaterialKey(json, prim.material);
        materials.add(material);
        // UVs are not shape, place or material: a model whose UVs were packed again (uv-pack.ts moves every part's UVs
        // when one part changes) keeps its parts' fingerprints.
        for (const attr of Object.keys(prim.attributes ?? {}).sort()) {
          if (/^TEXCOORD_\d+$/.test(attr)) continue;
          h.update(`attr ${attr}\n`);
          h.update(accessor(prim.attributes![attr]!).bytes);
        }
        if (prim.indices !== undefined) {
          h.update("indices\n");
          h.update(accessor(prim.indices).bytes);
        }
        const pos = prim.attributes?.POSITION;
        if (pos === undefined || mode < 4) continue;
        const p = accessor(pos);
        const texcoord = prim.attributes?.TEXCOORD_0;
        const uvs = texcoord !== undefined ? accessor(texcoord).values : null;
        const idx = prim.indices !== undefined ? accessor(prim.indices).values : null;
        const count = idx ? idx.length : p.count;
        const at = (i: number): number => (idx ? idx[i]! : i);
        const w = (v: number): [number, number, number] => {
          const x = p.values[v * 3]!;
          const y = p.values[v * 3 + 1]!;
          const z = p.values[v * 3 + 2]!;
          return [world[0]! * x + world[4]! * y + world[8]! * z + world[12]!, world[1]! * x + world[5]! * y + world[9]! * z + world[13]!, world[2]! * x + world[6]! * y + world[10]! * z + world[14]!];
        };
        const tri = (a: number, b: number, c: number): void => {
          triangles++;
          const A = w(a);
          const B = w(b);
          const C = w(c);
          for (const P of [A, B, C])
            for (let k = 0; k < 3; k++) {
              min[k] = Math.min(min[k]!, P[k]!);
              max[k] = Math.max(max[k]!, P[k]!);
            }
          const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
          const v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
          const cross = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
          if (a === b || b === c || a === c || cross < NO_AREA) degenerate++;
          const ia = corner(...A);
          const ib = corner(...B);
          const ic = corner(...C);
          edge(ia, ib);
          edge(ib, ic);
          edge(ic, ia);
          if (uvs) uv.add(uvs[a * 2]!, uvs[a * 2 + 1]!, uvs[b * 2]!, uvs[b * 2 + 1]!, uvs[c * 2]!, uvs[c * 2 + 1]!, texcoord!, material);
          else uv.bare();
        };
        if (mode === 4) for (let i = 0; i + 2 < count; i += 3) tri(at(i), at(i + 1), at(i + 2));
        else if (mode === 5) for (let i = 0; i + 2 < count; i++) i % 2 ? tri(at(i + 1), at(i), at(i + 2)) : tri(at(i), at(i + 1), at(i + 2));
        else if (mode === 6) for (let i = 1; i + 1 < count; i++) tri(at(0), at(i), at(i + 1));
      }
      for (const c of n.children ?? []) walk(c, depth + 1);
    };
    walk(root, 0);
    let boundaryEdges = 0;
    let nonManifoldEdges = 0;
    for (const uses of edges.values()) {
      if (uses === 1) boundaryEdges++;
      else if (uses > 2) nonManifoldEdges++;
    }
    return {
      name,
      node: root,
      triangles,
      degenerate,
      boundaryEdges,
      nonManifoldEdges,
      bounds: Number.isFinite(min[0]) ? { min, max } : null,
      materials: [...materials].sort(),
      fingerprint: h.digest("hex").slice(0, 32),
      uv: uv.result(),
    };
  });

  const boxes = parts.flatMap((p) => (p.bounds ? [p.bounds] : []));
  const bounds: Bounds | null = boxes.length
    ? { min: [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b.min[k]!))) as [number, number, number], max: [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b.max[k]!))) as [number, number, number] }
    : null;
  return {
    parts,
    triangles: parts.reduce((s, p) => s + p.triangles, 0),
    degenerate: parts.reduce((s, p) => s + p.degenerate, 0),
    bounds,
    externalUris: [...new Set(externalUris)],
    missing: [...new Set(missing)],
    images: json.images?.length ?? 0,
    uvShared: shared.shared(),
    fingerprint: sha([...parts].sort((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name}=${p.fingerprint}`).join("\n")).slice(0, 32),
  };
}

/** The stats of a .glb file on disk (its folder is where the files it refers to are looked for). */
export function glbStatsFile(abs: string): GlbStats {
  return glbStats(fs.readFileSync(abs), path.dirname(abs));
}

/** The size of a box, per axis. */
export const boundsSize = (b: Bounds): [number, number, number] => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
