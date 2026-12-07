// @vitest-environment jsdom
/**
 * ShotPicker: a suite's result going onto one of the storyboard's shots (Mograph Suite's "Use in storyboard").
 * The production's shots in storyboard order, under their scenes when there is more than one; typing filters, Enter
 * picks the first match, arrows move between shots, Escape cancels.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Production } from "../src/shared/ipc.js";
import { ShotPicker, pickableShots, type PickableShot } from "../src/renderer/src/components/production/ShotPicker.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const production = (): Production =>
  ({
    meta: { id: "prod-1", name: "Test", folder: "x", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 3 },
    scenes: [
      {
        number: 1,
        title: "Opening",
        shots: [
          { id: "s1", number: "0100", audio: "", visual: "  The city at night. ", artwork: "boards/0100/shot-0100.jpg" },
          { id: "s2", number: "0200", audio: "", visual: "A train arrives.", videoPath: "references/train.mp4" },
        ],
      },
      { number: 2, title: "End", shots: [{ id: "s3", number: "0300", audio: "", visual: "" }] },
    ],
  }) as unknown as Production;

let root: Root;
let picked: string[];
let cancelled: number;
let result: () => Promise<void>;
beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div>';
  root = createRoot(document.getElementById("host")!);
  picked = [];
  cancelled = 0;
  result = () => new Promise(() => undefined);
});
afterEach(() => act(() => root.unmount()));

async function show(shots: PickableShot[] = pickableShots(production())): Promise<void> {
  await act(async () =>
    root.render(
      createElement(ShotPicker, {
        title: "Use this video on a shot",
        shots,
        onPick: (s: PickableShot) => {
          picked.push(s.id);
          return result();
        },
        onCancel: () => void cancelled++,
      })
    )
  );
}
const search = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input[aria-label="Find a shot"]')!;
const tiles = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>(".shot-pick-tile")];
const key = (el: Element, k: string): Promise<void> => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
const type = (text: string): Promise<void> =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(search(), text);
    search().dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("pickableShots", () => {
  it("lists the shots in storyboard order with their scene, picture and whether they play a clip", () => {
    expect(pickableShots(production())).toEqual([
      { id: "s1", number: "0100", visual: "The city at night.", scene: "Opening", thumb: "cascade-media://prod-1/boards%2F0100%2Fshot-0100.jpg?thumb=1", hasClip: false },
      { id: "s2", number: "0200", visual: "A train arrives.", scene: "Opening", thumb: expect.stringContaining("references%2Ftrain.mp4"), hasClip: true },
      { id: "s3", number: "0300", visual: "", scene: "End", thumb: null, hasClip: false },
    ]);
  });
});

describe("ShotPicker", () => {
  it("shows the shots under their scenes, the search focused", async () => {
    await show();
    expect([...document.querySelectorAll(".shot-pick-scene")].map((h) => h.textContent)).toEqual(["Opening", "End"]);
    expect(tiles().map((t) => t.textContent)).toEqual(["Shot 0100The city at night.", "Shot 0200Has a clipA train arrives.", "Shot 0300No description yet."]);
    expect(document.activeElement).toBe(search());
  });

  it("no scene headings when there is one scene", async () => {
    await show(pickableShots(production()).slice(0, 2));
    expect(document.querySelector(".shot-pick-scene")).toBeNull();
  });

  it("typing filters by number or words, and Enter picks the first match", async () => {
    await show();
    await type("train");
    expect(tiles().map((t) => t.dataset.shot)).toEqual(["s2"]);
    await type("0300");
    expect(tiles().map((t) => t.dataset.shot)).toEqual(["s3"]);
    await type("nothing like it");
    expect(document.querySelector(".shot-pick-empty")!.textContent).toBe("No shot matches.");
    await type("city");
    await key(search(), "Enter");
    expect(picked).toEqual(["s1"]);
  });

  it("arrows move between the shots", async () => {
    await show();
    await key(search(), "ArrowDown");
    expect(document.activeElement).toBe(tiles()[0]);
    await key(tiles()[0], "ArrowDown");
    await key(tiles()[1], "ArrowDown");
    await key(tiles()[2], "ArrowDown");
    expect(document.activeElement).toBe(tiles()[2]);
    await key(tiles()[2], "ArrowUp");
    expect(document.activeElement).toBe(tiles()[1]);
  });

  it("while a pick runs the shots are off and the picked one says so; Escape does nothing until it ends", async () => {
    await show();
    await act(async () => tiles()[1].click());
    expect(tiles().every((t) => t.disabled)).toBe(true);
    expect(tiles()[1].querySelector(".shot-pick-visual")!.textContent).toBe("Putting it on this shot…");
    await act(async () => tiles()[0].click());
    expect(picked).toEqual(["s2"]);
    await key(search(), "Escape");
    expect(cancelled).toBe(0);
  });

  it("Escape and a click outside cancel", async () => {
    await show();
    await key(search(), "Escape");
    expect(cancelled).toBe(1);
    await act(async () => void document.querySelector(".modal-backdrop")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(cancelled).toBe(2);
  });

  it("an error shows in the picker and the shots can be picked again", async () => {
    result = async () => {
      throw new Error("That export is gone. Export the video again.");
    };
    await show();
    await act(async () => tiles()[0].click());
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')!.textContent).toBe("That export is gone. Export the video again."));
    expect(tiles()[0].disabled).toBe(false);
  });

  it("says so when the production has no shots", async () => {
    await show([]);
    expect(document.querySelector(".shot-pick-empty")!.textContent).toBe("This production has no shots yet.");
  });
});
