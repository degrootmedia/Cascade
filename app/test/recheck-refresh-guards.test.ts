/**
 * Stale-state guards for the pending-generation recheck + node Refresh flows.
 *
 * The IPC handlers live inside the Electron main entry (no unit harness can
 * invoke them), so these tests pin the ordering/notification invariants the
 * fixes rely on, in the same spirit as provider-seam.test.ts:
 *
 * 1. A successful recheck downloads and records the frame, THEN clears the
 *    pending record, THEN bills — billing is best-effort (wrapped), so a
 *    ledger failure can never strand the shot's "pending/generating" tag
 *    after the image already landed.
 * 2. A manual node Refresh (production:refreshMedia) that re-encodes the
 *    JPEG notifies renderers via board:externalUpdate — the same signal the
 *    automatic external-edit sweep sends — so the storyboard busts its
 *    thumbnail immediately instead of waiting for the next focus sweep.
 * 3. The renderer's recheck/clear-pending completions apply through
 *    applySnapshot (which advances the tracked snapshot revision), so a late
 *    intermediate snapshot cannot resurrect the cleared pending record.
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const mainSrc = fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8");
const workspaceSrc = fs.readFileSync(
  path.resolve(__dirname, "../src/renderer/src/components/ProductionWorkspace.tsx"),
  "utf8",
);

/** The handler block starting at `marker`, up to the next `handle("` after it. */
function handlerBlock(src: string, marker: string): string {
  const start = src.indexOf(marker);
  expect(start, `handler marker ${marker}`).toBeGreaterThanOrEqual(0);
  const next = src.indexOf('\n  handle("', start + marker.length);
  return src.slice(start, next === -1 ? undefined : next);
}

/** The function body starting at `marker`, up to the next top-level function. */
function functionBlock(src: string, marker: string): string {
  const start = src.indexOf(marker);
  expect(start, `function marker ${marker}`).toBeGreaterThanOrEqual(0);
  const next = src.indexOf("\n  async function ", start + marker.length);
  return src.slice(start, next === -1 ? undefined : next);
}

describe("recheck clears pending before best-effort billing", () => {
  const cases: Array<{ channel: string; completion: string; clear: string }> = [
    { channel: 'handle("production:recheckBoard"', completion: "completePendingImageGeneration", clear: "delete shot.pendingImageGen;" },
    { channel: 'handle("production:recheckVideo"', completion: "completeVideoGeneration", clear: "delete shot.pendingVideoGen;" },
    { channel: 'handle("production:recheckStyleFrame"', completion: 'style.frameSource = "generated";', clear: "delete style.pendingImageGen;" },
  ];

  for (const { channel, completion, clear } of cases) {
    it(`${channel} clears the pending record after recording, before billing`, () => {
      const block = handlerBlock(mainSrc, channel);
      const ledgerAt = block.indexOf("ledger.recordGeneration");
      expect(ledgerAt, "reclaim billing call").toBeGreaterThanOrEqual(0);
      const completionAt = block.lastIndexOf(completion, ledgerAt);
      expect(completionAt, "completion before billing").toBeGreaterThanOrEqual(0);
      // The success-path clear sits between recording the result and billing
      // it (the dead-job catch also clears, but that one precedes completion).
      const clearAt = block.lastIndexOf(clear, ledgerAt);
      expect(clearAt, "pending cleared before billing").toBeGreaterThan(completionAt);
      // Billing cannot throw past the clear: a try opens before the ledger
      // call and its catch closes after it.
      expect(block.indexOf("try {", clearAt), "billing try after clear").toBeGreaterThanOrEqual(0);
      expect(block.indexOf("try {", clearAt)).toBeLessThan(ledgerAt);
      expect(block.indexOf("catch", ledgerAt), "billing catch after ledger").toBeGreaterThan(ledgerAt);
    });
  }
});

describe("a recheck drops a receipt only when the vendor says the job failed", () => {
  // A FAILED/CANCELLED job is dead (GenerationFailedError) and its receipt is
  // dropped. Any other error (a network blip, the CLI erroring, a FINISHED job
  // whose result couldn't be downloaded) leaves a reclaimable job: dropping its
  // receipt would strand a paid generation.
  const cases: Array<{ channel: string; recheck: string; drop: string; guarded: string }> = [
    { channel: 'handle("production:recheckBoard"', recheck: "recheckPendingImage(pending)", drop: "delete shot.pendingImageGen;", guarded: "if (e instanceof GenerationFailedError) delete shot.pendingImageGen;" },
    { channel: 'handle("production:recheckVideo"', recheck: "recheckPendingVideo(pending)", drop: "delete shot.pendingVideoGen;", guarded: "if (e instanceof GenerationFailedError) delete shot.pendingVideoGen;" },
    { channel: 'handle("production:recheckStyleFrame"', recheck: "recheckPendingImage(pending)", drop: "delete style.pendingImageGen;", guarded: "if (e instanceof GenerationFailedError) delete style.pendingImageGen;" },
  ];
  for (const { channel, recheck, drop, guarded } of cases) {
    it(`${channel} only drops the receipt for a dead job`, () => {
      const block = handlerBlock(mainSrc, channel);
      const recheckAt = block.indexOf(recheck);
      expect(recheckAt, "recheck call").toBeGreaterThanOrEqual(0);
      const catchAt = block.indexOf("catch (e)", recheckAt);
      const rethrowAt = block.indexOf("throw e;", catchAt);
      expect(catchAt, "recheck catch").toBeGreaterThan(recheckAt);
      expect(rethrowAt, "rethrow").toBeGreaterThan(catchAt);
      const deadJobCatch = block.slice(catchAt, rethrowAt);
      expect(deadJobCatch).toContain(guarded);
      // No second, unconditional delete inside the catch.
      expect(deadJobCatch.split(drop)).toHaveLength(2);
    });
  }

  it("suite:recheckEntry rethrows any other error before it drops the receipt", () => {
    const block = handlerBlock(mainSrc, 'handle("suite:recheckEntry"');
    const catchAt = block.indexOf("catch (e)", block.indexOf("recheckPendingImage(pending)"));
    const keepAt = block.indexOf("if (!(e instanceof GenerationFailedError)) throw e;", catchAt);
    const dropAt = block.indexOf("delete dead.pending;", catchAt);
    expect(keepAt, "other errors rethrown first").toBeGreaterThan(catchAt);
    expect(dropAt, "receipt dropped after").toBeGreaterThan(keepAt);
  });

  it("the bulk fetch never reports a still-pending shot as a cleared failure", () => {
    const block = handlerBlock(mainSrc, 'handle("production:fetchPendingVideos"');
    expect(block).toContain("if (shotNow(shot.id)?.pendingVideoGen) undownloadable++;");
  });
});

describe("node Refresh notifies the storyboard", () => {
  it("production:refreshMedia broadcasts board:externalUpdate when it re-encodes", () => {
    const block = handlerBlock(mainSrc, 'handle("production:refreshMedia"');
    expect(block).toContain("regenerateBoardJpeg");
    expect(block).toContain('"board:externalUpdate"');
  });
});

describe("renderer recheck completions go through applySnapshot", () => {
  for (const fn of ["async function recheckBoard", "async function recheckVideo", "async function clearPending"]) {
    it(`${fn} applies its snapshot with the freshness guard`, () => {
      const block = functionBlock(workspaceSrc, fn);
      expect(block).toContain("applySnapshot(next)");
      expect(block).not.toContain("setProd(next)");
    });
  }
});
