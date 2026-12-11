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
import type { GenerationRow, GenerationSnapshot, Production, ProductionShot } from "../src/shared/ipc.js";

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
/** Main's generation log for p1 (one row per job a provider accepted), and
 *  the window's listener for its changes. */
let log: GenerationSnapshot;
let announceLog: (snapshot: GenerationSnapshot) => void;
/** Every call of the row actions and of Fetch generations, in order. */
let calls: Array<[string, ...unknown[]]>;
/** Runs while main is answering a read, before the answer reaches the window. */
let duringRead: (() => void) | null;
let host: HTMLElement;
let root: Root;
const settle = () => new Promise((r) => setTimeout(r, 10));

/** A row of the log: a job of shot `n` the provider is still making. */
const row = (id: string, n: number, media: "image" | "video", extra: Record<string, unknown> = {}): GenerationRow => ({
  id, shotId: `s${n}`, media, state: "rendering", at: "2026-01-01T00:00:00.000Z",
  receipt: { historyId: `h-${id}`, prompt: "", model: "m", at: "2026-01-01T00:00:00.000Z" },
  ...extra,
} as never);
/** What main does when its log changes: send every window the new snapshot. */
async function setLog(rows: GenerationRow[], waiting: string[] = [], productionId = "p1"): Promise<void> {
  const next = { productionId, rows, waiting };
  if (productionId === "p1") log = next;
  await act(async () => { announceLog(structuredClone(next)); await settle(); });
}

/** What main does when a job finishes: save the new take, then announce it. */
async function finishVideo(n: number, rel: string): Promise<void> {
  const node = disk.scenes[0].shots[n - 1].graphVideoNodes![0];
  node.gens = [{ path: rel, prompt: "", model: "m", at: "" }, ...(node.gens ?? [])];
  node.genIndex = 0;
  disk.rev++;
  await act(async () => { announce("p1"); await settle(); });
}
const card = (n: number) => host.querySelectorAll<HTMLElement>(".prod-board")[n - 1];
const fetchButton = () => [...host.querySelectorAll<HTMLButtonElement>(".prod-boards-controls button")].find((b) => /^Fetch(ing)? generations/.test(b.textContent?.trim() ?? ""))!;
const shown = (n: number): string | null => {
  const src = card(n).querySelector("video")?.getAttribute("src");
  return src ? decodeURIComponent(src.replace("cascade-media://p1/", "")) : null;
};

beforeEach(async () => {
  announce = () => {};
  announceLog = () => {};
  log = { productionId: "p1", rows: [], waiting: [] };
  calls = [];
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
    generationsSnapshot: async () => structuredClone(log),
    onGenerationsChanged: (cb: (s: GenerationSnapshot) => void) => { announceLog = cb; return () => { announceLog = () => {}; }; },
    // Main marks the row seen and answers with the log as it is now.
    acknowledgeGeneration: async (id: string, rowId: string) => {
      calls.push(["acknowledgeGeneration", id, rowId]);
      log = { ...log, rows: log.rows.map((r) => (r.id === rowId ? { ...r, arrived: false } : r)) };
      return structuredClone(log);
    },
    fetchGenerations: async (id: string) => { calls.push(["fetchGenerations", id]); return structuredClone(disk); },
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
    // The job's wait ran out; the provider is still making it. The log says so.
    await setLog([row("r1", 1, "video")]);
    expect(card(1).querySelector(".prod-board-pending-video")).not.toBeNull();
    expect(card(2).querySelector(".prod-board-pending-video")).toBeNull();
    expect(card(1).querySelector(".prod-board-pending:not(.prod-board-pending-video)")).toBeNull();
    // It lands: main saves the take and the row is no longer rendering.
    await finishVideo(1, "v/1.mp4");
    await setLog([row("r1", 1, "video", { state: "landed" })]);
    expect(card(1).querySelector(".prod-board-pending-video")).toBeNull();
    expect(shown(1)).toBe("v/1.mp4");
  });

  it("a video its own job still waits for is marked as rendering, with nothing to fetch; when the wait runs out it offers Fetch", async () => {
    await setLog([row("r1", 1, "video")], ["r1"]);
    const badge = card(1).querySelector(".prod-board-rendering-video");
    expect(badge?.textContent).toBe("video rendering");
    expect(card(1).querySelector("button.prod-board-recheck-video")).toBeNull();
    expect(card(2).querySelector(".prod-board-pending-video")).toBeNull();
    // The wait ran out: the same row can be fetched now.
    await setLog([row("r1", 1, "video")]);
    expect(card(1).querySelector(".prod-board-rendering-video")).toBeNull();
    expect(card(1).querySelector(".prod-board-pending-video")?.textContent).toBe("video pending");
    expect(card(1).querySelector("button.prod-board-recheck-video")).not.toBeNull();
  });

  it("marks a frame pending for a picture still rendering, not for one its own job still waits for", async () => {
    await setLog([row("r1", 1, "image"), row("r2", 2, "image")], ["r2"]);
    expect(card(1).querySelector(".prod-board-pending:not(.prod-board-pending-video)")).not.toBeNull();
    expect(card(1).querySelector("button.prod-board-recheck")).not.toBeNull();
    // r2 is in progress in this Cascade: generating, nothing to fetch.
    expect(card(2).querySelector(".prod-board-pending")).toBeNull();
    expect(card(2).querySelector("button.prod-board-recheck")).toBeNull();
  });

  it("ignores another project's generation log", async () => {
    await setLog([row("r1", 1, "video")], [], "another");
    expect(card(1).querySelector(".prod-board-pending-video")).toBeNull();
    expect(fetchButton().textContent?.trim()).toBe("Fetch generations");
  });

  it("Fetch generations counts what it would ask for: rows to fetch and style frames still rendering", async () => {
    expect(fetchButton().textContent?.trim()).toBe("Fetch generations");
    // Two pictures and a video to fetch; a fourth row is still waited for by
    // its own job, a fifth already landed: neither is counted.
    await setLog([
      row("r1", 1, "image"), row("r2", 1, "image"), row("r3", 2, "video"),
      row("r4", 2, "video"), row("r5", 2, "image", { state: "landed" }),
    ], ["r4"]);
    expect(fetchButton().textContent?.trim()).toBe("Fetch generations (3)");
    // A style frame keeps its one receipt on the style: counted with the rows.
    disk.styles = [{ id: "st1", index: 1, name: "Ink", prompt: "", pendingImageGen: { historyId: "h-style", prompt: "", model: "m", at: "" } }];
    disk.rev++;
    await act(async () => { announce("p1"); await settle(); });
    expect(fetchButton().textContent?.trim()).toBe("Fetch generations (4)");
    expect(fetchButton().title).toContain("pictures and videos");

    await act(async () => { fetchButton().click(); await settle(); });
    expect(calls).toEqual([["fetchGenerations", "p1"]]);
    await setLog([]);
    expect(fetchButton().textContent?.trim()).toBe("Fetch generations (1)");
  });

  it("marks a take that arrived unselected on its frame until the mark is clicked", async () => {
    await setLog([row("r1", 2, "video", { state: "landed", arrived: true, path: "v/2-late.mp4" })]);
    expect(card(1).querySelector(".prod-board-arrived")).toBeNull();
    const mark = card(2).querySelector("button.prod-board-arrived") as HTMLButtonElement | null;
    expect(mark?.textContent?.trim()).toBe("new take");
    // A landed row is nothing to fetch.
    expect(card(2).querySelector(".prod-board-pending-video")).toBeNull();
    expect(fetchButton().textContent?.trim()).toBe("Fetch generations");
    await act(async () => { mark!.click(); await settle(); });
    expect(calls).toEqual([["acknowledgeGeneration", "p1", "r1"]]);
    expect(card(2).querySelector(".prod-board-arrived")).toBeNull();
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
  const service = readFileSync(resolve(__dirname, "../src/main/generations.ts"), "utf8").replace(/\r\n/g, "\n");
  it("no job commit bypasses the announcement", () => {
    expect(main).not.toContain("productions.saveProduction(rebaseProduction(");
    // A result fetched late lands through the generation service. Main hands
    // it the announcing save, and it has no other way to write a production.
    const wiring = main.slice(main.indexOf("createGenerationService({"), main.indexOf("generations.subscribe("));
    expect(wiring).toMatch(/\n\s+saveJobResult,\n/);
    expect(service).toContain("deps.saveJobResult(fresh)");
    expect(service).not.toContain("saveProduction(");
  });
  it("every change of the generation log is sent to every window", () => {
    // The badges, Fetch counts and "new take" marks are drawn from this alone.
    const at = main.indexOf("generations.subscribe(");
    expect(at).toBeGreaterThan(-1);
    const body = main.slice(at, main.indexOf("\n  });\n", at));
    expect(body).toContain("BrowserWindow.getAllWindows()");
    expect(body).toContain('w.webContents.send("production:generationsChanged", snapshot)');
  });
});
