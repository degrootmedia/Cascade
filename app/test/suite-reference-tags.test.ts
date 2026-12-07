/**
 * The suites' `@[Name]` tags (tasks/todo.md, A4): which production reference a tag in a Mograph Suite or 3D Suite
 * message names (by name or alias, as in image prompts; a style reference stays a name), and Mograph Suite's copy of
 * a tagged picture or video into the video's assets (once per file, by its content).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = (process.env.TEMP ?? process.env.TMPDIR ?? "/tmp").replace(/\\/g, "/");
  return { dataDir: `${base}/cascade-suite-tags-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
// pipeline.ts (assetPath) imports scripting.ts, whose pdf-parse import does not resolve under Vitest.
vi.mock("../src/main/scripting.js", () => ({ extractScriptText: vi.fn(), isGoogleDocUrl: vi.fn(() => false) }));

import type { Production } from "../src/shared/ipc.js";
import type { MographAssetSource, MographEvent } from "../src/shared/mograph/types.js";
import { referencePictureNamed, taggableRefs, tagsIn, type TaggableRef } from "../src/main/reference-tags.js";
import * as store from "../src/main/mograph/store.js";
import { createTaggedImport } from "../src/main/mograph/tagged.js";
import { createBringFile } from "../src/main/mograph/production-files.js";
import { useTestProduction } from "./mograph-test-production.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

/** An 8 x 8 PNG of one color (each `seed` gives other bytes). */
function png(seed = 0): Buffer {
  // A real PNG, so the Assets tab's size reader reads 8 x 8: IHDR says so, the pixels do not matter here.
  const head = Buffer.from("89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc", "hex");
  return Buffer.concat([head, Buffer.from([seed, 0, 0, 0])]);
}

const filmDir = path.join(dataDir, "Test film");
const write = (rel: string, bytes: Buffer | string): string => {
  const abs = path.join(filmDir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  return abs;
};

/** A production with a character, a product and references of every kind (files on disk where they say so). */
function production(): Production {
  return {
    meta: { id: "p", name: "Test film", folder: filmDir },
    characters: [{ id: "c1", name: "Mara", aliases: ["Hero"], key: "", imagePath: "references/mara.png" }],
    products: [{ id: "pr1", name: "Northwind bottle", imagePath: "references/bottle.png" }],
    referenceCategories: [{ id: "looks", name: "Looks", kind: "style" }],
    references: [
      { id: "r1", name: "Logo", imagePath: "references/logo.png" },
      { id: "r2", name: "Noir", imagePath: "references/noir.png", categoryId: "looks" },
      { id: "r3", name: "Grain", imagePath: "references/grain.png", styleOnly: true },
      { id: "r4", name: "City night", media: "video", imagePath: "references/city.png", mediaPath: "references/city.mp4" },
      { id: "r5", name: "Theme", media: "audio", mediaPath: "references/theme.mp3" },
      { id: "r6", name: "Sketch", imagePath: "references/missing.png" },
      { id: "r7", name: "Outside", imagePath: "../outside.png" },
    ],
  } as unknown as Production;
}

describe("a production's references as the suites' tags see them", () => {
  for (const f of ["mara.png", "bottle.png", "logo.png", "noir.png", "grain.png", "city.png"]) write(`references/${f}`, png(f.length));
  write("references/city.mp4", "not really a video");
  write("references/theme.mp3", "not really audio");
  fs.writeFileSync(path.join(dataDir, "outside.png"), png(9));

  it("lists characters, products and references with their kind, style, and files that are on disk inside the folder", () => {
    const refs = taggableRefs(production());
    const by = (name: string) => refs.find((r) => r.name === name)!;
    expect(refs.map((r) => r.name)).toEqual(["Mara", "Northwind bottle", "Logo", "Noir", "Grain", "City night", "Theme", "Sketch", "Outside"]);
    expect(by("Mara")).toMatchObject({ kind: "image", styleTagged: false, aliases: ["Hero"], picture: path.join(filmDir, "references", "mara.png"), media: null });
    expect(by("Noir").styleTagged).toBe(true); // its category is a style category
    expect(by("Grain").styleTagged).toBe(true); // style only
    expect(by("Logo").styleTagged).toBe(false);
    expect(by("City night")).toMatchObject({ kind: "video", picture: path.join(filmDir, "references", "city.png"), media: path.join(filmDir, "references", "city.mp4") });
    expect(by("Theme")).toMatchObject({ kind: "audio", picture: null, media: path.join(filmDir, "references", "theme.mp3") });
    expect(by("Sketch").picture).toBeNull(); // not on disk
    expect(by("Outside").picture).toBeNull(); // outside the production's folder
  });

  it("a tag names a reference by name or alias, any case; each once, in order; an unknown tag comes back without one", () => {
    const refs = taggableRefs(production());
    const hits = tagsIn("Put @[hero] next to @[Logo], then @[Mara] again and @[Nobody]. @[logo]!", refs);
    expect(hits.map((h) => [h.tag, h.ref?.name ?? null])).toEqual([
      ["@[hero]", "Mara"],
      ["@[Logo]", "Logo"],
      ["@[Nobody]", null],
    ]);
    expect(tagsIn("no tags here", refs)).toEqual([]);
  });

  it("a tagged picture is found by its file's bare name (the Tripo tools' way), never a style reference's or a path", () => {
    const refs = taggableRefs(production());
    expect(referencePictureNamed(refs, "logo.png")).toBe(path.join(filmDir, "references", "logo.png"));
    expect(referencePictureNamed(refs, "LOGO.PNG")).toBe(path.join(filmDir, "references", "logo.png"));
    expect(referencePictureNamed(refs, "noir.png")).toBeNull();
    expect(referencePictureNamed(refs, "references/logo.png")).toBeNull();
    expect(referencePictureNamed(refs, "nothing.png")).toBeNull();
  });
});

describe("Mograph Suite brings tagged references into the video", () => {
  const PROD = useTestProduction(dataDir);
  const refsDir = path.join(dataDir, "refs");
  fs.mkdirSync(refsDir, { recursive: true });
  const logo = path.join(refsDir, "logo.png");
  fs.writeFileSync(logo, png(1));
  const sameLogo = path.join(refsDir, "logo-copy.png");
  fs.writeFileSync(sameLogo, png(1));
  const clip = path.join(refsDir, "city.mp4");
  fs.writeFileSync(clip, "video bytes");
  const notes = path.join(refsDir, "notes.txt");
  fs.writeFileSync(notes, "words");

  const refs: TaggableRef[] = [
    { id: "r1", name: "Logo", aliases: ["Brand mark"], kind: "image", styleTagged: false, picture: logo, media: null },
    { id: "r2", name: "Logo again", kind: "image", styleTagged: false, picture: sameLogo, media: null },
    { id: "r3", name: "Noir", kind: "image", styleTagged: true, picture: logo, media: null },
    { id: "r4", name: "Theme", kind: "audio", styleTagged: false, picture: null, media: clip },
    { id: "r5", name: "City night", kind: "video", styleTagged: false, picture: null, media: clip },
    { id: "r6", name: "Sketch", kind: "image", styleTagged: false, picture: null, media: null },
    { id: "r7", name: "Notes", kind: "image", styleTagged: false, picture: notes, media: null },
  ];

  function importer() {
    const events: MographEvent[] = [];
    const videos: Array<{ id: string; file: string; fromRef: MographAssetSource }> = [];
    let asked = 0;
    const assets = (id: string) => store.listAssets(id, () => ({ width: 8, height: 8 }));
    const bring = createTaggedImport({
      references: (productionId) => {
        asked += 1;
        return productionId === PROD ? refs : [];
      },
      assets,
      bringFile: createBringFile({
        assets,
        importVideo: async (id, name, file, fromRef) => {
          videos.push({ id, file, fromRef });
          return store.addImported(id, name, ".mp4", { abs: file }, { width: 1280, height: 720, durationMs: 2500, hasAudio: false, fromRef });
        },
        importModel: async () => {
          throw new Error("no models here");
        },
      }),
      emit: (_id, e) => events.push(e),
      log: () => {},
    });
    return { bring, events, videos, asked: () => asked };
  }

  it("a picture is copied into assets/ under the reference's name, says where it came from, and is shown to a seeing model", async () => {
    const video = store.createProject(PROD, "Tags one");
    const t = importer();
    const out = await t.bring(video.id, "Animate @[Logo] flying in.", true);
    expect(out.note).toBe("The production references this message tags:\n- @[Logo] is assets/Logo.png (a picture, 8 x 8), from the production's references.");
    const asset = store.listAssets(video.id).find((a) => a.rel === "assets/Logo.png")!;
    expect(asset.fromRef).toMatchObject({ id: "r1", name: "Logo" });
    expect(asset.fromRef!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.compare(fs.readFileSync(store.assetAbs(video.id, "assets/Logo.png")!), png(1))).toBe(0);
    expect(out.pictures).toEqual([{ name: "Logo.png", mime: "image/png", dataUrl: `data:image/png;base64,${png(1).toString("base64")}` }]);
    expect(t.events.filter((e) => e.type === "assets")).toHaveLength(1); // the Assets tab hears of the copy
  });

  it("tagged again (or by an alias, or another reference of the same file), the first copy is used: one file", async () => {
    const video = store.createProject(PROD, "Tags twice");
    const t = importer();
    await t.bring(video.id, "Animate @[Logo].", false);
    const again = await t.bring(video.id, "Now @[Brand mark] bigger, and @[Logo again] too.", false);
    expect(again.note).toBe(
      [
        "The production references this message tags:",
        `- @[Brand mark] (the production's "Logo") is assets/Logo.png (a picture, 8 x 8), from the production's references.`,
        "- @[Logo again] is assets/Logo.png (a picture, 8 x 8), from the production's references.",
      ].join("\n")
    );
    expect(store.listAssets(video.id).map((a) => a.name)).toEqual(["Logo.png"]);
    expect(t.events.filter((e) => e.type === "assets")).toHaveLength(1); // nothing new the second time
    expect(again.pictures).toEqual([]); // a model that cannot see is shown nothing
  });

  it("a video is converted as a drop is (its sidecar says where it came from); style, audio, missing and unknown tags stay names", async () => {
    const video = store.createProject(PROD, "Tags of every kind");
    const t = importer();
    const out = await t.bring(video.id, "@[City night] behind @[Noir] with @[Theme], @[Sketch], @[Notes] and @[Ghost].", true);
    expect(out.note.split("\n")).toEqual([
      "The production references this message tags:",
      "- @[City night] is assets/City night.mp4 (a video, 1280 x 720, 2.5 s), from the production's references.",
      "- @[Noir] is a style reference: follow its look. It is not a file of this video.",
      "- @[Theme] is an audio reference. Mograph Suite can't use audio yet, so it is only a name here.",
      "- @[Sketch] has no picture file yet, so it is only a name here.",
      "- @[Notes] could not be added to this video's assets: only png, jpg, webp, gif and svg pictures can be added",
      "- @[Ghost] is not one of this production's references.",
    ]);
    expect(t.videos).toHaveLength(1);
    expect(t.videos[0]).toMatchObject({ id: video.id, file: clip, fromRef: { id: "r5", name: "City night" } });
    expect(store.listAssets(video.id).map((a) => [a.name, a.fromRef?.name])).toEqual([["City night.mp4", "City night"]]);
    expect(out.pictures).toEqual([]); // a video is not shown as a picture
  });

  it("a message without tags reads nothing", async () => {
    const video = store.createProject(PROD, "No tags");
    const t = importer();
    expect(await t.bring(video.id, "Make it blue.", true)).toEqual({ note: "", pictures: [] });
    expect(t.asked()).toBe(0);
    expect(store.listAssets(video.id)).toEqual([]);
  });
});
