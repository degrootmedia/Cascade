/** Layer blocks: when objects and folders are on screen, and trimming them. */
import { describe, expect, it } from "vitest";
import { clipSound } from "../src/main/mograph/render.js";
import { keepFiling, renameFolder, setFolder, setFolderTag, trimBlock } from "../src/shared/mograph/elements.js";
import { setDuration } from "../src/shared/mograph/ops.js";
import { liveSpans } from "../src/shared/mograph/span.js";
import { describeSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";

const box = (id: string, more: Partial<MographElement> = {}): MographElement => ({ id, type: "shape", shape: "rect", props: { x: 10, y: 10, width: 50, height: 50 }, ...more });
const scene = (elements: MographElement[] = [box("a", { folder: "F" }), box("b", { folder: "F" }), box("c")]): MographSpec => ({
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Boxes to trim, on a timeline." },
  meta: { title: "Blocks", width: 640, height: 360, fps: 30, durationMs: 4000, background: "#000000" },
  elements,
  tracks: [{ target: elements[0].id, property: "x", keyframes: [{ t: 0, value: 0 }, { t: 1500, value: 100 }, { t: 3500, value: 300 }] }],
});
const errors = (s: unknown): string[] => {
  const v = validateSpec(s);
  return v.ok ? [] : v.errors;
};
/** Who is on screen at an instant. */
const there = (s: MographSpec, ms: number): string => {
  const tl = compileTimeline(s);
  tl.seek(ms);
  return s.elements.filter((e) => tl.state[e.id].shown !== 0).map((e) => e.id).join("");
};

describe("trimming", () => {
  it("hides an object before its start and from its end on, and leaves its keyframes alone", () => {
    const s = trimBlock(trimBlock(scene(), { id: "a" }, "in", 1000), { id: "a" }, "out", 2000);
    expect(s.elements[0]).toMatchObject({ in: 1000, out: 2000 });
    expect(errors(s)).toEqual([]);
    expect(s.tracks).toEqual(scene().tracks);
    expect([0, 966, 1000, 1966, 2000, 4000].map((t) => there(s, t))).toEqual(["bc", "bc", "abc", "abc", "bc", "bc"]);
  });

  it("is gone without a trace when both ends are back where they were", () => {
    let s = trimBlock(trimBlock(scene(), { id: "a" }, "in", 1000), { id: "a" }, "out", 2000);
    s = trimBlock(trimBlock(s, { id: "a" }, "in", -300), { id: "a" }, "out", 9000);
    expect(s).toEqual(scene());
    expect(compileTimeline(s).state.a).not.toHaveProperty("shown");
  });

  it("keeps at least a frame, and lands on frames", () => {
    const s = trimBlock(scene(), { id: "a" }, "out", 1010);
    expect(s.elements[0].out).toBe(1000);
    expect(trimBlock(s, { id: "a" }, "in", 3000).elements[0].in).toBeCloseTo(1000 - 1000 / 30, 2);
    expect(trimBlock(trimBlock(scene(), { id: "a" }, "in", 2000), { id: "a" }, "out", 0).elements[0].out).toBeCloseTo(2000 + 1000 / 30, 2);
  });

  it("trims everything in a folder: an object shows where its own time and the folder's overlap", () => {
    let s = trimBlock(scene(), { folder: "F" }, "out", 2000);
    expect(s.folders).toEqual({ F: { out: 2000 } });
    expect(errors(s)).toEqual([]);
    expect([0, 1900, 2000, 4000].map((t) => there(s, t))).toEqual(["abc", "abc", "c", "c"]);
    s = trimBlock(s, { id: "a" }, "in", 1000);
    expect([500, 1500, 2500].map((t) => there(s, t))).toEqual(["bc", "abc", "c"]);
    // No overlap: never there.
    s = trimBlock(s, { id: "a" }, "in", 3000);
    expect([0, 1500, 3500, 4000].map((t) => there(s, t))).toEqual(["bc", "bc", "c", "c"]);
    expect(trimBlock(trimBlock(scene(), { folder: "F" }, "out", 2000), { folder: "F" }, "out", 4000)).toEqual(scene());
  });

  it("goes for what is inside a group, whatever folder the inner one says", () => {
    const s = scene([{ id: "g", type: "group", folder: "F", in: 500 }, box("i", { parent: "g", out: 3000, folder: "Other" }), box("c")]);
    s.folders = { F: { out: 2000 }, Other: { out: 100 } };
    expect(liveSpans(s).get("i")).toEqual({ from: 500, to: 2000 });
  });

  it("never hides the camera", () => {
    const s: MographSpec = { ...scene([{ id: "cam", type: "camera", folder: "F" }, { id: "cube", type: "mesh", geometry: "box", folder: "F" }]), kind: "3d", folders: { F: { out: 1000 } }, tracks: [] };
    expect(errors(s)).toEqual([]);
    expect(there(s, 2000)).toBe("cam");
  });
});

describe("what else happens to a trim", () => {
  const trimmed = (): MographSpec => ({ ...scene(), folders: { F: { colorTag: "blue", in: 1000, out: 3500 } } });

  it("stays with the folder when it is colored or renamed, and goes when it is taken apart", () => {
    expect(setFolderTag(trimmed(), "F", null).folders).toEqual({ F: { in: 1000, out: 3500 } });
    expect(setFolderTag(trimmed(), "F", "red").folders).toEqual({ F: { colorTag: "red", in: 1000, out: 3500 } });
    expect(renameFolder(trimmed(), "F", "G").folders).toEqual({ G: { colorTag: "blue", in: 1000, out: 3500 } });
    expect(renameFolder(trimmed(), "F", null).folders).toBeUndefined();
  });

  it("is not forced on a folder that was already there", () => {
    const s = setFolder(trimmed(), ["c"], "Old");
    expect(renameFolder(s, "F", "Old").folders).toEqual({ Old: { colorTag: "blue" } });
  });

  it("stays inside a video that gets shorter, and is still there when it gets longer again", () => {
    const s = { ...trimmed(), elements: [box("a", { folder: "F", in: 2000, out: 3000 }), box("b", { folder: "F", out: 1000 })] };
    const short = setDuration(s, 500);
    expect(errors(short)).toEqual([]);
    expect(short.elements[1].out).toBe(1000);
    expect(there(setDuration(short, 4000), 3000)).toBe("");
  });

  it("is up to the assistant when it rewrites the video, unlike a folder's color", () => {
    expect((keepFiling(trimmed(), scene()) as MographSpec).folders).toEqual({ F: { colorTag: "blue" } });
  });

  it("is in what the assistant is told of the video", () => {
    const s = trimBlock(trimmed(), { id: "c" }, "out", 2000);
    expect(describeSpec(s)).toContain("c(shape, only shown from 0 to 2000 ms)");
    expect(describeSpec(s)).toContain('"F", only shown from 1000 to 3500 ms');
  });

  it("is refused where it means nothing", () => {
    expect(errors(scene([box("a", { in: 4000 })]))[0]).toContain("elements[0].in must be when it appears");
    expect(errors(scene([box("a", { in: 2000, out: 1000 })]))[0]).toContain("elements[0].out must be when it disappears");
    expect(errors({ ...scene(), folders: { F: { out: "x" } } })[0]).toContain('folders["F"].out');
    expect(errors(scene([{ id: "v", type: "video", src: "v.mp4", start: 0, length: 1000, out: 500 }])).join()).toContain('shown from "start" for "length"');
    expect(errors({ ...scene([{ id: "cam", type: "camera", in: 100 }, { id: "m", type: "mesh", geometry: "box" }]), kind: "3d" }).join()).toContain("a camera has no in and out");
  });

  it("cuts the sound of a clip in the folder too", () => {
    const clip: MographElement = { id: "v", type: "video", src: "v.mp4", folder: "F", start: 500, length: 3000, trim: 200, speed: 2, volume: 1 };
    const assets = [{ rel: "v.mp4", name: "v.mp4", kind: "video", hasAudio: true }] as never;
    const sound = (s: MographSpec): unknown => clipSound(s, assets, (rel) => `/${rel}`).map((t) => [t.startMs, t.part]);
    const s = { ...scene([clip]), tracks: [] };
    expect(sound(s)).toEqual([[500, { trimMs: 200, playMs: 3000 }]]);
    expect(sound({ ...s, folders: { F: { in: 1000, out: 2000 } } })).toEqual([[1000, { trimMs: 1200, playMs: 1000 }]]);
    expect(sound({ ...s, folders: { F: { out: 400 } } })).toEqual([]);
  });
});
