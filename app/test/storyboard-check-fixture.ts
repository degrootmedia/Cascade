/** The board and the spec built to it that the storyboard render check tests share. */
import type { MographElement, MographSpec } from "../src/shared/mograph/spec.js";
import type { StoryboardDraft } from "../src/shared/mograph/storyboard.js";

/** Three shots: intro 0-2 s, route 2-5 s, end 5-7 s; the hook by 0.6 s, a final hold of 1 s (from 6 s). */
export const board = (): StoryboardDraft => ({
  shots: [
    { id: "intro", startMs: 0, endMs: 2000, read: "Metro at night" },
    { id: "route", startMs: 2000, endMs: 5000, read: "Your route, drawn" },
    { id: "end", startMs: 5000, endMs: 7000, read: "Ride with us" },
  ],
  hookMs: 600,
  holdMs: 1000,
});

/** A spec built to the board: one folder per shot with its in/out, a backdrop that runs under every shot, every move done by 6 s. */
export function built(): MographSpec {
  return {
    version: 1,
    kind: "2d",
    approach: { id: "explainer", reason: "Three short shots told with words and a line." },
    meta: { title: "Metro", width: 1280, height: 720, fps: 30, durationMs: 7000, background: "#0d1117" },
    folders: { intro: { out: 2000 }, route: { in: 2000, out: 5000 }, end: { in: 5000 } },
    elements: [
      { id: "title", type: "text", folder: "intro", text: "Metro at night", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#f0f6fc", opacity: 0 } },
      { id: "line", type: "shape", folder: "route", shape: "rect", props: { x: 100, y: 360, width: 600, height: 6, fill: "#e5534b" } },
      { id: "logo", type: "text", folder: "end", text: "Ride with us", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#f0f6fc", opacity: 0 } },
    ],
    tracks: [
      { target: "title", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 400, value: 1 }] },
      { target: "line", property: "x", keyframes: [{ t: 2000, value: 100 }, { t: 4000, value: 500 }] },
      { target: "logo", property: "opacity", keyframes: [{ t: 5000, value: 0 }, { t: 5800, value: 1 }] },
    ],
  };
}

export const el = (spec: MographSpec, id: string): MographElement => spec.elements.find((e) => e.id === id)!;
export const oneShot = (): StoryboardDraft => ({ shots: [{ id: "film", startMs: 0, endMs: 7000, read: "Metro at night" }], hookMs: 600, holdMs: 1000 });
