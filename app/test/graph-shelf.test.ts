/**
 * The node graph's reference shelf + tool panel:
 * - Untagged references are NOT auto-populated as nodes; they live in a
 *   category-organized side panel and the user drags one onto the canvas.
 * - The video-generation and edit-image nodes are NOT auto-populated either;
 *   they live as tiles in the right panel, dragged out on demand. A tool that
 *   is in use (stored generations/pipes/prompt) is present even without a drag.
 */
import { describe, it, expect } from "vitest";
import { createElement, Fragment, useState } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { NodeGraphModal } from "../src/renderer/src/components/NodeGraphModal.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
(globalThis as any).window = (globalThis as any).window ?? {};
const gWin = (globalThis as any).window as Record<string, unknown>;
gWin.cascade = {
  boardThumbnail: async () => null,
  videoModelOptions: async () => null,
};
// Deterministic delete confirm (jsdom's live confirm reports "not implemented"
// and returns undefined). Individual tests override as needed.
gWin.confirm = () => false;

const P0 = "Style: S\n\nhello @[Hero]\n\nBrand identity: B";
const REFS = [
  { id: "r1", name: "Hero", artwork: "data:image/png;base64,AAAA" },
  { id: "r2", name: "Villain", artwork: "data:image/png;base64,BBBB" },
  { id: "r3", name: "Potion", artwork: "data:image/png;base64,CCCC" },
] as never;

let savedLayouts: Array<{ positions?: Record<string, { x: number; y: number }>; sizes?: Record<string, { width: number; height: number }>; collapsed?: Record<string, boolean>; viewport?: { x: number; y: number; zoom: number } }> = [];
let lastEmittedPrompt: string | null = null;
let lastGraph: { edges: Array<{ id: string }> } | null = null;
let lastShotPatch: Record<string, unknown> = {};
/** Every `onGraphField` patch since a test last emptied it, oldest first. */
let shotPatches: Record<string, unknown>[] = [];
let renames: Array<[string, string]> = [];

function Harness({ initial, shotPatch, prodPatch, refs, layout, saveRef, upscaleUnavailable, videoEditUnavailable, imageModels, videoModels, generations, fetchRows, stopRow, ackRows }: { initial?: string; shotPatch?: Record<string, unknown>; prodPatch?: Record<string, unknown>; refs?: typeof REFS; layout?: Record<string, unknown>; saveRef?: () => { id: string; name: string; artwork: string } | null; upscaleUnavailable?: boolean; videoEditUnavailable?: boolean; imageModels?: unknown[]; videoModels?: unknown[]; generations?: unknown; fetchRows?: (rowIds: string[]) => void | Promise<void>; stopRow?: (rowId: string) => void; ackRows?: (rowIds: string[]) => void }) {
  const [prompt, setPrompt] = useState(initial ?? P0);
  // References are stateful here so a "Save as reference" action can append the
  // created ref and the shelf re-render, like the real workspace's `apply()`.
  const [refsState, setRefsState] = useState<Array<{ id: string; name: string; artwork: string }>>((refs as unknown as Array<{ id: string; name: string; artwork: string }>) ?? (REFS as unknown as Array<{ id: string; name: string; artwork: string }>));
  // Merge `onGraphField` patches back into the shot so graph mutations (adding
  // an edit node, piping) round-trip like the real workspace.
  const [shotState, setShotState] = useState<Record<string, unknown>>({});
  const shot = { id: "s1", number: 1, prompt, promptManual: true, includeBrandIdentity: true, artwork: "boards/0001.jpg", ...shotPatch, ...shotState };
  return createElement(NodeGraphModal, {
    prod: {
      meta: { id: "p1", name: "T" },
      currentStep: 3,
      openArt: { model: "auto", resolution: "1k" },
      styles: [],
      brand: { colors: [], font: "" },
      characters: [],
      products: [],
      references: [],
      referenceCategories: [],
      scenes: [{ id: "sc1", name: "S", shots: [{ id: "s1", number: 1, prompt, promptManual: true, includeBrandIdentity: true, artwork: "boards/0001.jpg" }] }],
      ...prodPatch,
    } as never,
    shot: shot as never,
    bust: 0,
    prompt,
    references: refsState as never,
    styles: [],
    styleValue: "",
    includeBrand: true,
    initialLayout: layout,
    onPromptChange: (v) => { lastEmittedPrompt = v; setPrompt(v); },
    onStyleChange: () => {},
    onToggleBrand: () => {},
    onDropFile: () => {},
    onStyleDetached: () => {},
    imageModels: (imageModels ?? []) as never[],
    videoModels: (videoModels ?? []) as never[],
    defaultImageModel: "auto",
    defaultImageResolution: "1k",
    upscaleUnavailable,
    videoEditUnavailable,
    onRunImageGen: async () => {},
    onRunVideoGen: async () => {},
    onRunEditGen: async () => {},
    generations: (generations ?? null) as never,
    onFetchRows: async (rowIds: string[]) => { await fetchRows?.(rowIds); },
    onStopRow: async (rowId: string) => { stopRow?.(rowId); },
    onAcknowledgeRows: async (rowIds: string[]) => { ackRows?.(rowIds); },
    onSelectGraphGen: () => {},
    onCycleGraphGen: () => {},
    onGraphField: (patch: Record<string, unknown>) => { if (patch.graph) lastGraph = patch.graph as { edges: Array<{ id: string }> }; lastShotPatch = patch; shotPatches.push(patch); setShotState((prev) => ({ ...prev, ...patch })); },
    onRenameRef: (id: string, name: string) => { renames.push([id, name]); },
    onSaveGenerationAsReference: async () => {
      const ref = saveRef?.() ?? null;
      if (ref) setRefsState((prev) => [...prev, ref]);
      return ref as never;
    },
    onPipeImageToVideo: () => {},
    onPipeImageToOutput: () => {},
    onPipeVideoToOutput: () => {},
    onPipeEditToOutput: () => {},
    onPipeRefToOutput: () => {},
    onUnpipeImageGen: () => {},
    onUnpipeImageToVideo: () => {},
    onUnpipeVideoGen: () => {},
    onUnpipeEditGen: () => {},
    onUnpipeOutput: () => {},
    onSaveLayout: (l) => { savedLayouts.push(l); },
    onClose: () => {},
  });
}

function renderModal(opts: { initial?: string; shotPatch?: Record<string, unknown>; prodPatch?: Record<string, unknown>; refs?: typeof REFS; layout?: Record<string, unknown>; saveRef?: () => { id: string; name: string; artwork: string } | null; upscaleUnavailable?: boolean; videoEditUnavailable?: boolean; imageModels?: unknown[]; videoModels?: unknown[]; generations?: unknown; fetchRows?: (rowIds: string[]) => void | Promise<void>; stopRow?: (rowId: string) => void; ackRows?: (rowIds: string[]) => void } = {}): { root: any; host: HTMLDivElement } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(createElement(Fragment, null, createElement(Harness, opts), createElement(ConfirmHost))); });
  return { root, host };
}

/** The shelf starts collapsed; click its rail to load and render it. */
async function openShelf(host: HTMLDivElement): Promise<void> {
  const rail = host.querySelector(".prod-graph-shelf-rail") as HTMLButtonElement | null;
  if (!rail) return;
  await act(async () => { rail.click(); await new Promise((r) => setTimeout(r, 0)); });
}

/** Click a button in the in-app confirm dialog (portaled to body). */
async function clickConfirmButton(label: string): Promise<void> {
  const btn = [...document.body.querySelectorAll(".modal-actions button")]
    .find((b) => b.textContent === label) as HTMLButtonElement | undefined;
  expect(btn).toBeTruthy();
  await act(async () => { btn!.click(); await new Promise((r) => setTimeout(r, 0)); });
}

function dropOnCanvas(host: HTMLDivElement, type: string, data: string): void {
  const canvas = host.querySelector(".prod-graph-canvas") as HTMLElement;
  const ev = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer: DataTransfer };
  ev.dataTransfer = {
    types: [type],
    getData: (t: string) => t === type ? data : "",
    files: [],
  } as unknown as DataTransfer;
  canvas.dispatchEvent(ev);
}

/** Attach a reference node's output to a prompt socket, using React Flow's
 *  click-to-connect path (start on the source handle, finish on the target
 *  handle) — the same `onConnect` the drag fires. */
async function connectRefToSocket(host: HTMLDivElement, refName: string, targetHandle: string, container = ".prod-graph-composer"): Promise<void> {
  const node = [...host.querySelectorAll(".prod-graph-node.prod-graph-ref")]
    .find((n) => (n.querySelector("input.prod-ref-edit-name") as HTMLInputElement | null)?.value === refName);
  const source = node?.querySelector(".react-flow__handle.react-flow__handle-right") as HTMLElement | null;
  const target = host.querySelector(`${container} .react-flow__handle[data-handleid="${targetHandle}"]`) as HTMLElement | null;
  if (!source || !target) throw new Error("handle not found");
  await act(async () => {
    source.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

const refNodeCount = (host: HTMLDivElement) => host.querySelectorAll(".prod-graph-node.prod-graph-ref").length;
const toolNodeCount = (host: HTMLDivElement) => host.querySelectorAll(".prod-graph-node.prod-graph-videogen, .prod-graph-node.prod-graph-videoprompt, .prod-graph-node.prod-graph-editgen, .prod-graph-node.prod-graph-editprompt").length;

/** Serialized-text caret offset inside an editor (-1 when the selection is out). */
function caretOffsetIn(box: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return -1;
  const range = sel.getRangeAt(0);
  if (!box.contains(range.startContainer)) return -1;
  const pre = document.createRange();
  pre.selectNodeContents(box);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

/** Click a node to select it (pointer events, like a real user). */
function selectNode(host: HTMLDivElement, nodeSelector: string): void {
  const wrapper = (host.querySelector(nodeSelector) as HTMLElement).closest(".react-flow__node") as HTMLElement;
  const PE = (globalThis as any).window.PointerEvent;
  const ME = (globalThis as any).window.MouseEvent;
  const opts = { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true, clientX: 120, clientY: 140 };
  wrapper.dispatchEvent(new PE("pointerdown", opts));
  wrapper.dispatchEvent(new PE("pointerup", opts));
  wrapper.dispatchEvent(new ME("click", { bubbles: true, button: 0, clientX: 120, clientY: 140 }));
}

/** Press a delete key (keydown → settle → keyup, mirroring real key events). */
async function pressDeleteKey(host: HTMLDivElement, key = "Backspace"): Promise<void> {
  const wrapper = host.querySelector(".react-flow__node") as HTMLElement;
  const KE = (globalThis as any).window.KeyboardEvent;
  await act(async () => {
    wrapper.dispatchEvent(new KE("keydown", { key, code: key, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
  });
  await act(async () => {
    wrapper.dispatchEvent(new KE("keyup", { key, code: key, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("node-graph reference shelf", () => {
  it("only auto-populates tagged references; others live in categorized groups", async () => {
    savedLayouts = [];
    const { root, host } = renderModal({
      prodPatch: {
        characters: [{ id: "r1", name: "Hero", imagePath: "references/hero.png" }],
        products: [{ id: "r3", name: "Potion", imagePath: "references/potion.png" }],
        references: [{ id: "r2", name: "Villain", imagePath: "references/villain.png" }],
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    // Only @[Hero] (tagged) gets a node.
    expect(refNodeCount(host)).toBe(1);
    // The shelf lists every reference, grouped by category.
    const titles = [...host.querySelectorAll(".prod-graph-shelf-group-name")].map((el) => el.textContent);
    expect(titles).toEqual(["Characters", "Products", "References"]);
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(3);
    expect(host.querySelectorAll(".prod-graph-shelf-item.on-canvas").length).toBe(1);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("category groups collapse and expand", async () => {
    const { root, host } = renderModal({
      prodPatch: {
        characters: [{ id: "r1", name: "Hero", imagePath: "references/hero.png" }],
        references: [
          { id: "r2", name: "Villain", imagePath: "references/villain.png" },
          { id: "r3", name: "Potion", imagePath: "references/potion.png" },
        ],
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    const heads = host.querySelectorAll(".prod-graph-shelf-group-head");
    expect(heads.length).toBe(2);
    // Both groups start expanded.
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(3);
    expect((heads[0] as HTMLButtonElement).getAttribute("aria-expanded")).toBe("true");

    // Collapse the Characters group — its items disappear, the count stays.
    await act(async () => { (heads[0] as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(2);
    expect((heads[0] as HTMLButtonElement).getAttribute("aria-expanded")).toBe("false");
    const count = host.querySelector(".prod-graph-shelf-count");
    expect(count?.textContent).toBe("1");

    // Expand it again.
    await act(async () => { (heads[0] as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(3);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("dragging a shelf reference onto the canvas places a node and persists it", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    expect(refNodeCount(host)).toBe(1);
    await act(async () => {
      dropOnCanvas(host, "application/x-cascade-ref", "r2");
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(refNodeCount(host)).toBe(2);
    expect(host.querySelectorAll(".prod-graph-shelf-item.on-canvas").length).toBe(2);
    expect(Object.keys(savedLayouts[savedLayouts.length - 1].positions ?? {})).toContain("ref:r2");

    // The node has no remove button — select it and press Delete to return it.
    selectNode(host, '.prod-graph-node.prod-graph-ref img[src="data:image/png;base64,BBBB"]');
    await pressDeleteKey(host, "Delete");
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(refNodeCount(host)).toBe(1);
    expect(host.querySelectorAll(".prod-graph-shelf-item.on-canvas").length).toBe(1);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph reference rename", () => {
  it("edits a reference name in place and commits it once on blur", async () => {
    renames = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const input = host.querySelector(".prod-graph-node.prod-graph-ref .prod-ref-edit-name") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("Hero");

    // Typing updates the local draft only; nothing commits until blur/Enter.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Champion");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(renames).toEqual([]);

    await act(async () => {
      input.dispatchEvent(new Event("focusout", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(renames).toEqual([["r1", "Champion"]]);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("leaves a dangling tag non-editable", async () => {
    const { root, host } = renderModal({ initial: "Style: S\n\nhello @[Ghost]\n\nBrand identity: B" });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const missing = host.querySelector(".prod-graph-node.prod-graph-ref.missing") as HTMLElement;
    expect(missing).toBeTruthy();
    expect(missing.querySelector(".prod-ref-edit-name")).toBeNull();
    expect(missing.querySelector(".prod-graph-ref-name")?.textContent).toBe("@[Ghost]");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph reference collapse + resize", () => {
  it("collapses to a name-only tile via the eye and persists the state", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-media")).toBeTruthy();
    const eye = host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-eye") as HTMLButtonElement;
    expect(eye).toBeTruthy();
    const wrapper = () => host.querySelector(".react-flow__node") as HTMLElement;
    expect(wrapper().style.width).toBe("236px");

    await act(async () => { eye.click(); await new Promise((r) => setTimeout(r, 0)); });
    // The big image is hidden; a small thumbnail sits to the RIGHT of the
    // (editable) name field, and the tile narrows.
    expect(host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-media")).toBeNull();
    const row = host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-collapsed") as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.querySelector(".prod-ref-edit-name")).toBeTruthy();
    expect(row.lastElementChild?.classList.contains("prod-graph-ref-thumb")).toBe(true);
    expect(row.querySelector(".prod-graph-ref-thumb img")).toBeTruthy();
    expect(wrapper().style.width).toBe("170px");
    expect(savedLayouts[savedLayouts.length - 1]?.collapsed?.["ref:r1"]).toBe(true);

    // Clicking again expands it and restores the remembered width.
    const eyeAgain = host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-eye") as HTMLButtonElement;
    await act(async () => { eyeAgain.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-media")).toBeTruthy();
    expect(wrapper().style.width).toBe("236px");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("collapses narrow, then restores the remembered expanded size on expand", async () => {
    const { root, host } = renderModal({
      layout: { collapsed: { "ref:r1": true }, sizes: { "ref:r1": { width: 300, height: 220 } } },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-media")).toBeNull();
    const wrapper = () => host.querySelector(".react-flow__node") as HTMLElement;
    // Collapsed ignores the remembered width — it takes the compact width.
    expect(wrapper().style.width).toBe("170px");

    // Expanding restores the remembered 300px width.
    const eye = host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-eye") as HTMLButtonElement;
    await act(async () => { eye.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-node.prod-graph-ref .prod-graph-ref-media")).toBeTruthy();
    expect(wrapper().style.width).toBe("300px");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph shelf at scale", () => {
  const MANY = Array.from({ length: 30 }, (_, i) => ({
    id: `m${i}`,
    name: `Prop${i}`,
    artwork: "data:image/png;base64,AAAA",
  })) as never;
  const manyProdPatch = {
    referenceCategories: [{ id: "c1", name: "Props" }],
    references: (MANY as Array<{ id: string; name: string }>).map((r, i) => ({
      id: r.id,
      name: r.name,
      categoryId: "c1",
      imagePath: `references/prop${i}.png`,
    })),
  };

  it("auto-collapses a large group and windows its tiles behind Show more", async () => {
    const { root, host } = renderModal({ prodPatch: manyProdPatch, refs: MANY });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    const heads = host.querySelectorAll(".prod-graph-shelf-group-head");
    expect(heads.length).toBe(1);
    // 30 refs > the auto-collapse threshold: starts collapsed, nothing mounted.
    expect((heads[0] as HTMLButtonElement).getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(0);

    // Expand: first page of tiles + a Show-more button for the rest.
    await act(async () => { (heads[0] as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(24);
    const more = host.querySelector(".prod-graph-shelf-more") as HTMLButtonElement;
    expect(more).toBeTruthy();
    expect(more.textContent).toContain("6 remaining");

    // Show more mounts the rest and the button goes away.
    await act(async () => { more.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(30);
    expect(host.querySelector(".prod-graph-shelf-more")).toBeNull();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("filters shelf tiles by name", async () => {
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(3);

    const search = host.querySelector(".prod-graph-shelf-search") as HTMLInputElement;
    expect(search).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(search, "vill");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(1);
    expect(host.querySelector(".prod-graph-shelf-name")?.textContent).toBe("@[Villain]");

    // Clearing the filter restores every tile.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(search, "");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelectorAll(".prod-graph-shelf-item").length).toBe(3);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph tool panel", () => {
  it("does not auto-populate the video/edit/tween/edit-video nodes when unused", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(toolNodeCount(host)).toBe(0);
    const tiles = host.querySelectorAll(".prod-graph-tools-item");
    expect(tiles.length).toBe(8); // + the two Genjutsu tiles (Higgsfield-only)
    expect(host.querySelectorAll(".prod-graph-tools-item.on-canvas").length).toBe(0);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("renders every tool tile icon through the shared icon set (no inline accent SVG)", async () => {
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // Camera grid + upscale were inline <svg fill="currentColor"> tiles, so
    // .prod-graph-tools-icon's accent color painted them while every other
    // tile's shared Icon renders via --icon-tint (minimal) / <img> (colorful).
    const tiles = Array.from(host.querySelectorAll<HTMLElement>(".prod-graph-tools-item"));
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) {
      const label = tile.querySelector(".prod-graph-tools-label")?.textContent;
      const icon = tile.querySelector(".prod-graph-tools-icon");
      expect(icon, label).toBeTruthy();
      expect(icon?.classList.contains("cascade-icon"), label).toBe(true);
      expect(tile.querySelector("svg.prod-graph-tools-icon"), label).toBeNull();
    }
    for (const name of ["Camera grid", "Upscale"]) {
      const tile = tiles.find((el) => el.textContent?.includes(name))!;
      expect(tile, name).toBeTruthy();
      expect(tile.querySelector(".prod-graph-tools-icon.cascade-icon"), name).toBeTruthy();
    }

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("disables the upscale tile with a hint when the provider has no upscale path", async () => {
    const { root, host } = renderModal({ upscaleUnavailable: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const tile = Array.from(host.querySelectorAll<HTMLElement>(".prod-graph-tools-item"))
      .find((el) => el.textContent?.includes("Upscale"))!;
    expect(tile).toBeTruthy();
    expect(tile.classList.contains("disabled")).toBe(true);
    expect(tile.getAttribute("aria-disabled")).toBe("true");
    expect(tile.getAttribute("draggable")).toBe("false");
    expect(tile.title).toBe("Not available when using OpenArt MCP");

    // A drop that slips past the palette still can't add the node.
    await act(async () => {
      dropOnCanvas(host, "application/x-cascade-tool", "upscale");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelector(".prod-graph-node.prod-graph-upscale")).toBeFalsy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("disables the edit-video tile with a hint when the provider has no video-edit path", async () => {
    const { root, host } = renderModal({ videoEditUnavailable: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const tile = Array.from(host.querySelectorAll<HTMLElement>(".prod-graph-tools-item"))
      .find((el) => el.textContent?.includes("Edit video"))!;
    expect(tile).toBeTruthy();
    expect(tile.classList.contains("disabled")).toBe(true);
    expect(tile.getAttribute("aria-disabled")).toBe("true");
    expect(tile.getAttribute("draggable")).toBe("false");

    // A drop that slips past the palette still can't add the node.
    await act(async () => {
      dropOnCanvas(host, "application/x-cascade-tool", "editvideo");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelector(".prod-graph-node.prod-graph-editvideo")).toBeFalsy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("leaves the upscale tile enabled when the provider supports upscale", async () => {
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const tile = Array.from(host.querySelectorAll<HTMLElement>(".prod-graph-tools-item"))
      .find((el) => el.textContent?.includes("Upscale"))!;
    expect(tile.classList.contains("disabled")).toBe(false);
    expect(tile.getAttribute("draggable")).toBe("true");
    expect(tile.title).toBe("Drag onto the canvas to add the upscale node");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("keeps the video/edit nodes present when they are in use", async () => {    const { root, host } = renderModal({
      shotPatch: {
        graphVideoGens: [{ path: "videos/clip1.mp4", prompt: "motion", model: "auto", at: "2026-01-01T00:00:00.000Z" }],
        graphEditNodes: [{ id: "edit0", prompt: "edit", genIndex: 0, gens: [{ path: "boards/edit1.jpg", prompt: "edit", model: "auto", at: "2026-01-01T00:00:00.000Z" }] }],
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();
    expect(host.querySelector(".prod-graph-node.prod-graph-videoprompt")).toBeTruthy();
    expect(host.querySelector(".prod-graph-node.prod-graph-editgen")).toBeTruthy();
    expect(host.querySelector(".prod-graph-node.prod-graph-editprompt")).toBeTruthy();
    // Only the video tile reports "on canvas" — edit nodes count as a list, the
    // tile always adds another, and no tile ever ghosts for being on canvas.
    expect(host.querySelectorAll(".prod-graph-tools-item.on-canvas").length).toBe(0);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  // ---- The generation log on the canvas ----------------------------------
  // One row per job a provider accepted. A row still rendering whose own job
  // no longer waits for it shows as "⤓ Fetch (N)" on the node that asked.
  const AT = "2026-01-01T00:00:00.000Z";
  const row = (id: string, media: "image" | "video", target: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) => {
    const { receipt, ...rest } = extra as { receipt?: Record<string, unknown> };
    return {
      id, shotId: "s1", media, state: "rendering", at: AT,
      receipt: { historyId: `h-${id}`, prompt: "p", model: "auto", at: AT, ...(media === "image" ? { surface: "node" } : {}), ...(target ? { target } : {}), ...receipt },
      ...rest,
    };
  };
  const log = (rows: unknown[], waiting: string[] = []) => ({ productionId: "p1", rows, waiting });
  const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const click = (el: Element | null | undefined) => act(async () => { (el as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
  const buttonNamed = (within: Element, label: string) => [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;

  it("shows a Fetch button on the video node for a job that outlived its wait", async () => {
    const fetched: string[][] = [];
    const { root, host } = renderModal({
      fetchRows: (ids) => { fetched.push(ids); },
      generations: log([row("v1", "video", { kind: "videoNode" }, { receipt: { prompt: "motion" } })]),
      shotPatch: {
        graphVideoGens: [{ path: "videos/clip1.mp4", prompt: "motion", model: "auto", at: AT }],
      },
    });
    await tick();

    const buttons = host.querySelectorAll<HTMLButtonElement>(".prod-graph-gen-fetch");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("⤓ Fetch (1)");
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")!.contains(buttons[0])).toBe(true);
    await click(buttons[0]);
    expect(fetched).toEqual([["v1"]]);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  // A row names the node that asked; that node, and only that one, offers
  // Fetch (the storyboard card does too, for the whole shot).
  describe("Fetch on the image nodes for an image job that outlived its wait", () => {
    const GEN = { path: "boards/a.jpg", prompt: "p", model: "auto", at: AT };
    const nodes = {
      graphEditNodes: [{ id: "edit0", prompt: "edit", genIndex: 0, gens: [GEN] }, { id: "edit1", prompt: "edit 2", genIndex: 0, gens: [GEN] }],
      graphUpscale: { gens: [GEN], genIndex: 0 },
      graphCameraGrid: { cols: 4, rows: 4, sheetPath: "references/grids/g.png" },
    };
    const cases: Array<{ name: string; target: Record<string, unknown> | undefined; node: string; surface?: string }> = [
      { name: "the image-gen node", target: { kind: "imagegen" }, node: ".prod-graph-node.prod-graph-imagegen" },
      { name: "the image-gen node for a node-view job from before targets", target: undefined, node: ".prod-graph-node.prod-graph-imagegen" },
      { name: "the edit node that asked", target: { kind: "editgen", nodeId: "edit1" }, node: '.react-flow__node[data-id="editgen:edit1"]' },
      { name: "the upscale node", target: { kind: "upscale" }, node: ".prod-graph-node.prod-graph-upscale" },
      { name: "the camera-grid node", target: { kind: "cameragrid" }, node: ".prod-graph-node.prod-graph-camera" },
      // The result lands where the fetch puts it: a classic storyboard job on
      // the image-gen node, an edit whose node was deleted on the image-gen node.
      { name: "the image-gen node for a classic storyboard job", target: undefined, surface: "", node: ".prod-graph-node.prod-graph-imagegen" },
      { name: "the image-gen node when the edit node is gone", target: { kind: "editgen", nodeId: "edit9" }, node: ".prod-graph-node.prod-graph-imagegen" },
    ];
    for (const { name, target, node, surface = "node" } of cases) {
      it(`shows on ${name}, on no other node, and fetches`, async () => {
        const fetched: string[][] = [];
        const { root, host } = renderModal({
          fetchRows: (ids) => { fetched.push(ids); },
          generations: log([row("i1", "image", target, { receipt: { surface: surface || undefined } })]),
          shotPatch: nodes,
        });
        await tick();
        const buttons = host.querySelectorAll<HTMLButtonElement>(".prod-graph-gen-fetch");
        expect(buttons).toHaveLength(1);
        expect(buttons[0].textContent).toBe("⤓ Fetch (1)");
        const owner = host.querySelector(node);
        expect(owner, node).toBeTruthy();
        expect(owner!.contains(buttons[0])).toBe(true);
        await click(buttons[0]);
        expect(fetched).toEqual([["i1"]]);
        await act(async () => { root.unmount(); });
        document.body.removeChild(host);
      });
    }

    it("leaves another shot's rows off this shot's canvas", async () => {
      const { root, host } = renderModal({ generations: log([row("i1", "image", { kind: "imagegen" }, { shotId: "s2" })]), shotPatch: nodes });
      await tick();
      expect(host.querySelector(".prod-graph-gen-fetch")).toBeNull();
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    });
  });

  describe("a node with several generations still rendering", () => {
    // Given newest first, as a log may hold them: the node asks oldest first.
    const rows = () => [
      row("new", "image", { kind: "imagegen" }, { at: "2026-01-01T00:05:00.000Z", receipt: { prompt: "A castle at dusk", model: "higgsfield-cli:nano-banana" }, note: "The picture would not download.", checkedAt: "2026-01-01T00:06:00.000Z" }),
      row("old", "image", { kind: "imagegen" }, { at: "2026-01-01T00:01:00.000Z", receipt: { prompt: "A castle at dawn" } }),
    ];
    const imageNode = (host: HTMLElement) => host.querySelector(".prod-graph-node.prod-graph-imagegen") as HTMLElement;

    it("counts them on one button and fetches each, oldest first", async () => {
      const fetched: string[][] = [];
      const { root, host } = renderModal({ fetchRows: (ids) => { fetched.push(ids); }, generations: log(rows()) });
      await tick();
      const buttons = host.querySelectorAll<HTMLButtonElement>(".prod-graph-gen-fetch");
      expect(buttons).toHaveLength(1);
      expect(buttons[0].textContent).toBe("⤓ Fetch (2)");
      expect(imageNode(host).contains(buttons[0])).toBe(true);
      // The list stays shut until its caret is opened.
      expect(host.querySelector(".prod-graph-gen-rows")).toBeNull();
      await click(buttons[0]);
      expect(fetched).toEqual([["old", "new"]]);
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    });

    it("lists each one behind the caret, with Check now and Stop tracking for that row alone", async () => {
      const fetched: string[][] = [];
      const stopped: string[] = [];
      const { root, host } = renderModal({ fetchRows: (ids) => { fetched.push(ids); }, stopRow: (id) => { stopped.push(id); }, generations: log(rows()) });
      await tick();
      const caret = imageNode(host).querySelector(".prod-graph-gen-fetch-caret") as HTMLButtonElement;
      expect(caret.getAttribute("aria-expanded")).toBe("false");
      await click(caret);
      expect(caret.getAttribute("aria-expanded")).toBe("true");

      const items = [...imageNode(host).querySelectorAll<HTMLElement>(".prod-graph-gen-row")];
      expect(items.map((li) => li.dataset.rowId)).toEqual(["old", "new"]);
      expect(items[0].querySelector(".prod-graph-gen-row-prompt")?.textContent).toBe("A castle at dawn");
      expect(items[1].querySelector(".prod-graph-gen-row-prompt")?.textContent).toBe("A castle at dusk");
      // What it was sent to, and when; the last check's words only where there was one.
      expect(items[1].querySelector(".prod-graph-gen-row-meta")?.textContent).toContain("Nano Banana (Higgsfield)");
      expect(items[1].querySelector(".prod-graph-gen-row-meta")?.textContent).toMatch(/sent .+ · checked .+/);
      expect(items[1].querySelector(".prod-graph-gen-row-note")?.textContent).toBe("The picture would not download.");
      expect(items[0].querySelector(".prod-graph-gen-row-note")).toBeNull();

      await click(buttonNamed(items[1], "Check now"));
      expect(fetched).toEqual([["new"]]);
      await click(buttonNamed(items[0], "Stop tracking"));
      expect(stopped).toEqual(["old"]);
      expect(fetched).toEqual([["new"]]);

      await click(caret);
      expect(imageNode(host).querySelector(".prod-graph-gen-rows")).toBeNull();
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    });

    it("leaves out a row its own job is still waiting for", async () => {
      // "new" is in progress in this Cascade: not to be fetched, not counted, not listed.
      const { root, host } = renderModal({ generations: log(rows(), ["new"]) });
      await tick();
      expect(host.querySelector(".prod-graph-gen-fetch")?.textContent).toBe("⤓ Fetch (1)");
      await click(imageNode(host).querySelector(".prod-graph-gen-fetch-caret"));
      expect([...host.querySelectorAll<HTMLElement>(".prod-graph-gen-row")].map((li) => li.dataset.rowId)).toEqual(["old"]);
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);

      // Every row waited for: nothing to fetch, so no button at all.
      const waitingOnly = renderModal({ generations: log(rows(), ["new", "old"]) });
      await tick();
      expect(waitingOnly.host.querySelector(".prod-graph-gen-fetch")).toBeNull();
      await act(async () => { waitingOnly.root.unmount(); });
      document.body.removeChild(waitingOnly.host);
    });

    it("follows the log: the button counts down and goes when the rows end", async () => {
      const { root, host } = renderModal({ generations: log(rows()) });
      await tick();
      expect(host.querySelector(".prod-graph-gen-fetch")?.textContent).toBe("⤓ Fetch (2)");
      const rerender = (generations: unknown) => act(async () => {
        root.render(createElement(Fragment, null, createElement(Harness, { generations }), createElement(ConfirmHost)));
        await new Promise((r) => setTimeout(r, 0));
      });
      // One landed (a landed row is no longer rendering).
      await rerender(log([{ ...rows()[0] }, { ...rows()[1], state: "landed" }]));
      expect(host.querySelector(".prod-graph-gen-fetch")?.textContent).toBe("⤓ Fetch (1)");
      // The other was stopped.
      await rerender(log([{ ...rows()[0], state: "stopped" }, { ...rows()[1], state: "landed" }]));
      expect(host.querySelector(".prod-graph-gen-fetch")).toBeNull();
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    });

    it("says why beside the button when a check failed", async () => {
      const { root, host } = renderModal({
        fetchRows: () => Promise.reject(new Error("Error invoking remote method 'production:recheckGeneration': Error: Higgsfield said the job failed.")),
        generations: log(rows()),
      });
      await tick();
      await click(host.querySelector(".prod-graph-gen-fetch"));
      const problem = imageNode(host).querySelector(".prod-graph-gen-rows-problem");
      expect(problem?.querySelector("span")?.textContent).toBe("Higgsfield said the job failed.");
      await click(problem!.querySelector(".prod-graph-gen-rows-problem-x"));
      expect(host.querySelector(".prod-graph-gen-rows-problem")).toBeNull();
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    });
  });

  describe("a take that arrived without being selected", () => {
    const takes = {
      graphImageGens: [{ path: "boards/a.jpg", prompt: "p", model: "auto", at: AT }, { path: "boards/b.jpg", prompt: "p", model: "auto", at: AT }],
      graphImageGenIndex: 0,
    };
    const arrived = (path: string) => row("late", "image", { kind: "imagegen" }, { state: "landed", arrived: true, path });

    it("is named on its node until the chip is clicked", async () => {
      const seen: string[][] = [];
      const { root, host } = renderModal({ ackRows: (ids) => { seen.push(ids); }, generations: log([arrived("boards/b.jpg")]), shotPatch: takes });
      await tick();
      const chips = host.querySelectorAll<HTMLButtonElement>(".prod-graph-gen-arrived");
      expect(chips).toHaveLength(1);
      expect(chips[0].textContent).toBe("1 new take");
      expect(chips[0].title).toContain("It was not selected, because something newer was asked of that node since.");
      expect(host.querySelector(".prod-graph-node.prod-graph-imagegen")!.contains(chips[0])).toBe(true);
      // A landed row is not something to fetch.
      expect(host.querySelector(".prod-graph-gen-fetch")).toBeNull();
      await click(chips[0]);
      expect(seen).toEqual([["late"]]);
      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    });

    it("is not named once that take is the selected one, or is no longer among the takes", async () => {
      for (const path of ["boards/a.jpg", "boards/gone.jpg"]) {
        const { root, host } = renderModal({ generations: log([arrived(path)]), shotPatch: takes });
        await tick();
        expect(host.querySelector(".prod-graph-gen-arrived"), path).toBeNull();
        await act(async () => { root.unmount(); });
        document.body.removeChild(host);
      }
    });
  });

  it("dragging a tool tile places the node pair; removing returns it to the panel", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    await act(async () => {
      dropOnCanvas(host, "application/x-cascade-tool", "video");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();
    expect(host.querySelector(".prod-graph-node.prod-graph-videoprompt")).toBeTruthy();
    const pos = savedLayouts[savedLayouts.length - 1].positions ?? {};
    expect(Object.keys(pos)).toContain("videogen");
    expect(Object.keys(pos)).toContain("videoprompt");
    // The prompt node sits to the LEFT of the gen node, horizontally aligned.
    expect(pos.videoprompt.x).toBeLessThan(pos.videogen.x);
    expect(pos.videoprompt.y).toBe(pos.videogen.y);
    expect(host.querySelectorAll(".prod-graph-tools-item.on-canvas").length).toBe(0);

    // Unused → removable (select + Delete); returns the pair to the panel.
    selectNode(host, ".prod-graph-node.prod-graph-videogen");
    await pressDeleteKey(host);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(toolNodeCount(host)).toBe(0);
    expect(host.querySelectorAll(".prod-graph-tools-item.on-canvas").length).toBe(0);

    // The edit tile works the same way.
    await act(async () => {
      dropOnCanvas(host, "application/x-cascade-tool", "edit");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelector(".prod-graph-node.prod-graph-editgen")).toBeTruthy();
    expect(host.querySelector(".prod-graph-node.prod-graph-editprompt")).toBeTruthy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
  it("adds a second video node on a second drag (multi-instance)", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { dropOnCanvas(host, "application/x-cascade-tool", "video"); await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { dropOnCanvas(host, "application/x-cascade-tool", "video"); await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelectorAll(".prod-graph-node.prod-graph-videogen").length).toBe(2);
    const pos = savedLayouts[savedLayouts.length - 1].positions ?? {};
    expect(Object.keys(pos)).toContain("videogen");
    expect(Object.keys(pos)).toContain("videogen:vid1");
    expect(Object.keys(pos)).toContain("videoprompt:vid1");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph delete key", () => {
  it("removes a placed tool pair and returns it to the panel", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => {
      dropOnCanvas(host, "application/x-cascade-tool", "video");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();

    selectNode(host, ".prod-graph-node.prod-graph-videogen");
    await pressDeleteKey(host);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // Both nodes of the pair are gone; the tile is draggable again.
    expect(toolNodeCount(host)).toBe(0);
    expect(host.querySelectorAll(".prod-graph-tools-item.on-canvas").length).toBe(0);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("deleting a laid-out video node removes the pair permanently (no layout resurrection)", async () => {
    savedLayouts = [];
    // A shot reopened with saved canvas positions for both pair members —
    // the state every real graph is in after its first session.
    const { root, host } = renderModal({
      shotPatch: { graphVideoNodes: [{ id: "vid0", prompt: "" }] },
      layout: { positions: { videogen: { x: 900, y: 300 }, videoprompt: { x: 500, y: 300 } } },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();

    selectNode(host, ".prod-graph-node.prod-graph-videogen");
    await pressDeleteKey(host);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // The pair must NOT come back (recentred) off the surviving layout entry.
    expect(toolNodeCount(host)).toBe(0);
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeNull();
    expect(host.querySelector(".prod-graph-node.prod-graph-videoprompt")).toBeNull();
    // The persisted layout patch must name BOTH pair members for removal.
    const removals = savedLayouts.flatMap((l) => ((l as unknown as { remove?: string[] }).remove ?? []));
    expect(removals).toContain("videogen");
    expect(removals).toContain("videoprompt");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("asks before deleting a data-holding tool, then deletes on confirm", async () => {
    const { root, host } = renderModal({
      shotPatch: {
        graphVideoGens: [{ path: "videos/clip1.mp4", prompt: "motion", model: "auto", at: "2026-01-01T00:00:00.000Z" }],
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();

    selectNode(host, ".prod-graph-node.prod-graph-videogen");
    await pressDeleteKey(host);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // The in-app confirm dialog asks first; the node is still there.
    expect(document.body.querySelector(".modal")?.textContent).toContain("Delete these nodes?");
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();
    await clickConfirmButton("Delete");

    // Confirmed → the node (and its clip) are gone.
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeNull();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("keeps a data-holding tool when the delete confirm is declined", async () => {
    const { root, host } = renderModal({
      shotPatch: {
        graphVideoGens: [{ path: "videos/clip1.mp4", prompt: "motion", model: "auto", at: "2026-01-01T00:00:00.000Z" }],
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    selectNode(host, ".prod-graph-node.prod-graph-videogen");
    await pressDeleteKey(host);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // Declined in the in-app dialog → the node stays.
    await clickConfirmButton("Cancel");
    expect(host.querySelector(".prod-graph-node.prod-graph-videogen")).toBeTruthy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("deletes an unused node via its × (no keyboard, no selection required)", async () => {
    gWin.confirm = () => true;
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { dropOnCanvas(host, "application/x-cascade-tool", "video"); await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { dropOnCanvas(host, "application/x-cascade-tool", "video"); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll(".prod-graph-node.prod-graph-videogen").length).toBe(2);

    // The unused second video node's × removes just it.
    const second = host.querySelectorAll(".prod-graph-node.prod-graph-videogen")[1] as HTMLElement;
    const del = second.closest(".react-flow__node")?.querySelector(".prod-graph-node-del") as HTMLButtonElement | null;
    expect(del).toBeTruthy();
    await act(async () => { del!.click(); await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelectorAll(".prod-graph-node.prod-graph-videogen").length).toBe(1);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("a deleted node's direct reference wires leave the other video nodes (its id is handed out again)", async () => {
    gWin.confirm = () => true;
    shotPatches = [];
    const { root, host } = renderModal({
      shotPatch: {
        graphEditNodes: [{ id: "edit0", prompt: "" }],
        graphVideoNodes: [
          { id: "vid0", prompt: "", refIds: ["r1", "videogen:vid1", "editgen:edit0", "imagegen"] },
          { id: "vid1", prompt: "" },
        ],
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const savedRefIds = (): string[] | undefined => {
      const patch = [...shotPatches].reverse().find((p) => Array.isArray(p.graphVideoNodes));
      return (patch?.graphVideoNodes as Array<{ id: string; refIds?: string[] }> | undefined)?.find((n) => n.id === "vid0")?.refIds;
    };

    // The second Video node goes: its clip wire leaves the first, the rest stay.
    expect(host.querySelectorAll(".prod-graph-node.prod-graph-videogen").length).toBe(2);
    const second = host.querySelectorAll(".prod-graph-node.prod-graph-videogen")[1] as HTMLElement;
    const del = second.closest(".react-flow__node")?.querySelector(".prod-graph-node-del") as HTMLButtonElement | null;
    expect(del).toBeTruthy();
    await act(async () => { del!.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll(".prod-graph-node.prod-graph-videogen").length).toBe(1);
    expect(savedRefIds()).toEqual(["r1", "editgen:edit0", "imagegen"]);

    // The Edit Image node goes: its frame wire leaves too, the video node stays.
    const edit = host.querySelector(".prod-graph-node.prod-graph-editgen") as HTMLElement;
    const delEdit = edit.closest(".react-flow__node")?.querySelector(".prod-graph-node-del") as HTMLButtonElement | null;
    expect(delEdit).toBeTruthy();
    await act(async () => { delEdit!.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-node.prod-graph-editgen")).toBeNull();
    expect(host.querySelectorAll(".prod-graph-node.prod-graph-videogen").length).toBe(1);
    expect(savedRefIds()).toEqual(["r1", "imagegen"]);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("caps the take strip at 6 and opens the full history from its button", async () => {
    const gens = Array.from({ length: 8 }, (_, i) => ({
      path: `boards/0001/shot-1-${i}.jpg`, prompt: `p${i}`, model: "auto", at: `2026-01-0${i + 1}T00:00:00.000Z`,
    }));
    const { root, host } = renderModal({ shotPatch: { graphImageGens: gens } });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const strip = host.querySelector(".prod-graph-node.prod-graph-imagegen .prod-graph-gen-strip") as HTMLElement;
    expect(strip).toBeTruthy();
    // 6 newest takes + the History button.
    expect(strip.querySelectorAll("button").length).toBe(7);
    const histBtn = strip.querySelector(".prod-graph-gen-history") as HTMLButtonElement;
    expect(histBtn).toBeTruthy();

    await act(async () => { histBtn.click(); await new Promise((r) => setTimeout(r, 0)); });
    const modal = document.body.querySelector(".prod-graph-history") as HTMLElement;
    expect(modal).toBeTruthy();
    expect(modal.querySelectorAll(".prod-graph-history-tile").length).toBe(8);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("never offers a draft toggle on the video generation node", async () => {
    const s25 = [{ id: "higgsfield-cli:seedance_2_5", displayName: "Seedance 2.5", videoInput: true }];
    const s20 = [{ id: "higgsfield-cli:seedance_2_0", displayName: "Seedance 2.0", videoInput: true }];
    const draftOnly = [{ id: "openart:seedance_2_5_draft", displayName: "Seedance 2.5 Draft", videoInput: true }];

    const render = async (opts: { videoModels: unknown[] }) => {
      const r = renderModal({ videoModels: opts.videoModels });
      await act(async () => { await new Promise((res) => setTimeout(res, 0)); });
      await act(async () => { dropOnCanvas(r.host, "application/x-cascade-tool", "video"); await new Promise((res) => setTimeout(res, 0)); });
      const node = r.host.querySelector(".prod-graph-node.prod-graph-videogen") as HTMLElement;
      return { ...r, node };
    };

    const resolutionChoices = (node: HTMLElement): Array<[string, string]> =>
      [...(node.querySelectorAll("select")[1] as HTMLSelectElement).options].map((o) => [o.value, o.textContent ?? ""]);

    // Higgsfield + Seedance 2.5 → no draft checkbox: the resolution decides.
    // The 480p choice is called "480p Draft" (it is always sent as a draft);
    // its value, and every other choice, are the plain resolutions.
    const a = await render({ videoModels: s25 });
    expect(a.node.querySelector(".prod-graph-gen-draft")).toBeNull();
    const resSelA = a.node.querySelectorAll("select")[1] as HTMLSelectElement;
    expect(resSelA.disabled).toBe(false);
    expect(resolutionChoices(a.node)).toEqual([["480p", "480p Draft"], ["720p", "720p"], ["1080p", "1080p"]]);
    // The old one-resolution upgrade button is gone (the mark on the preview opens the panel).
    expect(a.node.querySelector(".prod-graph-gen-upgrade")).toBeNull();
    await act(async () => { a.root.unmount(); }); document.body.removeChild(a.host);

    // Higgsfield + another model → no checkbox, and 480p is plain 480p.
    const b = await render({ videoModels: s20 });
    expect(b.node.querySelector(".prod-graph-gen-draft")).toBeNull();
    expect(resolutionChoices(b.node)).toEqual([["480p", "480p"], ["720p", "720p"], ["1080p", "1080p"]]);
    await act(async () => { b.root.unmount(); }); document.body.removeChild(b.host);

    // A distinct 480p-only "Draft" model of another provider → no checkbox,
    // only 480p, and not called a draft that can be upgraded.
    const d = await render({ videoModels: draftOnly });
    expect(d.node.querySelector(".prod-graph-gen-draft")).toBeNull();
    expect(resolutionChoices(d.node)).toEqual([["480p", "480p"]]);
    await act(async () => { d.root.unmount(); }); document.body.removeChild(d.host);
  });

  it("an image-gen node remembers its own model/resolution over the production master", async () => {
    const models = [
      { id: "model-a", displayName: "Model A" },
      { id: "model-b", displayName: "Model B" },
    ];
    const { root, host } = renderModal({
      imageModels: models,
      prodPatch: { openArt: { model: "model-a", resolution: "1k" } },
      shotPatch: { graphImageModel: "model-b", graphImageResolution: "2k" },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const node = host.querySelector(".prod-graph-node.prod-graph-imagegen") as HTMLElement;
    const selects = node.querySelectorAll("select");
    // The shot's own pick wins over the storyboard master (model-a / 1k).
    expect((selects[0] as HTMLSelectElement).value).toBe("model-b");
    expect((selects[1] as HTMLSelectElement).value).toBe("2k");

    // Changing the pick persists it per shot (not just the global media default).
    lastShotPatch = {};
    await act(async () => {
      (selects[0] as HTMLSelectElement).value = "model-a";
      selects[0].dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(lastShotPatch.graphImageModel).toBe("model-a");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("removes a tagged reference, untags the prompt, and returns it to the shelf", async () => {
    lastEmittedPrompt = null;
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);
    expect(refNodeCount(host)).toBe(1);

    selectNode(host, ".prod-graph-node.prod-graph-ref");
    await pressDeleteKey(host, "Delete");
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(refNodeCount(host)).toBe(0);
    // The tag was stripped from the emitted prompt.
    expect(lastEmittedPrompt).toBeTruthy();
    expect(lastEmittedPrompt).not.toContain("@[Hero]");
    // The shelf item is draggable again.
    expect(host.querySelectorAll(".prod-graph-shelf-item.on-canvas").length).toBe(0);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("deletes one of several on-canvas references and keeps the rest", async () => {
    lastEmittedPrompt = null;
    const { root, host } = renderModal({ initial: "Style: S\n\nhello @[Hero] @[Villain]\n\nBrand identity: B" });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);
    expect(refNodeCount(host)).toBe(2);

    // Selecting one of the two tagged refs and deleting it removes just that
    // node and returns it to the shelf; the other stays tagged on the canvas.
    // (React Flow's built-in multi-select — Ctrl/Cmd+click or Shift box-select —
    //  feeds the same handler one remove change per selected node.)
    selectNode(host, ".prod-graph-node.prod-graph-ref");
    await pressDeleteKey(host);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(refNodeCount(host)).toBe(1);
    expect(lastEmittedPrompt).not.toContain("@[Hero]");
    expect(lastEmittedPrompt).toContain("@[Villain]");
    expect(host.querySelectorAll(".prod-graph-shelf-item.on-canvas").length).toBe(1);

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph shelf resize + grid", () => {
  it("drags the right edge to resize, persists the width, and switches to a grid past default", async () => {
    window.localStorage.clear();
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    const shelf = host.querySelector(".prod-graph-shelf") as HTMLElement;
    expect(shelf.style.width).toBe("220px");
    expect(host.querySelector(".prod-graph-shelf-list.grid")).toBeNull();

    const handle = host.querySelector(".prod-graph-shelf-resize") as HTMLElement;
    expect(handle).toBeTruthy();
    const PE = (globalThis as any).window.PointerEvent;
    await act(async () => {
      handle.dispatchEvent(new PE("pointerdown", { bubbles: true, pointerId: 1, clientX: 220 }));
      handle.dispatchEvent(new PE("pointermove", { bubbles: true, pointerId: 1, clientX: 380 }));
      handle.dispatchEvent(new PE("pointerup", { bubbles: true, pointerId: 1, clientX: 380 }));
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(shelf.style.width).toBe("380px");
    // Wider than the default → tiles wrap into a grid (headers stay full-width).
    expect(host.querySelectorAll(".prod-graph-shelf-list.grid .prod-graph-shelf-tiles").length).toBeGreaterThan(0);
    expect(window.localStorage.getItem("cascade.prod.p1.graph.shelfWidth")).toBe("380");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
    window.localStorage.clear();
  });

  it("restores a persisted width and renders the grid on open", async () => {
    window.localStorage.setItem("cascade.prod.p1.graph.shelfWidth", "420");
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    expect((host.querySelector(".prod-graph-shelf") as HTMLElement).style.width).toBe("420px");
    expect(host.querySelector(".prod-graph-shelf-list.grid")).toBeTruthy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
    window.localStorage.clear();
  });
});

describe("node-graph reference attach", () => {
  it("wires a freshly placed reference into the prompt on the first connect", async () => {
    lastEmittedPrompt = null;
    lastGraph = null;
    const had = "elementFromPoint" in document;
    const orig = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
    try {
      const { root, host } = renderModal();
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      await openShelf(host);
      // Place Villain on the canvas (untagged, no wire yet).
      await act(async () => { dropOnCanvas(host, "application/x-cascade-ref", "r2"); await new Promise((r) => setTimeout(r, 0)); });

      await connectRefToSocket(host, "Villain", "in-ref-open");

      // The tag landed, the wire targets the new numbered socket (Hero already
      // holds slot 0), and the composer now renders that socket.
      expect(lastEmittedPrompt).toContain("@[Villain]");
      expect((lastGraph as { edges: Array<{ id: string }> } | null)?.edges.map((e) => e.id)).toContain("e-ref:r2-composer-1");
      const handles = [...host.querySelectorAll(".prod-graph-composer .react-flow__handle")].map((h) => (h as HTMLElement).getAttribute("data-handleid"));
      expect(handles).toContain("in-ref-1");

      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    } finally {
      if (had) (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = orig;
      else delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("places the caret right after a reference block added by a socket connect", async () => {
    const had = "elementFromPoint" in document;
    const orig = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
    try {
      const { root, host } = renderModal();
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      await openShelf(host);
      await act(async () => { dropOnCanvas(host, "application/x-cascade-ref", "r2"); await new Promise((r) => setTimeout(r, 0)); });

      await connectRefToSocket(host, "Villain", "in-ref-open");

      const box = host.querySelector(".prod-graph-composer .prompt-content-editor") as HTMLElement;
      expect(box.textContent).toContain("@[Villain]");
      // The caret lands right after the new block so the user can keep typing.
      expect(caretOffsetIn(box)).toBe(box.textContent!.length);

      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    } finally {
      if (had) (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = orig;
      else delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("wires a reference into the edit-video prompt node's numbered socket", async () => {
    lastGraph = null;
    const had = "elementFromPoint" in document;
    const orig = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
    try {
      const { root, host } = renderModal();
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      await openShelf(host);
      // Add the edit-video node pair and place Villain untagged on the canvas.
      await act(async () => { dropOnCanvas(host, "application/x-cascade-tool", "editvideo"); await new Promise((r) => setTimeout(r, 0)); });
      await act(async () => { dropOnCanvas(host, "application/x-cascade-ref", "r2"); await new Promise((r) => setTimeout(r, 0)); });

      await connectRefToSocket(host, "Villain", "in-ref-open", ".prod-graph-editvideoprompt");

      // The stored wire lands on the edit-video prompt's new numbered socket...
      expect((lastGraph as { edges: Array<{ id: string }> } | null)?.edges.map((e) => e.id)).toContain("e-ref:r2-editvideoprompt-0");
      // ...and the node grows that socket so the wire has a handle to attach to.
      const handles = [...host.querySelectorAll(".prod-graph-editvideoprompt .react-flow__handle")].map((h) => h.getAttribute("data-handleid"));
      expect(handles).toContain("in-ref-0");

      await act(async () => { root.unmount(); });
      document.body.removeChild(host);
    } finally {
      if (had) (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = orig;
      else delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });
});

describe("node-graph shelf full-res zoom", () => {
  it("shows compressed thumbnails and opens the full-res image from the magnifier", async () => {
    const refs = [{ id: "r9", name: "Photo", artwork: "cascade-media://p1/references/photo.png" }] as never;
    const { root, host } = renderModal({ refs });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openShelf(host);

    // The tile itself loads the compressed `?thumb=1` variant.
    const thumb = host.querySelector(".prod-graph-shelf-thumb img") as HTMLImageElement;
    expect(thumb?.getAttribute("src")).toBe("cascade-media://p1/references/photo.png?thumb=1");

    // The magnifier opens the lightbox with the FULL-res source (no thumb query).
    const zoom = host.querySelector(".prod-graph-shelf-zoom") as HTMLButtonElement;
    expect(zoom).toBeTruthy();
    await act(async () => { zoom.click(); await new Promise((r) => setTimeout(r, 0)); });
    const lightboxImg = document.body.querySelector(".prod-graph-lightbox .media-lightbox-stage img") as HTMLImageElement;
    expect(lightboxImg?.getAttribute("src")).toBe("cascade-media://p1/references/photo.png");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph save-as-reference reveal", () => {
  it("opens the shelf and highlights the created reference after a take is saved", async () => {
    window.localStorage.clear();
    savedLayouts = [];
    const { root, host } = renderModal({
      shotPatch: { graphImageGens: [{ path: "boards/0001/gen.jpg", prompt: "p", model: "m", at: "2026-01-01T00:00:00.000Z" }] },
      saveRef: () => ({ id: "saved1", name: "Saved Ref_00", artwork: "cascade-media://p1/references/saved.png" }),
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // The shelf starts collapsed.
    expect(host.querySelector(".prod-graph-shelf.collapsed")).toBeTruthy();

    // Right-click the image node's take → Save as reference.
    const preview = host.querySelector(".prod-graph-gen-preview-wrap") as HTMLElement;
    expect(preview).toBeTruthy();
    await act(async () => {
      preview.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }));
      await new Promise((r) => setTimeout(r, 0));
    });
    const saveItem = [...document.querySelectorAll<HTMLButtonElement>(".session-context-menu .ctx-item")].find((b) => b.textContent?.includes("Save as reference"));
    expect(saveItem).toBeTruthy();
    await act(async () => { saveItem!.click(); await new Promise((r) => setTimeout(r, 0)); });

    // The shelf opened itself and the new reference tile is highlighted.
    expect(host.querySelector(".prod-graph-shelf.collapsed")).toBeNull();
    const highlighted = host.querySelector(".prod-graph-shelf-item.highlight .prod-graph-shelf-name") as HTMLElement;
    expect(highlighted?.textContent).toBe("@[Saved Ref_00]");

    // The highlight persists (no timer) until the user hovers the tile.
    const highlightedItem = host.querySelector(".prod-graph-shelf-item.highlight") as HTMLElement;
    expect(highlightedItem).toBeTruthy();
    await act(async () => { highlightedItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-shelf-item.highlight")).toBeNull();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
    window.localStorage.clear();
  });

  it("reveals a saved reference that would otherwise sit behind Show more in a long, auto-collapsed group", async () => {
    window.localStorage.clear();
    savedLayouts = [];
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, name: `Ref ${i}`, artwork: "data:image/png;base64,AAAA" }));
    const { root, host } = renderModal({
      refs: many as never,
      shotPatch: { graphImageGens: [{ path: "boards/0001/gen.jpg", prompt: "p", model: "m", at: "2026-01-01T00:00:00.000Z" }] },
      saveRef: () => ({ id: "saved-long", name: "Saved Ref_00", artwork: "cascade-media://p1/references/saved.png" }),
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // The shelf starts collapsed; the 30-ref group auto-collapses past SHELF_PAGE.
    expect(host.querySelector(".prod-graph-shelf.collapsed")).toBeTruthy();

    const preview = host.querySelector(".prod-graph-gen-preview-wrap") as HTMLElement;
    await act(async () => {
      preview.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }));
      await new Promise((r) => setTimeout(r, 0));
    });
    const saveItem = [...document.querySelectorAll<HTMLButtonElement>(".session-context-menu .ctx-item")].find((b) => b.textContent?.includes("Save as reference"));
    await act(async () => { saveItem!.click(); await new Promise((r) => setTimeout(r, 0)); });

    // The saved ref is the last tile — past the default page window — yet it is
    // rendered and highlighted (the group was force-opened for it).
    const highlighted = host.querySelector(".prod-graph-shelf-item.highlight .prod-graph-shelf-name") as HTMLElement;
    expect(highlighted?.textContent).toBe("@[Saved Ref_00]");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
    window.localStorage.clear();
  });
});

describe("node-graph wired reference placement", () => {
  it("shows the node + wire for a video ref piped to the output but never placed/tagged", async () => {
    // The pipe was set outside the canvas (board drop / programmatic), so the
    // stored graph carries ref node + e-ref-out wire and the shot resolves
    // the clip — but the ref has no saved layout position and no prompt tag.
    // Its canvas node must still render or React Flow drops the wire.
    lastGraph = null;
    const refs = [
      ...REFS,
      { id: "rv", name: "Clip", artwork: "", media: "video", mediaPath: "references/clip.mp4" },
    ] as unknown as typeof REFS;
    const graph = {
      version: 1,
      migrated: true,
      nodes: [
        { id: "ref:rv", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Clip" } },
        { id: "composer", kind: "composer", pos: { x: 300, y: 0 } },
        { id: "style", kind: "style", pos: { x: 300, y: 200 } },
        { id: "brand", kind: "brand", pos: { x: 300, y: 320 } },
        { id: "output", kind: "output", pos: { x: 900, y: 0 } },
        { id: "imagegen", kind: "imagegen", pos: { x: 600, y: 0 } },
      ],
      edges: [
        { id: "e-ref-out", from: { node: "ref:rv", port: "out" }, to: { node: "output", port: "in-out" } },
      ],
    };
    const { root, host } = renderModal({
      refs,
      shotPatch: {
        graphOutputSource: "ref",
        graphOutputRefId: "rv",
        videoPath: "references/clip.mp4",
        graph,
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const refNames = [...host.querySelectorAll<HTMLInputElement>(".prod-graph-node.prod-graph-ref input.prod-ref-edit-name")].map((i) => i.value);
    expect(refNames).toContain("Clip");
    // (React Flow renders an edge iff both endpoint nodes exist; jsdom never
    // measures nodes, so assert the two preconditions instead: the node
    // above + the e-ref-out wire still in the graph the modal persists.)
    expect((lastGraph as { edges: Array<{ id: string }> } | null)?.edges.map((e) => e.id)).toContain("e-ref-out");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("heals a stored graph whose e-ref-out wire was lost while the pipe fields remain", async () => {
    // Older/raced save: graphOutputSource/RefId still name the clip (the shot
    // keeps playing it) but the stored graph has neither the ref node nor the
    // wire. Opening the graph must restore both.
    lastGraph = null;
    const refs = [
      ...REFS,
      { id: "rv", name: "Clip", artwork: "", media: "video", mediaPath: "references/clip.mp4" },
    ] as unknown as typeof REFS;
    const graph = {
      version: 1,
      migrated: true,
      nodes: [
        { id: "composer", kind: "composer", pos: { x: 300, y: 0 } },
        { id: "style", kind: "style", pos: { x: 300, y: 200 } },
        { id: "brand", kind: "brand", pos: { x: 300, y: 320 } },
        { id: "output", kind: "output", pos: { x: 900, y: 0 } },
        { id: "imagegen", kind: "imagegen", pos: { x: 600, y: 0 } },
      ],
      edges: [],
    };
    const { root, host } = renderModal({
      refs,
      shotPatch: {
        graphOutputSource: "ref",
        graphOutputRefId: "rv",
        videoPath: "references/clip.mp4",
        graph,
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect((lastGraph as { edges: Array<{ id: string }> } | null)?.edges.map((e) => e.id)).toContain("e-ref-out");
    const refNames = [...host.querySelectorAll<HTMLInputElement>(".prod-graph-node.prod-graph-ref input.prod-ref-edit-name")].map((i) => i.value);
    expect(refNames).toContain("Clip");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("camera-grid node (Spec 04)", () => {
  it("renders the sheet thumbnail and opens the panel editor", async () => {
    savedLayouts = [];
    const { root, host } = renderModal({ shotPatch: { graphCameraGrid: { cols: 4, rows: 4, sheetPath: "references/grids/g.png" } } });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelector(".prod-graph-node.prod-graph-camera")).toBeTruthy();
    // The node itself shows a clickable thumbnail (no marquee/export controls).
    const thumb = host.querySelector<HTMLButtonElement>(".prod-graph-camera-thumb");
    expect(thumb).toBeTruthy();
    expect(host.querySelector(".prod-camera-editor")).toBeFalsy();

    // Clicking it opens the full-res editor with the 16 panel overlays.
    await act(async () => { thumb!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-camera-editor")).toBeTruthy();
    expect(host.querySelectorAll(".prod-camera-editor .prod-graph-camera-panel").length).toBe(16);
    // Nothing selected yet, so Export is disabled; the inset slider is present.
    const exportBtn = [...host.querySelectorAll<HTMLButtonElement>(".prod-camera-editor .prod-btn")].find((b) => b.textContent?.startsWith("Export"));
    expect(exportBtn?.disabled).toBe(true);
    expect(host.querySelector(".prod-camera-editor-inset input[type=range]")).toBeTruthy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });

  it("adds the tool by drag when unused (empty state)", async () => {
    savedLayouts = [];
    const { root, host } = renderModal();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".prod-graph-node.prod-graph-camera")).toBeFalsy();

    dropOnCanvas(host, "application/x-cascade-tool", "cameraGrid");
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(host.querySelector(".prod-graph-node.prod-graph-camera")).toBeTruthy();
    expect(host.querySelector(".prod-graph-camera-empty")).toBeTruthy();

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("node-graph model selections survive a late model list (canvas pop-out)", () => {
  it("shows the saved video model once the catalog lands after mount", async () => {
    // A popped-out (detached) canvas boots fresh: nodes mount with an empty
    // model list, then listOpenArtModels resolves. The saved pick must show.
    const shotPatch = { graphVideoNodes: [{ id: "vid0", prompt: "move", model: "vm2" }] };
    const { root, host } = renderModal({ shotPatch, videoModels: [] });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const node = host.querySelector(".prod-graph-node.prod-graph-videogen") as HTMLElement;
    expect(node).toBeTruthy();
    expect((node.querySelector("select") as HTMLSelectElement).options.length).toBe(0);

    const models = [
      { id: "vm1", displayName: "VM 1", description: "", imageInput: true, videoInput: true, cost: null },
      { id: "vm2", displayName: "VM 2", description: "", imageInput: true, videoInput: true, cost: null },
    ];
    await act(async () => {
      root.render(createElement(Fragment, null, createElement(Harness, { shotPatch, videoModels: models }), createElement(ConfirmHost)));
      await new Promise((r) => setTimeout(r, 0));
    });
    const select = host.querySelector(".prod-graph-node.prod-graph-videogen select") as HTMLSelectElement;
    expect(select.options.length).toBe(2);
    expect(select.value).toBe("vm2");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});

describe("prompt nodes plug into any prompt input", () => {
  it("wires the composer into the video node's prompt input, replacing the paired wire", async () => {
    lastGraph = null;
    const hadEfp = "elementFromPoint" in document;
    const origEfp = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
    const { root, host } = renderModal({ shotPatch: { graphVideoNodes: [{ id: "vid0", prompt: "Drift" }] } });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const source = host.querySelector('[data-id="composer"] .react-flow__handle.react-flow__handle-right') as HTMLElement | null;
    const target = host.querySelector('[data-id="videogen"] .react-flow__handle[data-handleid="in-prompt"]') as HTMLElement | null;
    expect(source).toBeTruthy();
    expect(target).toBeTruthy();
    await act(async () => {
      source!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
      target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
      await new Promise((r) => setTimeout(r, 0));
    });
    const edges = (lastGraph as unknown as { edges: Array<{ id: string; from: { node: string }; to: { node: string; port: string } }> } | null)?.edges ?? [];
    const into = edges.filter((e) => e.to.node === "videogen" && e.to.port === "in-prompt");
    expect(into.map((e) => e.from.node)).toEqual(["composer"]);
    if (hadEfp) (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = origEfp;
    else delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    expect(edges.map((e) => e.id)).toContain("e-composer-videogen-prompt");

    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});
