/**
 * Video clips in a Mograph video: which frame of the file shows when, the edits
 * the timeline bar makes, what the spec accepts, and the ffmpeg command lines
 * that convert a clip and lay its sound under the video. The last group runs
 * the real ffmpeg on clips made here.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import ffmpegBin from "ffmpeg-static";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addClip, clipAt, clipTiming, moveClip, newClipId, removeClip, setClipSpeed, setClipVolume, trimClip } from "../src/shared/mograph/clip.js";
import { sampleTimes } from "../src/shared/mograph/check.js";
import { setDuration } from "../src/shared/mograph/ops.js";
import { starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";
import type { MographAsset } from "../src/shared/mograph/types.js";
import { buildClipArgs, convertClip, isVideoFile } from "../src/main/mograph/clip-import.js";
import { buildSoundArgs, clipSound } from "../src/main/mograph/render.js";

const asset: MographAsset = { rel: "assets/demo.mp4", name: "demo.mp4", bytes: 1, kind: "video", width: 1920, height: 1080, durationMs: 4000, hasAudio: true };

/** A 4 second, 1280 x 720, 30 fps video with a clip on screen from 1 s to 3 s, starting 500 ms into its file. */
function withClip(over: Partial<MographElement> = {}): MographSpec {
  const spec = starterSpec("Clips");
  spec.meta = { ...spec.meta, width: 1280, height: 720, fps: 30, durationMs: 4000 };
  spec.elements.push({ id: "demo", type: "video", src: "assets/demo.mp4", start: 1000, length: 2000, trim: 500, props: { width: 640, height: 360 }, ...over });
  return spec;
}
const clip = (spec: MographSpec, id = "demo"): MographElement => spec.elements.find((e) => e.id === id)!;
const errors = (spec: unknown): string[] => {
  const r = validateSpec(spec);
  return r.ok ? [] : r.errors;
};

describe("which frame of a clip shows when", () => {
  it("shows only in its own stretch of the video, starting at its trim", () => {
    const c = clip(withClip());
    expect(clipAt(c, 0, 4000)).toEqual({ shown: false, time: 500 });
    expect(clipAt(c, 1000, 4000)).toEqual({ shown: true, time: 500 });
    expect(clipAt(c, 2000, 4000)).toEqual({ shown: true, time: 1500 });
    expect(clipAt(c, 3000, 4000).shown).toBe(false);
  });

  it("runs through its file faster or slower with speed", () => {
    expect(clipAt(clip(withClip({ speed: 2 })), 1500, 4000).time).toBe(1500);
    expect(clipAt(clip(withClip({ speed: 0.5 })), 2000, 4000).time).toBe(1000);
  });

  it("still shows with the playhead parked on the end of the video, and starts on its own frame despite rounding", () => {
    expect(clipAt(clip(withClip({ length: 3000 })), 4000, 4000).shown).toBe(true);
    // Frame 31 at 30 fps is 1033.3333 ms; the bar stored 1033.333 or 1033.334.
    expect(clipAt(clip(withClip({ start: 1033.334 })), (31 * 1000) / 30, 4000).shown).toBe(true);
  });

  it("the compiled timeline carries it, the same whichever way the playhead moved", () => {
    const tl = compileTimeline(withClip({ volume: 0.5, speed: 2 }));
    tl.seek(1500);
    expect(tl.state.demo).toMatchObject({ shown: 1, time: 1500, speed: 2, volume: 0.5 });
    tl.seek(3900);
    expect(tl.state.demo.shown).toBe(0);
    tl.seek(1500);
    expect(tl.state.demo).toMatchObject({ shown: 1, time: 1500 });
  });

  it("the review check looks at the middle of every clip, however short", () => {
    const times = sampleTimes(withClip({ start: 1000, length: 200 }));
    expect(times.some((t) => t >= 1000 && t < 1200)).toBe(true);
  });
});

describe("editing a clip on the timeline", () => {
  it("moves by whole frames, and cannot leave the video", () => {
    expect(clip(moveClip(withClip(), "demo", 1510)).start).toBeCloseTo(1500, 2);
    expect(clip(moveClip(withClip(), "demo", -800)).start).toBe(0);
    expect(clip(moveClip(withClip(), "demo", 99_000)).start).toBeLessThan(4000);
    expect(errors(moveClip(withClip(), "demo", 99_000))).toEqual([]);
  });

  it("trimming the front leaves the rest of the picture where it was", () => {
    const before = withClip({ speed: 2 });
    const after = trimClip(before, "demo", "start", 1500, 10_000);
    expect(clipTiming(clip(after))).toMatchObject({ start: 1500, length: 1500, trim: 1500 });
    for (const t of [1500, 2000, 2900]) expect(clipAt(clip(after), t, 4000)).toEqual(clipAt(clip(before), t, 4000));
  });

  it("an edge stops where the file has no more picture", () => {
    // 500 ms were trimmed off the front, so the front can go back 500 ms.
    expect(clipTiming(clip(trimClip(withClip(), "demo", "start", 0, 4000)))).toMatchObject({ start: 500, trim: 0, length: 2500 });
    // 3 s of a 3 s file: 2.5 s are left after the trim.
    expect(clip(trimClip(withClip(), "demo", "end", 4000, 3000)).length).toBe(2500);
    // Never shorter than one frame.
    expect(clip(trimClip(withClip(), "demo", "end", 0, 4000)).length).toBeCloseTo(1000 / 30, 2);
    expect(errors(trimClip(withClip(), "demo", "start", 9000, 4000))).toEqual([]);
  });

  it("a faster clip is shorter: it shows the same stretch of the file", () => {
    const fast = clip(setClipSpeed(withClip(), "demo", 2));
    expect(fast).toMatchObject({ speed: 2, length: 1000 });
    expect(clip(setClipSpeed(setClipSpeed(withClip(), "demo", 2), "demo", 1)).length).toBe(2000);
  });

  it("sound stays between silent and full, and edits to something that is not a clip change nothing", () => {
    expect(clip(setClipVolume(withClip(), "demo", 1.4)).volume).toBe(1);
    expect(clip(setClipVolume(withClip(), "demo", -1)).volume).toBe(0);
    const spec = withClip();
    for (const same of [moveClip(spec, "title", 5), trimClip(spec, "title", "end", 5), setClipSpeed(spec, "nope", 2), removeClip(spec, "title")]) expect(same).toBe(spec);
  });

  it("removing a clip takes its motion with it and leaves a valid video", () => {
    const spec = withClip();
    spec.tracks.push({ target: "demo", property: "opacity", keyframes: [{ t: 1000, value: 0 }, { t: 1300, value: 1 }] });
    const gone = removeClip(spec, "demo");
    expect(gone.elements.some((e) => e.id === "demo")).toBe(false);
    expect(gone.tracks).toEqual(starterSpec("Clips").tracks);
    expect(errors(gone)).toEqual([]);
  });

  it("making the video shorter than a clip's start keeps the clip, and the video valid", () => {
    const short = setDuration(withClip(), 500);
    expect(errors(short)).toEqual([]);
    expect(clip(short).start).toBeLessThan(500);
  });
});

describe("adding a clip to the video", () => {
  it("goes in front, whole and centred, at the playhead, with its sound on", () => {
    const spec = addClip(starterSpec("A"), "demo", { ...asset, width: 1080, height: 1920 }, 0);
    const c = spec.elements[spec.elements.length - 1];
    expect(c).toMatchObject({ id: "demo", type: "video", src: "assets/demo.mp4", start: 0, length: 4000, volume: 1 });
    expect(c.props).toEqual({ x: 438, y: 0, width: 405, height: 720 });
    expect(errors(spec)).toEqual([]);
  });

  it("makes the video longer when the clip runs past its end, and never past the longest video allowed", () => {
    const base = starterSpec("A");
    const spec = addClip(base, "demo", asset, base.meta.durationMs);
    expect(spec.meta.durationMs).toBeGreaterThanOrEqual(base.meta.durationMs + 4000 - 1000 / 30);
    expect(errors(spec)).toEqual([]);
    const huge = addClip(base, "demo", { ...asset, durationMs: 1_700_000 }, 1000);
    expect(huge.meta.durationMs).toBe(600_000);
    expect(errors(huge)).toEqual([]);
    const { volume } = clip(addClip(base, "demo", { ...asset, hasAudio: false }, 0));
    expect(volume).toBeUndefined();
  });

  it("names the element after the file, with an id that is valid and free", () => {
    expect(newClipId(starterSpec("A"), "Screen Recording 2026-12-03.mp4")).toBe("screen-recording-2026-12-03");
    expect(newClipId(starterSpec("A"), "2026.mp4")).toBe("clip");
    expect(newClipId(withClip(), "demo.mp4")).toBe("demo-2");
  });
});

describe("what a spec may say about a clip", () => {
  it("accepts a clip, and names the path of what is wrong in a bad one", () => {
    expect(errors(withClip({ speed: 1.5, volume: 0.3 }))).toEqual([]);
    const bad = (over: Record<string, unknown>): string => errors(withClip(over as Partial<MographElement>)).join(" ");
    expect(bad({ src: "https://example.com/a.mp4" })).toMatch(/\.src must be a video in this project/);
    expect(bad({ src: "assets/../../secret.mp4" })).toMatch(/\.src must be/);
    expect(bad({ length: undefined })).toMatch(/\.length must be/);
    expect(bad({ start: 4000 })).toMatch(/\.start must be/);
    expect(bad({ speed: 0 })).toMatch(/\.speed must be/);
    expect(bad({ volume: 2 })).toMatch(/\.volume must be/);
    expect(bad({ trim: "1s" })).toMatch(/\.trim must be/);
  });
});

describe("a clip's sound in the export", () => {
  const abs = (rel: string): string => `/p/${rel}`;

  it("is cut and timed like its picture; silent clips and silent files add nothing", () => {
    expect(clipSound(withClip({ volume: 0.5, speed: 2, length: 9000 }), [asset], abs)).toEqual([{ abs: "/p/assets/demo.mp4", startMs: 1000, part: { trimMs: 500, playMs: 3000 }, speed: 2, volume: 0.5 }]);
    expect(clipSound(withClip(), [asset], abs)).toEqual([]);
    expect(clipSound(withClip({ volume: 1 }), [{ ...asset, hasAudio: false }], abs)).toEqual([]);
  });

  it("lies beside the voiceover at its own loudness", () => {
    const argv = buildSoundArgs({ videoAbs: "v.mp4", tracks: [{ abs: "vo.m4a" }, { abs: "c.mp4", startMs: 1000, part: { trimMs: 500, playMs: 2000 }, speed: 0.25, volume: 0.5 }], durationSec: 4, outAbs: "o.mp4" });
    const graph = argv[argv.indexOf("-filter_complex") + 1];
    expect(graph).toContain("atrim=start=0.500:duration=0.500");
    expect(graph).toContain("atempo=0.5,atempo=0.5");
    expect(graph).toContain("volume=0.5,adelay=1000:all=1");
    expect(graph).toContain("amix=inputs=2:duration=longest:normalize=0");
  });
});

describe("converting a video file (real ffmpeg)", () => {
  const bin = ffmpegBin as unknown as string;
  let dir = "";
  const run = (args: string[]): string => {
    const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 1e8 });
    if (r.status !== 0) throw new Error(r.stderr.slice(-600));
    return r.stderr;
  };
  /** Loudness of one stretch of a file, in dB. */
  const loudness = (file: string, from: number, length: number): number => Number(/mean_volume: (-?[\d.]+|-inf)/.exec(run(["-hide_banner", "-ss", String(from), "-t", String(length), "-i", file, "-vn", "-af", "volumedetect", "-f", "null", "-"]))?.[1].replace("-inf", "-999"));
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-clip-"));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("turns an odd-sized VP9 recording with sound into a clip with an even size, and knows its length", async () => {
    const src = path.join(dir, "odd.webm");
    run(["-y", "-f", "lavfi", "-i", "testsrc=s=321x181:r=25:d=1.2", "-f", "lavfi", "-i", "sine=duration=1.2", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-c:a", "libopus", src]);
    const out = path.join(dir, "odd.mp4");
    const info = await convertClip(bin, src, out);
    expect(info).toMatchObject({ width: 320, height: 180, hasAudio: true });
    expect(Math.abs(info.durationMs - 1200)).toBeLessThan(60);
    expect(run(["-hide_banner", "-i", out, "-f", "null", "-"])).toMatch(/Video: h264.*yuv420p/);
  }, 60_000);

  it("a clip is as long as its picture, whether its sound is longer or shorter", async () => {
    for (const seconds of [0.4, 2.3]) {
      const src = path.join(dir, `sound-${seconds}.mp4`);
      run(["-y", "-f", "lavfi", "-i", "testsrc=s=64x64:r=30:d=1", "-f", "lavfi", "-i", `sine=duration=${seconds}`, "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
      expect(await convertClip(bin, src, path.join(dir, "cut.mp4"))).toMatchObject({ durationMs: 1000, hasAudio: true });
      expect(run(["-hide_banner", "-i", path.join(dir, "cut.mp4"), "-map", "0:v", "-f", "null", "-"])).toMatch(/frame=\s*30 /);
    }
  }, 60_000);

  it("keeps a turned phone video upright, and says so when there is no sound", async () => {
    const flat = path.join(dir, "flat.mp4");
    const src = path.join(dir, "phone.mov");
    run(["-y", "-f", "lavfi", "-i", "testsrc=s=320x180:r=30:d=0.5", "-pix_fmt", "yuv420p", flat]);
    run(["-y", "-display_rotation", "90", "-i", flat, "-c", "copy", src]);
    expect(await convertClip(bin, src, path.join(dir, "phone.mp4"))).toMatchObject({ width: 180, height: 320, hasAudio: false });
  }, 60_000);

  it("refuses what is not a video in plain words", async () => {
    const src = path.join(dir, "notes.mp4");
    fs.writeFileSync(src, "not a video");
    await expect(convertClip(bin, src, path.join(dir, "x.mp4"))).rejects.toThrow("notes.mp4 has no video that can be read.");
    await expect(convertClip(bin, "notes.mp4", path.join(dir, "x.mp4"))).rejects.toThrow(/is not a file/);
    expect([isVideoFile("A.MOV"), isVideoFile("a.png"), isVideoFile("mp4")]).toEqual([true, false, false]);
    expect(buildClipArgs("a", "b")).toContain("-protocol_whitelist");
  }, 60_000);

  it("mixes the clip's sound in at its place, and leaves the rest of the video silent", () => {
    const video = path.join(dir, "silent.mp4");
    const tone = path.join(dir, "tone.mp4");
    const out = path.join(dir, "mixed.mp4");
    run(["-y", "-f", "lavfi", "-i", "color=black:s=64x64:r=30:d=4", "-pix_fmt", "yuv420p", video]);
    // Silent for a second, then a tone: the trim must skip to the tone.
    run(["-y", "-f", "lavfi", "-i", "color=black:s=64x64:r=30:d=4", "-f", "lavfi", "-i", "aevalsrc='if(gte(t,1),0.5*sin(2*PI*440*t),0)':d=4", "-pix_fmt", "yuv420p", "-c:a", "aac", tone]);
    run(buildSoundArgs({ videoAbs: video, tracks: [{ abs: tone, startMs: 1500, part: { trimMs: 1000, playMs: 1000 }, speed: 2, volume: 1 }], durationSec: 4, outAbs: out }));
    expect(loudness(out, 0, 1.3)).toBeLessThan(-60);
    expect(loudness(out, 1.6, 0.8)).toBeGreaterThan(-20);
    expect(loudness(out, 2.7, 1.2)).toBeLessThan(-60);
  }, 60_000);
});
