/**
 * The recorder on a scaled display. Found when the display of the development
 * machine went from 100% to 150%: the "pixel for pixel" check of a screenshot
 * demo failed (24,714 of 1,752,804 pixels differed) because an element with an
 * odd size or position was resampled. The fix sizes the hidden window in
 * screen units and shrinks the page by the display's scale; this is its
 * arithmetic. The pixels themselves are checked by scripts/mograph-verify.mjs
 * (run it with --scale 1 and --scale 1.5).
 */
import { describe, expect, it } from "vitest";
import { fitStage, frameAction, pngSize } from "../src/main/mograph/stage-fit.js";

describe("fitting the recorder window to a video", () => {
  it("changes nothing on a display at 100%", () => {
    expect(fitStage(1280, 720, 1)).toEqual({ scale: 1, zoom: 1, viewWidth: 1280, viewHeight: 720 });
    expect(fitStage(1280, 720, 1.0000000298)).toEqual({ scale: 1, zoom: 1, viewWidth: 1280, viewHeight: 720 });
  });

  it("covers every pixel of the video at every display scale, with a zoom that cancels the scale", () => {
    for (const scale of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3, 3.5]) {
      for (const [w, h] of [[16, 16], [1280, 720], [1630, 1076], [1918, 1078], [1920, 1080], [3840, 2160], [4096, 4096]]) {
        const fit = fitStage(w, h, scale);
        expect(fit.zoom * fit.scale).toBeCloseTo(1, 12);
        // The window's own pixel size is at least the video's ...
        expect([scale, w, Math.floor(fit.viewWidth * scale + 1e-6) >= w]).toEqual([scale, w, true]);
        expect([scale, h, Math.floor(fit.viewHeight * scale + 1e-6) >= h]).toEqual([scale, h, true]);
        // ... and never a whole screen unit more than needed.
        expect((fit.viewWidth - 1) * scale).toBeLessThan(w);
        expect((fit.viewHeight - 1) * scale).toBeLessThan(h);
      }
    }
    expect(fitStage(1920, 1080, 1.5)).toMatchObject({ viewWidth: 1280, viewHeight: 720 });
    expect(fitStage(1630, 1076, 1.5)).toMatchObject({ viewWidth: 1087, viewHeight: 718 });
  });

  it("falls back to scale 1 when the page reports nonsense", () => {
    for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) expect(fitStage(1280, 720, bad)).toMatchObject({ scale: 1, zoom: 1, viewWidth: 1280 });
  });
});

describe("checking a captured frame", () => {
  const header = (w: number, h: number): Uint8Array => {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, w);
    new DataView(b.buffer).setUint32(20, h);
    return b;
  };

  it("reads the size from a PNG header and rejects anything else", () => {
    expect(pngSize(header(1630, 1076))).toEqual({ width: 1630, height: 1076 });
    expect(pngSize(header(4096, 4096))).toEqual({ width: 4096, height: 4096 });
    expect(pngSize(new Uint8Array(10))).toBeNull();
    expect(pngSize(new TextEncoder().encode("not a png, but long enough to have a header"))).toBeNull();
  });

  it("keeps a frame of the right size, cuts a larger one down, and refuses a smaller one", () => {
    expect(frameAction({ width: 1630, height: 1076 }, 1630, 1076)).toBe("keep");
    expect(frameAction({ width: 1631, height: 1077 }, 1630, 1076)).toBe("crop");
    expect(frameAction({ width: 1630, height: 1077 }, 1630, 1076)).toBe("crop");
    expect(frameAction({ width: 1629, height: 1076 }, 1630, 1076)).toBe("refuse");
    expect(frameAction(null, 1630, 1076)).toBe("refuse");
  });
});
