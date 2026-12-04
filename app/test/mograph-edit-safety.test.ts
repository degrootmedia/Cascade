/**
 * Whatever the artist does in the editor, the spec stays one the store accepts.
 * A refused save resets the editor to the stored spec and drops the undo
 * history, so an edit operation that can produce an invalid spec loses work.
 */
import { describe, expect, it } from "vitest";
import { applyPatch } from "../src/shared/mograph/patch.js";
import { staysOnApprovedSite } from "../src/shared/mograph/capture-rules.js";
import { moveKeyframe, setDuration, trackEndLimit, tryEdit, upsertKeyframe, usesAsset } from "../src/shared/mograph/ops.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";

function sample(): MographSpec {
  const spec = starterSpec("Safety");
  spec.meta.durationMs = 10_000;
  spec.elements = [
    { id: "word", type: "text", text: "Hello", split: "chars", props: { x: 100, y: 100, width: 600, fontSize: 80 } },
    { id: "box", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 100, height: 100, fill: "#ffffff" } },
  ];
  spec.tracks = [
    // Five letters, 500 ms apart: the last one ends 2000 ms after the track's last keyframe.
    { target: "word", property: "opacity", stagger: 500, keyframes: [{ t: 6000, value: 0 }, { t: 7000, value: 1 }] },
    { target: "box", property: "x", keyframes: [{ t: 0, value: 0 }, { t: 4000, value: 300 }, { t: 9000, value: 600 }] },
  ];
  spec.narration = [{ t: 500, text: "First." }, { t: 8000, text: "Last." }];
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
}
const errorsOf = (spec: MographSpec): string[] => {
  const r = validateSpec(spec);
  return r.ok ? [] : r.errors;
};

describe("editor operations keep the spec valid", () => {
  it("shortening the video keeps narration and staggered text inside it", () => {
    const short = setDuration(sample(), 5000);
    expect(errorsOf(short)).toEqual([]);
    expect(short.meta.durationMs).toBe(5000);
    // The cue that was past the new end now starts at it; its words are kept.
    expect(short.narration).toEqual([{ t: 500, text: "First." }, { t: 5000, text: "Last." }]);
    // The staggered track ends early enough for its last letter to finish.
    const word = short.tracks[0];
    expect(word.keyframes[word.keyframes.length - 1].t).toBeLessThanOrEqual(3000);
    expect(trackEndLimit(short, word)).toBe(3000);
  });

  it("lengthening the video changes nothing but the length", () => {
    const before = sample();
    const long = setDuration(before, 15_000);
    expect(long.tracks).toEqual(before.tracks);
    expect(long.narration).toEqual(before.narration);
    expect(errorsOf(long)).toEqual([]);
  });

  it("a staggered track's last keyframe cannot be dragged so late that its last unit runs past the end", () => {
    const moved = moveKeyframe(sample(), 0, 1, 9900);
    expect(moved.tracks[0].keyframes[1].t).toBe(8000); // 10 s less 4 x 500 ms
    expect(errorsOf(moved)).toEqual([]);
    // A plain track may still reach the last frame.
    expect(moveKeyframe(sample(), 1, 2, 12_000).tracks[1].keyframes[2].t).toBe(10_000);
  });

  it("a keyframe added to a staggered track past its limit is refused, not saved invalid", () => {
    const before = sample();
    const r = tryEdit(before, (s) => upsertKeyframe(s, 0, 9500, 0.5));
    expect(r.spec).toBe(before);
    expect(r.error).toMatch(/past the end of the video/);
  });

  it("tryEdit applies a valid edit and reports nothing", () => {
    const before = sample();
    const r = tryEdit(before, (s) => moveKeyframe(s, 1, 1, 5000));
    expect(r.error).toBeNull();
    expect(r.spec.tracks[1].keyframes[1].t).toBe(5000);
    expect(tryEdit(before, (s) => s)).toEqual({ spec: before, error: null });
  });
});

describe("the validator is not fooled by names every object has", () => {
  it("refuses an element type, a property and a track property that only exist on Object.prototype", () => {
    const type = sample();
    (type.elements[1] as { type: string }).type = "constructor";
    expect(errorsOf(type).join("\n")).toMatch(/type "constructor" is not an element type/);

    const prop = sample();
    prop.elements[1].props = { ...prop.elements[1].props, constructor: "#ffffff" } as never;
    expect(errorsOf(prop).join("\n")).toMatch(/constructor/);

    const track = sample();
    track.tracks.push({ target: "box", property: "toString", keyframes: [{ t: 0, value: 1 }] });
    expect(errorsOf(track).join("\n")).toMatch(/property "toString" cannot be animated/);

    const misplaced = sample();
    Object.assign(misplaced.elements[1], { hasOwnProperty: 1 });
    expect(errorsOf(misplaced).join("\n")).not.toMatch(/hasOwnProperty must be inside "props"/);
  });
});

describe("an image the video shows", () => {
  it("is found as an image element and inside an html element's markup", () => {
    const spec = sample();
    spec.elements.push({ id: "shot", type: "image", src: "assets/home.png", props: { x: 0, y: 0, width: 100, height: 100 } });
    spec.elements.push({ id: "card", type: "html", html: '<div class="card"><img alt="" src="assets/logo (1).png"><p>assets/notes.png is only mentioned</p></div>', props: { x: 0, y: 0, width: 300, height: 200 } });
    expect(errorsOf(spec)).toEqual([]);
    expect(usesAsset(spec, "assets/home.png")).toBe(true);
    expect(usesAsset(spec, "assets/logo (1).png")).toBe(true);
    expect(usesAsset(spec, "assets/notes.png")).toBe(false);
    expect(usesAsset(spec, "assets/other.png")).toBe(false);
  });
});

describe("where a page capture may go", () => {
  it("stays on the approved site: another path, https, or www are the same site", () => {
    expect(staysOnApprovedSite("http://example.com/pricing", "https://example.com/pricing")).toBe(true);
    expect(staysOnApprovedSite("https://example.com/", "https://www.example.com/en/")).toBe(true);
    expect(staysOnApprovedSite("http://localhost:5173/", "http://localhost:5173/login")).toBe(true);
  });
  it("does not follow a page to another site, an internal address, a file or plain http", () => {
    expect(staysOnApprovedSite("https://example.com/", "http://192.168.1.1/admin")).toBe(false);
    expect(staysOnApprovedSite("https://example.com/", "http://localhost:8080/")).toBe(false);
    expect(staysOnApprovedSite("https://example.com/", "https://example.com.evil.test/")).toBe(false);
    expect(staysOnApprovedSite("https://example.com/", "https://sub.example.com/")).toBe(false);
    expect(staysOnApprovedSite("https://example.com/", "file:///C:/Windows/win.ini")).toBe(false);
    expect(staysOnApprovedSite("https://example.com/", "http://example.com/")).toBe(false);
    expect(staysOnApprovedSite("https://example.com/", "not a url")).toBe(false);
  });
});

describe("patch paths", () => {
  const doc = () => ({ elements: [{ id: "a" }, { id: "b" }] });
  it("refuses an array index that is not a plain number instead of treating it as 0", () => {
    for (const path of ["/elements/", "/elements/ 1", "/elements/1e0", "/elements/01", "/elements/-1", "/elements/1.0"]) {
      const r = applyPatch(doc(), [{ op: "remove", path }]);
      expect([path, r.ok]).toEqual([path, false]);
    }
    const ok = applyPatch(doc(), [{ op: "remove", path: "/elements/1" }]);
    expect(ok.ok && (ok.doc as ReturnType<typeof doc>).elements).toEqual([{ id: "a" }]);
  });
});
