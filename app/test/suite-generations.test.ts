/**
 * Image Suite's jobs (suite-generations.ts): one job's life from sent to in History, the fetching of a picture that
 * outlived its job's wait, and the collector that fetches without a click.
 *
 * 2026-12-17 (queued generations missing from History; shares its cause with Bug #47, a generation that ends after
 * Cascade closed): a job's entry must be in History whoever is looking, a picture the provider still has must come
 * in by itself, a job that failed must stay visible with its reason, and nothing may be sent, saved or billed twice.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-suitegen-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import type { PendingImageGen, Production, ReceiptSink, SuiteEntry } from "../src/shared/ipc.js";
import { suiteEntryState } from "../src/shared/ipc.js";
import { loadSuiteSession, onSuiteEntriesChanged, removeSuiteEntry, upsertSuiteEntry } from "../src/main/suite.js";
import { COLLECT_FOR_MS } from "../src/main/generations.js";
import { GenerationFailedError } from "../src/main/providers/job-outcome.js";
import {
  createSuiteGenerations,
  suiteCollectDue,
  suiteEntryBase,
  suiteJobEntryId,
  suiteRequestEntryId,
  SUITE_ALREADY_MADE,
  SUITE_BEING_MADE,
  SUITE_STILL_RENDERING,
  SuiteReceiptUnsavedError,
  type SuiteEntryBase,
  type SuiteGenerationsDeps,
  type SuiteJob,
  type SuiteQueueJob,
} from "../src/main/suite-generations.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const T0 = Date.parse("2026-12-17T12:00:00.000Z");

function production(id: string): Production {
  const folder = path.join(dataDir, "productions", id);
  fs.mkdirSync(folder, { recursive: true });
  return { meta: { id, folder }, assets: { outDir: "out" } } as unknown as Production;
}

function base(id: string, over: Partial<SuiteEntryBase> = {}): SuiteEntryBase {
  return { id, parentId: null, kind: "generate", createdAt: new Date(T0).toISOString(), model: "higgsfield-cli:m", resolution: "1k", prompt: `job ${id}`, promptRefs: [], refIds: [], ...over };
}

const receipt = (historyId: string, at = T0): PendingImageGen => ({ historyId, prompt: "p", model: "higgsfield-cli:m", resolution: "1k", at: new Date(at).toISOString() });

/** A deferred value: the test decides when the provider answers. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(over: Partial<SuiteGenerationsDeps> = {}) {
  const productions = new Map<string, Production>();
  const asked: string[] = [];
  const billed: string[] = [];
  const accepted: string[] = [];
  const landed: Array<{ id: string; jobId?: string }> = [];
  const events: string[] = [];
  let clock = T0;
  /** What the provider answers for a job id: a picture, null (still rendering), or an error to throw. */
  const answers = new Map<string, Buffer | null | Error | Promise<Buffer | null>>();
  const service = createSuiteGenerations({
    loadProduction: (id) => productions.get(id) ?? null,
    provider: () => ({
      async recheckPendingImage(rec) {
        asked.push(rec.historyId ?? "");
        const a = answers.get(rec.historyId ?? "");
        if (a instanceof Error) throw a;
        return (await a) ?? null;
      },
    }),
    onAccepted: (jobId) => accepted.push(jobId),
    bill: async (_productionId, entry) => {
      billed.push(entry.id);
    },
    onLanded: (_productionId, entry, jobId) => landed.push({ id: entry.id, ...(jobId ? { jobId } : {}) }),
    emit: (_id, text, level) => events.push(`${level ?? "info"}: ${text}`),
    now: () => clock,
    ...over,
  });
  return {
    service,
    asked,
    billed,
    accepted,
    landed,
    events,
    answers,
    add: (id: string) => {
      const p = production(id);
      productions.set(id, p);
      return p;
    },
    /** The production cannot be loaded (its folder is offline); `back` returns it. */
    away: (id: string) => {
      productions.delete(id);
    },
    back: (id: string) => {
      productions.set(id, production(id));
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

/** Makes a session file unreadable. The store trusts its parsed copy while the file's time is unchanged, and a
 *  write in the same clock tick as the store's own would go unseen: the broken file gets a time of its own. */
function breakFile(file: string): void {
  fs.writeFileSync(file, "{ not json", "utf8");
  fs.utimesSync(file, new Date(T0 + 60_000), new Date(T0 + 60_000));
}

const entriesOf = (productionId: string): SuiteEntry[] => loadSuiteSession(productionId).entries;
const filesOf = (p: Production): string[] => {
  const dir = path.join(p.meta.folder, "out", "suite");
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};

beforeEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});
afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe("run: one job, from sent to in History", () => {
  it("keeps the receipt the moment the provider accepts, then lands the picture in the same entry", async () => {
    const h = harness();
    const p = h.add("a1");
    const wait = deferred<{ buf: Buffer; name: string }>();
    let sink!: ReceiptSink<PendingImageGen>;
    const running = h.service.run({
      productionId: "a1",
      entry: base("e1"),
      make: (onReceipt) => {
        sink = onReceipt;
        return wait.promise;
      },
    });
    // Not accepted yet: nothing in History, and nothing to fetch.
    expect(entriesOf("a1")).toEqual([]);
    sink(receipt("hist-1"));
    // Accepted: the receipt is on disk and the provider's id is on the queue's job, before the picture exists.
    expect(entriesOf("a1").map((e) => [e.id, suiteEntryState(e), e.pending?.historyId])).toEqual([["e1", "rendering", "hist-1"]]);
    expect(h.accepted).toEqual(["hist-1"]);
    expect(h.service.isWaiting("a1", "e1")).toBe(true);
    sink(null); // the provider's call is done with its receipt: the picture is next
    wait.resolve({ buf: PNG, name: "Gondola" });
    const entry = await running;
    expect(entry.outputPath).toBe("out/suite/Gondola.png");
    expect(entry.pending).toBeUndefined();
    expect(entriesOf("a1")).toEqual([entry]);
    expect(filesOf(p)).toEqual(["Gondola.png"]);
    expect(fs.readFileSync(path.join(p.meta.folder, "out/suite/Gondola.png"))).toEqual(PNG);
    expect(h.service.isWaiting("a1", "e1")).toBe(false);
    // Its own provider call recorded the cost: nothing is billed here.
    expect(h.billed).toEqual([]);
  });

  it("three jobs one after another: three entries, in the order they ended, each its own file", async () => {
    const h = harness();
    const p = h.add("a2");
    for (const n of ["1", "2", "3"]) {
      await h.service.run({
        productionId: "a2",
        entry: base(`e${n}`),
        make: async (onReceipt) => {
          onReceipt(receipt(`hist-${n}`));
          return { buf: PNG, name: "Suite" };
        },
      });
    }
    expect(entriesOf("a2").map((e) => [e.id, e.prompt, e.outputPath])).toEqual([
      ["e1", "job e1", "out/suite/Suite.png"],
      ["e2", "job e2", "out/suite/Suite (2).png"],
      ["e3", "job e3", "out/suite/Suite (3).png"],
    ]);
    expect(filesOf(p)).toEqual(["Suite (2).png", "Suite (3).png", "Suite.png"]);
  });

  it("tells every change, so a page that did not send the job still hears of it", async () => {
    const h = harness();
    h.add("a3");
    const told: string[][] = [];
    const off = onSuiteEntriesChanged((productionId, entries) => {
      if (productionId === "a3") told.push(entries.map((e) => `${e.id}:${suiteEntryState(e)}`));
    });
    try {
      await h.service.run({
        productionId: "a3",
        entry: base("e1"),
        make: async (onReceipt) => {
          onReceipt(receipt("hist-1"));
          return { buf: PNG, name: "Suite" };
        },
      });
    } finally {
      off();
    }
    expect(told).toEqual([["e1:rendering"], ["e1:done"]]);
  });

  it("a wait that ran out is not a failure: the entry keeps its receipt and the call answers with it", async () => {
    const h = harness();
    const p = h.add("a4");
    const entry = await h.service.run({
      productionId: "a4",
      entry: base("e1"),
      make: async (onReceipt) => {
        onReceipt(receipt("hist-1"));
        throw new Error("Higgsfield is still rendering this after 150 s.");
      },
    });
    expect(entry.pending?.historyId).toBe("hist-1");
    expect(entry.error).toBe("Higgsfield is still rendering this after 150 s.");
    expect(entriesOf("a4").map((e) => suiteEntryState(e))).toEqual(["rendering"]);
    expect(filesOf(p)).toEqual([]);
    // The provider still has it: sending it again would be paying again.
    expect(h.service.refusal("a4", "e1")).toBe(SUITE_STILL_RENDERING);
  });

  it("a job that was never accepted stays in History as failed, with the reason, and the error still reaches the caller", async () => {
    const h = harness();
    h.add("a5");
    await expect(
      h.service.run({
        productionId: "a5",
        entry: base("e1"),
        make: async () => {
          throw new Error("Higgsfield isn't connected (no image-generation tool found).");
        },
      })
    ).rejects.toThrow(/isn't connected/);
    const [failed] = entriesOf("a5");
    expect(failed && suiteEntryState(failed)).toBe("failed");
    expect(failed?.error).toBe("Higgsfield isn't connected (no image-generation tool found).");
    expect(failed?.prompt).toBe("job e1");
  });

  it("a job the provider failed after accepting it: failed, with the provider's words, and no receipt left to fetch", async () => {
    const h = harness();
    h.add("a6");
    await expect(
      h.service.run({
        productionId: "a6",
        entry: base("e1"),
        make: async (onReceipt) => {
          onReceipt(receipt("hist-1"));
          onReceipt(null, { failed: "Higgsfield generation failed: content policy" });
          throw new GenerationFailedError("Higgsfield generation failed: content policy");
        },
      })
    ).rejects.toThrow(/content policy/);
    const [failed] = entriesOf("a6");
    expect(failed?.pending).toBeUndefined();
    expect(failed?.error).toBe("Higgsfield generation failed: content policy");
    expect(failed && suiteEntryState(failed)).toBe("failed");
  });

  it("Try again: the same id sent again replaces the failed entry with its picture (one entry, not two)", async () => {
    const h = harness();
    const p = h.add("a7");
    await h.service.run({ productionId: "a7", entry: base("keep"), make: async () => ({ buf: PNG, name: "Keep" }) });
    await expect(h.service.run({ productionId: "a7", entry: base("e1"), make: async () => Promise.reject(new Error("boom")) })).rejects.toThrow("boom");
    expect(h.service.refusal("a7", "e1")).toBeNull();
    const again = await h.service.run({ productionId: "a7", entry: base("e1"), make: async () => ({ buf: PNG, name: "Again" }) });
    expect(again.outputPath).toBe("out/suite/Again.png");
    expect(again.error).toBeUndefined();
    expect(entriesOf("a7").map((e) => [e.id, suiteEntryState(e)])).toEqual([
      ["keep", "done"],
      ["e1", "done"],
    ]);
    expect(filesOf(p)).toEqual(["Again.png", "Keep.png"]);
  });
});

describe("run: nothing a provider already has is sent again", () => {
  it("a request whose picture is in History, or whose job the provider still has, is not sent: the entry is the answer", async () => {
    const h = harness();
    h.add("b1");
    upsertSuiteEntry("b1", { ...base("done"), outputPath: "out/suite/done.png" });
    upsertSuiteEntry("b1", { ...base("held"), outputPath: "", pending: receipt("hist-held") });
    const make = vi.fn(async () => ({ buf: PNG, name: "Suite" }));
    // The same request a second time (Retry and Try again both pressed, a repeated click): nothing is sent, and
    // the second job ends like the first instead of staying on the queue as a failure.
    expect((await h.service.run({ productionId: "b1", entry: base("done", { prompt: "sent again" }), make })).outputPath).toBe("out/suite/done.png");
    expect((await h.service.run({ productionId: "b1", entry: base("held", { prompt: "sent again" }), make })).pending?.historyId).toBe("hist-held");
    expect(make).not.toHaveBeenCalled();
    // The entries are as they were (the first request's).
    expect(entriesOf("b1").map((e) => [e.id, suiteEntryState(e), e.prompt])).toEqual([
      ["done", "done", "job done"],
      ["held", "rendering", "job held"],
    ]);
    // Before a job is queued, the same is said in words (the queue's Retry).
    expect(h.service.refusal("b1", "done")).toBe(SUITE_ALREADY_MADE);
    expect(h.service.refusal("b1", "held")).toBe(SUITE_STILL_RENDERING);
    expect(h.service.refusal("b1", "never seen")).toBeNull();

    const wait = deferred<{ buf: Buffer; name: string }>();
    const first = h.service.run({ productionId: "b1", entry: base("live"), make: () => wait.promise });
    await expect(h.service.run({ productionId: "b1", entry: base("live"), make })).rejects.toThrow(SUITE_BEING_MADE);
    expect(make).not.toHaveBeenCalled();
    wait.resolve({ buf: PNG, name: "Live" });
    await first;
    expect(entriesOf("b1").filter((e) => e.id === "live")).toHaveLength(1);
  });

  it("a History that cannot be read: refused before anything is sent (its receipt could not be kept)", async () => {
    const h = harness();
    h.add("b2");
    upsertSuiteEntry("b2", { ...base("old"), outputPath: "out/suite/old.png" });
    const file = path.join(dataDir, "suites", "b2.json");
    breakFile(file);
    const make = vi.fn(async () => ({ buf: PNG, name: "Suite" }));
    await expect(h.service.run({ productionId: "b2", entry: base("e1"), make })).rejects.toThrow(/Nothing was sent, so nothing was charged/);
    expect(make).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
  });
});

// Found by review, 2026-12-17. A job is failed only on the provider's word, or when it was never accepted. Anything
// that goes wrong on this computer after the provider accepted it must leave a way to fetch the picture, never a
// "failed" entry whose Try again pays for it a second time.
describe("run: what goes wrong here after the provider accepted the job is never a failure", () => {
  it("the picture is made but its file cannot be written: the receipt stays, and the later fetch is not billed again", async () => {
    const h = harness();
    const p = h.add("g1");
    const entry = await h.service.run({
      productionId: "g1",
      entry: base("e1"),
      make: async (onReceipt) => {
        onReceipt(receipt("hist-1"));
        onReceipt(null); // the provider's call has the picture and hands its receipt back
        h.away("g1"); // the production's folder goes away before the picture is saved
        return { buf: PNG, name: "Suite" };
      },
    });
    expect(entry.pending?.historyId).toBe("hist-1");
    expect(entry.paid).toBe(true);
    expect(entry.error).toMatch(/was made, but could not be saved/);
    expect(entriesOf("g1").map((e) => [suiteEntryState(e), e.paid])).toEqual([["rendering", true]]);
    expect(h.service.refusal("g1", "e1")).toBe(SUITE_STILL_RENDERING);
    expect(h.events.some((e) => e.startsWith("error:") && e.includes("could not be saved"))).toBe(true);

    // The folder is back: the picture is fetched (no cost at the provider) and its cost is not recorded again.
    h.back("g1");
    h.answers.set("hist-1", PNG);
    await h.service.collect();
    const [done] = entriesOf("g1");
    expect(done && suiteEntryState(done)).toBe("done");
    expect(done?.paid).toBeUndefined();
    expect(done?.error).toBeUndefined();
    expect(filesOf(p)).toHaveLength(1);
    expect(h.billed).toEqual([]);
  });

  it("the same with a provider that gave no receipt: failed, and it says the image was made", async () => {
    const h = harness();
    h.add("g2");
    await expect(
      h.service.run({
        productionId: "g2",
        entry: base("e1"),
        make: async () => {
          h.away("g2");
          return { buf: PNG, name: "Suite" };
        },
      })
    ).rejects.toThrow(/The image was made, but could not be saved/);
    h.back("g2");
    expect(entriesOf("g2").map((e) => [suiteEntryState(e), e.error])).toEqual([["failed", "The image was made, but could not be saved (Production not found.)."]]);
  });

  it("the provider's call breaks off after it accepted the job, without calling it failed: the receipt stays", async () => {
    const h = harness();
    h.add("g3");
    const entry = await h.service.run({
      productionId: "g3",
      entry: base("e1"),
      make: async (onReceipt) => {
        onReceipt(receipt("hist-1"));
        onReceipt(null);
        throw new Error("spawn EPERM");
      },
    });
    expect(entry.pending?.historyId).toBe("hist-1");
    expect(entry.paid).toBeUndefined(); // whether its cost was recorded is not known: the fetch records it
    expect(entriesOf("g3").map((e) => suiteEntryState(e))).toEqual(["rendering"]);
  });

  it("History cannot be written when the picture lands: the entry is kept and written at the next ask, never fetched or billed again", async () => {
    const h = harness();
    const p = h.add("g4");
    const file = path.join(dataDir, "suites", "g4.json");
    const entry = await h.service.run({
      productionId: "g4",
      entry: base("e1"),
      make: async (onReceipt) => {
        onReceipt(receipt("hist-1"));
        onReceipt(null);
        breakFile(file); // History's file breaks while the job runs
        return { buf: PNG, name: "Suite" };
      },
    });
    // The job itself succeeded: the page shows its picture, and the log says History could not be written.
    expect(entry.outputPath).toBe("out/suite/Suite.png");
    expect(filesOf(p)).toEqual(["Suite.png"]);
    expect(h.events.some((e) => e.startsWith("error:") && e.includes("History could not be written"))).toBe(true);
    // It counts as made: not sent again, and a fetch does not ask the provider.
    expect(h.service.refusal("g4", "e1")).toBe(SUITE_ALREADY_MADE);
    const make = vi.fn(async () => ({ buf: PNG, name: "Suite" }));
    expect(await h.service.run({ productionId: "g4", entry: base("e1"), make }).catch((e: Error) => e.message)).toMatch(/could not read Image Suite's history/);
    expect(make).not.toHaveBeenCalled();

    // The file is repaired by hand (here: its last good state, the receipt). The next pass writes the entry.
    fs.rmSync(file);
    upsertSuiteEntry("g4", { ...base("e1"), outputPath: "", pending: receipt("hist-1") });
    h.answers.set("hist-1", PNG);
    expect(await h.service.recheck("g4", "e1")).toEqual(entry);
    expect(entriesOf("g4")).toEqual([entry]);
    await h.service.collect();
    expect(h.asked).toEqual([]);
    expect(h.billed).toEqual([]);
    expect(filesOf(p)).toEqual(["Suite.png"]);
  });
});

// Found by the second review, 2026-12-17: History's file cannot be written for the whole of a job.
describe("History cannot be written: the receipt is held, the job says so, and nothing is sent or billed twice", () => {
  it("the wait runs out with History broken: the job ends as an error that keeps its queue row, and the receipt is still fetched", async () => {
    const h = harness();
    const p = h.add("u1");
    const file = path.join(dataDir, "suites", "u1.json");
    const sent = vi.fn();
    const job = {
      productionId: "u1",
      entry: base("e1"),
      make: async (onReceipt: Parameters<SuiteJob["make"]>[0]) => {
        sent();
        onReceipt(receipt("hist-1"));
        breakFile(file);
        throw new Error("Higgsfield: still rendering after 150 s");
      },
    };
    const error = await h.service.run(job).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SuiteReceiptUnsavedError);
    expect((error as Error).message).toMatch(/provider accepted this job, but Image Suite's history could not be written/);
    expect(h.accepted).toEqual(["hist-1"]); // the queue's job has the provider's id
    expect(h.service.isUnsaved("u1", "e1")).toBe(true);
    // In this run of Cascade the held receipt is the entry: not sent again, by Retry or by anything else.
    expect(h.service.refusal("u1", "e1")).toBe(SUITE_STILL_RENDERING);
    expect(h.service.entryOfJob({ productionId: "u1", channel: "suite:generate", settings: [{ id: "e1" }], taskId: "hist-1", startedAt: new Date(T0).toISOString() })?.pending?.historyId).toBe("hist-1");

    // The provider has the picture while History is still broken: it is not kept as a file nobody names, and its
    // cost is not recorded for a picture that is not in History.
    h.answers.set("hist-1", PNG);
    await h.service.collect();
    expect(h.asked).toEqual(["hist-1"]);
    expect(filesOf(p)).toEqual([]);
    expect(h.billed).toEqual([]);
    await expect(h.service.recheck("u1", "e1")).rejects.toThrow(/is ready, but Image Suite's history could not be written/);
    expect(filesOf(p)).toEqual([]);

    // History can be written again: the held receipt goes in, and its picture lands once, billed once.
    fs.rmSync(file);
    h.advance(60_000);
    await h.service.collect();
    expect(entriesOf("u1").map((e) => [e.id, suiteEntryState(e)])).toEqual([["e1", "done"]]);
    expect(filesOf(p)).toHaveLength(1);
    expect(h.billed).toEqual(["e1"]);
    expect(h.service.isUnsaved("u1", "e1")).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("a held entry the user deletes is not written back", async () => {
    const h = harness();
    h.add("u2");
    const file = path.join(dataDir, "suites", "u2.json");
    await h.service
      .run({
        productionId: "u2",
        entry: base("e1"),
        make: async (onReceipt) => {
          onReceipt(receipt("hist-1"));
          breakFile(file);
          throw new Error("still rendering");
        },
      })
      .catch(() => {});
    expect(h.service.forget("u2", "e1")?.pending?.historyId).toBe("hist-1");
    expect(h.service.isUnsaved("u2", "e1")).toBe(false);
    fs.rmSync(file);
    h.answers.set("hist-1", PNG);
    await h.service.collect();
    expect(entriesOf("u2")).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  it("an entry deleted while the provider was asked is not put back as failed either", async () => {
    const h = harness();
    h.add("u3");
    upsertSuiteEntry("u3", { ...base("e1"), outputPath: "", pending: receipt("hist-1") });
    const answer = deferred<Buffer | null>();
    h.answers.set("hist-1", answer.promise);
    const asking = h.service.recheck("u3", "e1");
    await Promise.resolve();
    removeSuiteEntry("u3", "e1");
    answer.reject(new GenerationFailedError("Higgsfield generation failed: nsfw"));
    await asking;
    expect(entriesOf("u3")).toEqual([]);
    expect(h.events.filter((e) => e.startsWith("error:"))).toEqual([]);
  });
});

describe("entryOfJob: the queue's job is the receipt's second copy", () => {
  const queueJob = (over: Partial<SuiteQueueJob> = {}): SuiteQueueJob => ({
    productionId: "j1",
    channel: "suite:generate",
    settings: [{ id: "e1", kind: "generate", prompt: "a red gondola", model: "higgsfield-cli:m", resolution: "2k", quotedCredits: 8 }],
    startedAt: new Date(T0).toISOString(),
    ...over,
  });

  it("a job the provider accepted whose receipt was never written gets its entry made again, and its picture fetched", async () => {
    const h = harness();
    const p = h.add("j1");
    const restored = h.service.entryOfJob(queueJob({ taskId: "hist-1", model: "higgsfield-cli:m" }));
    expect(restored).toMatchObject({ id: "e1", prompt: "a red gondola", resolution: "2k", quotedCredits: 8, outputPath: "" });
    expect(restored?.pending).toMatchObject({ historyId: "hist-1", model: "higgsfield-cli:m", resolution: "2k", prompt: "a red gondola" });
    expect(entriesOf("j1")).toEqual([restored]);
    // Nothing was sent: it is fetched by the provider's id, like any picture that outlived its wait.
    h.answers.set("hist-1", PNG);
    await h.service.collect();
    expect(entriesOf("j1").map((e) => [e.id, suiteEntryState(e)])).toEqual([["e1", "done"]]);
    expect(filesOf(p)).toHaveLength(1);
    expect(h.landed).toEqual([{ id: "e1", jobId: "hist-1" }]);
  });

  it("answers with the entry History has: by the request's id, or by the provider's id for a request that named none", () => {
    const h = harness();
    h.add("j1");
    upsertSuiteEntry("j1", { ...base("e1"), outputPath: "out/suite/e1.png" });
    upsertSuiteEntry("j1", { ...base("other"), outputPath: "", pending: receipt("hist-9") });
    expect(h.service.entryOfJob(queueJob({ taskId: "hist-1" }))?.outputPath).toBe("out/suite/e1.png");
    expect(h.service.entryOfJob(queueJob({ settings: [{ kind: "generate", prompt: "no id" }], taskId: "hist-9" }))?.id).toBe("other");
    expect(entriesOf("j1")).toHaveLength(2);
  });

  // Second review, 2026-12-17: Try again on a failed entry, the provider accepts the new try, its receipt never
  // reaches History, Cascade closes. The entry still shows the OLD failure; taken for this job's outcome it would
  // offer Try again for a job the provider has.
  it("a failure older than the job is not the job's outcome: the entry becomes the job's receipt", () => {
    const h = harness();
    h.add("j1");
    upsertSuiteEntry("j1", { ...base("e1", { createdAt: new Date(T0 - 60_000).toISOString() }), outputPath: "", error: "Higgsfield generation failed: timeout" });
    const restored = h.service.entryOfJob(queueJob({ taskId: "hist-2" }));
    expect(restored).toMatchObject({ id: "e1", outputPath: "" });
    expect(restored?.pending?.historyId).toBe("hist-2");
    expect(restored?.error).toBeUndefined();
    expect(entriesOf("j1").map((e) => [e.id, suiteEntryState(e)])).toEqual([["e1", "rendering"]]);
    expect(h.service.refusal("j1", "e1")).toBe(SUITE_STILL_RENDERING);
  });

  it("a failure of the job itself (the provider accepted it, then called it failed) stays a failure: Retry may send it", () => {
    const h = harness();
    h.add("j1");
    upsertSuiteEntry("j1", { ...base("e1", { createdAt: new Date(T0 + 5).toISOString() }), outputPath: "", error: "Higgsfield generation failed: nsfw" });
    expect(suiteEntryState(h.service.entryOfJob(queueJob({ taskId: "hist-1" }))!)).toBe("failed");
    expect(entriesOf("j1").map((e) => suiteEntryState(e))).toEqual(["failed"]);
    expect(h.service.refusal("j1", "e1")).toBeNull();
  });

  it("a job that was never accepted has no entry to make; another suite's job is not this one's business", () => {
    const h = harness();
    h.add("j1");
    expect(h.service.entryOfJob(queueJob())).toBeNull();
    expect(h.service.entryOfJob(queueJob({ channel: "mograph:render", taskId: "hist-1" }))).toBeNull();
    expect(entriesOf("j1")).toEqual([]);
    expect(suiteJobEntryId(queueJob())).toBe("e1");
    expect(suiteJobEntryId(queueJob({ settings: undefined }))).toBeUndefined();
    expect(suiteJobEntryId(queueJob({ channel: "production:generateBoard" }))).toBeUndefined();
  });
});

describe("recheck: one landing, one bill, whoever asks", () => {
  const held = (productionId: string, id: string, historyId: string, at = T0): void => {
    upsertSuiteEntry(productionId, { ...base(id, { prompt: "a red gondola" }), outputPath: "", pending: receipt(historyId, at), error: "still rendering after the wait" });
  };

  it("lands a picture that outlived its wait: file, entry, cost and the queue's row, once", async () => {
    const h = harness();
    const p = h.add("c1");
    held("c1", "e1", "hist-1");
    h.answers.set("hist-1", PNG);
    const done = await h.service.recheck("c1", "e1");
    expect(done.pending).toBeUndefined();
    expect(done.error).toBeUndefined();
    expect(done.outputPath).toMatch(/^out\/suite\/.+\.png$/);
    expect(entriesOf("c1")).toEqual([done]);
    expect(filesOf(p)).toHaveLength(1);
    expect(h.billed).toEqual(["e1"]);
    expect(h.landed).toEqual([{ id: "e1", jobId: "hist-1" }]);
    // Asked again (a second click, the collector, the restart resume): it is in, the provider is not asked.
    expect(await h.service.recheck("c1", "e1")).toEqual(done);
    expect(h.asked).toEqual(["hist-1"]);
    expect(h.billed).toEqual(["e1"]);
    expect(filesOf(p)).toHaveLength(1);
  });

  it("two fetches at once (Fetch result and the collector) are one fetch", async () => {
    const h = harness();
    const p = h.add("c2");
    held("c2", "e1", "hist-1");
    const answer = deferred<Buffer | null>();
    h.answers.set("hist-1", answer.promise);
    const a = h.service.recheck("c2", "e1");
    const b = h.service.recheck("c2", "e1");
    answer.resolve(PNG);
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual(rb);
    expect(h.asked).toEqual(["hist-1"]);
    expect(h.billed).toEqual(["e1"]);
    expect(filesOf(p)).toHaveLength(1);
  });

  it("an entry whose own job is still waiting for it is left to that job (fetched too, it would be saved and billed twice)", async () => {
    const h = harness();
    const p = h.add("c3");
    h.answers.set("hist-1", PNG);
    const wait = deferred<{ buf: Buffer; name: string }>();
    const running = h.service.run({
      productionId: "c3",
      entry: base("e1"),
      make: (onReceipt) => {
        onReceipt(receipt("hist-1"));
        return wait.promise;
      },
    });
    const during = await h.service.recheck("c3", "e1");
    expect(during.pending?.historyId).toBe("hist-1");
    await h.service.collect();
    expect(h.asked).toEqual([]);
    expect(h.billed).toEqual([]);
    wait.resolve({ buf: PNG, name: "Own" });
    await running;
    expect(filesOf(p)).toEqual(["Own.png"]);
    expect(entriesOf("c3").map((e) => [e.id, e.outputPath])).toEqual([["e1", "out/suite/Own.png"]]);
  });

  it("still rendering keeps the receipt; so does a check that went wrong (its error reaches the caller)", async () => {
    const h = harness();
    h.add("c4");
    held("c4", "e1", "hist-1");
    h.answers.set("hist-1", null);
    expect((await h.service.recheck("c4", "e1")).pending?.historyId).toBe("hist-1");
    h.answers.set("hist-1", new Error("getaddrinfo ENOTFOUND"));
    await expect(h.service.recheck("c4", "e1")).rejects.toThrow("ENOTFOUND");
    expect(entriesOf("c4").map((e) => suiteEntryState(e))).toEqual(["rendering"]);
    expect(h.billed).toEqual([]);
  });

  it("a job the provider calls failed: the entry stays, failed, with the provider's words", async () => {
    const h = harness();
    h.add("c5");
    held("c5", "e1", "hist-1");
    h.answers.set("hist-1", new GenerationFailedError("Higgsfield generation failed: nsfw"));
    const dead = await h.service.recheck("c5", "e1");
    expect(dead.pending).toBeUndefined();
    expect(dead.error).toBe("Higgsfield generation failed: nsfw");
    expect(entriesOf("c5").map((e) => [suiteEntryState(e), e.error])).toEqual([["failed", "Higgsfield generation failed: nsfw"]]);
    expect(h.billed).toEqual([]);
    expect(h.events.some((e) => e.startsWith("error:") && e.includes("nsfw"))).toBe(true);
  });

  it("an entry deleted while the provider was asked is not put back", async () => {
    const h = harness();
    const p = h.add("c6");
    held("c6", "e1", "hist-1");
    const answer = deferred<Buffer | null>();
    h.answers.set("hist-1", answer.promise);
    const fetching = h.service.recheck("c6", "e1");
    removeSuiteEntry("c6", "e1");
    answer.resolve(PNG);
    await fetching;
    expect(entriesOf("c6")).toEqual([]);
    expect(filesOf(p)).toEqual([]);
    expect(h.billed).toEqual([]);
  });

  it("a cost entry that cannot be written does not undo the landing", async () => {
    const h = harness({
      bill: async () => {
        throw new Error("expenses file locked");
      },
    });
    h.add("c7");
    held("c7", "e1", "hist-1");
    h.answers.set("hist-1", PNG);
    const done = await h.service.recheck("c7", "e1");
    expect(suiteEntryState(done)).toBe("done");
    expect(entriesOf("c7").map((e) => suiteEntryState(e))).toEqual(["done"]);
  });
});

describe("the collector: a late picture comes in without a click", () => {
  it("fetches every production's pending entries, also right after a restart (nothing remembered)", async () => {
    const h = harness();
    const p1 = h.add("d1");
    const p2 = h.add("d2");
    upsertSuiteEntry("d1", { ...base("e1"), outputPath: "", pending: receipt("hist-1") });
    upsertSuiteEntry("d2", { ...base("e2"), outputPath: "", pending: receipt("hist-2") });
    upsertSuiteEntry("d2", { ...base("e3"), outputPath: "", pending: receipt("hist-3") });
    h.answers.set("hist-1", PNG);
    h.answers.set("hist-2", PNG);
    h.answers.set("hist-3", null); // not ready
    await h.service.collect();
    expect(entriesOf("d1").map((e) => suiteEntryState(e))).toEqual(["done"]);
    expect(entriesOf("d2").map((e) => [e.id, suiteEntryState(e)])).toEqual([
      ["e2", "done"],
      ["e3", "rendering"],
    ]);
    expect(filesOf(p1)).toHaveLength(1);
    expect(filesOf(p2)).toHaveLength(1);
    expect([...h.billed].sort()).toEqual(["e1", "e2"]);
  });

  it("asks again only when it is due, and lands the picture when it is ready", async () => {
    const h = harness();
    h.add("d3");
    upsertSuiteEntry("d3", { ...base("e1"), outputPath: "", pending: receipt("hist-1") });
    h.answers.set("hist-1", null);
    await h.service.collect();
    await h.service.collect(); // a tick later: asked a moment ago
    expect(h.asked).toEqual(["hist-1"]);
    h.advance(21_000); // a young job is asked about every 20 s
    h.answers.set("hist-1", PNG);
    await h.service.collect();
    expect(h.asked).toEqual(["hist-1", "hist-1"]);
    expect(entriesOf("d3").map((e) => suiteEntryState(e))).toEqual(["done"]);
  });

  it("a check that fails, or a production that is away, does not stop the others", async () => {
    const h = harness();
    h.add("d4");
    // d5 has a session file but its production cannot be loaded (its folder is offline).
    upsertSuiteEntry("d5", { ...base("away"), outputPath: "", pending: receipt("hist-away") });
    upsertSuiteEntry("d4", { ...base("e1"), outputPath: "", pending: receipt("hist-bad") });
    upsertSuiteEntry("d4", { ...base("e2"), outputPath: "", pending: receipt("hist-good", T0 + 1000) });
    h.answers.set("hist-bad", new Error("network down"));
    h.answers.set("hist-good", PNG);
    await expect(h.service.collect()).resolves.toBeUndefined();
    expect(entriesOf("d4").map((e) => [e.id, suiteEntryState(e)])).toEqual([
      ["e1", "rendering"],
      ["e2", "done"],
    ]);
    expect(entriesOf("d5").map((e) => suiteEntryState(e))).toEqual(["rendering"]);
  });

  it("suiteCollectDue: at once when never asked, then at the job's pace, and no longer after a week", () => {
    const rec = receipt("h", T0);
    expect(suiteCollectDue(rec, undefined, T0 + 1000)).toBe(true);
    expect(suiteCollectDue(rec, T0 + 1000, T0 + 10_000)).toBe(false);
    expect(suiteCollectDue(rec, T0 + 1000, T0 + 21_000)).toBe(true);
    // An hour-old job: every five minutes.
    const hour = 60 * 60 * 1000;
    expect(suiteCollectDue(rec, T0 + hour, T0 + hour + 60_000)).toBe(false);
    expect(suiteCollectDue(rec, T0 + hour, T0 + hour + 5 * 60_000)).toBe(true);
    expect(suiteCollectDue(rec, undefined, T0 + COLLECT_FOR_MS + 1)).toBe(false);
  });
});

describe("a job's entry is made from its request alone", () => {
  it("keeps the prompt, the settings and the estimate shown when it was queued, under the id the page chose", () => {
    const entry = suiteEntryBase(
      { id: "suite-abc-12345", kind: "generate", prompt: "  a red gondola  ", model: "higgsfield-cli:nano", resolution: "2k", aspectRatio: "1:1", refIds: ["r1", 7 as never], styleId: "s1", quotedCredits: 8 },
      { id: "suite-abc-12345", createdAt: "2026-12-17T12:00:00.000Z", entries: [], hasStyle: (id) => id === "s1" }
    );
    expect(entry).toMatchObject({ id: "suite-abc-12345", parentId: null, kind: "generate", prompt: "a red gondola", model: "higgsfield-cli:nano", resolution: "2k", aspectRatio: "1:1", refIds: ["r1"], styleId: "s1", quotedCredits: 8 });
  });

  it("an Edit is filed under the suite image it was made from; a style the production no longer has is left out", () => {
    const source: SuiteEntry = { ...base("src"), outputPath: "out/suite/Gondola.png" };
    const edit = suiteEntryBase({ kind: "edit", prompt: "darker", model: "m", resolution: "1k", sourcePath: "out/suite/Gondola.png", styleId: "s1" }, { id: "e2", createdAt: "2026-12-17T12:00:01.000Z", entries: [source] });
    expect(edit.parentId).toBe("src");
    expect(edit.sourcePath).toBe("out/suite/Gondola.png");
    expect(edit.styleId).toBeUndefined();
    const gone = suiteEntryBase({ kind: "generate", prompt: "x", model: "m", resolution: "1k", styleId: "gone" }, { id: "e3", createdAt: "2026-12-17T12:00:02.000Z", entries: [], hasStyle: () => false });
    expect(gone.styleId).toBeUndefined();
  });

  it("the id is the page's when it is a plain key, else a fresh one", () => {
    expect(suiteRequestEntryId({ id: "suite-abc-12345" })).toBe("suite-abc-12345");
    expect(suiteRequestEntryId({ id: "../x" })).toMatch(/^suite-[a-z0-9]+-[a-z0-9]+$/);
    expect(suiteRequestEntryId(undefined)).toMatch(/^suite-/);
  });
});
