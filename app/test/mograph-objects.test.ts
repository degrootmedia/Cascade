/**
 * Objects of a Mograph video: putting files in, taking objects out, turning them
 * off, folders of the timeline, and editing several keyframes together. These are
 * the edits behind the timeline's buttons, so each result must be a valid video.
 */
import { describe, expect, it } from "vitest";
import { addAsset, assetPortrait, folderTag, keepFiling, moveLayers, newElementId, removeElements, renameFolder, setColorTag, setFolder, setFolderTag, setHidden } from "../src/shared/mograph/elements.js";
import { followKeyframes, moveKeyframes, removeKeyframes, tryEdit, upsertKeyframe, type KeyframeRef } from "../src/shared/mograph/ops.js";
import { applyPatch } from "../src/shared/mograph/patch.js";
import { describeChanges } from "../src/shared/mograph/diff.js";
import { foldersOf, folderKey, listedFolder, moments, objectKey, timelineRows } from "../src/shared/mograph/rows.js";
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
/** The rows as an outline: each set in as far as it is on screen. */
const outline = (spec: MographSpec, closed: string[] = []): string[] => timelineRows(spec, new Set(closed)).map((r) => "  ".repeat(r.depth) + (r.kind === "folder" ? `[${r.name}]` : r.el.id));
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
  it("takes what animates them along, and leaves what is inside them to their own parent", () => {
    const s = valid(removeElements(scene(), ["panel"]));
    expect(ids(s)).toEqual(["label", "dot"]);
    expect(s.elements[0].parent).toBeUndefined();
    expect(s.tracks.map((t) => t.target)).toEqual(["label", "dot"]);
  });

  it("removes a whole branch when the parent and what is inside it are removed together", () => {
    const s = valid(removeElements(scene(), ["panel", "label"]));
    expect(ids(s)).toEqual(["dot"]);
    expect(s.tracks.map((t) => t.target)).toEqual(["dot"]);
  });

  it("leaves a valid video when the last 3D object goes", () => {
    const with3d = valid({ ...addAsset(scene(), "robot", model, 0), kind: "3d" });
    expect(valid(removeElements(with3d, ["robot", "camera"])).kind).toBe("2d");
  });

  it("says in plain words that a video cannot be left with nothing in it", () => {
    const { spec, error } = tryEdit(scene(), (s) => removeElements(s, ["panel", "label", "dot"]));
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

  it("are listed with what is in them underneath, and close to one row", () => {
    const s = filed();
    expect(foldersOf(s)).toEqual(["Background"]);
    expect(outline(s)).toEqual(["[Background]", "  dot", "  panel", "    label"]);
    expect(outline(s, [folderKey("Background")])).toEqual(["[Background]"]);
    // Where to look for the label: in the folder of the panel it is inside.
    expect([listedFolder(s, "label"), listedFolder(scene(), "label")]).toEqual(["Background", undefined]);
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
    expect(patched.ok && timelineRows(valid(patched.doc), new Set())[0]).toMatchObject({ kind: "folder", name: "Background", layers: ["dot", "panel"] });
  });

  it("refuse a name that is empty or too long", () => {
    for (const folder of ["", " ", "x".repeat(61), 3]) expect(validateSpec({ ...scene(), elements: [{ ...scene().elements[0], folder }], tracks: [] }).ok).toBe(false);
  });
});

describe("colors of tracks and folders", () => {
  const colored = (): MographSpec => setFolderTag(setColorTag(setFolder(scene(), ["dot"], "Front"), ["panel", "label"], "blue"), "Front", "pink");

  it("are in the spec as plain names, and go back to the default without a trace", () => {
    const s = valid(JSON.parse(JSON.stringify(colored()))); // what a saved project is read back from
    expect(s.elements.map((e) => e.colorTag)).toEqual(["blue", "blue", undefined]);
    expect(s.folders).toEqual({ Front: { colorTag: "pink" } });
    expect(setFolder(setFolderTag(setColorTag(s, ["panel", "label"], null), "Front", null), ["dot"], null)).toEqual(scene());
  });

  it("never reach the picture", () => {
    const plain = setFolder(scene(), ["dot"], "Front");
    expect(JSON.stringify(compileTimeline(colored()).state)).toBe(JSON.stringify(compileTimeline(plain).state));
  });

  it("go along when a folder is renamed, and go when the folder does", () => {
    const named = renameFolder(colored(), "Front", " Top ");
    expect([folderTag(named, "Top"), folderTag(named, "Front"), named.elements[2].folder]).toEqual(["pink", undefined, "Top"]);
    // Joining a folder that has a color: that one stays.
    const two = setFolderTag(setFolder(colored(), ["panel"], "Back"), "Back", "green");
    expect(renameFolder(two, "Front", "Back").folders).toEqual({ Back: { colorTag: "green" } });
    expect(setFolder(colored(), ["dot"], null).folders).toBeUndefined();
    expect(removeElements(colored(), ["dot"]).folders).toBeUndefined();
  });

  it("survive a rewrite of the whole video by the assistant", () => {
    expect(valid(keepFiling(colored(), scene()))).toEqual(colored());
  });

  it("are refused when they are not in the palette, with the palette in the message", () => {
    for (const bad of [{ ...scene(), folders: { Front: { colorTag: "#ff0000" } } }, { ...scene(), elements: [{ ...scene().elements[0], colorTag: "constructor" }], tracks: [] }]) {
      const r = validateSpec(bad);
      expect(r.ok ? "" : r.errors.join()).toContain("red, orange, yellow, green, teal, blue, purple, pink");
    }
    // A folder may have any name, also one that every object has.
    expect(folderTag(scene(), "constructor")).toBeUndefined();
  });
});

describe("the order of the layers", () => {
  const box = (id: string, more: Partial<MographSpec["elements"][0]> = {}): MographSpec["elements"][0] => ({ id, type: "shape", shape: "rect", props: { width: 10, height: 10 }, ...more });
  const stack = (...elements: MographSpec["elements"]): MographSpec => valid({ ...scene(), elements, tracks: [] });

  it("is front to back in the list, with what is inside an object under it", () => {
    expect(outline(scene())).toEqual(["dot", "panel", "  label"]);
  });

  it("changes nothing but the order: motion, timing and parents stay, and what is inside moves along", () => {
    const s = scene();
    const up = valid(moveLayers(s, ["panel"], { frontOf: "dot" }));
    expect(outline(up)).toEqual(["panel", "  label", "dot"]);
    expect(up.tracks).toBe(s.tracks);
    expect([...up.elements].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...s.elements].sort((a, b) => a.id.localeCompare(b.id)));
    expect(moveLayers(up, ["panel"], { behind: "dot" })).toEqual(s);
    expect(describeChanges(s, up)).toEqual(["Layer order changed."]);
  });

  it("leaves everything else in its order, wherever a group's contents stand in the spec", () => {
    // "in-b" comes before the group it is inside, which is allowed.
    const s = stack(box("in-b", { parent: "b" }), box("a"), { id: "b", type: "group" }, box("in-a2"), box("c"));
    expect(outline(s)).toEqual(["c", "in-a2", "b", "  in-b", "a"]);
    expect(outline(moveLayers(s, ["c"], { behind: "b" }))).toEqual(["in-a2", "b", "  in-b", "c", "a"]);
    expect(outline(moveLayers(s, ["b"], { frontOf: "c" }))).toEqual(["b", "  in-b", "c", "in-a2", "a"]);
  });

  it("lists a folder once per run of neighbours, so the list never lies; next to each other they are one", () => {
    const s = stack(box("sky", { folder: "F" }), box("middle"), box("title", { folder: "F" }));
    expect(outline(s)).toEqual(["[F]", "  title", "middle", "[F]", "  sky"]);
    expect(outline(moveLayers(s, ["middle"], { frontOf: "title" }))).toEqual(["middle", "[F]", "  title", "  sky"]);
  });

  it("moves a folder as one, and lets only rows of one list change places", () => {
    const s = stack(box("a"), box("f1", { folder: "F" }), box("f2", { folder: "F" }), box("b"));
    const rows = timelineRows(s, new Set());
    const folder = rows.find((r) => r.kind === "folder")!;
    expect(folder.layers).toEqual(["f2", "f1"]);
    expect(outline(moveLayers(s, folder.layers, { frontOf: "b" }))).toEqual(["[F]", "  f2", "  f1", "b", "a"]);
    const list = (id: string) => rows.find((r) => r.kind === "object" && r.el.id === id)!.list;
    expect([list("a") === list("b"), folder.list === list("a"), list("f1") === list("f2"), list("f1") === list("a")]).toEqual([true, true, true, false]);
  });

  it("puts 3D objects last, where they are in the picture, and keeps them there", () => {
    const with3d = addAsset(scene(), "robot", model, 0);
    expect(outline(with3d)).toEqual(["dot", "panel", "  label", "robot", "camera"]);
    expect(timelineRows(with3d, new Set()).filter((r) => r.list === null).map((r) => r.layers[0])).toEqual(["robot", "camera"]);
  });
});

describe("a closed row", () => {
  it("keeps its object's tracks out of sight and shows one marker per moment", () => {
    const s = scene();
    const row = timelineRows(s, new Set([objectKey("panel")])).find((r) => r.kind === "object" && r.el.id === "panel");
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
