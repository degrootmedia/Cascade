/**
 * Takes that reach the production while a job is still waiting must survive
 * that job's commit, and every take says which provider job made it.
 *
 * Since 2026-12-10 a result that outlived its wait is landed on disk at once
 * (`landPendingImage` / `landPendingVideo`, see `main/generations.ts`), while
 * another job on the same node may still be waiting with its own, older copy
 * of the shot. When that job finishes, its commit (`rebaseProduction` in
 * `main/index.ts`) replays only what the job added or removed onto the list
 * that is on disk (`mergeJobTakes`, through `mergeJobShotNodes`). Before, the
 * image node's flat list and the in-between blocks were copied whole from the
 * job's copy, which dropped every take that landed meanwhile.
 *
 * `setTakeJob` writes the provider's job id on a take; `findTakeByJob` is how
 * a fetch knows a job's result is already in Cascade (nothing lands twice).
 *
 * `test/job-node-merge.test.ts` covers what the same merge does for the node
 * fields the user edits mid-job (prompts, wiring, node membership).
 */
import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { GraphGenItem, PendingImageGen, Production, ProductionShot, TweenBlock } from "../src/shared/ipc.js";
import { createShotSequence } from "../src/shared/ipc.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import {
  GRAPH_HISTORY_CAP,
  applyJobShotChanges,
  completeImageGeneration,
  findTakeByJob,
  keepingSelection,
  landPendingImage,
  mergeJobShotNodes,
  mergeJobTakes,
  newClassicEditNode,
  setTakeJob,
} from "../src/main/pipeline.js";

const take = (rel: string, over: Partial<GraphGenItem> = {}): GraphGenItem => ({ path: rel, prompt: "p", model: "m", at: "2026-12-01T00:00:00.000Z", ...over });
const paths = (list: GraphGenItem[] | undefined): string[] => (list ?? []).map((g) => g.path);
const shotWith = (over: Partial<ProductionShot> = {}): ProductionShot => ({ id: "s1", number: "0100", audio: "", visual: "", ...over });
const block = (id: string, over: Partial<TweenBlock> = {}): TweenBlock => ({ id, startRefId: "imagegen", endRefId: "editgen:edit0", prompt: "turn", startSec: 0, durationSec: 2, ...over });

/** `src/main/index.ts` as text, line endings normalized (a Windows checkout
 *  has CRLF). The Electron main entry cannot be imported in a test. */
const mainSource = (): string => fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");

/**
 * A finished job's shot, committed onto what is on disk: the same statements
 * `rebaseProduction` runs per shot (pinned below, so this copy cannot drift
 * from it unnoticed). `prev` / `next` are the job's copies at its start and
 * end; `disk` is the shot as it is saved now.
 */
function commit(prev: ProductionShot, disk: ProductionShot, next: ProductionShot): ProductionShot {
  const shot = structuredClone(disk);
  const freshNodeState = {
    graphEditNodes: shot.graphEditNodes,
    graphVideoNodes: shot.graphVideoNodes,
    graphUpscale: shot.graphUpscale,
    graphImageGens: shot.graphImageGens,
    graphImageGenIndex: shot.graphImageGenIndex,
    graphTweenBlocks: shot.graphTweenBlocks,
  } as ProductionShot;
  applyJobShotChanges(prev, next, shot);
  const mergedNodes = mergeJobShotNodes(prev, freshNodeState, next);
  if (mergedNodes.graphEditNodes !== undefined) shot.graphEditNodes = mergedNodes.graphEditNodes;
  if (mergedNodes.graphVideoNodes !== undefined) shot.graphVideoNodes = mergedNodes.graphVideoNodes;
  if (mergedNodes.graphUpscale !== undefined) shot.graphUpscale = mergedNodes.graphUpscale;
  if ("graphImageGens" in mergedNodes) {
    if (mergedNodes.graphImageGens !== undefined) shot.graphImageGens = mergedNodes.graphImageGens;
    else delete shot.graphImageGens;
    if (mergedNodes.graphImageGenIndex !== undefined) shot.graphImageGenIndex = mergedNodes.graphImageGenIndex;
    else delete shot.graphImageGenIndex;
  }
  if (mergedNodes.graphTweenBlocks !== undefined) shot.graphTweenBlocks = mergedNodes.graphTweenBlocks;
  return shot;
}

describe("mergeJobShotNodes: a take that reached disk while a job waited is kept", () => {
  it("the image node (its takes are flat on the shot): both takes are there, the job's new take first and selected", () => {
    const prev = shotWith({ graphImageGens: [take("a.jpg")], graphImageGenIndex: 0 });
    // A late result was fetched onto the node while the job waited; the
    // selection stayed on a.jpg.
    const fresh = shotWith({ graphImageGens: [take("late.jpg", { jobId: "job-late" }), take("a.jpg")], graphImageGenIndex: 1 });
    // The job's copy never saw it.
    const next = shotWith({ graphImageGens: [take("new.jpg", { jobId: "job-new" }), take("a.jpg")], graphImageGenIndex: 0 });

    const merged = mergeJobShotNodes(prev, fresh, next);

    expect(paths(merged.graphImageGens)).toEqual(["new.jpg", "late.jpg", "a.jpg"]);
    expect(merged.graphImageGenIndex).toBe(0);
    // The takes are the ones that were there, with what they carry.
    expect(merged.graphImageGens?.map((g) => g.jobId)).toEqual(["job-new", "job-late", undefined]);
  });

  it("the image node, when the late take had become the selected one: the job's new take is still first and selected", () => {
    const prev = shotWith({ graphImageGens: [take("a.jpg")], graphImageGenIndex: 0 });
    const fresh = shotWith({ graphImageGens: [take("late.jpg"), take("a.jpg")], graphImageGenIndex: 0 });
    const next = shotWith({ graphImageGens: [take("new.jpg"), take("a.jpg")], graphImageGenIndex: 0 });
    const merged = mergeJobShotNodes(prev, fresh, next);
    expect(paths(merged.graphImageGens)).toEqual(["new.jpg", "late.jpg", "a.jpg"]);
    expect(merged.graphImageGenIndex).toBe(0);
  });

  it("the image node's first takes ever: the job's and the late one", () => {
    const merged = mergeJobShotNodes(
      shotWith(),
      shotWith({ graphImageGens: [take("late.jpg")], graphImageGenIndex: 0 }),
      shotWith({ graphImageGens: [take("new.jpg")], graphImageGenIndex: 0 })
    );
    expect(paths(merged.graphImageGens)).toEqual(["new.jpg", "late.jpg"]);
    expect(merged.graphImageGenIndex).toBe(0);
  });

  it("the upscale node: the same", () => {
    const prev = shotWith({ graphUpscale: { gens: [take("a.jpg")], genIndex: 0 } });
    const fresh = shotWith({ graphUpscale: { source: { kind: "imagegen" }, gens: [take("late.jpg", { jobId: "job-late" }), take("a.jpg")], genIndex: 1 } });
    const next = shotWith({ graphUpscale: { gens: [take("new.jpg"), take("a.jpg")], genIndex: 0 } });

    const merged = mergeJobShotNodes(prev, fresh, next);

    expect(paths(merged.graphUpscale?.gens)).toEqual(["new.jpg", "late.jpg", "a.jpg"]);
    expect(merged.graphUpscale?.genIndex).toBe(0);
    expect(merged.graphUpscale?.gens?.[1].jobId).toBe("job-late");
    // Every other field of the node is the disk's.
    expect(merged.graphUpscale?.source).toEqual({ kind: "imagegen" });
  });

  it("an in-between block: the same, and a block the job did not touch keeps what landed on it", () => {
    const prev = shotWith({ graphTweenBlocks: [block("tw0", { gens: [take("a.mp4")], genIndex: 0 }), block("tw1", { gens: [take("x.mp4")], genIndex: 0 })] });
    const fresh = shotWith({
      graphTweenBlocks: [
        block("tw0", { gens: [take("late.mp4", { jobId: "job-late" }), take("a.mp4")], genIndex: 1 }),
        block("tw1", { gens: [take("late-on-tw1.mp4"), take("x.mp4")], genIndex: 1 }),
      ],
    });
    // The job made a clip for tw0 only.
    const next = shotWith({ graphTweenBlocks: [block("tw0", { gens: [take("new.mp4"), take("a.mp4")], genIndex: 0 }), block("tw1", { gens: [take("x.mp4")], genIndex: 0 })] });

    const merged = mergeJobShotNodes(prev, fresh, next);

    const [tw0, tw1] = merged.graphTweenBlocks!;
    expect(paths(tw0.gens)).toEqual(["new.mp4", "late.mp4", "a.mp4"]);
    expect(tw0.genIndex).toBe(0);
    expect(tw0.gens?.[1].jobId).toBe("job-late");
    expect(paths(tw1.gens)).toEqual(["late-on-tw1.mp4", "x.mp4"]);
    expect(tw1.genIndex).toBe(1);
    expect(tw0).toMatchObject({ id: "tw0", prompt: "turn", durationSec: 2 });
  });

  it("an in-between block's first take: no empty list and no index are invented for the blocks beside it", () => {
    const prev = shotWith({ graphTweenBlocks: [block("tw0"), block("tw1")] });
    const fresh = shotWith({ graphTweenBlocks: [block("tw0"), block("tw1")] });
    const next = shotWith({ graphTweenBlocks: [block("tw0", { gens: [take("new.mp4")], genIndex: 0 }), block("tw1")] });
    const merged = mergeJobShotNodes(prev, fresh, next);
    expect(paths(merged.graphTweenBlocks![0].gens)).toEqual(["new.mp4"]);
    expect(merged.graphTweenBlocks![1]).toEqual(block("tw1"));
    expect("gens" in merged.graphTweenBlocks![1]).toBe(false);
    expect("genIndex" in merged.graphTweenBlocks![1]).toBe(false);
  });

  it("a job that did not change the image list gives no image keys: the disk's list stands", () => {
    const prev = shotWith({ graphImageGens: [take("a.jpg")], graphImageGenIndex: 0, graphVideoNodes: [{ id: "vid0", prompt: "" }] });
    const fresh = shotWith({ graphImageGens: [take("late.jpg"), take("a.jpg")], graphImageGenIndex: 1, graphVideoNodes: [{ id: "vid0", prompt: "" }] });
    // A video job: it added a clip, and its copy of the image list is the old one.
    const next = shotWith({ graphImageGens: [take("a.jpg")], graphImageGenIndex: 0, graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("new.mp4")], genIndex: 0 }] });

    const merged = mergeJobShotNodes(prev, fresh, next);

    expect("graphImageGens" in merged).toBe(false);
    expect("graphImageGenIndex" in merged).toBe(false);
    expect(paths(merged.graphVideoNodes?.[0].gens)).toEqual(["new.mp4"]);
  });

  it("a job that did not change the in-between blocks gives no block key", () => {
    const blocks = [block("tw0", { gens: [take("a.mp4")], genIndex: 0 })];
    const prev = shotWith({ graphTweenBlocks: structuredClone(blocks) });
    const fresh = shotWith({ graphTweenBlocks: [block("tw0", { gens: [take("late.mp4"), take("a.mp4")], genIndex: 1 })] });
    const next = shotWith({ graphTweenBlocks: structuredClone(blocks), graphImageGens: [take("new.jpg")], graphImageGenIndex: 0 });
    const merged = mergeJobShotNodes(prev, fresh, next);
    expect("graphTweenBlocks" in merged).toBe(false);
    expect(paths(merged.graphImageGens)).toEqual(["new.jpg"]);
  });

  it("an edit node and a video node: the same merge (their lists live on the node)", () => {
    const prev = shotWith({
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("a.jpg")], genIndex: 0 }],
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("a.mp4")], genIndex: 0 }],
    });
    const fresh = shotWith({
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("late.jpg"), take("a.jpg")], genIndex: 1 }],
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("late.mp4"), take("a.mp4")], genIndex: 1 }],
    });
    const next = shotWith({
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("new.jpg"), take("a.jpg")], genIndex: 0 }],
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("a.mp4")], genIndex: 0 }],
    });
    const merged = mergeJobShotNodes(prev, fresh, next);
    expect(paths(merged.graphEditNodes?.[0].gens)).toEqual(["new.jpg", "late.jpg", "a.jpg"]);
    expect(merged.graphEditNodes?.[0].genIndex).toBe(0);
    // The job added no clip: the video node is as it is on disk.
    expect(paths(merged.graphVideoNodes?.[0].gens)).toEqual(["late.mp4", "a.mp4"]);
    expect(merged.graphVideoNodes?.[0].genIndex).toBe(1);
  });
});

describe("mergeJobTakes: only what the job added and removed is replayed onto the disk's list", () => {
  it("nothing reached disk meanwhile: the job's list, whole", () => {
    const prev = { gens: [take("a")], genIndex: 0 };
    const merged = mergeJobTakes(prev, structuredClone(prev), { gens: [take("new"), take("a")], genIndex: 0 });
    expect(paths(merged.gens)).toEqual(["new", "a"]);
    expect(merged.genIndex).toBe(0);
  });

  it("the job selected a take it added: that selection stands", () => {
    const merged = mergeJobTakes(
      { gens: [take("a"), take("b")], genIndex: 1 },
      { gens: [take("late"), take("a"), take("b")], genIndex: 2 },
      { gens: [take("new"), take("a"), take("b")], genIndex: 0 }
    );
    expect(paths(merged.gens)).toEqual(["new", "late", "a", "b"]);
    expect(merged.gens?.[merged.genIndex ?? -1]?.path).toBe("new");
  });

  it("the job added a take without selecting it: the selection on disk stands, by take and not by position", () => {
    const merged = mergeJobTakes(
      { gens: [take("a"), take("b")], genIndex: 1 },
      // On disk the user picked the late take.
      { gens: [take("late"), take("a"), take("b")], genIndex: 0 },
      // The job landed its take beside the selected one (b).
      { gens: [take("new"), take("a"), take("b")], genIndex: 2 }
    );
    expect(paths(merged.gens)).toEqual(["new", "late", "a", "b"]);
    expect(merged.gens?.[merged.genIndex ?? -1]?.path).toBe("late");
  });

  it("a take the job removed is removed from the disk's list too, and the late take stays", () => {
    const merged = mergeJobTakes(
      { gens: [take("draft"), take("a")], genIndex: 0 },
      { gens: [take("late"), take("draft"), take("a")], genIndex: 1 },
      // The job replaced its draft with the final clip.
      { gens: [take("final"), take("a")], genIndex: 0 }
    );
    expect(paths(merged.gens)).toEqual(["final", "late", "a"]);
    expect(merged.gens?.[merged.genIndex ?? -1]?.path).toBe("final");
  });

  it("a take both sides hold is there once", () => {
    const merged = mergeJobTakes(
      { gens: [take("a")], genIndex: 0 },
      // The job's own take already reached disk (its result was landed by a fetch).
      { gens: [take("new", { jobId: "job-new" }), take("a")], genIndex: 0 },
      { gens: [take("new"), take("a")], genIndex: 0 }
    );
    expect(paths(merged.gens)).toEqual(["new", "a"]);
    // The copy on disk is the one kept (it carries the job id).
    expect(merged.gens?.[0].jobId).toBe("job-new");
    expect(merged.genIndex).toBe(0);
  });

  it("a node with no list at the job's start", () => {
    const merged = mergeJobTakes(undefined, { gens: [take("late")], genIndex: 0 }, { gens: [take("new")], genIndex: 0 });
    expect(paths(merged.gens)).toEqual(["new", "late"]);
    expect(merged.genIndex).toBe(0);
  });

  it("the list keeps its cap: the oldest take goes, never the new or the late one", () => {
    const old = Array.from({ length: GRAPH_HISTORY_CAP - 1 }, (_, i) => take(`old-${i}`));
    const merged = mergeJobTakes(
      { gens: old, genIndex: 0 },
      { gens: [take("late"), ...old], genIndex: 1 },
      { gens: [take("new"), ...old], genIndex: 0 }
    );
    expect(merged.gens).toHaveLength(GRAPH_HISTORY_CAP);
    expect(paths(merged.gens).slice(0, 3)).toEqual(["new", "late", "old-0"]);
    expect(paths(merged.gens)).not.toContain(`old-${GRAPH_HISTORY_CAP - 2}`);
  });
});

describe("a finished job's commit onto the shot on disk (as rebaseProduction does it)", () => {
  it("main: the commit is what this file's `commit` copies", () => {
    const src = mainSource();
    const start = src.indexOf("function rebaseProduction(");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n  }\n", start));
    const order = [
      "const freshNodeState = {",
      "graphImageGens: shot.graphImageGens,",
      "graphImageGenIndex: shot.graphImageGenIndex,",
      "graphTweenBlocks: shot.graphTweenBlocks,",
      "applyJobShotChanges(prev, next, shot);",
      "const mergedNodes = mergeJobShotNodes(prev, freshNodeState, next);",
      "if (mergedNodes.graphEditNodes !== undefined) shot.graphEditNodes = mergedNodes.graphEditNodes;",
      "if (mergedNodes.graphVideoNodes !== undefined) shot.graphVideoNodes = mergedNodes.graphVideoNodes;",
      "if (mergedNodes.graphUpscale !== undefined) shot.graphUpscale = mergedNodes.graphUpscale;",
      'if ("graphImageGens" in mergedNodes) {',
      "if (mergedNodes.graphImageGens !== undefined) shot.graphImageGens = mergedNodes.graphImageGens;",
      "else delete shot.graphImageGens;",
      "if (mergedNodes.graphImageGenIndex !== undefined) shot.graphImageGenIndex = mergedNodes.graphImageGenIndex;",
      "else delete shot.graphImageGenIndex;",
      "if (mergedNodes.graphTweenBlocks !== undefined) shot.graphTweenBlocks = mergedNodes.graphTweenBlocks;",
    ];
    let at = -1;
    for (const statement of order) {
      const next = body.indexOf(statement, at + 1);
      expect(next, statement).toBeGreaterThan(at);
      at = next;
    }
  });

  const late: PendingImageGen = { historyId: "job-late", prompt: "the late one", model: "m", at: "", surface: "node", target: { kind: "imagegen" } };

  it("a job that adds a picture while a late one is fetched onto the same node: the shot ends with both", () => {
    const prev = shotWith({ visual: "a castle", graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0 });
    const next = structuredClone(prev); // the job's copy
    const disk = structuredClone(prev);
    // While the job waits: the user edits the shot, and a late result lands.
    disk.visual = "a castle at night";
    landPendingImage(disk, "boards/0100/late.jpg", late, { jobId: "job-late", select: false });
    expect(paths(disk.graphImageGens)).toEqual(["boards/0100/late.jpg", "boards/0100/a.jpg"]);
    expect(disk.graphImageGenIndex).toBe(1);
    // The job finishes.
    completeImageGeneration(next, "boards/0100/new.jpg", "the new one", "m", "node");
    setTakeJob(next, "boards/0100/new.jpg", "job-new");

    const shot = commit(prev, disk, next);

    expect(paths(shot.graphImageGens)).toEqual(["boards/0100/new.jpg", "boards/0100/late.jpg", "boards/0100/a.jpg"]);
    expect(shot.graphImageGenIndex).toBe(0);
    expect(shot.graphImageGens?.map((g) => g.jobId)).toEqual(["job-new", "job-late", undefined]);
    expect(shot.visual).toBe("a castle at night");
  });

  it("a job that never touched the image node (a video job): the late picture and the selection on disk stay", () => {
    const prev = shotWith({ graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0, graphVideoNodes: [{ id: "vid0", prompt: "" }] });
    const next = structuredClone(prev);
    const disk = structuredClone(prev);
    landPendingImage(disk, "boards/0100/late.jpg", late, { jobId: "job-late", select: true });
    next.graphVideoNodes![0].gens = [take("boards/0100/video/new.mp4")];
    next.graphVideoNodes![0].genIndex = 0;

    const shot = commit(prev, disk, next);

    expect(paths(shot.graphImageGens)).toEqual(["boards/0100/late.jpg", "boards/0100/a.jpg"]);
    expect(shot.graphImageGenIndex).toBe(0);
    expect(paths(shot.graphVideoNodes?.[0].gens)).toEqual(["boards/0100/video/new.mp4"]);
  });

  it("a job that only moved the image node's selection (a storyboard edit of an older frame): after a late take landed in front, the selection is still the take the job picked", () => {
    const [a, b, c] = ["boards/0100/a.jpg", "boards/0100/b.jpg", "boards/0100/c.jpg"];
    // The frame the storyboard shows is c, an older take of the image node
    // (a legacy shot: no output wire); the node's selection is on a.
    const prev = shotWith({ artwork: c, graphImageGens: [take(a), take(b), take(c)], graphImageGenIndex: 0 });
    const next = structuredClone(prev);
    const disk = structuredClone(prev);
    // The edit starts: it points the image node at the frame it edits (c).
    const node = newClassicEditNode(next, "make it night", "m");
    expect(node.source).toEqual({ kind: "imagegen" });
    expect(next.graphImageGens?.[next.graphImageGenIndex ?? 0]?.path).toBe(c);
    // While it waits, a late result is fetched onto the image node.
    landPendingImage(disk, "boards/0100/late.jpg", late, { jobId: "job-late", select: false });
    expect(disk.graphImageGens?.[disk.graphImageGenIndex ?? 0]?.path).toBe(a);

    const shot = commit(prev, disk, next);

    expect(paths(shot.graphImageGens)).toEqual(["boards/0100/late.jpg", a, b, c]);
    // The edit node reads "the image node's selected take": that must be the
    // frame the edit was made from, not whichever take now sits at its old
    // position.
    expect(shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path).toBe(c);
  });
});

describe("setTakeJob: every take says which provider job made it", () => {
  const everyList = (): ProductionShot => shotWith({
    graphImageGens: [take("image.jpg"), take("image-older.jpg")],
    graphEditGens: [take("edit-flat.jpg")],
    graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("edit0.jpg")] }, { id: "edit1", prompt: "", gens: [take("edit1.jpg")] }],
    graphUpscale: { gens: [take("upscale.jpg")] },
    graphVideoGens: [take("video-flat.mp4")],
    graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("vid0.mp4")] }, { id: "ev0", mode: "edit", prompt: "", gens: [take("ev0.mp4")] }],
    graphTweenBlocks: [block("tw0", { gens: [take("tw0.mp4")] }), block("tw1", { gens: [take("tw1.mp4")] })],
  });
  const takesOf = (shot: ProductionShot): GraphGenItem[] => [
    ...(shot.graphImageGens ?? []),
    ...(shot.graphEditGens ?? []),
    ...(shot.graphEditNodes ?? []).flatMap((n) => n.gens ?? []),
    ...(shot.graphUpscale?.gens ?? []),
    ...(shot.graphVideoGens ?? []),
    ...(shot.graphVideoNodes ?? []).flatMap((n) => n.gens ?? []),
    ...(shot.graphTweenBlocks ?? []).flatMap((b) => b.gens ?? []),
  ];
  const everyTake = ["image.jpg", "image-older.jpg", "edit-flat.jpg", "edit0.jpg", "edit1.jpg", "upscale.jpg", "video-flat.mp4", "vid0.mp4", "ev0.mp4", "tw0.mp4", "tw1.mp4"];

  it.each(everyTake)("writes the id on %s, wherever on the shot that take is, and on no other take", (rel) => {
    const shot = everyList();
    setTakeJob(shot, rel, "job-1");
    expect(takesOf(shot).filter((g) => g.jobId).map((g) => g.path)).toEqual([rel]);
    expect(takesOf(shot).find((g) => g.path === rel)?.jobId).toBe("job-1");
    // And that is the take a fetch finds for the job.
    const p = { scenes: [{ number: 1, title: "", shots: [shot] }] } as unknown as Production;
    expect(findTakeByJob(p, "job-1")?.path).toBe(rel);
  });

  it("the fixture covers every list (so a new list cannot go untested by accident)", () => {
    expect(paths(takesOf(everyList()))).toEqual(everyTake);
  });

  it("a clip held in two lists (the old flat list and its node) is marked in both", () => {
    const shot = shotWith({ graphVideoGens: [take("clip.mp4")], graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("clip.mp4")] }] });
    setTakeJob(shot, "clip.mp4", "job-1");
    expect(shot.graphVideoGens?.[0].jobId).toBe("job-1");
    expect(shot.graphVideoNodes?.[0].gens?.[0].jobId).toBe("job-1");
  });

  it("does nothing without a job id, without a path, or for a path that is no take", () => {
    const shot = everyList();
    const before = structuredClone(shot);
    setTakeJob(shot, "image.jpg", undefined);
    setTakeJob(shot, "image.jpg", "");
    setTakeJob(shot, "", "job-1");
    setTakeJob(shot, "not-a-take.jpg", "job-1");
    setTakeJob(shotWith(), "image.jpg", "job-1"); // a shot with no lists at all
    expect(shot).toEqual(before);
  });

  it("on a sequence's graph (it is shot-shaped)", () => {
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    seq.graph!.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [take("out/sequences/seq1/sequence-x.mp4")] }];
    setTakeJob(seq.graph!, "out/sequences/seq1/sequence-x.mp4", "job-S");
    expect(seq.graph!.graphVideoNodes[0].gens?.[0].jobId).toBe("job-S");
  });
});

describe("findTakeByJob: the proof that a job's result is in Cascade", () => {
  const production = (): Production => {
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    seq.graph!.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [take("out/sequences/seq1/sequence-x.mp4", { jobId: "job-sequence" })] }];
    const noGraph = { ...createShotSequence("seq2", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []) };
    delete noGraph.graph;
    return {
      scenes: [
        { number: 1, title: "", shots: [shotWith({ graphImageGens: [take("s1.jpg", { jobId: "job-image" }), take("s1-no-job.jpg")] })] },
        {
          number: 2, title: "",
          shots: [
            shotWith({ id: "s2", number: "0200" }),
            shotWith({
              id: "s3", number: "0300",
              graphEditGens: [take("edit-flat.jpg", { jobId: "job-edit-flat" })],
              graphEditNodes: [{ id: "edit0", prompt: "" }, { id: "edit1", prompt: "", gens: [take("edit1.jpg", { jobId: "job-edit" })] }],
              graphUpscale: { gens: [take("up.jpg", { jobId: "job-upscale" })] },
              graphVideoGens: [take("flat.mp4", { jobId: "job-video-flat" })],
              graphVideoNodes: [{ id: "vid0", prompt: "" }, { id: "vid1", prompt: "", gens: [take("old.mp4"), take("vid1.mp4", { jobId: "job-video" })] }],
              graphTweenBlocks: [block("tw0"), block("tw1", { gens: [take("tw1.mp4", { jobId: "job-tween" })] })],
            }),
          ],
        },
      ],
      shotSequences: [noGraph, seq],
    } as unknown as Production;
  };

  it.each([
    ["job-image", "s1.jpg"],
    ["job-edit-flat", "edit-flat.jpg"],
    ["job-edit", "edit1.jpg"],
    ["job-upscale", "up.jpg"],
    ["job-video-flat", "flat.mp4"],
    ["job-video", "vid1.mp4"],
    ["job-tween", "tw1.mp4"],
    ["job-sequence", "out/sequences/seq1/sequence-x.mp4"],
  ])("%s is found (%s)", (jobId, rel) => {
    expect(findTakeByJob(production(), jobId)?.path).toBe(rel);
  });

  it("no take: undefined, for an id nobody made, no id, and a production with nothing in it", () => {
    expect(findTakeByJob(production(), "job-nobody")).toBeUndefined();
    expect(findTakeByJob(production(), undefined)).toBeUndefined();
    expect(findTakeByJob(production(), "")).toBeUndefined();
    expect(findTakeByJob({ scenes: [] } as unknown as Production, "job-image")).toBeUndefined();
  });

  it("returns the take itself, so a caller reads its file", () => {
    const p = production();
    const found = findTakeByJob(p, "job-video");
    expect(found).toBe(p.scenes[1].shots[1].graphVideoNodes![1].gens![1]);
  });
});

describe("keepingSelection: a take that joins a node does not change what the node shows", () => {
  /** What every `record…Gen` does: newest first, and selected. */
  const recordFirst = (node: { gens?: GraphGenItem[]; genIndex?: number }, rel: string) => (): void => {
    node.gens = [take(rel), ...(node.gens ?? [])];
    node.genIndex = 0;
  };

  it("the node still points at the take it pointed at", () => {
    const node = { gens: [take("a"), take("b"), take("c")], genIndex: 1 };
    keepingSelection(node, recordFirst(node, "new"));
    expect(paths(node.gens)).toEqual(["new", "a", "b", "c"]);
    expect(node.gens[node.genIndex].path).toBe("b");
  });

  it("no index yet means the first take was showing: it still is", () => {
    const node: { gens?: GraphGenItem[]; genIndex?: number } = { gens: [take("a"), take("b")] };
    keepingSelection(node, recordFirst(node, "new"));
    expect(node.gens?.[node.genIndex ?? 0]?.path).toBe("a");
    expect(node.genIndex).toBe(1);
  });

  it("with nothing to show before, the new take is selected", () => {
    const empty: { gens?: GraphGenItem[]; genIndex?: number } = {};
    keepingSelection(empty, recordFirst(empty, "new"));
    expect(empty.genIndex).toBe(0);
    expect(paths(empty.gens)).toEqual(["new"]);
    // An index that points at nothing is "nothing selected" too.
    const stale = { gens: [take("a")], genIndex: 5 };
    keepingSelection(stale, recordFirst(stale, "new"));
    expect(stale.genIndex).toBe(0);
  });

  it("when the recording pushed the selected take out of the list, the selection is where the recording left it", () => {
    const node = { gens: [take("a"), take("b")], genIndex: 1 };
    keepingSelection(node, () => {
      node.gens = [take("new"), take("a")]; // a cap of two
      node.genIndex = 0;
    });
    expect(node.genIndex).toBe(0);
  });

  it("the recording runs exactly once", () => {
    const record = vi.fn();
    keepingSelection({ gens: [take("a")], genIndex: 0 }, record);
    expect(record).toHaveBeenCalledTimes(1);
  });
});
