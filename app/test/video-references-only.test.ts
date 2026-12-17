/**
 * Generate Video with no source frame: the references plugged into the
 * prompt are the whole input (`VideoGenOptions.withoutSource`, set by main
 * from `planVideoInputs`). Per provider:
 *
 * - nothing is put in front of the references: never the shot's frame, and
 *   no reference is moved into a start-frame slot to stand in for a source;
 * - they upload in chip order, and the prompt's labels follow that order;
 * - a model (or transport) that can only animate a start frame refuses by
 *   name before anything is sent;
 * - a chip with nothing to send, or the pinned `@[source]` tag, refuses.
 *
 * Fakes stand in for each vendor: the Higgsfield and OpenArt CLIs through
 * their injected runner, the OpenArt MCP through a fake McpManager.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool } from "@core";
import type { McpManager } from "../src/main/mcp.js";
import { HiggsfieldCliProvider, HIGGSFIELD_CLI_ID_PREFIX, type CliRun, type CliRunResult } from "../src/main/providers/higgsfield-cli.js";
import { OpenArtClient } from "../src/main/providers/openart.js";
import { OpenArtCliProvider } from "../src/main/providers/openart-cli.js";
import { applyGraphShotPatch, loadProduction, saveProduction, resetProductionLoadCacheForTests } from "../src/main/productions.js";
import { classicVideoPromptPatch, classicVideoPromptText } from "../src/shared/graph/render.js";
import { planVideoInputs } from "../src/shared/video-inputs.js";
import { magicReferenceLabels } from "../src/shared/sequence-magic.js";
import type { Production, ProductionShot, VideoGenOptions } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-refs-only-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  nativeImage: {
    createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }),
    createFromPath: () => ({ isEmpty: () => true }),
  },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
}));

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

beforeEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---- production fixture -----------------------------------------------------

const FRAME = "shot-frame-bytes";
const HERO = "hero-bytes";
const VILLAIN = "villain-bytes";

/** A production folder with a shot frame and two references on disk; "Ghost"
 *  is a reference whose file is gone, "Watercolor" a style-only reference. */
function prodDir(name: string): Production {
  const folder = path.join(dataDir, name);
  fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
  fs.mkdirSync(path.join(folder, "references"), { recursive: true });
  fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from(FRAME));
  fs.writeFileSync(path.join(folder, "references", "hero.png"), Buffer.from(HERO));
  fs.writeFileSync(path.join(folder, "references", "villain.png"), Buffer.from(VILLAIN));
  fs.writeFileSync(path.join(folder, "references", "watercolor.png"), Buffer.from("style-bytes"));
  return {
    meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [],
    characters: [],
    products: [],
    references: [
      { id: "r1", name: "Hero", imagePath: "references/hero.png", shotIds: [] },
      { id: "r2", name: "Villain", imagePath: "references/villain.png", shotIds: [] },
      { id: "r3", name: "Ghost", imagePath: "references/ghost.png", shotIds: [] },
      { id: "r4", name: "Watercolor", imagePath: "references/watercolor.png", shotIds: [], styleOnly: true },
    ],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  } as Production;
}

/** The shot HAS a frame: a references-only job must still never send it. */
const framedShot = (): ProductionShot => ({ id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" });
const framelessShot = (): ProductionShot => ({ id: "s1", number: "0100", audio: "", visual: "" });

function stubFetch(): () => void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => Uint8Array.from([7, 7]).buffer as ArrayBuffer })) as unknown as typeof fetch;
  return () => { globalThis.fetch = realFetch; };
}

// ---- Higgsfield CLI ---------------------------------------------------------

const ok = (stdout: string): CliRunResult => ({ code: 0, stdout, stderr: "" });
type Handler = (args: string[]) => CliRunResult;

const HIGGS_MODELS: Record<string, unknown[]> = {
  // Reference arrays: references alone are fine.
  seedance_2_0: [
    { name: "duration", type: "integer", default: 5, required: false },
    { name: "start_image", type: "object|null", default: null, required: false },
    { name: "image_references", type: "array", default: null, required: false },
    { name: "video_references", type: "array", default: null, required: false },
    { name: "prompt", type: "string", default: null, required: true },
  ],
  seedance_2_5: [
    { name: "duration", type: "integer", default: 5, required: false },
    { name: "mode", type: "string", default: "t2v", required: false, enum: ["t2v", "omni_reference"] },
    { name: "start_image", type: "object|null", default: null, required: false },
    { name: "image_references", type: "array", default: null, required: false },
    { name: "prompt", type: "string", default: null, required: true },
  ],
  // Start/end frames only (live Kling 3.0 shape): no reference input.
  kling3_0: [
    { name: "duration", type: "integer", default: 5, required: false },
    { name: "start_image", type: "object|null", default: null, required: false },
    { name: "end_image", type: "object|null", default: null, required: false },
  ],
  // The legacy single `image` slot (live Veo 3 shape).
  veo3: [
    { name: "prompt", type: "string", default: null, required: true },
    { name: "image", type: "object|null", default: null, required: false },
  ],
  // A reference array, but the start frame is required.
  needs_start: [
    { name: "start_image", type: "object|null", default: null, required: true },
    { name: "image_references", type: "array", default: null, required: false },
    { name: "prompt", type: "string", default: null, required: true },
  ],
};

const MEDIA_FLAGS = ["--start-image", "--end-image", "--image", "--image-references", "--video-references", "--audio-references"];

/** Every media flag on the argv with the bytes of the file it names, in order. */
function mediaOnArgv(args: string[]): { flag: string; bytes: string }[] {
  const out: { flag: string; bytes: string }[] = [];
  args.forEach((a, i) => {
    if (MEDIA_FLAGS.includes(a)) out.push({ flag: a, bytes: fs.readFileSync(args[i + 1]).toString() });
  });
  return out;
}

function higgsfield(model: string): { provider: HiggsfieldCliProvider; calls: string[][]; created: { args: string[]; media: { flag: string; bytes: string }[] }[] } {
  const calls: string[][] = [];
  const created: { args: string[]; media: { flag: string; bytes: string }[] }[] = [];
  const jobId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const handler: Handler = (args) => {
    const verb = args.slice(0, 2).join(" ");
    if (verb === "model list") return ok(JSON.stringify(Object.keys(HIGGS_MODELS).map((m) => ({ job_type: m, name: m, description: "Video." }))));
    if (verb === "model get") {
      const params = HIGGS_MODELS[args[2]];
      return params ? ok(JSON.stringify({ display_name: args[2], job_type: args[2], type: "video", params })) : { code: 1, stdout: "", stderr: `Unknown model: ${args[2]}` };
    }
    if (verb === "generate create" && args[2] === model) {
      // Read the temp files now: they are removed once the call returns.
      created.push({ args: args.slice(2), media: mediaOnArgv(args) });
      return ok(JSON.stringify({ job_id: jobId }));
    }
    if (verb === "generate wait") return ok(JSON.stringify([{ id: jobId, status: "succeeded", video_url: "https://example.invalid/clip.mp4" }]));
    if (verb === "generate cost") return ok(JSON.stringify({ credits: 1 }));
    if (verb === "account status") return ok(JSON.stringify({ credits: 100 }));
    throw new Error(`No fake handler for higgs args "${args.join(" ")}"`);
  };
  const run: CliRun = async (args) => {
    calls.push(args);
    return handler(args);
  };
  return { provider: new HiggsfieldCliProvider({ binary: () => "higgsfield", run }), calls, created };
}

const opts = (model: string, prompt: string, extra: Partial<VideoGenOptions> = {}): VideoGenOptions => ({
  model: `${HIGGSFIELD_CLI_ID_PREFIX}${model}`, resolution: "720p", durationSec: 5, prompt, refsOnly: true, withoutSource: true, ...extra,
});

const promptOf = (args: string[]): string => args[args.indexOf("--prompt") + 1];

describe("Higgsfield CLI: a video from the prompt's references alone", () => {
  it("sends only the references, in chip order, labelled from reference image 1 — never the shot's frame", async () => {
    const h = higgsfield("seedance_2_0");
    const restore = stubFetch();
    try {
      await h.provider.generateVideoClip(prodDir("hf-order"), framedShot(), opts("seedance_2_0", "@[Villain] corners @[Hero] in the rain"), () => {});
    } finally { restore(); }
    expect(h.created).toHaveLength(1);
    const { args, media } = h.created[0];
    expect(media).toEqual([
      { flag: "--image-references", bytes: VILLAIN },
      { flag: "--image-references", bytes: HERO },
    ]);
    expect(media.some((m) => m.bytes === FRAME)).toBe(false);
    expect(promptOf(args)).toBe("Villain (reference image 1) corners Hero (reference image 2) in the rain");
  });

  it("runs on a shot that has no frame at all", async () => {
    const h = higgsfield("seedance_2_0");
    const restore = stubFetch();
    try {
      await h.provider.generateVideoClip(prodDir("hf-frameless"), framelessShot(), opts("seedance_2_0", "@[Hero] waves"), () => {});
    } finally { restore(); }
    expect(h.created[0].media).toEqual([{ flag: "--image-references", bytes: HERO }]);
    expect(promptOf(h.created[0].args)).toBe("Hero (reference image 1) waves");
  });

  it("keeps the established order: a clip wired into the prompt (no chip) uploads before the chips", async () => {
    const h = higgsfield("seedance_2_0");
    const restore = stubFetch();
    try {
      await h.provider.generateVideoClip(prodDir("hf-clip"), framelessShot(), opts("seedance_2_0", "Match the motion, keep @[Hero]"), () => {}, undefined,
        [{ name: "Video #2", dataUrl: `data:video/mp4;base64,${Buffer.from("clip-bytes").toString("base64")}` }]);
    } finally { restore(); }
    expect(h.created[0].media).toEqual([
      { flag: "--video-references", bytes: "clip-bytes" },
      { flag: "--image-references", bytes: HERO },
    ]);
    // Labels count what was sent: the clip is 1, so the chip is 2.
    expect(promptOf(h.created[0].args)).toBe("Match the motion, keep Hero (reference image 2)");
  });

  it("puts Seedance 2.5 in its reference mode", async () => {
    const h = higgsfield("seedance_2_5");
    const restore = stubFetch();
    try {
      await h.provider.generateVideoClip(prodDir("hf-s25"), framelessShot(), opts("seedance_2_5", "@[Hero] runs"), () => {});
    } finally { restore(); }
    const { args, media } = h.created[0];
    expect(media).toEqual([{ flag: "--image-references", bytes: HERO }]);
    expect(args[args.indexOf("--mode") + 1]).toBe("omni_reference");
  });

  it.each([
    ["kling3_0", /"kling3_0" only animates a start frame \(it has no reference input\), so it can't make a video from the prompt's references alone/],
    ["veo3", /"veo3" only animates a start frame \(it has no reference input\)/],
    ["needs_start", /"needs_start" needs a start frame, so it can't make a video from the prompt's references alone/],
  ])("refuses %s by name before anything is sent, instead of moving a reference into its start slot", async (model, message) => {
    const h = higgsfield(model);
    await expect(
      h.provider.generateVideoClip(prodDir(`hf-limit-${model}`), framedShot(), opts(model, "@[Hero] waves"), () => {})
    ).rejects.toThrow(message);
    expect(h.created).toHaveLength(0);
    expect(h.calls.some((c) => c[0] === "generate")).toBe(false);
  });

  it("refuses the pinned @[source] tag with no source behind it (it would otherwise name the first reference)", async () => {
    const h = higgsfield("seedance_2_0");
    await expect(
      h.provider.generateVideoClip(prodDir("hf-source-tag"), framedShot(), opts("seedance_2_0", "@[source]\n\n@[Hero] recreates this"), () => {})
    ).rejects.toThrow(/cites @\[source\], but this video has no source frame/);
    expect(h.created).toHaveLength(0);
  });

  it("refuses a chip whose reference has nothing to send, naming it, rather than send the rest", async () => {
    const h = higgsfield("seedance_2_0");
    await expect(
      h.provider.generateVideoClip(prodDir("hf-missing"), framedShot(), opts("seedance_2_0", "@[Hero] meets @[Ghost]"), () => {})
    ).rejects.toThrow(/"Ghost" is plugged into the prompt but has no image, clip or sound Cascade can read/);
    expect(h.created).toHaveLength(0);
  });

  it("refuses when only a style reference is left (style is prompt text, it never uploads)", async () => {
    const h = higgsfield("seedance_2_0");
    await expect(
      h.provider.generateVideoClip(prodDir("hf-style"), framedShot(), opts("seedance_2_0", "In the manner of @[Watercolor]"), () => {})
    ).rejects.toThrow(/No source frame and no reference to send/);
    expect(h.created).toHaveLength(0);
  });

  it("refuses a reference the model can't take instead of quietly leaving it out", async () => {
    const h = higgsfield("needs_audio");
    HIGGS_MODELS.needs_audio = [
      { name: "image_references", type: "array", default: null, required: false },
      { name: "prompt", type: "string", default: null, required: true },
    ];
    try {
      await expect(
        h.provider.generateVideoClip(prodDir("hf-drop"), framelessShot(), opts("needs_audio", "@[Hero] and the clip"), () => {}, undefined,
          [{ name: "Video #2", dataUrl: "data:video/mp4;base64,AAAA" }])
      ).rejects.toThrow(/Reference "Video #2" isn't accepted as a video reference on needs_audio, and with no source frame every reference plugged into the prompt has to send/);
      expect(h.created).toHaveLength(0);
    } finally {
      delete HIGGS_MODELS.needs_audio;
    }
  });

  it("with a source, nothing changes: the shot's frame still goes first and the chips count from 2", async () => {
    const h = higgsfield("seedance_2_0");
    const restore = stubFetch();
    try {
      await h.provider.generateVideoClip(prodDir("hf-with-source"), framedShot(), opts("seedance_2_0", "@[Hero] waves", { withoutSource: undefined }), () => {});
    } finally { restore(); }
    expect(h.created[0].media).toEqual([
      { flag: "--image-references", bytes: FRAME },
      { flag: "--image-references", bytes: HERO },
    ]);
    expect(promptOf(h.created[0].args)).toBe("Hero (reference image 2) waves");
  });
});

// ---- OpenArt MCP ------------------------------------------------------------

interface FakeReply { text?: string; images?: Buffer[]; uris?: string[] }
type McpHandler = (args: Record<string, unknown>) => string | FakeReply;

function fakeMcp(handlers: Record<string, McpHandler>): McpManager {
  const toolMap: Record<string, AgentTool> = {};
  for (const t of Object.keys(handlers)) {
    toolMap[`openart__${t}`] = {
      requiresApproval: true,
      definition: { type: "function", function: { name: t, description: "", parameters: {} } },
      run: async () => "",
    } as AgentTool;
  }
  const call = async (tool: string, args: Record<string, unknown>): Promise<string | FakeReply> => {
    const h = handlers[tool];
    if (!h) throw new Error(`No fake handler for openart tool "${tool}"`);
    return h(args);
  };
  return {
    getTools: () => toolMap,
    callRaw: async (_s: string, tool: string, args: Record<string, unknown>) => {
      const out = await call(tool, args);
      return typeof out === "string" ? out : out.text ?? "";
    },
    callRawFull: async (_s: string, tool: string, args: Record<string, unknown>) => {
      const out = await call(tool, args);
      return typeof out === "string" ? { text: out, images: [] } : { text: out.text ?? "", images: out.images ?? [] };
    },
    callRawContent: async (_s: string, tool: string, args: Record<string, unknown>) => {
      const out = await call(tool, args);
      return typeof out === "string" ? { text: out, images: [], uris: [] } : { text: out.text ?? "", images: out.images ?? [], uris: out.uris ?? [] };
    },
  } as unknown as McpManager;
}

/** An OpenArt model whose forms are `forms` (mode → properties). Records the
 *  uploads (by their bytes) and the generate call. */
function openArt(forms: Record<string, Record<string, unknown>>, opts2: { failUpload?: boolean } = {}) {
  const uploads: string[] = [];
  const generated: Record<string, unknown>[] = [];
  let signs = 0;
  const mcp = fakeMcp({
    openart_model_list: () => JSON.stringify([{
      model: "omni-x", displayName: "Omni X",
      modes: { video: Object.keys(forms).map((mode) => ({ mode })) },
    }]),
    openart_model_form_get: (args) => JSON.stringify({ jsonSchema: { properties: forms[String(args.mode)] ?? {} } }),
    openart_upload_sign: () => {
      signs += 1;
      if (opts2.failUpload) throw new Error("sign refused");
      return JSON.stringify({ signURL: `https://example.invalid/sign/${signs}`, visualReference: { id: `vr-${signs}`, url: `https://example.invalid/vr/${signs}`, type: "image" } });
    },
    openart_generate_video: (args) => {
      generated.push(args);
      return '{"status":"PENDING","historyId":"h-refs","pollAfterSeconds":0}';
    },
    openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
  });
  return { client: new OpenArtClient(mcp), uploads, generated };
}

describe("Magic Sequence Prompt: what the node lists is what the provider sends", () => {
  it("uploads the chips in order, skips the style reference, and labels each as the node's reference list says", async () => {
    const h = higgsfield("seedance_2_0");
    const restore = stubFetch();
    const prompt = "[0:00–0:03] @[Hero] on the pier, painted like @[Watercolor].\n[0:03–0:05] @[Villain] steps out.";
    try {
      // A Magic run: main sends it references-only, no frame, nothing else.
      await h.provider.generateVideoClip(prodDir("hf-magic"), framedShot(), opts("seedance_2_0", prompt), () => {}, undefined, []);
    } finally { restore(); }
    const { args, media } = h.created[0];
    expect(media).toEqual([
      { flag: "--image-references", bytes: HERO },
      { flag: "--image-references", bytes: VILLAIN },
    ]);
    const labels = magicReferenceLabels([
      { id: "r1", name: "Hero" },
      { id: "r4", name: "Watercolor", styleOnly: true },
      { id: "r2", name: "Villain" },
    ]);
    expect(labels.map((l) => l.label)).toEqual(["reference image 1", "style, sent as words only", "reference image 2"]);
    const sent = promptOf(args);
    for (const l of labels.filter((x) => x.uploads)) expect(sent).toContain(`${l.name} (${l.label})`);
    // The timecodes go out as written.
    expect(sent).toContain("[0:00–0:03]");
    expect(sent).toContain("[0:03–0:05] Villain (reference image 2) steps out.");
  });
});

function stubUploadFetch(uploads: string[]): () => void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    if (init?.body) uploads.push(Buffer.from(init.body as Buffer).toString());
    return { ok: true };
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = realFetch; };
}

describe("OpenArt MCP: a video from the prompt's references alone", () => {
  it("uploads only the references, in chip order, into the form's reference array — never a start frame", async () => {
    const o = openArt({
      image2video: { startFrame: { type: "object", properties: { url: {} } } },
      element2video: { elements: { type: "array", items: {} } },
    });
    const restore = stubUploadFetch(o.uploads);
    try {
      await o.client.generateVideoClip(prodDir("oa-order"), framedShot(), {
        model: "omni-x", resolution: "1080p", durationSec: 5, prompt: "@[Villain] corners @[Hero]", refsOnly: true, withoutSource: true,
      }, () => {});
    } finally { restore(); }
    expect(o.uploads).toEqual([VILLAIN, HERO]);
    expect(o.generated).toHaveLength(1);
    const args = o.generated[0] as { mode: string; params: Record<string, unknown> };
    expect(args.mode).toBe("element2video");
    expect(args.params.startFrame).toBeUndefined();
    expect((args.params.elements as { id: string }[]).map((e) => e.id)).toEqual(["vr-1", "vr-2"]);
    expect(args.params.prompt).toBe("Villain (reference image 1) corners Hero (reference image 2)");
  });

  it("refuses a model whose form only takes a start frame, by name, before uploading anything", async () => {
    const o = openArt({ image2video: { startFrame: { type: "object", properties: { url: {} } } } });
    const restore = stubUploadFetch(o.uploads);
    try {
      await expect(o.client.generateVideoClip(prodDir("oa-start-only"), framedShot(), {
        model: "omni-x", resolution: "1080p", durationSec: 5, prompt: "@[Hero] waves", refsOnly: true, withoutSource: true,
      }, () => {})).rejects.toThrow(/"omni-x" only animates a start frame \(its image2video form has no reference input\), so it can't make a video from the prompt's references alone/);
    } finally { restore(); }
    expect(o.uploads).toEqual([]);
    expect(o.generated).toHaveLength(0);
  });

  it("stops (sends nothing) when a reference fails to upload", async () => {
    const o = openArt({ element2video: { elements: { type: "array", items: {} } } }, { failUpload: true });
    // Bytes of its own: uploads are cached by content, and the test above
    // already uploaded the shared Hero image.
    const prod = prodDir("oa-upload-fail");
    fs.writeFileSync(path.join(prod.meta.folder, "references", "hero.png"), Buffer.from("hero-bytes-not-uploaded-yet"));
    const restore = stubUploadFetch(o.uploads);
    try {
      await expect(o.client.generateVideoClip(prod, framedShot(), {
        model: "omni-x", resolution: "1080p", durationSec: 5, prompt: "@[Hero] waves", refsOnly: true, withoutSource: true,
      }, () => {})).rejects.toThrow(/Reference "Hero" couldn't be uploaded .*with no source frame every reference plugged into the prompt has to send/);
    } finally { restore(); }
    expect(o.generated).toHaveLength(0);
  });
});

// ---- OpenArt CLI ------------------------------------------------------------

describe("OpenArt CLI: a video from the prompt's references alone", () => {
  it("refuses: its only media slot is a start frame (named as this transport's limit), and nothing runs", async () => {
    const calls: string[][] = [];
    const run: CliRun = async (args) => {
      calls.push(args);
      throw new Error(`nothing should run: ${args.join(" ")}`);
    };
    const p = new OpenArtCliProvider({ binary: () => "openart", run });
    await expect(p.generateVideoClip(prodDir("oacli"), framedShot(), {
      model: "openart-cli:kling-3-omni", resolution: "720p", durationSec: 5, prompt: "@[Hero] waves", refsOnly: true, withoutSource: true,
    }, () => {})).rejects.toThrow(/The OpenArt CLI only sends a start frame for video \(it has no reference input\), so it can't make a video from the prompt's references alone/);
    expect(calls).toEqual([]);
  });
});

// ---- main/index.ts, as text -------------------------------------------------
// The two Generate Video handlers live in the Electron main entry (no unit
// harness can call them): pin that each decides with the shared rule, before
// its provider call, and that the node view still records on the node only.

describe("main: both Generate Video handlers decide with planVideoInputs before anything is sent", () => {
  const mainSource = (): string => fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");
  const block = (src: string, marker: string): string => {
    const start = src.indexOf(marker);
    expect(start, marker).toBeGreaterThanOrEqual(0);
    const stop = src.indexOf('\n  handle("', start + marker.length);
    return src.slice(start, stop < 0 ? undefined : stop);
  };
  const inOrder = (code: string, needles: string[], where: string): void => {
    let at = -1;
    for (const needle of needles) {
      const next = code.indexOf(needle, at + 1);
      expect(next, `${where}: ${needle}`).toBeGreaterThan(at);
      at = next;
    }
  };

  it("classic: no frame is no longer a refusal by itself — the plan decides, on the final prompt", () => {
    const code = block(mainSource(), 'handle("production:generateVideo"');
    expect(code).not.toContain("Generate or import a frame for this shot first");
    inOrder(code, [
      "clean.prompt = applyRefSwapsToPrompt(clean.prompt, classicSwaps);",
      "clean.prompt = withNoMusicInstruction(clean.prompt);",
      // Generators wired straight into the prompt count as its references
      // (their takes upload, bug #46).
      'const classicPlan = planVideoInputs({ surface: "classic", hasSource: !!frameRel, prompt: clean.prompt, wiredReferences: classicGens.refs.length, unsentReferences: classicGens.unsent });',
      'if (classicPlan.mode === "refused") throw new Error(classicPlan.message);',
      "clean.withoutSource = true;",
      "classicProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, undefined, classicGens.refs)",
      // The classic flow still wires its take to the shot's output.
      'completeVideoGeneration(shot, "vid0", rel, clean.prompt, clean.model, "classic");',
    ], "generateVideo");
  });

  it("node: the plan sees the wired Source, the wired references and the ones with nothing to send; the take stays on the node", () => {
    const code = block(mainSource(), 'handle("production:generateVideoNode"');
    inOrder(code, [
      "const { refs: extraRefs, unsent: nodeUnsent, missing: nodeMissing } = resolveGenRefIds(p, shot, effectiveRefIds, nodeClipFiles);",
      "const nodePlan = planVideoInputs({",
      'surface: "node",',
      "hasSource: !!sourcePath || !!shot.artwork?.trim(),",
      "sourceWired: !!genNode?.source,",
      "prompt: clean.prompt,",
      "wiredReferences: extraRefs.length,",
      "unsentReferences: [...nodeUnsent, ...nodeMissing],",
      'if (nodePlan.mode === "refused") throw new Error(nodePlan.message);',
      'if (nodePlan.mode === "references") clean.withoutSource = true;',
      "nodeProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, sourcePath, extraRefs)",
      // Node view never wires Frame Output on its own.
      'completeVideoGeneration(shot, nodeId, rel, clean.prompt, clean.model, "node");',
    ], "generateVideoNode");
  });

  it("only main sets withoutSource: the renderer never sends it", () => {
    const rendererDir = path.resolve(__dirname, "../src/renderer/src");
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name) && fs.readFileSync(full, "utf8").includes("withoutSource")) hits.push(full);
      }
    };
    walk(rendererDir);
    expect(hits).toEqual([]);
  });
});

// ---- reopen ---------------------------------------------------------------

describe("a references-only setup survives saving and reopening the project", () => {
  function savedProduction(id: string, shot: ProductionShot): Production {
    const p = prodDir(`persist-${id}`);
    p.meta.id = id;
    p.scenes = [{ number: 1, title: "Scene 1", shots: [shot] }];
    saveProduction(p);
    return p;
  }
  function reopened(id: string): ProductionShot {
    resetProductionLoadCacheForTests();
    const p = loadProduction(id);
    expect(p).not.toBeNull();
    return p!.scenes[0].shots[0];
  }
  const editAndSave = (id: string, edit: (shot: ProductionShot) => Partial<ProductionShot>): void => {
    resetProductionLoadCacheForTests();
    const p = loadProduction(id)!;
    const shot = p.scenes[0].shots[0];
    p.scenes[0].shots[0] = applyGraphShotPatch(shot, edit(shot));
    saveProduction(p);
  };

  it("the storyboard dialog's prompt lands on vid0, so both views read it back after a reopen", () => {
    savedProduction("persist-classic", { ...framelessShot(), graphVideoNodes: [] });
    editAndSave("persist-classic", (shot) => classicVideoPromptPatch(shot, "@[Hero] meets @[Villain]"));
    const shot = reopened("persist-classic");
    expect(classicVideoPromptText(shot)).toBe("@[Hero] meets @[Villain]");
    expect(shot.graphVideoNodes?.find((n) => n.id === "vid0")?.prompt).toBe("@[Hero] meets @[Villain]");
    expect(shot.artwork).toBeUndefined();
    expect(planVideoInputs({ surface: "classic", hasSource: false, prompt: classicVideoPromptText(shot) })).toEqual({ mode: "references" });
  });

  it("an edit to an existing vid0 keeps the node's own fields and adds no source", () => {
    savedProduction("persist-vid0", { ...framelessShot(), graphVideoNodes: [{ id: "vid0", prompt: "old", model: "omni-x", durationSec: 8 }] });
    editAndSave("persist-vid0", (shot) => classicVideoPromptPatch(shot, "@[Hero] waves"));
    const vid0 = reopened("persist-vid0").graphVideoNodes?.find((n) => n.id === "vid0");
    expect(vid0).toMatchObject({ id: "vid0", prompt: "@[Hero] waves", model: "omni-x", durationSec: 8 });
    expect(vid0?.source).toBeUndefined();
  });

  it("a shot whose video nodes were never built keeps the prompt (the flat field both views read) through a reopen", () => {
    savedProduction("persist-legacy", framelessShot());
    editAndSave("persist-legacy", (shot) => {
      expect(shot.graphVideoNodes).toBeUndefined();
      return classicVideoPromptPatch(shot, "@[Hero] waves");
    });
    const shot = reopened("persist-legacy");
    expect(classicVideoPromptText(shot)).toBe("@[Hero] waves");
  });

  it("the node view's sourceless video node reopens sourceless, with Frame Output not wired to it", () => {
    savedProduction("persist-node", {
      ...framelessShot(),
      graphVideoNodes: [{ id: "vid0", prompt: "@[Hero] runs", refIds: ["r1"] }],
    });
    const shot = reopened("persist-node");
    const vid0 = shot.graphVideoNodes?.find((n) => n.id === "vid0");
    expect(vid0).toMatchObject({ prompt: "@[Hero] runs", refIds: ["r1"] });
    expect(vid0?.source).toBeUndefined();
    expect(shot.graphOutputVideoNodeId).toBeUndefined();
    expect(shot.graphOutputSource).not.toBe("videogen");
    expect(planVideoInputs({ surface: "node", hasSource: false, sourceWired: !!vid0?.source, prompt: vid0?.prompt ?? "", wiredReferences: 1 })).toEqual({ mode: "references" });
  });
});
