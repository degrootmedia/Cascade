/**
 * 3D Suite's viewer: one model file, to turn (drag), zoom (scroll) and move (right-drag) before it is used. Loaded on
 * demand with three.js (the suite's page never downloads it otherwise), through the loaders Mograph Suite's stage uses
 * (mograph-stage/model-loading.ts), so a model looks the same in both.
 *
 * It draws only when the view changes, or every frame while the model's own animation plays (its first, in a loop).
 *
 * `renderModelPicture` draws a model's picture (the gallery's) the same way, from the viewer's first view: the same
 * page behind it, the same lights, the same three-quarter view.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Model3dPictureFormat, Model3dViewable } from "../../../shared/model3d.js";
import { lightByRoom, loadModelFile, roomMaker } from "../mograph-stage/model-loading.js";

export interface ModelViewer {
  /** The animation playing, by name (null: the model has none). */
  animation: string | null;
  /** Back to the first view. */
  reset(): void;
  dispose(): void;
}

/** The model's longest side, in the viewer's units: the camera is placed for it. */
const SIZE = 2;
/** The page behind the model: the gallery's previews are drawn on the same. */
const BACKGROUND = 0xf4f6f9;
/** The camera's field of view, in degrees. */
const FOV = 35;

/** The scene the viewer and a picture both draw: the page, the lights, the model centred, the first view. */
interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Free the scene's geometry, materials, textures and the room's light (not the renderer). */
  dispose(): void;
}

function stage(model: THREE.Object3D, room: THREE.Texture, aspect: number): Stage {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BACKGROUND);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f98, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 5, 4);
  scene.add(sun);
  lightByRoom(model, room);

  // Centred, its longest side SIZE, whatever the file's own origin and units are.
  const bounds = new THREE.Box3().setFromObject(model);
  const longest = Math.max(...bounds.getSize(new THREE.Vector3()).toArray());
  if (!(longest > 0)) {
    room.dispose();
    throw new Error("the file has nothing in it to show");
  }
  const holder = new THREE.Group();
  const scale = SIZE / longest;
  holder.scale.setScalar(scale);
  holder.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-scale);
  holder.add(model);
  scene.add(holder);

  const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.01, 100);
  // A three-quarter view from a little above, far enough to see all of it.
  const distance = (SIZE / Math.tan(THREE.MathUtils.degToRad(FOV / 2))) * 0.95;
  camera.position.copy(new THREE.Vector3(1, 0.65, 1.25).normalize().multiplyScalar(distance));
  camera.lookAt(0, 0, 0);

  return {
    scene,
    camera,
    dispose() {
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose();
        const used = mesh.material as THREE.Material | THREE.Material[] | undefined;
        for (const m of Array.isArray(used) ? used : used ? [used] : []) {
          for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
          m.dispose();
        }
      });
      room.dispose();
    },
  };
}

export async function createModelViewer(host: HTMLElement, url: string, kind: Model3dViewable): Promise<ModelViewer> {
  const [file, makeRoom] = await Promise.all([loadModelFile(url, kind), roomMaker()]);
  const width = Math.max(1, host.clientWidth);
  const height = Math.max(1, host.clientHeight);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.style.cssText = "display:block;width:100%;height:100%;";
  host.append(canvas);

  let set: Stage;
  try {
    set = stage(file.scene, makeRoom(renderer), width / height);
  } catch (e) {
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    throw e;
  }
  const { scene, camera } = set;
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.minDistance = SIZE * 0.3;
  controls.maxDistance = SIZE * 12;
  controls.update();
  controls.saveState();

  const draw = (): void => renderer.render(scene, camera);
  controls.addEventListener("change", draw);

  // The model's own animation, if it has one: the first, in a loop.
  const clip = file.animations[0] ?? null;
  const mixer = clip ? new THREE.AnimationMixer(file.scene) : null;
  if (clip) mixer!.clipAction(clip).play();
  const clock = new THREE.Clock();
  let frame = 0;
  const tick = (): void => {
    mixer!.update(clock.getDelta());
    draw();
    frame = requestAnimationFrame(tick);
  };
  if (mixer) frame = requestAnimationFrame(tick);

  const resize = new ResizeObserver(() => {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  });
  resize.observe(host);
  draw();

  return {
    animation: clip ? clip.name || "its animation" : null,
    reset() {
      controls.reset();
      draw();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      controls.dispose();
      mixer?.stopAllAction();
      set.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

const MIME: Record<Model3dPictureFormat, string> = { png: "image/png", webp: "image/webp", jpg: "image/jpeg" };

/**
 * A model's picture, drawn off screen as the viewer first shows it (`size`² pixels, the model at rest: an animated one
 * in its first pose), in `format`. Everything it makes is freed before it returns.
 */
export async function renderModelPicture(url: string, kind: Model3dViewable, format: Model3dPictureFormat = "png", size = 1024): Promise<Blob> {
  const [file, makeRoom] = await Promise.all([loadModelFile(url, kind), roomMaker()]);
  // preserveDrawingBuffer: the canvas is read after the frame is drawn.
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  let set: Stage | null = null;
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    set = stage(file.scene, makeRoom(renderer), 1);
    renderer.render(set.scene, set.camera);
    const blob = await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, MIME[format], 0.92));
    if (!blob || blob.type !== MIME[format]) throw new Error(`the picture could not be made as a .${format}`);
    return blob;
  } finally {
    set?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
