/**
 * Fitting the recorder's hidden window to a video on any display.
 *
 * A window on a display scaled to 150% lays its page out on a grid of 1.5
 * device pixels per CSS pixel. Overriding the device scale to 1 does not
 * change that grid: anything with an odd size or position lands on half a
 * device pixel and is resampled, so a screenshot is no longer shown pixel for
 * pixel and the same spec records differently on different machines.
 *
 * Instead the page is shrunk by exactly the display's scale (stage `setZoom`),
 * which makes one spec pixel one device pixel again, and the window is sized
 * in screen units to cover the video. The frame is then cut to the video's
 * size. Measured in an Electron 33 window at scales 1, 1.25, 1.5, 1.75, 2 and
 * 2.5: the frames are identical to the ones recorded at scale 1, text included.
 *
 * Nothing here imports Electron, so the arithmetic is tested directly.
 */

export interface StageFit {
  /** Device pixels per CSS pixel in the window: the display's scale. (The window has its own session, so the app's zoom is not in it.) */
  scale: number;
  /** The zoom the stage page needs so that one spec pixel is one device pixel. */
  zoom: number;
  /** The window's content size, in screen units, that covers the video. */
  viewWidth: number;
  viewHeight: number;
}

export function fitStage(width: number, height: number, devicePixelRatio: number): StageFit {
  const raw = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const scale = Math.abs(raw - 1) < 1e-6 ? 1 : raw;
  // The smallest whole number of screen units that is at least the video's size in device pixels.
  const cover = (px: number): number => Math.ceil(px / scale - 1e-9);
  return { scale, zoom: 1 / scale, viewWidth: cover(width), viewHeight: cover(height) };
}

/** The pixel size written in a PNG's header, or null when the data is not a PNG. */
export function pngSize(png: Uint8Array): { width: number; height: number } | null {
  const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.length < 24 || SIGNATURE.some((b, i) => png[i] !== b)) return null;
  const u32 = (at: number): number => ((png[at] << 24) | (png[at + 1] << 16) | (png[at + 2] << 8) | png[at + 3]) >>> 0;
  return { width: u32(16), height: u32(20) };
}

/**
 * What to do with a captured frame: use it as it is, cut it down to the
 * video's size, or refuse it (a frame smaller than the video cannot be right).
 */
export function frameAction(got: { width: number; height: number } | null, width: number, height: number): "keep" | "crop" | "refuse" {
  if (!got || got.width < width || got.height < height) return "refuse";
  return got.width === width && got.height === height ? "keep" : "crop";
}
