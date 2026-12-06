// @vitest-environment jsdom
/**
 * Numpad minus closes every row of the Mograph timeline and numpad plus opens every row (#56): each object, also
 * those inside other objects and inside folders, and each folder. The workspace acts on the keys only with the pointer
 * over the timeline and not while typing (`MographWorkspace.tsx`, checked end to end in
 * `scripts/mograph-verify-zoom.mjs`); here: which keys they are, and what the timeline does with them.
 *
 * Feature #42 (numpad period finds the selected object) is the key beside them: it is not one of them, and it still
 * opens what was closed.
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderKey, objectKey, rowKeys } from "../src/shared/mograph/rows.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { createClock } from "../src/renderer/src/mograph/clock.js";
import { foldKey, takesText } from "../src/renderer/src/mograph/timeline-view.js";
import { Timeline, type TimelineControl } from "../src/renderer/src/mograph/Timeline.js";

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out, so it has nothing to scroll to (the timeline brings a selected object into view).
HTMLElement.prototype.scrollIntoView ??= () => undefined;

const box = (id: string, more: Record<string, unknown> = {}) => ({ id, type: "shape" as const, shape: "rect" as const, props: { x: 10, y: 10, width: 40, height: 40, fill: "#444444" }, ...more });
const moves = (target: string) => ({ target, property: "x", keyframes: [{ t: 0, value: 10 }, { t: 1000, value: 60 }] });

/**
 * Listed front to back: title; the folder Shapes with dot-b, dot-a and the group badge, which holds the group
 * badge-inner (with badge-star in it) and badge-bg; the folder Words with caption.
 */
function scene(): MographSpec {
  const spec = starterSpec("Fold");
  spec.elements = [
    box("caption", { folder: "Words" }),
    { id: "badge", type: "group", folder: "Shapes", props: { x: 300, y: 300, width: 200, height: 120 } },
    box("badge-bg", { parent: "badge" }),
    { id: "badge-inner", type: "group", parent: "badge", props: { x: 20, y: 20, width: 100, height: 60 } },
    box("badge-star", { parent: "badge-inner" }),
    box("dot-a", { folder: "Shapes" }),
    box("dot-b", { folder: "Shapes" }),
    box("title"),
  ];
  spec.tracks = ["caption", "badge", "badge-bg", "badge-inner", "badge-star", "dot-a", "dot-b", "title"].map(moves);
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}

const PROJECT = "timeline-fold-test";
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

function show(selectedElement: string | null = null) {
  const control = createRef<TimelineControl>();
  const spec = scene();
  act(() =>
    root.render(
      createElement(Timeline, {
        projectId: PROJECT,
        spec,
        assets: [],
        clock: createClock(),
        readOnly: false,
        selected: [],
        onSelect: () => undefined,
        selectedElement,
        onSelectElement: () => undefined,
        loopRegion: null,
        onLoopRegion: () => undefined,
        onScrub: () => undefined,
        onDropAsset: () => undefined,
        edit: () => undefined,
        seal: () => undefined,
        onReparent: () => undefined,
        notice: () => undefined,
        zoom: 1,
        onZoom: () => undefined,
        graph: false,
        control,
      })
    )
  );
  const listed = (): string => [...host.querySelectorAll<HTMLElement>("[data-object], [data-folder]")].map((e) => e.dataset.object ?? `[${e.dataset.folder}]`).join(" ");
  /** Each listed row's fold button: open or closed. */
  const folds = (): string[] => [...host.querySelectorAll<HTMLElement>(".mg-tl-fold")].map((b) => b.getAttribute("aria-expanded")!);
  const tracks = (): number => host.querySelectorAll("[data-track]").length;
  const remembered = (): string[] => JSON.parse(localStorage.getItem(`cascade.mograph.closed.${PROJECT}`) ?? "[]");
  return { spec, control, listed, folds, tracks, remembered };
}

describe("the keys", () => {
  it("while typing they type: a text field, a number field or a text area keeps them; a focused slider, checkbox, list or button does not (found by review)", () => {
    const make = (html: string): Element => {
      const box = document.createElement("div");
      box.innerHTML = html;
      return box.firstElementChild!;
    };
    for (const html of ['<input type="text">', "<input>", '<input type="number">', '<input type="search">', "<textarea></textarea>"]) expect([html, takesText(make(html))]).toEqual([html, true]);
    for (const html of ['<input type="range">', '<input type="checkbox">', '<input type="radio">', '<input type="color">', "<select><option>a</option></select>", "<button>b</button>", "<div></div>"]) expect([html, takesText(make(html))]).toEqual([html, false]);
    expect(takesText(null)).toBe(false);
  });

  it("numpad minus closes and numpad plus opens", () => {
    const k = (code: string, more: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => foldKey({ code, ctrlKey: false, metaKey: false, altKey: false, ...more });
    expect(k("NumpadSubtract")).toBe("close");
    expect(k("NumpadAdd")).toBe("open");
  });

  it("are not the minus and plus beside the letters, nor Ctrl or Cmd with them (the app's zoom), nor Alt, nor numpad period (#42)", () => {
    const k = (code: string, more: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => foldKey({ code, ctrlKey: false, metaKey: false, altKey: false, ...more });
    expect([k("Minus"), k("Equal"), k("NumpadDecimal"), k("NumpadEnter"), k("Numpad1")]).toEqual([null, null, null, null, null]);
    for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) expect([k("NumpadSubtract", { [mod]: true }), k("NumpadAdd", { [mod]: true })]).toEqual([null, null]);
  });
});

describe("every row: each object, however deep, and each folder", () => {
  it("rowKeys lists every object, those inside others too, and each folder once", () => {
    const spec = scene();
    expect(rowKeys(spec).sort()).toEqual([...spec.elements.map((e) => objectKey(e.id)), folderKey("Shapes"), folderKey("Words")].sort());
  });

  it("all open to begin with", () => {
    const t = show();
    expect(t.listed()).toBe("title [Shapes] dot-b dot-a badge badge-inner badge-star badge-bg [Words] caption");
    expect(t.folds().every((f) => f === "true")).toBe(true);
    expect(t.tracks()).toBe(t.spec.tracks.length);
  });

  it("closing every row leaves the folders and the objects outside them, each one row", () => {
    const t = show();
    act(() => t.control.current!.setAllOpen(false));
    expect(t.listed()).toBe("title [Shapes] [Words]");
    expect(t.folds()).toEqual(["false", "false", "false"]);
    expect(t.tracks()).toBe(0);
    expect(t.remembered().sort()).toEqual(rowKeys(t.spec).sort());
  });

  it("what is inside a folder, and inside objects in it, is closed too: opening the folder shows it all closed", () => {
    const t = show();
    act(() => t.control.current!.setAllOpen(false));
    act(() => (host.querySelector('[data-folder="Shapes"] .mg-tl-fold') as HTMLElement).click());
    expect(t.listed()).toBe("title [Shapes] dot-b dot-a badge badge-inner badge-star badge-bg [Words]");
    expect(t.folds()).toEqual(["false", "true", "false", "false", "false", "false", "false", "false", "false"]);
    expect(t.tracks()).toBe(0);
  });

  it("opening every row opens them all again, wherever they are, and remembers none as closed", () => {
    const t = show();
    act(() => t.control.current!.setAllOpen(false));
    act(() => t.control.current!.setAllOpen(true));
    expect(t.listed()).toBe("title [Shapes] dot-b dot-a badge badge-inner badge-star badge-bg [Words] caption");
    expect(t.folds().every((f) => f === "true")).toBe(true);
    expect(t.tracks()).toBe(t.spec.tracks.length);
    expect(t.remembered()).toEqual([]);
  });

  it("with some rows closed and some open, each key makes them all one way", () => {
    const t = show();
    act(() => (host.querySelector('[data-object="badge-inner"] .mg-tl-fold') as HTMLElement).click());
    act(() => (host.querySelector('[data-folder="Words"] .mg-tl-fold') as HTMLElement).click());
    act(() => t.control.current!.setAllOpen(true));
    expect(t.folds().every((f) => f === "true")).toBe(true);
    act(() => (host.querySelector('[data-object="title"] .mg-tl-fold') as HTMLElement).click());
    act(() => t.control.current!.setAllOpen(false));
    expect(t.folds().every((f) => f === "false")).toBe(true);
  });
});

describe("only with the pointer over the timeline, and next to #42", () => {
  it("says whether the pointer is over the timeline", () => {
    const t = show();
    const view = host.querySelector('[data-testid="mograph-timeline"]') as HTMLElement;
    expect(t.control.current!.isPointerOver()).toBe(false);
    let hovered = true;
    const matches = view.matches.bind(view);
    view.matches = (s: string) => (s === ":hover" ? hovered : matches(s));
    expect(t.control.current!.isPointerOver()).toBe(true);
    hovered = false;
    expect(t.control.current!.isPointerOver()).toBe(false);
  });

  it("numpad period (#42) still finds the selected object after every row was closed: it opens its folder", () => {
    const t = show("badge-star");
    act(() => t.control.current!.setAllOpen(false));
    expect(host.querySelector('[data-object="badge-star"]')).toBeNull();
    act(() => t.control.current!.find());
    const found = host.querySelector('[data-object="badge-star"]');
    expect(found?.classList.contains("found")).toBe(true);
  });
});
