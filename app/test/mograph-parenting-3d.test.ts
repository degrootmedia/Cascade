/**
 * Parenting in 3D, the scene: what is inside a mesh or a model is drawn only while its parent is. Turning the
 * parent off, trimming it and fading it to an opacity of 0 take its children along, as they always have (saved
 * projects look the same); above 0 the parent's opacity is its own.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildScene3d } from "../src/renderer/src/mograph-stage/scene3d.js";
import { starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";

/** A box with a knob on it: `box` is the box element (a mesh unless it says otherwise). */
function parts(box: Partial<MographElement> = {}, withKnob = true): MographSpec {
  const r = validateSpec({
    ...starterSpec("Parts"),
    kind: "3d",
    elements: [
      { id: "cam", type: "camera", props: { z: 6 } },
      { id: "box", type: "mesh", geometry: "box", ...box },
      ...(withKnob ? [{ id: "knob", type: "mesh", geometry: "sphere", size: [0.2], parent: "box", props: { x: 0.6 } }] : []),
    ],
    tracks: [],
  });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}

function sceneAt(spec: MographSpec, ms: number, file?: THREE.Object3D) {
  const built = buildScene3d(spec);
  if (file) built.setModel("box", { scene: file, animations: [] });
  const tl = compileTimeline(spec);
  tl.seek(ms);
  built.apply(tl.state);
  return built;
}

/** What three.js draws: an object that is visible, inside objects that all are, with a visible material. */
function drawn(obj: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (!o.visible) return false;
  return ((obj as THREE.Mesh).material as THREE.Material | undefined)?.visible ?? true;
}

const knob = (built: ReturnType<typeof buildScene3d>) => built.objects.get("knob") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

describe("a 3D child is drawn only while its parent is", () => {
  it("a parent faded to 0 takes its children with it; above 0 its opacity is its own", () => {
    const gone = sceneAt(parts({ props: { opacity: 0 } }), 500);
    expect([drawn(gone.objects.get("box")!), drawn(knob(gone))]).toEqual([false, false]);
    const half = sceneAt(parts({ props: { opacity: 0.5 } }), 500);
    expect([drawn(half.objects.get("box")!), drawn(knob(half))]).toEqual([true, true]);
    expect(knob(half).material.opacity).toBe(1);
  });

  it("so does a mesh made fully see-through by its color", () => {
    const clear = sceneAt(parts({ props: { color: "transparent" } }), 500);
    expect(drawn(knob(clear))).toBe(false);
  });

  it("a model faded to 0 takes its children with it", () => {
    const file = (): THREE.Object3D => new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const model = (opacity: number) => parts({ type: "model", geometry: undefined, src: "assets/robot.glb", props: { opacity } });
    const gone = sceneAt(model(0), 500, file());
    expect(drawn(knob(gone))).toBe(false);
    const half = sceneAt(model(0.5), 500, file());
    expect(drawn(knob(half))).toBe(true);
    expect(knob(half).material.opacity).toBe(1);
  });

  it("a hidden or trimmed parent takes its children with it", () => {
    expect(drawn(knob(sceneAt(parts({ hidden: true }), 500)))).toBe(false);
    const trimmed = parts({ in: 1000 });
    expect(drawn(knob(sceneAt(trimmed, 500)))).toBe(false);
    expect(drawn(knob(sceneAt(trimmed, 1500)))).toBe(true);
  });

  it("the render check is told so: what is not drawn measures at opacity 0, as in 2D", () => {
    const opacityOf = (spec: MographSpec, ms: number, id: string): number | undefined => {
      const built = sceneAt(spec, ms);
      const tl = compileTimeline(spec);
      tl.seek(ms);
      return built.measure(tl.state).find((m) => m.id === id)?.opacity;
    };
    // A part of a box faded out, a box outside its time, and a part of a box outside its time.
    expect(opacityOf(parts({ props: { opacity: 0 } }), 500, "knob")).toBe(0);
    expect(opacityOf(parts({ in: 1000 }, false), 500, "box")).toBe(0);
    expect(opacityOf(parts({ in: 1000 }), 500, "knob")).toBe(0);
    // Drawn: its own opacity, as before.
    expect(opacityOf(parts({ in: 1000 }), 1500, "knob")).toBe(1);
    expect(opacityOf(parts({ props: { opacity: 0.5 } }), 500, "box")).toBe(0.5);
  });

  it("an object with no parent is drawn while its opacity is above 0, as before", () => {
    const alone = (opacity: number) => sceneAt(parts({ props: { opacity } }, false), 500).objects.get("box")!;
    expect([alone(0), alone(0.01), alone(1)].map(drawn)).toEqual([false, true, true]);
  });
});
