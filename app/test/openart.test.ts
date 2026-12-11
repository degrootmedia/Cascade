/**
 * OpenArtClient tests — the module's interface IS the test surface.
 *
 * The McpManager is injected, so a fake substitutes for the live OpenArt MCP
 * server: canned tool replies drive the parsing, option-assignment, positional
 * citation
 * and async-wait logic exactly as the real server would. Electron is mocked so
 * the pipeline module (nativeImage) loads in a plain node process.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool } from "@core";
import type { McpManager } from "../src/main/mcp.js";
import { OpenArtClient, videoRefsAssign } from "../src/main/providers/openart.js";
import { openArtCreationResultUrls, openArtCreationStatus } from "../src/main/providers/openart-core.js";
import { ResultUnavailableError } from "../src/main/providers/download.js";
import { VIDEO_REF_MAX_HEIGHT, ref720pName } from "../src/main/video-ref.js";
import { resolvePromptRefs } from "../src/main/providers/refs.js";
import type { PendingImageGen, PendingVideoGen, Production, ProductionShot } from "../src/shared/ipc.js";
import { isImageModel, isVideoModel } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-openart-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }),
    createFromPath: () => ({ isEmpty: () => true }),
  },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
}));

// pipeline.ts imports scripting.ts for its text-extraction helpers; the OpenArt
// tests never touch them, and scripting's dynamic pdf-parse import doesn't
// resolve under Vitest — so the module is replaced with a factory instead.
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

// ---- fake McpManager -------------------------------------------------------

interface FakeReply {
  text?: string;
  images?: Buffer[];
  uris?: string[];
}

type Handler = (args: Record<string, unknown>) => string | FakeReply | Promise<string | FakeReply>;

/** A McpManager whose openart__ tools answer from a canned reply map. */
function fakeMcp(handlers: Record<string, Handler>, tools: string[] = Object.keys(handlers)): McpManager {
  const toolMap: Record<string, AgentTool> = {};
  for (const t of tools) {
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
  const m = {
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
      return typeof out === "string"
        ? { text: out, images: [], uris: [] }
        : { text: out.text ?? "", images: out.images ?? [], uris: out.uris ?? [] };
    },
  };
  return m as unknown as McpManager;
}

// ---- fixture ---------------------------------------------------------------

function makeProduction(overrides: Partial<Production> = {}): Production {
  return {
    meta: { id: "prod-1", name: "Test Production", folder: "C:/workspace/test-production", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    currentStep: 1,
    visualStyle: "",
    styles: [],
    scenes: [],
    characters: [],
    products: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    ...overrides,
  };
}

/** The receipt a job reported through its `onPending` callback: the last one
 *  seen (the provider never puts it on the shot). */
function lastReceipt<T extends object>(seen: (T | null)[]): T {
  const recs = seen.filter((r): r is T => r !== null);
  if (!recs.length) throw new Error("no receipt was reported");
  return recs[recs.length - 1];
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---- tests -----------------------------------------------------------------

describe("OpenArtClient.listModelChoices", () => {
  it("parses the model list and classifies image/video input + cost (no synthetic Auto)", async () => {
    const mcp = fakeMcp({
      openart_model_list: () =>
        JSON.stringify([
          { model: "foo-video", displayName: "Foo Video", media: ["image"], modes: ["video"] },
          { model: "bar-img", displayName: "Bar Img", media: ["image"], cost: 4 },
        ]),
    });
    const choices = await new OpenArtClient(mcp).listModelChoices();
    expect(choices).toHaveLength(2);
    expect(choices.some((c) => c.id === "auto")).toBe(false);
    expect(choices[0]).toMatchObject({ id: "foo-video", imageInput: true, videoInput: true });
    expect(choices[1]).toMatchObject({ id: "bar-img", videoInput: false, cost: 4 });
  });

  it("tolerates fenced replies with stray prose", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => '```json\n{ "models": [ { "id": "m1", "name": "M1" } ] }\n``` done',
    });
    const choices = await new OpenArtClient(mcp).listModelChoices();
    expect(choices).toHaveLength(1);
    expect(choices[0].id).toBe("m1");
  });

  it("classifies image-only models as non-video even when the description mentions video", async () => {
    const mcp = fakeMcp({
      openart_model_list: () =>
        JSON.stringify([
          {
            model: "wan-2-7-text-to-image",
            displayName: "Wan 2.7 Image",
            media: ["image"],
            modes: ["text-to-image"],
            description: "Create stunning images and videos from a text prompt.",
          },
          {
            model: "grok-imagine-2-0",
            displayName: "Grok Imagine Image 2.0",
            media: ["image"],
            modes: [],
            description: "Photorealistic images and short video clips.",
          },
          { model: "veo-3-1", displayName: "Veo 3.1", media: ["image"], modes: ["video"], description: "Generates video." },
        ]),
    });
    const choices = await new OpenArtClient(mcp).listModelChoices();
    expect(choices.find((c) => c.id === "wan-2-7-text-to-image")).toMatchObject({ imageInput: true, videoInput: false });
    expect(choices.find((c) => c.id === "grok-imagine-2-0")).toMatchObject({ imageInput: true, videoInput: false });
    expect(choices.find((c) => c.id === "veo-3-1")).toMatchObject({ imageInput: true, videoInput: true });
  });

  it("parses the media-keyed `modes` object (real shape) and captures video-mode spellings", async () => {
    const mcp = fakeMcp({
      openart_model_list: () =>
        JSON.stringify([
          {
            id: "wan2-7-image",
            displayName: "Wan 2.7 Image",
            // Real entries warn about the video siblings in the description.
            description: "Wan 2.7 Image - strongest on in-image text. Note this is the IMAGE model; the separately-listed Wan 2.7 and Wan 3.0 are video.",
            modes: { image: [{ mode: "text2image" }, { mode: "image2image" }] },
          },
          {
            id: "gemini-omni-flash",
            displayName: "Gemini Omni Flash",
            description: "Text-, image-, and reference/element-to-video.",
            modes: { video: [{ mode: "text2video" }, { mode: "image2video" }, { mode: "element2video" }] },
          },
        ]),
    });
    const choices = await new OpenArtClient(mcp).listModelChoices();
    expect(choices.find((c) => c.id === "wan2-7-image")).toMatchObject({ videoInput: false });
    expect(choices.find((c) => c.id === "gemini-omni-flash")).toMatchObject({
      videoInput: true,
      videoModes: ["text2video", "image2video", "element2video"],
    });
  });

  it("falls back to the description only when structured fields carry no modality signal", async () => {
    const mcp = fakeMcp({
      openart_model_list: () =>
        JSON.stringify([
          { model: "mystery-img", displayName: "Mystery", description: "A great image model." },
          { model: "mystery-vid", displayName: "Mystery Vid", description: "A great video model." },
        ]),
    });
    const choices = await new OpenArtClient(mcp).listModelChoices();
    expect(choices.find((c) => c.id === "mystery-img")).toMatchObject({ imageInput: true, videoInput: false });
    expect(choices.find((c) => c.id === "mystery-vid")).toMatchObject({ imageInput: false, videoInput: true });
  });
});

describe("OpenArtClient discovery resilience", () => {
  const LIST = JSON.stringify([
    { model: "img-a", displayName: "Img A", modes: { image: [{ mode: "text2image" }] } },
    { model: "vid-b", displayName: "Vid B", modes: { video: [{ mode: "text2video" }] } },
  ]);

  it("retries a transient discovery failure instead of giving up after one attempt", async () => {
    let calls = 0;
    const mcp = fakeMcp({
      openart_model_list: () => {
        calls++;
        if (calls < 3) throw new Error("MCP server \"openart\" is not connected");
        return LIST;
      },
    });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0, 0] });
    const choices = await client.listModelChoices();
    expect(choices.map((c) => c.id)).toEqual(["img-a", "vid-b"]);
    expect(calls).toBe(3);
  });

  it("keeps the last good list when a later discovery returns empty", async () => {
    let reply = LIST;
    const mcp = fakeMcp({ openart_model_list: () => reply });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0, 0] });
    expect(await client.listModelChoices()).toHaveLength(2);
    reply = JSON.stringify({ balance: 7, models: [] });
    client.refreshProbes();
    const choices = await client.listModelChoices();
    expect(choices.map((c) => c.id)).toEqual(["img-a", "vid-b"]);
  });

  it("keeps the last good list when a later discovery fails outright", async () => {
    let down = false;
    const mcp = fakeMcp({
      openart_model_list: () => {
        if (down) throw new Error("timeout: openart.openart_model_list (120s)");
        return LIST;
      },
    });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0, 0] });
    expect(await client.listModelChoices()).toHaveLength(2);
    down = true;
    client.refreshProbes();
    const choices = await client.listModelChoices();
    expect(choices.map((c) => c.id)).toEqual(["img-a", "vid-b"]);
  });

  it("reports a truthful discovery state across failure → success", async () => {
    let down = true;
    const mcp = fakeMcp({
      openart_model_list: () => {
        if (down) throw new Error("MCP server \"openart\" is not connected");
        return LIST;
      },
    });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0] });
    await expect(client.listModelChoices()).rejects.toThrow(/not connected/);
    expect(client.modelDiscovery()).toMatchObject({ state: "error", modelCount: 0, stale: false });
    down = false;
    client.refreshProbes();
    await client.listModelChoices();
    expect(client.modelDiscovery()).toMatchObject({ state: "ok", modelCount: 2, stale: false });
  });

  it("an empty discovery with no last good reports the empty state and throws", async () => {
    const mcp = fakeMcp({ openart_model_list: () => JSON.stringify({ balance: 3, models: [] }) });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0] });
    await expect(client.listModelChoices()).rejects.toThrow(/no models/);
    expect(client.modelDiscovery()).toMatchObject({ state: "empty", modelCount: 0, stale: false });
  });

  it("a recovered discovery populates both picker pools (the list every surface reads)", async () => {
    // Both UI surfaces read listModelChoices: the tool pickers filter it
    // with isImageModel/isVideoModel, the Model Customizer lists it whole.
    let down = true;
    const mcp = fakeMcp({
      openart_model_list: () => {
        if (down) throw new Error("MCP server \"openart\" is not connected");
        return LIST;
      },
    });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0] });
    await expect(client.listModelChoices()).rejects.toThrow();
    down = false;
    client.refreshProbes();
    const choices = await client.listModelChoices();
    expect(choices.filter(isImageModel).map((c) => c.id)).toEqual(["img-a"]);
    expect(choices.filter(isVideoModel).map((c) => c.id)).toEqual(["vid-b"]);
    // The customizer surface: the unfiltered list itself is non-empty.
    expect(choices.length).toBe(2);
  });

  it("marks the kept last-good list stale after a failed refresh", async () => {
    let down = false;
    const mcp = fakeMcp({
      openart_model_list: () => {
        if (down) throw new Error("boom");
        return LIST;
      },
    });
    const client = new OpenArtClient(mcp, undefined, { retryDelaysMs: [0] });
    await client.listModelChoices();
    down = true;
    client.refreshProbes();
    await client.listModelChoices();
    expect(client.modelDiscovery()).toMatchObject({ state: "error", modelCount: 2, stale: true });
  });
});

describe("OpenArtClient.getCredits", () => {
  it("reads the signed-in account's credit balance", async () => {
    const mcp = fakeMcp({ openart_account_get: () => '{"credits": 42}' });
    expect(await new OpenArtClient(mcp).getCredits()).toBe(42);
  });

  it("returns null when the reply carries no credits", async () => {
    const mcp = fakeMcp({ openart_account_get: () => "no json here" });
    expect(await new OpenArtClient(mcp).getCredits()).toBeNull();
  });
});

describe("OpenArtClient.modelOptions", () => {
  it("builds a schema from the live form and rejects foreign ids", async () => {
    const mcp = fakeMcp({
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              prompt: { type: "string" },
              aspect_ratio: { type: "string", enum: ["16:9", "9:16"] },
              resolution: { type: "string", enum: ["720p", "1080p"] },
              cfg_scale: { type: "number", enum: [1, 2, 3] },
            },
          },
        }),
    });
    const s = await new OpenArtClient(mcp).modelOptions("some-model");
    expect(s).not.toBeNull();
    expect(s!.aspectRatios).toEqual(["16:9", "9:16"]);
    const byFlag = (f: string) => s!.fields.find((x) => x.flag === f);
    expect(byFlag("resolution")!.values).toEqual(["720p", "1080p"]);
    expect(byFlag("cfg_scale")!.group).toBe("control");
    expect(await new OpenArtClient(mcp).modelOptions("higgsfield:seedance_2_5")).toBeNull();
    expect(await new OpenArtClient(mcp).modelOptions("auto")).toBeNull();
  });
});

describe("OpenArtClient.videoModelOptions", () => {
  it("resolves resolutions/durations from the live form schema and caches the result", async () => {
    let formCalls = 0;
    const mcp = fakeMcp({
      openart_model_form_get: (args) => {
        formCalls++;
        expect(args.mode).toBe("image2video");
        return JSON.stringify({
          jsonSchema: {
            properties: {
              resolution: { type: "string", enum: ["480p", "720p", "1080p"] },
              duration: { type: "string", enum: ["5s", "10s", "30s"] },
            },
          },
        });
      },
    });
    const client = new OpenArtClient(mcp);
    const first = await client.videoModelOptions("vid-model", true);
    expect(first).toEqual({ resolutions: ["480p", "720p", "1080p"], durations: [5, 10, 30] });
    const second = await client.videoModelOptions("vid-model", true);
    expect(second).toEqual(first);
    expect(formCalls).toBe(1); // served from cache
  });

  it("assigns a free-form string duration field as \"Ns\"", async () => {
    const folder = path.join(dataDir, "prod-wan");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    let seenParams: Record<string, unknown> | undefined;
    const base = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "wan3-0", displayName: "Wan 3.0", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              prompt: { type: "string" },
              startFrame: { type: "object", properties: { url: {} } },
              endFrame: { type: "object", properties: { url: {} } },
              resolution: { type: "string", enum: ["480p", "720p", "1080p"] },
              duration: { type: "string", description: "Clip length in seconds (e.g. 2s)" },
            },
          },
        }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-wan","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const orig = base.callRawFull.bind(base);
    (base as { callRawFull: unknown }).callRawFull = async (s: string, t: string, a: Record<string, unknown>) => {
      if (t === "openart_generate_video") seenParams = (a as { params: Record<string, unknown> }).params;
      return orig(s, t, a);
    };
    const client = new OpenArtClient(base);
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    // A free-form string duration field must be sent as "2s" — never dropped
    // (a dropped length makes OpenArt fall back to its 5s default).
    await client.generateVideoClip(
      prod, shot, { model: "auto", resolution: "1080p", durationSec: 2, prompt: "animate" }, () => {}
    );
    expect(seenParams?.duration).toBe("2s");
    expect(seenParams?.resolution).toBe("1080p");
  });

  it("never submits a sentinel or coerced length — validation rejects unsupported ones (real Wan shape)", async () => {
    const folder = path.join(dataDir, "prod-wan-sentinel");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    const formFor = () =>
      JSON.stringify({
        jsonSchema: {
          properties: {
            prompt: { type: "string" },
            resolution: { type: "string", enum: ["480p", "720p", "1080p"] },
            // oneOf consts with a -1 "auto/random" sentinel first — the shape
            // that previously turned a 2s request into an auto-length clip.
            duration: {
              title: "Duration",
              oneOf: [
                { const: -1, title: "Auto" },
                { const: 5, title: "5 seconds" },
                { const: 10, title: "10 seconds" },
                { const: 15, title: "15 seconds" },
                { const: 20, title: "20 seconds" },
              ],
            },
          },
        },
      });
    const base = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "wan3-0", displayName: "Wan 3.0", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: formFor,
      openart_generate_video: () => { throw new Error("should not submit"); },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const client = new OpenArtClient(base);
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    // 2s is not among the real options (5/10/15/20s) — fail loudly, name them,
    // and never burn credits on an auto-length clip.
    await expect(
      client.generateVideoClip(prod, shot, { model: "auto", resolution: "1080p", durationSec: 2, prompt: "animate" }, () => {})
    ).rejects.toThrow(/doesn't support a 2s clip \(supports 5, 10, 15, 20s\)/);
  });

  it("returns null for the auto placeholder", async () => {
    const mcp = fakeMcp({ openart_model_form_get: () => '{"jsonSchema":{"properties":{}}}' });
    expect(await new OpenArtClient(mcp).videoModelOptions("auto", true)).toBeNull();
  });
});

describe("resolvePromptRefs (providers/refs, ex-OpenArtClient method)", () => {
  it("maps @[name] tags to portable tokens and dedupes the uploaded extras", () => {
    const p = makeProduction({
      characters: [{ id: "c1", name: "Gandalf", key: "", artwork: "data:image/png;base64,QUFBQQ==" }],
    });
    const { resolved, extras } = resolvePromptRefs(p, "Show @[Gandalf] and @[gandalf] together", 2);
    expect(resolved).toBe("Show @image3 and @image3 together");
    expect(extras).toEqual([{ name: "Gandalf", dataUrl: "data:image/png;base64,QUFBQQ==" }]);
  });

  it("skips references that have no artwork", () => {
    const p = makeProduction({
      characters: [{ id: "c1", name: "Gandalf", key: "", artwork: "data:image/png;base64,QUFBQQ==" }],
      products: [{ id: "p1", name: "Empty" }],
    });
    const { resolved, extras } = resolvePromptRefs(p, "Show @[Empty] and @[Gandalf]", 0);
    expect(resolved).toBe("Show @[Empty] and @image1");
    expect(extras).toEqual([{ name: "Gandalf", dataUrl: "data:image/png;base64,QUFBQQ==" }]);
  });

  it("resolves a dropped video reference only when includeVideo is on", () => {
    const folder = path.join(dataDir, "refs-video");
    fs.mkdirSync(path.join(folder, "references"), { recursive: true });
    fs.writeFileSync(path.join(folder, "references", "clip.mp4"), Buffer.from("mp4-bytes"));
    const p = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      references: [{ id: "r1", name: "Clip", media: "video", mediaPath: "references/clip.mp4" }],
    });
    // Video generation opts in: the clip resolves from disk as a video data URL.
    const video = resolvePromptRefs(p, "follow @[Clip]", 0, true);
    expect(video.resolved).toBe("follow @image1");
    expect(video.extras).toEqual([
      { name: "Clip", dataUrl: `data:video/mp4;base64,${Buffer.from("mp4-bytes").toString("base64")}` },
    ]);
    // Image generation leaves it off: the tag is unresolved and nothing uploads.
    const image = resolvePromptRefs(p, "follow @[Clip]", 0);
    expect(image.resolved).toBe("follow @[Clip]");
    expect(image.extras).toEqual([]);
  });
});

describe("videoRefsAssign", () => {
  it("fills every startFrame sub-field from the reference (Grok-style schema)", () => {
    // Regression: the schema requires type + label; mapping only url/id used
    // to drop them and the server rejected the frame with
    // "startFrame.type: expected \"image\"; startFrame.label: expected string".
    const refs = [{ type: "image", label: "Shot 0100 frame", url: "https://example.invalid/frame.png", id: "vr-1" }];
    const props = {
      startFrame: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["image"] },
          label: { type: "string" },
          url: { type: "string" },
          id: { type: "string" },
        },
      },
    };
    expect(videoRefsAssign(refs, props, { frames: true })).toEqual({
      startFrame: { type: "image", label: "Shot 0100 frame", url: "https://example.invalid/frame.png", id: "vr-1" },
    });
  });

  it("maps conventional url aliases (access_url, src) to the reference url", () => {
    const refs = [{ url: "https://example.invalid/f.png" }];
    const props = { startFrame: { type: "object", properties: { access_url: { type: "string" } } } };
    expect(videoRefsAssign(refs, props, { frames: true })).toEqual({ startFrame: { access_url: "https://example.invalid/f.png" } });
  });

  it("falls back to the whole reference when no sub-field maps", () => {
    const refs = [{ type: "image", label: "Frame", url: "https://example.invalid/f.png" }];
    const props = { startFrame: { type: "object", properties: { raw: { type: "string" } } } };
    expect(videoRefsAssign(refs, props, { frames: true })).toEqual({ startFrame: refs[0] });
  });

  it("uses array-style visualReferences for array fields", () => {
    const refs = [{ url: "https://example.invalid/a.png" }];
    const props = { visualReferences: { type: "array", items: { type: "object" } } };
    expect(videoRefsAssign(refs, props)).toEqual({ visualReferences: refs });
  });

  it("finds non-visualReferences array field spellings", () => {
    const refs = [{ url: "https://example.invalid/a.png" }];
    expect(videoRefsAssign(refs, { referenceImages: { type: "array", items: {} } })).toEqual({ referenceImages: refs });
    expect(videoRefsAssign(refs, { refImages: { type: "array", items: {} } })).toEqual({ refImages: refs });
    expect(videoRefsAssign(refs, { media: { type: "array", items: {} } })).toEqual({ media: refs });
    expect(videoRefsAssign(refs, { inputImages: { type: "array", items: {} } })).toEqual({ inputImages: refs });
  });

  it("does not mistake the singular start-frame object for the reference array", () => {
    const refs = [{ type: "image", url: "https://example.invalid/f.png" }];
    const props = { referenceImage: { type: "object", properties: { url: { type: "string" } } } };
    expect(videoRefsAssign(refs, props)).toEqual({ referenceImage: { url: "https://example.invalid/f.png" } });
  });

  it("normal flows fill the required start frame but never an end frame, and bind all refs as references", () => {
    // image2video forms mark startFrame required, so normal generation must
    // fill it with the source frame — but it must NOT drop the second reference
    // into endFrame (that shape is reserved for the in-betweener). Every ref
    // rides visualReferences so video clips upload and positions stay aligned.
    const refs = [
      { type: "image", label: "Shot 0100 frame", url: "https://example.invalid/frame.png", id: "vr-1" },
      { type: "video", label: "Clip", url: "https://example.invalid/clip.mp4", id: "vr-2" },
    ];
    const props = {
      startFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
      endFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
      visualReferences: { type: "array", items: { type: "object" } },
    };
    expect(videoRefsAssign(refs, props)).toEqual({
      startFrame: { type: "image", url: "https://example.invalid/frame.png", id: "vr-1" },
      visualReferences: refs,
    });
  });

  it("refsOnly skips the frame slots entirely (the sequence canvas)", () => {
    const refs = [
      { type: "image", label: "Shot 0100", url: "https://example.invalid/a.png", id: "vr-1" },
      { type: "image", label: "Shot 0101", url: "https://example.invalid/b.png", id: "vr-2" },
    ];
    const props = {
      startFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
      endFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
      visualReferences: { type: "array", items: { type: "object" } },
    };
    expect(videoRefsAssign(refs, props, { refsOnly: true })).toEqual({ visualReferences: refs });
  });

  it("refsOnly falls back to a lone start slot when the form has no reference array", () => {
    // Generation surfaces submit in reference mode, but a start-only form
    // has no array to ride: bind ONLY the start slot (never slot + array).
    const refs = [
      { type: "image", label: "Shot 0100 frame", url: "https://example.invalid/frame.png", id: "vr-1" },
    ];
    const props = {
      startFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
      endFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
    };
    expect(videoRefsAssign(refs, props, { refsOnly: true })).toEqual({
      startFrame: { type: "image", url: "https://example.invalid/frame.png", id: "vr-1" },
    });
  });
});

describe("video-ref 720p duplicate", () => {
  it("keeps 720 as the duplicate-creation / retry-offer height threshold", () => {
    expect(VIDEO_REF_MAX_HEIGHT).toBe(720);
  });

  it("names the duplicate reference with a _720p suffix", () => {
    expect(ref720pName("Gondola clip")).toBe("Gondola clip_720p");
    expect(ref720pName("  ")).toBe("Reference_720p");
  });
});

describe("OpenArtClient.videoModelOptions (mode alignment)", () => {
  it("serves the FIRST-parsing mode's options — no cross-mode 1080p leak", async () => {
    // The image2video form (which generation actually submits) has no
    // resolution options; a later mode's form advertises 1080p. The dropdown
    // must reflect the submitted mode, never the later one.
    const mcp = fakeMcp({
      openart_model_form_get: (args) => {
        if (args.mode === "image2video") {
          return JSON.stringify({ jsonSchema: { properties: { startFrame: { type: "object", properties: {} } } } });
        }
        if (args.mode === "image_to_video") {
          return JSON.stringify({ jsonSchema: { properties: { resolution: { type: "string", enum: ["480p", "720p", "1080p"] } } } });
        }
        return JSON.stringify({ jsonSchema: { properties: {} } });
      },
    });
    const client = new OpenArtClient(mcp);
    const o = await client.videoModelOptions("grok-imagine-1-5", true);
    expect(o?.resolutions ?? []).toEqual([]); // empty — NOT the later mode's 1080p
    expect(o?.durations ?? []).toEqual([]);
  });
});

describe("OpenArtClient.imageGenFn", () => {
  it("generates a frame through the PENDING → creation_wait loop with 16:9/resolution/count assigned", async () => {
    const generated: Record<string, unknown>[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "kling-v2", displayName: "Kling V2", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16"] },
              resolution: { type: "string", enum: ["1k", "2k", "4k"] },
              imageCount: { type: "integer" },
            },
          },
        }),
      openart_generate_image: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-abc123","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-jpeg-bytes")] }),
    });
    const client = new OpenArtClient(mcp);
    const gen = client.imageGenFn(makeProduction());
    expect(gen).not.toBeNull();

    const out = await gen!("Draw a castle on a hill", []);
    expect(out.toString()).toBe("fake-jpeg-bytes");
    expect(generated).toHaveLength(1);

    const args = generated[0] as Record<string, unknown>;
    expect(args.model).toBe("kling-v2");
    expect(args.mode).toBe("text2image");
    const params = args.params as Record<string, unknown>;
    expect(params.prompt).toBe("Draw a castle on a hill");
    expect(params.aspectRatio).toBe("16:9");
    expect(params.resolution).toBe("1k");
    expect(params.imageCount).toBe(1);
  });

  it("forwards declared model-specific params (background), drops undeclared ones, and records what was sent", async () => {
    const generated: Record<string, unknown>[] = [];
    const onGeneration = vi.fn();
    const pendingSeen: (PendingImageGen | null)[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "seedream-5-5", displayName: "Seedream 5.5", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["16:9", "1:1"] },
              resolution: { type: "string", enum: ["1k", "2k"] },
              imageCount: { type: "integer" },
              background: { type: "string", enum: ["auto", "transparent", "opaque"] },
              seed: { type: "integer", minimum: 0, maximum: 999 },
              negativePrompt: { type: "string" },
            },
          },
        }),
      openart_generate_image: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-bg","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("bg-png")] }),
    });
    const gen = new OpenArtClient(mcp, { onGeneration }).imageGenFn(makeProduction())!;
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "" };
    const out = await gen(
      "A glass orb",
      [],
      shot,
      { background: "transparent", seed: 42, negative_prompt: "blurry", notDeclared: "x", prompt: "hijack" },
      (rec) => { pendingSeen.push(rec); }
    );
    expect(out.toString()).toBe("bg-png");
    const params = (generated[0] as Record<string, unknown>).params as Record<string, unknown>;
    expect(params.background).toBe("transparent");
    expect(params.seed).toBe(42);
    // Stored under the snake_case alias, sent under the form's own key.
    expect(params.negativePrompt).toBe("blurry");
    expect(params.negative_prompt).toBeUndefined();
    expect(params.notDeclared).toBeUndefined();
    // Dedicated controls stay authoritative - params can never hijack them.
    expect(params.prompt).toBe("A glass orb");
    expect(params.aspectRatio).toBe("16:9");
    expect(params.resolution).toBe("1k");
    expect(params.imageCount).toBe(1);
    // The submitted job's records show what was actually sent.
    const sent = { background: "transparent", seed: 42, negativePrompt: "blurry" };
    expect(pendingSeen.find((r) => r !== null)?.params).toEqual(sent);
    expect(onGeneration).toHaveBeenCalledTimes(1);
    expect(onGeneration.mock.calls[0][0].params).toEqual(sent);
  });

  it("does not send a value the form's enum does not list, and falls back to production params", async () => {
    const generated: Record<string, unknown>[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "seedream-5-5", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["16:9"] },
              background: { type: "string", enum: ["auto", "transparent", "opaque"] },
            },
          },
        }),
      openart_generate_image: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-enum","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("enum-png")] }),
    });
    const client = new OpenArtClient(mcp);
    // An unlisted enum value is dropped, never guessed.
    await client.imageGenFn(makeProduction())!("A glass orb", [], undefined, { background: "plaid" });
    expect(((generated[0] as Record<string, unknown>).params as Record<string, unknown>).background).toBeUndefined();
    // No per-call params (the storyboard batch path): the production's
    // stored params ride instead.
    generated.length = 0;
    await client.imageGenFn(makeProduction({ openArt: { model: "auto", resolution: "1k", params: { background: "transparent" } } }))!("A glass orb", []);
    expect(((generated[0] as Record<string, unknown>).params as Record<string, unknown>).background).toBe("transparent");
  });

  it("forwards declared params on the image EDIT path too (image2image)", async () => {
    const generated: Record<string, unknown>[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "seedream-5-5", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              visualReferences: { type: "array" },
              background: { type: "string", enum: ["auto", "transparent", "opaque"] },
              strength: { type: "number", minimum: 0, maximum: 1 },
            },
          },
        }),
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-1", url: "https://example.invalid/vr" } }),
      openart_generate_image: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-edit","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("edit-png")] }),
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
    try {
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
      const out = await gen(
        "Remove the backdrop",
        [{ name: "Source", dataUrl: "data:image/png;base64,VkVSWS1MT05HREFUQVVSTC1JTkdBR0U=" }],
        undefined,
        { background: "opaque", strength: 0.5, bogus: true }
      );
      expect(out.toString()).toBe("edit-png");
      const args = generated[0] as Record<string, unknown>;
      expect(args.mode).toBe("image2image");
      const params = args.params as Record<string, unknown>;
      expect(params.background).toBe("opaque");
      expect(params.strength).toBe(0.5);
      expect(params.bogus).toBeUndefined();
      expect(params.visualReferences).toEqual([{ id: "vr-1", url: "https://example.invalid/vr" }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("uploads references, cites them positionally, and runs in image2image mode", async () => {
    const generated: Record<string, unknown>[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "kling-v2", displayName: "Kling V2", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["16:9", "1:1"] },
              visualReferences: { type: "array" },
            },
          },
        }),
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-1", url: "https://example.invalid/vr" } }),
      openart_generate_image: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-img2img","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("ref-jpeg")] }),
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
    try {
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
      const out = await gen("Make it look like @image1", [
        { name: "Hero", dataUrl: "data:image/png;base64,VkVSWS1MT05HREFUQVVSTC1JTkdBR0U=" },
      ]);
      expect(out.toString()).toBe("ref-jpeg");

      const args = generated[0] as Record<string, unknown>;
      expect(args.mode).toBe("image2image");
      const params = args.params as Record<string, unknown>;
      expect(params.prompt).toBe("Make it look like Hero (reference image 1)");
      expect(params.visualReferences).toEqual([{ id: "vr-1", url: "https://example.invalid/vr" }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("honors a requested aspect ratio (4:3 / 1:1 / upright) instead of the 16:9 default", async () => {
    const generated: Record<string, unknown>[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "grok-imagine-1-5", displayName: "Grok Imagine", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["1:1", "4:3", "16:9", "3:4", "9:16"] },
              resolution: { type: "string", enum: ["1k", "2k", "4k"] },
            },
          },
        }),
      openart_generate_image: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-ratio","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("ratio-jpeg")] }),
    });
    const client = new OpenArtClient(mcp);

    for (const ratio of ["1:1", "4:3", "16:9", "3:4", "9:16"] as const) {
      generated.length = 0;
      const gen = client.imageGenFn(makeProduction(), undefined, undefined, undefined, ratio)!;
      const out = await gen("A reference image", []);
      expect(out.toString()).toBe("ratio-jpeg");
      const params = (generated[0] as Record<string, unknown>).params as Record<string, unknown>;
      expect(params.aspectRatio).toBe(ratio);
    }
  });

  it("clamps an unsupported resolution tier onto the model's closest supported one", async () => {
    // A pick the form can't do must not fall through to the vendor default
    // (Seedream 5 Pro "4K" rendered at 1424×800 because its form only offers
    // 1K/2K and the omitted resolution left the smallest default).
    const cases: Array<{ req: "1k" | "2k" | "4k"; tiers: string[]; want: string }> = [
      { req: "4k", tiers: ["1K", "2K"], want: "2K" }, // Seedream 5 Pro caps at 2K
      { req: "1k", tiers: ["2K", "4K"], want: "2K" }, // Seedream 4.5 has no 1K
      { req: "4k", tiers: ["2K", "3K"], want: "3K" }, // Seedream 5 Lite
    ];
    for (const c of cases) {
      const generated: Record<string, unknown>[] = [];
      const mcp = fakeMcp({
        openart_model_list: () => JSON.stringify([{ model: "seedream", media: ["image"], modes: [] }]),
        openart_model_form_get: () =>
          JSON.stringify({
            jsonSchema: {
              properties: {
                aspectRatio: { type: "string", enum: ["16:9", "4:3"] },
                resolution: { type: "string", enum: c.tiers },
              },
            },
          }),
        openart_generate_image: (args) => {
          generated.push(args);
          return '{"status":"PENDING","historyId":"h-tier","pollAfterSeconds":0}';
        },
        openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("tier-jpeg")] }),
      });
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction({ openArt: { model: "auto", resolution: c.req } }))!;
      await gen("A frame", []);
      const params = (generated[0] as Record<string, unknown>).params as Record<string, unknown>;
      expect(params.resolution, `${c.req} onto ${c.tiers.join("/")}`).toBe(c.want);
    }
  });

  it("returns null when no image-generation tool is connected", () => {
    const client = new OpenArtClient(fakeMcp({ openart_model_list: () => "[]" }));
    expect(client.imageGenFn(makeProduction())).toBeNull();
  });

  it("surfaces a FAILED completion as an error", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-fail","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"FAILED"}', images: [], uris: [] }),
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    await expect(gen("any", [])).rejects.toThrow(/failed/i);
  });

  it("fails loudly on a stale image pick instead of generating on another model", async () => {
    let submitted = false;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => { submitted = true; return '{"status":"PENDING","historyId":"h-x","pollAfterSeconds":0}'; },
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction(), "stale-openart-id")!;
    await expect(gen("any", [])).rejects.toThrow(/isn't an OpenArt model/);
    expect(submitted).toBe(false);
  });

  it("emits a submit notice naming the resolved model + mode", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "kling-v2", displayName: "Kling V2", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16"] },
              resolution: { type: "string", enum: ["1k", "2k", "4k"] },
              imageCount: { type: "integer" },
            },
          },
        }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-notice","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("notice-jpeg")] }),
    });
    const notices: string[] = [];
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction(), undefined, undefined, (m) => { notices.push(m); })!;
    await gen("Draw a castle", []);
    expect(notices.some((m) => /Submitting image job via kling-v2/.test(m))).toBe(true);
    expect(notices.some((m) => /mode=text2image/.test(m))).toBe(true);
  });

  it("imageModelOptions returns null (quality rides the resolution tier)", async () => {
    const client = new OpenArtClient(fakeMcp({}));
    await expect(client.imageModelOptions("kling-v2")).resolves.toBeNull();
    await expect(client.imageModelOptions("higgsfield:seedance_2_5")).resolves.toBeNull();
  });

  it("never downloads an echoed reference URL while the job is still rendering", async () => {
    // The creation reply carries the uploaded reference in its params. A slow
    // job (the camera grid) used to have that reference URL downloaded as the
    // finished sheet on the first RUNNING poll.
    let polls = 0;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: { visualReferences: { type: "array" } } } }),
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-1", url: "https://example.invalid/source.png" } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-cg","pollAfterSeconds":0}',
      openart_creation_wait: () => {
        polls++;
        return polls === 1
          ? { text: '{"status":"STILL_RUNNING","pollAfterSeconds":0,"params":{"visualReferences":[{"url":"https://example.invalid/source.png"}]}}', images: [], uris: [] }
          : { text: '{"status":"SUCCEEDED","urls":["https://example.invalid/out.png"]}', images: [], uris: [] };
      },
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => ({
      ok: true,
      arrayBuffer: async () => Buffer.from(String(url).includes("out.png") ? "OUTPUT" : "SOURCE"),
    })) as unknown as typeof fetch;
    try {
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
      const out = await gen("16 angles of the same scene", [
        { name: "Source", dataUrl: "data:image/png;base64,U09VUkNF" },
      ]);
      expect(out.toString()).toBe("OUTPUT");
      expect(polls).toBeGreaterThanOrEqual(2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("falls through to the second result URL when the first is dead", async () => {
    // Regression: only urls[0] was fetched, single attempt — one dead CDN
    // URL silently stranded a finished, paid job.
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-dl","pollAfterSeconds":0}',
      openart_creation_wait: () => ({
        text: '{"status":"SUCCEEDED","urls":["https://example.invalid/dead.png","https://example.invalid/out.png"]}',
        images: [],
        uris: [],
      }),
    });
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (url: string) => {
      seen.push(String(url));
      if (String(url).includes("dead.png")) return { ok: false, status: 404, arrayBuffer: async () => Buffer.from("gone") };
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from("OUTPUT") };
    }) as unknown as typeof fetch;
    try {
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
      const out = await gen("a castle", []);
      expect(out.toString()).toBe("OUTPUT");
      expect(seen).toEqual(["https://example.invalid/dead.png", "https://example.invalid/out.png"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("prefers the result URL over an echoed reference URL on completion", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: { visualReferences: { type: "array" } } } }),
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-1", url: "https://example.invalid/source.png" } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-done","pollAfterSeconds":0}',
      openart_creation_wait: () => ({
        text: '{"status":"SUCCEEDED","params":{"visualReferences":[{"url":"https://example.invalid/source.png"}]},"results":[{"url":"https://example.invalid/out.png"}]}',
        images: [],
        uris: [],
      }),
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => ({
      ok: true,
      arrayBuffer: async () => Buffer.from(String(url).includes("out.png") ? "OUTPUT" : "SOURCE"),
    })) as unknown as typeof fetch;
    try {
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
      const out = await gen("16 angles of the same scene", [
        { name: "Source", dataUrl: "data:image/png;base64,U09VUkNF" },
      ]);
      expect(out.toString()).toBe("OUTPUT");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("excludes an echoed input image attachment and returns the generated image", async () => {
    const source = Buffer.from("SOURCE-INPUT-BYTES");
    const output = Buffer.from("GENERATED-OUTPUT");
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "nano-banana-2", displayName: "Nano Banana 2", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: { visualReferences: { type: "array" } } } }),
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-1", url: "https://example.invalid/source.png" } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-echo","pollAfterSeconds":0}',
      // The completion reply echoes the uploaded input FIRST, then the result.
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [source, output], uris: [] }),
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    const out = await gen("edit it", [{ name: "Source", dataUrl: `data:image/png;base64,${source.toString("base64")}` }]);
    expect(out.toString()).toBe("GENERATED-OUTPUT");
  });

  it("reads an extension-less result URL before an echoed input image", async () => {
    const source = Buffer.from("SOURCE-INPUT-BYTES");
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "nano-banana-2", displayName: "Nano Banana 2", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: { visualReferences: { type: "array" } } } }),
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-1", url: "https://example.invalid/source.png" } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-noext","pollAfterSeconds":0}',
      openart_creation_wait: () => ({
        text: '{"status":"SUCCEEDED","results":[{"url":"https://cdn.example.invalid/job/abc123"}]}',
        images: [source],
        uris: [],
      }),
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => ({
      ok: true,
      arrayBuffer: async () => Buffer.from(String(url).includes("cdn.example.invalid") ? "GENERATED-OUTPUT" : "SOURCE-INPUT-BYTES"),
    })) as unknown as typeof fetch;
    try {
      const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
      const out = await gen("edit it", [{ name: "Source", dataUrl: `data:image/png;base64,${source.toString("base64")}` }]);
      expect(out.toString()).toBe("GENERATED-OUTPUT");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("OpenArtClient pending-image contingency", () => {
  const shot = (): ProductionShot => ({ id: "s1", number: "0100", audio: "", visual: "" });

  it("reports the job's receipt when the image wait times out, then a recheck reclaims the frame", async () => {
    let completed = false;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-slow","pollAfterSeconds":0}',
      openart_creation_wait: () =>
        completed
          ? { text: '{"status":"SUCCEEDED"}', images: [Buffer.from("late-jpeg")], uris: [] }
          : { text: '{"status":"STILL_RUNNING","pollAfterSeconds":0}', images: [], uris: [] },
    });
    const client = new OpenArtClient(mcp);
    const gen = client.imageGenFn(makeProduction())!;
    const s = shot();
    const seen: (PendingImageGen | null)[] = [];

    vi.useFakeTimers();
    try {
      // The original wait runs its ~2.5 min cap with the job never completing.
      const first = gen("Draw a castle", [], s, undefined, (rec) => { seen.push(rec); });
      const assertion = expect(first).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(151_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }

    // The job wasn't lost — its receipt was reported once (at submission) and
    // never withdrawn, for a later recheck. It travels only through the
    // callback: the provider leaves the shot's own field alone.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ historyId: "h-slow", prompt: "Draw a castle", model: "m" });
    expect(s.pendingImageGen).toBeUndefined();
    const receipt = lastReceipt(seen);

    // While it's still rendering, a recheck probes and reports pending.
    vi.useFakeTimers();
    try {
      const pendingProbe = client.recheckPendingImage(receipt);
      const probeAssertion = expect(pendingProbe).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(61_000);
      await probeAssertion;
    } finally {
      vi.useRealTimers();
    }

    // Once the job finishes server-side, a recheck downloads the frame.
    completed = true;
    await expect(client.recheckPendingImage(receipt)).resolves.toEqual(Buffer.from("late-jpeg"));
  });

  it("records the pending job at submission (before the wait ends) and clears it on success", async () => {
    const seen: (PendingImageGen | null)[] = [];
    let atWait: (PendingImageGen | null)[] = [];
    const s = shot();
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-fast","pollAfterSeconds":0}',
      openart_creation_wait: () => {
        atWait = [...seen];
        return { text: '{"status":"SUCCEEDED"}', images: [Buffer.from("ok-jpeg")], uris: [] };
      },
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    const out = await gen("Draw a castle", [], s, undefined, (rec) => { seen.push(rec); });
    expect(out.toString()).toBe("ok-jpeg");
    // The receipt had been reported while the job was still rendering — a
    // crash or close during the wait can now reclaim it instead of losing it.
    expect(atWait).toHaveLength(1);
    expect(atWait[0]).toMatchObject({ historyId: "h-fast", prompt: "Draw a castle" });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-fast", prompt: "Draw a castle" });
    expect(seen[1]).toBeNull();
    expect(s.pendingImageGen).toBeUndefined();
  });

  it("a synchronous success reports no receipt and leaves another job's receipt as it was", async () => {
    // An earlier job left a receipt (here still on the shot, where the test
    // put it). A later generation that returns pixels synchronously (no
    // historyId) never reports a receipt of its own, so it has none to
    // withdraw: `null` is only ever for this job's own receipt. The older
    // job's receipt is not this job's to clear — clearing it lost that
    // job's paid result.
    const seen: (PendingImageGen | null)[] = [];
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("sync-jpeg")] }),
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    const older: PendingImageGen = { historyId: "h-stale", prompt: "old", model: "m", at: "2026-10-14T19:04:35.443Z" };
    const s: ProductionShot = { ...shot(), pendingImageGen: older };
    const out = await gen("Fresh frame", [], s, undefined, (rec) => { seen.push(rec); });
    expect(out.toString()).toBe("sync-jpeg");
    expect(seen).toEqual([]);
    expect(s.pendingImageGen).toBe(older);
  });

  it("records the result URL as pending when the finished image can't be downloaded, then a recheck retries it", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => "Done! Your image is at https://example.invalid/out.png",
    });
    const client = new OpenArtClient(mcp);
    const gen = client.imageGenFn(makeProduction())!;
    const s = shot();
    const seen: (PendingImageGen | null)[] = [];
    const realFetch = globalThis.fetch;

    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch;
    try {
      await expect(gen("Draw a castle", [], s, undefined, (rec) => { seen.push(rec); })).rejects.toThrow(/Couldn't download/i);
    } finally {
      globalThis.fetch = realFetch;
    }

    // The reply carried no job id, so the receipt is reported here: once,
    // naming the result URL, and it is kept (no `null`).
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: "https://example.invalid/out.png", prompt: "Draw a castle", model: "m" });
    expect(s.pendingImageGen).toBeUndefined();

    // A recheck retries the URL once the download works again.
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer as ArrayBuffer,
    }) as unknown as typeof fetch;
    try {
      await expect(client.recheckPendingImage(lastReceipt(seen))).resolves.toEqual(Buffer.from(bytes));
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("reports one receipt per job: a failed download after the job id was reported adds no second one", async () => {
    // No wait/get tool is exposed, so the job id reported at submission can't
    // be polled and the reply's own result URL is tried — and fails. The job
    // already has its receipt; the URL is not reported as a second one.
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"SUCCEEDED","historyId":"h-once","results":[{"url":"https://example.invalid/once.png"}]}',
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    const seen: (PendingImageGen | null)[] = [];
    const realFetch = globalThis.fetch;

    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch;
    try {
      await expect(gen("Draw a castle", [], shot(), undefined, (rec) => { seen.push(rec); })).rejects.toThrow(/Couldn't download/i);
    } finally {
      globalThis.fetch = realFetch;
    }

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ historyId: "h-once" });
    expect(seen[0]?.url).toBeUndefined();
  });

  it("reports a FAILED recheck as an error and does not fake a pending record", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-fail2","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"FAILED"}', images: [], uris: [] }),
    });
    const client = new OpenArtClient(mcp);
    const gen = client.imageGenFn(makeProduction())!;
    const s = shot();

    // FAILED/CANCELLED is a hard error — not a pending job to reclaim: the
    // receipt reported at submission is withdrawn, so none is left.
    const seen: (PendingImageGen | null)[] = [];
    await expect(gen("any", [], s, undefined, (rec) => { seen.push(rec); })).rejects.toThrow(/failed/i);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-fail2" });
    expect(seen[1]).toBeNull();
    expect(s.pendingImageGen).toBeUndefined();

    // Rechecking a dead job throws too.
    await expect(client.recheckPendingImage({ historyId: "h-fail2", prompt: "any", model: "m", at: "" })).rejects.toThrow(/failed/i);
  });

  it("tolerates a transient poll error and still downloads the finished frame", async () => {
    // The batch scenario: several frames poll at once, the MCP client's
    // per-call timeout fires on one, and the previously-thrown error discarded
    // a frame whose job had actually completed server-side.
    let calls = 0;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-flaky","pollAfterSeconds":0}',
      openart_creation_get: () => {
        calls++;
        if (calls === 1) throw new Error("timeout: openart.openart_creation_get (120s)");
        return { text: '{"status":"SUCCEEDED"}', images: [Buffer.from("late-jpeg")], uris: [] };
      },
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;

    vi.useFakeTimers();
    try {
      const pending = gen("Draw a castle", []);
      await vi.advanceTimersByTimeAsync(4_000);
      await expect(pending).resolves.toEqual(Buffer.from("late-jpeg"));
    } finally {
      vi.useRealTimers();
    }
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("reports an orphaned job to the caller's pending sink when there's no shot", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-sink","pollAfterSeconds":0}',
      openart_creation_get: () => ({ text: '{"status":"STILL_RUNNING","pollAfterSeconds":0}', images: [], uris: [] }),
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    const seen: (PendingImageGen | null)[] = [];

    vi.useFakeTimers();
    try {
      const pending = gen("style plate", [], undefined, undefined, (rec) => { seen.push(rec); });
      const assertion = expect(pending).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(151_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }

    // Reported once, and kept: a wait that runs out never withdraws it.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ historyId: "h-sink", prompt: "style plate" });
  });

  it("clears the submit-time receipt when the job proves dead (FAILED)", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-dead","pollAfterSeconds":0}',
      openart_creation_get: () => ({ text: '{"status":"FAILED"}', images: [], uris: [] }),
    });
    const gen = new OpenArtClient(mcp).imageGenFn(makeProduction())!;
    const seen: (PendingImageGen | null)[] = [];
    const s = shot();

    await expect(gen("any", [], s, undefined, (rec) => { seen.push(rec); })).rejects.toThrow(/failed/i);
    // The receipt was reported at submission, then withdrawn — the sink
    // never retains a job that has nothing left to reclaim.
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-dead" });
    expect(seen[1]).toBeNull();
    expect(s.pendingImageGen).toBeUndefined();
  });

  it("recheck excludes the echoed style-frame attachment instead of downloading it", async () => {
    // The reported bug: a board pending on a style-framed job rechecked into
    // the style frame itself. The submit-time wait excluded inputs by identity,
    // but the recheck polled without that exclusion — so a DONE reply carrying
    // only image attachments ([style frame echo, real output]) handed back the
    // echo. The pending record now carries the input identity and the recheck
    // must skip it.
    const source = Buffer.from("STYLE-FRAME-BYTES");
    const output = Buffer.from("GENERATED-OUTPUT");
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-style","pollAfterSeconds":0}',
      openart_creation_get: () => ({ text: '{"status":"STILL_RUNNING","pollAfterSeconds":0}', images: [], uris: [] }),
      openart_creation_wait: () => ({ text: '{"status":"STILL_RUNNING","pollAfterSeconds":0}', images: [], uris: [] }),
    });
    const client = new OpenArtClient(mcp);
    const gen = client.imageGenFn(makeProduction())!;
    const s = shot();
    const seen: (PendingImageGen | null)[] = [];

    vi.useFakeTimers();
    try {
      const first = gen("Draw a castle", [{ name: "Look — Heroic", dataUrl: `data:image/png;base64,${source.toString("base64")}` }], s, undefined, (rec) => { seen.push(rec); });
      const assertion = expect(first).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(151_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }

    // The orphaned job's receipt kept the input identity for the recheck.
    const receipt = lastReceipt(seen);
    expect(receipt).toMatchObject({ historyId: "h-style" });
    expect(receipt.refHashes).toBeDefined();
    expect(receipt.refHashes?.length).toBeGreaterThan(0);

    // Once the job finishes, the reply echoes the style frame first — the
    // recheck must skip it and return the real generation.
    const mcpDone = fakeMcp({
      openart_creation_get: () => ({ text: '{"status":"SUCCEEDED"}', images: [source, output], uris: [] }),
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [source, output], uris: [] }),
    });
    const doneClient = new OpenArtClient(mcpDone);
    await expect(doneClient.recheckPendingImage(receipt)).resolves.toEqual(output);
  });
});

describe("OpenArtClient pending-video contingency", () => {
  const folder = path.join(dataDir, "prod-video");
  const prod = () =>
    makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
  const shot = (): ProductionShot => ({ id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" });

  beforeEach(() => {
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
  });

  it("records a pending video when the wait times out, then a recheck downloads it", async () => {
    let completed = false;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-slow","pollAfterSeconds":0}',
      openart_creation_get: () =>
        completed
          ? { text: '{"status":"SUCCEEDED"}', images: [Buffer.from("late-mp4")], uris: [] }
          : { text: '{"status":"STILL_RUNNING","pollAfterSeconds":0}', images: [], uris: [] },
    });
    const client = new OpenArtClient(mcp);
    const p = prod();
    const s = shot();
    const seen: (PendingVideoGen | null)[] = [];

    vi.useFakeTimers();
    try {
      const first = client.generateVideoClip(p, s, { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seen.push(rec); } }, () => {});
      const assertion = expect(first).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(20 * 60_000 + 10_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }

    // The job wasn't lost — its receipt (with submit metadata) was reported
    // once, at submission, and never withdrawn. It travels only through the
    // callback: the provider leaves the shot's own field alone.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ historyId: "h-slow", prompt: "animate", model: "veo-3", durationSec: 5 });
    expect(s.pendingVideoGen).toBeUndefined();
    const receipt = lastReceipt(seen);

    // A recheck probe while it's still rendering reports pending (null).
    vi.useFakeTimers();
    try {
      const probe = client.recheckPendingVideo(receipt);
      const probeAssertion = expect(probe).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(61_000);
      await probeAssertion;
    } finally {
      vi.useRealTimers();
    }

    // Once the job finishes server-side, a recheck downloads the clip.
    completed = true;
    await expect(client.recheckPendingVideo(receipt)).resolves.toEqual({ buf: Buffer.from("late-mp4"), ext: "mp4" });
  });

  it("records the result URL when the finished clip can't be downloaded, then a recheck retries it", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_video: () => "Done! Your clip is at https://example.invalid/out.mp4",
    });
    const client = new OpenArtClient(mcp);
    const s = shot();
    const seen: (PendingVideoGen | null)[] = [];
    const realFetch = globalThis.fetch;

    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch;
    try {
      await expect(
        client.generateVideoClip(prod(), s, { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seen.push(rec); } }, () => {})
      ).rejects.toThrow(/Couldn't download/i);
    } finally {
      globalThis.fetch = realFetch;
    }
    // Reported once (the reply named the result URL) and kept: a failed
    // download never withdraws the receipt.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: "https://example.invalid/out.mp4", prompt: "animate", model: "veo-3" });
    expect(s.pendingVideoGen).toBeUndefined();

    const bytes = Uint8Array.from([9, 8, 7, 6]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer as ArrayBuffer,
    }) as unknown as typeof fetch;
    try {
      await expect(client.recheckPendingVideo(lastReceipt(seen))).resolves.toEqual({ buf: Buffer.from(bytes), ext: "mp4" });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("a clip download that stalls is time-limited, gives up, and keeps the URL for a Fetch", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_video: () => "Done! Your clip is at https://example.invalid/stall.mp4",
    });
    const client = new OpenArtClient(mcp);
    const s = shot();
    const seen: (PendingVideoGen | null)[] = [];
    const realFetch = globalThis.fetch;
    const signals: unknown[] = [];
    // A transfer that never answers: only a time limit (an abort signal) ends
    // it. Its timeout is simulated at once instead of waited for.
    globalThis.fetch = vi.fn((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      if (init?.signal) return Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    try {
      await expect(
        client.generateVideoClip(prod(), s, { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seen.push(rec); } }, () => {})
      ).rejects.toThrow(/Couldn't download/i);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(signals.length).toBeGreaterThan(1); // retried
    expect(signals.every((sig) => sig instanceof AbortSignal)).toBe(true);
    // The one receipt reported keeps the URL, and it was not withdrawn.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: "https://example.invalid/stall.mp4", prompt: "animate" });
  }, 15_000);

  it("does not record a dead (FAILED) video job as pending", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-fail","pollAfterSeconds":0}',
      openart_creation_get: () => ({ text: '{"status":"FAILED"}', images: [], uris: [] }),
    });
    const client = new OpenArtClient(mcp);
    const s = shot();
    const seen: (PendingVideoGen | null)[] = [];
    await expect(
      client.generateVideoClip(prod(), s, { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seen.push(rec); } }, () => {})
    ).rejects.toThrow(/failed/i);
    // The receipt reported at submission is withdrawn once the vendor says
    // the job failed: nothing is left pending.
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-fail" });
    expect(seen[1]).toBeNull();
    expect(s.pendingVideoGen).toBeUndefined();
  });
});

describe("OpenArtClient generation recorder", () => {
  it("records a successful image generation with its resolved metadata", async () => {
    const onGeneration = vi.fn();
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "kling-v2", displayName: "Kling V2", media: ["image"], modes: [] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              aspectRatio: { type: "string", enum: ["16:9", "1:1"] },
              resolution: { type: "string", enum: ["1k", "2k", "4k"] },
            },
          },
        }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-rec","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("rec-jpeg")] }),
    });
    const client = new OpenArtClient(mcp, { onGeneration });
    const gen = client.imageGenFn(makeProduction())!;
    const s: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "" };

    const out = await gen("Draw a castle", [], s);
    expect(out.toString()).toBe("rec-jpeg");
    expect(onGeneration).toHaveBeenCalledTimes(1);
    expect(onGeneration).toHaveBeenCalledWith({
      kind: "image",
      model: "kling-v2",
      resolution: "1k",
      aspectRatio: "16:9",
      at: expect.any(Number),
      productionId: "prod-1",
      shotId: "s1",
    });
  });

  it("does not record a failed image submission", async () => {
    const onGeneration = vi.fn();
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "m", media: ["image"], modes: [] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_image: () => '{"status":"PENDING","historyId":"h-fail","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"FAILED"}', images: [], uris: [] }),
    });
    const client = new OpenArtClient(mcp, { onGeneration });
    const gen = client.imageGenFn(makeProduction())!;

    await expect(gen("any", [])).rejects.toThrow(/failed/i);
    expect(onGeneration).not.toHaveBeenCalled();
  });

  it("records a successful video generation with its resolution and length", async () => {
    const onGeneration = vi.fn();
    const folder = path.join(dataDir, "prod");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));

    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              resolution: { type: "string", enum: ["720p", "1080p"] },
              duration: { type: "string", enum: ["5s", "10s"] },
            },
          },
        }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-vid","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const client = new OpenArtClient(mcp, { onGeneration });
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };

    const { rel } = await client.generateVideoClip(
      prod,
      shot,
      { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate" },
      () => {}
    );
    expect(rel).toContain("shot-0100-");
    expect(onGeneration).toHaveBeenCalledTimes(1);
    expect(onGeneration).toHaveBeenCalledWith({
      kind: "video",
      model: "veo-3",
      resolution: "1080p",
      durationSec: 5,
      at: expect.any(Number),
      productionId: "prod-1",
      shotId: "s1",
    });
  });
  it("forwards declared video params, drops undeclared ones, and records what was sent", async () => {
    const onGeneration = vi.fn();
    const generated: Record<string, unknown>[] = [];
    const folder = path.join(dataDir, "prod-vid-params");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              resolution: { type: "string", enum: ["720p", "1080p"] },
              duration: { type: "string", enum: ["5s", "10s"] },
              generateAudio: { type: "boolean" },
              seed: { type: "integer" },
            },
          },
        }),
      openart_generate_video: (args) => {
        generated.push(args);
        return '{"status":"PENDING","historyId":"h-vid-params","pollAfterSeconds":0}';
      },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const client = new OpenArtClient(mcp, { onGeneration });
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    await client.generateVideoClip(
      prod,
      shot,
      { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", params: { generateAudio: false, seed: 7, nope: "x" } },
      () => {}
    );
    const params = (generated[0] as Record<string, unknown>).params as Record<string, unknown>;
    // Boolean false is a real pick - it must be sent, not treated as unset.
    expect(params.generateAudio).toBe(false);
    expect(params.seed).toBe(7);
    expect(params.nope).toBeUndefined();
    expect(onGeneration).toHaveBeenCalledTimes(1);
    expect(onGeneration.mock.calls[0][0].params).toEqual({ generateAudio: false, seed: 7 });
  });

  it("records a video job at submission (before the wait ends) and clears it on success", async () => {
    const folder = path.join(dataDir, "prod-vid-pending");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    const seen: (PendingVideoGen | null)[] = [];
    let atWait: (PendingVideoGen | null)[] = [];
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-vid-fast","pollAfterSeconds":0}',
      openart_creation_wait: () => {
        atWait = [...seen];
        return { text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] };
      },
    });
    const client = new OpenArtClient(mcp);
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const { rel } = await client.generateVideoClip(
      prod,
      shot,
      { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seen.push(rec); } },
      () => {}
    );
    expect(rel).toContain("shot-0100-");
    // The receipt had been reported by the time the wait began.
    expect(atWait).toHaveLength(1);
    expect(atWait[0]).toMatchObject({ historyId: "h-vid-fast", prompt: "animate" });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-vid-fast" });
    expect(seen[1]).toBeNull();
    expect(shot.pendingVideoGen).toBeUndefined();
  });

  it("a synchronous video success reports no receipt and leaves another job's receipt as it was", async () => {
    // The reply carries the clip and no job id: this job reports no receipt,
    // so it has none to withdraw, and an older job's receipt (here still on
    // the shot, where the test put it) is not this job's to clear.
    const folder = path.join(dataDir, "prod-vid-supersede");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    const seen: (PendingVideoGen | null)[] = [];
    const older: PendingVideoGen = { historyId: "h-stale-vid", prompt: "old", model: "veo-3", at: "2026-10-14T19:04:35.443Z" };
    const shot: ProductionShot = {
      id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg",
      pendingVideoGen: older,
    };
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () => JSON.stringify({ jsonSchema: { properties: {} } }),
      openart_generate_video: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("sync-mp4")] }),
    });
    const client = new OpenArtClient(mcp);
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const { rel } = await client.generateVideoClip(
      prod,
      shot,
      { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seen.push(rec); } },
      () => {}
    );
    expect(rel).toContain("shot-0100-");
    expect(seen).toEqual([]);
    expect(shot.pendingVideoGen).toBe(older);
  });

  it("a job that never records a receipt of its own leaves an older one (another node's) as it was", async () => {
    const folder = path.join(dataDir, "prod-older-kept");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const list = () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }, { model: "m", media: ["image"], modes: [] }]);
    const form = () => JSON.stringify({ jsonSchema: { properties: {} } });
    // The submit itself fails (no job), or the vendor fails it at once (no id to keep).
    for (const reply of [() => { throw new Error("socket hang up"); }, () => ({ text: '{"status":"FAILED"}', images: [], uris: [] })]) {
      const client = new OpenArtClient(fakeMcp({ openart_model_list: list, openart_model_form_get: form, openart_generate_video: reply, openart_generate_image: reply }));
      const olderVideo: PendingVideoGen = { historyId: "h-vid1", prompt: "older", model: "veo-3", at: "", target: { kind: "videoNode", nodeId: "vid1" } };
      const vshot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg", pendingVideoGen: olderVideo };
      const seenVideo: (PendingVideoGen | null)[] = [];
      await expect(client.generateVideoClip(prod, vshot, { model: "veo-3", resolution: "1080p", durationSec: 5, prompt: "animate", onPending: (rec) => { seenVideo.push(rec); } }, () => {})).rejects.toThrow();
      expect(vshot.pendingVideoGen).toBe(olderVideo);
      expect(seenVideo).toEqual([]);

      const olderImage: PendingImageGen = { historyId: "h-older", prompt: "older", model: "m", at: "", surface: "node", target: { kind: "imagegen" } };
      const ishot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", pendingImageGen: olderImage };
      const seenImage: (PendingImageGen | null)[] = [];
      await expect(client.imageGenFn(prod, "m")!("An upscale", [], ishot, undefined, (rec) => { seenImage.push(rec); })).rejects.toThrow();
      expect(ishot.pendingImageGen).toBe(olderImage);
      expect(seenImage).toEqual([]);
    }
  });

  it("fails loudly on a stale video pick instead of billing another model", async () => {
    const folder = path.join(dataDir, "prod-stale-video");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    let submitted = false;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_generate_video: () => { submitted = true; return '{"status":"PENDING","historyId":"h-x","pollAfterSeconds":0}'; },
    });
    const client = new OpenArtClient(mcp);
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    await expect(
      client.generateVideoClip(prod, shot, { model: "higgsfield:seedance_2_5", resolution: "1080p", durationSec: 5, prompt: "animate" }, () => {})
    ).rejects.toThrow(/isn't an OpenArt model/);
    expect(submitted).toBe(false);
  });

  it("uploads video references in normal generation without setting an end frame", async () => {
    const folder = path.join(dataDir, "prod-videorefs");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.mkdirSync(path.join(folder, "references"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    fs.writeFileSync(path.join(folder, "references", "clip.mp4"), Buffer.from("mp4-bytes"));
    let seenParams: Record<string, unknown> | undefined;
    const signCalls: Record<string, unknown>[] = [];
    const putBodies: Buffer[] = [];
    const base = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              startFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
              endFrame: { type: "object", properties: { type: {}, url: {}, id: {} } },
              visualReferences: { type: "array", items: { type: "object" } },
              duration: { type: "string", enum: ["5s", "10s"] },
            },
          },
        }),
      openart_upload_sign: (args) => {
        signCalls.push(args);
        return JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: `vr-${signCalls.length}`, url: "https://example.invalid/vr" } });
      },
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-vid","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const orig = base.callRawFull.bind(base);
    (base as { callRawFull: unknown }).callRawFull = async (s: string, t: string, a: Record<string, unknown>) => {
      if (t === "openart_generate_video") seenParams = (a as { params: Record<string, unknown> }).params;
      return orig(s, t, a);
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      if (init?.body) putBodies.push(init.body as Buffer);
      return { ok: true };
    }) as unknown as typeof fetch;
    try {
      const client = new OpenArtClient(base);
      const prod = makeProduction({
        meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
        references: [{ id: "r1", name: "Clip", media: "video", mediaPath: "references/clip.mp4" }],
      });
      const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
      await client.generateVideoClip(
        prod, shot, { model: "auto", resolution: "1080p", durationSec: 5, prompt: "animate @[Clip]" }, () => {}
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    // The start frame is filled (image2video requires it), the cited video clip
    // rides visualReferences, and no end frame is set outside the in-betweener.
    expect(seenParams?.startFrame).toMatchObject({ type: "image" });
    expect(seenParams?.endFrame).toBeUndefined();
    expect(seenParams?.visualReferences).toHaveLength(2);
    // Native resolution: the uploaded bytes are the source clip untouched
    // (no submit-time downscale — a 720p copy is a user-approved retry).
    expect(putBodies.some((b) => Buffer.isBuffer(b) && b.equals(Buffer.from("mp4-bytes")))).toBe(true);
    // The video clip is signed as a video, not mislabeled as a `.png` image.
    const videoSign = signCalls.find((c) => c.contentType === "video/mp4");
    expect(videoSign?.size).toBe(Buffer.from("mp4-bytes").length);
    expect(videoSign?.mediaType).toBe("video");
    expect(videoSign?.purpose).toBe("create-video");
    expect(String(videoSign?.filename)).toMatch(/\.mp4$/);
  });

  it("submits in the advertised element2video mode when refs are present", async () => {
    const folder = path.join(dataDir, "prod-omni");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    let seenArgs: Record<string, unknown> | undefined;
    const base = fakeMcp({
      // Real model-list shape: `modes` is an object keyed by output media.
      openart_model_list: () => JSON.stringify([{
        model: "gemini-omni-flash",
        displayName: "Gemini Omni Flash",
        description: "Text-, image-, and reference/element-to-video.",
        modes: {
          video: [
            { mode: "text2video" },
            { mode: "image2video" },
            { mode: "element2video" },
          ],
        },
      }]),
      openart_model_form_get: (args) => {
        // image2video parses but declares no reference array; element2video is
        // the reference mode where the refs actually belong.
        if (args.mode === "image2video") {
          return JSON.stringify({ jsonSchema: { properties: { startFrame: { type: "object", properties: { url: {} } }, duration: { type: "string", enum: ["4s"] } } } });
        }
        if (args.mode === "element2video") {
          return JSON.stringify({ jsonSchema: { properties: { elements: { type: "array", items: {} }, elementTypes: { type: "array" }, duration: { type: "string", enum: ["4s"] } } } });
        }
        return JSON.stringify({ jsonSchema: { properties: {} } });
      },
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-x", url: "https://example.invalid/vr", type: "image" } }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-omni","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const orig = base.callRawFull.bind(base);
    (base as { callRawFull: unknown }).callRawFull = async (s: string, t: string, a: Record<string, unknown>) => {
      if (t === "openart_generate_video") seenArgs = a;
      return orig(s, t, a);
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
    try {
      const prod = makeProduction({
        meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
        characters: [{ id: "c1", name: "Hero", key: "", artwork: "data:image/png;base64,SGVyby1hcnQ=" }],
      });
      const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
      await new OpenArtClient(base).generateVideoClip(
        prod, shot, { model: "auto", resolution: "1080p", durationSec: 4, prompt: "animate @[Hero]" }, () => {}
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(seenArgs?.mode).toBe("element2video");
    const params = seenArgs?.params as Record<string, unknown>;
    // The `elements` array carries the refs; `elementTypes` (a metadata array)
    // must not be mistaken for the reference field.
    expect(params.elements).toHaveLength(2);
    expect(params.elementTypes).toBeUndefined();
    expect(params.startFrame).toBeUndefined();
  });

  it("prefers a frame-slot mode for an in-betweener even when a refy mode parses first", async () => {
    const folder = path.join(dataDir, "prod-tween-mode");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    let seenArgs: Record<string, unknown> | undefined;
    const base = fakeMcp({
      openart_model_list: () => JSON.stringify([{
        model: "tween-pro",
        displayName: "Tween Pro",
        modes: { video: [{ mode: "element2video" }, { mode: "image2video" }] },
      }]),
      openart_model_form_get: (args) => {
        // element2video: ref-array-only form — an in-between submitted here
        // would ride the array as plain references (the reported bug).
        if (args.mode === "element2video") {
          return JSON.stringify({ jsonSchema: { properties: { elements: { type: "array", items: {} }, duration: { type: "string", enum: ["4s"] } } } });
        }
        // image2video: dedicated start/end object slots, no reference array.
        return JSON.stringify({ jsonSchema: { properties: { startFrame: { type: "object", properties: { type: {}, url: {} } }, endFrame: { type: "object", properties: { type: {}, url: {} } }, duration: { type: "string", enum: ["4s"] } } } });
      },
      openart_upload_sign: () =>
        JSON.stringify({ signURL: "https://example.invalid/sign", visualReference: { id: "vr-x", url: "https://example.invalid/vr", type: "image" } }),
      openart_generate_video: () => '{"status":"PENDING","historyId":"h-tw","pollAfterSeconds":0}',
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const orig = base.callRawFull.bind(base);
    (base as { callRawFull: unknown }).callRawFull = async (s: string, t: string, a: Record<string, unknown>) => {
      if (t === "openart_generate_video") seenArgs = a;
      return orig(s, t, a);
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
    try {
      const prod = makeProduction({
        meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      });
      const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
      await new OpenArtClient(base).generateVideoClip(
        prod, shot, { model: "auto", resolution: "1080p", durationSec: 4, prompt: "turn around" }, () => {},
        undefined, [],
        { start: { name: "Start", dataUrl: "data:image/png;base64,c3RhcnQ=" }, end: { name: "End", dataUrl: "data:image/png;base64,ZW5k" } }
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(seenArgs?.mode).toBe("image2video");
    const params = seenArgs?.params as Record<string, unknown>;
    expect(params.startFrame).toMatchObject({ type: "image" });
    expect(params.endFrame).toMatchObject({ type: "image" });
  });

  it("fails loudly instead of coercing when the model can't do the requested length", async () => {
    const folder = path.join(dataDir, "prod-short");
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), Buffer.from("jpeg-bytes"));
    let submitted = false;
    const mcp = fakeMcp({
      openart_model_list: () => JSON.stringify([{ model: "veo-3", displayName: "Veo 3", media: ["image"], modes: ["video"] }]),
      openart_model_form_get: () =>
        JSON.stringify({
          jsonSchema: {
            properties: {
              resolution: { type: "string", enum: ["720p", "1080p"] },
              duration: { type: "string", enum: ["5s", "10s"] },
            },
          },
        }),
      openart_generate_video: () => { submitted = true; return '{"status":"PENDING","historyId":"h-vid","pollAfterSeconds":0}'; },
      openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [Buffer.from("fake-mp4")] }),
    });
    const client = new OpenArtClient(mcp, { onGeneration: vi.fn() });
    const prod = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    // The form proves 5s/10s only: a 2s tween block must error naming the
    // supported lengths, never submit the nearest pick (a 5s clip).
    await expect(
      client.generateVideoClip(prod, shot, { model: "auto", resolution: "1080p", durationSec: 2, prompt: "animate" }, () => {})
    ).rejects.toThrow(/doesn't support a 2s clip.*5, 10s/);
    expect(submitted).toBe(false);
  });
});

describe("OpenArtClient.videoEndFrameModels", () => {
  const formWith = (extra: Record<string, unknown>) => JSON.stringify({
    jsonSchema: {
      properties: {
        startFrame: { type: "object", properties: { type: {}, url: {} } },
        ...extra,
      },
    },
  });
  const listOf = (...models: Record<string, unknown>[]) => JSON.stringify(models);
  const vid = (model: string) => ({ model, displayName: model, media: ["video"] });

  it("detects the end-frame slot, caches it, and reports null when unreadable", async () => {
    let formCalls = 0;
    const mcp = fakeMcp({
      openart_model_form_get: (args) => {
        formCalls++;
        expect(args.mode).toBe("image2video");
        return formWith(args.model === "tween-pro" ? { endFrame: { type: "object", properties: { type: {}, url: {} } } } : {});
      },
    });
    const client = new OpenArtClient(mcp);
    expect(await client.videoEndFrameSupport("tween-pro")).toBe(true);
    expect(await client.videoEndFrameSupport("plain-vid")).toBe(false);
    expect(await client.videoEndFrameSupport("tween-pro")).toBe(true);
    expect(formCalls).toBe(2); // third call served from cache
    expect(await client.videoEndFrameSupport("auto")).toBeNull();
  });

  it("returns null (unknown) when no form parses", async () => {
    const mcp = fakeMcp({ openart_model_form_get: () => { throw new Error("no form"); } });
    expect(await new OpenArtClient(mcp).videoEndFrameSupport("mystery")).toBeNull();
  });

  it("lists only the proven end-frame video models", async () => {
    const mcp = fakeMcp({
      openart_model_list: () => listOf(vid("tween-pro"), vid("plain-vid"), { model: "picasso", displayName: "Picasso", media: ["image"] }),
      openart_model_form_get: (args) => formWith(args.model === "tween-pro" ? { lastFrame: { type: "object", properties: {} } } : {}),
    });
    const ids = await new OpenArtClient(mcp).videoEndFrameModels();
    expect(ids).toEqual(["tween-pro"]);
  });

  it("returns [] when the model list itself fails", async () => {
    const mcp = fakeMcp({ openart_model_list: () => { throw new Error("down"); } });
    expect(await new OpenArtClient(mcp).videoEndFrameModels()).toEqual([]);
  });
});

describe("openart-core creation grammar", () => {
  it("reads a nested creation status", () => {
    expect(openArtCreationStatus('{"data":{"status":"SUCCEEDED"}}')).toEqual({ status: "SUCCEEDED", failed: false });
    expect(openArtCreationStatus('{"status":"FAILED"}').failed).toBe(true);
    expect(openArtCreationStatus("no json here")).toEqual({ status: "", failed: false });
  });

  it("collects result URLs and never the echoed input/reference URLs", () => {
    const reply = JSON.stringify({
      status: "SUCCEEDED",
      params: { visualReferences: [{ url: "https://example.invalid/source.png" }] },
      results: [{ url: "https://example.invalid/out.png" }],
    });
    expect(openArtCreationResultUrls(reply, false)).toEqual(["https://example.invalid/out.png"]);
  });

  it("skips start/end frame inputs and falls back to a bare URL for non-JSON", () => {
    const reply = JSON.stringify({
      status: "SUCCEEDED",
      startFrame: { url: "https://example.invalid/start.png" },
      output: "https://example.invalid/done.png",
    });
    expect(openArtCreationResultUrls(reply, false)).toEqual(["https://example.invalid/done.png"]);
    expect(openArtCreationResultUrls("done: https://example.invalid/x.png", false)).toEqual(["https://example.invalid/x.png"]);
  });

  it("accepts an extension-less URL under an authoritative result key", () => {
    const reply = JSON.stringify({
      status: "SUCCEEDED",
      results: [{ url: "https://cdn.example.invalid/job/abc123" }],
    });
    expect(openArtCreationResultUrls(reply, false)).toEqual(["https://cdn.example.invalid/job/abc123"]);
  });

  it("still requires a media extension under an ambiguous key", () => {
    const reply = JSON.stringify({
      status: "SUCCEEDED",
      image: "https://cdn.example.invalid/job/abc123",
    });
    expect(openArtCreationResultUrls(reply, false)).toEqual([]);
  });
});

// ---- video generation with a VIDEO input ------------------------------------
//
// Field report (2026-12-02): a Seedance 2.5 Draft run through the OpenArt MCP
// with a video reference showed the INPUT video as the result; the generated
// clip existed on OpenArt. The fixtures below mirror the live
// `openart_creation_get` reply captured that day (URLs replaced): the inputs
// are echoed under `inputImages` — videos included — BEFORE the output under
// `resources`, and the output is repeated as a `resource_link` content item.

const VIN = {
  frame: "https://cdn.example.invalid/openart-uploads/create-video/Shot_0100_frame.jpg",
  input: "https://cdn.example.invalid/openart-uploads/create-video/Motion_Ref.mp4",
  output: "https://cdn.example.invalid/openart-ai/create-video/cgt-generated.mp4",
  thumb: "https://cdn.example.invalid/openart/thumbnail/create-video/cgt-generated.webp",
};

/** The live COMPLETED creation reply shape. `outputUrl: null` = a finished job
 *  that lists no output resource. */
function completedCreationReply(
  inputs: Array<{ url: string; mediaType?: string }>,
  outputUrl: string | null,
  mediaType: "video" | "image" = "video"
): string {
  return JSON.stringify({
    status: "COMPLETED",
    historyId: "h-vin",
    projectId: "proj-1",
    folderId: null,
    projectName: "Test Production",
    capabilityId: "byte-plus-seedance-2-5-draft:element2video",
    modelDisplayName: "Seedance 2.5 Draft",
    aspectRatio: "16:9",
    prompt: "animate Clip (reference image 2)",
    resolution: "480p",
    inputImages: inputs.map((i) => ({ url: i.url, role: "reference", ...(i.mediaType ? { mediaType: i.mediaType } : {}) })),
    resources: outputUrl
      ? [{
          id: "res-1",
          mediaType,
          url: outputUrl,
          status: "completed",
          aspectRatio: "16:9",
          thumbnailUrl: VIN.thumb,
          metadata: { width: 854, height: 480, duration: 6.041667, fps: 24, hasAudio: true },
          suggestedActions: [{ kind: "draft_upgrade", call: { tool: "openart_generate_video", mode: "upgrade", params: { sourceResourceId: "res-1" } }, credits: 2085 }],
        }]
      : [],
  });
}

describe("openart-core creation grammar (live reply shape)", () => {
  it("returns only the generated video when the input video is echoed first", () => {
    const reply = completedCreationReply([{ url: VIN.frame }, { url: VIN.input, mediaType: "video" }], VIN.output);
    expect(openArtCreationResultUrls(reply, true)).toEqual([VIN.output]);
  });

  it("returns only the generated image: never an echoed input or the thumbnail", () => {
    const out = "https://cdn.example.invalid/openart-ai/create-image/generated.png";
    const reply = completedCreationReply([{ url: VIN.frame }], out, "image");
    expect(openArtCreationResultUrls(reply, false)).toEqual([out]);
  });

  it("returns nothing when a finished job lists no output — not the echoed input", () => {
    const reply = completedCreationReply([{ url: VIN.frame }, { url: VIN.input, mediaType: "video" }], null);
    expect(openArtCreationResultUrls(reply, true)).toEqual([]);
  });
});

describe("OpenArt video generation with a video input", () => {
  const UNAVAILABLE = /could not be downloaded from OpenArt/i;
  let seq = 0;

  /** One isolated run: its own production folder and unique media bytes (the
   *  upload cache is keyed by content, so bytes must differ per test). */
  function setup(opts: { withVideoRef: boolean }) {
    const tag = `vin-${++seq}`;
    const folder = path.join(dataDir, tag);
    fs.mkdirSync(path.join(folder, "boards"), { recursive: true });
    fs.mkdirSync(path.join(folder, "references"), { recursive: true });
    const frameBytes = Buffer.from(`frame-jpeg-${tag}`);
    const inputBytes = Buffer.from(`INPUT-video-${tag}`);
    const outputBytes = Buffer.from(`GENERATED-video-${tag}`);
    fs.writeFileSync(path.join(folder, "boards", "shot-0100.jpg"), frameBytes);
    fs.writeFileSync(path.join(folder, "references", "clip.mp4"), inputBytes);
    const p = makeProduction({
      meta: { id: "prod-1", name: "Test Production", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      ...(opts.withVideoRef ? { references: [{ id: "r1", name: "Clip", media: "video", mediaPath: "references/clip.mp4" }] } : {}),
    });
    const shot: ProductionShot = { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/shot-0100.jpg" };
    const prompt = opts.withVideoRef ? "animate @[Clip]" : "animate";
    const clips = () => {
      const dir = path.join(folder, "boards", "0100", "video");
      return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    };
    return { folder, p, shot, prompt, inputBytes, outputBytes, clips };
  }

  /** A fake OpenArt server whose finished-job reply is `creation` (the live
   *  shape). Uploads answer with the CDN URL the creation reply later echoes. */
  function videoMcp(creation: () => string | FakeReply, submitReply = '{"status":"PENDING","historyId":"h-vin","pollAfterSeconds":0}'): McpManager {
    return fakeMcp({
      openart_model_list: () =>
        JSON.stringify([{ model: "byte-plus-seedance-2-5-draft", displayName: "Seedance 2.5 Draft", modes: { video: [{ mode: "element2video" }] } }]),
      openart_model_form_get: () =>
        JSON.stringify({ jsonSchema: { properties: { visualReferences: { type: "array", items: { type: "object" } } } } }),
      openart_upload_sign: (args) => {
        const video = args.contentType === "video/mp4";
        return JSON.stringify({
          signURL: "https://upload.example.invalid/sign",
          visualReference: { type: video ? "video" : "image", id: video ? "vr-video" : "vr-frame", url: video ? VIN.input : VIN.frame },
        });
      },
      openart_generate_video: () => submitReply,
      openart_creation_get: creation,
    });
  }

  /** Route `fetch` by URL: a Buffer is served, a number is an HTTP error. */
  function routeFetch(routes: Record<string, Buffer | number>): typeof fetch {
    return vi.fn(async (url: unknown, init?: { method?: string }) => {
      if (init?.method === "PUT") return { ok: true, status: 200 };
      const hit = routes[String(url)];
      if (hit === undefined) return { ok: false, status: 404 };
      if (typeof hit === "number") return { ok: false, status: hit };
      return {
        ok: true,
        status: 200,
        headers: { get: () => "video/mp4" },
        arrayBuffer: async () => hit.buffer.slice(hit.byteOffset, hit.byteOffset + hit.byteLength) as ArrayBuffer,
      };
    }) as unknown as typeof fetch;
  }

  async function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
    const realFetch = globalThis.fetch;
    globalThis.fetch = impl;
    try {
      return await run();
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  /** Run `start()` under fake timers and advance far enough for any wait. */
  async function settleWithTimers<T>(start: () => Promise<T>, advanceMs: number): Promise<{ value?: T; error?: unknown }> {
    vi.useFakeTimers();
    try {
      const settled = start().then((value) => ({ value }), (error: unknown) => ({ error }));
      await vi.advanceTimersByTimeAsync(advanceMs);
      return await settled;
    } finally {
      vi.useRealTimers();
    }
  }

  const draft = (prompt: string) => ({ model: "byte-plus-seedance-2-5-draft", resolution: "480p", durationSec: 6, prompt });
  const bothInputs = [{ url: VIN.frame }, { url: VIN.input, mediaType: "video" }];

  it("stores the generated video — never the echoed input video", async () => {
    const t = setup({ withVideoRef: true });
    const client = new OpenArtClient(videoMcp(() => completedCreationReply(bothInputs, VIN.output)));
    const seen: (PendingVideoGen | null)[] = [];
    const { rel } = await withFetch(
      routeFetch({ [VIN.input]: t.inputBytes, [VIN.output]: t.outputBytes }),
      () => client.generateVideoClip(t.p, t.shot, { ...draft(t.prompt), onPending: (rec) => { seen.push(rec); } }, () => {})
    );
    const stored = fs.readFileSync(path.join(t.folder, rel));
    expect(stored.equals(t.outputBytes)).toBe(true);
    expect(stored.equals(t.inputBytes)).toBe(false);
    // The receipt reported at submission was withdrawn once the clip was stored.
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-vin" });
    expect(seen[1]).toBeNull();
    expect(t.shot.pendingVideoGen).toBeUndefined();
  });

  it("excludes an echoed input by identity, whatever key or URL it comes back under", async () => {
    // An unrecognized reply shape: the input rides an ambiguous `media` list
    // under a CDN alias (not the uploaded URL) that serves the input's bytes.
    const t = setup({ withVideoRef: true });
    const alias = "https://cdn-alias.example.invalid/processed/Motion_Ref.mp4";
    const client = new OpenArtClient(
      videoMcp(() => JSON.stringify({ status: "COMPLETED", media: [{ url: alias }, { url: VIN.input }, { url: VIN.output }] }))
    );
    const { rel } = await withFetch(
      routeFetch({ [alias]: t.inputBytes, [VIN.input]: t.inputBytes, [VIN.output]: t.outputBytes }),
      () => client.generateVideoClip(t.p, t.shot, draft(t.prompt), () => {})
    );
    expect(fs.readFileSync(path.join(t.folder, rel)).equals(t.outputBytes)).toBe(true);
  });

  it("fails visibly when the generated video can't be downloaded — and a later Fetch gets it", async () => {
    const t = setup({ withVideoRef: true });
    // Defensive: the live submission reply carries no media today, but if it
    // ever echoes the inputs, that URL is not a result either.
    const submit =JSON.stringify({ status: "PENDING", historyId: "h-vin", pollAfterSeconds: 0, inputImages: [{ url: VIN.frame }, { url: VIN.input, mediaType: "video" }] });
    const client = new OpenArtClient(
      videoMcp(() => ({ text: completedCreationReply(bothInputs, VIN.output), uris: [VIN.output] }), submit)
    );

    // The input is downloadable, the generated output is not (CDN says 403).
    const seen: (PendingVideoGen | null)[] = [];
    const failed = await withFetch(routeFetch({ [VIN.input]: t.inputBytes, [VIN.output]: 403 }), () =>
      settleWithTimers(() => client.generateVideoClip(t.p, t.shot, { ...draft(t.prompt), onPending: (rec) => { seen.push(rec); } }, () => {}), 5 * 60_000)
    );
    expect(String(failed.error)).toMatch(UNAVAILABLE);
    expect(failed.error).toBeInstanceOf(ResultUnavailableError);
    // Nothing was stored as the "result" — in particular not the input.
    expect(t.clips()).toEqual([]);
    // The finished job stays reclaimable (its one receipt was not withdrawn),
    // and its receipt names the inputs.
    expect(seen).toHaveLength(1);
    const receipt = lastReceipt(seen);
    expect(receipt).toMatchObject({ historyId: "h-vin", model: "byte-plus-seedance-2-5-draft" });
    expect(receipt.url).toBeUndefined();
    expect(receipt.refUrls).toContain(VIN.input);

    // Still undownloadable: Fetch reports the same visible error (not "still
    // rendering"), as the reclaimable kind so the receipt is kept.
    const again = await withFetch(routeFetch({ [VIN.input]: t.inputBytes, [VIN.output]: 403 }), () =>
      settleWithTimers(() => client.recheckPendingVideo(receipt), 5 * 60_000)
    );
    expect(String(again.error)).toMatch(UNAVAILABLE);
    expect(again.error).toBeInstanceOf(ResultUnavailableError);

    // Once the CDN serves it, Fetch returns the generated video.
    const got = await withFetch(routeFetch({ [VIN.input]: t.inputBytes, [VIN.output]: t.outputBytes }), () =>
      client.recheckPendingVideo(receipt)
    );
    expect(got?.buf.equals(t.outputBytes)).toBe(true);
    expect(got?.ext).toBe("mp4");
  });

  it("fails visibly when the finished job lists no output — instead of showing the input", async () => {
    const t = setup({ withVideoRef: true });
    const client = new OpenArtClient(videoMcp(() => completedCreationReply(bothInputs, null)));
    const seen: (PendingVideoGen | null)[] = [];
    const failed = await withFetch(routeFetch({ [VIN.input]: t.inputBytes }), () =>
      settleWithTimers(() => client.generateVideoClip(t.p, t.shot, { ...draft(t.prompt), onPending: (rec) => { seen.push(rec); } }, () => {}), 5 * 60_000)
    );
    expect(String(failed.error)).toMatch(UNAVAILABLE);
    expect(t.clips()).toEqual([]);
    // The job's one receipt stays: an unavailable result is not a failed job.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ historyId: "h-vin" });
  });

  it("keeps waiting through in-progress polls that echo the inputs (live RUNNING shape)", async () => {
    const t = setup({ withVideoRef: true });
    // Captured live while rendering: the inputs are already echoed and the
    // output resource exists, but with an empty url.
    const running = JSON.stringify({
      status: "RUNNING",
      historyId: "h-vin",
      capabilityId: "byte-plus-seedance-2-5-draft:element2video",
      inputImages: [{ url: VIN.frame, role: "reference" }, { url: VIN.input, role: "reference", mediaType: "video" }],
      resourceCount: 1,
      resources: [{ id: "res-1", mediaType: "video", url: "", status: "processing", aspectRatio: "16:9" }],
      pollAfterSeconds: 10,
    });
    let polls = 0;
    const client = new OpenArtClient(videoMcp(() => (++polls <= 2 ? running : completedCreationReply(bothInputs, VIN.output))));
    const fetchImpl = routeFetch({ [VIN.input]: t.inputBytes, [VIN.output]: t.outputBytes });
    const done = await withFetch(fetchImpl, () =>
      settleWithTimers(() => client.generateVideoClip(t.p, t.shot, draft(t.prompt), () => {}), 60_000)
    );
    expect(done.error).toBeUndefined();
    expect(fs.readFileSync(path.join(t.folder, done.value!.rel)).equals(t.outputBytes)).toBe(true);
    expect(polls).toBeGreaterThanOrEqual(3);
    // The echoed input was never even fetched as a candidate result.
    const fetched = (fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
    expect(fetched).not.toContain(VIN.input);
  });

  it("control: image-to-video (no video input) still stores the generated video", async () => {
    const t = setup({ withVideoRef: false });
    const client = new OpenArtClient(
      videoMcp(() => ({ text: completedCreationReply([{ url: VIN.frame }], VIN.output), uris: [VIN.output] }))
    );
    const seen: (PendingVideoGen | null)[] = [];
    const { rel } = await withFetch(routeFetch({ [VIN.output]: t.outputBytes }), () =>
      client.generateVideoClip(t.p, t.shot, { ...draft(t.prompt), onPending: (rec) => { seen.push(rec); } }, () => {})
    );
    expect(fs.readFileSync(path.join(t.folder, rel)).equals(t.outputBytes)).toBe(true);
    // Reported at submission, withdrawn once the clip was stored.
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ historyId: "h-vin" });
    expect(seen[1]).toBeNull();
    expect(t.shot.pendingVideoGen).toBeUndefined();
  });

  it("control: a reply that echoes no inputs (text-to-video shape) stores the generated video", async () => {
    const t = setup({ withVideoRef: false });
    const client = new OpenArtClient(videoMcp(() => completedCreationReply([], VIN.output)));
    const { rel } = await withFetch(routeFetch({ [VIN.output]: t.outputBytes }), () =>
      client.generateVideoClip(t.p, t.shot, draft(t.prompt), () => {})
    );
    expect(fs.readFileSync(path.join(t.folder, rel)).equals(t.outputBytes)).toBe(true);
  });
});