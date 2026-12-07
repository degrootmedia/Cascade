/**
 * Images the Mograph Assistant makes with the user's art generator: what it may
 * order, which model makes it, and that an image that was paid for always ends
 * up in the project. The generator is a fake: nothing is sent or charged.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mograph-images-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir }, nativeImage: {}, dialog: {} }));
// (Loaded with the real provider; its PDF reader does not resolve in tests.)
vi.mock("../src/main/scripting.js", () => ({ extractScriptText: vi.fn(), isGoogleDocUrl: vi.fn(() => false) }));

import type { LedgerGenMeta, OpenArtModelChoice, PendingImageGen } from "../src/shared/ipc.js";
import type { McpManager } from "../src/main/mcp.js";
import { OpenArtClient } from "../src/main/providers/openart.js";
import type { MediaProvider } from "../src/main/providers/types.js";
import { createImageMaker } from "../src/main/mograph/image-maker.js";
import { GenerationFailedError } from "../src/main/providers/job-outcome.js";
import { costOf, formatCost } from "../src/main/mograph/session.js";
import { emptyTally } from "../src/shared/usage.js";
import * as store from "../src/main/mograph/store.js";
import { useTestProduction } from "./mograph-test-production.js";
import { MAX_IMAGES, makeMographTools, newGenerationState, type ImageRequest, type MadeImage, type MographToolHost } from "../src/main/mograph/tools.js";
import type { MographAsset } from "../src/shared/mograph/types.js";
import { starterSpec } from "../src/shared/mograph/spec.js";

/** The production the videos belong to (their files go in its folder). */
const PROD = useTestProduction(dataDir);

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const text = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);
const want = (over: Partial<ImageRequest> = {}): ImageRequest => ({ prompt: "a red kite over a beach", name: "kite", shape: "16:9", resolution: "1k", transparent: false, references: [], ...over });
const receipt = (over: Partial<PendingImageGen> = {}): PendingImageGen => ({ historyId: "job-1", prompt: "a red kite over a beach", model: "seedream", resolution: "1k", aspectRatio: "16:9", at: new Date().toISOString(), ...over });
const model = (id: string, over: Partial<OpenArtModelChoice> = {}): OpenArtModelChoice => ({ id, displayName: id.toUpperCase(), description: "", imageInput: true, videoInput: false, cost: null, ...over });

type Submitted = { prompt: string; refs: string[]; params?: unknown; model?: string; resolution?: string; shape?: string };

/** A generator that answers each submission with `answer`, and each later question with `recheck`. */
function fakeArt(answer: (onPending: (r: PendingImageGen | null) => void) => Promise<Buffer>, over: { price?: MediaProvider["imagePrice"]; available?: boolean; models?: OpenArtModelChoice[]; lastUsed?: string[]; transparent?: string[]; recheck?: () => Promise<Buffer | null> } = {}) {
  const submitted: Submitted[] = [];
  const billed: LedgerGenMeta[] = [];
  const landed: string[] = [];
  const provider = {
    id: "openart",
    displayName: "OpenArt",
    isAvailable: () => over.available !== false,
    imageGenFn: (_p: unknown, modelId?: string, resolution?: string, _log?: unknown, shape?: string) => async (prompt: string, refs: { name: string }[], _shot: unknown, params: unknown, onPending: (r: PendingImageGen | null) => void) => {
      submitted.push({ prompt, refs: refs.map((r) => r.name), params, model: modelId, resolution, shape });
      return answer(onPending);
    },
    modelOptions: async (id: string) => ({ fields: over.transparent?.includes(id) ? [{ name: "background", values: ["auto", "transparent", "opaque"] }] : [] }),
    recheckPendingImage: over.recheck ?? (async () => null),
    getGenerationCost: async () => 12,
    imagePrice: over.price,
  } as unknown as MediaProvider;
  const maker = createImageMaker(
    { active: () => provider, byId: () => provider, models: async () => over.models ?? [model("seedream"), model("nano")], lastUsed: () => over.lastUsed ?? [], bill: (m) => billed.push(m) },
    { landed: (id) => landed.push(id), log: () => undefined },
    5
  );
  const make = (id: string, requests: ImageRequest[], wanted?: string, stop = new AbortController().signal) => maker.make(id, requests, wanted, stop);
  return { maker: { ...maker, make }, submitted, billed, landed };
}

describe("the image maker: every paid image ends up in the project", () => {
  it("adds the finished image to the assets under its name, marked with its prompt", async () => {
    const p = store.createProject(PROD, "Beach");
    const { maker, submitted, billed, landed } = fakeArt(async (onPending) => {
      onPending(receipt());
      // The receipt is on disk before the wait: closing Cascade now would not lose the image.
      expect(JSON.parse(fs.readFileSync(path.join(dataDir, "mograph-videos", `${p.id}.json`), "utf8")).imageJobs).toMatchObject([{ name: "kite", provider: "openart", receipt: { historyId: "job-1" } }]);
      onPending(null);
      return PNG;
    });
    expect(await maker.make(p.id, [want({ shape: "9:16", resolution: "2k" })])).toEqual([{ rel: "assets/kite.png" }]);
    expect(submitted).toEqual([{ prompt: "a red kite over a beach", refs: [], params: undefined, model: "seedream", resolution: "2k", shape: "9:16" }]);
    expect(store.listAssets(p.id)).toMatchObject([{ rel: "assets/kite.png", kind: "image", prompt: "a red kite over a beach" }]);
    expect(store.loadProject(p.id).imageJobs).toEqual([]);
    expect(landed).toEqual([p.id]);
    expect(billed).toEqual([]); // the provider records this one itself
    // A file of the user's own under the name of a generated one that was deleted is the user's own.
    fs.rmSync(path.join(store.assetsDir(p.id), "kite.png"));
    store.writeAsset(p.id, "kite.png", PNG);
    expect(store.listAssets(p.id)[0].prompt).toBeUndefined();
    store.deleteAsset(p.id, "assets/kite.png");
    expect(fs.readdirSync(store.assetsDir(p.id))).toEqual([]);
  });

  it("collects an image whose wait ran out, without ordering it again, and bills it once", async () => {
    const p = store.createProject(PROD, "Beach");
    let asked = 0;
    const { maker, submitted, billed } = fakeArt(
      async (onPending) => {
        onPending(receipt());
        throw new Error("still rendering after 150 s");
      },
      { recheck: async () => (++asked < 3 ? null : PNG) }
    );
    expect(await maker.make(p.id, [want()])).toEqual([{ later: true }]);
    await vi.waitFor(() => expect(store.loadProject(p.id).imageJobs).toEqual([]));
    expect(store.listAssets(p.id)).toMatchObject([{ rel: "assets/kite.png", prompt: "a red kite over a beach" }]);
    expect(submitted).toHaveLength(1);
    // Into the expenses of the video's production.
    await vi.waitFor(() => expect(billed).toMatchObject([{ kind: "image", model: "seedream", credits: 12, productionId: PROD }]));
  });

  it("asks the generator when a job seems to have failed: it may only have lost the connection", async () => {
    const p = store.createProject(PROD, "Beach");
    const answer = async (onPending: (r: PendingImageGen | null) => void): Promise<Buffer> => {
      onPending(receipt());
      onPending(null); // what the command-line generators do when a command fails for any reason
      throw new Error("higgsfield generate wait failed: network unreachable");
    };
    const fine = fakeArt(answer, { recheck: async () => PNG });
    expect(await fine.maker.make(p.id, [want()])).toEqual([{ rel: "assets/kite.png" }]);
    expect(fine.billed).toHaveLength(1);
    const offline = fakeArt(answer, { recheck: async () => null });
    expect(await offline.maker.make(p.id, [want()])).toEqual([{ later: true }]);
    expect(store.loadProject(p.id).imageJobs).toHaveLength(1);
    store.saveProject({ ...store.loadProject(p.id), imageJobs: [] });
  });

  it("keeps the receipt when asking the generator fails for any reason but its own 'failed'", async () => {
    const p = store.createProject(PROD, "Beach");
    const answer = async (onPending: (r: PendingImageGen | null) => void): Promise<Buffer> => {
      onPending(receipt());
      throw new Error("higgsfield generate wait failed: network unreachable");
    };
    const offline = fakeArt(answer, {
      recheck: async () => {
        throw new Error("higgsfield generate get failed: network unreachable");
      },
    });
    expect(await offline.maker.make(p.id, [want()])).toEqual([{ later: true }]);
    expect(store.loadProject(p.id).imageJobs).toHaveLength(1);
    store.saveProject({ ...store.loadProject(p.id), imageJobs: [] });
  });

  it("keeps an image that could not be saved, and gets it again without a second bill", async () => {
    const p = store.createProject(PROD, "Beach");
    const folder = store.assetsDir(p.id);
    fs.rmSync(folder, { recursive: true });
    fs.writeFileSync(folder, "in the way");
    const { maker, submitted, billed } = fakeArt(
      async (onPending) => {
        onPending(receipt());
        onPending(null);
        return PNG;
      },
      { recheck: async () => PNG }
    );
    expect(await maker.make(p.id, [want()])).toEqual([{ later: true }]);
    fs.rmSync(folder);
    await vi.waitFor(() => expect(store.listAssets(p.id)).toHaveLength(1));
    expect(store.loadProject(p.id).imageJobs).toEqual([]);
    expect([submitted.length, billed.length]).toEqual([1, 0]); // the provider had recorded it already
  });

  it("Stop orders nothing more, and does not wait for what was ordered; that still arrives", async () => {
    const p = store.createProject(PROD, "Beach");
    let finish = (): void => undefined;
    const { maker, submitted } = fakeArt((onPending) => {
      onPending(receipt());
      return new Promise((resolve) => (finish = () => resolve(PNG)));
    });
    const stop = new AbortController();
    const waiting = maker.make(p.id, [want()], undefined, stop.signal);
    await vi.waitFor(() => expect(submitted).toHaveLength(1));
    expect(maker.isMaking(p.id)).toBe(true);
    stop.abort();
    expect(await waiting).toEqual([{ later: true }]);
    await expect(maker.make(p.id, [want()], undefined, stop.signal)).rejects.toThrow("pressed Stop");
    const early = new AbortController();
    const cancelled = maker.make(p.id, [want()], undefined, early.signal);
    early.abort();
    await expect(cancelled).rejects.toThrow("pressed Stop");
    finish();
    await vi.waitFor(() => expect(store.listAssets(p.id)).toHaveLength(1));
    expect(submitted).toHaveLength(1);
    expect(maker.isMaking(p.id)).toBe(false);
  });

  it("collects after a restart, and gives up on a job that failed, or that is not there after a week", async () => {
    const p = store.createProject(PROD, "Beach");
    const job = (id: string, over: Partial<PendingImageGen> = {}) => ({ id, provider: "openart" as const, name: id, receipt: receipt({ historyId: id, ...over }) });
    const old = { at: "2026-01-01T00:00:00.000Z" };
    store.saveProject({ ...store.loadProject(p.id), imageJobs: [job("fine"), job("old", old)] });
    await fakeArt(async () => PNG, { recheck: async () => PNG }).maker.collect(p.id);
    expect(store.listAssets(p.id).map((a) => a.name)).toEqual(["fine.png", "old.png"]);
    store.saveProject({ ...store.loadProject(p.id), imageJobs: [job("gone", old)] });
    await fakeArt(async () => PNG, { recheck: async () => null }).maker.collect(p.id);
    store.saveProject({ ...store.loadProject(p.id), imageJobs: [job("dead")] });
    await fakeArt(async () => PNG, {
      recheck: async () => {
        throw new GenerationFailedError("FAILED");
      },
    }).maker.collect(p.id);
    expect(store.loadProject(p.id).imageJobs).toEqual([]);
    expect(store.listAssets(p.id)).toHaveLength(2);
  });

  it("makes several side by side, and one that fails does not take the others with it", async () => {
    const p = store.createProject(PROD, "Beach");
    let n = 0;
    const refused = async (): Promise<never> => {
      throw new GenerationFailedError("refused by the content filter");
    };
    const { maker } = fakeArt(
      async (onPending) => {
        const mine = ++n;
        onPending(receipt({ historyId: `job-${mine}` }));
        await new Promise((r) => setTimeout(r, 5));
        onPending(null);
        return mine === 2 ? refused() : PNG;
      },
      { recheck: refused }
    );
    expect(await maker.make(p.id, [want(), want(), want()])).toEqual([{ rel: "assets/kite.png" }, { error: "refused by the content filter" }, { rel: "assets/kite (2).png" }]);
    expect(store.loadProject(p.id).imageJobs).toEqual([]);
  });
});

describe("the image maker: what an image costs", () => {
  it("asks for the price with the settings it orders, and a missing or slow answer holds nothing up", async () => {
    const p = store.createProject(PROD, "Beach");
    const asked: unknown[] = [];
    const priced = fakeArt(async () => PNG, { price: async (req, refs) => (asked.push([req, refs]), 12.5) });
    expect(await priced.maker.make(p.id, [want({ shape: "9:16", resolution: "2k" })])).toEqual([{ rel: "assets/kite.png", credits: 12.5 }]);
    expect(asked).toEqual([[{ model: "seedream", kind: "image", resolution: "2k", aspectRatio: "9:16", params: undefined }, false]]);
    expect(await fakeArt(async () => PNG, { price: async () => null }).maker.make(p.id, [want()])).toEqual([{ rel: "assets/kite (2).png" }]);
    vi.useFakeTimers();
    try {
      const { maker, submitted } = fakeArt(async () => PNG, { price: () => new Promise(() => undefined) });
      const made = maker.make(p.id, [want()]);
      await vi.advanceTimersByTimeAsync(6000);
      expect(await made).toEqual([{ rel: "assets/kite (3).png" }]);
      expect(submitted).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("OpenArt: its own price lookup, with exactly the fields of the order", async () => {
    const asked: Record<string, unknown>[] = [];
    let form = JSON.stringify({ jsonSchema: { properties: { aspectRatio: { type: "string", enum: ["16:9", "9:16"] }, resolution: { type: "string", enum: ["1K", "2K"] } } } });
    const replies: Record<string, (args: Record<string, unknown>) => string> = {
      openart_model_list: () => JSON.stringify([{ model: "seedream", displayName: "Seedream", media: ["image"], modes: [] }]),
      openart_model_form_get: () => form,
      // (The reply's shape is from a captured live one.)
      openart_model_cost: (args) => (asked.push(args), JSON.stringify({ currency: "credits", balance: 99030, items: [{ model: "seedream", mode: "text2image", config: {}, unitCredits: 24, quantity: 1, totalCredits: 24, affordable: true }] })),
    };
    const mcp = { getTools: () => Object.fromEntries(Object.keys(replies).map((t) => [`openart__${t}`, {}])), callRaw: async (_s: string, t: string, a: Record<string, unknown>) => replies[t](a) } as unknown as McpManager;
    const req = { model: "seedream", kind: "image" as const, resolution: "2k", aspectRatio: "9:16" };
    expect(await new OpenArtClient(mcp).imagePrice(req, false)).toBe(24);
    expect(asked).toEqual([{ mode: "text2image", model: "seedream", params: { aspectRatio: "9:16", resolution: "2K" } }]);
    expect(await new OpenArtClient(mcp).imagePrice(req, true)).toBeNull(); // references change the price
    form = "no form today"; // the price would be that of the default settings
    expect(await new OpenArtClient(mcp).imagePrice(req, false)).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

describe("the image maker: which model makes the image", () => {
  const p = (): string => store.createProject(PROD, "Beach").id;
  it("uses the user's own choice, the one that is asked for by name, or one that can do what is asked", async () => {
    const models = [model("first"), model("mine"), model("clips", { videoInput: true })];
    const { maker, submitted } = fakeArt(async () => PNG, { models, lastUsed: ["gone", "clips", "mine"], transparent: ["first"] });
    const id = p();
    store.writeAsset(id, "logo.png", PNG);
    await maker.make(id, [want()]);
    await maker.make(id, [want()], "First");
    await maker.make(id, [want({ references: ["assets/logo.png"] })]);
    await maker.make(id, [want({ transparent: true })]);
    expect(submitted.map((s) => s.model)).toEqual(["mine", "first", "mine", "first"]);
    expect(submitted[2].refs).toEqual(["assets/logo.png"]);
    expect(submitted[3].params).toEqual({ background: "transparent" });
  });

  it("orders nothing when part of the call cannot work", async () => {
    const { maker, submitted } = fakeArt(async () => PNG, { models: [model("first"), model("clips", { videoInput: true })] });
    await expect(maker.make(p(), [want()], "clips")).rejects.toThrow('OpenArt has no image model "clips". It has: FIRST.');
    await expect(maker.make(p(), [want(), want({ transparent: true })])).rejects.toThrow("No image model of OpenArt can make a transparent background");
    await expect(maker.make(p(), [want(), want({ references: ["assets/gone.png"] })])).rejects.toThrow("cannot be a reference");
    expect(submitted).toEqual([]);
    const off = fakeArt(async () => PNG, { available: false });
    await expect(off.maker.make(p(), [want()])).rejects.toThrow("OpenArt is not connected");
  });
});

it("through Cascade's own OpenArt connection: an upright, transparent image, in the production's OpenArt project and its expenses", async () => {
  const sent: Record<string, unknown>[] = [];
  const replies: Record<string, (args: Record<string, unknown>) => { text: string; images: Buffer[] }> = {
    openart_model_list: () => ({ text: JSON.stringify([{ model: "seedream", displayName: "Seedream", media: ["image"], modes: [] }]), images: [] }),
    openart_model_form_get: () => ({ text: JSON.stringify({ jsonSchema: { properties: { aspectRatio: { type: "string", enum: ["16:9", "9:16"] }, resolution: { type: "string", enum: ["1K", "2K"] }, background: { type: "string", enum: ["auto", "transparent", "opaque"] } } } }), images: [] }),
    // The production's project exists: it is used, not made again.
    openart_project_list: () => ({ text: JSON.stringify([{ id: "proj-film", name: "Test film", canGenerate: true }]), images: [] }),
    openart_project_create: () => {
      throw new Error("the production's project exists already");
    },
    openart_generate_image: (args) => (sent.push(args), { text: '{"status":"PENDING","historyId":"h-1","pollAfterSeconds":0}', images: [] }),
    openart_creation_wait: () => ({ text: '{"status":"SUCCEEDED"}', images: [PNG] }),
  };
  const mcp = {
    getTools: () => Object.fromEntries(Object.keys(replies).map((t) => [`openart__${t}`, { definition: { function: { name: t } } }])),
    callRaw: async (_s: string, t: string, a: Record<string, unknown>) => replies[t](a).text,
    callRawFull: async (_s: string, t: string, a: Record<string, unknown>) => replies[t](a),
    callRawContent: async (_s: string, t: string, a: Record<string, unknown>) => ({ ...replies[t](a), uris: [] }),
  } as unknown as McpManager;
  const billed: LedgerGenMeta[] = [];
  const openart = new OpenArtClient(mcp, { onGeneration: (m) => billed.push(m) });
  const p = store.createProject(PROD, "Beach");
  const maker = createImageMaker({ active: () => openart, byId: () => openart, models: () => openart.listModelChoices(), lastUsed: () => [], bill: () => undefined }, { landed: () => undefined, log: () => undefined });
  expect(await maker.make(p.id, [want({ shape: "9:16", resolution: "2k", transparent: true })], undefined, new AbortController().signal)).toEqual([{ rel: "assets/kite.png" }]);
  expect(sent).toEqual([{ mode: "text2image", model: "seedream", projectId: "proj-film", params: { prompt: "a red kite over a beach", aspectRatio: "9:16", resolution: "2K", background: "transparent" } }]);
  expect(billed).toMatchObject([{ kind: "image", model: "seedream", productionId: PROD }]);
  expect(store.loadProject(p.id).imageJobs).toEqual([]);
});

describe("mograph_generate_images", () => {
  const assets: MographAsset[] = [
    { rel: "assets/client.png", name: "client.png", bytes: 1, kind: "image" },
    { rel: "assets/kite.png", name: "kite.png", bytes: 1, kind: "image", width: 1344, height: 768, prompt: "a red kite" },
  ];
  let ordered: ImageRequest[][] = [];
  let shared: string[][] = [];
  beforeEach(() => {
    ordered = [];
    shared = [];
  });
  const toolFor = (over: Partial<MographToolHost> = {}, vision = false) => {
    const gen = newGenerationState();
    const host: MographToolHost = {
      getSpec: () => starterSpec("Start"),
      commitSpec: () => undefined,
      listAssets: () => assets,
      renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
      onCheck: () => undefined,
      viewAsset: async (rel, _at, longEdge) => ({ dataUrl: `data:image/png;base64,${rel}@${longEdge}`, scale: 0.5 }),
      generateImages: async (requests) => {
        ordered.push(requests);
        return requests.map((): MadeImage => ({ rel: "assets/kite.png" }));
      },
      mayShare: async (files) => {
        shared.push(files);
        return false;
      },
      ...over,
    };
    return { gen, tool: makeMographTools(host, () => gen, { vision }).mograph_generate_images };
  };

  it("shows the pictures it made in the chat, by address, so they do not swell the saved history", async () => {
    const { tool } = toolFor({ assetUrl: (rel) => `cascade-media://mograph-1/${encodeURIComponent(rel)}` });
    const out = (await tool.run({ images: [{ prompt: "a red kite", name: "kite" }] }, "")) as { images?: string[]; modelImages?: string[] };
    expect(out.images).toEqual(["cascade-media://mograph-1/assets%2Fkite.png"]);
    expect(out.modelImages).toBeUndefined();
  });

  it("makes images without asking, and shows them to a model that can see", async () => {
    const { tool, gen } = toolFor({}, true);
    expect(tool.requiresApproval).toBe(false);
    const out = await tool.run({ images: [{ prompt: " a red kite ", name: "kite.png" }] }, "");
    expect(ordered).toEqual([[{ prompt: "a red kite", name: "kite", shape: "16:9", resolution: "1k", transparent: false, references: [] }]]);
    expect(text(out)).toContain("assets/kite.png  1344x768  (generated image)");
    expect((out as { modelImages: string[] }).modelImages).toEqual(["data:image/png;base64,assets/kite.png@768"]);
    expect(gen).toMatchObject({ imagesOrdered: 1, imagesMade: 1 });
    expect((await toolFor().tool.run({ images: [{ prompt: "x", name: "x" }] }, "")) as object).not.toHaveProperty("modelImages");
  });

  it("puts the style in front of the prompt, whatever the prompt starts with; a style alone is not an order", async () => {
    const { tool } = toolFor();
    await tool.run({ images: [{ prompt: "Style: is in the prompt already", style: " 35mm photo ", name: "a" }] }, "");
    expect(ordered[0][0].prompt).toBe("Style: 35mm photo\n\nStyle: is in the prompt already");
    expect(text(await tool.run({ images: [{ prompt: " ", style: "35mm photo", name: "a" }] }, ""))).toContain("each with a prompt");
    expect(ordered).toHaveLength(1);
  });

  it("adds up what the pictures cost; a failed one costs nothing, a late one does", async () => {
    const made: MadeImage[] = [{ rel: "assets/kite.png", credits: 12.5 }, { later: true, credits: 4 }, { error: "refused" }];
    const { tool, gen } = toolFor({ generateImages: async () => made });
    await tool.run({ images: [1, 2, 3].map((n) => ({ prompt: "x", name: `x${n}` })) }, "");
    expect(gen).toMatchObject({ imagesMade: 2, imagesPriced: 2, imageCredits: 16.5 });
  });

  it("a name from the model is only ever a name", async () => {
    const { tool } = toolFor();
    await tool.run({ images: ["..", "backgrounds/", "../../x.png", "Ciel d'été.webp"].map((name) => ({ prompt: "x", name })) }, "");
    expect(ordered[0].map((r) => r.name)).toEqual(["image 1", "backgrounds", "x", "Ciel d t"]);
  });

  it(`stops at ${MAX_IMAGES} images for one request; a call that could not be ordered does not count`, async () => {
    const four = { images: [1, 2, 3, 4].map((n) => ({ prompt: "x", name: `x${n}` })) };
    let working = false;
    const { tool, gen } = toolFor({
      generateImages: async (requests) => {
        if (!working) throw new Error("OpenArt is not connected.");
        ordered.push(requests);
        return requests.map((): MadeImage => ({ error: "refused" }));
      },
    });
    expect(text(await tool.run(four, ""))).toBe("Nothing was made: OpenArt is not connected.");
    working = true;
    await tool.run(four, "");
    expect(text(await tool.run(four, ""))).toContain('"x1" was not made: refused');
    expect(text(await tool.run({ images: [{ prompt: "x", name: "x" }] }, ""))).toContain("8 of the 8 images for this request are used");
    expect(text(await tool.run({ images: [...four.images, ...four.images] }, ""))).toContain("at most 4 images at once");
    expect(ordered).toHaveLength(2);
    expect(gen).toMatchObject({ imagesOrdered: 8, imagesMade: 0 });
  });

  it("asks before one of the user's own files goes to the generator, and not for images it made itself", async () => {
    const refs = (references: string[]) => ({ images: [{ prompt: "x", name: "x", references }] });
    const { tool } = toolFor();
    expect(text(await tool.run(refs(["assets/kite.png", "assets/client.png"]), ""))).toContain("did not agree to send assets/client.png");
    expect(shared).toEqual([["assets/client.png"]]);
    expect(ordered).toEqual([]);
    await tool.run(refs(["assets/kite.png"]), "");
    expect(shared).toHaveLength(1);
    expect(ordered).toHaveLength(1);
    expect(text(await tool.run(refs(["assets/nothing.png"]), ""))).toContain("assets/nothing.png is not in this project");
  });
});

it("the cost line says how many images were made, and who bills for them", () => {
  const usage = { ...emptyTally(), calls: 1, input: 1000, output: 100, costUsd: 0.02, hasCost: true };
  const cost = costOf(usage, { ...newGenerationState(), imagesMade: 2 }, "anthropic", "claude", null, "OpenArt");
  expect(formatCost(cost)).toContain("$0.02 · 2 images billed by OpenArt · 1,000 tokens in");
  expect(formatCost(costOf(usage, newGenerationState(), "anthropic", "claude"))).not.toContain("image");
  // With the price, but only when it is known for all of them.
  const line = (imagesPriced: number): string => formatCost(costOf(usage, { ...newGenerationState(), imagesMade: 2, imagesPriced, imageCredits: 24 }, "anthropic", "claude", null, "OpenArt"));
  expect(line(2)).toContain("$0.02 · 2 images, 24 credits billed by OpenArt · 1,000 tokens in");
  expect(line(1)).toContain("$0.02 · 2 images billed by OpenArt · 1,000 tokens in");
});
