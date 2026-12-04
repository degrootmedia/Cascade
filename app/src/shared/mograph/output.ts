/**
 * Resolution and frame rate of the recorded video.
 *
 * `meta.width` x `meta.height` is the layout: every position and size in the
 * spec is in those pixels. `meta.resolution` (optional) is how many pixels the
 * short side of the recorded video has. The recorder enlarges the finished
 * picture to it, so choosing 1080p or 4K makes text and shapes sharper and
 * moves nothing. Without it the video is recorded at the layout's own size.
 */
import type { MographSpec } from "./spec.js";

/** The smallest and largest side a layout or a recorded video can have, in pixels. */
export const MIN_SIDE = 16;
export const MAX_SIDE = 4096;

export interface OutputSize {
  width: number;
  height: number;
  /** Recorded pixels per layout pixel. */
  scale: number;
}

export const RESOLUTIONS = [720, 1080, 1440, 2160];
export const FRAME_RATES = [24, 25, 30, 50, 60];

const shortSide = (meta: { width: number; height: number }): number => Math.min(meta.width, meta.height);
/** The largest even number the enlarged layout still covers: H.264 needs even sizes, and an uncovered edge would show. */
const evenDown = (v: number): number => 2 * Math.floor(v / 2 + 1e-6);

function sizeAt(meta: { width: number; height: number }, resolution: number): OutputSize {
  const scale = resolution / shortSide(meta);
  return { width: evenDown(meta.width * scale), height: evenDown(meta.height * scale), scale };
}

export function outputSize(spec: MographSpec): OutputSize {
  return sizeAt(spec.meta, spec.meta.resolution ?? shortSide(spec.meta));
}

/** Whether a resolution can be recorded for this layout, or why not. */
export function resolutionError(meta: { width: number; height: number }, resolution: unknown): string | null {
  if (typeof resolution !== "number" || !Number.isInteger(resolution) || resolution % 2 !== 0 || resolution < MIN_SIDE || resolution > MAX_SIDE) {
    return `must be an even whole number from ${MIN_SIDE} to ${MAX_SIDE}: the short side of the recorded video in pixels, for example 1080`;
  }
  const out = sizeAt(meta, resolution);
  const long = Math.max(out.width, out.height);
  return long > MAX_SIDE ? `would make the video ${out.width} x ${out.height}; the longest side can be ${MAX_SIDE}. Use a smaller one` : null;
}

export interface ResolutionChoice extends OutputSize {
  /** The short side, as `meta.resolution` takes it. */
  value: number;
}

/** What the Resolution control offers: the usual sizes in this video's shape, its own size, and the current one. */
export function resolutionChoices(spec: MographSpec): ResolutionChoice[] {
  const own = shortSide(spec.meta);
  const values = new Set([...RESOLUTIONS, own, spec.meta.resolution ?? own]);
  return [...values]
    .filter((v) => v === own || resolutionError(spec.meta, v) === null)
    .sort((a, b) => a - b)
    .map((value) => ({ value, ...sizeAt(spec.meta, value) }));
}

export function setResolution(spec: MographSpec, resolution: number): MographSpec {
  const { resolution: _old, ...meta } = spec.meta;
  return { ...spec, meta: resolution === shortSide(meta) ? meta : { ...meta, resolution } };
}

/** Keyframes and length are in time, not frames, so they stay exactly as they are. */
export function setFps(spec: MographSpec, fps: number): MographSpec {
  return { ...spec, meta: { ...spec.meta, fps } };
}

/**
 * A spec rewritten from scratch does not mention the resolution the artist
 * chose. Carry it over while the layout has the same short side; a layout of
 * another size was chosen on purpose and is recorded as it is.
 */
export function keepResolution(current: MographSpec, candidate: unknown): unknown {
  const chosen = current.meta.resolution;
  const meta = (candidate as { meta?: Partial<MographSpec["meta"]> } | null)?.meta;
  if (chosen === undefined || !meta || typeof meta !== "object" || meta.resolution !== undefined) return candidate;
  const { width, height } = meta;
  if (typeof width !== "number" || typeof height !== "number" || Math.min(width, height) !== shortSide(current.meta)) return candidate;
  if (resolutionError({ width, height }, chosen)) return candidate;
  return { ...(candidate as object), meta: { ...meta, resolution: chosen } };
}
