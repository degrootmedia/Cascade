/**
 * Post-processing for the 3D scene, with three.js's own add-ons (no new
 * dependency): the scene is drawn into a buffer, then
 *
 *   RenderPass -> UnrealBloomPass -> film grain -> vignette -> (grade) -> OutputPass
 *
 * Bloom makes what is brighter than its threshold glow (a bulb, a headlight,
 * fire). Grain and vignette give the worn, cinematic look. Like everything on
 * the stage it is drawn once per `render`, for the instant asked for: the
 * grain's pattern comes from the frame number, not from a clock.
 */
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import type { ResolvedPost } from "../../../shared/mograph/post.js";

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Film grain: a little noise on every pixel, new on every frame. It is added
 * to the picture as the eye sees it (not to the light values the scene is
 * computed in), so it is as visible in the shadows as in the highlights and
 * never swamps a dark scene.
 */
const GRAIN_FRAMES = 1024;
const GrainShader = {
  uniforms: { tDiffuse: { value: null }, amount: { value: 0.07 }, frame: { value: 0 } },
  vertexShader: VERTEX,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float amount;
    uniform float frame;
    varying vec2 vUv;
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float n = hash(gl_FragCoord.xy + vec2(frame * 37.0, frame * 91.0)) - 0.5;
      vec3 seen = pow(max(c.rgb, 0.0), vec3(1.0 / 2.2)) + n * amount;
      gl_FragColor = vec4(pow(max(seen, 0.0), vec3(2.2)), c.a);
    }
  `,
};

/** Darker toward the corners: full strength leaves the corners at about a tenth of their light. */
const VignetteShader = {
  uniforms: { tDiffuse: { value: null }, strength: { value: 0.45 } },
  vertexShader: VERTEX,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float strength;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float fromCenter = distance(vUv, vec2(0.5));
      float keep = smoothstep(0.78, 0.22, fromCenter);
      gl_FragColor = vec4(c.rgb * mix(1.0, keep, strength), c.a);
    }
  `,
};

/** Exposure, contrast (around middle gray) and saturation for the whole picture. */
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, exposure: { value: 1 }, contrast: { value: 1 }, saturation: { value: 1 } },
  vertexShader: VERTEX,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float exposure;
    uniform float contrast;
    uniform float saturation;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 rgb = c.rgb * exposure;
      rgb = max((rgb - 0.18) * contrast + 0.18, 0.0);
      float gray = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor = vec4(max(mix(vec3(gray), rgb, saturation), 0.0), c.a);
    }
  `,
};

export interface Post3d {
  /** Draw the scene with the whole chain, for frame `frame` of the video. */
  render(frame: number): void;
  /** Which passes run, in order: for the checks. */
  passes: string[];
  dispose(): void;
}

export function createPost3d(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, size: { width: number; height: number; density: number }, post: ResolvedPost): Post3d {
  const { width, height, density } = size;
  // The scene is drawn into a buffer of the composer's, which has no smoothing of edges unless it is asked for.
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(width * density, height * density, { type: THREE.HalfFloatType, samples: 4 }));
  composer.setPixelRatio(density);
  composer.setSize(width, height);
  const passes = ["render"];
  composer.addPass(new RenderPass(scene, camera));
  let bloom: UnrealBloomPass | null = null;
  if (post.bloom) {
    bloom = new UnrealBloomPass(new THREE.Vector2(width * density, height * density), post.bloom.strength, post.bloom.radius, post.bloom.threshold);
    composer.addPass(bloom);
    passes.push("bloom");
  }
  let grain: ShaderPass | null = null;
  if (post.grain > 0) {
    grain = new ShaderPass(GrainShader);
    grain.uniforms.amount.value = post.grain;
    composer.addPass(grain);
    passes.push("grain");
  }
  if (post.vignette > 0) {
    const vignette = new ShaderPass(VignetteShader);
    vignette.uniforms.strength.value = post.vignette;
    composer.addPass(vignette);
    passes.push("vignette");
  }
  const g = post.grade;
  if (g.exposure !== 1 || g.contrast !== 1 || g.saturation !== 1) {
    const grade = new ShaderPass(GradeShader);
    Object.assign(grade.uniforms.exposure, { value: g.exposure });
    Object.assign(grade.uniforms.contrast, { value: g.contrast });
    Object.assign(grade.uniforms.saturation, { value: g.saturation });
    composer.addPass(grade);
    passes.push("grade");
  }
  // Last: from the light values the passes work in to the colors of the screen.
  composer.addPass(new OutputPass());
  passes.push("output");
  return {
    passes,
    render(frame) {
      // Wrapped: the shader shifts its noise by a multiple of this number, and a large shift (frame 18,000 of a
      // ten-minute video) would leave its arithmetic too few digits for fine noise. The pattern comes round again after 1024 frames.
      if (grain) grain.uniforms.frame.value = frame % GRAIN_FRAMES;
      composer.render();
    },
    dispose() {
      bloom?.dispose();
      composer.dispose();
    },
  };
}
