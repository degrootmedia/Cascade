/**
 * Adding SVG drawings and 3D models to a Mograph project: how large a drawing
 * is, and how a .gltf with files beside it becomes one self-contained .glb. A
 * model file comes from anywhere, so it may not reach outside its own folder.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isModelFile, loadModelFile, packGlb, readGlb } from "../src/main/mograph/model-import.js";
import { sizedSvg, svgSize } from "../src/main/mograph/svg-size.js";

describe("the size of an SVG", () => {
  it("is what it says itself, in any unit", () => {
    expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80px">')).toEqual({ width: 120, height: 80 });
    expect(svgSize('<?xml version="1.0"?>\n<svg width="1in" height="25.4mm" viewBox="0 0 5 5">')).toEqual({ width: 96, height: 96 });
  });

  it("is the area it draws on when it gives none, and keeps its proportions when it gives one side", () => {
    expect(svgSize('<svg viewBox="0 0 24 12">')).toEqual({ width: 24, height: 12 });
    expect(svgSize("<svg viewBox='0,0,24,12' width='100%' height='100%'>")).toEqual({ width: 24, height: 12 });
    expect(svgSize('<svg viewBox="0 0 24 12" width="48">')).toEqual({ width: 48, height: 24 });
  });

  it("is not mistaken for a line's width, and unknown when there is nothing to go by", () => {
    expect(svgSize('<svg stroke-width="3" viewBox="0 0 10 10">')).toEqual({ width: 10, height: 10 });
    expect(svgSize("<svg>")).toBeNull();
    expect(svgSize("<html></html>")).toBeNull();
  });

  it("is written into a drawing that leaves it open, and nothing else in the file changes", () => {
    const sized = (text: string): string => sizedSvg(Buffer.from(text, "utf8")).toString("utf8");
    expect(sized('<?xml version="1.0"?><svg viewBox="0 0 24 12" width="100%"><text>Größe</text><rect width="5" height="5"/></svg>')).toBe(
      '<?xml version="1.0"?><svg width="24" height="12" viewBox="0 0 24 12"><text>Größe</text><rect width="5" height="5"/></svg>'
    );
    expect(sized(`<svg aria-label="a > b" height='6' viewBox="0 0 24 12" stroke-width="2"/>`)).toBe(`<svg width="12" height="6" aria-label="a > b" viewBox="0 0 24 12" stroke-width="2"/>`);
    expect(sized("<svg><g/></svg>")).toBe("<svg><g/></svg>");
  });
});

describe("3D model files", () => {
  let dir: string;
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const points = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const gltf = (over: object = {}): object => ({
    asset: { version: "2.0" },
    buffers: [{ uri: "tri%20angle.bin", byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    images: [{ uri: "textures/skin.png" }],
    animations: [{ name: "Walk", channels: [], samplers: [] }, { channels: [], samplers: [] }],
    ...over,
  });
  const write = (name: string, content: string | Buffer): string => {
    const abs = path.join(dir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
  };
  const model = (over?: object): string => write("robot/robot.gltf", JSON.stringify(gltf(over)));

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-model-test-"));
    write("robot/tri angle.bin", points);
    write("robot/textures/skin.png", PNG);
    write("secret.bin", "not yours");
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("packs a .gltf and the files beside it into one .glb", async () => {
    const { glb, info } = await loadModelFile(model());
    expect(info.animations).toEqual(["Walk", "animation 2"]);
    expect(glb.readUInt32LE(8)).toBe(glb.length);
    const { json, bin } = readGlb(glb)!;
    expect(json.buffers).toEqual([{ byteLength: bin.length }]);
    const view = (i: number): Buffer => bin.subarray(json.bufferViews![i].byteOffset, json.bufferViews![i].byteOffset! + json.bufferViews![i].byteLength);
    expect(view(0).equals(points)).toBe(true);
    expect(json.images).toEqual([{ mimeType: "image/png", bufferView: 1 }]);
    expect(view(1).equals(PNG)).toBe(true);
  });

  it("takes a .glb, and the pictures written inside a .gltf, as they are", async () => {
    const inline = gltf({ buffers: [{ uri: `data:application/octet-stream;base64,${points.toString("base64")}`, byteLength: 36 }], images: undefined });
    const glb = packGlb(inline, Buffer.alloc(0), (uri) => Buffer.from(uri.split(",")[1], "base64"));
    const again = await loadModelFile(write("whole.glb", glb));
    expect(readGlb(again.glb)!.bin.equals(points)).toBe(true);
    const viaGltf = await loadModelFile(write("inline.gltf", JSON.stringify(inline)));
    expect(readGlb(viaGltf.glb)!.bin.equals(points)).toBe(true);
  });

  it("never reads a file outside the model's own folder, or from the web", async () => {
    for (const uri of ["../secret.bin", "..%2Fsecret.bin", path.join(dir, "secret.bin"), "file:///C:/secret.bin", "https://example.com/x.bin", "//server/share/x.bin"]) {
      await expect(loadModelFile(model({ buffers: [{ uri, byteLength: 9 }] })), uri).rejects.toThrow(/outside its own folder/);
    }
  });

  it("says in plain words what is wrong with a file it cannot use", async () => {
    await expect(loadModelFile(model({ images: [{ uri: "textures/gone.png" }] }))).rejects.toThrow('robot.gltf needs the file "textures/gone.png", which is not in its folder.');
    await expect(loadModelFile(model({ extensionsRequired: ["KHR_draco_mesh_compression"] }))).rejects.toThrow(/uses Draco compression/);
    await expect(loadModelFile(model({ asset: { version: "1.0" } }))).rejects.toThrow(/old format/);
    await expect(loadModelFile(write("junk.glb", "not a model at all, just some text"))).rejects.toThrow("junk.glb is not a readable 3D model.");
    await expect(loadModelFile(write("junk.gltf", "{"))).rejects.toThrow("junk.gltf is not a readable 3D model.");
  });

  it("are known by their name", () => {
    expect(["a.glb", "B.GLTF"].every(isModelFile)).toBe(true);
    expect(["a.obj", "glb", "a.png"].some(isModelFile)).toBe(false);
  });
});
