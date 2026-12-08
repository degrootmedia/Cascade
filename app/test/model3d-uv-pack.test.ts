/**
 * The UVs of parts that share a material packed together into one square (2026-12-08, uv-pack.ts). Forma's unwrap
 * gives each part the whole square. A texture belongs to a material (Tripo bakes one per part and material), so parts of
 * different materials keep their squares. Cascade packs after every Forma export, so the gallery's .glb, Add UVs and
 * every rebuild in Cascade hold the same file. Most models here share one material ("paint"): all their parts pack
 * into one square.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentTool } from "@core";
import { readGlb } from "../src/main/mograph/model-import.js";
import { glbStats } from "../src/main/model3d/glb-stats.js";
import { createSceneScript, scriptGlbSha, scriptUvPack } from "../src/main/model3d/script.js";
import { scripted } from "../src/main/model3d/session.js";
import { UV_PACK_MARGIN, packFormaExport, packUvs, partsOverlap } from "../src/main/model3d/uv-pack.js";
import { MODEL3D_UV_OVERLAP } from "../src/shared/model3d.js";
// @ts-expect-error a plain .mjs fixture
import { glbOfBoxes } from "./fixtures/standin-3d.mjs";

type Part = [string, { w: number; d: number; h: number; x: number; y: number; z: number; uv?: boolean; material?: string }];
/** A box part; `material` undefined gives the part a material of its own. */
const box = (name: string, w: number, d: number, h: number, x = 0, uv = true, material: string | undefined = "paint"): Part => [name, { w, d, h, x, y: 0, z: h / 2, uv, material }];
const THREE: Part[] = [box("body", 1, 1, 1), box("lid", 1, 1, 0.1, 2), box("knob", 0.1, 0.1, 0.1, 4)];

interface Json {
  accessors: Array<{ bufferView: number; byteOffset?: number; count: number; min?: number[]; max?: number[] }>;
  bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
  meshes: Array<{ name: string; primitives: Array<{ attributes: Record<string, number>; indices: number }> }>;
}

/** Each part's UVs and triangles, read straight from the file. */
function uvsOf(file: Buffer): Array<{ name: string; uv: number[]; tris: number[]; pos: number[] }> {
  const { json, bin } = readGlb(file)! as unknown as { json: Json; bin: Buffer };
  const floats = (a: number, comps: number): number[] => {
    const acc = json.accessors[a]!;
    const at = (json.bufferViews[acc.bufferView]!.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    return Array.from({ length: acc.count * comps }, (_, i) => bin.readFloatLE(at + i * 4));
  };
  return json.meshes.map((m) => {
    const p = m.primitives[0]!;
    const ia = json.accessors[p.indices]!;
    const at = json.bufferViews[ia.bufferView]!.byteOffset ?? 0;
    const tris = Array.from({ length: ia.count }, (_, i) => bin.readUInt16LE(at + i * 2));
    return { name: m.name, uv: p.attributes.TEXCOORD_0 !== undefined ? floats(p.attributes.TEXCOORD_0, 2) : [], tris, pos: floats(p.attributes.POSITION!, 3) };
  });
}

/** The byte ranges the UVs take in the file (where packing may write). */
function uvRanges(file: Buffer): Array<[number, number]> {
  const { json } = readGlb(file)! as unknown as { json: Json };
  const jsonLength = file.readUInt32LE(12);
  const bin0 = 20 + jsonLength + 8;
  return json.meshes.flatMap((m) => {
    const a = m.primitives[0]!.attributes.TEXCOORD_0;
    if (a === undefined) return [];
    const acc = json.accessors[a]!;
    const start = bin0 + (json.bufferViews[acc.bufferView]!.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    return [[start, start + acc.count * 8] as [number, number]];
  });
}

const signedArea = (uv: number[], a: number, b: number, c: number): number =>
  (uv[b * 2]! - uv[a * 2]!) * (uv[c * 2 + 1]! - uv[a * 2 + 1]!) - (uv[c * 2]! - uv[a * 2]!) * (uv[b * 2 + 1]! - uv[a * 2 + 1]!);

describe("packing the UVs of parts that share a material together (2026-12-08)", () => {
  it("parts of one material that each fill the square come out in one square: no overlap between or within parts, inside 0-1", () => {
    const before = glbOfBoxes(THREE);
    expect(glbStats(before).uvShared).toBeGreaterThan(0.5);
    expect(partsOverlap(before)).toBe(true);
    const r = packUvs(before)!;
    expect(r).toMatchObject({ parts: 3, islands: 18, squares: [{ materials: ["paint"], parts: 3, islands: 18 }] });
    const after = glbStats(r.bytes);
    expect(after.uvShared).toBe(0);
    expect(partsOverlap(r.bytes)).toBe(false);
    for (const p of after.parts) expect(p.uv).toMatchObject({ outside: 0, zeroArea: 0, overlap: 0, mapped: p.triangles });
    for (const p of uvsOf(r.bytes)) for (const x of p.uv) expect(x >= 0 && x <= 1).toBe(true);
  });

  it("only the UV numbers change: the file is the same size, every other byte as it was, the shape's fingerprint the same", () => {
    const before = glbOfBoxes(THREE);
    const after = packUvs(before)!.bytes;
    expect(after.length).toBe(before.length);
    const ranges = uvRanges(before);
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue;
      expect(ranges.some(([a, b]) => i >= a && i < b)).toBe(true);
    }
    const [s0, s1] = [glbStats(before), glbStats(after)];
    expect(s1.fingerprint).toBe(s0.fingerprint);
    expect(s1.parts.map((p) => [p.name, p.fingerprint, p.triangles, p.bounds])).toEqual(s0.parts.map((p) => [p.name, p.fingerprint, p.triangles, p.bounds]));
  });

  it("the same file always packs the same way, and a packed file is not packed again", () => {
    const before = glbOfBoxes(THREE);
    const once = packUvs(before)!.bytes;
    expect(packUvs(glbOfBoxes(THREE))!.bytes.equals(once)).toBe(true);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uvpack-"));
    const file = path.join(dir, "m.glb");
    fs.writeFileSync(file, before);
    expect(packFormaExport(file)).toEqual({ packed: true });
    expect(fs.readFileSync(file).equals(once)).toBe(true);
    expect(packFormaExport(file)).toEqual({ packed: false });
    expect(fs.readFileSync(file).equals(once)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(["m.glb"]);
  });

  it("every part gets the same texture detail per metre: a face's UV area follows its area in the world", () => {
    const after = uvsOf(packUvs(glbOfBoxes(THREE))!.bytes);
    // Per triangle: UV area / world area, the same for every face of every part (up to float rounding).
    const ratios = after.flatMap((p) => {
      const out: number[] = [];
      for (let t = 0; t < p.tris.length; t += 3) {
        const [a, b, c] = [p.tris[t]!, p.tris[t + 1]!, p.tris[t + 2]!];
        const P = p.pos;
        const u = [0, 1, 2].map((k) => P[b * 3 + k]! - P[a * 3 + k]!);
        const v = [0, 1, 2].map((k) => P[c * 3 + k]! - P[a * 3 + k]!);
        const world = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
        out.push(Math.abs(signedArea(p.uv, a, b, c)) / world);
      }
      return out;
    });
    const mean = ratios.reduce((s, x) => s + x, 0) / ratios.length;
    for (const r of ratios) expect(Math.abs(r / mean - 1)).toBeLessThan(0.01);
  });

  it("islands turned to fit keep their winding (a quarter turn, never a mirror), and keep the margin between them", () => {
    // Long thin parts: their faces turn to fit.
    const parts: Part[] = [box("rail", 2, 0.05, 0.05), box("post", 0.05, 0.05, 1.5, 3), box("plate", 0.6, 0.6, 0.02, 5)];
    const before = glbOfBoxes(parts);
    const after = packUvs(before)!.bytes;
    const [a0, a1] = [uvsOf(before), uvsOf(after)];
    a0.forEach((p, i) => {
      for (let t = 0; t < p.tris.length; t += 3) {
        const s0 = Math.sign(signedArea(p.uv, p.tris[t]!, p.tris[t + 1]!, p.tris[t + 2]!));
        const s1 = Math.sign(signedArea(a1[i]!.uv, p.tris[t]!, p.tris[t + 1]!, p.tris[t + 2]!));
        expect(s1).toBe(s0);
      }
    });
    // Each face is its own island (four corners): their boxes are at least the margin apart.
    const boxes = a1.flatMap((p) =>
      Array.from({ length: p.uv.length / 8 }, (_, f) => {
        const us = [0, 1, 2, 3].map((k) => p.uv[(f * 4 + k) * 2]!);
        const vs = [0, 1, 2, 3].map((k) => p.uv[(f * 4 + k) * 2 + 1]!);
        return { u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) };
      })
    );
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i]!, boxes[j]!];
        const gap = Math.max(b.u0 - a.u1, a.u0 - b.u1, b.v0 - a.v1, a.v0 - b.v1);
        expect(gap).toBeGreaterThanOrEqual(UV_PACK_MARGIN - 1e-6);
      }
    expect(glbStats(after).uvShared).toBe(0);
  });

  it("parts of different materials each keep the whole square: they do not overlap as Cascade measures it, and nothing is packed", () => {
    // The crash test dummy's case: each part its own material, so Tripo bakes each its own texture.
    const own = glbOfBoxes(THREE.map(([name, p]) => [name, { ...p, material: undefined }] as Part));
    const stats = glbStats(own);
    expect(stats.parts.map((p) => p.materials)).toEqual([["body-material"], ["lid-material"], ["knob-material"]]);
    expect(stats.uvShared).toBe(0);
    expect(partsOverlap(own)).toBe(false);
    expect(packUvs(own)).toBeNull();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uvpack-"));
    const file = path.join(dir, "m.glb");
    fs.writeFileSync(file, own);
    expect(packFormaExport(file)).toEqual({ packed: false });
    expect(fs.readFileSync(file).equals(own)).toBe(true);
  });

  it("two materials over three parts: the two parts that share one are packed into a square, the part alone keeps its UVs byte for byte", () => {
    const parts: Part[] = [box("body", 1, 1, 1, 0, true, "paint"), box("lid", 1, 1, 0.1, 2, true, "paint"), box("knob", 0.1, 0.1, 0.1, 4, true, "steel")];
    const before = glbOfBoxes(parts);
    // The paint's two parts over each other; the steel knob alone in its square.
    expect(glbStats(before).uvShared).toBeGreaterThan(0.4);
    const r = packUvs(before)!;
    expect(r).toMatchObject({ parts: 2, islands: 12, squares: [{ materials: ["paint"], parts: 2, islands: 12 }] });
    const [b0, b1] = [uvsOf(before), uvsOf(r.bytes)];
    expect(b1[2]!.uv).toEqual(b0[2]!.uv);
    expect(b1[0]!.uv).not.toEqual(b0[0]!.uv);
    const after = glbStats(r.bytes);
    expect(after.uvShared).toBe(0);
    // The knob still covers what it covered alone (Forma's layout), over the same places as the paint's parts.
    expect(after.parts[2]!.uv.coverage).toBe(glbStats(before).parts[2]!.uv.coverage);
    for (const p of after.parts) expect(p.uv).toMatchObject({ outside: 0, overlap: 0, mapped: p.triangles });
  });

  it("a part of two materials joins both: its square holds every part of either material", () => {
    // body, lid and knob each have their own material; the body's triangles are split between the lid's and the knob's.
    const own = glbOfBoxes(THREE.map(([name, p]) => [name, { ...p, material: undefined }] as Part));
    const { json, bin } = readGlb(own)! as unknown as { json: { accessors: Array<{ byteOffset?: number; count: number }>; meshes: Array<{ primitives: Array<{ indices: number; material: number }> }> }; bin: Buffer };
    const p = json.meshes[0]!.primitives[0]!;
    const ia = json.accessors[p.indices]!;
    const half = ia.count / 2;
    json.accessors.push({ ...ia, count: half }, { ...ia, byteOffset: (ia.byteOffset ?? 0) + half * 2, count: half });
    json.meshes[0]!.primitives = [
      { ...p, indices: json.accessors.length - 2, material: 1 },
      { ...p, indices: json.accessors.length - 1, material: 2 },
    ];
    let text = Buffer.from(JSON.stringify(json));
    if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
    const head = Buffer.alloc(12);
    head.write("glTF", 0, "latin1");
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(28 + text.length + bin.length, 8);
    const chunk = (type: number, b: Buffer): Buffer => Buffer.concat([Buffer.from(new Uint32Array([b.length, type]).buffer), b]);
    const split = Buffer.concat([head, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)]);

    expect(glbStats(split).uvShared).toBeGreaterThan(0.3);
    const r = packUvs(split)!;
    expect(r).toMatchObject({ parts: 3, squares: [{ materials: ["knob-material", "lid-material"], parts: 3 }] });
    expect(glbStats(r.bytes).uvShared).toBe(0);
  });

  it("nothing to pack together: one part, or no UVs; a part without UVs is left without", () => {
    expect(packUvs(glbOfBoxes([box("solo", 1, 1, 1)]))).toBeNull();
    expect(packUvs(glbOfBoxes([box("a", 1, 1, 1, 0, false), box("b", 1, 1, 1, 2, false)]))).toBeNull();
    const mixed = glbOfBoxes([box("a", 1, 1, 1), box("b", 1, 1, 1, 2), box("bare", 1, 1, 1, 4, false)]);
    const out = glbStats(packUvs(mixed)!.bytes);
    expect(out.parts.find((p) => p.name === "bare")!.uv.mapped).toBe(0);
    expect(out.uvShared).toBe(0);
  });

  it("an accessor that states its UVs' bounds gets the new ones; the file still reads", () => {
    const src = glbOfBoxes(THREE);
    const { json, bin } = readGlb(src)! as unknown as { json: Json & Record<string, unknown>; bin: Buffer };
    for (const m of json.meshes) {
      const a = json.accessors[m.primitives[0]!.attributes.TEXCOORD_0!]!;
      a.min = [0, 0];
      a.max = [1, 1];
    }
    let text = Buffer.from(JSON.stringify(json));
    if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
    const head = Buffer.alloc(12);
    head.write("glTF", 0, "latin1");
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(28 + text.length + bin.length, 8);
    const chunk = (type: number, b: Buffer): Buffer => Buffer.concat([Buffer.from(new Uint32Array([b.length, type]).buffer), b]);
    const stated = Buffer.concat([head, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)]);
    const out = packUvs(stated)!.bytes;
    const read = readGlb(out)! as unknown as { json: Json };
    const parts = uvsOf(out);
    read.json.meshes.forEach((m, i) => {
      const a = read.json.accessors[m.primitives[0]!.attributes.TEXCOORD_0!]!;
      const us = parts[i]!.uv.filter((_, k) => k % 2 === 0);
      const vs = parts[i]!.uv.filter((_, k) => k % 2 === 1);
      expect(a.min).toEqual([Math.min(...us), Math.min(...vs)]);
      expect(a.max).toEqual([Math.max(...us), Math.max(...vs)]);
    });
    expect(glbStats(out).uvShared).toBe(0);
  });

  it("primitives over one vertex buffer (a part of two materials) are packed as one set; stated bounds cover every vertex, used or not", () => {
    type Prim = { attributes: Record<string, number>; indices: number };
    type Acc = { bufferView: number; byteOffset?: number; count: number; min?: number[]; max?: number[] };
    /** The file with its JSON edited (the BIN chunk as it was). */
    const rewritten = (src: Buffer, edit: (json: { accessors: Acc[]; meshes: Array<{ primitives: Prim[] }> }) => void): Buffer => {
      const { json, bin } = readGlb(src)! as unknown as { json: { accessors: Acc[]; meshes: Array<{ primitives: Prim[] }> }; bin: Buffer };
      edit(json);
      let text = Buffer.from(JSON.stringify(json));
      if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
      const head = Buffer.alloc(12);
      head.write("glTF", 0, "latin1");
      head.writeUInt32LE(2, 4);
      head.writeUInt32LE(28 + text.length + bin.length, 8);
      const chunk = (type: number, b: Buffer): Buffer => Buffer.concat([Buffer.from(new Uint32Array([b.length, type]).buffer), b]);
      return Buffer.concat([head, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)]);
    };
    // The body's triangles in two primitives (two materials) over the same vertices and UVs.
    const twoMaterials = rewritten(glbOfBoxes(THREE), (json) => {
      const mesh = json.meshes[0]!;
      const p = mesh.primitives[0]!;
      const ia = json.accessors[p.indices]!;
      const half = ia.count / 2;
      json.accessors.push({ ...ia, count: half }, { ...ia, byteOffset: (ia.byteOffset ?? 0) + half * 2, count: half });
      mesh.primitives = [{ ...p, indices: json.accessors.length - 2 }, { ...p, indices: json.accessors.length - 1 }];
    });
    expect(glbStats(twoMaterials).uvShared).toBeGreaterThan(0.5);
    const packed = packUvs(twoMaterials)!;
    expect(packed).toMatchObject({ parts: 3, islands: 18 });
    const stats = glbStats(packed.bytes);
    expect(stats.uvShared).toBe(0);
    for (const p of stats.parts) expect(p.uv).toMatchObject({ outside: 0, overlap: 0, mapped: p.triangles });

    // Half the body's vertices used by no triangle: they keep their old UVs, and the stated bounds include them.
    const unused = rewritten(glbOfBoxes(THREE), (json) => {
      const p = json.meshes[0]!.primitives[0]!;
      const ia = json.accessors[p.indices]!;
      json.accessors.push({ ...ia, count: ia.count / 2 });
      p.indices = json.accessors.length - 1;
      for (const m of json.meshes) Object.assign(json.accessors[m.primitives[0]!.attributes.TEXCOORD_0!]!, { min: [0, 0], max: [1, 1] });
    });
    const out = packUvs(unused)!.bytes;
    const read = readGlb(out)! as unknown as { json: Json };
    uvsOf(out).forEach((part, i) => {
      const a = read.json.accessors[read.json.meshes[i]!.primitives[0]!.attributes.TEXCOORD_0!]!;
      const us = part.uv.filter((_, k) => k % 2 === 0);
      const vs = part.uv.filter((_, k) => k % 2 === 1);
      expect(a.min).toEqual([Math.min(...us), Math.min(...vs)]);
      expect(a.max).toEqual([Math.max(...us), Math.max(...vs)]);
    });
    expect(glbStats(out).uvShared).toBe(0);
  });

  it("UVs it cannot rewrite (quantized, as a compressed export writes them) are refused in words, the file untouched", () => {
    const src = glbOfBoxes(THREE);
    const { json, bin } = readGlb(src)! as unknown as { json: Json & { accessors: Array<Record<string, unknown>> }; bin: Buffer };
    json.accessors[json.meshes[0]!.primitives[0]!.attributes.TEXCOORD_0!]!.componentType = 5123;
    json.accessors[json.meshes[0]!.primitives[0]!.attributes.TEXCOORD_0!]!.normalized = true;
    let text = Buffer.from(JSON.stringify(json));
    if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
    const head = Buffer.alloc(12);
    head.write("glTF", 0, "latin1");
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(28 + text.length + bin.length, 8);
    const chunk = (type: number, b: Buffer): Buffer => Buffer.concat([Buffer.from(new Uint32Array([b.length, type]).buffer), b]);
    const quantized = Buffer.concat([head, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)]);
    expect(() => packUvs(quantized)).toThrow("Cascade cannot pack its UVs: its UVs are not stored as plain numbers (a compressed or quantized file).");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uvpack-"));
    const file = path.join(dir, "q.glb");
    fs.writeFileSync(file, quantized);
    const r = packFormaExport(file);
    if (partsOverlap(quantized)) expect(r).toEqual({ packed: false, error: "Cascade cannot pack its UVs: its UVs are not stored as plain numbers (a compressed or quantized file)." });
    else expect(r).toEqual({ packed: false });
    expect(fs.readFileSync(file).equals(quantized)).toBe(true);
  });

  it("the chat's Forma export (scripted): the .glb is packed before its hash is kept, the script says so, and the same export again gives the same file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uvpack-"));
    const raw = glbOfBoxes(THREE);
    // A Forma "export" that writes what Forma writes: each part over the whole square.
    const tool: AgentTool = {
      definition: { type: "function", function: { name: "forma__export", description: "", parameters: { type: "object", properties: {} } } },
      requiresApproval: false,
      run: async (args) => {
        fs.writeFileSync(String(args.path), raw);
        return "OK wrote";
      },
    } as AgentTool;
    const script = createSceneScript();
    script.evaluated("body = box(1,1,1) | unwrap()", true, "OK");
    const exp = scripted(tool, "export", script);
    const file = path.join(dir, "pot.glb");
    await exp.run({ path: file, scene: true }, dir);
    const first = fs.readFileSync(file);
    expect(glbStats(first).uvShared).toBe(0);
    expect(first.equals(packUvs(raw)!.bytes)).toBe(true);
    const text = fs.readFileSync(path.join(dir, "pot.forma"), "utf8");
    expect(scriptGlbSha(text)).toBe(createHash("sha256").update(first).digest("hex"));
    expect(scriptUvPack(text)).toBe(true);
    expect(text).toContain("#: After Forma writes pot.glb, Cascade packs the UVs of parts that share a material together, one square per material (UV pack 2): Forma's unwrap gives each part the whole square.");
    // A script saved by UV pack 1 still says its .glb was packed.
    expect(scriptUvPack("#: After Forma writes pot.glb, Cascade packs every part's UVs together into one square (UV pack 1): Forma's unwrap gives each part the whole square.")).toBe(true);
    // A rebuild exports the same: the same packed bytes, so the script still knows its .glb.
    await exp.run({ path: file, scene: true }, dir);
    expect(fs.readFileSync(file).equals(first)).toBe(true);
    expect(scriptGlbSha(fs.readFileSync(path.join(dir, "pot.forma"), "utf8"))).toBe(scriptGlbSha(text));
    // A .png of it written later keeps the note (the .glb is not written again).
    await exp.run({ path: path.join(dir, "pot.png") }, dir);
    expect(scriptUvPack(fs.readFileSync(path.join(dir, "pot.forma"), "utf8"))).toBe(true);
  });

  it("the overlap a part has within itself counts toward MODEL3D_UV_OVERLAP only per part: shared counts parts against each other", () => {
    // One part laid over itself: uvShared is about parts, so it stays 0.
    const self = glbStats(glbOfBoxes([box("baseOverlap", 1, 1, 1)]));
    expect(self.parts[0]!.uv.overlap).toBeGreaterThan(MODEL3D_UV_OVERLAP);
    expect(self.uvShared).toBe(0);
  });
});
