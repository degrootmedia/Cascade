/**
 * A draft's upgrade in the document: where the final lands, what it keeps of
 * the draft it replaces, and how the two are told apart afterwards.
 *
 * The rule under test: the final takes the draft's PLACE (the same slot in the
 * same list, the same select tag, the same media id), so everything that names
 * the take by its place or by its id shows the final with nothing re-wired.
 * The draft is kept under it, with its file, and can be put back.
 *
 * What is sent to the provider is in higgsfield-cli.test.ts; the pure rules
 * (countdown, labels, the request) are in draft.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { GraphGenItem, JobReceipts, PendingVideoGen, Production, ProductionShot, ShotSequence, TakeDraft } from "../src/shared/ipc.js";
import { createShotSequence } from "../src/shared/ipc.js";

// pipeline.ts imports scripting.ts; the tests never call its helpers and its
// dynamic pdf-parse import doesn't resolve under Vitest — mock it away.
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { createGenerationLog } from "../src/main/generation-log.js";
import { createGenerationService } from "../src/main/generations.js";
import {
  deleteGeneration,
  findTakeByJob,
  refreshShotVideos,
  landDraftFinal,
  landPendingVideo,
  mediaFiles,
  productionMediaRefs,
  restoreTakeFile,
  setTakeDraft,
  shotMediaRefs,
  swapTakeVersion,
  takeAtPath,
  takeWithVersions,
} from "../src/main/pipeline.js";
import { draftTakeIndex, draftsInExport, finalOfDraft, originalDraftOf, takeDraft } from "../src/shared/draft.js";
import { mediaEntryForPath, mediaPathForId } from "../src/shared/media-registry.js";
import { resolveShotDisplay } from "../src/shared/selected-output.js";

// ---- fixtures ---------------------------------------------------------------

const P = "prod-1";
const MADE = "2026-12-11T10:00:00.000Z";
const DRAFT = "boards/0100/video/draft.mp4";
const OTHER = "boards/0100/video/other.mp4";
const FINAL = "boards/0100/video/final.mp4";

const roots: string[] = [];
function tempFolder(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-draft-upgrade-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch { /* still held; the OS temp folder is cleaned elsewhere */ }
  }
});

const draftData = (over: Partial<TakeDraft> = {}): TakeDraft => ({
  provider: "higgsfield-cli",
  jobId: "d1",
  createdAt: MADE,
  completedAt: "2026-12-11T10:02:00.000Z",
  expiresAt: "2026-12-18T10:00:00.000Z",
  submitted: { model: "seedance_2_5", args: ["--prompt", "a paper boat", "--resolution", "480p", "--draft", "true"], media: [] },
  credits: { estimated: 15, actual: 15 },
  ...over,
});

const take = (rel: string, over: Partial<GraphGenItem> = {}): GraphGenItem => ({ path: rel, prompt: "p", model: "higgsfield-cli:seedance_2_5", at: MADE, ...over });
const draftTake = (rel = DRAFT, over: Partial<GraphGenItem> = {}): GraphGenItem =>
  take(rel, { prompt: "a paper boat", jobId: "d1", draft: draftData(), size: { width: 854, height: 480 }, ...over });

function write(p: Production, rel: string, text = rel): void {
  const abs = path.join(p.meta.folder, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const onDisk = (p: Production, rel: string): boolean => fs.existsSync(path.join(p.meta.folder, ...rel.split("/")));

function makeProduction(folder: string, shots: ProductionShot[], sequences?: ShotSequence[]): Production {
  return {
    meta: { id: P, name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "S1", shots }],
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    ...(sequences ? { shotSequences: sequences } : {}),
  };
}

const freshShot = (over: Partial<ProductionShot> = {}): ProductionShot => ({ id: "s1", number: "0100", audio: "", visual: "", ...over });

/**
 * A shot whose video node shows a draft: the draft is the node's SECOND take
 * and the selected one, it is tagged as a select, the node feeds the output,
 * and the timeline holds it twice (once by media id with trims, once by path
 * only, as an older timeline does). The files are on disk and registered.
 */
function draftOnTimeline(): { p: Production; shot: ProductionShot; draftId: string } {
  const shot = freshShot({
    videoPath: DRAFT,
    graphOutputSource: "videogen",
    graphOutputVideoNodeId: "vid0",
    graphVideoNodes: [{ id: "vid0", prompt: "a paper boat", genIndex: 1, gens: [take(OTHER), draftTake(DRAFT, { select: true })] }],
  });
  const p = makeProduction(tempFolder(), [shot, freshShot({ id: "s2", number: "0200" })]);
  for (const rel of [DRAFT, OTHER, FINAL]) write(p, rel);
  mediaFiles.bootstrap(p, productionMediaRefs(p));
  const draftId = mediaEntryForPath(p.media, DRAFT)!.id;
  shot.graphVideoNodes![0].gens![1].mediaId = draftId;
  p.timeline = {
    version: 1,
    tracks: [{ id: "v1", kind: "video", name: "V1" }],
    clips: [
      { id: "c1", trackId: "v1", sourceKind: "video", mediaId: draftId, srcRel: DRAFT, sourceInSec: 1, sourceOutSec: 3.5, timelineStartSec: 4, shotId: "s1", speed: 1.5 },
      { id: "c2", trackId: "v1", sourceKind: "video", srcRel: DRAFT, sourceInSec: 0, sourceOutSec: 2, timelineStartSec: 12 },
      { id: "c3", trackId: "v1", sourceKind: "video", srcRel: OTHER, sourceInSec: 0, sourceOutSec: 5, timelineStartSec: 20 },
    ],
  };
  return { p, shot, draftId };
}

const FINAL_INFO = { jobId: "f1", resolution: "1080p", credits: { estimated: 80, actual: 80 }, size: { width: 1920, height: 1080 } };

// ---- a take is marked as a draft -----------------------------------------------

describe("setTakeDraft", () => {
  it("writes what makes a take a draft, and its measured size, on the take that holds the file", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(DRAFT), take(OTHER)], genIndex: 0 }] });
    setTakeDraft(shot, DRAFT, draftData(), { width: 854, height: 480 });
    expect(shot.graphVideoNodes![0].gens![0]).toMatchObject({ path: DRAFT, draft: { jobId: "d1", expiresAt: "2026-12-18T10:00:00.000Z" }, size: { width: 854, height: 480 } });
    expect(shot.graphVideoNodes![0].gens![1].draft).toBeUndefined();
    expect(draftTakeIndex(makeProduction("C:/nowhere", [shot])).get(DRAFT)?.ref).toEqual({ shotId: "s1", nodeId: "vid0", rel: DRAFT });
  });

  it("finds a take on an in-between block too", () => {
    const shot = freshShot({ graphTweenBlocks: [{ id: "tw0", startRefId: "a", endRefId: "b", prompt: "", startSec: 0, durationSec: 2, gens: [take(DRAFT)], genIndex: 0 }] });
    setTakeDraft(shot, DRAFT, draftData());
    expect(shot.graphTweenBlocks![0].gens![0].draft?.jobId).toBe("d1");
    expect(draftTakeIndex(makeProduction("C:/nowhere", [shot])).get(DRAFT)?.ref).toEqual({ shotId: "s1", blockId: "tw0", rel: DRAFT });
  });

  it("leaves an ordinary take as it is", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(OTHER)], genIndex: 0 }] });
    setTakeDraft(shot, OTHER, undefined);
    expect(shot.graphVideoNodes![0].gens![0]).toEqual(take(OTHER));
  });
});

// ---- the final takes the draft's place ---------------------------------------

describe("landDraftFinal: the final takes its draft's place", () => {
  it("same slot, same selected take, same select tag: the node, its wiring and the output are not touched", () => {
    const { p, shot } = draftOnTimeline();
    const node = shot.graphVideoNodes![0];
    const nodeBefore = { id: node.id, prompt: node.prompt, genIndex: node.genIndex };
    expect(landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO)).toBe(true);

    expect(node.gens!.map((g) => g.path)).toEqual([OTHER, FINAL]);
    expect({ id: node.id, prompt: node.prompt, genIndex: node.genIndex }).toEqual(nodeBefore);
    expect(node.gens![1].select).toBe(true);
    expect(shot.graphOutputSource).toBe("videogen");
    expect(shot.graphOutputVideoNodeId).toBe("vid0");
    expect(resolveShotDisplay(shot)).toMatchObject({ media: "clip", path: FINAL });
    expect(shot.videoPath).toBe(FINAL);
  });

  it("the final is the draft's request at a higher resolution, and says which draft it came from", () => {
    const { p, shot } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    const final = shot.graphVideoNodes![0].gens![1];
    expect(final).toMatchObject({
      path: FINAL, prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", jobId: "f1",
      size: { width: 1920, height: 1080 },
      fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p", credits: { estimated: 80, actual: 80 } },
    });
    // It is no draft: nothing marks it, nothing offers to upgrade it.
    expect(takeDraft(final)).toBeUndefined();
    expect(draftTakeIndex(p).size).toBe(0);
    expect(draftsInExport(p)).toEqual([]);
  });

  it("a sequence take's run record (mode, Magic length, references) carries to its final", () => {
    const { p, shot } = draftOnTimeline();
    const run = { mode: "magic" as const, targetSec: 15, references: ["Dock", "Gull"] };
    shot.graphVideoNodes![0].gens![1].sequence = run;
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    const final = shot.graphVideoNodes![0].gens![1];
    expect(final.path).toBe(FINAL);
    expect(final.sequence).toEqual(run);
    expect(originalDraftOf(final)!.sequence).toEqual(run);
  });

  it("the draft is kept under the final with everything it had, and says what replaced it", () => {
    const { p, shot } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    const final = shot.graphVideoNodes![0].gens![1];
    expect(final.versions).toHaveLength(1);
    const kept = originalDraftOf(final)!;
    expect(kept).toMatchObject({
      path: DRAFT, prompt: "a paper boat", jobId: "d1", size: { width: 854, height: 480 },
      draft: { ...draftData(), replacedBy: { path: FINAL, jobId: "f1", resolution: "1080p" } },
    });
    expect(Date.parse(kept.draft!.replacedBy!.at)).toBeGreaterThan(0);
    // The place's tags stay with the place, not with the version under it.
    expect(kept.select).toBeUndefined();
    expect(kept.mediaId).toBeUndefined();
    // Both files are still there, and both are files of the shot.
    expect(onDisk(p, DRAFT)).toBe(true);
    expect(onDisk(p, FINAL)).toBe(true);
    expect(shotMediaRefs(shot)).toEqual(expect.arrayContaining([DRAFT, FINAL, OTHER]));
  });

  it("the take's media id now names the final's file; the draft's file gets an entry of its own", () => {
    const { p, shot, draftId } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    expect(shot.graphVideoNodes![0].gens![1].mediaId).toBe(draftId);
    expect(mediaPathForId(p.media, draftId)).toBe(FINAL);
    const draftEntry = mediaEntryForPath(p.media, DRAFT);
    expect(draftEntry).toMatchObject({ path: DRAFT, state: "present" });
    expect(draftEntry!.id).not.toBe(draftId);
    expect(mediaEntryForPath(p.media, OTHER)?.state).toBe("present");
    // One entry per file.
    expect(new Set(p.media!.map((e) => e.path)).size).toBe(p.media!.length);
    expect(new Set(p.media!.map((e) => e.id)).size).toBe(p.media!.length);
  });

  it("a timeline clip keeps its place, trims and timing: one that names the take by id is untouched, one that names the file is re-pointed", () => {
    const { p, shot, draftId } = draftOnTimeline();
    const before = structuredClone(p.timeline!);
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    const [c1, c2, c3] = p.timeline!.clips;
    // By id: the clip's fields are the same, apart from the path it carries along.
    expect(c1).toEqual({ ...before.clips[0], srcRel: FINAL });
    expect(c1.mediaId).toBe(draftId);
    expect(mediaPathForId(p.media, c1.mediaId)).toBe(FINAL);
    // By path only: just the path changes.
    expect(c2).toEqual({ ...before.clips[1], srcRel: FINAL });
    // Another take's clip is not touched.
    expect(c3).toEqual(before.clips[2]);
    expect(p.timeline!.tracks).toEqual(before.tracks);
  });

  it("a legacy draft (a job id and nothing else) lands the same way", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", genIndex: 0, gens: [take(DRAFT, { draftJobId: "old-1" })] }] });
    const p = makeProduction(tempFolder(), [shot]);
    expect(landDraftFinal(p, shot, DRAFT, FINAL, { resolution: "1080p" })).toBe(true);
    const final = shot.graphVideoNodes![0].gens![0];
    expect(final.fromDraft).toEqual({ jobId: "old-1", path: DRAFT, resolution: "1080p" });
    expect(final.draftJobId).toBeUndefined();
    expect(final.versions![0]).toMatchObject({ path: DRAFT, draft: { jobId: "old-1", replacedBy: { path: FINAL, resolution: "1080p" } } });
    expect(final.versions![0].draftJobId).toBeUndefined();
  });

  it("is refused, and changes nothing, when the take is not a draft of its own on that holder", () => {
    const { p, shot } = draftOnTimeline();
    const before = JSON.stringify(p);
    // Not a draft.
    expect(landDraftFinal(p, shot, OTHER, FINAL, FINAL_INFO)).toBe(false);
    // Not there.
    expect(landDraftFinal(p, shot, "boards/0100/video/gone.mp4", FINAL, FINAL_INFO)).toBe(false);
    // Onto itself.
    expect(landDraftFinal(p, shot, DRAFT, DRAFT, FINAL_INFO)).toBe(false);
    // On another shot.
    expect(landDraftFinal(p, p.scenes[0].shots[1], DRAFT, FINAL, FINAL_INFO)).toBe(false);
    expect(JSON.stringify(p)).toBe(before);
    // Already upgraded: the draft is a version now, not a take of its own.
    expect(landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO)).toBe(true);
    const after = JSON.stringify(p);
    expect(landDraftFinal(p, shot, DRAFT, "boards/0100/video/final-2.mp4", FINAL_INFO)).toBe(false);
    expect(JSON.stringify(p)).toBe(after);
  });
});

// ---- the versions are found, and follow their shot -----------------------------

describe("a take's versions are part of the take", () => {
  it("a job's result is found under a take as well as in its place", () => {
    const { p, shot } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    expect(findTakeByJob(p, "f1")?.path).toBe(FINAL);
    expect(findTakeByJob(p, "d1")?.path).toBe(DRAFT);
    expect(takeAtPath(shot, DRAFT)?.jobId).toBe("d1");
    expect(takeAtPath(shot, FINAL)?.jobId).toBe("f1");
    expect(takeWithVersions(shot.graphVideoNodes![0].gens![1]).map((g) => g.path)).toEqual([FINAL, DRAFT]);
  });

  it("the kept draft's file can be lost and downloaded again: every place that named it names the new file", () => {
    const { p, shot } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    fs.rmSync(path.join(p.meta.folder, ...DRAFT.split("/")));
    const again = restoreTakeFile(p, shot, DRAFT, "video", Buffer.from("the draft again"), "mp4");
    expect(again).not.toBe(DRAFT);
    const final = shot.graphVideoNodes![0].gens![1];
    expect(final.path).toBe(FINAL);
    expect(final.fromDraft?.path).toBe(again);
    expect(final.versions![0].path).toBe(again);
    expect(originalDraftOf(final)?.jobId).toBe("d1");
    expect(mediaEntryForPath(p.media, again)?.state).toBe("present");
    // And the final's lost file the same way, seen from the draft.
    const finalAgain = restoreTakeFile(p, shot, FINAL, "video", Buffer.from("the final again"), "mp4");
    const now = shot.graphVideoNodes![0].gens![1];
    expect(now.path).toBe(finalAgain);
    expect(now.versions![0].draft?.replacedBy?.path).toBe(finalAgain);
  });
});

// ---- restore -------------------------------------------------------------------

describe("swapTakeVersion: the original draft back in place, and the final back again", () => {
  it("restoring the draft puts it in the place with the place's tags, and keeps the final under it", () => {
    const { p, shot, draftId } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    expect(swapTakeVersion(p, shot, FINAL, DRAFT)).toBe(true);

    const node = shot.graphVideoNodes![0];
    expect(node.gens!.map((g) => g.path)).toEqual([OTHER, DRAFT]);
    expect(node.genIndex).toBe(1);
    const shown = node.gens![1];
    expect(shown).toMatchObject({ path: DRAFT, select: true, mediaId: draftId, jobId: "d1", size: { width: 854, height: 480 } });
    // The final is not deleted: it is the version under the draft, with its lineage.
    const final = finalOfDraft(shown)!;
    expect(final).toMatchObject({ path: FINAL, jobId: "f1", fromDraft: { jobId: "d1", path: DRAFT } });
    expect(final.select).toBeUndefined();
    expect(onDisk(p, FINAL)).toBe(true);
    expect(mediaEntryForPath(p.media, FINAL)?.state).toBe("present");
    // Everything shows the draft again.
    expect(mediaPathForId(p.media, draftId)).toBe(DRAFT);
    expect(p.timeline!.clips.map((c) => c.srcRel)).toEqual([DRAFT, DRAFT, OTHER]);
    expect(shot.videoPath).toBe(DRAFT);
    expect(resolveShotDisplay(shot)).toMatchObject({ media: "clip", path: DRAFT });
    // It is a draft again wherever it is seen (and it knows its final).
    expect(draftTakeIndex(p).get(DRAFT)?.draft.replacedBy?.path).toBe(FINAL);
  });

  it("putting the final back gives exactly what the upgrade gave", () => {
    const { p, shot } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    const upgraded = { shot: structuredClone(shot), timeline: structuredClone(p.timeline), media: [...p.media!].sort((a, b) => a.path.localeCompare(b.path)) };
    expect(swapTakeVersion(p, shot, FINAL, DRAFT)).toBe(true);
    expect(swapTakeVersion(p, shot, DRAFT, FINAL)).toBe(true);
    expect(shot).toEqual(upgraded.shot);
    expect(p.timeline).toEqual(upgraded.timeline);
    expect([...p.media!].sort((a, b) => a.path.localeCompare(b.path))).toEqual(upgraded.media);
    expect(onDisk(p, DRAFT) && onDisk(p, FINAL)).toBe(true);
  });

  it("is refused, and changes nothing, for anything that is not a take and one of its versions", () => {
    const { p, shot } = draftOnTimeline();
    landDraftFinal(p, shot, DRAFT, FINAL, FINAL_INFO);
    const before = JSON.stringify(p);
    expect(swapTakeVersion(p, shot, FINAL, OTHER)).toBe(false); // another take, not a version
    expect(swapTakeVersion(p, shot, OTHER, DRAFT)).toBe(false); // a version of another take
    expect(swapTakeVersion(p, shot, DRAFT, FINAL)).toBe(false); // the version is not in the place
    expect(swapTakeVersion(p, shot, FINAL, FINAL)).toBe(false);
    expect(swapTakeVersion(p, p.scenes[0].shots[1], FINAL, DRAFT)).toBe(false); // another shot
    expect(JSON.stringify(p)).toBe(before);
  });
});

// ---- every place a draft can be ----------------------------------------------

describe("an upgrade lands in its draft's place wherever the draft is (landPendingVideo)", () => {
  const finalRec = (target: PendingVideoGen["target"]): PendingVideoGen => ({
    historyId: "f1", prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", resolution: "1080p",
    at: "2026-12-12T09:00:00.000Z", finalizesDraft: "d1", quotedCredits: 80, target,
  });

  it("on an in-between block: the block's take, in its slot, with the block's selection as it was", () => {
    const t1 = "boards/0100/video/t1.mp4";
    const shot = freshShot({
      graphImageGens: [take("boards/0100/a.jpg")], graphImageGenIndex: 0,
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("boards/0100/e.jpg")], genIndex: 0 }],
      graphTweenRefIds: ["imagegen", "editgen:edit0"],
      graphTweenBlocks: [{ id: "tw0", startRefId: "imagegen", endRefId: "editgen:edit0", prompt: "she turns", startSec: 0, durationSec: 2, gens: [take(t1), draftTake()], genIndex: 0 }],
    });
    const p = makeProduction(tempFolder(), [shot]);
    const out = landPendingVideo(p, shot, FINAL, finalRec({ kind: "tween", blockId: "tw0", replacesTake: DRAFT }), { jobId: "f1", select: true, size: { width: 1920, height: 1080 } });
    expect(out).toEqual({ rel: FINAL, displaced: null });
    const block = shot.graphTweenBlocks![0];
    expect(block.gens!.map((g) => g.path)).toEqual([t1, FINAL]);
    expect(block.genIndex).toBe(0);
    expect(block.gens![1]).toMatchObject({ jobId: "f1", size: { width: 1920, height: 1080 }, fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p", credits: { estimated: 80 } } });
    expect(block.gens![1].versions![0].draft?.replacedBy).toMatchObject({ path: FINAL, jobId: "f1" });
    expect(shot.graphVideoNodes ?? []).toHaveLength(0);
  });

  it("on a sequence canvas: the file moves into the sequence's folder and takes the draft's slot there", () => {
    const seqDraft = "out/sequences/seq1/sequence-draft.mp4";
    const seqOther = "out/sequences/seq1/sequence-other.mp4";
    const seq = createShotSequence("seq1", [{ shotId: "s1", label: "Shot 0100" }, { shotId: "s2", label: "Shot 0200" }], []);
    seq.graph!.graphVideoNodes = [{ id: "vid0", prompt: "", gens: [draftTake(seqDraft), take(seqOther)], genIndex: 1 }];
    const shot = freshShot();
    const p = makeProduction(tempFolder(), [shot, freshShot({ id: "s2", number: "0200" })], [seq]);
    for (const rel of [seqDraft, seqOther]) write(p, rel);
    // The provider wrote the final into the anchor shot's folder.
    write(p, FINAL, "the final");
    mediaFiles.bootstrap(p, [...productionMediaRefs(p), FINAL]);

    const out = landPendingVideo(p, shot, FINAL, finalRec({ kind: "sequence", sequenceId: "seq1", nodeId: "vid0", replacesTake: seqDraft }), { jobId: "f1", select: false });
    expect(out.rel).toMatch(/^out\/sequences\/seq1\/sequence-[a-z0-9]+\.mp4$/);
    expect(out.displaced).toBeNull();
    expect(fs.readFileSync(path.join(p.meta.folder, ...out.rel.split("/")), "utf8")).toBe("the final");
    expect(onDisk(p, FINAL)).toBe(false);
    const node = seq.graph!.graphVideoNodes![0];
    expect(node.gens!.map((g) => g.path)).toEqual([out.rel, seqOther]);
    expect(node.genIndex).toBe(1);
    expect(node.gens![0]).toMatchObject({ jobId: "f1", fromDraft: { jobId: "d1", path: seqDraft, resolution: "1080p" } });
    expect(originalDraftOf(node.gens![0])?.path).toBe(seqDraft);
    expect(onDisk(p, seqDraft)).toBe(true);
    // Nothing on the anchor shot: it only carried the job.
    expect(shot.graphVideoNodes ?? []).toHaveLength(0);
    // And it can be put back there too.
    expect(swapTakeVersion(p, seq.graph!, out.rel, seqDraft)).toBe(true);
    expect(draftTakeIndex(p).get(seqDraft)?.ref).toEqual({ sequenceId: "seq1", nodeId: "vid0", rel: seqDraft });
  });

  it("a draft that was deleted while its upgrade rendered: the paid final still lands, as a take of its own", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(OTHER)], genIndex: 0 }] });
    const p = makeProduction(tempFolder(), [shot]);
    // (An upgrade's receipt from before 2026-12-11 carried the draft's job id.)
    const receipt = { ...finalRec({ kind: "videoNode", nodeId: "vid0", replacesTake: DRAFT }), draftJobId: "d1" };
    const out = landPendingVideo(p, shot, FINAL, receipt, { jobId: "f1", select: false });
    expect(out).toEqual({ rel: FINAL, displaced: null });
    const node = shot.graphVideoNodes![0];
    expect(node.gens!.map((g) => g.path)).toEqual([FINAL, OTHER]);
    expect(node.gens![node.genIndex ?? 0].path).toBe(OTHER);
    expect(node.gens![0]).toMatchObject({ jobId: "f1" });
    expect(node.gens![0].fromDraft).toBeUndefined();
    // It is a full-resolution clip: nothing marks it as a draft.
    expect(takeDraft(node.gens![0])).toBeUndefined();
    expect(draftTakeIndex(p).size).toBe(0);
  });

  it("the shot's files were renamed while the upgrade rendered (a reorder): the draft is found by its job, not by the path written down (review, 2026-12-11)", () => {
    const moved = "boards/0150/video/shot-0150-draft.mp4";
    const shot = freshShot({ number: "0150", graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(OTHER), draftTake(moved, { select: true })], genIndex: 1 }] });
    const p = makeProduction(tempFolder(), [shot]);
    // The receipt still names the draft where it was when the upgrade was sent.
    const out = landPendingVideo(p, shot, FINAL, finalRec({ kind: "videoNode", nodeId: "vid0", replacesTake: DRAFT }), { jobId: "f1", select: true });
    expect(out).toEqual({ rel: FINAL, displaced: null });
    const node = shot.graphVideoNodes![0];
    expect(node.gens!.map((g) => g.path)).toEqual([OTHER, FINAL]);
    expect(node.genIndex).toBe(1);
    expect(node.gens![1]).toMatchObject({ select: true, jobId: "f1", fromDraft: { jobId: "d1", path: moved } });
    expect(originalDraftOf(node.gens![1])?.path).toBe(moved);
    expect(draftTakeIndex(p).size).toBe(0);
  });

  it("a finished upgrade added from the provider's job list (no path written down at all) takes its draft's place too", () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [draftTake()], genIndex: 0 }] });
    const p = makeProduction(tempFolder(), [shot]);
    const out = landPendingVideo(p, shot, FINAL, finalRec({ kind: "videoNode", nodeId: "vid0" }), { jobId: "f1", select: false });
    expect(out).toEqual({ rel: FINAL, displaced: null });
    expect(shot.graphVideoNodes![0].gens!.map((g) => g.path)).toEqual([FINAL]);
    expect(originalDraftOf(shot.graphVideoNodes![0].gens![0])?.path).toBe(DRAFT);
  });
});

// ---- the draft kept under a final is not a file of its own ---------------------------

describe("the draft kept under a final belongs to that take (review, 2026-12-11)", () => {
  const d = "boards/0100/video/shot-0100-d.mp4";
  const f = "boards/0100/video/shot-0100-f.mp4";
  const o = "boards/0100/video/shot-0100-o.mp4";
  /** A node showing an ordinary take, with a second take that was upgraded from a draft. */
  function upgradedBesideAnother(): { p: Production; shot: ProductionShot } {
    const shot = freshShot({
      videoPath: o, graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
      graphVideoNodes: [{ id: "vid0", prompt: "", genIndex: 0, gens: [take(o), draftTake(d)] }],
    });
    const p = makeProduction(tempFolder(), [shot]);
    for (const rel of [d, f, o]) write(p, rel);
    mediaFiles.bootstrap(p, productionMediaRefs(p));
    expect(landDraftFinal(p, shot, d, f, FINAL_INFO)).toBe(true);
    return { p, shot };
  }

  it("Fetch does not take it for a clip that was never recorded", () => {
    const { p, shot } = upgradedBesideAnother();
    expect(refreshShotVideos(p)).toBe(0);
    expect(shot.graphVideoNodes![0].gens!.map((g) => g.path)).toEqual([o, f]);
    expect(originalDraftOf(shot.graphVideoNodes![0].gens![1])?.path).toBe(d);
  });

  it("deleting the take takes its kept draft's file along, so nothing is left behind for Fetch to bring back", () => {
    const { p, shot } = upgradedBesideAnother();
    deleteGeneration(p, shot, f);
    expect(shot.graphVideoNodes![0].gens!.map((g) => g.path)).toEqual([o]);
    expect(onDisk(p, f)).toBe(false);
    expect(onDisk(p, d)).toBe(false);
    expect(refreshShotVideos(p)).toBe(0);
    expect(shot.graphVideoNodes![0].gens!.map((g) => g.path)).toEqual([o]);
  });
});

// ---- a result that arrives after its wait ran out --------------------------------

describe("a late result is recorded as the direct one is (the generation log's check)", () => {
  class WaitRanOut extends Error {}

  function service(shots: ProductionShot[], result: { buf: Buffer; ext: string; draft?: TakeDraft; finalizesDraft?: string }, size: { width: number; height: number }) {
    const root = tempFolder();
    const folder = path.join(root, "production");
    fs.mkdirSync(folder, { recursive: true });
    let saved = makeProduction(folder, shots);
    let queue: Promise<unknown> = Promise.resolve();
    const log = createGenerationLog({ dir: path.join(root, "app-data", "generations") });
    const svc = createGenerationService({
      log,
      loadProduction: (id) => (id === P ? structuredClone(saved) : null),
      enqueueProduction: <T>(_id: string, fn: () => Promise<T>): Promise<T> => {
        const run = queue.then(fn);
        queue = run.catch(() => undefined);
        return run;
      },
      saveJobResult: (p) => void (saved = structuredClone(p)),
      provider: () => ({ recheckPendingImage: async () => null, recheckPendingVideo: async () => result }),
      videoSize: async () => size,
      bill: async () => {},
      emit: () => {},
    });
    const waitRunsOut = async (receipts: JobReceipts<PendingVideoGen>, rec: PendingVideoGen): Promise<void> => {
      await expect(receipts.run(async (onPending) => {
        onPending(rec);
        throw new WaitRanOut("timed out");
      })).rejects.toBeInstanceOf(WaitRanOut);
    };
    return { svc, log, waitRunsOut, shot: (): ProductionShot => saved.scenes[0].shots[0], saved: (): Production => saved };
  }

  it("an upgrade fetched later takes the draft's place on the saved document, with its measured size", async () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(OTHER), draftTake(DRAFT, { select: true })], genIndex: 1 }] });
    const { svc, log, waitRunsOut, shot: now } = service([shot], { buf: Buffer.from("final bytes"), ext: "mp4" }, { width: 1920, height: 1080 });
    const receipts = svc.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0", replacesTake: DRAFT });
    await waitRunsOut(receipts, { historyId: "f1", prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", resolution: "1080p", at: "2026-12-12T09:00:00.000Z", finalizesDraft: "d1", quotedCredits: 80 });
    // While it renders, the log says which draft is being upgraded.
    expect(svc.rendering(P, undefined, "video").map((r) => (r.receipt as PendingVideoGen).finalizesDraft)).toEqual(["d1"]);

    expect(await svc.check(P, log.byJobId(P, "f1")!.id)).toBe("landed");
    const node = now().graphVideoNodes![0];
    expect(node.genIndex).toBe(1);
    expect(node.gens!.map((g) => g.path)).toEqual([OTHER, expect.stringMatching(/^boards\/0100\/video\/.+\.mp4$/)]);
    const final = node.gens![1];
    expect(final).toMatchObject({
      jobId: "f1", select: true, size: { width: 1920, height: 1080 },
      fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p", credits: { estimated: 80 } },
    });
    expect(originalDraftOf(final)?.draft?.replacedBy).toMatchObject({ path: final.path, jobId: "f1", resolution: "1080p" });
    expect(svc.rendering(P, undefined, "video")).toEqual([]);
    expect(log.byJobId(P, "f1")).toMatchObject({ state: "landed", path: final.path });
    // Asked again, it lands nothing twice.
    expect(await svc.check(P, log.byJobId(P, "f1")!.id)).toBe("landed");
    expect(now().graphVideoNodes![0].gens).toHaveLength(2);
  });

  it("a draft fetched later is a draft, with what was sent and how large it is", async () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [], genIndex: 0 }] });
    const { svc, log, waitRunsOut, shot: now, saved } = service([shot], { buf: Buffer.from("draft bytes"), ext: "mp4", draft: draftData() }, { width: 854, height: 480 });
    await waitRunsOut(svc.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), { historyId: "d1", prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", resolution: "480p", at: MADE, draftJobId: "d1" });
    expect(await svc.check(P, log.byJobId(P, "d1")!.id)).toBe("landed");
    const got = now().graphVideoNodes![0].gens![0];
    expect(got).toMatchObject({ jobId: "d1", size: { width: 854, height: 480 }, draft: draftData() });
    expect(draftTakeIndex(saved()).get(got.path)?.draft.jobId).toBe("d1");
  });

  it("an upgrade Cascade has no receipt for (added from the provider's list): the provider's record names its draft, and it takes that draft's place (review, 2026-12-11)", async () => {
    const shot = freshShot({ graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(OTHER), draftTake(DRAFT, { select: true })], genIndex: 1 }] });
    const { svc, log, waitRunsOut, shot: now } = service([shot], { buf: Buffer.from("final bytes"), ext: "mp4", finalizesDraft: "d1" }, { width: 1920, height: 1080 });
    // The row knows the node, not the draft: no `replacesTake`, no `finalizesDraft`.
    await waitRunsOut(svc.videoReceipts(P, "s1", { kind: "videoNode", nodeId: "vid0" }), { historyId: "f1", prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", resolution: "1080p", at: "2026-12-12T09:00:00.000Z" });
    expect(await svc.check(P, log.byJobId(P, "f1")!.id)).toBe("landed");
    const node = now().graphVideoNodes![0];
    expect(node.gens).toHaveLength(2);
    expect(node.genIndex).toBe(1);
    expect(node.gens![1]).toMatchObject({ jobId: "f1", select: true, size: { width: 1920, height: 1080 }, fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p" } });
    expect(originalDraftOf(node.gens![1])?.path).toBe(DRAFT);
  });
});
