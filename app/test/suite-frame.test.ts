/**
 * Image Suite, main side and shared rules:
 *  - "Use as frame for shot": `pipeImageFileToShot` makes the picture the shot's frame (a new take of its frame
 *    generator, piped to the output), whatever the shot showed before;
 *  - the IPC checks for it, and the export that only goes to references now;
 *  - portrait sizes: the ratios an image can be asked for, and which a model is offered.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Production, ProductionShot } from "../src/shared/ipc.js";
import { IMAGE_ASPECT_RATIOS, imageAspectRatio, normalizeSuiteSession, offeredAspectRatios } from "../src/shared/ipc.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";
import { resolveShotDisplay } from "../src/shared/selected-output.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { pipeImageFileToShot } from "../src/main/pipeline.js";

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

function setup(shot: ProductionShot) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-suite-frame-"));
  const picture = path.join(root, "out", "suite", "a gondola.png");
  fs.mkdirSync(path.dirname(picture), { recursive: true });
  fs.writeFileSync(picture, "png-bytes");
  const p = makeProduction(root, [shot]);
  return { root, picture, p, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

describe("pipeImageFileToShot (Use as frame for shot)", () => {
  it("writes the picture into the shot's boards folder as a new frame take, with its prompt and model, and the shot shows it", () => {
    const shot = makeShot("0100", { graphImageGens: [{ path: "boards/0100/shot-0100-old.jpg", prompt: "old", model: "m0", at: "" }], graphImageGenIndex: 0 });
    const t = setup(shot);
    try {
      const lines: string[] = [];
      const r = pipeImageFileToShot(t.p, shot.id, t.picture, { prompt: "a gondola", model: "openart:x" }, (m) => lines.push(m));
      expect(r).toEqual({ shotNumber: "0100" });
      const take = shot.graphImageGens![0];
      expect(take).toMatchObject({ prompt: "a gondola", model: "openart:x" });
      expect(take.path).toMatch(/^boards\/0100\/shot-0100-[a-z0-9]+\.jpg$/);
      expect(fs.existsSync(path.join(t.root, take.path))).toBe(true);
      // The earlier frame stays in the generator's history.
      expect(shot.graphImageGens!.map((g) => g.prompt)).toEqual(["a gondola", "old"]);
      expect(shot.graphImageGenIndex).toBe(0);
      expect(resolveShotDisplay(shot)).toMatchObject({ media: "still", path: take.path, source: "imagegen" });
      // The suite's own picture is copied, not moved.
      expect(fs.existsSync(t.picture)).toBe(true);
      expect(lines).toEqual(["Shot 0100: a gondola.png is its frame now."]);
    } finally {
      t.done();
    }
  });

  it("takes over a shot that played a clip: the frame shows, the clip stays in its node graph", () => {
    const shot = makeShot("0200", {
      graphOutputSource: "videogen",
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [{ path: "boards/0200/video/take.mp4", prompt: "", model: "v", at: "" }], genIndex: 0 }],
    } as Partial<ProductionShot>);
    const t = setup(shot);
    try {
      expect(resolveShotDisplay(shot).media).toBe("clip");
      pipeImageFileToShot(t.p, shot.id, t.picture, { prompt: "a gondola", model: "openart:x" }, () => {});
      expect(resolveShotDisplay(shot)).toMatchObject({ media: "still", source: "imagegen" });
      expect(shot.graphVideoNodes![0].gens![0].path).toBe("boards/0200/video/take.mp4");
    } finally {
      t.done();
    }
  });

  it("refuses a shot that is gone, a file that is not a picture, and a picture that is gone", () => {
    const shot = makeShot("0100");
    const t = setup(shot);
    try {
      expect(() => pipeImageFileToShot(t.p, "shot-nope", t.picture, { prompt: "", model: "" }, () => {})).toThrow("That shot is no longer in the production.");
      const clip = path.join(t.root, "out", "suite", "clip.mp4");
      fs.writeFileSync(clip, "x");
      expect(() => pipeImageFileToShot(t.p, shot.id, clip, { prompt: "", model: "" }, () => {})).toThrow("Only a PNG, JPG or WebP picture can be a shot's frame.");
      expect(() => pipeImageFileToShot(t.p, shot.id, path.join(t.root, "out", "suite", "gone.png"), { prompt: "", model: "" }, () => {})).toThrow(
        "The picture's file is gone from the production folder."
      );
      expect(shot.graphImageGens).toBeUndefined();
    } finally {
      t.done();
    }
  });
});

describe("Image Suite IPC checks", () => {
  it("suite:useAsFrame takes a production, an entry and a shot", () => {
    expect(() => validateIpcArgs("suite:useAsFrame", ["prod-1", "suite-abc", "shot-0100"])).not.toThrow();
    expect(() => validateIpcArgs("suite:useAsFrame", ["prod-1", "suite-abc"])).toThrow(/IPC validation/);
    expect(() => validateIpcArgs("suite:useAsFrame", ["prod-1", "suite-abc", ""])).toThrow(/IPC validation/);
  });

  it("suite:exportEntry goes to the references only (the unused boards copy is gone)", () => {
    expect(() => validateIpcArgs("suite:exportEntry", ["prod-1", "suite-abc", "references", "Gondola"])).not.toThrow();
    expect(() => validateIpcArgs("suite:exportEntry", ["prod-1", "suite-abc", "boards"])).toThrow(/IPC validation/);
  });
});

describe("the suites' shared result actions, IPC checks", () => {
  const ok = (channel: string, args: unknown[]): void => expect(() => validateIpcArgs(channel, args), JSON.stringify(args)).not.toThrow();
  const bad = (channel: string, args: unknown[]): void => expect(() => validateIpcArgs(channel, args), JSON.stringify(args)).toThrow(/IPC validation/);

  it("production:useFileAsFrame takes a production, a file of it and a shot", () => {
    ok("production:useFileAsFrame", ["prod-1", "3d/chest.png", "shot-0100"]);
    ok("production:useFileAsFrame", ["prod-1", "out/mograph/Metro frame 1.20s.png", "shot-0100"]);
    bad("production:useFileAsFrame", ["prod-1", "3d/chest.png"]);
    bad("production:useFileAsFrame", ["prod-1", "", "shot-0100"]);
    bad("production:useFileAsFrame", ["prod-1", "3d/chest.png", ""]);
    bad("production:useFileAsFrame", ["prod-1", 3, "shot-0100"]);
  });

  it("production:saveFileAsReference takes a production, a file of it, and maybe a name and category", () => {
    ok("production:saveFileAsReference", ["prod-1", "out/mograph/Metro.mp4"]);
    ok("production:saveFileAsReference", ["prod-1", "out/mograph/Metro.mp4", { name: "Metro", categoryId: "c1" }]);
    bad("production:saveFileAsReference", ["prod-1", ""]);
    bad("production:saveFileAsReference", ["prod-1", "x.png", "Metro"]);
    bad("production:saveFileAsReference", ["prod-1", "x.png", null]);
    bad("production:saveFileAsReference", ["prod-1", "x.png", { name: 5 }]);
    bad("production:saveFileAsReference", ["prod-1", "x.png", { name: "n".repeat(129) }]);
  });

  it("mograph:deleteExport takes a video and one of its MP4 exports, by name", () => {
    const id = "mabc123-x9z";
    ok("mograph:deleteExport", [id, "Intro 20261207-101500.mp4"]);
    for (const file of ["../out.mp4", "..\\out.mp4", "Intro frame 1.20s.png", "", 7]) bad("mograph:deleteExport", [id, file]);
    bad("mograph:deleteExport", ["../x", "Intro.mp4"]);
    bad("mograph:deleteExport", [id]);
    bad("mograph:deleteExport", [id, "Intro.mp4", "more"]);
  });
});

describe("the detached window's IPC check", () => {
  const ok = (ctx: unknown): void => expect(() => validateIpcArgs("window:openDetachedCanvas", [ctx]), JSON.stringify(ctx)).not.toThrow();
  const bad = (ctx: unknown): void => expect(() => validateIpcArgs("window:openDetachedCanvas", [ctx]), JSON.stringify(ctx)).toThrow(/IPC validation/);

  it("takes every canvas: the graph, the moodboard, a shot sequence (it refused one before) and Mograph Suite on a video", () => {
    ok({ productionId: "p1", target: "graph", frameId: "shot-0100" });
    ok({ productionId: "p1", target: "moodboard", frameId: null });
    ok({ productionId: "p1", target: "sequence", frameId: null, sequenceId: "sq1" });
    ok({ productionId: "p1", target: "mograph", frameId: null, mograph: { videoId: "mv-1", tab: "export" } });
    ok({ productionId: "p1", target: "mograph", frameId: null, mograph: null });
    bad({ productionId: "p1", target: "image" });
    bad({ productionId: "p1", target: "sequence", sequenceId: 4 });
    bad({ productionId: "p1", target: "mograph", mograph: { videoId: "mv-1", tab: "assets" } });
    bad({ productionId: "p1", target: "mograph", mograph: { videoId: "", tab: "chat" } });
  });
});

describe("portrait sizes", () => {
  it("every model is offered 1:1, 4:3 and 16:9; the upright ones only when it lists them", () => {
    expect(offeredAspectRatios(null)).toEqual(["1:1", "4:3", "16:9"]);
    expect(offeredAspectRatios(["16:9", "9:16", "21:9"])).toEqual(["1:1", "4:3", "16:9", "9:16"]);
    expect(offeredAspectRatios(["1:1", "4:5", "3:4", "9:16"])).toEqual(["1:1", "4:3", "16:9", "4:5", "3:4", "9:16"]);
    expect(IMAGE_ASPECT_RATIOS).toEqual(["1:1", "4:3", "16:9", "4:5", "3:4", "9:16"]);
  });

  it("a saved suite keeps a portrait size; anything else is dropped", () => {
    expect(imageAspectRatio("4:5")).toBe("4:5");
    expect(imageAspectRatio("21:9")).toBeUndefined();
    const s = normalizeSuiteSession({
      version: 1,
      selectedId: null,
      draft: { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [], aspectRatio: "9:16" },
      entries: [
        { id: "a", parentId: null, kind: "generate", createdAt: "", model: "", resolution: "1k", prompt: "", promptRefs: [], outputPath: "out/suite/a.png", refIds: [], aspectRatio: "3:4" },
        { id: "b", parentId: null, kind: "generate", createdAt: "", model: "", resolution: "1k", prompt: "", promptRefs: [], outputPath: "out/suite/b.png", refIds: [], aspectRatio: "2:1" },
      ],
    });
    expect(s.draft.aspectRatio).toBe("9:16");
    expect(s.entries.map((e) => e.aspectRatio)).toEqual(["3:4", undefined]);
  });
});
