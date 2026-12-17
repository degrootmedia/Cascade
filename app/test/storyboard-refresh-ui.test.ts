/**
 * Refresh from Storyboard in the timeline editor (P3): the toolbar button
 * opens a preview of every change, a row's choice changes the result, Apply
 * saves it as ONE commit (one undo step), and a refreshed cut reads "Up to
 * date". Harness mirrors animatic-takes-ui.test.ts (host-side history).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TimelineEditor } from "../src/renderer/src/components/production/timeline-editor.js";
import type { Production, ProductionShot, ProductionTimeline } from "../src/shared/ipc.js";

const A = "boards/0300/video/shot-0300-a.mp4";
const D = "boards/0400/video/shot-0400-a.mp4";
const GONE = "boards/0900/video/shot-0900-a.mp4";

function videoShot(id: string, number: string, path: string): ProductionShot {
  return {
    id, number, audio: "", visual: "", durationSec: 4,
    graphOutputSource: "videogen",
    graphVideoNodes: [{ id: "vid0", genIndex: 0, gens: [{ path, prompt: "", model: "kling", at: "2026-12-01T00:00:00Z", takeNo: 1 }] }],
  } as unknown as ProductionShot;
}

/** The cut: 0400 | 0900 (since deleted) | 0300, over a voiceover. The storyboard: 0300, 0400. */
function cut(): ProductionTimeline {
  return {
    version: 1,
    tracks: [
      { id: "v1", kind: "video", name: "V1" },
      { id: "a1", kind: "audio", name: "A1" },
    ],
    clips: [
      { id: "c400", trackId: "v1", sourceKind: "video", srcRel: D, sourceInSec: 0, sourceOutSec: 3, timelineStartSec: 0, shotId: "s4" },
      { id: "c900", trackId: "v1", sourceKind: "video", srcRel: GONE, sourceInSec: 0, sourceOutSec: 2, timelineStartSec: 3, shotId: "s9" },
      { id: "c300", trackId: "v1", sourceKind: "video", srcRel: A, sourceInSec: 0, sourceOutSec: 4, timelineStartSec: 5, shotId: "s3" },
      { id: "vo", trackId: "a1", sourceKind: "audio", srcRel: "vo.mp3", sourceInSec: 0, sourceOutSec: 9, timelineStartSec: 0, role: "voiceover" },
    ],
  };
}

function makeProduction(timeline: ProductionTimeline): Production {
  return {
    meta: { id: "prod1", name: "Refresh", folder: "/tmp/prod1", createdAt: "", updatedAt: "", stepDone: 4, shotCount: 2 },
    currentStep: 4,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "S", shots: [videoShot("s3", "0300", A), videoShot("s4", "0400", D)] }],
    characters: [],
    products: [],
    status: {},
    timeline,
    media: [],
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly" },
  } as unknown as Production;
}

describe("Refresh from Storyboard in the timeline editor", () => {
  let root: Root;
  let host: HTMLDivElement;
  let restoreCascade: () => void;
  let commits: ProductionTimeline[];
  let latest: ProductionTimeline;
  let undo: () => void;
  let prevClientWidth: PropertyDescriptor | undefined;

  const byLabel = (label: string): HTMLButtonElement =>
    [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label) as HTMLButtonElement;
  const panel = (): HTMLElement | null => host.querySelector(".prod-tl-refresh");
  const rowTexts = (): string[] => [...host.querySelectorAll(".prod-tl-refresh-row .prod-tl-refresh-text")].map((e) => e.textContent ?? "");
  const footButton = (text: string): HTMLButtonElement =>
    [...(panel()?.querySelectorAll(".prod-tl-refresh-foot button") ?? [])].find((b) => b.textContent === text) as HTMLButtonElement;
  const v1 = (t: ProductionTimeline) => t.clips.filter((c) => c.trackId === "v1").sort((a, b) => a.timelineStartSec - b.timelineStartSec);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    prevClientWidth = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientWidth");
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const previous = Object.getOwnPropertyDescriptor(window, "cascade");
    Object.defineProperty(window, "cascade", { configurable: true, value: { boardThumbnail: async () => null, onZoomChanged: () => () => {} } });
    restoreCascade = () => {
      if (previous) Object.defineProperty(window, "cascade", previous);
      else Reflect.deleteProperty(window, "cascade");
    };
    commits = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    restoreCascade();
    vi.unstubAllGlobals();
    if (prevClientWidth) Object.defineProperty(window.HTMLElement.prototype, "clientWidth", prevClientWidth);
  });

  async function renderEditor(timeline: ProductionTimeline) {
    latest = timeline;
    function Harness() {
      const [prod, setProd] = useState<Production>(() => makeProduction(timeline));
      const past = useRef<ProductionTimeline[]>([]);
      const now = useRef(prod);
      now.current = prod;
      const apply = (t: ProductionTimeline) => {
        latest = t;
        setProd((p) => ({ ...p, timeline: t }));
      };
      undo = () => {
        const prev = past.current.pop();
        if (prev) apply(prev);
      };
      return createElement(TimelineEditor, {
        prodId: "prod1",
        production: prod,
        onTimelineChange: (t: ProductionTimeline) => {
          commits.push(t);
          past.current.push(now.current.timeline!);
          apply(t);
        },
      });
    }
    await act(async () => {
      root.render(createElement(Harness));
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  async function click(el: Element) {
    await act(async () => { (el as HTMLElement).click(); });
  }

  it("previews every change, applies the user's choices as one commit, and one undo restores the cut", async () => {
    await renderEditor(cut());
    await click(byLabel("Refresh from Storyboard"));
    expect(panel()).not.toBeNull();
    expect(rowTexts()).toEqual([
      "Shot 0400 moves after Shot 0300",
      "Shot 0900 was deleted: 1 segment",
    ]);
    // Nothing is saved by looking.
    expect(commits).toHaveLength(0);

    const select = panel()!.querySelector('[data-change-id="gone:shot:s9"] select') as HTMLSelectElement;
    expect(select.value).toBe("remove");
    await act(async () => {
      select.value = "keep";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(footButton("Apply"));

    expect(commits).toHaveLength(1);
    expect(panel()).toBeNull();
    expect(v1(latest).map((c) => [c.id, c.timelineStartSec])).toEqual([["c300", 0], ["c400", 4], ["c900", 7]]);
    const kept = latest.clips.find((c) => c.id === "c900")!;
    expect(kept.shotId).toBeUndefined();
    expect(kept.name).toBe("Shot 0900 (deleted)");
    expect(latest.clips.find((c) => c.id === "vo")).toEqual(cut().clips[3]);

    await act(async () => { undo(); });
    expect(latest).toEqual(cut());
  });

  it("a refreshed cut reads Up to date, with nothing to apply", async () => {
    await renderEditor(cut());
    await click(byLabel("Refresh from Storyboard"));
    await click(footButton("Apply"));
    await click(byLabel("Refresh from Storyboard"));
    expect(panel()?.querySelector('[role="status"]')?.textContent).toBe("Up to date: the animatic already follows the storyboard.");
    expect(footButton("Apply").disabled).toBe(true);
    expect(commits).toHaveLength(1);
  });

  it("Escape closes the preview without saving", async () => {
    await renderEditor(cut());
    await click(byLabel("Refresh from Storyboard"));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(panel()).toBeNull();
    expect(commits).toHaveLength(0);
  });
});
