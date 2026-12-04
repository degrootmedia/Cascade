/**
 * The three.js renderer for a stage: a WebGL canvas behind the 2D elements,
 * drawn once per `apply` (never on a clock), so a seek to an instant always
 * gives the same picture and the recorder captures exactly what was applied.
 * Loaded on demand: a 2D-only spec never downloads three.js.
 */
import * as THREE from "three";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { TimelineState } from "../../../shared/mograph/timeline.js";
import { buildScene3d } from "./scene3d.js";
import type { Stage3d } from "./stage.js";

/** `density`: drawn pixels per spec pixel, so a video recorded at a higher resolution has a sharp 3D scene too. */
export function createStage3d(host: HTMLElement, spec: MographSpec, density = 1): Stage3d {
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
  let last: TimelineState | null = null;
  return {
    apply(state) {
      last = state;
      built.apply(state);
      renderer.render(built.scene, built.camera);
    },
    measure(state) {
      built.apply(state);
      return built.measure(state);
    },
    dispose() {
      built.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      last = null;
    },
    info: () => ({ defaultLights: built.defaultLights, drawn: last !== null }),
  };
}
