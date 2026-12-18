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
 *    after the image already landed. Since the generation log, a shot's
 *    frames and clips are fetched by the generation service
 *    (src/main/generations.ts; its behaviour is tested in
 *    generations.test.ts): the handlers are pinned to go through it, and the
 *    service's own order (save, mark the row landed and billed, then bill) is
 *    pinned here beside the style frame's, which keeps its receipt on the
 *    style.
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

const read = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), "utf8").replace(/\r\n/g, "\n");
const mainSrc = read("../src/main/index.ts");
const serviceSrc = read("../src/main/generations.ts");
const workspaceSrc = read("../src/renderer/src/components/ProductionWorkspace.tsx");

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

/** The generation service's one fetch (`checkOnce`), up to the service object. */
function checkOnceBlock(): string {
  const start = serviceSrc.indexOf("async function checkOnce(");
  expect(start, "checkOnce").toBeGreaterThanOrEqual(0);
  const end = serviceSrc.indexOf("const service: GenerationService", start);
  expect(end, "end of checkOnce").toBeGreaterThan(start);
  return serviceSrc.slice(start, end);
}

describe("a shot's frames and clips are fetched by the generation service, nowhere else", () => {
  for (const channel of ['handle("production:recheckBoard"', 'handle("production:recheckVideo"', 'handle("production:recheckGeneration"']) {
    it(`${channel} asks the service and neither asks the provider nor bills itself`, () => {
      const block = handlerBlock(mainSrc, channel);
      expect(block).toContain("fetchGenerationRows(id, ");
      expect(block).not.toContain("recheckPendingImage(");
      expect(block).not.toContain("recheckPendingVideo(");
      expect(block).not.toContain("ledger.recordGeneration");
    });
  }

  it("fetchGenerationRows is the service's checkRows", () => {
    const block = functionBlock(mainSrc, "async function fetchGenerationRows(");
    expect(block).toContain("await generations.checkRows(id, rows)");
  });
});

describe("the service saves, marks the row landed and billed, then bills", () => {
  it("in that order, and a bill that throws cannot undo the landing", () => {
    const block = checkOnceBlock();
    const savedAt = block.indexOf("deps.saveJobResult(fresh);");
    const landedAt = block.indexOf('state: "landed", path: rel, billed: true', savedAt);
    const billAt = block.indexOf("await deps.bill(productionId, row);", landedAt);
    expect(savedAt, "saved").toBeGreaterThanOrEqual(0);
    expect(landedAt, "row marked landed and billed after the save").toBeGreaterThan(savedAt);
    expect(billAt, "billed after the row says so").toBeGreaterThan(landedAt);
    // Billing cannot throw past the landing: its try opens after the row is
    // marked and its catch closes after the call.
    const tryAt = block.lastIndexOf("try {", billAt);
    expect(tryAt, "billing try after the row is marked").toBeGreaterThan(landedAt);
    expect(block.indexOf("catch", billAt), "billing catch").toBeGreaterThan(billAt);
  });
});

describe("recheck clears pending before best-effort billing", () => {
  const cases: Array<{ channel: string; completion: string; clear: string }> = [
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
    { channel: 'handle("production:recheckStyleFrame"', recheck: "recheckPendingImage(pending)", drop: "delete style.pendingImageGen;", guarded: "if (e instanceof GenerationFailedError) delete style.pendingImageGen;" },
  ];

  it("the generation service ends a row as failed only for a dead job", () => {
    const block = checkOnceBlock();
    const recheckAt = block.indexOf("recheckPendingImage(row.receipt)");
    expect(recheckAt, "recheck call").toBeGreaterThanOrEqual(0);
    expect(block.indexOf("recheckPendingVideo(row.receipt)", recheckAt), "video recheck in the same try").toBeGreaterThan(recheckAt);
    const catchAt = block.indexOf("catch (e)", recheckAt);
    const rethrowAt = block.indexOf("throw e;", catchAt);
    expect(catchAt, "recheck catch").toBeGreaterThan(recheckAt);
    expect(rethrowAt, "rethrow").toBeGreaterThan(catchAt);
    const deadJobCatch = block.slice(catchAt, rethrowAt);
    expect(deadJobCatch).toContain('if (e instanceof GenerationFailedError) deps.log.patch(productionId, row.id, { state: "failed"');
    // No second, unconditional end of the row inside the catch.
    expect(deadJobCatch.split('state: "failed"')).toHaveLength(2);
    expect(deadJobCatch).not.toContain('state: "stopped"');
  });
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

  // Since 2026-12-17 an Image Suite picture is fetched by its own service (src/main/suite-generations.ts; its
  // behaviour is tested in suite-generations.test.ts): the handler is pinned to go through it, and the service's
  // order (any other error rethrown, then the receipt dropped) is pinned here beside the others.
  it("suite:recheckEntry goes through the suite's one fetch, which rethrows any other error before it drops the receipt", () => {
    expect(mainSrc).toContain('handle("suite:recheckEntry", (_e, id: string, entryId: string): Promise<SuiteEntry> => suiteGenerations.recheck(id, entryId));');
    const suiteSrc = read("../src/main/suite-generations.ts");
    const start = suiteSrc.indexOf("async function recheckOnce(");
    expect(start, "recheckOnce").toBeGreaterThanOrEqual(0);
    const block = suiteSrc.slice(start, suiteSrc.indexOf("const service: SuiteGenerations", start));
    const catchAt = block.indexOf("catch (e)", block.indexOf("recheckPendingImage(receipt)"));
    const keepAt = block.indexOf("if (!(e instanceof GenerationFailedError)) throw e;", catchAt);
    const dropAt = block.indexOf("const { pending: _spent, paid: _paid, ...rest } = still;", catchAt);
    expect(catchAt, "the fetch is in a try").toBeGreaterThan(0);
    expect(keepAt, "other errors rethrown first").toBeGreaterThan(catchAt);
    expect(dropAt, "receipt dropped after").toBeGreaterThan(keepAt);
  });

  it("the bulk fetch never reports a generation still tracked as a cleared failure", () => {
    const block = functionBlock(mainSrc, "async function fetchAllGenerations(");
    // Rows: the service's own tally, where "dead" is a row the provider
    // called failed and "errors" is a row kept for another fetch.
    expect(block).toContain("let dead = tallies.reduce((n, t) => n + t.dead, 0);");
    expect(block).toContain("let undownloadable = tallies.reduce((n, t) => n + t.errors, 0);");
    // Style frames: a receipt still on the style after an error was kept.
    expect(block).toContain("if (styleNow(style.id)?.pendingImageGen) undownloadable++;");
    // Both doors run the same fetch.
    expect(mainSrc).toContain('handle("production:fetchGenerations", (_e, id: string): Promise<Production> => fetchAllGenerations(id));');
    expect(mainSrc).toContain('handle("production:fetchPendingVideos", (_e, id: string): Promise<Production> => fetchAllGenerations(id));');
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
