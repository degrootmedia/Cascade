/**
 * The in-betweener timeline shows, per block, the clips still rendering at the
 * provider after their wait ran out (rows of the generation log whose target
 * is `tween:<blockId>`).
 *
 * Before the log a shot held one video receipt, so one block at most could
 * offer Fetch. Now several blocks can, and a block can have several.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GenerationRow } from "../src/shared/ipc.js";
import { TweenTimelineModal } from "../src/renderer/src/components/TweenTimelineModal.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
((globalThis as Record<string, unknown>).window as Record<string, unknown>).cascade = { modelOptions: async () => null, videoModelOptions: async () => null };

const AT = "2026-01-01T00:00:00.000Z";
const row = (id: string, blockId: string, extra: Record<string, unknown> = {}): GenerationRow => ({
  id, shotId: "s1", media: "video", state: "rendering", at: AT,
  receipt: { historyId: `h-${id}`, prompt: `Action ${id}`, model: "higgsfield-cli:seedance", at: AT, target: { kind: "tween", blockId } },
  ...extra,
} as never);
const take = (path: string) => ({ path, prompt: "p", model: "higgsfield-cli:seedance", at: AT });

describe("in-betweener timeline: clips still rendering per block", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

  /** Three keyframes: blocks tw0 (k1→k2) and tw1 (k2→k3). */
  const render = (extra: Record<string, unknown>) => act(async () => {
    root.render(createElement(TweenTimelineModal, {
      prodId: "p1", shotNumber: "0100",
      refIds: ["k1", "k2", "k3"],
      blocks: [],
      keyframes: ["k1", "k2", "k3"].map((id) => ({ id, name: id, artwork: "data:image/png;base64,AAAA" })),
      model: "higgsfield-cli:seedance", resolution: "720p",
      videoModels: [{ id: "higgsfield-cli:seedance", displayName: "Seedance", description: "" }],
      onModelOptions: async () => null, onModelSchema: async () => null,
      onModelChange: () => {}, onResolutionChange: () => {},
      params: {}, onParamsChange: () => {}, onBlocksChange: () => {},
      onRunBlock: async () => {}, busyBlock: null,
      onStitch: async () => {}, onUnstitch: async () => {},
      stitching: false, stitched: false, reencoded: false, stitchUrl: null,
      onPipeToOutput: () => {}, piped: false, onClose: () => {},
      ...extra,
    } as never));
    await new Promise((r) => setTimeout(r, 0));
  });
  const blocks = () => [...host.querySelectorAll<HTMLElement>(".prod-tween-block")];
  const click = (el: Element | null | undefined) => act(async () => { (el as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
  const named = (within: Element, label: string) => [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

  it("each block with rows offers Fetch with its own count; a block without has none", async () => {
    const asked: string[][] = [];
    await render({
      pendingRows: { tw0: [row("a", "tw0")], tw1: [row("b", "tw1"), row("c", "tw1")] },
      onFetchRows: async (ids: string[]) => { asked.push(ids); },
    });
    const [first, second] = blocks();
    expect(first.querySelector(".prod-tween-fetch")?.textContent).toBe("⤓ Fetch (1)");
    expect(second.querySelector(".prod-tween-fetch")?.textContent).toBe("⤓ Fetch (2)");
    await click(second.querySelector(".prod-tween-fetch"));
    expect(asked).toEqual([["b", "c"]]);

    await render({ pendingRows: { tw1: [row("b", "tw1")] } });
    expect(blocks()[0].querySelector(".prod-tween-fetch")).toBeNull();
    expect(blocks()[1].querySelector(".prod-tween-fetch")?.textContent).toBe("⤓ Fetch (1)");
  });

  it("the caret lists that block's rows above the track, with Check now and Stop tracking per row", async () => {
    const asked: string[][] = [];
    const stopped: string[] = [];
    await render({
      pendingRows: { tw0: [row("a", "tw0")], tw1: [row("b", "tw1", { note: "The clip would not download." }), row("c", "tw1")] },
      onFetchRows: async (ids: string[]) => { asked.push(ids); },
      onStopRow: async (id: string) => { stopped.push(id); },
    });
    expect(host.querySelector(".prod-tween-rows")).toBeNull();
    await click(blocks()[1].querySelector(".prod-tween-fetch-caret"));
    const panel = host.querySelector(".prod-tween-rows")!;
    // The list is outside the block (a block is too narrow for it), before the track.
    expect(panel.closest(".prod-tween-block")).toBeNull();
    expect(panel.compareDocumentPosition(host.querySelector(".prod-tween-track")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const items = [...panel.querySelectorAll<HTMLElement>(".prod-graph-gen-row")];
    expect(items.map((li) => li.dataset.rowId)).toEqual(["b", "c"]);
    expect(items[0].querySelector(".prod-graph-gen-row-prompt")?.textContent).toBe("Action b");
    expect(items[0].querySelector(".prod-graph-gen-row-note")?.textContent).toBe("The clip would not download.");

    await click(named(items[1], "Check now"));
    expect(asked).toEqual([["c"]]);
    await click(named(items[0], "Stop tracking"));
    expect(stopped).toEqual(["b"]);

    // The other block's caret swaps the list to that block's rows.
    await click(blocks()[0].querySelector(".prod-tween-fetch-caret"));
    expect([...host.querySelectorAll<HTMLElement>(".prod-tween-rows .prod-graph-gen-row")].map((li) => li.dataset.rowId)).toEqual(["a"]);
    await click(blocks()[0].querySelector(".prod-tween-fetch-caret"));
    expect(host.querySelector(".prod-tween-rows")).toBeNull();
  });

  it("says why above the track when a check failed", async () => {
    await render({
      pendingRows: { tw0: [row("a", "tw0")] },
      onFetchRows: async () => { throw new Error("Higgsfield said the job failed."); },
    });
    await click(blocks()[0].querySelector(".prod-tween-fetch"));
    expect(host.querySelector(".prod-tween-rows .prod-graph-gen-rows-problem span")?.textContent).toBe("Higgsfield said the job failed.");
  });

  it("names a take that arrived unselected on its block, until the chip is clicked", async () => {
    const seen: string[][] = [];
    const stored = [
      { id: "tw0", startRefId: "k1", endRefId: "k2", prompt: "", startSec: 0, durationSec: 2, gens: [take("videos/a.mp4"), take("videos/b.mp4")], genIndex: 0 },
    ];
    await render({
      blocks: stored,
      // b joined the takes unselected; a is the take shown, so it is not news.
      arrivedRows: { tw0: [row("late", "tw0", { state: "landed", arrived: true, path: "videos/b.mp4" }), row("shown", "tw0", { state: "landed", arrived: true, path: "videos/a.mp4" })] },
      onAcknowledgeRows: async (ids: string[]) => { seen.push(ids); },
    });
    const chip = blocks()[0].querySelector(".prod-graph-gen-arrived") as HTMLButtonElement | null;
    expect(chip?.textContent).toBe("1 new take");
    expect(blocks()[1].querySelector(".prod-graph-gen-arrived")).toBeNull();
    await click(chip);
    expect(seen).toEqual([["late"]]);
  });
});
