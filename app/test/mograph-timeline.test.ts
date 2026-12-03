/**
 * The shared timeline core (spec -> Anime.js timeline over plain state) and the
 * pure edits the editor makes. No DOM: this is the part every renderer shares.
 */
import { describe, it, expect } from "vitest";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline, snapshotAt, unitKey, partKey } from "../src/shared/mograph/timeline.js";
import { easeFn, EASE_PRESETS } from "../src/shared/mograph/easing.js";
import { addTrack, findTrack, moveKeyframe, removeKeyframe, sampleTrack, setDuration, setKeyframeEase, setPropAt, snapToFrame, upsertKeyframe } from "../src/shared/mograph/ops.js";

const spec = (): MographSpec => ({
  ...starterSpec("T"),
  meta: { title: "T", width: 640, height: 360, fps: 30, durationMs: 2000, background: "#000000" },
  elements: [
    { id: "box", type: "shape", shape: "rect", props: { x: 10, y: 20, width: 100, height: 50, fill: "#ff0000" } },
    { id: "words", type: "text", text: "one two three", split: "words", props: { fontSize: 30 } },
    { id: "ui", type: "html", html: '<b data-part="dot">.</b>', props: { width: 100, height: 100 } },
  ],
  tracks: [
    { target: "box", property: "x", keyframes: [{ t: 500, value: 10 }, { t: 1500, value: 110 }] },
    { target: "box", property: "fill", keyframes: [{ t: 0, value: "#ff0000" }, { t: 1000, value: "#0000ff" }] },
    { target: "words", property: "opacity", stagger: 200, keyframes: [{ t: 0, value: 0 }, { t: 400, value: 1 }] },
    { target: "ui", part: "dot", property: "scale", keyframes: [{ t: 0, value: 1 }, { t: 1000, value: 2 }] },
  ],
});

describe("compileTimeline", () => {
  it("is a valid spec to begin with", () => {
    const r = validateSpec(spec());
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("holds the first value before a track starts and the last value after it ends", () => {
    const tl = compileTimeline(spec());
    tl.seek(0);
    expect(tl.state.box.x).toBe(10);
    tl.seek(1000);
    expect(tl.state.box.x).toBeCloseTo(60, 3);
    tl.seek(2000);
    expect(tl.state.box.x).toBe(110);
  });

  it("gives the same values whichever direction the playhead came from", () => {
    const tl = compileTimeline(spec());
    const forward = snapshotAt(tl, 800);
    tl.seek(2000);
    tl.seek(100);
    expect(snapshotAt(tl, 800)).toEqual(forward);
  });

  it("carries static props for everything no track drives", () => {
    const tl = compileTimeline(spec());
    expect(tl.state.box.y).toBe(20);
    expect(tl.state.box.opacity).toBe(1);
    expect(tl.state.box.width).toBe(100);
  });

  it("interpolates colors", () => {
    const tl = compileTimeline(spec());
    tl.seek(500);
    // Anime.js blends in linear light, so halfway between red and blue is (180, 0, 180).
    expect(String(tl.state.box.fill).replace(/\s/g, "")).toBe("rgba(180,0,180,1)");
  });

  it("offsets each unit of a split text by the stagger", () => {
    const tl = compileTimeline(spec());
    expect(tl.units.words).toBe(3);
    tl.seek(400);
    expect(tl.state[unitKey("words", 0)].opacity).toBe(1);
    expect(tl.state[unitKey("words", 1)].opacity).toBeCloseTo(0.5, 3);
    expect(tl.state[unitKey("words", 2)].opacity).toBe(0);
  });

  it("drives named parts of an html element under their own key", () => {
    const tl = compileTimeline(spec());
    tl.seek(500);
    expect(tl.state[partKey("ui", "dot")].scale).toBeCloseTo(1.5, 3);
  });

  it("clamps a seek to the video", () => {
    const tl = compileTimeline(spec());
    tl.seek(99999);
    expect(tl.state.box.x).toBe(110);
    tl.seek(-5);
    expect(tl.state.box.x).toBe(10);
  });
});

describe("easeFn", () => {
  it("every preset starts at 0 and ends at 1", () => {
    for (const p of EASE_PRESETS) {
      const f = easeFn(p.ease);
      expect([p.label, Math.round(f(0) * 1000) / 1000 + 0]).toEqual([p.label, 0]);
      expect([p.label, Math.round(f(1) * 1000) / 1000 + 0]).toEqual([p.label, 1]);
    }
  });

  it("steps jumps, hold waits for the keyframe, spring overshoots", () => {
    const st = easeFn({ type: "steps", steps: 4 });
    expect([st(0.1), st(0.3), st(0.6)]).toEqual([0, 0.25, 0.5]);
    const hold = easeFn({ type: "hold" });
    expect([hold(0.99), hold(1)]).toEqual([0, 1]);
    const sp = easeFn({ type: "spring", stiffness: 200, damping: 6 });
    expect(Math.max(...Array.from({ length: 50 }, (_, i) => sp(i / 50)))).toBeGreaterThan(1.05);
  });

  it("irregular is the same curve for the same seed and a different one for another", () => {
    const a = easeFn({ type: "irregular", steps: 10, randomness: 1, seed: 7 });
    const b = easeFn({ type: "irregular", steps: 10, randomness: 1, seed: 7 });
    const c = easeFn({ type: "irregular", steps: 10, randomness: 1, seed: 8 });
    const sample = (f: (t: number) => number) => [0.13, 0.37, 0.61, 0.89].map(f);
    expect(sample(a)).toEqual(sample(b));
    expect(sample(a)).not.toEqual(sample(c));
  });

  it("the compiled timeline uses the keyframe's ease", () => {
    const s = spec();
    s.tracks[0].keyframes[1].ease = { type: "steps", steps: 2 };
    const tl = compileTimeline(s);
    tl.seek(900);
    expect(tl.state.box.x).toBe(10);
    tl.seek(1100);
    expect(tl.state.box.x).toBe(60);
  });
});

describe("editing ops", () => {
  it("moving a keyframe retimes the motion and snaps to the frame grid", () => {
    const s = moveKeyframe(spec(), 0, 1, 1010);
    expect(s.tracks[0].keyframes[1].t).toBe(snapToFrame(s, 1010));
    const tl = compileTimeline(s);
    tl.seek(1500);
    expect(tl.state.box.x).toBe(110); // arrived early and holds
    const r = validateSpec(s);
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("a keyframe cannot be dragged past its neighbour or out of the video", () => {
    const base = spec();
    const past = moveKeyframe(base, 0, 1, 100);
    expect(past.tracks[0].keyframes[1].t).toBeGreaterThan(past.tracks[0].keyframes[0].t);
    const out = moveKeyframe(base, 0, 1, 50_000);
    expect(out.tracks[0].keyframes[1].t).toBe(2000);
    expect(validateSpec(past).ok && validateSpec(out).ok).toBe(true);
  });

  it("does not modify the spec it was given", () => {
    const base = spec();
    const copy = structuredClone(base);
    moveKeyframe(base, 0, 1, 800);
    setKeyframeEase(base, 0, 1, "outBack");
    upsertKeyframe(base, 0, 1000);
    expect(base).toEqual(copy);
  });

  it("adds a keyframe with the value the track has at that instant", () => {
    const s = upsertKeyframe(spec(), 0, 1000);
    expect(s.tracks[0].keyframes.map((k) => [k.t, k.value])).toEqual([[500, 10], [1000, 60], [1500, 110]]);
    expect(sampleTrack(s.tracks[0], 1250)).toBeCloseTo(85, 3);
  });

  it("setting linear removes the ease field; removing the last keyframe removes the track", () => {
    let s = setKeyframeEase(spec(), 0, 1, "outBack");
    expect(s.tracks[0].keyframes[1].ease).toBe("outBack");
    s = setKeyframeEase(s, 0, 1, "linear");
    expect("ease" in s.tracks[0].keyframes[1]).toBe(false);
    s = removeKeyframe(removeKeyframe(s, 0, 1), 0, 0);
    expect(findTrack(s, "box", "x")).toBe(-1);
  });

  it("moving an element 'now' keyframes an animated property and sets a static one", () => {
    let s = setPropAt(spec(), "box", "x", 300, 1000);
    expect(s.tracks[0].keyframes.find((k) => k.t === 1000)?.value).toBe(300);
    s = setPropAt(s, "box", "y", 77, 1000);
    expect(s.elements[0].props?.y).toBe(77);
    expect(findTrack(s, "box", "y")).toBe(-1);
  });

  it("starts a track from the static value, and shortening the video keeps keyframes inside it", () => {
    let s = addTrack(spec(), "box", "y", 0);
    expect(s.tracks[s.tracks.length - 1]).toEqual({ target: "box", property: "y", keyframes: [{ t: 0, value: 20 }] });
    s = { ...s, tracks: s.tracks.filter((t) => t.stagger === undefined) };
    s = setDuration(s, 1000);
    expect(s.meta.durationMs).toBe(1000);
    expect(Math.max(...s.tracks.flatMap((t) => t.keyframes.map((k) => k.t)))).toBeLessThanOrEqual(1000);
    const r = validateSpec(s);
    expect(r.ok ? [] : r.errors).toEqual([]);
  });
});
