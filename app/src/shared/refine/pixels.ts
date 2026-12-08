/**
 * Frame measurements by code, from raw RGBA pixels (a captured frame or view): a blank frame (one flat colour, or
 * nothing drawn) and how different two frames are. Sampled on a grid so a 1080p frame costs a few thousand reads.
 */

export interface FrameStats {
  /** Mean luminance, 0-255. */
  mean: number;
  /** Standard deviation of luminance, 0-255: near 0 is one flat colour. */
  spread: number;
  /** Share of sampled pixels that are not fully transparent. */
  opaque: number;
  samples: number;
}

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Grid step that samples about `target` pixels. */
const stepFor = (width: number, height: number, target: number): number => Math.max(1, Math.floor(Math.sqrt((width * height) / target)));

export function frameStats(rgba: ArrayLike<number>, width: number, height: number, target = 4096): FrameStats {
  const step = stepFor(width, height, target);
  let n = 0;
  let sum = 0;
  let sq = 0;
  let opaque = 0;
  for (let y = Math.floor(step / 2); y < height; y += step) {
    for (let x = Math.floor(step / 2); x < width; x += step) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3] ?? 255;
      if (a > 0) opaque++;
      const l = (luma(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0) * a) / 255;
      sum += l;
      sq += l * l;
      n++;
    }
  }
  if (!n) return { mean: 0, spread: 0, opaque: 0, samples: 0 };
  const mean = sum / n;
  return { mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)), opaque: opaque / n, samples: n };
}

/** A frame with nothing on it: one flat colour (spread under 2 of 255), or almost nothing drawn. */
export const isBlankFrame = (s: FrameStats): boolean => s.samples > 0 && (s.spread < 2 || s.opaque < 0.01);

/** Mean absolute difference of two same-sized frames' luminance, 0-255 (sampled like frameStats). */
export function frameDifference(a: ArrayLike<number>, b: ArrayLike<number>, width: number, height: number, target = 4096): number {
  const step = stepFor(width, height, target);
  let n = 0;
  let sum = 0;
  for (let y = Math.floor(step / 2); y < height; y += step) {
    for (let x = Math.floor(step / 2); x < width; x += step) {
      const i = (y * width + x) * 4;
      sum += Math.abs(luma(a[i] ?? 0, a[i + 1] ?? 0, a[i + 2] ?? 0) - luma(b[i] ?? 0, b[i + 1] ?? 0, b[i + 2] ?? 0));
      n++;
    }
  }
  return n ? sum / n : 0;
}
