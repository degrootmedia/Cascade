/**
 * Bug #45 in the node view itself: a prompt node's reference sockets keep
 * each chip's place. A chip removed in the storyboard prompt (or in the node
 * view's text) leaves an "Empty" socket where it was, the remaining wires stay
 * on their sockets after a reopen, and dropping a reference onto the empty
 * socket fills only that place.
 */
import { describe, it, expect, afterEach } from "vitest";
import { createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { NodeGraphModal } from "../src/renderer/src/components/NodeGraphModal.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
const gWin = (globalThis as any).window as Record<string, unknown>;
gWin.cascade = { boardThumbnail: async () => null, videoModelOptions: async () => null };
gWin.confirm = () => false;

const REFS = [
  { id: "r1", name: "Hero", artwork: "data:image/png;base64,AAAA" },
  { id: "r2", name: "Villain", artwork: "data:image/png;base64,BBBB" },
  { id: "r3", name: "Potion", artwork: "data:image/png;base64,CCCC" },
];

type Edge = { id: string; from: { node: string; port: string }; to: { node: string; port: string } };
const refEdge = (rid: string, i: number): Edge => ({ id: `e-ref:${rid}-composer-${i}`, from: { node: `ref:${rid}`, port: "out" }, to: { node: "composer", port: `in-ref-${i}` } });

/** The composer wired to Hero, Villain, Potion on places 1, 2, 3 (as saved before a removal). */
function savedGraph(edges: Edge[]) {
  return {
    version: 1,
    migrated: true,
    nodes: [
      { id: "composer", kind: "composer", pos: { x: 0, y: 0 } },
      { id: "imagegen", kind: "imagegen", pos: { x: 0, y: 0 } },
      { id: "output", kind: "output", pos: { x: 0, y: 0 } },
      { id: "ref:r1", kind: "ref", pos: { x: 0, y: 0 } },
      { id: "ref:r2", kind: "ref", pos: { x: 0, y: 0 } },
      { id: "ref:r3", kind: "ref", pos: { x: 0, y: 0 } },
    ],
    edges: [{ id: "e-cmp-img", from: { node: "composer", port: "out" }, to: { node: "imagegen", port: "in-prompt" } }, ...edges],
  };
}

let lastPrompt: string | null = null;
let lastGraph: { edges: Edge[] } | null = null;

function Harness({ initial, graph }: { initial: string; graph: unknown }) {
  const [prompt, setPrompt] = useState(initial);
  const [shotState, setShotState] = useState<Record<string, unknown>>({});
  const shot = { id: "s1", number: 1, prompt, promptManual: true, includeBrandIdentity: false, artwork: "boards/0001.jpg", graph, ...shotState };
  return createElement(NodeGraphModal, {
    prod: { meta: { id: "p1", name: "T" }, currentStep: 3, openArt: { model: "auto", resolution: "1k" }, styles: [], brand: { colors: [], font: "" }, characters: [], products: [], references: [], referenceCategories: [], scenes: [{ id: "sc1", name: "S", shots: [shot] }] } as never,
    shot: shot as never, bust: 0, prompt, references: REFS as never, styles: [], styleValue: "", includeBrand: false,
    onPromptChange: (v: string) => { lastPrompt = v; setPrompt(v); }, onStyleChange: () => {}, onToggleBrand: () => {}, onDropFile: () => {}, onStyleDetached: () => {},
    imageModels: [], videoModels: [], defaultImageModel: "auto", defaultImageResolution: "1k",
    onRunImageGen: async () => {}, onRunVideoGen: async () => {}, onRunEditGen: async () => {}, generations: null as never,
    onFetchRows: async () => {}, onStopRow: async () => {}, onAcknowledgeRows: async () => {}, onSelectGraphGen: () => {}, onCycleGraphGen: () => {},
    onGraphField: (patch: Record<string, unknown>) => { if (patch.graph) lastGraph = patch.graph as never; setShotState((prev) => ({ ...prev, ...patch })); },
    onRenameRef: () => {}, onSaveGenerationAsReference: async () => null,
    onPipeImageToVideo: () => {}, onPipeImageToOutput: () => {}, onPipeVideoToOutput: () => {}, onPipeEditToOutput: () => {}, onPipeRefToOutput: () => {},
    onUnpipeImageGen: () => {}, onUnpipeImageToVideo: () => {}, onUnpipeVideoGen: () => {}, onUnpipeEditGen: () => {}, onUnpipeOutput: () => {},
    onSaveLayout: () => {}, onClose: () => {},
    // Hero's node stays on the canvas where the person left it.
    initialLayout: { positions: { "ref:r1": { x: 40, y: 40 } } },
  } as never);
}

let mounted: { root: Root; host: HTMLDivElement } | null = null;
afterEach(async () => {
  if (mounted) { const m = mounted; await act(async () => { m.root.unmount(); }); m.host.remove(); mounted = null; }
  lastPrompt = null;
  lastGraph = null;
});

async function render(initial: string, graph: unknown) {
  (document as any).elementFromPoint = () => null;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { root, host };
  await act(async () => { root.render(createElement(Fragment, null, createElement(Harness, { initial, graph }), createElement(ConfirmHost))); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

/** The composer's reference sockets, top to bottom: [handle id, label, empty?]. */
function composerSockets(host: HTMLElement): [string, string, boolean][] {
  const node = host.querySelector(".react-flow__node-composer") as HTMLElement;
  const handles = [...node.querySelectorAll(".react-flow__handle")].filter((h) => /^in-ref-\d+$/.test(h.getAttribute("data-handleid") ?? ""));
  const labels = [...node.querySelectorAll(".prod-graph-socket-label.ref")].map((l) => l.textContent ?? "");
  return handles.map((h, i) => [h.getAttribute("data-handleid")!, labels[i] ?? "", h.classList.contains("empty")]);
}

const placesOf = (g: { edges: Edge[] } | null) =>
  Object.fromEntries((g?.edges ?? []).filter((e) => e.to.node === "composer" && /^in-ref-/.test(e.to.port)).map((e) => [e.to.port, e.from.node]));

async function clickConnect(source: HTMLElement, target: HTMLElement) {
  await act(async () => {
    source.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("Bug #45 in the node view: reference sockets keep each chip's place", () => {
  it("a chip removed in the storyboard prompt leaves its socket empty; the others stay on places 2 and 3", async () => {
    // Hero's chip was deleted in the storyboard (classic) prompt; the saved
    // graph still has the three wires from before.
    const host = await render(
      "is the hero. @[Villain] is the villain. @[Potion] is the backdrop.",
      savedGraph([refEdge("r1", 0), refEdge("r2", 1), refEdge("r3", 2)])
    );
    // The open-time heal drops Hero's wire and leaves its place empty.
    expect(placesOf(lastGraph)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
    expect(composerSockets(host)).toEqual([
      ["in-ref-0", "Empty", true],
      ["in-ref-1", "Reference", false],
      ["in-ref-2", "Reference", false],
    ]);
  });

  it("the empty place survives reopening the project", async () => {
    const saved = savedGraph([refEdge("r2", 1), refEdge("r3", 2)]);
    const host = await render("is the hero. @[Villain] is the villain. @[Potion] is the backdrop.", saved);
    // The open-time pass moves no wire (whether or not it re-saves the graph).
    expect(placesOf(lastGraph ?? saved)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
    expect(composerSockets(host).map(([id, label]) => [id, label])).toEqual([
      ["in-ref-0", "Empty"],
      ["in-ref-1", "Reference"],
      ["in-ref-2", "Reference"],
    ]);
  });

  it("dropping a reference onto the empty socket fills that place only; no chip moves or changes words", async () => {
    const host = await render(
      "is the hero. @[Villain] is the villain. @[Potion] is the backdrop.",
      savedGraph([refEdge("r2", 1), refEdge("r3", 2)])
    );
    const src = host.querySelector('.react-flow__node[data-id="ref:r1"] .react-flow__handle.source') as HTMLElement;
    const empty = host.querySelector('.react-flow__node-composer .react-flow__handle[data-handleid="in-ref-0"]') as HTMLElement;
    expect(src).toBeTruthy();
    expect(empty).toBeTruthy();
    await clickConnect(src, empty);
    expect(placesOf(lastGraph)).toEqual({ "in-ref-0": "ref:r1", "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
    // The remaining chips keep their words; Hero's chip is added.
    expect(lastPrompt).toBe("is the hero. @[Villain] is the villain. @[Potion] is the backdrop.\n\n@[Hero]");
    expect(composerSockets(host).map(([id, label]) => [id, label])).toEqual([
      ["in-ref-0", "Reference"],
      ["in-ref-1", "Reference"],
      ["in-ref-2", "Reference"],
    ]);
  });
});
