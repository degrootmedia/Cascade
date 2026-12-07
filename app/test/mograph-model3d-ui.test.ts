// @vitest-environment jsdom
/**
 * The Mograph chat while the 3D Assistant works for its request (2026-12-06): the status row says what it is doing
 * ("3D Assistant · Tripo: text to model job running") and clears when the request ends; the cost line counts the
 * Tripo jobs in the 3D tab's words. The workspace with its real project hook and panels; main is a stand-in.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costOf, model3dState } from "../src/main/mograph/session.js";
import type { Model3dModel } from "../src/shared/model3d.js";
import { makeMographTools, newGenerationState, type Model3dToolHost, type MographToolHost } from "../src/main/mograph/tools.js";
import { starterSpec } from "../src/shared/mograph/spec.js";
import { formatCost, type GenerationCost, type MographAsset, type MographEvent, type MographEventIpc, type MographProjectView } from "../src/shared/mograph/types.js";
import { emptyTally } from "../src/shared/usage.js";
import { MographWorkspace } from "../src/renderer/src/mograph/MographWorkspace.js";

vi.mock("../src/renderer/src/mograph/StageView.js", () => ({ StageView: () => null }));

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;

const view = (over: Partial<MographProjectView> = {}): MographProjectView => ({ id: "p1", title: "Cave", updatedAt: "", rev: 1, spec: starterSpec("Cave"), versions: [], display: [], costs: [], exports: [], assets: [], assetBase: "asset://p1/", busy: false, storyboard: null, storyboardNeeded: false, useBrand: true, ...over });

let host: HTMLElement;
let root: Root;
let listeners: Array<(e: MographEventIpc) => void>;
let current: MographProjectView;

beforeEach(() => {
  listeners = [];
  (window as unknown as { cascade: unknown }).cascade = {
    listMographs: async () => [{ id: current.id, title: current.title, updatedAt: "" }],
    openMograph: async () => current,
    createMograph: async () => current,
    onMographEvent: (fn: (e: MographEventIpc) => void) => {
      listeners.push(fn);
      return () => void (listeners = listeners.filter((l) => l !== fn));
    },
    stopMograph: () => {},
  };
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

async function mount(v: MographProjectView): Promise<void> {
  current = v;
  await act(async () => root.render(createElement(MographWorkspace, { productionId: "prod-1", active: true, model: "test" })));
  await vi.waitFor(() => expect(host.querySelector('[data-testid="mograph-root"]')).not.toBeNull());
}
const emit = (event: MographEvent): Promise<void> => act(async () => listeners.forEach((l) => l({ projectId: "p1", event })));
const progress = (): string | null => host.querySelector('[data-testid="mograph-progress"]')?.textContent ?? null;

describe("the 3D Assistant working for a Mograph request", () => {
  it("the status row says what it is doing, and clears when the request ends", async () => {
    await mount(view({ busy: true }));
    expect(progress()).toBeNull();
    await emit({ type: "progress", text: "3D Assistant · Tripo: text to model job running" });
    expect(progress()).toBe("3D Assistant · Tripo: text to model job running");
    await emit({ type: "progress", text: null });
    expect(progress()).toBeNull();
    await emit({ type: "progress", text: "3D Assistant · Starting" });
    await emit({ type: "busy", busy: false });
    expect(progress()).toBeNull();
  });

  it("a project reopened while the 3D Assistant works for it shows the line it is on (2026-12-06, found by review)", async () => {
    await mount(view({ busy: true, progress: "3D Assistant · Tripo: rig model job running" }));
    expect(progress()).toBe("3D Assistant · Tripo: rig model job running");
    await emit({ type: "busy", busy: false });
    expect(progress()).toBeNull();
  });

  it("the project state says who builds, whether Tripo can be used, and the gallery's models with a .glb", () => {
    const glb = (stem: string, made?: Model3dModel["made"]): Model3dModel => ({ stem, files: [{ name: `${stem}.glb`, ext: "glb", bytes: 1, mtimeMs: 1 }], preview: null, mtimeMs: 1, ...(made ? { made } : {}) });
    const pictures: Model3dModel = { stem: "fox", files: [{ name: "fox-front.png", ext: "png", bytes: 1, mtimeMs: 1 }], preview: "fox-front.png", mtimeMs: 1 };
    const gallery = [glb("chest", { by: "tripo", op: "text_to_model", for: { projectId: "p1", projectName: "Cave" } }), pictures, glb("valve", { by: "forma" }), glb("old")];
    expect(model3dState({ mode: "forma", tripo: true }, gallery, "p1")).toBe(
      "3D Suite (model3d_make): 3D Suite's toggle is on Forma, so Forma builds new shapes; Tripo Studio is signed in (textures, rigging, animation, or a model the user asks Tripo for). 3D gallery (mograph_add_model), newest first: chest (Tripo (text to model), made for this video), valve (Forma), old."
    );
    expect(model3dState({ mode: "forma", tripo: false }, [], "p1")).toContain('Tripo Studio is not signed in, so no textures, rigging or Tripo models (3D Suite\'s "Sign in to Tripo" button). 3D gallery (mograph_add_model), newest first: empty.');
    expect(model3dState({ mode: "tripo", tripo: true }, [], "p1")).toContain("3D Suite's toggle is on Tripo, so Tripo Studio makes it.");
    expect(model3dState({ mode: "tripo", tripo: false }, [], "p1")).toContain('but Tripo Studio is not signed in (3D Suite\'s "Sign in to Tripo" button): ask for engine "forma" or tell the user.');
  });

  it("the cost line counts the Tripo jobs in the 3D tab's words, in main's line and the page's", async () => {
    const usage = { ...emptyTally(), calls: 4, input: 4000, output: 400, costUsd: 0.12, hasCost: true };
    const cost = costOf(usage, { ...newGenerationState(), tripoJobs: 2 }, "openrouter", "m");
    expect(cost.tripoJobs).toBe(2);
    expect(formatCost(cost)).toMatch(/^\$0\.12 · 2 Tripo jobs \(Tripo Studio credits\) · 4,000 tokens in/);
    expect(formatCost(costOf(usage, newGenerationState(), "openrouter", "m"))).not.toContain("Tripo");
    await mount(view({ costs: [cost satisfies GenerationCost], display: [{ kind: "user", text: "A chest." }] }));
    // Short in the status line under the composer; the whole line on hover.
    const line = host.querySelector('[data-testid="mograph-cost"]')!;
    expect(line.textContent).toBe("Last request: $0.12 · 2 Tripo jobs (Tripo Studio credits)");
    expect(line.getAttribute("title")).toBe("$0.12 · 2 Tripo jobs (Tripo Studio credits) · 4,000 tokens in, 400 out · 4 model calls · 0 of 3 fix passes · m via openrouter");
  });
});

/** model3d_make with the 3D Assistant stood in for: what it adds to the project, and what it refuses before it asks. */
describe("model3d_make, called directly (2026-12-06, found by review)", () => {
  const glb = (stem: string, at: number): Model3dModel => ({ stem, files: [{ name: `${stem}.glb`, ext: "glb", bytes: 1, mtimeMs: at }], preview: null, mtimeMs: at });
  const picture = (rel: string): MographAsset => ({ rel, name: rel.slice(7), bytes: 1, kind: "image" });
  function make(answer: Partial<Awaited<ReturnType<Model3dToolHost["make"]>>>) {
    const asked: unknown[] = [];
    const added: string[] = [];
    const model3d: Model3dToolHost = {
      make: async (req) => {
        asked.push(req);
        return { ok: true, text: "Done.", models: [], fresh: [], ...answer };
      },
      gallery: () => [],
      add: async (stem) => {
        added.push(stem);
        return { rel: `assets/${stem}.glb`, name: `${stem}.glb`, bytes: 1, kind: "model" };
      },
    };
    const host = { listAssets: () => [picture("assets/logo.png"), picture("assets/logo.svg"), picture("assets/spin.gif")], model3d } as unknown as MographToolHost;
    const tool = makeMographTools(host, newGenerationState, { vision: false }).model3d_make;
    return { run: async (args: Record<string, unknown>) => String(await tool.run(args, "")), asked, added };
  }

  it("adds the model the request ended with (its newest .glb), and names the others it made for mograph_add_model", async () => {
    // Forma's crate, then Tripo's textured copy of it: the textured one is what was asked for.
    const m = make({ models: [glb("crate", 1), glb("crate-textured", 2)], fresh: ["crate.glb", "crate-textured.glb"] });
    const out = await m.run({ brief: "A textured crate.", name: "crate" });
    expect(m.added).toEqual(["crate-textured"]);
    expect(out).toContain("Added to the assets:\nassets/crate-textured.glb");
    expect(out).toContain("Also new in the 3D gallery, not added: crate (mograph_add_model adds one).");
  });

  it("a request that did not finish (Stop) adds nothing; what it saved stays in the gallery", async () => {
    const m = make({ ok: false, text: "Stopped by user. (before it stopped, it saved crate in the gallery)", models: [glb("crate", 1)], fresh: ["crate.glb"] });
    const out = await m.run({ brief: "A crate." });
    expect(m.added).toEqual([]);
    expect(out).toContain("3D Suite did not finish: Stopped by user.");
    expect(out).toContain("It did not finish, so nothing was added to the assets (mograph_add_model adds a model of the gallery).");
  });

  it("refuses pictures the 3D Assistant cannot take (it takes PNG, JPEG or WebP) before it asks", async () => {
    const m = make({});
    expect(await m.run({ brief: "The logo in 3D.", pictures: ["assets/logo.svg", "assets/spin.gif"] })).toBe("Not asked: 3D Suite takes PNG, JPEG or WebP pictures, not assets/logo.svg, assets/spin.gif.");
    expect(m.asked).toEqual([]);
    await m.run({ brief: "The logo in 3D.", pictures: ["assets/logo.png"] });
    expect(m.asked).toHaveLength(1);
  });
});
