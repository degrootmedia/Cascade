/**
 * The transform gizmo's arithmetic and the version-difference summary: both
 * are pure functions over the spec, so the artist's drags and the compare
 * panel are checked here without a window.
 */
import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/shared/mograph/diff.js";
import { IDENTITY, MIN_SCALE, applyDrag, beginDrag, dragValues, gizmoModes } from "../src/shared/mograph/gizmo.js";
import { findTrack, moveKeyframe, valueAt } from "../src/shared/mograph/ops.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";

function sample(): MographSpec {
  const spec = starterSpec("Gizmo");
  spec.meta.durationMs = 4000;
  spec.elements = [
    { id: "card", type: "shape", shape: "rect", props: { x: 100, y: 200, width: 300, height: 200, fill: "#223344" } },
    { id: "label", type: "text", text: "Hello", props: { x: 40, y: 40, width: 400, fontSize: 48, color: "#ffffff" } },
    { id: "cam", type: "camera", props: { x: 0, y: 0, z: 6 } },
    { id: "ball", type: "mesh", geometry: "sphere", props: { x: 0, y: 0, z: 0 } },
  ];
  spec.tracks = [{ target: "label", property: "x", keyframes: [{ t: 0, value: 40 }, { t: 2000, value: 240 }] }];
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}
const box = { x: 100, y: 200, w: 300, h: 200 }; // centre 250, 300
const el = (spec: MographSpec, id: string) => spec.elements.find((e) => e.id === id)!;

describe("gizmo: what can be dragged", () => {
  it("offers move, scale and rotate on 2D elements and nothing on 3D ones", () => {
    const spec = sample();
    expect(gizmoModes(spec, "card")).toEqual(["move", "scale", "rotate"]);
    expect(gizmoModes(spec, "label")).toEqual(["move", "scale", "rotate"]);
    expect(gizmoModes(spec, "ball")).toEqual([]);
    expect(gizmoModes(spec, "nobody")).toEqual([]);
  });
});

describe("gizmo: move", () => {
  it("moves a static element by the pointer's travel, in whole pixels", () => {
    const spec = sample();
    const drag = beginDrag(spec, "card", "move", { x: 150, y: 250 }, box, 0);
    const next = applyDrag(spec, drag, { x: 190.4, y: 220.6 }, 0);
    expect(el(next, "card").props).toMatchObject({ x: 140, y: 171 });
    expect(next.tracks).toEqual(spec.tracks); // no keyframes invented for a static property
    expect(validateSpec(next).ok).toBe(true);
  });

  it("is measured from where the drag began, so repeated moves do not add up", () => {
    const spec = sample();
    const drag = beginDrag(spec, "card", "move", { x: 150, y: 250 }, box, 0);
    let next = spec;
    for (const to of [{ x: 160, y: 250 }, { x: 180, y: 260 }, { x: 170, y: 255 }]) next = applyDrag(next, drag, to, 0);
    expect(el(next, "card").props).toMatchObject({ x: 120, y: 205 });
  });

  it("keyframes an animated property at the playhead and leaves the rest of the motion alone", () => {
    const spec = sample();
    // At 1 s the label is halfway: x = 140.
    expect(valueAt(spec, "label", "x", 1000)).toBeCloseTo(140, 6);
    const drag = beginDrag(spec, "label", "move", { x: 200, y: 60 }, { x: 140, y: 40, w: 400, h: 58 }, 1000);
    const next = applyDrag(spec, drag, { x: 260, y: 90 }, 1000);
    const track = next.tracks[findTrack(next, "label", "x")];
    expect(track.keyframes.map((k) => [k.t, k.value])).toEqual([[0, 40], [1000, 200], [2000, 240]]);
    // y had no track: it stays a static value.
    expect(el(next, "label").props?.y).toBe(70);
    expect(findTrack(next, "label", "y")).toBe(-1);
  });

  it("converts the drag into the parent's space for a child of a scaled or turned group", () => {
    const spec = sample();
    // Parent scaled 2x: 40 stage pixels are 20 of the child's.
    const scaled = beginDrag(spec, "card", "move", { x: 0, y: 0 }, box, 0, [0.5, 0, 0, 0.5]);
    expect(dragValues(scaled, { x: 40, y: -20 })).toEqual({ x: 120, y: 190 });
    // Parent turned 90 degrees: right on screen is up the child's y axis.
    const turned = beginDrag(spec, "card", "move", { x: 0, y: 0 }, box, 0, [0, -1, 1, 0]);
    expect(dragValues(turned, { x: 30, y: 0 })).toEqual({ x: 100, y: 170 });
    expect(beginDrag(spec, "card", "move", { x: 0, y: 0 }, box, 0).toLocal).toBe(IDENTITY);
  });

  it("with Shift, moves along one axis only", () => {
    const drag = beginDrag(sample(), "card", "move", { x: 0, y: 0 }, box, 0);
    expect(dragValues(drag, { x: 50, y: 12 }, true)).toEqual({ x: 150, y: 200 });
    expect(dragValues(drag, { x: 5, y: -40 }, true)).toEqual({ x: 100, y: 160 });
  });
});

describe("gizmo: scale and rotate", () => {
  it("scales by how far the pointer is from the box centre, compared with where it started", () => {
    const spec = sample();
    // Grab the bottom-right corner (400, 400): 180.28 px from the centre.
    const drag = beginDrag(spec, "card", "scale", { x: 400, y: 400 }, box, 0);
    expect(dragValues(drag, { x: 550, y: 500 })).toEqual({ scale: 2 });
    expect(dragValues(drag, { x: 325, y: 350 })).toEqual({ scale: 0.5 });
    const next = applyDrag(spec, drag, { x: 550, y: 500 }, 0);
    expect(el(next, "card").props?.scale).toBe(2);
    expect(el(next, "card").props).toMatchObject({ x: 100, y: 200 }); // position untouched
  });

  it("never scales to nothing", () => {
    const drag = beginDrag(sample(), "card", "scale", { x: 400, y: 400 }, box, 0);
    expect(dragValues(drag, { x: 250, y: 300 })).toEqual({ scale: MIN_SCALE });
  });

  it("starts from the element's current scale", () => {
    let spec = sample();
    spec = { ...spec, elements: spec.elements.map((e) => (e.id === "card" ? { ...e, props: { ...e.props, scale: 1.5 } } : e)) };
    const drag = beginDrag(spec, "card", "scale", { x: 400, y: 400 }, box, 0);
    expect(dragValues(drag, { x: 550, y: 500 })).toEqual({ scale: 3 });
  });

  it("turns by the angle the pointer sweeps around the box centre", () => {
    const spec = sample();
    // Start straight above the centre, sweep a quarter turn clockwise to its right.
    const drag = beginDrag(spec, "card", "rotate", { x: 250, y: 180 }, box, 0);
    expect(dragValues(drag, { x: 370, y: 300 })).toEqual({ rotate: 90 });
    expect(dragValues(drag, { x: 130, y: 300 })).toEqual({ rotate: -90 });
    const next = applyDrag(spec, drag, { x: 370, y: 300 }, 0);
    expect(el(next, "card").props?.rotate).toBe(90);
  });

  it("takes the short way round and, with Shift, turns in 15 degree steps", () => {
    const drag = beginDrag(sample(), "card", "rotate", { x: 130, y: 290 }, box, 0); // just above the left
    // Crossing the left side (where atan2 jumps from 180 to -180) is a small turn, not a full one.
    const v = dragValues(drag, { x: 130, y: 310 });
    expect(Math.abs(v.rotate!)).toBeLessThan(15);
    const up = beginDrag(sample(), "card", "rotate", { x: 250, y: 180 }, box, 0);
    expect(dragValues(up, { x: 300, y: 190 }, true)).toEqual({ rotate: 30 });
  });

  it("writes nothing when the pointer has not changed the value", () => {
    const spec = sample();
    const drag = beginDrag(spec, "card", "move", { x: 10, y: 10 }, box, 0);
    expect(applyDrag(spec, drag, { x: 10.2, y: 10.3 }, 0)).toBe(spec);
  });
});

describe("version differences", () => {
  it("says nothing when the two are the same video", () => {
    expect(describeChanges(sample(), sample())).toEqual([]);
  });

  it("names what was added, removed and changed, with the properties", () => {
    const from = sample();
    const to = structuredClone(from);
    to.meta.title = "Gizmo 2";
    to.meta.durationMs = 5000;
    to.elements = to.elements.filter((e) => e.id !== "ball");
    to.elements.push({ id: "logo", type: "icon", icon: "star", props: { x: 10, y: 10, width: 40, height: 40 } });
    el(to, "card").props = { ...el(to, "card").props, x: 140, fill: "#ff0000" };
    el(to, "label").text = "Hi";
    expect(describeChanges(from, to)).toEqual([
      'Title: "Gizmo" became "Gizmo 2".',
      "Length: 4 s became 5 s.",
      "Added: logo (icon).",
      "Removed: ball (mesh).",
      "Changed: card (x, fill), label (text).",
    ]);
  });

  it("tells a retime from a change to the motion itself", () => {
    const from = sample();
    const retimed = moveKeyframe(from, 0, 1, 3000);
    expect(describeChanges(from, retimed)).toEqual(["Retimed: label.x."]);
    const reshaped = structuredClone(from);
    reshaped.tracks[0].keyframes[1].value = 500;
    reshaped.tracks.push({ target: "card", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 500, value: 1 }] });
    expect(describeChanges(from, reshaped)).toEqual(["Animation added: card.opacity.", "Motion changed: label.x."]);
    expect(describeChanges(reshaped, from)).toEqual(["Animation removed: card.opacity.", "Motion changed: label.x."]);
  });

  it("keeps a long list short", () => {
    const from = sample();
    const to = structuredClone(from);
    for (let i = 0; i < 9; i++) to.elements.push({ id: `dot${i}`, type: "shape", shape: "ellipse", props: { x: i * 10, y: 0, width: 8, height: 8 } });
    expect(describeChanges(from, to)).toEqual(["Added: dot0 (shape), dot1 (shape), dot2 (shape), dot3 (shape), dot4 (shape), dot5 (shape) and 3 more."]);
  });
});
