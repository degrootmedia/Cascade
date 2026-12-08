/**
 * Tripo's .glb files as ordinary .glb files (2026-12-06). Tripo Studio delivers its models packed by gltfpack, with
 * the geometry compressed by Meshopt (`EXT_meshopt_compression`, required), as probed on a live texture job. Mograph's
 * import refuses that (its pages run no decoder), and so do importers without one. `plainGlb` decodes the geometry
 * with three.js's own Meshopt decoder (three/examples/jsm/libs/meshopt_decoder.module.js, part of the `three`
 * dependency; bundled into main, see electron.vite.config.ts) and writes the same model without the compression: the
 * same scene, nodes, materials and pictures. `KHR_mesh_quantization` stays: three.js and Blender read it.
 */
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { packGlb, readGlb } from "../mograph/model-import.js";

const COMPRESSION = ["EXT_meshopt_compression", "KHR_meshopt_compression"] as const;

interface Compressed {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride: number;
  count: number;
  mode: "ATTRIBUTES" | "TRIANGLES" | "INDICES";
  filter?: "NONE" | "OCTAHEDRAL" | "QUATERNION" | "EXPONENTIAL" | "COLOR";
}
interface View {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}
interface Json {
  buffers?: Array<{ uri?: string; byteLength: number; extensions?: Record<string, unknown> }>;
  bufferViews?: View[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  [key: string]: unknown;
}

const compressionOf = (v: View): Compressed | null => (COMPRESSION.map((name) => v.extensions?.[name]).find(Boolean) as Compressed | undefined) ?? null;

/** A box in the model's world (metres for a Forma model): its lowest and highest corner. */
export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export type Mat = number[];
export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Column-major 4x4 product a·b, as glTF stores matrices. */
export function mul(a: Mat, b: Mat): Mat {
  const r = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
  return r;
}
export interface GlbNode {
  matrix?: Mat;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  mesh?: number;
  children?: number[];
  [key: string]: unknown;
}
type Node = GlbNode;
/** A node's own transform (its matrix, or its translation, rotation and scale), column-major. */
export function local(n: Node): Mat {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
/** What a normalized integer component is divided by (KHR_mesh_quantization). */
export const NORMALIZED: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

/**
 * The model's box in its world: every mesh's POSITION bounds (which glTF requires) through its node's transforms, for
 * the default scene. Null when it has no geometry.
 */
export function glbBounds(file: Buffer): Bounds | null {
  const json = readGlb(file)?.json as { scene?: number; scenes?: Array<{ nodes?: number[] }>; nodes?: Node[]; meshes?: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>; accessors?: Array<{ min?: number[]; max?: number[]; normalized?: boolean; componentType: number }> } | undefined;
  if (!json) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const walk = (index: number, parent: Mat, depth: number): void => {
    const n = json.nodes?.[index];
    if (!n || depth > 64) return;
    const m = mul(parent, local(n));
    for (const p of n.mesh !== undefined ? (json.meshes?.[n.mesh]?.primitives ?? []) : []) {
      const a = json.accessors?.[p.attributes.POSITION];
      if (!a?.min || !a.max) continue;
      const d = a.normalized ? (NORMALIZED[a.componentType] ?? 1) : 1;
      for (const x of [a.min[0], a.max[0]])
        for (const y of [a.min[1], a.max[1]])
          for (const z of [a.min[2], a.max[2]]) {
            const v = [x / d, y / d, z / d];
            for (let k = 0; k < 3; k++) {
              const w = m[k] * v[0] + m[4 + k] * v[1] + m[8 + k] * v[2] + m[12 + k];
              min[k] = Math.min(min[k], w);
              max[k] = Math.max(max[k], w);
            }
          }
    }
    for (const c of n.children ?? []) walk(c, m, depth + 1);
  };
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) walk(root, IDENTITY, 0);
  return Number.isFinite(min[0]) ? { min, max } : null;
}

/**
 * The model scaled (evenly) and moved so its box lands on `target`: Tripo's import scales a model to about one unit
 * and centres it (a Forma valve of 0.45 m came back 2.155 times larger, probed 2026-12-06); its textured copy is put
 * back where and how large the model was. The geometry is untouched: one node above the scene's roots carries it.
 */
export function fitTo(file: Buffer, target: Bounds): Buffer {
  const glb = readGlb(file);
  const now = glbBounds(file);
  if (!glb || !now) return file;
  const size = (b: Bounds): number => Math.max(...b.max.map((v, k) => v - b.min[k]));
  const centre = (b: Bounds): number[] => b.max.map((v, k) => (v + b.min[k]) / 2);
  const s = size(target) / size(now);
  if (!Number.isFinite(s) || s <= 0) return file;
  const t = centre(target).map((c, k) => c - s * centre(now)[k]);
  if (Math.abs(s - 1) < 1e-3 && t.every((v) => Math.abs(v) < 1e-4 * size(target))) return file;
  const json = structuredClone(glb.json) as { scene?: number; scenes?: Array<{ nodes?: number[] }>; nodes?: Node[] };
  const scene = json.scenes?.[json.scene ?? 0];
  if (!scene) return file;
  json.nodes = [...(json.nodes ?? []), { name: "cascade-fit", scale: [s, s, s], translation: t, children: scene.nodes ?? [] }];
  scene.nodes = [json.nodes.length - 1];
  return packGlb(json as Parameters<typeof packGlb>[0], glb.bin, () => {
    throw new Error("Tripo's file refers to a file beside it, which was not downloaded.");
  });
}

/** Whether a .glb's geometry is Meshopt-compressed. */
export function isMeshoptGlb(file: Buffer): boolean {
  const used = (readGlb(file)?.json as Json | undefined)?.extensionsUsed ?? [];
  return COMPRESSION.some((name) => used.includes(name));
}

/** The .glb without Meshopt compression (the file itself when it has none). Throws in words on a file it cannot read. */
export async function plainGlb(file: Buffer): Promise<Buffer> {
  const glb = readGlb(file);
  if (!glb) throw new Error("Tripo's file is not a .glb model.");
  const json = structuredClone(glb.json) as Json;
  const views = json.bufferViews ?? [];
  if (!views.some(compressionOf)) return file;
  await MeshoptDecoder.ready;
  /** A buffer's bytes: the .glb's own binary part, or a data URI. A Meshopt fallback buffer has none. */
  const bytesOf = (index: number): Buffer => {
    const b = json.buffers?.[index];
    if (!b) throw new Error(`Tripo's file refers to a missing buffer (${index}).`);
    if (b.uri === undefined) {
      if (index !== 0) throw new Error("Tripo's file keeps geometry in a buffer with no data.");
      return glb.bin;
    }
    const data = /^data:[^,]*?;base64,(.*)$/s.exec(b.uri);
    if (!data) throw new Error("Tripo's file refers to a file beside it, which was not downloaded.");
    return Buffer.from(data[1], "base64");
  };
  const parts: Buffer[] = [];
  let size = 0;
  const next: View[] = views.map((v) => {
    const c = compressionOf(v);
    let bytes: Buffer;
    if (c) {
      const at = c.byteOffset ?? 0;
      const source = bytesOf(c.buffer).subarray(at, at + c.byteLength);
      const target = new Uint8Array(c.count * c.byteStride);
      MeshoptDecoder.decodeGltfBuffer(target, c.count, c.byteStride, source, c.mode, c.filter ?? "NONE");
      bytes = Buffer.from(target.buffer, target.byteOffset, target.byteLength);
    } else {
      const at = v.byteOffset ?? 0;
      bytes = bytesOf(v.buffer).subarray(at, at + v.byteLength);
    }
    // Every view starts on a 4-byte boundary (glTF asks it of vertex data).
    const pad = (4 - (size % 4)) % 4;
    if (pad) {
      parts.push(Buffer.alloc(pad));
      size += pad;
    }
    const { extensions, ...rest } = v;
    const kept = Object.fromEntries(Object.entries(extensions ?? {}).filter(([name]) => !(COMPRESSION as readonly string[]).includes(name)));
    const view: View = { ...rest, buffer: 0, byteOffset: size, byteLength: bytes.length, ...(Object.keys(kept).length ? { extensions: kept } : {}) };
    parts.push(bytes);
    size += bytes.length;
    return view;
  });
  json.bufferViews = next;
  json.buffers = [{ byteLength: size }];
  for (const key of ["extensionsUsed", "extensionsRequired"] as const) {
    const left = (json[key] ?? []).filter((name) => !(COMPRESSION as readonly string[]).includes(name));
    if (left.length) json[key] = left;
    else delete json[key];
  }
  return packGlb(json as Parameters<typeof packGlb>[0], Buffer.concat(parts), () => {
    throw new Error("Tripo's file refers to a file beside it, which was not downloaded.");
  });
}
