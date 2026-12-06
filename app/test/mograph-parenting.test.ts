/**
 * Parenting, the pure part: what may be whose parent, the loops and removed parents the validator names, where a
 * re-parented object lands in the drawing order and the timeline's folders, what happens to the children of a
 * removed parent, where a dragged timeline row lands, and keeping an object where it is on screen as its parent
 * changes. The 2D maths is checked against the CSS transform the stage draws (translate, then turn and scale about
 * the origin, inside the parent's space); the 3D maths against three.js itself.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { keepFiling, orphanMoves, removeElements, setFolder, setParent } from "../src/shared/mograph/elements.js";
import { eulerMatrix, keepInPlace, matrixEuler, parentProblem, type Frame, type Keep } from "../src/shared/mograph/parenting.js";
import { dropTarget, timelineRows, type RowRect } from "../src/shared/mograph/rows.js";
import { describeSpec, parentLoops, starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";

const valid = (spec: unknown): MographSpec => {
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const ids = (spec: MographSpec): string[] => spec.elements.map((e) => e.id);
const el = (spec: MographSpec, id: string): MographElement => spec.elements.find((e) => e.id === id)!;

/** Back to front: a background, a car with a wheel and a label on it, a title. */
function street(): MographSpec {
  const spec = starterSpec("Street");
  spec.meta = { ...spec.meta, width: 1280, height: 720, fps: 10, durationMs: 2000 };
  spec.elements = [
    { id: "bg", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#202020" } },
    { id: "car", type: "shape", shape: "rect", props: { x: 100, y: 400, width: 300, height: 120, fill: "#ff0000" } },
    { id: "label", type: "text", parent: "car", text: "Taxi", props: { x: 20, y: -60 } },
    { id: "wheel", type: "shape", shape: "ellipse", parent: "car", props: { x: 40, y: 90, width: 60, height: 60, fill: "#000000" } },
    { id: "title", type: "text", text: "Street", props: { x: 400, y: 80 } },
  ];
  spec.tracks = [{ target: "car", property: "x", keyframes: [{ t: 0, value: 100 }, { t: 2000, value: 900 }] }];
  return valid(spec);
}

describe("who can be whose parent", () => {
  it("says in plain words why not", () => {
    const s = street();
    expect(parentProblem(s, "car", "label")).toBe('Can\'t put "car" inside "label": "label" is already inside "car".');
    expect(parentProblem(s, "car", "car")).toBe('Can\'t put "car" inside itself.');
    expect(parentProblem(s, "title", "label")).toBeNull();
    expect(parentProblem(s, "title", null)).toBeNull();
    const dusty = valid({ ...s, elements: [...s.elements, { id: "dust", type: "particles", preset: "dust" }] });
    expect(parentProblem(dusty, "title", "dust")).toBe("A particle layer cannot hold other objects.");
    expect(parentProblem(dusty, "dust", "car")).toBe("A particle layer cannot be put inside another object.");
  });

  it("names an object by its name when it has one", () => {
    const s = valid({ ...street(), elements: street().elements.map((e) => (e.id === "car" ? { ...e, name: "Red car" } : e)) });
    expect(parentProblem(s, "car", "wheel")).toBe('Can\'t put "Red car" inside "wheel": "wheel" is already inside "Red car".');
  });

  it("finds each loop once, from its first member in the spec", () => {
    const loops = parentLoops([
      { id: "a", type: "group", parent: "c" },
      { id: "b", type: "group", parent: "a" },
      { id: "c", type: "group", parent: "b" },
      { id: "d", type: "group", parent: "a" },
      { id: "e", type: "group", parent: "e" },
    ]);
    expect(loops).toEqual([["a", "c", "b"]]);
  });

  it("describes a child with its parent, and only top-level objects with a folder", () => {
    const s = setFolder(street(), ["car"], "Props");
    const text = describeSpec(s);
    expect(text).toContain('car(shape, in "Props")');
    expect(text).toContain('label(text, parent "car")');
  });
});

describe("setting a parent", () => {
  it("makes it the frontmost child of its new parent, out of any folder", () => {
    const filed = setFolder(street(), ["title"], "Words");
    const { spec, error } = setParent(filed, "title", "car");
    expect(error).toBeNull();
    const s = valid(spec);
    expect(el(s, "title").parent).toBe("car");
    expect(el(s, "title").folder).toBeUndefined();
    expect(ids(s)).toEqual(["bg", "car", "label", "wheel", "title"]);
    expect(s.folders).toBeUndefined();
  });

  it("going out, lands just in front of the parent it leaves, in the folder that parent is listed in", () => {
    const s = valid(setParent(setFolder(street(), ["car"], "Props"), "label", null).spec);
    expect(el(s, "label").parent).toBeUndefined();
    expect(el(s, "label").folder).toBe("Props");
    expect(ids(s)).toEqual(["bg", "car", "label", "wheel", "title"]);
    const rows = timelineRows(s, new Set());
    expect(rows.map((r) => (r.kind === "folder" ? `[${r.name}]` : r.el.id))).toEqual(["title", "[Props]", "label", "car", "wheel", "bg"]);
  });

  it("goes to a chosen place and folder when the timeline says where", () => {
    const s = valid(setParent(street(), "label", null, { slot: { at: { behind: "bg" }, folder: "Back" } }).spec);
    expect(ids(s)).toEqual(["label", "bg", "car", "wheel", "title"]);
    expect(el(s, "label").folder).toBe("Back");
  });

  it("takes what is inside it along", () => {
    const s = valid(setParent(street(), "car", "title").spec);
    expect(ids(s)).toEqual(["bg", "title", "car", "label", "wheel"]);
    expect(el(s, "label").parent).toBe("car");
  });

  it("refuses a loop and changes nothing", () => {
    const before = street();
    const { spec, error } = setParent(before, "car", "wheel");
    expect(error).toBe('Can\'t put "car" inside "wheel": "wheel" is already inside "car".');
    expect(spec).toBe(before);
  });

  it("does nothing when the parent is the one it has", () => {
    const before = street();
    expect(setParent(before, "label", "car").spec).toBe(before);
  });
});

describe("removing a parent", () => {
  it("moves its children to its own parent, or to the top level", () => {
    const s = valid({ ...street(), elements: [...street().elements, { id: "bolt", type: "shape", shape: "ellipse", parent: "wheel" }] });
    expect(orphanMoves(s, ["wheel"])).toEqual([{ id: "bolt", to: "car" }]);
    expect(orphanMoves(s, ["car"])).toEqual([
      { id: "label", to: null },
      { id: "wheel", to: null },
    ]);
    expect(orphanMoves(s, ["car", "wheel"])).toEqual([
      { id: "label", to: null },
      { id: "bolt", to: null },
    ]);
    const gone = valid(removeElements(s, ["wheel"]));
    expect(el(gone, "bolt").parent).toBe("car");
  });

  it("keeps the children in the order they were drawn in, where the parent was", () => {
    const s = valid(removeElements(street(), ["car"]));
    expect(ids(s)).toEqual(["bg", "label", "wheel", "title"]);
    expect(s.tracks).toEqual([]);
  });

  it("keeps the children where they were on screen when the stage says where the spaces are", () => {
    const s = street();
    // The car is at x 100 at the start: its children's space is moved 100 right and 400 down.
    const keep = new Map<string, Keep>([
      ["label", { from: [1, 0, 0, 1, 100, 400], to: [1, 0, 0, 1, 0, 0], origin: [30, 20] }],
      ["wheel", { from: [1, 0, 0, 1, 100, 400], to: [1, 0, 0, 1, 0, 0], origin: [30, 30] }],
    ]);
    const out = valid(removeElements(s, ["car"], keep));
    expect(el(out, "label").props).toMatchObject({ x: 120, y: 340 });
    expect(el(out, "wheel").props).toMatchObject({ x: 140, y: 490 });
  });

  it("a whole video's agent rewrite keeps a top-level object's folder, and gives none to one put inside another", () => {
    const filed = setFolder(street(), ["title"], "Words");
    const next = keepFiling(filed, { ...filed, elements: filed.elements.map((e) => (e.id === "title" ? { ...e, folder: undefined, parent: "car" } : e.id === "label" ? { ...e, parent: undefined } : e)) }) as MographSpec;
    expect(next.elements.find((e) => e.id === "title")!.folder).toBeUndefined();
    expect(next.elements.find((e) => e.id === "label")!.folder).toBeUndefined();
    const moved = setFolder(street(), ["car"], "Props");
    const out = keepFiling(moved, { ...moved, elements: moved.elements.map(({ folder: _f, ...e }) => (e.id === "label" ? { ...e, parent: undefined } : e)) }) as MographSpec;
    expect(out.elements.find((e) => e.id === "label")!.folder).toBe("Props");
  });
});

// ---- keeping an object in place -----------------------------------------------------------------------------------

type M = [number, number, number, number, number, number];
const mul = (m: number[], n: number[]): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const T = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const R = (deg: number): M => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
};
const S = (sx: number, sy: number): M => [sx, 0, 0, sy, 0, 0];
const num = (v: unknown, d: number): number => (typeof v === "number" ? v : d);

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

const close = (a: number[], b: number[], digits = 4): void => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
};

/** One text, its place and turn animated as given, on the stage (no parent). */
function oneText(props: Record<string, number>, tracks: MographSpec["tracks"] = []): MographSpec {
  const spec = starterSpec("Keep");
  spec.elements = [{ id: "t", type: "text", text: "Hi", props }];
  spec.tracks = tracks;
  return valid(spec);
}

describe("keeping a 2D object where it is", () => {
  const origin: [number, number] = [50, 20];
  const stage: Frame = [1, 0, 0, 1, 0, 0];

  it("into a parent that is moved and scaled: exact at every instant, no keyframes added", () => {
    const s = oneText({ x: 300, y: 200, rotate: 10 }, [{ target: "t", property: "x", keyframes: [{ t: 0, value: 300 }, { t: 1000, value: 500, ease: "inOutCubic" }] }]);
    const to: Frame = [2, 0, 0, 2, 100, 50];
    const { spec, notes } = keepInPlace(s, "t", { from: stage, to, origin });
    expect(notes).toEqual({ between: false, inexact: false, added: false, gsap: false });
    expect(spec.tracks).toHaveLength(1);
    for (const t of [0, 250, 700, 1000, 2000]) close(drawn(spec, "t", to, origin, t), drawn(s, "t", stage, origin, t));
  });

  it("into a turned parent: x and y get keyframes at the times either had one, exact at those times", () => {
    const s = oneText({ x: 300, y: 200 }, [
      { target: "t", property: "x", keyframes: [{ t: 0, value: 300 }, { t: 1000, value: 500 }] },
      { target: "t", property: "y", keyframes: [{ t: 500, value: 200 }, { t: 1500, value: 100 }] },
    ]);
    const to = mul(T(640, 360), mul(R(30), S(1.5, 1.5)));
    const { spec, notes } = keepInPlace(s, "t", { from: stage, to, origin });
    expect(notes.added).toBe(true);
    expect(notes.between).toBe(true);
    expect(notes.inexact).toBe(false);
    expect(spec.tracks.map((tr) => [tr.property, tr.keyframes.map((k) => k.t)])).toEqual([
      ["x", [0, 500, 1000, 1500]],
      ["y", [0, 500, 1000, 1500]],
    ]);
    for (const t of [0, 500, 1000, 1500]) close(drawn(spec, "t", to, origin, t), drawn(s, "t", stage, origin, t));
    // The turn goes into its own rotate.
    expect(spec.elements[0].props?.rotate).toBeCloseTo(-30, 6);
  });

  it("into a turned parent, x and y keyed together: exact between keyframes too", () => {
    const s = oneText({}, [
      { target: "t", property: "x", keyframes: [{ t: 0, value: 300 }, { t: 1000, value: 500, ease: "outCubic" }] },
      { target: "t", property: "y", keyframes: [{ t: 0, value: 200 }, { t: 1000, value: 100, ease: "outCubic" }] },
    ]);
    const to = mul(T(640, 360), R(-45));
    const { spec, notes } = keepInPlace(s, "t", { from: stage, to, origin });
    expect(notes).toEqual({ between: false, inexact: false, added: false, gsap: false });
    for (const t of [0, 300, 650, 1000]) close(drawn(spec, "t", to, origin, t), drawn(s, "t", stage, origin, t));
  });

  it("out of a turned, scaled parent onto the stage", () => {
    const from = mul(T(200, 100), mul(R(60), S(0.5, 0.5)));
    const s = oneText({ x: 40, y: 30, rotate: 15, scale: 2 });
    const { spec } = keepInPlace(s, "t", { from, to: stage, origin });
    close(drawn(spec, "t", stage, origin, 0), drawn(s, "t", from, origin, 0));
    expect(spec.elements[0].props).toMatchObject({ rotate: 75, scale: 1 });
  });

  it("a parent stretched along its own axes: scaleX and scaleY, exact while the object is not turned", () => {
    const s = oneText({ x: 100, y: 100 });
    const to: Frame = [2, 0, 0, 0.5, 0, 0];
    const { spec, notes } = keepInPlace(s, "t", { from: stage, to, origin });
    expect(notes).toMatchObject({ between: false, inexact: false });
    close(drawn(spec, "t", to, origin, 0), drawn(s, "t", stage, origin, 0));
  });

  it("a mirrored parent: the turn is mirrored and scaleY flips", () => {
    const s = oneText({ x: 100, y: 100, rotate: 20 });
    const to = mul(T(300, 300), mul(R(10), S(1, -1)));
    const { spec, notes } = keepInPlace(s, "t", { from: stage, to, origin });
    expect(notes).toMatchObject({ between: false, inexact: false });
    close(drawn(spec, "t", to, origin, 0), drawn(s, "t", stage, origin, 0));
  });

  it("leaves everything as it is when a space maps everything to a point", () => {
    const s = oneText({ x: 100, y: 100 });
    expect(keepInPlace(s, "t", { from: stage, to: [0, 0, 0, 0, 10, 10], origin }).spec).toBe(s);
  });

  it("says when GSAP moves the object: its tween values are not converted", () => {
    const s = valid({ ...oneText({ x: 100, y: 100 }), gsap: { tweens: [{ target: "t", to: { x: 400 }, duration: 1 }] } });
    expect(keepInPlace(s, "t", { from: stage, to: [1, 0, 0, 1, 50, 0], origin }).notes.gsap).toBe(true);
  });
});

describe("keeping a 3D object where it is", () => {
  it("turns Euler angles the way three.js does", () => {
    for (const [x, y, z] of [
      [10, 20, 30],
      [-80, 45, 170],
      [0, 89, 0],
    ]) {
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(x * (Math.PI / 180), y * (Math.PI / 180), z * (Math.PI / 180), "XYZ"));
      const rows = eulerMatrix(x, y, z);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) expect(rows[r][c]).toBeCloseTo(m.elements[c * 4 + r], 9);
      const back = matrixEuler(rows);
      const again = eulerMatrix(...back);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) expect(again[r][c]).toBeCloseTo(rows[r][c], 9);
    }
  });

  /** The world matrix three.js gives an object with these values inside a parent whose world matrix is `frame`. */
  function world(spec: MographSpec, id: string, frame: Frame, t: number): number[] {
    const tl = compileTimeline(spec);
    tl.seek(t);
    const bag = tl.state[id];
    const obj = new THREE.Object3D();
    obj.position.set(num(bag.x, 0), num(bag.y, 0), num(bag.z, 0));
    const d = Math.PI / 180;
    obj.rotation.set(num(bag.rotX, 0) * d, num(bag.rotY, 0) * d, num(bag.rotZ, 0) * d);
    const s = num(bag.scale, 1);
    obj.scale.set(s * num(bag.scaleX, 1), s * num(bag.scaleY, 1), s * num(bag.scaleZ, 1));
    obj.updateMatrix();
    return new THREE.Matrix4().fromArray(frame).multiply(obj.matrix).elements;
  }
  const frameOf = (pos: [number, number, number], rot: [number, number, number], scale: number): Frame => {
    const o = new THREE.Object3D();
    o.position.set(...pos);
    o.rotation.set(...(rot.map((r) => (r * Math.PI) / 180) as [number, number, number]));
    o.scale.setScalar(scale);
    o.updateMatrix();
    return [...o.matrix.elements];
  };
  function cube(props: Record<string, number>, tracks: MographSpec["tracks"] = []): MographSpec {
    const spec = starterSpec("Cube");
    spec.kind = "3d";
    spec.elements = [
      { id: "cam", type: "camera", props: { z: 5 } },
      { id: "box", type: "mesh", geometry: "box", props },
    ];
    spec.tracks = tracks;
    return valid(spec);
  }
  const scene = frameOf([0, 0, 0], [0, 0, 0], 1);

  it("into a parent that is only moved and scaled: per axis, exact at every instant", () => {
    const s = cube({ x: 1, y: 2, z: -1, rotY: 30 }, [{ target: "box", property: "x", keyframes: [{ t: 0, value: 1 }, { t: 1000, value: 3 }] }]);
    const to = frameOf([2, -1, 0.5], [0, 0, 0], 2);
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to });
    expect(notes).toMatchObject({ between: false, inexact: false });
    // (Values are kept to 6 decimals.)
    for (const t of [0, 400, 1000]) close(world(spec, "box", to, t), world(s, "box", scene, t), 5);
  });

  it("into a turned parent: place and turn converted, exact at each keyframe, followed between them", () => {
    const s = cube({ x: 1, y: 2, z: -1, rotX: 15, rotY: 30, rotZ: -10, scale: 0.5 }, [{ target: "box", property: "rotY", keyframes: [{ t: 0, value: 30 }, { t: 1000, value: 200 }] }]);
    const to = frameOf([2, -1, 0.5], [40, -20, 70], 1.5);
    const { spec, notes } = keepInPlace(s, "box", { from: scene, to });
    // Angles are not linear in a turn: keyframes of its own keep it on the turn it had (within a quarter degree).
    expect(notes).toMatchObject({ between: false, inexact: false, added: true });
    for (const t of [0, 1000]) close(world(spec, "box", to, t), world(s, "box", scene, t), 5);
    // The turn still goes the short way it went before (170 degrees, not -190).
    for (const t of [250, 500, 750]) close(world(spec, "box", to, t), world(s, "box", scene, t), 2);
  });
});

// ---- the timeline drop ---------------------------------------------------------------------------------------------

describe("where a dragged timeline row lands", () => {
  // Rows (front first): title, car, wheel (in car), label (in car), bg. Each 24 px, closed.
  const s = street();
  const rows = timelineRows(s, new Set(s.elements.map((e) => `object:${e.id}`)));
  const boxes: RowRect[] = rows.map((_, i) => ({ top: i * 24, bottom: i * 24 + 24 }));
  const at = (id: string): number => rows.findIndex((r) => r.kind === "object" && r.el.id === id);
  const drop = (id: string, y: number) => dropTarget(s, rows, boxes, boxes, at(id), y);

  it("lists the rows as expected", () => {
    expect(rows.map((r) => (r.kind === "object" ? `${r.el.id}:${r.depth}` : r.name))).toEqual(["title:0", "car:0", "wheel:1", "label:1", "bg:0"]);
  });

  it("over the middle of another object's name: into it", () => {
    expect(drop("label", 12)).toEqual({ kind: "into", parent: "title", row: 0 });
    expect(drop("bg", 60)).toEqual({ kind: "into", parent: "wheel", row: 2 });
  });

  it("near the edge of a name: between rows, as before", () => {
    expect(drop("bg", 26)).toMatchObject({ kind: "reorder", at: { behind: "title" } });
    expect(drop("title", 95)).toMatchObject({ kind: "reorder", at: { behind: "car" } });
  });

  it("over what is inside it: refused, with the reason", () => {
    expect(drop("car", 60)).toEqual({ kind: "refused", reason: 'Can\'t put "car" inside "wheel": "wheel" is already inside "car".', row: 2 });
  });

  it("over its own parent's name: nothing", () => {
    expect(drop("label", 36)).toEqual({ kind: "none" });
  });

  it("between its parent's neighbours: out of it, at that place", () => {
    expect(drop("label", 97)).toMatchObject({ kind: "out", parent: null, from: "car", at: { behind: "car" }, folder: null });
    expect(drop("label", 2)).toMatchObject({ kind: "out", parent: null, at: { frontOf: "title" } });
  });

  it("just above where its parent's list ends: stays inside (where it is)", () => {
    expect(drop("label", 95)).toEqual({ kind: "none" });
    expect(drop("label", 49)).toMatchObject({ kind: "reorder", at: { frontOf: "wheel" } });
  });

  it("a 3D row stays where it is", () => {
    const cubeSpec = valid({ ...starterSpec("C"), kind: "3d", elements: [{ id: "cam", type: "camera", props: { z: 5 } }, { id: "box", type: "mesh", geometry: "box" }], tracks: [] });
    const r3 = timelineRows(cubeSpec, new Set());
    expect(dropTarget(cubeSpec, r3, r3.map((_, i) => ({ top: i * 24, bottom: i * 24 + 24 })), r3.map((_, i) => ({ top: i * 24, bottom: i * 24 + 24 })), 0, 30)).toEqual({ kind: "none" });
  });

  it("an object in a folder, with no parent, only moves within its folder", () => {
    const filed = setFolder(s, ["bg"], "Back");
    const fr = timelineRows(filed, new Set(filed.elements.map((e) => `object:${e.id}`)));
    const fb = fr.map((_, i) => ({ top: i * 24, bottom: i * 24 + 24 }));
    const bg = fr.findIndex((r) => r.kind === "object" && r.el.id === "bg");
    const result = dropTarget(filed, fr, fb, fb, bg, 2);
    expect(result.kind === "out").toBe(false);
  });
});
