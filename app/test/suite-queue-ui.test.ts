/**
 * Image Suite's queue on the page (2026-12-17).
 *
 * Part 1, queued generations missing from History: History is main's. The page shows what main tells it
 * (`suite:changed`), saves only its draft and its selection, and shows every job's state: queued, generating, still
 * rendering at the provider, failed (with why, and Try again), or left unsent when Cascade closed (with Retry).
 * Part 2, the button while a job runs: it still says what queueing another costs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ImageSuite } from "../src/renderer/src/features/suite/ImageSuite.js";
import { SuitePromptPanel } from "../src/renderer/src/features/suite/SuitePromptPanel.js";
import { suiteCostRequest } from "../src/renderer/src/features/suite/suite-models.js";
import {
  imageSuiteJobs,
  suiteEntryStates,
  suiteJobRows,
  suiteQueueCounts,
  suiteQueueCountsText,
  suiteRetryRequest,
} from "../src/renderer/src/features/suite/suite-queue.js";
import { PromptSidePanel } from "../src/renderer/src/components/production/prompt-panel.js";
import { GenButtonLabel } from "../src/renderer/src/components/production/generation-cost-label.js";
import type { GenerationCostRequest, JobRecord, SuiteChanged, SuiteDraft, SuiteEntry, SuiteGenerateRequest, SuiteSession } from "../src/shared/ipc.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;

const MODEL = "higgsfield-cli:queue_test";
const MODELS = [{ id: MODEL, displayName: "Queue Test", description: "", imageInput: true, videoInput: false, cost: null }];

let root: Root | null = null;
let prodSeq = 0;

/** An entry; each one made is a second newer than the one before (History lists the newest first). */
let made = 0;
function entry(id: string, prompt: string, over: Partial<SuiteEntry> = {}): SuiteEntry {
  const createdAt = new Date(Date.parse("2026-12-17T10:00:00.000Z") + made++ * 1000).toISOString();
  return { id, parentId: null, kind: "generate", createdAt, model: MODEL, resolution: "1k", prompt, promptRefs: [], outputPath: `out/suite/${id}.png`, refIds: [], ...over };
}

function sessionWith(draftPrompt: string, entries: SuiteEntry[], selectedId: string | null = entries[0]?.id ?? null): SuiteSession {
  return { version: 1, entries, selectedId, draft: { mode: "generate", prompt: draftPrompt, model: MODEL, resolution: "1k", refIds: [] } };
}

function job(id: string, state: JobRecord["state"], request: Partial<SuiteGenerateRequest>, over: Partial<JobRecord> = {}): JobRecord {
  return { id, productionId: "p", kind: "suite", state, label: "Generating (Image Suite)", startedAt: `2026-12-17T10:00:0${id.replace(/\D/g, "") || "0"}.000Z`, channel: "suite:generate", settings: [request], ...over };
}

async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

/** A price is asked for 400 ms after the settings last changed (useGenerationCost): wait for it to be on the button. */
async function priced() {
  await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
  await flush();
}

/** The page's API, as far as these tests go. `tell` is main's `suite:changed`. */
function fakeCascade(session: SuiteSession, over: Record<string, unknown> = {}) {
  const saves: Array<{ id: string; state: unknown }> = [];
  let listener: ((e: SuiteChanged) => void) | null = null;
  const api = {
    loadSuiteSession: async () => session,
    saveSuiteSession: async (id: string, state: unknown) => { saves.push({ id, state }); },
    modelOptions: async () => null,
    onSuiteChanged: (cb: (e: SuiteChanged) => void) => { listener = cb; return () => { if (listener === cb) listener = null; }; },
    // 1k costs 4, 2k costs 8: the price follows the settings.
    generationCost: async (req: GenerationCostRequest) => (req.resolution === "2k" ? 8 : 4),
    ...over,
  };
  (globalThis as any).window.cascade = api;
  (globalThis as any).cascade = api;
  return {
    api,
    saves,
    tell: async (productionId: string, entries: SuiteEntry[]) => {
      await act(async () => { listener?.({ productionId, entries }); });
      await flush();
    },
    listening: () => !!listener,
  };
}

async function renderSuite(prodId: string, jobs?: JobRecord[]) {
  const prod = { meta: { id: prodId, name: "T" }, styles: [], references: [], characters: [], products: [], scenes: [] } as any;
  await act(async () => {
    root!.render(createElement(ImageSuite, { prod, onProdChange: () => {}, models: MODELS, providerName: "Higgsfield", providerAvailable: true, seed: null, onSeedConsumed: () => {}, ...(jobs ? { jobs } : {}) }));
  });
  await flush();
}

const editor = () => document.querySelector(".prompt-content-editor") as HTMLElement;
const promptText = () => editor()?.textContent ?? "";
const go = () => document.querySelector<HTMLButtonElement>(".suite-prompt .prod-edit-go")!;
const caption = () => document.querySelector(".suite-canvas-figure figcaption")?.textContent ?? null;
const rail = () =>
  [...document.querySelectorAll(".suite-rail-row[data-entry], .suite-rail-row[data-job]")].map((row) => ({
    prompt: row.querySelector(".suite-rail-prompt")?.textContent ?? "",
    state: row.getAttribute("data-state"),
    job: row.hasAttribute("data-job"),
  }));
const typeText = async (t: string) => {
  await act(async () => {
    const el = editor();
    el.focus();
    el.textContent = t;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
};

beforeEach(() => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  document.body.innerHTML = "";
  delete (globalThis as any).cascade;
});

describe("History is main's: the page shows what it is told and saves only what it composes", () => {
  it("a job this page did not send (sent before the suite was closed and opened again) shows up when it ends", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const old = entry("old1", "an old castle");
    const fake = fakeCascade(sessionWith("the next idea", [old]));
    await renderSuite(prodId);
    expect(fake.listening()).toBe(true);
    expect(rail().map((r) => r.prompt)).toEqual(["an old castle"]);

    // Main: the receipt of a job sent earlier, then its picture.
    const receipt = entry("late1", "job four", { outputPath: "", pending: { historyId: "h4", prompt: "job four", model: MODEL, at: "2026-12-17T10:01:00.000Z" } });
    await fake.tell(prodId, [old, receipt]);
    expect(rail()).toEqual([
      { prompt: "job four", state: "rendering", job: false },
      { prompt: "an old castle", state: "done", job: false },
    ]);
    await fake.tell(prodId, [old, entry("late1", "job four")]);
    expect(rail().map((r) => [r.prompt, r.state])).toEqual([["job four", "done"], ["an old castle", "done"]]);
    // What the user has open and is writing stays theirs.
    expect(caption()).toBe("an old castle");
    expect(promptText()).toBe("the next idea");
    // Another production's History is not this page's.
    await fake.tell("someone-else", []);
    expect(rail()).toHaveLength(2);
  });

  it("saves the draft and the selection, never the entries (the copy that wiped the jobs it had not heard of)", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const old = entry("old1", "an old castle");
    const fake = fakeCascade(sessionWith("", [old]));
    await renderSuite(prodId);
    await typeText("the next idea");
    await fake.tell(prodId, [old, entry("late1", "job four")]);
    // Closing the suite flushes its save.
    await act(async () => { root!.unmount(); });
    root = null;
    expect(fake.saves.length).toBeGreaterThan(0);
    for (const save of fake.saves) {
      expect(save.id).toBe(prodId);
      expect(Object.keys(save.state as object).sort()).toEqual(["draft", "selectedId"]);
    }
    const last = fake.saves.at(-1)!.state as { draft: { prompt: string }; selectedId: string | null };
    expect(last.draft.prompt).toBe("the next idea");
    expect(last.selectedId).toBe("old1");
  });

  it("an entry deleted elsewhere while it is open closes; the rest stay", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const a = entry("a", "first");
    const b = entry("b", "second");
    const fake = fakeCascade(sessionWith("", [a, b], "b"));
    await renderSuite(prodId);
    expect(caption()).toBe("second");
    await fake.tell(prodId, [a]);
    expect(rail().map((r) => r.prompt)).toEqual(["first"]);
    expect(document.querySelector(".suite-canvas-empty")).not.toBeNull();
  });
});

describe("a job of this page, when it ends", () => {
  it("sends the entry id with the request, shows the result, and leaves what was typed since alone", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const sent: SuiteGenerateRequest[] = [];
    const answers: Array<(e: SuiteEntry) => void> = [];
    fakeCascade(sessionWith("a red gondola", [entry("old1", "an old castle")]), {
      generateSuiteImage: (_id: string, req: SuiteGenerateRequest) => {
        sent.push(req);
        return new Promise<SuiteEntry>((res) => answers.push(res));
      },
    });
    await renderSuite(prodId);
    await priced();
    expect(go().textContent).toBe("Generate4");
    await act(async () => { go().click(); });
    expect(sent[0]?.prompt).toBe("a red gondola");
    expect(sent[0]?.id).toMatch(/^suite-[a-z0-9]+-[a-z0-9]+$/);
    // The estimate recorded on the job is the number that was on the button.
    expect(sent[0]?.quotedCredits).toBe(4);

    // The user goes on writing the next one while it runs.
    await typeText("the next idea");
    await act(async () => { answers[0]!(entry(sent[0]!.id!, "a red gondola")); });
    await flush();
    expect(caption()).toBe("a red gondola");
    expect(promptText()).toBe("the next idea");
    expect(rail().map((r) => [r.prompt, r.state])).toEqual([["a red gondola", "done"], ["an old castle", "done"]]);
  });

  it("each click is its own job with its own id; the queue's count is on the button", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const sent: SuiteGenerateRequest[] = [];
    fakeCascade(sessionWith("job one", []), {
      generateSuiteImage: (_id: string, req: SuiteGenerateRequest) => {
        sent.push(req);
        return new Promise<SuiteEntry>(() => {});
      },
    });
    await renderSuite(prodId);
    await priced();
    await act(async () => { go().click(); });
    await typeText("job two");
    await act(async () => { go().click(); });
    await typeText("job three");
    await act(async () => { go().click(); });
    expect(sent.map((r) => r.prompt)).toEqual(["job one", "job two", "job three"]);
    expect(new Set(sent.map((r) => r.id)).size).toBe(3);
    expect(go().textContent).toContain("Generating… (2 queued)");
    expect(go().textContent).toMatch(/Queue another ?4$/);
    expect(go().disabled).toBe(false);
  });

  it("a job that fails says why beside the button and stays in History; Try again sends it under the same id", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const sent: SuiteGenerateRequest[] = [];
    let fail = true;
    const old = entry("old1", "an old castle");
    const fake = fakeCascade(sessionWith("job seven", [old]), {
      generateSuiteImage: async (_id: string, req: SuiteGenerateRequest) => {
        sent.push(req);
        if (fail) throw new Error("Error invoking remote method 'suite:generate': GenerationFailedError: Higgsfield generation failed: content policy");
        return entry(req.id!, req.prompt);
      },
    });
    await renderSuite(prodId);
    await act(async () => { go().click(); });
    await flush();
    const failed = entry(sent[0]!.id!, "job seven", { outputPath: "", error: "Higgsfield generation failed: content policy" });
    await fake.tell(prodId, [old, failed]);
    expect(document.querySelector(".suite-prompt .error-text")?.textContent).toBe("Higgsfield generation failed: content policy");
    expect(rail()[0]).toEqual({ prompt: "job seven", state: "failed", job: false });
    // A failure is not jumped to: what was open stays open.
    expect(caption()).toBe("an old castle");

    const row = document.querySelector<HTMLButtonElement>(".suite-rail-row[data-state='failed'] .suite-rail-label")!;
    await act(async () => { row.click(); });
    const pane = document.querySelector(".suite-canvas-failed")!;
    expect(pane.textContent).toContain("Higgsfield generation failed: content policy");
    const again = [...pane.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    fail = false;
    await act(async () => { again.click(); });
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ id: sent[0]!.id, prompt: "job seven", kind: "generate", model: MODEL, resolution: "1k" });
    // Its picture takes the failed entry's place.
    expect(rail().map((r) => [r.prompt, r.state])).toEqual([["job seven", "done"], ["an old castle", "done"]]);
    expect(document.querySelector(".suite-canvas-failed")).toBeNull();
    expect(caption()).toBe("job seven");
  });

  // Found by review, 2026-12-17.
  it("Try again pressed twice sends the job once", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const sent: SuiteGenerateRequest[] = [];
    const dead = entry("f1", "job seven", { outputPath: "", error: "Higgsfield generation failed: content policy" });
    fakeCascade(sessionWith("", [dead], "f1"), {
      generateSuiteImage: (_id: string, req: SuiteGenerateRequest) => {
        sent.push(req);
        return new Promise<SuiteEntry>(() => {});
      },
    });
    await renderSuite(prodId);
    const again = () => [...document.querySelectorAll<HTMLButtonElement>(".suite-canvas-failed button")].find((b) => b.textContent === "Try again")!;
    await act(async () => { again().click(); });
    await act(async () => { again()?.click(); });
    await flush();
    expect(sent.map((r) => r.id)).toEqual(["f1"]);
  });

  it("a setup handed over from elsewhere (Edit this image) is not replaced by a job that ends after it arrived", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const sent: SuiteGenerateRequest[] = [];
    const answers: Array<(e: SuiteEntry) => void> = [];
    fakeCascade(sessionWith("a red gondola", []), {
      generateSuiteImage: (_id: string, req: SuiteGenerateRequest) => {
        sent.push(req);
        return new Promise<SuiteEntry>((res) => answers.push(res));
      },
    });
    const prod = { meta: { id: prodId, name: "T" }, styles: [], references: [], characters: [], products: [], scenes: [] } as any;
    const suite = (seed: SuiteDraft | null) =>
      createElement(ImageSuite, { prod, onProdChange: () => {}, models: MODELS, providerName: "Higgsfield", providerAvailable: true, seed, onSeedConsumed: () => {} });
    await act(async () => { root!.render(suite(null)); });
    await flush();
    await act(async () => { go().click(); });
    expect(sent).toHaveLength(1);

    // While it runs, another page hands a setup over: nothing was typed here, yet the draft is the user's.
    await act(async () => { root!.render(suite({ mode: "generate", prompt: "handed over: a blue door", model: MODEL, resolution: "1k", refIds: [] })); });
    await flush();
    expect(promptText()).toBe("handed over: a blue door");
    await act(async () => { answers[0]!(entry(sent[0]!.id!, "a red gondola")); });
    await flush();
    expect(rail().map((r) => [r.prompt, r.state])).toEqual([["a red gondola", "done"]]);
    expect(promptText()).toBe("handed over: a blue door");
  });
});

describe("History shows every job's state, and counts them", () => {
  it("queued, generating, still rendering, failed and not sent are told apart; each has the buttons it needs", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const done = entry("d1", "done one");
    const making = entry("g1", "job one", { outputPath: "", pending: { historyId: "h1", prompt: "job one", model: MODEL, at: "2026-12-17T10:01:00.000Z" } });
    const late = entry("r1", "slow six", { outputPath: "", pending: { historyId: "h6", prompt: "slow six", model: MODEL, at: "2026-12-17T09:00:00.000Z" } });
    const dead = entry("f1", "job seven", { outputPath: "", error: "Higgsfield generation failed: nsfw" });
    const jobs = [
      job("job-1", "running", { id: "g1", prompt: "job one" }, { productionId: prodId, taskId: "h1" }),
      job("job-2", "queued", { id: "q2", prompt: "job two", kind: "generate", model: MODEL, resolution: "2k" }, { productionId: prodId }),
      job("job-3", "interrupted", { id: "q3", prompt: "job ten" }, { productionId: prodId, error: "Cascade closed before this was sent to the provider. It was not submitted; retry if you still want it." }),
      // Another production's, another suite's and a finished job are not History's business.
      job("job-4", "queued", { id: "x", prompt: "elsewhere" }, { productionId: "other" }),
      job("job-5", "running", { id: "y", prompt: "a mograph render" }, { productionId: prodId, channel: undefined as never }),
      job("job-6", "succeeded", { id: "d1", prompt: "done one" }, { productionId: prodId }),
    ];
    const jobsCancel = vi.fn(async () => true);
    const jobsRetry = vi.fn(async () => {});
    const jobsDismiss = vi.fn(async () => {});
    fakeCascade(sessionWith("", [done, making, late, dead], "d1"), { jobsCancel, jobsRetry, jobsDismiss });
    await renderSuite(prodId, jobs);

    expect(rail()).toEqual([
      { prompt: "job two", state: "queued", job: true },
      { prompt: "job ten", state: "interrupted", job: true },
      { prompt: "job seven", state: "failed", job: false },
      { prompt: "slow six", state: "rendering", job: false },
      { prompt: "job one", state: "generating", job: false },
      { prompt: "done one", state: "done", job: false },
    ]);
    expect(document.querySelector(".suite-rail-counts")?.textContent).toBe("1 generating · 1 queued · 1 still rendering · 1 failed · 1 not sent");
    // The plain "Generating…" row stood in for a job nothing else showed: here the job itself is in History.
    expect(document.querySelector(".suite-rail-inflight")).toBeNull();

    const rowOf = (prompt: string) => [...document.querySelectorAll<HTMLElement>(".suite-rail-row")].find((r) => r.querySelector(".suite-rail-prompt")?.textContent === prompt)!;
    const button = (prompt: string, text: string) => [...rowOf(prompt).querySelectorAll("button")].find((b) => b.textContent === text);
    // An image being made right now cannot be deleted (its job would put it back); one the provider has can.
    expect(rowOf("job one").querySelector(".suite-rail-btn.danger")).toBeNull();
    expect(rowOf("slow six").querySelector(".suite-rail-btn.danger")).not.toBeNull();
    expect(rowOf("job seven").textContent).toContain("Higgsfield generation failed: nsfw");
    expect(rowOf("job ten").textContent).toContain("It was not submitted");

    await act(async () => { button("job two", "Cancel")!.click(); });
    expect(jobsCancel).toHaveBeenCalledWith("job-2");
    await act(async () => { button("job ten", "Retry")!.click(); });
    expect(jobsRetry).toHaveBeenCalledWith("job-3");
    await act(async () => { rowOf("job ten").querySelector<HTMLButtonElement>(".suite-rail-btn.danger")!.click(); });
    expect(jobsDismiss).toHaveBeenCalledWith("job-3");
  });

  it("the canvas tells a job Cascade is still making (nothing to fetch) from one only the provider has (Fetch result)", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const making = entry("g1", "job one", { outputPath: "", pending: { historyId: "h1", prompt: "job one", model: MODEL, at: "2026-12-17T10:01:00.000Z" } });
    const late = entry("r1", "slow six", { outputPath: "", pending: { historyId: "h6", prompt: "slow six", model: MODEL, at: "2026-12-17T09:00:00.000Z" } });
    fakeCascade(sessionWith("", [making, late], "g1"));
    await renderSuite(prodId, [job("job-1", "running", { id: "g1", prompt: "job one" }, { productionId: prodId })]);
    const pane = () => document.querySelector(".suite-canvas-pending")!;
    expect(pane().getAttribute("data-state")).toBe("generating");
    expect(pane().querySelector("button")).toBeNull();
    const row = [...document.querySelectorAll<HTMLButtonElement>(".suite-rail-label")].find((b) => b.textContent?.includes("slow six"))!;
    await act(async () => { row.click(); });
    expect(pane().getAttribute("data-state")).toBe("rendering");
    expect(pane().querySelector("button")?.textContent).toBe("Fetch result");
  });

  it("what a job retried from the queue answers (refused: the provider still has it) is said beside the button", async () => {
    const prodId = `p-queue-${++prodSeq}`;
    const jobsRetry = vi.fn(async () => { throw new Error("Error invoking remote method 'production:jobsRetry': Error: The provider accepted this job and is still rendering it."); });
    fakeCascade(sessionWith("", []), { jobsRetry });
    await renderSuite(prodId, [job("job-3", "interrupted", { id: "q3", prompt: "job ten" }, { productionId: prodId })]);
    const retry = [...document.querySelectorAll<HTMLButtonElement>(".suite-rail-job button")].find((b) => b.textContent === "Retry")!;
    await act(async () => { retry.click(); });
    await flush();
    expect(document.querySelector(".suite-prompt .error-text")?.textContent).toBe("The provider accepted this job and is still rendering it.");
  });
});

describe("suite-queue.ts: the states History shows", () => {
  const pending = { historyId: "h", prompt: "", model: MODEL, at: "2026-12-17T10:00:00.000Z" };
  const entries = [entry("done", "a"), entry("held", "b", { outputPath: "", pending }), entry("dead", "c", { outputPath: "", error: "no" })];

  it("an entry's own state, unless a job for it is in the queue now", () => {
    expect([...suiteEntryStates(entries, [])]).toEqual([["done", "done"], ["held", "rendering"], ["dead", "failed"]]);
    const jobs = [job("j1", "running", { id: "held" }), job("j2", "queued", { id: "dead" }), job("j3", "running", { id: "done" })];
    // A picture that is in is in, whatever the queue says.
    expect([...suiteEntryStates(entries, jobs)]).toEqual([["done", "done"], ["held", "generating"], ["dead", "queued"]]);
    // Ended jobs say nothing about an entry.
    expect(suiteEntryStates(entries, [job("j4", "failed", { id: "held" }), job("j5", "interrupted", { id: "dead" })]).get("held")).toBe("rendering");
  });

  it("a job whose request named no id is its entry's by the provider's id: one row, not two", () => {
    // Kept from before requests carried an id, or sent through another door (the agent's tool).
    const legacy = [job("j1", "running", { prompt: "b" }, { taskId: "h" }), job("j2", "failed", { prompt: "b" }, { taskId: "h" })];
    expect(suiteEntryStates(entries, legacy).get("held")).toBe("generating");
    expect(suiteJobRows(entries, legacy)).toEqual([]);
    // Without the provider's id there is nothing to match on: it is a row of its own.
    expect(suiteJobRows(entries, [job("j3", "failed", { prompt: "b" })]).map((r) => r.job.id)).toEqual(["j3"]);
  });

  it("jobs with no entry are rows of their own: the one being sent, the queue in order, then those that ended unsent", () => {
    const jobs = [
      job("j1", "failed", { id: "gone", prompt: "refused" }, { error: "why" }),
      job("j2", "queued", { id: "q2", prompt: "second" }),
      job("j3", "submitting", { id: "q1", prompt: "first" }),
      job("j4", "queued", { id: "dead", prompt: "a retry of an entry" }), // has an entry: shown on that row
      job("j5", "succeeded", { id: "done" }),
      job("j6", "cancelled", { id: "c" }),
      job("j7", "interrupted", {}, { settings: undefined }), // a job kept from before requests carried an id
    ];
    const rows = suiteJobRows(entries, jobs);
    expect(rows.map((r) => [r.job.id, r.state, r.request.prompt])).toEqual([
      ["j3", "generating", "first"],
      ["j2", "queued", "second"],
      ["j1", "failed", "refused"],
      ["j7", "interrupted", undefined],
    ]);
    const counts = suiteQueueCounts(suiteEntryStates(entries, jobs), rows);
    expect(counts).toEqual({ generating: 1, queued: 2, rendering: 1, failed: 1, interrupted: 1 });
    expect(suiteQueueCountsText(counts)).toBe("1 generating · 2 queued · 1 still rendering · 1 failed · 1 not sent");
    expect(suiteQueueCountsText(suiteQueueCounts(suiteEntryStates([entries[0]!], []), []))).toBe("");
  });

  it("imageSuiteJobs: this production's Image Suite jobs only", () => {
    const jobs = [job("a", "queued", {}, { productionId: "p1" }), job("b", "queued", {}, { productionId: "p2" }), job("c", "running", {}, { productionId: "p1", channel: "production:generateBoard" })];
    expect(imageSuiteJobs(jobs, "p1").map((j) => j.id)).toEqual(["a"]);
    expect(imageSuiteJobs(undefined, "p1")).toEqual([]);
  });

  it("suiteRetryRequest: the failed entry's own prompt, settings, source and estimate, under its id", () => {
    const failed = entry("f1", "darker", { kind: "edit", outputPath: "", error: "no", aspectRatio: "1:1", sourcePath: "out/suite/a.png", refIds: ["r1"], params: { seed: "7" }, quotedCredits: 8 });
    expect(suiteRetryRequest(failed)).toEqual({ id: "f1", kind: "edit", model: MODEL, resolution: "1k", prompt: "darker", aspectRatio: "1:1", sourcePath: "out/suite/a.png", refIds: ["r1"], params: { seed: "7" }, quotedCredits: 8 });
  });
});

describe("the button while a job runs still says what queueing another costs", () => {
  const panel = (draft: { resolution: string; aspectRatio?: string }, submitting: boolean, queued = 0) =>
    createElement(SuitePromptPanel, {
      prod: { meta: { id: "p", name: "T" }, styles: [], references: [], characters: [], products: [], scenes: [] } as any,
      draft: { mode: "generate", prompt: "a gondola", model: MODEL, refIds: [], ...draft } as any,
      onDraftChange: () => {},
      models: MODELS,
      upscaleModelIds: [],
      promptRefs: [],
      schema: null,
      submitting,
      queued,
      error: null,
      providerName: "Higgsfield",
      providerAvailable: true,
      entries: [],
      onSubmit: () => {},
    });
  const submit = () => document.querySelector<HTMLButtonElement>(".prod-edit-go")!;

  it("Image Suite: the running state, the queue's count and the live price, which follows the settings", async () => {
    fakeCascade(sessionWith("", []));
    await act(async () => { root!.render(panel({ resolution: "1k" }, false)); });
    await priced();
    expect(submit().textContent).toBe("Generate4");

    // A job starts: the price is still there at once (not asked for again, not blank meanwhile).
    await act(async () => { root!.render(panel({ resolution: "1k" }, true)); });
    await flush();
    expect(submit().textContent).toBe("Generating… · Queue another4");
    // Said the same way as when idle: the same pill, "About N credits".
    expect(submit().querySelector(".cost-pill")?.getAttribute("title")).toBe("About 4 credits");
    expect(submit().disabled).toBe(false);

    // The resolution is changed while the job runs: the price of the next one changes with it.
    await act(async () => { root!.render(panel({ resolution: "2k" }, true, 2)); });
    await priced();
    expect(submit().textContent).toBe("Generating… (2 queued) · Queue another8");

    await act(async () => { root!.render(panel({ resolution: "2k" }, false)); });
    await flush();
    expect(submit().textContent).toBe("Generate8");
  });

  it("the price on the button and the estimate a job records are one request", () => {
    const draft = { resolution: "2k", aspectRatio: "1:1" as const, params: { seed: "3" } };
    expect(suiteCostRequest(draft, MODEL)).toEqual({ model: MODEL, kind: "image", resolution: "2k", aspectRatio: "1:1", params: { seed: "3" } });
    // No ratio on the draft: the model's own option, else 16:9 (what the job is sent with).
    expect(suiteCostRequest({ resolution: "1k", params: { aspect_ratio: "9:16" } }, MODEL)?.aspectRatio).toBe("9:16");
    expect(suiteCostRequest({ resolution: "1k" }, MODEL)?.aspectRatio).toBe("16:9");
    // A model with no live quote shows none, running or not.
    expect(suiteCostRequest(draft, "openart:x")).toBeNull();
  });

  it("GenButtonLabel: idle is the surface's own word and the price; running keeps the price", async () => {
    fakeCascade(sessionWith("", []));
    const req: GenerationCostRequest = { model: MODEL, kind: "image", resolution: "1k", aspectRatio: "16:9" };
    const label = (running: boolean, pending: number, idle: string) => createElement("button", { id: "b" }, createElement(GenButtonLabel, { status: { running, pending }, idle, req }));
    const text = () => document.querySelector("#b")!.textContent;
    await act(async () => { root!.render(label(false, 0, "Upscale")); });
    await priced();
    expect(text()).toBe("Upscale4");
    await act(async () => { root!.render(label(true, 0, "Upscale")); });
    await flush();
    expect(text()).toBe("Generating… · Queue another4");
    await act(async () => { root!.render(label(true, 3, "Upscale")); });
    await flush();
    expect(text()).toBe("Generating… (3 queued) · Queue another4");
    // A surface with no quote (the model has none): the state alone, as before.
    await act(async () => { root!.render(createElement("button", { id: "b" }, createElement(GenButtonLabel, { status: { running: true, pending: 1 }, idle: "Generate", req: null }))); });
    await flush();
    expect(text()).toBe("Generating… (1 queued) · Queue another");
  });

  it("the storyboard's Submit frame keeps its price while the frame generates", async () => {
    fakeCascade(sessionWith("", []));
    const side = (submitting: boolean, queued: number) =>
      createElement(PromptSidePanel, {
        shotNumber: "0100",
        value: "a frame",
        includeBrand: false,
        styles: [],
        styleValue: "",
        references: [],
        onChange: () => {},
        onToggleBrand: () => {},
        onStyleChange: () => {},
        onSubmit: () => {},
        submitting,
        queued,
        submitSuffix: createElement("span", { className: "cost-pill" }, "6"),
      } as any);
    const submit2 = () => document.querySelector<HTMLButtonElement>(".prod-prompt-submit")!;
    await act(async () => { root!.render(side(false, 0)); });
    expect(submit2().textContent).toBe("Submit frame6");
    await act(async () => { root!.render(side(true, 1)); });
    expect(submit2().textContent).toBe("Generating… (1 queued) · Queue another6");
  });
});
