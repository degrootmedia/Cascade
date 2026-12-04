/**
 * Particle layers (`particles` elements): which of the shipped presets, how
 * many particles, and the options handed to tsParticles. Pure: the stage page
 * runs tsParticles; everything that decides what it is told is here.
 *
 * A preset file is tsParticles' own `particles` options, written for a
 * 1280 x 720 frame. The element then scales it: `density` and the size of its
 * region change the count, `speed` the speeds, and `colors`, `direction` and
 * `size` replace the preset's.
 */
import type { RenderQuality } from "./post.js";
import type { MographElement } from "./spec.js";

export const PARTICLE_LIMITS = {
  /** More than this and a 1080p export crawls; the count is cut to it. */
  maxCount: 600,
  minDensity: 0.1,
  maxDensity: 4,
  minSize: 0.2,
  maxSize: 60,
  maxColors: 8,
  maxSeed: 4294967295,
};

/** The frame the presets were written for. */
const REFERENCE_AREA = 1280 * 720;

/** The simulation advances in steps of this length, whatever the video's frame rate: the same instant is always the same number of steps. */
export const PARTICLE_STEP_MS = 1000 / 60;

/** How many steps the simulation has taken at an instant of the video. */
export const particleSteps = (ms: number): number => Math.max(0, Math.floor(ms / PARTICLE_STEP_MS + 1e-6));

/** A spec's direction word, as tsParticles names it. */
export const PARTICLE_DIRECTIONS: Record<string, string> = {
  up: "top",
  down: "bottom",
  left: "left",
  right: "right",
  "up-left": "top-left",
  "up-right": "top-right",
  "down-left": "bottom-left",
  "down-right": "bottom-right",
  none: "none",
};

export interface ParticleRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a layer is: the box its values give, or the whole frame when it has no size. */
export function particleRegion(frame: { width: number; height: number }, values: { x?: unknown; y?: unknown; width?: unknown; height?: unknown }): ParticleRegion {
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const width = n(values.width);
  const height = n(values.height);
  return width > 0 && height > 0 ? { x: n(values.x), y: n(values.y), width, height } : { x: 0, y: 0, width: frame.width, height: frame.height };
}

/** Particles in a layer: the preset's count, by `density`, by how much of a 1280 x 720 frame the region covers. Draft quality halves it. */
export function particleCount(base: number, density: number, region: { width: number; height: number }, quality: RenderQuality = "final"): number {
  const wanted = base * density * ((region.width * region.height) / REFERENCE_AREA) * (quality === "draft" ? 0.5 : 1);
  return Math.max(1, Math.min(PARTICLE_LIMITS.maxCount, Math.round(wanted)));
}

type Range = number | { min: number; max: number };
const scaled = (v: unknown, by: number): Range => (typeof v === "number" ? v * by : { min: ((v as { min: number }).min ?? 0) * by, max: ((v as { max: number }).max ?? 0) * by });

export interface PresetFile {
  particles: Record<string, unknown> & { number: { value: number } };
}

/**
 * The options for one layer. `pixels` is how many drawn pixels one spec pixel
 * is (a video recorded at a higher resolution draws its particles sharper, in
 * the same places): sizes and speeds are in drawn pixels.
 */
export function particleOptions(preset: PresetFile, el: MographElement, region: { width: number; height: number }, pixels = 1, quality: RenderQuality = "final"): Record<string, unknown> {
  const p = preset.particles as Record<string, Record<string, unknown>>;
  const speed = el.speed ?? 1;
  const move = { ...p.move, speed: scaled(p.move.speed, speed * pixels), ...(el.direction ? { direction: PARTICLE_DIRECTIONS[el.direction] ?? p.move.direction } : {}) };
  const wobble = p.wobble ? { ...p.wobble, distance: scaled(p.wobble.distance, pixels) } : undefined;
  const shadow = p.shadow ? { ...p.shadow, blur: (p.shadow.blur as number) * pixels } : undefined;
  return {
    // Driven by the video's time, one step at a time: nothing may start it, pause it or resize it behind our back.
    autoPlay: false,
    fullScreen: { enable: false },
    detectRetina: false,
    pauseOnBlur: false,
    pauseOnOutsideViewport: false,
    background: { color: { value: "transparent" } },
    interactivity: { events: { onClick: { enable: false }, onHover: { enable: false }, resize: { enable: false } } },
    particles: {
      ...p,
      number: { value: particleCount(preset.particles.number.value, el.density ?? 1, region, quality), density: { enable: false } },
      color: el.colors?.length ? { value: el.colors } : p.color,
      size: { ...p.size, value: el.size?.length === 2 ? { min: el.size[0] * pixels, max: el.size[1] * pixels } : scaled(p.size.value, pixels) },
      move,
      ...(wobble ? { wobble } : {}),
      ...(shadow ? { shadow } : {}),
    },
  };
}
