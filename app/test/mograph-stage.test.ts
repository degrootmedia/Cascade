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
    expect(stage.hit(600, 340)).toBe("s1-heading");
  });

  it("follows the playhead: once the next scene is up, its element is the one picked", async () => {
    const stage = await stageWith(twoScenes());
    stage.seek(3000);
    expect(stage.hit(600, 340)).toBe("s2-text");
  });

  it("picks nothing where everything under the pointer is invisible, and never a group", async () => {
    const stage = await stageWith(twoScenes());
    stage.seek(2000); // the cut: both scenes are at opacity 0
    expect(stage.hit(600, 340)).toBeNull();
  });
});
