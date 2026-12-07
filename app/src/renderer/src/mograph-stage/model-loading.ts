/**
 * Loading 3D model files with three.js, for every surface that shows one: Mograph Suite's stage (render3d.ts) and
 * 3D Suite's viewer (model3d/viewer.ts). Both load three.js on demand, and this module with it.
 *
 *   - glTF's pictures: the default loader fetches the pictures packed in a file by script, which the page's policy
 *     refuses; an <img> may show them, so a texture loader that uses one is put in its place.
 *   - light: models are lit by a soft room as well as by any lights of their own. Most files have metal in them, and
 *     metal with nothing to reflect is black.
 */
import * as THREE from "three";
import type { GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Model3dViewable } from "../../../shared/model3d.js";

/** How strongly the room lights a model, beside the scene's own lights. */
export const ROOM_LIGHT = 0.5;

/** A glTF loader whose pictures load as the page's policy allows. */
export async function gltfLoader(): Promise<GLTFLoader> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const loader = new GLTFLoader();
  loader.register((parser) => {
    parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
    return { name: "cascade-textures" };
  });
  return loader;
}

/**
 * The soft room models are lit by (a reflection map): loaded first, then made for a renderer at once, so a caller
 * can check between the two that its renderer is still wanted.
 */
export async function roomMaker(): Promise<(renderer: THREE.WebGLRenderer) => THREE.Texture> {
  const { RoomEnvironment } = await import("three/examples/jsm/environments/RoomEnvironment.js");
  return (renderer) => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    return room;
  };
}

/** Light a loaded model's materials by the room (those that reflect one and have none of their own). */
export function lightByRoom(model: THREE.Object3D, room: THREE.Texture, intensity = ROOM_LIGHT): void {
  model.traverse((o) => {
    const material = (o as THREE.Mesh).material;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!(m instanceof THREE.MeshStandardMaterial) || m.envMap) continue;
      m.envMap = room;
      m.envMapIntensity = intensity;
    }
  });
}

/**
 * Load one model file as a scene and its animations. A .glb or .gltf as it is; an .obj or .stl (shape only, no
 * materials of their own) gets a plain grey surface, seen from both sides (such files often face some of their
 * triangles inward).
 */
export async function loadModelFile(url: string, kind: Model3dViewable): Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  if (kind === "glb" || kind === "gltf") {
    const file: GLTF = await (await gltfLoader()).loadAsync(url);
    return { scene: file.scene, animations: file.animations };
  }
  const plain = new THREE.MeshStandardMaterial({ color: 0x8a919c, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide });
  if (kind === "obj") {
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    const scene = await new OBJLoader().loadAsync(url);
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = plain;
    });
    return { scene, animations: [] };
  }
  const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
  const geometry = await new STLLoader().loadAsync(url);
  geometry.computeVertexNormals();
  return { scene: new THREE.Mesh(geometry, plain), animations: [] };
}
