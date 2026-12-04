/**
 * Adding a 3D model to a Mograph project. A .glb file is kept as it is; a .gltf
 * file, which keeps its shapes and pictures in files beside it, is packed with
 * them into one .glb, so the project holds everything the model needs.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export interface ModelInfo {
  /** Names of the animations in the file. */
  animations: string[];
}

export const MODEL_EXTENSIONS = ["glb", "gltf"];
export const isModelFile = (file: string): boolean => MODEL_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase());

const MAX_BYTES = 200 * 1024 * 1024;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

/** Ways of packing a model that need a decoder the app's own pages may not run. */
const UNREADABLE: Record<string, string> = {
  KHR_draco_mesh_compression: "Draco compression",
  EXT_meshopt_compression: "Meshopt compression",
  KHR_meshopt_compression: "Meshopt compression",
  KHR_texture_basisu: "Basis (KTX2) textures",
};

interface Gltf {
  asset?: { version?: string };
  extensionsRequired?: string[];
  buffers?: Array<{ uri?: string; byteLength: number }>;
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number }>;
  images?: Array<{ uri?: string; mimeType?: string; bufferView?: number }>;
  animations?: Array<{ name?: string }>;
}

/** The two parts of a .glb file: what it describes, and its bytes. */
export function readGlb(file: Buffer): { json: Gltf; bin: Buffer } | null {
  if (file.length < 20 || file.toString("latin1", 0, 4) !== "glTF" || file.readUInt32LE(4) !== 2) return null;
  let json: Gltf | null = null;
  let bin = Buffer.alloc(0);
  for (let at = 12; at + 8 <= file.length; ) {
    const length = file.readUInt32LE(at);
    const type = file.readUInt32LE(at + 4);
    const chunk = file.subarray(at + 8, at + 8 + length);
    if (type === JSON_CHUNK) json = JSON.parse(chunk.toString("utf8")) as Gltf;
    else if (type === BIN_CHUNK) bin = Buffer.from(chunk);
    at += 8 + length;
  }
  return json ? { json, bin } : null;
}

const padded = (b: Buffer, fill: number): Buffer => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);

/** One .glb from a model's description, its bytes, and whatever `read` finds under the names it refers to. */
export function packGlb(source: Gltf, bin: Buffer, read: (uri: string) => Buffer): Buffer {
  const json = structuredClone(source);
  const parts: Buffer[] = [];
  let size = 0;
  const add = (bytes: Buffer): number => {
    const at = size;
    const whole = padded(bytes, 0);
    parts.push(whole);
    size += whole.length;
    return at;
  };
  const starts = (json.buffers ?? []).map((b) => add(b.uri === undefined ? bin : read(b.uri)));
  const views = (json.bufferViews ?? []).map((v) => ({ ...v, buffer: 0, byteOffset: (v.byteOffset ?? 0) + (starts[v.buffer] ?? 0) }));
  for (const img of json.images ?? []) {
    if (img.uri === undefined) continue;
    const bytes = read(img.uri);
    img.mimeType = bytes[0] === 0xff ? "image/jpeg" : bytes.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : "image/png";
    img.bufferView = views.push({ buffer: 0, byteOffset: add(bytes), byteLength: bytes.length }) - 1;
    delete img.uri;
  }
  if (views.length) json.bufferViews = views;
  if (size) json.buffers = [{ byteLength: size }];
  const text = padded(Buffer.from(JSON.stringify(json), "utf8"), 0x20);
  const header = Buffer.alloc(20);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + text.length + (size ? 8 + size : 0), 8);
  header.writeUInt32LE(text.length, 12);
  header.writeUInt32LE(JSON_CHUNK, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(size, 0);
  binHeader.writeUInt32LE(BIN_CHUNK, 4);
  return Buffer.concat([header, text, ...(size ? [binHeader, ...parts] : [])]);
}

/** Read a model file from disk as one self-contained .glb. Throws in plain words when it cannot be used. */
export async function loadModelFile(srcAbs: string): Promise<{ glb: Buffer; info: ModelInfo }> {
  const name = path.basename(srcAbs);
  const folder = path.dirname(srcAbs);
  const tooLarge = (): Error => new Error(`${name} is larger than 200 MB.`);
  if ((await fs.promises.stat(srcAbs)).size > MAX_BYTES) throw tooLarge();
  const file = await fs.promises.readFile(srcAbs);
  let model: { json: Gltf; bin: Buffer } | null = null;
  try {
    model = path.extname(srcAbs).toLowerCase() === ".gltf" ? { json: JSON.parse(file.toString("utf8")) as Gltf, bin: Buffer.alloc(0) } : readGlb(file);
  } catch {
    /* reported below */
  }
  if (!model?.json.asset) throw new Error(`${name} is not a readable 3D model.`);
  if (!model.json.asset.version?.startsWith("2")) throw new Error(`${name} is in an old format (glTF 1). Export it again as glTF 2.`);
  const unreadable = model.json.extensionsRequired?.map((x) => UNREADABLE[x]).find(Boolean);
  if (unreadable) throw new Error(`${name} uses ${unreadable}, which Cascade cannot read. Export it again without compression.`);
  /** A file the model refers to: only ones beside it or below it. */
  const read = (uri: string): Buffer => {
    const data = /^data:[^,]*?(;base64)?,(.*)$/s.exec(uri);
    if (data) return data[1] ? Buffer.from(data[2], "base64") : Buffer.from(decodeURIComponent(data[2]), "latin1");
    const rel = decodeURIComponent(uri);
    const abs = path.resolve(folder, rel);
    const inside = path.relative(folder, abs);
    if (/^[a-z][a-z0-9+.-]*:/i.test(rel) || !inside || inside.startsWith("..") || path.isAbsolute(inside)) throw new Error(`${name} refers to "${uri}", which is outside its own folder.`);
    if (!fs.existsSync(abs)) throw new Error(`${name} needs the file "${rel}", which is not in its folder.`);
    return fs.readFileSync(abs);
  };
  const glb = packGlb(model.json, model.bin, read);
  if (glb.length > MAX_BYTES) throw tooLarge();
  return { glb, info: { animations: (model.json.animations ?? []).map((a, i) => a.name || `animation ${i + 1}`) } };
}
