// @vitest-environment jsdom
/**
 * A timeline row held at the bottom edge of the list (end-to-end run, 2026-12-06). The list scrolls while a row is
 * held near its edge; the drop hint under the pointer is placed in the list's content, and a browser lets a list
 * scroll as far as anything in it reaches, the hint included. Held over the last row at the bottom edge, the list
 * scrolled into the room the hint made, which took the row from under the pointer, which took the hint away and
 * scrolled back: what letting go did changed from one frame to the next (`scripts/mograph-verify-parent.mjs`, "a
 * loop is refused", failed now and then). The list scrolls only as far as its rows go.
 * jsdom has no layout or scrolling: the list is laid out here (a 28 px ruler, then 24 px rows, in a view 200 px high)
 * with a scroll position a browser would keep, and frames are run by hand.
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { createClock } from "../src/renderer/src/mograph/clock.js";
import { Timeline, type TimelineControl } from "../src/renderer/src/mograph/Timeline.js";

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW_H = 200;
const RULER = 28;
const ROW = 24;
/** How tall the drop hint is drawn. */
const HINT_H = 22;

/** Back to front: a van with a tag on it, then six boxes. Listed front to back: f, e, d, c, b, a, van, tag. */
function scene(): MographSpec {
  const spec = starterSpec("Van");
  spec.elements = [
    { id: "van", type: "shape", shape: "rect", props: { x: 100, y: 420, width: 240, height: 100, fill: "#2f81f7" } },
    { id: "tag", type: "text", text: "SALE", parent: "van", props: { x: 70, y: -64 } },
    ...["a", "b", "c", "d", "e", "f"].map((id, i) => ({ id, type: "shape" as const, shape: "rect" as const, props: { x: 40 * i, y: 40, width: 30, height: 30, fill: "#444444" } })),
  ];
  spec.tracks = [];
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}

let host: HTMLElement;
let root: Root;
let frames: FrameRequestCallback[] = [];
const original = HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
  if (!HTMLElement.prototype.setPointerCapture) {
    HTMLElement.prototype.setPointerCapture = () => undefined;
    HTMLElement.prototype.releasePointerCapture = () => undefined;
  }
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
});
afterEach(() => {
  act(() => root.unmount());
  HTMLElement.prototype.getBoundingClientRect = original;
  vi.unstubAllGlobals();
});

/** Render the timeline, lay it out, and give its view a browser's scroll position, starting at `scrollTop` (clamped). */
function render(scrollTop: number): { notices: string[]; view: HTMLElement; scrolled: () => number } {
  const notices: string[] = [];
  act(() =>
    root.render(
      createElement(Timeline, {
        projectId: "row-drag-scroll-test",
        spec: scene(),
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
        onReparent: () => undefined,
        notice: (text: string) => void notices.push(text),
        zoom: 4,
        onZoom: () => undefined,
        graph: false,
        control: createRef<TimelineControl>(),
      })
    )
  );
  const view = host.querySelector('[data-testid="mograph-timeline"]') as HTMLElement;
  const inner = view.firstElementChild as HTMLElement;
  const rows = (): Element[] => [...host.querySelectorAll("[data-object] .mg-tl-row, [data-folder] .mg-tl-row")];
  const innerH = (): number => RULER + rows().length * ROW;
  // As in a browser: the view scrolls as far as anything in its content reaches, the drop hint (placed in the
  // content, under the pointer) included, and a position past that is pulled back as soon as it is read.
  const reach = (): number => {
    const hint = host.querySelector<HTMLElement>('[data-testid="mograph-drop-hint"]');
    return Math.max(innerH(), hint ? parseFloat(hint.style.top) + HINT_H : 0);
  };
  const clamp = (v: number): number => Math.max(0, Math.min(v, reach() - VIEW_H));
  let stored = clamp(scrollTop);
  Object.defineProperty(view, "scrollTop", { configurable: true, get: () => (stored = clamp(stored)), set: (v: number) => (stored = clamp(v)) });
  Object.defineProperty(view, "clientHeight", { configurable: true, get: () => VIEW_H });
  Object.defineProperty(view, "scrollHeight", { configurable: true, get: () => reach() });
  Object.defineProperty(inner, "offsetHeight", { configurable: true, get: () => innerH() });
  Object.defineProperty(inner, "clientHeight", { configurable: true, get: () => innerH() });
  const rect = (top: number, height: number): DOMRect => ({ x: 0, y: top, left: 0, top, right: 400, bottom: top + height, width: 400, height, toJSON: () => ({}) }) as DOMRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    const s = stored;
    if (this === view) return rect(0, VIEW_H);
    if (this === inner) return rect(-s, innerH());
    const all = rows();
    if (this.matches("[data-object], [data-folder]")) {
      const own = [...this.querySelectorAll(".mg-tl-row")].map((r) => all.indexOf(r));
      return rect(RULER + own[0] * ROW - s, own.length * ROW);
    }
    const i = all.indexOf(this);
    return i >= 0 ? rect(RULER + i * ROW - s, ROW) : rect(0, 0);
  };
  return { notices, view, scrolled: () => view.scrollTop };
}

const headOf = (id: string): DOMRect => (host.querySelector(`[data-object="${id}"] .mg-tl-el-row`) as HTMLElement).getBoundingClientRect();
const press = (id: string): void => {
  const start = headOf(id);
  const label = host.querySelector(`[data-object="${id}"] .mg-tl-label`) as HTMLElement;
  act(() => label.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 50, clientY: (start.top + start.bottom) / 2, button: 0, pointerId: 1 })));
};
const moveTo = (y: number): void => act(() => void window.dispatchEvent(new PointerEvent("pointermove", { clientX: 50, clientY: y, pointerId: 1 })));
const letGo = (y: number): void => act(() => void window.dispatchEvent(new PointerEvent("pointerup", { clientX: 50, clientY: y, pointerId: 1 })));
/** Run the frames that are due, once. */
const frame = (): void =>
  act(() => {
    const due = frames;
    frames = [];
    due.forEach((cb) => cb(0));
  });
const refusedRow = (): string | null => host.querySelector(".drop-refused")?.getAttribute("data-object") ?? null;
const hintText = (): string | null => host.querySelector('[data-testid="mograph-drop-hint"]')?.textContent ?? null;

const LOOP = 'Can\'t put "van" inside "tag": "tag" is already inside "van".';

describe("a row held at the bottom edge of the list", () => {
  it("lists the rows as expected, scrolled to the end, the last one at the bottom edge", () => {
    const { scrolled } = render(1000);
    expect([...host.querySelectorAll("[data-object]")].map((e) => (e as HTMLElement).dataset.object).join(" ")).toBe("f e d c b a van tag");
    expect(scrolled()).toBe(RULER + 8 * ROW - VIEW_H);
    expect(headOf("tag").bottom).toBe(VIEW_H);
  });

  it("over the last row, in the band where the list scrolls: what letting go does stays the same, frame after frame", () => {
    const { notices, scrolled } = render(1000);
    const end = scrolled();
    press("van");
    const tag = headOf("tag");
    const y = (tag.top + tag.bottom) / 2; // the middle of the tag's name, inside the bottom 18 px of the list
    expect(y).toBeGreaterThan(VIEW_H - 18);
    moveTo(y);
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      frame();
      seen.push(`${refusedRow()}|${hintText()}|${scrolled()}`);
    }
    // Refused every frame, with the reason; the rows did not move from under the pointer.
    expect(seen).toEqual(Array.from({ length: 12 }, () => `tag|${LOOP}|${end}`));
    letGo(y);
    expect(notices).toEqual([LOOP]);
  });

  it("with rows below, held at the bottom edge it still scrolls, as far as the last row and no further", () => {
    const { scrolled } = render(0);
    const end = RULER + 8 * ROW - VIEW_H;
    press("a");
    moveTo(VIEW_H - 4);
    const tops: number[] = [];
    for (let i = 0; i < 12; i++) {
      frame();
      tops.push(scrolled());
    }
    expect(tops.slice(0, 3)).toEqual([6, 12, 18]);
    expect(Math.max(...tops)).toBe(end);
    expect(tops.at(-1)).toBe(end);
  });
});
