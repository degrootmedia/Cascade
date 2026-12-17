/**
 * Feature #77: Left/Right step through enlarged references on the Design
 * page the way they step through enlarged storyboard frames (the storyboard
 * half is pinned by board-history.test.ts and must stay as it is).
 *
 * The order is the page's own: Uncategorized, then each category top to
 * bottom, each grid left to right. What the page isn't showing (a collapsed
 * category) or can't enlarge (audio, a card with no picture) is skipped, the
 * ends stop (no wraparound, like the storyboard), and keys typed into a
 * field or a dialog over the viewer never step.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { ReferenceCategorySection, RefFigure, adjacentZoomableRef } from "../src/renderer/src/components/production/references.js";
import { MediaLightbox } from "../src/renderer/src/components/common/MediaLightbox.js";

const W = globalThis.window as unknown as {
  Event: typeof Event;
  KeyboardEvent: typeof KeyboardEvent;
  MouseEvent: typeof MouseEvent;
  localStorage: Storage;
  cascade: Record<string, unknown>;
};
W.cascade = { showImageMenu: async () => {} };

const CATEGORIES = [{ id: "cA", name: "Vehicles" }, { id: "cB", name: "Sets" }];
/** Stored out of display order on purpose: the page groups by category. */
const ITEMS = [
  { id: "b1", name: "Garage", categoryId: "cB", imagePath: "references/garage.png", shotIds: [] },
  { id: "a1", name: "Hero car", categoryId: "cA", imagePath: "references/hero-car.png", shotIds: [] },
  { id: "u1", name: "Loose still", imagePath: "references/loose.png", shotIds: [] },
  { id: "a2", name: "Car pass", categoryId: "cA", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] },
  { id: "a3", name: "Engine hum", categoryId: "cA", media: "audio", mediaPath: "references/hum.mp3", shotIds: [] },
  { id: "a4", name: "No picture yet", categoryId: "cA", shotIds: [] },
  { id: "b2", name: "Rooftop", categoryId: "cB", imagePath: "references/rooftop.png", shotIds: [] },
];

const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
function mountInto(element: ReturnType<typeof createElement>): HTMLDivElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => { root.render(element); });
  return host;
}
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => { m.root.unmount(); });
    document.body.removeChild(m.host);
  }
  W.localStorage.clear();
});

let prodSeq = 0;
function renderSection(items: unknown[] = ITEMS, extra: Record<string, unknown> = {}): HTMLDivElement {
  const noop = () => {};
  return mountInto(createElement(ReferenceCategorySection, {
    prodId: `nav-${++prodSeq}`,
    categories: CATEGORIES,
    items,
    onAddCategory: noop,
    onRenameCategory: noop,
    onAddReference: noop,
    onAttach: noop,
    onRemove: noop,
    onRename: noop,
    onMove: noop,
    onReorder: noop,
    onGenerate: noop,
    onRescan: noop,
    ...extra,
  } as never));
}

const lightbox = (): HTMLElement | null => document.body.querySelector(".prod-ref-lightbox");
const caption = (): string => lightbox()?.querySelector("figcaption")?.textContent ?? "";
/** The reference the enlarged view shows, by its name in the caption. */
const shown = (): string | null => (lightbox() ? caption().split(" — ")[0].split(" · ")[0] : null);
const tile = (host: HTMLElement, id: string): HTMLElement => host.querySelector(`[data-ref-zoom="${id}"]`) as HTMLElement;
function open(host: HTMLElement, id: string): void {
  const button = tile(host, id).querySelector(".prod-ref-zoom") as HTMLButtonElement;
  expect(button, `magnifier of ${id}`).toBeTruthy();
  act(() => { button.click(); });
}
function press(key: string, target: EventTarget = document.body): KeyboardEvent {
  const ev = new W.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(ev); });
  return ev;
}
function panel(host: HTMLElement, name: string): HTMLElement {
  return Array.from(host.querySelectorAll<HTMLElement>(".prod-category")).find((p) => (p.querySelector(".prod-category-name") as HTMLInputElement).value === name)!;
}

describe("adjacentZoomableRef (the page's own order)", () => {
  it("steps along the rendered tiles and stops at both ends", () => {
    const root = document.createElement("div");
    root.innerHTML = '<figure data-ref-zoom="x"></figure><figure></figure><section><figure data-ref-zoom="y"></figure><figure data-ref-zoom="z"></figure></section>';
    expect(adjacentZoomableRef(root, "x", 1)).toBe("y");
    expect(adjacentZoomableRef(root, "y", 1)).toBe("z");
    expect(adjacentZoomableRef(root, "z", 1), "no wraparound at the end").toBeNull();
    expect(adjacentZoomableRef(root, "z", -1)).toBe("y");
    expect(adjacentZoomableRef(root, "x", -1), "no wraparound at the start").toBeNull();
    expect(adjacentZoomableRef(root, "gone", 1)).toBeNull();
    expect(adjacentZoomableRef(null, "x", 1)).toBeNull();
  });
});

describe("Design references: Left/Right in the enlarged view", () => {
  it("steps through every enlargeable reference in display order, both ways, and stops at the ends", () => {
    const host = renderSection();
    open(host, "u1");
    expect(shown()).toBe("Loose still");
    // The same on-screen cue the storyboard's enlarged frame carries.
    expect(caption()).toContain("use ← → to move between references");

    const forward: Array<string | null> = [];
    for (let i = 0; i < 6; i++) { press("ArrowRight"); forward.push(shown()); }
    // Uncategorized, then Vehicles (audio and the empty card are passed over), then Sets; the last one holds.
    expect(forward).toEqual(["Hero car", "Car pass", "Garage", "Rooftop", "Rooftop", "Rooftop"]);

    const back: Array<string | null> = [];
    for (let i = 0; i < 6; i++) { press("ArrowLeft"); back.push(shown()); }
    expect(back).toEqual(["Garage", "Car pass", "Hero car", "Loose still", "Loose still", "Loose still"]);
    expect(document.body.querySelectorAll(".prod-ref-lightbox"), "one enlarged view at a time").toHaveLength(1);
  });

  it("consumes the arrow keys it acts on, like the storyboard", () => {
    const host = renderSection();
    open(host, "a1");
    expect(press("ArrowRight").defaultPrevented).toBe(true);
    expect(press("ArrowLeft").defaultPrevented).toBe(true);
  });

  it("Enter or Space on the magnifier still focused behind the view does not pull it back to the first one", () => {
    const host = renderSection();
    open(host, "u1");
    press("ArrowRight");
    press("ArrowRight");
    expect(shown()).toBe("Car pass");
    // What the browser does with Enter/Space on the focused button: a click on it.
    open(host, "u1");
    expect(shown()).toBe("Car pass");
    // Once the view is closed, the same button opens its own reference as always.
    press("Escape");
    expect(lightbox()).toBeNull();
    open(host, "u1");
    expect(shown()).toBe("Loose still");
  });

  it("starts from whichever reference was opened, not from the first", () => {
    const host = renderSection();
    open(host, "b1");
    press("ArrowLeft");
    expect(shown()).toBe("Car pass");
  });

  it("moves through only the references the page is showing: a collapsed category is passed over", () => {
    const host = renderSection();
    act(() => { (panel(host, "Vehicles").querySelector(".prod-category-toggle") as HTMLButtonElement).click(); });
    expect(tile(host, "a1"), "the collapsed category's tiles are not shown").toBeNull();
    open(host, "u1");
    press("ArrowRight");
    expect(shown()).toBe("Garage");
    press("ArrowLeft");
    expect(shown()).toBe("Loose still");
  });

  it("a video reference plays as it does when opened directly, and stops when stepped off", () => {
    const host = renderSection();
    open(host, "a2");
    const direct = lightbox()!.querySelector("video")!;
    const directShape = { src: direct.getAttribute("src"), autoplay: direct.autoplay, loop: direct.loop, controls: direct.controls };
    expect(directShape).toEqual({ src: expect.stringContaining("car-pass.mp4"), autoplay: true, loop: true, controls: true });
    press("Escape");
    expect(lightbox()).toBeNull();

    open(host, "a1");
    expect(lightbox()!.querySelector("video")).toBeNull();
    press("ArrowRight");
    const stepped = lightbox()!.querySelector("video")!;
    expect({ src: stepped.getAttribute("src"), autoplay: stepped.autoplay, loop: stepped.loop, controls: stepped.controls }).toEqual(directShape);
    // Stepping away removes the player with its view, exactly as closing does: nothing is left playing.
    press("ArrowRight");
    expect(shown()).toBe("Garage");
    expect(document.body.querySelector("video.prod-ref-lightbox-video")).toBeNull();
    expect(stepped.isConnected).toBe(false);
  });

  it("never steps for keys typed into a text field, a dropdown, an editor, or a dialog over the view", () => {
    const host = renderSection();
    open(host, "a1");
    const rename = tile(host, "a1").querySelector(".prod-ref-edit-name") as HTMLInputElement;
    const textarea = document.body.appendChild(document.createElement("textarea"));
    const select = document.body.appendChild(document.createElement("select"));
    const editor = document.body.appendChild(document.createElement("div"));
    editor.setAttribute("contenteditable", "true");
    Object.defineProperty(editor, "isContentEditable", { value: true });
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.className = "modal-backdrop confirm-layer";
    const dialogButton = dialog.appendChild(document.createElement("button"));
    try {
      for (const field of [rename, textarea, select, editor, dialogButton]) {
        for (const k of ["ArrowLeft", "ArrowRight"]) {
          const ev = press(k, field);
          expect(shown(), `${k} in <${field.tagName.toLowerCase()}>`).toBe("Hero car");
          expect(ev.defaultPrevented, "the field keeps its own arrow key").toBe(false);
        }
      }
      // Escape in the dialog is the dialog's: the view behind it stays open.
      press("Escape", dialogButton);
      expect(shown()).toBe("Hero car");
    } finally {
      for (const el of [textarea, select, editor, dialog]) el.remove();
    }
    // Outside those, the keys work as before.
    press("ArrowRight");
    expect(shown()).toBe("Car pass");
  });

  it("leaves the grid's selection alone, and Escape / the close button return to the grid", () => {
    const host = renderSection();
    const selected = (): string[] => Array.from(host.querySelectorAll<HTMLElement>(".prod-ref.selected")).map((el) => el.dataset.refZoom ?? "");
    open(host, "u1");
    press("ArrowRight");
    press("ArrowRight");
    expect(selected(), "opening and stepping select nothing").toEqual([]);
    press("Escape");
    expect(lightbox()).toBeNull();
    expect(selected()).toEqual([]);

    // With a tile selected beforehand, stepping away from it keeps that selection.
    act(() => { tile(host, "b1").dispatchEvent(new W.MouseEvent("click", { bubbles: true })); });
    expect(selected()).toEqual(["b1"]);
    open(host, "b1");
    press("ArrowLeft");
    expect(shown()).toBe("Car pass");
    expect(selected()).toEqual(["b1"]);
    act(() => { (lightbox()!.querySelector(".media-lightbox-close") as HTMLButtonElement).click(); });
    expect(lightbox()).toBeNull();
    expect(selected()).toEqual(["b1"]);
    // Closed: the arrows do nothing more.
    press("ArrowRight");
    expect(lightbox()).toBeNull();
  });

  it("keeps the enlarged image's zoom controls, starting each reference at fit", () => {
    const host = renderSection();
    open(host, "a1");
    const load = (): void => {
      const img = lightbox()!.querySelector(".media-lightbox-stage img") as HTMLImageElement;
      Object.defineProperty(img, "naturalWidth", { value: 800, configurable: true });
      Object.defineProperty(img, "naturalHeight", { value: 600, configurable: true });
      act(() => { img.dispatchEvent(new W.Event("load", { bubbles: true })); });
    };
    const pct = (): string => lightbox()!.querySelector(".media-lightbox-pct")?.textContent ?? "";
    load();
    press("+");
    expect(pct()).toBe("125%");
    press("0");
    expect(pct()).toBe("100%");
    press("+");
    press("ArrowLeft");
    expect(shown()).toBe("Loose still");
    load();
    expect(pct(), "a stepped-to reference opens at fit").toBe("100%");
    act(() => { (lightbox()!.querySelector('.media-lightbox-tools button[title^="Zoom in"]') as HTMLButtonElement).click(); });
    expect(pct()).toBe("125%");
  });

  it("closes the enlarged view when its reference is deleted from the page", () => {
    const host = renderSection();
    const root = mounted[mounted.length - 1].root;
    open(host, "a1");
    expect(shown()).toBe("Hero car");
    const noop = () => {};
    act(() => {
      root.render(createElement(ReferenceCategorySection, {
        prodId: `nav-${prodSeq}`, categories: CATEGORIES, items: ITEMS.filter((r) => r.id !== "a1"),
        onAddCategory: noop, onRenameCategory: noop, onAddReference: noop, onAttach: noop, onRemove: noop,
        onRename: noop, onMove: noop, onReorder: noop, onGenerate: noop, onRescan: noop,
      } as never));
    });
    expect(lightbox()).toBeNull();
    // Nothing is left "enlarged": a later open starts cleanly.
    open(host, "u1");
    press("ArrowRight");
    expect(shown()).toBe("Car pass");
  });
});

describe("outside the Design page", () => {
  it("a moodboard tile's enlarged view is its own: no stepping, the usual hint", () => {
    const noop = () => {};
    const host = mountInto(createElement(RefFigure, {
      variant: "node", prodId: "mb", refItem: ITEMS[1], onAttach: noop, onRemove: noop, onRename: noop, onReorder: noop,
    } as never));
    expect(host.querySelector("[data-ref-zoom]"), "not part of any Design order").toBeNull();
    act(() => { (host.querySelector(".prod-ref-zoom") as HTMLButtonElement).click(); });
    expect(shown()).toBe("Hero car");
    expect(caption()).toContain("scroll to zoom");
    expect(caption()).not.toContain("←");
    expect(press("ArrowRight").defaultPrevented).toBe(false);
    expect(shown()).toBe("Hero car");
    press("Escape");
    expect(lightbox()).toBeNull();
  });

  it("the shared viewer still steps for its other callers, and only when they ask", () => {
    const navigate = vi.fn();
    const close = vi.fn();
    mountInto(createElement(MediaLightbox, { name: "Shot 0100", src: "x.png", kind: "image", onClose: close, onNavigate: navigate } as never));
    press("ArrowRight");
    press("ArrowLeft");
    expect(navigate.mock.calls).toEqual([[1], [-1]]);
    press("Escape");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
