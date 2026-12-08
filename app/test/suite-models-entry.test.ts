/**
 * Image Suite's models (2026-12-08): the suite opens from any step, so it reads the provider and its models each time
 * it opens instead of relying on the storyboard steps' load (opened from step 1 it used to show no model until a
 * provider switch fired a reload). While they load, an empty model box says so and the button is off with that reason;
 * empty after loading, it says so with a Refresh that has main run the provider's discovery again; models that arrive
 * later (main's `media:modelsChanged`) fill the box.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { OpenArtModelChoice, Production, SuiteDraft } from "../src/shared/ipc.js";
import { SuitePromptPanel } from "../src/renderer/src/features/suite/SuitePromptPanel.js";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";

vi.mock("../src/renderer/src/components/NamePromptDialog.js", () => ({
  askName: async () => null,
  askReferenceSave: async (opts: { initialName: string }) => ({ name: opts.initialName }),
  NamePromptHost: () => null,
}));

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (() => 0) as never;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (() => {}) as never;
(globalThis as Record<string, unknown>).CustomEvent = (globalThis as any).window.CustomEvent;

const X: OpenArtModelChoice = { id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null } as OpenArtModelChoice;
const tick = () => new Promise((r) => setTimeout(r, 0));

let root: Root | null = null;
let host: HTMLDivElement | null = null;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
  document.body.innerHTML = "";
});

const button = (text: string) => Array.from(document.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim().startsWith(text)) as HTMLButtonElement | undefined;
const modelBox = () => document.querySelector<HTMLSelectElement>("select.prod-openart-select")!;
const options = () => Array.from(modelBox().options).map((o) => o.textContent);

describe("the model box with no model to offer (SuitePromptPanel)", () => {
  const prod = { meta: { id: "p1" }, styles: [], references: [], scenes: [] } as unknown as Production;
  const gen: SuiteDraft = { mode: "generate", prompt: "a gondola", model: "", resolution: "1k", refIds: [] };
  const props = (over: Record<string, unknown>) => ({
    prod,
    draft: gen,
    onDraftChange: () => {},
    models: [] as OpenArtModelChoice[],
    upscaleModelIds: [],
    promptRefs: [],
    schema: null,
    submitting: false,
    error: null,
    providerName: "OpenArt",
    providerAvailable: true,
    entries: [],
    onSubmit: () => {},
    ...over,
  });

  beforeEach(() => { (globalThis as any).window.cascade = { modelOptions: async () => null }; });

  it("while the models load: the box says so, and Generate is off saying why", async () => {
    await act(async () => { root!.render(createElement(SuitePromptPanel, props({ modelsLoading: true }))); });
    expect(options()).toEqual(["Loading OpenArt models…"]);
    const go = document.querySelector<HTMLButtonElement>(".prod-edit-go")!;
    expect(go.disabled).toBe(true);
    expect(go.title).toBe("Loading OpenArt models…");
    expect(document.querySelector('[data-testid="suite-models-empty"]')).toBeNull();
  });

  it("empty after loading: says so, and Refresh asks the provider again", async () => {
    const onRefreshModels = vi.fn();
    await act(async () => { root!.render(createElement(SuitePromptPanel, props({ onRefreshModels }))); });
    const empty = document.querySelector('[data-testid="suite-models-empty"]')!;
    expect(empty.querySelector("span")?.textContent).toBe("No image models from OpenArt yet.");
    expect(document.querySelector<HTMLButtonElement>(".prod-edit-go")!.title).toBe("No image models from OpenArt yet.");
    await act(async () => { button("Refresh")!.click(); });
    expect(onRefreshModels).toHaveBeenCalledTimes(1);
  });

  it("models but none for this mode: names the mode", async () => {
    const editOnlyGen = { ...X, id: "openart:gen", surfaces: ["image:generate"] } as OpenArtModelChoice;
    await act(async () => {
      root!.render(createElement(SuitePromptPanel, props({ models: [editOnlyGen], draft: { ...gen, mode: "upscale" } })));
    });
    expect(document.querySelector('[data-testid="suite-models-empty"] span')?.textContent).toBe("OpenArt has no model for Upscale right now.");
  });

  it("a box with models keeps working while they load again", async () => {
    await act(async () => { root!.render(createElement(SuitePromptPanel, props({ models: [X], modelsLoading: true, draft: { ...gen, model: "openart:x" } }))); });
    expect(options()).toEqual(["X"]);
    expect(document.querySelector<HTMLButtonElement>(".prod-edit-go")!.disabled).toBe(false);
  });

  it("a provider that is not available: no Refresh, the error under the form says why", async () => {
    await act(async () => { root!.render(createElement(SuitePromptPanel, props({ providerAvailable: false, onRefreshModels: () => {} }))); });
    expect(document.querySelector('[data-testid="suite-models-empty"]')).toBeNull();
    expect(document.body.textContent).toContain("The active media provider (OpenArt) isn't available");
  });
});

describe("opening Image Suite loads its models (ProductionWorkspace)", () => {
  let disk: Record<string, unknown> | null = null;
  const freshProd = (): Record<string, unknown> => ({
    meta: { id: "p1", name: "Test production", folder: "C:/test", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stepDone: 0, shotCount: 1 },
    // Step 1: the storyboard steps' load (steps 2 and 3) never runs here.
    currentStep: 1,
    visualStyle: "",
    styles: [],
    scenes: [{ id: "sc1", name: "Scene 1", shots: [{ id: "s1", number: 1, audio: "", visual: "A hero." }] }],
    characters: [],
    products: [],
    references: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    magicEnabled: false,
    magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
  });

  function cascadeMock(o: { models: () => OpenArtModelChoice[]; onModels?: (cb: () => void) => void; refresh?: () => void; provider?: () => { id: string; displayName: string; available: boolean } }) {
    const stub = () => Promise.resolve();
    const listOpenArtModels = vi.fn(async () => o.models());
    const refreshModelProbe = vi.fn(async () => { o.refresh?.(); });
    const api: Record<string, unknown> = {
      boardThumbnail: async () => null,
      showImageMenu: async () => {},
      videoModelOptions: async () => null,
      modelOptions: async () => null,
      imageModelOptions: async () => null,
      videoEndFrameModels: async () => [],
      getOpenArtCredits: async () => null,
      listProductions: async () => [{ id: "p1", name: "Test production", folder: "C:/test", shotCount: 1, stepDone: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
      onProductionEvent: () => () => {},
      onBoardExternalUpdate: () => () => {},
      onReferencesExternalUpdate: () => () => {},
      onModelsChanged: (cb: () => void) => { o.onModels?.(cb); return () => {}; },
      checkExternalEdits: async () => {},
      loadProduction: async () => disk,
      boardImage: async () => "data:image/png;base64,AAAA",
      saveProduction: async (p: Record<string, unknown>) => { disk = JSON.parse(JSON.stringify(p)) as Record<string, unknown>; },
      getMcpStatus: async () => [],
      listOpenArtModels,
      refreshModelProbe,
      imageUpscaleModels: async () => [],
      getMediaProvider: async () => (o.provider?.() ?? { id: "openart" }).id,
      listMediaProviders: async () => [o.provider?.() ?? { id: "openart", displayName: "OpenArt", available: true }],
      listModels: async () => [],
      getSettings: async () => ({}),
      loadSuiteSession: async () => ({ version: 1, entries: [], selectedId: null, draft: { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [] } }),
      saveSuiteSession: async (_id: string, s: unknown) => s,
      generateBoards: stub, regenerateBoards: stub, exportBoardPrompts: stub, saveBoardPrompts: stub,
      importBoards: stub, pickBoardImages: stub, editBoard: stub,
      pickReferenceImage: stub, ingestScript: stub, createProduction: stub,
      removeProduction: stub, pickProductionFolder: stub, pickScriptFile: stub,
    };
    (globalThis.window as unknown as Record<string, unknown>).cascade = api;
    return { listOpenArtModels, refreshModelProbe };
  }

  async function openSuite(): Promise<void> {
    await act(async () => { root!.render(createElement(ProductionWorkspace, {})); await tick(); });
    const open = host!.querySelector(".prod-card-open") as HTMLButtonElement;
    await act(async () => { open.click(); await tick(); });
    const suiteBtn = host!.querySelector('nav.prod-steps button[data-panel="image"]') as HTMLButtonElement;
    expect(suiteBtn, "the Image Suite button").toBeTruthy();
    await act(async () => { suiteBtn.click(); await tick(); await tick(); });
    expect(host!.querySelector(".suite")).toBeTruthy();
  }

  it("from step 1: the models are read when the suite opens, and read again each time it opens", async () => {
    disk = freshProd();
    const api = cascadeMock({ models: () => [X] });
    await openSuite();
    expect(options()).toEqual(["X"]);
    const after = api.listOpenArtModels.mock.calls.length;
    expect(after).toBeGreaterThan(0);
    // Leave the suite (back to step 1) and open it again: read again.
    const step = Array.from(host!.querySelectorAll<HTMLButtonElement>("button.prod-step"))[0]!;
    await act(async () => { step.click(); await tick(); });
    expect(host!.querySelector(".suite")).toBeNull();
    await act(async () => { (host!.querySelector('nav.prod-steps button[data-panel="image"]') as HTMLButtonElement).click(); await tick(); await tick(); });
    expect(api.listOpenArtModels.mock.calls.length).toBeGreaterThan(after);
  });

  it("empty: Refresh has main run discovery again, then reads the models", async () => {
    disk = freshProd();
    let list: OpenArtModelChoice[] = [];
    const api = cascadeMock({ models: () => list, refresh: () => { list = [X]; } });
    await openSuite();
    expect(document.querySelector('[data-testid="suite-models-empty"] span')?.textContent).toBe("No image models from OpenArt yet.");
    await act(async () => { button("Refresh")!.click(); await tick(); await tick(); });
    expect(api.refreshModelProbe).toHaveBeenCalledTimes(1);
    // The active provider only, as Settings' Refresh asks.
    expect(api.refreshModelProbe).toHaveBeenCalledWith("openart");
    expect(options()).toEqual(["X"]);
    expect(document.querySelector('[data-testid="suite-models-empty"]')).toBeNull();
  });

  it("models a discovery finishes later (media:modelsChanged) fill the box", async () => {
    disk = freshProd();
    let list: OpenArtModelChoice[] = [];
    const changed: Array<() => void> = [];
    cascadeMock({ models: () => list, onModels: (cb) => changed.push(cb) });
    await openSuite();
    expect(options()).toEqual(["No models"]);
    list = [X];
    await act(async () => { for (const cb of changed) cb(); await tick(); await tick(); });
    expect(options()).toEqual(["X"]);
  });

  it("a provider switched while the suite is open: its name, whether it is available and its models are read again (2026-12-08)", async () => {
    disk = freshProd();
    let provider = { id: "openart", displayName: "OpenArt", available: false };
    let list: OpenArtModelChoice[] = [];
    cascadeMock({ models: () => list, provider: () => provider });
    await openSuite();
    expect(document.body.textContent).toContain("The active media provider (OpenArt) isn't available");
    // Settings switches to a provider that works (its event, as SettingsPanel dispatches it).
    provider = { id: "higgsfield", displayName: "Higgsfield", available: true };
    list = [X];
    await act(async () => { window.dispatchEvent(new Event("cascade:media-provider-changed")); await tick(); await tick(); });
    expect(document.body.textContent).not.toContain("isn't available");
    expect(options()).toEqual(["X"]);
  });
});
