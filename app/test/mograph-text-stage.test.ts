// @vitest-environment jsdom
/**
 * The stage while the artist types a text's words. A change of words only
 * fills those texts again (nothing is loaded again, nothing else is rebuilt),
 * and the result is exactly what a fresh load of the same spec draws: a frame
 * must never depend on what was on the stage before. The text being typed over
 * stays hidden through every redraw. jsdom has no layout, so where the editor
 * lands on screen is checked in the real app (scripts/mograph-verify-text.mjs).
 */
import { describe, expect, it } from "vitest";
import { createStage, type StageApi } from "../src/renderer/src/mograph-stage/stage.js";
import { setText } from "../src/shared/mograph/elements.js";
import { starterSpec, type MographSpec } from "../src/shared/mograph/spec.js";

const BASE = "cascade-media://mograph-test/";

async function stageIn(hostId: string, spec: MographSpec): Promise<{ stage: StageApi; host: HTMLElement }> {
  const host = document.getElementById(hostId) as HTMLElement;
  const stage = createStage(document, host);
  const loaded = await stage.load(spec, BASE);
  expect(loaded.errors).toEqual([]);
  return { stage, host };
}

/** Load `a`, then `b`, on one stage, and `b` alone on another: the two must be the same, at every instant asked. */
async function retextedAndFresh(a: MographSpec, b: MographSpec, id: string, times: number[]) {
  document.body.innerHTML = '<div id="typed"></div><div id="fresh"></div>';
  const typed = await stageIn("typed", a);
  const before = typed.host.querySelector(`[data-el="${id}"]`);
  const reloaded = await typed.stage.load(b, BASE);
  const fresh = await stageIn("fresh", b);
  const after = typed.host.querySelector(`[data-el="${id}"]`);
  for (const t of times) {
    typed.stage.seek(t);
    fresh.stage.seek(t);
    expect([t, typed.host.innerHTML]).toEqual([t, fresh.host.innerHTML]);
    expect(typed.stage.measure([t])[0].stateHash).toBe(fresh.stage.measure([t])[0].stateHash);
  }
  return { typed, fresh, before, after, reloaded };
}

describe("a change of words on the stage", () => {
  it("a plain text, same length (Hello -> Jello) with a typewriter track: redrawn, the same node, as a fresh load", async () => {
    const a = starterSpec("Hello");
    a.tracks.push({ target: "title", property: "chars", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 5 }] });
    const b = setText(a, "title", "Jello");
    const { typed, before, after } = await retextedAndFresh(a, b, "title", [0, 500, 1000, 2000]);
    expect(after).toBe(before);
    typed.stage.seek(2000);
    expect(after?.textContent).toBe("Jello");
  });

  it("a text split into words with a stagger track, now with more words", async () => {
    const a = starterSpec("Split");
    a.elements[0] = { ...a.elements[0], text: "One two", split: "words" };
    a.tracks = [{ target: "title", property: "opacity", stagger: 150, keyframes: [{ t: 0, value: 0 }, { t: 400, value: 1 }] }];
    const b = setText(a, "title", "One two three four");
    const { typed, before, after } = await retextedAndFresh(a, b, "title", [0, 300, 700, 3000]);
    expect(after).toBe(before);
    expect(typed.host.querySelectorAll('[data-el="title"] .m-unit')).toHaveLength(4);
  });

  it("a text split by a gsap tween, with a line break: the old split is given back first, the new words split", async () => {
    const a = starterSpec("Gsap split");
    a.elements[0] = { ...a.elements[0], text: "first line\nsecond" };
    a.tracks = [];
    a.gsap = { tweens: [{ target: "title", split: "words", from: { opacity: 0 }, stagger: 0.1, duration: 0.4, position: 0 }] };
    const b = setText(a, "title", "new words\nhere too");
    const { typed, after } = await retextedAndFresh(a, b, "title", [0, 200, 900]);
    expect(after?.textContent?.replace(/\s+/g, " ")).not.toMatch(/first|second/);
    expect(typed.stage.info().gsap).toBe(true);
  });

  it("a text inside a group, between two others, keeps its place", async () => {
    const a = starterSpec("Group");
    a.elements = [
      { id: "card", type: "group", props: { x: 100, y: 100, width: 600, height: 300, rotate: 10, scale: 1.2 } },
      { id: "card-bg", type: "shape", shape: "rect", parent: "card", props: { width: 600, height: 300, fill: "#223344" } },
      { id: "card-text", type: "text", parent: "card", text: "Inside", props: { x: 20, y: 20, width: 300, fontSize: 40 } },
      { id: "card-dot", type: "shape", shape: "ellipse", parent: "card", props: { x: 500, y: 20, width: 40, height: 40, fill: "#ffcc00" } },
    ];
    a.tracks = [];
    const b = setText(a, "card-text", "Inside, and much longer now");
    const { typed, before, after } = await retextedAndFresh(a, b, "card-text", [0]);
    expect(after).toBe(before);
    expect([...typed.host.querySelector('[data-el="card"]')!.children].map((n) => (n as HTMLElement).dataset.el)).toEqual(["card-bg", "card-text", "card-dot"]);
  });

  it("a stage that could not load an image is built again on the next change, a change of words too, so a file that came back shows", async () => {
    document.body.innerHTML = '<div id="h"></div>';
    const a = starterSpec("Missing");
    a.elements.push({ id: "pic", type: "image", src: "assets/missing.png", props: { x: 10, y: 10, width: 100, height: 100 } });
    const host = document.getElementById("h") as HTMLElement;
    const stage = createStage(document, host);
    const first = stage.load(a, BASE);
    // jsdom loads no image: say it failed, as a missing file does.
    (host.querySelector("img") as HTMLImageElement).onerror?.(new Event("error"));
    const r1 = await first;
    expect(r1.warnings.join()).toMatch(/could not load assets\/missing\.png/);
    const pic = host.querySelector('[data-el="pic"]');
    // (The recorder keeps one stage for every render, and never asks for a rebuild: this is what lets its export see the file.)
    const second = stage.load(setText(a, "title", "Missing, still"), BASE);
    (host.querySelector("img") as HTMLImageElement).onload?.(new Event("load")); // the file is back
    const r2 = await second;
    expect(r2.warnings).toEqual([]);
    expect(host.querySelector('[data-el="pic"]')).not.toBe(pic);
    expect(host.querySelector('[data-el="title"]')?.textContent).toBe("Missing, still");
    // From a clean build, a change of words keeps every node again.
    const [pic2, rule] = [host.querySelector('[data-el="pic"]'), host.querySelector('[data-el="rule"]')];
    const r3 = await stage.load(setText(a, "title", "Found"), BASE);
    expect(r3.warnings).toEqual([]);
    expect(host.querySelector('[data-el="pic"]')).toBe(pic2);
    expect(host.querySelector('[data-el="rule"]')).toBe(rule);
  });

  it("anything besides words still rebuilds as before (a new element)", async () => {
    document.body.innerHTML = '<div id="h"></div>';
    const { stage, host } = await stageIn("h", starterSpec("Rebuild"));
    const rule = host.querySelector('[data-el="rule"]');
    const more = starterSpec("Rebuild");
    more.elements.push({ id: "extra", type: "text", text: "More", props: { x: 0, y: 0 } });
    await stage.load(more, BASE);
    expect(host.querySelector('[data-el="rule"]')).not.toBe(rule);
  });
});

describe("the text being typed over", () => {
  it("is hidden on the stage, stays hidden through new words and a full rebuild, and shows again after", async () => {
    document.body.innerHTML = '<div id="h"></div>';
    const spec = starterSpec("Hide");
    const { stage, host } = await stageIn("h", spec);
    const shown = (id: string): string => getComputedStyle(host.querySelector(`[data-el="${id}"]`) as HTMLElement).visibility;
    expect(shown("title")).toBe("visible");
    stage.setEditing("title");
    expect(shown("title")).toBe("hidden");
    // A gsap autoAlpha writes the node's own visibility: the text stays hidden all the same.
    (host.querySelector('[data-el="title"]') as HTMLElement).style.visibility = "inherit";
    expect(shown("title")).toBe("hidden");
    await stage.load(setText(spec, "title", "Hide me"), BASE);
    expect(shown("title")).toBe("hidden");
    const rebuilt = setText(spec, "title", "Hide me");
    rebuilt.elements.push({ id: "extra", type: "text", text: "More", props: { x: 0, y: 0 } });
    await stage.load(rebuilt, BASE);
    expect(shown("title")).toBe("hidden");
    expect(shown("extra")).toBe("visible");
    stage.setEditing(null);
    expect(shown("title")).toBe("visible");
    stage.setEditing("rule"); // not a text: nothing is hidden
    expect(shown("rule")).toBe("visible");
    expect(host.querySelectorAll("[data-editing]")).toHaveLength(0);
  });

  it("tells the editor how the text looks at the playhead, from the values the stage draws", async () => {
    document.body.innerHTML = '<div id="h"></div>';
    const spec = starterSpec("Look");
    spec.elements[0] = { ...spec.elements[0], fontFamily: "Georgia, serif", italic: true, lineHeight: 1.1, props: { ...spec.elements[0].props, letterSpacing: 3 } };
    const { stage } = await stageIn("h", spec);
    stage.seek(1000);
    const box = stage.textBox("title")!;
    expect(box).toMatchObject({ width: 1280, fontSize: 64, letterSpacing: 3, color: "#f0f6fc", fontFamily: "Georgia, serif", fontWeight: 700, italic: true, align: "center", lineHeight: 1.1, split: "none", origin: "center" });
    expect(box.transform).toBe("translate(0px, 310px) rotate(0deg) scale(1, 1)");
    expect(box.space).toHaveLength(6);
    expect(stage.textBox("rule")).toBeNull();
    expect(stage.textBox("nope")).toBeNull();
  });
});

describe("wrapping", () => {
  it("a plain text breaks a word longer than its width; a split text wraps between its units as before", async () => {
    document.body.innerHTML = '<div id="h"></div>';
    const spec = starterSpec("Wrap");
    spec.elements.push({ id: "split", type: "text", text: "a b", split: "words", props: { x: 0, y: 0, width: 100 } });
    const { host } = await stageIn("h", spec);
    expect((host.querySelector('[data-el="title"]') as HTMLElement).style.overflowWrap).toBe("break-word");
    expect((host.querySelector('[data-el="split"]') as HTMLElement).style.overflowWrap).toBe("");
  });

  it("a line break in a text split into letters breaks the line; an empty line split into lines keeps its height", async () => {
    const spec = starterSpec("Breaks");
    spec.elements.push({ id: "typed", type: "text", text: "AB\nCD", split: "chars", props: { x: 0, y: 0 } });
    spec.elements.push({ id: "lined", type: "text", text: "A\n\nB", split: "lines", props: { x: 0, y: 200 } });
    const { host } = await stageIn("h", spec);
    const units = (id: string) => [...host.querySelectorAll(`[data-el="${id}"] .m-unit`)] as HTMLElement[];
    // (A break inside an inline-block does not break its parent's line: the unit for it is inline.)
    expect(units("typed").map((u) => u.style.display)).toEqual(["inline-block", "inline-block", "inline", "inline-block", "inline-block"]);
    expect(units("typed").map((u) => u.textContent).join("")).toBe("AB\nCD");
    expect(units("lined").map((u) => u.style.minHeight)).toEqual(["", "1lh", ""]);
  });
});
