// @vitest-environment jsdom
/**
 * The stage's picking: a click in the preview selects what the artist can see.
 * jsdom has no layout, so the stack of nodes under the pointer is supplied; the
 * rule under test is which of them may be picked.
 */
import { describe, expect, it } from "vitest";
import { createStage } from "../src/renderer/src/mograph-stage/stage.js";
import { starterSpec, type MographSpec } from "../src/shared/mograph/spec.js";

function twoScenes(): MographSpec {
  const spec = starterSpec("Scenes");
  spec.meta.durationMs = 4000;
  spec.elements = [
    { id: "s1", type: "group", props: { x: 0, y: 0, width: 1280, height: 720 } },
    { id: "s1-heading", type: "text", parent: "s1", text: "First", props: { x: 100, y: 300, width: 1000, fontSize: 80 } },
    { id: "s2", type: "group", props: { x: 0, y: 0, width: 1280, height: 720, opacity: 0 } },
    { id: "s2-text", type: "text", parent: "s2", text: "Second", props: { x: 100, y: 300, width: 1000, fontSize: 80 } },
    { id: "ghost", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#000000", opacity: 0 } },
  ];
  spec.tracks = [
    { target: "s1", property: "opacity", keyframes: [{ t: 1800, value: 1 }, { t: 2000, value: 0 }] },
    { target: "s2", property: "opacity", keyframes: [{ t: 2000, value: 0 }, { t: 2200, value: 1 }] },
  ];
  return spec;
}

async function stageWith(spec: MographSpec) {
  document.body.innerHTML = '<div id="host"></div>';
  const host = document.getElementById("host") as HTMLElement;
  const stage = createStage(document, host);
  const loaded = await stage.load(spec, "cascade-media://mograph-test/");
  expect(loaded.errors).toEqual([]);
  const node = (id: string): Element => host.querySelector(`[data-el="${id}"]`)!;
  // Later elements are drawn on top: the pointer is over all of them, topmost first.
  document.elementsFromPoint = () => ["ghost", "s2-text", "s2", "s1-heading", "s1"].map(node);
  return stage;
}

describe("stage picking", () => {
  it("picks the element that is showing, not an invisible one lying on top of it", async () => {
    const stage = await stageWith(twoScenes());
    stage.seek(500);
    // On top are a fully transparent shape and the text of a scene that has not faded in yet.
    expect(stage.hits(600, 340)[0]).toBe("s1-heading");
  });

  it("reports everything that can be picked there, topmost first, each once", async () => {
    const spec = twoScenes();
    spec.tracks = [];
    spec.elements.find((e) => e.id === "s2")!.props!.opacity = 1;
    const stage = await stageWith(spec);
    const pile = document.elementsFromPoint(0, 0);
    document.elementsFromPoint = () => pile.flatMap((node) => [node, node]); // the letters of a text are in the pile too
    expect(stage.hits(600, 340)).toEqual(["s2-text", "s1-heading"]);
  });

  it("follows the playhead: once the next scene is up, its element is the one picked", async () => {
    const stage = await stageWith(twoScenes());
    stage.seek(3000);
    expect(stage.hits(600, 340)[0]).toBe("s2-text");
  });

  it("picks nothing where everything under the pointer is invisible, and never a group", async () => {
    const stage = await stageWith(twoScenes());
    stage.seek(2000); // the cut: both scenes are at opacity 0
    expect(stage.hits(600, 340)).toEqual([]);
  });
});

describe("stage on a scaled display", () => {
  // The recorder shrinks the page by the display's scale so one spec pixel is one
  // device pixel. The browser then reports every box in shrunken units.
  const box = (x: number, y: number, w: number, h: number): DOMRect => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;

  it("still measures in spec pixels, so the layout check judges the same numbers on every display", async () => {
    const stage = await stageWith(twoScenes());
    const zoom = 1 / 1.5;
    const host = document.getElementById("host") as HTMLElement;
    host.getBoundingClientRect = () => box(0, 0, 1280 * zoom, 720 * zoom);
    const heading = host.querySelector('[data-el="s1-heading"]') as HTMLElement;
    heading.getBoundingClientRect = () => box(100 * zoom, 300 * zoom, 1000 * zoom, 96 * zoom);
    stage.setZoom(zoom);
    const r = stage.rects()["s1-heading"];
    expect([r.x, r.y, r.w, r.h].map((v) => Math.round(v * 1000) / 1000)).toEqual([100, 300, 1000, 96]);
    expect(document.documentElement.style.zoom).toBe(String(zoom));
    const measured = stage.measure([500])[0].elements.find((e) => e.id === "s1-heading")!;
    expect(Math.round(measured.w)).toBe(1000);
  });

  it("looks under the right point when picking", async () => {
    const stage = await stageWith(twoScenes());
    const asked: number[][] = [];
    const pick = document.elementsFromPoint;
    document.elementsFromPoint = (x: number, y: number) => {
      asked.push([x, y]);
      return pick.call(document, x, y);
    };
    stage.setZoom(0.5);
    stage.seek(500);
    expect(stage.hits(600, 340)[0]).toBe("s1-heading");
    expect(asked).toEqual([[300, 170]]);
  });

  it("is unchanged at scale 1, and refuses a zoom that makes no sense", async () => {
    const stage = await stageWith(twoScenes());
    stage.setZoom(1);
    expect(document.documentElement.style.zoom).toBe("");
    expect(() => stage.setZoom(0)).toThrow(/zoom/i);
    expect(() => stage.setZoom(Number.NaN)).toThrow(/zoom/i);
  });
});

describe("stage at a higher resolution", () => {
  it("enlarges the finished picture without touching the layout, and still measures in spec pixels", async () => {
    const stage = await stageWith(twoScenes());
    const host = document.getElementById("host") as HTMLElement;
    const layout = host.innerHTML;
    stage.setZoom(0.8, 1.5);
    expect(host.style.transform).toBe("scale(1.5)");
    expect(host.innerHTML).toBe(layout);
    const k = 0.8 * 1.5;
    const rect = (x: number, y: number, w: number, h: number) => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;
    host.getBoundingClientRect = () => rect(0, 0, 1280 * k, 720 * k);
    (host.querySelector('[data-el="s1-heading"]') as HTMLElement).getBoundingClientRect = () => rect(100 * k, 300 * k, 1000 * k, 96 * k);
    const r = stage.rects()["s1-heading"];
    expect([r.x, r.y, r.w, r.h].map(Math.round)).toEqual([100, 300, 1000, 96]);
    stage.setZoom(1);
    expect(host.style.transform).toBe("");
  });
});
