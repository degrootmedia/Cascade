// @vitest-environment jsdom
/**
 * A suite result's actions (ResultActions.tsx, tasks/todo.md B1): the same actions in the same order in every suite,
 * as buttons and on right-click. "Use in…" is one button for one place, else a menu of them; a right-click lists the
 * places one by one and leaves out what is off.
 */
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResultActionBar, resultMenuItems, type ResultActionSpec } from "../src/renderer/src/components/production/ResultActions.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const click = (el: Element | null | undefined) =>
  act(async () => {
    expect(el, "the element to click").toBeTruthy();
    (el as HTMLElement).click();
  });
const words = (sel: string) => [...host.querySelectorAll(sel)].map((b) => b.textContent);
const bar = () => [...host.querySelector('[data-testid="result-actions"]')!.children].map((c) => c.textContent);

describe("the action bar", () => {
  it("puts the actions in the shared order, whatever order the suite gives them in", async () => {
    const spec: ResultActionSpec = { remove: { onClick: () => {} }, folder: { onClick: () => {} }, rename: { onClick: () => {} }, edit: { onClick: () => {} }, reference: { onClick: () => {} } };
    await render(createElement(ResultActionBar, { spec, buttonClass: "x" }));
    expect(bar()).toEqual(["Save as reference…", "Edit in Image Suite", "Show in folder", "Rename…", "Delete…"]);
    expect(host.querySelector<HTMLButtonElement>("button:last-child")!.className).toBe("x danger");
  });

  it("one place to use it is a plain button with its own words", async () => {
    const onClick = vi.fn();
    await render(createElement(ResultActionBar, { spec: { use: [{ label: "Use as clip for shot…", onClick, testId: "clip" }], folder: { onClick: () => {} } } }));
    expect(bar()).toEqual(["Use as clip for shot…", "Show in folder"]);
    await click(host.querySelector('[data-testid="clip"]'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("several places are a Use in… menu: it opens, picks, and closes on Escape or a click away", async () => {
    const frame = vi.fn();
    const video = vi.fn();
    await render(
      createElement(ResultActionBar, {
        spec: {
          use: [
            { label: "Use as frame for shot…", onClick: frame },
            { label: "Add to Mograph video…", onClick: video, disabled: true, title: "No video yet." },
          ],
        },
      })
    );
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="result-use"]')!;
    expect(toggle.textContent).toBe("Use in… ▾");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(words('[role="menu"] [role="menuitem"]')).toEqual(["Use as frame for shot…", "Add to Mograph video…"]);
    const off = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1];
    expect(off.disabled).toBe(true);
    expect(off.title).toBe("No video yet.");
    await click(host.querySelector('[role="menuitem"]'));
    expect(frame).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="menu"]')).toBeNull();

    await click(toggle);
    await act(async () => void host.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector('[role="menu"]')).toBeNull();
    await click(toggle);
    await act(async () => void document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(video).not.toHaveBeenCalled();
  });

  it("a Use in… menu whose places are all off is off, saying why", async () => {
    await render(createElement(ResultActionBar, { spec: { use: [{ label: "A…", onClick: () => {}, disabled: true, title: "Why not." }, { label: "B…", onClick: () => {}, disabled: true }] } }));
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="result-use"]')!;
    expect(toggle.disabled).toBe(true);
    expect(toggle.title).toBe("Why not.");
  });
});

describe("the right-click items", () => {
  it("list the places one by one, then the rest in order, leave out what is off, and end with a line", async () => {
    const close = vi.fn();
    const reference = vi.fn();
    const spec: ResultActionSpec = {
      use: [
        { label: "Use as frame for shot…", onClick: () => {}, disabled: true },
        { label: "Add to Mograph video…", onClick: () => {} },
      ],
      remove: { onClick: () => {} },
      reference: { onClick: reference },
      edit: { onClick: () => {}, label: "Edit this image" },
    };
    await render(createElement(Fragment, null, resultMenuItems(spec, close)));
    expect(words(".ctx-item")).toEqual(["Add to Mograph video…", "Save as reference…", "Edit this image", "Delete…"]);
    expect(host.querySelector(".ctx-item:last-of-type")!.className).toBe("ctx-item danger");
    expect(host.lastElementChild!.className).toBe("ctx-sep");
    await click([...host.querySelectorAll(".ctx-item")][1]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(reference).toHaveBeenCalledTimes(1);
  });

  it("are nothing when every action is off", () => {
    expect(resultMenuItems({ use: [{ label: "A…", onClick: () => {}, disabled: true }] }, () => {})).toBeNull();
  });
});
