/**
 * The 3D renderer's scene, without a GPU: the three.js scene graph built from
 * a spec and driven by the same timeline as 2D. What is on screen is decided
 * here (positions, rotations, colors, lights, camera, projected boxes); the
 * WebGL draw on top of it is checked in the built app (mograph-verify.mjs).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildScene3d, geometryFor, parseColor } from "../src/renderer/src/mograph-stage/scene3d.js";
import { analyzeLayout, sampleTimes } from "../src/shared/mograph/check.js";
import { moveKeyframe } from "../src/shared/mograph/ops.js";
import { ELEMENT_PROPS, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";

const reference = fs.readFileSync(path.resolve(__dirname, "../surface-skills/mograph/references/spec-3d.md"), "utf8");
const example = (): MographSpec => {
  const r = validateSpec(JSON.parse(/```json\n([\s\S]*?)```/.exec(reference)![1]));
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const at = (spec: MographSpec, ms: number) => {
  const tl = compileTimeline(spec);
  const built = buildScene3d(spec);
  tl.seek(ms);
  built.apply(tl.state);
  return { tl, built };
};
const mesh = (built: ReturnType<typeof buildScene3d>, id: string) => built.objects.get(id) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

describe("parseColor", () => {
  it("reads the color forms a spec and the timeline produce", () => {
    expect(parseColor("#ff0000")).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor("#0f08")).toMatchObject({ r: 0, g: 1, b: 0 });
    expect(parseColor("#0f08").a).toBeCloseTo(0.533, 2);
    expect(parseColor("rgba(180,0,180,1)")).toMatchObject({ g: 0, a: 1 });
    expect(parseColor("rgba(180,0,180,1)").r).toBeCloseTo(180 / 255, 6);
    expect(parseColor("rgb(0 128 255 / 50%)")).toMatchObject({ r: 0, a: 0.5 });
    expect(parseColor("hsl(120, 100%, 50%)").g).toBeCloseTo(1, 5);
    expect(parseColor("transparent").a).toBe(0);
    expect(parseColor("nonsense")).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(parseColor(undefined).a).toBe(1);
  });
});

describe("3D scene from a spec", () => {
  it("builds one object per 3D element and leaves 2D elements to the 2D renderer", () => {
    const { built } = at(example(), 0);
    expect([...built.objects.keys()]).toEqual(["cam", "fill", "key", "floor", "cube", "ring"]);
    expect(built.objects.get("cam")).toBe(built.camera);
    expect(built.objects.get("fill")).toBeInstanceOf(THREE.AmbientLight);
    expect(built.objects.get("key")).toBeInstanceOf(THREE.DirectionalLight);
    expect(mesh(built, "cube").geometry).toBeInstanceOf(THREE.BoxGeometry);
    expect(mesh(built, "ring").geometry).toBeInstanceOf(THREE.TorusGeometry);
    expect(built.defaultLights).toBe(false);
  });

  it("follows the same timeline as 2D: an instant gives one exact pose", () => {
    const spec = example();
    const start = at(spec, 0).built;
    const mid = at(spec, 2500).built;
    const end = at(spec, 5000).built;
    expect(mesh(start, "cube").scale.x).toBeCloseTo(0, 9); // holds its first keyframe before 200 ms
    expect(mesh(start, "cube").visible).toBe(true);
    expect(mesh(mid, "cube").scale.x).toBeCloseTo(1, 6);
    expect(mesh(mid, "cube").rotation.y).toBeCloseTo((150 * Math.PI) / 180, 6); // linear: half of 300 degrees
    expect(mesh(end, "cube").rotation.y).toBeCloseTo((300 * Math.PI) / 180, 6);
    expect(mesh(end, "cube").rotation.x).toBeCloseTo((55 * Math.PI) / 180, 6);
    expect(mesh(end, "cube").position.toArray()).toEqual([-1.4, 0, 0]);
    // Seeking back gives the earlier pose again (scrubbing is exact in both directions).
    const { tl, built } = at(spec, 5000);
    tl.seek(2500);
    built.apply(tl.state);
    expect(mesh(built, "cube").rotation.y).toBeCloseTo(mesh(mid, "cube").rotation.y, 9);
  });

  it("moves the camera and keeps it pointed at its target", () => {
    const spec = example();
    const start = at(spec, 0).built.camera;
    const end = at(spec, 5000).built.camera;
    expect(start.position.toArray()).toEqual([-2.5, 1.2, 8]);
    expect(end.position.x).toBeCloseTo(2.5, 6);
    expect(end.position.z).toBeCloseTo(6.5, 6);
    expect(end.fov).toBe(45);
    const dir = end.getWorldDirection(new THREE.Vector3());
    const want = new THREE.Vector3(0, 0, 0).sub(end.position).normalize();
    expect(dir.distanceTo(want)).toBeLessThan(1e-6);
    expect(end.aspect).toBeCloseTo(1280 / 720, 9);
  });

  it("colors, opacity and material values come from the spec, in sRGB", () => {
    const spec = example();
    spec.elements.find((e) => e.id === "cube")!.props!.opacity = 0.4;
    const { built } = at(spec, 2500);
    const cube = mesh(built, "cube");
    expect(cube.material.color.getHexString(THREE.SRGBColorSpace)).toBe("a371f7");
    expect(cube.material.opacity).toBeCloseTo(0.4, 6);
    expect(cube.material.transparent).toBe(true);
    expect(cube.material.roughness).toBeCloseTo(0.35, 6);
    expect(cube.material.metalness).toBeCloseTo(0.1, 6);
    expect(mesh(built, "ring").material.transparent).toBe(false);
  });

  it("a light of intensity 1 means fully lit, and a scene with no light gets a default one", () => {
    const spec = example();
    const { built } = at(spec, 0);
    expect((built.objects.get("key") as THREE.Light).intensity).toBeCloseTo(Math.PI, 6);
    expect((built.objects.get("fill") as THREE.Light).intensity).toBeCloseTo(0.45 * Math.PI, 6);
    expect((built.objects.get("key") as THREE.Light).position.toArray()).toEqual([4, 6, 5]);
    const unlit: MographSpec = { ...spec, elements: spec.elements.filter((e) => e.type !== "light") };
    expect(validateSpec(unlit).ok).toBe(true);
    const bare = buildScene3d(unlit);
    expect(bare.defaultLights).toBe(true);
    expect(bare.scene.children.filter((c) => (c as THREE.Light).isLight)).toHaveLength(2);
  });

  it("a mesh inside a mesh moves and turns with it", () => {
    const spec = example();
    spec.elements.push({ id: "stud", type: "mesh", parent: "cube", geometry: "sphere", size: [0.2], props: { x: 1, color: "#ffffff" } });
    expect(validateSpec(spec).ok).toBe(true);
    const { built } = at(spec, 2500);
    expect(mesh(built, "stud").parent).toBe(mesh(built, "cube"));
    const world = mesh(built, "stud").getWorldPosition(new THREE.Vector3());
    expect(world.distanceTo(mesh(built, "cube").position)).toBeCloseTo(1, 5); // still 1 unit from the cube's center
    expect(world.x).not.toBeCloseTo(-0.4, 2); // but no longer straight to its right: the cube has turned
  });

  it("builds each geometry at the size the reference documents", () => {
    const sizeOf = (geometry: string, size?: number[]) => {
      const g = geometryFor({ id: "m", type: "mesh", geometry: geometry as never, size });
      g.computeBoundingBox();
      return g.boundingBox!.getSize(new THREE.Vector3()).toArray().map((n) => Math.round(n * 100) / 100);
    };
    expect(sizeOf("box", [2, 1, 0.5])).toEqual([2, 1, 0.5]);
    expect(sizeOf("box")).toEqual([1, 1, 1]);
    expect(sizeOf("sphere", [0.75])).toEqual([1.5, 1.5, 1.5]);
    expect(sizeOf("plane", [4, 2])).toEqual([4, 2, 0]);
    expect(sizeOf("cylinder", [0.5, 3])).toEqual([1, 3, 1]);
    expect(sizeOf("cone", [1, 2])).toEqual([2, 2, 2]);
    expect(sizeOf("torus", [1, 0.25])).toEqual([2.5, 2.5, 0.5]);
  });

  it("an object that is turned off is not drawn, and neither is what is inside it", () => {
    const spec = example();
    spec.elements.push({ id: "stud", type: "mesh", parent: "cube", geometry: "sphere", size: [0.2] });
    spec.elements.find((e) => e.id === "cube")!.hidden = true;
    const { built } = at(spec, 2500);
    expect([mesh(built, "cube").visible, mesh(built, "stud").visible, mesh(built, "ring").visible]).toEqual([false, false, true]);
  });
});

describe("3D model files in the scene", () => {
  /** What a loaded file looks like: a part 10 units wide, far from its own origin, that rises 4 units in 2 seconds. */
  function file() {
    const scene = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({ opacity: 0.5, transparent: true });
    const part = new THREE.Mesh(new THREE.BoxGeometry(10, 4, 2), glass);
    part.name = "part";
    part.position.set(100, 0, 0);
    scene.add(part);
    const rise = new THREE.AnimationClip("Rise", 2, [new THREE.VectorKeyframeTrack("part.position", [0, 2], [100, 0, 0, 100, 4, 0])]);
    const sink = new THREE.AnimationClip("Sink", 2, [new THREE.VectorKeyframeTrack("part.position", [0, 2], [100, 0, 0, 100, -4, 0])]);
    return { scene, animations: [rise, sink], part, glass };
  }
  const withModel = (over: object = {}, ms = 0) => {
    const spec = example();
    spec.elements.push({ id: "robot", type: "model", src: "assets/robot.glb", props: { x: 3, rotY: 90, opacity: 0.5 }, ...over });
    expect(validateSpec(spec)).toMatchObject({ ok: true });
    const tl = compileTimeline(spec);
    const built = buildScene3d(spec);
    const loaded = file();
    const problem = built.setModel("robot", loaded);
    tl.seek(ms);
    built.apply(tl.state);
    built.scene.updateMatrixWorld(true);
    return { tl, built, problem, ...loaded };
  };
  const heightAt = (over: object, ms: number): number => Math.round(withModel(over, ms).part.position.y * 1000) / 1000;

  it("shows a file of any size, from anywhere in its own space, 2 units long and centred on its position", () => {
    const { built, part, problem } = withModel();
    expect(problem).toBeNull();
    const box = new THREE.Box3().setFromObject(built.objects.get("robot")!);
    expect(box.getCenter(new THREE.Vector3()).distanceTo(new THREE.Vector3(3, 0, 0))).toBeLessThan(1e-5);
    // Turned a quarter: its length runs along z.
    expect(box.getSize(new THREE.Vector3()).toArray().map((n) => Math.round(n * 100) / 100)).toEqual([0.4, 0.8, 2]);
    expect(part.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(3, 5);
  });

  it("fades together with what is already see-through in the file", () => {
    expect(withModel().glass.opacity).toBeCloseTo(0.25, 6);
    expect(withModel({ props: {} }).glass).toMatchObject({ opacity: 0.5, transparent: true });
  });

  it("plays its own animation on the video's clock, so an instant gives one exact pose", () => {
    expect(heightAt({}, 1000)).toBe(2);
    expect(heightAt({ speed: 0.5 }, 1000)).toBe(1);
    expect(heightAt({ animation: "Sink" }, 1000)).toBe(-2);
    expect(heightAt({ animation: "none" }, 1000)).toBe(0);
    expect(heightAt({}, 3000)).toBe(2); // it repeats
    const { tl, built, part } = withModel({}, 1800);
    tl.seek(1000);
    built.apply(tl.state);
    expect(part.position.y).toBeCloseTo(2, 5); // scrubbing back is exact too
  });

  it("is measured where the camera sees it, for the handles and the render check", () => {
    const { tl, built } = withModel({ props: {} }, 2500);
    const box = built.measure(tl.state).find((m) => m.id === "robot")!;
    expect(box.w).toBeGreaterThan(100);
    expect(box.x + box.w / 2).toBeCloseTo(640, -1);
  });

  it("says what is wrong with a file that has nothing to show, or not the animation asked for", () => {
    expect(withModel({ animation: "Fly" }).problem).toBe('The 3D model "robot" has no animation "Fly". It has: Rise, Sink.');
    const { built } = withModel();
    expect(built.setModel("robot", { scene: new THREE.Group(), animations: [] })).toContain("nothing in it to show");
  });
});

describe("the render check sees meshes", () => {
  const samplesOf = (spec: MographSpec) => {
    const tl = compileTimeline(spec);
    const built = buildScene3d(spec);
    return sampleTimes(spec).map((t) => {
      tl.seek(t);
      built.apply(tl.state);
      return { t, elements: built.measure(tl.state), stateHash: JSON.stringify(tl.state) };
    });
  };

  it("projects each mesh to where it appears in the frame", () => {
    const spec = example();
    const { tl, built } = at(spec, 2500);
    const boxes = Object.fromEntries(built.measure(tl.state).map((m) => [m.id, m]));
    // Camera is at x = 0 here, looking at the origin: the cube is left of center, the ring right.
    expect(boxes.cube.x + boxes.cube.w / 2).toBeLessThan(640);
    expect(boxes.ring.x + boxes.ring.w / 2).toBeGreaterThan(640);
    for (const id of ["cube", "ring"]) {
      expect(boxes[id].w).toBeGreaterThan(80);
      expect(boxes[id].x).toBeGreaterThan(0);
      expect(boxes[id].x + boxes[id].w).toBeLessThan(1280);
      expect(boxes[id].y).toBeGreaterThan(0);
      expect(boxes[id].y + boxes[id].h).toBeLessThan(720);
    }
    expect(analyzeLayout(spec, samplesOf(spec)).issues).toEqual([]);
  });

  it("reports a mesh placed in pixels instead of units as outside the frame", () => {
    const spec = example();
    spec.elements.find((e) => e.id === "ring")!.props!.x = 400;
    const issues = analyzeLayout(spec, samplesOf(spec)).issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^"ring" is outside the 1280x720 frame whenever it is visible/);
  });

  it("reports a mesh behind the camera as never visible", () => {
    const spec = example();
    spec.elements.find((e) => e.id === "ring")!.props!.z = 40;
    expect(analyzeLayout(spec, samplesOf(spec)).issues).toEqual(['"ring" is never visible: it has no size at every checked instant.']);
  });

  it("measures a floor and walls that run past the camera (a tunnel) by the part in front of it", () => {
    const spec = example();
    spec.elements = [
      { id: "cam", type: "camera", props: { x: 0, y: 0, z: 6, targetX: 0, targetY: 0, targetZ: -20, fov: 50 } },
      // Both run from 14 units behind the camera to 34 in front of it.
      { id: "floor", type: "mesh", geometry: "plane", size: [3, 48], props: { y: -1.5, z: -4, rotX: -90, color: "#333333" } },
      { id: "left", type: "mesh", geometry: "box", size: [0.2, 3, 48], props: { x: -1.6, z: -4, color: "#333333" } },
      { id: "bulb", type: "mesh", geometry: "sphere", size: [0.2], props: { y: 0.8, z: 0, color: "#ffffff" } },
    ];
    spec.tracks = [{ target: "cam", property: "z", keyframes: [{ t: 0, value: 6 }, { t: 5000, value: 4 }] }];
    const { tl, built } = at(spec, 2500);
    const boxes = Object.fromEntries(built.measure(tl.state).map((m) => [m.id, m]));
    // The floor fills the frame from its far end, near the middle, down past the bottom edge.
    expect(boxes.floor.y).toBeGreaterThan(360);
    expect(boxes.floor.y).toBeLessThan(450);
    expect(boxes.floor.y + boxes.floor.h).toBeGreaterThan(720);
    expect(boxes.floor.w).toBeGreaterThan(1280);
    // The wall reaches from the far end out past the left edge.
    expect(boxes.left.x).toBeLessThan(0);
    expect(boxes.left.x + boxes.left.w).toBeGreaterThan(500);
    expect(boxes.left.h).toBeGreaterThan(720);
    expect(analyzeLayout(spec, samplesOf(spec)).issues).toEqual([]);
  });

  it("retiming a 3D keyframe in the editor changes the pose, exactly as in 2D", () => {
    const spec = example();
    const ti = spec.tracks.findIndex((t) => t.target === "cube" && t.property === "scale");
    const dragged = moveKeyframe(spec, ti, 1, 3000);
    expect(mesh(at(spec, 1000).built, "cube").scale.x).toBeCloseTo(1, 6);
    // Arriving at 3000 ms instead of 1000 ms, the cube is still growing at 1000 ms.
    const later = mesh(at(dragged, 1000).built, "cube").scale.x;
    expect(later).toBeGreaterThan(0.3);
    expect(later).toBeLessThan(0.95);
  });
});

describe("the 3D reference", () => {
  it("lists every property of every 3D element type", () => {
    for (const type of ["mesh", "model", "light", "camera"] as const) {
      const row = reference.split("\n").find((l) => l.startsWith(`| \`${type}\` |`)) ?? "";
      const listed = new Set(row.split("|")[3]?.match(/[A-Za-z]+/g) ?? []);
      expect([type, Object.keys(ELEMENT_PROPS[type]).filter((p) => !listed.has(p))]).toEqual([type, []]);
    }
  });
});
