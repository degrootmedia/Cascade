/**
 * The 3D half of the stage, without the pixels: a three.js scene built from a
 * spec's mesh, model, light and camera elements, and `apply`, which copies one instant
 * of the shared timeline onto it. No WebGL here, so it runs (and is tested) in
 * plain Node; render3d.ts puts a WebGL renderer on top.
 *
 * Conventions (documented for the agent in references/spec-3d.md): y is up,
 * the default camera sits at z = 6 looking at the origin, rotations are in
 * degrees, and a light of intensity 1 shows a surface facing it at its full
 * color.
 */
import * as THREE from "three";
import type { MographElement, MographSpec, PropValue } from "../../../shared/mograph/spec.js";
import { is3dElement } from "../../../shared/mograph/spec.js";
import type { TimelineState } from "../../../shared/mograph/timeline.js";

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/** A CSS color as 0..1 sRGB components. Unknown input is opaque white, never a throw. */
export function parseColor(value: PropValue | undefined): Rgba {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(s)?.[1];
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    const n = (i: number): number => parseInt(full.slice(i, i + 2), 16) / 255;
    return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) : 1 };
  }
  const fn = /^(rgb|hsl)a?\(([^)]+)\)$/.exec(s);
  if (fn) {
    const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
    const num = (p: string | undefined, scale: number): number => (p === undefined ? 0 : p.endsWith("%") ? (parseFloat(p) / 100) * scale : parseFloat(p));
    const a = parts[3] === undefined ? 1 : clamp01(num(parts[3], 1));
    if (fn[1] === "rgb") return { r: clamp01(num(parts[0], 255) / 255), g: clamp01(num(parts[1], 255) / 255), b: clamp01(num(parts[2], 255) / 255), a };
    const c = new THREE.Color().setHSL((((parseFloat(parts[0]) % 360) + 360) % 360) / 360, clamp01(num(parts[1], 1)), clamp01(num(parts[2], 1)), THREE.SRGBColorSpace);
    const out = c.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    return { ...out, a };
  }
  return { r: 1, g: 1, b: 1, a: 1 };
}

const DEG = Math.PI / 180;
const num = (v: PropValue | undefined, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** `size` means what the shape needs: see the table in references/spec-3d.md. */
export function geometryFor(el: MographElement): THREE.BufferGeometry {
  const s = el.size ?? [];
  switch (el.geometry) {
    case "sphere":
      return new THREE.SphereGeometry(s[0] ?? 0.5, 48, 32);
    case "plane":
      return new THREE.PlaneGeometry(s[0] ?? 1, s[1] ?? s[0] ?? 1);
    case "cylinder":
      return new THREE.CylinderGeometry(s[0] ?? 0.5, s[0] ?? 0.5, s[1] ?? 1, 48);
    case "cone":
      return new THREE.ConeGeometry(s[0] ?? 0.5, s[1] ?? 1, 48);
    case "torus":
      return new THREE.TorusGeometry(s[0] ?? 0.5, s[1] ?? 0.18, 24, 72);
    default:
      return new THREE.BoxGeometry(s[0] ?? 1, s[1] ?? s[0] ?? 1, s[2] ?? s[0] ?? 1);
  }
}

export interface Scene3d {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  objects: Map<string, THREE.Object3D>;
  /** True when the spec had no light of its own and the default pair was added. */
  defaultLights: boolean;
  apply(state: TimelineState): void;
  /** Put a loaded file into its `model` element. Returns what is wrong with it in plain words, or null. */
  setModel(id: string, file: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }): string | null;
  /** Where each mesh and model lands on screen, in stage pixels (zero size when it is behind the camera). */
  measure(state: TimelineState): Array<{ id: string; x: number; y: number; w: number; h: number; opacity: number }>;
  /** The space of an element's children in the scene (null: the scene's own), as of the last apply: a column-major 4x4. */
  frame(id: string | null): number[] | null;
  dispose(): void;
}

/** Longest side of a model at scale 1, in scene units: files come in every size there is. */
export const MODEL_SIZE = 2;

interface Model {
  box: THREE.Box3;
  materials: Array<{ material: THREE.Material; opacity: number; transparent: boolean; depthWrite: boolean }>;
  mixer: THREE.AnimationMixer | null;
}

/** See-through or solid. The shader is built for one of the two, so it is rebuilt when that changes. */
function setOpacity(material: THREE.Material, opacity: number, transparent = false, depthWrite = true): void {
  material.opacity = opacity;
  material.depthWrite = depthWrite && opacity >= 1;
  const now = transparent || opacity < 1;
  if (material.transparent !== now) {
    material.transparent = now;
    material.needsUpdate = true;
  }
}

export function buildScene3d(spec: MographSpec): Scene3d {
  const { width, height } = spec.meta;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, width / height, 0.05, 2000);
  const objects = new Map<string, THREE.Object3D>();
  const elements = spec.elements.filter(is3dElement);
  const target = new THREE.Vector3();
  const models = new Map<string, Model>();

  for (const el of elements) {
    let obj: THREE.Object3D;
    if (el.type === "model") {
      obj = new THREE.Group(); // filled by setModel
    } else if (el.type === "mesh") {
      obj = new THREE.Mesh(geometryFor(el), new THREE.MeshStandardMaterial({ side: el.geometry === "plane" ? THREE.DoubleSide : THREE.FrontSide }));
    } else if (el.type === "light") {
      if (el.light === "ambient") obj = new THREE.AmbientLight();
      else if (el.light === "point") obj = Object.assign(new THREE.PointLight(), { decay: 0 });
      else if (el.light === "spot") obj = Object.assign(new THREE.SpotLight(), { decay: 0, angle: Math.PI / 5, penumbra: 0.35 });
      else obj = new THREE.DirectionalLight();
    } else {
      obj = camera;
    }
    obj.name = el.id;
    objects.set(el.id, obj);
  }
  for (const el of elements) {
    const obj = objects.get(el.id)!;
    (el.parent ? (objects.get(el.parent) ?? scene) : scene).add(obj);
    // Directional and spot lights aim at the origin of the scene.
    if (obj instanceof THREE.DirectionalLight || obj instanceof THREE.SpotLight) scene.add(obj.target);
  }
  if (!objects.has(elements.find((e) => e.type === "camera")?.id ?? "")) scene.add(camera);

  // A mesh under no light is a black shape, which reads as a broken render.
  const defaultLights = !elements.some((e) => e.type === "light");
  if (defaultLights) {
    scene.add(new THREE.AmbientLight(0xffffff, 0.55 * Math.PI));
    const key = new THREE.DirectionalLight(0xffffff, 0.9 * Math.PI);
    key.position.set(4, 6, 8);
    scene.add(key, key.target);
  }

  function apply(state: TimelineState): void {
    for (const el of elements) {
      const bag = state[el.id];
      const obj = objects.get(el.id);
      if (!bag || !obj) continue;
      obj.position.set(num(bag.x), num(bag.y), num(bag.z));
      const there = !bag.off && bag.shown !== 0;
      obj.visible = there;
      if (el.type === "mesh" || el.type === "model") {
        obj.rotation.set(num(bag.rotX) * DEG, num(bag.rotY) * DEG, num(bag.rotZ) * DEG);
        const s = num(bag.scale, 1);
        obj.scale.set(s * num(bag.scaleX, 1), s * num(bag.scaleY, 1), s * num(bag.scaleZ, 1));
      }
      // A mesh or a model faded out is not drawn, and neither is what is inside it (as when it is hidden or out of its time).
      if (el.type === "model") {
        const model = models.get(el.id);
        const opacity = clamp01(num(bag.opacity, 1));
        obj.visible = there && opacity > 0;
        for (const m of model?.materials ?? []) setOpacity(m.material, m.opacity * opacity, m.transparent, m.depthWrite);
        model?.mixer?.setTime((num(bag.time) / 1000) * num(bag.speed, 1));
      } else if (el.type === "mesh") {
        const mesh = obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        const c = parseColor(bag.color);
        mesh.material.color.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
        const opacity = clamp01(num(bag.opacity, 1) * c.a);
        setOpacity(mesh.material, opacity);
        mesh.visible = there && opacity > 0;
        mesh.material.metalness = clamp01(num(bag.metalness));
        mesh.material.roughness = clamp01(num(bag.roughness, 0.6));
        // A mesh that gives off light of its own color (a bulb, a screen, fire): what bloom has to work with. 0 is none, as before.
        const glow = Math.max(0, num(bag.glow));
        mesh.material.emissive.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
        mesh.material.emissiveIntensity = glow;
      } else if (el.type === "light") {
        const light = obj as THREE.Light;
        const c = parseColor(bag.color);
        light.color.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
        // three.js lights are physical: a surface facing a light of intensity 1
        // shows 1/pi of its color. The spec's 1 means "fully lit".
        light.intensity = Math.max(0, num(bag.intensity, 1)) * Math.PI;
      } else {
        camera.fov = Math.max(5, Math.min(120, num(bag.fov, 50)));
        camera.updateProjectionMatrix();
        target.set(num(bag.targetX), num(bag.targetY), num(bag.targetZ));
      }
    }
    scene.updateMatrixWorld(true);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
  }

  function setModel(id: string, file: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }): string | null {
    const el = elements.find((e) => e.id === id);
    const holder = objects.get(id);
    if (!el || !holder) return null;
    const bounds = new THREE.Box3().setFromObject(file.scene);
    const size = bounds.getSize(new THREE.Vector3());
    const longest = Math.max(size.x, size.y, size.z);
    if (!(longest > 0)) return `The 3D model "${id}" has nothing in it to show.`;
    // Centred on the element's position, whatever the file's own origin and units are.
    const scale = MODEL_SIZE / longest;
    const inner = new THREE.Group();
    inner.scale.setScalar(scale);
    inner.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-scale);
    inner.add(file.scene);
    holder.add(inner);
    const materials = new Set<THREE.Material>();
    file.scene.traverse((o) => {
      const used = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      for (const m of Array.isArray(used) ? used : used ? [used] : []) materials.add(m);
      // An animated figure moves out of the box its bones started in.
      if (file.animations.length) o.frustumCulled = false;
    });
    const half = size.multiplyScalar(scale / 2);
    const still = el.animation === "none" || file.animations.length === 0;
    const clip = still ? undefined : el.animation === undefined ? file.animations[0] : file.animations.find((a) => a.name === el.animation);
    const mixer = clip ? new THREE.AnimationMixer(file.scene) : null;
    if (clip) mixer!.clipAction(clip).play();
    models.set(id, { box: new THREE.Box3(half.clone().negate(), half), materials: [...materials].map((m) => ({ material: m, opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite })), mixer });
    return still || clip ? null : `The 3D model "${id}" has no animation "${el.animation}". It has: ${file.animations.map((a) => a.name).join(", ")}.`;
  }

  const corner = new THREE.Vector3();
  const edgePoint = new THREE.Vector3();
  const corners = Array.from({ length: 8 }, () => new THREE.Vector3());
  /** The 12 edges of a box, as pairs of its corners (corner i has bit 0 for x, 1 for y, 2 for z). */
  const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
  function measure(state: TimelineState): ReturnType<Scene3d["measure"]> {
    const out: ReturnType<Scene3d["measure"]> = [];
    // In the camera's own space it looks down -z: a point is in front of it when its z is below this.
    const front = -camera.near * 1.001;
    for (const el of elements) {
      if (el.type !== "mesh" && el.type !== "model") continue;
      const obj = objects.get(el.id)!;
      if (obj instanceof THREE.Mesh) obj.geometry.computeBoundingBox();
      const box = obj instanceof THREE.Mesh ? (obj.geometry.boundingBox as THREE.Box3) : models.get(el.id)?.box;
      if (!box) continue; // a model that did not load is reported as that
      let l = Infinity;
      let t = Infinity;
      let r = -Infinity;
      let b = -Infinity;
      let inFront = 0;
      const add = (p: THREE.Vector3): void => {
        corner.copy(p).applyMatrix4(camera.projectionMatrix);
        if (corner.z > 1) return; // beyond what the camera draws
        inFront++;
        const px = ((corner.x + 1) / 2) * width;
        const py = ((1 - corner.y) / 2) * height;
        l = Math.min(l, px);
        r = Math.max(r, px);
        t = Math.min(t, py);
        b = Math.max(b, py);
      };
      for (let i = 0; i < 8; i++) corners[i].set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(obj.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      // Edge by edge, keeping the part in front of the camera: a floor or a wall that runs past the
      // camera (a tunnel, a room) is as large on screen as that part, not as its far corners alone.
      for (let e = 0; e < EDGES.length; e += 2) {
        const p = corners[EDGES[e]];
        const q = corners[EDGES[e + 1]];
        const pIn = p.z <= front;
        const qIn = q.z <= front;
        if (!pIn && !qIn) continue;
        add(pIn ? p : edgePoint.lerpVectors(q, p, (front - q.z) / (p.z - q.z)));
        add(qIn ? q : edgePoint.lerpVectors(p, q, (front - p.z) / (q.z - p.z)));
      }
      // Not drawn, it or anything it is inside being off, out of its time or faded out (apply has just said): 0, as in 2D.
      let drawn = true;
      for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (!o.visible) drawn = false;
      const opacity = drawn ? clamp01(num(state[el.id]?.opacity, 1) * (el.type === "mesh" ? parseColor(state[el.id]?.color).a : 1)) : 0;
      out.push(inFront ? { id: el.id, x: l, y: t, w: r - l, h: b - t, opacity } : { id: el.id, x: 0, y: 0, w: 0, h: 0, opacity });
    }
    return out;
  }

  return {
    scene,
    camera,
    objects,
    defaultLights,
    apply,
    setModel,
    measure,
    frame(id) {
      if (id === null) return [...new THREE.Matrix4().elements];
      const obj = objects.get(id);
      return obj ? [...obj.matrixWorld.elements] : null;
    },
    dispose() {
      scene.traverse((o) => {
        const { geometry, material } = o as THREE.Mesh;
        geometry?.dispose();
        for (const m of Array.isArray(material) ? material : material ? [material] : []) {
          for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
          m.dispose();
        }
      });
    },
  };
}
