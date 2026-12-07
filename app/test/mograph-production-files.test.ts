/**
 * Mograph Suite's "From this production" (tasks/todo.md, B2): the production's files a video can use (its references'
 * pictures and videos, 3D Suite's models, Image Suite's pictures), as the Assets tab lists them, and the copy into a
 * video's assets, once per file.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = (process.env.TEMP ?? process.env.TMPDIR ?? "/tmp").replace(/\\/g, "/");
  return { dataDir: `${base}/cascade-prod-files-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import type { Model3dModel } from "../src/shared/model3d.js";
import type { TaggableRef } from "../src/main/reference-tags.js";
import * as store from "../src/main/mograph/store.js";
import { createBringFile, listProductionFiles, type ProductionFilesDeps } from "../src/main/mograph/production-files.js";
import { useTestProduction } from "./mograph-test-production.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const PROD = useTestProduction(dataDir);
const film = (...parts: string[]): string => path.join(dataDir, "Test film", ...parts);
/** An 8 x 8 PNG header (each `seed` gives other bytes). */
const png = (seed = 0): Buffer => Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc", "hex"), Buffer.from([seed, 0, 0, 0])]);
const put = (abs: string, bytes: Buffer | string): string => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  return abs;
};

const logo = put(film("references", "Logo.png"), png(1));
const city = put(film("references", "City night.mp4"), "video bytes");
const cityPoster = put(film("references", "City night.jpg"), png(2));
const theme = put(film("references", "Theme.mp3"), "audio");
const elsewhere = put(path.join(dataDir, "Elsewhere", "far.png"), png(3));
put(film("3d", "chest.glb"), "glTF chest");
put(film("3d", "chest.png"), png(4));
put(film("3d", "crate.glb"), "glTF crate");
const sunset = put(film("suite", "sunset.png"), png(5));
const notes = put(film("suite", "notes.txt"), "words");

const refs: TaggableRef[] = [
  { id: "r1", name: "Logo", kind: "image", styleTagged: false, picture: logo, media: null },
  { id: "r2", name: "City night", kind: "video", styleTagged: false, picture: cityPoster, media: city },
  { id: "r3", name: "Theme", kind: "audio", styleTagged: false, picture: null, media: theme },
  { id: "r4", name: "Sketch", kind: "image", styleTagged: false, picture: null, media: null },
  { id: "r5", name: "Far away", kind: "image", styleTagged: false, picture: elsewhere, media: null },
];
const glb = (stem: string) => ({ name: `${stem}.glb`, ext: "glb", bytes: 1, mtimeMs: 1 });
const models: Model3dModel[] = [
  { stem: "chest", files: [glb("chest"), { name: "chest.png", ext: "png", bytes: 1, mtimeMs: 1 }], preview: "chest.png", mtimeMs: 2 },
  { stem: "crate", files: [glb("crate")], preview: null, mtimeMs: 1 },
  { stem: "pictures only", files: [{ name: "fox.png", ext: "png", bytes: 1, mtimeMs: 1 }], preview: "fox.png", mtimeMs: 0 },
];
const deps: ProductionFilesDeps = {
  folder: (id) => (id === PROD ? film() : null),
  references: () => refs,
  models: () => models,
  modelFile: (_id, name) => film("3d", name),
  imageResults: () => [
    { id: "e2", prompt: "A sunset over @[City night]. Warm light, long shadows.", file: sunset },
    { id: "e1", prompt: "Notes", file: notes },
    { id: "e0", prompt: "Gone", file: film("suite", "gone.png") },
  ],
};
const url = (rel: string): string => `cascade-media://${PROD}/${encodeURIComponent(rel)}`;

describe("listProductionFiles", () => {
  it("lists the references' pictures and videos, 3D Suite's models with a .glb, and Image Suite's pictures, each with its picture as the production serves it", () => {
    const items = listProductionFiles(deps, PROD).map(({ source: _source, ...item }) => item);
    expect(items).toEqual([
      { key: "ref:r1", group: "references", name: "Logo", kind: "image", thumb: url("references/Logo.png") },
      { key: "ref:r2", group: "references", name: "City night", kind: "video", thumb: url("references/City night.jpg") },
      // (A picture outside the production's folder is not served: no picture, but it can still be used.)
      { key: "ref:r5", group: "references", name: "Far away", kind: "image", thumb: null },
      { key: "model:chest", group: "models", name: "chest", kind: "model", thumb: url("3d/chest.png") },
      { key: "model:crate", group: "models", name: "crate", kind: "model", thumb: null },
      // Named from its prompt's first sentence; a file that is not a picture, or is gone, is left out.
      { key: "image:e2", group: "images", name: "A sunset over City night", kind: "image", thumb: url("suite/sunset.png") },
    ]);
  });

  it("is empty for a production that is gone", () => {
    expect(listProductionFiles(deps, "gone")).toEqual([]);
  });
});

describe("bringFile: a production's file in a video's assets, once per file", () => {
  function bring() {
    const imported: string[] = [];
    const assets = (id: string) => store.listAssets(id, () => ({ width: 8, height: 8 }));
    const fn = createBringFile({
      assets,
      importVideo: async (id, name, file, fromRef) => {
        imported.push(`video ${name}`);
        return store.addImported(id, name, ".mp4", { abs: file }, { width: 1280, height: 720, durationMs: 2000, hasAudio: false, fromRef });
      },
      importModel: async (id, name, file, fromRef) => {
        imported.push(`model ${name}`);
        return store.addImported(id, name, ".glb", { abs: file }, { animations: [], fromRef });
      },
    });
    return { fn, imported };
  }
  const sourceOf = (key: string) => listProductionFiles(deps, PROD).find((i) => i.key === key)!.source;

  it("copies a picture under its name, says where it came from, and uses that copy again for the same file", async () => {
    const video = store.createProject(PROD, "From production");
    const b = bring();
    const first = await b.fn(video.id, sourceOf("image:e2"));
    expect(first.made).toBe(true);
    expect(first.asset).toMatchObject({ rel: "assets/A sunset over City night.png", kind: "image", fromRef: { id: "image:e2", name: "A sunset over City night" } });
    const again = await b.fn(video.id, sourceOf("image:e2"));
    expect(again).toEqual({ asset: first.asset, made: false });
    expect(store.listAssets(video.id)).toHaveLength(1);
  });

  it("a video is converted and a model imported, as a drop does it", async () => {
    const video = store.createProject(PROD, "Clips and models");
    const b = bring();
    const clip = await b.fn(video.id, sourceOf("ref:r2"));
    const model = await b.fn(video.id, sourceOf("model:chest"));
    expect(b.imported).toEqual(["video City night", "model chest"]);
    expect(clip.asset).toMatchObject({ rel: "assets/City night.mp4", kind: "video", fromRef: { id: "r2", name: "City night" } });
    expect(model.asset).toMatchObject({ rel: "assets/chest.glb", kind: "model", fromRef: { id: "model:chest", name: "chest" } });
    expect((await b.fn(video.id, sourceOf("model:chest"))).made).toBe(false);
    expect(b.imported).toHaveLength(2);
  });
});
