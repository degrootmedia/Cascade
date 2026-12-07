/**
 * Mograph editor logic: the playhead and its loop section, the undo history,
 * and the acceptance check behind the timeline editor: dragging a keyframe
 * changes the spec and nothing else, and the render follows from the spec.
 */
import { describe, expect, it } from "vitest";
import { advance, formatTime, normalizeLoop } from "../src/shared/mograph/playback.js";
import { pushEdit, redo, sealEdit, startHistory, undo } from "../src/shared/mograph/history.js";
import { moveKeyframe, setKeyframeEase } from "../src/shared/mograph/ops.js";
import { starterSpec, validateSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline, snapshotAt } from "../src/shared/mograph/timeline.js";
import { storedView } from "../src/renderer/src/components/ViewTabs.js";

describe("playhead", () => {
  const play = { timeMs: 0, playing: true };

  it("moves forward and stops on the last frame when not looping", () => {
    expect(advance(play, 100, 1000, false, null)).toEqual({ timeMs: 100, playing: true });
    expect(advance({ timeMs: 950, playing: true }, 100, 1000, false, null)).toEqual({ timeMs: 1000, playing: false });
  });

  it("wraps at the end of the video when looping without a section", () => {
    expect(advance({ timeMs: 950, playing: true }, 100, 1000, true, null)).toEqual({ timeMs: 50, playing: true });
  });

  it("loops inside the marked section", () => {
    const region = { startMs: 400, endMs: 800 };
    expect(advance({ timeMs: 750, playing: true }, 100, 2000, true, region)).toEqual({ timeMs: 450, playing: true });
    expect(advance({ timeMs: 500, playing: true }, 100, 2000, true, region)).toEqual({ timeMs: 600, playing: true });
  });

  it("jumps into the section when playback starts outside it", () => {
    const region = { startMs: 400, endMs: 800 };
    expect(advance({ timeMs: 0, playing: true }, 16, 2000, true, region)).toEqual({ timeMs: 400, playing: true });
    expect(advance({ timeMs: 1500, playing: true }, 16, 2000, true, region)).toEqual({ timeMs: 400, playing: true });
  });

  it("ignores the section when looping is off, and does nothing while paused", () => {
    expect(advance({ timeMs: 790, playing: true }, 100, 2000, false, { startMs: 400, endMs: 800 })).toEqual({ timeMs: 890, playing: true });
    const paused = { timeMs: 300, playing: false };
    expect(advance(paused, 100, 1000, true, null)).toBe(paused);
  });

  it("makes a loop section from a drag in either direction, and none from a click", () => {
    expect(normalizeLoop(800, 400, 2000, 33.3)).toEqual({ startMs: 400, endMs: 800 });
    expect(normalizeLoop(-50, 5000, 2000, 33.3)).toEqual({ startMs: 0, endMs: 2000 });
    expect(normalizeLoop(400, 410, 2000, 33.3)).toBeNull();
  });

  it("formats time", () => {
    expect(formatTime(0)).toBe("0:00.00");
    expect(formatTime(2400)).toBe("0:02.40");
    expect(formatTime(61_250)).toBe("1:01.25");
  });
});

describe("undo history", () => {
  it("undoes and redoes single edits", () => {
    let h = startHistory("a");
    h = pushEdit(h, "b");
    h = pushEdit(h, "c");
    expect(undo(h).present).toBe("b");
    expect(undo(undo(h)).present).toBe("a");
    expect(undo(undo(undo(h))).present).toBe("a");
    expect(redo(undo(h)).present).toBe("c");
  });

  it("one drag is one undo step, however many moves it was", () => {
    let h = startHistory(0);
    for (const v of [1, 2, 3, 4]) h = pushEdit(h, v, "drag-1");
    expect(h.past).toEqual([0]);
    expect(undo(h).present).toBe(0);
  });

  it("a second drag of the same thing is its own step once the first has ended", () => {
    let h = startHistory(0);
    h = sealEdit(pushEdit(pushEdit(h, 1, "kf"), 2, "kf"));
    h = pushEdit(pushEdit(h, 3, "kf"), 4, "kf");
    expect(h.past).toEqual([0, 2]);
    expect(undo(h).present).toBe(2);
  });

  it("a new edit after an undo drops the redo branch, and an edit that changes nothing adds no step", () => {
    let h = pushEdit(pushEdit(startHistory("a"), "b"), "c");
    h = pushEdit(undo(h), "d");
    expect(h.future).toEqual([]);
    expect(redo(h).present).toBe("d");
    expect(pushEdit(h, "d")).toBe(h);
  });
});

describe("the artist drags a keyframe and the render follows, with no code touched", () => {
  it("retiming a keyframe changes what is on screen at a given instant", () => {
    const spec = starterSpec("Drag");
    const ti = spec.tracks.findIndex((t) => t.target === "title" && t.property === "opacity");
    // As generated: the title has finished fading in at 600 ms.
    expect(snapshotAt(compileTimeline(spec), 600).title.opacity).toBe(1);
    // The artist drags the second keyframe from 600 ms to 1800 ms.
    const dragged = moveKeyframe(spec, ti, 1, 1800);
    expect(dragged.tracks[ti].keyframes[1].t).toBe(1800);
    expect(validateSpec(dragged).ok).toBe(true);
    const at600 = snapshotAt(compileTimeline(dragged), 600).title.opacity as number;
    expect(at600).toBeGreaterThan(0);
    expect(at600).toBeLessThan(1);
    expect(snapshotAt(compileTimeline(dragged), 1800).title.opacity).toBe(1);
    // Only that one number in the document changed.
    const restore = structuredClone(dragged);
    restore.tracks[ti].keyframes[1].t = 600;
    expect(restore).toEqual(spec);
    // The original is untouched (edits never mutate).
    expect(spec.tracks[ti].keyframes[1].t).toBe(600);
  });

  it("changing the ease changes the motion between the same two keyframes", () => {
    const spec = starterSpec("Ease");
    const ti = spec.tracks.findIndex((t) => t.target === "title" && t.property === "y");
    const linear = setKeyframeEase(spec, ti, 1, "linear");
    const stepped = setKeyframeEase(spec, ti, 1, { type: "steps", steps: 2 });
    const mid = (s: typeof spec): number => snapshotAt(compileTimeline(s), 150).title.y as number;
    expect(mid(linear)).toBeCloseTo(340 - 30 * 0.25, 3);
    expect(mid(stepped)).toBe(340); // two steps: nothing has moved a quarter of the way in
    expect(linear.tracks[ti].keyframes[1].ease).toBeUndefined();
  });
});

describe("the saved view", () => {
  it("restores a saved view, and falls back to Chat for anything else; the old Mograph tab opens the Production Assistant, where Mograph Suite now is", () => {
    expect(storedView("mograph")).toBe("prod");
    expect(storedView("prod")).toBe("prod");
    expect(storedView("home")).toBe("home");
    expect(storedView(null)).toBe("home");
    expect(storedView("something-else")).toBe("home");
  });
});
