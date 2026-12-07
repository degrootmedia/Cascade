/**
 * The Mograph timeline spec: what validates, what is refused and why, and how
 * an older document is brought forward.
 */
import { describe, it, expect } from "vitest";
import { MOGRAPH_SPEC_VERSION, loadSpec, starterSpec, validateSpec, splitUnits, unsafeMarkupReason, type MographSpec } from "../src/shared/mograph/spec.js";

const base = (): MographSpec => starterSpec("Demo");
const errorsOf = (raw: unknown): string[] => {
  const r = validateSpec(raw);
  return r.ok ? [] : r.errors;
};

describe("validateSpec", () => {
  it("accepts the starter spec", () => {
    expect(errorsOf(base())).toEqual([]);
  });

  it("names the path and the accepted values in each error", () => {
    const s = base();
    s.tracks[0].keyframes[1].t = 9000;
    s.tracks[1].property = "wobble";
    s.elements[0].props!.color = "red-ish";
    const errs = errorsOf(s);
    expect(errs.join("\n")).toMatch(/tracks\[0\]\.keyframes\[1\]\.t \(9000\) is past the end of the video \(meta\.durationMs 3000\)/);
    expect(errs.join("\n")).toMatch(/tracks\[1\]\.property "wobble" cannot be animated on a text element \(x, y, /);
    expect(errs.join("\n")).toMatch(/elements\[0\]\.props\.color must be a color like/);
  });

  it("refuses a property written beside props instead of inside it (it would be ignored silently)", () => {
    const s = base() as unknown as { elements: Array<Record<string, unknown>> };
    s.elements[0].x = 140;
    s.elements[0].fontSize = 80;
    expect(errorsOf(s)).toEqual(['elements[0]: x, fontSize must be inside "props", for example "props": { "x": 140 }.']);
  });

  it("refuses keyframes that are out of order", () => {
    const s = base();
    s.tracks[0].keyframes = [{ t: 500, value: 0 }, { t: 500, value: 1 }];
    expect(errorsOf(s)[0]).toMatch(/must be later than the keyframe before it/);
  });

  it("refuses two tracks for the same property of one element", () => {
    const s = base();
    s.tracks.push({ target: "title", property: "opacity", keyframes: [{ t: 0, value: 1 }] });
    expect(errorsOf(s)[0]).toMatch(/second track for title\.opacity/);
  });

  it("refuses unknown targets, unknown eases and odd frame sizes", () => {
    const s = base();
    s.tracks[0].target = "ghost";
    s.tracks[1].keyframes[1].ease = "wobbly" as never;
    s.meta.width = 1281;
    const errs = errorsOf(s).join("\n");
    expect(errs).toMatch(/tracks\[0\]\.target "ghost" is not an element id/);
    expect(errs).toMatch(/unknown ease "wobbly"/);
    expect(errs).toMatch(/meta\.width must be an even whole number/);
  });

  it("accepts spring, steps, irregular, bezier and hold eases, and rejects bad parameters", () => {
    const s = base();
    s.tracks[0].keyframes = [
      { t: 0, value: 0 },
      { t: 300, value: 1, ease: { type: "spring", stiffness: 200, damping: 12 } },
      { t: 600, value: 0, ease: { type: "steps", steps: 4 } },
      { t: 900, value: 1, ease: { type: "irregular", steps: 8, randomness: 1, seed: 3 } },
      { t: 1200, value: 0, ease: { type: "bezier", x1: 0.2, y1: 0, x2: 0.2, y2: 1 } },
      { t: 1500, value: 1, ease: { type: "hold" } },
    ];
    expect(errorsOf(s)).toEqual([]);
    s.tracks[0].keyframes[2].ease = { type: "steps", steps: 0 };
    expect(errorsOf(s)[0]).toMatch(/steps ease steps must be a number from 1 to 120/);
  });

  it("an agent can never get script, handlers, network loads or CSS motion into an html element", () => {
    const html = (markup: string, css?: string): string[] => {
      const s = base();
      s.elements.push({ id: "ui", type: "html", html: markup, css, props: { width: 400, height: 300 } });
      return errorsOf(s);
    };
    expect(html('<div data-part="a">ok</div>', ".a{color:#fff}")).toEqual([]);
    expect(html("<script>alert(1)</script>")[0]).toMatch(/tag that is not allowed/);
    expect(html('<img src="x" onerror="alert(1)">')[0]).toMatch(/event handler/);
    expect(html('<a href="javascript:alert(1)">x</a>')[0]).toMatch(/javascript: URL/);
    expect(html('<img src="https://example.com/a.png">')[0]).toMatch(/from the network/);
    expect(html("<div>x</div>", ".a{animation: spin 1s infinite}")[0]).toMatch(/CSS animation or transition/);
    expect(html("<div>x</div>", "@import url(x.css);")[0]).toMatch(/@import/);
    expect(html("<div>x</div>", ".a{background:url(https://example.com/a.png)}")[0]).toMatch(/url\(\)/);
    expect(html('<div style="transition: all 1s">x</div>')[0]).toMatch(/CSS animation or transition/);
    expect(unsafeMarkupReason("<p>plain</p>")).toBeNull();
  });

  it("images come from project assets, never from the web", () => {
    const s = base();
    s.elements.push({ id: "shot", type: "image", src: "https://example.com/shot.png" });
    expect(errorsOf(s)[0]).toMatch(/elements\[2\]\.src must be an asset path of this video/);
    s.elements[2].src = "assets/shot.png";
    expect(errorsOf(s)).toEqual([]);
    s.elements[2].src = "assets/../../secret.png";
    expect(errorsOf(s)[0]).toMatch(/an asset path of this video/);
  });

  it("an html part track must name a data-part that exists", () => {
    const s = base();
    s.elements.push({ id: "ui", type: "html", html: '<button data-part="save">Save</button>', props: { width: 200, height: 60 } });
    s.tracks.push({ target: "ui", part: "save", property: "scale", keyframes: [{ t: 0, value: 1 }, { t: 200, value: 0.95 }] });
    expect(errorsOf(s)).toEqual([]);
    s.tracks[s.tracks.length - 1].part = "missing";
    expect(errorsOf(s)[0]).toMatch(/part "missing" is not in element "ui"/);
  });

  it("checks that a staggered track still ends inside the video", () => {
    const s = base();
    s.elements[0] = { ...s.elements[0], text: "one two three four", split: "words" };
    s.tracks.push({ target: "title", property: "scale", stagger: 1000, keyframes: [{ t: 0, value: 0 }, { t: 400, value: 1 }] });
    expect(errorsOf(s)[0]).toMatch(/last unit ends at 3400 ms, past the end of the video \(3000\)/);
  });

  it("any 2D element but a particle layer can be a parent", () => {
    const s = base();
    s.elements[1].parent = "title";
    expect(errorsOf(s)).toEqual([]);
    s.elements.push({ id: "dust", type: "particles", preset: "dust" });
    s.elements[1].parent = "dust";
    expect(errorsOf(s)).toEqual(['Element "rule" has parent "dust", a particle layer, which cannot be a parent.']);
    s.elements[1].parent = "rule";
    expect(errorsOf(s)).toEqual(['Element "rule" has itself as parent.']);
  });

  it("names a loop of parents once, and not what only sits below it", () => {
    const s = base();
    s.elements.push({ id: "car", type: "group", parent: "wheel" }, { id: "wheel", type: "shape", shape: "ellipse", parent: "car" });
    s.elements[1].parent = "car"; // below the loop: not a loop of its own
    expect(errorsOf(s)).toEqual(['Parents loop: "car" is inside "wheel", which is inside "car". Change the "parent" of one of them.']);
    s.elements.push({ id: "c", type: "group", parent: "car" });
    s.elements.find((e) => e.id === "wheel")!.parent = "c";
    expect(errorsOf(s)).toEqual(['Parents loop: "car" is inside "wheel", which is inside "c", which is inside "car". Change the "parent" of one of them.']);
  });

  it("says once what a removed parent leaves behind, and how to remove one", () => {
    const s = base();
    s.elements[0].parent = "car";
    s.elements[1].parent = "car";
    expect(errorsOf(s)).toEqual(['"car" is not an element id, but "title", "rule" have it as parent. To remove a parent, first move its children to its own parent (or remove their "parent" for the top level), with x, y in that frame; or remove them too.']);
  });

  it("keeps 2D and 3D apart, and a particle layer without a parent", () => {
    const s = base();
    s.kind = "3d";
    s.elements.push({ id: "cam", type: "camera", props: { z: 5 } }, { id: "cube", type: "mesh", geometry: "box" }, { id: "sun", type: "light", light: "directional", parent: "cube" });
    expect(errorsOf(s)).toEqual([]);
    s.elements[0].parent = "cube";
    expect(errorsOf(s)).toEqual(['Element "title" has parent "cube", a 3D element; a 2D element\'s parent must be another 2D element (not a particle layer).']);
    s.elements[0].parent = undefined;
    s.elements.find((e) => e.id === "sun")!.parent = "rule";
    expect(errorsOf(s)).toEqual(['Element "sun" has parent "rule", which must be a mesh or model.']);
    s.elements.find((e) => e.id === "sun")!.parent = "cube";
    s.elements.push({ id: "dust", type: "particles", parent: "title" });
    expect(errorsOf(s).join("\n")).toMatch(/a particle layer has no parent; give it x, y, width and height for a region/);
  });

  it("a 3D spec needs exactly one camera", () => {
    const s = base();
    s.kind = "3d";
    s.elements = [{ id: "cube", type: "mesh", geometry: "box" }];
    s.tracks = [];
    expect(errorsOf(s).join("\n")).toMatch(/needs one camera element/);
    s.elements.push({ id: "cam", type: "camera", props: { z: 5 } }, { id: "sun", type: "light", light: "directional" });
    expect(errorsOf(s)).toEqual([]);
  });

  it("stops listing errors at a cap so a broken spec cannot flood the model", () => {
    const s = base();
    s.tracks = Array.from({ length: 80 }, () => ({ target: "nope", property: "x", keyframes: [{ t: 0, value: 0 }] }));
    expect(errorsOf(s).length).toBe(25);
  });

  it("the app owns voiceover: a made-up file path is refused", () => {
    const s = base() as MographSpec & { voiceover?: unknown };
    s.voiceover = { file: "C:/Windows/system.ini", text: "hi", voiceId: "v", durationMs: 1 };
    expect(errorsOf(s)[0]).toMatch(/voiceover is written by the app/);
  });
});

describe("loadSpec (older documents keep loading)", () => {
  it("loads a current document unchanged", () => {
    const r = loadSpec(base());
    expect(r.ok && r.spec.version).toBe(MOGRAPH_SPEC_VERSION);
    expect(r.ok && r.migratedFrom).toBeUndefined();
  });

  it("walks every migration step from the stored version to the current one", () => {
    // A stand-in history: v1 called the length `meta.duration` in seconds, v2 renamed
    // `elements[].kind` to `type`. Current is 3.
    const v1 = { version: 1, meta: { duration: 2 }, elements: [{ id: "a", kind: "text" }] };
    const migrations = {
      1: (d: Record<string, unknown>) => {
        const meta = d.meta as { duration: number };
        return { ...d, meta: { durationMs: meta.duration * 1000 } };
      },
      2: (d: Record<string, unknown>) => ({ ...d, elements: (d.elements as Array<{ id: string; kind: string }>).map((e) => ({ id: e.id, type: e.kind })) }),
    };
    const r = loadSpec(v1, migrations, 3);
    expect(r).toEqual({ ok: true, migratedFrom: 1, spec: { version: 3, meta: { durationMs: 2000 }, elements: [{ id: "a", type: "text" }] } });
    expect(v1.meta).toEqual({ duration: 2 }); // the stored document is not modified
  });

  it("refuses a document from a newer app, and one with no upgrade path, in plain words", () => {
    expect(loadSpec({ ...base(), version: 99 })).toEqual({ ok: false, errors: [expect.stringMatching(/newer Cascade/)] });
    expect(loadSpec({ version: 0 })).toEqual({ ok: false, errors: ["No upgrade path from spec version 0."] });
    expect(loadSpec("nope")).toEqual({ ok: false, errors: ["The spec must be a JSON object."] });
  });

  it("keeps fields it does not know, so a later minor addition survives a round trip", () => {
    const s = { ...base(), futureField: { a: 1 } };
    const r = loadSpec(s);
    expect(r.ok && (r.spec as unknown as { futureField: unknown }).futureField).toEqual({ a: 1 });
  });
});

describe("splitUnits", () => {
  it("splits by words, chars and lines", () => {
    expect(splitUnits("Ship it  now", "words")).toEqual(["Ship", "it", "now"]);
    expect(splitUnits("abc", "chars")).toEqual(["a", "b", "c"]);
    expect(splitUnits("a\nb", "lines")).toEqual(["a", "b"]);
    expect(splitUnits("a b", "none")).toEqual(["a b"]);
  });
});
