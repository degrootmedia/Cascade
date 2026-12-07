// @vitest-environment jsdom
/**
 * Parenting in the editor, after review. Where the gaps of several lists meet at one row edge (a grandchild's own
 * list, its grandparent's and the top level), each of them can be reached: the band around that edge is cut into
 * slices, the deepest at the top. The pill says "to the top level" when a drop takes an object out of more than its
 * own parent, and it and the landing line stay beside the names when the timeline is scrolled sideways. And the
 * workspace's change of parent (MographWorkspace `reparent`): playback stops only when something moves to another
 * parent, a second change made on the video as it was before the first is refused and said, and a change still
 * waiting when another video is opened is dropped without a word.
 * jsdom has no layout: each timeline row is given 24 px here; the preview and the project's store are stand-ins.
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Keep } from "../src/shared/mograph/parenting.js";
import { dropTarget, timelineRows, type RowRect } from "../src/shared/mograph/rows.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { createClock } from "../src/renderer/src/mograph/clock.js";
import { MographWorkspace } from "../src/renderer/src/mograph/MographWorkspace.js";
import type { Reparent } from "../src/renderer/src/mograph/reparent.js";
import type { StageClient } from "../src/renderer/src/mograph/stage-client.js";
import { Timeline, type TimelineControl } from "../src/renderer/src/mograph/Timeline.js";

/** What the stand-ins share with the tests. */
const h = vi.hoisted(() => ({
  /** The video the workspace opens. */
  first: null as unknown as MographSpec,
  /** The project the workspace was last rendered with, and a way to open another video. */
  ctl: null as unknown as { spec: MographSpec; notice: string | null; openOther(id: string, spec: MographSpec): void },
  /** What the current preview was last given. */
  stage: null as unknown as { spec: MographSpec; onDrawn(client: StageClient | null, spec: MographSpec | null): void },
}));

// The project's store: one video at a time, its edits applied to the newest spec (as useMographProject does).
vi.mock("../src/renderer/src/mograph/useMographProject.js", async () => {
  const { useState } = await import("react");
  return {
    useMographProject() {
      const [project, setProject] = useState({ id: "first", spec: h.first });
      const [notice, setNotice] = useState<string | null>(null);
      const ctl = {
        loading: false,
        list: [],
        setList: () => undefined,
        meta: { id: project.id, title: project.id, assetBase: "" },
        setMeta: () => undefined,
        spec: project.spec,
        canUndo: false,
        canRedo: false,
        busy: false,
        versions: [],
        assets: [],
        notice,
        setNotice,
        edit(fn: (s: MographSpec) => MographSpec) {
          setNotice(null);
          setProject((p) => ({ ...p, spec: fn(p.spec) }));
        },
        seal: () => undefined,
        cancelEdit: () => undefined,
        undo: () => undefined,
        redo: () => undefined,
        open: async () => undefined,
        create: async () => undefined,
        openOther(id: string, spec: MographSpec) {
          setNotice(null);
          setProject({ id, spec });
        },
      };
      h.ctl = ctl;
      return ctl;
    },
  };
});
// The preview: it says it has drawn a spec only when a test does.
vi.mock("../src/renderer/src/mograph/StageView.js", () => ({
  StageView(props: { spec: MographSpec; onDrawn?: (client: StageClient | null, spec: MographSpec | null) => void }) {
    if (props.onDrawn) h.stage = { spec: props.spec, onDrawn: props.onDrawn };
    return null;
  },
}));
vi.mock("../src/renderer/src/mograph/panels.js", () => ({ ChatPanel: () => null, AssetsPanel: () => null, ExportPanel: () => null }));
vi.mock("../src/renderer/src/mograph/useAssetImport.js", () => ({ useAssetImport: () => ({ setFound: () => undefined, addFiles: () => undefined }) }));

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const valid = (spec: unknown): MographSpec => {
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};

/** Back to front: a background, a car with a wheel (a bolt on it) and a label, a title. */
function garage(): MographSpec {
  const spec = starterSpec("Garage");
  spec.elements = [
    { id: "bg", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#202020" } },
    { id: "car", type: "shape", shape: "rect", props: { x: 100, y: 400, width: 300, height: 120, fill: "#ff0000" } },
    { id: "wheel", type: "shape", shape: "ellipse", parent: "car", props: { x: 40, y: 90, width: 60, height: 60, fill: "#000000" } },
    { id: "bolt", type: "shape", shape: "ellipse", parent: "wheel", props: { x: 25, y: 25, width: 10, height: 10, fill: "#888888" } },
    { id: "label", type: "text", parent: "car", text: "Taxi", props: { x: 20, y: -60 } },
    { id: "title", type: "text", text: "Garage", props: { x: 400, y: 80 } },
  ];
  spec.tracks = [];
  return valid(spec);
}

/** Back to front: a background, a car with a label and a wheel on it, a title. */
function street(): MographSpec {
  const spec = starterSpec("Street");
  spec.elements = [
    { id: "bg", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#202020" } },
    { id: "car", type: "shape", shape: "rect", name: "Car", props: { x: 100, y: 400, width: 300, height: 120, fill: "#ff0000" } },
    { id: "label", type: "text", parent: "car", text: "Taxi", props: { x: 20, y: -60 } },
    { id: "wheel", type: "shape", shape: "ellipse", parent: "car", props: { x: 40, y: 90, width: 60, height: 60, fill: "#000000" } },
    { id: "title", type: "text", text: "Street", props: { x: 400, y: 80 } },
  ];
  spec.tracks = [];
  return valid(spec);
}

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
  if (!HTMLElement.prototype.setPointerCapture) {
    HTMLElement.prototype.setPointerCapture = () => undefined;
    HTMLElement.prototype.releasePointerCapture = () => undefined;
  }
});
afterEach(() => act(() => root.unmount()));

// ---- where three lists meet ----------------------------------------------------------------------------------------

describe("a grandchild dragged to where three lists meet", () => {
  // Rows (front first): title, car, label (in car), wheel (in car), bolt (in wheel), bg. Each 24 px, closed. At y 120,
  // under the bolt, the wheel's list ends, the car's list ends and the top level has its gap between car and bg.
  const s = garage();
  const rows = timelineRows(s, new Set(s.elements.map((e) => `object:${e.id}`)));
  const boxes: RowRect[] = rows.map((_, i) => ({ top: i * 24, bottom: i * 24 + 24 }));
  const at = (id: string): number => rows.findIndex((r) => r.kind === "object" && r.el.id === id);
  const drop = (id: string, y: number) => dropTarget(s, rows, boxes, boxes, at(id), y);

  it("lists the rows as expected", () => {
    expect(rows.map((r) => (r.kind === "object" ? `${r.el.id}:${r.depth}` : r.name))).toEqual(["title:0", "car:0", "label:1", "wheel:1", "bolt:2", "bg:0"]);
  });

  it("the top slice: it stays in its own list, where it is", () => {
    expect(drop("bolt", 110)).toEqual({ kind: "none" });
    expect(drop("bolt", 116)).toEqual({ kind: "none" });
  });

  it("the middle slice: out of the wheel to the rear of its grandparent's list, behind the wheel", () => {
    expect(drop("bolt", 120)).toEqual({ kind: "out", parent: "car", from: "wheel", at: { behind: "wheel" }, folder: null, line: 120, depth: 1 });
    expect(drop("bolt", 119)).toMatchObject({ kind: "out", parent: "car" });
    expect(drop("bolt", 121)).toMatchObject({ kind: "out", parent: "car" });
  });

  it("the bottom slice: out to the top level, behind the car", () => {
    expect(drop("bolt", 124)).toEqual({ kind: "out", parent: null, from: "wheel", at: { behind: "car" }, folder: null, line: 120, depth: 0 });
  });

  it("below the slices, the middle of the next name still takes it inside", () => {
    expect(drop("bolt", 127)).toEqual({ kind: "into", parent: "bg", row: 5 });
  });

  it("two lists meeting: the side of the line decides, as before, whatever the rows' heights", () => {
    // Rows: title, car, wheel (in car), label (in car, open: 96 px, its name the top 24), bg. Dragging the wheel: at y
    // 168 the car's list ends and the top level has its gap between car and bg.
    const t = street();
    const r2 = timelineRows(t, new Set(["object:title", "object:car", "object:wheel", "object:bg"]));
    expect(r2.map((r) => (r.kind === "object" ? r.el.id : r.name))).toEqual(["title", "car", "wheel", "label", "bg"]);
    const b2: RowRect[] = [{ top: 0, bottom: 24 }, { top: 24, bottom: 48 }, { top: 48, bottom: 72 }, { top: 72, bottom: 168 }, { top: 168, bottom: 192 }];
    const h2: RowRect[] = b2.map((b, i) => (i === 3 ? { top: 72, bottom: 96 } : b));
    const drop2 = (y: number) => dropTarget(t, r2, b2, h2, 2, y);
    expect(drop2(150)).toMatchObject({ kind: "reorder", at: { behind: "label" }, line: 168 });
    expect(drop2(167)).toMatchObject({ kind: "reorder", at: { behind: "label" }, line: 168 });
    expect(drop2(169)).toMatchObject({ kind: "out", parent: null, at: { behind: "car" }, line: 168 });
  });
});

// ---- the pill and the landing line ---------------------------------------------------------------------------------

describe("dragging a row out of more than its parent", () => {
  const original = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = original;
  });
  /** Every row of the list is 24 px, from y 128 down (the ruler takes the first 28 px of the content at y 100). */
  function layout(): void {
    const rowsInList = (): Element[] => [...host.querySelectorAll("[data-object] .mg-tl-row, [data-folder] .mg-tl-row")];
    const rect = (top: number, height: number): DOMRect => ({ x: 0, y: top, left: 0, top, right: 400, bottom: top + height, width: 400, height, toJSON: () => ({}) }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.classList.contains("mg-timeline")) return rect(0, 600);
      if (this.classList.contains("mg-tl-inner")) return rect(100, 500);
      const all = rowsInList();
      if (this.matches("[data-object], [data-folder]")) {
        const own = [...this.querySelectorAll(".mg-tl-row")].map((r) => all.indexOf(r));
        return rect(128 + own[0] * 24, own.length * 24);
      }
      const i = all.indexOf(this);
      return i >= 0 ? rect(128 + i * 24, 24) : rect(0, 0);
    };
  }
  function renderTimeline(spec: MographSpec): Reparent[] {
    const changes: Reparent[] = [];
    act(() =>
      root.render(
        createElement(Timeline, {
          projectId: "parenting-drop-test",
          spec,
          assets: [],
          clock: createClock(),
          readOnly: false,
          selected: [],
          onSelect: () => undefined,
          selectedElement: null,
          onSelectElement: () => undefined,
          loopRegion: null,
          onLoopRegion: () => undefined,
          onScrub: () => undefined,
          onDropAsset: () => undefined,
          edit: () => undefined,
          seal: () => undefined,
          onReparent: (c: Reparent) => void changes.push(c),
          notice: () => undefined,
          zoom: 4,
          onZoom: () => undefined,
          graph: false,
          control: createRef<TimelineControl>(),
        })
      )
    );
    layout();
    return changes;
  }
  const hintEl = (): HTMLElement | null => host.querySelector('[data-testid="mograph-drop-hint"]');
  /** Press on the row's name, move to `y`, and look before letting go. */
  const drag = (id: string, y: number, look: () => void = () => undefined) => {
    const start = (host.querySelector(`[data-object="${id}"] .mg-tl-el-row`) as HTMLElement).getBoundingClientRect();
    const label = host.querySelector(`[data-object="${id}"] .mg-tl-label`) as HTMLElement;
    act(() => label.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 50, clientY: (start.top + start.bottom) / 2, button: 0, pointerId: 1 })));
    act(() => void window.dispatchEvent(new PointerEvent("pointermove", { clientX: 50, clientY: y, pointerId: 1 })));
    look();
    act(() => void window.dispatchEvent(new PointerEvent("pointerup", { clientX: 50, clientY: y, pointerId: 1 })));
  };
  // Rows from y 128: title, car, label, wheel, bolt (224 to 248), bg. The three lists meet at y 248.

  it("to its grandparent's list: 'Out of' its parent, 'into' the grandparent", () => {
    const changes = renderTimeline(garage());
    drag("bolt", 248, () => expect(hintEl()?.textContent).toBe("Out of wheel, into car"));
    expect(changes).toEqual([{ id: "bolt", parent: "car", slot: { at: { behind: "wheel" }, folder: null } }]);
  });

  it("from two levels deep to the top level: the pill says so", () => {
    const changes = renderTimeline(garage());
    drag("bolt", 252, () => expect(hintEl()?.textContent).toBe("Out of wheel, to the top level"));
    expect(changes).toEqual([{ id: "bolt", parent: null, slot: { at: { behind: "car" }, folder: null } }]);
  });

  it("from one level deep to the top level: only its parent is named", () => {
    renderTimeline(street());
    // Rows from y 128: title, Car, wheel, label (200 to 224), bg. Just below the car's branch.
    drag("label", 226, () => expect(hintEl()?.textContent).toBe("Out of Car"));
  });

  it("scrolled sideways, the pill and the landing line stay beside the names", () => {
    renderTimeline(garage());
    const view = host.querySelector('[data-testid="mograph-timeline"]') as HTMLElement;
    Object.defineProperty(view, "scrollLeft", { configurable: true, get: () => 300 });
    drag("bolt", 252, () => {
      // The bolt is set in two steps; the line lands at the top level.
      expect(hintEl()!.style.left).toBe(`${300 + 24 + 2 * 12}px`);
      expect((host.querySelector(".mg-tl-landing") as HTMLElement).style.left).toBe(`${300 + 8}px`);
    });
  });
});

// ---- the workspace's change of parent ------------------------------------------------------------------------------

describe("the workspace's change of parent", () => {
  const still: Keep = { from: [1, 0, 0, 1, 0, 0], to: [1, 0, 0, 1, 0, 0], origin: [0, 0] };
  /** A preview that says where everything is at once. */
  const stage = { parentFrames: async (moves: Array<{ id: string }>) => Object.fromEntries(moves.map((m) => [m.id, still])) } as unknown as StageClient;
  const render = (spec: MographSpec): void => {
    h.first = spec;
    act(() => root.render(createElement(MographWorkspace, { productionId: "prod-1", active: true, model: "test" })));
  };
  const playing = (): boolean => host.querySelector('[data-testid="mograph-play"]')!.getAttribute("aria-pressed") === "true";
  const play = (): void => act(() => (host.querySelector('[data-testid="mograph-play"]') as HTMLButtonElement).click());
  const choose = (id: string): void => act(() => (host.querySelector(`[data-object="${id}"] .mg-tl-el`) as HTMLButtonElement).click());
  /** Choose a parent for the selected object in the Parent field. */
  const pickParent = (value: string): void =>
    act(() => {
      const select = host.querySelector('[data-testid="mograph-parent-select"]') as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const parentOf = (id: string): string | undefined => h.ctl.spec.elements.find((e) => e.id === id)?.parent;

  it("removing an object with nothing inside it: playback goes on", async () => {
    render(street());
    play();
    expect(playing()).toBe(true);
    await act(async () => (host.querySelector('[aria-label="Remove title from the video"]') as HTMLButtonElement).click());
    expect(h.ctl.spec.elements.map((e) => e.id)).toEqual(["bg", "car", "label", "wheel"]);
    expect(playing()).toBe(true);
  });

  it("choosing the parent it already has: playback goes on, nothing changes", async () => {
    const spec = street();
    render(spec);
    choose("label");
    play();
    await act(async () => pickParent("car"));
    expect(playing()).toBe(true);
    expect(h.ctl.spec).toBe(spec);
  });

  it("removing a parent: playback stops, and its children stay", async () => {
    render(street());
    play();
    await act(async () => (host.querySelector('[aria-label="Remove Car from the video"]') as HTMLButtonElement).click());
    expect(playing()).toBe(false);
    await act(async () => h.stage.onDrawn(stage, h.stage.spec));
    expect(h.ctl.spec.elements.map((e) => e.id)).toEqual(["bg", "label", "wheel", "title"]);
  });

  it("two changes waiting for the preview: the first is made, the second is refused and said", async () => {
    render(street());
    choose("title");
    pickParent("car");
    pickParent("bg");
    await act(async () => h.stage.onDrawn(stage, h.stage.spec));
    expect(parentOf("title")).toBe("car");
    expect(h.ctl.notice).toBe("The video changed before that could be done. Try again.");
  });

  it("another video opened while a change waits: nothing is done there, and nothing said", async () => {
    let answer: (frames: Record<string, Keep | null>) => void = () => undefined;
    const slow = { parentFrames: () => new Promise((resolve) => (answer = resolve)) } as unknown as StageClient;
    render(street());
    choose("title");
    pickParent("car");
    await act(async () => h.stage.onDrawn(slow, h.stage.spec));
    const other = garage();
    act(() => h.ctl.openOther("second", other));
    await act(async () => answer({ title: still }));
    expect(h.ctl.spec).toBe(other);
    expect(h.ctl.notice).toBeNull();
  });
});
