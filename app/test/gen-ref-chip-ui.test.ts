/**
 * Bug #46 in the node view itself: plugging an image generator's output
 * straight into a prompt creates a reference chip at once.
 *
 * - Into the image prompt (composer): the take is saved as a reference and
 *   wired, and its chip is written into the prompt (it used to be wired with
 *   no chip: the new reference's name was looked up before the host had
 *   passed it down).
 * - Into a video prompt: the generator is wired directly (no saved
 *   reference) and its chip, `@[Image node frame]`, is written into the
 *   prompt; reconnecting adds no second chip.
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
];

type Edge = { id: string; from: { node: string; port: string }; to: { node: string; port: string } };
let lastPrompt: string | null = null;
let lastGraph: { edges: Edge[] } | null = null;
let shotPatches: Record<string, unknown>[] = [];

function Harness({ initial, shotPatch, saveRef }: { initial: string; shotPatch?: Record<string, unknown>; saveRef?: () => { id: string; name: string; artwork: string } }) {
  const [prompt, setPrompt] = useState(initial);
  const [refsState, setRefsState] = useState(REFS);
  const [shotState, setShotState] = useState<Record<string, unknown>>({});
  const shot = { id: "s1", number: 1, prompt, promptManual: true, includeBrandIdentity: false, artwork: "boards/0001.jpg", ...shotPatch, ...shotState };
  return createElement(NodeGraphModal, {
    prod: { meta: { id: "p1", name: "T" }, currentStep: 3, openArt: { model: "auto", resolution: "1k" }, styles: [], brand: { colors: [], font: "" }, characters: [], products: [], references: refsState, referenceCategories: [], scenes: [{ id: "sc1", name: "S", shots: [shot] }] } as never,
    shot: shot as never, bust: 0, prompt, references: refsState as never, styles: [], styleValue: "", includeBrand: false,
    onPromptChange: (v: string) => { lastPrompt = v; setPrompt(v); }, onStyleChange: () => {}, onToggleBrand: () => {}, onDropFile: () => {}, onStyleDetached: () => {},
    imageModels: [], videoModels: [], defaultImageModel: "auto", defaultImageResolution: "1k",
    onRunImageGen: async () => {}, onRunVideoGen: async () => {}, onRunEditGen: async () => {}, generations: null as never,
    onFetchRows: async () => {}, onStopRow: async () => {}, onAcknowledgeRows: async () => {}, onSelectGraphGen: () => {}, onCycleGraphGen: () => {},
    onGraphField: (patch: Record<string, unknown>) => { if (patch.graph) lastGraph = patch.graph as never; shotPatches.push(patch); setShotState((prev) => ({ ...prev, ...patch })); },
    onRenameRef: () => {},
    // Like the workspace: main saves the take, and the new reference reaches
    // the canvas only on the host's next render.
    onSaveGenerationAsReference: async () => { const ref = saveRef?.() ?? null; if (ref) setRefsState((prev) => [...prev, ref]); return ref as never; },
    onPipeImageToVideo: () => {}, onPipeImageToOutput: () => {}, onPipeVideoToOutput: () => {}, onPipeEditToOutput: () => {}, onPipeRefToOutput: () => {},
    onUnpipeImageGen: () => {}, onUnpipeImageToVideo: () => {}, onUnpipeVideoGen: () => {}, onUnpipeEditGen: () => {}, onUnpipeOutput: () => {},
    onSaveLayout: () => {}, onClose: () => {},
  } as never);
}

let mounted: { root: Root; host: HTMLDivElement } | null = null;
afterEach(async () => {
  if (mounted) { const m = mounted; await act(async () => { m.root.unmount(); }); m.host.remove(); mounted = null; }
  lastPrompt = null;
  lastGraph = null;
  shotPatches = [];
});

async function render(opts: { initial: string; shotPatch?: Record<string, unknown>; saveRef?: () => { id: string; name: string; artwork: string } }) {
  (document as any).elementFromPoint = () => null;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { root, host };
  await act(async () => { root.render(createElement(Fragment, null, createElement(Harness, opts), createElement(ConfirmHost))); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

function dropTool(host: HTMLElement, tool: string): void {
  const canvas = host.querySelector(".prod-graph-canvas") as HTMLElement;
  const ev = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer: DataTransfer };
  ev.dataTransfer = { types: ["application/x-cascade-tool"], getData: (t: string) => (t === "application/x-cascade-tool" ? tool : ""), files: [] } as unknown as DataTransfer;
  canvas.dispatchEvent(ev);
}

async function clickConnect(source: HTMLElement, target: HTMLElement) {
  await act(async () => {
    source.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 }));
    await new Promise((r) => setTimeout(r, 20));
  });
}

const IMAGE_TAKE = { graphImageGens: [{ path: "boards/0001/gen.jpg", prompt: "p", model: "m", at: "2026-01-01T00:00:00.000Z" }] };
const refWiresInto = (target: string) =>
  (lastGraph?.edges ?? []).filter((e) => e.to.node === target && /^in-ref-\d+$/.test(e.to.port)).map((e) => [e.from.node, e.to.port]);
const chipsIn = (host: HTMLElement, nodeClass: string) =>
  [...host.querySelectorAll(`.react-flow__node-${nodeClass} .prompt-tag-chip`)].map((c) => c.textContent);

describe("Bug #46 in the node view: a generator plugged into a prompt gets a chip", () => {
  it("into the image prompt: the saved take is wired AND its chip is written", async () => {
    const host = await render({
      initial: "A cat on a roof",
      shotPatch: IMAGE_TAKE,
      saveRef: () => ({ id: "saved1", name: "Image", artwork: "cascade-media://p1/references/saved.png" }),
    });
    const src = host.querySelector(".react-flow__node-imagegen .react-flow__handle.source") as HTMLElement;
    const open = host.querySelector('.react-flow__node-composer .react-flow__handle[data-handleid="in-ref-open"]') as HTMLElement;
    await clickConnect(src, open);
    expect(refWiresInto("composer")).toEqual([["ref:saved1", "in-ref-0"]]);
    expect(lastPrompt).toBe("A cat on a roof\n\n@[Image]");
    expect(chipsIn(host, "composer")).toEqual(["@[Image]"]);
  });

  it("into a video prompt: wired directly, its chip appears at once, and a reconnect adds no second chip", async () => {
    const host = await render({ initial: "A cat", shotPatch: IMAGE_TAKE });
    await act(async () => { dropTool(host, "video"); await new Promise((r) => setTimeout(r, 0)); });
    const src = () => host.querySelector(".react-flow__node-imagegen .react-flow__handle.source") as HTMLElement;
    const open = () => host.querySelector('.react-flow__node-videoprompt .react-flow__handle[data-handleid="in-ref-open"]') as HTMLElement;
    await clickConnect(src(), open());
    const vid0 = () => ([...shotPatches].reverse().find((p) => p.graphVideoNodes)?.graphVideoNodes as Array<{ id: string; prompt?: string; refIds?: string[] }>)?.find((n) => n.id === "vid0");
    expect(refWiresInto("videoprompt")).toEqual([["imagegen", "in-ref-0"]]);
    expect(vid0()?.refIds).toEqual(["imagegen"]);
    expect(vid0()?.prompt).toMatch(/@\[Image node frame\]$/);
    expect(chipsIn(host, "videoprompt")).toEqual(["@[Image node frame]"]);
    // Plugging it in again (the open socket) changes nothing.
    await clickConnect(src(), open());
    expect(refWiresInto("videoprompt")).toEqual([["imagegen", "in-ref-0"]]);
    expect(chipsIn(host, "videoprompt")).toEqual(["@[Image node frame]"]);
    // The chip is not a missing reference: no placeholder node appears for it.
    expect(host.querySelector('.react-flow__node[data-id^="ref:missing-"]')).toBeNull();
  });
});
