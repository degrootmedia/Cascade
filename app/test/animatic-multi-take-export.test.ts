/**
 * Several clips (takes) from one shot reach the Step 5 export intact.
 *
 * The animatic can hold more than one clip tied to the same shot: two takes
 * cut together, or one take used twice with different ranges. Every such
 * segment must export in order with its own media, its own name and timing:
 * no file overwrites another, no two takes share a name in the EDL, After
 * Effects or the manifest, and a shot with one segment exports exactly as
 * before (`0100`, `clips/0100.mp4`, `SHOT0100`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Production, ProductionShot, ProductionTimeline, TimelineClip } from "../src/shared/ipc.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import {
  assemble,
  assemblyConfig,
  assemblyPlanFromTimeline,
  buildAeScript,
  buildEdl,
  buildManifest,
  buildTrackEdls,
  type AssemblyEmit,
} from "../src/main/assembly.js";
import { buildFcpxml } from "../src/main/fcpxml.js";
import { buildPremiereXml } from "../src/main/premiere-xml.js";

let root: string;
const emit: AssemblyEmit = () => {};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-multitake-"));
});
afterEach(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
});

function write(rel: string, body: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function shot(id: string, number: string, over: Partial<ProductionShot> = {}): ProductionShot {
  return { id, number, audio: "", visual: "", durationSec: 3, ...over } as ProductionShot;
}

function production(shots: ProductionShot[], clips: TimelineClip[]): Production {
  const timeline: ProductionTimeline = {
    version: 1,
    tracks: [{ id: "v1", kind: "video", name: "V1" }],
    clips,
  };
  return {
    meta: { id: "p", name: "Multi Take", folder: root, createdAt: "", updatedAt: "", stepDone: 4, shotCount: shots.length },
    currentStep: 5,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "S", shots }],
    characters: [],
    products: [],
    status: {},
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    timeline,
  } as Production;
}

const clip = (id: string, start: number, src: string, inSec: number, outSec: number, over: Partial<TimelineClip> = {}): TimelineClip => ({
  id, trackId: "v1", sourceKind: "video", srcRel: src, sourceInSec: inSec, sourceOutSec: outSec, timelineStartSec: start, ...over,
});

/** Shot 0100 cut A (take a) → B (take b), then shot 0200. */
function twoTakes(): Production {
  return production(
    [shot("s1", "0100"), shot("s2", "0200")],
    [
      clip("c1", 0, "videos/take-a.mp4", 0, 3, { shotId: "s1" }),
      clip("c2", 3, "videos/take-b.mp4", 0, 2, { shotId: "s1" }),
      clip("c3", 5, "videos/s2.mp4", 0, 2, { shotId: "s2" }),
    ]
  );
}

// EDLs are CRLF.
const reelsOf = (edl: string): string[] =>
  edl.split(/\r?\n/).filter((l) => /^\d{3}  /.test(l)).map((l) => l.slice(5, 13));
const clipNamesOf = (edl: string): string[] =>
  edl.split(/\r?\n/).filter((l) => l.startsWith("* FROM CLIP NAME: ")).map((l) => l.slice("* FROM CLIP NAME: ".length));

describe("export: two takes of one shot", () => {
  it("names each segment of a cut shot by its letter and gives each take its own file", () => {
    const plan = assemblyPlanFromTimeline(twoTakes());
    expect(plan.events.map((e) => [e.number, e.srcRel, e.mediaRel])).toEqual([
      ["0100A", "videos/take-a.mp4", "clips/0100A.mp4"],
      ["0100B", "videos/take-b.mp4", "clips/0100B.mp4"],
      ["0200", "videos/s2.mp4", "clips/0200.mp4"],
    ]);
    const rels = plan.media.map((m) => m.mediaRel);
    expect(new Set(rels).size).toBe(rels.length);
  });

  it("copies both takes into the export folder, neither overwriting the other", async () => {
    write("videos/take-a.mp4", "TAKE-A");
    write("videos/take-b.mp4", "TAKE-B-LONGER");
    write("videos/s2.mp4", "S2");
    await assemble(twoTakes(), undefined, emit, {});
    const media = path.join(root, "out/assembly/media/clips");
    expect(fs.readFileSync(path.join(media, "0100A.mp4"), "utf8")).toBe("TAKE-A");
    expect(fs.readFileSync(path.join(media, "0100B.mp4"), "utf8")).toBe("TAKE-B-LONGER");
  });

  it("gives the EDL a distinct reel (8 characters at most) and clip name per take", () => {
    const plan = assemblyPlanFromTimeline(twoTakes());
    const edl = buildEdl(plan, 24, "T");
    const reels = reelsOf(edl).map((r) => r.trim());
    expect(reels).toHaveLength(3);
    for (const r of reels) expect(r.length).toBeLessThanOrEqual(8);
    expect(reels[0]).not.toBe(reels[1]);
    expect(reels[2]).toBe("SHOT0200");
    const names = clipNamesOf(edl);
    expect(names[0]).toBe("clips/0100A.mp4");
    expect(names[1]).toBe("clips/0100B.mp4");
  });

  it("gives the per-track EDL a distinct reel per take of the shot", () => {
    const { files } = buildTrackEdls(twoTakes(), 24);
    const reels = reelsOf(files[0].content).map((r) => r.trim());
    expect(reels).toHaveLength(3);
    for (const r of reels) expect(r.length).toBeLessThanOrEqual(8);
    expect(reels[0]).not.toBe(reels[1]);
    expect(clipNamesOf(files[0].content).slice(0, 2)).toEqual(["videos/take-a.mp4", "videos/take-b.mp4"]);
  });

  it("imports each take as its own After Effects footage and layer", () => {
    const p = twoTakes();
    const plan = assemblyPlanFromTimeline(p);
    const jsx = buildAeScript(plan, assemblyConfig(p), "C:/export");
    expect(jsx).toContain("/clips/0100A.mp4");
    expect(jsx).toContain("/clips/0100B.mp4");
    expect(jsx).toContain('"0100A"');
    expect(jsx).toContain('"0100B"');
  });

  it("lists every segment on its own manifest row", () => {
    const p = twoTakes();
    const plan = assemblyPlanFromTimeline(p);
    const md = buildManifest(plan, assemblyConfig(p), { title: "T", builtAt: "now", edlName: "A.edl", jsxName: "A.jsx" });
    expect(md).toContain("| 0100A | clip | clips/0100A.mp4 |");
    expect(md).toContain("| 0100B | clip | clips/0100B.mp4 |");
  });
});

describe("export: one take used twice with different ranges", () => {
  function sameTakeTwice(): Production {
    return production(
      [shot("s1", "0100")],
      [
        clip("c1", 0, "videos/take-a.mp4", 0, 2, { shotId: "s1" }),
        clip("c2", 2, "videos/take-a.mp4", 3, 5, { shotId: "s1" }),
      ]
    );
  }

  it("copies the file once and gives each segment its own source window", () => {
    const plan = assemblyPlanFromTimeline(sameTakeTwice());
    expect(plan.media.filter((m) => m.srcRel === "videos/take-a.mp4")).toHaveLength(1);
    expect(plan.events.map((e) => [e.number, e.mediaRel, e.offsetSec ?? 0, e.durationSec])).toEqual([
      ["0100A", "clips/0100A.mp4", 0, 2],
      ["0100B", "clips/0100A.mp4", 3, 2],
    ]);
  });

  it("declares the file long enough for its latest use in FCPXML and Premiere XML", () => {
    const p = sameTakeTwice();
    const { xml } = buildFcpxml(p, { fps: 24, width: 1920, height: 1080 });
    const asset = /<asset [^>]*name="take-a.mp4"[^>]*duration="(\d+)\/(\d+)s"/.exec(xml);
    expect(asset).not.toBeNull();
    expect(Number(asset![1]) / Number(asset![2])).toBeGreaterThanOrEqual(5);
    const prem = buildPremiereXml(p, { fps: 24, width: 1920, height: 1080 }).xml;
    const file = /<file id="file-1"><name>take-a.mp4<\/name>.*?<duration>(\d+)<\/duration>/.exec(prem);
    expect(file).not.toBeNull();
    expect(Number(file![1]) / 24).toBeGreaterThanOrEqual(5);
  });
});

describe("export: unchanged for a shot with one segment", () => {
  it("keeps the plain shot number, file name and reel", () => {
    const p = production([shot("s1", "0100")], [clip("c1", 0, "videos/take-a.mp4", 0, 3, { shotId: "s1" })]);
    const plan = assemblyPlanFromTimeline(p);
    expect(plan.events.map((e) => [e.number, e.mediaRel])).toEqual([["0100", "clips/0100.mp4"]]);
    expect(reelsOf(buildEdl(plan, 24, "T")).map((r) => r.trim())).toEqual(["SHOT0100"]);
  });
});

describe("export: clips tied to no shot", () => {
  it("never gives two different files the same export name", () => {
    const p = production([], [
      clip("c1", 0, "imports/one.mp4", 0, 2),
      clip("c2", 2, "imports/two.mp4", 0, 2),
    ]);
    const plan = assemblyPlanFromTimeline(p);
    const rels = plan.events.map((e) => e.mediaRel);
    expect(rels[0]).not.toBe(rels[1]);
  });
});

describe("export: an in-betweener shot cut into two segments", () => {
  function tweenShot(): ProductionShot {
    return shot("s1", "0100", {
      durationSec: 6,
      videoPath: "videos/stitched.mp4",
      graphOutputSource: "tween",
      graphTweenOutput: "videos/stitched.mp4",
      graphTweenRefIds: ["a", "b", "c"],
      graphTweenBlocks: [
        { id: "tw0", startRefId: "a", endRefId: "b", prompt: "", startSec: 0, durationSec: 2, gens: [{ path: "videos/b0.mp4", prompt: "", model: "", at: "" }], genIndex: 0 },
        { id: "tw1", startRefId: "b", endRefId: "c", prompt: "", startSec: 2, durationSec: 4, gens: [{ path: "videos/b1.mp4", prompt: "", model: "", at: "" }], genIndex: 0 },
      ],
    } as Partial<ProductionShot>);
  }
  beforeEach(() => {
    write("videos/b0.mp4", "b0");
    write("videos/b1.mp4", "b1");
    write("videos/stitched.mp4", "stitched");
  });

  it("plays each segment's own range of the stitched clip instead of repeating every block", () => {
    const p = production([tweenShot()], [
      clip("c1", 0, "videos/stitched.mp4", 0, 3, { shotId: "s1" }),
      clip("c2", 3, "videos/stitched.mp4", 3, 6, { shotId: "s1" }),
    ]);
    const plan = assemblyPlanFromTimeline(p);
    expect(plan.events.map((e) => [e.number, e.srcRel, e.offsetSec ?? 0, e.durationSec])).toEqual([
      ["0100A", "videos/stitched.mp4", 0, 3],
      ["0100B", "videos/stitched.mp4", 3, 3],
    ]);
    expect(plan.totalSec).toBe(6);
  });

  it("still lays the original blocks back-to-back for a shot with one segment", () => {
    const p = production([tweenShot()], [clip("c1", 0, "videos/stitched.mp4", 0, 6, { shotId: "s1" })]);
    const plan = assemblyPlanFromTimeline(p);
    expect(plan.events.map((e) => e.number)).toEqual(["0100a", "0100b"]);
  });
});

describe("export: warnings name each shot once", () => {
  it("lists a blank shot once however many segments it has", () => {
    const p = production([shot("s1", "0100")], [
      { id: "b1", trackId: "v1", sourceKind: "blank", holdSec: 2, timelineStartSec: 0, shotId: "s1" },
      { id: "b2", trackId: "v1", sourceKind: "blank", holdSec: 2, timelineStartSec: 2, shotId: "s1" },
    ]);
    expect(assemblyPlanFromTimeline(p).blanks).toEqual(["0100"]);
  });

  it("lists a suspicious still once however many segments show it", () => {
    write("boards/f.jpg", "f");
    const p = production([shot("s1", "0100", { graphOutputSource: "videogen" } as Partial<ProductionShot>)], [
      { id: "i1", trackId: "v1", sourceKind: "still", srcRel: "boards/f.jpg", holdSec: 2, timelineStartSec: 0, shotId: "s1" },
      { id: "i2", trackId: "v1", sourceKind: "still", srcRel: "boards/f.jpg", holdSec: 2, timelineStartSec: 2, shotId: "s1" },
    ]);
    expect(assemblyPlanFromTimeline(p).suspiciousStills).toEqual(["0100"]);
  });
});
