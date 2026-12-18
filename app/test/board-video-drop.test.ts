/**
 * board-video-drop tests — dropping a video file onto a storyboard panel.
 * `importBoardVideo` saves the clip as a reference video and pipes it into
 * the frame output: the same end state as dragging the clip into the node
 * graph (reference node) and wiring it to the output node (videoPath).
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Production, ProductionShot } from "../src/shared/ipc.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { importBoardVideo, pipeVideoFileToShot } from "../src/main/pipeline.js";

function makeShot(number: string, overrides: Partial<ProductionShot> = {}): ProductionShot {
  return { id: `shot-${number}`, number, audio: "", visual: `Visual ${number}`, ...overrides };
}

function makeProduction(folder: string, shots: ProductionShot[]): Production {
  return {
    meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: shots.map((shot) => ({ number: 1, title: "S1", shots: [shot] })),
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models", videosDir: "videos" },
  };
}

const noop = () => {};

describe("importBoardVideo", () => {
  it("saves the clip as a reference video piped to the output", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-board-video-"));
    try {
      const shot = makeShot("0100", { artwork: "boards/0100/shot-0100-old.jpg" });
      const p = makeProduction(root, [shot]);
      importBoardVideo(p, shot.id, "take-1.mp4", "video/mp4", Buffer.from("clip-bytes"), noop);

      const refs = p.references ?? [];
      expect(refs).toHaveLength(1);
      expect(refs[0].media).toBe("video");
      expect(refs[0].mediaPath).toBe("references/take-1.mp4");
      expect(fs.readFileSync(path.join(root, refs[0].mediaPath!), "utf8")).toBe("clip-bytes");

      expect(shot.graphOutputSource).toBe("ref");
      expect(shot.graphOutputRefId).toBe(refs[0].id);
      expect(shot.videoPath).toBe(refs[0].mediaPath);
      // The stale still clears (mirrors pipeRefToOutput); the frame's
      // generation history is untouched so it can be re-piped.
      expect(shot.artwork).toBeUndefined();
      // The ref node is placed on the canvas so the output edge renders.
      expect(shot.graphLayout?.positions?.[`ref:${refs[0].id}`]).toEqual({ x: 0, y: 116 });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("collision-handles a repeated filename", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-board-video-"));
    try {
      const shot = makeShot("0100");
      const p = makeProduction(root, [shot]);
      importBoardVideo(p, shot.id, "take-1.mp4", "video/mp4", Buffer.from("one"), noop);
      importBoardVideo(p, shot.id, "take-1.mp4", "video/mp4", Buffer.from("two"), noop);

      const paths = (p.references ?? []).map((r) => r.mediaPath);
      expect(paths).toEqual(["references/take-1.mp4", "references/take-1 (2).mp4"]);
      expect(fs.readFileSync(path.join(root, paths[1]!), "utf8")).toBe("two");
      // The latest drop owns the output, stacked below the first node.
      expect(shot.videoPath).toBe(paths[1]);
      const ids = (p.references ?? []).map((r) => r.id);
      expect(shot.graphOutputRefId).toBe(ids[1]);
      expect(shot.graphLayout?.positions?.[`ref:${ids[0]}`]).toEqual({ x: 0, y: 116 });
      expect(shot.graphLayout?.positions?.[`ref:${ids[1]}`]).toEqual({ x: 0, y: 244 });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects non-video mime types and unknown shots", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-board-video-"));
    try {
      const shot = makeShot("0100");
      const p = makeProduction(root, [shot]);
      expect(() => importBoardVideo(p, shot.id, "frame.png", "image/png", Buffer.from("x"), noop)).toThrow(
        "Only video files can be dropped as clips."
      );
      expect(() => importBoardVideo(p, "nope", "take-1.mp4", "video/mp4", Buffer.from("x"), noop)).toThrow(
        "Shot not found."
      );
      expect(() => importBoardVideo(p, shot.id, "take-1.mp4", "video/mp4", Buffer.alloc(0), noop)).toThrow(
        "The video is empty."
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/** Mograph Suite's "Use in storyboard": an export (a file already in the production's out/ folder) becomes a shot's clip. */
describe("pipeVideoFileToShot", () => {
  function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-board-video-"));
    const export1 = path.join(root, "out", "mograph", "Intro 20261207-101500.mp4");
    fs.mkdirSync(path.dirname(export1), { recursive: true });
    fs.writeFileSync(export1, "mograph-bytes");
    const a = makeShot("0100", { artwork: "boards/0100/shot-0100-old.jpg" });
    const b = makeShot("0200");
    const p = makeProduction(root, [a, b]);
    return { root, export1, a, b, p, done: () => fs.rmSync(root, { recursive: true, force: true }) };
  }

  it("copies the export into References as a reference video named after the video, and pipes it to the shot's output", () => {
    const t = setup();
    try {
      const lines: string[] = [];
      const r = pipeVideoFileToShot(t.p, t.a.id, t.export1, "Intro", (m) => lines.push(m));
      expect(r).toEqual({ shotNumber: "0100", refName: "Intro" });
      const refs = t.p.references ?? [];
      expect(refs).toEqual([expect.objectContaining({ name: "Intro", media: "video", mediaPath: "references/Intro 20261207-101500.mp4" })]);
      expect(fs.readFileSync(path.join(t.root, refs[0].mediaPath!), "utf8")).toBe("mograph-bytes");
      // The export itself stays where it was: deleting the reference must not take it.
      expect(fs.existsSync(t.export1)).toBe(true);
      expect(t.a).toMatchObject({ graphOutputSource: "ref", graphOutputRefId: refs[0].id, videoPath: refs[0].mediaPath });
      expect(t.a.artwork).toBeUndefined();
      expect(t.a.graphLayout?.positions?.[`ref:${refs[0].id}`]).toEqual({ x: 0, y: 116 });
      expect(lines).toEqual(["Shot 0100: Intro from Mograph Suite, piped to the output."]);
    } finally {
      t.done();
    }
  });

  it("the same export used again (on another shot) pipes the reference the first use made", () => {
    const t = setup();
    try {
      pipeVideoFileToShot(t.p, t.a.id, t.export1, "Intro", noop);
      const r = pipeVideoFileToShot(t.p, t.b.id, t.export1, "Intro", noop);
      expect(r).toEqual({ shotNumber: "0200", refName: "Intro" });
      expect(t.p.references).toHaveLength(1);
      expect(t.b.graphOutputRefId).toBe(t.p.references![0].id);
      expect(fs.readdirSync(path.join(t.root, "references"))).toEqual(["Intro 20261207-101500.mp4"]);
    } finally {
      t.done();
    }
  });

  it("another export of a video whose name a reference has gets a numbered name; a name that cannot be a tag is cleaned", () => {
    const t = setup();
    try {
      t.p.references = [{ id: "r-old", name: "intro", imagePath: "references/intro.png", shotIds: [] }];
      // The one rule for a taken name since 2026-12-18 (it was "Intro_001").
      expect(pipeVideoFileToShot(t.p, t.a.id, t.export1, "Intro", noop).refName).toBe("Intro.001");
      const export2 = path.join(t.root, "out", "mograph", "Logo 20261207-101600.mp4");
      fs.writeFileSync(export2, "logo");
      expect(pipeVideoFileToShot(t.p, t.b.id, export2, "Logo @[Brand]", noop).refName).toBe("Logo Brand");
    } finally {
      t.done();
    }
  });

  it("says so when the shot or the export is gone", () => {
    const t = setup();
    try {
      expect(() => pipeVideoFileToShot(t.p, "nope", t.export1, "Intro", noop)).toThrow("That shot is no longer in the production.");
      expect(() => pipeVideoFileToShot(t.p, t.a.id, path.join(t.root, "out", "mograph", "gone.mp4"), "Intro", noop)).toThrow("That export is gone. Export the video again.");
      expect(t.p.references ?? []).toEqual([]);
    } finally {
      t.done();
    }
  });
});
