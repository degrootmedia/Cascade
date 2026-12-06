// @vitest-environment jsdom
/**
 * The wheel over the Mograph timeline zooms it, around the playhead (#55). Before, the wheel scrolled the list of
 * rows up and down and Ctrl+wheel zoomed the whole page. Now wheel up zooms in and wheel down zooms out, with the
 * step every other wheel zoom in the app uses (`wheelZoomFactor`), kept to the zoom slider's range, and the playhead
 * stays where it is on screen while the lanes stretch around it. A playhead out of sight is brought to the middle of
 * the lanes. Sideways (Shift, or a sideways wheel) and during a drag the wheel still scrolls.
 *
 * jsdom has no layout or scrolling: the view is 800 px wide (names 210 px, lanes 574 px at zoom 1), and it keeps a
 * scroll position the way a browser does, within what its content reaches.
 */
import { act, createElement, createRef, Fragment, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { installCtrlWheelPageZoom } from "../src/renderer/src/components/common/ctrl-wheel-zoom.js";
import { createClock, type Clock } from "../src/renderer/src/mograph/clock.js";
import { Timeline, type TimelineControl } from "../src/renderer/src/mograph/Timeline.js";

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW_W = 800;
const NAMES = 210;
const LANES_AT_1 = VIEW_W - NAMES - 16;
const DURATION = 4000;
/** One notch of a mouse wheel, as Chromium reports it. */
const NOTCH = 100;
/** The app's wheel zoom step for one notch (`ctrl-wheel-zoom.ts`). */
const STEP = Math.exp(NOTCH * 0.0015);

function scene(): MographSpec {
  const spec = starterSpec("Zoom");
  spec.meta.durationMs = DURATION;
  spec.elements = [{ id: "box", type: "shape", shape: "rect", props: { x: 100, y: 100, width: 200, height: 100, fill: "#2f81f7" } }];
  spec.tracks = [{ target: "box", property: "x", keyframes: [{ t: 0, value: 100 }, { t: DURATION, value: 900 }] }];
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div><div id="elsewhere"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
  // Measured when the timeline mounts: give the view its width before that.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.dataset.testid === "mograph-timeline" ? VIEW_W : 0; } });
});
afterEach(() => {
  act(() => root.unmount());
  // (jsdom has it on Element.prototype: taking this one away gives that one back.)
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
});

interface Shown {
  view: HTMLElement;
  clock: Clock;
  zoom(): number;
  /** Where the playhead is drawn in the view, in px from its left edge (under the names below 210). */
  playheadX(): number;
  /** One wheel event over the lanes; returns whether the timeline claimed it. */
  wheel(init: WheelEventInit): boolean;
  /** A zoom set the way the slider sets it. */
  slide(zoom: number): void;
  /** Where the playhead was in the view at the end of each commit's layout effects (before any passive effect). */
  painted: number[];
}

function show(startZoom: number, playheadMs: number, scrollLeft: number, whole = false): Shown {
  const clock = createClock();
  clock.set(playheadMs);
  let current = startZoom;
  let setFromSlider: (zoom: number) => void = () => undefined;
  const painted: number[] = [];
  /** After the timeline in the same commit: its layout effects run after the timeline's, before any passive effect. */
  function Probe() {
    useLayoutEffect(() => {
      const view = host.querySelector<HTMLElement>('[data-testid="mograph-timeline"]');
      const at = /translateX\(([-\d.]+)px\)/.exec(view?.querySelector<HTMLElement>(".mg-tl-playhead")?.style.transform ?? "");
      if (view && at) painted.push(Number(at[1]) - view.scrollLeft);
    });
    return null;
  }
  function Workspace() {
    const [zoom, setZoom] = useState(startZoom);
    current = zoom;
    setFromSlider = setZoom;
    return createElement(Fragment, null, createElement(Timeline, {
      projectId: "timeline-zoom-test",
      spec: scene(),
      assets: [],
      clock,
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
      notice: () => undefined,
      zoom,
      onZoom: setZoom,
      graph: false,
      control: createRef<TimelineControl>(),
    }), createElement(Probe));
  }
  act(() => root.render(createElement(Workspace)));
  const view = host.querySelector('[data-testid="mograph-timeline"]') as HTMLElement;
  const inner = view.firstElementChild as HTMLElement;
  // As in a browser: the view scrolls sideways as far as its content reaches, and no further; `whole`: to whole
  // pixels, as Chromium does at 100% (it keeps scroll positions on the device's pixels).
  const end = (): number => Math.max(0, parseFloat(inner.style.width) - VIEW_W);
  let left = 0;
  Object.defineProperty(view, "scrollLeft", { configurable: true, get: () => left, set: (v: number) => (left = Math.max(0, Math.min(end(), whole ? Math.round(v) : v))) });
  Object.defineProperty(view, "scrollWidth", { configurable: true, get: () => parseFloat(inner.style.width) });
  view.scrollLeft = scrollLeft;
  const playhead = view.querySelector(".mg-tl-playhead") as HTMLElement;
  const lane = view.querySelector(".mg-tl-lane") as HTMLElement;
  return {
    view,
    clock,
    zoom: () => current,
    playheadX: () => Number(/translateX\(([-\d.]+)px\)/.exec(playhead.style.transform)![1]) - view.scrollLeft,
    wheel(init) {
      let claimed = false;
      act(() => {
        claimed = !lane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }));
      });
      return claimed;
    },
    slide: (zoom) => act(() => setFromSlider(zoom)),
    painted,
  };
}

describe("the wheel over the timeline zooms it, around the playhead", () => {
  it("wheel up zooms in and wheel down zooms out, one notch being the app's wheel zoom step", () => {
    const t = show(2, 1500, 200);
    expect(t.wheel({ deltaY: -NOTCH })).toBe(true);
    expect(t.zoom()).toBeCloseTo(2 * STEP, 9);
    expect(t.wheel({ deltaY: NOTCH })).toBe(true);
    expect(t.zoom()).toBeCloseTo(2, 9);
    expect(t.wheel({ deltaY: NOTCH })).toBe(true);
    expect(t.zoom()).toBeCloseTo(2 / STEP, 9);
  });

  it("the playhead stays where it is on screen, zooming in and out", () => {
    const t = show(2, 1500, 200);
    const x = t.playheadX();
    expect(x).toBeGreaterThan(NAMES);
    expect(x).toBeLessThan(VIEW_W);
    for (const deltaY of [-NOTCH, -NOTCH, NOTCH, -NOTCH, NOTCH, NOTCH, NOTCH]) {
      t.wheel({ deltaY });
      expect(t.playheadX()).toBeCloseTo(x, 6);
    }
    // The lanes really did change width: the playhead is at another place in them, not merely not moved.
    expect(t.view.scrollLeft).not.toBe(200);
  });

  it("wherever the pointer is: the zoom is around the playhead, not around the pointer", () => {
    const t = show(3, 3000, 900);
    const x = t.playheadX();
    t.wheel({ deltaY: -NOTCH, clientX: NAMES + 10 });
    expect(t.playheadX()).toBeCloseTo(x, 6);
    t.wheel({ deltaY: -NOTCH, clientX: VIEW_W - 10 });
    expect(t.playheadX()).toBeCloseTo(x, 6);
    expect(t.zoom()).toBeCloseTo(3 * STEP ** 2, 9);
  });

  it("a long run of notches does not add up the scroll's rounding: the playhead stays within half a pixel of where it was", () => {
    // Scrolled to whole pixels; the playhead in the middle of the video, where no zoom from 1.1 to 8 meets an end of the view.
    const t = show(2, 2000, 301, true);
    const x = t.playheadX();
    const off: number[] = [];
    for (const deltaY of [...Array(8).fill(-NOTCH), ...Array(12).fill(NOTCH), ...Array(9).fill(-NOTCH), ...Array(3).fill(NOTCH)]) {
      t.wheel({ deltaY });
      off.push(Math.abs(t.playheadX() - x));
    }
    expect(t.zoom()).toBeGreaterThan(1.1);
    expect(Math.max(...off)).toBeLessThanOrEqual(0.5);
  });

  it("after something else moved the view or the playhead, the next zoom keeps the playhead where it is then", () => {
    const t = show(2, 2000, 301, true);
    t.wheel({ deltaY: -NOTCH });
    // Scrolled by hand (the scrollbar), then zoomed: around where the playhead is now, not where it was.
    t.view.scrollLeft = t.view.scrollLeft - 120;
    const scrolled = t.playheadX();
    t.wheel({ deltaY: -NOTCH });
    expect(Math.abs(t.playheadX() - scrolled)).toBeLessThanOrEqual(0.5);
    // The playhead moved (a scrub, or playback), then zoomed: around its new place.
    act(() => t.clock.set(2400));
    const moved = t.playheadX();
    t.wheel({ deltaY: NOTCH });
    expect(Math.abs(t.playheadX() - moved)).toBeLessThanOrEqual(0.5);
  });

  it("notches that cancel out before the timeline draws again leave nothing behind for a later zoom (found by review)", () => {
    // At the top of the range, out and back in before React draws: the zoom ends where it was, so nothing is drawn.
    const t = show(8, 1500, 3000);
    const lane = t.view.querySelector(".mg-tl-lane") as HTMLElement;
    act(() => {
      lane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: NOTCH }));
      lane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -2 * NOTCH }));
    });
    expect(t.zoom()).toBe(8);
    // Later the playhead moves, and the view is scrolled to it; the next zoom keeps it where it is now.
    act(() => t.clock.set(3500));
    t.view.scrollLeft = NAMES + (3500 / DURATION) * Math.round(LANES_AT_1 * 8) - 600;
    const x = t.playheadX();
    expect(x).toBeCloseTo(600, 6);
    t.wheel({ deltaY: NOTCH });
    expect(t.playheadX()).toBeCloseTo(x, 6);
  });

  it("a wheel event the browser does not let the page cancel (the rest of a gesture that began as a scroll) is left to scroll", () => {
    const t = show(2, 1500, 200);
    expect(t.wheel({ deltaY: -NOTCH, cancelable: false })).toBe(false);
    expect(t.zoom()).toBe(2);
  });

  it("the playhead is drawn at its new place in the same commit as the new lanes and scroll (no frame shows it elsewhere)", () => {
    const t = show(2, 1500, 200);
    const x = t.playheadX();
    t.wheel({ deltaY: -NOTCH });
    t.wheel({ deltaY: NOTCH });
    // Where the playhead was on screen at the end of each commit's layout work, which is what the browser paints next.
    expect(t.painted.slice(-2)).toHaveLength(2);
    for (const p of t.painted.slice(-2)) expect(p).toBeCloseTo(x, 6);
  });

  it("several notches before the timeline draws again keep the playhead in place too", () => {
    const t = show(2, 2500, 300);
    const x = t.playheadX();
    const lane = t.view.querySelector(".mg-tl-lane") as HTMLElement;
    act(() => {
      for (let i = 0; i < 3; i++) lane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -NOTCH }));
    });
    expect(t.zoom()).toBeCloseTo(2 * STEP ** 3, 9);
    expect(t.playheadX()).toBeCloseTo(x, 6);
  });

  it("a playhead out of sight (scrolled past, or under the names) is brought to the middle of the lanes", () => {
    const middle = NAMES + (VIEW_W - NAMES) / 2;
    const left = show(4, 500, 1000);
    expect(left.playheadX()).toBeLessThan(NAMES);
    left.wheel({ deltaY: -NOTCH });
    expect(left.playheadX()).toBeCloseTo(middle, 6);
    act(() => root.unmount());
    root = createRoot(host);
    const right = show(4, 3000, 0);
    expect(right.playheadX()).toBeGreaterThan(VIEW_W);
    right.wheel({ deltaY: NOTCH });
    expect(right.playheadX()).toBeCloseTo(middle, 6);
    // Close to the end the view cannot scroll that far: it stops at its end, with the playhead in view.
    act(() => root.unmount());
    root = createRoot(host);
    const last = show(4, 3900, 0);
    last.wheel({ deltaY: NOTCH });
    expect(last.view.scrollLeft).toBe(parseFloat((last.view.firstElementChild as HTMLElement).style.width) - VIEW_W);
    expect(last.playheadX()).toBeGreaterThan(middle);
    expect(last.playheadX()).toBeLessThan(VIEW_W);
  });

  it("near the start or the end the view cannot scroll far enough to keep it in place, but it stays in view", () => {
    // Close to the start, zooming out: the view is at its start and the playhead moves left, staying in the lanes.
    const start = show(2, 200, 0);
    for (let i = 0; i < 6; i++) {
      start.wheel({ deltaY: NOTCH });
      expect(start.playheadX()).toBeGreaterThanOrEqual(NAMES);
      expect(start.playheadX()).toBeLessThan(VIEW_W);
    }
    expect(start.zoom()).toBe(1);
    act(() => root.unmount());
    root = createRoot(host);
    // Close to the end, scrolled to the end: zooming out pulls the view back, the playhead stays before the right edge.
    const end = show(2, 3950, 10_000);
    for (let i = 0; i < 6; i++) {
      end.wheel({ deltaY: NOTCH });
      expect(end.playheadX()).toBeGreaterThanOrEqual(NAMES);
      expect(end.playheadX()).toBeLessThan(VIEW_W);
    }
  });

  it("stays within the zoom slider's range, and at either end the wheel is still claimed (the list does not scroll)", () => {
    const t = show(1, 1000, 0);
    expect(t.wheel({ deltaY: NOTCH })).toBe(true);
    expect(t.zoom()).toBe(1);
    for (let i = 0; i < 40; i++) t.wheel({ deltaY: -NOTCH });
    expect(t.zoom()).toBe(8);
    expect(t.wheel({ deltaY: -NOTCH })).toBe(true);
    expect(t.zoom()).toBe(8);
    expect(t.playheadX()).toBeGreaterThanOrEqual(NAMES);
    expect(t.playheadX()).toBeLessThan(VIEW_W);
  });

  it("is the same with a wheel that counts in lines (deltaMode 1), as some mice do", () => {
    const t = show(2, 1500, 200);
    const x = t.playheadX();
    t.wheel({ deltaY: -3, deltaMode: 1 });
    expect(t.zoom()).toBeCloseTo(2 * Math.exp(3 * 16 * 0.0015), 9);
    expect(t.playheadX()).toBeCloseTo(x, 6);
  });
});

describe("what still scrolls, and Ctrl", () => {
  it("Shift+wheel, a sideways wheel and a wheel during a drag are left to the browser: they scroll as before", () => {
    const t = show(2, 1500, 200);
    expect(t.wheel({ deltaY: NOTCH, shiftKey: true })).toBe(false);
    expect(t.wheel({ deltaX: NOTCH })).toBe(false);
    expect(t.wheel({ deltaX: 20, deltaY: NOTCH })).toBe(false);
    expect(t.wheel({ deltaY: NOTCH, buttons: 1 })).toBe(false);
    expect(t.zoom()).toBe(2);
    expect(t.view.scrollLeft).toBe(200);
  });

  it("Ctrl+wheel (and a touchpad pinch, which Chromium sends as one) zooms the timeline, not the page", () => {
    const pageZoom = vi.fn();
    const uninstall = installCtrlWheelPageZoom(window, pageZoom);
    try {
      const t = show(2, 1500, 200);
      const x = t.playheadX();
      expect(t.wheel({ deltaY: -NOTCH, ctrlKey: true })).toBe(true);
      expect(t.zoom()).toBeCloseTo(2 * STEP, 9);
      expect(t.playheadX()).toBeCloseTo(x, 6);
      expect(pageZoom).not.toHaveBeenCalled();
      // Anywhere else Ctrl+wheel still zooms the page.
      document.getElementById("elsewhere")!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -NOTCH, ctrlKey: true }));
      expect(pageZoom).toHaveBeenCalledTimes(1);
    } finally {
      uninstall();
    }
  });

  it("the zoom slider zooms as before, from where the view is scrolled to (only the wheel keeps the playhead in place)", () => {
    const t = show(2, 1500, 200);
    // The slider is the workspace's: its zoom reaches the timeline as a prop, with no wheel before it.
    t.slide(3);
    expect(t.zoom()).toBe(3);
    expect(parseFloat((t.view.firstElementChild as HTMLElement).style.width)).toBe(NAMES + Math.round(LANES_AT_1 * 3) + 16);
    expect(t.view.scrollLeft).toBe(200);
    // And a wheel zoom after it still keeps the playhead where the slider left it.
    const x = t.playheadX();
    t.wheel({ deltaY: -NOTCH });
    expect(t.playheadX()).toBeCloseTo(x, 6);
  });
});
