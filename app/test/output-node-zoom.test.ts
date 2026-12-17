/**
 * Feature #72: the Frame output node carries the magnifier the other media
 * nodes have, in the upper-left corner of its media.
 *
 *  - it is the SAME control (`NodeZoomButton`): its markup on Frame output is
 *    identical to a reference tile's, and every node view uses the component
 *    (no hand-rolled copy can drift);
 *  - present for an image and for a video, absent while nothing is piped in;
 *  - a click asks for the large preview of what the node shows now — the
 *    full-res file, never the node's thumbnail — and of the new media after
 *    the piped media changes;
 *  - in the whole node view, the click opens the shared lightbox (an image, a
 *    video with controls) and changes no wiring, take, layout or generation.
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { ReactFlow, type Node, type NodeTypes } from "@xyflow/react";
import { NodeGraphModal, graphNodeTypes } from "../src/renderer/src/components/NodeGraphModal.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";
import { nodeDataEqual } from "../src/shared/graph/reconcile.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const gWin = (globalThis as any).window as Record<string, unknown>;
gWin.cascade = { boardThumbnail: async () => null, videoModelOptions: async () => null };
gWin.confirm = () => false;

let mounted: { root: Root; host: HTMLDivElement } | null = null;
afterEach(async () => {
  if (mounted) { const m = mounted; await act(async () => { m.root.unmount(); }); m.host.remove(); mounted = null; }
});
async function mount(el: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
  (document as any).elementFromPoint = () => null;
  if (!mounted) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mounted = { root: createRoot(host), host };
  }
  const m = mounted;
  await act(async () => { m.root.render(el); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return m.host;
}

const ZOOM = "button.prod-graph-ref-zoom.prod-graph-gen-zoom";
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); }); };

/* ---------- the node on its own ---------- */

type ZoomCall = [name: string, src: string, kind?: string, rel?: string];
let calls: ZoomCall[] = [];
afterEach(() => { calls = []; });
const onZoom = (...a: ZoomCall) => { calls.push(a); };
const output = (previewUrl: string | null, previewKind: "image" | "video" | null, previewRel?: string): Node => ({
  id: "output", type: "frame", position: { x: 0, y: 0 },
  data: { shotNumber: "0100", previewUrl, previewKind, previewRel, bound: !!previewUrl, ...(previewUrl ? { onZoom } : {}) },
});
const refTile: Node = { id: "ref:r1", type: "ref", position: { x: 0, y: 400 }, data: { name: "Hero", artwork: "cascade-media://p1/references/hero.png", tagged: true, onZoom: () => {} } };
const flow = (nodes: Node[]) => createElement(ReactFlow, { nodes, edges: [], nodeTypes: graphNodeTypes as unknown as NodeTypes, proOptions: { hideAttribution: true } });
const outputNode = (host: HTMLElement) => host.querySelector('.react-flow__node[data-id="output"]') as HTMLElement;

describe("Frame output's magnifier", () => {
  it("is the same control as a reference tile's, in the corner of the media", async () => {
    const host = await mount(flow([output("cascade-media://p1/boards/take.jpg", "image", "boards/take.jpg"), refTile]));
    const mine = outputNode(host).querySelectorAll(ZOOM);
    expect(mine.length).toBe(1);
    const theirs = host.querySelector(`.react-flow__node[data-id="ref:r1"] ${ZOOM}`)!;
    expect(theirs).toBeTruthy();
    // Same element, classes, tooltip and icon: one component renders both.
    expect(mine[0].outerHTML).toBe(theirs.outerHTML);
    expect(mine[0].getAttribute("title")).toBe("View larger");
    // `nodrag`: a press on it never drags the node. It sits in the media's
    // box (which places it), not in the title row or on a socket.
    expect(mine[0].classList.contains("nodrag")).toBe(true);
    expect(mine[0].parentElement!.classList.contains("prod-graph-output-host")).toBe(true);
    expect(mine[0].parentElement!.querySelector("img.prod-graph-output-img")).toBeTruthy();
  });

  it("an image: the click asks for the full-res file, not the node's thumbnail", async () => {
    const host = await mount(flow([output("cascade-media://p1/boards/take.jpg", "image", "boards/take.jpg")]));
    const shown = outputNode(host).querySelector("img.prod-graph-output-img") as HTMLImageElement;
    expect(shown.getAttribute("src")).toContain("thumb="); // the node paints a thumbnail tier
    await click(outputNode(host).querySelector(ZOOM)!);
    expect(calls).toEqual([["Frame output", "cascade-media://p1/boards/take.jpg", "image", "boards/take.jpg"]]);
  });

  it("a video: the same control, asking for the clip as a video", async () => {
    const host = await mount(flow([output("cascade-media://p1/videos/clip.mp4", "video", "videos/clip.mp4")]));
    expect(outputNode(host).querySelectorAll(ZOOM).length).toBe(1);
    await click(outputNode(host).querySelector(ZOOM)!);
    expect(calls).toEqual([["Frame output", "cascade-media://p1/videos/clip.mp4", "video", "videos/clip.mp4"]]);
  });

  it("follows the piped media: after a change the click asks for the new one", async () => {
    let host = await mount(flow([output("cascade-media://p1/boards/old.jpg", "image", "boards/old.jpg")]));
    await click(outputNode(host).querySelector(ZOOM)!);
    host = await mount(flow([output("cascade-media://p1/boards/new.jpg", "image", "boards/new.jpg")]));
    await click(outputNode(host).querySelector(ZOOM)!);
    host = await mount(flow([output("cascade-media://p1/videos/clip.mp4", "video", "videos/clip.mp4")]));
    await click(outputNode(host).querySelector(ZOOM)!);
    expect(calls.map((c) => [c[1], c[2]])).toEqual([
      ["cascade-media://p1/boards/old.jpg", "image"],
      ["cascade-media://p1/boards/new.jpg", "image"],
      ["cascade-media://p1/videos/clip.mp4", "video"],
    ]);
  });

  it("an empty output has no magnifier, and gets it back when media is piped in", async () => {
    let host = await mount(flow([output(null, null)]));
    expect(outputNode(host).querySelector(".prod-graph-output-blank")!.textContent).toBe("No output yet");
    expect(outputNode(host).querySelector(ZOOM)).toBeNull();
    expect(outputNode(host).querySelector("button")).toBeNull();
    host = await mount(flow([output("cascade-media://p1/boards/take.jpg", "image", "boards/take.jpg")]));
    expect(outputNode(host).querySelectorAll(ZOOM).length).toBe(1);
    host = await mount(flow([output(null, null)]));
    expect(outputNode(host).querySelector(ZOOM)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("every node view uses the one component: no hand-rolled copy of the button is left", () => {
    const src = (rel: string) => readFileSync(resolve(__dirname, "../src/renderer/src/components", rel), "utf8");
    const modal = src("NodeGraphModal.tsx");
    const ref = src("graph/ref-node.tsx");
    expect(modal).not.toContain('className="prod-graph-ref-zoom');
    expect(ref).not.toContain('className="prod-graph-ref-zoom');
    // image, video, edit video, edit image, upscale — and Frame output's image and video.
    expect(modal.split("<NodeZoomButton ").length - 1).toBe(7);
    expect(ref.split("<NodeZoomButton ").length - 1).toBe(1);
  });
});

/* ---------- in the whole node view ---------- */

let graphPatches: Record<string, unknown>[] = [];
let layoutSaves = 0;
afterEach(() => { graphPatches = []; layoutSaves = 0; });
const take = (path: string) => ({ path, prompt: "p", model: "m", at: "2026-01-01T00:00:00.000Z" });

function modal(shotPatch: Record<string, unknown>) {
  const shot = { id: "s1", number: 1, prompt: "A cat", promptManual: true, includeBrandIdentity: false, artwork: "boards/0001.jpg", ...shotPatch };
  return createElement(Fragment, null, createElement(NodeGraphModal, {
    prod: { meta: { id: "p1", name: "T" }, currentStep: 3, openArt: { model: "auto", resolution: "1k" }, styles: [], brand: { colors: [], font: "" }, characters: [], products: [], references: [], referenceCategories: [], scenes: [{ id: "sc1", name: "S", shots: [shot] }] } as never,
    shot: shot as never, bust: 0, prompt: "A cat", references: [] as never, styles: [], styleValue: "", includeBrand: false,
    onPromptChange: () => {}, onStyleChange: () => {}, onToggleBrand: () => {}, onDropFile: () => {}, onStyleDetached: () => {},
    imageModels: [], videoModels: [], defaultImageModel: "auto", defaultImageResolution: "1k",
    onRunImageGen: async () => {}, onRunVideoGen: async () => {}, onRunEditGen: async () => {}, generations: null as never,
    onFetchRows: async () => {}, onStopRow: async () => {}, onAcknowledgeRows: async () => {}, onSelectGraphGen: () => {}, onCycleGraphGen: () => {},
    onGraphField: (patch: Record<string, unknown>) => { graphPatches.push(patch); }, onRenameRef: () => {},
    onPipeImageToVideo: () => {}, onPipeImageToOutput: () => {}, onPipeVideoToOutput: () => {}, onPipeEditToOutput: () => {}, onPipeRefToOutput: () => {},
    onUnpipeImageGen: () => {}, onUnpipeImageToVideo: () => {}, onUnpipeVideoGen: () => {}, onUnpipeEditGen: () => {}, onUnpipeOutput: () => {},
    onSaveLayout: () => { layoutSaves++; }, onClose: () => {},
  } as never), createElement(ConfirmHost));
}
const lightbox = () => document.querySelector(".prod-ref-lightbox.prod-graph-lightbox") as HTMLElement | null;
/** The file an element shows (media URLs carry their path percent-encoded). */
const shown = (el: Element) => decodeURIComponent(el.getAttribute("src") ?? "");

describe("the magnifier in the node view", () => {
  it("an image output opens the large preview of the selected take, and changes nothing else", async () => {
    const host = await mount(modal({ graphImageGens: [take("boards/0001/new.jpg"), take("boards/0001/old.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen" }));
    expect(lightbox()).toBeNull();
    const patchesBefore = graphPatches.length;
    const savesBefore = layoutSaves;
    await click(outputNode(host).querySelector(ZOOM)!);
    const box = lightbox()!;
    expect(box).toBeTruthy();
    expect([...box.querySelectorAll("img:not(.cascade-icon)")].some((i) => shown(i).startsWith("cascade-media://p1/boards/0001/new.jpg"))).toBe(true);
    expect(box.querySelector("video")).toBeNull();
    // Looking is not editing: no wiring, take, output or layout write.
    expect(graphPatches.length).toBe(patchesBefore);
    expect(layoutSaves).toBe(savesBefore);
    // The same preview the image node's own magnifier opens (one lightbox).
    await click(box.querySelector(".media-lightbox-close")!);
    expect(lightbox()).toBeNull();
    await click(host.querySelector(`.react-flow__node-imagegen ${ZOOM}`)!);
    expect(lightbox()).toBeTruthy();
  });

  it("a video output opens the same preview as a video, with playback controls", async () => {
    const host = await mount(modal({
      graphImageGens: [take("boards/0001/new.jpg")],
      graphVideoNodes: [{ id: "vid0", prompt: "Drift", gens: [take("videos/0001/clip.mp4")], genIndex: 0 }],
      graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
    }));
    expect(outputNode(host).querySelectorAll(ZOOM).length).toBe(1);
    await click(outputNode(host).querySelector(ZOOM)!);
    const video = lightbox()!.querySelector("video.prod-ref-lightbox-video") as HTMLVideoElement;
    expect(video).toBeTruthy();
    expect(shown(video)).toContain("cascade-media://p1/videos/0001/clip.mp4");
    expect(video.hasAttribute("controls")).toBe(true);
  });

  it("after the piped media changes in the open node view, the preview is the new media (never the old)", async () => {
    // The same mounted modal, re-rendered as the host does when the shot
    // changes: the output's data goes through the canvas's reconcile step.
    const takes = [take("boards/0001/new.jpg"), take("boards/0001/old.jpg")];
    const host = await mount(modal({ graphImageGens: takes, graphImageGenIndex: 0, graphOutputSource: "imagegen" }));
    const previewed = async () => {
      await click(outputNode(host).querySelector(ZOOM)!);
      const box = lightbox()!;
      const srcs = [...box.querySelectorAll("img:not(.cascade-icon)")].map(shown);
      const video = box.querySelector("video");
      await click(box.querySelector(".media-lightbox-close")!);
      return { srcs, video: video ? shown(video) : null };
    };
    expect((await previewed()).srcs.some((s) => s.startsWith("cascade-media://p1/boards/0001/new.jpg"))).toBe(true);
    // Another take is selected.
    await mount(modal({ graphImageGens: takes, graphImageGenIndex: 1, graphOutputSource: "imagegen" }));
    const second = await previewed();
    expect(second.srcs.some((s) => s.startsWith("cascade-media://p1/boards/0001/old.jpg"))).toBe(true);
    expect(second.srcs.some((s) => s.includes("new.jpg"))).toBe(false);
    // A video is piped in instead.
    await mount(modal({
      graphImageGens: takes, graphImageGenIndex: 1,
      graphVideoNodes: [{ id: "vid0", prompt: "Drift", gens: [take("videos/0001/clip.mp4")], genIndex: 0 }],
      graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
    }));
    const third = await previewed();
    expect(third.video).toContain("cascade-media://p1/videos/0001/clip.mp4");
    // Nothing piped in any more: the magnifier is gone.
    await mount(modal({ graphImageGens: takes, graphImageGenIndex: 1 }));
    expect(outputNode(host).querySelector(ZOOM)).toBeNull();
  });

  it("the output's data counts as changed when only the file behind the preview differs", () => {
    const data = (previewRel: string) => ({ shotNumber: "0100", previewUrl: "cascade-media://p1/same.jpg", previewKind: "image", previewRel, bound: true });
    expect(nodeDataEqual("frame", data("boards/a.jpg"), data("boards/a.jpg"))).toBe(true);
    expect(nodeDataEqual("frame", data("boards/a.jpg"), data("references/a.jpg"))).toBe(false);
  });

  it("nothing piped in: no magnifier on the output, and no preview to open", async () => {
    const host = await mount(modal({ graphImageGens: [take("boards/0001/new.jpg")], graphImageGenIndex: 0 }));
    expect(outputNode(host).querySelector(".prod-graph-output-blank")).toBeTruthy();
    expect(outputNode(host).querySelector(ZOOM)).toBeNull();
    expect(lightbox()).toBeNull();
  });
});
