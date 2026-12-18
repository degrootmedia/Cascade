// @vitest-environment jsdom
/**
 * @ in the node graph's prompt boxes (tasks/todo.md, B1 "@ works in every prompt box"): the frame prompt node and the
 * prompt nodes of video, edit and sequence nodes say "type @", so typing @ there opens the same menu as the side
 * panel's box. The menu renders in <body> (the canvas is zoomed and panned, which would move and scale a menu inside
 * it), offers the production's references but not the graph's own wired inputs, and a pick goes in as a tag chip that
 * reaches the shot's prompt at once (a tag wires the reference in).
 */
import { afterEach, describe, expect, it } from "vitest";
import { createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ReactFlow, type Node, type NodeTypes } from "@xyflow/react";
import { GraphPromptRefsContext, graphNodeTypes, graphPromptRefs } from "../src/renderer/src/components/NodeGraphModal.js";
import type { PromptReference } from "../src/renderer/src/components/production/references.js";

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
// The menu anchors at the caret's rectangle, which jsdom does not measure.
const rangeProto = Object.getPrototypeOf(document.createRange()) as Range;
rangeProto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

const REFS: PromptReference[] = [
  { id: "r1", name: "Logo", artwork: "" },
  { id: "r2", name: "Lobby", artwork: "" },
  { id: "r3", name: "City night", artwork: "" },
];

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
});

/** One prompt node of `type` in a real React Flow canvas, its references given as the modal gives them. */
function renderNode(type: "composer" | "videoprompt", refs: PromptReference[]): { box: HTMLElement; node: HTMLElement; published: string[] } {
  const published: string[] = [];
  function Harness(): ReactElement {
    const [nodes] = useState<Node[]>(() => [
      {
        id: type,
        type,
        position: { x: 0, y: 0 },
        data: {
          nodeId: "vid0",
          value: "",
          refHandles: [],
          openHandleId: "in-ref-open",
          includeBrand: false,
          onChange: type === "composer" ? (v: string) => published.push(v) : (_id: string, v: string) => published.push(v),
        },
      },
    ]);
    return createElement(
      GraphPromptRefsContext.Provider,
      { value: refs },
      createElement(ReactFlow, { nodes, edges: [], nodeTypes: graphNodeTypes as unknown as NodeTypes, fitView: false, proOptions: { hideAttribution: true } })
    );
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Harness)));
  const node = host.querySelector(".prod-graph-composer") as HTMLElement;
  return { box: node.querySelector(".prompt-content-editor") as HTMLElement, node, published };
}

function type(box: HTMLElement, text: string): void {
  act(() => {
    box.focus();
    box.textContent = text;
    const r = document.createRange();
    r.setStart(box.firstChild as globalThis.Node, text.length);
    r.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(r);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const menuNames = (): string[] => [...document.querySelectorAll(".prod-ref-autocomplete-items .prod-ref-autocomplete-name")].map((b) => b.textContent ?? "");

describe("@ in the node graph's prompt boxes", () => {
  it("the frame prompt: @ opens the menu in <body>, filtered as you type; a pick is a chip that reaches the prompt at once", () => {
    const { box, node, published } = renderNode("composer", REFS);
    type(box, "A hero holds @Lo");
    expect(menuNames()).toEqual(["@[Logo]", "@[Lobby]"]);
    const menu = document.querySelector(".prod-ref-autocomplete") as HTMLElement;
    expect(menu.parentElement).toBe(document.body);
    expect(node.contains(menu)).toBe(false);
    act(() => {
      document.querySelector(".prod-ref-autocomplete-items button")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(box.textContent).toBe("A hero holds @[Logo]");
    expect(box.querySelector(".prompt-tag-chip")?.textContent).toContain("Logo");
    expect(published.at(-1)).toBe("A hero holds @[Logo]");
    expect(document.querySelector(".prod-ref-autocomplete")).toBeNull();
  });

  it("a video prompt node has the same menu; the graph's wired inputs are not offered", () => {
    const { box } = renderNode("videoprompt", graphPromptRefs([...REFS, { id: "seqframe:s1", name: "Shot 0100 frame", artwork: "", locked: true }]));
    type(box, "Pan across @");
    expect(menuNames()).toEqual(["@[Logo]", "@[Lobby]", "@[City night]"]);
  });

  it("an @query left unfinished goes when the box loses focus, and the prompt saved on blur is without it", async () => {
    const { box, published } = renderNode("composer", REFS);
    type(box, "A hero @Lo");
    expect(menuNames()).toEqual(["@[Logo]", "@[Lobby]"]);
    expect(published).toEqual([]);
    await act(async () => {
      box.blur();
      box.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 160));
    });
    expect(document.querySelector(".prod-ref-autocomplete")).toBeNull();
    expect(box.textContent).toBe("A hero ");
    // (The harness does not feed a save back into the node, so each blur event saves again: what counts is what.)
    expect([...new Set(published)]).toEqual(["A hero "]);
  });

  it("an @ inside a word (an email address) is not a tag: no menu, and a blur leaves it be", async () => {
    const { box, published } = renderNode("composer", REFS);
    type(box, "Mail lo@lobby");
    expect(document.querySelector(".prod-ref-autocomplete")).toBeNull();
    await act(async () => {
      box.blur();
      box.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 160));
    });
    expect(box.textContent).toBe("Mail lo@lobby");
    expect([...new Set(published)]).toEqual(["Mail lo@lobby"]);
  });

  it("each node's menu offers what its generator sends: the frame prompt no video or sound, the video prompt all three", () => {
    const media: PromptReference[] = [...REFS, { id: "v1", name: "Lobby pan", artwork: "", media: "video" }, { id: "a1", name: "Lobby hum", artwork: "", media: "audio" }];
    const frame = renderNode("composer", media);
    type(frame.box, "@Lob");
    expect(menuNames()).toEqual(["@[Lobby]"]);
    expect(document.querySelector(".prod-ref-autocomplete")?.getAttribute("data-surface")).toBe("graph-frame-prompt");
    act(() => root?.unmount());
    host?.remove();
    const video = renderNode("videoprompt", media);
    type(video.box, "@Lob");
    expect(menuNames()).toEqual(["@[Lobby]", "@[Lobby pan]", "@[Lobby hum]"]);
    expect(document.querySelector(".prod-ref-autocomplete")?.getAttribute("data-surface")).toBe("graph-video-prompt");
  });

  it("outside a graph host (no references given) @ stays plain text", () => {
    const { box } = renderNode("composer", []);
    type(box, "@Lo");
    expect(document.querySelector(".prod-ref-autocomplete")).toBeNull();
  });
});
