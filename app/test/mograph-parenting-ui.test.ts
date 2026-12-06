// @vitest-environment jsdom
/**
 * Parenting in the editor. The timeline: a row dragged over the middle of another object's name goes into it (the
 * pill says "Into car"), dragged between the rows around its parent comes out of it, dragged over something inside
 * it is refused with the reason; the × of a parent says its children stay. The parent picker. And the edit the
 * workspace makes of each (`reparentEdit`): one step, and a line for the artist only when there is something to say.
 * jsdom has no layout: each timeline row is given 24 px here. The real drag, and where things land on screen, are
 * checked in the real app (scripts/mograph-verify-parent.mjs).
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setFolder } from "../src/shared/mograph/elements.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { createClock } from "../src/renderer/src/mograph/clock.js";
import { ParentPicker } from "../src/renderer/src/mograph/ParentPicker.js";
import { reparentEdit, type Reparent } from "../src/renderer/src/mograph/reparent.js";
import { Timeline, type TimelineControl } from "../src/renderer/src/mograph/Timeline.js";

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

describe("the edit of a change of parent", () => {
  const stage = { label: { from: [1, 0, 0, 1, 100, 400], to: [1, 0, 0, 1, 0, 0], origin: [30, 20] as [number, number] } };

  it("removing a parent: its children stay where they were, and the line says where they went", () => {
    const r = reparentEdit(street(), { remove: ["car"] }, { ...stage, wheel: { from: [1, 0, 0, 1, 100, 400], to: [1, 0, 0, 1, 0, 0], origin: [30, 30] } });
    expect(r.error).toBeNull();
    expect(r.spec.elements.map((e) => e.id)).toEqual(["bg", "label", "wheel", "title"]);
    expect(r.spec.elements.find((e) => e.id === "label")!.props).toMatchObject({ x: 120, y: 340 });
    expect(r.notice).toBe('"label" and "wheel" are now at the top level.');
  });

  it("removing a parent without the stage: said, and the children still stay in the video", () => {
    const r = reparentEdit(street(), { remove: ["car"] }, null);
    expect(r.spec.elements.map((e) => e.id)).toEqual(["bg", "label", "wheel", "title"]);
    expect(r.notice).toBe('"label" and "wheel" are now at the top level. "label" and "wheel" could not be kept where they were on screen: the preview was not ready.');
  });

  it("removing what has nothing inside it: nothing to say", () => {
    expect(reparentEdit(street(), { remove: ["title"] }, {}).notice).toBeNull();
  });

  it("into another object, kept in place: nothing to say", () => {
    const r = reparentEdit(street(), { id: "title", parent: "car" }, { title: { from: [1, 0, 0, 1, 0, 0], to: [1, 0, 0, 1, 100, 400], origin: [50, 20] } });
    expect(r.notice).toBeNull();
    expect(r.spec.elements.find((e) => e.id === "title")).toMatchObject({ parent: "car", props: { x: 300, y: -320 } });
  });

  it("a parent scaled to 0: still done, and said", () => {
    const r = reparentEdit(street(), { id: "title", parent: "car" }, { title: null });
    expect(r.spec.elements.find((e) => e.id === "title")!.parent).toBe("car");
    expect(r.notice).toBe('"title" is now inside "Car". "title" could not be kept where it was on screen: a parent is scaled to 0 at the playhead.');
  });

  it("a loop: refused with the reason, nothing changes", () => {
    const before = street();
    const r = reparentEdit(before, { id: "car", parent: "wheel" }, {});
    expect(r.error).toBe('Can\'t put "Car" inside "wheel": "wheel" is already inside "Car".');
    expect(r.spec).toBe(before);
  });
});

describe("the parent picker", () => {
  const render = (spec: MographSpec, id: string, changes: Reparent[]) => act(() => root.render(createElement(ParentPicker, { spec, id, readOnly: false, onReparent: (c: Reparent) => void changes.push(c) })));
  const select = () => host.querySelector('[data-testid="mograph-parent-select"]') as HTMLSelectElement;

  it("lists the other 2D objects, front first; what is inside it cannot be chosen, and says why", () => {
    const changes: Reparent[] = [];
    render(street(), "car", changes);
    const options = [...select().options].map((o) => [o.value, o.textContent, o.disabled]);
    expect(options).toEqual([
      ["", "None", false],
      ["title", "title", false],
      ["wheel", "wheel (inside Car)", true],
      ["label", "label (inside Car)", true],
      ["bg", "bg", false],
    ]);
    expect(select().options[2].title).toBe('Can\'t put "Car" inside "wheel": "wheel" is already inside "Car".');
  });

  it("choosing one asks for that parent; None for the top level", () => {
    const changes: Reparent[] = [];
    render(street(), "label", changes);
    expect(select().value).toBe("car");
    act(() => {
      select().value = "title";
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => {
      select().value = "";
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(changes).toEqual([
      { id: "label", parent: "title" },
      { id: "label", parent: null },
    ]);
  });

  it("is not shown for a particle layer, and a 3D object only gets 3D shapes and models", () => {
    const changes: Reparent[] = [];
    render(valid({ ...street(), elements: [...street().elements, { id: "dust", type: "particles", preset: "dust" }] }), "dust", changes);
    expect(host.querySelector('[data-testid="mograph-parent"]')).toBeNull();
    const three = valid({ ...street(), kind: "3d", elements: [...street().elements, { id: "cam", type: "camera", props: { z: 5 } }, { id: "box", type: "mesh", geometry: "box" }, { id: "lamp", type: "light", light: "point" }] });
    render(three, "lamp", changes);
    expect([...select().options].map((o) => o.value)).toEqual(["", "box"]);
  });
});

describe("dragging a timeline row", () => {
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

  function renderTimeline(spec: MographSpec) {
    const changes: Reparent[] = [];
    const notices: string[] = [];
    const edits: MographSpec[] = [];
    act(() =>
      root.render(
        createElement(Timeline, {
          projectId: "parenting-test",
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
          edit: (fn: (s: MographSpec) => MographSpec) => void edits.push(fn(spec)),
          seal: () => undefined,
          onReparent: (c: Reparent) => void changes.push(c),
          notice: (t: string) => void notices.push(t),
          zoom: 1,
          onZoom: () => undefined,
          graph: false,
          control: createRef<TimelineControl>(),
        })
      )
    );
    layout();
    return { changes, notices, edits };
  }
  const header = (id: string): HTMLElement => host.querySelector(`[data-object="${id}"] .mg-tl-label`) as HTMLElement;
  const middleOf = (id: string): number => {
    const r = (host.querySelector(`[data-object="${id}"] .mg-tl-el-row`) as HTMLElement).getBoundingClientRect();
    return (r.top + r.bottom) / 2;
  };
  const boxOf = (id: string): DOMRect => (host.querySelector(`[data-object="${id}"]`) as HTMLElement).getBoundingClientRect();
  const hint = (): string | null => host.querySelector('[data-testid="mograph-drop-hint"]')?.textContent ?? null;
  /** Press on the row's name, move to `y`, and look before letting go. */
  const drag = (id: string, y: number, look: () => void = () => undefined) => {
    const start = middleOf(id);
    act(() => header(id).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 50, clientY: start, button: 0, pointerId: 1 })));
    act(() => void window.dispatchEvent(new PointerEvent("pointermove", { clientX: 50, clientY: y, pointerId: 1 })));
    look();
    act(() => void window.dispatchEvent(new PointerEvent("pointerup", { clientX: 50, clientY: y, pointerId: 1 })));
  };

  it("over the middle of another object's name: 'Into' it, outlined, and let go it goes inside", () => {
    const { changes } = renderTimeline(street());
    drag("title", middleOf("car"), () => {
      expect(hint()).toBe("Into Car");
      expect(host.querySelector('[data-object="car"]')!.classList.contains("drop-into")).toBe(true);
    });
    expect(changes).toEqual([{ id: "title", parent: "car" }]);
    expect(hint()).toBeNull();
  });

  it("over something inside it: refused, with the reason, and nothing changes", () => {
    const { changes, notices, edits } = renderTimeline(street());
    drag("car", middleOf("wheel"), () => {
      expect(hint()).toBe('Can\'t put "Car" inside "wheel": "wheel" is already inside "Car".');
      expect(host.querySelector('[data-object="wheel"]')!.classList.contains("drop-refused")).toBe(true);
    });
    expect(changes).toEqual([]);
    expect(edits).toEqual([]);
    expect(notices).toEqual(['Can\'t put "Car" inside "wheel": "wheel" is already inside "Car".']);
  });

  it("between the rows around its parent: 'Out of' it, at that place", () => {
    const { changes } = renderTimeline(street());
    // Just below the car's last child: between the car's branch and the background.
    drag("label", boxOf("bg").top + 2, () => expect(hint()).toBe("Out of Car"));
    expect(changes).toEqual([{ id: "label", parent: null, slot: { at: { behind: "car" }, folder: null } }]);
  });

  it("between two rows of its own list: moved, as before, without a pill", () => {
    const { changes, edits } = renderTimeline(street());
    drag("bg", boxOf("title").bottom + 2, () => expect(hint()).toBeNull());
    expect(changes).toEqual([]);
    expect(edits.map((s) => s.elements.map((e) => e.id))).toEqual([["car", "label", "wheel", "bg", "title"]]);
  });

  it("an object in a folder stays among its folder's rows", () => {
    const { changes } = renderTimeline(setFolder(street(), ["title"], "Words"));
    drag("title", boxOf("bg").bottom + 2, () => expect(hint()).toBeNull());
    expect(changes).toEqual([]);
  });

  it("the × of a parent says what stays, and removes it alone", () => {
    const { changes } = renderTimeline(street());
    const x = host.querySelector('[aria-label="Remove Car from the video"]') as HTMLButtonElement;
    expect(x.title).toBe("Remove Car (label and wheel stay). Undo brings it back.");
    act(() => x.click());
    expect(changes).toEqual([{ remove: ["car"] }]);
  });
});
