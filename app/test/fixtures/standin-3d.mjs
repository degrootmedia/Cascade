/**
 * What the 3D stand-ins share (forma-standin.mjs in its parts mode, blender-standin.mjs): real pictures that carry
 * what they show (a PNG with a `tEXt` chunk "cascade" holding JSON, so a test's fake judge can read the scene it was
 * shown), and real .glb files of boxes, one node per part, written the same byte for byte for the same scene.
 */
import { Buffer } from "node:buffer";
import { crc32 } from "node:zlib";

/** An 8 x 8 red square (a real PNG). */
export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4o6GBFTEMLQkAe3tLAfuiUfAAAAAASUVORK5CYII=";

/** The red square with `value` as JSON in a tEXt chunk "cascade" (after the header chunk). */
export function pngWithText(value) {
  const png = Buffer.from(PNG, "base64");
  const data = Buffer.concat([Buffer.from("cascade\0", "latin1"), Buffer.from(JSON.stringify(value), "latin1")]);
  const type = Buffer.from("tEXt", "latin1");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0);
  // The signature (8 bytes) and IHDR (4 + 4 + 13 + 4) come first.
  return Buffer.concat([png.subarray(0, 33), len, type, data, crc, png.subarray(33)]);
}

/** The corners of a box (bit 0: +x, bit 1: +y, bit 2: +z) and its six faces as quads. */
const FACES = [
  [0, 4, 6, 2],
  [1, 3, 7, 5],
  [0, 1, 5, 4],
  [2, 6, 7, 3],
  [0, 2, 3, 1],
  [4, 5, 7, 6],
];
/** The face left out of an open box (+y in glTF: its top). */
const TOP = 3;

/**
 * A .glb of boxes, one node per part, in Forma's way: Forma is Z up in metres, glTF Y up, so a box `w` wide (x), `d`
 * deep (y) and `h` high (z) centred at (x, y, z) is the node at [x, z, -y] with half sizes [w, h, d] / 2.
 * `parts`: [name, { w, d, h, x, y, z, color?: [r, g, b], open?: boolean, uv?: boolean, material?: string }] in order
 * (`uv`: unwrapped). Each part has a material of its own ("<name>-material"); parts given the same `material` share one
 * material of that name (the first one's colour).
 */
export function glbOfBoxes(parts) {
  const nodes = [];
  const meshes = [];
  const materials = [];
  const accessors = [];
  const bufferViews = [];
  const chunks = [];
  let offset = 0;
  const push = (buf, target) => {
    const at = offset;
    const pad = (4 - (buf.length % 4)) % 4;
    chunks.push(buf, Buffer.alloc(pad));
    offset += buf.length + pad;
    bufferViews.push({ buffer: 0, byteOffset: at, byteLength: buf.length, target });
    return bufferViews.length - 1;
  };
  parts.forEach(([name, p], i) => {
    const half = [p.w / 2, p.h / 2, p.d / 2];
    const corner = (c) => [0, 1, 2].map((k) => ((c >> k) & 1 ? half[k] : -half[k]));
    let pos;
    let uv = null;
    const tris = [];
    if (p.uv) {
      // Unwrapped (forma-standin's `unwrap`): split at the seams as Forma's is, four corners a face, each face in its
      // cell of a 3 x 2 atlas; a part named "...Overlap..." gets every face over the whole square (not packed).
      const corners = [];
      const uvs = [];
      const square = [[0, 0], [1, 0], [1, 1], [0, 1]];
      FACES.forEach((q, f) => {
        if (p.open && f === TOP) return;
        const b = corners.length / 3;
        for (const c of q) corners.push(...corner(c));
        const [col, row] = [f % 3, Math.floor(f / 3)];
        for (const [u, v] of square) uvs.push(...(/Overlap/.test(name) ? [u, v] : [col / 3 + 0.01 + u * (1 / 3 - 0.02), row / 2 + 0.01 + v * (1 / 2 - 0.02)]));
        tris.push(b, b + 1, b + 2, b, b + 2, b + 3);
      });
      pos = new Float32Array(corners);
      uv = new Float32Array(uvs);
    } else {
      pos = new Float32Array(24);
      for (let c = 0; c < 8; c++) pos.set(corner(c), c * 3);
      FACES.forEach((q, f) => {
        if (p.open && f === TOP) return;
        tris.push(q[0], q[1], q[2], q[0], q[2], q[3]);
      });
    }
    const idx = new Uint16Array(tris);
    const pv = push(Buffer.from(pos.buffer), 34962);
    const iv = push(Buffer.from(idx.buffer), 34963);
    accessors.push({ bufferView: pv, componentType: 5126, count: pos.length / 3, type: "VEC3", min: half.map((v) => -v), max: half });
    const posAt = accessors.length - 1;
    accessors.push({ bufferView: iv, componentType: 5123, count: idx.length, type: "SCALAR" });
    const idxAt = accessors.length - 1;
    let uvAt = null;
    if (uv) {
      accessors.push({ bufferView: push(Buffer.from(uv.buffer), 34962), componentType: 5126, count: uv.length / 2, type: "VEC2" });
      uvAt = accessors.length - 1;
    }
    const [r, g, b] = p.color ?? [0.8, 0.8, 0.8];
    const materialName = p.material ?? `${name}-material`;
    let material = materials.findIndex((m) => m.name === materialName);
    if (material < 0) {
      materials.push({ name: materialName, pbrMetallicRoughness: { baseColorFactor: [r, g, b, 1], metallicFactor: 0, roughnessFactor: 0.6 } });
      material = materials.length - 1;
    }
    meshes.push({ name, primitives: [{ attributes: { POSITION: posAt, ...(uvAt !== null ? { TEXCOORD_0: uvAt } : {}) }, indices: idxAt, material }] });
    nodes.push({ name, mesh: i, translation: [p.x, p.z, -p.y] });
  });
  const bin = Buffer.concat(chunks);
  const json = {
    asset: { version: "2.0", generator: "cascade 3d stand-in" },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    ...(meshes.length ? { meshes, materials, accessors, bufferViews, buffers: [{ byteLength: bin.length }] } : {}),
  };
  let text = Buffer.from(JSON.stringify(json), "utf8");
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(text.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  const total = 12 + 8 + text.length + (bin.length ? 8 + bin.length : 0);
  header.writeUInt32LE(total, 8);
  return Buffer.concat([header, jsonHead, text, ...(bin.length ? [binHead, bin] : [])]);
}
