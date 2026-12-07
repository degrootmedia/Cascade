/**
 * Image Suite (B4):
 *  - the cost shows once, on the button; the mode tabs read Generate · Edit · Upscale;
 *  - "Use as frame for shot…", on the canvas and its right-click menu: a shot picker, then the shot has it;
 *  - the image to edit is chosen in a picker with a search box and groups (recent results, storyboard frames,
 *    references by category); Edit and Upscale start from the image on the canvas;
 *  - History groups variations one level under the image they started from; "Starting from [image] · Start fresh";
 *  - portrait sizes where the model lists them.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { CliModelSchema, Production, SuiteDraft, SuiteEntry, SuiteSession } from "../src/shared/ipc.js";
import { suiteHistoryGroups } from "../src/renderer/src/features/suite/suite-history.js";
import { chosenSource, suiteSources, RECENT_RESULTS } from "../src/renderer/src/features/suite/suite-sources.js";
import { SuiteHistoryRail } from "../src/renderer/src/features/suite/SuiteHistoryRail.js";
import { SuiteCanvas } from "../src/renderer/src/features/suite/SuiteCanvas.js";
import { SuitePromptPanel } from "../src/renderer/src/features/suite/SuitePromptPanel.js";
import { ImageSuite } from "../src/renderer/src/features/suite/ImageSuite.js";
import { ImageGenForm } from "../src/renderer/src/components/production/ImageGenForm.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
(globalThis as any).window.HTMLElement.prototype.scrollIntoView ??= () => {};

let root: Root | null = null;
beforeEach(() => {
  (globalThis as any).window.cascade = { modelOptions: async () => null };
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  document.body.innerHTML = "";
});

const at = (n: number) => new Date(Date.UTC(2026, 11, 7, 10, 0, n)).toISOString();
function entry(id: string, parentId: string | null, n: number, over: Partial<SuiteEntry> = {}): SuiteEntry {
  return { id, parentId, kind: "generate", createdAt: at(n), model: "openart:x", resolution: "1k", prompt: `prompt ${id}`, promptRefs: [], outputPath: `out/suite/${id}.png`, refIds: [], ...over };
}
const media = (rel: string) => `cascade-media://p1/${rel}`;

function prodWith(over: Partial<Production> = {}): Production {
  return {
    meta: { id: "p1", name: "Bright Future", folder: "D:/x", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 2 },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [
      {
        number: 1,
        title: "Night",
        shots: [
          { id: "s1", number: "0100", audio: "", visual: "The city at night.", graphOutputSource: "imagegen", graphImageGens: [{ path: "boards/0100/shot-0100-a.jpg", prompt: "", model: "", at: "" }], graphImageGenIndex: 0 },
          { id: "s2", number: "0200", audio: "", visual: "A gondola." },
        ],
      },
    ],
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models", videosDir: "videos" },
    referenceCategories: [{ id: "c1", name: "Props" }],
    references: [
      { id: "r1", name: "Logo", imagePath: "references/logo.png", shotIds: [] },
      { id: "r2", name: "Lamp", imagePath: "references/lamp.png", shotIds: [], categoryId: "c1" },
      { id: "r3", name: "Voice", media: "audio", mediaPath: "references/v.mp3", shotIds: [] },
    ],
    ...over,
  } as Production;
}

const click = async (el: Element | null | undefined) => {
  expect(el, "element to click").toBeTruthy();
  await act(async () => { (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
};
const buttonNamed = (text: string, scope: ParentNode = document) =>
  Array.from(scope.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === text) as HTMLButtonElement | undefined;
const W = (globalThis as any).window;
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype, "value")!.set!;
    set.call(input, value);
    input.dispatchEvent(new W.Event("input", { bubbles: true }));
  });
};
const key = async (el: Element, k: string) => {
  await act(async () => { el.dispatchEvent(new W.KeyboardEvent("keydown", { key: k, bubbles: true })); });
};

describe("History groups", () => {
  it("a run of tries sits one level under the image it started from; the group with the newest image is first", () => {
    const groups = suiteHistoryGroups([entry("a", null, 1), entry("b", "a", 2), entry("c", null, 3), entry("d", "b", 4), entry("e", "c", 5)]);
    expect(groups.map((g) => [g.root.id, g.variations.map((v) => v.id)])).toEqual([
      ["c", ["e"]],
      ["a", ["d", "b"]],
    ]);
  });

  it("an image whose parent was deleted heads its own group; a loop in the parents does not hang", () => {
    const groups = suiteHistoryGroups([entry("a", "gone", 1), entry("x", "y", 2), entry("y", "x", 3)]);
    expect(groups.map((g) => g.root.id).sort()).toEqual(["a", "x"]);
  });

  it("the rail folds a group away from its head, and shows it again", async () => {
    await act(async () => {
      root!.render(createElement(SuiteHistoryRail, { prodId: "p1", entries: [entry("a", null, 1), entry("b", "a", 2), entry("c", "a", 3)], selectedId: null, onSelect: () => {}, onDelete: () => {} }));
    });
    const prompts = () => Array.from(document.querySelectorAll(".suite-rail-list .suite-rail-prompt")).map((p) => p.textContent);
    expect(prompts()).toEqual(["prompt a", "prompt c", "prompt b"]);
    const fold = document.querySelector<HTMLButtonElement>(".suite-rail-fold")!;
    expect(fold.textContent).toBe("▾ 2");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    await click(fold);
    expect(prompts()).toEqual(["prompt a"]);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    await click(fold);
    expect(prompts()).toEqual(["prompt a", "prompt c", "prompt b"]);
  });
});

describe("what can be edited", () => {
  it("recent results (finished ones, newest first, at most a dozen), storyboard frames, then references by category", () => {
    const entries = [
      ...Array.from({ length: RECENT_RESULTS + 2 }, (_, i) => entry(`e${i}`, null, i)),
      entry("pend", null, 90, { outputPath: "", pending: { historyId: "h", prompt: "", model: "", at: "" } }),
      entry("fail", null, 91, { error: "boom" }),
    ];
    const groups = suiteSources(prodWith(), entries, media);
    expect(groups.map((g) => g.title)).toEqual(["Recent results", "Storyboard frames", "Uncategorized", "Props"]);
    expect(groups[0].sources.map((s) => s.key)).toEqual(Array.from({ length: RECENT_RESULTS }, (_, i) => `result:e${RECENT_RESULTS + 1 - i}`));
    expect(groups[1].sources).toEqual([
      { key: "shot:s1", name: "Shot 0100", detail: "The city at night.", pick: { sourcePath: "boards/0100/shot-0100-a.jpg" }, url: media("boards/0100/shot-0100-a.jpg") },
    ]);
    expect(groups[2].sources.map((s) => [s.name, s.pick])).toEqual([["Logo", { sourceRefId: "r1" }]]);
    expect(groups[3].sources.map((s) => s.name)).toEqual(["Lamp"]);
  });

  it("the chosen image is named as the picker names it", () => {
    const prod = prodWith();
    const entries = [entry("a", null, 1, { prompt: "a gondola at dusk" })];
    expect(chosenSource({ sourceRefId: "r2" }, prod, entries, media)?.name).toBe("Lamp");
    expect(chosenSource({ sourcePath: "out/suite/a.png" }, prod, entries, media)?.name).toBe("a gondola at dusk");
    expect(chosenSource({ sourcePath: "boards/0100/shot-0100-a.jpg" }, prod, entries, media)?.name).toBe("Shot 0100");
    expect(chosenSource({ sourcePath: "boards/0001.jpg" }, prod, entries, media)?.name).toBe("0001.jpg");
    expect(chosenSource({}, prod, entries, media)).toBeNull();
  });
});

function canvasProps(over: Record<string, unknown> = {}) {
  return { prodId: "p1", entry: entry("a", null, 1), compare: null, before: null, busy: false, onSaveAsReference: () => {}, onDelete: () => {}, ...over };
}

describe("Use as frame for shot…, on the canvas", () => {
  it("is a toolbar button and a right-click item; it says why when there are no shots", async () => {
    const onUseAsFrame = vi.fn();
    await act(async () => { root!.render(createElement(SuiteCanvas, canvasProps({ onUseAsFrame, frameBlocked: null }))); });
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="suite-use-as-frame"]')!;
    expect(Array.from(document.querySelectorAll(".suite-canvas-actions button")).map((b) => b.textContent)).toEqual(["Use as frame for shot…", "Save as reference", "Delete"]);
    expect(btn.disabled).toBe(false);
    await click(btn);
    expect(onUseAsFrame).toHaveBeenCalledTimes(1);

    await act(async () => {
      document.querySelector(".suite-canvas-img")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    });
    const item = buttonNamed("Use as frame for shot…", document.querySelector(".session-context-menu")!);
    await click(item);
    expect(onUseAsFrame).toHaveBeenCalledTimes(2);

    await act(async () => { root!.render(createElement(SuiteCanvas, canvasProps({ onUseAsFrame, frameBlocked: "This production has no shots yet: they come from the script." }))); });
    const blocked = document.querySelector<HTMLButtonElement>('[data-testid="suite-use-as-frame"]')!;
    expect(blocked.disabled).toBe(true);
    expect(blocked.title).toBe("This production has no shots yet: they come from the script.");
  });

  it("is off for a result still rendering or one that failed; the last action shows under the toolbar", async () => {
    await act(async () => {
      root!.render(createElement(SuiteCanvas, canvasProps({ onUseAsFrame: () => {}, entry: entry("f", null, 1, { error: "boom", outputPath: "" }), status: "Shot 0100 shows this image now." })));
    });
    expect(document.querySelector<HTMLButtonElement>('[data-testid="suite-use-as-frame"]')!.disabled).toBe(true);
    expect(buttonNamed("Save as reference")!.disabled).toBe(true);
    expect(document.querySelector('[data-testid="suite-canvas-status"]')?.textContent).toBe("Shot 0100 shows this image now.");
  });
});

function panelProps(draft: SuiteDraft, over: Record<string, unknown> = {}) {
  return {
    prod: prodWith(),
    draft,
    onDraftChange: () => {},
    models: [{ id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null }],
    upscaleModelIds: [],
    promptRefs: [],
    schema: null,
    submitting: false,
    error: null,
    providerName: "OpenArt",
    providerAvailable: true,
    entries: [],
    branchParent: null,
    onStartFresh: () => {},
    onSubmit: () => {},
    ...over,
  };
}
const gen: SuiteDraft = { mode: "generate", prompt: "a gondola", model: "openart:x", resolution: "1k", refIds: [] };

describe("the prompt panel", () => {
  it("names its modes Generate · Edit · Upscale and shows no separate quote line", async () => {
    await act(async () => { root!.render(createElement(SuitePromptPanel, panelProps(gen))); });
    expect(Array.from(document.querySelectorAll(".suite-prompt-tab")).map((t) => t.textContent)).toEqual(["Generate", "Edit", "Upscale"]);
    expect(document.body.textContent).not.toMatch(/Last quote/);
  });

  it("Starting from [image] · Start fresh", async () => {
    const onStartFresh = vi.fn();
    const parent = entry("a", null, 1, { prompt: "a red velvet gondola interior" });
    await act(async () => { root!.render(createElement(SuitePromptPanel, panelProps(gen, { branchParent: parent, onStartFresh }))); });
    const banner = document.querySelector('[data-testid="suite-starting-from"]')!;
    expect(banner.querySelector("img")?.getAttribute("src")).toBe("cascade-media://p1/out%2Fsuite%2Fa.png?thumb=1");
    expect(banner.querySelector(".suite-branch-words")?.textContent).toBe("Starting from “a red velvet gondola interior”");
    await click(buttonNamed("Start fresh", banner));
    expect(onStartFresh).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toMatch(/Branching from|Run as new root/);
  });

  it("Edit takes the image on the canvas when none is chosen", async () => {
    const changes: Partial<SuiteDraft>[] = [];
    const shown = entry("a", null, 1);
    await act(async () => { root!.render(createElement(SuitePromptPanel, panelProps(gen, { onDraftChange: (p: Partial<SuiteDraft>) => changes.push(p), shown, entries: [shown] }))); });
    await click(buttonNamed("Edit"));
    expect(changes.at(-1)).toEqual({ mode: "edit", sourcePath: "out/suite/a.png" });
  });

  it("the image to edit is chosen in a picker: grouped, searchable, Enter picks the first match", async () => {
    const changes: Partial<SuiteDraft>[] = [];
    const entries = [entry("a", null, 1, { prompt: "a gondola at dusk" })];
    const draft: SuiteDraft = { mode: "edit", prompt: "darker", model: "openart:x", resolution: "1k", refIds: [], sourceRefId: "r1" };
    await act(async () => { root!.render(createElement(SuitePromptPanel, panelProps(draft, { onDraftChange: (p: Partial<SuiteDraft>) => changes.push(p), entries }))); });
    const field = document.querySelector('[data-testid="suite-source"]')!;
    expect(field.querySelector(".suite-source-name")?.textContent).toBe("Logo");
    await click(buttonNamed("Change…", field));
    const picker = document.querySelector('[data-testid="suite-source-picker"]')!;
    expect(Array.from(picker.querySelectorAll(".suite-src-group h4")).map((h) => h.textContent)).toEqual(["Recent results 1", "Storyboard frames 1", "Uncategorized 1", "Props 1"]);
    expect(picker.querySelector(".suite-src-tile.chosen span")?.textContent).toBe("Logo");
    const search = picker.querySelector<HTMLInputElement>('input[type="search"]')!;
    await type(search, "city");
    expect(Array.from(picker.querySelectorAll(".suite-src-tile span")).map((s) => s.textContent)).toEqual(["Shot 0100"]);
    await key(search, "Enter");
    expect(changes.at(-1)).toEqual({ sourceRefId: undefined, sourcePath: "boards/0100/shot-0100-a.jpg" });
    expect(document.querySelector('[data-testid="suite-source-picker"]')).toBeNull();

    await click(buttonNamed("Change…", field));
    await click(Array.from(document.querySelectorAll(".suite-src-tile")).find((t) => t.textContent === "Lamp"));
    expect(changes.at(-1)).toEqual({ sourceRefId: "r2", sourcePath: undefined });
    await click(buttonNamed("Change…", field));
    await key(document.querySelector('[data-testid="suite-source-picker"]')!, "Escape");
    expect(document.querySelector('[data-testid="suite-source-picker"]')).toBeNull();
  });
});

describe("portrait sizes in the image form", () => {
  function form(aspectRatio: string, schema: Partial<CliModelSchema> | null, onAspectRatioChange = vi.fn()) {
    return createElement(ImageGenForm, {
      models: [{ id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null }],
      model: "openart:x",
      onModelChange: () => {},
      resolution: "1k",
      onResolutionChange: () => {},
      aspectRatio: aspectRatio as any,
      onAspectRatioChange,
      schema: schema as CliModelSchema | null,
      params: {},
      onParamsChange: () => {},
      persistKey: "t",
      prompt: "",
      onPromptChange: () => {},
      promptRefs: [],
      render: "controls",
    });
  }
  const options = () => Array.from(document.querySelectorAll<HTMLSelectElement>("select")).find((s) => s.closest("label")?.textContent?.startsWith("Aspect ratio"))!;

  it("offers the upright sizes the model lists", async () => {
    const schema = { jobType: "image", cliVersion: null, fetchedAt: 0, fields: [], aspectRatios: ["16:9", "4:5", "9:16"], durations: [], roles: [], raw: null };
    await act(async () => { root!.render(form("16:9", schema)); });
    expect(Array.from(options().options).map((o) => o.value)).toEqual(["1:1", "4:3", "16:9", "4:5", "9:16"]);
    await act(async () => { root!.render(form("16:9", null)); });
    expect(Array.from(options().options).map((o) => o.value)).toEqual(["1:1", "4:3", "16:9"]);
  });

  it("a size the newly chosen model does not offer goes back to 16:9 once its options are known", async () => {
    const change = vi.fn();
    await act(async () => { root!.render(form("9:16", null, change)); });
    expect(options().value).toBe("9:16");
    expect(change).not.toHaveBeenCalled();
    const schema = { jobType: "image", cliVersion: null, fetchedAt: 0, fields: [], aspectRatios: ["1:1", "16:9"], durations: [], roles: [], raw: null };
    await act(async () => { root!.render(form("9:16", schema, change)); });
    expect(change).toHaveBeenCalledWith("16:9");
  });
});

describe("Use as frame for shot…, end to end in the suite", () => {
  it("opens the shot picker, puts the image on the picked shot, and says so", async () => {
    const shown = entry("a", null, 1);
    const session: SuiteSession = { version: 1, entries: [shown], selectedId: "a", draft: { ...gen } };
    const prod = prodWith();
    const after = { ...prod, meta: { ...prod.meta } };
    const useSuiteEntryAsFrame = vi.fn(async () => ({ shotNumber: "0200", production: after }));
    (globalThis as any).window.cascade = {
      loadSuiteSession: async () => session,
      saveSuiteSession: async () => {},
      modelOptions: async () => null,
      useSuiteEntryAsFrame,
    };
    const onProdChange = vi.fn();
    await act(async () => {
      root!.render(createElement(ImageSuite, {
        prod,
        onProdChange,
        models: [{ id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null }],
        providerName: "OpenArt",
        providerAvailable: true,
        seed: null,
        onSeedConsumed: () => {},
      }));
    });
    await act(async () => { await Promise.resolve(); });
    await click(document.querySelector('[data-testid="suite-use-as-frame"]'));
    const picker = document.querySelector('[data-testid="shot-picker"]')!;
    expect(picker.getAttribute("aria-label")).toBe("Use as frame for shot");
    await click(picker.querySelector('button.shot-pick-tile[data-shot="s2"]'));
    await act(async () => { await Promise.resolve(); });
    expect(useSuiteEntryAsFrame).toHaveBeenCalledWith("p1", "a", "s2");
    expect(onProdChange).toHaveBeenCalledWith(after);
    expect(document.querySelector('[data-testid="shot-picker"]')).toBeNull();
    expect(document.querySelector('[data-testid="suite-canvas-status"]')?.textContent).toBe("Shot 0200 shows this image now, on the storyboard and in the animatic.");
  });

  it("a failure shows in the picker, which stays open", async () => {
    const session: SuiteSession = { version: 1, entries: [entry("a", null, 1)], selectedId: "a", draft: { ...gen } };
    (globalThis as any).window.cascade = {
      loadSuiteSession: async () => session,
      saveSuiteSession: async () => {},
      modelOptions: async () => null,
      useSuiteEntryAsFrame: async () => { throw new Error("Error invoking remote method 'suite:useAsFrame': Error: That shot is no longer in the production."); },
    };
    await act(async () => {
      root!.render(createElement(ImageSuite, {
        prod: prodWith(),
        onProdChange: () => {},
        models: [{ id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null }],
        providerName: "OpenArt",
        providerAvailable: true,
        seed: null,
        onSeedConsumed: () => {},
      }));
    });
    await act(async () => { await Promise.resolve(); });
    await click(document.querySelector('[data-testid="suite-use-as-frame"]'));
    await click(document.querySelector('button.shot-pick-tile[data-shot="s1"]'));
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector('[data-testid="shot-picker"] [role="alert"]')?.textContent).toBe("That shot is no longer in the production.");
  });
});
