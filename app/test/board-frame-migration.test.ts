/**
 * Board frame migrations on load: a legacy PNG frame becomes a JPEG (PNG kept
 * in `originals/` under the same tag), and a frame stored flat under `boards/`
 * moves into its shot's folder. Either way every place that named the old file
 * follows it: the frame, its history, the image node's takes, an edit node's
 * take of the same file, and the media registry. Before this, only the frame
 * itself was repointed and the output pipe then copied the dead path back.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-board-frames-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { loadProduction } from "../src/main/productions.js";
import { originalForJpegRel } from "../src/main/pipeline.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const storeDir = () => path.join(dataDir, "productions");

/** A production saved by an older version (schema 2): its shot already moved
 *  its frames into the image node and piped them to the frame. */
function seed(id: string, shot: Record<string, unknown>, files: Record<string, string>, media: unknown[] = []): string {
  const folder = path.join(dataDir, "work", id);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
    fs.writeFileSync(path.join(folder, rel), body);
  }
  fs.mkdirSync(storeDir(), { recursive: true });
  const doc = {
    meta: { id, name: id, folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "S1", shots: [{ id: "s1", number: "0100", audio: "a", visual: "v", graphMigrated: true, ...shot }] }],
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    media,
    schemaVersion: 2,
  };
  fs.writeFileSync(path.join(storeDir(), `${id}.json`), JSON.stringify(doc), "utf8");
  return folder;
}

const take = (p: string, extra: Record<string, unknown> = {}) => ({ path: p, prompt: "", model: "auto", at: "", ...extra });

describe("legacy PNG frames on load", () => {
  it("converts the frame and its history, and every take and the registry follow", () => {
    const a = "boards/0100/shot-0100-olda.png";
    const b = "boards/0100/shot-0100-oldb.png";
    const folder = seed("png1", {
      artwork: a,
      artworkHistory: [b],
      graphImageGens: [take(a, { mediaId: "m-a" }), take(b)],
      graphImageGenIndex: 0,
      graphOutputSource: "imagegen",
    }, { [a]: "bytes-a", [b]: "bytes-b" }, [
      { id: "m-a", path: a, kind: "image", origin: "generated", state: "present", at: "" },
    ]);

    const p = loadProduction("png1")!;
    const shot = p.scenes[0].shots[0];
    const jpeg = /^boards\/0100\/shot-0100-[a-z0-9]+\.jpg$/;
    expect(shot.artwork).toMatch(jpeg);
    expect(shot.artworkHistory?.[0]).toMatch(jpeg);
    expect(shot.artworkHistory?.[0]).not.toBe(shot.artwork);
    // The image node's takes name the same files as the frame and its history.
    expect(shot.graphImageGens?.map((g) => g.path)).toEqual([shot.artwork, shot.artworkHistory![0]]);
    expect(JSON.stringify(shot)).not.toContain(".png");
    for (const rel of [shot.artwork!, shot.artworkHistory![0]]) expect(fs.existsSync(path.join(folder, rel))).toBe(true);
    expect(fs.existsSync(path.join(folder, a))).toBe(false);
    // Each JPEG finds its own original (same tag), with the PNG's bytes.
    expect(fs.readFileSync(path.join(folder, originalForJpegRel(p, shot.artwork!)!), "utf8")).toBe("bytes-a");
    expect(fs.readFileSync(path.join(folder, originalForJpegRel(p, shot.artworkHistory![0])!), "utf8")).toBe("bytes-b");
    // The registry entry keeps its id and follows the file.
    const entry = p.media?.find((e) => e.id === "m-a");
    expect(entry).toMatchObject({ path: shot.artwork, state: "present" });
    expect(shot.graphImageGens?.[0].mediaId).toBe("m-a");
  });

  it("a PNG named only in the history converts too, with no frame on the shot", () => {
    const b = "boards/0100/shot-0100-onlyb.png";
    const folder = seed("png2", { artworkHistory: [b], graphImageGens: [take(b)] }, { [b]: "bytes-b" });

    const shot = loadProduction("png2")!.scenes[0].shots[0];
    expect(shot.artworkHistory?.[0]).toMatch(/^boards\/0100\/shot-0100-[a-z0-9]+\.jpg$/);
    expect(shot.graphImageGens?.[0].path).toBe(shot.artworkHistory?.[0]);
    expect(fs.existsSync(path.join(folder, shot.artworkHistory![0]))).toBe(true);
  });
});

describe("flat-layout frames on load", () => {
  it("an edit node's take of the moved frame follows it into the shot's folder", () => {
    const flat = "boards/shot-0100-edited.jpg";
    const folder = seed("flat1", {
      artwork: flat,
      graphImageGens: [take("boards/0100/shot-0100-base.jpg")],
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take(flat)], genIndex: 0 }],
      graphOutputSource: "editgen",
      graphOutputEditNodeId: "edit0",
    }, { [flat]: "bytes-e", "boards/0100/shot-0100-base.jpg": "bytes-base" });

    const shot = loadProduction("flat1")!.scenes[0].shots[0];
    expect(shot.artwork).toBe("boards/0100/shot-0100-edited.jpg");
    expect(shot.graphEditNodes?.[0].gens?.[0].path).toBe("boards/0100/shot-0100-edited.jpg");
    expect(shot.artworkHistory ?? []).toEqual([]);
    expect(fs.readFileSync(path.join(folder, shot.artwork!), "utf8")).toBe("bytes-e");
  });
});
