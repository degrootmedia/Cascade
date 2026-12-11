/**
 * Find lost generations (the dialog in the node graph): the providers' recent
 * jobs this project has no take of, and adding one to a node of the open
 * shot. Main's side (the list, the row, the landing, the previews) is in
 * lost-generations.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as fs from "node:fs";
import * as path from "node:path";
import type { LostGeneration, LostGenerationsResult } from "../src/shared/ipc.js";
import { LostGenerationsModal, lostJobMeta, lostTargetsFor, type LostTarget } from "../src/renderer/src/components/graph/lost-generations-modal.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const AT = "2026-12-09T10:00:00.000Z";
const job = (jobId: string, over: Partial<LostGeneration> = {}): LostGeneration => ({
  jobId, media: "image", status: "finished", createdAt: AT, prompt: `prompt of ${jobId}`,
  model: "higgsfield-cli:nano_banana_3", modelName: "Nano Banana 3", resolution: "2k", url: `https://cdn.example/${jobId}.png`,
  ...over,
});
const label = (id: string, rx: RegExp): string => { const m = rx.exec(id); return m ? `#${Number(m[1]) + 1}` : ""; };
const TARGETS = lostTargetsFor({
  editNodeIds: ["edit0", "edit1"],
  videoNodeIds: ["vid0", "vid1"],
  editLabel: (id) => label(id, /^edit(\d+)$/),
  videoLabel: (id) => ` ${label(id, /^vid(\d+)$/)}`,
});

describe("lostTargetsFor: the nodes a found job can go on", () => {
  it("pictures go on the image node or an edit node; clips on a video node", () => {
    expect(TARGETS.map((t) => [t.media, t.label, t.target])).toEqual([
      ["image", "Image generation", { kind: "imagegen" }],
      ["image", "Edit image #1", { kind: "editgen", nodeId: "edit0" }],
      ["image", "Edit image #2", { kind: "editgen", nodeId: "edit1" }],
      ["video", "Video generation #1", { kind: "videoNode", nodeId: "vid0" }],
      ["video", "Video generation #2", { kind: "videoNode", nodeId: "vid1" }],
    ]);
    expect(new Set(TARGETS.map((t) => t.key)).size).toBe(TARGETS.length);
  });

  it("a shot with no video node yet still takes a clip, on its first video node", () => {
    const targets = lostTargetsFor({ editNodeIds: [], videoNodeIds: [], editLabel: () => "", videoLabel: () => "" });
    expect(targets.filter((t) => t.media === "video").map((t) => t.target)).toEqual([{ kind: "videoNode", nodeId: "vid0" }]);
    expect(targets.filter((t) => t.media === "image").map((t) => t.target)).toEqual([{ kind: "imagegen" }]);
  });
});

describe("lostJobMeta", () => {
  const now = Date.parse(AT) + 3 * 60 * 60 * 1000;
  it("names the model as the provider shows it, the settings and the age", () => {
    expect(lostJobMeta(job("a"), now)).toBe("Nano Banana 3 · 2k · 3 h ago");
    expect(lostJobMeta(job("b", { media: "video", modelName: undefined, model: "higgsfield-cli:magi_2", resolution: "1080p", durationSec: 6 }), now))
      .toBe("magi_2 · 1080p · 6 s · 3 h ago");
  });
});

describe("the dialog", () => {
  let host: HTMLElement;
  let root: Root;
  let thumbsAsked: string[];
  let lookups: number;
  let answer: () => Promise<LostGenerationsResult>;
  const cascade = (): Record<string, unknown> => ((globalThis as Record<string, unknown>).window as Record<string, unknown>).cascade as Record<string, unknown>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    thumbsAsked = [];
    lookups = 0;
    ((globalThis as Record<string, unknown>).window as Record<string, unknown>).cascade = {
      lostGenerations: async () => { lookups++; return answer(); },
      lostGenerationThumb: async (_prodId: string, jobId: string) => { thumbsAsked.push(jobId); return "data:image/webp;base64,AAAA"; },
    };
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

  const tick = () => new Promise((r) => setTimeout(r, 0));
  const render = (onAdd: (job: LostGeneration, target: LostTarget) => Promise<void> = async () => {}, onClose: () => void = () => {}) => act(async () => {
    root.render(createElement(LostGenerationsModal, { prodId: "p1", shotLabel: "Shot 0100", targets: TARGETS, onAdd, onClose }));
    await tick();
    await tick();
  });
  // The dialog is portaled to the body.
  const dialog = () => document.body.querySelector<HTMLElement>(".prod-lost")!;
  const tiles = () => [...dialog().querySelectorAll<HTMLButtonElement>(".prod-lost-tile")];
  const button = (text: string) => [...dialog().querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  const click = (el: Element | null | undefined) => act(async () => { (el as HTMLButtonElement).click(); await tick(); await tick(); });

  const twoProviders = (): LostGenerationsResult => ({
    providers: [
      {
        provider: "higgsfield-cli", name: "Higgsfield",
        jobs: [job("pic-1", { thumbUrl: "https://cdn.example/pic-1_min.webp" }), job("clip-1", { media: "video", modelName: "Magi 2", durationSec: 6 })],
        rendering: [job("clip-2", { media: "video", status: "rendering", url: undefined })],
      },
      { provider: "openart-cli", name: "OpenArt", unavailable: "Cascade cannot read OpenArt's list of recent generations yet.", jobs: [], rendering: [] },
    ],
  });

  it("lists each provider's jobs, says why a provider has none to show, and asks main for the previews", async () => {
    answer = async () => twoProviders();
    await render();
    const sections = [...dialog().querySelectorAll<HTMLElement>(".prod-lost-provider")];
    expect(sections.map((s) => s.querySelector("h4")?.textContent)).toEqual(["Higgsfield", "OpenArt"]);
    expect(tiles().map((t) => t.dataset.jobId)).toEqual(["pic-1", "clip-1", "clip-2"]);
    expect(sections[0].textContent).toContain("Still rendering at Higgsfield, not tracked by this project");
    expect(sections[1].querySelector(".prod-lost-unavailable")?.textContent).toBe("Cascade cannot read OpenArt's list of recent generations yet.");
    // A provider that could not be asked is not said to have nothing lost.
    expect(sections[1].querySelector(".prod-lost-none")).toBeNull();
    expect(dialog().querySelector(".prod-graph-history-count")?.textContent).toBe("3 not in this project");
    // Only a job with a preview is asked for; its picture comes from main, never from the provider's address.
    expect(thumbsAsked).toEqual(["pic-1"]);
    expect(tiles()[0].querySelector("img")?.getAttribute("src")).toBe("data:image/webp;base64,AAAA");
    expect(dialog().innerHTML).not.toContain("cdn.example");
  });

  it("nothing can be added until a job is picked; a picture offers picture nodes, a clip video nodes", async () => {
    answer = async () => twoProviders();
    await render();
    expect(button("Add to node")).toBeUndefined();
    expect(dialog().querySelector("select")).toBeNull();

    await click(tiles()[0]);
    expect([...dialog().querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Image generation", "Edit image #1", "Edit image #2"]);
    expect(button("Add to node")).toBeDefined();

    await click(tiles()[1]);
    expect([...dialog().querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Video generation #1", "Video generation #2"]);
  });

  it("adds the picked job to the chosen node, then takes it off the list", async () => {
    answer = async () => twoProviders();
    const added: Array<[string, unknown]> = [];
    await render(async (j, t) => { added.push([j.jobId, t.target]); });
    await click(tiles()[0]);
    const select = dialog().querySelector("select")!;
    await act(async () => {
      select.value = "editgen:edit1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await tick();
    });
    await click(button("Add to node"));
    expect(added).toEqual([["pic-1", { kind: "editgen", nodeId: "edit1" }]]);
    expect(tiles().map((t) => t.dataset.jobId)).toEqual(["clip-1", "clip-2"]);
    expect(dialog().querySelector(".prod-lost-notice")?.textContent).toBe("Added to Edit image #2 of Shot 0100.");
    expect(button("Add to node")).toBeUndefined();
  });

  it("a job still rendering is tracked, and the dialog says it lands when it is done", async () => {
    answer = async () => twoProviders();
    const added: string[] = [];
    await render(async (j) => { added.push(j.jobId); });
    await click(tiles()[2]);
    await click(button("Track it"));
    expect(added).toEqual(["clip-2"]);
    expect(dialog().querySelector(".prod-lost-notice")?.textContent).toContain("It is still rendering. Cascade tracks it now");
  });

  it("an add that is refused says why and keeps the job listed", async () => {
    answer = async () => twoProviders();
    await render(async () => { throw new Error("Error invoking remote method 'production:addLostGeneration': Error: That generation is already in this project."); });
    await click(tiles()[0]);
    await click(button("Add to node"));
    expect(dialog().querySelector(".prod-lost-problem")?.textContent).toBe("That generation is already in this project.");
    expect(tiles().map((t) => t.dataset.jobId)).toEqual(["pic-1", "clip-1", "clip-2"]);
    expect(button("Add to node")).toBeDefined();
  });

  it("a provider with nothing lost says so; a lookup that fails says why; Look again asks again", async () => {
    answer = async () => ({ providers: [{ provider: "higgsfield-cli", name: "Higgsfield", jobs: [], rendering: [] }] });
    await render();
    expect(dialog().querySelector(".prod-lost-none")?.textContent).toBe("Every recent generation at Higgsfield is in this project already.");
    expect(lookups).toBe(1);

    answer = async () => { throw new Error("Production not found."); };
    await click(button("Look again"));
    expect(lookups).toBe(2);
    expect(dialog().querySelector(".prod-lost-problem")?.textContent).toBe("Production not found.");
  });

  it("a job whose row was stopped or ended as failed says so", async () => {
    answer = async () => ({
      providers: [{
        provider: "higgsfield-cli", name: "Higgsfield", rendering: [],
        jobs: [
          job("stopped-1", { row: { id: "r1", shotId: "s1", state: "stopped" } }),
          job("failed-1", { row: { id: "r2", shotId: "s1", state: "failed" } }),
        ],
      }],
    });
    await render();
    expect(tiles()[0].textContent).toContain("You stopped tracking this one earlier.");
    expect(tiles()[1].textContent).toContain("An earlier check ended this one as failed.");
  });

  it("Close and Escape close it", async () => {
    answer = async () => twoProviders();
    let closed = 0;
    await render(undefined, () => { closed++; });
    await click(button("Close"));
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(closed).toBe(2);
  });
});

describe("the node graph offers the dialog", () => {
  const read = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), "utf8").replace(/\r\n/g, "\n");
  const graph = read("../src/renderer/src/components/NodeGraphModal.tsx");
  const workspace = read("../src/renderer/src/components/ProductionWorkspace.tsx");

  it("a header button opens it, only on a canvas that can add to a shot and is not read-only", () => {
    const at = graph.indexOf("Find lost generations\n");
    expect(at, "the button's words").toBeGreaterThan(0);
    const before = graph.slice(graph.lastIndexOf("{!readOnly && (", at), at);
    expect(before).toContain("{onAddLostGeneration && (");
    expect(before).toContain("onClick={() => setLostOpen(true)}");
    expect(graph).toContain("{lostOpen && onAddLostGeneration && (");
    expect(graph).toContain("onAdd={(job, target) => onAddLostGeneration(job, target.target)}");
  });

  it("the workspace gives it to a shot's own canvas and applies main's answer", () => {
    expect(workspace).toContain("onAddLostGeneration={graphShotId ? (job, target) => addLostGeneration(graphShotId, job, target) : undefined}");
    // Once: the sequence canvas has no node of a shot to add to.
    expect(workspace.split("onAddLostGeneration=")).toHaveLength(2);
    const fn = workspace.slice(workspace.indexOf("async function addLostGeneration("), workspace.indexOf("async function acknowledgeGenerationRows("));
    expect(fn).toContain("await window.cascade.addLostGeneration(prodId, shotId, job, target)");
    expect(fn).toContain("applySnapshot(next)");
  });
});
