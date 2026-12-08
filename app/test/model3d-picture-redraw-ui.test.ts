// @vitest-environment jsdom
/**
 * 3D Suite's pictures drawn again (tasks/todo.md, M4), on the page:
 *   - a model whose picture is older than its .glb by more than a minute is drawn again when the gallery is read, one
 *     at a time, once for its .glb as it is (a failure is said on its card, and not tried again until the .glb
 *     changes); nothing is drawn while a request of this production holds the suite;
 *   - "Refresh picture" on a picture's right-click (gallery card and side panel) draws it now, whatever the times;
 *   - the card and the panel say "Updating the picture…" while it is drawn.
 * three.js needs WebGL: `renderModelPicture` is a stand-in that records what it was asked to draw.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Model3dEvent, Model3dModel, Model3dView } from "../src/shared/model3d.js";
import { Model3dWorkspace } from "../src/renderer/src/model3d/Model3dWorkspace.js";
import { picturesToRedraw, redrawKey } from "../src/renderer/src/model3d/picture-redraw.js";

const drawing = vi.hoisted(() => ({
  asked: [] as Array<{ url: string; kind: string; format: string }>,
  fail: null as string | null,
  /** When set, a drawing waits for this before it finishes. */
  hold: null as Promise<void> | null,
}));
vi.mock("../src/renderer/src/model3d/viewer.js", () => ({
  createModelViewer: async () => ({ animation: null, reset: () => undefined, dispose: () => undefined }),
  renderModelPicture: async (url: string, kind: string, format: string) => {
    drawing.asked.push({ url, kind, format });
    if (drawing.hold) await drawing.hold;
    if (drawing.fail) throw new Error(drawing.fail);
    return { type: `image/${format}`, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as unknown as Blob;
  },
}));
vi.mock("../src/renderer/src/model3d/pictures.js", () => ({
  isPictureType: (t: string) => t.startsWith("image/"),
  toPicture: async (f: File) => ({ name: f.name, mime: f.type, dataUrl: `data:${f.type};base64,AAAA` }),
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;

const MIN = 60_000;
const file = (name: string, mtimeMs: number) => ({ name, ext: name.split(".").pop()!, bytes: 2048, mtimeMs });
/** Tripo's model, its .glb exported over from Blender ten minutes after its picture. */
const dummyAt = (glbMs: number, pictureMs: number): Model3dModel => ({ stem: "dummy", files: [file("dummy.glb", glbMs), file("dummy.webp", pictureMs)], preview: "dummy.webp", mtimeMs: Math.max(glbMs, pictureMs) });
const dummy = dummyAt(11 * MIN, 1 * MIN);
const chest: Model3dModel = { stem: "chest", files: [file("chest.glb", 2 * MIN), file("chest.png", 2 * MIN + 3_000)], preview: "chest.png", mtimeMs: 2 * MIN + 3_000 };
const crate: Model3dModel = { stem: "crate", files: [file("crate.glb", 3 * MIN)], preview: null, mtimeMs: 3 * MIN };

let host: HTMLElement;
let root: Root;
let view: Model3dView;
let saves: Array<[string, string, string, number, number]>;
let saveFail: string | null;
let emit: (e: Model3dEvent) => void;

beforeEach(() => {
  drawing.asked = [];
  drawing.fail = null;
  drawing.hold = null;
  saves = [];
  saveFail = null;
  emit = () => undefined;
  view = { display: [], costs: [], busy: false, work: "C:\\film\\3d", mediaBase: "cascade-media://prod-1/3d/", models: [crate, chest, dummy], servers: [{ name: "forma", connected: true, toolCount: 4 }], mode: "forma", tripo: { state: "connected", tools: [] }, external: null, owner: null };
  (window as unknown as { cascade: unknown }).cascade = {
    openModel3d: async () => view,
    onModel3dEvent: (cb: (e: Model3dEvent) => void) => {
      emit = cb;
      return () => undefined;
    },
    listMographs: async () => [],
    listModel3dModels: async () => view.models,
    model3dTexturing: async () => null,
    stopModel3d: () => undefined,
    saveModel3dPreview: async (pid: string, stem: string, bytes: ArrayBuffer, format: string, glbMs: number) => {
      saves.push([pid, stem, format, glbMs, bytes.byteLength]);
      if (saveFail) throw new Error(`Error invoking remote method 'model3d:savePreview': Error: ${saveFail}`);
      // The picture is newer than the .glb now.
      view = { ...view, models: view.models.map((m) => (m.stem !== stem ? m : { ...m, files: m.files.map((f) => (f.name === m.preview || (!m.preview && f.ext === "glb") ? { ...f, mtimeMs: glbMs + 1_000 } : f)), mtimeMs: glbMs + 1_000 })) };
      return view.models;
    },
  };
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

async function mount(): Promise<void> {
  await act(async () => root.render(createElement(Model3dWorkspace, { productionId: "prod-1", active: true, model: "m", onOpenSettings: () => {} })));
  await settle();
}
/** Let the queue's drawings and saves run to their end. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => {});
};
const card = (stem: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`.m3-card[data-stem="${stem}"]`)!;
const menuItems = (): string[] => [...document.body.querySelectorAll(".session-context-menu .ctx-item")].map((b) => b.textContent ?? "");
const rightClick = (el: Element): Promise<void> => act(async () => void el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })));
const refreshItem = (): HTMLButtonElement | null => document.body.querySelector<HTMLButtonElement>('[data-testid="model3d-refresh-picture"]');

describe("which pictures are drawn again", () => {
  it("only stale ones, each once for its .glb as it is", () => {
    const tried = new Set<string>();
    expect(picturesToRedraw([crate, chest, dummy], tried).map((m) => m.stem)).toEqual(["dummy"]);
    tried.add(redrawKey(dummy));
    expect(picturesToRedraw([crate, chest, dummy], tried)).toEqual([]);
    // Exported over again: a new try.
    expect(picturesToRedraw([dummyAt(20 * MIN, 1 * MIN)], tried).map((m) => m.stem)).toEqual(["dummy"]);
  });
});

describe("a stale picture on the page", () => {
  it("is drawn again from its .glb, in its own format, and saved for that .glb", async () => {
    await mount();
    expect(drawing.asked).toEqual([{ url: "cascade-media://prod-1/3d/dummy.glb?v=660000", kind: "glb", format: "webp" }]);
    expect(saves).toEqual([["prod-1", "dummy", "webp", 11 * MIN, 3]]);
    // The gallery after the save: its picture is new, and nothing is drawn again.
    expect(card("dummy").querySelector("img")!.getAttribute("src")).toBe(`cascade-media://prod-1/3d/dummy.webp?v=${11 * MIN + 1_000}`);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(drawing.asked).toHaveLength(1);
  });

  it("a picture that cannot be saved says why on its card, and is not tried again for the same .glb", async () => {
    saveFail = "dummy.glb changed while its picture was drawn. Try again.";
    await mount();
    expect(card("dummy").title).toBe("The picture could not be drawn again: dummy.glb changed while its picture was drawn. Try again.");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await act(async () => emit({ type: "models", productionId: "prod-1", models: [crate, chest, dummy] }));
    await settle();
    expect(drawing.asked).toHaveLength(1);
    // Exported over again (from Blender): drawn again.
    saveFail = null;
    await act(async () => emit({ type: "models", productionId: "prod-1", models: [crate, chest, dummyAt(30 * MIN, 1 * MIN)] }));
    await settle();
    expect(drawing.asked.map((a) => a.url)).toEqual(["cascade-media://prod-1/3d/dummy.glb?v=660000", "cascade-media://prod-1/3d/dummy.glb?v=1800000"]);
    expect(card("dummy").title).toBe("");
  });

  it("waits while a request of this production holds the suite, then is drawn", async () => {
    view = { ...view, busy: true, owner: { productionId: "prod-1", productionName: "Film" } };
    await mount();
    expect(drawing.asked).toEqual([]);
    // The request ends (the page reads the suite again: free now).
    view = { ...view, busy: false, owner: null };
    await act(async () => emit({ type: "busy", busy: false, owner: null }));
    await settle();
    expect(saves.map((s) => s[1])).toEqual(["dummy"]);
  });

  it("a request that starts while it is drawn: main refuses the save, nothing is said on the card, and it is drawn when the request is done", async () => {
    let done = (): void => {};
    drawing.hold = new Promise<void>((r) => (done = r));
    saveFail = "3D Suite is working in this production. Try again when it is done.";
    await mount();
    expect(drawing.asked).toHaveLength(1);
    await act(async () => done());
    await settle();
    expect(saves.map((s) => s[1])).toEqual(["dummy"]);
    expect(card("dummy").title).toBe("");
    // Not tried again at once (the request still runs) ...
    expect(drawing.asked).toHaveLength(1);
    // ... but when it is done.
    saveFail = null;
    drawing.hold = null;
    view = { ...view, busy: true, owner: { productionId: "prod-1", productionName: "Film" } };
    await act(async () => emit({ type: "busy", busy: true, owner: { productionId: "prod-1", productionName: "Film" } }));
    view = { ...view, busy: false, owner: null };
    await act(async () => emit({ type: "busy", busy: false, owner: null }));
    await settle();
    expect(drawing.asked).toHaveLength(2);
    expect(saves.map((s) => s[1])).toEqual(["dummy", "dummy"]);
    expect(card("dummy").querySelector("img")!.getAttribute("src")).toBe(`cascade-media://prod-1/3d/dummy.webp?v=${11 * MIN + 1_000}`);
  });

  it("the card and the panel say “Updating the picture…” while it is drawn", async () => {
    let done = (): void => {};
    drawing.hold = new Promise<void>((r) => (done = r));
    await mount();
    expect(card("dummy").querySelector(".m3-redrawing")!.textContent).toBe("Updating the picture…");
    await act(async () => card("dummy").click());
    expect(host.querySelector('[data-testid="model3d-redrawing"]')!.textContent).toBe("Updating the picture…");
    await act(async () => done());
    await settle();
    expect(card("dummy").querySelector(".m3-redrawing")).toBeNull();
    expect(host.querySelector('[data-testid="model3d-redrawing"]')).toBeNull();
  });
});

describe("Refresh picture", () => {
  it("is on a gallery card's right-click, and draws the picture now even when it is not stale", async () => {
    await mount();
    await rightClick(card("chest"));
    expect(menuItems()[0]).toBe("Refresh picture");
    await act(async () => refreshItem()!.click());
    await settle();
    expect(drawing.asked.at(-1)).toEqual({ url: "cascade-media://prod-1/3d/chest.glb?v=120000", kind: "glb", format: "png" });
    expect(saves.at(-1)).toEqual(["prod-1", "chest", "png", 2 * MIN, 3]);
  });

  it("is on the side panel picture's right-click, after the model's own actions", async () => {
    await mount();
    await act(async () => card("chest").click());
    await rightClick(host.querySelector(".m3-detail-img")!);
    const words = menuItems();
    expect(words[0]).toBe("Add to Mograph video…");
    expect(words[words.indexOf("Delete…") + 1]).toBe("Refresh picture");
    await act(async () => refreshItem()!.click());
    await settle();
    expect(saves.at(-1)?.[1]).toBe("chest");
  });

  it("a model with no picture offers “Draw a picture” in its panel, which writes <name>.png", async () => {
    await mount();
    await act(async () => card("crate").click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="model3d-draw-picture"]')!.click());
    await settle();
    expect(drawing.asked.at(-1)).toEqual({ url: "cascade-media://prod-1/3d/crate.glb?v=180000", kind: "glb", format: "png" });
    expect(saves.at(-1)).toEqual(["prod-1", "crate", "png", 3 * MIN, 3]);
  });

  it("is not offered while a request of this production holds the suite", async () => {
    view = { ...view, busy: true, owner: { productionId: "prod-1", productionName: "Film" } };
    await mount();
    await rightClick(card("chest"));
    expect(menuItems()).not.toContain("Refresh picture");
  });
});
