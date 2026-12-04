/**
 * Mograph Assistant, main side: the agent's tools and the fix-pass loop they
 * enforce, JSON Patch edits, the cost readout, the frame recorder and the
 * ffmpeg command lines. Everything runs against fakes: no model, no window.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { applyPatch } from "../src/shared/mograph/patch.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { MAX_FIX_PASSES, type MographAsset } from "../src/shared/mograph/types.js";
import type { RenderReport } from "../src/shared/mograph/check.js";
import { MAX_REJECTED, fixPassesUsed, makeMographTools, newGenerationState, type MographToolHost } from "../src/main/mograph/tools.js";
import { addUsage, costOf, formatCost, stripImages } from "../src/main/mograph/session.js";
import { buildEncodeArgs, buildSoundArgs, captureFrame, exportVideo, frameCount, frameName, frameTimeMs, recordFrames, renderCheck, sweepStaleExportDirs } from "../src/main/mograph/render.js";
import type { StageDriver } from "../src/main/mograph/stage-window.js";
import { buildNarrationMixArgs, generateVoiceover, listVoices, narrationCues, overrideTtsEndpoint, speak, type FetchLike } from "../src/main/mograph/voiceover.js";

const text = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);

function fakeHost(over: Partial<MographToolHost> = {}, reports: RenderReport[] = []) {
  let spec: MographSpec = starterSpec("Start");
  const commits: Array<{ spec: MographSpec; label: string }> = [];
  const checks: Array<{ pass: number; issues: string[] }> = [];
  const assets: MographAsset[] = [{ rel: "assets/dashboard.png", name: "dashboard.png", bytes: 10, kind: "image", width: 1920, height: 1080 }];
  let n = 0;
  const host: MographToolHost = {
    getSpec: () => spec,
    commitSpec: (s, label) => {
      spec = s;
      commits.push({ spec: s, label });
    },
    listAssets: () => assets,
    renderCheck: async () => ({ report: reports[n++] ?? { issues: [], times: [0, 1000] }, images: [] }),
    onCheck: (pass, issues) => checks.push({ pass, issues }),
    ...over,
  };
  return { host, commits, checks, current: () => spec };
}

const good = (title: string): MographSpec => ({ ...starterSpec(title), approach: { id: "explainer", reason: "A title card told with text and a line." } });

describe("mograph tools: every write is validated, saved, rendered and checked", () => {
  it("saves a valid spec, renders it and reports a clean check", async () => {
    const { host, commits, checks } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const out = text(await tools.mograph_set_spec.run({ spec: good("Hello") }, ""));
    expect(out).toMatch(/^Saved \(first version of this request\)/);
    expect(out).toMatch(/Render check passed/);
    expect(commits).toHaveLength(1);
    expect(checks).toEqual([{ pass: 0, issues: [] }]);
    expect(fixPassesUsed(gen)).toBe(0);
  });

  it("refuses an invalid spec with path-named errors and does not spend a fix pass", async () => {
    const { host, commits } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const bad = { ...good("x"), tracks: [{ target: "nope", property: "opacity", keyframes: [{ t: 0, value: 1 }] }] };
    const out = text(await tools.mograph_set_spec.run({ spec: bad }, ""));
    expect(out).toMatch(/^Not saved: the spec is invalid/);
    expect(out).toMatch(/tracks\[0\]\.target "nope" is not an element id/);
    expect(commits).toHaveLength(0);
    expect(gen.writes).toBe(0);
  });

  it("accepts a spec sent as a JSON string (some models do)", async () => {
    const { host, commits } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    await tools.mograph_set_spec.run({ spec: JSON.stringify(good("As text")) }, "");
    expect(commits[0]?.spec.meta.title).toBe("As text");
  });

  it("refuses an image that is not one of the project's assets", async () => {
    const { host, commits } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    const spec = { ...good("Demo"), elements: [...good("Demo").elements, { id: "shot", type: "image", src: "assets/invented.png" }] };
    const out = text(await tools.mograph_set_spec.run({ spec }, ""));
    expect(out).toMatch(/uses assets\/invented\.png, which is not in this project/);
    expect(out).toMatch(/assets\/dashboard\.png {2}1920x1080/);
    expect(commits).toHaveLength(0);
  });

  it("never lets the agent write the app-owned voiceover field", async () => {
    const { host, current } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    await tools.mograph_set_spec.run({ spec: { ...good("V"), voiceover: { file: "assets/x.mp3", text: "hi", voiceId: "abcdefgh", durationMs: 1 } } }, "");
    expect(current().voiceover).toBeUndefined();
  });

  it("gives the agent the first version plus at most 3 fix passes, then refuses", async () => {
    const problem: RenderReport = { issues: ['Text "title" is cut off at the right edge.'], times: [0] };
    const { host, commits, checks } = fakeHost({}, [problem, problem, problem, problem, problem]);
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const outs: string[] = [];
    for (let i = 0; i < 6; i++) outs.push(text(await tools.mograph_set_spec.run({ spec: good(`Try ${i}`) }, "")));
    expect(MAX_FIX_PASSES).toBe(3);
    expect(commits).toHaveLength(4); // first version + 3 fix passes
    expect(outs[0]).toMatch(/3 fix passes left/);
    expect(outs[1]).toMatch(/^Saved \(fix pass 1 of 3\)/);
    expect(outs[3]).toMatch(/^Saved \(fix pass 3 of 3\)/);
    expect(outs[3]).toMatch(/No fix passes are left/);
    expect(outs[4]).toMatch(/^Not saved: this request has used its 3 fix passes/);
    expect(outs[4]).toMatch(/cut off at the right edge/);
    expect(outs[5]).toMatch(/^Not saved/);
    expect(checks.map((c) => c.pass)).toEqual([0, 1, 2, 3]);
    expect(fixPassesUsed(gen)).toBe(3);
  });

  it("stops a run of invalid specs instead of looping forever", async () => {
    const { host } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    let last = "";
    for (let i = 0; i < MAX_REJECTED; i++) last = text(await tools.mograph_set_spec.run({ spec: { version: 1 } }, ""));
    expect(last).toMatch(/Stop calling the spec tools/);
  });

  it("patches one value of the current spec and runs the same check", async () => {
    const { host, current, checks } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    await tools.mograph_set_spec.run({ spec: good("Patch me") }, "");
    const out = text(await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/tracks/0/keyframes/1/t", value: 900 }] }, ""));
    expect(out).toMatch(/^Saved \(fix pass 1 of 3\)/);
    expect(current().tracks[0].keyframes[1].t).toBe(900);
    expect(checks).toHaveLength(2);
  });

  it("a patch that would break the spec is refused with the reason", async () => {
    const { host, current } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    const before = current();
    const out = text(await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/tracks/0/keyframes/1/t", value: -5 }] }, ""));
    expect(out).toMatch(/Not saved: the spec is invalid/);
    expect(current()).toBe(before);
  });

  it("attaches screenshots for a model that can see, and none for one that cannot", async () => {
    const withImages: Partial<MographToolHost> = { renderCheck: async (_s, want) => ({ report: { issues: [], times: [0] }, images: want ? ["data:image/jpeg;base64,AAAA"] : [] }) };
    const seeing = makeMographTools(fakeHost(withImages).host, newGenerationState.bind(null), { vision: true });
    const blind = makeMographTools(fakeHost(withImages).host, newGenerationState.bind(null), { vision: false });
    const a = await seeing.mograph_set_spec.run({ spec: good("See") }, "");
    const b = await blind.mograph_set_spec.run({ spec: good("See") }, "");
    expect((a as { modelImages?: string[] }).modelImages).toHaveLength(1);
    expect(typeof b).toBe("string");
  });

  it("has no tool that writes files or runs commands", () => {
    const tools = makeMographTools(fakeHost({ captureUrl: async () => ({}) as never, captureScreen: async () => ({}) as never, viewAsset: async () => null }).host, newGenerationState.bind(null), { vision: true });
    expect(Object.keys(tools).sort()).toEqual(["mograph_build_explainer", "mograph_capture_screen", "mograph_capture_url", "mograph_get_spec", "mograph_list_assets", "mograph_patch_spec", "mograph_render_check", "mograph_set_spec", "mograph_view_asset"]);
    expect(tools.mograph_capture_url.requiresApproval).toBe(true);
    expect(tools.mograph_capture_screen.requiresApproval).toBe(true);
  });

  it("captures only http(s) pages", async () => {
    const calls: string[] = [];
    const { host } = fakeHost({ captureUrl: async (a) => (calls.push(a.url), { rel: "assets/p.png", name: "p.png", bytes: 1, kind: "image", width: 1440, height: 900 }) });
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    expect(text(await tools.mograph_capture_url.run({ url: "file:///C:/secret.txt" }, ""))).toMatch(/only http and https/);
    expect(text(await tools.mograph_capture_url.run({ url: "javascript:alert(1)" }, ""))).toMatch(/only http and https/);
    expect(text(await tools.mograph_capture_url.run({ url: "https://example.com/app", width: 99999 }, ""))).toMatch(/Captured assets\/p\.png {2}1440x900/);
    expect(calls).toEqual(["https://example.com/app"]);
  });
});

describe("applyPatch", () => {
  const doc = { a: { list: [1, 2, 3] }, b: "x" };
  it("adds, replaces and removes without touching the input", () => {
    const r = applyPatch(doc, [
      { op: "replace", path: "/b", value: "y" },
      { op: "add", path: "/a/list/-", value: 4 },
      { op: "remove", path: "/a/list/0" },
      { op: "add", path: "/c", value: { d: 1 } },
    ]);
    expect(r).toEqual({ ok: true, doc: { a: { list: [2, 3, 4] }, b: "y", c: { d: 1 } } });
    expect(doc).toEqual({ a: { list: [1, 2, 3] }, b: "x" });
  });
  it("explains a bad path", () => {
    expect(applyPatch(doc, [{ op: "replace", path: "/a/list/9", value: 0 }])).toMatchObject({ ok: false, error: expect.stringMatching(/index 9 is outside the array \(length 3\)/) });
    expect(applyPatch(doc, [{ op: "remove", path: "/nope" }])).toMatchObject({ ok: false, error: expect.stringMatching(/there is no "nope" to remove/) });
    expect(applyPatch(doc, [{ op: "replace", path: "b", value: 1 }])).toMatchObject({ ok: false, error: expect.stringMatching(/must start with "\/"/) });
    expect(applyPatch(doc, [])).toMatchObject({ ok: false });
  });
  it("refuses prototype paths", () => {
    expect(applyPatch(doc, [{ op: "add", path: "/__proto__/polluted", value: 1 }])).toMatchObject({ ok: false });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("cost readout", () => {
  it("adds up tokens across model calls and reports what the provider charged", () => {
    const total = { calls: 0, input: 0, output: 0, cached: 0, costUsd: 0, hasCost: false, credits: 0 };
    addUsage(total, { prompt_tokens: 1000, completion_tokens: 200, cost_usd: 0.012, cache_read_input_tokens: 400 } as never);
    addUsage(total, { prompt_tokens: 1500, completion_tokens: 300, cost_usd: 0.02 } as never);
    const gen = { ...newGenerationState(), writes: 3, lastIssues: ["x"] };
    const cost = costOf(total, gen, "anthropic", "claude-sonnet-5-5");
    expect(cost).toMatchObject({ modelCalls: 2, inputTokens: 2500, outputTokens: 500, cachedTokens: 400, costUsd: 0.032, fixPasses: 2, issuesLeft: 1 });
    expect(cost.estimated).toBeUndefined();
    expect(formatCost(cost)).toBe("$0.03 · 2,500 tokens in (400 from cache), 500 out · 2 model calls · 2 of 3 fix passes · claude-sonnet-5-5");
  });
  it("reads the charge OpenRouter reports (usage.cost)", () => {
    const total = { calls: 0, input: 0, output: 0, cached: 0, costUsd: 0, hasCost: false, credits: 0 };
    addUsage(total, { prompt_tokens: 10, completion_tokens: 5, cost: 0.0004, prompt_tokens_details: { cached_tokens: 3 } } as never);
    expect(costOf(total, newGenerationState(), "openrouter", "openai/gpt-x")).toMatchObject({ costUsd: 0.0004, cachedTokens: 3 });
  });
  it("estimates from list prices when no charge is reported, and says so", () => {
    const total = { calls: 0, input: 0, output: 0, cached: 0, costUsd: 0, hasCost: false, credits: 0 };
    addUsage(total, { prompt_tokens: 2_000_000, completion_tokens: 1_000_000 } as never);
    const cost = costOf(total, newGenerationState(), "openrouter", "m", { input: 1.5, output: 6 });
    expect(cost).toMatchObject({ costUsd: 9, estimated: true });
    expect(formatCost(cost)).toMatch(/^about \$9\.00 \(estimated from list prices\)/);
  });
  it("says so plainly when the provider reports no price at all", () => {
    const total = { calls: 0, input: 0, output: 0, cached: 0, costUsd: 0, hasCost: false, credits: 0 };
    addUsage(total, { prompt_tokens: 10, completion_tokens: 5 } as never);
    expect(formatCost(costOf(total, newGenerationState(), "openai", "m"))).toMatch(/^price not reported by this provider · 10 tokens in, 5 out/);
  });
  it("keeps the words of the history but not the screenshots", () => {
    const out = stripImages([
      { role: "user", content: "hi" },
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
    ] as never);
    expect(JSON.stringify(out)).not.toMatch(/base64/);
    expect(JSON.stringify(out)).toMatch(/1 render screenshot shown earlier, not kept/);
  });
});

function fakeStage(over: Partial<StageDriver> = {}) {
  const seeks: number[] = [];
  let shots = 0;
  const stage: StageDriver = {
    load: async () => ({ ok: true, errors: [], warnings: [] }),
    seek: async (ms) => void seeks.push(ms),
    screenshotPng: async () => Buffer.from(`png-${shots++}`),
    measure: async (times) => times.map((t) => ({ t, elements: [{ id: "title", x: 100, y: 100, w: 400, h: 80, opacity: 1 }, { id: "rule", x: 490, y: 400, w: 300, h: 4, opacity: 1 }], stateHash: String(t) })),
    ...over,
  };
  return { stage, seeks };
}

describe("recorder", () => {
  const spec = { ...starterSpec("Rec"), meta: { ...starterSpec("Rec").meta, fps: 10, durationMs: 500 } };

  it("counts frames from the length and frame rate, and times each frame", () => {
    expect(frameCount(spec)).toBe(5);
    expect([0, 1, 4].map((i) => frameTimeMs(spec, i))).toEqual([0, 100, 400]);
    expect(frameName(7)).toBe("f-000007.png");
    expect(frameCount(starterSpec())).toBe(90);
  });

  it("seeks to every frame in order and writes one PNG per frame", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-rec-"));
    try {
      const { stage, seeks } = fakeStage();
      const progress: number[] = [];
      const n = await recordFrames(stage, spec, "cascade-media://mograph-x/", dir, { onFrame: (d) => progress.push(d) });
      expect(n).toBe(5);
      expect(seeks).toEqual([0, 100, 200, 300, 400]);
      expect(fs.readdirSync(dir).sort()).toEqual(["f-000000.png", "f-000001.png", "f-000002.png", "f-000003.png", "f-000004.png"]);
      expect(fs.readFileSync(path.join(dir, "f-000003.png"), "utf8")).toBe("png-3");
      expect(progress).toEqual([1, 2, 3, 4, 5]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops when cancelled, and refuses to record with a missing image", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-rec-"));
    try {
      let frames = 0;
      await expect(recordFrames(fakeStage().stage, spec, "", dir, { isCancelled: () => frames++ >= 2 })).rejects.toThrow("Export cancelled");
      await expect(recordFrames(fakeStage({ load: async () => ({ ok: true, errors: [], warnings: ['Image "shot" could not load assets/a.png.'] }) }).stage, spec, "", dir)).rejects.toThrow(/could not load assets\/a\.png/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("saves a single frame: the one the video shows at that moment", async () => {
    const { stage, seeks } = fakeStage();
    expect((await captureFrame(stage, spec, "", 250)).toString()).toBe("png-0");
    await captureFrame(stage, spec, "", 99_999); // past the end: the last frame
    await captureFrame(stage, spec, "", 300); // exactly on a frame
    expect(seeks).toEqual([200, 400, 300]);
    await expect(captureFrame(fakeStage({ load: async () => ({ ok: false, errors: ["bad"], warnings: [] }) }).stage, spec, "", 0)).rejects.toThrow(/could not be rendered: bad/);
  });

  it("encodes the frames to H.264 that plays everywhere, at the spec's frame rate", () => {
    const argv = buildEncodeArgs({ dir: "D", fps: 30, outAbs: "out.mp4" });
    expect(argv.slice(0, 6)).toEqual(["-y", "-framerate", "30", "-start_number", "0", "-i"]);
    expect(argv[6]).toBe(path.join("D", "f-%06d.png"));
    expect(argv).toEqual(expect.arrayContaining(["-c:v", "libx264", "-pix_fmt", "yuv420p", "+faststart"]));
    expect(argv[argv.length - 1]).toBe("out.mp4");
  });

  it("adds the voiceover without re-encoding the picture, cut to the video's length", () => {
    const argv = buildSoundArgs({ videoAbs: "v.mp4", tracks: [{ abs: "a.m4a" }], durationSec: 4, outAbs: "o.mp4" });
    expect(argv).toEqual(expect.arrayContaining(["-c:v", "copy", "-c:a", "aac", "-t", "4.000"]));
    expect(argv.join(" ")).toContain("[1:a]apad[a]");
  });

  it("export runs frames, then ffmpeg, then the voiceover mix, and cleans up its temp folder", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-exp-"));
    try {
      const calls: string[][] = [];
      const runFfmpeg = async (_bin: string, argv: string[]): Promise<void> => {
        calls.push(argv);
        fs.writeFileSync(argv[argv.length - 1], `video-${calls.length}`);
      };
      const out = path.join(root, "out", "final.mp4");
      const phases: string[] = [];
      const r = await exportVideo(fakeStage().stage, spec, "", out, [{ abs: path.join(root, "vo.m4a") }], { ffmpegBin: "ffmpeg", runFfmpeg, tempRoot: root, onProgress: (p) => phases.push(p) });
      // The export reports how long it took: the frames alone, and everything.
      expect(r).toEqual({ outAbs: out, frames: 5, hasAudio: true, framesMs: expect.any(Number), renderMs: expect.any(Number) });
      expect(r.renderMs).toBeGreaterThanOrEqual(r.framesMs);

      // With its own clock: the frames took 2 ticks, the whole export 5. A draft is asked of the stage, not worked out later.
      let tick = 0;
      const loads: unknown[][] = [];
      const draft = fakeStage({ load: async (...args) => (loads.push(args), { ok: true, errors: [], warnings: [] }) });
      const encode = async (_bin: string, argv: string[]): Promise<void> => fs.writeFileSync(argv[argv.length - 1], "draft");
      const timed = await exportVideo(draft.stage, spec, "", path.join(root, "out", "draft.mp4"), [], { ffmpegBin: "ffmpeg", runFfmpeg: encode, tempRoot: root, quality: "draft", now: () => tick++ * 1000 });
      expect(timed.framesMs).toBe(1000);
      expect(timed.renderMs).toBeGreaterThan(timed.framesMs);
      expect(loads[0][3]).toBe("draft");
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(expect.arrayContaining(["-t", "0.500"]));
      expect(fs.readFileSync(out, "utf8")).toBe("video-2");
      expect(phases.filter((p) => p === "frames")).toHaveLength(5);
      expect(fs.readdirSync(root).filter((f) => f.startsWith("cascade-mograph-"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("render check measures the stage and reports problems in words", async () => {
    const clean = await renderCheck(fakeStage().stage, spec, "", false);
    expect(clean.report.issues).toEqual([]);
    expect(clean.shots).toEqual([]);
    const off = await renderCheck(fakeStage({ measure: async (times) => times.map((t) => ({ t, elements: [{ id: "title", x: 5000, y: 100, w: 400, h: 80, opacity: 1 }], stateHash: String(t) })) }).stage, spec, "", true);
    expect(off.report.issues[0]).toMatch(/"title" is outside the 1280x720 frame/);
    expect(off.shots).toHaveLength(4);
    const rejected = await renderCheck(fakeStage({ load: async () => ({ ok: false, errors: ["bad"], warnings: [] }) }).stage, spec, "", true);
    expect(rejected.report.issues).toEqual(["The renderer rejected the spec: bad"]);
  });
});

describe("voiceover", () => {
  const narrated: MographSpec = { ...starterSpec("VO"), meta: { ...starterSpec("VO").meta, durationMs: 6000 }, narration: [{ t: 2500, text: " Second line. " }, { t: 200, text: "First line." }] };
  const audio = (): ArrayBuffer => new Uint8Array(400).buffer;

  it("speaks the cues in time order", () => {
    expect(narrationCues(narrated)).toEqual([{ t: 200, text: "First line." }, { t: 2500, text: "Second line." }]);
  });

  it("places each clip at its cue time on one track as long as the video", () => {
    const argv = buildNarrationMixArgs({ clips: [{ abs: "a.mp3", atMs: 200 }, { abs: "b.mp3", atMs: 2500 }], durationSec: 6, outAbs: "vo.m4a" });
    const graph = argv[argv.indexOf("-filter_complex") + 1];
    expect(graph).toContain("[0:a]aresample=44100,adelay=200:all=1[a0]");
    expect(graph).toContain("[1:a]aresample=44100,adelay=2500:all=1[a1]");
    expect(graph).toContain("[a0][a1]amix=inputs=2:normalize=0");
    expect(argv).toEqual(expect.arrayContaining(["-t", "6.000", "vo.m4a"]));
  });

  it("sends the key only as a header, and reports a line that runs into the next", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-vo-"));
    try {
      const requests: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
      const fetchImpl: FetchLike = async (url, init) => {
        requests.push({ url, headers: init.headers, body: init.body });
        return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => audio() };
      };
      const ff: string[][] = [];
      const r = await generateVoiceover(narrated, "voiceABC123", path.join(root, "assets", "voiceover.m4a"), {
        apiKey: "sk-secret-key",
        ffmpegBin: "ffmpeg",
        runFfmpeg: async (_b, argv) => {
          ff.push(argv);
          fs.writeFileSync(argv[argv.length - 1], "mixed audio");
        },
        probeDurationSec: async () => 3, // each clip is 3 s: the first runs past 2.5 s
        fetchImpl,
        tempRoot: root,
      });
      expect(requests).toHaveLength(2);
      expect(requests[0].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voiceABC123?output_format=mp3_44100_128");
      expect(requests[0].headers["xi-api-key"]).toBe("sk-secret-key");
      expect(requests[0].url + (requests[0].body ?? "")).not.toContain("sk-secret-key");
      expect(JSON.parse(requests[0].body ?? "{}")).toMatchObject({ text: "First line." });
      expect(r.characters).toBe("First line.".length + "Second line.".length);
      expect(r.text).toBe("First line.\nSecond line.");
      expect(r.warnings).toEqual(["Narration line 1 is still speaking for 0.7 s when line 2 starts. Move line 2 later or shorten line 1."]);
      expect(ff).toHaveLength(1);
      expect(fs.readdirSync(root).filter((f) => f.startsWith("cascade-mograph-vo-"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the voiceover the video already has when making a new one fails, and replaces it only when the new one is complete", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-vo-keep-"));
    try {
      const narrated: MographSpec = { ...starterSpec("VO"), narration: [{ t: 0, text: "One line." }] };
      const out = path.join(root, "assets", "voiceover.m4a");
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, "the first take");
      const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => audio() });
      const base = { apiKey: "k", ffmpegBin: "ffmpeg", probeDurationSec: async () => 1, fetchImpl, tempRoot: root };
      // ffmpeg starts writing its output, then fails.
      const failing = generateVoiceover(narrated, "voiceABC123", out, {
        ...base,
        runFfmpeg: async (_b, argv) => {
          fs.writeFileSync(argv[argv.length - 1], "half a fi");
          throw new Error("ffmpeg exited with code 1");
        },
      });
      await expect(failing).rejects.toThrow(/ffmpeg exited/);
      expect(fs.readFileSync(out, "utf8")).toBe("the first take");
      expect(fs.readdirSync(path.dirname(out))).toEqual(["voiceover.m4a"]);
      await generateVoiceover(narrated, "voiceABC123", out, { ...base, runFfmpeg: async (_b, argv) => fs.writeFileSync(argv[argv.length - 1], "the second take") });
      expect(fs.readFileSync(out, "utf8")).toBe("the second take");
      expect(fs.readdirSync(path.dirname(out))).toEqual(["voiceover.m4a"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explains a rejected key without echoing it, and refuses an empty narration", async () => {
    const denied: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}), arrayBuffer: async () => audio() });
    await expect(speak("sk-secret-key", "voiceABC123", "hi", denied)).rejects.toThrow("ElevenLabs rejected the API key.");
    await expect(speak("sk-secret-key", "voiceABC123", "hi", denied)).rejects.not.toThrow(/sk-secret-key/);
    await expect(listVoices("k", denied)).rejects.toThrow(/rejected the API key/);
    await expect(speak("k", "../../etc", "hi", denied)).rejects.toThrow("That voice id is not valid.");
    await expect(generateVoiceover(starterSpec(), "voiceABC123", "x.m4a", { apiKey: "k", ffmpegBin: "f", runFfmpeg: async () => {}, probeDurationSec: async () => 1 })).rejects.toThrow(/no narration yet/);
  });

  it("the test-only address override accepts nothing but this machine", () => {
    expect(() => overrideTtsEndpoint("https://evil.example.com")).toThrow(/only accepts a loopback address/);
    expect(() => overrideTtsEndpoint("http://127.0.0.1.evil.example.com:9000")).toThrow(/loopback/);
    expect(() => overrideTtsEndpoint("not a url")).toThrow();
  });

  it("lists voices by name", async () => {
    const ok: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ voices: [{ voice_id: "b2", name: "Zed" }, { voice_id: "a1", name: "Ada" }, { name: "no id" }] }), arrayBuffer: async () => audio() });
    expect(await listVoices("k", ok)).toEqual([{ id: "a1", name: "Ada" }, { id: "b2", name: "Zed" }]);
  });
});

describe("a spec the agent could write stays valid through the tools", () => {
  it("the starter spec is itself a valid spec", () => {
    expect(validateSpec(starterSpec("Any")).ok).toBe(true);
  });
});

describe("export leftovers", () => {
  it("removes frame folders an interrupted export left behind, and nothing recent or unrelated", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-sweep-test-"));
    try {
      const old = path.join(root, "cascade-mograph-old1");
      const recent = path.join(root, "cascade-mograph-new1");
      const other = path.join(root, "something-else");
      for (const d of [old, recent, other]) {
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, "frame-000001.png"), "x");
      }
      const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
      fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
      fs.utimesSync(other, twoDaysAgo, twoDaysAgo);
      const removed = await sweepStaleExportDirs(root);
      expect(removed).toBe(1);
      expect(fs.existsSync(old)).toBe(false);
      expect(fs.existsSync(recent)).toBe(true); // another window may be exporting right now
      expect(fs.existsSync(other)).toBe(true);
      expect(await sweepStaleExportDirs(path.join(root, "missing"))).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops counting bad patches and bad scene lists as free tries", async () => {
    const commits: string[] = [];
    const host: MographToolHost = { getSpec: () => starterSpec("Any"), commitSpec: (_s, label) => void commits.push(label), listAssets: () => [], renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }), onCheck: () => {} };
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const text = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);
    let last = "";
    for (let i = 0; i < MAX_REJECTED + 2; i++) last = text(await tools.mograph_patch_spec.run({ ops: [{ op: "remove", path: "/elements/99" }] }, ""));
    expect(gen.rejected).toBe(MAX_REJECTED);
    expect(last).toMatch(/Stop calling the spec tools and tell the user/);
    expect(text(await tools.mograph_build_explainer.run({ title: "T", reason: "A process in steps.", scenes: [] }, ""))).toMatch(/Stop calling the spec tools and tell the user/);
    expect(commits).toEqual([]);
  });
});
