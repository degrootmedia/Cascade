/**
 * Objects of a Mograph video: putting files in, taking objects out, turning them
 * off, folders of the timeline, and editing several keyframes together. These are
 * the edits behind the timeline's buttons, so each result must be a valid video.
 */
import { describe, expect, it } from "vitest";
import { addAsset, assetPortrait, keepFiling, newElementId, removeElements, setFolder, setHidden } from "../src/shared/mograph/elements.js";
import { followKeyframes, moveKeyframes, removeKeyframes, tryEdit, upsertKeyframe, type KeyframeRef } from "../src/shared/mograph/ops.js";
import { applyPatch } from "../src/shared/mograph/patch.js";
import { foldersOf, folderKey, moments, objectKey, timelineRows } from "../src/shared/mograph/rows.js";
import { describeSpec, offElements, starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";
import type { MographAsset } from "../src/shared/mograph/types.js";

const file = (over: Partial<MographAsset> & Pick<MographAsset, "rel" | "kind">): MographAsset => ({ name: over.rel.slice("assets/".length), bytes: 1, ...over });
const svg = file({ rel: "assets/logo.svg", kind: "image", width: 100, height: 50 });
const photo = file({ rel: "assets/photo.png", kind: "image", width: 100, height: 50 });
const clip = file({ rel: "assets/demo.mp4", kind: "video", width: 1920, height: 1080, durationMs: 2000 });
const model = file({ rel: "assets/robot.glb", kind: "model", animations: ["Walk"] });

const valid = (spec: unknown): MographSpec => {
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const ids = (spec: MographSpec): string[] => spec.elements.map((e) => e.id);

/** A 2 second video at 10 fps (a frame is 100 ms): a panel with a label in it, and a dot. */
function scene(): MographSpec {
  const spec = starterSpec("Objects");
  spec.meta = { ...spec.meta, width: 1280, height: 720, fps: 10, durationMs: 2000 };
  spec.elements = [
    { id: "panel", type: "group", props: { x: 0, y: 0, width: 640, height: 360 } },
    { id: "label", type: "text", parent: "panel", text: "Hello", props: { x: 10, y: 10, width: 300 } },
    { id: "dot", type: "shape", shape: "ellipse", props: { x: 700, y: 10, width: 40, height: 40, fill: "#ffffff" } },
  ];
  spec.tracks = [
    { target: "panel", property: "x", keyframes: [{ t: 0, value: 0 }, { t: 500, value: 50 }, { t: 1000, value: 100 }] },
    { target: "label", property: "opacity", keyframes: [{ t: 500, value: 0 }, { t: 800, value: 1 }] },
    { target: "dot", property: "y", keyframes: [{ t: 300, value: 0 }, { t: 900, value: 100 }] },
  ];
  return valid(spec);
}
const ref = (track: number, index: number): KeyframeRef => ({ track, index });
const times = (spec: MographSpec): number[][] => spec.tracks.map((t) => t.keyframes.map((k) => k.t));

describe("putting a project file in the video", () => {
  it("centres a drawing as large as the frame allows, and never enlarges a photo", () => {
    const s = scene();
    expect(valid(addAsset(s, "logo", svg, 0)).elements.at(-1)).toMatchObject({ id: "logo", type: "image", src: "assets/logo.svg", props: { x: 0, y: 40, width: 1280, height: 640 } });
    expect(valid(addAsset(s, "photo", photo, 0)).elements.at(-1)!.props).toEqual({ x: 590, y: 335, width: 100, height: 50 });
  });

  it("brings a camera with the first 3D model only", () => {
    const one = valid(addAsset(scene(), "robot", model, 0));
    expect(ids(one)).toEqual(["panel", "label", "dot", "camera", "robot"]);
    expect(ids(valid(addAsset(one, "robot-2", model, 0)))).toEqual(["panel", "label", "dot", "camera", "robot", "robot-2"]);
  });

  it("starts a video clip at the playhead", () => {
    expect(valid(addAsset(scene(), "demo", clip, 500)).elements.at(-1)).toMatchObject({ type: "video", start: 500, length: 2000 });
  });

  it("makes a free, valid id out of any file name", () => {
    const s = scene();
    expect(newElementId(s, "Dot.png")).toBe("dot-2");
    expect(newElementId(s, "01 - Final Cut (v2).mov")).toBe("final-cut-v2");
    expect(newElementId(s, "日本.png")).toBe("item");
  });

  it("makes a still of one asset that the renderer accepts, for every kind that is drawn", () => {
    for (const a of [svg, model, { ...svg, width: 4000, height: 20 }, { ...svg, width: undefined, height: undefined }]) {
      const { meta } = valid(assetPortrait(a));
      expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(1568);
    }
  });
});

describe("taking objects out", () => {
  it("takes what is inside them, and what animates them, along", () => {
    const s = valid(removeElements(scene(), ["panel"]));
    expect(ids(s)).toEqual(["dot"]);
    expect(s.tracks.map((t) => t.target)).toEqual(["dot"]);
  });

  it("leaves a valid video when the last 3D object goes", () => {
    const with3d = valid({ ...addAsset(scene(), "robot", model, 0), kind: "3d" });
    expect(valid(removeElements(with3d, ["robot", "camera"])).kind).toBe("2d");
  });

  it("says in plain words that a video cannot be left with nothing in it", () => {
    const { spec, error } = tryEdit(scene(), (s) => removeElements(s, ["panel", "dot"]));
    expect(error).toContain("A video needs at least one object");
    expect(spec).toEqual(scene());
  });
});

describe("turning objects off", () => {
  it("turns off everything inside them too, and comes back exactly as it was", () => {
    const s = scene();
    const off = valid(setHidden(s, ["panel"], true));
    expect([...offElements(off)]).toEqual(["panel", "label"]);
    const { state } = compileTimeline(off);
    expect([state.panel.off, state.label.off, state.dot.off]).toEqual([1, 1, undefined]);
    expect(setHidden(off, ["panel"], false)).toEqual(s);
  });
});

describe("folders of the timeline", () => {
  const filed = (): MographSpec => valid(setFolder(scene(), ["panel", "dot"], "  Background "));

  it("list a folder where its first object is, with all its objects under it", () => {
    const s = filed();
    expect(foldersOf(s)).toEqual(["Background"]);
    const names = (closed: string[]) => timelineRows(s, new Set(closed)).map((r) => (r.kind === "folder" ? `[${r.name}]` : r.el.id));
    expect(names([])).toEqual(["[Background]", "panel", "dot", "label"]);
    expect(names([folderKey("Background")])).toEqual(["[Background]", "label"]);
  });

  it("change nothing in the picture, and can be taken apart again", () => {
    const s = filed();
    expect(ids(s)).toEqual(ids(scene())); // the drawing order is the same
    expect(setFolder(s, ["panel", "dot"], null)).toEqual(scene());
  });

  it("are told to the assistant, and survive a rewrite of the whole video", () => {
    const s = setHidden(filed(), ["dot"], true);
    expect(describeSpec(s)).toContain('dot(shape, in "Background", turned off)');
    const rewritten = keepFiling(s, scene()) as MographSpec;
    expect(valid(rewritten)).toEqual(s);
    // What the rewrite does say wins.
    const moved = keepFiling(s, { ...scene(), elements: scene().elements.map((e) => ({ ...e, folder: "Other", hidden: false })) }) as MographSpec;
    expect(moved.elements.map((e) => [e.folder, e.hidden])).toEqual([["Other", false], ["Other", false], ["Other", false]]);
    // Something that is not a spec goes on to the validator untouched.
    for (const junk of [null, "x", { elements: "x" }, { elements: [null, 3] }]) expect(keepFiling(s, junk)).toEqual(junk);
  });

  it("can be filled by the assistant the way its instructions say", () => {
    const patched = applyPatch(scene(), [
      { op: "add", path: "/elements/0/folder", value: "Background" },
      { op: "add", path: "/elements/2/folder", value: "Background" },
    ]);
    expect(patched.ok && timelineRows(valid(patched.doc), new Set())[0]).toMatchObject({ kind: "folder", name: "Background", members: [{ id: "panel" }, { id: "dot" }] });
  });

  it("refuse a name that is empty or too long", () => {
    for (const folder of ["", " ", "x".repeat(61), 3]) expect(validateSpec({ ...scene(), elements: [{ ...scene().elements[0], folder }], tracks: [] }).ok).toBe(false);
  });
});

describe("a closed row", () => {
  it("keeps its object's tracks out of sight and shows one marker per moment", () => {
    const s = scene();
    const row = timelineRows(s, new Set([objectKey("panel")]))[0];
    expect(row).toMatchObject({ kind: "object", open: false });
    expect(moments(s, ["panel", "label"])).toEqual([
      { t: 0, refs: [ref(0, 0)] },
      { t: 500, refs: [ref(0, 1), ref(1, 0)] },
      { t: 800, refs: [ref(1, 1)] },
      { t: 1000, refs: [ref(0, 2)] },
    ]);
  });
});

describe("editing several keyframes together", () => {
  it("moves them by the same distance, in one or several tracks", () => {
    const s = moveKeyframes(scene(), [ref(0, 1), ref(0, 2), ref(1, 0), ref(1, 1)], ref(0, 1), 700);
    expect(times(valid(s))).toEqual([[0, 700, 1200], [700, 1000], [300, 900]]);
  });

  it("stops all of them where the first one runs into a keyframe that stays, or the end of the video", () => {
    const s = scene();
    expect(times(valid(moveKeyframes(s, [ref(0, 1), ref(2, 1)], ref(2, 1), 2000)))).toEqual([[0, 900, 1000], [500, 800], [300, 1300]]);
    expect(times(valid(moveKeyframes(s, [ref(0, 2), ref(1, 1)], ref(1, 1), 5000)))).toEqual([[0, 500, 2000], [500, 1800], [300, 900]]);
    expect(times(valid(moveKeyframes(s, [ref(1, 0), ref(2, 0)], ref(1, 0), -900)))).toEqual([[0, 500, 1000], [200, 800], [0, 900]]);
  });

  it("deletes them in one go, whatever order they were selected in", () => {
    const s = valid(removeKeyframes(scene(), [ref(1, 1), ref(0, 2), ref(1, 0), ref(0, 0)]));
    expect(s.tracks.map((t) => [t.target, t.keyframes.map((k) => k.t)])).toEqual([["panel", [500]], ["dot", [300, 900]]]);
  });

  it("keeps the same keyframes selected when others come and go", () => {
    const s = scene();
    const picked = [ref(0, 2), ref(2, 1)];
    const added = upsertKeyframe(s, 0, 700);
    expect(followKeyframes(s, added, picked)).toEqual([ref(0, 3), ref(2, 1)]);
    // The label's track disappears, so the dot's moves up; a deleted keyframe leaves the selection.
    const fewer = removeKeyframes(s, [ref(1, 0), ref(1, 1), ref(0, 2)]);
    expect(followKeyframes(s, fewer, picked)).toEqual([ref(1, 1)]);
  });
});
