// @vitest-environment jsdom
/**
 * 3D Suite's page (tasks/todo.md, B3):
 *   - a model opens in a side panel beside the gallery (the grid stays where it is), closed by Close or Escape;
 *   - its actions, as in every suite (ResultActions), on the panel and on its picture's right-click: Use in… (its
 *     picture as a shot's frame, the model in a Mograph video), Save as reference… (its picture, named and filed as the
 *     user says), Edit in Image Suite (its picture), Show in folder, Rename…, Delete…; Rename and Delete wait while
 *     this production's request runs;
 *   - the gallery can be searched;
 *   - pictures can be dropped anywhere on the suite;
 *   - the attach button is a menu: pictures from this computer, or "Production reference…", which opens the @ menu.
 * The page with a stand-in `window.cascade`; the name, reference and confirm dialogs are stand-ins too.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Model3dModel, Model3dTexturing, Model3dView } from "../src/shared/model3d.js";
import type { PromptReference } from "../src/renderer/src/components/production/references.js";
import { Model3dWorkspace } from "../src/renderer/src/model3d/Model3dWorkspace.js";
import { takePendingSuiteSeed } from "../src/renderer/src/features/suite/suite-handoff.js";
import type { PickableShot } from "../src/renderer/src/components/production/ShotPicker.js";

const dialogs = vi.hoisted(() => ({
  names: [] as Array<{ title: string; initial: string; validate?: (v: string) => string | null }>,
  name: null as string | null,
  refs: [] as Array<{ title: string; initialName: string; categories: unknown; onConfirm?: (c: { name: string; categoryId?: string }) => Promise<string | null> }>,
  refChoice: null as { name: string; categoryId?: string } | null,
  refError: null as string | null,
  confirms: [] as Array<{ title: string; body: string }>,
  confirm: true,
}));
vi.mock("../src/renderer/src/components/NamePromptDialog.js", () => ({
  askName: async (opts: { title: string; initial: string; validate?: (v: string) => string | null }) => {
    dialogs.names.push(opts);
    return dialogs.name;
  },
  askReferenceSave: async (opts: { title: string; initialName: string; categories: unknown; onConfirm?: (c: { name: string; categoryId?: string }) => Promise<string | null> }) => {
    dialogs.refs.push(opts);
    if (!dialogs.refChoice) return null;
    dialogs.refError = (await opts.onConfirm?.(dialogs.refChoice)) ?? null;
    return dialogs.refError ? null : dialogs.refChoice;
  },
}));
vi.mock("../src/renderer/src/components/ConfirmDialog.js", () => ({
  confirmDestructive: async (opts: { title: string; body: string }) => {
    dialogs.confirms.push(opts);
    return dialogs.confirm;
  },
}));
// The 3D viewer needs WebGL: a stand-in records what it was asked to show.
const viewers = vi.hoisted(() => ({
  made: [] as Array<{ url: string; kind: string; disposed: boolean; resets: number }>,
  fail: null as string | null,
  animation: null as string | null,
}));
vi.mock("../src/renderer/src/model3d/viewer.js", () => ({
  createModelViewer: async (_host: HTMLElement, url: string, kind: string) => {
    if (viewers.fail) throw new Error(viewers.fail);
    const v = { url, kind, disposed: false, resets: 0 };
    viewers.made.push(v);
    return { animation: viewers.animation, reset: () => void v.resets++, dispose: () => void (v.disposed = true) };
  },
}));
// Shrinking a picture needs a real canvas: a stand-in gives it back as it came.
vi.mock("../src/renderer/src/model3d/pictures.js", () => ({
  isPictureType: (t: string) => t.startsWith("image/"),
  toPicture: async (f: File) => ({ name: f.name, mime: f.type, dataUrl: `data:${f.type};base64,AAAA` }),
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;
const { Range: DomRange } = window as unknown as { Range: typeof globalThis.Range };
if (!DomRange.prototype.getBoundingClientRect) DomRange.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

const file = (name: string, mtimeMs = 1) => ({ name, ext: name.split(".").pop()!, bytes: 2048, mtimeMs });
const chest: Model3dModel = { stem: "chest", files: [file("chest.glb"), file("chest.png")], preview: "chest.png", mtimeMs: 2, made: { by: "tripo", op: "text_to_model" } };
const crate: Model3dModel = { stem: "crate", files: [file("crate.glb")], preview: null, mtimeMs: 1 };
const refs: PromptReference[] = [{ id: "r1", name: "Logo", imagePath: null } as unknown as PromptReference];

let host: HTMLElement;
let root: Root;
let view: Model3dView;
let calls: Array<[string, ...unknown[]]>;
let fail: string | null;
/** Each model's texturing, as main would check it. */
let texturing: Record<string, Model3dTexturing>;
/** What the page read (the gallery, a model's texturing): apart from `calls`, the actions. */
let reads: Array<[string, ...unknown[]]>;

beforeEach(() => {
  calls = [];
  reads = [];
  fail = null;
  texturing = {};
  dialogs.names = [];
  dialogs.name = null;
  dialogs.refs = [];
  dialogs.refChoice = null;
  dialogs.refError = null;
  dialogs.confirms = [];
  dialogs.confirm = true;
  viewers.made = [];
  viewers.fail = null;
  viewers.animation = null;
  view = { display: [], costs: [], busy: false, work: "C:\\film\\3d", mediaBase: "cascade-media://prod-1/3d/", models: [chest, crate], servers: [{ name: "forma", connected: true, toolCount: 4 }], mode: "forma", tripo: { state: "connected", tools: [] }, external: null, owner: null };
  (window as unknown as { cascade: unknown }).cascade = {
    openModel3d: async () => view,
    onModel3dEvent: () => () => undefined,
    listMographs: async () => [],
    revealModel3dFile: async (pid: string, name: string) => void calls.push(["reveal", pid, name]),
    renameModel3d: async (pid: string, stem: string, name: string) => {
      calls.push(["rename", pid, stem, name]);
      if (fail) throw new Error(`Error invoking remote method 'model3d:rename': Error: ${fail}`);
      return [{ ...chest, stem: name, files: [file(`${name}.glb`), file(`${name}.png`)], preview: `${name}.png` }, crate];
    },
    deleteModel3d: async (pid: string, stem: string) => {
      calls.push(["delete", pid, stem]);
      return [crate];
    },
    saveModel3dAsReference: async (pid: string, stem: string, name: string, categoryId?: string) => {
      calls.push(["saveAsReference", pid, stem, name, categoryId]);
      if (fail) throw new Error(fail);
      return { name };
    },
    stopModel3d: () => undefined,
    useProductionFileAsFrame: async (pid: string, rel: string, shotId: string) => {
      calls.push(["useAsFrame", pid, rel, shotId]);
      if (fail) throw new Error(fail);
      return { shotNumber: "0100", production: {} };
    },
    addModel3dToMograph: async (pid: string, video: string, name: string) => {
      calls.push(["toMograph", pid, video, name]);
      return fail ? { ok: false, error: fail } : { ok: true, rel: `assets/${name}` };
    },
    listModel3dModels: async (pid: string) => {
      reads.push(["models", pid]);
      return view.models;
    },
    model3dTexturing: async (pid: string, stem: string) => {
      reads.push(["texturing", pid, stem]);
      return texturing[stem] ?? null;
    },
    addModel3dUvs: async (pid: string, stem: string) => {
      calls.push(["addUvs", pid, stem]);
      if (fail) throw new Error(`Error invoking remote method 'model3d:addUvs': Error: ${fail}`);
      texturing[stem] = { ...texturing[stem]!, uvs: "ready", words: "Packed on all 2 parts, no overlap", detail: "" };
      return texturing[stem];
    },
  };
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

async function mount(props: Partial<Parameters<typeof Model3dWorkspace>[0]> = {}): Promise<void> {
  await act(async () => root.render(createElement(Model3dWorkspace, { productionId: "prod-1", active: true, model: "m", references: refs, categories: [{ id: "c1", name: "Props" }], onOpenSettings: () => {}, ...props })));
  await act(async () => {});
}
const $ = <T extends Element = HTMLElement>(sel: string): T | null => host.querySelector<T>(sel);
const testId = <T extends Element = HTMLButtonElement>(id: string): T | null => $<T>(`[data-testid="${id}"]`);
const click = (el: Element | null): Promise<void> =>
  act(async () => {
    expect(el, "the element to click").not.toBeNull();
    (el as HTMLElement).click();
  });
const card = (stem: string): HTMLButtonElement | null => $<HTMLButtonElement>(`.m3-card[data-stem="${stem}"]`);
const detail = (): HTMLElement | null => testId<HTMLElement>("model3d-detail");
const buttonIn = (el: Element, text: string): HTMLButtonElement | null => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text) ?? null;

describe("a model in a side panel", () => {
  it("opens beside the grid, which stays; Close and Escape close it", async () => {
    await mount();
    await click(card("chest"));
    expect(detail()!.parentElement!.className).toBe("m3-gallery-body");
    expect(detail()!.previousElementSibling!.className).toBe("m3-grid-scroll");
    expect(detail()!.querySelector("strong")!.textContent).toBe("chest");
    expect(detail()!.querySelector(".m3-detail-img")!.getAttribute("src")).toBe("cascade-media://prod-1/3d/chest.png?v=2");
    expect(testId("model3d-made")!.textContent).toBe("Made by Tripo (text to model)");
    expect(card("chest")!.getAttribute("aria-pressed")).toBe("true");
    expect([...detail()!.querySelector(".m3-detail-actions")!.children].map((b) => b.textContent)).toEqual(["Use in… ▾", "Save as reference…", "Edit in Image Suite", "Show in folder", "Rename…", "Delete…"]);
    await click(detail()!.querySelector('button[aria-label="Close"]'));
    expect(detail()).toBeNull();
    await click(card("chest"));
    await act(async () => void detail()!.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(detail()).toBeNull();
  });

  it("Show in folder shows the model's .glb", async () => {
    await mount();
    await click(card("chest"));
    await click(buttonIn(detail()!, "Show in folder"));
    expect(calls).toEqual([["reveal", "prod-1", "chest.glb"]]);
  });
});

const shots: PickableShot[] = [{ id: "s1", number: "0100", visual: "A chest on a beach.", scene: "Beach", thumb: null, hasClip: false }];
const inBody = <T extends Element = HTMLButtonElement>(sel: string): T | null => document.body.querySelector<T>(sel);
const openUse = () => click(detail()!.querySelector('[data-testid="result-use"]'));

describe("Use in…", () => {
  it("offers the model's picture as a shot's frame, and the model to a Mograph video", async () => {
    await mount({ shots });
    await click(card("chest"));
    await openUse();
    expect([...detail()!.querySelectorAll('.result-use-menu [role="menuitem"]')].map((b) => b.textContent)).toEqual(["Use as frame for shot…", "Add to Mograph video…"]);
    await click(testId("model3d-use-as-frame"));
    expect(inBody('[data-testid="shot-picker"]')!.getAttribute("aria-label")).toBe("Use as frame for shot");
    await click(inBody('button.shot-pick-tile[data-shot="s1"]'));
    expect(calls).toEqual([["useAsFrame", "prod-1", "3d/chest.png", "s1"]]);
    expect(inBody('[data-testid="shot-picker"]')).toBeNull();
    expect(testId("model3d-note")!.textContent).toBe("Shot 0100 shows the picture of chest now, on the storyboard and in the animatic.");
  });

  it("adds the model to the picked video; an error stays in the picker", async () => {
    (window as unknown as { cascade: Record<string, unknown> }).cascade.listMographs = async () => [{ id: "v1", title: "Cave", updatedAt: "2026-12-07T10:00:00.000Z" }];
    await mount({ shots });
    await click(card("chest"));
    await openUse();
    await click(testId("model3d-to-mograph"));
    await act(async () => {});
    expect(inBody('[data-testid="mograph-video-picker"] h3')!.textContent).toBe("Add chest to a Mograph video");
    fail = "That video belongs to another production.";
    await click(inBody('button[data-video="v1"]'));
    expect(inBody('[data-testid="mograph-video-picker"] [role="alert"]')!.textContent).toBe("That video belongs to another production.");
    fail = null;
    await click(inBody('button[data-video="v1"]'));
    expect(calls).toEqual([["toMograph", "prod-1", "v1", "chest.glb"], ["toMograph", "prod-1", "v1", "chest.glb"]]);
    expect(inBody('[data-testid="mograph-video-picker"]')).toBeNull();
    expect(testId("model3d-note")!.textContent).toBe("chest is in the assets of the Mograph video “Cave” now, ready to place.");
  });

  it("says why the picture's actions are off for a model without one, and a frame needs shots", async () => {
    await mount({ shots });
    await click(card("crate"));
    await openUse();
    expect(testId("model3d-use-as-frame")!.disabled).toBe(true);
    expect(testId("model3d-use-as-frame")!.title).toBe("This model has no picture yet.");
    expect(testId("model3d-to-mograph")!.disabled).toBe(false);
    expect(testId("model3d-edit")!.disabled).toBe(true);
    await mount();
    await click(card("chest"));
    await openUse();
    expect(testId("model3d-use-as-frame")!.title).toBe("This production has no shots yet: they come from the script.");
  });
});

describe("Edit in Image Suite and the picture's right-click", () => {
  it("hands the model's picture to Image Suite as the image to edit", async () => {
    await mount();
    await click(card("chest"));
    await click(testId("model3d-edit"));
    expect(takePendingSuiteSeed("prod-1")?.seed).toMatchObject({ mode: "edit", sourcePath: "3d/chest.png" });
  });

  it("the right-click offers the same actions first, and Show in folder once", async () => {
    await mount({ shots });
    await click(card("chest"));
    await act(async () => void detail()!.querySelector(".m3-detail-img")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })));
    const words = [...document.body.querySelectorAll(".session-context-menu .ctx-item")].map((b) => b.textContent);
    expect(words.slice(0, 7)).toEqual(["Use as frame for shot…", "Add to Mograph video…", "Save as reference…", "Edit in Image Suite", "Show in folder", "Rename…", "Delete…"]);
    expect(words).not.toContain("Open file folder");
  });
});

describe("Rename and Delete", () => {
  it("Rename asks for the name (checked as a model's name), renames, and keeps the model open under its new name", async () => {
    dialogs.name = "treasure-chest";
    await mount();
    await click(card("chest"));
    await click(testId("model3d-rename"));
    expect(dialogs.names[0]).toMatchObject({ title: "Rename model", initial: "chest" });
    expect(dialogs.names[0].validate!("a/b")).toMatch(/can't contain/);
    expect(dialogs.names[0].validate!("ok")).toBeNull();
    expect(calls).toEqual([["rename", "prod-1", "chest", "treasure-chest"]]);
    expect(detail()!.querySelector("strong")!.textContent).toBe("treasure-chest");
    expect(card("treasure-chest")).not.toBeNull();
  });

  it("a rename main refuses says why in the panel; a cancelled one does nothing", async () => {
    await mount();
    await click(card("chest"));
    await click(testId("model3d-rename"));
    expect(calls).toEqual([]);
    dialogs.name = "crate";
    fail = "The gallery already has a model named “crate”.";
    await click(testId("model3d-rename"));
    expect(testId("model3d-note")!.textContent).toBe("The gallery already has a model named “crate”.");
    expect(detail()!.querySelector("strong")!.textContent).toBe("chest");
  });

  it("Delete says where the files go, then deletes and closes the panel; cancelled, nothing happens", async () => {
    await mount();
    await click(card("chest"));
    dialogs.confirm = false;
    await click(testId("model3d-delete"));
    expect(dialogs.confirms[0]).toEqual({ title: "Delete chest?", body: "Its 2 files go to the Recycle Bin. Mograph videos that use it keep their own copy.", confirmLabel: "Delete" });
    expect(calls).toEqual([]);
    dialogs.confirm = true;
    await click(testId("model3d-delete"));
    expect(calls).toEqual([["delete", "prod-1", "chest"]]);
    expect(detail()).toBeNull();
    expect(card("chest")).toBeNull();
  });

  it("wait while this production's request runs, and not for another production's", async () => {
    view = { ...view, busy: true, owner: { productionId: "prod-1", productionName: "Test film" } };
    await mount();
    await click(card("chest"));
    expect(testId("model3d-rename")!.disabled).toBe(true);
    expect(testId("model3d-delete")!.disabled).toBe(true);
    expect(testId("model3d-delete")!.title).toBe("Wait until the assistant is done.");
    act(() => root.unmount());
    root = createRoot(host);
    view = { ...view, owner: { productionId: "prod-2", productionName: "Other film" } };
    await mount();
    await click(card("chest"));
    expect(testId("model3d-rename")!.disabled).toBe(false);
  });
});

describe("Save as reference", () => {
  it("asks for the name (the model's) and category; the picture becomes that reference, and the panel says how to use it", async () => {
    dialogs.refChoice = { name: "Chest", categoryId: "c1" };
    await mount();
    await click(card("chest"));
    await click(testId("model3d-save-reference"));
    expect(dialogs.refs[0]).toMatchObject({ title: "Save as reference", initialName: "chest", categories: [{ id: "c1", name: "Props" }] });
    expect(calls).toEqual([["saveAsReference", "prod-1", "chest", "Chest", "c1"]]);
    expect(testId("model3d-note")!.textContent).toBe("Saved as the reference @[Chest]: storyboard prompts can tag it.");
  });

  it("suggests a numbered name when a reference has the model's; an error stays in the dialog", async () => {
    dialogs.refChoice = { name: "Logo" };
    fail = "Production not found.";
    await mount({ references: [{ id: "r1", name: "chest" } as unknown as PromptReference] });
    await click(card("chest"));
    await click(testId("model3d-save-reference"));
    expect(dialogs.refs[0].initialName).toBe("chest.001");
    expect(dialogs.refError).toBe("Production not found.");
    expect(testId("model3d-note")).toBeNull();
  });

  it("is off for a model without a picture", async () => {
    await mount();
    await click(card("crate"));
    expect(testId("model3d-save-reference")!.disabled).toBe(true);
    expect(testId("model3d-save-reference")!.title).toBe("This model has no picture yet.");
  });
});

describe("the gallery's search", () => {
  it("finds models by name, and says when none matches", async () => {
    await mount();
    const search = $<HTMLInputElement>('input[aria-label="Find a model"]')!;
    const type = (v: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, v);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("CRA");
    expect([...host.querySelectorAll(".m3-card")].map((c) => c.getAttribute("data-stem"))).toEqual(["crate"]);
    await type("lamp");
    expect($(".m3-gallery-empty")!.textContent).toBe("No model matches “lamp”.");
  });
});

describe("pictures dropped anywhere on the suite", () => {
  const drag = (type: string, target: Element, files: File[] = []): Promise<void> =>
    act(async () => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files, dropEffect: "none" } });
      target.dispatchEvent(e);
    });

  it("say what a drop does while dragging, and a drop on the gallery attaches the pictures to the next message", async () => {
    await mount();
    const gallery = $(".m3-grid")!;
    await drag("dragenter", gallery);
    expect($(".m3-drop")!.textContent).toBe("Drop pictures to send them with your next message");
    await drag("drop", gallery, [new File(["x"], "ref.png", { type: "image/png" })]);
    expect($(".m3-drop")).toBeNull();
    await vi.waitFor(() => expect(testId<HTMLElement>("model3d-pictures")!.querySelector("img")!.getAttribute("alt")).toBe("ref.png"));
  });
});

describe("the attach menu", () => {
  const attach = (): HTMLButtonElement => $<HTMLButtonElement>(".m3-composer button.attach")!;
  const items = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('.attach-menu [role="menuitem"]')];

  it("offers pictures from this computer and a production reference; pictures opens the file picker", async () => {
    await mount();
    expect(attach().getAttribute("aria-haspopup")).toBe("menu");
    await click(attach());
    expect(items().map((b) => b.textContent)).toEqual(["Pictures from this computer…", "Production reference…"]);
    const input = testId<HTMLInputElement>("model3d-picture-input")!;
    const opened = vi.spyOn(input, "click");
    await click(items()[0]);
    expect(opened).toHaveBeenCalledOnce();
    expect(items()).toEqual([]);
  });

  it("Production reference… starts a tag in the box, and the @ menu lists the production's references", async () => {
    await mount();
    await click(attach());
    await click(items()[1]);
    const box = $<HTMLElement>('[role="textbox"][aria-label="Message to 3D Suite"]')!;
    expect(box.textContent).toBe("@");
    await vi.waitFor(() => expect([...document.querySelectorAll(".prod-ref-autocomplete-items button")].map((b) => b.textContent)).toEqual(["@[Logo]"]));
  });

  it("is off, saying why, when the production has no references; Escape closes the menu", async () => {
    await mount({ references: [] });
    await click(attach());
    expect(items()[1].disabled).toBe(true);
    expect(items()[1].title).toBe("This production has no references yet.");
    await act(async () => void items()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(items()).toEqual([]);
  });
});

describe("a model in 3D", () => {
  const look = (): HTMLElement | null => testId<HTMLElement>("model3d-look");
  const half = (label: string): HTMLButtonElement => [...look()!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
  const rig: Model3dModel = { stem: "fox", files: [file("fox.obj"), file("fox.gltf"), file("fox.png")], preview: "fox.png", mtimeMs: 3 };
  const flat: Model3dModel = { stem: "sketch", files: [file("sketch.png"), file("sketch.step")], preview: "sketch.png", mtimeMs: 0 };

  it("Picture or 3D: in 3D the model's .glb is shown to turn and zoom; Reset view puts it back", async () => {
    await mount();
    await click(card("chest"));
    expect(half("Picture").getAttribute("aria-checked")).toBe("true");
    expect(detail()!.querySelector(".m3-detail-img")).not.toBeNull();
    await click(half("3D"));
    expect(detail()!.querySelector(".m3-detail-img")).toBeNull();
    await vi.waitFor(() => expect(viewers.made).toEqual([{ url: "cascade-media://prod-1/3d/chest.glb?v=1", kind: "glb", disposed: false, resets: 0 }]));
    const bar = testId<HTMLElement>("model3d-viewer")!.querySelector(".m3-viewer-bar")!;
    expect(bar.textContent).toBe("Drag to turn · scroll to zoom · right-drag to moveReset view");
    await click(buttonIn(bar, "Reset view"));
    expect(viewers.made[0].resets).toBe(1);
  });

  it("stays in 3D from model to model, the last one let go; a model's animation is named; closing lets it go", async () => {
    viewers.animation = "Wave";
    view = { ...view, models: [chest, rig, crate] };
    await mount();
    await click(card("chest"));
    await click(half("3D"));
    await vi.waitFor(() => expect(viewers.made).toHaveLength(1));
    await click(card("fox"));
    // A .gltf before an .obj.
    await vi.waitFor(() => expect(viewers.made.map((v) => [v.kind, v.disposed])).toEqual([["glb", true], ["gltf", false]]));
    expect(testId<HTMLElement>("model3d-viewer")!.textContent).toContain("Playing “Wave” · Drag to turn");
    await click(detail()!.querySelector('button[aria-label="Close"]'));
    expect(viewers.made[1].disposed).toBe(true);
  });

  it("a model with no file three.js reads has no 3D; one that fails to load says why", async () => {
    view = { ...view, models: [chest, flat] };
    await mount();
    await click(card("sketch"));
    expect(look()).toBeNull();
    viewers.fail = "Unexpected token";
    await click(card("chest"));
    await click(half("3D"));
    await vi.waitFor(() => expect(testId<HTMLElement>("model3d-viewer")!.querySelector(".m3-viewer-msg")!.textContent).toBe("This model could not be shown in 3D: Unexpected token"));
    expect(buttonIn(testId<HTMLElement>("model3d-viewer")!, "Reset view")!.disabled).toBe(true);
  });
});

describe("a model's texturing (2026-12-08: Tripo textures only on the user's request, and only with packed UVs)", () => {
  const forma: Model3dModel = { stem: "dummy", files: [file("dummy.glb", 5), file("dummy.forma", 5), file("dummy.png", 5)], preview: "dummy.png", mtimeMs: 5, made: { by: "forma" } };
  const tex = (t: Partial<Model3dTexturing>): Model3dTexturing => ({ uvs: "none", words: "None yet", detail: "", script: true, outside: null, ...t });
  const block = (): HTMLElement | null => testId<HTMLElement>("model3d-texture");
  const composer = (): HTMLElement => $<HTMLElement>('[role="textbox"][aria-label="Message to 3D Suite"]')!;

  it("a Forma model without UVs: Add UVs (Forma, free); done, the panel says so and offers Texture with Tripo", async () => {
    view = { ...view, models: [forma, crate] };
    texturing.dummy = tex({ detail: "body: no UVs\narm: no UVs" });
    await mount();
    await click(card("dummy"));
    expect(reads).toContainEqual(["texturing", "prod-1", "dummy"]);
    expect(testId<HTMLElement>("model3d-uvs")!.textContent).toBe("UVsNone yet");
    expect(testId<HTMLElement>("model3d-uvs")!.title).toBe("body: no UVs\narm: no UVs");
    expect(block()!.textContent).toContain("With Forma, free. The shape stays exactly as it is.");
    expect(block()!.querySelector("details.m3-blender-hint")!.textContent).toContain(`In Blender: import dummy.glb, select every part, press Tab for Edit Mode and A to select everything, then UV › Smart UV Project. Export glTF Binary (.glb) over dummy.glb with UVs on and Compression off. Cascade checks it again when you come back to this window.`);
    expect(testId("model3d-texture-tripo")).toBeNull();
    await click(testId("model3d-add-uvs"));
    expect(calls).toContainEqual(["addUvs", "prod-1", "dummy"]);
    expect(testId<HTMLElement>("model3d-uvs")!.textContent).toBe("UVsPacked on all 2 parts, no overlap");
    expect(testId<HTMLElement>("model3d-note")!.textContent).toBe("Added packed UVs to dummy with Forma. Its shape is unchanged: it can be textured now.");
    expect(testId("model3d-add-uvs")).toBeNull();
    expect(testId("model3d-texture-tripo")!.disabled).toBe(false);
  });

  it("a Forma model whose parts that share a material overlap: Pack UVs together, and the panel says only the packing ran", async () => {
    view = { ...view, models: [forma, crate] };
    texturing.dummy = tex({ uvs: "parts", words: "Parts that share a material overlap each other (95%)" });
    await mount();
    await click(card("dummy"));
    expect(testId<HTMLElement>("model3d-uvs")!.textContent).toBe("UVsParts that share a material overlap each other (95%)");
    expect(testId<HTMLButtonElement>("model3d-add-uvs")!.textContent).toBe("Pack UVs together");
    await click(testId("model3d-add-uvs"));
    expect(calls).toContainEqual(["addUvs", "prod-1", "dummy"]);
    expect(testId<HTMLElement>("model3d-note")!.textContent).toBe("Packed together the UVs of dummy's parts that share a material. Its shape is unchanged: it can be textured now.");
  });

  it("Add UVs refused says why in the panel, and the model stays as it was", async () => {
    view = { ...view, models: [forma] };
    texturing.dummy = tex({});
    fail = "dummy's script does not rebuild dummy.glb as it is";
    await mount();
    await click(card("dummy"));
    await click(testId("model3d-add-uvs"));
    expect(testId<HTMLElement>("model3d-note")!.textContent).toBe("dummy's script does not rebuild dummy.glb as it is");
    expect(testId<HTMLElement>("model3d-uvs")!.textContent).toBe("UVsNone yet");
  });

  it("packed UVs: Texture with Tripo… starts a message for the user to finish (nothing is sent)", async () => {
    view = { ...view, models: [forma] };
    texturing.dummy = tex({ uvs: "ready", words: "Packed on all 2 parts, no overlap" });
    await mount();
    await click(card("dummy"));
    const go = testId("model3d-texture-tripo")!;
    expect(go.textContent).toBe("Texture with Tripo…");
    expect(go.disabled).toBe(false);
    await click(go);
    await vi.waitFor(() => expect(composer().textContent).toBe("Texture dummy with Tripo: "));
    expect(calls).toEqual([]);
  });

  it("Texture with Tripo… is off while Tripo is signed out, and says why", async () => {
    view = { ...view, models: [forma], tripo: { state: "signed-out" } };
    texturing.dummy = tex({ uvs: "ready", words: "Packed, no overlap" });
    await mount();
    await click(card("dummy"));
    expect(testId("model3d-texture-tripo")!.disabled).toBe(true);
    expect(testId("model3d-texture-tripo")!.title).toBe("Sign in to Tripo first (at the top of 3D Suite).");
  });

  it("changed outside Cascade (UVs packed in Blender): no Add UVs, Refine off with the reason; packed, it can be textured", async () => {
    view = { ...view, models: [forma] };
    texturing.dummy = tex({ uvs: "ready", words: "Packed, no overlap", outside: { by: "Khronos glTF Blender I/O v5.2.3" } });
    await mount();
    await click(card("dummy"));
    expect(testId<HTMLElement>("model3d-outside")!.textContent).toBe("Changed outside Cascade (written by Khronos glTF Blender I/O v5.2.3).");
    expect(testId("model3d-refine")!.disabled).toBe(true);
    expect(testId("model3d-refine")!.title).toContain("A refinement loop rebuilds the model from that script, so it would undo the change.");
    expect(testId("model3d-add-uvs")).toBeNull();
    expect(testId("model3d-texture-tripo")!.disabled).toBe(false);
  });

  it("no script and no UVs (an imported model): the Blender steps, no Add UVs", async () => {
    view = { ...view, models: [crate] };
    texturing.crate = tex({ script: false });
    await mount();
    await click(card("crate"));
    expect(testId("model3d-add-uvs")).toBeNull();
    expect(testId<HTMLElement>("model3d-blender-hint")!.textContent).toBe(
      "It has no Forma script, so Forma cannot add UVs. In Blender: import crate.glb, select every part, press Tab for Edit Mode and A to select everything, then UV › Smart UV Project. Export glTF Binary (.glb) over crate.glb with UVs on and Compression off. Cascade checks it again when you come back to this window."
    );
  });

  it("the window coming back reads the gallery again, and a changed .glb is checked again", async () => {
    view = { ...view, models: [forma] };
    texturing.dummy = tex({ script: true });
    await mount();
    await click(card("dummy"));
    const checks = (): number => reads.filter(([c]) => c === "texturing").length;
    expect(checks()).toBe(1);
    // Blender wrote dummy.glb: a newer file.
    view = { ...view, models: [{ ...forma, files: [file("dummy.glb", 9), file("dummy.forma", 5), file("dummy.png", 5)], mtimeMs: 9 }] };
    texturing.dummy = tex({ uvs: "ready", words: "Packed, no overlap", outside: {} });
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => {});
    expect(reads).toContainEqual(["models", "prod-1"]);
    expect(checks()).toBe(2);
    expect(testId<HTMLElement>("model3d-uvs")!.textContent).toBe("UVsPacked, no overlap");
    expect(testId<HTMLElement>("model3d-outside")!.textContent).toBe("Changed outside Cascade.");
  });
});
