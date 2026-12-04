/**
 * Resolution and frame rate of the recorded video. The resolution is how
 * densely the same layout is recorded: picking 1080p or 4K never moves,
 * rewraps or resizes anything in the composition.
 */
import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/shared/mograph/diff.js";
import { FRAME_RATES, keepResolution, outputSize, resolutionChoices, setFps, setResolution } from "../src/shared/mograph/output.js";
import { describeSpec, starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { captureFrame, recordFrames, renderCheck } from "../src/main/mograph/render.js";
import { makeMographTools, newGenerationState, type MographToolHost } from "../src/main/mograph/tools.js";
import type { StageDriver } from "../src/main/mograph/stage-window.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const sized = (width: number, height: number, resolution?: number): MographSpec => {
  const s = starterSpec("Out");
  return { ...s, meta: { ...s.meta, width, height, ...(resolution === undefined ? {} : { resolution }) } };
};

describe("output size", () => {
  it("is the layout's own size until a resolution is chosen, so existing videos record exactly as before", () => {
    expect(outputSize(starterSpec())).toEqual({ width: 1280, height: 720, scale: 1 });
    expect(outputSize(sized(1630, 1076))).toEqual({ width: 1630, height: 1076, scale: 1 });
  });

  it("scales the whole frame by its short side, for landscape, portrait and square", () => {
    expect(outputSize(sized(1280, 720, 1080))).toEqual({ width: 1920, height: 1080, scale: 1.5 });
    expect(outputSize(sized(1280, 720, 2160))).toEqual({ width: 3840, height: 2160, scale: 3 });
    expect(outputSize(sized(720, 1280, 1080))).toEqual({ width: 1080, height: 1920, scale: 1.5 });
    expect(outputSize(sized(1080, 1080, 720))).toMatchObject({ width: 720, height: 720 });
  });

  it("always gives even sizes (H.264 needs them) that the layout fully covers", () => {
    for (const [w, h] of [[1630, 1076], [1084, 716], [1918, 1078], [1366, 768]])
      for (const r of [720, 1080, 1440, 2160]) {
        const o = outputSize(sized(w, h, r));
        expect([w, h, r, o.width % 2, o.height % 2]).toEqual([w, h, r, 0, 0]);
        expect(o.width).toBeLessThanOrEqual(w * o.scale + 1e-6);
        expect(o.height).toBeLessThanOrEqual(h * o.scale + 1e-6);
        expect(w * o.scale - o.width).toBeLessThan(2);
      }
  });
});

describe("choosing a resolution and frame rate", () => {
  it("offers the usual resolutions in the video's own shape, its own size first-class, and nothing too large to record", () => {
    expect(resolutionChoices(starterSpec()).map((c) => `${c.width}x${c.height}`)).toEqual(["1280x720", "1920x1080", "2560x1440", "3840x2160"]);
    expect(resolutionChoices(sized(1630, 1076)).map((c) => c.value)).toContain(1076);
    for (const c of resolutionChoices(sized(3440, 1440))) expect(Math.max(c.width, c.height)).toBeLessThanOrEqual(4096);
    // A value set some other way (by the assistant) is still listed, so the control can show it.
    expect(resolutionChoices(sized(1280, 720, 900)).map((c) => c.value)).toContain(900);
  });

  it("changes nothing but the resolution, stays valid, and going back to the layout's size leaves the spec as it was", () => {
    const before = starterSpec();
    const hd = setResolution(before, 1080);
    expect(validateSpec(hd).ok).toBe(true);
    expect({ ...hd, meta: { ...hd.meta, resolution: undefined } }).toEqual({ ...before, meta: { ...before.meta, resolution: undefined } });
    expect(setResolution(hd, 720)).toEqual(before);
  });

  it("changes the frame rate without moving a keyframe or the length, so it can be changed back", () => {
    const before = starterSpec();
    for (const fps of FRAME_RATES) {
      const next = setFps(before, fps);
      expect(validateSpec(next).ok).toBe(true);
      expect(next.tracks).toEqual(before.tracks);
      expect(next.meta.durationMs).toBe(before.meta.durationMs);
      expect(setFps(next, 30)).toEqual(before);
    }
  });

  it("refuses a resolution that cannot be recorded", () => {
    for (const bad of [1081, 0, -720, 5000, 720.5, "1080"]) expect(validateSpec({ ...sized(1280, 720), meta: { ...sized(1280, 720).meta, resolution: bad } }).ok).toBe(false);
    // 2160 is fine for 16:9, but this shape would be 5160 wide.
    const r = validateSpec(sized(1720, 720, 2160));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/resolution/);
  });

  it("shows up where a video is described, and in a version comparison", () => {
    expect(describeSpec(sized(1280, 720, 1080))).toContain("recorded at 1920x1080");
    expect(describeSpec(starterSpec())).not.toContain("recorded at");
    expect(describeChanges(starterSpec("Out"), sized(1280, 720, 1080))).toEqual(["Resolution: 1280 × 720 became 1920 × 1080."]);
  });
});

describe("the assistant and the artist's choice", () => {
  it("keeps the chosen resolution when a rewritten spec has the same layout size, and drops it when the size was changed on purpose", () => {
    const current = sized(1280, 720, 1080);
    expect((keepResolution(current, sized(1280, 720)) as MographSpec).meta.resolution).toBe(1080);
    expect((keepResolution(current, sized(720, 1280)) as MographSpec).meta.resolution).toBe(1080); // turned to portrait
    expect((keepResolution(current, sized(1920, 1080)) as MographSpec).meta.resolution).toBeUndefined();
    expect((keepResolution(current, sized(1280, 720, 2160)) as MographSpec).meta.resolution).toBe(2160); // it chose one itself
    expect((keepResolution(sized(1280, 720, 2160), sized(1720, 720)) as MographSpec).meta.resolution).toBeUndefined(); // would not fit
    for (const junk of [null, "text", [], {}, { meta: 3 }]) expect(keepResolution(current, junk)).toEqual(junk);
  });

  it("survives the assistant's full rewrite and its explainer builder, with the frame rate", async () => {
    let spec = setFps(setResolution(starterSpec("Any"), 1080), 60);
    const host: MographToolHost = { getSpec: () => spec, commitSpec: (s) => void (spec = s), listAssets: () => [], renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }), onCheck: () => {} };
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    await tools.mograph_set_spec.run({ spec: { ...starterSpec("Rewritten"), meta: { ...starterSpec("Rewritten").meta, fps: 60 } } }, "");
    expect(spec.meta).toMatchObject({ title: "Rewritten", resolution: 1080, fps: 60 });
    await tools.mograph_build_explainer.run({ title: "Built", reason: "A process in steps.", scenes: [{ template: "title", heading: "Hello" }] }, "");
    expect(spec.meta).toMatchObject({ title: "Built", resolution: 1080, fps: 60 });
    await tools.mograph_patch_spec.run({ ops: [{ op: "remove", path: "/meta/resolution" }] }, "");
    expect(spec.meta.resolution).toBeUndefined(); // a deliberate removal is not undone
  });
});

describe("recording", () => {
  const stage = () => {
    const loads: unknown[] = [];
    const s: StageDriver = { load: async (_spec, _base, output) => (loads.push(output), { ok: true, errors: [], warnings: [] }), seek: async () => {}, screenshotPng: async () => Buffer.from("png"), measure: async () => [] };
    return { s, loads };
  };

  it("records frames and stills at the chosen resolution, and reviews at the layout's own size", async () => {
    const spec = { ...sized(1280, 720, 1080), meta: { ...sized(1280, 720, 1080).meta, durationMs: 100 } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-output-"));
    try {
      const rec = stage();
      await recordFrames(rec.s, spec, "", dir);
      expect(rec.loads).toEqual([{ width: 1920, height: 1080, scale: 1.5 }]);
      const still = stage();
      await captureFrame(still.s, spec, "", 0);
      expect(still.loads).toEqual([{ width: 1920, height: 1080, scale: 1.5 }]);
      // The assistant's review pictures stay small: a 4K picture costs more and shows nothing new.
      const check = stage();
      await renderCheck(check.s, spec, "", true);
      expect(check.loads).toEqual([undefined]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
