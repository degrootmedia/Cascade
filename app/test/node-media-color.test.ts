// @vitest-environment jsdom
/**
 * Feature #35: nodes are color-coded by the media they output — image blue,
 * video purple — from the palette the wires already use.
 *
 *  - the rule per node kind (text nodes neutral, an edit node filed by what it
 *    makes, a reference and Frame output by what they carry right now);
 *  - a node and the wire leaving it never disagree;
 *  - the rendered node carries the color, and follows a change of its output
 *    type (Frame output re-piped from an image to a video and back to nothing);
 *  - every node view of a colored kind asks for its color (a new view that
 *    forgets fails here).
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, type Node, type NodeTypes } from "@xyflow/react";
import { graphNodeTypes } from "../src/renderer/src/components/NodeGraphModal.js";
import { graphEdgesToFlow } from "../src/renderer/src/components/graphFlow.js";
import { nodeMediaProps } from "../src/renderer/src/components/graph/node-media.js";
import { EDGE_MEDIA_STYLES, MEDIA_COLORS } from "../src/shared/graph/edge-style.js";
import { DYNAMIC_MEDIA_KINDS, nodeMediaKind } from "../src/shared/graph/node-media.js";
import { NODE_KIND_REGISTRY } from "../src/shared/graph/kinds.js";
import { nodeKindForId } from "../src/shared/graph/connect.js";
import { materializeGraph } from "../src/shared/graph/materialize.js";
import type { GraphMedia, GraphNodeKind, ProductionShot } from "../src/shared/ipc.js";

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ALL_KINDS = Object.keys(NODE_KIND_REGISTRY) as GraphNodeKind[];

describe("the media color rule", () => {
  it("image is blue and video is purple, and the two differ from the neutral wire", () => {
    expect(MEDIA_COLORS.image).toBe("#3b82c4");
    expect(MEDIA_COLORS.video).toBe("#a855f7");
    expect(new Set([MEDIA_COLORS.image, MEDIA_COLORS.video, EDGE_MEDIA_STYLES.other.stroke]).size).toBe(3);
  });

  it("files every node kind: by what it outputs, never by what it takes in", () => {
    const fixed: Record<Exclude<GraphNodeKind, "ref" | "output">, "image" | "video" | "other"> = {
      imagegen: "image",
      editgen: "image", // takes an image or a video still in; makes an image
      upscale: "image",
      cameraGrid: "image", // no output port: its sheet is an image
      videogen: "video", // takes an image in; makes a video
      editvideo: "video",
      tween: "video", // takes images in; makes a video
      composer: "other",
      videoprompt: "other",
      editprompt: "other",
      editvideoprompt: "other",
      style: "other",
      brand: "other",
    };
    for (const kind of ALL_KINDS) {
      if (DYNAMIC_MEDIA_KINDS.has(kind)) continue;
      expect(nodeMediaKind(kind), kind).toBe(fixed[kind as keyof typeof fixed]);
      // What the node carries right now is ignored for a fixed kind.
      expect(nodeMediaKind(kind, "video"), kind).toBe(fixed[kind as keyof typeof fixed]);
    }
    expect([...DYNAMIC_MEDIA_KINDS].sort()).toEqual(["output", "ref"]);
  });

  it("a reference and Frame output wear what they carry right now", () => {
    for (const kind of ["ref", "output"] as const) {
      expect(nodeMediaKind(kind, "image")).toBe("image");
      expect(nodeMediaKind(kind, "video")).toBe("video");
      expect(nodeMediaKind(kind, "audio")).toBe("other");
      expect(nodeMediaKind(kind, null)).toBe("other");
      expect(nodeMediaKind(kind)).toBe("other");
    }
  });

  it("gives a view its color, and nothing to a neutral node", () => {
    expect(nodeMediaProps("imagegen")).toEqual({ "data-media": "image", style: { "--node-media": MEDIA_COLORS.image } });
    expect(nodeMediaProps("editvideo")).toEqual({ "data-media": "video", style: { "--node-media": MEDIA_COLORS.video } });
    expect(nodeMediaProps("composer")).toEqual({});
    expect(nodeMediaProps("output", null)).toEqual({});
    expect(nodeMediaProps("output", "video")["data-media"]).toBe("video");
  });
});

describe("nodes and wires agree", () => {
  it("every wire is the color of the node it leaves", () => {
    const refs = [
      { id: "r1", name: "Gondola", artwork: "g.png" },
      { id: "r2", name: "Marco", media: "video" as const, artwork: "m.png" },
      { id: "r3", name: "Voice", media: "audio" as const, artwork: "" },
    ];
    const refMedia: Record<string, GraphMedia> = { "ref:r1": "image", "ref:r2": "video", "ref:r3": "audio" };
    const shot = {
      id: "s1", number: "0100", audio: "", visual: "",
      prompt: "Hero @[Gondola]",
      graphVideoNodes: [
        { id: "vid0", prompt: "Drift @[Marco] @[Voice]", source: { kind: "imagegen" } },
        { id: "ev0", mode: "edit" as const, prompt: "Cut", source: { kind: "video" as const, nodeId: "vid0" } },
      ],
      graphEditNodes: [{ id: "edit0", prompt: "Fix @[Gondola]", source: { kind: "imagegen" } }],
      graphTweenRefIds: ["imagegen", "r1"],
      graphUpscale: { source: { kind: "imagegen" } },
      graphOutputSource: "videogen" as const,
      graphOutputVideoNodeId: "vid0",
    } as unknown as ProductionShot;
    const g = materializeGraph(shot, refs);
    const flow = graphEdgesToFlow(g, { selected: new Set(), colors: { ref: "#111", style: "#a51", brand: "#b52" }, refMediaByNode: refMedia });
    const seen = new Set<string>();
    for (const e of flow) {
      const kind = nodeKindForId(e.source)!;
      // Style and Brand plugs keep their socket colors (control wires, not media).
      if (kind === "style" || kind === "brand") continue;
      const media = nodeMediaKind(kind, refMedia[e.source]);
      seen.add(`${kind}:${media}`);
      expect(e.style?.stroke, `${e.source} -> ${e.target}`).toBe(EDGE_MEDIA_STYLES[media].stroke);
    }
    // The fixture exercises both colors and the neutral bucket, from fixed and changing kinds.
    for (const pair of ["imagegen:image", "videogen:video", "ref:image", "ref:video", "ref:other", "composer:other"]) {
      expect(seen.has(pair), pair).toBe(true);
    }
  });
});

describe("the rendered node", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    if (root) act(() => { root!.unmount(); });
    host?.remove();
    root = null;
    host = null;
  });
  const render = (nodes: Node[]): HTMLDivElement => {
    const flow: ReactElement = createElement(ReactFlow, { nodes, edges: [], nodeTypes: graphNodeTypes as unknown as NodeTypes, proOptions: { hideAttribution: true } });
    if (!root) {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    }
    act(() => { root!.render(flow); });
    return host!;
  };
  const output = (previewUrl: string | null, previewKind: "image" | "video" | null): Node => ({
    id: "output", type: "frame", position: { x: 0, y: 0 },
    data: { shotNumber: "0100", previewUrl, previewKind, bound: !!previewUrl },
  });
  const ref = (id: string, media?: "video" | "audio"): Node => ({
    id: `ref:${id}`, type: "ref", position: { x: 0, y: 300 },
    data: { name: id, artwork: media ? "" : "data:image/png;base64,AAAA", media, tagged: true, onZoom: () => {} },
  });
  const node = (h: HTMLElement, id: string): HTMLElement => h.querySelector(`.react-flow__node[data-id="${id}"] .prod-graph-node`) as HTMLElement;

  it("Frame output follows what is piped in: image, then video, then nothing", () => {
    let h = render([output("cascade-media://p/boards/a.jpg", "image")]);
    expect(node(h, "output").getAttribute("data-media")).toBe("image");
    expect(node(h, "output").style.getPropertyValue("--node-media")).toBe(MEDIA_COLORS.image);
    h = render([output("cascade-media://p/videos/a.mp4", "video")]);
    expect(node(h, "output").getAttribute("data-media")).toBe("video");
    expect(node(h, "output").style.getPropertyValue("--node-media")).toBe(MEDIA_COLORS.video);
    h = render([output(null, null)]);
    expect(node(h, "output").hasAttribute("data-media")).toBe(false);
    expect(node(h, "output").style.getPropertyValue("--node-media")).toBe("");
  });

  it("a reference wears its own media, and text nodes stay neutral", () => {
    const h = render([
      ref("pic"), ref("clip", "video"), ref("voice", "audio"),
      { id: "style", type: "style", position: { x: 300, y: 0 }, data: { styles: [], value: "", onChange: () => {} } },
      { id: "composer", type: "composer", position: { x: 300, y: 200 }, data: { value: "A hero", refHandles: [], openHandleId: "in-ref-open", includeBrand: false, onChange: () => {}, registerApplier: () => {} } },
    ]);
    expect(node(h, "ref:pic").getAttribute("data-media")).toBe("image");
    expect(node(h, "ref:clip").getAttribute("data-media")).toBe("video");
    expect(node(h, "ref:voice").hasAttribute("data-media")).toBe(false);
    expect(node(h, "style").hasAttribute("data-media")).toBe(false);
    expect(node(h, "composer").hasAttribute("data-media")).toBe(false);
  });
});

describe("every colored kind's view asks for its color", () => {
  const src = (rel: string): string => readFileSync(resolve(__dirname, "../src/renderer/src", rel), "utf8");
  const views = src("components/NodeGraphModal.tsx") + src("components/graph/ref-node.tsx");

  it("one nodeMediaProps call per colored or changing kind, none for a neutral one", () => {
    for (const kind of ALL_KINDS) {
      const colored = DYNAMIC_MEDIA_KINDS.has(kind) || nodeMediaKind(kind) !== "other";
      const calls = views.split(`nodeMediaProps("${kind}"`).length - 1;
      expect(calls, kind).toBe(colored ? 1 : 0);
    }
  });

  it("the stylesheet draws the border, the bar and the title from the node's color", () => {
    const css = src("styles.css");
    const rule = /\.prod-graph-node\[data-media\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/border-color:\s*var\(--node-media\)/);
    expect(rule).toMatch(/border-top-width:\s*3px/);
    expect(css).toMatch(/\.prod-graph-node\[data-media\] > \.prod-graph-node-title\s*\{[^}]*var\(--node-media\)/);
  });
});
