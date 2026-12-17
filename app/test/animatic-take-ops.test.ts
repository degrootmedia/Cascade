/**
 * Several takes of one shot in the animatic — the edit operations (P2).
 *
 * Swap a segment's take, cut to another take at the playhead (angle-style,
 * source time kept), insert a take after a segment (ripple), pin/follow, the
 * take picker's list (selects first, newest first, Frame Output marked), the
 * "in cut" marks, and "Add to animatic" from a take tile. Each edit is one
 * document save, so one undo reverts it.
 */
import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Production, ProductionShot, ProductionTimeline, TimelineClip } from "../src/shared/ipc.js";

const { dataDir, prodParent } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-takeops-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import {
  clipDurationSec,
  clipEndSec,
  cutToTakeAt,
  insertTakeAfter,
  reconcileTimelineShotMedia,
  setClipsPinned,
  shotSegmentLetters,
  swapClipTake,
  validateTimeline,
} from "../src/shared/ipc.js";
import {
  addTakeToAnimatic,
  clipTakeOf,
  segmentTakeLabel,
  shotTakes,
  takeForClip,
  takesInCut,
} from "../src/shared/animatic-takes.js";
import { loadProduction, saveProduction, newProduction } from "../src/main/productions.js";
import { installProductionHistory, undoProduction, redoProduction, resetProductionHistoryForTests } from "../src/main/production-history.js";

const A = "boards/0300/video/a.mp4";
const B = "boards/0300/video/b.mp4";
const C = "boards/0300/video/c.mp4";
let n = 0;
const newId = (prefix: string) => `${prefix}-${++n}`;

function shot300(over: Partial<ProductionShot> = {}): ProductionShot {
  return {
    id: "s3",
    number: "0300",
    audio: "",
    visual: "",
    durationSec: 4,
    graphOutputSource: "videogen",
    graphVideoNodes: [
      {
        id: "vid0",
        genIndex: 2,
        gens: [
          { path: C, prompt: "close", model: "kling", at: "2026-12-03T00:00:00Z", takeNo: 3 },
          { path: B, prompt: "push", model: "veo", at: "2026-12-02T00:00:00Z", takeNo: 2, select: true },
          { path: A, prompt: "wide", model: "kling", at: "2026-12-01T00:00:00Z", takeNo: 1 },
        ],
      },
    ],
    ...over,
  } as unknown as ProductionShot;
}

function prod(t?: ProductionTimeline, shot = shot300()): Production {
  return {
    meta: { id: "p1" },
    scenes: [{ number: 1, title: "S", shots: [shot] }],
    shotSequences: [],
    references: [],
    media: [
      { id: "m-a", path: A, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-b", path: B, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-c", path: C, kind: "video", origin: "generated", state: "present", at: "" },
    ],
    ...(t ? { timeline: t } : {}),
  } as unknown as Production;
}

/** 0200 [0,3) | 0300 [3,7) (take A, source 1–5) | 0400 [7,10), VO bed under all, a dissolve 0300→0400. */
function cut(): ProductionTimeline {
  return {
    version: 1,
    tracks: [
      { id: "v1", kind: "video", name: "V1" },
      { id: "a1", kind: "audio", name: "A1" },
    ],
    clips: [
      { id: "c200", trackId: "v1", sourceKind: "still", srcRel: "b/0200.jpg", holdSec: 3, timelineStartSec: 0, shotId: "s2" },
      { id: "c300", trackId: "v1", sourceKind: "video", srcRel: A, mediaId: "m-a", sourceInSec: 1, sourceOutSec: 5, timelineStartSec: 3, shotId: "s3", volume: 0.5 },
      { id: "c400", trackId: "v1", sourceKind: "still", srcRel: "b/0400.jpg", holdSec: 3, timelineStartSec: 7, shotId: "s4" },
      { id: "vo", trackId: "a1", sourceKind: "audio", srcRel: "vo.mp3", sourceInSec: 0, sourceOutSec: 10, timelineStartSec: 0, role: "voiceover" },
      { id: "sfx", trackId: "a1", sourceKind: "audio", srcRel: "sfx.wav", sourceInSec: 0, sourceOutSec: 1, timelineStartSec: 12 },
    ],
    transitions: [{ id: "tr1", type: "dissolve", outgoingClipId: "c300", incomingClipId: "c400", durationSec: 0.5 }],
  };
}

const byId = (t: ProductionTimeline, id: string) => t.clips.find((c) => c.id === id)!;
const take = (rel: string, id: string, durationSec?: number) => clipTakeOf({ path: rel, mediaId: id }, durationSec);

describe("swapClipTake", () => {
  it("plays the other take, pinned, with the clip's place, trims and gain kept", () => {
    const r = swapClipTake(cut(), "c300", take(B, "m-b"))!;
    const c = byId(r, "c300");
    expect([c.srcRel, c.mediaId, c.pinned]).toEqual([B, "m-b", true]);
    expect([c.timelineStartSec, c.sourceInSec, c.sourceOutSec, c.volume]).toEqual([3, 1, 5, 0.5]);
    expect(validateTimeline(r)).toEqual([]);
  });

  it("moves the window back inside a shorter take, keeping the length", () => {
    const c = byId(swapClipTake(cut(), "c300", take(B, "m-b", 4.5))!, "c300");
    expect([c.sourceInSec, c.sourceOutSec]).toEqual([0.5, 4.5]);
  });

  it("starts a still fresh as video at the clip's length", () => {
    const c = byId(swapClipTake(cut(), "c200", { srcRel: B, mediaId: "m-b", kind: "video" })!, "c200");
    expect([c.sourceKind, c.sourceInSec, c.sourceOutSec, c.holdSec, c.pinned]).toEqual(["video", 0, 3, undefined, true]);
  });

  it("refuses audio, loose clips, locked tracks and a no-op", () => {
    const t = cut();
    expect(swapClipTake(t, "vo", take(B, "m-b"))).toBeNull();
    const loose = { ...t, clips: t.clips.map((c) => (c.id === "c300" ? { ...c, shotId: undefined } : c)) };
    expect(swapClipTake(loose, "c300", take(B, "m-b"))).toBeNull();
    const locked = { ...t, tracks: t.tracks.map((x) => (x.id === "v1" ? { ...x, locked: true } : x)) };
    expect(swapClipTake(locked, "c300", take(B, "m-b"))).toBeNull();
    const pinnedB = swapClipTake(t, "c300", take(B, "m-b"))!;
    expect(swapClipTake(pinnedB, "c300", take(B, "m-b"))).toBeNull();
  });
});

describe("cutToTakeAt", () => {
  it("splits at the playhead and plays the other take from the same source time; timing unchanged", () => {
    const before = cut();
    const r = cutToTakeAt(before, "c300", 5, take(B, "m-b"), newId)!;
    const left = byId(r.timeline, "c300");
    const right = byId(r.timeline, r.clipId);
    expect([left.srcRel, left.pinned, left.sourceInSec, left.sourceOutSec, clipEndSec(left)]).toEqual([A, undefined, 1, 3, 5]);
    expect([right.srcRel, right.mediaId, right.pinned, right.sourceInSec, right.sourceOutSec, right.timelineStartSec]).toEqual([B, "m-b", true, 3, 5, 5]);
    expect(right.shotId).toBe("s3");
    // Everything else holds; the dissolve into 0400 leaves the new segment.
    expect(byId(r.timeline, "c400").timelineStartSec).toBe(7);
    expect(byId(r.timeline, "vo").sourceOutSec).toBe(10);
    expect(r.timeline.transitions).toEqual([{ id: "tr1", type: "dissolve", outgoingClipId: r.clipId, incomingClipId: "c400", durationSec: 0.5 }]);
    expect(shotSegmentLetters(r.timeline)).toEqual(new Map([["c300", "A"], [r.clipId, "B"]]));
    expect(validateTimeline(r.timeline)).toEqual([]);
  });

  it("is refused at a clip edge", () => {
    expect(cutToTakeAt(cut(), "c300", 3, take(B, "m-b"), newId)).toBeNull();
    expect(cutToTakeAt(cut(), "c300", 7, take(B, "m-b"), newId)).toBeNull();
  });

  it("can cut back to the first take: the same take twice, each with its own window", () => {
    const one = cutToTakeAt(cut(), "c300", 4, take(B, "m-b"), newId)!;
    const two = cutToTakeAt(one.timeline, one.clipId, 6, take(A, "m-a"), newId)!;
    const shots = two.timeline.clips.filter((c) => c.shotId === "s3").map((c) => [c.srcRel, c.sourceInSec, c.sourceOutSec]);
    expect(shots).toEqual([[A, 1, 2], [B, 2, 4], [A, 4, 5]]);
  });
});

describe("insertTakeAfter", () => {
  it("adds a pinned segment after the anchor; later picture moves, the VO bed does not", () => {
    const r = insertTakeAfter(cut(), "c300", take(B, "m-b"), newId)!;
    const added = byId(r.timeline, r.clipId);
    expect([added.timelineStartSec, added.sourceInSec, added.sourceOutSec, added.pinned, added.shotId]).toEqual([7, 0, 4, true, "s3"]);
    expect(byId(r.timeline, "c400").timelineStartSec).toBe(11);
    expect(byId(r.timeline, "vo").timelineStartSec).toBe(0);
    expect(byId(r.timeline, "sfx").timelineStartSec).toBe(12);
    // The dissolve into 0400 now leaves the inserted segment.
    expect(r.timeline.transitions?.[0].outgoingClipId).toBe(r.clipId);
    expect(validateTimeline(r.timeline)).toEqual([]);
  });

  it("ripples every track with ripple 'all', and takes the take's length when shorter", () => {
    const r = insertTakeAfter(cut(), "c300", take(B, "m-b", 2.5), newId, { ripple: "all" })!;
    expect(clipDurationSec(byId(r.timeline, r.clipId))).toBe(2.5);
    expect(byId(r.timeline, "c400").timelineStartSec).toBe(9.5);
    expect(byId(r.timeline, "sfx").timelineStartSec).toBe(14.5);
    expect(byId(r.timeline, "vo").timelineStartSec).toBe(0);
  });
});

describe("setClipsPinned", () => {
  it("pins the take a clip shows; following again returns it to the Frame Output in one step", () => {
    const t = swapClipTake(cut(), "c300", take(B, "m-b"))!;
    const followed = setClipsPinned(t, ["c300"], false)!;
    expect(byId(followed, "c300").pinned).toBeUndefined();
    const shown = reconcileTimelineShotMedia(followed, prod(followed));
    // Frame Output is take A (genIndex 2).
    expect([byId(shown, "c300").srcRel, byId(shown, "c300").mediaId]).toEqual([A, "m-a"]);
    const pinned = setClipsPinned(shown, ["c300"], true)!;
    expect(byId(pinned, "c300").pinned).toBe(true);
    expect(setClipsPinned(pinned, ["c300", "vo"], true)).toBeNull();
  });
});

describe("the take picker's view", () => {
  it("lists selects first, then newest first, with stable labels and the Frame Output marked", () => {
    const list = shotTakes(shot300(), prod().media);
    expect(list.map((x) => [x.label, x.select, x.frameOutput, x.nodeLabel, x.mediaId])).toEqual([
      ["T2", true, false, "Video #1", "m-b"],
      ["T3", false, false, "Video #1", "m-c"],
      ["T1", false, true, "Video #1", "m-a"],
    ]);
  });

  it("marks the takes already in the cut with their segment letters, and labels a segment", () => {
    const r = cutToTakeAt(cut(), "c300", 5, take(B, "m-b"), newId)!;
    const p = prod(r.timeline);
    expect(takesInCut(r.timeline, p, "s3")).toEqual(new Map([[A, ["A"]], [B, ["B"]]]));
    const letters = shotSegmentLetters(r.timeline);
    const right = byId(r.timeline, r.clipId);
    expect(segmentTakeLabel(shot300(), right, letters, takeForClip(shot300(), p, right))).toBe("Shot 0300B · T2");
    expect(segmentTakeLabel(shot300(), byId(cut(), "c300"), new Map(), takeForClip(shot300(), p, byId(cut(), "c300")))).toBe("Shot 0300 · T1");
  });
});

describe("addTakeToAnimatic", () => {
  it("lands after the shot's last segment", () => {
    const one = cutToTakeAt(cut(), "c300", 5, take(B, "m-b"), newId)!;
    const r = addTakeToAnimatic(one.timeline, shot300(), take(C, "m-c"), newId)!;
    expect(byId(r.timeline, r.clipId).timelineStartSec).toBe(7);
    expect(shotSegmentLetters(r.timeline).get(r.clipId)).toBe("C");
  });

  it("puts a shot with no segment at the end of the picture track", () => {
    const t = cut();
    t.clips = t.clips.filter((c) => c.id !== "c300");
    const r = addTakeToAnimatic(t, shot300(), take(C, "m-c"), newId)!;
    const c = byId(r.timeline, r.clipId);
    expect([c.trackId, c.timelineStartSec, c.sourceOutSec, c.pinned]).toEqual(["v1", 10, 4, true]);
  });
});

describe("one edit, one undo", () => {
  let id: string;
  beforeAll(() => {
    fs.mkdirSync(prodParent, { recursive: true });
    installProductionHistory();
    resetProductionHistoryForTests();
    id = newProduction("TakeOps", prodParent).meta.id;
    const p = loadProduction(id)!;
    p.scenes = [{ number: 1, title: "S", shots: [shot300()] }];
    p.timeline = cut();
    saveProduction(p);
  });
  afterAll(() => {
    fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
  });

  it("cut-to-take and insert each undo in one step and redo exactly", () => {
    const shape = (t?: ProductionTimeline) => (t?.clips ?? []).map((c: TimelineClip) => [c.shotId ?? c.id, c.srcRel, c.timelineStartSec, c.pinned ?? false]);
    const start = shape(loadProduction(id)!.timeline);

    const p1 = loadProduction(id)!;
    p1.timeline = cutToTakeAt(p1.timeline!, "c300", 5, take(B, "m-b"), newId)!.timeline;
    saveProduction(p1);
    const afterCut = shape(loadProduction(id)!.timeline);

    const p2 = loadProduction(id)!;
    p2.timeline = addTakeToAnimatic(p2.timeline!, shot300(), take(C, "m-c"), newId)!.timeline;
    saveProduction(p2);
    const afterAdd = shape(loadProduction(id)!.timeline);
    expect(afterAdd.filter((r) => r[0] === "s3").map((r) => [r[1], r[3]])).toEqual([[A, false], [B, true], [C, true]]);

    expect(shape(undoProduction(id)!.timeline)).toEqual(afterCut);
    expect(shape(undoProduction(id)!.timeline)).toEqual(start);
    expect(shape(redoProduction(id)!.timeline)).toEqual(afterCut);
    expect(shape(redoProduction(id)!.timeline)).toEqual(afterAdd);
  });
});
