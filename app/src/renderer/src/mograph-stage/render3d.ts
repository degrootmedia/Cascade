/**
 * The three.js renderer for a stage: a WebGL canvas behind the 2D elements,
 * drawn once per `apply` (never on a clock), so a seek to an instant always
 * gives the same picture and the recorder captures exactly what was applied.
 * Loaded on demand: a 2D-only spec never downloads three.js.
 */
import * as THREE from "three";
import { resolvePost, type RenderQuality } from "../../../shared/mograph/post.js";
import type { MographElement, MographSpec } from "../../../shared/mograph/spec.js";
import type { TimelineState } from "../../../shared/mograph/timeline.js";
import { createPost3d, type Post3d } from "./post3d.js";
import { buildScene3d, parseColor, type Scene3d } from "./scene3d.js";
import type { Stage3d } from "./stage.js";

/**
 * Load the 3D model files of a scene into it. Models are lit by a soft room as
 * well as by the scene's lights: most files have metal in them, and metal with
 * nothing to reflect is black.
 */
async function loadModels(renderer: THREE.WebGLRenderer, built: Scene3d, models: MographElement[], assetUrl: (rel: string) => string, gone: () => boolean): Promise<string[]> {
  if (!models.length) return [];
  const [{ GLTFLoader }, { RoomEnvironment }] = await Promise.all([import("three/examples/jsm/loaders/GLTFLoader.js"), import("three/examples/jsm/environments/RoomEnvironment.js")]);
  if (gone()) return []; // a newer spec has replaced this scene
  const loader = new GLTFLoader();
  loader.register((parser) => {
    // The default loader fetches pictures out of the file by script, which the page's policy refuses; an <img> may show them.
    parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
    return { name: "cascade-textures" };
  });
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  const problems = await Promise.all(
    models.map(async (el) => {
      try {
        const file = await loader.loadAsync(assetUrl(el.src ?? ""));
        file.scene.traverse((o) => {
          const material = (o as THREE.Mesh).material;
          for (const m of Array.isArray(material) ? material : [material]) {
            if (!(m instanceof THREE.MeshStandardMaterial) || m.envMap) continue;
            m.envMap = room;
            m.envMapIntensity = ROOM_LIGHT;
          }
        });
        return built.setModel(el.id, file);
      } catch (e) {
        return `The 3D model "${el.id}" could not load ${el.src}: ${e instanceof Error ? e.message : String(e)}`;
      }
    })
  );
  return problems.filter((p): p is string => p !== null);
}

/** How strongly the room lights a model, beside the scene's own lights. */
const ROOM_LIGHT = 0.5;

/**
 * `density`: drawn pixels per spec pixel, so a video recorded at a higher resolution has a sharp 3D scene too.
 * `quality`: "draft" leaves bloom out of the post-processing (post.ts).
 */
export function createStage3d(host: HTMLElement, spec: MographSpec, density = 1, assetUrl: (rel: string) => string = (rel) => rel, quality: RenderQuality = "final"): Stage3d {
  const { width, height } = spec.meta;
  // preserveDrawingBuffer: the frame must still be in the canvas when the
  // recorder screenshots the page after the script that drew it has returned.
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(density);
  renderer.setSize(width, height, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.dataset.mograph3d = "";
  canvas.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;display:block;pointer-events:none;`;
  host.prepend(canvas); // behind every 2D element: titles and captions sit on top

  const built = buildScene3d(spec);
  const post = resolvePost(spec.post, quality);
  let fx: Post3d | null = null;
  if (post) {
    // Grain and vignette cover the whole frame, so the scene is drawn on the video's own background instead of a see-through canvas.
    const bg = parseColor(spec.meta.background);
    built.scene.background = bg.a > 0 ? new THREE.Color().setRGB(bg.r, bg.g, bg.b, THREE.SRGBColorSpace) : new THREE.Color(0x000000);
    fx = createPost3d(renderer, built.scene, built.camera, { width, height, density }, post);
  }
  let last: TimelineState | null = null;
  let disposed = false;
  const apply = (state: TimelineState, timeMs = 0): void => {
    last = state;
    built.apply(state);
    if (fx) fx.render(Math.round((timeMs * spec.meta.fps) / 1000));
    else renderer.render(built.scene, built.camera);
  };
  return {
    ready: loadModels(renderer, built, spec.elements.filter((e) => e.type === "model"), assetUrl, () => disposed).catch((e: unknown) => [`The 3D models could not load: ${e instanceof Error ? e.message : String(e)}`]),
    apply,
    measure(state) {
      built.apply(state);
      return built.measure(state);
    },
    frame(state, id) {
      built.apply(state);
      return built.frame(id);
    },
    dispose() {
      disposed = true;
      fx?.dispose();
      built.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      last = null;
    },
    info: () => ({ defaultLights: built.defaultLights, drawn: last !== null, post: fx?.passes ?? [] }),
  };
}
