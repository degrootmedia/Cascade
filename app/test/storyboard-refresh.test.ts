/**
 * Refresh from Storyboard (Feature #21), segment-aware (P3 of several takes
 * per shot in the animatic).
 *
 * A saved animatic keeps the editor's cut. Refresh brings it back in line
 * with the storyboard: shots move as whole groups (every segment of a shot,
 * with its gaps, trims and inner dissolves), segments cut between two shots
 * hold together as one block, a new shot gets one segment, a deleted shot's
 * segments are removed (or kept as loose clips), and a pinned take whose file
 * is missing is offered choices. Audio beds never move, and nothing is ever
 * dropped by accident. The result is one timeline, saved as one undo step.
 */
import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Production, ProductionShot, ProductionTimeline, TimelineClip } from "../src/shared/ipc.js";

const { dataDir, prodParent } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-refresh-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { seedTimelineFromProduction, validateTimeline } from "../src/shared/ipc.js";
import { refreshFromStoryboard, type StoryboardRefresh } from "../src/shared/storyboard-refresh.js";
import { loadProduction, saveProduction, newProduction } from "../src/main/productions.js";
import {
  installProductionHistory,
  undoProduction,
  resetProductionHistoryForTests,
} from "../src/main/production-history.js";

const take = (n: string, tag = "a") => `boards/${n}/video/shot-${n}-${tag}.mp4`;

/** A shot whose Frame Output is a video take (or nothing). */
function shot(id: string, number: string, opts: { durationSec?: number; noTake?: boolean; disabled?: boolean } = {}): ProductionShot {
  return {
    id,
    number,
    audio: "",
    visual: "",
    durationSec: opts.durationSec ?? 2,
    ...(opts.disabled ? { disabled: true } : {}),
    ...(opts.noTake
      ? {}
      : {
          graphOutputSource: "videogen",
          graphVideoNodes: [{ id: "vid0", genIndex: 0, gens: [{ path: take(number), prompt: "", model: "m", at: "" }, { path: take(number, "b"), prompt: "", model: "m", at: "" }] }],
        }),
  } as unknown as ProductionShot;
}

function prod(shots: ProductionShot[], t?: ProductionTimeline, extra: Partial<Production> = {}): Production {
  return {
    meta: { id: "p1", name: "T", folder: "x", createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    scenes: [{ number: 1, title: "S1", shots }],
    shotSequences: [],
    references: [],
    characters: [],
    products: [],
    styles: [],
    media: [],
    ...(t ? { timeline: t } : {}),
    ...extra,
  } as unknown as Production;
}

/** A video segment of shot `number` (id `s<number>`), `len` seconds long. */
function seg(id: string, number: string, start: number, len: number, over: Partial<TimelineClip> = {}): TimelineClip {
  return {
    id,
    trackId: "v1",
    sourceKind: "video",
    srcRel: take(number),
    sourceInSec: 0.5,
    sourceOutSec: 0.5 + len,
    timelineStartSec: start,
    shotId: `s${number}`,
    ...over,
  };
}

const V1 = { id: "v1", kind: "video" as const, name: "V1" };
const V2 = { id: "v2", kind: "video" as const, name: "V2" };
const A1 = { id: "a1", kind: "audio" as const, name: "Voiceover" };
const A2 = { id: "a2", kind: "audio" as const, name: "A2" };

function tl(clips: TimelineClip[], over: Partial<ProductionTimeline> = {}): ProductionTimeline {
  return { version: 1, tracks: [V1, V2, A1, A2], clips, ...over };
}

const vo = (len: number): TimelineClip => ({
  id: "vo", trackId: "a1", sourceKind: "audio", srcRel: "voiceover/vo.mp3", sourceInSec: 0, sourceOutSec: len, timelineStartSec: 0, role: "voiceover",
});

let n = 0;
const newId = (prefix: string) => `${prefix}-new-${++n}`;

function run(t: ProductionTimeline, p: Production, choices: Record<string, "remove" | "keep" | "follow"> = {}): StoryboardRefresh {
  const r = refreshFromStoryboard(t, p, choices, newId);
  // Whatever it does, the result is a sound timeline.
  expect(validateTimeline(r.timeline)).toEqual([]);
  return r;
}

const at = (t: ProductionTimeline, id: string) => t.clips.find((c) => c.id === id)?.timelineStartSec;
const clipOf = (t: ProductionTimeline, id: string) => t.clips.find((c) => c.id === id);
const v1Order = (t: ProductionTimeline) =>
  t.clips.filter((c) => c.trackId === "v1").sort((a, b) => a.timelineStartSec - b.timelineStartSec).map((c) => c.id);

describe("up to date", () => {
  it("a freshly seeded one-clip-per-shot animatic has nothing to refresh and comes back as the same object", () => {
    const p = prod([shot("s0100", "0100"), shot("s0200", "0200", { durationSec: 3 }), shot("s0300", "0300")]);
    const t = seedTimelineFromProduction(p, newId);
    const r = run(t, p);
    expect(r.upToDate).toBe(true);
    expect(r.changes).toEqual([]);
    expect(r.timeline).toBe(t);
  });

  it("a renumbered shot needs nothing: labels follow the shot id", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 2, 2)]);
    const p = prod([shot("s0100", "0150"), shot("s0200", "0200")]);
    const r = run(t, p);
    expect(r.upToDate).toBe(true);
    expect(r.timeline).toBe(t);
  });
});

describe("reorder", () => {
  // 0100 | 0200A (pinned T2) ⟋ 0200B | 0300, with a dissolve A→B inside 0200.
  const cut = () =>
    tl(
      [
        seg("c1", "0100", 0, 2),
        seg("c2a", "0200", 2, 1.5, { srcRel: take("0200", "b"), pinned: true, sourceInSec: 1, sourceOutSec: 2.5 }),
        seg("c2b", "0200", 3.5, 2),
        seg("c3", "0300", 5.5, 3),
        vo(8.5),
      ],
      { transitions: [{ id: "tr1", type: "dissolve", outgoingClipId: "c2a", incomingClipId: "c2b", durationSec: 0.5 }] }
    );

  it("moves each shot's segments as one group, keeping their order, trims, pin and inner dissolve; the VO stays", () => {
    const p = prod([shot("s0300", "0300"), shot("s0100", "0100"), shot("s0200", "0200")]);
    const r = run(cut(), p);
    expect(r.upToDate).toBe(false);
    expect(v1Order(r.timeline)).toEqual(["c3", "c1", "c2a", "c2b"]);
    expect(at(r.timeline, "c3")).toBeCloseTo(0);
    expect(at(r.timeline, "c1")).toBeCloseTo(3);
    expect(at(r.timeline, "c2a")).toBeCloseTo(5);
    expect(at(r.timeline, "c2b")).toBeCloseTo(6.5);
    expect(clipOf(r.timeline, "c2a")).toMatchObject({ pinned: true, srcRel: take("0200", "b"), sourceInSec: 1, sourceOutSec: 2.5 });
    expect(r.timeline.transitions).toEqual([{ id: "tr1", type: "dissolve", outgoingClipId: "c2a", incomingClipId: "c2b", durationSec: 0.5 }]);
    expect(clipOf(r.timeline, "vo")).toEqual(vo(8.5));
    expect(r.changes.map((c) => c.kind)).toEqual(["moved"]);
    expect(r.changes[0].text).toBe("Shot 0300 moves to the start");
  });

  it("says how many segments move together, and lists only what moved", () => {
    const p = prod([shot("s0100", "0100"), shot("s0300", "0300"), shot("s0200", "0200")]);
    const r = run(cut(), p);
    expect(v1Order(r.timeline)).toEqual(["c1", "c3", "c2a", "c2b"]);
    expect(r.changes.map((c) => c.text)).toEqual(["Shot 0200 moves after Shot 0300: its 2 segments move together"]);
  });

  it("drops a dissolve whose two clips are no longer next to each other, and says so", () => {
    const t = cut();
    t.transitions!.push({ id: "tr0", type: "dissolve", outgoingClipId: "c1", incomingClipId: "c2a", durationSec: 0.5 });
    const p = prod([shot("s0200", "0200"), shot("s0100", "0100"), shot("s0300", "0300")]);
    const r = run(t, p);
    expect(r.timeline.transitions?.map((x) => x.id)).toEqual(["tr1"]);
    expect(r.changes.find((c) => c.kind === "dissolve")?.text).toBe(
      "The dissolve from Shot 0100 into Shot 0200A is dropped: they are no longer next to each other"
    );
  });

  it("keeps the gap before a segment with it", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 3, 2), seg("c3", "0300", 5, 2)]);
    const p = prod([shot("s0200", "0200"), shot("s0100", "0100"), shot("s0300", "0300")]);
    const r = run(t, p);
    // 0200 brings its 1 s gap: [gap 1] 0200 [0100] [0300].
    expect(at(r.timeline, "c2")).toBeCloseTo(1);
    expect(at(r.timeline, "c1")).toBeCloseTo(3);
    expect(at(r.timeline, "c3")).toBeCloseTo(5);
  });
});

describe("intercut", () => {
  // 0100 | 0200A | 0300A | 0200B | 0300B | 0400
  const cut = () =>
    tl([
      seg("c1", "0100", 0, 2),
      seg("c2a", "0200", 2, 1),
      seg("c3a", "0300", 3, 1),
      seg("c2b", "0200", 4, 1),
      seg("c3b", "0300", 5, 1),
      seg("c4", "0400", 6, 2),
    ]);

  it("segments cut between two shots stay one block, in the user's order", () => {
    const p = prod([shot("s0400", "0400"), shot("s0100", "0100"), shot("s0200", "0200"), shot("s0300", "0300")]);
    const r = run(cut(), p);
    expect(v1Order(r.timeline)).toEqual(["c4", "c1", "c2a", "c3a", "c2b", "c3b"]);
  });

  it("the block goes where its first shot is", () => {
    const t = cut();
    t.clips = [seg("c0", "0050", 0, 1), ...t.clips.map((c) => ({ ...c, timelineStartSec: c.timelineStartSec + 1 }))];
    const p = prod([shot("s0300", "0300"), shot("s0050", "0050"), shot("s0100", "0100"), shot("s0400", "0400"), shot("s0200", "0200")]);
    const r = run(t, p);
    expect(v1Order(r.timeline)).toEqual(["c2a", "c3a", "c2b", "c3b", "c0", "c1", "c4"]);
    expect(r.changes.find((c) => c.kind === "moved")?.text).toBe(
      "Shots 0300, 0200 (cut together) move to the start: their 4 segments keep your order"
    );
  });
});

describe("deleted shot", () => {
  const cut = () =>
    tl([
      seg("c1", "0100", 0, 2),
      seg("c2a", "0200", 2, 1.5, { pinned: true, srcRel: take("0200", "b") }),
      seg("c2b", "0200", 3.5, 2),
      seg("c3", "0300", 5.5, 3),
      vo(8.5),
    ]);
  const p = () => prod([shot("s0100", "0100"), shot("s0300", "0300")]);

  it("is listed with its segment count; by default its segments go and the cut closes up; the VO stays", () => {
    const r = run(cut(), p());
    expect(r.changes).toEqual([
      expect.objectContaining({ id: "gone:shot:s0200", kind: "gone", text: "Shot 0200 was deleted: 2 segments", choice: "remove" }),
    ]);
    expect(v1Order(r.timeline)).toEqual(["c1", "c3"]);
    expect(at(r.timeline, "c3")).toBeCloseTo(2);
    expect(clipOf(r.timeline, "vo")).toEqual(vo(8.5));
  });

  it("keep as loose clip: the segments stay where they are, the shot link is cleared, the name says what they were", () => {
    const r = run(cut(), p(), { "gone:shot:s0200": "keep" });
    expect(v1Order(r.timeline)).toEqual(["c1", "c2a", "c2b", "c3"]);
    expect(at(r.timeline, "c2b")).toBeCloseTo(3.5);
    const a = clipOf(r.timeline, "c2a")!;
    expect(a.shotId).toBeUndefined();
    expect(a.pinned).toBeUndefined();
    expect(a.name).toBe("Shot 0200 (deleted) · A");
    expect(a.srcRel).toBe(take("0200", "b"));
    expect(clipOf(r.timeline, "c2b")!.name).toBe("Shot 0200 (deleted) · B");
    // Kept loose, they are no longer the storyboard's: a second refresh is up to date.
    expect(run(r.timeline, p()).upToDate).toBe(true);
  });

  it("a disabled shot and a shot folded into a sequence are listed the same way", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 2, 2), seg("c3", "0300", 4, 2)]);
    const disabled = prod([shot("s0100", "0100"), shot("s0200", "0200", { disabled: true }), shot("s0300", "0300")]);
    expect(run(t, disabled).changes.find((c) => c.kind === "gone")?.text).toBe("Shot 0200 is disabled: 1 segment");

    const folded = prod([shot("s0100", "0100"), shot("s0200", "0200"), shot("s0300", "0300")], undefined, {
      shotSequences: [{ id: "q1", name: "Chase", shotIds: ["s0200", "s0300"] }] as unknown as Production["shotSequences"],
    });
    const r = run(t, folded);
    expect(r.changes.filter((c) => c.kind === "gone").map((c) => c.text)).toEqual([
      'Shot 0200 is now part of sequence "Chase": 1 segment',
      'Shot 0300 is now part of sequence "Chase": 1 segment',
    ]);
    // The sequence itself is new on the storyboard: one segment, where its shots were.
    expect(r.changes.find((c) => c.kind === "added")?.text).toMatch(/^Sequence "Chase" is new: adds a 4\.0 s segment after Shot 0100/);
    const added = r.timeline.clips.find((c) => c.sequenceId === "q1")!;
    expect(added.timelineStartSec).toBeCloseTo(2);
    expect(v1Order(r.timeline)).toEqual(["c1", added.id]);
  });
});

describe("new shot", () => {
  it("gets one segment at its storyboard place and length, following its Frame Output; later shots move after it", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 2, 2), vo(4)]);
    const p = prod([shot("s0100", "0100"), shot("s0150", "0150", { durationSec: 2.5 }), shot("s0200", "0200")]);
    const r = run(t, p);
    const added = r.timeline.clips.find((c) => c.shotId === "s0150")!;
    expect(added).toMatchObject({ trackId: "v1", sourceKind: "video", srcRel: take("0150"), timelineStartSec: 2 });
    expect(added.pinned).toBeUndefined();
    expect(added.sourceOutSec! - added.sourceInSec!).toBeCloseTo(2.5);
    expect(at(r.timeline, "c2")).toBeCloseTo(4.5);
    expect(clipOf(r.timeline, "vo")).toEqual(vo(4));
    expect(r.changes.map((c) => c.text)).toEqual(["Shot 0150 is new: adds a 2.5 s segment after Shot 0100"]);
  });

  it("a shot with no picture yet gets a slate", () => {
    const t = tl([seg("c1", "0100", 0, 2)]);
    const p = prod([shot("s0050", "0050", { noTake: true, durationSec: 1 }), shot("s0100", "0100")]);
    const r = run(t, p);
    const added = r.timeline.clips.find((c) => c.shotId === "s0050")!;
    expect(added).toMatchObject({ sourceKind: "blank", holdSec: 1, timelineStartSec: 0 });
    expect(at(r.timeline, "c1")).toBeCloseTo(1);
    expect(r.changes[0].text).toBe("Shot 0050 is new: adds a 1.0 s segment at the start");
  });

  it("a shot already cut in on another track is not added again", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 0, 2, { trackId: "v2" })]);
    const p = prod([shot("s0100", "0100"), shot("s0200", "0200")]);
    expect(run(t, p).upToDate).toBe(true);
  });
});

describe("a pinned take whose file is missing", () => {
  const cut = () => tl([seg("c1", "0100", 0, 2), seg("c1b", "0100", 2, 1, { pinned: true, srcRel: take("0100", "b"), mediaId: "m-b" }), seg("c2", "0200", 3, 2)]);
  const p = () =>
    prod([shot("s0100", "0100"), shot("s0200", "0200")], undefined, {
      media: [{ id: "m-b", path: take("0100", "b"), kind: "video", origin: "generated", state: "missing", at: "" }],
    } as Partial<Production>);

  it("is listed with three choices; by default it is kept (it shows as missing and holds its length)", () => {
    const r = run(cut(), p());
    const row = r.changes.find((c) => c.kind === "missing")!;
    expect(row).toMatchObject({ id: "missing:c1b", choice: "keep" });
    // Takes count from the oldest: the second (older) of the node's two is T1.
    expect(row.text).toBe("Shot 0100B · T1: its take's file is missing");
    expect(row.options?.map((o) => o.value)).toEqual(["keep", "follow", "remove"]);
    expect(r.timeline.clips).toEqual(cut().clips);
  });

  it("follow Frame Output unpins it and plays the shot's Frame Output in the same place", () => {
    const r = run(cut(), p(), { "missing:c1b": "follow" });
    const c = clipOf(r.timeline, "c1b")!;
    expect(c.pinned).toBeUndefined();
    expect(c.srcRel).toBe(take("0100"));
    expect(c.timelineStartSec).toBeCloseTo(2);
  });

  it("remove takes it out and closes the gap", () => {
    const r = run(cut(), p(), { "missing:c1b": "remove" });
    expect(clipOf(r.timeline, "c1b")).toBeUndefined();
    expect(at(r.timeline, "c2")).toBeCloseTo(2);
  });
});

describe("clips on other tracks", () => {
  it("a picture of the shot on V2 and a linked sound ride along; an unrelated title and the beds stay", () => {
    const t = tl([
      seg("c1", "0100", 0, 2, { linkId: "L1" }),
      seg("c2", "0200", 2, 2),
      seg("o2", "0200", 2.5, 1, { trackId: "v2", srcRel: take("0200", "b"), pinned: true }),
      { id: "title", trackId: "v2", sourceKind: "still", srcRel: "titles/t.png", holdSec: 1, timelineStartSec: 4.5 },
      { id: "snd1", trackId: "a2", sourceKind: "audio", srcRel: "sfx/door.wav", sourceInSec: 0, sourceOutSec: 2, timelineStartSec: 0, linkId: "L1" },
      vo(4),
    ]);
    const p = prod([shot("s0200", "0200"), shot("s0100", "0100")]);
    const r = run(t, p);
    expect(at(r.timeline, "c2")).toBeCloseTo(0);
    expect(at(r.timeline, "o2")).toBeCloseTo(0.5);
    expect(at(r.timeline, "c1")).toBeCloseTo(2);
    expect(at(r.timeline, "snd1")).toBeCloseTo(2);
    expect(at(r.timeline, "title")).toBeCloseTo(4.5);
    expect(clipOf(r.timeline, "vo")).toEqual(vo(4));
  });

  it("a rider that would land on another clip stays where it is and is listed; nothing is dropped", () => {
    const t = tl([
      seg("c1", "0100", 0, 2),
      seg("c2", "0200", 2, 2),
      seg("o2", "0200", 2, 2, { trackId: "v2", srcRel: take("0200", "b"), pinned: true }),
      { id: "title", trackId: "v2", sourceKind: "still", srcRel: "titles/t.png", holdSec: 2, timelineStartSec: 0 },
    ]);
    const p = prod([shot("s0200", "0200"), shot("s0100", "0100")]);
    const r = run(t, p);
    expect(r.timeline.clips).toHaveLength(4);
    expect(at(r.timeline, "o2")).toBeCloseTo(2);
    expect(r.changes.find((c) => c.kind === "stuck")?.text).toBe(
      "Shot 0200's clip on V2 stays where it is: another clip on V2 is in the way"
    );
  });
});

describe("links and riders (independent review findings)", () => {
  it("removing a deleted shot leaves a live shot's clip linked to it; a sound linked only to the deleted shot goes", () => {
    const t = tl([
      seg("c1", "0100", 0, 2, { linkId: "L" }),
      seg("c2", "0200", 2, 2),
      seg("c9", "0900", 4, 1, { linkId: "M" }),
      seg("x", "0500", 0, 1, { trackId: "v2", linkId: "L" }),
      { id: "s9", trackId: "a2", sourceKind: "audio", srcRel: "sfx/nine.wav", sourceInSec: 0, sourceOutSec: 1, timelineStartSec: 4, linkId: "M" },
    ]);
    const r = run(t, prod([shot("s0100", "0100"), shot("s0200", "0200")]));
    expect(r.timeline.clips.map((c) => c.id).sort()).toEqual(["c1", "c2"]);
    expect(at(r.timeline, "c1")).toBeCloseTo(0);
    expect(r.changes.map((c) => c.text)).toEqual(["Shot 0500 was deleted: 1 segment", "Shot 0900 was deleted: 1 segment"]);
  });

  it("removing a missing take leaves its shot's other segment, even when the two are linked", () => {
    const t = tl([
      seg("c1a", "0100", 0, 2, { linkId: "L" }),
      seg("c1b", "0100", 2, 1, { pinned: true, srcRel: take("0100", "b"), mediaId: "m-b", linkId: "L" }),
      seg("c2", "0200", 3, 2),
    ]);
    const p = prod([shot("s0100", "0100"), shot("s0200", "0200")], undefined, {
      media: [{ id: "m-b", path: take("0100", "b"), kind: "video", origin: "generated", state: "missing", at: "" }],
    } as Partial<Production>);
    const r = run(t, p, { "missing:c1b": "remove" });
    expect(v1Order(r.timeline)).toEqual(["c1a", "c2"]);
    expect(at(r.timeline, "c2")).toBeCloseTo(2);
  });

  it("a missing take that is its shot's only segment offers no Remove (the shot would leave the cut)", () => {
    const t = tl([seg("c1", "0100", 0, 2, { pinned: true, srcRel: take("0100", "b"), mediaId: "m-b" }), seg("c2", "0200", 2, 2)]);
    const p = prod([shot("s0100", "0100"), shot("s0200", "0200")], undefined, {
      media: [{ id: "m-b", path: take("0100", "b"), kind: "video", origin: "generated", state: "missing", at: "" }],
    } as Partial<Production>);
    const r = run(t, p, { "missing:c1": "remove" });
    const row = r.changes.find((c) => c.kind === "missing")!;
    expect(row.options?.map((o) => o.value)).toEqual(["keep", "follow"]);
    expect(row.choice).toBe("keep");
    expect(clipOf(r.timeline, "c1")).toBeDefined();
  });

  it("a sound that starts before its picture (J-cut) stays in sync when the shot moves to the start", () => {
    const t = tl([
      seg("c1", "0100", 0, 2),
      seg("c2", "0200", 2, 2, { linkId: "L" }),
      { id: "snd", trackId: "a2", sourceKind: "audio", srcRel: "sfx/lead.wav", sourceInSec: 0, sourceOutSec: 2.5, timelineStartSec: 1.5, linkId: "L" },
      seg("o2", "0200", 1.5, 1, { trackId: "v2", srcRel: take("0200", "b"), pinned: true }),
      vo(4),
    ]);
    const r = run(t, prod([shot("s0200", "0200"), shot("s0100", "0100")]));
    // The picture makes room for its sound and overlay: they keep their 0.5 s lead.
    expect(at(r.timeline, "c2")).toBeCloseTo(0.5);
    expect(at(r.timeline, "snd")).toBeCloseTo(0);
    expect(at(r.timeline, "o2")).toBeCloseTo(0);
    expect(at(r.timeline, "c1")).toBeCloseTo(2.5);
    expect(clipOf(r.timeline, "vo")).toEqual(vo(4));
    expect(r.changes.filter((c) => c.kind === "stuck")).toEqual([]);
  });

  it("a rider that starts early and meets a title stays put, and nothing is refused or lost", () => {
    const t = tl([
      seg("c1", "0100", 0, 2),
      seg("c2", "0200", 2, 2),
      seg("o2", "0200", 1.5, 1, { trackId: "v2", srcRel: take("0200", "b"), pinned: true }),
      { id: "title", trackId: "v2", sourceKind: "still", srcRel: "titles/t.png", holdSec: 0.4, timelineStartSec: 0.6 },
    ]);
    const r = run(t, prod([shot("s0200", "0200"), shot("s0100", "0100")]));
    expect(r.blocked).toBeUndefined();
    expect(r.timeline.clips).toHaveLength(4);
    expect(at(r.timeline, "o2")).toBeCloseTo(1.5);
    expect(r.changes.some((c) => c.kind === "stuck")).toBe(true);
  });

  it("a linked picture and its sound stay together when one of them can't move", () => {
    const clips = (): TimelineClip[] => [
      seg("c1", "0100", 0, 2),
      seg("c2", "0200", 2, 2),
      seg("o2", "0200", 2, 1, { trackId: "v2", srcRel: take("0200", "b"), pinned: true, linkId: "L" }),
      { id: "s2", trackId: "a2", sourceKind: "audio", srcRel: "sfx/o2.wav", sourceInSec: 0, sourceOutSec: 1, timelineStartSec: 2, linkId: "L" },
      { id: "title", trackId: "v2", sourceKind: "still", srcRel: "titles/t.png", holdSec: 1, timelineStartSec: 0 },
    ];
    const p = prod([shot("s0200", "0200"), shot("s0100", "0100")]);
    const blocked = run(tl(clips()), p);
    expect(at(blocked.timeline, "o2")).toBeCloseTo(2);
    expect(at(blocked.timeline, "s2")).toBeCloseTo(2);
    expect(blocked.changes.filter((c) => c.kind === "stuck").map((c) => c.text)).toEqual([
      "Shot 0200's clip on V2 stays where it is: another clip on V2 is in the way",
      "Shot 0200's clip on A2 stays where it is: it is linked to a clip that stays",
    ]);

    const locked = run(tl(clips(), { tracks: [V1, { ...V2, locked: true }, A1, A2] }), p);
    expect(at(locked.timeline, "s2")).toBeCloseTo(2);
    expect(locked.changes.filter((c) => c.kind === "stuck").map((c) => c.text)).toEqual([
      "Shot 0200's clip on V2 stays where it is: V2 is locked",
      "Shot 0200's clip on A2 stays where it is: it is linked to a clip that stays",
    ]);
  });

  it("a deleted shot's clips kept loose on two tracks move together", () => {
    const t = tl([
      seg("c1", "0100", 0, 2),
      seg("x", "0500", 2, 2),
      seg("c2", "0200", 4, 2),
      seg("xo", "0500", 2, 1, { trackId: "v2", srcRel: take("0500", "b") }),
    ]);
    const r = run(t, prod([shot("s0200", "0200"), shot("s0100", "0100")]), { "gone:shot:s0500": "keep" });
    expect(at(r.timeline, "x")).toBeCloseTo(4);
    expect(at(r.timeline, "xo")).toBeCloseTo(4);
  });
});

describe("guards", () => {
  it("a locked storyboard track blocks the refresh and changes nothing", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 2, 2)], { tracks: [{ ...V1, locked: true }, V2, A1, A2] });
    const p = prod([shot("s0200", "0200"), shot("s0100", "0100")]);
    const r = run(t, p);
    expect(r.blocked).toBe("V1 is locked: unlock it to refresh the animatic from the storyboard.");
    expect(r.timeline).toBe(t);
  });

  it("a second refresh after applying one is up to date", () => {
    const t = tl([
      seg("c1", "0100", 0, 2),
      seg("c2a", "0200", 2, 1),
      seg("c3", "0300", 3, 1),
      seg("c2b", "0200", 4, 1),
      seg("c9", "0900", 5, 2),
      vo(7),
    ]);
    const p = prod([shot("s0300", "0300"), shot("s0150", "0150"), shot("s0200", "0200"), shot("s0100", "0100")]);
    const first = run(t, p);
    expect(first.upToDate).toBe(false);
    const second = run(first.timeline, p);
    expect(second.changes).toEqual([]);
    expect(second.timeline).toBe(first.timeline);
  });

  it("storyboard lengths that differ from the cut are noted, not applied", () => {
    const t = tl([seg("c1", "0100", 0, 2), seg("c2", "0200", 2, 1.5)]);
    const p = prod([shot("s0100", "0100"), shot("s0200", "0200", { durationSec: 4 })]);
    const r = run(t, p);
    expect(r.upToDate).toBe(true);
    expect(r.timeline).toBe(t);
    expect(r.notes).toEqual(["Lengths are left as cut: Shot 0200 is 4.0 s on the storyboard, 1.5 s in the animatic."]);
  });
});

describe("one undo step", () => {
  let id: string;
  beforeAll(() => {
    fs.mkdirSync(prodParent, { recursive: true });
    installProductionHistory();
    resetProductionHistoryForTests();
    id = newProduction("RefreshProd", prodParent).meta.id;
  });
  afterAll(() => {
    fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
  });

  it("applying a refresh is one save; one undo restores the cut exactly", () => {
    const p = loadProduction(id)!;
    p.scenes = [{ number: 1, title: "S1", shots: [shot("s0100", "0100"), shot("s0200", "0200"), shot("s0300", "0300")] }];
    p.timeline = tl([seg("c1", "0100", 0, 2), seg("c2a", "0200", 2, 1), seg("c2b", "0200", 3, 1), seg("c3", "0300", 4, 2), vo(6)]);
    saveProduction(p);
    const before = loadProduction(id)!.timeline!;

    const q = loadProduction(id)!;
    q.scenes[0].shots = [q.scenes[0].shots[2], q.scenes[0].shots[0]];
    saveProduction(q);
    const storyboardEdited = loadProduction(id)!;
    expect(storyboardEdited.timeline).toEqual(before);

    const r = refreshFromStoryboard(storyboardEdited.timeline!, storyboardEdited, {}, newId);
    saveProduction({ ...storyboardEdited, timeline: r.timeline });
    const after = loadProduction(id)!.timeline!;
    expect(after.clips.filter((c) => c.trackId === "v1").map((c) => c.id).sort()).toEqual(["c1", "c3"]);

    const undone = undoProduction(id)!;
    expect(undone.timeline).toEqual(before);
    expect(undone.scenes[0].shots.map((s) => s.id)).toEqual(["s0300", "s0100"]);
  });
});
