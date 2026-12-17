/**
 * Several takes of one shot in the animatic — the editor surface (P2).
 *
 * Mounts the real TimelineEditor over a shot with three takes and drives the
 * Takes button / T key, the take picker (selects first, Frame Output and
 * "in cut" marks), Cut here / Insert after / Swap, the Pin / Follow toggle,
 * the strip labels ("Shot 0300A · T1", a pin on pinned segments), and undo
 * back one step. Harness mirrors timeline-editor.test.ts (host-side history).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TimelineEditor } from "../src/renderer/src/components/production/timeline-editor.js";
import type { Production, ProductionShot, ProductionTimeline } from "../src/shared/ipc.js";

const A = "boards/0300/video/a.mp4";
const B = "boards/0300/video/b.mp4";
const C = "boards/0300/video/c.mp4";

function shot300(): ProductionShot {
  return {
    id: "s3",
    number: "0300",
    audio: "",
    visual: "",
    durationSec: 4,
    graphOutputSource: "videogen",
    graphVideoNodes: [{
      id: "vid0",
      genIndex: 2,
      gens: [
        { path: C, prompt: "close", model: "kling", at: "2026-12-03T00:00:00Z", takeNo: 3 },
        { path: B, prompt: "push", model: "veo", at: "2026-12-02T00:00:00Z", takeNo: 2, select: true },
        { path: A, prompt: "wide", model: "kling", at: "2026-12-01T00:00:00Z", takeNo: 1 },
      ],
    }],
  } as unknown as ProductionShot;
}

function presetTimeline(): ProductionTimeline {
  return {
    version: 1,
    tracks: [
      { id: "v1", kind: "video", name: "V1" },
      { id: "a1", kind: "audio", name: "A1" },
    ],
    clips: [
      { id: "c300", trackId: "v1", sourceKind: "video", srcRel: A, mediaId: "m-a", sourceInSec: 0, sourceOutSec: 4, timelineStartSec: 0, shotId: "s3" },
      { id: "c400", trackId: "v1", sourceKind: "still", srcRel: "b/0400.jpg", holdSec: 3, timelineStartSec: 4 },
      { id: "vo", trackId: "a1", sourceKind: "audio", srcRel: "vo.mp3", sourceInSec: 0, sourceOutSec: 7, timelineStartSec: 0, role: "voiceover" },
    ],
  };
}

function makeProduction(timeline: ProductionTimeline): Production {
  return {
    meta: { id: "prod1", name: "Takes", folder: "/tmp/prod1", createdAt: "", updatedAt: "", stepDone: 4, shotCount: 1 },
    currentStep: 4,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "S", shots: [shot300()] }],
    characters: [],
    products: [],
    status: {},
    timeline,
    media: [
      { id: "m-a", path: A, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-b", path: B, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-c", path: C, kind: "video", origin: "generated", state: "present", at: "" },
    ],
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly" },
  } as unknown as Production;
}

describe("animatic takes in the timeline editor", () => {
  let root: Root;
  let host: HTMLDivElement;
  let restoreCascade: () => void;
  let restoreSrc: () => void;
  let commits: ProductionTimeline[];
  let latest: ProductionTimeline;
  let prevClientWidth: PropertyDescriptor | undefined;

  function pointer(el: Element, type: string, init: PointerEventInit) {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...init }));
  }
  function key(el: Element, keyName: string) {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true }));
  }
  const editorEl = (): HTMLElement => host.querySelector('[data-testid="timeline-editor"]') as HTMLElement;
  const pps = (): number => Number(editorEl().dataset.pps);
  const clipEl = (id: string): HTMLElement => host.querySelector(`[data-clip-id="${id}"]`) as HTMLElement;
  const byLabel = (label: string): HTMLButtonElement =>
    [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label) as HTMLButtonElement;
  const labelOf = (id: string): string => clipEl(id).querySelector(".prod-tl-clip-label")?.textContent ?? "";
  const rows = (): HTMLElement[] => [...host.querySelectorAll(".prod-tl-take")] as HTMLElement[];
  const rowFor = (rel: string): HTMLElement => host.querySelector(`.prod-tl-take[data-take-path="${rel}"]`) as HTMLElement;
  const rowButton = (rel: string, text: string): HTMLButtonElement =>
    [...rowFor(rel).querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  const shotClips = () => latest.clips.filter((c) => c.shotId === "s3").sort((a, b) => a.timelineStartSec - b.timelineStartSec);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    if (typeof (globalThis as Record<string, unknown>).PointerEvent === "undefined") {
      class FakePointerEvent extends MouseEvent {
        readonly pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 1;
        }
      }
      vi.stubGlobal("PointerEvent", FakePointerEvent as unknown as typeof PointerEvent);
    }
    prevClientWidth = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientWidth");
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    window.HTMLElement.prototype.setPointerCapture = vi.fn() as unknown as typeof window.HTMLElement.prototype.setPointerCapture;
    window.HTMLElement.prototype.releasePointerCapture = vi.fn() as unknown as typeof window.HTMLElement.prototype.releasePointerCapture;
    const previous = Object.getOwnPropertyDescriptor(window, "cascade");
    Object.defineProperty(window, "cascade", { configurable: true, value: { boardThumbnail: async () => null, onZoomChanged: () => () => {} } });
    restoreCascade = () => {
      if (previous) Object.defineProperty(window, "cascade", previous);
      else Reflect.deleteProperty(window, "cascade");
    };
    // jsdom never loads media: a take's length probe fails fast instead of waiting out its timeout.
    const srcDesc = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "src");
    Object.defineProperty(window.HTMLMediaElement.prototype, "src", {
      configurable: true,
      get() { return (this as HTMLMediaElement).getAttribute("src") ?? ""; },
      set(v: string) {
        const el = this as HTMLMediaElement;
        el.setAttribute("src", v);
        setTimeout(() => el.onerror?.(new Event("error") as unknown as string));
      },
    });
    restoreSrc = () => { if (srcDesc) Object.defineProperty(window.HTMLMediaElement.prototype, "src", srcDesc); };
    commits = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    restoreCascade();
    restoreSrc();
    vi.unstubAllGlobals();
    if (prevClientWidth) Object.defineProperty(window.HTMLElement.prototype, "clientWidth", prevClientWidth);
  });

  async function renderEditor(timeline: ProductionTimeline) {
    latest = timeline;
    function Harness() {
      const [prod, setProd] = useState<Production>(() => makeProduction(timeline));
      const [, setTick] = useState(0);
      const past = useRef<ProductionTimeline[]>([]);
      const now = useRef(prod);
      now.current = prod;
      const apply = (t: ProductionTimeline) => {
        latest = t;
        setProd((p) => ({ ...p, timeline: t }));
        setTick((n) => n + 1);
      };
      return createElement(TimelineEditor, {
        prodId: "prod1",
        production: prod,
        onTimelineChange: (t: ProductionTimeline) => {
          commits.push(t);
          past.current.push(now.current.timeline!);
          apply(t);
        },
        onDocUndo: () => {
          const prev = past.current.pop();
          if (prev) apply(prev);
        },
        canUndo: past.current.length > 0,
      });
    }
    await act(async () => {
      root.render(createElement(Harness));
      await new Promise((r) => setTimeout(r, 20));
    });
    if (!editorEl()) throw new Error("timeline editor did not render");
  }

  async function seekTo(sec: number) {
    const lanes = host.querySelector(".prod-tl-lanes") as HTMLElement;
    await act(async () => {
      pointer(lanes, "pointerdown", { button: 0, buttons: 1, clientX: sec * pps() });
      pointer(lanes, "pointerup", { button: 0, buttons: 0, clientX: sec * pps() });
    });
  }
  async function selectClip(id: string) {
    const x = latest.clips.find((c) => c.id === id)!.timelineStartSec * pps() + 4;
    await act(async () => {
      pointer(clipEl(id), "pointerdown", { button: 0, buttons: 1, clientX: x });
      pointer(clipEl(id), "pointerup", { button: 0, buttons: 0, clientX: x });
    });
    expect(clipEl(id).className).toContain("selected");
  }
  async function click(el: HTMLElement) {
    await act(async () => {
      el.click();
      await new Promise((r) => setTimeout(r, 10));
    });
  }

  it("keeps a lone following segment's plain label; Takes waits for a shot clip", async () => {
    await renderEditor(presetTimeline());
    expect(labelOf("c300")).toBe("Shot 0300");
    expect(byLabel("Takes").disabled).toBe(true);
    await selectClip("c400");
    expect(byLabel("Takes").disabled).toBe(true);
    await selectClip("c300");
    expect(byLabel("Takes").disabled).toBe(false);
  });

  it("T opens the picker: selects first, then newest; Frame Output and in-cut marked", async () => {
    await renderEditor(presetTimeline());
    await selectClip("c300");
    await act(async () => { key(editorEl(), "t"); });
    expect(host.querySelector(".prod-tl-takes")).not.toBeNull();
    expect(rows().map((r) => r.querySelector(".prod-tl-take-name")?.textContent)).toEqual(["★T2Video #1", "T3Video #1", "T1Video #1"]);
    expect(rowFor(A).textContent).toContain("Frame Output");
    expect(rowFor(A).textContent).toContain("in cut");
    expect(rowFor(A).className).toContain("current");
    expect(rowButton(A, "Swap").disabled).toBe(true);
    await act(async () => { key(editorEl(), "t"); });
    expect(host.querySelector(".prod-tl-takes")).toBeNull();
  });

  it("Cut here splits at the playhead into a pinned second take; labels letter the segments; one undo reverts", async () => {
    await renderEditor(presetTimeline());
    await seekTo(2);
    await selectClip("c300");
    await click(byLabel("Takes"));
    await click(rowButton(B, "Cut here"));
    const segs = shotClips();
    expect(segs.map((c) => [c.srcRel, c.timelineStartSec, c.sourceInSec, c.sourceOutSec, c.pinned ?? false])).toEqual([
      [A, 0, 0, 2, false],
      [B, 2, 2, 4, true],
    ]);
    expect(commits).toHaveLength(1);
    expect(labelOf("c300")).toBe("Shot 0300A · T1");
    expect(labelOf(segs[1].id)).toBe("Shot 0300B · T2");
    expect(clipEl(segs[1].id).querySelector(".prod-tl-clip-pin")).not.toBeNull();
    expect(clipEl("c300").querySelector(".prod-tl-clip-pin")).toBeNull();
    // The new segment is selected and the picker now names it.
    expect(clipEl(segs[1].id).className).toContain("selected");
    expect(host.querySelector(".prod-tl-takes-for")?.textContent).toBe("for Shot 0300B");
    expect(rowFor(B).textContent).toContain("in cut · B");

    await click(byLabel("Undo"));
    expect(shotClips().map((c) => c.srcRel)).toEqual([A]);
    expect(labelOf("c300")).toBe("Shot 0300");
  });

  it("Cut here is offered only with the playhead inside the segment", async () => {
    await renderEditor(presetTimeline());
    await selectClip("c300");
    await seekTo(5);
    await selectClip("c300");
    await click(byLabel("Takes"));
    expect(rowButton(B, "Cut here").disabled).toBe(true);
  });

  it("Insert after adds a pinned segment and moves the next shot along; Swap re-points a segment", async () => {
    await renderEditor(presetTimeline());
    await selectClip("c300");
    await click(byLabel("Takes"));
    await click(rowButton(C, "Insert after"));
    let segs = shotClips();
    expect(segs.map((c) => [c.srcRel, c.timelineStartSec, c.pinned ?? false])).toEqual([[A, 0, false], [C, 4, true]]);
    expect(latest.clips.find((c) => c.id === "c400")!.timelineStartSec).toBe(8);
    expect(latest.clips.find((c) => c.id === "vo")!.timelineStartSec).toBe(0);

    // The inserted segment is selected: swap it to the select take.
    await click(rowButton(B, "Swap"));
    segs = shotClips();
    expect(segs.map((c) => [c.srcRel, c.mediaId, c.pinned ?? false])).toEqual([[A, "m-a", false], [B, "m-b", true]]);
    expect(labelOf(segs[1].id)).toBe("Shot 0300B · T2");
  });

  it("Pin / Follow: pinning keeps the take; following again shows the Frame Output in the same step", async () => {
    await renderEditor(presetTimeline());
    await selectClip("c300");
    await click(byLabel("Takes"));
    await click(rowButton(C, "Swap"));
    expect(latest.clips.find((c) => c.id === "c300")).toMatchObject({ srcRel: C, pinned: true });
    expect(labelOf("c300")).toBe("Shot 0300 · T3");
    expect(byLabel("Follow Frame Output").getAttribute("aria-pressed")).toBe("true");

    await click(byLabel("Follow Frame Output"));
    const followed = latest.clips.find((c) => c.id === "c300")!;
    expect([followed.srcRel, followed.mediaId, followed.pinned]).toEqual([A, "m-a", undefined]);
    expect(labelOf("c300")).toBe("Shot 0300");
    const before = commits.length;
    await click(byLabel("Pin take"));
    expect(commits.length).toBe(before + 1);
    expect(latest.clips.find((c) => c.id === "c300")).toMatchObject({ srcRel: A, pinned: true });
  });
});
