/**
 * Take-strip order — a generator node's inline strip reads oldest to newest
 * (left to right), so the "show every stored take" button, which stands for
 * the takes OLDER than the strip shows, leads the strip instead of trailing
 * it. At or under the strip limit there is no button at all.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { GenHistoryStrip } from "../src/renderer/src/components/NodeGraphModal.js";
import { MissingMediaContext } from "../src/renderer/src/components/graph/history-modal.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let container: HTMLDivElement;
let root: Root | null = null;

const noop = () => {};

/** Stored takes are newest-first: index 0 is the latest generation. */
function makeItems(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    url: "data:image/png;base64,AAAA",
    prompt: `Take ${i}`,
    path: `boards/0100/take-${i}.jpg`,
  }));
}

function renderStrip(n: number) {
  root = createRoot(container);
  act(() => {
    root!.render(
      createElement(GenHistoryStrip, {
        items: makeItems(n),
        selected: 0,
        media: "image" as const,
        onSelect: noop,
        onContextMenu: noop,
        history: { kind: "image" as const, title: "Image generations" },
      }),
    );
  });
  return [...container.querySelectorAll(".prod-graph-gen-strip > button")];
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  container.remove();
});

describe("GenHistoryStrip order", () => {
  it("leads with the history button, then the newest takes oldest-first", () => {
    const buttons = renderStrip(8);
    // History button first (it holds the older generations), then the newest
    // 6 takes in generation order: stored indexes 5,4,3,2,1,0.
    expect(buttons).toHaveLength(7);
    expect(buttons[0].classList.contains("prod-graph-gen-history")).toBe(true);
    expect(buttons[0].getAttribute("title")).toBe("Show every stored take (8)");
    expect(buttons.slice(1).map((b) => b.getAttribute("title"))).toEqual([
      "Take 5 — right-click for options",
      "Take 4 — right-click for options",
      "Take 3 — right-click for options",
      "Take 2 — right-click for options",
      "Take 1 — right-click for options",
      "Take 0 — right-click for options",
    ]);
  });

  it("shows no history button at the strip limit", () => {
    const buttons = renderStrip(6);
    expect(buttons).toHaveLength(6);
    expect(container.querySelector(".prod-graph-gen-history")).toBeNull();
  });
});

describe("video take tiles", () => {
  it("read the stable take number (T1 = oldest) and star a select-tagged take", () => {
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(GenHistoryStrip, {
          // Newest first; T2 was deleted, so the numbers have a gap.
          items: [
            { url: "", prompt: "wide", path: "v/t4.mp4", takeNo: 4 },
            { url: "", prompt: "push in", path: "v/t3.mp4", takeNo: 3, select: true },
            { url: "", prompt: "", path: "v/t1.mp4", takeNo: 1 },
          ],
          selected: 0,
          media: "video" as const,
          onSelect: noop,
          onContextMenu: noop,
          history: { kind: "video" as const, nodeId: "vid0", title: "Video generation" },
        }),
      );
    });
    const buttons = [...container.querySelectorAll(".prod-graph-gen-strip > button")];
    expect(buttons.map((b) => b.querySelector("span")?.textContent)).toEqual(["T1", "T3", "T4"]);
    expect(buttons.map((b) => !!b.querySelector(".prod-take-star"))).toEqual([false, true, false]);
    expect(buttons[1].getAttribute("title")).toBe("T3 ★ select: push in — right-click for options");
    expect(buttons[0].getAttribute("title")).toBe("T1: Clip — right-click for options");
  });
});

describe("a take whose file is not on disk", () => {
  it("says so on its tile and keeps its place in the strip; the other takes show as before", () => {
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MissingMediaContext.Provider,
          { value: new Set(["boards/0100/take-1.jpg"]) },
          createElement(GenHistoryStrip, {
            items: makeItems(3),
            selected: 1,
            media: "image" as const,
            onSelect: noop,
            onContextMenu: noop,
            history: { kind: "image" as const, title: "Image generations" },
          }),
        ),
      );
    });
    // Oldest first: stored indexes 2, 1, 0.
    const buttons = [...container.querySelectorAll(".prod-graph-gen-strip > button")];
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.classList.contains("missing"))).toEqual([false, true, false]);
    expect(buttons[1].textContent).toBe("missing");
    expect(buttons[1].querySelector("img")).toBeNull();
    expect(buttons[1].getAttribute("title")).toContain("not on disk");
    expect(buttons[1].getAttribute("title")).toContain("boards/0100/take-1.jpg");
    // Still the selected take: a missing file does not move the selection.
    expect(buttons[1].classList.contains("sel")).toBe(true);
    expect(buttons[0].querySelector("img")).not.toBeNull();
    expect(buttons[2].getAttribute("title")).toBe("Take 0 — right-click for options");
  });
});
