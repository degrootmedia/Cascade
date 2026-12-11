/**
 * Refresh Storyboard Images (`refreshBoardLinks`) and the adoption that runs
 * when a production is registered from a folder (`adoptBoardFrames`).
 *
 * A take's picture is the file its generation wrote. Refresh links a stored
 * path whose file was moved or renamed to that same file again, found by the
 * part of the name that is the file's own. It never makes a take, never
 * points a take at another take's picture, never changes a selection or the
 * output wire. What cannot be found keeps its path and is marked missing.
 *
 * The earlier Refresh read an empty `shot.artwork` as "this frame is missing".
 * That field is empty by design whenever a node or a clip feeds the output,
 * so it copied the newest still of any node into the image node as a new
 * selected take, and pointed takes with missing files at the newest file in
 * the folder (2026-12-10).
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Production, ProductionScene, ProductionShot } from "../src/shared/ipc.js";

// pipeline.ts imports scripting.ts; the tests never call its helpers and its
// dynamic pdf-parse import doesn't resolve under Vitest — mock it away.
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { adoptBoardFrames, boardRefreshLines, refreshBoardLinks, shotMediaRefs } from "../src/main/pipeline.js";

function makeShot(number: string, overrides: Partial<ProductionShot> = {}): ProductionShot {
  return { id: `shot-${number}`, number, audio: "", visual: `Visual ${number}`, ...overrides };
}

function makeProduction(folder: string, shots: ProductionShot[]): Production {
  return {
    meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: shots.map((shot): ProductionScene => ({ number: 1, title: "S1", shots: [shot] })),
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  };
}

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refresh-"));
}

/** Write a file under the production folder. `mtime` (seconds) orders files
 *  for the tests that must not go by "newest". */
function put(root: string, rel: string, bytes = `bytes of ${rel}`, mtime?: number): string {
  const abs = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  if (mtime !== undefined) fs.utimesSync(abs, mtime, mtime);
  return rel;
}

const take = (rel: string, at = "2026-12-01T00:00:00.000Z") => ({ path: rel, prompt: "p", model: "m", at });
const stateOf = (p: Production, rel: string) => (p.media ?? []).find((m) => m.path === rel)?.state;
const snapshot = (shot: ProductionShot) => JSON.parse(JSON.stringify(shot)) as ProductionShot;

describe("Refresh Storyboard Images", () => {
  it("changes nothing on a shot whose output is fed by a video node, though artwork is empty and an edit take is newer than the image take", () => {
    const root = tempRoot();
    const image = put(root, "boards/0100/shot-0100-mimg00aaa.jpg", "image take", 1_000_000_000);
    const edit = put(root, "boards/0100/shot-0100-medit0bbb.jpg", "edit take", 1_000_000_500);
    const clip = put(root, "boards/0100/video/shot-0100-mclip0ccc.mp4", "clip", 1_000_000_900);
    const shot = makeShot("0100", {
      // No artwork: a clip feeds the output, and that is how it is stored.
      graphImageGens: [take(image)],
      graphImageGenIndex: 0,
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take(edit)], genIndex: 0 }],
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(clip)], genIndex: 0 }],
      graphOutputSource: "videogen",
      graphOutputVideoNodeId: "vid0",
    });
    const before = snapshot(shot);
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(snapshot(shot)).toEqual(before);
    expect(shot.artwork).toBeUndefined();
    expect(shot.graphImageGens).toHaveLength(1);
    expect(report.relinked).toBe(0);
    expect(report.rebuilt).toBe(0);
    expect(report.missing).toEqual([]);
    expect(report.unrecorded).toBe(0);
  });

  it("links a take to its own file again after the folder was renumbered, and leaves the selection alone", () => {
    const root = tempRoot();
    // The shot is 0100 again; its files still sit in 0200 under 0200's name.
    const moved = put(root, "boards/0200/shot-0200-mtag00aaa.jpg", "the take's own picture");
    const other = put(root, "boards/0100/shot-0100-mtag00zzz.jpg", "a newer picture of another take", 2_000_000_000);
    const shot = makeShot("0100", {
      artwork: "boards/0100/shot-0100-mtag00aaa.jpg",
      graphImageGens: [take(other), take("boards/0100/shot-0100-mtag00aaa.jpg")],
      graphImageGenIndex: 1,
      graphOutputSource: "imagegen",
    });
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(report.relinked).toBe(1);
    expect(report.missing).toEqual([]);
    expect(report.changed).toBe(true);
    // Every field that named the old path names the file's new place.
    expect(shot.graphImageGens![1].path).toBe(moved);
    expect(shot.artwork).toBe(moved);
    // Nothing else moved: no new take, same selection, same wire.
    expect(shot.graphImageGens).toHaveLength(2);
    expect(shot.graphImageGens![0].path).toBe(other);
    expect(shot.graphImageGenIndex).toBe(1);
    expect(shot.graphOutputSource).toBe("imagegen");
    expect(stateOf(p, moved)).toBe("present");
  });

  it("keeps the path of a take whose file is gone and marks it missing, with a newer picture in the same folder", () => {
    const root = tempRoot();
    const newer = put(root, "boards/0100/shot-0100-mnew00zzz.jpg", "an edit node's picture", 2_000_000_000);
    const gone = "boards/0100/shot-0100-mgone0aaa.jpg";
    const shot = makeShot("0100", {
      graphImageGens: [take(gone)],
      graphImageGenIndex: 0,
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take(newer)], genIndex: 0 }],
      graphOutputSource: "editgen",
      graphOutputEditNodeId: "edit0",
    });
    const before = snapshot(shot);
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(snapshot(shot)).toEqual(before);
    expect(report.relinked).toBe(0);
    expect(report.missing).toEqual([{ shotId: shot.id, number: "0100", path: gone }]);
    expect(stateOf(p, gone)).toBe("missing");
    expect(stateOf(p, newer)).toBe("present");
    // The mark is new state, so the production is saved.
    expect(report.changed).toBe(true);
  });

  it("gives the same production on a second click as on the first", () => {
    const root = tempRoot();
    put(root, "boards/0200/shot-0200-mtag00aaa.jpg");
    const shot = makeShot("0100", {
      graphImageGens: [take("boards/0100/shot-0100-mtag00aaa.jpg"), take("boards/0100/shot-0100-mgone0bbb.jpg")],
      graphImageGenIndex: 0,
      graphOutputSource: "imagegen",
    });
    const p = makeProduction(root, [shot]);

    const first = refreshBoardLinks(p);
    const afterFirst = JSON.stringify(p);
    const second = refreshBoardLinks(p);

    expect(first.relinked).toBe(1);
    expect(first.changed).toBe(true);
    expect(second.relinked).toBe(0);
    expect(second.changed).toBe(false);
    expect(second.missing).toEqual(first.missing);
    expect(JSON.stringify(p)).toBe(afterFirst);
  });

  it("never links a take to a file another shot records, even with the same tag", () => {
    const root = tempRoot();
    const theirs = put(root, "boards/0200/shot-0200-mtag00aaa.jpg", "shot 0200's picture");
    const a = makeShot("0100", { graphImageGens: [take("boards/0100/shot-0100-mtag00aaa.jpg")], graphImageGenIndex: 0 });
    const b = makeShot("0200", { graphImageGens: [take(theirs)], graphImageGenIndex: 0 });
    const p = makeProduction(root, [a, b]);

    const report = refreshBoardLinks(p);

    expect(a.graphImageGens![0].path).toBe("boards/0100/shot-0100-mtag00aaa.jpg");
    expect(b.graphImageGens![0].path).toBe(theirs);
    expect(report.relinked).toBe(0);
    expect(report.missing.map((m) => m.shotId)).toEqual([a.id]);
  });

  it("leaves a take missing when two files could be its own", () => {
    const root = tempRoot();
    put(root, "boards/0200/shot-0200-mtag00aaa.jpg", "one copy");
    put(root, "boards/0300/shot-0300-mtag00aaa.jpg", "another copy");
    const shot = makeShot("0100", { graphImageGens: [take("boards/0100/shot-0100-mtag00aaa.jpg")], graphImageGenIndex: 0 });
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(shot.graphImageGens![0].path).toBe("boards/0100/shot-0100-mtag00aaa.jpg");
    expect(report.relinked).toBe(0);
    expect(report.missing).toHaveLength(1);
  });

  it("writes a served picture again from its original when only the original is left", () => {
    const root = tempRoot();
    put(root, "boards/0100/originals/shot-0100-mtag00aaa.png", "original bytes");
    const jpeg = "boards/0100/shot-0100-mtag00aaa.jpg";
    const shot = makeShot("0100", { graphImageGens: [take(jpeg)], graphImageGenIndex: 0, graphOutputSource: "imagegen" });
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(report.rebuilt).toBe(1);
    expect(report.relinked).toBe(0);
    expect(report.missing).toEqual([]);
    expect(shot.graphImageGens![0].path).toBe(jpeg);
    expect(fs.existsSync(path.join(root, ...jpeg.split("/")))).toBe(true);
    expect(stateOf(p, jpeg)).toBe("present");
    // The original is the take's own source, not another take's picture.
    expect(fs.readFileSync(path.join(root, "boards", "0100", "originals", "shot-0100-mtag00aaa.png"), "utf8")).toBe("original bytes");
  });

  it("does not write a picture from an original with another tag", () => {
    const root = tempRoot();
    put(root, "boards/0100/originals/shot-0100-mother0zz.png", "another take's original", 2_000_000_000);
    const jpeg = "boards/0100/shot-0100-mtag00aaa.jpg";
    const shot = makeShot("0100", { graphImageGens: [take(jpeg)], graphImageGenIndex: 0 });
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(report.rebuilt).toBe(0);
    expect(fs.existsSync(path.join(root, ...jpeg.split("/")))).toBe(false);
    expect(report.missing).toHaveLength(1);
  });

  it("links edit, upscale and clip takes by their own names too, each to its own file", () => {
    const root = tempRoot();
    const edit = put(root, "boards/0200/shot-0200-medit0aaa.jpg", "edit");
    const up = put(root, "boards/0200/shot-0200-mup000bbb.jpg", "upscale");
    const clip = put(root, "boards/0200/video/shot-0200-mclip0ccc.mp4", "clip");
    const editClip = put(root, "boards/0200/video/shot-0200-edit-mclip0ddd.mp4", "edit clip");
    const shot = makeShot("0100", {
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("boards/0100/shot-0100-medit0aaa.jpg")], genIndex: 0 }],
      graphUpscale: { gens: [take("boards/0100/shot-0100-mup000bbb.jpg")], genIndex: 0 },
      graphVideoNodes: [
        { id: "vid0", prompt: "", gens: [take("boards/0100/video/shot-0100-mclip0ccc.mp4")], genIndex: 0 },
        { id: "ev0", prompt: "", gens: [take("boards/0100/video/shot-0100-edit-mclip0ddd.mp4")], genIndex: 0 },
      ],
      graphOutputSource: "videogen",
      graphOutputVideoNodeId: "vid0",
    });
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(report.relinked).toBe(4);
    expect(shot.graphEditNodes![0].gens![0].path).toBe(edit);
    expect(shot.graphUpscale!.gens![0].path).toBe(up);
    expect(shot.graphVideoNodes![0].gens![0].path).toBe(clip);
    expect(shot.graphVideoNodes![1].gens![0].path).toBe(editClip);
    expect(shot.graphOutputSource).toBe("videogen");
    expect(shot.artwork).toBeUndefined();
  });

  it("does not link a still to a clip or a clip's plain name to an edit clip", () => {
    const root = tempRoot();
    put(root, "boards/0200/video/shot-0200-mtag00aaa.jpg", "a poster beside a clip");
    put(root, "boards/0200/video/shot-0200-edit-mtag00bbb.mp4", "an edit clip");
    const shot = makeShot("0100", {
      graphImageGens: [take("boards/0100/shot-0100-mtag00aaa.jpg")],
      graphImageGenIndex: 0,
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("boards/0100/video/shot-0100-mtag00bbb.mp4")], genIndex: 0 }],
    });
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(report.relinked).toBe(0);
    expect(report.missing).toHaveLength(2);
  });

  it("counts picture files no take uses and attaches none of them", () => {
    const root = tempRoot();
    const own = put(root, "boards/0100/shot-0100-mown00aaa.jpg");
    put(root, "boards/0100/shot-0100-mloose0bb.jpg", "never recorded", 2_000_000_000);
    put(root, "boards/0100/shot-0100-mloose0cc.png", "never recorded either", 2_000_000_100);
    put(root, "boards/0900/shot-0900-mloose0dd.jpg", "a folder no shot has");
    const shot = makeShot("0100", { graphImageGens: [take(own)], graphImageGenIndex: 0, graphOutputSource: "imagegen" });
    const before = snapshot(shot);
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(report.unrecorded).toBe(2);
    expect(snapshot(shot)).toEqual(before);
  });

  it("does nothing for a shot that records nothing, whatever lies in its folder", () => {
    const root = tempRoot();
    put(root, "boards/0100/shot-0100-mloose0bb.jpg");
    const shot = makeShot("0100");
    const p = makeProduction(root, [shot]);

    const report = refreshBoardLinks(p);

    expect(shot.artwork).toBeUndefined();
    expect(shot.graphImageGens).toBeUndefined();
    expect(shot.graphOutputSource).toBeUndefined();
    expect(report.unrecorded).toBe(1);
    expect(report.changed).toBe(false);
  });

  it("marks a file as there again once it is back", () => {
    const root = tempRoot();
    const rel = "boards/0100/shot-0100-mtag00aaa.jpg";
    const shot = makeShot("0100", { graphImageGens: [take(rel)], graphImageGenIndex: 0 });
    const p = makeProduction(root, [shot]);
    refreshBoardLinks(p);
    expect(stateOf(p, rel)).toBe("missing");

    put(root, rel, "synced back");
    const report = refreshBoardLinks(p);

    expect(stateOf(p, rel)).toBe("present");
    expect(report.missing).toEqual([]);
    expect(report.changed).toBe(true);
  });

  it("says in words what it found", () => {
    const none = boardRefreshLines({ relinked: 0, rebuilt: 0, missing: [], unrecorded: 0, changed: false });
    expect(none).toEqual([{ text: "Refresh storyboard images: every take's file is in place.", level: "info" }]);

    const all = boardRefreshLines({
      relinked: 2,
      rebuilt: 1,
      missing: [{ shotId: "a", number: "0300", path: "x" }, { shotId: "b", number: "0100", path: "y" }, { shotId: "b", number: "0100", path: "z" }],
      unrecorded: 1,
      changed: true,
    });
    expect(all.map((l) => l.level)).toEqual(["done", "done", "error", "info"]);
    expect(all[0].text).toContain("2 files had moved and are linked to their takes again");
    expect(all[1].text).toContain("1 picture was written again from its original");
    expect(all[2].text).toContain("3 files could not be found (shot 0100, 0300)");
    expect(all[2].text).toContain("no other picture was put in their place");
    expect(all[3].text).toContain("1 file in the shot folders belongs to no take and was left as it is");

    // What was gone and came back from the provider (the caller fills it in).
    const again = boardRefreshLines({ relinked: 0, rebuilt: 0, missing: [], unrecorded: 0, changed: false, downloaded: 2 });
    expect(again).toEqual([{
      text: "Refresh storyboard images: 2 files that were gone were downloaded again from the provider that made them. Nothing was generated.",
      level: "done",
    }]);
    expect(boardRefreshLines({ relinked: 0, rebuilt: 0, missing: [], unrecorded: 0, changed: false, downloaded: 1 })[0].text)
      .toBe("Refresh storyboard images: 1 file that was gone was downloaded again from the provider that made it. Nothing was generated.");
  });

  it("the handler asks the provider only for a missing take that names its job, and reports what stayed missing", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");
    const start = src.indexOf('handle("production:refreshBoardLinks"');
    const block = src.slice(start, src.indexOf('\n  handle("', start + 10));
    const guardAt = block.indexOf("if (shot && takeAtPath(shot, lost.path)?.jobId) {");
    const askAt = block.indexOf("await generations.restoreTake(id, lost.shotId, lost.path)");
    expect(guardAt, "only a take with a job id").toBeGreaterThan(0);
    expect(askAt, "asked inside that guard").toBeGreaterThan(guardAt);
    expect(block).toContain("else stillMissing.push(lost);");
    expect(block).toContain("boardRefreshLines({ ...report, missing: stillMissing, downloaded })");
  });
});

describe("a renumber carries upscale takes with it", () => {
  it("lists an upscale take among the shot's media paths", () => {
    const shot = makeShot("0100", { graphUpscale: { gens: [take("boards/0100/shot-0100-mup000bbb.jpg")], genIndex: 0 } });
    expect(shotMediaRefs(shot)).toContain("boards/0100/shot-0100-mup000bbb.jpg");
  });
});

describe("registering a production from a folder (adoptBoardFrames)", () => {
  it("gives a shot that records nothing the newest frame in its folder, as its image node's take", () => {
    const root = tempRoot();
    put(root, "boards/0100/shot-0100-aaa.jpg", "older", 1_000_000_000);
    const newest = put(root, "boards/0100/shot-0100-bbb.jpg", "newer", 1_000_000_100);
    const shot = makeShot("0100");
    const p = makeProduction(root, [shot]);

    expect(adoptBoardFrames(p)).toBe(1);

    expect(shot.artwork).toBe(newest);
    expect(shot.graphImageGens).toHaveLength(1);
    expect(shot.graphImageGens![0]).toMatchObject({ path: newest, prompt: "", model: "refresh" });
    expect(shot.graphOutputSource).toBe("imagegen");
    // Once it has a take, a second pass adds nothing.
    expect(adoptBoardFrames(p)).toBe(0);
    expect(shot.graphImageGens).toHaveLength(1);
  });

  it("takes png and webp frames, and one that is only in originals/", () => {
    const root = tempRoot();
    put(root, "boards/0100/shot-0100-aaa.png", "png", 1_000_000_000);
    const original = put(root, "boards/0100/originals/shot-0100-bbb.webp", "webp", 1_000_000_100);
    const shot = makeShot("0100");
    const p = makeProduction(root, [shot]);

    expect(adoptBoardFrames(p)).toBe(1);
    expect(shot.artwork).toBe(original);
  });

  it("leaves a shot that records a still alone, even when a newer file lies beside it", () => {
    const root = tempRoot();
    const own = put(root, "boards/0100/shot-0100-aaa.jpg", "the take", 1_000_000_000);
    put(root, "boards/0100/shot-0100-bbb.jpg", "newer and unrecorded", 1_000_000_100);
    const shot = makeShot("0100", { graphEditNodes: [{ id: "edit0", prompt: "", gens: [take(own)], genIndex: 0 }], graphOutputSource: "editgen", graphOutputEditNodeId: "edit0" });
    const before = snapshot(shot);
    const p = makeProduction(root, [shot]);

    expect(adoptBoardFrames(p)).toBe(0);
    expect(snapshot(shot)).toEqual(before);
  });

  it("leaves a shot whose output is fed by a clip alone", () => {
    const root = tempRoot();
    put(root, "boards/0100/shot-0100-bbb.jpg");
    const clip = put(root, "boards/0100/video/shot-0100-mclip0ccc.mp4");
    const shot = makeShot("0100", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(clip)], genIndex: 0 }], graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0" });
    const before = snapshot(shot);
    const p = makeProduction(root, [shot]);

    expect(adoptBoardFrames(p)).toBe(0);
    expect(snapshot(shot)).toEqual(before);
  });

  it("adopts nothing when the shot's folder is empty or absent", () => {
    const root = tempRoot();
    const shot = makeShot("0100");
    const p = makeProduction(root, [shot]);
    expect(adoptBoardFrames(p)).toBe(0);
    expect(shot.artwork).toBeUndefined();
    expect(shot.graphImageGens).toBeUndefined();
  });
});
