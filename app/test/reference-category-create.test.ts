/**
 * Feature #76: "New category" inside the save-as-reference category dropdown.
 *
 * Three layers, each pinned here:
 *  - the shared name rules and main's find-or-create (trimmed, one category
 *    per name whatever the letter case, kept across a save and a reload, an
 *    image and a video saved straight into it);
 *  - the popup itself (the pinned entry, the name field, Enter/Create,
 *    Escape/Back, the duplicate and failure paths, never saving past an
 *    open field);
 *  - the workspace end to end (a pasted image saved into a category made
 *    from the popup lands in it, and the category survives the
 *    whole-document save that writes the reference).
 */
import { afterAll, afterEach, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { Production } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/opencode/cascade-ref-category-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { cleanReferenceCategoryName, findReferenceCategoryByName, referenceCategoryNameError, REFERENCE_CATEGORY_NAME_MAX } from "../src/shared/ref-categories.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";
import { ipcContract } from "../src/shared/ipc.js";
import { createReferenceCategory, saveGenerationAsReference } from "../src/main/pipeline.js";
import { applyRendererState, loadProduction, saveProduction, resetProductionLoadCacheForTests } from "../src/main/productions.js";
import type { ProductionFile } from "../src/main/productions.js";
import { NamePromptHost, askReferenceSave, NEW_CATEGORY_OPTION, type ReferenceSaveChoice } from "../src/renderer/src/components/NamePromptDialog.js";
import { referenceCategoryCreator } from "../src/renderer/src/components/reference-category-create.js";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
class FRStub {
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  readAsDataURL(): void { queueMicrotask(() => { this.result = "data:image/png;base64,UEFTVEVE"; this.onload?.(); }); }
}
(globalThis as Record<string, unknown>).FileReader = FRStub;

function baseProduction(overrides: Partial<Production> = {}): Production {
  return {
    meta: { id: "p1", name: "Prod", folder: "C:/workspace/prod", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    currentStep: 2,
    visualStyle: "",
    styles: [],
    scenes: [],
    characters: [],
    products: [],
    references: [],
    referenceCategories: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    ...overrides,
  } as Production;
}

// ---------------------------------------------------------------- rules + main

describe("reference category name rules", () => {
  it("rejects an empty or whitespace-only name, and one that is too long", () => {
    expect(referenceCategoryNameError("")).toBeTruthy();
    expect(referenceCategoryNameError("   \t ")).toBeTruthy();
    expect(referenceCategoryNameError("x".repeat(REFERENCE_CATEGORY_NAME_MAX + 1))).toBeTruthy();
    expect(referenceCategoryNameError("x".repeat(REFERENCE_CATEGORY_NAME_MAX))).toBeNull();
    expect(referenceCategoryNameError("  Props  ")).toBeNull();
  });

  it("trims the stored name and matches an existing one whatever the letter case", () => {
    expect(cleanReferenceCategoryName("  Night Sets \n")).toBe("Night Sets");
    const cats = [{ id: "c1", name: "Props" }, { id: "c2", name: " Night Sets " }];
    expect(findReferenceCategoryByName(cats, "props")?.id).toBe("c1");
    expect(findReferenceCategoryByName(cats, "  PROPS ")?.id).toBe("c1");
    expect(findReferenceCategoryByName(cats, "night sets")?.id).toBe("c2");
    expect(findReferenceCategoryByName(cats, "Prop")).toBeUndefined();
    expect(findReferenceCategoryByName(cats, "   ")).toBeUndefined();
  });
});

describe("createReferenceCategory (main)", () => {
  it("adds a trimmed category and answers with it", () => {
    const p = baseProduction({ referenceCategories: [{ id: "c1", name: "Props" }] });
    const { category, existed } = createReferenceCategory(p, "  Vehicles  ");
    expect(existed).toBe(false);
    expect(category.name).toBe("Vehicles");
    expect(category.id).toBeTruthy();
    expect(p.referenceCategories).toEqual([{ id: "c1", name: "Props" }, { id: category.id, name: "Vehicles" }]);
  });

  it("answers with the existing category instead of making a second one (any letter case)", () => {
    const p = baseProduction({ referenceCategories: [{ id: "c1", name: "Props", tileSize: 200 }] });
    const { category, existed } = createReferenceCategory(p, " pRoPs ");
    expect(existed).toBe(true);
    expect(category).toEqual({ id: "c1", name: "Props", tileSize: 200 });
    expect(p.referenceCategories).toHaveLength(1);
  });

  it("refuses an empty, whitespace-only or non-text name and changes nothing", () => {
    const p = baseProduction({ referenceCategories: [{ id: "c1", name: "Props" }] });
    expect(() => createReferenceCategory(p, "   ")).toThrow();
    expect(() => createReferenceCategory(p, "")).toThrow();
    expect(() => createReferenceCategory(p, undefined)).toThrow();
    expect(p.referenceCategories).toEqual([{ id: "c1", name: "Props" }]);
  });

  it("is still there after the project is saved and opened again, with an image and a video saved into it", () => {
    const folder = path.join(dataDir, "assets-reopen");
    fs.mkdirSync(path.join(folder, "boards/0100"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards/0100/frame.png"), "frame-bytes");
    fs.writeFileSync(path.join(folder, "boards/0100/clip.mp4"), "clip-bytes");
    saveProduction(baseProduction({ meta: { ...baseProduction().meta, id: "cat-reopen", folder } }) as unknown as ProductionFile);

    // The popup's order: make the category (saved), then save the reference into it.
    const p = loadProduction("cat-reopen")!;
    const { category } = createReferenceCategory(p, "Vehicles");
    saveProduction(p);
    const again = loadProduction("cat-reopen")!;
    const image = saveGenerationAsReference(again, "boards/0100/frame.png", { name: "Hero car", categoryId: category.id });
    const video = saveGenerationAsReference(again, "boards/0100/clip.mp4", { name: "Car pass", categoryId: category.id });
    expect(image.categoryId).toBe(category.id);
    expect(video.categoryId).toBe(category.id);
    expect(video.media).toBe("video");
    saveProduction(again);

    resetProductionLoadCacheForTests();
    const reopened = loadProduction("cat-reopen")!;
    expect(reopened.referenceCategories).toEqual([{ id: category.id, name: "Vehicles" }]);
    expect((reopened.references ?? []).map((r) => [r.name, r.categoryId, r.media ?? "image"])).toEqual([
      ["Hero car", category.id, "image"],
      ["Car pass", category.id, "video"],
    ]);
    // A second try at the same name after reopening still makes no duplicate.
    expect(createReferenceCategory(reopened, "VEHICLES")).toEqual({ category: { id: category.id, name: "Vehicles" }, existed: true });
  });

  it("is an ordinary category to the renderer's own saves (kept, renamable like any other)", () => {
    const fresh = baseProduction();
    const { category } = createReferenceCategory(fresh, "Vehicles");
    const renderer = baseProduction({ referenceCategories: [{ ...category, name: "Cars", tileSize: 200 }] });
    const merged = applyRendererState(fresh as unknown as ProductionFile, renderer);
    expect(merged.referenceCategories).toEqual([{ id: category.id, name: "Cars", tileSize: 200 }]);
  });
});

describe("production:createReferenceCategory (IPC contract)", () => {
  it("is a channel of the contract with validated arguments", () => {
    expect(ipcContract["production:createReferenceCategory"]).toEqual({ method: "createReferenceCategory", kind: "invoke" });
    expect(() => validateIpcArgs("production:createReferenceCategory", ["p1", "Vehicles"])).not.toThrow();
    expect(() => validateIpcArgs("production:createReferenceCategory", ["p1"])).toThrow();
    expect(() => validateIpcArgs("production:createReferenceCategory", ["p1", 7])).toThrow();
    expect(() => validateIpcArgs("production:createReferenceCategory", ["p1", "x".repeat(257)])).toThrow();
    expect(() => validateIpcArgs("production:createReferenceCategory", ["", "Vehicles"])).toThrow();
  });
});

// ---------------------------------------------------------------- the popup

const flush = async (ms = 10) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function waitFor(what: string, cond: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await flush(10);
  }
  expect(cond(), what).toBe(true);
}

const form = (): HTMLFormElement | null => document.body.querySelector("form.modal") as HTMLFormElement | null;
const categorySelect = (): HTMLSelectElement | null => document.body.querySelector("#name-prompt-category") as HTMLSelectElement | null;
const newCategoryInput = (): HTMLInputElement | null => document.body.querySelector("#name-prompt-new-category") as HTMLInputElement | null;
const nameInput = (): HTMLInputElement => form()!.querySelector("input.name-prompt-input") as HTMLInputElement;
const saveButton = (): HTMLButtonElement => form()!.querySelector('button[type="submit"]') as HTMLButtonElement;
const buttonNamed = (label: string): HTMLButtonElement | null =>
  (Array.from(form()?.querySelectorAll("button") ?? []) as HTMLButtonElement[]).find((b) => b.textContent?.trim() === label) ?? null;
const alerts = (): string[] => Array.from(document.body.querySelectorAll('.modal [role="alert"]')).map((n) => n.textContent ?? "");
const note = (): string | null => document.body.querySelector(".name-prompt-note")?.textContent ?? null;
const optionLabels = (): string[] => Array.from(categorySelect()!.options).map((o) => o.textContent ?? "");

function typeInto(el: HTMLInputElement, text: string): void {
  const win = (globalThis as unknown as { window: { HTMLInputElement: typeof HTMLInputElement } }).window;
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
async function type(el: HTMLInputElement, text: string): Promise<void> {
  await act(async () => { typeInto(el, text); });
}
async function pick(value: string): Promise<void> {
  const select = categorySelect()!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function key(el: HTMLElement, k: string): Promise<KeyboardEvent> {
  const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  await act(async () => { el.dispatchEvent(ev); });
  return ev;
}
async function click(el: HTMLElement | null): Promise<void> {
  expect(el).toBeTruthy();
  await act(async () => { el!.click(); });
}
async function submit(): Promise<void> {
  await act(async () => { form()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
async function mount(...children: ReturnType<typeof createElement>[]): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  await act(async () => {
    root.render(createElement(Fragment, null, ...children));
    await new Promise((r) => setTimeout(r, 0));
  });
  return host;
}
afterEach(async () => {
  // Drain any dialog a failing test left open (the host's queue is module-level).
  for (let i = 0; i < 6 && form(); i++) {
    const back = buttonNamed("Back");
    if (back && !back.disabled) await click(back);
    const cancel = buttonNamed("Cancel");
    if (cancel && !cancel.disabled) await click(cancel);
    await flush(10);
  }
  for (const m of mounted.splice(0)) {
    await act(async () => { m.root.unmount(); });
    document.body.removeChild(m.host);
  }
});

const CATS = [{ id: "c1", name: "Props" }, { id: "c2", name: "Sets" }];

/** Open the popup the way every caller does; `result` settles with its answer. */
async function openPopup(opts: {
  categories?: { id: string; name: string }[];
  defaultCategoryId?: string;
  onCreateCategory?: (name: string) => Promise<{ id: string; name: string; existed?: boolean }>;
  onConfirm?: (choice: ReferenceSaveChoice) => Promise<string | null>;
  title?: string;
}): Promise<{ result: { value: ReferenceSaveChoice | null | undefined } }> {
  if (!mounted.length) await mount(createElement(NamePromptHost));
  const result: { value: ReferenceSaveChoice | null | undefined } = { value: undefined };
  await act(async () => {
    void askReferenceSave({
      title: opts.title ?? "Save as reference",
      initialName: "Saved Ref_001",
      categories: opts.categories ?? CATS,
      defaultCategoryId: opts.defaultCategoryId,
      onCreateCategory: opts.onCreateCategory,
      onConfirm: opts.onConfirm,
    }).then((v) => { result.value = v; });
  });
  await waitFor("popup shown", () => !!categorySelect());
  return { result };
}

describe("save-reference popup: New category", () => {
  it("pins a distinct New category entry above the categories, only when the caller can create one", async () => {
    await openPopup({ onCreateCategory: async (name) => ({ id: "new", name }) });
    const labels = optionLabels();
    expect(labels[0]).toMatch(/New category/);
    expect(categorySelect()!.options[0].value).toBe(NEW_CATEGORY_OPTION);
    // A rule that can't be picked separates the command from the categories.
    expect(categorySelect()!.options[1].disabled).toBe(true);
    expect(labels.slice(2)).toEqual(["Uncategorized", "Props", "Sets"]);
    expect(categorySelect()!.value, "the default pick is unchanged").toBe("");
    await click(buttonNamed("Cancel"));

    await openPopup({});
    expect(optionLabels()).toEqual(["Uncategorized", "Props", "Sets"]);
  });

  it("creates on Enter, shows the category at once, selects it, and the save carries it", async () => {
    const create = vi.fn(async (name: string) => ({ id: "c-new", name }));
    const { result } = await openPopup({ onCreateCategory: create, title: "Save image as reference" });
    await pick(NEW_CATEGORY_OPTION);
    const field = newCategoryInput();
    expect(field, "the name field replaces the dropdown").toBeTruthy();
    expect(categorySelect()).toBeNull();
    expect(document.activeElement, "the name field has focus").toBe(field);
    expect(saveButton().disabled, "no saving past an open field").toBe(true);

    await type(field!, "  Vehicles  ");
    const enter = await key(newCategoryInput()!, "Enter");
    expect(enter.defaultPrevented, "Enter creates the category, it does not submit the save").toBe(true);
    await waitFor("back on the dropdown", () => !!categorySelect());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith("Vehicles");
    expect(optionLabels()).toContain("Vehicles");
    expect(categorySelect()!.value).toBe("c-new");
    expect(note()).toMatch(/Vehicles.*created/);
    expect(result.value, "the save is still open").toBeUndefined();
    expect(saveButton().disabled).toBe(false);

    await submit();
    await waitFor("popup closed", () => !form());
    expect(result.value).toEqual({ name: "Saved Ref_001", categoryId: "c-new" });
  });

  it("creates with the Create button too (the video save)", async () => {
    const create = vi.fn(async (name: string) => ({ id: "c-vid", name }));
    const commit = vi.fn(async (_c: ReferenceSaveChoice) => null);
    const { result } = await openPopup({ onCreateCategory: create, onConfirm: commit, title: "Save video as reference" });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Drone shots");
    await click(buttonNamed("Create"));
    await waitFor("back on the dropdown", () => !!categorySelect());
    expect(categorySelect()!.value).toBe("c-vid");
    await submit();
    await waitFor("popup closed", () => !form());
    expect(commit).toHaveBeenCalledWith({ name: "Saved Ref_001", categoryId: "c-vid" });
    expect(result.value).toEqual({ name: "Saved Ref_001", categoryId: "c-vid" });
  });

  it("Escape and Back return to the dropdown with nothing changed, and the save goes on", async () => {
    const create = vi.fn(async (name: string) => ({ id: "c-new", name }));
    const { result } = await openPopup({ onCreateCategory: create, defaultCategoryId: "c2" });
    await type(nameInput(), "My frame");
    for (const leave of ["Escape", "Back"] as const) {
      await pick(NEW_CATEGORY_OPTION);
      await type(newCategoryInput()!, "Half typed");
      if (leave === "Escape") await key(newCategoryInput()!, "Escape");
      else await click(buttonNamed("Back"));
      expect(form(), "the save popup itself stays open").toBeTruthy();
      expect(newCategoryInput()).toBeNull();
      expect(categorySelect()!.value, "the earlier pick is kept").toBe("c2");
      expect(document.activeElement, "focus is back on the dropdown").toBe(categorySelect());
      expect(optionLabels()).not.toContain("Half typed");
      expect(alerts()).toEqual([]);
    }
    // The next visit starts empty: a cancelled name is not kept around.
    await pick(NEW_CATEGORY_OPTION);
    expect(newCategoryInput()!.value).toBe("");
    await key(newCategoryInput()!, "Escape");
    expect(create).not.toHaveBeenCalled();
    expect(nameInput().value, "the typed reference name is untouched").toBe("My frame");
    expect(result.value).toBeUndefined();

    await submit();
    await waitFor("popup closed", () => !form());
    expect(result.value).toEqual({ name: "My frame", categoryId: "c2" });
  });

  it("rejects an empty or whitespace-only name without calling the creator", async () => {
    const create = vi.fn(async (name: string) => ({ id: "c-new", name }));
    await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await click(buttonNamed("Create"));
    expect(alerts().join(" ")).toMatch(/name/i);
    await type(newCategoryInput()!, "    ");
    expect(alerts(), "typing clears the message").toEqual([]);
    await key(newCategoryInput()!, "Enter");
    expect(alerts().join(" ")).toMatch(/name/i);
    expect(newCategoryInput(), "the field stays open").toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it("a name that already exists (any letter case) selects that category, makes nothing, and says so", async () => {
    const create = vi.fn(async (name: string) => ({ id: "c-new", name }));
    const { result } = await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "  sETS ");
    await key(newCategoryInput()!, "Enter");
    expect(create, "nothing is created").not.toHaveBeenCalled();
    expect(categorySelect()!.value).toBe("c2");
    expect(optionLabels().filter((l) => l.toLowerCase() === "sets")).toEqual(["Sets"]);
    expect(note()).toMatch(/“Sets” already exists/);

    // Picking by hand afterwards clears the message.
    await pick("c1");
    expect(note()).toBeNull();
    await submit();
    await waitFor("popup closed", () => !form());
    expect(result.value).toEqual({ name: "Saved Ref_001", categoryId: "c1" });
  });

  it("a category that only the project knows (made elsewhere meanwhile) is selected, not duplicated", async () => {
    const create = vi.fn(async (_name: string) => ({ id: "c9", name: "Vehicles", existed: true }));
    await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "vehicles");
    await key(newCategoryInput()!, "Enter");
    await waitFor("back on the dropdown", () => !!categorySelect());
    expect(categorySelect()!.value).toBe("c9");
    expect(optionLabels().filter((l) => l === "Vehicles")).toHaveLength(1);
    expect(note()).toMatch(/“Vehicles” already exists/);
  });

  it("a second New category in the same popup sees the first one", async () => {
    let n = 0;
    const create = vi.fn(async (name: string) => ({ id: `made-${++n}`, name }));
    await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await key(newCategoryInput()!, "Enter");
    await waitFor("back on the dropdown", () => !!categorySelect());
    await pick("");
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "VEHICLES");
    await key(newCategoryInput()!, "Enter");
    expect(create).toHaveBeenCalledTimes(1);
    expect(categorySelect()!.value).toBe("made-1");
    expect(optionLabels().filter((l) => l === "Vehicles")).toHaveLength(1);
  });

  it("a failed create shows the reason, keeps everything typed, and a retry works", async () => {
    let fail = true;
    const create = vi.fn(async (name: string) => {
      if (fail) throw new Error("EACCES: the project file couldn't be written");
      return { id: "c-new", name };
    });
    const { result } = await openPopup({ onCreateCategory: create, defaultCategoryId: "c1" });
    await type(nameInput(), "Hero car");
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await key(newCategoryInput()!, "Enter");
    await waitFor("the error is shown", () => alerts().length > 0);
    expect(alerts()[0]).toMatch(/Couldn't create the category: EACCES: the project file couldn't be written\./);
    expect(form(), "the save popup is still open").toBeTruthy();
    expect(newCategoryInput()!.value, "the typed category name is kept").toBe("Vehicles");
    expect(newCategoryInput()!.disabled).toBe(false);
    expect(nameInput().value, "the typed reference name is kept").toBe("Hero car");
    expect(result.value).toBeUndefined();

    // Or give up on the new one: the earlier pick is still selected.
    await click(buttonNamed("Back"));
    expect(categorySelect()!.value).toBe("c1");
    expect(alerts()).toEqual([]);

    fail = false;
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await click(buttonNamed("Create"));
    await waitFor("back on the dropdown", () => !!categorySelect());
    expect(categorySelect()!.value).toBe("c-new");
    await submit();
    await waitFor("popup closed", () => !form());
    expect(result.value).toEqual({ name: "Hero car", categoryId: "c-new" });
  });

  it("a failed create shows the error's own words, without Electron's wrapping", async () => {
    const create = vi.fn(async (_name: string): Promise<{ id: string; name: string }> => {
      throw new Error("Error invoking remote method 'production:createReferenceCategory': Error: EPERM: operation not permitted, rename 'a.tmp' -> 'a.json'");
    });
    await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await key(newCategoryInput()!, "Enter");
    await waitFor("the error is shown", () => alerts().length > 0);
    expect(alerts()[0]).toMatch(/^Couldn't create the category: EPERM: operation not permitted, rename 'a\.tmp' -> 'a\.json'\. Nothing else was changed/);
    expect(alerts()[0]).not.toMatch(/remote method|Error:/);
  });

  it("while a category is being made, nothing can dismiss, double-create or save", async () => {
    let release!: (v: { id: string; name: string }) => void;
    const create = vi.fn((_name: string) => new Promise<{ id: string; name: string }>((r) => { release = r; }));
    const { result } = await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await act(async () => {
      newCategoryInput()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      newCategoryInput()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(buttonNamed("Creating…")?.disabled).toBe(true);
    expect(buttonNamed("Cancel")!.disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    await act(async () => { (document.body.querySelector(".modal-backdrop") as HTMLElement).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    await submit();
    expect(form(), "still open").toBeTruthy();
    expect(result.value).toBeUndefined();

    await act(async () => { release({ id: "c-new", name: "Vehicles" }); });
    await waitFor("back on the dropdown", () => !!categorySelect());
    expect(categorySelect()!.value).toBe("c-new");
  });

  it("the popup's opening focus, arriving late, does not pull focus out of the New category field", async () => {
    const g = globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number };
    const realRaf = g.requestAnimationFrame;
    const frames: Array<() => void> = [];
    g.requestAnimationFrame = (cb) => frames.push(cb);
    try {
      await openPopup({ onCreateCategory: async (name) => ({ id: "c-new", name }) });
      // No frame yet (a busy or covered window): the user is already in the New category field.
      await pick(NEW_CATEGORY_OPTION);
      expect(document.activeElement).toBe(newCategoryInput());
      await act(async () => { frames.splice(0).forEach((cb) => cb()); });
      expect(document.activeElement, "focus stays in the field being typed in").toBe(newCategoryInput());

      // With the field closed, the opening focus still lands on the name as before.
      await click(buttonNamed("Back"));
      await click(buttonNamed("Cancel"));
      await waitFor("popup closed", () => !form());
      await openPopup({ onCreateCategory: async (name) => ({ id: "c-new", name }) });
      await act(async () => { frames.splice(0).forEach((cb) => cb()); });
      expect(document.activeElement).toBe(nameInput());
    } finally {
      g.requestAnimationFrame = realRaf;
    }
  });

  it("Enter in the reference name while the field is open does not save past it", async () => {
    const create = vi.fn(async (name: string) => ({ id: "c-new", name }));
    const { result } = await openPopup({ onCreateCategory: create });
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await submit();
    expect(form()).toBeTruthy();
    expect(result.value).toBeUndefined();
    expect(alerts().join(" ")).toMatch(/Create the new category, or cancel it/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("referenceCategoryCreator (what every caller passes)", () => {
  it("asks main, hands the saved production on, and maps the answer", async () => {
    const production = baseProduction({ referenceCategories: [{ id: "c7", name: "Vehicles" }] });
    const createReferenceCategoryIpc = vi.fn(async (_id: string, _name: string) => ({ category: { id: "c7", name: "Vehicles" }, existed: false, production }));
    (globalThis.window as unknown as Record<string, unknown>).cascade = { createReferenceCategory: createReferenceCategoryIpc };
    const seen: Production[] = [];
    const made = await referenceCategoryCreator("p1", (next) => seen.push(next))("Vehicles");
    expect(createReferenceCategoryIpc).toHaveBeenCalledWith("p1", "Vehicles");
    expect(made).toEqual({ id: "c7", name: "Vehicles", existed: false });
    expect(seen).toEqual([production]);
  });
});

// ---------------------------------------------------------------- the workspace

let disk: Record<string, unknown> | null = null;
const ipcCtl = { failCreate: 0 };

function workspaceCascade(): Record<string, unknown> {
  const stub = () => Promise.resolve();
  return {
    boardThumbnail: async () => null,
    showImageMenu: async () => {},
    videoModelOptions: async () => null,
    getOpenArtCredits: async () => null,
    listProductions: async () => [{ id: "p1", name: "Prod", folder: "C:/workspace/prod", shotCount: 0, stepDone: 0, createdAt: "", updatedAt: "" }],
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    loadProduction: async () => disk,
    readProduction: async () => disk,
    boardImage: async () => "data:image/png;base64,AAAA",
    addReferenceImage: async (_id: string, name: string) => ({ path: `references/${name}` }),
    getBoardPrompt: async () => null,
    // The real handler merges the renderer's copy onto the file: its category list replaces the stored one.
    saveProduction: async (p: Record<string, unknown>) => {
      disk = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
      return disk;
    },
    // Main's find-or-create against the stored document, as the real handler does.
    createReferenceCategory: async (_id: string, name: string) => {
      if (ipcCtl.failCreate > 0) { ipcCtl.failCreate -= 1; throw new Error("the project file couldn't be written"); }
      const doc = JSON.parse(JSON.stringify(disk)) as Production;
      const made = createReferenceCategory(doc, name);
      disk = doc as unknown as Record<string, unknown>;
      return { ...made, production: JSON.parse(JSON.stringify(doc)) as Production };
    },
    getMcpStatus: async () => [],
    listOpenArtModels: async () => [],
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    listModels: async () => [],
    getSettings: async () => ({}),
    generateBoards: stub, regenerateBoards: stub, exportBoardPrompts: stub, saveBoardPrompts: stub,
    importBoards: stub, pickBoardImages: stub, editBoard: stub,
    generateFrameNode: stub, generateVideoNode: stub, generateEditNode: stub,
    applyGraphOutput: stub, applyGraphRefOutput: stub,
    addReferenceMedia: stub, removeReferenceFile: stub,
    importVoiceover: stub, voiceoverFile: stub,
    importMusic: stub, musicFile: stub, removeMusic: stub, removeVoiceover: stub,
    pickReferenceImage: stub, refineStylePrompt: stub, styleFromImage: stub, generateMagicPrompts: stub,
    setMagicEnabled: stub, ingestScript: stub, createProduction: stub,
    removeProduction: stub, pickProductionFolder: stub, pickScriptFile: stub,
    reorderShot: stub, promoteBoardHistory: stub, recheckBoard: stub, removeVideo: stub,
    updateBoardPrompt: async () => disk,
  };
}

async function openDesignPage(): Promise<HTMLDivElement> {
  (globalThis.window as unknown as Record<string, unknown>).cascade = workspaceCascade();
  const host = await mount(createElement(ProductionWorkspace, {}), createElement(NamePromptHost), createElement(ConfirmHost));
  await click(host.querySelector(".prod-card-open") as HTMLButtonElement);
  await flush(20);
  return host;
}

async function pasteImage(host: HTMLDivElement): Promise<void> {
  const f = new File(["x"], "image.png", { type: "image/png" });
  const ev = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  ev.clipboardData = { items: [{ kind: "file", type: f.type, getAsFile: () => f }], files: [f], getData: () => "" };
  await act(async () => { host.dispatchEvent(ev); });
  await waitFor("save-reference popup shown", () => !!categorySelect());
}

const diskCategories = (): Array<{ id: string; name: string }> => (disk?.referenceCategories as Array<{ id: string; name: string }> | undefined) ?? [];
const diskRefs = (): Array<{ name: string; categoryId?: string }> => (disk?.references as Array<{ name: string; categoryId?: string }> | undefined) ?? [];

describe("Design page: a pasted image saved into a category made from the popup", () => {
  it("lands in the new category, which is saved with the project and shown on the page", async () => {
    disk = baseProduction({ referenceCategories: [{ id: "c1", name: "Props" }] }) as unknown as Record<string, unknown>;
    ipcCtl.failCreate = 0;
    const host = await openDesignPage();
    await pasteImage(host);
    expect(optionLabels()[0]).toMatch(/New category/);

    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, " Vehicles ");
    await key(newCategoryInput()!, "Enter");
    await waitFor("back on the dropdown", () => !!categorySelect());
    const made = diskCategories().find((c) => c.name === "Vehicles");
    expect(made, "saved before the reference is").toBeTruthy();
    expect(categorySelect()!.value).toBe(made!.id);

    await submit();
    await waitFor("popup closed", () => !form());
    // The reference's own save is a whole-document save: it must carry the new category, not drop it.
    expect(diskCategories().map((c) => c.name)).toEqual(["Props", "Vehicles"]);
    expect(diskRefs()).toEqual([expect.objectContaining({ name: "Ref_001", categoryId: made!.id })]);
    // The Design page lists the category like any other, with the reference in it.
    const panel = Array.from(host.querySelectorAll(".prod-category")).find((el) => (el.querySelector(".prod-category-name") as HTMLInputElement | null)?.value === "Vehicles");
    expect(panel, "the new category's panel").toBeTruthy();
    expect(panel!.querySelector(".prod-category-count")?.textContent, "the reference is in it").toBe("(1)");

    // The next save popup offers it too.
    await pasteImage(host);
    expect(optionLabels()).toContain("Vehicles");
  });

  it("renaming another category afterwards keeps the one made from the popup", async () => {
    disk = baseProduction({ referenceCategories: [{ id: "c1", name: "Props" }] }) as unknown as Record<string, unknown>;
    ipcCtl.failCreate = 0;
    const host = await openDesignPage();
    await pasteImage(host);
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await key(newCategoryInput()!, "Enter");
    await waitFor("back on the dropdown", () => !!categorySelect());
    await submit();
    await waitFor("popup closed", () => !form());

    // The Props panel did not repaint for the new category (its own data is unchanged); its rename must still
    // write the project's current list, not the one it was drawn with.
    const props = Array.from(host.querySelectorAll<HTMLInputElement>(".prod-category-name")).find((el) => el.value === "Props")!;
    await type(props, "Props!");
    await waitFor("the rename is saved", () => diskCategories().some((c) => c.name === "Props!"));
    expect(diskCategories().map((c) => c.name)).toEqual(["Props!", "Vehicles"]);
    expect(diskRefs()).toEqual([expect.objectContaining({ name: "Ref_001", categoryId: diskCategories()[1].id })]);
  });

  it("a duplicate name selects the existing category and the project keeps one", async () => {
    disk = baseProduction({ referenceCategories: [{ id: "c1", name: "Props" }] }) as unknown as Record<string, unknown>;
    ipcCtl.failCreate = 0;
    const host = await openDesignPage();
    await pasteImage(host);
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "PROPS");
    await key(newCategoryInput()!, "Enter");
    expect(categorySelect()!.value).toBe("c1");
    expect(note()).toMatch(/“Props” already exists/);
    await submit();
    await waitFor("popup closed", () => !form());
    expect(diskCategories()).toEqual([{ id: "c1", name: "Props" }]);
    expect(diskRefs()).toEqual([expect.objectContaining({ name: "Ref_001", categoryId: "c1" })]);
  });

  it("a failed create is shown, loses nothing, and the image can still be saved into an existing category", async () => {
    disk = baseProduction({ referenceCategories: [{ id: "c1", name: "Props" }] }) as unknown as Record<string, unknown>;
    ipcCtl.failCreate = 1;
    const host = await openDesignPage();
    await pasteImage(host);
    await pick(NEW_CATEGORY_OPTION);
    await type(newCategoryInput()!, "Vehicles");
    await key(newCategoryInput()!, "Enter");
    await waitFor("the error is shown", () => alerts().length > 0);
    expect(alerts()[0]).toMatch(/Couldn't create the category: .*the project file couldn't be written/);
    expect(diskCategories()).toEqual([{ id: "c1", name: "Props" }]);
    expect(diskRefs()).toEqual([]);

    await click(buttonNamed("Back"));
    await pick("c1");
    await submit();
    await waitFor("popup closed", () => !form());
    expect(diskRefs()).toEqual([expect.objectContaining({ name: "Ref_001", categoryId: "c1" })]);
  });
});
