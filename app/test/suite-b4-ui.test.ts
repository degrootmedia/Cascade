/**
 * Image Suite (B4):
 *  - the cost shows once, on the button; the mode tabs read Generate · Edit · Upscale;
 *  - the image's result actions (ResultActions), on the canvas, its right-click and History's: "Use in…" (a shot's
 *    frame, a Mograph video), Save as reference…, Edit this image, Show in folder, Delete…;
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
import { REF_TAG_SURFACES } from "../src/renderer/src/components/production/ref-tag-menu.js";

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

/** An image made from another suite image (an Edit, or an Upscale): its source is that image's file. */
const madeFrom = (id: string, from: string, n: number, kind: "edit" | "upscale" = "edit"): SuiteEntry =>
  entry(id, null, n, { kind, sourcePath: `out/suite/${from}.png` });

describe("History groups", () => {
  it("an edit or upscale sits one level under the image it was made from (an edit of an edit too); the group with the newest image is first", () => {
    const groups = suiteHistoryGroups([entry("a", null, 1), madeFrom("b", "a", 2), entry("c", null, 3), madeFrom("d", "b", 4), madeFrom("e", "c", 5, "upscale")]);
    expect(groups.map((g) => [g.root.id, g.variations.map((v) => v.id)])).toEqual([
      ["c", ["e"]],
      ["a", ["d", "b"]],
    ]);
  });

  it("a Generate is never under another image, even one an older suite filed it under (the image selected when it was made)", () => {
    // `b` and `c` were filed under `a` by the suite before 2026-12-08 (a stored parentId, no source): they regroup.
    const groups = suiteHistoryGroups([entry("a", null, 1), entry("b", "a", 2), entry("c", "b", 3)]);
    expect(groups.map((g) => [g.root.id, g.variations.map((v) => v.id)])).toEqual([
      ["c", []],
      ["b", []],
      ["a", []],
    ]);
  });

  it("an edit of a reference or a frame heads its own group: its source is not in History", () => {
    const groups = suiteHistoryGroups([entry("a", null, 1), entry("b", null, 2, { kind: "edit", sourceRefId: "r1" }), entry("c", null, 3, { kind: "edit", sourcePath: "boards/0100/shot-0100-a.jpg" })]);
    expect(groups.map((g) => g.root.id)).toEqual(["c", "b", "a"]);
  });

  it("an image whose source was deleted heads its own group; a loop in the sources does not hang", () => {
    const groups = suiteHistoryGroups([madeFrom("a", "gone", 1), madeFrom("x", "y", 2), madeFrom("y", "x", 3)]);
    expect(groups.map((g) => g.root.id).sort()).toEqual(["a", "x"]);
  });

  it("the rail folds a group away from its head, and shows it again", async () => {
    await act(async () => {
      root!.render(createElement(SuiteHistoryRail, { prodId: "p1", entries: [entry("a", null, 1), madeFrom("b", "a", 2), madeFrom("c", "a", 3)], selectedId: null, onSelect: () => {}, onDelete: () => {} }));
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
  return { prodId: "p1", entry: entry("a", null, 1), compare: null, before: null, busy: false, actions: null, ...over };
}
const menuWords = () => Array.from(document.querySelectorAll(".session-context-menu .ctx-item")).map((b) => b.textContent);

describe("the canvas's result actions", () => {
  it("shows the image's actions on the toolbar, in the shared order, and the same first on right-click", async () => {
    const frame = vi.fn();
    const toVideo = vi.fn();
    const actions = {
      use: [
        { label: "Use as frame for shot…", onClick: frame, testId: "suite-use-as-frame" },
        { label: "Add to Mograph video…", onClick: toVideo, testId: "suite-to-mograph" },
      ],
      reference: { onClick: () => {} },
      edit: { label: "Edit this image", onClick: () => {} },
      folder: { onClick: () => {} },
      remove: { onClick: () => {} },
    };
    await act(async () => { root!.render(createElement(SuiteCanvas, canvasProps({ actions }))); });
    expect(Array.from(document.querySelector(".suite-canvas-actions")!.children).map((c) => c.textContent)).toEqual(["Use in… ▾", "Save as reference…", "Edit this image", "Show in folder", "Delete…"]);
    await click(document.querySelector('[data-testid="result-use"]'));
    expect(Array.from(document.querySelectorAll('.result-use-menu [role="menuitem"]')).map((b) => b.textContent)).toEqual(["Use as frame for shot…", "Add to Mograph video…"]);
    await click(document.querySelector('[data-testid="suite-use-as-frame"]'));
    expect(frame).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".result-use-menu")).toBeNull();

    await act(async () => {
      document.querySelector(".suite-canvas-img")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    });
    const words = menuWords();
    expect(words.slice(0, 6)).toEqual(["Use as frame for shot…", "Add to Mograph video…", "Save as reference…", "Edit this image", "Show in folder", "Delete…"]);
    // Show in folder once: the picture's own "Open file folder" gives way to it.
    expect(words).not.toContain("Open file folder");
    await click(buttonNamed("Add to Mograph video…", document.querySelector(".session-context-menu")!));
    expect(toVideo).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".session-context-menu")).toBeNull();
  });

  it("leaves an action that is off out of the right-click menu, and the last action shows under the toolbar", async () => {
    const actions = { use: [{ label: "Use as frame for shot…", onClick: () => {}, disabled: true, title: "This production has no shots yet: they come from the script." }], remove: { onClick: () => {} } };
    await act(async () => { root!.render(createElement(SuiteCanvas, canvasProps({ actions, status: "Shot 0100 shows this image now." }))); });
    const only = buttonNamed("Use as frame for shot…")!;
    expect(only.disabled).toBe(true);
    expect(only.title).toBe("This production has no shots yet: they come from the script.");
    expect(document.querySelector('[data-testid="suite-canvas-status"]')?.textContent).toBe("Shot 0100 shows this image now.");
    await act(async () => {
      document.querySelector(".suite-canvas-img")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    });
    expect(menuWords()[0]).toBe("Delete…");
    expect(menuWords()).toContain("Open file folder");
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

  it("says nothing about where the next image is filed (no Starting from, no Start fresh), with a picture shown", async () => {
    const shown = entry("a", null, 1, { prompt: "a red velvet gondola interior" });
    await act(async () => { root!.render(createElement(SuitePromptPanel, panelProps(gen, { entries: [shown], shown }))); });
    expect(document.querySelector('[data-testid="suite-starting-from"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Starting from|Start fresh|Branching from|Run as new root/);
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
      tagSurface: REF_TAG_SURFACES.imageSuite,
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

describe("resolutions in the image form", () => {
  function form(resolution: string, schema: Partial<CliModelSchema> | null, onResolutionChange = vi.fn()) {
    return createElement(ImageGenForm, {
      models: [{ id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null }],
      model: "openart:x",
      onModelChange: () => {},
      resolution,
      onResolutionChange,
      aspectRatio: "16:9",
      onAspectRatioChange: () => {},
      schema: schema as CliModelSchema | null,
      params: {},
      onParamsChange: () => {},
      persistKey: "t",
      prompt: "",
      onPromptChange: () => {},
      promptRefs: [],
      tagSurface: REF_TAG_SURFACES.imageSuite,
      render: "controls",
    });
  }
  const box = () => Array.from(document.querySelectorAll<HTMLSelectElement>("select")).find((s) => s.closest("label")?.textContent?.startsWith("Resolution"))!;
  const tiers = () => Array.from(box().options).map((o) => o.value);
  /** A schema as `model get` gives it: `resolution` lists the model's own tiers (Nano Banana 3 lists 8k), or is absent. */
  const schemaWith = (values?: string[]) => ({
    jobType: "image", cliVersion: null, fetchedAt: 0, aspectRatios: ["16:9"], durations: [], roles: [], raw: null,
    fields: values ? [{ name: "resolution", flag: "resolution", aliases: [], kind: "enum", group: "basic", values, default: values[0] }] : [],
  }) as unknown as CliModelSchema;

  it("offers the tiers the model lists, 8k included", async () => {
    await act(async () => { root!.render(form("4k", schemaWith(["1k", "2k", "4k", "8k"]))); });
    expect(tiers()).toEqual(["1k", "2k", "4k", "8k"]);
    expect(box().value).toBe("4k");
  });

  it("offers the stock tiers for a model that lists none, and before its options are known", async () => {
    await act(async () => { root!.render(form("2k", schemaWith())); });
    expect(tiers()).toEqual(["1k", "2k", "4k"]);
    await act(async () => { root!.render(form("2k", null)); });
    expect(tiers()).toEqual(["1k", "2k", "4k"]);
  });

  it("picking 8k reports 8k", async () => {
    const change = vi.fn();
    await act(async () => { root!.render(form("4k", schemaWith(["1k", "2k", "4k", "8k"]), change)); });
    await act(async () => {
      box().value = "8k";
      box().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith("8k");
  });

  it("shows an 8k pick as saved while the model's options load, then as the tier it is sent as; the pick is never changed for the user", async () => {
    const change = vi.fn();
    await act(async () => { root!.render(form("8k", null, change)); });
    expect(box().value).toBe("8k");
    // A model without 8k: main sends the closest tier it has (closestResolution), and the box shows that one.
    await act(async () => { root!.render(form("8k", schemaWith(["1k", "2k", "4k"]), change)); });
    expect(tiers()).toEqual(["1k", "2k", "4k"]);
    expect(box().value).toBe("4k");
    // Back on a model with 8k, the pick is there again.
    await act(async () => { root!.render(form("8k", schemaWith(["1k", "2k", "4k", "8k"]), change)); });
    expect(box().value).toBe("8k");
    expect(change).not.toHaveBeenCalled();
  });
});

const suiteProps =(prod: Production, onProdChange: (p: Production) => void = () => {}) => ({
  prod,
  onProdChange,
  models: [{ id: "openart:x", displayName: "X", description: "", imageInput: true, videoInput: false, cost: null }],
  providerName: "OpenArt",
  providerAvailable: true,
  seed: null,
  onSeedConsumed: () => {},
});
async function renderSuite(session: SuiteSession, cascade: Record<string, unknown>, prod = prodWith(), onProdChange: (p: Production) => void = () => {}) {
  (globalThis as any).window.cascade = { loadSuiteSession: async () => session, saveSuiteSession: async () => {}, modelOptions: async () => null, ...cascade };
  await act(async () => { root!.render(createElement(ImageSuite, suiteProps(prod, onProdChange))); });
  await act(async () => { await Promise.resolve(); });
}
const toolbar = () => Array.from(document.querySelector(".suite-canvas-actions")?.children ?? []).map((c) => c.textContent);
const openUse = () => click(document.querySelector('.suite-canvas [data-testid="result-use"]'));

describe("Use as frame for shot…, end to end in the suite", () => {
  it("opens the shot picker, puts the image on the picked shot, and says so", async () => {
    const session: SuiteSession = { version: 1, entries: [entry("a", null, 1)], selectedId: "a", draft: { ...gen } };
    const prod = prodWith();
    const after = { ...prod, meta: { ...prod.meta } };
    const useSuiteEntryAsFrame = vi.fn(async () => ({ shotNumber: "0200", production: after }));
    const onProdChange = vi.fn();
    await renderSuite(session, { useSuiteEntryAsFrame }, prod, onProdChange);
    expect(toolbar()).toEqual(["Use in… ▾", "Save as reference…", "Edit this image", "Show in folder", "Delete…"]);
    await openUse();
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
    await renderSuite(session, {
      useSuiteEntryAsFrame: async () => { throw new Error("Error invoking remote method 'suite:useAsFrame': Error: That shot is no longer in the production."); },
    });
    await openUse();
    await click(document.querySelector('[data-testid="suite-use-as-frame"]'));
    await click(document.querySelector('button.shot-pick-tile[data-shot="s1"]'));
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector('[data-testid="shot-picker"] [role="alert"]')?.textContent).toBe("That shot is no longer in the production.");
  });

  it("is off, saying why, when the production has no shots", async () => {
    const session: SuiteSession = { version: 1, entries: [entry("a", null, 1)], selectedId: "a", draft: { ...gen } };
    await renderSuite(session, {}, prodWith({ scenes: [] }));
    await openUse();
    const item = document.querySelector<HTMLButtonElement>('[data-testid="suite-use-as-frame"]')!;
    expect(item.disabled).toBe(true);
    expect(item.title).toBe("This production has no shots yet: they come from the script.");
  });

  it("an image still rendering can only be deleted", async () => {
    const pending = { historyId: "h1", prompt: "prompt f", model: "openart:x", at: at(1) };
    const session: SuiteSession = { version: 1, entries: [entry("f", null, 1, { outputPath: "", pending })], selectedId: "f", draft: { ...gen } };
    await renderSuite(session, {});
    expect(toolbar()).toEqual(["Delete…"]);
  });
});

describe("Add to Mograph video…, from Image Suite", () => {
  it("lists the production's videos newest first, adds the image to the picked one, and says so", async () => {
    const session: SuiteSession = { version: 1, entries: [entry("a", null, 1)], selectedId: "a", draft: { ...gen } };
    const listMographs = vi.fn(async () => [
      { id: "v1", title: "Old sting", productionId: "p1", createdAt: at(1), updatedAt: at(1) },
      { id: "v2", title: "Logo sting", productionId: "p1", createdAt: at(2), updatedAt: at(5) },
    ]);
    const addMographFromProduction = vi.fn(async () => ({}));
    await renderSuite(session, { listMographs, addMographFromProduction });
    await openUse();
    await click(document.querySelector('[data-testid="suite-to-mograph"]'));
    await act(async () => { await Promise.resolve(); });
    const picker = document.querySelector('[data-testid="mograph-video-picker"]')!;
    expect(picker.querySelector("h3")?.textContent).toBe("Add this image to a Mograph video");
    expect(listMographs).toHaveBeenCalledWith("p1");
    expect(Array.from(picker.querySelectorAll("button[data-video]")).map((b) => b.getAttribute("data-video"))).toEqual(["v2", "v1"]);
    await click(picker.querySelector('button[data-video="v2"]'));
    await act(async () => { await Promise.resolve(); });
    expect(addMographFromProduction).toHaveBeenCalledWith("v2", "image:a");
    expect(document.querySelector('[data-testid="mograph-video-picker"]')).toBeNull();
    expect(document.querySelector('[data-testid="suite-canvas-status"]')?.textContent).toBe("This image is in the assets of the Mograph video “Logo sting” now.");
  });

  it("says so when the production has no video yet", async () => {
    const session: SuiteSession = { version: 1, entries: [entry("a", null, 1)], selectedId: "a", draft: { ...gen } };
    await renderSuite(session, { listMographs: async () => [] });
    await openUse();
    await click(document.querySelector('[data-testid="suite-to-mograph"]'));
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector('[data-testid="mograph-video-picker"] .shot-pick-empty')?.textContent).toBe("This production has no Mograph video yet: make one in Mograph Suite first.");
  });
});

describe("History, empty", () => {
  it("names one of the production's references for @, when it has one", async () => {
    await act(async () => { root!.render(createElement(SuiteHistoryRail, { prodId: "p1", entries: [], selectedId: null, onSelect: () => {}, onDelete: () => {}, exampleRef: "Logo" })); });
    expect(document.querySelector(".suite-rail-empty")?.textContent).toBe("No images yet: describe one and press Generate. Type @ to use a reference, like Logo.");
    expect(document.querySelector(".suite-rail-empty .example-tag")?.textContent).toBe("Logo");
    await act(async () => { root!.render(createElement(SuiteHistoryRail, { prodId: "p1", entries: [], selectedId: null, onSelect: () => {}, onDelete: () => {} })); });
    expect(document.querySelector(".suite-rail-empty")?.textContent).toBe("No images yet: describe one and press Generate.");
  });
});

describe("History's right-click", () => {
  it("acts on the image right-clicked, not the one shown, and names it", async () => {
    const session: SuiteSession = { version: 1, entries: [entry("a", null, 1), entry("b", null, 2, { prompt: "a gondola at dusk" })], selectedId: "a", draft: { ...gen } };
    const prod = prodWith();
    const useSuiteEntryAsFrame = vi.fn(async () => ({ shotNumber: "0100", production: prod }));
    await renderSuite(session, { useSuiteEntryAsFrame }, prod);
    await act(async () => {
      document.querySelector('.suite-rail-row[data-entry="b"] .suite-rail-thumb')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    });
    expect(menuWords().slice(0, 6)).toEqual(["Use as frame for shot…", "Add to Mograph video…", "Save as reference…", "Edit this image", "Show in folder", "Delete…"]);
    await click(buttonNamed("Use as frame for shot…", document.querySelector(".session-context-menu")!));
    await click(document.querySelector('button.shot-pick-tile[data-shot="s1"]'));
    await act(async () => { await Promise.resolve(); });
    expect(useSuiteEntryAsFrame).toHaveBeenCalledWith("p1", "b", "s1");
    expect(document.querySelector('[data-testid="suite-canvas-status"]')?.textContent).toBe("Shot 0100 shows “a gondola at dusk” now, on the storyboard and in the animatic.");
  });
});

describe("8k in the suite, end to end", () => {
  it("offers 8k for a model that lists it, and sends 8k when it is picked", async () => {
    const schema = {
      jobType: "image", cliVersion: null, fetchedAt: 0, aspectRatios: ["16:9"], durations: [], roles: [], raw: null,
      fields: [{ name: "resolution", flag: "resolution", aliases: [], kind: "enum", group: "basic", values: ["1k", "2k", "4k", "8k"], default: "1k" }],
    };
    let sent: { resolution?: string } | null = null;
    const session: SuiteSession = { version: 1, entries: [], selectedId: null, draft: { ...gen, resolution: "4k" } };
    await renderSuite(session, {
      modelOptions: async () => schema,
      generateSuiteImage: (_id: string, req: { resolution?: string }) => {
        sent = req;
        return new Promise(() => {});
      },
    });
    await act(async () => { await Promise.resolve(); });
    const box = Array.from(document.querySelectorAll<HTMLSelectElement>(".suite-prompt select")).find((s) => s.closest("label")?.textContent?.startsWith("Resolution"))!;
    expect(Array.from(box.options).map((o) => o.value)).toEqual(["1k", "2k", "4k", "8k"]);
    expect(box.value).toBe("4k");
    await act(async () => {
      box.value = "8k";
      box.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(box.value).toBe("8k");
    await click(document.querySelector(".suite-prompt .prod-edit-go"));
    expect(sent!.resolution).toBe("8k");
  });
});

describe("a failed generation in the suite", () => {
  it("shows what main said, without Electron's wrapper or the error's class name", async () => {
    const session: SuiteSession = { version: 1, entries: [], selectedId: null, draft: { ...gen } };
    await renderSuite(session, {
      generateSuiteImage: async () => {
        // What the renderer is handed when main's handler throws a GenerationFailedError.
        throw new Error("Error invoking remote method 'suite:generate': GenerationFailedError: Higgsfield generation failed (job 8c8bc1ca…). Higgsfield gave no reason. Sending it again can go through.");
      },
    });
    await click(document.querySelector(".suite-prompt .prod-edit-go"));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector(".suite-prompt .error-text")?.textContent).toBe("Higgsfield generation failed (job 8c8bc1ca…). Higgsfield gave no reason. Sending it again can go through.");
  });
});
