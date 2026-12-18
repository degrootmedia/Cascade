/**
 * The @ menu's picture zoom (ref-tag-menu.tsx): Shift+wheel over the open menu steps its pictures through 28, 48, 80,
 * 128 and 192 px, one step per notch, clamped; the plain wheel scrolls it instead. From 80 px it is a grid of tiles, where
 * Left/Right move one tile and Up/Down one row. The size is remembered on this computer (localStorage), read each time
 * the menu opens, and a storage that throws changes nothing but that. The menu is measured and placed on screen.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ReferencePromptEditor } from "../src/renderer/src/components/production/prompt-panel.js";
import { REF_TAG_SURFACES } from "../src/renderer/src/components/production/ref-tag-menu.js";
import type { PromptReference } from "../src/renderer/src/components/production/references.js";

// jsdom lays nothing out: the menu anchors at the caret's rectangle, which it does not measure.
const { Range: DomRange } = window as unknown as { Range: typeof globalThis.Range };
if (!DomRange.prototype.getBoundingClientRect) DomRange.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

const KEY = "cascade.refTagMenu.size";
const REFS: PromptReference[] = [
  { id: "r1", name: "Logo", artwork: "cascade-media://p/references/logo.png" },
  { id: "r2", name: "Lobby", artwork: "cascade-media://p/references/lobby.png" },
  { id: "r3", name: "City night", artwork: "" },
  { id: "r4", name: "Hero", artwork: "cascade-media://p/references/hero.png" },
  { id: "r5", name: "Theme", artwork: "", media: "audio" },
  { id: "r6", name: "Harbor", artwork: "cascade-media://p/references/harbor.png" },
  { id: "r7", name: "Gate", artwork: "cascade-media://p/references/gate.png" },
];

interface H {
  root: Root;
  host: HTMLDivElement;
  box: HTMLElement;
  value(): string;
}
const mounted: H[] = [];

function renderEditor(refs: PromptReference[] = REFS): H {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let latest = "";
  function Wrapper(): ReactElement {
    const [v, setV] = useState("");
    latest = v;
    return createElement(ReferencePromptEditor, { value: v, includeBrand: false, onChange: setV, references: refs, tagSurface: REF_TAG_SURFACES.videoDialog, className: "prod-prompt-drawer-text", placeholder: "type @" });
  }
  act(() => root.render(createElement(Wrapper)));
  const h = { root, host, box: host.querySelector(".prompt-content-editor") as HTMLElement, value: () => latest };
  mounted.push(h);
  return h;
}

/** Type `text` into the box with the caret at its end: "@" opens the menu. */
function type(h: H, text: string): void {
  act(() => {
    h.box.textContent = text;
    const r = document.createRange();
    r.setStart(h.box.firstChild as Node, text.length);
    r.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(r);
    h.box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function key(h: H, k: string): KeyboardEvent {
  const e = new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  act(() => {
    h.box.dispatchEvent(e);
  });
  return e;
}

const menu = (): HTMLElement => document.querySelector(".prod-ref-autocomplete") as HTMLElement;
const items = (): HTMLElement => menu().querySelector(".prod-ref-autocomplete-items") as HTMLElement;
/** The menu's picture size (px). */
const pic = (): number => parseInt(menu().style.getPropertyValue("--ref-pic"), 10);
const selectedName = (): string | null => menu().querySelector("button.selected")?.textContent ?? null;

function wheel(deltaY: number, init: WheelEventInit = {}): WheelEvent {
  const e = new window.WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true, ...init });
  act(() => {
    menu().dispatchEvent(e);
  });
  return e;
}
/** Shift+wheel as Chromium on Windows delivers it: the notch moved onto the horizontal axis, same sign. */
const zoom = (delta: number): WheelEvent => wheel(0, { shiftKey: true, deltaX: delta });

afterEach(() => {
  for (const h of mounted.splice(0)) {
    act(() => h.root.unmount());
    h.host.remove();
  }
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the @ menu's picture size", () => {
  it("Shift+wheel up makes the pictures one size bigger, down one smaller, clamped at both ends; the page does not scroll", () => {
    const h = renderEditor();
    type(h, "@");
    expect(pic()).toBe(28);
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      expect(zoom(-100).defaultPrevented).toBe(true);
      seen.push(pic());
    }
    expect(seen).toEqual([48, 80, 128, 192, 192]);
    seen.length = 0;
    for (let i = 0; i < 5; i++) {
      expect(zoom(100).defaultPrevented).toBe(true);
      seen.push(pic());
    }
    expect(seen).toEqual([128, 80, 48, 28, 28]);
    // A Shift+wheel left on the vertical axis (not every platform moves it) zooms the same way.
    wheel(-100, { shiftKey: true });
    expect(pic()).toBe(48);
  });

  it("one step per notch: a trackpad's small deltas add up to one step, and a change of direction starts over", () => {
    const h = renderEditor();
    type(h, "@");
    for (let i = 0; i < 4; i++) zoom(-10);
    expect(pic()).toBe(28);
    zoom(-10);
    expect(pic()).toBe(48);
    // One big delta is still one step.
    zoom(-400);
    expect(pic()).toBe(80);
    zoom(-40);
    zoom(10); // the other way: the 40 is dropped
    zoom(-40);
    expect(pic()).toBe(80);
    zoom(-10);
    expect(pic()).toBe(128);
  });

  it("the plain wheel scrolls the menu and leaves the size; a sideways swipe does neither; the page does not scroll", () => {
    const h = renderEditor();
    type(h, "@");
    let top = 0;
    Object.defineProperty(items(), "scrollTop", { configurable: true, get: () => top, set: (v: number) => (top = v) });
    expect(wheel(120).defaultPrevented).toBe(true);
    expect(top).toBe(120);
    wheel(-50);
    expect(top).toBe(70);
    for (let i = 0; i < 5; i++) wheel(-100);
    expect(pic()).toBe(28);
    top = 70;
    expect(wheel(0, { deltaX: 120 }).defaultPrevented).toBe(true);
    expect(top).toBe(70);
    expect(pic()).toBe(28);
  });

  it("the wheel listener is native and non-passive, on the menu itself", () => {
    const add = vi.spyOn(window.EventTarget.prototype, "addEventListener");
    const h = renderEditor();
    type(h, "@");
    const onMenu = add.mock.calls.filter((c, i) => c[0] === "wheel" && add.mock.contexts[i] === menu());
    expect(onMenu).toHaveLength(1);
    expect(onMenu[0][2]).toEqual({ passive: false });
  });

  it("a list at 28 and 48 px, a grid of tiles from 80 px: the name alone under the picture, the full tag on hover", () => {
    const h = renderEditor();
    type(h, "@Lo");
    expect(menu().className).toBe("prod-ref-autocomplete");
    expect([...items().querySelectorAll("button")].map((b) => [b.textContent, b.title])).toEqual([["@[Logo]", ""], ["@[Lobby]", ""]]);
    zoom(-100);
    expect(menu().className).toBe("prod-ref-autocomplete wide");
    expect(menu().classList.contains("grid")).toBe(false);
    zoom(-100);
    expect(menu().className).toBe("prod-ref-autocomplete grid");
    expect([...items().querySelectorAll("button")].map((b) => [b.textContent, b.title])).toEqual([["Logo", "@[Logo]"], ["Lobby", "@[Lobby]"]]);
    // The menu is told how many tiles it has, so a few do not make a wide empty grid.
    expect(menu().style.getPropertyValue("--ref-n")).toBe("2");
    expect(menu().querySelector("img")!.getAttribute("src")).toBe("cascade-media://p/references/logo.png");
    // A press on a tile still picks it.
    act(() => {
      items().querySelectorAll("button")[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(h.value()).toBe("@[Lobby]");
    expect(document.querySelector(".prod-ref-autocomplete")).toBeNull();
  });

  it("the hint is a line under the choices, not one of them: no button, out of the arrows' reach, and a press on it picks nothing", () => {
    const h = renderEditor();
    type(h, "@Lo");
    const hint = menu().querySelector(".prod-ref-autocomplete-hint") as HTMLElement;
    expect(hint.textContent).toBe("Alt+←→: type · Alt+↑↓: categoryShift+wheel: picture size");
    expect(hint.closest("button")).toBeNull();
    expect(menu().lastElementChild).toBe(hint);
    key(h, "ArrowDown");
    key(h, "ArrowDown");
    expect(selectedName()).toBe("@[Logo]");
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      hint.dispatchEvent(press);
    });
    expect(press.defaultPrevented).toBe(true); // the box keeps focus
    expect(h.value()).toBe("@Lo");
    expect(menu()).not.toBeNull();
  });

  it("is remembered on this computer: kept over a close and reopen, and in the next prompt box", () => {
    const a = renderEditor();
    type(a, "@");
    zoom(-100);
    zoom(-100);
    zoom(-100);
    expect(pic()).toBe(128);
    expect(window.localStorage.getItem(KEY)).toBe("128");
    key(a, "Escape");
    expect(document.querySelector(".prod-ref-autocomplete")).toBeNull();
    type(a, "@L");
    expect(pic()).toBe(128);
    key(a, "Escape");
    const b = renderEditor();
    type(b, "@");
    expect(pic()).toBe(128);
    expect(menu().classList.contains("grid")).toBe(true);
  });

  it("an unknown remembered value opens at 28", () => {
    window.localStorage.setItem(KEY, "100");
    const h = renderEditor();
    type(h, "@");
    expect(pic()).toBe(28);
  });

  it("a storage that throws on read and write, or is not there at all, leaves the menu working at 28", () => {
    vi.spyOn(window.Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage refused");
    });
    vi.spyOn(window.Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage full");
    });
    const h = renderEditor();
    type(h, "@");
    expect(pic()).toBe(28);
    zoom(-100);
    expect(pic()).toBe(48);
    key(h, "ArrowDown");
    key(h, "Enter");
    expect(h.value()).toBe("@[Lobby]");
    vi.restoreAllMocks();

    const own = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: storage is disabled");
      },
    });
    try {
      const g = renderEditor();
      type(g, "@");
      expect(pic()).toBe(28);
      zoom(-100);
      expect(pic()).toBe(48);
    } finally {
      if (own) Object.defineProperty(window, "localStorage", own);
      else delete (window as unknown as Record<string, unknown>).localStorage;
    }
  });
});

describe("the arrows in the @ menu", () => {
  /** Lay the grid out three tiles to a row (jsdom lays nothing out). */
  function threePerRow(): void {
    vi.spyOn(window.HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      const tiles = this.parentElement ? [...this.parentElement.children] : [];
      return Math.floor(tiles.indexOf(this) / 3) * 150;
    });
  }

  it("a grid: Left/Right one tile (round the ends), Up/Down one row of the laid-out columns, stopping at the ends", () => {
    window.localStorage.setItem(KEY, "128");
    threePerRow();
    const h = renderEditor();
    type(h, "@");
    expect(menu().classList.contains("grid")).toBe(true);
    const at = (): number => [...items().querySelectorAll("button")].findIndex((b) => b.classList.contains("selected"));
    const path: number[] = [];
    for (const k of ["ArrowRight", "ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowRight", "ArrowUp", "ArrowUp"]) {
      expect(key(h, k).defaultPrevented).toBe(true);
      path.push(at());
    }
    // 7 tiles, 3 to a row: 0 1 2 / 3 4 5 / 6.
    expect(path).toEqual([1, 0, 6, 0, 3, 6, 6, 3, 4, 1, 0]);
    key(h, "Enter");
    expect(h.value()).toBe("@[Logo]");
  });

  it("a list: Up/Down as before (round the ends), and Left/Right stay the box's", () => {
    const h = renderEditor();
    type(h, "@");
    expect(key(h, "ArrowUp").defaultPrevented).toBe(true);
    expect(selectedName()).toBe("@[Gate]");
    expect(key(h, "ArrowDown").defaultPrevented).toBe(true);
    expect(selectedName()).toBe("@[Logo]");
    expect(key(h, "ArrowRight").defaultPrevented).toBe(false);
    expect(key(h, "ArrowLeft").defaultPrevented).toBe(false);
    expect(selectedName()).toBe("@[Logo]");
  });

  it("the highlighted tag is scrolled into view after a zoom as well as after an arrow", () => {
    const scrolled: Element[] = [];
    const proto = window.HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
    const had = Object.getOwnPropertyDescriptor(proto, "scrollIntoView");
    proto.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const h = renderEditor();
      type(h, "@");
      key(h, "ArrowDown");
      key(h, "ArrowDown");
      const sel = menu().querySelector("button.selected");
      expect(scrolled.at(-1)).toBe(sel);
      scrolled.length = 0;
      zoom(-100);
      expect(scrolled).toEqual([menu().querySelector("button.selected")]);
      expect(selectedName()).toBe("@[City night]");
    } finally {
      if (had) Object.defineProperty(proto, "scrollIntoView", had);
      else delete proto.scrollIntoView;
    }
  });
});

describe("where the @ menu goes", () => {
  /** The caret at `caret`, and the menu `w` x `h` once laid out (jsdom lays nothing out). */
  function layout(caret: { left: number; top: number; bottom: number }, w: number, h: number): void {
    vi.spyOn(DomRange.prototype, "getBoundingClientRect").mockReturnValue({ ...caret, right: caret.left + 1, width: 1, height: caret.bottom - caret.top, x: caret.left, y: caret.top, toJSON: () => ({}) } as DOMRect);
    const { Element: DomElement } = window as unknown as { Element: typeof globalThis.Element };
    const plain = DomElement.prototype.getBoundingClientRect;
    vi.spyOn(DomElement.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.classList.contains("prod-ref-autocomplete") ? ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect) : plain.call(this);
    });
  }
  const at = (): [string, string] => [menu().style.left, menu().style.top];

  it("below the caret when it fits there", () => {
    layout({ left: 100, top: 100, bottom: 118 }, 300, 200);
    const h = renderEditor();
    type(h, "@");
    expect(at()).toEqual(["100px", "122px"]);
  });

  it("above the caret when there is no room below, and moved left to stay 8 px inside the window", () => {
    expect([window.innerWidth, window.innerHeight]).toEqual([1024, 768]);
    layout({ left: 1000, top: 600, bottom: 618 }, 600, 500);
    const h = renderEditor();
    type(h, "@");
    expect(at()).toEqual([`${1024 - 8 - 600}px`, `${600 - 4 - 500}px`]);
  });

  it("taller than the room on either side: on the roomier side, kept 8 px inside the window", () => {
    layout({ left: 20, top: 300, bottom: 318 }, 400, 700);
    const h = renderEditor();
    type(h, "@");
    // 438 px below, 288 above: below, pulled up to end 8 px from the bottom.
    expect(at()).toEqual(["20px", `${768 - 8 - 700}px`]);
  });
});
