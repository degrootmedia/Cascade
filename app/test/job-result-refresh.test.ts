/**
 * A finished generation shows in its storyboard frame no matter who started it.
 *
 * Main saves a job's result and announces it; the open workspace must pick it
 * up even when it isn't the one awaiting the job (queue retry, resume after a
 * restart, a reloaded window, the separate canvas window, the agent's tools).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import type { Production, ProductionShot } from "../src/shared/ipc.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const frame = (n: number, takes: string[]): ProductionShot => ({
  id: `s${n}`, number: `0${n}00`, audio: "", visual: "", durationSec: 3,
  graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
  graphVideoNodes: [{ id: "vid0", prompt: "", ...(takes.length ? { genIndex: 0, gens: takes.map((path) => ({ path, prompt: "", model: "m", at: "" })) } : {}) }],
});

let disk: Production & { rev: number };
let announce: (productionId: string) => void;
/** Runs while main is answering a read, before the answer reaches the window. */
let duringRead: (() => void) | null;
let host: HTMLElement;
let root: Root;
const settle = () => new Promise((r) => setTimeout(r, 10));

/** What main does when a job finishes: save the new take, then announce it. */
async function finishVideo(n: number, rel: string): Promise<void> {
  const node = disk.scenes[0].shots[n - 1].graphVideoNodes![0];
  node.gens = [{ path: rel, prompt: "", model: "m", at: "" }, ...(node.gens ?? [])];
  node.genIndex = 0;
  delete disk.scenes[0].shots[n - 1].pendingVideoGen;
  disk.rev++;
  await act(async () => { announce("p1"); await settle(); });
}
const card = (n: number) => host.querySelectorAll<HTMLElement>(".prod-board")[n - 1];
const shown = (n: number): string | null => {
  const src = card(n).querySelector("video")?.getAttribute("src");
  return src ? decodeURIComponent(src.replace("cascade-media://p1/", "")) : null;
};

beforeEach(async () => {
  announce = () => {};
  duringRead = null;
  disk = {
    rev: 1,
    meta: { id: "p1", name: "Test", folder: "C:/test", createdAt: "2026-01-01", updatedAt: "2026-01-01", stepDone: 3, shotCount: 2 },
    currentStep: 3, visualStyle: "", styles: [], characters: [], products: [], references: [], referenceCategories: [],
    scenes: [{ number: 1, title: "Scene 1", shots: [frame(1, []), frame(2, ["v/2-old.mp4"])] }],
    openArt: { model: "auto", resolution: "1k" }, status: {}, magicEnabled: false, magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  } as unknown as Production & { rev: number };
  const api: Record<string, unknown> = {
    listProductions: async () => [disk.meta],
    loadProduction: async () => structuredClone(disk),
    readProduction: async () => { const answer = structuredClone(disk); const f = duringRead; duringRead = null; f?.(); await new Promise((r) => setTimeout(r, 1)); return answer; },
    // Replies arrive in the order they were asked for: a save sent during a read answers after it.
    saveProduction: async (doc: Production) => { disk = { ...structuredClone(doc), rev: disk.rev + 1 } as typeof disk; const reply = structuredClone(disk); await new Promise((r) => setTimeout(r, 3)); return reply; },
    onProductionChanged: (cb: (id: string) => void) => { announce = cb; return () => { announce = () => {}; }; },
    listProxies: async () => ({}),
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [], listOpenArtModels: async () => [], listModels: async () => [], getMcpStatus: async () => [],
    getSettings: async () => ({}), getBoardPrompt: async () => "",
    productionHistoryState: async () => ({ canUndo: false, canRedo: false, depth: 0 }),
    jobsSnapshot: async () => ({ productionId: "p1", jobs: [] }),
  };
  (window as unknown as Record<string, unknown>).cascade = new Proxy(api, {
    get: (t, key: string) => t[key] ?? (key.startsWith("on") ? () => () => {} : async () => null),
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(ProductionWorkspace, {})); await settle(); });
  await act(async () => { (host.querySelector(".prod-card-open") as HTMLButtonElement).click(); await settle(); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

describe("a job this window isn't awaiting", () => {
  it("shows a frame's first video as soon as it finishes", async () => {
    expect(shown(1)).toBeNull();
    await finishVideo(1, "v/1.mp4");
    expect(shown(1)).toBe("v/1.mp4");
  });

  it("replaces the frame's older video, every time", async () => {
    expect(shown(2)).toBe("v/2-old.mp4");
    for (let i = 1; i <= 10; i++) {
      await finishVideo(2, `v/2-new${i}.mp4`);
      expect(shown(2)).toBe(`v/2-new${i}.mp4`);
    }
  });

  it("shows the pending badge while the job renders, and drops it when the video lands", async () => {
    disk.scenes[0].shots[0].pendingVideoGen = { historyId: "h1", prompt: "", model: "m", at: "" } as never;
    disk.rev++;
    await act(async () => { announce("p1"); await settle(); });
    expect(card(1).querySelector(".prod-board-pending-video")).not.toBeNull();
    await finishVideo(1, "v/1.mp4");
    expect(card(1).querySelector(".prod-board-pending-video")).toBeNull();
  });

  it("never undoes an edit made while the result is being read", async () => {
    duringRead = () => { [...host.querySelectorAll<HTMLElement>(".prod-step")].find((s) => s.textContent?.includes("Script"))!.click(); };
    disk.rev++;
    // Outside act(): it would hold the click's render back until after the read, which a browser never does.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    announce("p1");
    await new Promise((r) => setTimeout(r, 50));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    expect(disk.currentStep).toBe(1);
    expect(host.querySelector(".prod-boards-grid")).toBeNull(); // still on the step the user just opened
  });

  it("ignores other projects' jobs", async () => {
    disk.scenes[0].shots[1].graphVideoNodes![0].gens!.unshift({ path: "v/x.mp4", prompt: "", model: "m", at: "" });
    await act(async () => { announce("another"); await settle(); });
    expect(shown(2)).toBe("v/2-old.mp4");
  });
});

describe("main announces every job save", () => {
  const main = readFileSync(resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");
  it("no job commit bypasses the announcement", () => {
    expect(main).not.toContain("productions.saveProduction(rebaseProduction(");
    for (const sink of ["function pendingImageSink", "function pendingVideoSink"]) {
      const body = main.slice(main.indexOf(sink), main.indexOf("\n  }\n", main.indexOf(sink)));
      expect(body).toContain("saveJobResult(fresh)");
    }
  });
});
