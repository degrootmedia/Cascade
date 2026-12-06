/**
 * The graph editor's arithmetic: the curve it draws is the motion the video
 * has, and dragging a handle or a keyframe writes the spec and nothing else.
 */
import { describe, expect, it } from "vitest";
import { EASE_PRESETS, bezierOf, easeFn } from "../src/shared/mograph/easing.js";
import { dragHandle, graphCurve, graphHandle, hasCurve, niceStep, speedAt } from "../src/shared/mograph/graph.js";
import { changeSelected, changeValues, setPropAt } from "../src/shared/mograph/ops.js";
import { NAMED_EASES, starterSpec, validateSpec, type EaseSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline, snapshotAt } from "../src/shared/mograph/timeline.js";

/** One property: 100 to 300 in the first second, then back to 200 in two. */
const scene = (ease?: EaseSpec): MographSpec => ({
  ...starterSpec(),
  meta: { ...starterSpec().meta, durationMs: 4000 },
  tracks: [{ target: "title", property: "y", keyframes: [{ t: 0, value: 100 }, { t: 1000, value: 300, ...(ease ? { ease } : {}) }, { t: 3000, value: 200, ease: "inOutCubic" }] }],
});
const track = (s: MographSpec) => s.tracks[0];

describe("an ease as a Bezier", () => {
  it("is the same curve within 4%, for every named ease one Bezier can draw", () => {
    const without: string[] = [];
    for (const name of NAMED_EASES) {
      const b = bezierOf(name);
      if (!b) {
        without.push(name);
        continue;
      }
      const [was, now] = [easeFn(name), easeFn({ type: "bezier", ...b })];
      for (let i = 0; i <= 50; i++) expect(Math.abs(was(i / 50) - now(i / 50)), `${name} at ${i / 50}`).toBeLessThan(0.04);
    }
    expect(without).toEqual(["inElastic", "outElastic", "inOutElastic", "inBounce", "outBounce", "inOutBounce"]);
  });

  it("does not exist for spring, steps, irregular and hold", () => {
    const none = EASE_PRESETS.filter((p) => !bezierOf(p.ease)).map((p) => p.label);
    expect(none).toEqual(["Bounce", "Elastic", "Spring", "Steps", "Irregular", "Hold"]);
  });
});

describe("the curve in the graph", () => {
  it("shows the values the video has, whatever the ease", () => {
    for (const { ease } of EASE_PRESETS.filter((p) => p.label !== "Hold" && p.label !== "Steps")) {
      const s = scene(ease);
      const compiled = compileTimeline(s);
      for (const p of graphCurve(track(s), "value", 4000, 100)) expect(p.y, `${JSON.stringify(ease)} at ${p.t}`).toBeCloseTo(snapshotAt(compiled, p.t).title.y as number, 1);
    }
  });

  it("shows speed in units per second, which adds up to the distance moved", () => {
    const s = scene("outCubic");
    const points = graphCurve(track(s), "speed", 4000, 10);
    const moved = (from: number, to: number): number =>
      points.slice(1).reduce((sum, p, i) => (p.t > from && p.t <= to ? sum + (((p.y + points[i].y) / 2) * (p.t - points[i].t)) / 1000 : sum), 0);
    expect(moved(0, 1000)).toBeCloseTo(200, 0);
    expect(moved(1000, 3000)).toBeCloseTo(-100, 0);
    expect(points.filter((p) => p.t > 3000).every((p) => p.y === 0)).toBe(true);
    expect(speedAt(track(scene()), 0)).toBeCloseTo(200, 3);
    expect(graphCurve(track(scene({ type: "hold" })), "speed", 4000, 10).filter((p) => p.t < 1000).every((p) => p.y === 0)).toBe(true);
  });

  it("is there for numbers, not for colors", () => {
    expect(hasCurve(track(scene()))).toBe(true);
    expect(hasCurve({ target: "title", property: "color", keyframes: [{ t: 0, value: "#fff" }] })).toBe(false);
  });
});

describe("handles", () => {
  it("are there on each side a keyframe has a move on, and not where nothing changes or no Bezier fits", () => {
    const s = scene("outCubic");
    expect([0, 1, 2].map((i) => [graphHandle(track(s), i, "in", "value") !== null, graphHandle(track(s), i, "out", "value") !== null])).toEqual([[false, true], [true, true], [true, false]]);
    expect(graphHandle(track(scene("outBounce")), 1, "in", "value")).toBeNull();
    const flat = { ...track(s), keyframes: [{ t: 0, value: 5 }, { t: 500, value: 5 }] };
    expect(graphHandle(flat, 0, "out", "value")).toBeNull();
  });

  it("go where they are dragged, in both graphs, and write one valid Bezier ease", () => {
    for (const kind of ["value", "speed"] as const) {
      for (const [index, side, to] of [[0, "out", { t: 400, y: 150 }], [1, "in", { t: 700, y: 240 }], [1, "out", { t: 1500, y: -30 }], [2, "in", { t: 2400, y: -20 }]] as const) {
        const s = scene("outCubic");
        const next = dragHandle(s, 0, index, side, kind, to);
        const at = graphHandle(track(next), index, side, kind)!;
        expect(at.t).toBeCloseTo(to.t, 0);
        expect(Math.abs(at.y - to.y), `${kind} ${index} ${side}`).toBeLessThan(1.5);
        expect(validateSpec(next).ok).toBe(true);
        const end = side === "in" ? index : index + 1;
        const without = (x: MographSpec): unknown => x.tracks[0].keyframes.map((k, i) => (i === end ? { t: k.t, value: k.value } : k));
        expect(without(next)).toEqual(without(s));
      }
    }
  });

  it("dragged past what the spec allows stop there", () => {
    const next = dragHandle(scene(), 0, 1, "in", "value", { t: 99_999, y: 99_999 });
    expect(track(next).keyframes[1].ease).toMatchObject({ type: "bezier", x2: 1, y2: 4 });
    expect(validateSpec(next).ok).toBe(true);
    const fast = dragHandle(scene(), 0, 0, "out", "speed", { t: -50, y: 1e9 });
    expect(validateSpec(fast).ok).toBe(true);
  });

  it("change the motion: an ease-in handle pulled down makes the start slower", () => {
    const before = snapshotAt(compileTimeline(scene()), 300).title.y as number;
    const after = snapshotAt(compileTimeline(dragHandle(scene(), 0, 0, "out", "value", { t: 600, y: 100 })), 300).title.y as number;
    expect(before).toBeCloseTo(160, 0);
    expect(after).toBeLessThan(before - 20);
  });
});

it("steps are round numbers", () => {
  expect([0.0031, 0.01, 0.67, 1, 1.2, 4, 7, 1200].map(niceStep)).toEqual([0.005, 0.01, 1, 1, 2, 5, 10, 2000]);
});

describe("changing several keyframes' values together", () => {
  /** Keyframes of two properties of one object, and of another object. */
  const several = (...values: number[]): MographSpec => ({
    ...scene(),
    tracks: [
      { target: "title", property: "scale", keyframes: values.map((value, i) => ({ t: i * 500, value })) },
      { target: "title", property: "opacity", keyframes: values.map((_, i) => ({ t: i * 500, value: 0.5 })) },
      { target: "rule", property: "scaleX", keyframes: values.map((value, i) => ({ t: i * 500, value })) },
    ],
  });
  const of = (s: MographSpec, t = 0) => s.tracks[t].keyframes.map((k) => k.value);
  const all = (track: number) => [0, 1, 2].map((index) => ({ track, index }));
  const lead = { track: 0, index: 1 };

  it("changes them by the percentage the dragged one changed by: 100, 150, 200 with 150 dragged to 165", () => {
    const s = several(100, 150, 200);
    const next = changeValues(s, all(0), lead, 165);
    expect(of(next)).toEqual([110, 165, 220]);
    expect(validateSpec(next).ok).toBe(true);
  });

  it("leaves out what is not selected, other properties and other objects", () => {
    const s = several(100, 150, 200);
    const next = changeValues(s, [{ track: 0, index: 0 }, lead, ...all(1), ...all(2)], lead, 165);
    expect(of(next)).toEqual([110, 165, 200]);
    expect(next.tracks.slice(1)).toEqual(s.tracks.slice(1));
    expect(of(changeValues(s, [lead], lead, 165))).toEqual([100, 165, 200]);
  });

  it("adds the same amount where there is a zero: to a selected keyframe at 0, and to all when the dragged one is at 0", () => {
    expect(of(changeValues(several(0, 150, 200), all(0), lead, 165))).toEqual([15, 165, 220]);
    expect(of(changeValues(several(100, 0, -40), all(0), lead, 30))).toEqual([130, 30, -10]);
  });

  it("is worked out from where the drag began, so a drag that comes back changes nothing", () => {
    const s = several(100, 150, 200);
    const there = [300, 0, -75, 151].reduce((now, v) => changeValues(now, all(0), lead, v, s), s);
    expect(of(there)).toEqual([100.6667, 151, 201.3333]);
    expect(changeValues(there, all(0), lead, 150, s)).toEqual(s);
    expect(changeValues(s, all(0), lead, 150)).toBe(s);
  });

  it("does not touch the selected keyframes when the drag was of something else, or came back", () => {
    const s = several(1 / 3, 1.5, 2 / 3);
    const other = setPropAt(s, "rule", "x", 900, 500);
    expect(changeSelected(s, other, all(0), 500)).toBe(other);
    expect(changeValues(changeValues(s, all(0), lead, 9), all(0), lead, 1.5, s)).toEqual(s);
  });

  it("works for turning and moving, and keeps opacity between 0 and 1", () => {
    const s = { ...several(1, 1, 1), tracks: [{ target: "title", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 500, value: 0.5 }, { t: 900, value: 1 }] }] };
    expect(of(changeValues(s, all(0), lead, 0.6))).toEqual([0.1, 0.6, 1]);
    expect(of(changeValues(s, all(0), lead, 0.4))).toEqual([0, 0.4, 0.8]);
    expect(of(changeValues(s, all(0), lead, 3))).toEqual([0.5, 1, 1]);
    const turn = { ...s, tracks: [{ target: "title", property: "rotate", keyframes: [{ t: 0, value: -90 }, { t: 500, value: 45 }, { t: 900, value: 10 }] }] };
    expect(of(changeValues(turn, all(0), lead, 90))).toEqual([-180, 90, 20]);
  });

  it("follows a drag in the preview when the playhead is on one of the selected keyframes, and only then", () => {
    const s = several(1, 1.5, 2);
    const dragged = setPropAt(s, "title", "scale", 1.65, 500);
    expect(of(changeSelected(s, dragged, all(0), 500))).toEqual([1.1, 1.65, 2.2]);
    expect(changeSelected(s, dragged, [lead], 500)).toBe(dragged);
    const between = setPropAt(s, "title", "scale", 1.3, 300);
    expect(changeSelected(s, between, all(0), 300)).toBe(between);
  });
});
