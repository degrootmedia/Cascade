/**
 * Generations that outlive their wait (`main/generations.ts`).
 *
 * Until 2026-12-10 a shot kept one receipt per media kind for a job whose wait
 * ran out, and the next job on that shot took its place: the earlier result
 * was paid for and could never be fetched. Now every job a provider accepts
 * has its own row in the generation log, and `check` lands a row's result on
 * the node that asked.
 *
 * Each test is named for one guarantee and runs the real service on a real
 * log (a temp folder) and a real production folder (files are written). The
 * provider, the ledger and the production's storage are fakes:
 * - `recheckPendingImage` / `recheckPendingVideo` answer from a script per job
 *   id: `null` (still rendering), bytes (the result), a `GenerationFailedError`
 *   (the vendor says it failed), any other error (network, download);
 * - a job is a function handed to `receipts.run`, calling `onPending` as the
 *   providers do: the receipt when the vendor accepts, `null` when the result
 *   came inside the wait, `null, { failed }` when the vendor says failed, and
 *   nothing more when the wait runs out.
 *
 * The clock is a fake `Date` (timers are real), so "sent before" and "made
 * after" are the test's own steps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  GenerationRow,
  GenerationSnapshot,
  GraphGenItem,
  JobReceipts,
  PendingImageGen,
  PendingVideoGen,
  Production,
  ProductionShot,
  ShotSequence,
} from "../src/shared/ipc.js";
import {
  arrivedRows,
  createShotSequence,
  fetchableRows,
  generationProviderName,
  generationRowForJob,
  generationRowLabel,
  generationRowNode,
} from "../src/shared/ipc.js";

// pipeline.ts imports scripting.ts; the tests never call its helpers and its
// dynamic pdf-parse import doesn't resolve under Vitest — mock it away.
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { GenerationLogUnreadableError, createGenerationLog, type GenerationLog } from "../src/main/generation-log.js";
import {
  COLLECT_FOR_MS,
  collectDue,
  collectEveryMs,
  createGenerationService,
  nothingNewerAsked,
  rowNodeTakes,
  type GenerationService,
} from "../src/main/generations.js";
import { GenerationFailedError } from "../src/main/providers/job-outcome.js";
import {
  completeImageGeneration,
  completePendingImageGeneration,
  completeVideoGeneration,
  generateBoards,
  setTakeJob,
  writeBoardFrame,
  writeShotVideo,
  type PendingImageTag,
} from "../src/main/pipeline.js";

// ---- fixtures ---------------------------------------------------------------

const P = "prod-1";
const T0 = Date.parse("2026-12-10T09:00:00.000Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OLD = "2026-12-01T00:00:00.000Z";

/** A real 1x1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const clip = (label: string): { buf: Buffer; ext: string } => ({ buf: Buffer.from(`clip bytes of ${label}`), ext: "mp4" });

const NODE_IMAGE: PendingImageTag = { surface: "node", target: { kind: "imagegen" } };

function makeShot(id: string, number: string, over: Partial<ProductionShot> = {}): ProductionShot {
  return { id, number, audio: "", visual: `Visual ${number}`, ...over };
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

const shotOf = (p: Production, id: string): ProductionShot => {
  const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === id);
  if (!shot) throw new Error(`no shot ${id}`);
  return shot;
};
const oldTake = (rel: string, at = OLD): GraphGenItem => ({ path: rel, prompt: "p", model: "m", at });
const selected = (node: { gens?: GraphGenItem[]; genIndex?: number } | undefined): GraphGenItem | undefined => node?.gens?.[node.genIndex ?? 0];
const selectedImage = (shot: ProductionShot): GraphGenItem | undefined => shot.graphImageGens?.[shot.graphImageGenIndex ?? 0];

function imageRec(historyId: string, over: Partial<PendingImageGen> = {}): PendingImageGen {
  return { historyId, prompt: `the prompt of ${historyId}`, model: "higgsfield-cli:nano_banana", resolution: "2k", at: new Date().toISOString(), ...over };
}
function videoRec(historyId: string, over: Partial<PendingVideoGen> = {}): PendingVideoGen {
  return { historyId, prompt: `the motion of ${historyId}`, model: "higgsfield-cli:seedance", resolution: "1080p", durationSec: 5, at: new Date().toISOString(), ...over };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
/** Let every queued promise step run (timers are real). */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** Move the clock (the fake `Date`) on. */
const tick = (ms = MINUTE): void => {
  vi.setSystemTime(Date.now() + ms);
};

// ---- a provider's answers, scripted per job id --------------------------------

type Scripted<T> = T | null | Error | (() => T | null | Promise<T | null>);

function nextAnswer<T>(script: Map<string, Scripted<T>[]>, jobId: string | undefined): T | null | Promise<T | null> {
  const list = script.get(jobId ?? "");
  if (!list?.length) return null; // nothing scripted: still rendering
  const next = list.length > 1 ? list.shift()! : list[0];
  if (next instanceof Error) throw next;
  return typeof next === "function" ? (next as () => T | null | Promise<T | null>)() : next;
}

// ---- the harness ----------------------------------------------------------------

interface HarnessOptions {
  shots?: ProductionShot[];
  sequences?: ShotSequence[];
  /** The service's own clock (the collector's pacing). Default: `Date.now`. */
  now?: () => number;
  imageRefHashes?: (p: Production, shot: ProductionShot) => string[];
}

const roots: string[] = [];

class Harness {
  readonly root: string;
  readonly logDir: string;
  readonly folder: string;
  log!: GenerationLog;
  service!: GenerationService;
  /** How many times the production was saved. */
  saves = 0;
  private saved: Production | null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly images = new Map<string, Scripted<Buffer>[]>();
  private readonly videos = new Map<string, Scripted<{ buf: Buffer; ext: string }>[]>();

  readonly provider = {
    recheckPendingImage: vi.fn(async (rec: PendingImageGen): Promise<Buffer | null> => nextAnswer(this.images, rec.historyId)),
    recheckPendingVideo: vi.fn(async (rec: PendingVideoGen): Promise<{ buf: Buffer; ext: string } | null> => nextAnswer(this.videos, rec.historyId)),
  };
  /** `deps.provider`: asked with the row's model id. */
  readonly providerFor = vi.fn((_model: string) => this.provider);
  readonly bill = vi.fn(async (_productionId: string, _row: GenerationRow): Promise<void> => {});
  readonly emit = vi.fn((_productionId: string, _text: string, _level?: "info" | "error" | "done") => {});
  readonly accepted = vi.fn((_jobId: string, _model: string) => {});
  readonly landed = vi.fn((_productionId: string, _row: GenerationRow) => {});

  constructor(private readonly opts: HarnessOptions = {}) {
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-generations-"));
    roots.push(this.root);
    this.logDir = path.join(this.root, "app-data", "generations");
    this.folder = path.join(this.root, "production");
    fs.mkdirSync(this.folder, { recursive: true });
    this.saved = makeProduction(this.folder, opts.shots ?? [makeShot("s1", "0100"), makeShot("s2", "0200")], opts.sequences);
    this.start();
  }

  /** Make the log and the service (again: a restart keeps only the files). */
  start(): void {
    this.log = createGenerationLog({ dir: this.logDir });
    this.service = createGenerationService({
      log: this.log,
      loadProduction: (id) => (id === P && this.saved ? structuredClone(this.saved) : null),
      enqueueProduction: <T>(_id: string, fn: () => Promise<T>): Promise<T> => {
        const run = this.queue.then(fn);
        this.queue = run.catch(() => undefined);
        return run;
      },
      saveJobResult: (p) => {
        this.saved = structuredClone(p);
        this.saves++;
      },
      provider: this.providerFor,
      onAccepted: this.accepted,
      bill: this.bill,
      ...(this.opts.imageRefHashes ? { imageRefHashes: this.opts.imageRefHashes } : {}),
      onLanded: this.landed,
      emit: this.emit,
      ...(this.opts.now ? { now: this.opts.now } : {}),
    });
  }
  restart(): void {
    this.start();
  }

  /** The production as it is saved (a copy). */
  production(): Production {
    if (!this.saved) throw new Error("the production is gone");
    return structuredClone(this.saved);
  }
  shot(id = "s1"): ProductionShot {
    return shotOf(this.production(), id);
  }
  /** Change what is saved, as the user's own save or another job's commit does. */
  change(fn: (p: Production) => void): void {
    if (!this.saved) throw new Error("the production is gone");
    fn(this.saved);
  }
  removeProduction(): void {
    this.saved = null;
  }
  abs(rel: string): string {
    return path.join(this.folder, ...rel.split("/"));
  }
  put(rel: string, bytes: string): string {
    fs.mkdirSync(path.dirname(this.abs(rel)), { recursive: true });
    fs.writeFileSync(this.abs(rel), bytes);
    return rel;
  }
  row(jobId: string): GenerationRow {
    const row = this.log.byJobId(P, jobId);
    if (!row) throw new Error(`no row for ${jobId}`);
    return row;
  }
  /** What the provider answers when asked about `jobId`, one answer per
   *  check; the last one repeats. */
  imageReady(jobId: string, ...answers: Scripted<Buffer>[]): void {
    this.images.set(jobId, answers);
  }
  videoReady(jobId: string, ...answers: Scripted<{ buf: Buffer; ext: string }>[]): void {
    this.videos.set(jobId, answers);
  }
  /** The job ids the provider was asked about, in order. */
  asked(): Array<string | undefined> {
    const calls = [
      ...this.provider.recheckPendingImage.mock.invocationCallOrder.map((order, i) => ({ order, id: this.provider.recheckPendingImage.mock.calls[i][0].historyId })),
      ...this.provider.recheckPendingVideo.mock.invocationCallOrder.map((order, i) => ({ order, id: this.provider.recheckPendingVideo.mock.calls[i][0].historyId })),
    ];
    return calls.sort((a, b) => a.order - b.order).map((c) => c.id);
  }
}

const harness = (opts?: HarnessOptions): Harness => new Harness(opts);

// ---- jobs, to the providers' receipt protocol -----------------------------------

class WaitRanOut extends Error {
  constructor() {
    super("The wait ran out; the job is still rendering at the provider.");
  }
}

/** Accepted, and the wait runs out: the call throws and never withdraws. */
async function waitRunsOut<R>(receipts: JobReceipts<R>, rec: R): Promise<void> {
  await expect(
    receipts.run(async (onPending) => {
      onPending(rec);
      throw new WaitRanOut();
    })
  ).rejects.toBeInstanceOf(WaitRanOut);
}

/** Accepted, and the result comes back inside the wait. */
function finishesInsideItsWait<R, T>(receipts: JobReceipts<R>, rec: R, result: T): Promise<T> {
  return receipts.run(async (onPending) => {
    onPending(rec);
    onPending(null);
    return result;
  });
}

/** What a handler does with a picture that came back inside the wait: write
 *  it, record it on the node, write the job's id on the take, save. */
function commitImage(h: Harness, shotId: string, receipts: JobReceipts<PendingImageGen>, surface: "node" | "classic" = "node"): string {
  let rel = "";
  h.change((p) => {
    const shot = shotOf(p, shotId);
    rel = writeBoardFrame(p, shot, PNG, "png").jpegRel;
    completeImageGeneration(shot, rel, "a direct result", "higgsfield-cli:nano_banana", surface);
    setTakeJob(shot, rel, receipts.jobId());
  });
  return rel;
}

/** The same for a clip (the provider writes the file itself). */
function commitVideo(h: Harness, shotId: string, receipts: JobReceipts<PendingVideoGen>, nodeId = "vid0", surface: "node" | "classic" = "node"): string {
  let rel = "";
  h.change((p) => {
    const shot = shotOf(p, shotId);
    rel = writeShotVideo(p, shot, Buffer.from("a direct clip"), "mp4");
    completeVideoGeneration(shot, nodeId, rel, "a direct result", "higgsfield-cli:seedance", surface);
    setTakeJob(shot, rel, receipts.jobId());
  });
  return rel;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});

afterEach(async () => {
  vi.useRealTimers();
  // Background thumbnail work may still hold a file for a moment.
  await flush();
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch { /* still held; the OS temp folder is cleaned elsewhere */ }
  }
});

// ---- 1. the bug -------------------------------------------------------------------

describe("every accepted job keeps its own row", () => {
  it("the user's bug: a second job on the image node does not cost the first one its result", async () => {
    const h = harness();
    // Job A is accepted; its wait runs out.
    const a = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await waitRunsOut(a, imageRec("job-A"));
    expect(a.submitted()).toBe(true);
    expect(a.jobId()).toBe("job-A");
    expect(a.rendering()).toBe(true);
    tick();

    // Job B on the same node is accepted and finishes inside its wait.
    const b = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await expect(finishesInsideItsWait(b, imageRec("job-B"), PNG)).resolves.toBe(PNG);
    const takeB = commitImage(h, "s1", b);
    expect(b.rendering()).toBe(false);

    // Two rows. A's is still rendering: B did not take its place.
    const rowA = h.row("job-A");
    const rowB = h.row("job-B");
    expect(h.log.rows(P)).toHaveLength(2);
    expect(rowA).toMatchObject({ state: "rendering", shotId: "s1", media: "image", receipt: { historyId: "job-A", surface: "node", target: { kind: "imagegen" } } });
    expect(rowB).toMatchObject({ state: "landed", shotId: "s1", media: "image", receipt: { historyId: "job-B" } });
    expect(h.service.rendering(P, "s1", "image").map((r) => r.id)).toEqual([rowA.id]);

    // Later the provider has A's picture.
    tick();
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, rowA.id)).resolves.toBe("landed");

    // It was asked for by A's own id, at the provider that made it.
    expect(h.asked()).toEqual(["job-A"]);
    expect(h.providerFor).toHaveBeenCalledWith("higgsfield-cli:nano_banana");
    // It is on the SAME node, as a take that says which job made it.
    const shot = h.shot("s1");
    expect(shot.graphImageGens?.map((g) => g.jobId)).toEqual(["job-A", "job-B"]);
    const takeA = shot.graphImageGens![0];
    expect(takeA.path).toMatch(/^boards\/0100\/shot-0100-[a-z0-9]+\.jpg$/);
    expect(takeA.prompt).toBe("the prompt of job-A");
    expect(fs.existsSync(h.abs(takeA.path))).toBe(true);
    expect(shot.graphEditNodes ?? []).toHaveLength(0);
    // B was asked after A: B stays the selected take, and A's row says a take arrived.
    expect(selectedImage(shot)?.path).toBe(takeB);
    expect(h.row("job-A")).toMatchObject({ state: "landed", path: takeA.path, arrived: true, billed: true });
    expect(h.row("job-B")).toEqual(rowB);
    expect(h.service.rendering(P)).toEqual([]);
    expect(arrivedRows(h.service.snapshot(P), "s1").map((r) => r.id)).toEqual([rowA.id]);
  });

  it("three jobs on one node, none finished: three rows, each fetched by its own id", async () => {
    const h = harness();
    for (const id of ["job-1", "job-2", "job-3"]) {
      await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec(id));
      tick();
    }
    expect(h.service.rendering(P, "s1").map((r) => r.receipt.historyId)).toEqual(["job-1", "job-2", "job-3"]);

    // The middle one is ready first.
    h.imageReady("job-2", PNG);
    await expect(h.service.check(P, h.row("job-2").id)).resolves.toBe("landed");
    expect(h.shot().graphImageGens?.map((g) => g.jobId)).toEqual(["job-2"]);
    expect(h.service.rendering(P, "s1").map((r) => r.receipt.historyId)).toEqual(["job-1", "job-3"]);
  });

  it("the provider's job id reaches the queue job the moment the job is accepted", async () => {
    const h = harness();
    const receipts = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    let seenInsideTheCall = 0;
    await receipts.run(async (onPending) => {
      onPending(imageRec("job-A"));
      seenInsideTheCall = h.accepted.mock.calls.length;
      onPending(null);
      return PNG;
    });
    expect(seenInsideTheCall).toBe(1);
    expect(h.accepted).toHaveBeenCalledTimes(1);
    expect(h.accepted).toHaveBeenCalledWith("job-A", "higgsfield-cli:nano_banana");
  });

  it("a receipt repeated for the same job (the provider reports again) is still one row", async () => {
    const h = harness();
    const receipts = h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" });
    await expect(
      receipts.run(async (onPending) => {
        onPending(videoRec("job-V"));
        onPending(videoRec("job-V", { url: "https://vendor.example/v.mp4" }));
        throw new WaitRanOut();
      })
    ).rejects.toBeInstanceOf(WaitRanOut);
    expect(h.log.rows(P)).toHaveLength(1);
    expect(h.row("job-V").state).toBe("rendering");
  });
});

// ---- 2. a late result nothing newer followed -----------------------------------

describe("a late result that nothing newer followed lands as a direct completion would", () => {
  const withOldTake = (): ProductionShot[] => [
    makeShot("s1", "0100", { graphImageGens: [oldTake("boards/0100/shot-0100-old.jpg")], graphImageGenIndex: 0 }),
  ];

  it("node surface: it becomes the selected take of its node and the output is left alone", async () => {
    const h = harness({ shots: withOldTake() });
    const before = h.shot();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, h.row("job-A").id)).resolves.toBe("landed");

    const shot = h.shot();
    expect(shot.graphImageGens?.map((g) => g.jobId)).toEqual(["job-A", undefined]);
    expect(selectedImage(shot)?.jobId).toBe("job-A");
    // The output wire and the frame are not touched from the node view.
    expect(shot.graphOutputSource).toBeUndefined();
    expect(shot.artwork).toBeUndefined();
    // The row: landed, with the file, and no "a take arrived" mark.
    const row = h.row("job-A");
    expect(row).toMatchObject({ state: "landed", path: shot.graphImageGens![0].path, billed: true });
    expect(row.arrived).toBeUndefined();
    // Exactly what a direct completion of that receipt writes on the shot.
    const expected = structuredClone(before);
    completePendingImageGeneration(expected, row.path!, row.receipt as PendingImageGen);
    setTakeJob(expected, row.path!, "job-A");
    expect(shot).toEqual(expected);
  });

  it("classic surface (no target): it also becomes the frame's output", async () => {
    const h = harness({ shots: withOldTake() });
    // The storyboard's own generation: no tag on the receipts.
    await waitRunsOut(h.service.imageReceipts(P, "s1"), imageRec("job-A"));
    expect(h.row("job-A").receipt).not.toHaveProperty("target");
    tick();
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, h.row("job-A").id)).resolves.toBe("landed");

    const shot = h.shot();
    expect(selectedImage(shot)?.jobId).toBe("job-A");
    expect(shot.graphOutputSource).toBe("imagegen");
    expect(h.row("job-A").arrived).toBeUndefined();
  });

  it("classic surface named on the receipt: the same", async () => {
    const h = harness({ shots: withOldTake() });
    await waitRunsOut(h.service.imageReceipts(P, "s1"), imageRec("job-A", { surface: "classic" }));
    tick();
    h.imageReady("job-A", PNG);
    await h.service.check(P, h.row("job-A").id);
    expect(h.shot().graphOutputSource).toBe("imagegen");
    expect(selectedImage(h.shot())?.jobId).toBe("job-A");
  });

  it("a classic result does not take over an output wired to something else, and is still selected on its node", async () => {
    const h = harness({
      shots: [makeShot("s1", "0100", {
        graphImageGens: [oldTake("boards/0100/shot-0100-old.jpg")], graphImageGenIndex: 0,
        graphVideoNodes: [{ id: "vid0", prompt: "", gens: [oldTake("boards/0100/video/shot-0100-clip.mp4")], genIndex: 0 }],
        graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
      })],
    });
    await waitRunsOut(h.service.imageReceipts(P, "s1"), imageRec("job-A"));
    tick();
    h.imageReady("job-A", PNG);
    await h.service.check(P, h.row("job-A").id);
    const shot = h.shot();
    expect(shot.graphOutputSource).toBe("videogen");
    expect(selectedImage(shot)?.jobId).toBe("job-A");
  });
});

// ---- 3. a restart ---------------------------------------------------------------------

describe("a restart keeps the rows", () => {
  it("after a wait ran out, new log and service objects on the same folder fetch the result", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "editgen", nodeId: "edit0" } }), imageRec("job-A"));
    const before = h.row("job-A");
    h.change((p) => {
      shotOf(p, "s1").graphEditNodes = [{ id: "edit0", prompt: "make it night" }];
    });

    h.restart();
    tick(3 * HOUR);

    const rows = h.service.rendering(P);
    expect(rows).toEqual([before]);
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, rows[0].id)).resolves.toBe("landed");
    // The node that asked was read back from the file.
    expect(h.shot().graphEditNodes?.[0].gens?.map((g) => g.jobId)).toEqual(["job-A"]);
    expect(h.shot().graphImageGens ?? []).toHaveLength(0);
    expect(h.bill).toHaveBeenCalledTimes(1);
  });

  it("a job that was still waiting when Cascade quit is fetchable after the restart", async () => {
    const h = harness();
    const never = deferred<Buffer>();
    const running = h.service.imageReceipts(P, "s1", NODE_IMAGE).run(async (onPending) => {
      onPending(imageRec("job-A"));
      return never.promise;
    });
    running.catch(() => undefined);
    await flush();
    expect(h.service.rendering(P)).toEqual([]); // its own job waits for it

    h.restart(); // the wait died with the process

    expect(h.service.rendering(P).map((r) => r.receipt.historyId)).toEqual(["job-A"]);
    expect(h.service.snapshot(P).waiting).toEqual([]);
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, h.row("job-A").id)).resolves.toBe("landed");
    expect(h.shot().graphImageGens?.[0].jobId).toBe("job-A");
    never.reject(new WaitRanOut());
  });

  it("a landed row is still landed after a restart: it is not fetched or billed again", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    h.imageReady("job-A", PNG);
    await h.service.check(P, h.row("job-A").id);
    h.restart();
    expect(h.service.rendering(P)).toEqual([]);
    await expect(h.service.check(P, h.row("job-A").id)).resolves.toBe("landed");
    await h.service.collect();
    expect(h.asked()).toEqual(["job-A"]);
    expect(h.bill).toHaveBeenCalledTimes(1);
    expect(h.shot().graphImageGens).toHaveLength(1);
  });
});

// ---- 4. two nodes of one shot ---------------------------------------------------------

describe("two nodes of one shot each get their own result", () => {
  const withEditNode = (): ProductionShot[] => [makeShot("s1", "0100", { graphEditNodes: [{ id: "edit0", prompt: "make it night" }] })];

  it("an edit-node job and an image-node job, both rendering: each lands on its own node", async () => {
    const h = harness({ shots: withEditNode() });
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "editgen", nodeId: "edit0" } }), imageRec("job-edit"));
    tick();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-image"));
    expect(h.service.rendering(P, "s1").map((r) => [r.receipt.historyId, generationRowNode(r, h.shot())])).toEqual([
      ["job-edit", "editgen:edit0"],
      ["job-image", "imagegen"],
    ]);

    tick();
    h.imageReady("job-edit", PNG);
    h.imageReady("job-image", PNG);
    const tally = await h.service.checkRows(P, h.service.rendering(P));
    expect(tally).toEqual({ recovered: 2, rendering: 0, dead: 0, errors: 0 });

    const shot = h.shot();
    expect(shot.graphEditNodes?.[0].gens?.map((g) => g.jobId)).toEqual(["job-edit"]);
    expect(shot.graphImageGens?.map((g) => g.jobId)).toEqual(["job-image"]);
    // Neither is "newer" than the other: they are different nodes.
    expect(selected(shot.graphEditNodes?.[0])?.jobId).toBe("job-edit");
    expect(selectedImage(shot)?.jobId).toBe("job-image");
    expect(h.row("job-edit").arrived).toBeUndefined();
    expect(h.row("job-image").arrived).toBeUndefined();
  });

  it("an edit job whose node was deleted lands on the image node", async () => {
    const h = harness({ shots: withEditNode() });
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "editgen", nodeId: "edit0" } }), imageRec("job-edit"));
    h.change((p) => {
      shotOf(p, "s1").graphEditNodes = [];
    });
    expect(generationRowNode(h.row("job-edit"), h.shot())).toBe("imagegen");
    tick();
    h.imageReady("job-edit", PNG);
    await expect(h.service.check(P, h.row("job-edit").id)).resolves.toBe("landed");

    const shot = h.shot();
    expect(shot.graphImageGens?.map((g) => g.jobId)).toEqual(["job-edit"]);
    expect(shot.graphEditNodes).toEqual([]); // the node is not made again
    expect(shot.graphOutputSource).toBeUndefined();
  });

  it("an upscale job lands on the upscale node", async () => {
    const h = harness({ shots: [makeShot("s1", "0100", { graphImageGens: [oldTake("boards/0100/shot-0100-old.jpg")], graphImageGenIndex: 0, graphUpscale: {} })] });
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "upscale" } }), imageRec("job-up"));
    tick();
    h.imageReady("job-up", PNG);
    await h.service.check(P, h.row("job-up").id);
    const shot = h.shot();
    expect(shot.graphUpscale?.gens?.map((g) => g.jobId)).toEqual(["job-up"]);
    expect(shot.graphImageGens).toHaveLength(1);
  });

  it("a camera-grid job writes its sheet into the grids folder and onto the node, and adds no take", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "cameragrid" } }), imageRec("job-grid", { prompt: "a 4x4 sheet" }));
    tick();
    h.imageReady("job-grid", PNG);
    await expect(h.service.check(P, h.row("job-grid").id)).resolves.toBe("landed");

    const shot = h.shot();
    const sheet = shot.graphCameraGrid?.sheetPath;
    expect(sheet).toMatch(/^references\/grids\/camera-grid-s1-[a-z0-9]+\.png$/);
    expect(fs.readFileSync(h.abs(sheet!)).equals(PNG)).toBe(true);
    expect(shot.graphCameraGrid).toMatchObject({ cols: 4, rows: 4, sheetAt: new Date().toISOString(), generation: { model: "higgsfield-cli:nano_banana", prompt: "a 4x4 sheet" } });
    expect(shot.graphImageGens ?? []).toHaveLength(0);
    expect(h.row("job-grid")).toMatchObject({ state: "landed", path: sheet });
    expect(h.production().media?.some((m) => m.path === sheet)).toBe(true);
  });

  it("a camera-grid sheet older than the one the node shows is kept as a file; the node keeps its sheet", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "cameragrid" } }), imageRec("job-grid"));
    tick();
    // The user made (or imported) another sheet since.
    h.change((p) => {
      shotOf(p, "s1").graphCameraGrid = { cols: 3, rows: 3, sheetPath: "references/grids/newer.png", sheetAt: new Date().toISOString() };
    });
    tick();
    h.imageReady("job-grid", PNG);
    await h.service.check(P, h.row("job-grid").id);

    expect(h.shot().graphCameraGrid).toMatchObject({ cols: 3, rows: 3, sheetPath: "references/grids/newer.png" });
    const row = h.row("job-grid");
    expect(row).toMatchObject({ state: "landed", arrived: true });
    expect(row.path).toMatch(/^references\/grids\/camera-grid-s1-/);
    expect(fs.existsSync(h.abs(row.path!))).toBe(true);
  });
});

// ---- 5. a job that fails before it is sent --------------------------------------------

describe("a job that fails before it is sent leaves no row", () => {
  it("image: no row, the shot's other rows as they were, and submitted() is false", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", { surface: "node", target: { kind: "editgen", nodeId: "edit0" } }), imageRec("job-other-node"));
    const finished = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await finishesInsideItsWait(finished, imageRec("job-finished"), PNG);
    const before = h.log.rows(P);
    const fileBefore = fs.readFileSync(path.join(h.logDir, `${P}.json`), "utf8");
    const told = vi.fn();
    h.service.subscribe(told);

    const failing = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await expect(
      failing.run(async () => {
        throw new Error("No source image");
      })
    ).rejects.toThrow("No source image");

    expect(failing.submitted()).toBe(false);
    expect(failing.rendering()).toBe(false);
    expect(failing.jobId()).toBeUndefined();
    expect(h.log.rows(P)).toEqual(before);
    expect(fs.readFileSync(path.join(h.logDir, `${P}.json`), "utf8")).toBe(fileBefore);
    expect(h.service.snapshot(P).waiting).toEqual([]);
    expect(told).not.toHaveBeenCalled();
    expect(h.accepted).toHaveBeenCalledTimes(2);
    expect(h.saves).toBe(0);
  });

  it("video: the same", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-node"));
    const before = h.log.rows(P);

    const failing = h.service.videoReceipts(P, "s1", { kind: "tween", blockId: "tw0" });
    await expect(
      failing.run(async () => {
        throw new Error("upload failed");
      })
    ).rejects.toThrow("upload failed");

    expect(failing.submitted()).toBe(false);
    expect(failing.rendering()).toBe(false);
    expect(h.log.rows(P)).toEqual(before);
    expect(h.row("job-node").receipt).toMatchObject({ target: { kind: "videoNode", nodeId: "vid0" } });
  });

  it("making receipts sends nothing and writes nothing by itself", () => {
    const h = harness();
    const receipts = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    expect(receipts.submitted()).toBe(false);
    expect(receipts.rendering()).toBe(false);
    expect(h.log.rows(P)).toEqual([]);
    expect(fs.existsSync(h.logDir)).toBe(false);
  });
});

// ---- 6. the provider says failed ------------------------------------------------------

describe("only the provider's own word ends a job as failed", () => {
  it("failed during the wait: that row is failed with the provider's words; other rows are untouched", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const rowA = h.row("job-A");
    tick();

    const b = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await expect(
      b.run(async (onPending) => {
        onPending(imageRec("job-B"));
        onPending(null, { failed: "The prompt was refused (NSFW)." });
        throw new GenerationFailedError("Higgsfield: the job failed: The prompt was refused (NSFW).");
      })
    ).rejects.toBeInstanceOf(GenerationFailedError);

    const rowB = h.row("job-B");
    expect(rowB).toMatchObject({ state: "failed", note: "The prompt was refused (NSFW)." });
    expect(rowB.endedAt).toBe(new Date().toISOString());
    expect(rowB.billed).toBeUndefined();
    expect(b.submitted()).toBe(true);
    expect(b.rendering()).toBe(false);
    expect(h.row("job-A")).toEqual(rowA);
    // Nothing to fetch for B: it is not offered, and a check does not ask.
    expect(h.service.rendering(P).map((r) => r.id)).toEqual([rowA.id]);
    await expect(h.service.check(P, rowB.id)).resolves.toBe("failed");
    expect(h.asked()).toEqual([]);
    expect(h.bill).not.toHaveBeenCalled();
  });

  it("failed at a later check: the row becomes failed, check rejects, nothing is written and nothing is billed", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    const rowV = h.row("job-V");
    const productionBefore = h.production();
    tick();
    const dead = new GenerationFailedError("The job was cancelled at the provider.");
    h.imageReady("job-A", dead);

    await expect(h.service.check(P, h.row("job-A").id)).rejects.toBe(dead);

    const row = h.row("job-A");
    expect(row).toMatchObject({ state: "failed", note: "The job was cancelled at the provider.", checks: 1, checkedAt: new Date().toISOString(), endedAt: new Date().toISOString() });
    expect(row.path).toBeUndefined();
    expect(row.billed).toBeUndefined();
    expect(h.saves).toBe(0);
    expect(h.production()).toEqual(productionBefore);
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.landed).not.toHaveBeenCalled();
    expect(h.row("job-V")).toEqual(rowV);
    // It is over: no later check asks the provider again.
    await expect(h.service.check(P, row.id)).resolves.toBe("failed");
    expect(h.asked()).toEqual(["job-A"]);
  });

  it("a video the provider says failed: the same", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoPath" }), videoRec("job-V"));
    h.videoReady("job-V", new GenerationFailedError("FAILED: content policy"));
    await expect(h.service.check(P, h.row("job-V").id)).rejects.toBeInstanceOf(GenerationFailedError);
    expect(h.row("job-V")).toMatchObject({ state: "failed", note: "FAILED: content policy" });
    expect(h.saves).toBe(0);
    expect(h.bill).not.toHaveBeenCalled();
  });
});

// ---- 7. a check that goes wrong otherwise --------------------------------------------

describe("a check that goes wrong for any other reason keeps the row", () => {
  it("the row stays rendering with what went wrong; a later good check lands it and clears the note", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    const broken = new Error("ECONNRESET: the download was cut off");
    h.imageReady("job-A", broken, PNG);

    await expect(h.service.check(P, h.row("job-A").id)).rejects.toBe(broken);

    let row = h.row("job-A");
    expect(row).toMatchObject({ state: "rendering", note: "ECONNRESET: the download was cut off", checks: 1, checkedAt: new Date().toISOString() });
    expect(row.endedAt).toBeUndefined();
    expect(h.service.rendering(P).map((r) => r.id)).toEqual([row.id]);
    expect(h.saves).toBe(0);
    expect(h.bill).not.toHaveBeenCalled();

    tick();
    await expect(h.service.check(P, row.id)).resolves.toBe("landed");
    row = h.row("job-A");
    expect(row).toMatchObject({ state: "landed", checks: 2, checkedAt: new Date().toISOString(), billed: true });
    expect(row.note).toBeUndefined();
    expect(h.shot().graphImageGens?.[0].jobId).toBe("job-A");
    expect(h.bill).toHaveBeenCalledTimes(1);
  });

  it("an error that only reads like a failure ('... failed: ...') is not the provider's word", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    h.videoReady("job-V", new Error("higgsfield generate get failed: exit code 1"));
    await expect(h.service.check(P, h.row("job-V").id)).rejects.toThrow("exit code 1");
    expect(h.row("job-V")).toMatchObject({ state: "rendering", note: "higgsfield generate get failed: exit code 1" });
  });

  it("the production cannot be loaded: check rejects and the row stays", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const row = h.row("job-A");
    h.removeProduction();
    await expect(h.service.check(P, row.id)).rejects.toThrow("Production not found.");
    expect(h.row("job-A")).toEqual(row);
    expect(h.asked()).toEqual([]);
  });

  it("a row id that is not in the log: check rejects", async () => {
    const h = harness();
    await expect(h.service.check(P, "no-such-row")).rejects.toThrow("That generation is no longer in the list.");
  });
});

// ---- 8. still rendering ---------------------------------------------------------------

describe("still rendering", () => {
  it("the row stays, `checks` counts up, and nothing is saved", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const sent = h.row("job-A");
    tick();
    h.imageReady("job-A", null);

    await expect(h.service.check(P, sent.id)).resolves.toBe("rendering");
    const first = h.row("job-A");
    expect(first).toMatchObject({ state: "rendering", checks: 1, checkedAt: new Date().toISOString() });
    tick();
    await expect(h.service.check(P, sent.id)).resolves.toBe("rendering");
    const second = h.row("job-A");
    expect(second).toMatchObject({ state: "rendering", checks: 2, checkedAt: new Date().toISOString() });
    expect(second.checkedAt! > first.checkedAt!).toBe(true);
    expect(second.endedAt).toBeUndefined();

    expect(h.saves).toBe(0);
    expect(h.shot().graphImageGens).toBeUndefined();
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.landed).not.toHaveBeenCalled();
    expect(h.service.rendering(P).map((r) => r.id)).toEqual([sent.id]);
    // Said in the log, by the frame's number and the provider's name.
    expect(h.emit).toHaveBeenCalledWith(P, expect.stringContaining("Shot 0100: checking the frame still rendering at Higgsfield"), "info");
    expect(h.emit).toHaveBeenCalledWith(P, expect.stringContaining("still rendering. Check again"), "info");
  });

  it("an answer of 'still rendering' takes an older note off the row", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    h.videoReady("job-V", new Error("network down"), null);
    await expect(h.service.check(P, h.row("job-V").id)).rejects.toThrow("network down");
    expect(h.row("job-V").note).toBe("network down");
    await expect(h.service.check(P, h.row("job-V").id)).resolves.toBe("rendering");
    expect(h.row("job-V").note).toBeUndefined();
    expect(h.row("job-V")).toMatchObject({ state: "rendering", checks: 2 });
  });
});

// ---- 9. an unreadable log -------------------------------------------------------------

describe("nothing is sent while the log cannot be read", () => {
  const corrupt = (h: Harness): string => {
    const file = path.join(h.logDir, `${P}.json`);
    fs.mkdirSync(h.logDir, { recursive: true });
    fs.writeFileSync(file, '{"version":1,"rows":[{"id":"cut off', "utf8");
    return file;
  };

  it("imageReceipts throws before the provider call is made", async () => {
    const h = harness();
    const file = corrupt(h);
    const before = fs.readFileSync(file, "utf8");
    const providerCall = vi.fn(async () => PNG);
    // As every handler sends a job: make the receipts, then run the call.
    const send = async (): Promise<Buffer> => {
      const receipts = h.service.imageReceipts(P, "s1", NODE_IMAGE);
      return receipts.run(() => providerCall());
    };

    await expect(send()).rejects.toBeInstanceOf(GenerationLogUnreadableError);
    expect(() => h.service.imageReceipts(P, "s1")).toThrow(/Nothing was sent, so nothing was charged/);
    expect(providerCall).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

  it("videoReceipts throws before the provider call is made", async () => {
    const h = harness();
    corrupt(h);
    const providerCall = vi.fn(async () => ({ rel: "boards/0100/video/x.mp4" }));
    const send = async (): Promise<{ rel: string }> => {
      const receipts = h.service.videoReceipts(P, "s1", { kind: "videoPath" });
      return receipts.run(() => providerCall());
    };
    await expect(send()).rejects.toBeInstanceOf(GenerationLogUnreadableError);
    expect(providerCall).not.toHaveBeenCalled();
  });

  it("another production with a readable log is not held up", async () => {
    const h = harness();
    corrupt(h);
    // `prod-2` has no file: it has no rows, and a job for it may be sent.
    const receipts = h.service.imageReceipts("prod-2", "s1", NODE_IMAGE);
    await waitRunsOut(receipts, imageRec("job-other-production"));
    expect(h.log.rows("prod-2")).toHaveLength(1);
  });
});

// ---- 10. while the job's own call is waiting -----------------------------------------

describe("a row whose own job is still waiting for it is not fetched by anyone else", () => {
  it("check answers rendering without asking, rendering() and the collector leave it out, the snapshot lists it as waiting; once the wait runs out it is fetchable", async () => {
    const h = harness();
    const told: GenerationSnapshot[] = [];
    h.service.subscribe((snapshot) => told.push(snapshot));
    const gate = deferred<Buffer>();
    const receipts = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    const running = receipts.run(async (onPending) => {
      onPending(imageRec("job-A"));
      return gate.promise; // the provider's own wait
    });
    running.catch(() => undefined);
    await flush();

    const row = h.row("job-A");
    expect(row.state).toBe("rendering");
    // The provider would hand the picture over, if anyone asked.
    h.imageReady("job-A", PNG);

    await expect(h.service.check(P, row.id)).resolves.toBe("rendering");
    expect(h.service.rendering(P)).toEqual([]);
    expect(h.service.rendering(P, "s1", "image")).toEqual([]);
    const snapshot = h.service.snapshot(P);
    expect(snapshot.rows.map((r) => r.id)).toEqual([row.id]);
    expect(snapshot.waiting).toEqual([row.id]);
    expect(fetchableRows(snapshot)).toEqual([]);
    await h.service.collect();
    await expect(h.service.checkRows(P, [row])).resolves.toEqual({ recovered: 0, rendering: 1, dead: 0, errors: 0 });
    expect(h.asked()).toEqual([]);
    expect(h.shot().graphImageGens).toBeUndefined();
    expect(h.row("job-A").checks).toBeUndefined();
    // The windows were told it is being waited for.
    expect(told.at(-1)).toMatchObject({ productionId: P, waiting: [row.id] });
    const toldBefore = told.length;

    // The wait runs out.
    gate.reject(new WaitRanOut());
    await expect(running).rejects.toBeInstanceOf(WaitRanOut);

    expect(told.length).toBeGreaterThan(toldBefore);
    expect(told.at(-1)?.waiting).toEqual([]);
    expect(told.at(-1)?.rows.map((r) => [r.id, r.state])).toEqual([[row.id, "rendering"]]);
    expect(h.service.snapshot(P).waiting).toEqual([]);
    expect(h.service.rendering(P).map((r) => r.id)).toEqual([row.id]);
    expect(fetchableRows(h.service.snapshot(P)).map((r) => r.id)).toEqual([row.id]);
    await expect(h.service.check(P, row.id)).resolves.toBe("landed");
    expect(h.asked()).toEqual(["job-A"]);
    expect(h.shot().graphImageGens?.map((g) => g.jobId)).toEqual(["job-A"]);
  });

  it("a job that finishes inside its wait is never offered for a fetch, and the windows are told when the wait ends", async () => {
    const h = harness();
    const told: GenerationSnapshot[] = [];
    const gate = deferred<void>();
    const receipts = h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" });
    const running = receipts.run(async (onPending) => {
      onPending(videoRec("job-V"));
      await gate.promise;
      onPending(null);
      return { rel: "boards/0100/video/direct.mp4" };
    });
    await flush();
    expect(h.service.snapshot(P).waiting).toEqual([h.row("job-V").id]);
    h.service.subscribe((snapshot) => told.push(snapshot));

    gate.resolve();
    await expect(running).resolves.toEqual({ rel: "boards/0100/video/direct.mp4" });

    expect(h.row("job-V")).toMatchObject({ state: "landed", billed: true });
    expect(told.at(-1)).toMatchObject({ waiting: [] });
    expect(told.at(-1)?.rows.map((r) => r.state)).toEqual(["landed"]);
    expect(h.service.rendering(P)).toEqual([]);
    expect(h.asked()).toEqual([]);
  });

  it("a subscriber that unsubscribed is told nothing more, and one that throws breaks no job", async () => {
    const h = harness();
    const quiet = vi.fn();
    const off = h.service.subscribe(quiet);
    h.service.subscribe(() => {
      throw new Error("a window was closed");
    });
    off();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    expect(quiet).not.toHaveBeenCalled();
    expect(h.row("job-A").state).toBe("rendering");
  });
});

// ---- 11. landing twice is impossible --------------------------------------------------

describe("a result lands once", () => {
  it("two checks of one row at the same moment: one provider call, one take, one bill", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const row = h.row("job-A");
    const gate = deferred<Buffer | null>();
    h.imageReady("job-A", () => gate.promise);

    const first = h.service.check(P, row.id);
    const second = h.service.check(P, row.id);
    const sweep = h.service.checkRows(P, [row]);
    const collector = h.service.collect();
    await flush();
    gate.resolve(PNG);

    await expect(Promise.all([first, second])).resolves.toEqual(["landed", "landed"]);
    await expect(sweep).resolves.toMatchObject({ recovered: 1, errors: 0 });
    await collector;
    expect(h.provider.recheckPendingImage).toHaveBeenCalledTimes(1);
    expect(h.shot().graphImageGens).toHaveLength(1);
    expect(h.saves).toBe(1);
    expect(h.bill).toHaveBeenCalledTimes(1);

    // And once it has landed, a check asks nobody.
    await expect(h.service.check(P, row.id)).resolves.toBe("landed");
    expect(h.provider.recheckPendingImage).toHaveBeenCalledTimes(1);
    expect(h.shot().graphImageGens).toHaveLength(1);
    expect(h.bill).toHaveBeenCalledTimes(1);
  });

  it("a take with the job's id is already in the production: the row is marked landed without asking the provider and without a second take", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const row = h.row("job-A");
    h.change((p) => {
      shotOf(p, "s1").graphImageGens = [{ path: "boards/0100/shot-0100-here.jpg", prompt: "p", model: "m", at: new Date().toISOString(), jobId: "job-A" }];
    });
    h.imageReady("job-A", PNG);

    await expect(h.service.check(P, row.id)).resolves.toBe("landed");

    expect(h.asked()).toEqual([]);
    expect(h.shot().graphImageGens).toHaveLength(1);
    expect(h.saves).toBe(0);
    expect(h.row("job-A")).toMatchObject({ state: "landed", path: "boards/0100/shot-0100-here.jpg" });
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.service.rendering(P)).toEqual([]);
  });

  it("the take is found wherever it is: on a sequence's node", async () => {
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    seq.graph!.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [{ path: "out/sequences/seq1/sequence-here.mp4", prompt: "p", model: "m", at: OLD, jobId: "job-S" }], genIndex: 0 }];
    const h = harness({ sequences: [seq] });
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" }), videoRec("job-S"));
    await expect(h.service.check(P, h.row("job-S").id)).resolves.toBe("landed");
    expect(h.asked()).toEqual([]);
    expect(h.row("job-S")).toMatchObject({ state: "landed", path: "out/sequences/seq1/sequence-here.mp4" });
    expect(h.production().shotSequences?.[0].graph?.graphVideoNodes?.[0].gens).toHaveLength(1);
  });

  /** While the provider answers a check, the same job's take is saved by
   *  another path (the one that made it has also put its cost in Expenses). */
  const takeArrivesDuringTheDownload = async (): Promise<{ h: Harness; row: GenerationRow }> => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const row = h.row("job-A");
    h.imageReady("job-A", async () => {
      h.change((p) => {
        shotOf(p, "s1").graphImageGens = [{ path: "boards/0100/shot-0100-here.jpg", prompt: "p", model: "m", at: new Date().toISOString(), jobId: "job-A" }];
      });
      return PNG;
    });
    await expect(h.service.check(P, row.id)).resolves.toBe("landed");
    return { h, row };
  };

  it("the take reaches the production while the result downloads: no second take is added", async () => {
    const { h } = await takeArrivesDuringTheDownload();
    expect(h.shot().graphImageGens).toHaveLength(1);
    expect(h.shot().graphImageGens?.[0].path).toBe("boards/0100/shot-0100-here.jpg");
    expect(h.saves).toBe(0);
  });

  it("the take reaches the production while the result downloads: check said landed, so the row says landed, with the take's file", async () => {
    const { h } = await takeArrivesDuringTheDownload();
    expect(h.row("job-A")).toMatchObject({ state: "landed", path: "boards/0100/shot-0100-here.jpg" });
    expect(h.service.rendering(P)).toEqual([]);
  });

  it("the take reaches the production while the result downloads: this fetch landed nothing, so it bills nothing", async () => {
    const { h } = await takeArrivesDuringTheDownload();
    expect(h.bill).not.toHaveBeenCalled();
  });

  it("a row stopped while its result was downloading still lands: the result is here and paid for", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const row = h.row("job-A");
    h.imageReady("job-A", async () => {
      expect(h.service.stop(P, row.id)).toBe(true);
      return PNG;
    });
    await expect(h.service.check(P, row.id)).resolves.toBe("landed");
    expect(h.shot().graphImageGens?.map((g) => g.jobId)).toEqual(["job-A"]);
    expect(h.row("job-A")).toMatchObject({ state: "landed", billed: true });
    expect(h.bill).toHaveBeenCalledTimes(1);
  });
});

// ---- 12. billing ----------------------------------------------------------------------

describe("a fetched result is billed once", () => {
  it("bill is called once per fetched row, after the take is saved and the row says landed and billed", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A", { resolution: "4k", aspectRatio: "16:9" }));
    const row = h.row("job-A");
    const atBilling: Array<{ row: GenerationRow | undefined; takes: number; saves: number }> = [];
    h.bill.mockImplementation(async (productionId, billed) => {
      atBilling.push({ row: h.log.get(productionId, billed.id), takes: h.shot().graphImageGens?.length ?? 0, saves: h.saves });
    });
    tick();
    h.imageReady("job-A", PNG);

    await expect(h.service.check(P, row.id)).resolves.toBe("landed");

    expect(h.bill).toHaveBeenCalledTimes(1);
    // What is billed is what the receipt says was sent.
    expect(h.bill.mock.calls[0][0]).toBe(P);
    expect(h.bill.mock.calls[0][1]).toMatchObject({ id: row.id, media: "image", shotId: "s1", receipt: { historyId: "job-A", model: "higgsfield-cli:nano_banana", resolution: "4k", aspectRatio: "16:9" } });
    // By then the result was saved and the row said so.
    expect(atBilling).toHaveLength(1);
    expect(atBilling[0].row).toMatchObject({ state: "landed", billed: true });
    expect(atBilling[0].takes).toBe(1);
    expect(atBilling[0].saves).toBe(1);

    // Asking again never bills again.
    await h.service.check(P, row.id);
    await h.service.checkRows(P, [row]);
    await h.service.collect();
    expect(h.bill).toHaveBeenCalledTimes(1);
    // The listener for "a result came in" got the landed row.
    expect(h.landed).toHaveBeenCalledTimes(1);
    expect(h.landed.mock.calls[0][1]).toMatchObject({ id: row.id, state: "landed", billed: true });
  });

  it("a row that already says billed is landed without a second cost entry", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const row = h.row("job-A");
    // Its cost is in Expenses already (the mark is the record of that).
    h.log.patch(P, row.id, { billed: true });
    h.imageReady("job-A", PNG);

    await expect(h.service.check(P, row.id)).resolves.toBe("landed");

    expect(h.shot().graphImageGens?.map((g) => g.jobId)).toEqual(["job-A"]);
    expect(h.bill).not.toHaveBeenCalled();
  });

  it("a bill that throws does not undo the landing", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    const row = h.row("job-V");
    h.bill.mockRejectedValue(new Error("the ledger is locked"));
    h.videoReady("job-V", clip("V"));

    await expect(h.service.check(P, row.id)).resolves.toBe("landed");

    expect(h.bill).toHaveBeenCalledTimes(1);
    expect(h.row("job-V")).toMatchObject({ state: "landed", billed: true });
    expect(h.shot().graphVideoNodes?.[0].gens?.map((g) => g.jobId)).toEqual(["job-V"]);
    expect(h.service.rendering(P)).toEqual([]);
    expect(h.landed).toHaveBeenCalledTimes(1);
    // Not tried again: one bill per row, whatever became of it.
    await h.service.check(P, row.id);
    expect(h.bill).toHaveBeenCalledTimes(1);
  });

  it("a result that came inside its wait is marked billed, and the service does not bill it (the provider's own recorder did)", async () => {
    const h = harness();
    const receipts = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await finishesInsideItsWait(receipts, imageRec("job-A"), PNG);
    commitImage(h, "s1", receipts);

    const row = h.row("job-A");
    expect(row).toMatchObject({ state: "landed", billed: true });
    expect(row.endedAt).toBeTruthy();
    expect(row.arrived).toBeUndefined();
    await expect(h.service.check(P, row.id)).resolves.toBe("landed");
    await h.service.collect();
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.landed).not.toHaveBeenCalled();
    expect(h.asked()).toEqual([]);
  });

  it("a row that did not land is not billed: still rendering, a broken check, a failed job, a stopped row", async () => {
    const h = harness();
    for (const id of ["job-rendering", "job-broken", "job-dead", "job-stopped"]) {
      await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec(id));
      tick();
    }
    h.imageReady("job-rendering", null);
    h.imageReady("job-broken", new Error("timeout"));
    h.imageReady("job-dead", new GenerationFailedError("cancelled"));
    h.service.stop(P, h.row("job-stopped").id);
    const tally = await h.service.checkRows(P, h.log.rows(P));
    expect(tally).toMatchObject({ recovered: 0, rendering: 1, dead: 1, errors: 1 });
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.log.rows(P).some((r) => r.billed)).toBe(false);
  });
});

// ---- 13. videos -----------------------------------------------------------------------

describe("a late clip lands where its job belongs", () => {
  it("a video-node job lands its clip in the shot's video folder, on that node, with its job id", async () => {
    const h = harness({ shots: [makeShot("s1", "0100", { graphVideoNodes: [{ id: "vid0", prompt: "pan" }, { id: "vid1", prompt: "zoom" }] })] });
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid1" }), videoRec("job-V"));
    expect(h.row("job-V")).toMatchObject({ media: "video", shotId: "s1", state: "rendering", receipt: { target: { kind: "videoNode", nodeId: "vid1" } } });
    tick();
    h.videoReady("job-V", clip("V"));

    await expect(h.service.check(P, h.row("job-V").id)).resolves.toBe("landed");

    expect(h.provider.recheckPendingVideo).toHaveBeenCalledTimes(1);
    expect(h.provider.recheckPendingImage).not.toHaveBeenCalled();
    const shot = h.shot();
    const [vid0, vid1] = shot.graphVideoNodes!;
    expect(vid0.gens ?? []).toHaveLength(0);
    expect(vid1.gens).toHaveLength(1);
    const take = vid1.gens![0];
    expect(take).toMatchObject({ jobId: "job-V", prompt: "the motion of job-V", model: "higgsfield-cli:seedance" });
    expect(take.path).toMatch(/^boards\/0100\/video\/shot-0100-[a-z0-9]+\.mp4$/);
    expect(fs.readFileSync(h.abs(take.path), "utf8")).toBe("clip bytes of V");
    expect(vid1.genIndex).toBe(0);
    // A node's clip stays on its node: the storyboard's clip and the wire are not touched.
    expect(shot.videoPath).toBeUndefined();
    expect(shot.graphOutputSource).toBeUndefined();
    expect(h.row("job-V")).toMatchObject({ state: "landed", path: take.path, billed: true });
    expect(h.emit).toHaveBeenCalledWith(P, expect.stringContaining("Shot 0100: the video that was still rendering is in."), "done");
  });

  it("a clip keeps the extension the provider gave it", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    h.videoReady("job-V", { buf: Buffer.from("webm"), ext: "webm" });
    await h.service.check(P, h.row("job-V").id);
    expect(h.shot().graphVideoNodes?.[0].gens?.[0].path).toMatch(/\.webm$/);
  });

  it("a storyboard (classic) job that nothing newer followed becomes the shot's clip and the output", async () => {
    const old = "boards/0100/video/shot-0100-old.mp4";
    const h = harness({
      shots: [makeShot("s1", "0100", {
        graphImageGens: [oldTake("boards/0100/shot-0100-still.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen",
        videoPath: old,
        graphVideoNodes: [{ id: "vid0", prompt: "", gens: [oldTake(old)], genIndex: 0 }],
      })],
    });
    h.put(old, "the clip the shot showed before");
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoPath" }), videoRec("job-C"));
    tick();
    h.videoReady("job-C", clip("C"));

    await expect(h.service.check(P, h.row("job-C").id)).resolves.toBe("landed");

    const shot = h.shot();
    const take = shot.graphVideoNodes![0].gens![0];
    expect(take.jobId).toBe("job-C");
    expect(shot.videoPath).toBe(take.path);
    expect(shot.graphOutputSource).toBe("videogen");
    expect(shot.graphOutputVideoNodeId).toBe("vid0");
    expect(shot.graphVideoNodes![0].genIndex).toBe(0);
    expect(fs.readFileSync(h.abs(take.path), "utf8")).toBe("clip bytes of C");
    expect(h.row("job-C").arrived).toBeUndefined();
    // The clip it replaced went to the undo trash, not away.
    expect(fs.existsSync(h.abs(old))).toBe(false);
    expect(fs.readdirSync(h.abs("boards/undo-trash"))).toContain("shot-0100-old.mp4");
  });

  it("a storyboard job with something newer on the node only joins vid0's takes", async () => {
    const h = harness({ shots: [makeShot("s1", "0100", { graphImageGens: [oldTake("boards/0100/shot-0100-still.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen" })] });
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoPath" }), videoRec("job-old"));
    tick();
    // A newer storyboard clip was made and finished meanwhile.
    const newer = h.service.videoReceipts(P, "s1", { kind: "videoPath" });
    await finishesInsideItsWait(newer, videoRec("job-new"), null);
    const newerRel = commitVideo(h, "s1", newer, "vid0", "classic");
    h.change((p) => {
      shotOf(p, "s1").videoPath = newerRel;
    });
    const before = h.shot();
    tick();
    h.videoReady("job-old", clip("old"));

    await expect(h.service.check(P, h.row("job-old").id)).resolves.toBe("landed");

    const shot = h.shot();
    expect(shot.graphVideoNodes![0].gens?.map((g) => g.jobId)).toEqual(["job-old", "job-new"]);
    expect(selected(shot.graphVideoNodes![0])?.path).toBe(newerRel);
    expect(shot.videoPath).toBe(newerRel);
    expect(shot.graphOutputSource).toBe(before.graphOutputSource);
    expect(fs.existsSync(h.abs(newerRel))).toBe(true);
    expect(fs.existsSync(h.abs("boards/undo-trash"))).toBe(false);
    expect(h.row("job-old")).toMatchObject({ state: "landed", arrived: true });
    expect(h.emit).toHaveBeenCalledWith(P, expect.stringContaining("It joined its node's takes"), "done");
  });

  it("an in-between job lands on its block", async () => {
    const h = harness({
      shots: [makeShot("s1", "0100", {
        graphImageGens: [oldTake("boards/0100/shot-0100-still.jpg")], graphImageGenIndex: 0,
        graphEditNodes: [{ id: "edit0", prompt: "", gens: [oldTake("boards/0100/shot-0100-edit.jpg")], genIndex: 0 }],
        // Two generation-node keyframes: `syncTweenBlocks` keeps these whatever the references are.
        graphTweenRefIds: ["imagegen", "editgen:edit0"],
        graphTweenBlocks: [{ id: "tw0", startRefId: "imagegen", endRefId: "editgen:edit0", prompt: "she turns", startSec: 0, durationSec: 2 }],
      })],
    });
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "tween", blockId: "tw0" }), videoRec("job-T"));
    expect(generationRowNode(h.row("job-T"))).toBe("tween:tw0");
    tick();
    h.videoReady("job-T", clip("T"));

    await expect(h.service.check(P, h.row("job-T").id)).resolves.toBe("landed");

    const shot = h.shot();
    expect(shot.graphTweenBlocks).toHaveLength(1);
    const block = shot.graphTweenBlocks![0];
    expect(block).toMatchObject({ id: "tw0", prompt: "she turns", durationSec: 2, genIndex: 0 });
    expect(block.gens?.map((g) => g.jobId)).toEqual(["job-T"]);
    expect(block.gens![0].path).toMatch(/^boards\/0100\/video\/shot-0100-[a-z0-9]+\.mp4$/);
    expect(fs.existsSync(h.abs(block.gens![0].path))).toBe(true);
    expect(shot.graphVideoNodes ?? []).toHaveLength(0);
    expect(h.row("job-T")).toMatchObject({ state: "landed", path: block.gens![0].path });
  });

  it("an in-between job whose block is gone lands on the shot's video node: a paid clip is never dropped", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "tween", blockId: "tw0" }), videoRec("job-T"));
    tick();
    h.videoReady("job-T", clip("T"));
    await expect(h.service.check(P, h.row("job-T").id)).resolves.toBe("landed");
    const shot = h.shot();
    expect(shot.graphTweenBlocks ?? []).toHaveLength(0);
    expect(shot.graphVideoNodes?.map((n) => [n.id, n.gens?.map((g) => g.jobId)])).toEqual([["vid0", ["job-T"]]]);
  });

  it("a sequence job lands in the sequence's graph, and the file is moved into the sequence's folder", async () => {
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    const h = harness({ sequences: [seq] });
    // Logged under the anchor member shot; the receipt names the sequence node.
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" }), videoRec("job-S"));
    expect(h.row("job-S")).toMatchObject({ shotId: "s1", receipt: { target: { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" } } });
    expect(generationRowNode(h.row("job-S"))).toBe("sequence:seq1:vid0");
    tick();
    h.videoReady("job-S", clip("S"));

    await expect(h.service.check(P, h.row("job-S").id)).resolves.toBe("landed");

    const p = h.production();
    const node = p.shotSequences![0].graph!.graphVideoNodes![0];
    expect(node.gens?.map((g) => g.jobId)).toEqual(["job-S"]);
    const rel = node.gens![0].path;
    expect(rel).toMatch(/^out\/sequences\/seq1\/sequence-[a-z0-9]+\.mp4$/);
    expect(fs.readFileSync(h.abs(rel), "utf8")).toBe("clip bytes of S");
    expect(node.genIndex).toBe(0);
    // Not left in the anchor shot's folder, and not on the anchor shot.
    expect(fs.readdirSync(h.abs("boards/0100/video"))).toEqual([]);
    expect(shotOf(p, "s1").graphVideoNodes ?? []).toHaveLength(0);
    expect(shotOf(p, "s1").videoPath).toBeUndefined();
    // The row and the media registry name the file where it is now.
    expect(h.row("job-S")).toMatchObject({ state: "landed", path: rel });
    expect(p.media?.map((m) => m.path)).toEqual([rel]);
  });

  it("a sequence job whose sequence was removed lands on the anchor shot's video node", async () => {
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    const h = harness({ sequences: [seq] });
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" }), videoRec("job-S"));
    h.change((p) => {
      p.shotSequences = [];
    });
    h.videoReady("job-S", clip("S"));
    await expect(h.service.check(P, h.row("job-S").id)).resolves.toBe("landed");
    const take = h.shot().graphVideoNodes?.[0].gens?.[0];
    expect(take?.jobId).toBe("job-S");
    expect(take?.path).toMatch(/^boards\/0100\/video\//);
    expect(fs.existsSync(h.abs(take!.path))).toBe(true);
  });

  it("a draft's upgrade takes the draft's place, and the draft is kept under it with its file (a receipt from before 2026-12-11)", async () => {
    const draft = "boards/0100/video/shot-0100-draft.mp4";
    const other = "boards/0100/video/shot-0100-other.mp4";
    const h = harness({
      shots: [makeShot("s1", "0100", {
        graphVideoNodes: [{
          id: "vid0", prompt: "",
          gens: [oldTake(other), { path: draft, prompt: "a slow pan", model: "higgsfield-cli:seedance", at: OLD, draftJobId: "d1" }],
          genIndex: 1,
        }],
      })],
    });
    h.put(draft, "the 480p draft");
    h.put(other, "another take");
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0", replacesTake: draft }), videoRec("job-final", { prompt: "", draftJobId: "d1" }));
    tick();
    h.videoReady("job-final", clip("the 1080p finalize"));

    await expect(h.service.check(P, h.row("job-final").id)).resolves.toBe("landed");

    const node = h.shot().graphVideoNodes![0];
    // Same place in the list, same selection, the draft's own prompt; no longer a draft.
    expect(node.gens?.map((g) => [g.prompt, g.draftJobId, g.jobId])).toEqual([
      ["p", undefined, undefined],
      ["a slow pan", undefined, "job-final"],
    ]);
    expect(node.gens![0].path).toBe(other);
    expect(node.genIndex).toBe(1);
    const final = node.gens![1].path;
    expect(final).not.toBe(draft);
    expect(fs.readFileSync(h.abs(final), "utf8")).toBe("clip bytes of the 1080p finalize");
    // The draft is not trashed: it is the version under the final, and the
    // two name each other. The final itself is no draft.
    expect(fs.readFileSync(h.abs(draft), "utf8")).toBe("the 480p draft");
    expect(fs.existsSync(h.abs("boards/undo-trash"))).toBe(false);
    expect(node.gens![1].draft).toBeUndefined();
    expect(node.gens![1].fromDraft).toMatchObject({ jobId: "d1", path: draft });
    expect(node.gens![1].versions?.map((v) => [v.path, v.draft?.jobId, v.draft?.replacedBy?.path])).toEqual([[draft, "d1", final]]);
    expect(fs.existsSync(h.abs(other))).toBe(true);
    expect(h.row("job-final")).toMatchObject({ state: "landed", path: final });
  });
});

// ---- 14. two late results on one node -------------------------------------------------

describe("two late results on one node keep the order they were sent in", () => {
  it("checkRows asks about the oldest first, one at a time, whatever order it is given", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-B"));
    tick();
    let inFlight = 0;
    let peak = 0;
    const slowly = async (): Promise<Buffer> => {
      peak = Math.max(peak, ++inFlight);
      await flush();
      inFlight--;
      return PNG;
    };
    h.imageReady("job-A", slowly);
    h.imageReady("job-B", slowly);

    const tally = await h.service.checkRows(P, [h.row("job-B"), h.row("job-A")]);

    expect(tally).toEqual({ recovered: 2, rendering: 0, dead: 0, errors: 0 });
    expect(h.asked()).toEqual(["job-A", "job-B"]);
    expect(peak).toBe(1);
    // A landed first, so B, sent later, is in front of it in the list.
    expect(h.shot().graphImageGens?.map((g) => g.jobId)).toEqual(["job-B", "job-A"]);
  });

  it("A then B both outlive their waits; both are ready: B, the newer, ends up selected and first", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-B"));
    // The fetch comes later than both sends, as it always does.
    tick(10 * MINUTE);
    h.imageReady("job-A", PNG);
    h.imageReady("job-B", PNG);

    await h.service.checkRows(P, h.service.rendering(P));

    const shot = h.shot();
    expect(shot.graphImageGens?.map((g) => g.jobId)).toEqual(["job-B", "job-A"]);
    expect(selectedImage(shot)?.jobId).toBe("job-B");
    expect(h.row("job-B").arrived).toBeUndefined();
  });

  it("the same for two late clips of one video node", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-A"));
    tick();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-B"));
    tick(10 * MINUTE);
    h.videoReady("job-A", clip("A"));
    h.videoReady("job-B", clip("B"));

    await h.service.checkRows(P, h.service.rendering(P));

    const node = h.shot().graphVideoNodes![0];
    expect(node.gens?.map((g) => g.jobId)).toEqual(["job-B", "job-A"]);
    expect(selected(node)?.jobId).toBe("job-B");
  });

  it("checkRows never rejects: it counts what came in, what is still rendering, what failed and what went wrong", async () => {
    const h = harness();
    for (const id of ["job-1-ready", "job-2-rendering", "job-3-dead", "job-4-broken", "job-5-ready"]) {
      await waitRunsOut(h.service.imageReceipts(P, id === "job-5-ready" ? "s2" : "s1", NODE_IMAGE), imageRec(id));
      tick();
    }
    const dead = new GenerationFailedError("cancelled at the provider");
    const broken = new Error("the result would not download");
    h.imageReady("job-1-ready", PNG);
    h.imageReady("job-2-rendering", null);
    h.imageReady("job-3-dead", dead);
    h.imageReady("job-4-broken", broken);
    h.imageReady("job-5-ready", PNG);

    const tally = await h.service.checkRows(P, h.service.rendering(P), { quiet: true });

    expect(tally).toEqual({ recovered: 2, rendering: 1, dead: 1, errors: 1, firstError: dead });
    // One row's trouble did not stop the rows after it.
    expect(h.asked()).toEqual(["job-1-ready", "job-2-rendering", "job-3-dead", "job-4-broken", "job-5-ready"]);
    expect(h.log.rows(P).map((r) => r.state)).toEqual(["landed", "rendering", "failed", "rendering", "landed"]);
    expect(h.shot("s2").graphImageGens?.[0].jobId).toBe("job-5-ready");
    // Quiet: no "checking" and no "still rendering" lines, only what came in.
    expect(h.emit.mock.calls.map((c) => c[2])).toEqual(["done", "done"]);
  });
});

// ---- 15. the shot was deleted ---------------------------------------------------------

describe("the frame a job was made for was deleted", () => {
  it("check marks the row stopped with a note and does not throw or ask the provider", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    h.change((p) => {
      p.scenes[0].shots = p.scenes[0].shots.filter((s) => s.id !== "s1");
    });
    h.imageReady("job-A", PNG);

    await expect(h.service.check(P, h.row("job-A").id)).resolves.toBe("stopped");

    expect(h.row("job-A")).toMatchObject({ state: "stopped", note: "The frame this was made for was deleted." });
    expect(h.row("job-A").endedAt).toBeTruthy();
    expect(h.asked()).toEqual([]);
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.saves).toBe(0);
    expect(h.service.rendering(P)).toEqual([]);
    await expect(h.service.checkRows(P, [h.row("job-A")])).resolves.toEqual({ recovered: 0, rendering: 0, dead: 0, errors: 0 });
  });

  it("deleted while the result was downloading: the same, and nothing is saved or billed", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s2", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    h.videoReady("job-V", async () => {
      h.change((p) => {
        p.scenes[0].shots = p.scenes[0].shots.filter((s) => s.id !== "s2");
      });
      return clip("V");
    });

    await expect(h.service.check(P, h.row("job-V").id)).resolves.toBe("stopped");

    expect(h.row("job-V")).toMatchObject({ state: "stopped", note: "The frame this was made for was deleted." });
    expect(h.saves).toBe(0);
    expect(h.bill).not.toHaveBeenCalled();
    expect(h.landed).not.toHaveBeenCalled();
    expect(fs.existsSync(h.abs("boards/0200"))).toBe(false);
  });
});

// ---- a take whose file is gone is downloaded again -----------------------------------------

describe("restoreTake: a take whose file is gone is downloaded again from the provider that made it", () => {
  /** job-A landed on the image node; then its file is deleted from disk. */
  const landedThenLost = async (): Promise<{ h: Harness; lost: string }> => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, h.row("job-A").id)).resolves.toBe("landed");
    const lost = h.shot().graphImageGens![0].path;
    fs.rmSync(h.abs(lost));
    return { h, lost };
  };

  it("the same take points at a new file of the same job: no take added, selection kept, nothing billed", async () => {
    const { h, lost } = await landedThenLost();
    // An older take is the selected one; the lost take is not.
    h.change((p) => {
      const shot = shotOf(p, "s1");
      shot.graphImageGens = [...shot.graphImageGens!, { path: h.put("boards/0100/shot-0100-older.jpg", "older"), prompt: "p", model: "m", at: OLD }];
      shot.graphImageGenIndex = 1;
    });
    const billsBefore = h.bill.mock.calls.length;

    const restored = await h.service.restoreTake(P, "s1", lost);

    expect(restored).not.toBeNull();
    expect(restored).not.toBe(lost);
    expect(fs.existsSync(h.abs(restored!))).toBe(true);
    const shot = h.shot();
    expect(shot.graphImageGens?.map((g) => g.path)).toEqual([restored, "boards/0100/shot-0100-older.jpg"]);
    expect(shot.graphImageGens?.[0].jobId).toBe("job-A");
    expect(shot.graphImageGenIndex).toBe(1);
    expect(h.bill.mock.calls.length).toBe(billsBefore);
    expect(h.row("job-A")).toMatchObject({ state: "landed", path: restored });
    // Asked by the job's own id, twice in all: the fetch, then the download again.
    expect(h.asked()).toEqual(["job-A", "job-A"]);
  });

  it("a take that names no job, or a job the log does not know, is left alone without asking anyone", async () => {
    const h = harness();
    h.change((p) => {
      shotOf(p, "s1").graphImageGens = [
        { path: "boards/0100/shot-0100-nojob.jpg", prompt: "p", model: "m", at: OLD },
        { path: "boards/0100/shot-0100-unknown.jpg", prompt: "p", model: "m", at: OLD, jobId: "job-nobody-knows" },
      ];
    });
    await expect(h.service.restoreTake(P, "s1", "boards/0100/shot-0100-nojob.jpg")).resolves.toBeNull();
    await expect(h.service.restoreTake(P, "s1", "boards/0100/shot-0100-unknown.jpg")).resolves.toBeNull();
    await expect(h.service.restoreTake(P, "s1", "boards/0100/no-such-take.jpg")).resolves.toBeNull();
    await expect(h.service.restoreTake(P, "no-such-shot", "boards/0100/shot-0100-nojob.jpg")).resolves.toBeNull();
    expect(h.asked()).toEqual([]);
    expect(h.saves).toBe(0);
  });

  it("the provider has no result any more: the take keeps its path and nothing is saved", async () => {
    const { h, lost } = await landedThenLost();
    const savesBefore = h.saves;
    h.imageReady("job-A", null);
    await expect(h.service.restoreTake(P, "s1", lost)).resolves.toBeNull();
    expect(h.shot().graphImageGens?.[0].path).toBe(lost);
    expect(h.saves).toBe(savesBefore);
  });

  it("the file came back while the provider answered: nothing is written over it", async () => {
    const { h, lost } = await landedThenLost();
    const savesBefore = h.saves;
    h.imageReady("job-A", async () => { h.put(lost, "back again"); return PNG; });
    await expect(h.service.restoreTake(P, "s1", lost)).resolves.toBeNull();
    expect(fs.readFileSync(h.abs(lost), "utf8")).toBe("back again");
    expect(h.shot().graphImageGens?.[0].path).toBe(lost);
    expect(h.saves).toBe(savesBefore);
  });

  it("a provider that cannot be asked rejects, and the take is as it was", async () => {
    const { h, lost } = await landedThenLost();
    h.imageReady("job-A", new Error("no network"));
    await expect(h.service.restoreTake(P, "s1", lost)).rejects.toThrow("no network");
    expect(h.shot().graphImageGens?.[0].path).toBe(lost);
    expect(h.row("job-A")).toMatchObject({ state: "landed", path: lost });
  });

  it("a clip is put back the same way", async () => {
    const h = harness();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), videoRec("job-V"));
    h.videoReady("job-V", clip("V"));
    await expect(h.service.check(P, h.row("job-V").id)).resolves.toBe("landed");
    const lost = h.shot().graphVideoNodes![0].gens![0].path;
    fs.rmSync(h.abs(lost));

    const restored = await h.service.restoreTake(P, "s1", lost);

    expect(restored).toMatch(/\.mp4$/);
    expect(fs.existsSync(h.abs(restored!))).toBe(true);
    const node = h.shot().graphVideoNodes![0];
    expect(node.gens?.map((g) => [g.path, g.jobId])).toEqual([[restored, "job-V"]]);
    expect(h.bill).toHaveBeenCalledTimes(1);
  });
});

// ---- 16. stop and acknowledge ---------------------------------------------------------

describe("stop and acknowledge", () => {
  it("a rendering row becomes stopped and is no longer offered or asked about", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    await waitRunsOut(h.service.videoReceipts(P, "s1", { kind: "videoPath" }), videoRec("job-V"));
    const row = h.row("job-A");

    expect(h.service.stop(P, row.id)).toBe(true);

    expect(h.row("job-A")).toMatchObject({ state: "stopped", endedAt: new Date().toISOString() });
    // The receipt is kept: it is how the job could still be found.
    expect(h.row("job-A").receipt).toEqual(row.receipt);
    expect(h.service.rendering(P).map((r) => r.receipt.historyId)).toEqual(["job-V"]);
    expect(h.service.rendering(P, "s1", "image")).toEqual([]);
    h.imageReady("job-A", PNG);
    await expect(h.service.check(P, row.id)).resolves.toBe("stopped");
    tick(30 * SECOND);
    await h.service.collect();
    expect(h.asked()).toEqual(["job-V"]);
    // Stopping twice, a landed row, or a row that is not there: false.
    expect(h.service.stop(P, row.id)).toBe(false);
    expect(h.service.stop(P, "no-such-row")).toBe(false);
  });

  it("stopping a landed row returns false and changes nothing", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    h.imageReady("job-A", PNG);
    await h.service.check(P, h.row("job-A").id);
    const landed = h.row("job-A");
    expect(h.service.stop(P, landed.id)).toBe(false);
    expect(h.row("job-A")).toEqual(landed);
  });

  it("acknowledge takes the 'a take arrived' mark off, and only that", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    const b = h.service.imageReceipts(P, "s1", NODE_IMAGE);
    await finishesInsideItsWait(b, imageRec("job-B"), PNG);
    commitImage(h, "s1", b);
    tick();
    h.imageReady("job-A", PNG);
    await h.service.check(P, h.row("job-A").id);
    const arrived = h.row("job-A");
    expect(arrived.arrived).toBe(true);
    expect(arrivedRows(h.service.snapshot(P)).map((r) => r.id)).toEqual([arrived.id]);

    h.service.acknowledge(P, arrived.id);

    const { arrived: _mark, ...rest } = arrived;
    expect(h.row("job-A")).toEqual(rest);
    expect(arrivedRows(h.service.snapshot(P))).toEqual([]);
    // Nothing to take off: nothing is written, nobody is told.
    const told = vi.fn();
    h.service.subscribe(told);
    h.service.acknowledge(P, arrived.id);
    h.service.acknowledge(P, h.row("job-B").id);
    h.service.acknowledge(P, "no-such-row");
    expect(told).not.toHaveBeenCalled();
  });
});

// ---- 17. receipts older versions kept on the shot ----------------------------------

describe("receipts an older Cascade kept on the shot are moved into the log", () => {
  const oldImage: PendingImageGen = { historyId: "job-old-image", prompt: "a castle", model: "openart:flux", resolution: "2k", surface: "node", target: { kind: "editgen", nodeId: "edit0" }, at: "2026-12-08T10:00:00.000Z" };
  const oldVideo: PendingVideoGen = { historyId: "job-old-video", prompt: "pan", model: "higgsfield-cli:seedance", durationSec: 5, target: { kind: "videoNode", nodeId: "vid1" }, at: "2026-12-09T11:00:00.000Z" };
  const withOldReceipts = (): ProductionShot[] => [
    makeShot("s1", "0100", { pendingImageGen: structuredClone(oldImage), graphEditNodes: [{ id: "edit0", prompt: "night" }] }),
    makeShot("s2", "0200", { pendingVideoGen: structuredClone(oldVideo) }),
    makeShot("s3", "0300"),
  ];

  it("one row each, marked migrated, sent when the receipt says; the fields are deleted and it answers true", () => {
    const h = harness({ shots: withOldReceipts() });
    const p = h.production();

    expect(h.service.adoptShotReceipts(p)).toBe(true);

    expect(h.log.rows(P)).toHaveLength(2);
    const image = h.row("job-old-image");
    const video = h.row("job-old-video");
    expect(image).toMatchObject({ media: "image", shotId: "s1", state: "rendering", origin: "migrated", at: "2026-12-08T10:00:00.000Z" });
    expect(image.receipt).toEqual(oldImage);
    expect(video).toMatchObject({ media: "video", shotId: "s2", state: "rendering", origin: "migrated", at: "2026-12-09T11:00:00.000Z" });
    expect(video.receipt).toEqual(oldVideo);
    for (const shot of p.scenes[0].shots) {
      expect("pendingImageGen" in shot).toBe(false);
      expect("pendingVideoGen" in shot).toBe(false);
    }
    // They are offered for a fetch like any other row.
    expect(h.service.rendering(P).map((r) => r.receipt.historyId)).toEqual(["job-old-image", "job-old-video"]);

    // A second call finds nothing to move.
    expect(h.service.adoptShotReceipts(p)).toBe(false);
    expect(h.log.rows(P)).toHaveLength(2);
  });

  it("a stale copy that still carries the same receipts adds no second row", () => {
    const h = harness({ shots: withOldReceipts() });
    const stale = h.production();
    expect(h.service.adoptShotReceipts(h.production())).toBe(true);
    // Another copy of the document, loaded before that save.
    expect(h.service.adoptShotReceipts(stale)).toBe(true);
    expect(h.log.rows(P)).toHaveLength(2);
    expect(shotOf(stale, "s1").pendingImageGen).toBeUndefined();
  });

  it("a receipt that carries no time is sent 'now'", () => {
    const h = harness({ shots: [makeShot("s1", "0100", { pendingImageGen: { ...oldImage, at: "" } })] });
    h.service.adoptShotReceipts(h.production());
    expect(h.row("job-old-image").at).toBe(new Date().toISOString());
  });

  it("an adopted receipt is fetched onto the node it names", async () => {
    const h = harness({ shots: withOldReceipts() });
    const p = h.production();
    h.service.adoptShotReceipts(p);
    h.change((saved) => {
      saved.scenes = p.scenes;
    });
    h.imageReady("job-old-image", PNG);
    h.videoReady("job-old-video", clip("old"));
    const tally = await h.service.checkRows(P, h.service.rendering(P));
    expect(tally).toMatchObject({ recovered: 2 });
    expect(h.shot("s1").graphEditNodes?.[0].gens?.[0].jobId).toBe("job-old-image");
    expect(h.shot("s2").graphVideoNodes?.find((n) => n.id === "vid1")?.gens?.[0].jobId).toBe("job-old-video");
    expect(h.bill).toHaveBeenCalledTimes(2);
  });

  it("with an unreadable log the receipts stay on the shots and it answers false", () => {
    const h = harness({ shots: withOldReceipts() });
    fs.mkdirSync(h.logDir, { recursive: true });
    fs.writeFileSync(path.join(h.logDir, `${P}.json`), "not the rows", "utf8");
    const p = h.production();

    expect(h.service.adoptShotReceipts(p)).toBe(false);

    expect(shotOf(p, "s1").pendingImageGen).toEqual(oldImage);
    expect(shotOf(p, "s2").pendingVideoGen).toEqual(oldVideo);
    expect(fs.readFileSync(path.join(h.logDir, `${P}.json`), "utf8")).toBe("not the rows");
  });
});

// ---- 18. the collector ----------------------------------------------------------------

describe("the collector's pacing", () => {
  const row = (over: Partial<GenerationRow> = {}): GenerationRow => ({
    id: "row-1", shotId: "s1", media: "image", state: "rendering", at: new Date(T0).toISOString(),
    receipt: { historyId: "job-A", prompt: "p", model: "m", at: "" },
    ...over,
  } as GenerationRow);
  const checkedAt = (ms: number): string => new Date(ms).toISOString();

  it("collectEveryMs: every 20 seconds for ten minutes, then every minute, then every five", () => {
    expect(collectEveryMs(0)).toBe(20 * SECOND);
    expect(collectEveryMs(10 * MINUTE - 1)).toBe(20 * SECOND);
    expect(collectEveryMs(10 * MINUTE)).toBe(MINUTE);
    expect(collectEveryMs(HOUR - 1)).toBe(MINUTE);
    expect(collectEveryMs(HOUR)).toBe(5 * MINUTE);
    expect(collectEveryMs(6 * DAY)).toBe(5 * MINUTE);
  });

  it("a row never checked is due at once", () => {
    expect(collectDue(row(), T0)).toBe(true);
    expect(collectDue(row(), T0 + 3 * DAY)).toBe(true);
    // A time that cannot be read counts as "just sent".
    expect(collectDue(row({ at: "" }), T0)).toBe(true);
    expect(collectDue(row({ checkedAt: "not a time" }), T0 + MINUTE)).toBe(true);
  });

  it("often at first", () => {
    const now = T0 + 5 * MINUTE;
    expect(collectDue(row({ checkedAt: checkedAt(now - 19 * SECOND) }), now)).toBe(false);
    expect(collectDue(row({ checkedAt: checkedAt(now - 20 * SECOND) }), now)).toBe(true);
  });

  it("then every minute", () => {
    const now = T0 + 30 * MINUTE;
    expect(collectDue(row({ checkedAt: checkedAt(now - 59 * SECOND) }), now)).toBe(false);
    expect(collectDue(row({ checkedAt: checkedAt(now - MINUTE) }), now)).toBe(true);
  });

  it("then every five minutes", () => {
    const now = T0 + 2 * DAY;
    expect(collectDue(row({ checkedAt: checkedAt(now - 5 * MINUTE + SECOND) }), now)).toBe(false);
    expect(collectDue(row({ checkedAt: checkedAt(now - 5 * MINUTE) }), now)).toBe(true);
  });

  it("nothing after COLLECT_FOR_MS (a week)", () => {
    expect(COLLECT_FOR_MS).toBe(7 * DAY);
    expect(collectDue(row({ checkedAt: checkedAt(T0 + COLLECT_FOR_MS - HOUR) }), T0 + COLLECT_FOR_MS)).toBe(true);
    expect(collectDue(row({ checkedAt: checkedAt(T0 + COLLECT_FOR_MS - HOUR) }), T0 + COLLECT_FOR_MS + 1)).toBe(false);
    expect(collectDue(row(), T0 + COLLECT_FOR_MS + 1)).toBe(false);
  });

  it("never for a row that is not rendering", () => {
    for (const state of ["landed", "failed", "stopped"] as const) {
      expect(collectDue(row({ state }), T0 + MINUTE)).toBe(false);
    }
  });
});

describe("the collector fetches late results without a click", () => {
  it("lands a result that is ready, quietly", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    h.imageReady("job-A", PNG);

    await h.service.collect();

    expect(h.shot().graphImageGens?.map((g) => g.jobId)).toEqual(["job-A"]);
    expect(h.row("job-A")).toMatchObject({ state: "landed", billed: true, checks: 1 });
    expect(h.bill).toHaveBeenCalledTimes(1);
    // No "checking" line every few seconds: only that it came in.
    expect(h.emit.mock.calls.map((c) => c[2])).toEqual(["done"]);
  });

  it("asks only about rows that are due, by the service's own clock", async () => {
    let nowMs = T0;
    const h = harness({ now: () => nowMs });
    const ago = (ms: number): string => new Date(nowMs - ms).toISOString();
    h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-due"), at: ago(3 * MINUTE) });
    const recent = h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-checked-5s-ago"), at: ago(2 * MINUTE) });
    h.log.patch(P, recent.id, { checkedAt: ago(5 * SECOND), checks: 3 });
    h.log.add(P, { media: "video", shotId: "s1", receipt: videoRec("job-a-week-old"), at: ago(COLLECT_FOR_MS + MINUTE) });
    h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-failed"), at: ago(MINUTE), state: "failed" });
    h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-stopped"), at: ago(MINUTE), state: "stopped" });

    await h.service.collect();
    expect(h.asked()).toEqual(["job-due"]);
    expect(h.row("job-due")).toMatchObject({ checks: 1, checkedAt: new Date(nowMs).toISOString() });

    // At once again: nothing is due.
    await h.service.collect();
    expect(h.asked()).toEqual(["job-due"]);

    // Fifteen seconds on, the one checked five seconds before the first pass is due (20 s); the other is not yet.
    nowMs += 15 * SECOND;
    await h.service.collect();
    expect(h.asked()).toEqual(["job-due", "job-checked-5s-ago"]);

    nowMs += 5 * SECOND;
    await h.service.collect();
    expect(h.asked()).toEqual(["job-due", "job-checked-5s-ago", "job-due"]);
    // The week-old row is still in the log, and a Fetch by hand still asks.
    expect(h.row("job-a-week-old").state).toBe("rendering");
    await h.service.check(P, h.row("job-a-week-old").id, { quiet: true });
    expect(h.asked().at(-1)).toBe("job-a-week-old");
  });

  it("asks one provider about one row at a time; another provider's row may be in flight beside it", async () => {
    const h = harness();
    const ago = (ms: number): string => new Date(T0 - ms).toISOString();
    h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-h1", { model: "higgsfield-cli:nano_banana" }), at: ago(3 * MINUTE) });
    h.log.add(P, { media: "video", shotId: "s2", receipt: videoRec("job-h2", { model: "higgsfield:seedance" }), at: ago(2 * MINUTE) });
    h.log.add(P, { media: "image", shotId: "s2", receipt: imageRec("job-o1", { model: "openart:flux" }), at: ago(MINUTE) });
    // By the model id: "higgsfield…" is Higgsfield, everything else OpenArt.
    const vendor = (model: string): "Higgsfield" | "OpenArt" => (model.startsWith("higgsfield") ? "Higgsfield" : "OpenArt");
    const inFlight = { Higgsfield: 0, OpenArt: 0 };
    const peak = { Higgsfield: 0, OpenArt: 0 };
    let sideBySide = false;
    const gates = new Map<string, ReturnType<typeof deferred<null>>>();
    const ask = async (rec: PendingImageGen | PendingVideoGen): Promise<null> => {
      const name = vendor(rec.model);
      inFlight[name]++;
      peak[name] = Math.max(peak[name], inFlight[name]);
      if (inFlight.Higgsfield > 0 && inFlight.OpenArt > 0) sideBySide = true;
      const gate = deferred<null>();
      gates.set(rec.historyId!, gate);
      try {
        return await gate.promise;
      } finally {
        inFlight[name]--;
      }
    };
    h.provider.recheckPendingImage.mockImplementation(ask);
    h.provider.recheckPendingVideo.mockImplementation(ask);

    const pass = h.service.collect();
    await flush();
    // The older Higgsfield row and the OpenArt row are asked about; the second Higgsfield row waits its turn.
    expect([...gates.keys()].sort()).toEqual(["job-h1", "job-o1"]);
    expect(inFlight).toEqual({ Higgsfield: 1, OpenArt: 1 });

    gates.get("job-h1")!.resolve(null);
    await flush();
    // Now the second Higgsfield row, with the OpenArt one still in flight.
    expect([...gates.keys()].sort()).toEqual(["job-h1", "job-h2", "job-o1"]);
    expect(inFlight).toEqual({ Higgsfield: 1, OpenArt: 1 });

    gates.get("job-h2")!.resolve(null);
    gates.get("job-o1")!.resolve(null);
    await pass;

    expect(peak).toEqual({ Higgsfield: 1, OpenArt: 1 });
    expect(sideBySide).toBe(true);
    // Each row was asked of the provider its own model names.
    expect(h.providerFor.mock.calls.map((c) => c[0]).sort()).toEqual(["higgsfield-cli:nano_banana", "higgsfield:seedance", "openart:flux"]);
  });

  it("swallows a check that fails: the row keeps what went wrong, and the rows after it are still asked", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    tick();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-B"));
    tick();
    await waitRunsOut(h.service.imageReceipts(P, "s2", NODE_IMAGE), imageRec("job-C"));
    tick();
    h.imageReady("job-A", new Error("the CLI is not signed in"));
    h.imageReady("job-B", new GenerationFailedError("cancelled"));
    h.imageReady("job-C", PNG);

    await expect(h.service.collect()).resolves.toBeUndefined();

    expect(h.asked()).toEqual(["job-A", "job-B", "job-C"]);
    expect(h.row("job-A")).toMatchObject({ state: "rendering", note: "the CLI is not signed in", checks: 1 });
    expect(h.row("job-B")).toMatchObject({ state: "failed", note: "cancelled" });
    expect(h.row("job-C").state).toBe("landed");
  });

  it("a production whose log cannot be read does not stop the others", async () => {
    const h = harness();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    fs.writeFileSync(path.join(h.logDir, "prod-broken.json"), "{", "utf8");
    h.imageReady("job-A", PNG);
    await expect(h.service.collect()).resolves.toBeUndefined();
    expect(h.row("job-A").state).toBe("landed");
  });

  it("startCollector runs passes on a timer, one at a time, until it is stopped", async () => {
    let nowMs = T0;
    const h = harness({ now: () => nowMs });
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    const gate = deferred<null>();
    h.imageReady("job-A", () => gate.promise, null);
    const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    // Real time (only `Date` is fake): wait for `done`, two seconds at most.
    const until = async (done: () => boolean): Promise<void> => {
      const giveUp = performance.now() + 2000;
      while (!done() && performance.now() < giveUp) await pause(5);
    };

    const stop = h.service.startCollector({ everyMs: 5 });
    try {
      await until(() => h.asked().length === 1);
      expect(h.asked()).toEqual(["job-A"]);
      // The first pass is still waiting for its answer. The row is due again
      // by the clock, and still no second pass starts beside the first.
      nowMs += HOUR;
      await pause(60);
      expect(h.asked()).toEqual(["job-A"]);
      // It answers ("still rendering"), and the row is not due: nobody asks.
      gate.resolve(null);
      await until(() => h.row("job-A").checks === 1);
      await pause(60);
      expect(h.asked()).toEqual(["job-A"]);
      // Once it is due again, the next pass asks again.
      nowMs += HOUR;
      await until(() => h.asked().length >= 2);
      expect(h.asked().slice(0, 2)).toEqual(["job-A", "job-A"]);
    } finally {
      stop();
    }
    await flush();
    const askedWhenStopped = h.asked().length;
    nowMs += HOUR;
    await pause(60);
    expect(h.asked()).toHaveLength(askedWhenStopped);
  });
});

// ---- 19. the snapshot -----------------------------------------------------------------

describe("the snapshot a window gets", () => {
  it("holds every rendering row and the rows that ended within the last day, not older ended ones", () => {
    const h = harness();
    const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
    const longRendering = h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-rendering-a-month"), at: ago(30 * DAY) });
    const landedToday = h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-landed-23h"), state: "landed", at: ago(3 * DAY), endedAt: ago(23 * HOUR) });
    h.log.add(P, { media: "video", shotId: "s1", receipt: videoRec("job-failed-25h"), state: "failed", at: ago(26 * HOUR), endedAt: ago(25 * HOUR) });
    h.log.add(P, { media: "video", shotId: "s2", receipt: videoRec("job-landed-last-week"), state: "landed", at: ago(8 * DAY), endedAt: ago(7 * DAY) });
    const stoppedNow = h.log.add(P, { media: "video", shotId: "s2", receipt: videoRec("job-stopped-1h"), state: "stopped", at: ago(2 * HOUR), endedAt: ago(HOUR) });
    const rendering = h.log.add(P, { media: "video", shotId: "s2", receipt: videoRec("job-rendering"), at: ago(MINUTE) });

    const snapshot = h.service.snapshot(P);

    expect(snapshot.productionId).toBe(P);
    expect(snapshot.rows.map((r) => r.id)).toEqual([longRendering.id, landedToday.id, stoppedNow.id, rendering.id]);
    expect(snapshot.waiting).toEqual([]);
    // The log itself keeps them all.
    expect(h.log.rows(P)).toHaveLength(6);

    // Two hours on, the one that landed 23 hours ago is a day old; the rendering rows stay however old.
    tick(2 * HOUR);
    expect(h.service.snapshot(P).rows.map((r) => r.id)).toEqual([longRendering.id, stoppedNow.id, rendering.id]);
  });

  it("subscribers get the same cut", () => {
    const h = harness();
    const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
    h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-old"), state: "failed", at: ago(3 * DAY), endedAt: ago(2 * DAY) });
    const told: GenerationSnapshot[] = [];
    h.service.subscribe((snapshot) => told.push(snapshot));
    const fresh = h.log.add(P, { media: "image", shotId: "s1", receipt: imageRec("job-new") });
    expect(told).toHaveLength(1);
    expect(told[0]).toEqual({ productionId: P, rows: [fresh], waiting: [] });
    expect(told[0]).toEqual(h.service.snapshot(P));
  });

  it("an empty production has an empty snapshot", () => {
    expect(harness().service.snapshot(P)).toEqual({ productionId: P, rows: [], waiting: [] });
  });
});

// ---- the hashes of what was uploaded ---------------------------------------------------

describe("a receipt that kept no hashes of what was uploaded", () => {
  it("gets them worked out once, before the provider is asked, and keeps them", async () => {
    const hashes = vi.fn((_p: Production, _shot: ProductionShot) => ["hash-of-the-style-frame", "hash-of-a-reference"]);
    const h = harness({ imageRefHashes: hashes });
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-A"));
    h.imageReady("job-A", null);

    await h.service.check(P, h.row("job-A").id);

    expect(hashes).toHaveBeenCalledTimes(1);
    expect(hashes.mock.calls[0][1].id).toBe("s1");
    expect(h.provider.recheckPendingImage.mock.calls[0][0].refHashes).toEqual(["hash-of-the-style-frame", "hash-of-a-reference"]);
    expect(h.row("job-A").receipt.refHashes).toEqual(["hash-of-the-style-frame", "hash-of-a-reference"]);
    await h.service.check(P, h.row("job-A").id);
    expect(hashes).toHaveBeenCalledTimes(1);
  });

  it("a receipt with its own hashes keeps them; a hash function that throws does not stop the check", async () => {
    const hashes = vi.fn((): string[] => {
      throw new Error("the style frame is unreadable");
    });
    const h = harness({ imageRefHashes: hashes });
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-own", { refHashes: ["sent-1"] }));
    tick();
    await waitRunsOut(h.service.imageReceipts(P, "s1", NODE_IMAGE), imageRec("job-none"));
    h.imageReady("job-own", null);
    h.imageReady("job-none", PNG);

    await h.service.check(P, h.row("job-own").id);
    expect(hashes).not.toHaveBeenCalled();
    expect(h.provider.recheckPendingImage.mock.calls[0][0].refHashes).toEqual(["sent-1"]);

    await expect(h.service.check(P, h.row("job-none").id)).resolves.toBe("landed");
    expect(hashes).toHaveBeenCalledTimes(1);
  });
});

// ---- the storyboard batch ----------------------------------------------------------------

describe("the storyboard batch (generateBoards) with the service's receipts", () => {
  it("writes the job id on each finished take, and a board whose wait ran out keeps its row for a fetch", async () => {
    const h = harness();
    const p = h.production(); // the job's own copy
    const asked = vi.fn((shot: ProductionShot) => h.service.imageReceipts(P, shot.id));

    await generateBoards(
      p,
      async (_prompt, _refs, shot, _params, onPending) => {
        onPending?.(imageRec(`job-${shot!.id}`));
        if (shot!.id === "s2") throw new WaitRanOut();
        onPending?.(null);
        return PNG;
      },
      vi.fn(),
      { concurrency: 1, receipts: asked }
    );

    // One set of receipts per job.
    expect(asked.mock.calls.map((c) => c[0].id)).toEqual(["s1", "s2"]);
    expect(shotOf(p, "s1").graphImageGens?.[0].jobId).toBe("job-s1");
    expect(shotOf(p, "s1").graphOutputSource).toBe("imagegen");
    expect(shotOf(p, "s2").graphImageGens).toBeUndefined();
    // Nothing is kept on the shot any more: the rows are the receipts.
    expect(shotOf(p, "s2").pendingImageGen).toBeUndefined();
    expect(h.row("job-s1")).toMatchObject({ state: "landed", billed: true, shotId: "s1" });
    expect(h.row("job-s2")).toMatchObject({ state: "rendering", shotId: "s2" });
    expect(h.row("job-s2").receipt).not.toHaveProperty("target");

    // The job saves; later the second board is fetched as a storyboard frame.
    h.change((saved) => {
      Object.assign(saved, structuredClone(p));
    });
    tick();
    h.imageReady("job-s2", PNG);
    await expect(h.service.check(P, h.row("job-s2").id)).resolves.toBe("landed");
    expect(h.shot("s2").graphImageGens?.[0].jobId).toBe("job-s2");
    expect(h.shot("s2").graphOutputSource).toBe("imagegen");
  });

  it("every board's wait ran out: the batch throws, and every accepted job still has its row", async () => {
    const h = harness();
    const p = h.production();
    await expect(
      generateBoards(
        p,
        async (_prompt, _refs, shot, _params, onPending) => {
          onPending?.(imageRec(`job-${shot!.id}`));
          throw new WaitRanOut();
        },
        vi.fn(),
        { concurrency: 2, receipts: (shot) => h.service.imageReceipts(P, shot.id) }
      )
    ).rejects.toThrow(/Every board generation failed/);
    expect(h.service.rendering(P).map((r) => r.receipt.historyId).sort()).toEqual(["job-s1", "job-s2"]);
  });
});

// ---- the pure rules ---------------------------------------------------------------------

describe("nothingNewerAsked: when a fetched result becomes the selected take", () => {
  const folder = "unused";
  const sent = "2026-12-10T09:00:00.000Z";
  const later = "2026-12-10T09:05:00.000Z";
  const earlier = "2026-12-10T08:55:00.000Z";
  const imageRow = (id: string, at: string, over: Partial<GenerationRow> = {}): GenerationRow => ({
    id, shotId: "s1", media: "image", state: "rendering", at,
    receipt: { historyId: `job-${id}`, prompt: "p", model: "m", at, surface: "node", target: { kind: "imagegen" } },
    ...over,
  } as GenerationRow);
  const setup = (shotOver: Partial<ProductionShot> = {}): { p: Production; shot: ProductionShot } => {
    const shot = makeShot("s1", "0100", shotOver);
    return { p: makeProduction(folder, [shot]), shot };
  };

  it("nothing else on the node: yes", () => {
    const { p, shot } = setup();
    const row = imageRow("a", sent);
    expect(nothingNewerAsked(p, shot, row, [row])).toBe(true);
  });

  it("a later job for the same node that is rendering or landed: no", () => {
    const { p, shot } = setup();
    const row = imageRow("a", sent);
    expect(nothingNewerAsked(p, shot, row, [row, imageRow("b", later)])).toBe(false);
    expect(nothingNewerAsked(p, shot, row, [row, imageRow("b", later, { state: "landed" })])).toBe(false);
  });

  it("a later job that failed or was stopped asked for nothing that is coming: yes", () => {
    const { p, shot } = setup();
    const row = imageRow("a", sent);
    expect(nothingNewerAsked(p, shot, row, [row, imageRow("b", later, { state: "failed" }), imageRow("c", later, { state: "stopped" })])).toBe(true);
  });

  it("an earlier job, another node, another shot or another media kind does not count", () => {
    const { p, shot } = setup({ graphEditNodes: [{ id: "edit0", prompt: "" }] });
    const row = imageRow("a", sent);
    const others: GenerationRow[] = [
      imageRow("earlier", earlier),
      { ...imageRow("edit", later), receipt: { historyId: "job-edit", prompt: "p", model: "m", at: later, surface: "node", target: { kind: "editgen", nodeId: "edit0" } } } as GenerationRow,
      imageRow("other-shot", later, { shotId: "s2" }),
      { id: "video", shotId: "s1", media: "video", state: "rendering", at: later, receipt: { historyId: "job-video", prompt: "p", model: "m", at: later, target: { kind: "videoNode", nodeId: "vid0" } } },
    ];
    expect(nothingNewerAsked(p, shot, row, [row, ...others])).toBe(true);
  });

  it("a take made on the node after the job was sent: no; one made before: yes", () => {
    const row = imageRow("a", sent);
    const after = setup({ graphImageGens: [oldTake("boards/0100/new.jpg", later)] });
    expect(nothingNewerAsked(after.p, after.shot, row, [row])).toBe(false);
    const before = setup({ graphImageGens: [oldTake("boards/0100/old.jpg", earlier)] });
    expect(nothingNewerAsked(before.p, before.shot, row, [row])).toBe(true);
    // A take on another node does not count.
    const elsewhere = setup({ graphEditNodes: [{ id: "edit0", prompt: "", gens: [oldTake("boards/0100/edit.jpg", later)] }] });
    expect(nothingNewerAsked(elsewhere.p, elsewhere.shot, row, [row])).toBe(true);
  });

  it("a camera-grid sheet goes by the time the node's sheet was written", () => {
    const row = { ...imageRow("grid", sent), receipt: { historyId: "job-grid", prompt: "p", model: "m", at: sent, surface: "node", target: { kind: "cameragrid" } } } as GenerationRow;
    const newer = setup({ graphCameraGrid: { cols: 4, rows: 4, sheetPath: "references/grids/x.png", sheetAt: later } });
    expect(nothingNewerAsked(newer.p, newer.shot, row, [row])).toBe(false);
    const older = setup({ graphCameraGrid: { cols: 4, rows: 4, sheetPath: "references/grids/x.png", sheetAt: earlier }, graphImageGens: [oldTake("boards/0100/new.jpg", later)] });
    expect(nothingNewerAsked(older.p, older.shot, row, [row])).toBe(true);
    const none = setup();
    expect(nothingNewerAsked(none.p, none.shot, row, [row])).toBe(true);
  });
});

describe("rowNodeTakes: the takes of the node a row lands on", () => {
  const takeA = oldTake("a");
  const takeB = oldTake("b");
  const takeC = oldTake("c");
  const imageRow = (target?: PendingImageGen["target"]): GenerationRow => ({
    id: "r", shotId: "s1", media: "image", state: "rendering", at: OLD, receipt: { historyId: "j", prompt: "p", model: "m", at: OLD, ...(target ? { target } : {}) },
  });
  const videoRow = (target?: PendingVideoGen["target"]): GenerationRow => ({
    id: "r", shotId: "s1", media: "video", state: "rendering", at: OLD, receipt: { historyId: "j", prompt: "p", model: "m", at: OLD, ...(target ? { target } : {}) },
  });

  it("pictures: the edit node while it exists, the upscale node, else the image node", () => {
    const shot = makeShot("s1", "0100", {
      graphImageGens: [takeA],
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [takeB] }],
      graphUpscale: { gens: [takeC] },
    });
    const p = makeProduction("unused", [shot]);
    expect(rowNodeTakes(p, shot, imageRow())).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, imageRow({ kind: "imagegen" }))).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, imageRow({ kind: "editgen", nodeId: "edit0" }))).toEqual([takeB]);
    expect(rowNodeTakes(p, shot, imageRow({ kind: "editgen", nodeId: "edit9" }))).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, imageRow({ kind: "upscale" }))).toEqual([takeC]);
  });

  it("clips: the video node, the edit-video node, the in-between block, the sequence's node, with the same fallbacks as the landing", () => {
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    seq.graph!.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [takeC] }];
    const shot = makeShot("s1", "0100", {
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [takeA] }, { id: "vid1", prompt: "", gens: [takeB] }, { id: "ev0", mode: "edit", prompt: "", gens: [takeC] }],
      graphTweenBlocks: [{ id: "tw0", startRefId: "imagegen", endRefId: "editgen:edit0", prompt: "", startSec: 0, durationSec: 2, gens: [takeB] }],
    });
    const p = makeProduction("unused", [shot, makeShot("s2", "0200")], [seq]);
    expect(rowNodeTakes(p, shot, videoRow())).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "videoPath" }))).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "videoNode", nodeId: "vid1" }))).toEqual([takeB]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "videoNode" }))).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "editVideoNode" }))).toEqual([takeC]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "tween", blockId: "tw0" }))).toEqual([takeB]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "tween", blockId: "gone" }))).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "sequence", sequenceId: "seq1", nodeId: "vid0" }))).toEqual([takeC]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "sequence", sequenceId: "gone", nodeId: "vid0" }))).toEqual([takeA]);
    expect(rowNodeTakes(p, shot, videoRow({ kind: "videoNode", nodeId: "vid7" }))).toEqual([]);
  });
});

describe("what a window reads off a snapshot", () => {
  const rowOf = (id: string, over: Partial<GenerationRow> = {}): GenerationRow => ({
    id, shotId: "s1", media: "image", state: "rendering", at: "2026-12-10T09:00:00.000Z",
    receipt: { historyId: `job-${id}`, prompt: "a castle", model: "higgsfield-cli:nano_banana", at: "" },
    ...over,
  } as GenerationRow);

  it("fetchableRows: rendering, not waited for by their own job, oldest first, by shot and media", () => {
    const rows = [
      rowOf("newer", { at: "2026-12-10T09:10:00.000Z" }),
      rowOf("older", { at: "2026-12-10T09:01:00.000Z" }),
      rowOf("waiting", { at: "2026-12-10T09:00:00.000Z" }),
      rowOf("landed", { state: "landed" }),
      rowOf("other-shot", { shotId: "s2", at: "2026-12-10T09:02:00.000Z" }),
      { ...rowOf("video", { at: "2026-12-10T09:03:00.000Z" }), media: "video" } as GenerationRow,
    ];
    const snapshot: GenerationSnapshot = { productionId: P, rows, waiting: ["waiting"] };
    expect(fetchableRows(snapshot).map((r) => r.id)).toEqual(["older", "other-shot", "video", "newer"]);
    expect(fetchableRows(snapshot, "s1").map((r) => r.id)).toEqual(["older", "video", "newer"]);
    expect(fetchableRows(snapshot, "s1", "image").map((r) => r.id)).toEqual(["older", "newer"]);
    expect(fetchableRows(snapshot, undefined, "video").map((r) => r.id)).toEqual(["video"]);
    expect(fetchableRows(null)).toEqual([]);
    expect(fetchableRows(undefined, "s1")).toEqual([]);
  });

  it("arrivedRows: landed by a fetch, with a file, and not selected", () => {
    const rows = [
      rowOf("arrived", { state: "landed", arrived: true, path: "boards/a.jpg" }),
      rowOf("selected", { state: "landed", path: "boards/b.jpg" }),
      rowOf("no-file", { state: "landed", arrived: true }),
      rowOf("other-shot", { state: "landed", arrived: true, path: "boards/c.jpg", shotId: "s2" }),
    ];
    const snapshot: GenerationSnapshot = { productionId: P, rows, waiting: [] };
    expect(arrivedRows(snapshot).map((r) => r.id)).toEqual(["arrived", "other-shot"]);
    expect(arrivedRows(snapshot, "s1").map((r) => r.id)).toEqual(["arrived"]);
    expect(arrivedRows(null)).toEqual([]);
  });

  it("generationRowForJob: the row of a provider job id", () => {
    const snapshot: GenerationSnapshot = { productionId: P, rows: [rowOf("a"), rowOf("b")], waiting: [] };
    expect(generationRowForJob(snapshot, "job-b")?.id).toBe("b");
    expect(generationRowForJob(snapshot, "job-x")).toBeUndefined();
    expect(generationRowForJob(snapshot, undefined)).toBeUndefined();
    expect(generationRowForJob(null, "job-a")).toBeUndefined();
  });

  it("generationRowNode: the canvas node a row's result lands on", () => {
    const image = (target?: PendingImageGen["target"]): GenerationRow => rowOf("i", { receipt: { historyId: "j", prompt: "p", model: "m", at: "", ...(target ? { target } : {}) } } as Partial<GenerationRow>);
    const video = (target?: PendingVideoGen["target"]): GenerationRow => ({ ...rowOf("v"), media: "video", receipt: { historyId: "j", prompt: "p", model: "m", at: "", ...(target ? { target } : {}) } }) as GenerationRow;
    expect(generationRowNode(image())).toBe("imagegen");
    expect(generationRowNode(image({ kind: "imagegen" }))).toBe("imagegen");
    expect(generationRowNode(image({ kind: "upscale" }))).toBe("upscale");
    expect(generationRowNode(image({ kind: "cameragrid" }))).toBe("cameragrid");
    expect(generationRowNode(image({ kind: "editgen", nodeId: "edit1" }))).toBe("editgen:edit1");
    expect(generationRowNode(image({ kind: "editgen", nodeId: "edit1" }), { graphEditNodes: [{ id: "edit1", prompt: "" }] })).toBe("editgen:edit1");
    expect(generationRowNode(image({ kind: "editgen", nodeId: "edit1" }), { graphEditNodes: [] })).toBe("imagegen");
    expect(generationRowNode(video())).toBe("video:vid0");
    expect(generationRowNode(video({ kind: "videoPath" }))).toBe("videoPath");
    expect(generationRowNode(video({ kind: "videoNode", nodeId: "vid2" }))).toBe("video:vid2");
    expect(generationRowNode(video({ kind: "videoNode" }))).toBe("video:vid0");
    expect(generationRowNode(video({ kind: "editVideoNode" }))).toBe("video:ev0");
    expect(generationRowNode(video({ kind: "tween", blockId: "tw1" }))).toBe("tween:tw1");
    expect(generationRowNode(video({ kind: "sequence", sequenceId: "seq1", nodeId: "vid0" }))).toBe("sequence:seq1:vid0");
  });

  it("generationRowLabel and generationProviderName", () => {
    expect(generationRowLabel(rowOf("a"))).toBe("a castle");
    expect(generationRowLabel(rowOf("a", { receipt: { historyId: "j", prompt: "  two\n lines  ", model: "m", at: "" } } as Partial<GenerationRow>))).toBe("two lines");
    const long = generationRowLabel(rowOf("a", { receipt: { historyId: "j", prompt: "x".repeat(200), model: "m", at: "" } } as Partial<GenerationRow>));
    expect(long).toHaveLength(80);
    expect(long.endsWith("...")).toBe(true);
    expect(generationRowLabel(rowOf("a", { receipt: { historyId: "j", prompt: "", model: "m", at: "" } } as Partial<GenerationRow>))).toBe("Picture");
    expect(generationRowLabel({ ...rowOf("a"), media: "video", receipt: { historyId: "j", prompt: " ", model: "m", at: "" } } as GenerationRow)).toBe("Video");
    expect(generationProviderName("higgsfield-cli:seedance")).toBe("Higgsfield");
    expect(generationProviderName("higgsfield:nano")).toBe("Higgsfield");
    expect(generationProviderName("openart:flux")).toBe("OpenArt");
    expect(generationProviderName("auto")).toBe("OpenArt");
    expect(generationProviderName(undefined)).toBe("OpenArt");
  });
});
