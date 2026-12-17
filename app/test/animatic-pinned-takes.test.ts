/**
 * Several takes of one shot in the animatic — pinned clips (P1).
 *
 * A pinned clip plays its own take instead of following the shot's Frame
 * Output: the upkeep re-point (`reconcileTimelineShotMedia`) must leave it
 * on its take (only following the take's file when it moves), the media
 * registry must keep the take's entry while the clip holds it, a take a
 * pinned clip plays can't be deleted, and the pin survives save/load and
 * app-wide undo/redo.
 */
import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Production, ProductionShot, ProductionTimeline, TimelineClip } from "../src/shared/ipc.js";

const { dataDir, prodParent } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-pinned-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { normalizeTimeline, reconcileTimelineShotMedia } from "../src/shared/ipc.js";
import { animaticTakeUse, pinnedSegmentLabels } from "../src/shared/animatic-takes.js";
import { deleteGeneration, productionMediaRefs } from "../src/main/pipeline.js";
import { loadProduction, saveProduction, newProduction } from "../src/main/productions.js";
import {
  installProductionHistory,
  undoProduction,
  redoProduction,
  resetProductionHistoryForTests,
} from "../src/main/production-history.js";

const TAKE_A = "boards/0100/video/shot-0100-a.mp4";
const TAKE_B = "boards/0100/video/shot-0100-b.mp4";
const TAKE_C = "boards/0100/video/shot-0100-c.mp4";

function videoShot(genIndex = 0, paths = [TAKE_A, TAKE_B, TAKE_C]): ProductionShot {
  return {
    id: "s1",
    number: "0100",
    audio: "",
    visual: "",
    graphOutputSource: "videogen",
    graphVideoNodes: [{ id: "vid0", genIndex, gens: paths.map((p) => ({ path: p, prompt: "", model: "m", at: "" })) }],
  } as unknown as ProductionShot;
}

function clip(id: string, start: number, src: string, over: Partial<TimelineClip> = {}): TimelineClip {
  return {
    id,
    trackId: "v1",
    sourceKind: "video",
    srcRel: src,
    sourceInSec: 1,
    sourceOutSec: 3,
    timelineStartSec: start,
    shotId: "s1",
    ...over,
  };
}

function timeline(clips: TimelineClip[]): ProductionTimeline {
  return { version: 1, tracks: [{ id: "v1", kind: "video", name: "V1" }], clips };
}

function prod(shot: ProductionShot, t?: ProductionTimeline, media?: Production["media"]): Production {
  return {
    meta: { id: "p1", name: "T", folder: `${path.dirname(dataDir)}/fixture`, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    scenes: [{ number: 1, title: "S1", shots: [shot] }],
    shotSequences: [],
    references: [],
    characters: [],
    products: [],
    styles: [],
    media: media ?? [
      { id: "m-a", path: TAKE_A, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-b", path: TAKE_B, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-c", path: TAKE_C, kind: "video", origin: "generated", state: "present", at: "" },
    ],
    ...(t ? { timeline: t } : {}),
  } as unknown as Production;
}

const byId = (t: ProductionTimeline, id: string) => t.clips.find((c) => c.id === id)!;

describe("pinned clips survive normalize", () => {
  it("keeps the pin on a shot's picture clip and drops it where it means nothing", () => {
    const t = normalizeTimeline({
      version: 1,
      tracks: [
        { id: "v1", kind: "video", name: "V1" },
        { id: "a1", kind: "audio", name: "A1" },
      ],
      clips: [
        clip("vid", 0, TAKE_B, { pinned: true }),
        clip("still", 2, "boards/0100/shot-0100-a.jpg", { sourceKind: "still", sourceInSec: undefined, sourceOutSec: undefined, holdSec: 2, pinned: true }),
        clip("loose", 4, "imports/x.mp4", { shotId: undefined, pinned: true }),
        { id: "aud", trackId: "a1", sourceKind: "audio", srcRel: "vo.mp3", sourceInSec: 0, sourceOutSec: 2, timelineStartSec: 0, shotId: "s1", pinned: true },
        clip("plain", 6, TAKE_A),
      ],
    })!;
    expect(byId(t, "vid").pinned).toBe(true);
    expect(byId(t, "still").pinned).toBe(true);
    expect(byId(t, "loose").pinned).toBeUndefined();
    expect(byId(t, "aud").pinned).toBeUndefined();
    expect(byId(t, "plain").pinned).toBeUndefined();
    expect("pinned" in byId(t, "plain")).toBe(false);
  });
});

describe("reconcileTimelineShotMedia with pinned clips", () => {
  it("leaves a pinned clip on its take when the Frame Output changes; the unpinned clip follows", () => {
    const t = timeline([
      clip("c1", 0, TAKE_A, { mediaId: "m-a" }),
      clip("c2", 2, TAKE_B, { mediaId: "m-b", pinned: true }),
    ]);
    // Frame Output moves from take A to take C.
    const r = reconcileTimelineShotMedia(t, prod(videoShot(2), t));
    expect(byId(r, "c1").srcRel).toBe(TAKE_C);
    expect(byId(r, "c1").mediaId).toBe("m-c");
    expect(byId(r, "c2").srcRel).toBe(TAKE_B);
    expect(byId(r, "c2").mediaId).toBe("m-b");
    expect(byId(r, "c2").sourceInSec).toBe(1);
    expect(byId(r, "c2").sourceOutSec).toBe(3);
  });

  it("returns the same object when only pinned clips differ from the Frame Output", () => {
    const t = timeline([
      clip("c1", 0, TAKE_A, { mediaId: "m-a" }),
      clip("c2", 2, TAKE_B, { mediaId: "m-b", pinned: true }),
    ]);
    expect(reconcileTimelineShotMedia(t, prod(videoShot(0), t))).toBe(t);
  });

  it("follows the pinned take's file when it moved (registry id resolves elsewhere), trims kept", () => {
    const moved = "boards/0200/video/shot-0200-b.mp4";
    const t = timeline([clip("c2", 2, TAKE_B, { mediaId: "m-b", pinned: true })]);
    const p = prod(videoShot(0, [TAKE_A, moved]), t, [
      { id: "m-a", path: TAKE_A, kind: "video", origin: "generated", state: "present", at: "" },
      { id: "m-b", path: moved, kind: "video", origin: "generated", state: "present", at: "" },
    ] as Production["media"]);
    const r = reconcileTimelineShotMedia(t, p);
    expect(byId(r, "c2").srcRel).toBe(moved);
    expect(byId(r, "c2").mediaId).toBe("m-b");
    expect(byId(r, "c2").pinned).toBe(true);
    expect(byId(r, "c2").sourceInSec).toBe(1);
  });

  it("gives a pinned clip without an id its take's registry id", () => {
    const t = timeline([clip("c2", 2, TAKE_B, { pinned: true })]);
    const r = reconcileTimelineShotMedia(t, prod(videoShot(0), t));
    expect(byId(r, "c2").mediaId).toBe("m-b");
    expect(byId(r, "c2").srcRel).toBe(TAKE_B);
  });
});

describe("deleting a take a pinned segment plays", () => {
  const twoSegments = () =>
    timeline([
      clip("c1", 0, TAKE_A, { mediaId: "m-a" }),
      clip("c2", 2, TAKE_B, { mediaId: "m-b", pinned: true }),
    ]);

  it("names the segment that holds it", () => {
    const shot = videoShot(0);
    const p = prod(shot, twoSegments());
    expect(pinnedSegmentLabels(p, shot, [TAKE_B])).toEqual(["Shot 0100B"]);
    expect(animaticTakeUse(p, shot, [TAKE_B])).toBe("a pinned animatic segment (Shot 0100B)");
    // The Frame Output clip (unpinned) is guarded by generationInUse, not here.
    expect(animaticTakeUse(p, shot, [TAKE_A])).toBeNull();
    expect(animaticTakeUse(p, shot, [TAKE_C])).toBeNull();
    expect(animaticTakeUse(prod(shot), shot, [TAKE_B])).toBeNull();
  });

  it("blocks the delete in main with the in-use message, and allows an unused take", () => {
    const shot = videoShot(0);
    const p = prod(shot, twoSegments());
    expect(() => deleteGeneration(p, shot, TAKE_B)).toThrow(
      "This generation is in use as a pinned animatic segment (Shot 0100B) — unbind it before deleting."
    );
    expect(shot.graphVideoNodes![0].gens!.map((g) => g.path)).toEqual([TAKE_A, TAKE_B, TAKE_C]);
    deleteGeneration(p, shot, TAKE_C);
    expect(shot.graphVideoNodes![0].gens!.map((g) => g.path)).toEqual([TAKE_A, TAKE_B]);
  });

  it("matches the take through its registry id after the file moved", () => {
    const moved = "boards/0200/video/shot-0200-b.mp4";
    const shot = videoShot(0, [TAKE_A, moved]);
    const p = prod(shot, timeline([clip("c2", 2, TAKE_B, { mediaId: "m-b", pinned: true })]), [
      { id: "m-b", path: moved, kind: "video", origin: "generated", state: "present", at: "" },
    ] as Production["media"]);
    expect(animaticTakeUse(p, shot, [moved])).toBe("a pinned animatic segment (Shot 0100)");
  });
});

describe("media refs hold a pinned take", () => {
  it("keeps the take referenced after it left the shot's history", () => {
    const shot = videoShot(0, [TAKE_A]);
    const p = prod(shot, timeline([clip("c1", 0, TAKE_A), clip("c2", 2, TAKE_B, { mediaId: "m-b", pinned: true })]));
    expect(productionMediaRefs(p)).toContain(TAKE_B);
    // An unpinned clip's file is the shot's business (Frame Output), not added here.
    const loose = prod(videoShot(0, [TAKE_A]), timeline([clip("c1", 0, TAKE_C)]));
    expect(productionMediaRefs(loose)).not.toContain(TAKE_C);
  });
});

describe("pins through the save funnel", () => {
  let id: string;
  beforeAll(() => {
    fs.mkdirSync(prodParent, { recursive: true });
    installProductionHistory();
    resetProductionHistoryForTests();
    id = newProduction("PinProd", prodParent).meta.id;
    const p = loadProduction(id)!;
    p.scenes = [{ number: 1, title: "S1", shots: [videoShot(0)] }];
    saveProduction(p);
  });
  afterAll(() => {
    fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
  });

  it("round-trips through save/load and app-wide undo/redo; the registry keeps the pinned take", () => {
    const p = loadProduction(id)!;
    p.timeline = timeline([clip("c1", 0, TAKE_A), clip("c2", 2, TAKE_B, { pinned: true })]);
    // The take later falls out of the shot's (capped) history.
    p.scenes[0].shots[0] = videoShot(0, [TAKE_A]);
    saveProduction(p);

    const loaded = loadProduction(id)!;
    expect(byId(loaded.timeline!, "c2").pinned).toBe(true);
    expect(byId(loaded.timeline!, "c2").srcRel).toBe(TAKE_B);
    expect(loaded.media?.some((m) => m.path === TAKE_B)).toBe(true);

    const undone = undoProduction(id)!;
    expect(undone.timeline).toBeUndefined();
    const redone = redoProduction(id)!;
    expect(byId(redone.timeline!, "c2").pinned).toBe(true);
    expect(byId(loadProduction(id)!.timeline!, "c2").pinned).toBe(true);
  });

  it("re-points a pinned clip's path in the same write when its take's file moved (renumber)", () => {
    const moved = "boards/0200/video/shot-0200-b.mp4";
    const p = loadProduction(id)!;
    const entry = p.media!.find((m) => m.path === TAKE_B)!;
    const before = byId(p.timeline!, "c2");
    expect(before.mediaId ?? entry.id).toBe(entry.id);
    p.timeline = { ...p.timeline!, clips: p.timeline!.clips.map((c) => (c.id === "c2" ? { ...c, mediaId: entry.id } : c)) };
    // What a renumber does: the registry entry follows the file.
    p.media = p.media!.map((m) => (m.id === entry.id ? { ...m, path: moved } : m));
    saveProduction(p);
    const after = byId(loadProduction(id)!.timeline!, "c2");
    expect(after.srcRel).toBe(moved);
    expect(after.mediaId).toBe(entry.id);
    expect(after.pinned).toBe(true);
    // The unpinned clip is upkeep's business: untouched here.
    expect(byId(loadProduction(id)!.timeline!, "c1").srcRel).toBe(TAKE_A);
  });

  it("re-points a deleted shot's clip in the same write when its file moved to the archive", () => {
    // Deleting a shot moves its folder to boards/outdated/<id>/ and re-points
    // the registry. Its clips no longer follow any Frame Output, so without
    // this they would keep the old path, and "keep as loose clip" in Refresh
    // from Storyboard would keep a clip with no picture.
    const was = "boards/0300/video/shot-0300-a.mp4";
    const archived = "boards/outdated/s-gone/video/shot-0300-a.mp4";
    // The delete's one write: the shot is gone from the storyboard, its clip
    // still names the old path, and the registry entry already moved.
    const p = loadProduction(id)!;
    p.media = [...(p.media ?? []), { id: "m-gone", path: archived, kind: "video", origin: "generated", state: "present", at: "" }];
    p.timeline = { ...p.timeline!, clips: [...p.timeline!.clips, clip("c3", 4, was, { shotId: "s-gone", mediaId: "m-gone" })] };
    saveProduction(p);
    const after = byId(loadProduction(id)!.timeline!, "c3");
    expect(after.srcRel).toBe(archived);
    expect(after.shotId).toBe("s-gone");
  });
});
