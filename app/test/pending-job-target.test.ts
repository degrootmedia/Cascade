/**
 * A timed-out image or video job must come back on the node that asked for it.
 *
 * The provider puts an untagged receipt on the in-memory shot (and hands it to
 * the sink, which stores it tagged on disk). When the job fails, its runner
 * saves anyway, copying the fields the job changed onto the freshest document
 * (`applyJobShotChanges`): the untagged in-memory receipt replaced the tagged
 * one, so `production:recheckBoard` landed an edit, upscale or camera-grid
 * result as a plain image-gen frame. `generateTagged` puts the same tag on the
 * in-memory receipt when the call fails; `generateTaggedVideo` does the same
 * for video jobs, whose sequence receipts sit on the anchor member shot.
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { PendingImageGen, PendingVideoGen, ProductionShot } from "../src/shared/ipc.js";
import {
  applyJobShotChanges,
  completePendingImageGeneration,
  completePendingVideoNode,
  ensureEditNode,
  generateTagged,
  generateTaggedVideo,
  mergeJobShotNodes,
  newClassicEditNode,
  newEditNode,
  recordBoardEdit,
  type PendingImageTag,
} from "../src/main/pipeline.js";

class PendingError extends Error {}

/** `src/main/index.ts` as text, line endings normalized: a Windows checkout has
 *  CRLF (core.autocrlf), and the guards below match across lines. */
const mainSource = (): string => fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");

/** A stand-in for the providers' image call, to their contract: clear any
 *  older receipt and record the new one at submit (in memory and through
 *  `onPending`), then time out; the catch puts a fresh untagged receipt on the
 *  shot (as every transport's `submitRec` does). */
function timingOut(historyId: string) {
  return async (shot: ProductionShot, onPending: (rec: PendingImageGen | null) => void): Promise<Buffer> => {
    const rec = (): PendingImageGen => ({ historyId, prompt: "make it night", model: "higgsfield-cli:nano", at: "2026-12-06T00:00:00Z" });
    delete shot.pendingImageGen;
    shot.pendingImageGen = rec();
    onPending(rec());
    shot.pendingImageGen = rec();
    throw new PendingError("timed out");
  };
}

/** One job the way the runners run it: a snapshot before, the job's own copy,
 *  the sink's disk writes, and the save on failure (rebase onto disk). */
async function runJob(shot: ProductionShot, tag: PendingImageTag | undefined, call: ReturnType<typeof timingOut>): Promise<ProductionShot> {
  const before = structuredClone(shot);
  const disk = structuredClone(shot);
  const sink = (wrap?: (r: PendingImageGen) => PendingImageGen) => (rec: PendingImageGen | null) => {
    if (rec) disk.pendingImageGen = wrap ? wrap(rec) : rec;
    else delete disk.pendingImageGen;
  };
  await expect(
    tag ? generateTagged(shot, tag, (tagReceipt) => call(shot, sink(tagReceipt))) : call(shot, sink())
  ).rejects.toBeInstanceOf(PendingError);
  applyJobShotChanges(before, shot, disk);
  return disk;
}

function freshShot(): ProductionShot {
  return { id: "s1", number: "0100", audio: "", visual: "" };
}

describe("a timed-out image job's receipt keeps the node that asked", () => {
  it("without a tag on the in-memory receipt, the save on failure loses the sink's tag (the bug)", async () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    const before = structuredClone(shot);
    const disk = structuredClone(shot);
    const call = timingOut("h-edit");
    await expect(
      call(shot, (rec) => { if (rec) disk.pendingImageGen = { ...rec, surface: "node", target: { kind: "editgen", nodeId: node.id } }; })
    ).rejects.toBeInstanceOf(PendingError);
    applyJobShotChanges(before, shot, disk);
    expect(disk.pendingImageGen?.target).toBeUndefined();
  });

  it("an edit node's job lands on that edit node, not the image node", async () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    const disk = await runJob(shot, { surface: "node", target: { kind: "editgen", nodeId: node.id } }, timingOut("h-edit"));
    expect(disk.pendingImageGen).toMatchObject({ historyId: "h-edit", surface: "node", target: { kind: "editgen", nodeId: node.id } });
    completePendingImageGeneration(disk, "boards/0100.jpg", disk.pendingImageGen!);
    expect(disk.graphEditNodes?.find((n) => n.id === node.id)?.gens?.[0]?.path).toBe("boards/0100.jpg");
    expect(disk.graphImageGens ?? []).toHaveLength(0);
  });

  it("an upscale and a camera-grid job keep their targets", async () => {
    const up = await runJob(freshShot(), { surface: "node", target: { kind: "upscale" } }, timingOut("h-up"));
    expect(up.pendingImageGen?.target).toEqual({ kind: "upscale" });
    completePendingImageGeneration(up, "boards/0100.jpg", up.pendingImageGen!);
    expect(up.graphUpscale?.gens?.[0]?.path).toBe("boards/0100.jpg");
    expect(up.graphImageGens ?? []).toHaveLength(0);
    const grid = await runJob(freshShot(), { surface: "node", target: { kind: "cameragrid" } }, timingOut("h-grid"));
    expect(grid.pendingImageGen?.target).toEqual({ kind: "cameragrid" });
  });

  it("a classic edit lands on the edit node it made and becomes the output, as a finished classic edit does", async () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    const disk = await runJob(shot, { surface: "classic", target: { kind: "editgen", nodeId: node.id } }, timingOut("h-classic"));
    completePendingImageGeneration(disk, "boards/0100.jpg", disk.pendingImageGen!);
    expect(disk.graphEditNodes?.find((n) => n.id === node.id)?.gens?.[0]?.path).toBe("boards/0100.jpg");
    expect(disk.graphOutputSource).toBe("editgen");
    expect(disk.graphOutputEditNodeId ?? "edit0").toBe(node.id);
  });

  it("a classic edit stores its new edit node with the receipt: a Fetch after a crash mid-wait still lands on it as the output", async () => {
    const shot = freshShot();
    const disk = structuredClone(shot); // the node exists only in the job's memory
    const node = newEditNode(shot, "make it night");
    const tag: PendingImageTag = { surface: "classic", target: { kind: "editgen", nodeId: node.id } };
    // The sink the classic edit uses: the receipt and the node, together. No
    // save on failure follows (the app is gone), so disk is what the sink wrote.
    await expect(
      generateTagged(shot, tag, (tagReceipt) => timingOut("h-crash")(shot, (rec) => {
        if (rec) { disk.pendingImageGen = tagReceipt(rec); ensureEditNode(disk, node); }
      }))
    ).rejects.toBeInstanceOf(PendingError);
    expect(disk.graphEditNodes?.map((n) => n.id)).toEqual([node.id]);
    // A node made after the crash takes a new id, not the one the receipt names.
    expect(newEditNode(structuredClone(disk), "another").id).not.toBe(node.id);
    completePendingImageGeneration(disk, "boards/0100.jpg", disk.pendingImageGen!);
    expect(disk.graphEditNodes?.find((n) => n.id === node.id)?.gens?.[0]?.path).toBe("boards/0100.jpg");
    expect(disk.graphOutputSource).toBe("editgen");
    // A node already there (same id) is left as it is.
    const before = structuredClone(disk.graphEditNodes);
    ensureEditNode(disk, { id: node.id, prompt: "other" });
    expect(disk.graphEditNodes).toEqual(before);
  });

  it("a classic edit that finishes keeps the dialog's model, params and resolution on the node it stored at submit", async () => {
    const prev = freshShot();
    const shot = structuredClone(prev);
    const disk = structuredClone(prev);
    // As production:editBoard does: the node, the receipt (with the node) at
    // submit, then the finished edit and the commit onto the disk copy.
    const node = newClassicEditNode(shot, "make it night", "higgsfield-cli:nano", { variant: "fast" }, "2k");
    const rec: PendingImageGen = { historyId: "h-ok", prompt: "make it night", model: "higgsfield-cli:nano", at: "" };
    disk.pendingImageGen = rec;
    ensureEditNode(disk, node);
    recordBoardEdit(shot, "boards/0100.jpg", "make it night", "higgsfield-cli:nano", node, { variant: "fast" }, "2k");
    const committed = mergeJobShotNodes(prev, disk, shot).graphEditNodes?.find((n) => n.id === node.id);
    expect(committed).toMatchObject({ model: "higgsfield-cli:nano", params: { variant: "fast" }, resolution: "2k", prompt: "make it night" });
    expect(committed?.gens?.[0]?.path).toBe("boards/0100.jpg");
  });

  it("main: the 720p retry offer counts only a receipt the failed call left, not another node's", () => {
    const src = mainSource();
    const start = src.indexOf("async function emit720pRetryOffer(");
    const offer = src.slice(start, src.indexOf("\n  }\n", start));
    expect(offer).toContain("const leftPending = !!shot.pendingVideoGen && shot.pendingVideoGen !== args.olderPending;");
    expect(offer).toContain("if (!args.inputs.length || leftPending) return;");
    expect(offer).toContain("hasPending: leftPending,");
    const calls = src.match(/await emit720pRetryOffer\([^;]*\);/g) ?? [];
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call).toContain("olderPending");
    // Each caller notes the slot before its call.
    expect(src.match(/const olderPending = shot\.pendingVideoGen;\n\s+let rel: string;\n\s+try \{/g)).toHaveLength(3);
  });

  it("a call that fails before it submits leaves another node's older receipt as it was", async () => {
    const shot = freshShot();
    const node = newEditNode(shot, "make it night");
    shot.pendingImageGen = { historyId: "h-image-node", prompt: "a castle", model: "m", at: "", surface: "node", target: { kind: "imagegen" } };
    await expect(
      generateTagged(shot, { surface: "node", target: { kind: "editgen", nodeId: node.id } }, async () => {
        throw new Error("No source image");
      })
    ).rejects.toThrow("No source image");
    expect(shot.pendingImageGen.target).toEqual({ kind: "imagegen" });
  });

  // The IPC handlers live in the Electron main entry (no unit harness can call
  // them): pin that each node's image job goes through generateTagged.
  it("main: the image node, the edit/upscale/camera-grid nodes and the classic edit tag their receipts", () => {
    const src = mainSource();
    const block = (marker: string, end: string): string => {
      const start = src.indexOf(marker);
      expect(start, marker).toBeGreaterThanOrEqual(0);
      return src.slice(start, src.indexOf(end, start + marker.length));
    };
    const editBoard = block('handle("production:editBoard"', '\n  handle("');
    const sites = [
      { code: block('handle("production:generateFrameNode"', '\n  handle("'), tag: 'generateTagged(shot, { surface: "node", target: { kind: "imagegen" } }' },
      { code: block("async function submitGraphImage(", "\n  }\n"), tag: 'generateTagged(args.shot, { surface: "node", target: args.pendingTarget }' },
      { code: editBoard, tag: 'generateTagged(shot, { surface: "classic", target: { kind: "editgen", nodeId: node.id } }' },
    ];
    for (const { code, tag } of sites) {
      expect(code).toContain(tag);
      // The sink gets the same tag, and there is no other, untagged sink.
      expect(code.match(/pendingImageSink\(/g)).toHaveLength(1);
      expect(code).toMatch(/pendingImageSink\([^)]*tagReceipt[,)]/);
    }
    // The classic edit's sink also stores the node it made.
    expect(editBoard).toContain("pendingImageSink(id, shot.id, tagReceipt, (s) => ensureEditNode(s, node))");
    const sink = block("function pendingImageSink(", "\n  }\n");
    expect(sink).toMatch(/if \(rec\) \{\s*shot\.pendingImageGen = wrap \? wrap\(rec\) : rec;\s*onDisk\?\.\(shot\);/);
  });

  it("a call that succeeds is returned untouched", async () => {
    const shot = freshShot();
    await expect(generateTagged(shot, { surface: "node", target: { kind: "upscale" } }, async () => Buffer.from([1]))).resolves.toEqual(Buffer.from([1]));
    expect(shot.pendingImageGen).toBeUndefined();
  });
});

describe("a failed video job's receipt names where its clip belongs", () => {
  const rec = (historyId: string): PendingVideoGen => ({ historyId, prompt: "p", model: "m", at: "" });

  it("a receipt the call left is tagged (a sequence node, here)", async () => {
    const shot = freshShot();
    await expect(
      generateTaggedVideo(shot, { kind: "sequence", sequenceId: "seq1", nodeId: "vid1" }, async () => {
        shot.pendingVideoGen = rec("h-seq");
        throw new PendingError("timed out");
      })
    ).rejects.toBeInstanceOf(PendingError);
    expect(shot.pendingVideoGen).toMatchObject({ historyId: "h-seq", target: { kind: "sequence", sequenceId: "seq1", nodeId: "vid1" } });
  });

  it("a call that fails before it submits leaves an older receipt as it was", async () => {
    const shot = freshShot();
    shot.pendingVideoGen = { ...rec("h-node"), target: { kind: "videoNode", nodeId: "vid0" } };
    await expect(
      generateTaggedVideo(shot, { kind: "tween", blockId: "b1" }, async () => {
        throw new Error("upload failed");
      })
    ).rejects.toThrow("upload failed");
    expect(shot.pendingVideoGen.target).toEqual({ kind: "videoNode", nodeId: "vid0" });
  });

  it("a fetched draft finalize replaces its draft take in place, as the live finalize does", () => {
    const shot = freshShot();
    shot.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [
      { path: "boards/0100/video/draft.mp4", prompt: "a slow pan", model: "m", at: "", draftJobId: "d1" },
      { path: "boards/0100/video/other.mp4", prompt: "other", model: "m", at: "" },
    ] }];
    const finalize: PendingVideoGen = { ...rec("h-final"), prompt: "", target: { kind: "videoNode", nodeId: "vid0", replacesTake: "boards/0100/video/draft.mp4" } };
    expect(completePendingVideoNode(shot, "boards/0100/video/final.mp4", finalize)).toBe("boards/0100/video/draft.mp4");
    expect(shot.graphVideoNodes[0].gens?.map((g) => [g.path, g.prompt, g.draftJobId])).toEqual([
      ["boards/0100/video/final.mp4", "a slow pan", undefined],
      ["boards/0100/video/other.mp4", "other", undefined],
    ]);
    // The draft take is gone meanwhile: the clip lands as a new take.
    expect(completePendingVideoNode(shot, "boards/0100/video/final2.mp4", finalize)).toBeNull();
    expect(shot.graphVideoNodes[0].gens?.[0]?.path).toBe("boards/0100/video/final2.mp4");
    // Any other job on a node lands as a new take on that node.
    expect(completePendingVideoNode(shot, "boards/0100/video/new.mp4", { ...rec("h-n"), target: { kind: "videoNode", nodeId: "vid1" } })).toBeNull();
    expect(shot.graphVideoNodes.find((n) => n.id === "vid1")?.gens?.[0]?.path).toBe("boards/0100/video/new.mp4");
  });

  it("main: every video job that can leave a receipt tags it this way, and none tags the slot by hand", () => {
    const src = mainSource();
    expect(src).not.toMatch(/pendingVideoGen\.target = /);
    for (const marker of [
      'handle("production:generateVideo"',
      'handle("production:generateVideoNode"',
      'handle("production:generateEditVideoNode"',
      'handle("production:generateTweenBlock"',
      'handle("production:upgradeDraftVideo"',
      'handle("production:generateSequenceVideo"',
      'handle("production:generateSequenceEditVideo"',
    ]) {
      const start = src.indexOf(marker);
      expect(start, marker).toBeGreaterThanOrEqual(0);
      const block = src.slice(start, src.indexOf('\n  handle("', start + marker.length));
      expect(block, marker).toContain("generateTaggedVideo(");
      // The sink stores the receipt with the same target (no untagged sink).
      expect(block, marker).toMatch(/pendingVideoSink\(id, [\w.]+, \w+Target\)/);
    }
  });

  it("main: a sequence job's receipt is stored on its anchor shot, and a Fetch lands the clip on the sequence node", () => {
    const src = mainSource();
    const block = (marker: string): string => {
      const start = src.indexOf(marker);
      expect(start, marker).toBeGreaterThanOrEqual(0);
      return src.slice(start, src.indexOf('\n  handle("', start + marker.length));
    };
    for (const marker of ['handle("production:generateSequenceVideo"', 'handle("production:generateSequenceEditVideo"']) {
      const code = block(marker);
      expect(code).toContain('const seqTarget: PendingVideoTarget = { kind: "sequence", sequenceId: seq.id, nodeId };');
      expect(code).toContain("pendingVideoSink(id, anchor.id, seqTarget)");
      expect(code).toMatch(/generateTaggedVideo\(anchor, seqTarget,/);
    }
    const recheck = block('handle("production:recheckVideo"');
    expect(recheck).toMatch(/target\?\.kind === "sequence" && \(p\.shotSequences \?\? \[\]\)\.some\(/);
    expect(recheck).toContain("recordSequenceVideoGen(seq, target.nodeId, relocateClipToSequence(p, seq, rel), pending.prompt, pending.model)");
  });
});
