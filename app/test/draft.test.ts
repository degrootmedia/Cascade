import { describe, it, expect } from "vitest";
import type { GraphGenItem, Production, ProductionShot, TakeDraft } from "../src/shared/ipc.js";
import {
  DRAFT_UPGRADE_WINDOW_MS, buildFromDraftArgs, cliVersionAtLeast, draftCountdown, draftExpiresAt,
  draftSubmissionFromArgs, draftSubmissionFromRecord, draftTakeIndex, draftsInExport, finalOfDraft,
  finalizeResolutions, matchDraftUploads, originalDraftOf, regenerateResolutions, resolutionLabel,
  sizeName, submitsAsDraft, takeDraft, exportDraftWarning, upgradedTakeIndex,
} from "../src/shared/draft.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SEEDANCE = "higgsfield-cli:seedance_2_5";

describe("the draft rule", () => {
  it("makes a draft of Seedance 2.5 on the Higgsfield CLI at 480p, and of nothing else", () => {
    expect(submitsAsDraft(SEEDANCE, "480p")).toBe(true);
    expect(submitsAsDraft(SEEDANCE, " 480P ")).toBe(true);
    expect(submitsAsDraft(SEEDANCE, "720p")).toBe(false);
    expect(submitsAsDraft(SEEDANCE, "")).toBe(false);
    expect(submitsAsDraft(SEEDANCE, undefined)).toBe(false);
    expect(submitsAsDraft("higgsfield-cli:seedance_2_0", "480p")).toBe(false);
    expect(submitsAsDraft("openart:seedance_2.5", "480p")).toBe(false);
    expect(submitsAsDraft("seedance_2_5", "480p")).toBe(false);
    expect(submitsAsDraft("auto", "480p")).toBe(false);
  });

  it("calls that choice 480p Draft in a picker", () => {
    expect(resolutionLabel(SEEDANCE, "480p")).toBe("480p Draft");
    expect(resolutionLabel(SEEDANCE, "1080p")).toBe("1080p");
    expect(resolutionLabel("higgsfield-cli:magi_2", "480p")).toBe("480p");
  });

  it("finalizes only at proven resolutions the model lists; the rest are new takes", () => {
    const listed = ["480p", "720p", "1080p", "4k"];
    const finals = finalizeResolutions(listed);
    expect(finals).toEqual(["1080p", "4k"]);
    // 4K is offered only where the model lists it.
    expect(finalizeResolutions(["480p", "720p", "1080p"])).toEqual(["1080p"]);
    expect(finalizeResolutions(["480p", "720p"])).toEqual([]);
    const others = regenerateResolutions(listed, false);
    expect(others).toEqual(["720p"]);
    // Past the window nothing can be finalized: every other resolution is a new take.
    expect(regenerateResolutions(listed, true)).toEqual(["720p", "1080p", "4k"]);
  });

  it("names a measured size", () => {
    expect(sizeName({ width: 854, height: 480 })).toBe("480p");
    expect(sizeName({ width: 1920, height: 1080 })).toBe("1080p");
    expect(sizeName({ width: 1080, height: 1920 })).toBe("1080p");
    expect(sizeName({ width: 3840, height: 2160 })).toBe("4K");
    expect(sizeName(undefined)).toBeUndefined();
  });
});

describe("the upgrade window", () => {
  const made = "2026-12-11T14:46:15.164Z";
  const end = Date.parse(made) + DRAFT_UPGRADE_WINDOW_MS;

  it("ends seven days after the provider made the job, or when the provider says", () => {
    expect(draftExpiresAt(made)).toBe("2026-12-18T14:46:15.164Z");
    expect(draftExpiresAt(made, "2026-12-15T00:00:00Z")).toBe("2026-12-15T00:00:00.000Z");
    expect(draftExpiresAt(made, "not a date")).toBe("2026-12-18T14:46:15.164Z");
  });

  it("counts whole days while more than a day is left", () => {
    const c = draftCountdown(draftExpiresAt(made), end - (6 * DAY + 4 * HOUR));
    expect(c).toMatchObject({ expired: false, label: "6d left", short: "6d", detail: "Expires in 6d 4h" });
    expect(c.tooltip).toBe("480p draft — 6 days left to upgrade.");
    expect(draftCountdown(draftExpiresAt(made), end - (DAY + 1)).label).toBe("1d left");
    expect(draftCountdown(draftExpiresAt(made), end - (DAY + 1)).tooltip).toBe("480p draft — 1 day left to upgrade.");
    expect(draftCountdown(draftExpiresAt(made), Date.parse(made)).label).toBe("7d left");
  });

  it("counts hours in the last day, and never shows 0h", () => {
    expect(draftCountdown(draftExpiresAt(made), end - DAY).label).toBe("24h left");
    const seven = draftCountdown(draftExpiresAt(made), end - (6 * HOUR + 30 * 60_000));
    expect(seven).toMatchObject({ expired: false, label: "7h left", short: "7h", detail: "Expires in 6h 30m" });
    expect(seven.tooltip).toBe("480p draft — 7 hours left to upgrade.");
    const last = draftCountdown(draftExpiresAt(made), end - 5 * 60_000);
    expect(last).toMatchObject({ label: "1h left", detail: "Expires in 5 min" });
    expect(last.tooltip).toBe("480p draft — 1 hour left to upgrade.");
  });

  it("says so once the window has ended", () => {
    for (const now of [end, end + 1, end + 30 * DAY]) {
      expect(draftCountdown(draftExpiresAt(made), now)).toMatchObject({ expired: true, label: "Upgrade expired", short: "expired" });
    }
    expect(draftCountdown("garbage", Date.now()).expired).toBe(true);
  });
});

describe("what an upgrade sends", () => {
  const sent = [
    "seedance_2_5", "--prompt", "@image1 the boat drifts left", "--image-references", "C:/tmp/ref-1.png",
    "--video-references", "C:/tmp/ref-2.mp4", "--generate_audio", "false", "--mode", "omni_reference",
    "--duration", "5", "--resolution", "480p", "--draft", "true", "--aspect_ratio", "16:9",
  ];

  it("keeps every flag as sent and the references by their flag, without the local files", () => {
    const sub = draftSubmissionFromArgs(sent)!;
    expect(sub.model).toBe("seedance_2_5");
    expect(sub.args).toEqual([
      "--prompt", "@image1 the boat drifts left", "--generate_audio", "false", "--mode", "omni_reference",
      "--duration", "5", "--resolution", "480p", "--draft", "true", "--aspect_ratio", "16:9",
    ]);
    expect(sub.media).toEqual([{ flag: "--image-references" }, { flag: "--video-references" }]);
    expect(JSON.stringify(sub)).not.toContain("C:/tmp");
  });

  it("refuses arguments that are not flag and value pairs", () => {
    expect(draftSubmissionFromArgs(["seedance_2_5", "--prompt"])).toBeNull();
    expect(draftSubmissionFromArgs(["seedance_2_5", "prompt", "x"])).toBeNull();
    expect(draftSubmissionFromArgs([])).toBeNull();
  });

  it("builds the upgrade: the same request, no draft flag, the final resolution, the draft named, the uploads by id", () => {
    const sub = draftSubmissionFromArgs(sent)!;
    const media = matchDraftUploads(sub.media, [{ role: "image", id: "up-img" }, { role: "video", id: "up-vid" }])!;
    const args = buildFromDraftArgs({ ...sub, media }, { resolution: "1080p", draftJobId: "draft-1" });
    expect(args).toEqual([
      "seedance_2_5", "--prompt", "@image1 the boat drifts left", "--generate_audio", "false", "--mode", "omni_reference",
      "--duration", "5", "--resolution", "1080p", "--aspect_ratio", "16:9", "--draft_job_id", "draft-1",
      "--image-references", "up-img", "--video-references", "up-vid",
    ]);
    expect(args).not.toContain("--draft");
  });

  it("builds a new take at another resolution: no draft flag and no draft named", () => {
    const sub = draftSubmissionFromArgs(["seedance_2_5", "--prompt", "a boat", "--mode", "t2v", "--resolution", "480p", "--draft", "true"])!;
    const args = buildFromDraftArgs(sub, { resolution: "720p" });
    expect(args).toEqual(["seedance_2_5", "--prompt", "a boat", "--mode", "t2v", "--resolution", "720p"]);
  });

  it("adds the resolution when the draft was sent without one, and drops either spelling of the draft flags", () => {
    const args = buildFromDraftArgs(
      { model: "seedance_2_5", args: ["--prompt", "a boat", "--draft-job-id", "old", "--draft", "true"], media: [] },
      { resolution: "1080p", draftJobId: "d" },
    );
    expect(args).toEqual(["seedance_2_5", "--prompt", "a boat", "--resolution", "1080p", "--draft_job_id", "d"]);
  });

  it("does not build a request with a reference it has no upload for", () => {
    const sub = draftSubmissionFromArgs(sent)!;
    expect(() => buildFromDraftArgs(sub, { resolution: "1080p", draftJobId: "d" })).toThrow(/no upload/i);
  });

  it("gives each reference the upload of its own kind, in order", () => {
    const media = [{ flag: "--video-references" }, { flag: "--image-references" }, { flag: "--image-references" }];
    const uploads = [{ role: "image", id: "i1" }, { role: "video", id: "v1" }, { role: "image", id: "i2" }];
    expect(matchDraftUploads(media, uploads)).toEqual([
      { flag: "--video-references", uploadId: "v1" },
      { flag: "--image-references", uploadId: "i1" },
      { flag: "--image-references", uploadId: "i2" },
    ]);
    expect(matchDraftUploads([{ flag: "--start-image" }, { flag: "--end-image" }], [{ role: "start_image", id: "s" }, { role: "end_image", id: "e" }]))
      .toEqual([{ flag: "--start-image", uploadId: "s" }, { flag: "--end-image", uploadId: "e" }]);
    // A role Cascade does not know still lands, in order.
    expect(matchDraftUploads([{ flag: "--start-image" }, { flag: "--end-image" }], [{ role: "image", id: "a" }, { role: "image", id: "b" }]))
      .toEqual([{ flag: "--start-image", uploadId: "a" }, { flag: "--end-image", uploadId: "b" }]);
  });

  it("does not guess when the provider holds another number of uploads", () => {
    expect(matchDraftUploads([{ flag: "--image-references" }], [])).toBeNull();
    expect(matchDraftUploads([], [{ role: "image", id: "x" }])).toBeNull();
    expect(matchDraftUploads([], [])).toEqual([]);
  });

  it("rebuilds a request from the provider's record when there is no copy", () => {
    const sub = draftSubmissionFromRecord("seedance_2_5", { prompt: "a boat", duration: 5, aspect_ratio: "16:9", generate_audio: true, width: 854 }, [{ role: "image", id: "i1" }])!;
    expect(sub.args).toEqual(["--prompt", "a boat", "--mode", "omni_reference", "--duration", "5", "--aspect_ratio", "16:9", "--generate_audio", "true"]);
    expect(sub.media).toEqual([{ flag: "--image-references", uploadId: "i1" }]);
    expect(draftSubmissionFromRecord("seedance_2_5", {}, [])).toBeNull();
  });

  it("reads a CLI version line", () => {
    expect(cliVersionAtLeast("higgsfield 1.2.3 (4cdfcbd) built 2026-10-22T12:47:35Z", "1.2.3")).toBe(true);
    expect(cliVersionAtLeast("higgsfield 1.1.25 (b56caad) built 2026-09-14", "1.2.3")).toBe(false);
    expect(cliVersionAtLeast("higgsfield 1.10.0", "1.2.3")).toBe(true);
    expect(cliVersionAtLeast("higgsfield 2.0.0", "1.2.3")).toBe(true);
    expect(cliVersionAtLeast("higgsfield 1.2.2", "1.2.3")).toBe(false);
    expect(cliVersionAtLeast("", "1.2.3")).toBe(false);
    expect(cliVersionAtLeast(undefined, "1.2.3")).toBe(false);
  });
});

describe("where the drafts are", () => {
  const draft = (jobId: string, extra: Partial<TakeDraft> = {}): TakeDraft => ({
    provider: "higgsfield-cli", jobId, createdAt: "2026-12-11T10:00:00.000Z", expiresAt: "2026-12-18T10:00:00.000Z", ...extra,
  });
  const take = (path: string, extra: Partial<GraphGenItem> = {}): GraphGenItem => ({ path, prompt: "p", model: SEEDANCE, at: "2026-12-11T10:05:00.000Z", ...extra });
  const shot = (id: string, number: string, extra: Partial<ProductionShot>): ProductionShot => ({ id, number, ...extra } as ProductionShot);

  const original = take("boards/0100/video/draft.mp4", { draft: draft("d-done", { replacedBy: { path: "boards/0100/video/final.mp4", resolution: "1080p", at: "x" } }) });
  const final = take("boards/0100/video/final.mp4", { fromDraft: { jobId: "d-done", path: original.path, resolution: "1080p" }, versions: [original] });
  const p = {
    meta: { id: "prod" },
    scenes: [{
      shots: [
        shot("s1", "0100", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [final, take("boards/0100/video/plain.mp4")], genIndex: 0 }] }),
        shot("s2", "0200", {
          graphVideoNodes: [{ id: "vid1", prompt: "", gens: [take("boards/0200/video/a.mp4", { draft: draft("d-a"), select: true }), take("boards/0200/video/old.mp4", { draftJobId: "d-old" })] }],
          graphTweenBlocks: [{ id: "b1", startRefId: "", endRefId: "", prompt: "", startSec: 0, durationSec: 2, gens: [take("boards/0200/video/t.mp4", { draft: draft("d-t") })] }],
        }),
      ],
    }],
    shotSequences: [{ id: "seq1", name: "Opening", shotIds: ["s1"], graph: shot("seq1", "Opening", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("out/sequences/seq1/s.mp4", { draft: draft("d-s") })] }] }) }],
  } as unknown as Production;

  it("reads a draft from the take, old marking included", () => {
    expect(takeDraft(take("x"))).toBeUndefined();
    expect(takeDraft(take("x", { draft: draft("d") }))?.jobId).toBe("d");
    const old = takeDraft(take("x", { draftJobId: "d-old" }))!;
    expect(old.jobId).toBe("d-old");
    expect(old.createdAt).toBe("2026-12-11T10:05:00.000Z");
    expect(old.expiresAt).toBe("2026-12-18T10:05:00.000Z");
    expect(old.submitted).toBeUndefined();
  });

  it("finds every take that is a draft now, and names where it lives", () => {
    const index = draftTakeIndex(p);
    expect([...index.keys()].sort()).toEqual([
      "boards/0200/video/a.mp4", "boards/0200/video/old.mp4", "boards/0200/video/t.mp4", "out/sequences/seq1/s.mp4",
    ]);
    expect(index.get("boards/0200/video/a.mp4")).toMatchObject({ ref: { shotId: "s2", nodeId: "vid1", rel: "boards/0200/video/a.mp4" }, where: "Shot 0200" });
    expect(index.get("boards/0200/video/t.mp4")?.ref).toEqual({ shotId: "s2", blockId: "b1", rel: "boards/0200/video/t.mp4" });
    expect(index.get("out/sequences/seq1/s.mp4")).toMatchObject({ ref: { sequenceId: "seq1", nodeId: "vid0" }, where: "Opening" });
  });

  it("does not count a final, or the draft kept under it, as a draft", () => {
    const index = draftTakeIndex(p);
    expect(index.has(final.path)).toBe(false);
    expect(index.has(original.path)).toBe(false);
    expect(originalDraftOf(final)).toBe(original);
    expect(originalDraftOf(take("x"))).toBeUndefined();
  });

  it("finds the final under a draft that was put back", () => {
    const restored = take(original.path, { draft: original.draft, versions: [take(final.path, { fromDraft: final.fromDraft })] });
    expect(finalOfDraft(restored)?.path).toBe(final.path);
    expect(finalOfDraft(take("x", { draft: draft("d") }))).toBeUndefined();
  });

  it("lists the drafts an export would carry: timeline clips and selects, each once", () => {
    const withTimeline = {
      ...p,
      media: [{ id: "m-t", path: "boards/0200/video/t.mp4", kind: "video", origin: "generated", state: "present" }],
      timeline: {
        version: 1, tracks: [],
        clips: [
          { id: "c1", srcRel: final.path },
          { id: "c2", mediaId: "m-t", srcRel: "boards/0200/video/stale-name.mp4" },
          { id: "c3", srcRel: "boards/0200/video/t.mp4" },
        ],
      },
    } as unknown as Production;
    const hits = draftsInExport(withTimeline);
    // The in-betweener draft through its media id (once). The select is on a
    // shot the timeline does not hold, so the export does not carry it.
    expect(hits.map((h) => h.item.path)).toEqual(["boards/0200/video/t.mp4"]);
  });

  it("counts what the export really ships (review, 2026-12-11): a shot's selects when the shot is on the timeline, an in-between shot's block takes", () => {
    const timeline = (clips: unknown[]): Production => ({ ...p, timeline: { version: 1, tracks: [], clips } } as unknown as Production);
    // Shot 0200 on the timeline with an ordinary clip: its select ships beside it.
    expect(draftsInExport(timeline([{ id: "c1", shotId: "s2", srcRel: "boards/0200/video/plain.mp4" }])).map((h) => h.item.path))
      .toEqual(["boards/0200/video/a.mp4"]);
    // A select on a sequence canvas or an in-between block is not exported.
    const elsewhere = {
      ...p,
      scenes: [{ shots: [shot("s2", "0200", { graphTweenBlocks: [{ id: "b1", startRefId: "", endRefId: "", prompt: "", startSec: 0, durationSec: 2, gens: [take("boards/0200/video/plain-block.mp4"), take("boards/0200/video/t.mp4", { draft: draft("d-t"), select: true })], genIndex: 0 }] })] }],
      shotSequences: [{ id: "seq1", name: "Opening", shotIds: ["s2"], graph: shot("seq1", "Opening", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("out/sequences/seq1/s.mp4", { draft: draft("d-s"), select: true })] }] }) }],
      timeline: { version: 1, tracks: [], clips: [{ id: "c1", shotId: "s2", srcRel: "boards/0200/video/plain.mp4" }] },
    } as unknown as Production;
    expect(draftsInExport(elsewhere)).toEqual([]);
    // A shot whose output is the in-betweener ships each block's selected
    // take, whatever file its strip names (the stitched preview).
    const tween = {
      ...p,
      scenes: [{ shots: [shot("s2", "0200", {
        graphOutputSource: "tween",
        graphTweenOutput: "boards/0200/video/stitched.mp4",
        graphVideoNodes: [{ id: "vid1", prompt: "", gens: [take("boards/0200/video/a.mp4", { draft: draft("d-a"), select: true })] }],
        graphTweenBlocks: [
          { id: "b1", startRefId: "", endRefId: "", prompt: "", startSec: 0, durationSec: 2, gens: [take("boards/0200/video/t1.mp4", { draft: draft("d-t1") }), take("boards/0200/video/t1-old.mp4", { draft: draft("d-t1-old") })], genIndex: 0 },
          { id: "b2", startRefId: "", endRefId: "", prompt: "", startSec: 2, durationSec: 2, gens: [take("boards/0200/video/t2-plain.mp4"), take("boards/0200/video/t2.mp4", { draft: draft("d-t2") })], genIndex: 0 },
        ],
      })] }],
      shotSequences: [],
      timeline: { version: 1, tracks: [], clips: [{ id: "c1", shotId: "s2", srcRel: "boards/0200/video/stitched.mp4" }] },
    } as unknown as Production;
    // Block 1's selected take is a draft; block 2's is not; the shot's select
    // does not ship with an in-between shot.
    expect(draftsInExport(tween).map((h) => h.item.path)).toEqual(["boards/0200/video/t1.mp4"]);
  });

  it("finds every final that still has its original draft under it", () => {
    const index = upgradedTakeIndex(p);
    expect([...index.keys()]).toEqual([final.path]);
    expect(index.get(final.path)).toMatchObject({ original: { path: original.path }, ref: { shotId: "s1", nodeId: "vid0", rel: final.path }, where: "Shot 0100" });
    // A final whose draft is no longer kept, and a draft that was put back, are not in it.
    const loose = { ...p, scenes: [{ shots: [shot("s1", "0100", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take(final.path, { fromDraft: final.fromDraft })] }] })] }], shotSequences: [] } as unknown as Production;
    expect(upgradedTakeIndex(loose).size).toBe(0);
  });

  it("says in one sentence what an export carries: how many drafts, which can be upgraded and for how long, which cannot", () => {
    const withTimeline = (clips: unknown[]): Production => ({ ...p, timeline: { version: 1, tracks: [], clips } } as unknown as Production);
    const all = withTimeline([{ id: "c1", shotId: "s2", srcRel: "boards/0200/video/t.mp4" }, { id: "c2", srcRel: "out/sequences/seq1/s.mp4" }]);
    // 2026-12-12 10:00: six days left on each.
    expect(exportDraftWarning(all, Date.parse("2026-12-12T10:00:00.000Z"))).toBe(
      "3 clips in this export are 480p drafts. Can still be upgraded: Shot 0200 (6d left), Opening (6d left), Shot 0200 (6d left). Upgrade them in Cascade before delivering, or deliver knowing these clips are 480p."
    );
    // After the window: said apart, and not as something that can be upgraded.
    const one = { ...withTimeline([{ id: "c1", srcRel: "boards/0200/video/t.mp4" }]), scenes: [{ shots: [shot("s2", "0200", { graphTweenBlocks: [{ id: "b1", startRefId: "", endRefId: "", prompt: "", startSec: 0, durationSec: 2, gens: [take("boards/0200/video/t.mp4", { draft: draft("d-t") })] }] })] }], shotSequences: [] } as unknown as Production;
    expect(exportDraftWarning(one, Date.parse("2026-12-19T00:00:00.000Z"))).toBe(
      "1 clip in this export is a 480p draft. Upgrade expired, only a new take can raise the resolution: Shot 0200. Upgrade them in Cascade before delivering, or deliver knowing these clips are 480p."
    );
    // No drafts (a final and an ordinary take), no sentence.
    const none = { ...p, scenes: [{ shots: [p.scenes[0].shots[0]] }], shotSequences: [], timeline: { version: 1, tracks: [], clips: [{ id: "c1", srcRel: final.path }, { id: "c2", srcRel: "boards/0100/video/plain.mp4" }] } } as unknown as Production;
    expect(exportDraftWarning(none, Date.parse("2026-12-12T10:00:00.000Z"))).toBe("");
  });
});
