/**
 * The Production Assistant's shell with Mograph Suite and 3D Suite inside it (prod-view.ts + ProductionWorkspace):
 * the nav (pages, then tools, no numbers), one tool in front at a time, the suites kept mounted across page visits
 * and let go with their production, each production reopening on its own tool, and Undo/Redo acting on what is in
 * front. The two suites are stood in by small fakes here; their own tests cover them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";

const calls: string[] = [];
const mounts = { mograph: 0, model3d: 0 };

vi.mock("../src/renderer/src/components/NamePromptDialog.js", () => ({
  askName: async () => null,
  askReferenceSave: async (opts: { initialName: string }) => ({ name: opts.initialName }),
  NamePromptHost: () => null,
}));
vi.mock("../src/renderer/src/mograph/MographWorkspace.js", async () => {
  const React = await import("react");
  return {
    MographWorkspace: ({ active, onUndo }: { active: boolean; onUndo?: (u: unknown) => void }) => {
      React.useEffect(() => {
        mounts.mograph++;
      }, []);
      React.useEffect(() => {
        onUndo?.({ canUndo: true, canRedo: false, undo: () => calls.push("video-undo"), redo: () => calls.push("video-redo") });
        return () => onUndo?.(null);
      }, [onUndo]);
      return React.createElement("div", { "data-testid": "fake-mograph", "data-active": String(active) });
    },
  };
});
vi.mock("../src/renderer/src/model3d/Model3dWorkspace.js", async () => {
  const React = await import("react");
  return {
    Model3dWorkspace: ({ active }: { active: boolean }) => {
      React.useEffect(() => {
        mounts.model3d++;
      }, []);
      return React.createElement("div", { "data-testid": "fake-model3d", "data-active": String(active) });
    },
  };
});

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (() => 0) as never;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (() => {}) as never;
(globalThis as Record<string, unknown>).CustomEvent = (globalThis as any).window.CustomEvent;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const docs: Record<string, Record<string, unknown>> = {};

function prodDoc(id: string, name: string): Record<string, unknown> {
  return {
    meta: { id, name, folder: `C:/${name}`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stepDone: 0, shotCount: 0 },
    currentStep: 2,
    visualStyle: "",
    styles: [],
    brand: { colors: [], font: "" },
    scenes: [],
    characters: [],
    products: [],
    references: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    magicEnabled: false,
    magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly" },
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
  };
}

function cascadeMock(): Record<string, unknown> {
  const stub = () => Promise.resolve();
  return {
    listProductions: async () => Object.values(docs).map((d) => ({ ...(d.meta as object) })),
    loadProduction: async (id: string) => docs[id] ?? null,
    saveProduction: async (p: Record<string, unknown>) => {
      const id = (p.meta as { id: string }).id;
      docs[id] = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
    },
    productionHistoryState: async () => ({ canUndo: true, canRedo: true, depth: 1 }),
    onHistoryChanged: () => () => {},
    undoProduction: async () => {
      calls.push("production-undo");
      return null;
    },
    redoProduction: async () => {
      calls.push("production-redo");
      return null;
    },
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    getMcpStatus: async () => [],
    listOpenArtModels: async () => [],
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    listModels: async () => [],
    getSettings: async () => ({}),
    getOpenArtCredits: async () => null,
    loadSuiteSession: async () => ({ version: 1, entries: [], selectedId: null, draft: { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [] } }),
    saveSuiteSession: async (_id: string, s: unknown) => s,
    boardThumbnail: async () => null,
    removeProduction: stub,
    pickProductionFolder: stub,
  };
}

const storage = new Map<string, string>();
let host: HTMLDivElement;
let root: Root;

const tick = () => new Promise((r) => setTimeout(r, 0));
const navButtons = () => [...host.querySelectorAll<HTMLButtonElement>("nav.prod-steps button")];
const navLabels = () => navButtons().map((b) => (b.textContent ?? "").trim());
const tool = (panel: string) => host.querySelector<HTMLButtonElement>(`nav.prod-steps button[data-panel="${panel}"]`)!;
const page = (title: string) => navButtons().find((b) => !b.dataset.panel && b.textContent?.trim() === title)!;
const undoBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="prod-undo"]')!;
const suiteHost = (testid: string) => host.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.parentElement ?? null;

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
    await tick();
  });
}

async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(ProductionWorkspace, { active: true, model: "m", canSee: true }));
    await tick();
  });
}

async function openProduction(name: string) {
  const card = [...host.querySelectorAll<HTMLButtonElement>(".prod-card-open")].find((b) => b.textContent?.includes(name))!;
  await click(card);
}

async function closeProduction() {
  await click(host.querySelector<HTMLButtonElement>(".prod-close")!);
}

beforeEach(async () => {
  calls.length = 0;
  mounts.mograph = 0;
  mounts.model3d = 0;
  storage.clear();
  for (const k of Object.keys(docs)) delete docs[k];
  docs.p1 = prodDoc("p1", "Alpha");
  docs.p2 = prodDoc("p2", "Beta");
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
  });
  (globalThis.window as unknown as Record<string, unknown>).cascade = cascadeMock();
  await mount();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the nav", () => {
  it("lists the pages, then the tools, with Expenses last and no numbers", async () => {
    await openProduction("Alpha");
    expect(navLabels()).toEqual(["Script", "Design", "Storyboard", "Animatic", "Assembly", "Moodboard", "Image Suite", "Mograph Suitebeta", "3D Suitebeta", "Expenses"]);
    // A page is never numbered ("1 Script", "3 · Storyboard", "Step 2"); "3D" is a name, not a number.
    for (const label of navLabels()) expect(label).not.toMatch(/^\d+\s|\d\s*·|step\s*\d/i);
  });
  it("shows one thing in front: a tool's button is pressed and no page is", async () => {
    await openProduction("Alpha");
    expect(page("Design").classList.contains("active")).toBe(true);
    await click(tool("image"));
    expect(tool("image").classList.contains("active")).toBe(true);
    expect(navButtons().filter((b) => b.classList.contains("active"))).toHaveLength(1);
    expect(host.querySelector(".suite")).toBeTruthy();
    await click(tool("mograph"));
    expect(host.querySelector(".suite")).toBeNull();
    expect(navButtons().filter((b) => b.classList.contains("active")).map((b) => b.dataset.panel)).toEqual(["mograph"]);
  });
});

describe("Mograph Suite and 3D Suite", () => {
  it("stay mounted while a page is visited, hidden and inactive, and come back as they were", async () => {
    await openProduction("Alpha");
    await click(tool("mograph"));
    expect(suiteHost("fake-mograph")?.hidden).toBe(false);
    expect(host.querySelector('[data-testid="fake-mograph"]')?.getAttribute("data-active")).toBe("true");
    await click(page("Storyboard"));
    expect(suiteHost("fake-mograph")?.hidden).toBe(true);
    expect(host.querySelector('[data-testid="fake-mograph"]')?.getAttribute("data-active")).toBe("false");
    await click(tool("model3d"));
    await click(tool("mograph"));
    expect(suiteHost("fake-mograph")?.hidden).toBe(false);
    expect(suiteHost("fake-model3d")?.hidden).toBe(true);
    expect(mounts).toEqual({ mograph: 1, model3d: 1 });
  });
  it("are let go when another production opens", async () => {
    await openProduction("Alpha");
    await click(tool("mograph"));
    await closeProduction();
    await openProduction("Beta");
    expect(host.querySelector('[data-testid="fake-mograph"]')).toBeNull();
  });
});

describe("each production reopens on the tool it was left on", () => {
  it("per production; the page when it was left on a page", async () => {
    await openProduction("Alpha");
    await click(tool("mograph"));
    await closeProduction();
    await openProduction("Beta");
    expect(navButtons().find((b) => b.classList.contains("active"))?.textContent).toBe("Design");
    await click(tool("expenses"));
    await closeProduction();
    await openProduction("Alpha");
    expect(tool("mograph").classList.contains("active")).toBe(true);
    expect(host.querySelector('[data-testid="fake-mograph"]')).toBeTruthy();
    await closeProduction();
    await openProduction("Beta");
    expect(tool("expenses").classList.contains("active")).toBe(true);
  });
});

describe("Undo and Redo act on what is in front", () => {
  it("the production on a page, the video in Mograph Suite, nothing in 3D Suite", async () => {
    await openProduction("Alpha");
    await act(async () => tick());
    expect(undoBtn().disabled).toBe(false);
    await click(undoBtn());
    expect(calls).toEqual(["production-undo"]);

    calls.length = 0;
    await click(tool("mograph"));
    expect(undoBtn().disabled).toBe(false);
    await click(undoBtn());
    expect(calls).toEqual(["video-undo"]);

    calls.length = 0;
    await click(tool("model3d"));
    expect(undoBtn().disabled).toBe(true);
    expect(undoBtn().title).toMatch(/nothing to undo/i);
  });
  it("Ctrl+Z never undoes the production while a suite is in front", async () => {
    await openProduction("Alpha");
    const ctrlZ = async () => act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
      await tick();
    });
    await click(tool("model3d"));
    await ctrlZ();
    await click(tool("mograph"));
    await ctrlZ();
    expect(calls).not.toContain("production-undo");
    await click(tool("image"));
    await ctrlZ();
    expect(calls).toContain("production-undo");
  });
});
