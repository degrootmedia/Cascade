// @vitest-environment jsdom
/**
 * Parenting on the stage. The children of an element that is not a group are drawn in a holder right after it,
 * which takes its transform and nothing else: they move, turn and scale with it, but its opacity, blur and look
 * stay its own. A group's children stay inside the group's node, as before. jsdom has no layout, so where things
 * land on screen (and in the exported video) is checked in the real app (scripts/mograph-verify-parent.mjs).
 */
import { describe, expect, it } from "vitest";
import { createStage, type StageApi } from "../src/renderer/src/mograph-stage/stage.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";

const BASE = "cascade-media://mograph-test/";

function spec(elements: MographSpec["elements"], tracks: MographSpec["tracks"] = []): MographSpec {
  const s = { ...starterSpec("Parents"), elements, tracks };
  const r = validateSpec(s);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}

async function stageWith(s: MographSpec): Promise<{ stage: StageApi; host: HTMLElement }> {
  document.body.innerHTML = '<div id="host"></div>';
  const host = document.getElementById("host") as HTMLElement;
  const stage = createStage(document, host);
  const loaded = await stage.load(s, BASE);
  expect(loaded.errors).toEqual([]);
  return { stage, host };
}

const node = (host: HTMLElement, id: string): HTMLElement => host.querySelector(`[data-el="${id}"]`) as HTMLElement;

describe("children of an element that is not a group", () => {
  const car = spec(
    [
      { id: "car", type: "shape", shape: "rect", props: { x: 100, y: 400, width: 300, height: 120, fill: "#ff0000", opacity: 0.5, blur: 4, rotate: 10 } },
      { id: "label", type: "text", parent: "car", text: "Taxi", props: { x: 20, y: -60 } },
      { id: "title", type: "text", text: "Street", props: { x: 400, y: 80 } },
    ],
    [{ target: "car", property: "x", keyframes: [{ t: 0, value: 100 }, { t: 2000, value: 900 }] }]
  );

  it("are in a holder right after it, behind what comes later", async () => {
    const { host } = await stageWith(car);
    const holder = node(host, "car").nextElementSibling as HTMLElement;
    expect(holder.className).toBe("m-hold");
    expect(holder.dataset.el).toBeUndefined();
    expect(node(host, "label").parentElement).toBe(holder);
    expect(holder.nextElementSibling).toBe(node(host, "title"));
  });

  it("the holder takes the transform, at every instant, and not the opacity or the blur", async () => {
    const { stage, host } = await stageWith(car);
    const holder = node(host, "car").nextElementSibling as HTMLElement;
    for (const t of [0, 1000, 2000]) {
      stage.seek(t);
      expect(holder.style.transform).toBe(node(host, "car").style.transform);
      expect(holder.style.transform).toContain(`translate(${100 + (800 * t) / 2000}px`);
    }
    expect(holder.style.opacity).toBe("");
    expect(holder.style.filter).toBe("");
    expect(node(host, "label").style.opacity).toBe("1");
  });

  it("a child listed before its parent is still drawn in the parent's holder", async () => {
    const s = spec([
      { id: "label", type: "text", parent: "car", text: "Taxi", props: { x: 20, y: -60 } },
      { id: "car", type: "shape", shape: "rect", props: { x: 100, y: 400, width: 300, height: 120, fill: "#ff0000" } },
    ]);
    const { host } = await stageWith(s);
    const holder = node(host, "car").nextElementSibling as HTMLElement;
    expect(node(host, "label").parentElement).toBe(holder);
  });

  it("are hidden and trimmed with it, and picked and measured by their own opacity", async () => {
    const s = spec([
      { id: "car", type: "shape", shape: "rect", out: 1000, props: { x: 100, y: 100, width: 300, height: 120, fill: "#ff0000", opacity: 0.02 } },
      { id: "label", type: "text", parent: "car", text: "Taxi", props: { x: 20, y: 20 } },
    ]);
    const { stage } = await stageWith(s);
    const [early, late] = stage.measure([500, 1500]);
    expect(early.elements.find((e) => e.id === "label")?.opacity).toBe(1);
    expect(late.elements.find((e) => e.id === "label")?.opacity ?? 0).toBe(0);
  });

  it("a group's children are inside its node, and fade with it, as before", async () => {
    const s = spec([
      { id: "panel", type: "group", props: { x: 0, y: 0, width: 640, height: 360, opacity: 0.5 } },
      { id: "label", type: "text", parent: "panel", text: "Hello", props: { x: 10, y: 10 } },
    ]);
    const { stage, host } = await stageWith(s);
    expect(node(host, "label").parentElement).toBe(node(host, "panel"));
    expect(host.querySelector(".m-hold")).toBeNull();
    expect(stage.measure([0])[0].elements.find((e) => e.id === "label")?.opacity).toBe(0.5);
  });

  it("a video with no parents has no holders", async () => {
    const { host } = await stageWith(starterSpec("Plain"));
    expect(host.querySelector(".m-hold")).toBeNull();
  });
});
