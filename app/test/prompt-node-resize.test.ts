/**
 * Feature #71: prompt nodes are resizable in width and height.
 *
 *  - the limits, and which sizes count as chosen (a measured size never does);
 *  - a resize drag read from React Flow's node changes: nothing saved while
 *    the pointer is down, one save on release;
 *  - in the real node view (the whole `NodeGraphModal` under jsdom): dragging
 *    the corner grip sizes the node, saves its size ONCE as its own document
 *    step into `GraphLayout.sizes`, and never touches the prompt; a saved size
 *    is what the node opens with; a node with none opens at its default; an
 *    undo/redo of the layout takes the size away and puts it back;
 *  - the stylesheet rules the wrapping and the inner scroll rest on (jsdom
 *    lays nothing out: the built-app check `scripts/node-view-verify.mjs`
 *    measures the real thing).
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { NodeGraphModal } from "../src/renderer/src/components/NodeGraphModal.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";
import {
  PROMPT_CONTENT_MIN_HEIGHT, PROMPT_NODE_MAX_HEIGHT, PROMPT_NODE_MAX_WIDTH, PROMPT_NODE_MIN_HEIGHT, PROMPT_NODE_MIN_WIDTH,
  clampPromptNodeSize, explicitNodeSize, promptNodeMinHeight, promptNodeSizeStyle, trackResizeDrag, withExplicitSize, withoutExplicitSize,
} from "../src/renderer/src/components/graph/prompt-size.js";
import { mergeGraphLayoutPatch } from "../src/shared/graph/layout.js";
import { createDocumentHistory, type HistoryCommitMeta } from "../src/shared/production-history.js";
import type { GraphLayout, GraphLayoutPatch } from "../src/shared/ipc.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const gWin = (globalThis as any).window as Record<string, unknown>;
gWin.cascade = { boardThumbnail: async () => null, videoModelOptions: async () => null };
gWin.confirm = () => false;

describe("prompt-node size limits", () => {
  it("clamps a size to the limits, in whole pixels", () => {
    expect(clampPromptNodeSize({ width: 412.4, height: 333.6 })).toEqual({ width: 412, height: 334 });
    expect(clampPromptNodeSize({ width: 10, height: 10 })).toEqual({ width: PROMPT_NODE_MIN_WIDTH, height: PROMPT_NODE_MIN_HEIGHT });
    expect(clampPromptNodeSize({ width: 99999, height: 99999 })).toEqual({ width: PROMPT_NODE_MAX_WIDTH, height: PROMPT_NODE_MAX_HEIGHT });
    // A node whose Style and Brand boxes need more room has a higher floor.
    expect(clampPromptNodeSize({ width: 400, height: 250 }, 380)).toEqual({ width: 400, height: 380 });
  });

  it("the least height is everything but the Content box, plus the Content box at its minimum", () => {
    expect(promptNodeMinHeight(300)).toBe(300 + PROMPT_CONTENT_MIN_HEIGHT);
    expect(promptNodeMinHeight(40)).toBe(PROMPT_NODE_MIN_HEIGHT); // never under the floor
    expect(promptNodeMinHeight(0)).toBe(PROMPT_NODE_MIN_HEIGHT); // not measured (jsdom, hidden)
    expect(promptNodeMinHeight(Number.NaN)).toBe(PROMPT_NODE_MIN_HEIGHT);
    expect(promptNodeMinHeight(99999)).toBe(PROMPT_NODE_MAX_HEIGHT);
  });

  it("a saved size becomes the node's style; no saved size means the default", () => {
    const layout: GraphLayout = { sizes: { composer: { width: 520, height: 410 }, "videoprompt:vid1": { width: 5, height: 5 } } };
    expect(promptNodeSizeStyle(layout, "composer")).toEqual({ width: 520, height: 410 });
    expect(promptNodeSizeStyle(layout, "videoprompt:vid1")).toEqual({ width: PROMPT_NODE_MIN_WIDTH, height: PROMPT_NODE_MIN_HEIGHT });
    expect(promptNodeSizeStyle(layout, "editprompt:edit0")).toBeUndefined();
    expect(promptNodeSizeStyle(undefined, "composer")).toBeUndefined();
    expect(promptNodeSizeStyle({ positions: { composer: { x: 1, y: 2 } } }, "composer")).toBeUndefined();
  });

  it("only a GIVEN size counts as chosen: a measured one never does", () => {
    expect(explicitNodeSize({ measured: { width: 360, height: 300 } } as never)).toBeNull();
    expect(explicitNodeSize({ width: 500.4, height: 400 })).toEqual({ width: 500, height: 400 });
    expect(explicitNodeSize({ style: { width: 420, height: 380 } })).toEqual({ width: 420, height: 380 });
    expect(explicitNodeSize({ style: { width: 420 } })).toBeNull();
    const sized = withExplicitSize({ id: "composer", data: { value: "x" } } as { id: string; data: unknown; width?: number; height?: number; style?: unknown }, { width: 500, height: 400 });
    expect(explicitNodeSize(sized)).toEqual({ width: 500, height: 400 });
    const bare = withoutExplicitSize({ ...sized, style: { ...(sized.style as object), opacity: 1 } });
    expect(explicitNodeSize(bare)).toBeNull();
    expect(bare.style).toEqual({ opacity: 1 });
    expect((bare as { data: unknown }).data).toEqual({ value: "x" });
  });
});

describe("a resize drag, read from node changes", () => {
  const isPrompt = (id: string) => id === "composer" || id.startsWith("videoprompt");
  const tick = (id: string) => ({ type: "dimensions", id, resizing: true });
  const end = (id: string) => ({ type: "dimensions", id, resizing: false });
  const measure = (id: string) => ({ type: "dimensions", id });

  it("dragging while the pointer is down, ended on release, idle otherwise", () => {
    const active = new Set<string>();
    expect(trackResizeDrag(active, [measure("composer")], isPrompt)).toBe("idle");
    expect(trackResizeDrag(active, [tick("composer")], isPrompt)).toBe("dragging");
    // A re-measure (the node reflowing under the drag) and an edge resize that
    // also moves the node are still the same drag.
    expect(trackResizeDrag(active, [measure("composer")], isPrompt)).toBe("dragging");
    expect(trackResizeDrag(active, [{ type: "position", id: "composer" }, tick("composer")], isPrompt)).toBe("dragging");
    expect(trackResizeDrag(active, [end("composer")], isPrompt)).toBe("ended");
    expect(active.size).toBe(0);
    expect(trackResizeDrag(active, [measure("composer")], isPrompt)).toBe("idle");
  });

  it("other nodes' resizes are not tracked, and a deleted node cannot hold a drag open", () => {
    const active = new Set<string>();
    expect(trackResizeDrag(active, [tick("output")], isPrompt)).toBe("idle");
    expect(trackResizeDrag(active, [end("output")], isPrompt)).toBe("idle");
    expect(trackResizeDrag(active, [end("composer")], isPrompt)).toBe("idle"); // a release with no drag before it
    expect(trackResizeDrag(active, [tick("videoprompt:vid1")], isPrompt)).toBe("dragging");
    expect(trackResizeDrag(active, [{ type: "remove", id: "videoprompt:vid1" }], isPrompt)).toBe("idle");
  });

  it("one save on release is one undo step; a save per pointer move would not be", () => {
    type Doc = { prompt: string; layout: GraphLayout };
    const key: HistoryCommitMeta = { coalesceKey: "graph:s1", coalesceMs: 1200 };
    const size = (w: number, h: number): Doc => ({ prompt: "A hero", layout: { sizes: { composer: { width: w, height: h } } } });
    const before: Doc = { prompt: "A hero", layout: {} };
    // As built: the drag's one save, forced to be its own step, then the
    // re-measure save that follows it (same document: no step).
    const h = createDocumentHistory<Doc>();
    h.record(before, key, 0);
    h.record(size(500, 400), { ...key, forceStep: true }, 5000);
    h.record(size(500, 400), key, 5050);
    expect(h.size).toBe(1);
    expect(h.peekUndo()).toEqual(before);
    // Had every pointer move saved (a slow drag: the moves 1.3 s apart), the
    // same drag would have left three steps.
    const naive = createDocumentHistory<Doc>();
    naive.record(before, key, 0);
    naive.record(size(400, 300), key, 5000);
    naive.record(size(450, 350), key, 6300);
    naive.record(size(500, 400), key, 7600);
    expect(naive.size).toBe(3);
  });
});

describe("the size is layout state", () => {
  it("folds into GraphLayout.sizes per node, survives a reload, and goes with a deleted node", () => {
    const start: GraphLayout = { positions: { composer: { x: 0, y: 0 } }, sizes: { output: { width: 300, height: 240 } } };
    const afterComposer = mergeGraphLayoutPatch(start, { sizes: { composer: { width: 520, height: 410 } } });
    const afterVideo = mergeGraphLayoutPatch(afterComposer, { sizes: { "videoprompt:vid1": { width: 400, height: 300 } } });
    expect(afterVideo.sizes).toEqual({ output: { width: 300, height: 240 }, composer: { width: 520, height: 410 }, "videoprompt:vid1": { width: 400, height: 300 } });
    const reloaded = JSON.parse(JSON.stringify(afterVideo)) as GraphLayout;
    expect(promptNodeSizeStyle(reloaded, "composer")).toEqual({ width: 520, height: 410 });
    expect(promptNodeSizeStyle(reloaded, "videoprompt:vid1")).toEqual({ width: 400, height: 300 });
    const afterDelete = mergeGraphLayoutPatch(reloaded, { remove: ["videoprompt:vid1", "videogen:vid1"] });
    expect(promptNodeSizeStyle(afterDelete, "videoprompt:vid1")).toBeUndefined();
    expect(promptNodeSizeStyle(afterDelete, "composer")).toEqual({ width: 520, height: 410 });
  });
});

/* ---------- the real node view ---------- */

const PROMPT = "A hero walks through the valley.\n\nSecond paragraph, with  two spaces and a path: C:\\Users\\studio\\very\\long\\unbroken\\path\\to\\a\\file-name-that-keeps-going.png\nhttps://example.com/a/really/long/url/that/has/no/spaces/at/all/and/keeps/going/and/going @[Hero] end.";
const REFS = [{ id: "r1", name: "Hero", artwork: "data:image/png;base64,AAAA" }];

interface Save { patch: GraphLayoutPatch; meta?: HistoryCommitMeta }
let saves: Save[] = [];
let promptChanges: string[] = [];
let setLayoutFromTest: ((layout: GraphLayout | undefined) => void) | null = null;

function Harness({ layout: initial }: { layout?: GraphLayout }) {
  const [layout, setLayout] = useState<GraphLayout | undefined>(initial);
  const [tick, setTick] = useState(0);
  // An undo/redo from the host: the restored layout arrives, then the tick.
  setLayoutFromTest = (next) => { setLayout(next); setTick((n) => n + 1); };
  const shot = { id: "s1", number: 1, prompt: PROMPT, promptManual: true, includeBrandIdentity: false, artwork: "boards/0001.jpg", graphLayout: layout, graphVideoNodes: [{ id: "vid0", prompt: "Drift" }] };
  return createElement(NodeGraphModal, {
    prod: { meta: { id: "p1", name: "T" }, currentStep: 3, openArt: { model: "auto", resolution: "1k" }, styles: [], brand: { colors: [], font: "" }, characters: [], products: [], references: REFS, referenceCategories: [], scenes: [{ id: "sc1", name: "S", shots: [shot] }] } as never,
    shot: shot as never, bust: 0, prompt: PROMPT, references: REFS as never, styles: [], styleValue: "", includeBrand: false,
    initialLayout: layout, historyRestoreTick: tick,
    onPromptChange: (v: string) => { promptChanges.push(v); }, onStyleChange: () => {}, onToggleBrand: () => {}, onDropFile: () => {}, onStyleDetached: () => {},
    imageModels: [], videoModels: [], defaultImageModel: "auto", defaultImageResolution: "1k",
    onRunImageGen: async () => {}, onRunVideoGen: async () => {}, onRunEditGen: async () => {}, generations: null as never,
    onFetchRows: async () => {}, onStopRow: async () => {}, onAcknowledgeRows: async () => {}, onSelectGraphGen: () => {}, onCycleGraphGen: () => {},
    onGraphField: () => {}, onRenameRef: () => {},
    onPipeImageToVideo: () => {}, onPipeImageToOutput: () => {}, onPipeVideoToOutput: () => {}, onPipeEditToOutput: () => {}, onPipeRefToOutput: () => {},
    onUnpipeImageGen: () => {}, onUnpipeImageToVideo: () => {}, onUnpipeVideoGen: () => {}, onUnpipeEditGen: () => {}, onUnpipeOutput: () => {},
    onSaveLayout: (patch: GraphLayoutPatch, meta?: HistoryCommitMeta) => { saves.push({ patch, meta }); setLayout((prev) => mergeGraphLayoutPatch(prev, patch)); },
    onClose: () => {},
  } as never);
}

let mounted: { root: Root; host: HTMLDivElement } | null = null;
afterEach(async () => {
  if (mounted) { const m = mounted; await act(async () => { m.root.unmount(); }); m.host.remove(); mounted = null; }
  saves = [];
  promptChanges = [];
  setLayoutFromTest = null;
});

async function render(layout?: GraphLayout): Promise<HTMLDivElement> {
  (document as any).elementFromPoint = () => null;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { root, host };
  await act(async () => { root.render(createElement(Fragment, null, createElement(Harness, { layout }), createElement(ConfirmHost))); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

const wrapper = (host: HTMLElement, id: string) => host.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement;
const body = (host: HTMLElement, id: string) => wrapper(host, id).querySelector(".prod-graph-composer") as HTMLElement;
const control = (host: HTMLElement, id: string, where: string) => wrapper(host, id).querySelector(`.react-flow__resize-control.prod-graph-prompt-resize${where}`) as HTMLElement;
const editorText = (host: HTMLElement, id: string) => (wrapper(host, id).querySelector(".prompt-content-editor") as HTMLElement).textContent;
const mouse = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, view: window } as MouseEventInit);
/** Drag a resize control the way the pointer does: down on it, moves and the release on the window. */
async function drag(el: HTMLElement, moves: [number, number][], release = true): Promise<void> {
  await act(async () => { el.dispatchEvent(mouse("mousedown", 0, 0)); });
  for (const [x, y] of moves) await act(async () => { window.dispatchEvent(mouse("mousemove", x, y)); });
  if (release) await act(async () => { window.dispatchEvent(mouse("mouseup", moves[moves.length - 1][0], moves[moves.length - 1][1])); });
}
const sizeSaves = (id: string) => saves.filter((s) => s.patch.sizes?.[id]);

describe("the prompt node view", () => {
  it("every prompt node carries edge and corner controls; an unsized one keeps its default size", async () => {
    const host = await render();
    for (const id of ["composer", "videoprompt"]) {
      expect(wrapper(host, id), id).toBeTruthy();
      const lines = wrapper(host, id).querySelectorAll(".react-flow__resize-control.line.prod-graph-prompt-resize");
      const handles = wrapper(host, id).querySelectorAll(".react-flow__resize-control.handle.prod-graph-prompt-resize");
      expect(lines.length, id).toBe(4); // left, right, top, bottom: one dimension each
      expect(handles.length, id).toBe(4); // the corners: both
      // React Flow never drags the node or pans the canvas from a `nodrag` control.
      for (const c of [...lines, ...handles]) expect(c.classList.contains("nodrag"), id).toBe(true);
      expect(control(host, id, ".handle.bottom.right"), id).toBeTruthy();
      expect(body(host, id).classList.contains("sized"), id).toBe(false);
      expect(wrapper(host, id).style.width, id).toBe("");
      expect(wrapper(host, id).style.height, id).toBe("");
    }
    // The other nodes are as they were: no prompt-node controls.
    expect(wrapper(host, "imagegen").querySelector(".prod-graph-prompt-resize")).toBeNull();
    expect(wrapper(host, "output").querySelector(".prod-graph-prompt-resize")).toBeNull();
  });

  it("dragging the corner grip sizes the node, saves once as one step, and leaves the prompt alone", async () => {
    const host = await render();
    const textBefore = editorText(host, "composer");
    const placedAt = wrapper(host, "composer").style.transform;
    const savedBefore = saves.length;
    // Pointer down and three moves: the node follows, nothing is saved yet.
    await drag(control(host, "composer", ".handle.bottom.right"), [[200, 150], [420, 300], [520, 410]], false);
    expect(wrapper(host, "composer").style.width).toBe("520px");
    expect(wrapper(host, "composer").style.height).toBe("410px");
    expect(body(host, "composer").classList.contains("sized")).toBe(true);
    expect(saves.length).toBe(savedBefore);
    // Release: one save, forced to be its own document step, carrying the size.
    await act(async () => { window.dispatchEvent(mouse("mouseup", 520, 410)); });
    expect(sizeSaves("composer").length).toBe(1);
    expect(sizeSaves("composer")[0].patch.sizes!.composer).toEqual({ width: 520, height: 410 });
    expect(sizeSaves("composer")[0].meta?.forceStep).toBe(true);
    expect(saves.length).toBe(savedBefore + 1);
    // The node was resized, not moved; only the composer was given a size.
    expect(placedAt).toMatch(/^translate\(/);
    expect(wrapper(host, "composer").style.transform).toBe(placedAt);
    expect(sizeSaves("videoprompt").length).toBe(0);
    expect(body(host, "videoprompt").classList.contains("sized")).toBe(false);
    // The prompt: not one character changed, nothing published.
    expect(editorText(host, "composer")).toBe(textBefore);
    expect(promptChanges).toEqual([]);
  });

  it("the resizer holds the limits: no smaller than the minimum, no larger than the maximum", async () => {
    const host = await render();
    // (jsdom measures every node as 0x0, which no real node is: the first drag gives it a size to start from.)
    await drag(control(host, "composer", ".handle.bottom.right"), [[520, 410]]);
    await drag(control(host, "composer", ".handle.bottom.right"), [[60, 40]]);
    expect(wrapper(host, "composer").style.width).toBe("580px");
    expect(wrapper(host, "composer").style.height).toBe("450px");
    await drag(control(host, "composer", ".handle.bottom.right"), [[-2000, -2000]]);
    expect(wrapper(host, "composer").style.width).toBe(`${PROMPT_NODE_MIN_WIDTH}px`);
    expect(wrapper(host, "composer").style.height).toBe(`${PROMPT_NODE_MIN_HEIGHT}px`);
    await drag(control(host, "composer", ".handle.bottom.right"), [[9000, 9000]]);
    expect(wrapper(host, "composer").style.width).toBe(`${PROMPT_NODE_MAX_WIDTH}px`);
    expect(wrapper(host, "composer").style.height).toBe(`${PROMPT_NODE_MAX_HEIGHT}px`);
  });

  it("a saved size is what the node opens with; a prompt node without one opens at its default", async () => {
    const host = await render({ sizes: { composer: { width: 520, height: 410 } } });
    expect(wrapper(host, "composer").style.width).toBe("520px");
    expect(wrapper(host, "composer").style.height).toBe("410px");
    expect(body(host, "composer").classList.contains("sized")).toBe(true);
    expect(wrapper(host, "videoprompt").style.width).toBe("");
    expect(wrapper(host, "videoprompt").style.height).toBe("");
    expect(body(host, "videoprompt").classList.contains("sized")).toBe(false);
    // Opening saved nothing about sizes: the unsized node stays unsized.
    expect(sizeSaves("videoprompt").length).toBe(0);
  });

  it("undo takes the size away again, redo puts it back", async () => {
    const host = await render();
    await drag(control(host, "composer", ".handle.bottom.right"), [[520, 410]]);
    expect(wrapper(host, "composer").style.width).toBe("520px");
    // Undo: the host restores the layout from before the drag.
    await act(async () => { setLayoutFromTest!({}); });
    expect(wrapper(host, "composer").style.width).toBe("");
    expect(wrapper(host, "composer").style.height).toBe("");
    expect(body(host, "composer").classList.contains("sized")).toBe(false);
    // Redo: the layout with the size again.
    await act(async () => { setLayoutFromTest!({ sizes: { composer: { width: 520, height: 410 } } }); });
    expect(wrapper(host, "composer").style.width).toBe("520px");
    expect(wrapper(host, "composer").style.height).toBe("410px");
    expect(body(host, "composer").classList.contains("sized")).toBe(true);
    // Undo to an earlier, different size.
    await act(async () => { setLayoutFromTest!({ sizes: { composer: { width: 400, height: 300 } } }); });
    expect(wrapper(host, "composer").style.width).toBe("400px");
    expect(wrapper(host, "composer").style.height).toBe("300px");
  });
});

describe("wrapping and scrolling rest on these rules", () => {
  const css = readFileSync(resolve(__dirname, "../src/renderer/src/styles.css"), "utf8");
  const rule = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };

  it("the text wraps to the box (drawn, never stored) and long runs break at its edge", () => {
    expect(rule("\n.prompt-content-editor")).toMatch(/white-space:\s*pre-wrap/);
    expect(rule("\n.prompt-content-editor")).toMatch(/overflow-y:\s*auto/);
    expect(css).toMatch(/\.prod-graph-composer \.prompt-content-editor \{ overflow-wrap: anywhere; overflow-x: hidden; \}/);
    expect(rule("\n.prod-graph-composer .prompt-tag-chip")).toMatch(/max-width:\s*100%.*white-space:\s*normal.*overflow-wrap:\s*anywhere/s);
  });

  it("a sized node fills its size and its Content box takes the rest and scrolls", () => {
    const node = rule("\n.prod-graph-composer.sized");
    expect(node).toMatch(/width:\s*100%/);
    expect(node).toMatch(/height:\s*100%/);
    expect(node).toMatch(/flex-direction:\s*column/);
    const box = rule("\n.prod-graph-composer.sized .prompt-content-editor");
    expect(box).toMatch(/flex:\s*1 1 0/);
    expect(box).toMatch(new RegExp(`min-height:\\s*${PROMPT_CONTENT_MIN_HEIGHT}px`));
  });

  it("the corner a node's delete × sits on offers no resize handle beneath it", () => {
    // A press there lands on the ×: a hidden handle under it would be a
    // resize the user can never reach and a delete they did not mean.
    expect(rule("\n.react-flow__node:has(.prod-graph-node-del) > .prod-graph-prompt-resize.react-flow__resize-control.handle.top.right")).toMatch(/display:\s*none/);
  });
});
