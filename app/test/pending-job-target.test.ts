/**
 * A job that outlives its wait must come back on the node that asked for it.
 *
 * Every job a provider accepts has a row in the generation log
 * (`main/generations.ts`), and who asked rides the job's receipts:
 * `generations.imageReceipts(productionId, shotId, { surface, target })` and
 * `generations.videoReceipts(productionId, shotId, target)` store each receipt
 * with that tag. A fetch reads the tag back and lands the result with
 * `landPendingImage` / `landPendingVideo`: an edit node's frame on that edit
 * node, a sequence's clip in the sequence, a draft finalize in its draft's
 * place.
 *
 * (Until 2026-12-10 the tag was put on a receipt kept on the shot itself, by
 * `generateTagged` / `generateTaggedVideo`. A shot had one such receipt per
 * media kind, so a second job on the shot took the first one's place. Nothing
 * keeps a receipt on a shot any more; the last test here pins that.)
 *
 * This file covers the tag on the row for every kind of node, where a tagged
 * receipt lands, the classic edit's node (stored beside its receipt), and,
 * as source pins, that every handler in `main/index.ts` whose provider call
 * can leave a receipt sends it through such receipts and writes the job's id
 * on the take it records (the Electron main entry cannot be imported in a
 * test). The service itself is covered in `test/generations.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  GraphGenItem,
  JobReceipts,
  PendingImageGen,
  PendingVideoGen,
  PendingVideoTarget,
  Production,
  ProductionShot,
  ShotSequence,
} from "../src/shared/ipc.js";
import { createShotSequence } from "../src/shared/ipc.js";

// pipeline.ts imports scripting.ts; the tests never call its helpers and its
// dynamic pdf-parse import doesn't resolve under Vitest — mock it away.
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { createGenerationLog, type GenerationLog } from "../src/main/generation-log.js";
import { createGenerationService, type GenerationService } from "../src/main/generations.js";
import {
  ensureEditNode,
  landPendingImage,
  landPendingVideo,
  mergeJobShotNodes,
  newClassicEditNode,
  newEditNode,
  recordBoardEdit,
  type PendingImageTag,
} from "../src/main/pipeline.js";

// ---- fixtures ---------------------------------------------------------------

const P = "prod-1";
const OLD = "2026-12-01T00:00:00.000Z";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

class WaitRanOut extends Error {}

/** `src/main/index.ts` as text, line endings normalized: a Windows checkout has
 *  CRLF (core.autocrlf), and the guards below match across lines. */
const mainSource = (): string => fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");

function freshShot(over: Partial<ProductionShot> = {}): ProductionShot {
  return { id: "s1", number: "0100", audio: "", visual: "", ...over };
}

function makeProduction(folder: string, shots: ProductionShot[], sequences?: ShotSequence[]): Production {
  return {
    meta: { id: P, name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "S1", shots }],
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    ...(sequences ? { shotSequences: sequences } : {}),
  };
}

const take = (rel: string, over: Partial<GraphGenItem> = {}): GraphGenItem => ({ path: rel, prompt: "p", model: "m", at: OLD, ...over });
const paths = (list: GraphGenItem[] | undefined): string[] => (list ?? []).map((g) => g.path);
const selected = (node: { gens?: GraphGenItem[]; genIndex?: number } | undefined): string | undefined => node?.gens?.[node.genIndex ?? 0]?.path;
const imageRec = (historyId: string, over: Partial<PendingImageGen> = {}): PendingImageGen => ({ historyId, prompt: "make it night", model: "higgsfield-cli:nano", at: "2026-12-06T00:00:00.000Z", ...over });
const videoRec = (historyId: string, over: Partial<PendingVideoGen> = {}): PendingVideoGen => ({ historyId, prompt: "a slow pan", model: "higgsfield-cli:seedance", at: "2026-12-06T00:00:00.000Z", ...over });
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const roots: string[] = [];
function tempFolder(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-job-target-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await flush();
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch { /* still held; the OS temp folder is cleaned elsewhere */ }
  }
});

/** The real service on a real log, with a production kept in memory (what
 *  `loadProduction` / `saveJobResult` are in the app) in a real folder. */
function setup(shots: ProductionShot[] = [freshShot()]): {
  log: GenerationLog;
  service: GenerationService;
  folder: string;
  saves: () => number;
  production: () => Production;
  shot: (id?: string) => ProductionShot;
  change: (fn: (p: Production) => void) => void;
  ready: (jobId: string, result: Buffer | { buf: Buffer; ext: string }) => void;
} {
  const root = tempFolder();
  const folder = path.join(root, "production");
  fs.mkdirSync(folder, { recursive: true });
  let saved = makeProduction(folder, shots);
  let saves = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const results = new Map<string, Buffer | { buf: Buffer; ext: string }>();
  const log = createGenerationLog({ dir: path.join(root, "app-data", "generations") });
  const service = createGenerationService({
    log,
    loadProduction: (id) => (id === P ? structuredClone(saved) : null),
    enqueueProduction: <T>(_id: string, fn: () => Promise<T>): Promise<T> => {
      const run = queue.then(fn);
      queue = run.catch(() => undefined);
      return run;
    },
    saveJobResult: (p) => {
      saved = structuredClone(p);
      saves++;
    },
    provider: () => ({
      recheckPendingImage: async (rec) => (results.get(rec.historyId ?? "") as Buffer | undefined) ?? null,
      recheckPendingVideo: async (rec) => (results.get(rec.historyId ?? "") as { buf: Buffer; ext: string } | undefined) ?? null,
    }),
    bill: async () => {},
    emit: () => {},
  });
  const production = (): Production => structuredClone(saved);
  return {
    log,
    service,
    folder,
    saves: () => saves,
    production,
    shot: (id = "s1") => production().scenes[0].shots.find((s) => s.id === id)!,
    change: (fn) => fn(saved),
    ready: (jobId, result) => void results.set(jobId, result),
  };
}

/** The job is accepted, and its wait runs out. */
async function waitRunsOut<R>(receipts: JobReceipts<R>, rec: R): Promise<void> {
  await expect(
    receipts.run(async (onPending) => {
      onPending(rec);
      throw new WaitRanOut("timed out");
    })
  ).rejects.toBeInstanceOf(WaitRanOut);
}

// ---- the tag on the row ----------------------------------------------------------

describe("an image job's receipt keeps the node that asked", () => {
  const tags: Array<[string, PendingImageTag]> = [
    ["the image node", { surface: "node", target: { kind: "imagegen" } }],
    ["an edit node", { surface: "node", target: { kind: "editgen", nodeId: "edit1" } }],
    ["the upscale node", { surface: "node", target: { kind: "upscale" } }],
    ["the camera-grid node", { surface: "node", target: { kind: "cameragrid" } }],
    ["the storyboard's Edit frame (a classic edit)", { surface: "classic", target: { kind: "editgen", nodeId: "edit0" } }],
  ];

  it.each(tags)("%s: the row's receipt names it", async (_name, tag) => {
    const { service, log } = setup();
    // As every transport reports its receipt: untagged.
    const fromProvider = imageRec("h-1", { resolution: "2k", refHashes: ["r1"] });
    await waitRunsOut(service.imageReceipts(P, "s1", tag), fromProvider);

    const row = log.byJobId(P, "h-1")!;
    expect(row).toMatchObject({ media: "image", shotId: "s1", state: "rendering" });
    expect(row.receipt).toEqual({ ...fromProvider, ...tag });
    // The provider's own object is not written on.
    expect(fromProvider).not.toHaveProperty("target");
    expect(fromProvider).not.toHaveProperty("surface");
  });

  it("the storyboard's own generation carries no tag: the receipt is stored as the provider wrote it", async () => {
    const { service, log } = setup();
    const fromProvider = imageRec("h-board");
    await waitRunsOut(service.imageReceipts(P, "s1"), fromProvider);
    expect(log.byJobId(P, "h-board")!.receipt).toEqual(fromProvider);
  });

  it("the tag is the asking node's, whatever the provider's receipt said", async () => {
    const { service, log } = setup();
    await waitRunsOut(
      service.imageReceipts(P, "s1", { surface: "node", target: { kind: "upscale" } }),
      imageRec("h-up", { surface: "classic", target: { kind: "imagegen" } })
    );
    expect(log.byJobId(P, "h-up")!.receipt).toMatchObject({ surface: "node", target: { kind: "upscale" } });
  });

  it("two nodes of one shot, both waiting: each row keeps its own node (the second does not replace the first)", async () => {
    const { service, log } = setup();
    await waitRunsOut(service.imageReceipts(P, "s1", { surface: "node", target: { kind: "editgen", nodeId: "edit0" } }), imageRec("h-edit"));
    await waitRunsOut(service.imageReceipts(P, "s1", { surface: "node", target: { kind: "upscale" } }), imageRec("h-up"));
    expect(log.rows(P).map((r) => [r.receipt.historyId, r.receipt.target])).toEqual([
      ["h-edit", { kind: "editgen", nodeId: "edit0" }],
      ["h-up", { kind: "upscale" }],
    ]);
  });

  it("a call that fails before it is accepted leaves another node's row as it was", async () => {
    const { service, log } = setup();
    await waitRunsOut(service.imageReceipts(P, "s1", { surface: "node", target: { kind: "imagegen" } }), imageRec("h-image-node"));
    const before = log.rows(P);
    await expect(
      service.imageReceipts(P, "s1", { surface: "node", target: { kind: "editgen", nodeId: "edit0" } }).run(async () => {
        throw new Error("No source image");
      })
    ).rejects.toThrow("No source image");
    expect(log.rows(P)).toEqual(before);
    expect(before[0].receipt.target).toEqual({ kind: "imagegen" });
  });

  it("a call that succeeds is returned untouched", async () => {
    const { service } = setup();
    const receipts = service.imageReceipts(P, "s1", { surface: "node", target: { kind: "upscale" } });
    await expect(
      receipts.run(async (onPending) => {
        onPending(imageRec("h-ok"));
        onPending(null);
        return Buffer.from([1]);
      })
    ).resolves.toEqual(Buffer.from([1]));
    expect(receipts.jobId()).toBe("h-ok");
    expect(receipts.rendering()).toBe(false);
  });
});

describe("a video job's receipt names where its clip belongs", () => {
  const targets: Array<[string, PendingVideoTarget]> = [
    ["the storyboard's clip", { kind: "videoPath" }],
    ["a video node", { kind: "videoNode", nodeId: "vid1" }],
    ["a video node animating a wired frame", { kind: "videoNode", sourcePath: "boards/0100/shot-0100-a.jpg", nodeId: "vid0" }],
    ["a draft finalize", { kind: "videoNode", nodeId: "vid0", replacesTake: "boards/0100/video/draft.mp4" }],
    ["an in-between block", { kind: "tween", blockId: "b1" }],
    ["a sequence node", { kind: "sequence", sequenceId: "seq1", nodeId: "vid1" }],
  ];

  it.each(targets)("%s: the row's receipt names it", async (_name, target) => {
    const { service, log } = setup();
    const fromProvider = videoRec("h-1", { durationSec: 5, resolution: "1080p" });
    await waitRunsOut(service.videoReceipts(P, "s1", target), fromProvider);

    const row = log.byJobId(P, "h-1")!;
    expect(row).toMatchObject({ media: "video", shotId: "s1", state: "rendering" });
    expect(row.receipt).toEqual({ ...fromProvider, target });
    expect(fromProvider).not.toHaveProperty("target");
  });

  it("without a target the receipt is stored as the provider wrote it", async () => {
    const { service, log } = setup();
    const fromProvider = videoRec("h-plain");
    await waitRunsOut(service.videoReceipts(P, "s1"), fromProvider);
    expect(log.byJobId(P, "h-plain")!.receipt).toEqual(fromProvider);
  });

  it("a sequence job's row is kept under its anchor shot, and names the sequence node", async () => {
    const { service, log } = setup([freshShot(), freshShot({ id: "s2", number: "0200" })]);
    await waitRunsOut(service.videoReceipts(P, "s1", { kind: "sequence", sequenceId: "seq1", nodeId: "vid1" }), videoRec("h-seq"));
    expect(log.byJobId(P, "h-seq")).toMatchObject({ shotId: "s1", receipt: { historyId: "h-seq", target: { kind: "sequence", sequenceId: "seq1", nodeId: "vid1" } } });
  });

  it("a call that fails before it is accepted leaves an older row as it was", async () => {
    const { service, log } = setup();
    await waitRunsOut(service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("h-node"));
    const before = log.rows(P);
    await expect(
      service.videoReceipts(P, "s1", { kind: "tween", blockId: "b1" }).run(async () => {
        throw new Error("upload failed");
      })
    ).rejects.toThrow("upload failed");
    expect(log.rows(P)).toEqual(before);
    expect(before[0].receipt.target).toEqual({ kind: "videoNode", nodeId: "vid0" });
  });
});

// ---- where a tagged receipt lands -----------------------------------------------

describe("a fetched picture lands on the node its receipt names (landPendingImage)", () => {
  const REL = "boards/0100/shot-0100-late.jpg";

  it("an edit node's job lands on that edit node, not the image node", () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    const receipt = imageRec("h-edit", { surface: "node", target: { kind: "editgen", nodeId: node.id } });
    landPendingImage(shot, REL, receipt, { jobId: "h-edit", select: true });
    const landed = shot.graphEditNodes?.find((n) => n.id === node.id);
    expect(landed?.gens?.[0]).toMatchObject({ path: REL, prompt: "make it night", model: "higgsfield-cli:nano", jobId: "h-edit" });
    expect(landed?.genIndex).toBe(0);
    expect(shot.graphImageGens ?? []).toHaveLength(0);
    // A node's take stays on its node: the output is not rewired.
    expect(shot.graphOutputSource).toBeUndefined();
  });

  it("an upscale job lands on the upscale node", () => {
    const shot = freshShot({ graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0 });
    landPendingImage(shot, REL, imageRec("h-up", { surface: "node", target: { kind: "upscale" } }), { jobId: "h-up", select: true });
    expect(shot.graphUpscale?.gens?.[0]).toMatchObject({ path: REL, jobId: "h-up" });
    expect(paths(shot.graphImageGens)).toEqual(["boards/0100/a.jpg"]);
  });

  it("an image-node job lands on the image node and leaves the output alone", () => {
    const shot = freshShot();
    landPendingImage(shot, REL, imageRec("h-img", { surface: "node", target: { kind: "imagegen" } }), { jobId: "h-img", select: true });
    expect(shot.graphImageGens?.[0]).toMatchObject({ path: REL, jobId: "h-img" });
    expect(shot.graphOutputSource).toBeUndefined();
  });

  it("the storyboard's own job (no tag) lands on the image node and becomes the output", () => {
    const shot = freshShot();
    landPendingImage(shot, REL, imageRec("h-board"), { jobId: "h-board", select: true });
    expect(shot.graphImageGens?.[0]).toMatchObject({ path: REL, jobId: "h-board" });
    expect(shot.graphOutputSource).toBe("imagegen");
  });

  it("a classic edit lands on the edit node it made and becomes the output, as a finished classic edit does", () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    landPendingImage(shot, REL, imageRec("h-classic", { surface: "classic", target: { kind: "editgen", nodeId: node.id } }), { jobId: "h-classic", select: true });
    expect(shot.graphEditNodes?.find((n) => n.id === node.id)?.gens?.[0]).toMatchObject({ path: REL, jobId: "h-classic" });
    expect(shot.graphOutputSource).toBe("editgen");
    expect(shot.graphOutputEditNodeId ?? "edit0").toBe(node.id);
  });

  it("an edit job whose node was deleted lands on the image node, and stays there (no output change)", () => {
    const shot = freshShot();
    landPendingImage(shot, REL, imageRec("h-gone", { surface: "classic", target: { kind: "editgen", nodeId: "edit7" } }), { jobId: "h-gone", select: true });
    expect(shot.graphImageGens?.[0]).toMatchObject({ path: REL, jobId: "h-gone" });
    expect(shot.graphEditNodes ?? []).toHaveLength(0);
    expect(shot.graphOutputSource).toBeUndefined();
  });

  it("a receipt without a job id still lands; its take just names no job", () => {
    const shot = freshShot();
    landPendingImage(shot, REL, { prompt: "p", model: "m", at: "" }, { select: true });
    expect(shot.graphImageGens?.[0].path).toBe(REL);
    expect(shot.graphImageGens?.[0].jobId).toBeUndefined();
  });

  describe("something newer was asked of the node since (select: false): the take joins, and what the node shows stays", () => {
    it("the image node", () => {
      const shot = freshShot({ graphImageGens: [take("boards/0100/newer.jpg"), take("boards/0100/a.jpg")], graphImageGenIndex: 1, graphOutputSource: "imagegen", artwork: "boards/0100/a.jpg" });
      landPendingImage(shot, REL, imageRec("h-late"), { jobId: "h-late", select: false });
      expect(paths(shot.graphImageGens)).toEqual([REL, "boards/0100/newer.jpg", "boards/0100/a.jpg"]);
      expect(shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path).toBe("boards/0100/a.jpg");
      expect(shot.graphImageGens?.[0].jobId).toBe("h-late");
      expect(shot.graphOutputSource).toBe("imagegen");
      expect(shot.artwork).toBe("boards/0100/a.jpg");
    });

    it("the image node, from the storyboard: the output wire is not taken either", () => {
      const shot = freshShot({ graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0, graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("boards/0100/video/c.mp4")], genIndex: 0 }], graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0" });
      landPendingImage(shot, REL, imageRec("h-late", { surface: "classic" }), { jobId: "h-late", select: false });
      expect(shot.graphOutputSource).toBe("videogen");
      expect(shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path).toBe("boards/0100/a.jpg");
    });

    it("an edit node, even a classic edit's: its selection and the output stay", () => {
      const shot = freshShot({
        graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen",
        graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("boards/0100/e1.jpg"), take("boards/0100/e2.jpg")], genIndex: 1 }],
      });
      landPendingImage(shot, REL, imageRec("h-late", { surface: "classic", target: { kind: "editgen", nodeId: "edit0" } }), { jobId: "h-late", select: false });
      const node = shot.graphEditNodes![0];
      expect(paths(node.gens)).toEqual([REL, "boards/0100/e1.jpg", "boards/0100/e2.jpg"]);
      expect(selected(node)).toBe("boards/0100/e2.jpg");
      expect(node.gens?.[0].jobId).toBe("h-late");
      expect(shot.graphOutputSource).toBe("imagegen");
      expect(shot.graphOutputEditNodeId).toBeUndefined();
    });

    it("the upscale node", () => {
      const shot = freshShot({ graphUpscale: { gens: [take("boards/0100/u1.jpg"), take("boards/0100/u2.jpg")], genIndex: 1 } });
      landPendingImage(shot, REL, imageRec("h-late", { surface: "node", target: { kind: "upscale" } }), { jobId: "h-late", select: false });
      expect(paths(shot.graphUpscale?.gens)).toEqual([REL, "boards/0100/u1.jpg", "boards/0100/u2.jpg"]);
      expect(selected(shot.graphUpscale)).toBe("boards/0100/u2.jpg");
      expect(shot.graphOutputSource).toBeUndefined();
    });

    it("a node that showed nothing shows the take (there is nothing else to show)", () => {
      const shot = freshShot();
      landPendingImage(shot, REL, imageRec("h-late", { surface: "node", target: { kind: "imagegen" } }), { jobId: "h-late", select: false });
      expect(shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path).toBe(REL);
    });
  });
});

describe("a fetched clip lands where its receipt says (landPendingVideo)", () => {
  const REL = "boards/0100/video/shot-0100-late.mp4";
  const production = (shot: ProductionShot, sequences?: ShotSequence[]): Production => makeProduction(tempFolder(), [shot, freshShot({ id: "s2", number: "0200" })], sequences);

  it("a video node's job lands on that node; the shot's own clip and the output are not touched", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "" }, { id: "vid1", prompt: "" }] });
    const out = landPendingVideo(production(shot), shot, REL, videoRec("h-n", { target: { kind: "videoNode", nodeId: "vid1" } }), { jobId: "h-n", select: true });
    expect(out).toEqual({ rel: REL, displaced: null });
    expect(shot.graphVideoNodes?.find((n) => n.id === "vid1")?.gens?.[0]).toMatchObject({ path: REL, prompt: "a slow pan", jobId: "h-n" });
    expect(shot.graphVideoNodes?.find((n) => n.id === "vid0")?.gens ?? []).toHaveLength(0);
    expect(shot.videoPath).toBeUndefined();
    expect(shot.graphOutputSource).toBeUndefined();
  });

  it("a receipt with no target, or a node target with no id, lands on the shot's first video node", () => {
    for (const receipt of [videoRec("h-1"), videoRec("h-1", { target: { kind: "videoNode" } })]) {
      const shot = freshShot();
      landPendingVideo(production(shot), shot, REL, receipt, { jobId: "h-1", select: true });
      expect(shot.graphVideoNodes?.map((n) => [n.id, paths(n.gens)])).toEqual([["vid0", [REL]]]);
    }
  });

  it("an old edit-video receipt lands on the edit-video node", () => {
    const shot = freshShot();
    landPendingVideo(production(shot), shot, REL, videoRec("h-ev", { target: { kind: "editVideoNode" }, draftJobId: "d1" }), { jobId: "h-ev", select: true });
    const node = shot.graphVideoNodes?.find((n) => n.id === "ev0");
    expect(node).toMatchObject({ mode: "edit" });
    expect(node?.gens?.[0]).toMatchObject({ path: REL, jobId: "h-ev" });
    expect(node?.gens?.[0].draftJobId).toBeUndefined();
  });

  it("the storyboard's clip becomes the shot's clip and the output; the clip it replaces is handed back to be trashed", () => {
    const old = "boards/0100/video/shot-0100-old.mp4";
    const shot = freshShot({ videoPath: old, graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(old)], genIndex: 0 }], graphOutputSource: "imagegen" });
    const out = landPendingVideo(production(shot), shot, REL, videoRec("h-c", { target: { kind: "videoPath" } }), { jobId: "h-c", select: true });
    expect(out).toEqual({ rel: REL, displaced: old });
    expect(shot.videoPath).toBe(REL);
    expect(shot.graphOutputSource).toBe("videogen");
    expect(selected(shot.graphVideoNodes?.[0])).toBe(REL);
    expect(shot.graphVideoNodes?.[0].gens?.[0].jobId).toBe("h-c");
  });

  it("the storyboard's clip with something newer on the node only joins vid0's takes", () => {
    const newer = "boards/0100/video/shot-0100-newer.mp4";
    const shot = freshShot({ videoPath: newer, graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(newer)], genIndex: 0 }], graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0" });
    const out = landPendingVideo(production(shot), shot, REL, videoRec("h-c", { target: { kind: "videoPath" } }), { jobId: "h-c", select: false });
    expect(out).toEqual({ rel: REL, displaced: null });
    expect(paths(shot.graphVideoNodes?.[0].gens)).toEqual([REL, newer]);
    expect(selected(shot.graphVideoNodes?.[0])).toBe(newer);
    expect(shot.videoPath).toBe(newer);
    expect(shot.graphVideoNodes?.[0].gens?.[0].jobId).toBe("h-c");
  });

  it("a node's clip with something newer on the node joins that node's takes and its selection stays", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid1", prompt: "", gens: [take("boards/0100/video/n1.mp4"), take("boards/0100/video/n2.mp4")], genIndex: 1 }] });
    landPendingVideo(production(shot), shot, REL, videoRec("h-n", { target: { kind: "videoNode", nodeId: "vid1" } }), { jobId: "h-n", select: false });
    const node = shot.graphVideoNodes![0];
    expect(paths(node.gens)).toEqual([REL, "boards/0100/video/n1.mp4", "boards/0100/video/n2.mp4"]);
    expect(selected(node)).toBe("boards/0100/video/n2.mp4");
  });

  it("a fetched upgrade takes its draft's place, as the live upgrade does, and the draft is kept under it", () => {
    const shot = freshShot({
      graphVideoNodes: [{
        id: "vid0", prompt: "", genIndex: 0,
        gens: [
          { path: "boards/0100/video/draft.mp4", prompt: "a slow pan", model: "m", at: "", draftJobId: "d1" },
          { path: "boards/0100/video/other.mp4", prompt: "other", model: "m", at: "" },
        ],
      }],
    });
    const p = production(shot);
    const finalize = videoRec("h-final", { prompt: "", resolution: "1080p", target: { kind: "videoNode", nodeId: "vid0", replacesTake: "boards/0100/video/draft.mp4" } });
    // In place whether or not something newer was asked: it is one take.
    const out = landPendingVideo(p, shot, "boards/0100/video/final.mp4", finalize, { jobId: "h-final", select: false });
    // The draft's file is kept: nothing is handed back to be trashed.
    expect(out).toEqual({ rel: "boards/0100/video/final.mp4", displaced: null });
    expect(shot.graphVideoNodes![0].gens?.map((g) => [g.path, g.prompt, g.draftJobId, g.jobId])).toEqual([
      ["boards/0100/video/final.mp4", "a slow pan", undefined, "h-final"],
      ["boards/0100/video/other.mp4", "other", undefined, undefined],
    ]);
    expect(shot.graphVideoNodes![0].genIndex).toBe(0);
    const final = shot.graphVideoNodes![0].gens![0];
    expect(final.fromDraft).toMatchObject({ jobId: "d1", path: "boards/0100/video/draft.mp4", resolution: "1080p" });
    expect(final.versions?.map((v) => [v.path, v.draft?.jobId, v.draft?.replacedBy?.path])).toEqual([
      ["boards/0100/video/draft.mp4", "d1", "boards/0100/video/final.mp4"],
    ]);
    // The draft is no take of its own any more: a second clip for it lands as a new take.
    const second = landPendingVideo(p, shot, "boards/0100/video/final2.mp4", finalize, { jobId: "h-final-2", select: true });
    expect(second).toEqual({ rel: "boards/0100/video/final2.mp4", displaced: null });
    expect(shot.graphVideoNodes![0].gens?.[0]).toMatchObject({ path: "boards/0100/video/final2.mp4", jobId: "h-final-2" });
    // Any other job on a node lands as a new take on that node.
    landPendingVideo(p, shot, "boards/0100/video/new.mp4", videoRec("h-n", { target: { kind: "videoNode", nodeId: "vid1" } }), { jobId: "h-n", select: true });
    expect(shot.graphVideoNodes!.find((n) => n.id === "vid1")?.gens?.[0]?.path).toBe("boards/0100/video/new.mp4");
  });

  describe("an in-between block", () => {
    // Two generation-node keyframes: the block between them is kept whatever
    // the production's references are.
    const withBlock = (): ProductionShot => freshShot({
      graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0,
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("boards/0100/e.jpg")], genIndex: 0 }],
      graphTweenRefIds: ["imagegen", "editgen:edit0"],
      graphTweenBlocks: [{ id: "tw0", startRefId: "imagegen", endRefId: "editgen:edit0", prompt: "she turns", startSec: 0, durationSec: 2, gens: [take("boards/0100/video/t1.mp4"), take("boards/0100/video/t2.mp4")], genIndex: 1 }],
    });

    it("lands on its block", () => {
      const shot = withBlock();
      const out = landPendingVideo(production(shot), shot, REL, videoRec("h-t", { target: { kind: "tween", blockId: "tw0" } }), { jobId: "h-t", select: true });
      expect(out).toEqual({ rel: REL, displaced: null });
      const block = shot.graphTweenBlocks![0];
      expect(paths(block.gens)).toEqual([REL, "boards/0100/video/t1.mp4", "boards/0100/video/t2.mp4"]);
      expect(block.genIndex).toBe(0);
      expect(block.gens?.[0].jobId).toBe("h-t");
      expect(shot.graphVideoNodes ?? []).toHaveLength(0);
    });

    it("with something newer on the block, joins its takes and the block's selection stays", () => {
      const shot = withBlock();
      landPendingVideo(production(shot), shot, REL, videoRec("h-t", { target: { kind: "tween", blockId: "tw0" } }), { jobId: "h-t", select: false });
      const block = shot.graphTweenBlocks![0];
      expect(paths(block.gens)).toEqual([REL, "boards/0100/video/t1.mp4", "boards/0100/video/t2.mp4"]);
      expect(selected(block)).toBe("boards/0100/video/t2.mp4");
    });

    it("a block that was removed meanwhile: the clip lands on the shot's video node, never nowhere", () => {
      const shot = withBlock();
      landPendingVideo(production(shot), shot, REL, videoRec("h-t", { target: { kind: "tween", blockId: "gone" } }), { jobId: "h-t", select: true });
      expect(paths(shot.graphTweenBlocks?.[0].gens)).toEqual(["boards/0100/video/t1.mp4", "boards/0100/video/t2.mp4"]);
      expect(shot.graphVideoNodes?.find((n) => n.id === "vid0")?.gens?.[0]).toMatchObject({ path: REL, jobId: "h-t" });
    });
  });

  describe("a sequence node", () => {
    const sequence = (): ShotSequence => createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    /** A clip file the provider wrote into the anchor shot's folder. */
    const written = (p: Production): string => {
      const abs = path.join(p.meta.folder, "boards", "0100", "video", "shot-0100-late.mp4");
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, "a sequence clip");
      return REL;
    };

    it("the clip lands in the sequence's graph, and its file moves into the sequence's folder", () => {
      const shot = freshShot();
      const seq = sequence();
      const p = production(shot, [seq]);
      const out = landPendingVideo(p, shot, written(p), videoRec("h-seq", { target: { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" } }), { jobId: "h-seq", select: true });
      expect(out.rel).toMatch(/^out\/sequences\/seq1\/sequence-[a-z0-9]+\.mp4$/);
      expect(out.displaced).toBeNull();
      expect(fs.readFileSync(path.join(p.meta.folder, ...out.rel.split("/")), "utf8")).toBe("a sequence clip");
      expect(fs.existsSync(path.join(p.meta.folder, ...REL.split("/")))).toBe(false);
      const node = seq.graph!.graphVideoNodes!.find((n) => n.id === "vid0");
      expect(node?.gens?.[0]).toMatchObject({ path: out.rel, prompt: "a slow pan", jobId: "h-seq" });
      // Nothing on the anchor shot: it only carries the row.
      expect(shot.graphVideoNodes ?? []).toHaveLength(0);
      expect(shot.videoPath).toBeUndefined();
    });

    it("with something newer on the sequence node, the clip joins its takes and the node's selection stays", () => {
      const shot = freshShot();
      const seq = sequence();
      seq.graph!.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [take("out/sequences/seq1/sequence-n1.mp4"), take("out/sequences/seq1/sequence-n2.mp4")], genIndex: 1 }];
      const p = production(shot, [seq]);
      const out = landPendingVideo(p, shot, written(p), videoRec("h-seq", { target: { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" } }), { jobId: "h-seq", select: false });
      const node = seq.graph!.graphVideoNodes![0];
      expect(paths(node.gens)).toEqual([out.rel, "out/sequences/seq1/sequence-n1.mp4", "out/sequences/seq1/sequence-n2.mp4"]);
      expect(selected(node)).toBe("out/sequences/seq1/sequence-n2.mp4");
      expect(node.gens?.[0].jobId).toBe("h-seq");
    });

    it("a sequence that was removed meanwhile: the clip lands on the anchor shot's video node, where it was written", () => {
      const shot = freshShot();
      const p = production(shot, []);
      const out = landPendingVideo(p, shot, written(p), videoRec("h-seq", { target: { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" } }), { jobId: "h-seq", select: true });
      expect(out).toEqual({ rel: REL, displaced: null });
      expect(shot.graphVideoNodes?.find((n) => n.id === "vid0")?.gens?.[0]).toMatchObject({ path: REL, jobId: "h-seq" });
      expect(fs.existsSync(path.join(p.meta.folder, ...REL.split("/")))).toBe(true);
    });
  });
});

// ---- the classic edit's node ------------------------------------------------------

describe("a classic edit stores its new edit node beside its receipt", () => {
  it("the node is on disk from the moment the job is accepted: a Fetch after a crash mid-wait still lands on it as the output", async () => {
    const h = setup();
    // As production:editBoard does: the node is made on the job's own copy.
    const jobShot = h.shot();
    const node = newClassicEditNode(jobShot, "make it night", "higgsfield-cli:nano", { variant: "fast" }, "2k");
    const receipts = h.service.imageReceipts(P, "s1", { surface: "classic", target: { kind: "editgen", nodeId: node.id } }, (s) => ensureEditNode(s, node));
    // Not before it is accepted.
    expect(h.shot().graphEditNodes ?? []).toHaveLength(0);
    // Accepted; then the app is gone mid-wait: the job never saves its copy.
    await waitRunsOut(receipts, imageRec("h-crash"));
    await flush();

    // The node the receipt names is in the saved production, with the dialog's picks.
    expect(h.saves()).toBe(1);
    expect(h.shot().graphEditNodes).toEqual([node]);
    expect(h.shot().graphEditNodes?.[0]).toMatchObject({ id: node.id, prompt: "make it night", model: "higgsfield-cli:nano", params: { variant: "fast" }, resolution: "2k" });
    // A node made after the crash takes a new id, not the one the receipt names.
    expect(newEditNode(h.shot(), "another").id).not.toBe(node.id);

    // Fetch.
    h.ready("h-crash", PNG);
    await expect(h.service.check(P, h.log.byJobId(P, "h-crash")!.id)).resolves.toBe("landed");
    const shot = h.shot();
    const landed = shot.graphEditNodes?.find((n) => n.id === node.id);
    expect(landed?.gens?.[0]).toMatchObject({ prompt: "make it night", jobId: "h-crash" });
    expect(landed?.gens?.[0].path).toMatch(/^boards\/0100\/shot-0100-[a-z0-9]+\.jpg$/);
    expect(shot.graphOutputSource).toBe("editgen");
    expect(shot.graphOutputEditNodeId ?? "edit0").toBe(node.id);
    expect(shot.graphImageGens ?? []).toHaveLength(0);
  });

  it("the node is stored once, on the freshest production, and nothing else of the job's copy goes with it", async () => {
    const h = setup();
    const jobShot = h.shot();
    jobShot.visual = "the job's old copy";
    const node = newClassicEditNode(jobShot, "make it night", "m");
    const receipts = h.service.imageReceipts(P, "s1", { surface: "classic", target: { kind: "editgen", nodeId: node.id } }, (s) => ensureEditNode(s, node));
    // The user changes the shot while the job is being sent.
    h.change((p) => {
      p.scenes[0].shots[0].visual = "edited by the user";
    });
    await expect(
      receipts.run(async (onPending) => {
        onPending(imageRec("h-1"));
        onPending(imageRec("h-1")); // a transport may report its receipt again
        throw new WaitRanOut("timed out");
      })
    ).rejects.toBeInstanceOf(WaitRanOut);
    await flush();
    expect(h.saves()).toBe(1);
    expect(h.shot().graphEditNodes?.map((n) => n.id)).toEqual([node.id]);
    expect(h.shot().visual).toBe("edited by the user");
  });

  it("a job that is never accepted stores no node", async () => {
    const h = setup();
    const node = newClassicEditNode(h.shot(), "make it night", "m");
    const receipts = h.service.imageReceipts(P, "s1", { surface: "classic", target: { kind: "editgen", nodeId: node.id } }, (s) => ensureEditNode(s, node));
    await expect(
      receipts.run(async () => {
        throw new Error("There's nothing to edit.");
      })
    ).rejects.toThrow("nothing to edit");
    await flush();
    expect(h.saves()).toBe(0);
    expect(h.shot().graphEditNodes ?? []).toHaveLength(0);
  });

  it("the frame was deleted before the job was accepted: nothing is stored, and the job is not broken by it", async () => {
    const h = setup();
    const node = newClassicEditNode(h.shot(), "make it night", "m");
    const receipts = h.service.imageReceipts(P, "s1", { surface: "classic", target: { kind: "editgen", nodeId: node.id } }, (s) => ensureEditNode(s, node));
    h.change((p) => {
      p.scenes[0].shots = [];
    });
    await waitRunsOut(receipts, imageRec("h-1"));
    await flush();
    expect(h.saves()).toBe(0);
    expect(h.log.byJobId(P, "h-1")?.state).toBe("rendering");
  });

  it("ensureEditNode leaves a node already there (same id) as it is", () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    const before = structuredClone(shot.graphEditNodes);
    ensureEditNode(shot, { id: node.id, prompt: "other" });
    expect(shot.graphEditNodes).toEqual(before);
    // And puts a copy, not the caller's object, when it adds one.
    const other = freshShot();
    ensureEditNode(other, node);
    expect(other.graphEditNodes).toEqual([node]);
    expect(other.graphEditNodes?.[0]).not.toBe(node);
  });

  it("a classic edit that finishes keeps the dialog's model, params and resolution on the node it stored at submit", () => {
    const prev = freshShot();
    const shot = structuredClone(prev);
    const disk = structuredClone(prev);
    // As production:editBoard does: the node, stored on disk when the job is
    // accepted, then the finished edit and the commit onto the disk copy.
    const node = newClassicEditNode(shot, "make it night", "higgsfield-cli:nano", { variant: "fast" }, "2k");
    ensureEditNode(disk, node);
    recordBoardEdit(shot, "boards/0100.jpg", "make it night", "higgsfield-cli:nano", node, { variant: "fast" }, "2k");
    const committed = mergeJobShotNodes(prev, disk, shot).graphEditNodes?.find((n) => n.id === node.id);
    expect(committed).toMatchObject({ model: "higgsfield-cli:nano", params: { variant: "fast" }, resolution: "2k", prompt: "make it night" });
    expect(committed?.gens?.[0]?.path).toBe("boards/0100.jpg");
  });
});

// ---- main/index.ts, as text -------------------------------------------------------
// The IPC handlers live in the Electron main entry (no unit harness can call
// them): pin that each job's provider call goes through the log's receipts.

describe("main: every job that can leave a receipt sends it through the generation log", () => {
  const block = (src: string, marker: string, end = '\n  handle("'): string => {
    const start = src.indexOf(marker);
    expect(start, marker).toBeGreaterThanOrEqual(0);
    const stop = src.indexOf(end, start + marker.length);
    return src.slice(start, stop < 0 ? undefined : stop);
  };
  /** `needles` appear in `code` in this order. */
  const inOrder = (code: string, needles: string[], where: string): void => {
    let at = -1;
    for (const needle of needles) {
      const next = code.indexOf(needle, at + 1);
      expect(next, `${where}: ${needle}`).toBeGreaterThan(at);
      at = next;
    }
  };

  it("the image node tags its receipts, runs its provider call through them, and writes the job id on its take", () => {
    const code = block(mainSource(), 'handle("production:generateFrameNode"');
    inOrder(code, [
      'const frameReceipts = generations.imageReceipts(id, shotId, { surface: "node", target: { kind: "imagegen" } });',
      "await frameReceipts.run((onPending) => gen(resolved, extras, shot, opts?.params, onPending));",
      "setTakeJob(shot, jpegRel, frameReceipts.jobId());",
    ], "generateFrameNode");
    expect(code.match(/generations\.imageReceipts\(/g)).toHaveLength(1);
  });

  it("the edit, upscale and camera-grid nodes: one shared submit, tagged with the node that asked", () => {
    const src = mainSource();
    const submit = block(src, "async function submitGraphImage(", "\n  }\n");
    inOrder(submit, [
      "pendingTarget: PendingImageTarget;",
      'const receipts = generations.imageReceipts(args.p.meta.id, args.shot.id, { surface: "node", target: args.pendingTarget });',
      "await receipts.run((onPending) => gen(",
      "onPending));",
      "jobId: receipts.jobId() };",
    ], "submitGraphImage");
    expect(submit.match(/generations\.imageReceipts\(/g)).toHaveLength(1);
    const callers = [
      { marker: 'handle("production:generateEditNode"', target: 'pendingTarget: { kind: "editgen", nodeId: node.id },', take: "setTakeJob(shot, jpegRel, jobId);" },
      { marker: 'handle("production:generateUpscaleNode"', target: 'pendingTarget: { kind: "upscale" },', take: "setTakeJob(shot, jpegRel, jobId);" },
      // A camera grid is a sheet on its node, not a take.
      { marker: 'handle("cameraGrid:generate"', target: 'pendingTarget: { kind: "cameragrid" },', take: "" },
    ];
    for (const { marker, target, take: takeLine } of callers) {
      const code = block(src, marker);
      inOrder(code, ["await submitGraphImage({", target, ...(takeLine ? [takeLine] : [])], marker);
      // No receipts of its own beside the shared submit's.
      expect(code, marker).not.toMatch(/generations\.imageReceipts\(/);
    }
  });

  it("the storyboard's Edit frame tags its receipts as a classic edit of the node it made, and stores that node with them", () => {
    const code = block(mainSource(), 'handle("production:editBoard"');
    expect(code).toMatch(
      /const node = newClassicEditNode\(shot, text, [^\n]+\);[\s\S]*const editReceipts = generations\.imageReceipts\(\s*id, shot\.id,\s*\{ surface: "classic", target: \{ kind: "editgen", nodeId: node\.id \} \},\s*\(s\) => ensureEditNode\(s, node\)\s*\);/
    );
    expect(code).toMatch(/await editReceipts\.run\(\(onPending\) =>\s*gen\([\s\S]*?,\s*onPending\s*\)\s*\);/);
    inOrder(code, ["const editReceipts = generations.imageReceipts(", "await editReceipts.run((onPending) =>", "recordBoardEdit(shot, jpegRel, text,", "setTakeJob(shot, jpegRel, editReceipts.jobId());"], "editBoard");
    expect(code.match(/generations\.imageReceipts\(/g)).toHaveLength(1);
  });

  it("the storyboard batch hands generateBoards one set of untagged receipts per board", () => {
    const src = mainSource();
    expect(src).toContain("receipts: (shot) => generations.imageReceipts(p.meta.id, shot.id) });");
    expect(src).toMatch(/await generateBoards\(p, gen, emit, \{[^\n]*receipts: \(shot\) => generations\.imageReceipts\(p\.meta\.id, shot\.id\) \}\);/);
  });

  const videoSites = [
    {
      marker: 'handle("production:generateVideo"',
      receipts: 'const classicReceipts = generations.videoReceipts(id, shotId, { kind: "videoPath" });',
      run: "await classicReceipts.run((onPending) => classicProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, undefined, classicGens.refs))",
      take: "setTakeJob(shot, rel, classicReceipts.jobId());",
    },
    {
      marker: 'handle("production:generateVideoNode"',
      receipts: 'const nodeReceipts = generations.videoReceipts(id, shotId, { kind: "videoNode", ...(sourcePath ? { sourcePath } : {}), nodeId });',
      run: "await nodeReceipts.run((onPending) => nodeProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, sourcePath, extraRefs))",
      take: "setTakeJob(shot, rel, nodeReceipts.jobId());",
    },
    {
      marker: 'handle("production:generateEditVideoNode"',
      receipts: 'const editReceipts = generations.videoReceipts(id, shotId, { kind: "videoNode", ...(sourcePath ? { sourcePath } : {}), nodeId });',
      run: "await editReceipts.run((onPending) => generateVideoEdit(p, shot, { ...clean, onPending }, emit, sourcePath, extraRefs))",
      take: "setTakeJob(shot, rel, editReceipts.jobId());",
    },
    {
      marker: 'handle("production:generateTweenBlock"',
      receipts: 'const tweenReceipts = generations.videoReceipts(id, shotId, { kind: "tween", blockId });',
      run: "await tweenReceipts.run((onPending) => mediaFor(clean.model).generateVideoClip(p, shot, { ...clean, onPending }, emit, undefined, [], { start, end }))",
      take: "setTakeJob(shot, rel, tweenReceipts.jobId());",
    },
    {
      marker: 'handle("production:generateSequenceVideo"',
      // Kept under the anchor member shot; the receipt names the sequence node
      // and what the run sent (its prompt mode, length and references), so a
      // late clip is recorded like one that landed in time.
      receipts: 'const seqReceipts = generations.videoReceipts(id, anchor.id, { kind: "sequence", sequenceId: seq.id, nodeId, run });',
      run: "await seqReceipts.run((onPending) => mediaFor(clean.model).generateVideoClip(p, anchor, { ...clean, onPending }, emit, sourcePath, extraRefs))",
      take: "setTakeJob(seq.graph, rel, seqReceipts.jobId());",
    },
    {
      marker: 'handle("production:generateSequenceEditVideo"',
      receipts: 'const seqReceipts = generations.videoReceipts(id, anchor.id, { kind: "sequence", sequenceId: seq.id, nodeId });',
      run: "await seqReceipts.run((onPending) => generateVideoEdit(p, anchor, { ...clean, onPending }, emit, sourcePath, extraRefs))",
      take: "setTakeJob(seq.graph, rel, seqReceipts.jobId());",
    },
  ];

  it.each(videoSites)("$marker: receipts that name where the clip belongs, the provider call run through them, the job id on the take", ({ marker, receipts, run, take: takeLine }) => {
    const code = block(mainSource(), marker);
    inOrder(code, [receipts, run, takeLine], marker);
    // One job, one set of receipts; no second, untagged way to the provider.
    expect(code.match(/generations\.videoReceipts\(/g), marker).toHaveLength(1);
    expect(code.match(/generateVideoClip\(p,|generateVideoEdit\(p,/g), marker).toHaveLength(1);
  });

  it("no provider call that reports a receipt is made outside `receipts.run`", () => {
    const src = mainSource();
    const lines = src.split("\n");
    // Every video generation call sits on the line of its `.run((onPending) =>`.
    const videoCalls = lines.filter((l) => /\.generateVideoClip\(|\bgenerateVideoEdit\(/.test(l));
    expect(videoCalls).toHaveLength(videoSites.length);
    for (const line of videoCalls) {
      expect(line).toMatch(/Receipts\.run\(\(onPending\) => /);
      expect(line).toContain("{ ...clean, onPending }");
    }
    // A job made from a draft (its upgrade, or a new take of its request) is
    // the one other provider call that can leave a receipt.
    const fromDraft = lines.filter((l) => /\bgenerateFromDraft\(/.test(l));
    expect(fromDraft).toHaveLength(1);
    expect(fromDraft[0]).toMatch(/receipts\.run\(\(onPending\) => generateFromDraft\(p, anchor, \{ \.\.\.from, onPending \}, emit\)\)/);
    // The three shot image jobs, the six video jobs and the draft job, and
    // nothing else, hand a provider an `onPending`: each is the sink of a `.run`.
    const jobs = 3 + videoSites.length + 1;
    expect(src.match(/\.run\(\(onPending\) =>/g)).toHaveLength(jobs);
    expect(src.match(/[rR]eceipts\.run\(\(onPending\) =>/g)).toHaveLength(jobs);
    expect(src.match(/\bonPending\b/g)).toHaveLength(2 * jobs);
  });

  it("the 720p retry offer and the wired-clip hint stay silent while the failed job's own row is still rendering", () => {
    const src = mainSource();
    const offer = block(src, "async function emit720pRetryOffer(", "\n  }\n");
    expect(offer).toContain("mayHaveBilled: boolean; leftPending: boolean }");
    expect(offer).toContain("const leftPending = args.leftPending;");
    expect(offer).toContain("if (!args.inputs.length || leftPending) return;");
    expect(offer).toContain("hasPending: leftPending,");
    const hint = block(src, "async function emitWiredClipSizeHint(", "\n  }\n");
    expect(hint).toContain("const leftPending = args.leftPending;");
    expect(hint).toContain("if (leftPending) return;");
    // Each caller answers from its own job's receipts: another node's job
    // still rendering on the shot does not count.
    const offers = src.match(/await emit720pRetryOffer\([^;]*\);/g) ?? [];
    expect(offers).toHaveLength(3);
    for (const call of offers) expect(call).toMatch(/mayHaveBilled: (\w+Receipts)\.submitted\(\), leftPending: \1\.rendering\(\) \}\);$/);
    const hints = src.match(/await emitWiredClipSizeHint\([^;]*\);/g) ?? [];
    expect(hints).toHaveLength(2);
    for (const call of hints) expect(call).toMatch(/leftPending: \w+Receipts\.rendering\(\) \}\);$/);
    // The offer is made from the catch of the call that failed.
    expect(src.match(/\} catch \(e\) \{\n\s+await emit720pRetryOffer\(/g)).toHaveLength(3);
  });

  it("an upgrade fetches a job already sent for its draft instead of sending one, tags its receipts with the draft's take, and lands on the saved document", () => {
    const code = block(mainSource(), 'handle("production:upgradeDraft"');
    inOrder(code, [
      'const sent = generations.rendering(id, undefined, "video").find((r) => r.media === "video" && r.receipt.finalizesDraft === hit.draft.jobId);',
      "await generations.check(id, sent.id)",
      "return;",
      "const jobTarget: PendingVideoTarget = finalize ? { ...target, replacesTake: rel } : target;",
      "const receipts = generations.videoReceipts(id, anchor.id, jobTarget);",
      "await receipts.run((onPending) => generateFromDraft(p, anchor, { ...from, onPending }, emit))",
      "await enqueueProduction(id, async (): Promise<boolean> => {",
      "findTakeByJob(fresh, res.jobId)",
      "landPendingVideo(fresh, freshAnchor, res.rel, receipt,",
      "saveJobResult(fresh);",
      // What it tells the user is what happened: in the draft's place or not.
      "return !!findTakeByJob(fresh, res.jobId)?.fromDraft;",
    ], "upgradeDraft");
    // A request that names neither kind is refused before anything is asked of the provider.
    inOrder(code, [
      'if (req.mode !== "finalize" && req.mode !== "regenerate") throw new Error(',
      "const { hit, anchor, target } = draftJobTarget(p, rel);",
    ], "upgradeDraft mode");
    expect(code.match(/generations\.videoReceipts\(/g)).toHaveLength(1);
    // What is sent comes from the draft and its take, never from the node.
    expect(code).toContain("const from = { draft: hit.draft, model: hit.item.model, resolution, finalize, prompt: hit.item.prompt };");
    expect(code).not.toMatch(/graphVideoNodes|\.durationSec|modelOrDefault\(/);
  });

  it("a Fetch asks the log for the shot's rendering rows and lands each through the service", () => {
    const src = mainSource();
    const board = block(src, 'handle("production:recheckBoard"');
    inOrder(board, ["await adoptOldReceipts(id);", 'const rows = generations.rendering(id, shotId, "image");', "return fetchGenerationRows(id, rows);"], "recheckBoard");
    const video = block(src, 'handle("production:recheckVideo"');
    inOrder(video, ["await adoptOldReceipts(id);", 'const rows = generations.rendering(id, shotId, "video");', "if (rows.length) return fetchGenerationRows(id, rows);"], "recheckVideo");
    const rows = block(src, "async function fetchGenerationRows(", "\n  }\n");
    inOrder(rows, ["const tally = await generations.checkRows(id, rows);", "if (tally.firstError) {", "throw new Error(friendlyApiError(tally.firstError));"], "fetchGenerationRows");
    // The landing itself (which node, which take, the bill) is the service's:
    // the handlers record nothing on the shot themselves.
    for (const code of [board, video.slice(0, video.indexOf("// Nothing rendering"))]) {
      expect(code).not.toMatch(/recheckPending(Image|Video)\(|recordGraph\w+Gen\(|complete\w*Generation\(|recordSequenceVideoGen\(|ledger\./);
    }
    // Receipts an older version kept on the shot are moved into the log first.
    const adopt = block(src, "async function adoptOldReceipts(", "\n  }\n");
    expect(adopt).toMatch(/await enqueueProduction\(id, async \(\) => \{\s*const fresh = productions\.loadProduction\(id\);\s*if \(fresh && generations\.adoptShotReceipts\(fresh\)\) saveJobResult\(fresh\);/);
  });

  it("nothing in main keeps a job's receipt on a shot any more", () => {
    const src = mainSource();
    // The helpers that tagged the one receipt a shot had are gone.
    expect(src).not.toMatch(/generateTagged|pendingImageSink|pendingVideoSink|completePendingVideoNode/);
    const statements = src.split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l));
    expect(statements.filter((l) => l.includes("pendingVideoGen"))).toEqual([]);
    // What is left of `pendingImageGen` is a style frame's (a style has one
    // frame and no takes; it keeps its one receipt on the style).
    for (const line of statements.filter((l) => l.includes("pendingImageGen"))) {
      expect(line).toMatch(/\b(style|st|s)\.pendingImageGen\b|styleNow\(style\.id\)\?\.pendingImageGen\b/);
    }
    // Across the main process: the only statements that set or delete a
    // shot's receipt are the two that move an old one into the log.
    const mainDir = path.resolve(__dirname, "../src/main");
    const files = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []));
    const writes = files(mainDir).flatMap((file) =>
      fs.readFileSync(file, "utf8").split(/\r?\n/)
        .filter((l) => /\.pending(Image|Video)Gen\s*=[^=]|delete [\w.!?[\]]+\.pending(Image|Video)Gen\b/.test(l))
        .filter((l) => !/\b(style|st)\.pendingImageGen\b/.test(l))
        .map((l) => `${path.relative(mainDir, file).replace(/\\/g, "/")}: ${l.trim()}`)
    );
    expect(writes).toEqual(["generations.ts: delete shot.pendingImageGen;", "generations.ts: delete shot.pendingVideoGen;"]);
  });
});
