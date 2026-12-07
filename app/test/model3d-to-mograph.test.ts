/**
 * A textured model from the 3D tab reaches Mograph intact (2026-12-06): Mograph's own import (`loadModelFile`, the
 * one a drop on the Assets tab and the 3D tab's "Add to Mograph project" both use) keeps the texture picture, the
 * texture reference and the material of an uncompressed textured .glb, the shape Tripo's textured exports take. The
 * three.js drawing itself is checked in the built app (scripts/model3d-tripo-verify.mjs).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadModelFile, readGlb } from "../src/main/mograph/model-import.js";
// @ts-expect-error a plain .mjs fixture
import { checker, texturedCubeGlb } from "./fixtures/textured-glb.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-to-mograph-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a textured .glb through Mograph's import", () => {
  it("keeps its texture picture byte for byte, the texture and the material", async () => {
    const file = path.join(dir, "chest-textured.glb");
    fs.writeFileSync(file, texturedCubeGlb());
    const { glb } = await loadModelFile(file);
    const out = readGlb(glb)!;
    const json = out.json as unknown as { images: Array<{ bufferView: number; mimeType: string }>; bufferViews: Array<{ byteOffset?: number; byteLength: number }>; textures: unknown[]; materials: Array<{ pbrMetallicRoughness: { baseColorTexture: { index: number } } }> };
    expect(json.images).toHaveLength(1);
    expect(json.images[0].mimeType).toBe("image/png");
    const view = json.bufferViews[json.images[0].bufferView];
    const picture = out.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    expect(Buffer.compare(picture, checker())).toBe(0);
    expect(json.textures).toHaveLength(1);
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture.index).toBe(0);
  });

  it("refuses a compressed one in words (Draco, Meshopt, KTX2 need decoders Cascade's pages do not run)", async () => {
    const glb = texturedCubeGlb();
    const parsed = readGlb(glb)!;
    const json = { ...(parsed.json as object), extensionsUsed: ["KHR_draco_mesh_compression"], extensionsRequired: ["KHR_draco_mesh_compression"] };
    const text = Buffer.from(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4, " "), "utf8");
    const header = Buffer.alloc(12);
    header.write("glTF", 0, "latin1");
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + text.length + 8 + parsed.bin.length, 8);
    const jh = Buffer.alloc(8);
    jh.writeUInt32LE(text.length, 0);
    jh.writeUInt32LE(0x4e4f534a, 4);
    const bh = Buffer.alloc(8);
    bh.writeUInt32LE(parsed.bin.length, 0);
    bh.writeUInt32LE(0x004e4942, 4);
    const file = path.join(dir, "draco.glb");
    fs.writeFileSync(file, Buffer.concat([header, jh, text, bh, parsed.bin]));
    await expect(loadModelFile(file)).rejects.toThrow("draco.glb uses Draco compression, which Cascade cannot read. Export it again without compression.");
  });
});
