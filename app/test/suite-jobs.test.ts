// @vitest-environment jsdom
/**
 * A suite's own work in Generations (tasks/todo.md, B1 "Background work is visible"):
 *  - main enters a Mograph request or export and a 3D request in the job ledger as it starts, and ends it with how it
 *    ended (done, failed with its error, stopped); Stop in Generations stops the work itself, once;
 *  - Generations names their suite, offers Stop (not a provider's Cancel), and a row opens the suite (Mograph: the
 *    video, on the tab that shows the job);
 *  - the suites with work running get a dot on their nav buttons, from the same jobs.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJobLedger } from "../src/main/jobs.js";
import { createSuiteJobs, requestWords } from "../src/main/suite-jobs.js";
import { jobLabel, type JobRecord } from "../src/shared/ipc.js";
import { isSuiteWork, jobMediaType, jobMediaTypeLabel, jobSuite, suitesWorking } from "../src/renderer/src/components/production/queue-format.js";
import { QueuePanel } from "../src/renderer/src/components/production/QueuePanel.js";

const setup = () => {
  const ledger = createJobLedger({ now: () => "2026-12-07T10:00:00.000Z" });
  return { ledger, track: createSuiteJobs(ledger), jobs: () => ledger.snapshot("prod-1").jobs };
};

describe("createSuiteJobs (main)", () => {
  it("enters the work as running, with its words, video and model; progress shows; end() makes it done", () => {
    const { ledger, track, jobs } = setup();
    const job = track({ productionId: "prod-1", kind: "mographExport", label: "Opening titles (draft)", itemId: "mv-1", model: "m", stop: () => {} });
    expect(jobs()).toEqual([expect.objectContaining({ kind: "mographExport", state: "running", label: "Opening titles (draft)", itemId: "mv-1", model: "m", origin: "ui" })]);
    job.progress(47.6);
    expect(jobs()[0].progress).toBe(48);
    // An export reports every frame: the ledger (saved on each change) hears only a new percent.
    let changes = 0;
    const off = ledger.subscribe(() => changes++);
    job.progress(47.9);
    job.progress(48.2);
    job.progress(48.6);
    off();
    expect([changes, jobs()[0].progress]).toEqual([1, 49]);
    job.end();
    expect(jobs()[0].state).toBe("succeeded");
    job.end({ error: "late" });
    expect(jobs()[0].state).toBe("succeeded");
  });

  it("a failure keeps its error; a stop is cancelled", () => {
    const { track, jobs } = setup();
    track({ productionId: "prod-1", kind: "mograph", label: "a", stop: () => {} }).end({ error: "The model is not available." });
    track({ productionId: "prod-1", kind: "model3d", label: "b", stop: () => {} }).end({ stopped: true });
    expect(jobs().map((j) => [j.label, j.state, j.error ?? null])).toEqual([
      ["a", "failed", "The model is not available."],
      ["b", "cancelled", null],
    ]);
  });

  it("Stop in Generations stops the work itself, once, and its end afterwards changes nothing", () => {
    const { ledger, track, jobs } = setup();
    const stop = vi.fn();
    const job = track({ productionId: "prod-1", kind: "mograph", label: "a", stop });
    const other = track({ productionId: "prod-1", kind: "model3d", label: "b", stop: () => {} });
    ledger.cancel(jobs()[0].id);
    expect(stop).toHaveBeenCalledTimes(1);
    other.end();
    expect(stop).toHaveBeenCalledTimes(1);
    job.end({ stopped: true });
    expect(jobs().map((j) => j.state)).toEqual(["cancelled", "succeeded"]);
  });

  it("names a request by its words, tags as their names, cut short", () => {
    expect(requestWords("Animate  @[Logo] in\nfrom the left")).toBe("Animate Logo in from the left");
    expect(requestWords("x".repeat(80))).toBe(`${"x".repeat(59)}…`);
    // Cut by characters: an emoji at the cut is whole or gone, never half.
    expect(requestWords(`${"x".repeat(58)}🎬🎬🎬`)).toBe(`${"x".repeat(58)}🎬…`);
    expect(jobLabel("mograph")).toBe("Mograph Suite request");
  });
});

const job = (kind: JobRecord["kind"], state: JobRecord["state"], extra: Partial<JobRecord> = {}): JobRecord => ({ id: `${kind}-${state}`, productionId: "p", kind, state, label: "Opening titles: Animate Logo in", startedAt: "2026-12-07T10:00:00.000Z", ...extra });

describe("Generations and the nav (renderer)", () => {
  it("knows each suite's jobs, and which suites are working", () => {
    expect([jobSuite("suite"), jobSuite("mograph"), jobSuite("mographExport"), jobSuite("model3d"), jobSuite("videoNode")]).toEqual(["image", "mograph", "mograph", "model3d", null]);
    expect([isSuiteWork("mograph"), isSuiteWork("suite"), isSuiteWork("videoNode")]).toEqual([true, false, false]);
    expect([...suitesWorking([job("mograph", "running"), job("model3d", "succeeded"), job("suite", "queued"), job("videoNode", "running")])].sort()).toEqual(["image", "mograph"]);
    expect([jobMediaTypeLabel("mograph"), jobMediaTypeLabel("mographExport"), jobMediaTypeLabel("model3d")]).toEqual(["Mograph Suite", "Mograph Suite · MP4", "3D Suite"]);
    expect([jobMediaType("mograph"), jobMediaType("mographExport"), jobMediaType("model3d")]).toEqual(["text", "video", "text"]);
  });

  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '<div id="host"></div>';
    host = document.getElementById("host")!;
    root = createRoot(host);
  });
  afterEach(() => act(() => root.unmount()));

  it("a suite's running work offers Stop, which stops it; a stopped one has no provider note; the row opens it", async () => {
    const jobsCancel = vi.fn(async () => true);
    (window as unknown as { cascade: unknown }).cascade = { jobsCancel, jobsDismiss: async () => true, jobsRetry: async () => true };
    const onOpenJob = vi.fn();
    const running = job("mograph", "running", { model: "claude-sonnet-5" });
    const stopped = job("model3d", "cancelled", { label: "A brass lamp" });
    await act(async () => root.render(createElement(QueuePanel, { jobs: [running, stopped], describeTarget: (j: JobRecord) => j.label, onOpenJob, onClose: () => {} })));
    const rows = [...host.querySelectorAll(".prod-queue-row")];
    expect(rows[0].querySelector(".prod-queue-row-label")!.textContent).toBe("Opening titles: Animate Logo in");
    expect(rows[0].querySelector(".prod-queue-row-meta")!.textContent).toContain("Mograph Suite");
    const stop = [...rows[0].querySelectorAll("button")].find((b) => b.textContent === "Stop")!;
    await act(async () => stop.click());
    expect(jobsCancel).toHaveBeenCalledWith("mograph-running");
    expect(rows[1].querySelector(".prod-queue-row-note")).toBeNull();
    await act(async () => (rows[0].querySelector(".prod-queue-row-open") as HTMLElement).click());
    expect(onOpenJob).toHaveBeenCalledWith(running);
  });
});
