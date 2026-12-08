/**
 * A small textured model for tests and the built-app check: a 0.5 m cube with UVs and a 64 x 64 checker picture as its
 * base-colour texture, packed as one .glb (glTF 2.0, no compression). `tripoStyleGlb` packs it as Tripo delivers its
 * models (Meshopt-compressed, one unit across). Also a plain PNG writer for its preview. Pure Node (zlib), plus
 * meshoptimizer's encoder for the Tripo-style file.
 */
import * as zlib from "node:zlib";

/** A PNG of `w` x `h` RGB pixels from `pixel(x, y) -> [r, g, b]`. */
export function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** The checker texture: orange and dark blue squares, 8 px each. */
export const checker = () => png(64, 64, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [235, 120, 30] : [20, 40, 90]));

const pad4 = (b, fill = 0) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);

/**
 * The textured cube as a .glb. `half`: half its edge (0.25: a 0.5 m cube); `lift`: how far its centre sits above the
 * origin (a model standing on the ground, as Forma's do). `uvs` (2026-12-08): "atlas", its six faces packed side by
 * side in the 0-1 square (3 x 2, as a textured model's are); "faces", each face over the whole square (they overlap:
 * not packed); "none", no UVs at all; "zero", every UV at the square's corner (collapsed: nothing to paint).
 */
export function texturedCubeGlb({ half = 0.25, lift = 0, uvs = "atlas" } = {}) {
  return cubeGltf({ half, lift, uvs }).glb();
}

/**
 * The textured cube (one unit, centred) with one animation clip, as Tripo's export bakes a retargeted motion into a
 * .glb: `clip` turns the cube half a turn about Y in one second (a node animation; enough for Mograph's clip list).
 */
export function animatedCubeGlb({ clip = "walk" } = {}) {
  const { json, parts } = cubeGltf({ half: 0.5, lift: 0 });
  const at = parts.reduce((n, p) => n + p.length, 0);
  const times = Buffer.from(new Float32Array([0, 1]).buffer);
  const turns = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 1, 0, 0]).buffer);
  json.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: times.length }, { buffer: 0, byteOffset: at + times.length, byteLength: turns.length });
  json.accessors.push({ bufferView: 5, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] }, { bufferView: 6, componentType: 5126, count: 2, type: "VEC4" });
  json.animations = [{ name: clip, samplers: [{ input: 4, output: 5, interpolation: "LINEAR" }], channels: [{ sampler: 0, target: { node: 0, path: "rotation" } }] }];
  json.buffers = [{ byteLength: at + times.length + turns.length }];
  return packed(json, Buffer.concat([...parts, times, turns]));
}

/**
 * The textured cube as Tripo delivers models (2026-12-06): packed by gltfpack, its geometry compressed with Meshopt
 * (`EXT_meshopt_compression`, required, with a fallback buffer that holds no data), scaled to one unit and centred.
 * Uses meshoptimizer's own encoder (a dev dependency).
 */
export async function tripoStyleGlb() {
  const { MeshoptEncoder } = await import("meshoptimizer/encoder");
  await MeshoptEncoder.ready;
  const { json, parts } = cubeGltf({ half: 0.5, lift: 0 });
  json.asset.generator = "gltfpack 1.2 (test fixture)";
  const compressed = [];
  const fallback = [];
  let at = 0;
  let back = 0;
  const views = json.bufferViews.map((v, i) => {
    if (i === 4) {
      // The picture stays as it is.
      const view = { buffer: 0, byteOffset: at, byteLength: parts[i].length };
      compressed.push(pad4(parts[i]));
      at += pad4(parts[i]).length;
      return view;
    }
    const triangles = i === 3;
    const stride = triangles ? 2 : [12, 12, 8][i];
    const count = triangles ? 36 : 24;
    const source = new Uint8Array(parts[i].buffer, parts[i].byteOffset, count * stride);
    const data = Buffer.from(MeshoptEncoder.encodeGltfBuffer(source, count, stride, triangles ? "TRIANGLES" : "ATTRIBUTES"));
    const view = {
      buffer: 1,
      byteOffset: back,
      byteLength: count * stride,
      ...(triangles ? {} : { byteStride: stride }),
      target: v.target,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: at, byteLength: data.length, byteStride: stride, count, mode: triangles ? "TRIANGLES" : "ATTRIBUTES" } },
    };
    compressed.push(pad4(data));
    at += pad4(data).length;
    back += pad4(Buffer.alloc(count * stride)).length;
    return view;
  });
  json.bufferViews = views;
  json.buffers = [{ byteLength: at }, { byteLength: back, extensions: { EXT_meshopt_compression: { fallback: true } } }];
  json.extensionsUsed = ["EXT_meshopt_compression"];
  json.extensionsRequired = ["EXT_meshopt_compression"];
  return packed(json, Buffer.concat(compressed));
}

function packed(json, bin) {
  const text = pad4(Buffer.from(JSON.stringify(json), "utf8"), 0x20);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(text.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(bin.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, text, bh, bin]);
}

function cubeGltf({ half, lift, uvs = "atlas" }) {
  const s = half;
  // Six faces, four corners each: position, normal, uv.
  const faces = [
    [[0, 0, 1], [[-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]]],
    [[0, 0, -1], [[s, -s, -s], [-s, -s, -s], [-s, s, -s], [s, s, -s]]],
    [[1, 0, 0], [[s, -s, s], [s, -s, -s], [s, s, -s], [s, s, s]]],
    [[-1, 0, 0], [[-s, -s, -s], [-s, -s, s], [-s, s, s], [-s, s, -s]]],
    [[0, 1, 0], [[-s, s, s], [s, s, s], [s, s, -s], [-s, s, -s]]],
    [[0, -1, 0], [[-s, -s, -s], [s, -s, -s], [s, -s, s], [-s, -s, s]]],
  ];
  const uv = [[0, 1], [1, 1], [1, 0], [0, 0]];
  /** A face's corner in the square: the whole square, or its cell of a 3 x 2 atlas (a 1% margin round each). */
  const place = (f, [u, v]) => {
    if (uvs === "zero") return [0, 0];
    if (uvs !== "atlas") return [u, v];
    const m = 0.01;
    const [c, r] = [f % 3, Math.floor(f / 3)];
    return [c / 3 + m + u * (1 / 3 - 2 * m), r / 2 + m + v * (1 / 2 - 2 * m)];
  };
  const pos = [];
  const nrm = [];
  const tex = [];
  const idx = [];
  faces.forEach(([n, corners], f) => {
    for (let i = 0; i < 4; i++) {
      pos.push(corners[i][0], corners[i][1] + lift, corners[i][2]);
      nrm.push(...n);
      tex.push(...place(f, uv[i]));
    }
    const b = f * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const P = Buffer.from(new Float32Array(pos).buffer);
  const N = Buffer.from(new Float32Array(nrm).buffer);
  const T = Buffer.from(new Float32Array(tex).buffer);
  const I = pad4(Buffer.from(new Uint16Array(idx).buffer));
  const IMG = pad4(checker());
  const parts = [P, N, T, I, IMG];
  const offsets = [];
  let at = 0;
  for (const p of parts) {
    offsets.push(at);
    at += p.length;
  }
  const json = {
    asset: { version: "2.0", generator: "cascade test fixture" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "crate" }],
    meshes: [{ name: "crate", primitives: [{ attributes: { POSITION: 0, NORMAL: 1, ...(uvs === "none" ? {} : { TEXCOORD_0: 2 }) }, indices: 3, material: 0 }] }],
    materials: [{ name: "painted", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987 }],
    images: [{ bufferView: 4, mimeType: "image/png" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-s, -s + lift, -s], max: [s, s + lift, s] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 24, type: "VEC2" },
      { bufferView: 3, componentType: 5123, count: 36, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: P.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[1], byteLength: N.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[2], byteLength: T.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[3], byteLength: idx.length * 2, target: 34963 },
      { buffer: 0, byteOffset: offsets[4], byteLength: checker().length },
    ],
    buffers: [{ byteLength: at }],
  };
  return { json, parts, glb: () => packed(json, Buffer.concat(parts)) };
}
