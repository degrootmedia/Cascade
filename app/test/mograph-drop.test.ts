// @vitest-environment jsdom
/** Drag and drop in the Mograph editor: what each place takes, and that it shows it. (In the built app: scripts/mograph-verify-drop.mjs.) */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ASSET_DRAG, CHAT_DRAG, isAssetDrag, isChatDrag, isFileDrag, useDropTarget } from "../src/renderer/src/mograph/asset-drag.js";
import { useAssetImport, type AssetImport } from "../src/renderer/src/mograph/useAssetImport.js";
import type { MographController } from "../src/renderer/src/mograph/useMographProject.js";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("a picture dragged inside the app is an asset, though the browser offers it as a file too", () => {
  expect(isFileDrag({ types: ["Files"] })).toBe(true);
  const fromChat = { types: ["text/uri-list", "Files", ASSET_DRAG, CHAT_DRAG] };
  expect([isFileDrag(fromChat), isAssetDrag(fromChat), isChatDrag(fromChat)]).toEqual([false, true, true]);
  expect(isFileDrag({ types: ["text/plain"] })).toBe(false);
});

describe("a drop target", () => {
  const dropped = vi.fn();
  function Target() {
    const t = useDropTarget(isFileDrag, dropped);
    return createElement("section", { className: t.over ? "over" : "", ...t.on }, createElement("p"));
  }
  /** The event as the browser sends it; returns whether the page accepted the drag. */
  const send = (type: string, types: string[], on = "p", relatedTarget: Element | null = null): boolean => {
    const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { types, dropEffect: "none" }, relatedTarget });
    act(() => void host.querySelector(on)!.dispatchEvent(e));
    return e.defaultPrevented;
  };
  const lit = (): boolean => host.querySelector("section")!.className === "over";
  beforeEach(() => {
    dropped.mockClear();
    act(() => root.render(createElement(Target)));
  });

  it("lights up for what it takes, stays lit while the pointer moves inside it, and takes the drop", () => {
    expect(send("dragover", ["Files"])).toBe(true);
    expect(lit()).toBe(true);
    send("dragleave", ["Files"], "section", host.querySelector("p"));
    expect(lit()).toBe(true);
    expect(send("drop", ["Files"])).toBe(true);
    expect([dropped.mock.calls.length, lit()]).toEqual([1, false]);
  });

  it("goes dark when the drag leaves, and leaves anything else alone", () => {
    send("dragover", ["Files"]);
    send("dragleave", ["Files"], "section");
    expect(lit()).toBe(false);
    expect([send("dragover", ["text/plain"]), lit(), send("drop", ["text/plain"]), dropped.mock.calls.length]).toEqual([false, false, false, 0]);
  });
});

it("a file that cannot be used is named, also when a picture dropped with it is imported after that", async () => {
  const addMographAssetData = vi.fn(async () => [{ rel: "assets/a.png", name: "a.png", bytes: 1, kind: "image" }]);
  (window as unknown as { cascade: unknown }).cascade = { addMographAssetData };
  let files!: AssetImport;
  const ctl = { meta: { id: "p1" }, assets: [] } as unknown as MographController;
  act(() => root.render(createElement(() => ((files = useAssetImport(ctl)), null))));
  await act(async () => {
    files.addFiles([new File(["x"], "a.png", { type: "image/png" }), new File(["x"], "notes.txt", { type: "text/plain" })]);
    await vi.waitFor(() => expect(addMographAssetData).toHaveBeenCalled());
  });
  expect(files.error).toMatch(/^notes\.txt cannot be added/);
  expect(files.found).toBe("assets/a.png");
});
