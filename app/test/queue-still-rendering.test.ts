/**
 * A queue job whose wait ran out did not fail while the provider still has it.
 *
 * The job ends as "failed" (or "interrupted") in the queue, but its row in the
 * generation log is still `rendering`. The queue then reads "Rendering at
 * <provider>", offers Fetch and Stop tracking, and never Retry: sending the
 * job again would pay for it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GenerationRow, GenerationSnapshot, JobRecord } from "../src/shared/ipc.js";
import { jobStillRendering, queueFooterText, unseenProblemIds } from "../src/renderer/src/components/production/queue-format.js";
import { QueuePanel } from "../src/renderer/src/components/production/QueuePanel.js";

const job = (id: string, state: JobRecord["state"], extra: Partial<JobRecord> = {}): JobRecord => ({
  id, productionId: "p1", shotId: "s1", kind: "videoNode", state, label: "Generating a video (node graph)",
  startedAt: "2026-12-07T10:00:00.000Z", finishedAt: "2026-12-07T10:20:00.000Z",
  channel: "production:generateVideoNode", model: "higgsfield-cli:seedance", ...extra,
});
const row = (id: string, jobId: string, extra: Record<string, unknown> = {}): GenerationRow => ({
  id, shotId: "s1", media: "video", state: "rendering", at: "2026-12-07T10:00:05.000Z",
  receipt: { historyId: jobId, prompt: "A slow push in", model: "higgsfield-cli:seedance", at: "2026-12-07T10:00:05.000Z" },
  ...extra,
} as never);
const log = (rows: GenerationRow[]): GenerationSnapshot => ({ productionId: "p1", rows, waiting: [] });

describe("jobStillRendering", () => {
  const snapshot = log([row("r1", "task-1"), row("r2", "task-2", { state: "failed", note: "Rejected." }), row("r3", "task-3", { state: "landed" })]);

  it("names the row of a job that ended while the provider is still making it", () => {
    expect(jobStillRendering(job("a", "failed", { taskId: "task-1" }), snapshot)?.id).toBe("r1");
    expect(jobStillRendering(job("a", "interrupted", { taskId: "task-1" }), snapshot)?.id).toBe("r1");
  });

  it("is nothing for a job that really ended, has no provider job, or is still running", () => {
    expect(jobStillRendering(job("a", "failed", { taskId: "task-2" }), snapshot)).toBeUndefined();
    expect(jobStillRendering(job("a", "failed", { taskId: "task-3" }), snapshot)).toBeUndefined();
    expect(jobStillRendering(job("a", "failed", { taskId: "task-unknown" }), snapshot)).toBeUndefined();
    expect(jobStillRendering(job("a", "failed"), snapshot)).toBeUndefined();
    expect(jobStillRendering(job("a", "running", { taskId: "task-1" }), snapshot)).toBeUndefined();
    expect(jobStillRendering(job("a", "succeeded", { taskId: "task-1" }), snapshot)).toBeUndefined();
    expect(jobStillRendering(job("a", "failed", { taskId: "task-1" }), null)).toBeUndefined();
  });

  it("the footer counts it as still rendering, not as failed", () => {
    const jobs = [job("a", "failed", { taskId: "task-1" }), job("b", "failed", { taskId: "task-2" }), job("c", "succeeded")];
    expect(queueFooterText(jobs)).toBe("2 failed, 1 done");
    expect(queueFooterText(jobs, new Set(["a"]))).toBe("1 still rendering, 1 failed, 1 done");
  });

  it("the header button's warning dot is for jobs that failed, not for one still rendering", () => {
    const jobs = [job("a", "failed", { taskId: "task-1" }), job("b", "failed", { taskId: "task-2" }), job("c", "interrupted")];
    // Without the log every ended job is a problem (as before the log).
    expect(unseenProblemIds(jobs, new Set())).toEqual(["a", "b", "c"]);
    expect(unseenProblemIds(jobs, new Set(), snapshot)).toEqual(["b", "c"]);
    expect(unseenProblemIds(jobs, new Set(["b"]), snapshot)).toEqual(["c"]);
    // Once the provider says it failed, it is a problem again.
    expect(unseenProblemIds([job("a", "failed", { taskId: "task-2" })], new Set(), snapshot)).toEqual(["a"]);
  });
});

describe("the queue row of a job the provider is still making", () => {
  let host: HTMLElement;
  let root: Root;
  const api = {
    jobsCancel: vi.fn(async () => true),
    jobsDismiss: vi.fn(async () => true),
    jobsRetry: vi.fn(async () => true),
    recheckGeneration: vi.fn(async () => ({})),
    stopGeneration: vi.fn(async () => log([])),
  };
  const render = (jobs: JobRecord[], generations: GenerationSnapshot | null) =>
    act(async () => root.render(createElement(QueuePanel, { jobs, generations, describeTarget: () => "Shot 0100 · Video node", onOpenJob: () => {}, onClose: () => {} })));
  const rows = () => [...host.querySelectorAll<HTMLElement>(".prod-queue-row")];
  const buttons = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>(".prod-queue-row-actions button")];
  const named = (el: HTMLElement, label: string) => buttons(el).find((b) => b.textContent?.trim() === label);

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    (window as unknown as { cascade: unknown }).cascade = api;
    document.body.innerHTML = '<div id="host"></div>';
    host = document.getElementById("host")!;
    root = createRoot(host);
  });
  afterEach(() => act(() => root.unmount()));

  it("reads Rendering at Higgsfield, with Fetch and Stop tracking and no Retry", async () => {
    const waitRanOut = job("a", "failed", { taskId: "task-1", error: "Timed out waiting for the video." });
    await render([waitRanOut], log([row("r1", "task-1", { note: "The clip would not download." })]));
    const [el] = rows();
    expect(el.classList.contains("prod-queue-row--rendering")).toBe(true);
    expect(el.classList.contains("prod-queue-row--failed")).toBe(false);
    expect(el.querySelector(".prod-queue-row-state")!.textContent).toBe("Rendering at Higgsfield");
    // The wait's own error is not shown as a failure; the last check's words are.
    expect(el.querySelector(".prod-queue-row-error")).toBeNull();
    expect(el.querySelector(".prod-queue-row-note")!.textContent).toContain("Higgsfield is still making this");
    expect(el.querySelector(".prod-queue-row-note")!.textContent).toContain("The clip would not download.");
    expect(buttons(el).map((b) => b.textContent?.trim())).toEqual(["Fetch", "Stop tracking", "Dismiss"]);
    expect(named(el, "Retry")).toBeUndefined();
    expect(host.querySelector(".prod-queue-footer span")!.textContent).toBe("1 still rendering");
  });

  it("names OpenArt for a job sent there", async () => {
    await render([job("a", "interrupted", { taskId: "task-1", model: "seedance-2" })], log([row("r1", "task-1", { receipt: { historyId: "task-1", prompt: "", model: "seedance-2", at: "" } })]));
    expect(rows()[0].querySelector(".prod-queue-row-state")!.textContent).toBe("Rendering at OpenArt");
  });

  it("Fetch asks for that job's own row; Stop tracking stops the row, then takes the job off the queue", async () => {
    await render([job("a", "failed", { taskId: "task-1" })], log([row("r1", "task-1")]));
    await act(async () => named(rows()[0], "Fetch")!.click());
    expect(api.recheckGeneration).toHaveBeenCalledTimes(1);
    expect(api.recheckGeneration).toHaveBeenCalledWith("p1", "r1");
    expect(api.jobsRetry).not.toHaveBeenCalled();

    await act(async () => named(rows()[0], "Stop tracking")!.click());
    expect(api.stopGeneration).toHaveBeenCalledWith("p1", "r1");
    expect(api.jobsDismiss).toHaveBeenCalledWith("a");
    expect(api.stopGeneration.mock.invocationCallOrder[0]).toBeLessThan(api.jobsDismiss.mock.invocationCallOrder[0]);
  });

  it("shows Fetching while the provider is asked, one click at a time", async () => {
    let answer: () => void = () => {};
    api.recheckGeneration.mockImplementationOnce(() => new Promise((r) => { answer = () => r({}); }));
    await render([job("a", "failed", { taskId: "task-1" })], log([row("r1", "task-1")]));
    await act(async () => named(rows()[0], "Fetch")!.click());
    const busy = named(rows()[0], "Fetching…")!;
    expect(busy.disabled).toBe(true);
    await act(async () => { answer(); });
    expect(named(rows()[0], "Fetch")!.disabled).toBe(false);
  });

  it("a job that really failed keeps Failed and Retry; the provider's words replace the wait's", async () => {
    const plain = job("plain", "failed", { error: "No model picked." });
    const dead = job("dead", "failed", { taskId: "task-2", error: "Timed out waiting for the video.", startedAt: "2026-12-07T09:00:00.000Z" });
    await render([plain, dead], log([row("r2", "task-2", { state: "failed", note: "Higgsfield said the job failed: content policy.", checkedAt: "2026-12-07T11:00:00.000Z" })]));
    const [first, second] = rows();
    for (const el of [first, second]) {
      expect(el.classList.contains("prod-queue-row--failed")).toBe(true);
      expect(el.querySelector(".prod-queue-row-state")!.textContent).toBe("Failed");
      expect(buttons(el).map((b) => b.textContent?.trim())).toEqual(["Retry", "Dismiss"]);
    }
    expect(first.querySelector(".prod-queue-row-error")!.textContent).toBe("No model picked.");
    expect(second.querySelector(".prod-queue-row-error")!.textContent).toBe("Higgsfield said the job failed: content policy.");
    expect(host.querySelector(".prod-queue-footer span")!.textContent).toBe("2 failed");
  });

  it("without the generation log a failed job is a failed job", async () => {
    await render([job("a", "failed", { taskId: "task-1", error: "Timed out waiting for the video." })], null);
    expect(rows()[0].querySelector(".prod-queue-row-state")!.textContent).toBe("Failed");
    expect(named(rows()[0], "Retry")).toBeDefined();
    expect(named(rows()[0], "Fetch")).toBeUndefined();
  });
});
