/**
 * The `post` block of a spec: what is done to the picture of a 3D scene after
 * it is drawn (three.js post-processing). Bloom makes bright things glow, film
 * grain and a vignette give the cinematic look, a grade adjusts the whole
 * picture. A spec without the block is drawn exactly as before.
 *
 * Pure: the validator, the 3D renderer and the tests share it.
 */

export interface PostBlock {
  /** `false` turns bloom off; an object (also an empty one) sets it. Absent: on, at the defaults. */
  bloom?: false | { strength?: number; radius?: number; threshold?: number };
  /** Film grain, 0 (none) to 1. */
  grain?: number;
  /** How much the corners darken, 0 (not at all) to 1. */
  vignette?: number;
  grade?: { exposure?: number; contrast?: number; saturation?: number };
}

/** What `"post": {}` means. Chosen on the rust-tunnel test scene: a bare bulb glows, the grain is seen but not noisy. */
export const POST_DEFAULTS = {
  bloom: { strength: 0.5, radius: 0.3, threshold: 0.8 },
  grain: 0.06,
  vignette: 0.45,
  grade: { exposure: 1, contrast: 1, saturation: 1 },
};

export const POST_RANGES = {
  "bloom.strength": [0, 3],
  "bloom.radius": [0, 1],
  "bloom.threshold": [0, 1],
  grain: [0, 1],
  vignette: [0, 1],
  "grade.exposure": [0.1, 4],
  "grade.contrast": [0, 2],
  "grade.saturation": [0, 2],
} as const;

/** `draft` renders without bloom (the costly pass); everything else is cheap and stays. */
export type RenderQuality = "final" | "draft";

export interface ResolvedPost {
  bloom: { strength: number; radius: number; threshold: number } | null;
  grain: number;
  vignette: number;
  grade: { exposure: number; contrast: number; saturation: number };
}

/** Every value filled in. Null when the spec has no `post` block: nothing is done to the picture. */
export function resolvePost(post: PostBlock | undefined, quality: RenderQuality = "final"): ResolvedPost | null {
  if (!post) return null;
  const bloom = post.bloom === false || quality === "draft" ? null : { ...POST_DEFAULTS.bloom, ...post.bloom };
  return {
    bloom: bloom && bloom.strength > 0 ? bloom : null,
    grain: post.grain ?? POST_DEFAULTS.grain,
    vignette: post.vignette ?? POST_DEFAULTS.vignette,
    grade: { ...POST_DEFAULTS.grade, ...post.grade },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Problems with a `post` block, each naming its JSON path and what would be accepted. */
export function postErrors(raw: unknown): string[] {
  if (!isObj(raw)) return ['post must be an object, for example { "bloom": { "strength": 0.8 }, "grain": 0.07, "vignette": 0.45 }; {} uses the defaults.'];
  const errors: string[] = [];
  const known: Record<string, string[]> = { "": ["bloom", "grain", "vignette", "grade"], bloom: ["strength", "radius", "threshold"], grade: ["exposure", "contrast", "saturation"] };
  const number = (path: keyof typeof POST_RANGES, v: unknown): void => {
    const [min, max] = POST_RANGES[path];
    if (v !== undefined && !(typeof v === "number" && Number.isFinite(v) && v >= min && v <= max)) errors.push(`post.${path} must be a number from ${min} to ${max}.`);
  };
  for (const k of Object.keys(raw)) if (!known[""].includes(k)) errors.push(`post.${k} is not a post setting (${known[""].join(", ")}).`);
  number("grain", raw.grain);
  number("vignette", raw.vignette);
  for (const group of ["bloom", "grade"] as const) {
    const v = raw[group];
    if (v === undefined || (group === "bloom" && v === false)) continue;
    if (!isObj(v)) {
      errors.push(`post.${group} must be an object with ${known[group].join(", ")}${group === "bloom" ? ", or false to turn bloom off" : ""}.`);
      continue;
    }
    for (const k of Object.keys(v)) {
      if (!known[group].includes(k)) errors.push(`post.${group}.${k} is not a setting (${known[group].join(", ")}).`);
      else number(`${group}.${k}` as keyof typeof POST_RANGES, v[k]);
    }
  }
  return errors;
}
