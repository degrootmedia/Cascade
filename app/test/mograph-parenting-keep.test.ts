/**
 * Keeping an object where it is as its parent changes, the harder cases. 3D: a turn under a turned parent is followed
 * at every instant, not only at keyframes (a spinning wheel keeps spinning), and exactly when adding the parent's
 * angle to one of the object's is all it takes. 2D: a box that grows turns about a point that moves with it. What
 * the notice says: "between keyframes" only when that is all, and plainly when it is wrong at the playhead itself.
 * The space a 2D object gives its children is its parent's, then its own transform about its own origin. Checked
 * against three.js and against the CSS transform the stage draws; where the browser resolves origins is checked in
 * the real app (scripts/mograph-verify-parent.mjs).
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { valueAt } from "../src/shared/mograph/ops.js";
import { keepInPlace, originTimes, spaceWithin, type Frame, type Keep } from "../src/shared/mograph/parenting.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";
import { reparentEdit } from "../src/renderer/src/mograph/reparent.js";

const valid = (spec: unknown): MographSpec => {
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const num = (v: unknown, d: number): number => (typeof v === "number" ? v : d);
const close = (a: number[], b: number[], digits = 4): void => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
};
const DEG = Math.PI / 180;

// ---- 3D ---------------------------------------------------------------------------------------------------------

/** The world matrix three.js gives an object with its values at instant t, inside a parent whose world matrix is `frame`. */
function world(spec: MographSpec, id: string, frame: Frame, t: number): number[] {
  const tl = compileTimeline(spec);
  tl.seek(t);
  const bag = tl.state[id];
  const obj = new THREE.Object3D();
  obj.position.set(num(bag.x, 0), num(bag.y, 0), num(bag.z, 0));
  obj.rotation.set(num(bag.rotX, 0) * DEG, num(bag.rotY, 0) * DEG, num(bag.rotZ, 0) * DEG);
  const s = num(bag.scale, 1);
  obj.scale.set(s * num(bag.scaleX, 1), s * num(bag.scaleY, 1), s * num(bag.scaleZ, 1));
  obj.updateMatrix();
  return new THREE.Matrix4().fromArray(frame).multiply(obj.matrix).elements;
}

/** How far apart, in degrees, the way two world matrices face. */
function turnOff(a: number[], b: number[]): number {
  const [qa, qb] = [a, b].map((m) => {
    const q = new THREE.Quaternion();
    new THREE.Matrix4().fromArray(m).decompose(new THREE.Vector3(), q, new THREE.Vector3());
    return q;
  });
  return (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb))))) / DEG;
}

const frame3 = (pos: [number, number, number], rot: [number, number, number], scale = 1): Frame => {
  const o = new THREE.Object3D();
  o.position.set(...pos);
  o.rotation.set(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG);
  o.scale.setScalar(scale);
  o.updateMatrix();
  return [...o.matrix.elements];
};
const scene = frame3([0, 0, 0], [0, 0, 0]);

/** A box (30 fps), its values and tracks as given, at the top of the scene. */
function box(props: Record<string, number>, tracks: Array<{ property: string; keyframes: MographSpec["tracks"][number]["keyframes"] }>): MographSpec {
  const spec = starterSpec("Wheel");
  spec.kind = "3d";
  spec.elements = [
    { id: "cam", type: "camera", props: { z: 5 } },
    { id: "box", type: "mesh", geometry: "box", props },
  ];
  spec.tracks = tracks.map((t) => ({ target: "box", ...t }));
  return valid(spec);
}

const FRAME = 1000 / 30;
/** Every frame from 0 to `end`, and instants between frames. */
const frames = (end: number): number[] => Array.from({ length: Math.round(end / FRAME) + 1 }, (_, n) => n * FRAME);
const between = (end: number): number[] => frames(end - FRAME).map((t) => t + FRAME / 2);
const keysOf = (spec: MographSpec, property: string): Array<[number, number]> => spec.tracks.find((t) => t.target === "box" && t.property === property)?.keyframes.map((k) => [k.t, k.value as number]) ?? [];

describe("keeping a turning 3D object where it is", () => {
  it("a wheel spinning on X, put inside a car turned on Y: it keeps spinning", () => {
    const s = box({ x: 1 }, [{ property: "rotX", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 720 }] }]);
    const car = frame3([0.5, 0, 0], [0, 30, 0]);
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to: car });
    expect(notes).toEqual({ between: false, inexact: false, added: true, gsap: false });
    // A quarter degree at every frame; a little more between frames (it turns 24 degrees a frame).
    for (const t of frames(1200)) expect(turnOff(world(spec, "box", car, t), world(s, "box", scene, t))).toBeLessThan(0.26);
    for (const t of [...between(1000), 250, 750]) expect(turnOff(world(spec, "box", car, t), world(s, "box", scene, t))).toBeLessThan(1);
    // Never a keyframe closer than a frame to the one before.
    const times = keysOf(spec, "rotX").map(([t]) => t);
    times.slice(1).forEach((t, i) => expect(t - times[i]).toBeGreaterThan(FRAME - 0.01));
  });

  it("spun on Y inside a parent turned on Y: the parent's angle is added, exact at every instant", () => {
    for (const end of [360, 180]) {
      const s = box({}, [{ property: "rotY", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: end, ease: "inOutCubic" }] }]);
      const parent = frame3([0, 1, 0], [0, 10, 0]);
      const { spec, notes } = keepInPlace(s, "box", { from: scene, to: parent });
      expect(notes).toEqual({ between: false, inexact: false, added: false, gsap: false });
      expect(keysOf(spec, "rotY")).toEqual([
        [0, -10],
        [1000, end - 10],
      ]);
      expect(spec.tracks).toHaveLength(1);
      for (const t of [100, 250, 500, 750, 900]) expect(turnOff(world(spec, "box", parent, t), world(s, "box", scene, t))).toBeLessThan(1e-3);
    }
  });

  it("inside a parent turned on X, or on Z when it turns on neither X nor Y: the same, on that axis", () => {
    const s = box({ rotY: 20, rotZ: 5 }, [{ property: "rotX", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 400 }] }]);
    const onX = frame3([0, 0, 0], [30, 0, 0]);
    const x = keepInPlace(s, "box", { from: scene, to: onX }).spec;
    expect(keysOf(x, "rotX")).toEqual([
      [0, -30],
      [1000, 370],
    ]);
    expect(x.elements[1].props).toMatchObject({ rotY: 20, rotZ: 5 });
    for (const t of [250, 500, 900]) expect(turnOff(world(x, "box", onX, t), world(s, "box", scene, t))).toBeLessThan(1e-3);

    const flat = box({}, [{ property: "rotZ", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 270 }] }]);
    const onZ = frame3([0, 0, 0], [0, 0, 45]);
    const z = keepInPlace(flat, "box", { from: scene, to: onZ }).spec;
    expect(keysOf(z, "rotZ")).toEqual([
      [0, -45],
      [1000, 225],
    ]);
  });

  it("an eased turn inside a parent turned every way: followed within a quarter degree at every frame, half between", () => {
    const s = box({ x: 1, y: 2, z: -1, rotZ: 10, scale: 0.5 }, [
      { property: "rotY", keyframes: [{ t: 0, value: 0 }, { t: 2000, value: 360, ease: "inOutCubic" }] },
      { property: "rotX", keyframes: [{ t: 500, value: 0 }, { t: 1500, value: 90, ease: "outCubic" }] },
    ]);
    const to = frame3([2, -1, 0.5], [40, -20, 70], 1.5);
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to });
    expect(notes).toEqual({ between: false, inexact: false, added: true, gsap: false });
    for (const t of frames(2200)) expect(turnOff(world(spec, "box", to, t), world(s, "box", scene, t))).toBeLessThan(0.26);
    for (const t of between(2000)) expect(turnOff(world(spec, "box", to, t), world(s, "box", scene, t))).toBeLessThan(0.5);
    // At the keyframes it had, exact, its place too.
    for (const t of [0, 500, 1500, 2000]) close(world(spec, "box", to, t), world(s, "box", scene, t), 5);
    // Keyframes only where needed: on whole frames, fewer than one a frame.
    const times = keysOf(spec, "rotY").map(([t]) => t);
    expect(times.every((t) => Math.abs(t / FRAME - Math.round(t / FRAME)) < 1e-3)).toBe(true);
    expect(times.length).toBeLessThan(2000 / FRAME);
  });

  it("a turn that does not change over time: worked out once, exact, no keyframes", () => {
    const s = box({ rotX: 15, rotY: 30, rotZ: -10 }, [{ property: "x", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 2 }] }]);
    const to = frame3([2, -1, 0.5], [40, -20, 70], 1.5);
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to });
    expect(notes.added).toBe(true); // x and y and z mix: they get keyframes, the turn does not
    expect(spec.tracks.map((t) => t.property).sort()).toEqual(["x", "y", "z"]);
    for (const t of [0, 400, 1000]) close(world(spec, "box", to, t), world(s, "box", scene, t), 5);
  });

  it("a parent stretched unevenly and turned: said to be inexact, the nearest turn taken, its keyframes kept few", () => {
    // A long car body (3 x 1 x 1) turned 30 degrees, a wheel turning slowly on X put inside it.
    const s = box({ x: 1 }, [{ property: "rotX", keyframes: [{ t: 0, value: 0 }, { t: 3000, value: 90, ease: "inOutCubic" }] }]);
    const body = new THREE.Matrix4().makeRotationY(30 * DEG).multiply(new THREE.Matrix4().makeScale(3, 1, 1)).elements;
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to: body });
    expect(notes.inexact).toBe(true);
    // (Worked out against a turn that is not one, every frame got a keyframe: 91 for 90 frames.)
    for (const p of ["rotX", "rotY", "rotZ"]) expect(keysOf(spec, p).length).toBeLessThan(3000 / FRAME / 2);
  });

  it("keyframes mixed at other times: right at the playhead too, between them", () => {
    const s = box({}, [
      { property: "x", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 2 }] },
      { property: "y", keyframes: [{ t: 500, value: 0 }, { t: 1500, value: 1, ease: "inOutCubic" }] },
      { property: "rotY", keyframes: [{ t: 0, value: 0 }, { t: 1500, value: 200, ease: "inOutCubic" }] },
      { property: "rotX", keyframes: [{ t: 300, value: 0 }, { t: 1200, value: 60 }] },
    ]);
    const to = frame3([2, -1, 0.5], [40, -20, 70], 1.5);
    // 750 ms: between keyframes (y eases in), and not on a frame.
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to, at: 750 });
    expect(notes.between).toBe(true);
    close(world(spec, "box", to, 750), world(s, "box", scene, 750), 5);
    // (Without the playhead, the mix is right at its keyframes only.)
    const blind = keepInPlace(s, "box", { from: scene, to }).spec;
    const [w, was] = [world(blind, "box", to, 750), world(s, "box", scene, 750)];
    expect(Math.hypot(w[12] - was[12], w[13] - was[13], w[14] - was[14])).toBeGreaterThan(1e-2);
  });

  it("a mirrored parent: said to be inexact; turned as if flipped along its own z, its keyframes kept few", () => {
    const s = box({ rotX: 10 }, [{ property: "rotY", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 90 }] }]);
    const mirror = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.3, 0.5, 0.2)).multiply(new THREE.Matrix4().makeScale(1, 1, -1)).elements;
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to: mirror });
    expect(notes.inexact).toBe(true);
    expect(keysOf(spec, "rotY").length).toBeLessThan(1000 / FRAME);
    const flipZ = new THREE.Matrix4().makeScale(1, 1, -1);
    for (const t of [0, 1000]) close(new THREE.Matrix4().fromArray(world(spec, "box", mirror, t)).multiply(flipZ).elements, world(s, "box", scene, t), 5);
  });
});

// ---- 2D ---------------------------------------------------------------------------------------------------------

type M = [number, number, number, number, number, number];
const mul = (m: number[], n: number[]): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const T = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const R = (deg: number): M => [Math.cos(deg * DEG), Math.sin(deg * DEG), -Math.sin(deg * DEG), Math.cos(deg * DEG), 0, 0];
const S = (sx: number, sy: number): M => [sx, 0, 0, sy, 0, 0];
const apply = (m: number[], [x, y]: [number, number]): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Where an object is drawn at instant t: its parent's space, then CSS's translate(x, y) rotate(r) scale(sx, sy) about its origin. */
function drawn(spec: MographSpec, id: string, frame: Frame, origin: [number, number], t: number): M {
  const tl = compileTimeline(spec);
  tl.seek(t);
  const bag = tl.state[id];
  const [ox, oy] = origin;
  const scale = num(bag.scale, 1);
  const own = [T(num(bag.x, 0), num(bag.y, 0)), T(ox, oy), R(num(bag.rotate, 0)), S(scale * num(bag.scaleX, 1), scale * num(bag.scaleY, 1)), T(-ox, -oy)].reduce(mul);
  return mul(frame, own);
}

const stage: Frame = [1, 0, 0, 1, 0, 0];

/** A rect 100 tall growing from 0 to 400 wide over the first second, about its centre; its left edge at x 100. */
function growing(tracks: MographSpec["tracks"] = []): MographSpec {
  const spec = starterSpec("Grow");
  spec.elements = [{ id: "r", type: "shape", shape: "rect", props: { x: 100, y: 100, height: 100, fill: "#ff0000" } }];
  spec.tracks = [{ target: "r", property: "width", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 400 }] }, ...tracks];
  return valid(spec);
}
/** Its centre, in its own box, at instant t: where the browser resolves `center` to. */
const centreAt = (spec: MographSpec, t: number): [number, number] => [(valueAt(spec, "r", "width", t) as number) / 2, 50];
/** What the stage says, at playhead `at`: the spaces, and its centre at each instant it was asked for. */
const told = (spec: MographSpec, to: Frame, at: number): Keep => ({ from: stage, to, origin: centreAt(spec, at), origins: (originTimes(spec, "r", at) ?? []).map((t) => [t, ...centreAt(spec, t)]) });

describe("keeping a 2D object whose box grows", () => {
  const parent: Frame = mul(T(200, 100), S(2, 2));

  it("the stage asks where its origin is at every keyframe of its place and size, and at the playhead", () => {
    expect(originTimes(growing(), "r", 1000)).toEqual([0, 1000]);
    expect(originTimes(growing([{ target: "r", property: "x", keyframes: [{ t: 200, value: 100 }, { t: 1500, value: 0 }] }]), "r", 600)).toEqual([0, 200, 600, 1000, 1500]);
    // A box that does not change size: the origin at the playhead is enough.
    expect(originTimes(valid({ ...growing(), tracks: [] }), "r", 0)).toBeNull();
  });

  it("put inside a moved, scaled parent: where it was at every instant, its left edge too", () => {
    const s = growing();
    const { spec, notes } = keepInPlace(s, "r", told(s, parent, 1000));
    expect(notes).toEqual({ between: false, inexact: false, added: true, gsap: false });
    for (const t of [0, 250, 500, 1000, 1500]) close(drawn(spec, "r", parent, centreAt(s, t), t), drawn(s, "r", stage, centreAt(s, t), t));
    // At the start it is 0 wide, its left edge at x 100 on the stage (it went to -100).
    expect(apply(drawn(spec, "r", parent, centreAt(s, 0), 0), [0, 50])[0]).toBeCloseTo(100, 6);
  });

  it("its place keyed with another ease than its size: right at the keyframes and at the playhead, and said", () => {
    const s = growing([{ target: "r", property: "x", keyframes: [{ t: 0, value: 100 }, { t: 1000, value: 300, ease: "outCubic" }] }]);
    const { spec, notes } = keepInPlace(s, "r", told(s, parent, 500));
    expect(notes).toEqual({ between: true, inexact: false, added: true, gsap: false });
    expect(spec.tracks.find((t) => t.property === "x")!.keyframes.map((k) => k.t)).toEqual([0, 500, 1000]);
    for (const t of [0, 500, 1000]) close(drawn(spec, "r", parent, centreAt(s, t), t), drawn(s, "r", stage, centreAt(s, t), t));
  });

  it("its place and size keyed together: exact between keyframes too, and no keyframe at the playhead", () => {
    const s = growing([{ target: "r", property: "y", keyframes: [{ t: 0, value: 100 }, { t: 1000, value: 300 }] }]);
    const turned = mul(T(300, 200), R(30));
    const { spec, notes } = keepInPlace(s, "r", told(s, turned, 400));
    expect(notes.between).toBe(false);
    expect(spec.tracks.find((t) => t.property === "x")!.keyframes.map((k) => k.t)).toEqual([0, 1000]);
    for (const t of [0, 200, 400, 700, 1000]) close(drawn(spec, "r", turned, centreAt(s, t), t), drawn(s, "r", stage, centreAt(s, t), t));
  });

  it("a parent that only moves it, or a box that turns about a corner: as before", () => {
    const s = growing();
    const moved: Frame = T(40, 30);
    const { spec, notes } = keepInPlace(s, "r", told(s, moved, 1000));
    expect(notes.added).toBe(false);
    expect(spec.elements[0].props).toMatchObject({ x: 60, y: 70 });
    const corner = { from: stage, to: parent, origin: [0, 0] as [number, number], origins: [[0, 0, 0], [1000, 0, 0]] as Array<[number, number, number]> };
    expect(keepInPlace(s, "r", corner)).toEqual(keepInPlace(s, "r", { from: stage, to: parent, origin: [0, 0] }));
  });
});

describe("the space an object gives its children on the stage", () => {
  it("is its parent's space, then its own transform about its own origin, at any depth", () => {
    // A car (300 x 120, turned 10 degrees about its centre) holding a wheel (60 x 60) holding a bolt: the wheel's
    // space is worked out from the car's own values, whatever the holder it is drawn in shows while the car is off.
    const car = spaceWithin(stage, mul(T(100, 400), R(10)), [150, 60]);
    const wheel = spaceWithin(car, mul(T(40, 90), R(-25)), [30, 30]);
    const css = [T(100, 400), T(150, 60), R(10), T(-150, -60), T(40, 90), T(30, 30), R(-25), T(-30, -30)].reduce(mul);
    close(wheel, css, 9);
  });
});

// ---- what the artist is told ------------------------------------------------------------------------------------

describe("the notice of a change of parent that cannot be kept exactly", () => {
  function street(title: Record<string, number>, tracks: MographSpec["tracks"] = []): MographSpec {
    const spec = starterSpec("Street");
    spec.elements = [
      { id: "car", type: "shape", shape: "rect", name: "Car", props: { x: 100, y: 400, width: 300, height: 120, fill: "#ff0000" } },
      { id: "title", type: "text", text: "Street", props: title },
    ];
    spec.tracks = tracks;
    return valid(spec);
  }

  it("turned, into a parent stretched unevenly: it could not be kept as it looked (not 'between keyframes')", () => {
    const r = reparentEdit(street({ x: 400, y: 80, rotate: 20 }), { id: "title", parent: "car" }, { title: { from: stage, to: [2, 0, 0, 0.5, 100, 400], origin: [50, 20] } });
    expect(r.notice).toBe('"title" is now inside "Car". It could not be kept exactly as it looked: the change of parent stretches or mirrors it in a way it cannot follow.');
  });

  it("keyed at different times, into a turned parent: right at its keyframes, maybe a little off between them", () => {
    const s = street({}, [
      { target: "title", property: "x", keyframes: [{ t: 0, value: 300 }, { t: 1000, value: 500 }] },
      { target: "title", property: "y", keyframes: [{ t: 500, value: 200 }, { t: 1500, value: 100 }] },
    ]);
    const r = reparentEdit(s, { id: "title", parent: "car" }, { title: { from: stage, to: mul(T(100, 400), R(30)), origin: [50, 20] } });
    expect(r.notice).toBe('"title" is now inside "Car". Keyframes were added to keep it on its path. Between keyframes it may move a little differently than before.');
  });

  it("the same, with the playhead between its keyframes: exactly where it was at the playhead", () => {
    const s = street({}, [
      { target: "title", property: "x", keyframes: [{ t: 0, value: 300 }, { t: 1000, value: 500 }] },
      { target: "title", property: "y", keyframes: [{ t: 500, value: 200 }, { t: 1500, value: 100, ease: "inOutCubic" }] },
    ]);
    const to = mul(T(100, 400), R(30));
    for (const at of [750, 1200]) {
      const { spec } = keepInPlace(s, "title", { from: stage, to, at, origin: [50, 20] });
      close(drawn(spec, "title", to, [50, 20], at), drawn(s, "title", stage, [50, 20], at));
    }
  });

  it("a parent removed: what could not be kept about its children is said too, by name", () => {
    const s = valid({ ...street({ x: 400, y: 80, rotate: 20 }), elements: [...street({}).elements.slice(0, 1), { id: "title", type: "text", text: "Street", parent: "car", props: { x: 40, y: 20, rotate: 20 } }] });
    const r = reparentEdit(s, { remove: ["car"] }, { title: { from: [2, 0, 0, 0.5, 100, 400], to: stage, origin: [50, 20] } });
    expect(r.notice).toBe('"title" is now at the top level. "title" could not be kept exactly as it looked: the change of parent stretches or mirrors it in a way it cannot follow.');
  });
});
