/**
 * The 3D half of the stage, without the pixels: a three.js scene built from a
 * spec's mesh, light and camera elements, and `apply`, which copies one instant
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
  /** Where each mesh lands on screen, in stage pixels (zero size when it is behind the camera). */
  measure(state: TimelineState): Array<{ id: string; x: number; y: number; w: number; h: number; opacity: number }>;
  dispose(): void;
}

export function buildScene3d(spec: MographSpec): Scene3d {
  const { width, height } = spec.meta;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, width / height, 0.05, 2000);
  const objects = new Map<string, THREE.Object3D>();
  const elements = spec.elements.filter(is3dElement);
  const target = new THREE.Vector3();

  for (const el of elements) {
    let obj: THREE.Object3D;
    if (el.type === "mesh") {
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
      if (el.type === "mesh") {
        const mesh = obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        mesh.rotation.set(num(bag.rotX) * DEG, num(bag.rotY) * DEG, num(bag.rotZ) * DEG);
        const s = num(bag.scale, 1);
        mesh.scale.set(s * num(bag.scaleX, 1), s * num(bag.scaleY, 1), s * num(bag.scaleZ, 1));
        const c = parseColor(bag.color);
        mesh.material.color.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
        const opacity = clamp01(num(bag.opacity, 1) * c.a);
        mesh.material.opacity = opacity;
        mesh.material.transparent = opacity < 1;
        mesh.material.depthWrite = opacity >= 1;
        mesh.visible = opacity > 0;
        mesh.material.metalness = clamp01(num(bag.metalness));
        mesh.material.roughness = clamp01(num(bag.roughness, 0.6));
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

  const corner = new THREE.Vector3();
  function measure(state: TimelineState): ReturnType<Scene3d["measure"]> {
    const out: ReturnType<Scene3d["measure"]> = [];
    for (const el of elements) {
      if (el.type !== "mesh") continue;
      const mesh = objects.get(el.id) as THREE.Mesh;
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox!;
      let l = Infinity;
      let t = Infinity;
      let r = -Infinity;
      let b = -Infinity;
      let inFront = 0;
      for (let i = 0; i < 8; i++) {
        corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(mesh.matrixWorld).project(camera);
        if (corner.z < -1 || corner.z > 1) continue;
        inFront++;
        const px = ((corner.x + 1) / 2) * width;
        const py = ((1 - corner.y) / 2) * height;
        l = Math.min(l, px);
        r = Math.max(r, px);
        t = Math.min(t, py);
        b = Math.max(b, py);
      }
      const opacity = clamp01(num(state[el.id]?.opacity, 1) * parseColor(state[el.id]?.color).a);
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
    measure,
    dispose() {
      for (const obj of objects.values()) {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          (obj.material as THREE.Material).dispose();
        }
      }
    },
  };
}
