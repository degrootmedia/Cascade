/**
 * Find lost generations (main side): the way back to a job Cascade has no
 * record of.
 * - `parseHiggsfieldJobList` against a trimmed copy of the live `generate
 *   list` replies (test/fixtures/higgsfield-generate-list.json; its
 *   `handMade` part is marked as such);
 * - `matchLostGenerations` / `findLostGenerations`: what a production does
 *   not have, and a provider that cannot be asked;
 * - `GenerationService.track`: the row a found job gets;
 * - one found job taken all the way through `check`: it lands on its node
 *   with its job id and is billed once.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { GenerationRow, PendingVideoGen, Production, ProductionScene, ProductionShot, ProviderJobListing } from "../src/shared/ipc.js";

// pipeline.ts imports scripting.ts; the tests never call its helpers and its
// dynamic pdf-parse import doesn't resolve under Vitest: mock it away.
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { HiggsfieldCliProvider, parseHiggsfieldJobList, type CliRun } from "../src/main/providers/higgsfield-cli.js";
import { createGenerationLog, type GenerationLog } from "../src/main/generation-log.js";
import { createGenerationService, type GenerationService } from "../src/main/generations.js";
import {
  ALREADY_IN_PROJECT,
  LOST_LIST_DEFAULT,
  LOST_LIST_MAX,
  LOST_THUMB_MAX_BYTES,
  createLostThumbs,
  findLostGenerations,
  foundJobToTrack,
  matchLostGenerations,
  noJobListReason,
  trackFoundJob,
} from "../src/main/lost-generations.js";

interface ListFixture {
  image: unknown[];
  video: unknown[];
  handMade: { image: unknown[]; video: unknown[]; malformed: unknown[] };
}
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "higgsfield-generate-list.json"), "utf8")) as ListFixture;
/** What the CLI prints for a list: the array, indented. */
const reply = (jobs: unknown[]): string => JSON.stringify(jobs, null, 2);

function makeShot(number: string, overrides: Partial<ProductionShot> = {}): ProductionShot {
  return { id: `shot-${number}`, number, audio: "", visual: `Visual ${number}`, ...overrides };
}

function makeProduction(folder: string, shots: ProductionShot[]): Production {
  return {
    meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: shots.map((shot): ProductionScene => ({ number: 1, title: "S1", shots: [shot] })),
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  };
}

const tmp = (name: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-${name}-`));

function listing(jobId: string, over: Partial<ProviderJobListing> = {}): ProviderJobListing {
  return {
    jobId,
    media: "image",
    status: "finished",
    createdAt: "2026-12-10T12:00:00.000Z",
    prompt: `prompt of ${jobId}`,
    model: "higgsfield-cli:nano_banana_3",
    url: `https://cdn.example/${jobId}.png`,
    ...over,
  };
}

function row(id: string, jobId: string, state: GenerationRow["state"], over: Partial<GenerationRow> = {}): GenerationRow {
  return {
    id,
    shotId: "shot-0100",
    state,
    at: "2026-12-10T12:00:00.000Z",
    media: "image",
    receipt: { historyId: jobId, prompt: "p", model: "higgsfield-cli:nano_banana_3", at: "2026-12-10T12:00:00.000Z" },
    ...over,
  } as GenerationRow;
}

describe("parseHiggsfieldJobList (the live `generate list` reply)", () => {
  it("reads the picture list: id, time, model, prompt, settings, the result and its small preview", () => {
    const jobs = parseHiggsfieldJobList(reply(fixture.image), "image");
    expect(jobs?.map((j) => j.jobId)).toEqual([
      "3e2527c3-2322-4384-ab4b-c510622092a4",
      "bc8960e7-2b92-49be-b304-ee5cf4c6b5ed",
      "fb32b3b6-aa94-48c9-9201-681e280eac11",
    ]);
    expect(jobs?.[0]).toEqual({
      jobId: "3e2527c3-2322-4384-ab4b-c510622092a4",
      media: "image",
      status: "finished",
      createdAt: "2026-12-10T15:01:34.617Z",
      prompt: "Style: Outdoor midwest Photorealistic cinematic realism (shortened).\n\nA closeup, head and shoulders shot of \nTruck Driver (reference image 1) (shortened)",
      model: "higgsfield-cli:nano_banana_3",
      modelName: "Nano Banana 3",
      url: "https://d8j0ntlcm91z4.cloudfront.net/user_ANON/hf_20261210_150134_3e2527c3-2322-4384-ab4b-c510622092a4.8a00fb72.png",
      thumbUrl: "https://d8j0ntlcm91z4.cloudfront.net/user_ANON/hf_20261210_150134_3e2527c3-2322-4384-ab4b-c510622092a4_min.a9ba27b8.webp",
      resolution: "2k",
      aspectRatio: "16:9",
    });
    expect(jobs?.[2].resolution).toBe("4k");
    expect(jobs?.every((j) => j.status === "finished" && j.media === "image")).toBe(true);
  });

  it("reads the video list: the clip, its thumbnail, its length, and a time with five decimals", () => {
    const jobs = parseHiggsfieldJobList(reply(fixture.video), "video");
    expect(jobs).toHaveLength(3);
    expect(jobs?.[0]).toMatchObject({
      jobId: "b1c7d5d9-7445-499b-91d9-710b35af8229",
      media: "video",
      status: "finished",
      createdAt: "2026-12-10T18:59:10.425Z",
      model: "higgsfield-cli:magi_2",
      modelName: "MAGI-2",
      url: "https://d8j0ntlcm91z4.cloudfront.net/user_ANON/hf_20261210_185910_b1c7d5d9-7445-499b-91d9-710b35af8229.mp4",
      thumbUrl: "https://cdn.higgsfield.ai/user_ANON/hf_20261210_185910_b1c7d5d9-7445-499b-91d9-710b35af8229_thumbnail.webp",
      resolution: "1080p",
      aspectRatio: "16:9",
      durationSec: 6,
    });
    expect(jobs?.[1].model).toBe("higgsfield-cli:happy_wan");
    expect(jobs?.[2].createdAt).toBe("2026-12-10T17:53:39.064Z");
  });

  it("never takes an uploaded input's address for the result", () => {
    const all = [
      ...(parseHiggsfieldJobList(reply([...fixture.image, ...fixture.handMade.image, ...fixture.handMade.malformed]), "image") ?? []),
      ...(parseHiggsfieldJobList(reply([...fixture.video, ...fixture.handMade.video]), "video") ?? []),
    ];
    expect(all.length).toBeGreaterThan(6);
    for (const job of all) {
      expect(job.url ?? "").not.toContain("input-");
      expect(job.thumbUrl ?? "").not.toContain("input-");
    }
  });

  it("tells finished, rendering and failed apart by the status word (hand-made entries)", () => {
    const pictures = parseHiggsfieldJobList(reply(fixture.handMade.image), "image");
    expect(pictures?.map((j) => [j.jobId.slice(-1), j.status])).toEqual([["1", "rendering"], ["2", "rendering"], ["3", "failed"]]);
    const videos = parseHiggsfieldJobList(reply(fixture.handMade.video), "video");
    expect(videos?.map((j) => [j.jobId.slice(-1), j.status])).toEqual([["4", "rendering"], ["5", "failed"]]);
    // A job that is not finished has no result to show.
    expect([...(pictures ?? []), ...(videos ?? [])].every((j) => j.url === undefined && j.thumbUrl === undefined)).toBe(true);
    // A length given as text ("8") is read as a number.
    expect(videos?.[0].durationSec).toBe(8);
  });

  it("leaves a malformed entry out and keeps the rest of the list", () => {
    const jobs = parseHiggsfieldJobList(reply([fixture.image[0], ...fixture.handMade.malformed, fixture.image[1]]), "image");
    expect(jobs?.map((j) => j.jobId)).toEqual([
      "3e2527c3-2322-4384-ab4b-c510622092a4",
      // `params` was not an object: the job is still listed, with no prompt.
      "00000000-0000-4000-8000-00000000000e",
      "bc8960e7-2b92-49be-b304-ee5cf4c6b5ed",
    ]);
    expect(jobs?.[1]).toMatchObject({ prompt: "", status: "finished", model: "higgsfield-cli:nano_banana_3" });
    // No id, no job type, an unreadable time, an unknown status word, and a
    // finished job with no result address: each one is left out.
    for (const gone of ["0a", "0b", "0c", "0d"]) expect(jobs?.some((j) => j.jobId.endsWith(gone))).toBe(false);
  });

  it("lists a job once when the reply repeats it", () => {
    expect(parseHiggsfieldJobList(reply([fixture.image[0], fixture.image[0]]), "image")).toHaveLength(1);
  });

  it("answers null for a reply that is no list, and an empty list for an empty list", () => {
    expect(parseHiggsfieldJobList("", "image")).toBeNull();
    expect(parseHiggsfieldJobList("Something went wrong", "image")).toBeNull();
    expect(parseHiggsfieldJobList(JSON.stringify({ error: "unauthorized" }), "image")).toBeNull();
    expect(parseHiggsfieldJobList("[]", "image")).toEqual([]);
    // A list inside an envelope is read too.
    expect(parseHiggsfieldJobList(JSON.stringify({ items: fixture.video }), "video")).toHaveLength(3);
  });
});

describe("HiggsfieldCliProvider.listRecentJobs", () => {
  function provider(answer: (args: string[]) => { code: number; stdout: string; stderr?: string }) {
    const calls: string[][] = [];
    const run: CliRun = async (args) => {
      calls.push(args);
      const a = answer(args);
      return { code: a.code, stdout: a.stdout, stderr: a.stderr ?? "" };
    };
    return { provider: new HiggsfieldCliProvider({ binary: () => "higgsfield", run }), calls };
  }

  it("asks the CLI's own list, one media kind and a page size, and nothing else", async () => {
    const { provider: p, calls } = provider((args) => ({ code: 0, stdout: reply(args.includes("--video") ? fixture.video : fixture.image) }));
    const videos = await p.listRecentJobs({ media: "video", limit: 12 });
    expect(calls).toEqual([["generate", "list", "--video", "--size", "12", "--json", "--no-color"]]);
    expect(videos.map((j) => j.media)).toEqual(["video", "video", "video"]);
    const pictures = await p.listRecentJobs({ media: "image", limit: 5000 });
    expect(calls[1]).toEqual(["generate", "list", "--image", "--size", "200", "--json", "--no-color"]);
    expect(pictures).toHaveLength(3);
    await p.listRecentJobs({ media: "image", limit: 0 });
    expect(calls[2]).toContain("20");
    // Only the read-only list was ever run.
    expect(calls.every((c) => c[0] === "generate" && c[1] === "list")).toBe(true);
  });

  it("throws the CLI's words when the list cannot be read", async () => {
    const { provider: p } = provider(() => ({ code: 1, stdout: "", stderr: "Error: not authenticated" }));
    await expect(p.listRecentJobs({ media: "image", limit: 10 })).rejects.toThrow(/higgsfield generate list failed: Error: not authenticated.*Sign in/);
  });

  it("throws when the reply is no list, instead of reporting no jobs", async () => {
    const { provider: p } = provider(() => ({ code: 0, stdout: "upgrade available\n" }));
    await expect(p.listRecentJobs({ media: "image", limit: 10 })).rejects.toThrow(/could not be read/);
  });

  it("says the CLI is not installed when there is no binary", async () => {
    const p = new HiggsfieldCliProvider({ binary: () => null });
    await expect(p.listRecentJobs({ media: "image", limit: 10 })).rejects.toThrow(/isn't installed/);
  });
});

describe("matchLostGenerations", () => {
  const take = (jobId: string | undefined, name: string) => ({ path: `boards/0100/${name}`, prompt: "p", model: "m", at: "2026-12-10T12:30:00.000Z", ...(jobId ? { jobId } : {}) });

  it("leaves out a job a take anywhere in the production was made by", () => {
    const shot = makeShot("0100", {
      graphImageGens: [take("job-image-node", "a.jpg"), take(undefined, "old.jpg")],
      graphEditNodes: [{ id: "edit0", prompt: "", gens: [take("job-edit-node", "e.jpg")] }],
      graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("job-video-node", "v.mp4")] }],
      graphUpscale: { gens: [take("job-upscale", "u.jpg")] },
      graphTweenBlocks: [{ id: "tw0", startRefId: "a", endRefId: "b", prompt: "", startSec: 0, durationSec: 3, gens: [take("job-tween", "t.mp4")] }],
    });
    const p = makeProduction("unused", [shot]);
    p.shotSequences = [{ id: "seq1", name: "Sequence 01", shotIds: [shot.id], graph: makeShot("Sequence 01", { id: "seq1", graphVideoNodes: [{ id: "vid0", prompt: "", gens: [take("job-sequence", "s.mp4")] }] }) }];
    const listed = ["job-image-node", "job-edit-node", "job-video-node", "job-upscale", "job-tween", "job-sequence", "job-nowhere"].map((id) => listing(id));
    const match = matchLostGenerations(listed, [], p);
    expect(match.finished.map((j) => j.jobId)).toEqual(["job-nowhere"]);
    expect(match.rendering).toEqual([]);
  });

  it("leaves out a job the log tracks or has landed; a stopped or failed row does not hide it", () => {
    const p = makeProduction("unused", [makeShot("0100"), makeShot("0200")]);
    const rows = [
      row("r1", "job-rendering", "rendering"),
      row("r2", "job-landed", "landed"),
      row("r3", "job-stopped", "stopped", { shotId: "shot-0200", receipt: { historyId: "job-stopped", prompt: "p", model: "m", at: "2026-12-10T12:00:00.000Z", surface: "node", target: { kind: "editgen", nodeId: "edit2" } } } as Partial<GenerationRow>),
      row("r4", "job-failed", "failed"),
    ];
    const listed = ["job-rendering", "job-landed", "job-stopped", "job-failed", "job-unknown"].map((id) => listing(id));
    const match = matchLostGenerations(listed, rows, p);
    expect(match.finished.map((j) => j.jobId).sort()).toEqual(["job-failed", "job-stopped", "job-unknown"]);
    // The row that gave up on the job says where it was first asked for.
    expect(match.finished.find((j) => j.jobId === "job-stopped")?.row).toEqual({ id: "r3", shotId: "shot-0200", state: "stopped", target: { kind: "editgen", nodeId: "edit2" } });
    expect(match.finished.find((j) => j.jobId === "job-failed")?.row).toEqual({ id: "r4", shotId: "shot-0100", state: "failed" });
    expect(match.finished.find((j) => j.jobId === "job-unknown")?.row).toBeUndefined();
  });

  it("puts the newest first, keeps jobs still rendering apart, and drops the provider's failures", () => {
    const p = makeProduction("unused", [makeShot("0100")]);
    const listed = [
      listing("old", { createdAt: "2026-12-08T09:00:00.000Z" }),
      listing("rendering-old", { status: "rendering", createdAt: "2026-12-10T18:00:00.000Z", url: undefined }),
      listing("newest", { createdAt: "2026-12-10T19:00:00.000Z", media: "video" }),
      listing("failed", { status: "failed", createdAt: "2026-12-10T19:30:00.000Z", url: undefined }),
      listing("middle", { createdAt: "2026-12-09T09:00:00.000Z" }),
      listing("rendering-new", { status: "rendering", createdAt: "2026-12-10T19:10:00.000Z", url: undefined }),
      listing("newest", { createdAt: "2026-12-10T19:00:00.000Z", media: "video" }),
    ];
    const match = matchLostGenerations(listed, [], p);
    expect(match.finished.map((j) => j.jobId)).toEqual(["newest", "middle", "old"]);
    expect(match.rendering.map((j) => j.jobId)).toEqual(["rendering-new", "rendering-old"]);
  });

  it("does not offer a job still rendering at the provider that the log already tracks", () => {
    const p = makeProduction("unused", [makeShot("0100")]);
    const listed = [listing("tracked", { status: "rendering", url: undefined }), listing("untracked", { status: "rendering", url: undefined })];
    const match = matchLostGenerations(listed, [row("r1", "tracked", "rendering")], p);
    expect(match.rendering.map((j) => j.jobId)).toEqual(["untracked"]);
  });
});

describe("findLostGenerations", () => {
  const p = makeProduction("unused", [makeShot("0100")]);
  const known = () => ({ rows: [] as GenerationRow[], production: p });

  it("reports a provider that has no list with a plain reason, and still answers for the others", async () => {
    const asked: Array<{ media: string; limit: number }> = [];
    const result = await findLostGenerations({
      providers: [
        { id: "openart", name: "OpenArt" },
        {
          id: "higgsfield-cli",
          name: "Higgsfield CLI",
          listRecentJobs: async (o) => {
            asked.push(o);
            return o.media === "image" ? [listing("pic")] : [listing("clip", { media: "video", createdAt: "2026-12-10T13:00:00.000Z" })];
          },
        },
      ],
      known,
    });
    expect(result.providers).toEqual([
      { provider: "openart", name: "OpenArt", unavailable: noJobListReason("OpenArt"), jobs: [], rendering: [] },
      { provider: "higgsfield-cli", name: "Higgsfield CLI", jobs: [expect.objectContaining({ jobId: "clip" }), expect.objectContaining({ jobId: "pic" })], rendering: [] },
    ]);
    expect(noJobListReason("OpenArt")).toBe("Cascade cannot read OpenArt's list of recent generations yet.");
    // Pictures, then videos, each with the default number of jobs.
    expect(asked).toEqual([{ media: "image", limit: LOST_LIST_DEFAULT }, { media: "video", limit: LOST_LIST_DEFAULT }]);
  });

  it("reports a provider that throws as unavailable with its words, not as a failure of the call", async () => {
    const result = await findLostGenerations({
      providers: [
        { id: "higgsfield-cli", name: "Higgsfield CLI", listRecentJobs: async () => { throw new Error("higgsfield generate list failed: not authenticated."); } },
        { id: "other", name: "Other", listRecentJobs: async (o) => (o.media === "image" ? [listing("pic")] : []) },
      ],
      known,
    });
    expect(result.providers[0]).toEqual({ provider: "higgsfield-cli", name: "Higgsfield CLI", unavailable: "higgsfield generate list failed: not authenticated.", jobs: [], rendering: [] });
    expect(result.providers[1].jobs.map((j) => j.jobId)).toEqual(["pic"]);
    expect(result.providers[1].unavailable).toBeUndefined();
  });

  it("keeps what one list gave when only the other could not be read, and names the one that failed", async () => {
    const result = await findLostGenerations({
      providers: [{
        id: "higgsfield-cli",
        name: "Higgsfield CLI",
        listRecentJobs: async (o) => {
          if (o.media === "video") throw new Error("timed out");
          return [listing("pic")];
        },
      }],
      known,
    });
    expect(result.providers[0].jobs.map((j) => j.jobId)).toEqual(["pic"]);
    expect(result.providers[0].unavailable).toBe("Videos could not be listed: timed out");
  });

  it("passes the asked number of jobs on, within its bounds", async () => {
    const limits: number[] = [];
    const providers = [{ id: "x", name: "X", listRecentJobs: async (o: { limit: number }) => { limits.push(o.limit); return []; } }];
    await findLostGenerations({ providers, known, limit: 12 });
    await findLostGenerations({ providers, known, limit: 100000 });
    await findLostGenerations({ providers, known, limit: -3 });
    await findLostGenerations({ providers, known, limit: Number.NaN });
    expect(limits).toEqual([12, 12, LOST_LIST_MAX, LOST_LIST_MAX, LOST_LIST_DEFAULT, LOST_LIST_DEFAULT, LOST_LIST_DEFAULT, LOST_LIST_DEFAULT]);
  });

  it("matches against the rows as they are after the providers answered", async () => {
    let rows: GenerationRow[] = [];
    const result = await findLostGenerations({
      providers: [{
        id: "x",
        name: "X",
        listRecentJobs: async (o) => {
          // The job lands while the provider is being asked.
          rows = [row("r1", "landed-meanwhile", "landed")];
          return o.media === "image" ? [listing("landed-meanwhile"), listing("lost")] : [];
        },
      }],
      known: () => ({ rows, production: p }),
    });
    expect(result.providers[0].jobs.map((j) => j.jobId)).toEqual(["lost"]);
  });
});

describe("foundJobToTrack", () => {
  const job = { jobId: "job-1", media: "image", model: "higgsfield-cli:nano_banana_3", prompt: "a picture", createdAt: "2026-12-09T18:01:21.560Z" };

  it("makes a picture's receipt for the image node, dated when the provider took the job", () => {
    expect(foundJobToTrack("shot-0100", { ...job, resolution: "4k", aspectRatio: "16:9", quality: "high", url: "https://x/y.png", status: "finished" })).toEqual({
      media: "image",
      shotId: "shot-0100",
      origin: "found",
      receipt: {
        historyId: "job-1",
        prompt: "a picture",
        model: "higgsfield-cli:nano_banana_3",
        at: "2026-12-09T18:01:21.560Z",
        resolution: "4k",
        aspectRatio: "16:9",
        quality: "high",
        surface: "node",
        target: { kind: "imagegen" },
      },
    });
  });

  it("makes a video's receipt for the shot's first video node", () => {
    expect(foundJobToTrack("shot-0100", { ...job, media: "video", model: "higgsfield-cli:magi_2", resolution: "1080p", durationSec: 6 })).toEqual({
      media: "video",
      shotId: "shot-0100",
      origin: "found",
      receipt: {
        historyId: "job-1",
        prompt: "a picture",
        model: "higgsfield-cli:magi_2",
        at: "2026-12-09T18:01:21.560Z",
        resolution: "1080p",
        durationSec: 6,
        target: { kind: "videoNode", nodeId: "vid0" },
      },
    });
  });

  it("takes a named node, and only the fields a target has", () => {
    expect(foundJobToTrack("s", job, { kind: "editgen", nodeId: "edit2", extra: 1 }).receipt.target).toEqual({ kind: "editgen", nodeId: "edit2" });
    expect(foundJobToTrack("s", job, { kind: "upscale" }).receipt.target).toEqual({ kind: "upscale" });
    const video = { ...job, media: "video" };
    // A found job replaces no take and has no known source frame.
    expect(foundJobToTrack("s", video, { kind: "videoNode", nodeId: "vid2", replacesTake: "boards/0100/video/x.mp4", sourcePath: "boards/0100/a.jpg" }).receipt.target).toEqual({ kind: "videoNode", nodeId: "vid2" });
    expect(foundJobToTrack("s", video, { kind: "tween", blockId: "tw1" }).receipt.target).toEqual({ kind: "tween", blockId: "tw1" });
    expect(foundJobToTrack("s", video, { kind: "sequence", sequenceId: "seq1", nodeId: "vid0" }).receipt.target).toEqual({ kind: "sequence", sequenceId: "seq1", nodeId: "vid0" });
    expect(foundJobToTrack("s", video, { kind: "videoPath" }).receipt.target).toEqual({ kind: "videoPath" });
  });

  it("refuses a node of the other media, and a job it cannot fetch later", () => {
    expect(() => foundJobToTrack("s", job, { kind: "videoNode", nodeId: "vid0" })).toThrow(/a picture cannot go on that node/);
    expect(() => foundJobToTrack("s", job, { kind: "editgen" })).toThrow(/a picture cannot go on that node/);
    expect(() => foundJobToTrack("s", { ...job, media: "video" }, { kind: "imagegen" })).toThrow(/a video cannot go on that node/);
    expect(() => foundJobToTrack("s", { ...job, jobId: " " })).toThrow(/no job id/);
    expect(() => foundJobToTrack("s", { ...job, media: "audio" })).toThrow(/neither a picture nor a video/);
    expect(() => foundJobToTrack("s", { ...job, model: "auto" })).toThrow(/model is not known/);
    expect(() => foundJobToTrack("s", { ...job, createdAt: "yesterday" })).toThrow(/time it was made/);
    expect(() => foundJobToTrack("s", null)).toThrow(/no job id/);
  });
});

/** A generation service over a real log in a temp folder and a production
 *  kept in memory (loaded as a copy, saved as a copy, like the real store). */
function harness(production: Production, clip: { buf: Buffer; ext: string } | null = null) {
  const dir = tmp("lost-log");
  let doc = structuredClone(production);
  const billed: GenerationRow[] = [];
  const asked: PendingVideoGen[] = [];
  const log: GenerationLog = createGenerationLog({ dir });
  const service: GenerationService = createGenerationService({
    log,
    loadProduction: (id) => (id === doc.meta.id ? structuredClone(doc) : null),
    enqueueProduction: (_id, fn) => fn(),
    saveJobResult: (next) => { doc = structuredClone(next); },
    provider: () => ({
      recheckPendingImage: async () => null,
      recheckPendingVideo: async (rec) => {
        asked.push(rec);
        return clip;
      },
    }),
    bill: async (_id, r) => { billed.push(r); },
    emit: () => {},
  });
  return { dir, log, service, billed, asked, production: () => structuredClone(doc), id: doc.meta.id };
}

describe("GenerationService.track (a found job's row)", () => {
  const found = (shotId = "shot-0200") => foundJobToTrack(shotId, { jobId: "job-1", media: "image", model: "higgsfield-cli:nano_banana_3", prompt: "found prompt", createdAt: "2026-12-09T18:01:21.560Z", resolution: "4k" }, { kind: "editgen", nodeId: "edit1" });

  it("adds a rendering row for a job the log has never seen, dated when the provider took it", () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100"), makeShot("0200")]));
    const added = h.service.track(h.id, found());
    expect(added).toMatchObject({
      shotId: "shot-0200",
      state: "rendering",
      media: "image",
      origin: "found",
      at: "2026-12-09T18:01:21.560Z",
      receipt: { historyId: "job-1", prompt: "found prompt", model: "higgsfield-cli:nano_banana_3", resolution: "4k", surface: "node", target: { kind: "editgen", nodeId: "edit1" } },
    });
    expect(added.billed).toBeUndefined();
    expect(h.log.rows(h.id)).toHaveLength(1);
    // It is a row like any other: Fetch sees it.
    expect(h.service.rendering(h.id).map((r) => r.id)).toEqual([added.id]);
  });

  it("puts the job's stopped row back to rendering for the new shot and node, keeping its own receipt", () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100"), makeShot("0200")]));
    const first = h.log.add(h.id, {
      media: "image",
      shotId: "shot-0100",
      receipt: { historyId: "job-1", prompt: "the prompt that was sent", model: "higgsfield-cli:nano_banana_3", resolution: "2k", params: { thinking_level: "high" }, refHashes: ["abc"], surface: "classic", target: { kind: "imagegen" }, at: "2026-12-09T18:01:25.000Z" },
    });
    h.log.patch(h.id, first.id, { note: "The frame this was made for was deleted.", checks: 3 });
    expect(h.service.stop(h.id, first.id)).toBe(true);
    expect(h.log.get(h.id, first.id)).toMatchObject({ state: "stopped", endedAt: expect.any(String) });

    const again = h.service.track(h.id, found());
    expect(again.id).toBe(first.id);
    expect(again).toMatchObject({
      shotId: "shot-0200",
      state: "rendering",
      at: first.at,
      checks: 3,
      // What was really sent and billed stays; who asks is new.
      receipt: { historyId: "job-1", prompt: "the prompt that was sent", resolution: "2k", params: { thinking_level: "high" }, refHashes: ["abc"], surface: "node", target: { kind: "editgen", nodeId: "edit1" } },
    });
    expect(again.endedAt).toBeUndefined();
    expect(again.note).toBeUndefined();
    expect(again.origin).toBeUndefined();
    expect(h.log.rows(h.id)).toHaveLength(1);
    // The change is in the file, not only in memory.
    expect(createGenerationLog({ dir: h.dir }).rows(h.id)).toEqual([again]);
  });

  it("tracks a row that ended as failed again, without its failure note", () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100"), makeShot("0200")]));
    const first = h.log.add(h.id, { media: "image", shotId: "shot-0100", receipt: { historyId: "job-1", prompt: "p", model: "m", at: "2026-12-09T18:01:25.000Z" } });
    h.log.patch(h.id, first.id, { state: "failed", note: "Higgsfield generation failed (job-1)." });
    const again = h.service.track(h.id, found());
    expect(again).toMatchObject({ id: first.id, state: "rendering", shotId: "shot-0200" });
    expect(again.note).toBeUndefined();
    expect(h.log.rows(h.id)).toHaveLength(1);
  });

  it("does not duplicate or change a row of that job that is rendering or landed", () => {
    for (const state of ["rendering", "landed"] as const) {
      const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100"), makeShot("0200")]));
      const first = h.log.add(h.id, { media: "image", shotId: "shot-0100", receipt: { historyId: "job-1", prompt: "p", model: "m", target: { kind: "imagegen" }, at: "2026-12-09T18:01:25.000Z" } });
      const before = state === "landed" ? h.log.patch(h.id, first.id, { state: "landed", path: "boards/0100/a.jpg", billed: true })! : first;
      expect(h.service.track(h.id, found())).toEqual(before);
      expect(h.log.rows(h.id)).toEqual([before]);
    }
  });

  it("refuses to track a picture's row as a video", () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100")]));
    const first = h.log.add(h.id, { media: "image", shotId: "shot-0100", receipt: { historyId: "job-1", prompt: "p", model: "m", at: "2026-12-09T18:01:25.000Z" } });
    h.service.stop(h.id, first.id);
    const video = foundJobToTrack("shot-0100", { jobId: "job-1", media: "video", model: "m", prompt: "p", createdAt: "2026-12-09T18:01:21.560Z" });
    expect(() => h.service.track(h.id, video)).toThrow(/is a picture in this project's list of generations, not a video/);
    expect(h.log.get(h.id, first.id)?.state).toBe("stopped");
  });

  it("the store reopens only a row that was stopped or failed", () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100")]));
    const first = h.log.add(h.id, { media: "video", shotId: "shot-0100", receipt: { historyId: "job-1", prompt: "p", model: "m", target: { kind: "videoPath" }, at: "2026-12-09T18:01:25.000Z" } });
    expect(h.log.reopen(h.id, first.id, { shotId: "shot-0200" })).toBeUndefined();
    expect(h.log.reopen(h.id, "no-such-row", { shotId: "shot-0200" })).toBeUndefined();
    expect(h.log.get(h.id, first.id)).toEqual(first);
    h.log.patch(h.id, first.id, { state: "stopped" });
    // No target given: the old one goes with the old asker.
    const reopened = h.log.reopen(h.id, first.id, { shotId: "shot-0200" });
    expect(reopened).toMatchObject({ state: "rendering", shotId: "shot-0200" });
    expect(reopened?.receipt.target).toBeUndefined();
  });
});

describe("trackFoundJob (what the add handler runs before the fetch)", () => {
  const job = { jobId: "job-1", media: "video", model: "higgsfield-cli:magi_2", prompt: "found clip", createdAt: "2026-12-09T18:01:21.560Z", resolution: "1080p", durationSec: 6 };

  it("refuses an unknown shot before anything is written", () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100")]));
    expect(() => trackFoundJob({ production: h.production(), shotId: "shot-9999", job, track: (j) => h.service.track(h.id, j) })).toThrow("Shot not found.");
    expect(h.log.rows(h.id)).toEqual([]);
  });

  it("refuses a job a take was already made by, and one whose row has landed", () => {
    const withTake = makeShot("0100", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [{ path: "boards/0100/video/a.mp4", prompt: "p", model: "m", at: "2026-12-10T12:00:00.000Z", jobId: "job-1" }] }] });
    const h = harness(makeProduction(tmp("lost-prod"), [withTake]));
    expect(() => trackFoundJob({ production: h.production(), shotId: "shot-0100", job, track: (j) => h.service.track(h.id, j) })).toThrow(ALREADY_IN_PROJECT);
    expect(h.log.rows(h.id)).toEqual([]);

    const h2 = harness(makeProduction(tmp("lost-prod"), [makeShot("0100")]));
    const landed = h2.log.add(h2.id, { media: "video", shotId: "shot-0100", state: "landed", receipt: { historyId: "job-1", prompt: "p", model: "m", at: "2026-12-09T18:01:25.000Z" } });
    expect(() => trackFoundJob({ production: h2.production(), shotId: "shot-0100", job, track: (j) => h2.service.track(h2.id, j) })).toThrow(ALREADY_IN_PROJECT);
    expect(h2.log.rows(h2.id)).toEqual([landed]);
  });

  it("a found job lands on its node through check, carries its job id, and is billed once", async () => {
    // The node already holds a take made after the found job was sent.
    const newer = { path: "boards/0100/video/newer.mp4", prompt: "newer", model: "higgsfield-cli:magi_2", at: "2026-12-10T20:00:00.000Z" };
    const shot = makeShot("0100", { graphVideoNodes: [{ id: "vid0", prompt: "", gens: [newer], genIndex: 0 }] });
    const root = tmp("lost-prod");
    const h = harness(makeProduction(root, [shot]), { buf: Buffer.from("found-clip-bytes"), ext: "mp4" });
    try {
      const tracked = trackFoundJob({ production: h.production(), shotId: "shot-0100", job, track: (j) => h.service.track(h.id, j) });
      expect(tracked).toMatchObject({ state: "rendering", origin: "found", at: "2026-12-09T18:01:21.560Z" });

      expect(await h.service.check(h.id, tracked.id)).toBe("landed");
      // The provider was asked for this job by its own id.
      expect(h.asked.map((r) => r.historyId)).toEqual(["job-1"]);

      const node = h.production().scenes[0].shots[0].graphVideoNodes!.find((n) => n.id === "vid0")!;
      expect(node.gens).toHaveLength(2);
      const landedTake = node.gens!.find((g) => g.jobId === "job-1")!;
      expect(landedTake).toMatchObject({ prompt: "found clip", model: "higgsfield-cli:magi_2" });
      expect(fs.readFileSync(path.join(root, landedTake.path), "utf8")).toBe("found-clip-bytes");
      // It was never sent from this node, and the node has a newer take: it
      // joins the takes and the selection stays.
      expect(node.gens![node.genIndex ?? 0].path).toBe(newer.path);

      const after = h.log.get(h.id, tracked.id)!;
      expect(after).toMatchObject({ state: "landed", path: landedTake.path, billed: true, arrived: true, origin: "found" });
      // Billed once, with the settings the provider listed.
      expect(h.billed).toHaveLength(1);
      expect(h.billed[0].receipt).toMatchObject({ model: "higgsfield-cli:magi_2", resolution: "1080p", durationSec: 6 });

      // It is in the production now: no longer lost, and adding it again is refused.
      const listed: ProviderJobListing[] = [listing("job-1", { media: "video" })];
      expect(matchLostGenerations(listed, h.log.rows(h.id), h.production()).finished).toEqual([]);
      expect(() => trackFoundJob({ production: h.production(), shotId: "shot-0100", job, track: (j) => h.service.track(h.id, j) })).toThrow(ALREADY_IN_PROJECT);
      expect(await h.service.check(h.id, tracked.id)).toBe("landed");
      expect(h.billed).toHaveLength(1);
      expect(h.asked).toHaveLength(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("a found job still rendering at the provider is tracked and stays rendering", async () => {
    const h = harness(makeProduction(tmp("lost-prod"), [makeShot("0100")]), null);
    const tracked = trackFoundJob({ production: h.production(), shotId: "shot-0100", job, track: (j) => h.service.track(h.id, j) });
    expect(await h.service.check(h.id, tracked.id)).toBe("rendering");
    expect(h.log.get(h.id, tracked.id)).toMatchObject({ state: "rendering", checks: 1 });
    expect(h.billed).toEqual([]);
    // Tracked now: the list no longer offers it.
    const listed = [listing("job-1", { media: "video", status: "rendering", url: undefined })];
    expect(matchLostGenerations(listed, h.log.rows(h.id), h.production()).rendering).toEqual([]);
  });
});

describe("createLostThumbs (the previews a window asks main for)", () => {
  const PNG = Buffer.from("89504e470d0a1a0a", "hex");
  const answer = (over: { ok?: boolean; type?: string | null; length?: string; body?: Buffer } = {}) => ({
    ok: over.ok ?? true,
    headers: {
      get: (name: string): string | null =>
        name.toLowerCase() === "content-type" ? (over.type === undefined ? "image/webp" : over.type)
          : name.toLowerCase() === "content-length" ? over.length ?? null
            : null,
    },
    arrayBuffer: async (): Promise<ArrayBuffer> => {
      const body = over.body ?? PNG;
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
    },
  });
  const lookup = (jobs: ProviderJobListing[], rendering: ProviderJobListing[] = []) =>
    ({ providers: [{ provider: "higgsfield-cli", name: "Higgsfield", jobs, rendering }] });
  const thumbs = (reply: () => ReturnType<typeof answer> | Promise<never> = () => answer()) => {
    const asked: string[] = [];
    const t = createLostThumbs({ fetch: async (url) => { asked.push(url); return reply(); } });
    return { t, asked };
  };

  it("gives the preview of a job the last lookup listed, as a data URL", async () => {
    const { t, asked } = thumbs();
    t.remember("prod-1", lookup([listing("job-1", { thumbUrl: "https://cdn.example/job-1_min.webp" })]));
    expect(await t.get("prod-1", "job-1")).toBe(`data:image/webp;base64,${PNG.toString("base64")}`);
    expect(asked).toEqual(["https://cdn.example/job-1_min.webp"]);
  });

  it("fetches nothing for a job that was not listed, another production's job, or a job with no preview", async () => {
    const { t, asked } = thumbs();
    t.remember("prod-1", lookup([listing("job-1", { thumbUrl: "https://cdn.example/job-1_min.webp" }), listing("job-2")]));
    expect(await t.get("prod-1", "job-9")).toBeNull();
    expect(await t.get("prod-2", "job-1")).toBeNull();
    expect(await t.get("prod-1", "job-2")).toBeNull();
    // A window names a job, never an address: an address is not a job id.
    expect(await t.get("prod-1", "https://cdn.example/job-1_min.webp")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("only an https address the provider listed is fetched", async () => {
    const { t, asked } = thumbs();
    t.remember("prod-1", lookup([
      listing("job-http", { thumbUrl: "http://cdn.example/a.webp" }),
      listing("job-file", { thumbUrl: "file:///C:/Windows/win.ini" }),
    ]));
    expect(await t.get("prod-1", "job-http")).toBeNull();
    expect(await t.get("prod-1", "job-file")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("is null when the reply is an error, is no picture, or is too large", async () => {
    for (const reply of [
      () => answer({ ok: false }),
      () => answer({ type: "text/html" }),
      () => answer({ type: "image/svg+xml" }),
      () => answer({ type: null }),
      () => answer({ length: String(LOST_THUMB_MAX_BYTES + 1) }),
      () => answer({ body: Buffer.alloc(LOST_THUMB_MAX_BYTES + 1) }),
      () => answer({ body: Buffer.alloc(0) }),
      () => Promise.reject(new Error("no network")) as Promise<never>,
    ]) {
      const { t } = thumbs(reply);
      t.remember("prod-1", lookup([listing("job-1", { thumbUrl: "https://cdn.example/job-1_min.webp" })]));
      expect(await t.get("prod-1", "job-1")).toBeNull();
    }
  });

  it("asks once for a preview it has, again for one that did not come, and forgets with the next lookup", async () => {
    let fail = true;
    const asked: string[] = [];
    const t = createLostThumbs({ fetch: async (url) => { asked.push(url); return fail ? answer({ ok: false }) : answer(); } });
    const jobs = [listing("job-1", { thumbUrl: "https://cdn.example/job-1_min.webp" })];
    t.remember("prod-1", lookup(jobs));
    expect(await t.get("prod-1", "job-1")).toBeNull();
    await Promise.resolve();
    fail = false;
    expect(await t.get("prod-1", "job-1")).not.toBeNull();
    expect(await t.get("prod-1", "job-1")).not.toBeNull();
    expect(asked).toHaveLength(2);
    // A new lookup that no longer lists the job: its preview is gone.
    t.remember("prod-1", lookup([]));
    expect(await t.get("prod-1", "job-1")).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("covers the jobs still rendering as well", async () => {
    const { t, asked } = thumbs();
    t.remember("prod-1", lookup([], [listing("job-r", { status: "rendering", thumbUrl: "https://cdn.example/r.webp" })]));
    expect(await t.get("prod-1", "job-r")).not.toBeNull();
    expect(asked).toEqual(["https://cdn.example/r.webp"]);
  });
});
