/**
 * The 3D Assistant with Tripo Studio (beta), 2026-12-06: the Forma/Tripo mode, the Tripo tools, Stop, and "Add to
 * Mograph project", through the tab as main wires it (register.ts): its IPC handlers, the real core Agent, the real
 * Tripo connection signed in to a local stand-in of Tripo's MCP and OAuth servers (fixtures/tripo-standin.mjs) with
 * Tripo Studio's tools as the live server answered them (fixtures/tripo-studio-standin.mjs), and a local server
 * playing the model on the OpenAI-compatible wire.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-model3d-tripo-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s, "utf8").toString("base64")}`),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").slice(4), "base64").toString("utf8"),
  },
  shell: {
    openExternal: () => {
      throw new Error("the system browser must never be opened in a test");
    },
    showItemInFolder: () => {},
    openPath: async () => "",
  },
  nativeImage: {
    createFromBuffer: (b: Buffer) => {
      const img = { isEmpty: () => b.length === 0, getSize: () => ({ width: 8, height: 8 }), resize: () => img, toDataURL: () => `data:image/png;base64,${b.toString("base64")}` };
      return img;
    },
  },
}));

import type { AgentTool, ApprovalDecision, ApprovalRequest } from "@core";
import { registerModel3d } from "../src/main/model3d/register.js";
import { scriptText } from "../src/main/model3d/script.js";
import { FORMA_MODE_TRIPO, FORMA_RUN, NO_TRIPO, NO_TRIPO_FOR, WAITING, createModel3dSession, formaTripo, tripoIntro, type Model3dTripoToolContext } from "../src/main/model3d/session.js";
import { P, galleryOf, storeAt } from "./model3d-test-gallery.js";
import { TRIPO_DEFAULT_FACES, TRIPO_JOBS, TRIPO_MODEL, TRIPO_PLUMBING, TRIPO_READS, createTripoTools, scrub } from "../src/main/model3d/tripo-tools.js";
import { createTripoConnection } from "../src/main/model3d/tripo-connection.js";
import { glbBounds, isMeshoptGlb } from "../src/main/model3d/glb-plain.js";
import { loadModelFile, readGlb } from "../src/main/mograph/model-import.js";
import { model3dCostLine, type Model3dAsk, type Model3dEvent, type Model3dMode, type Model3dView } from "../src/shared/model3d.js";
import { createMographSessions } from "../src/main/mograph/session.js";
import * as mgStore from "../src/main/mograph/store.js";
import { useTestProduction } from "./mograph-test-production.js";
import { formatCost, type MographEvent } from "../src/shared/mograph/types.js";
// @ts-expect-error a plain .mjs fixture
import { startTripoStandin } from "./fixtures/tripo-standin.mjs";
// @ts-expect-error a plain .mjs fixture
import { STANDIN_FBX, TINY_WEBP, TRIPO_TOOL_LIST, tripoStudio } from "./fixtures/tripo-studio-standin.mjs";
// @ts-expect-error a plain .mjs fixture
import { checker, texturedCubeGlb } from "./fixtures/textured-glb.mjs";
// @ts-expect-error a plain .mjs fixture
import { glbOfBoxes } from "./fixtures/standin-3d.mjs";
import type { TaggableRef } from "../src/main/reference-tags.js";

/** The production the videos belong to (their files go in its folder). */
const PROD = useTestProduction(dataDir);

type Message = { role: string; content: unknown };
type Body = { messages: Message[]; tools?: Array<{ function: { name: string } }> };
type Reply = { text?: string; calls?: Array<{ name: string; args: unknown }> };
const requests: Body[] = [];
/** The model's next replies: fixed, or worked out from the request (a name the app made up, say). */
let script: Array<Reply | ((body: Body) => Reply)> = [];
let server: http.Server;
let baseUrl = "";
let standin: Awaited<ReturnType<typeof startTripoStandin>>;
let studio: Awaited<ReturnType<typeof tripoStudio>>["studio"];
let tripoTools: Awaited<ReturnType<typeof tripoStudio>>["tools"];
const usage = { prompt_tokens: 1200, completion_tokens: 80 };
const formaStandin = path.resolve(__dirname, "fixtures/forma-standin.mjs");

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  await import("electron");
  await new Promise((r) => setTimeout(r, 0));
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    requests.push(body);
    const next = script.shift();
    const reply = typeof next === "function" ? next(body) : next;
    if (!reply) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stub: no scripted reply" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant", content: "" });
    if (reply.text) chunk({ content: reply.text });
    (reply.calls ?? []).forEach((c, index) => chunk({ tool_calls: [{ index, id: `call_${requests.length}_${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
    chunk({}, reply.calls?.length ? "tool_calls" : "stop");
    res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [], usage })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const s = await tripoStudio();
  studio = s.studio;
  tripoTools = s.tools;
  standin = await startTripoStandin({ tools: s.tools, extra: s.extra });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "mcp.json"), JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [formaStandin] } } }));
}, 60_000);

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  await standin?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  requests.length = 0;
  script = [];
  studio.hold = false;
  studio.failJobs = false;
  studio.jobPolls = 1;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tabs: Array<{ dispose(): void }> = [];
afterEach(() => {
  for (const t of tabs.splice(0)) t.dispose();
});

const toolNames = (i: number): string[] => (requests[i].tools ?? []).map((t) => t.function.name);
const systemOf = (i: number): string => String(requests[i].messages[0].content);
const toolResults = (i: number): string[] => requests[i].messages.filter((m) => m.role === "tool").map((m) => String(m.content));
const lastUserText = (body: Body): string => {
  const m = [...body.messages].reverse().find((x) => x.role === "user")!;
  return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
};
/** Every Tripo call since `from`, by tool name. */
const tripoCalls = (from: number) => standin.state.calls.slice(from) as Array<{ name: string; args: Record<string, unknown> }>;
const calledNames = (from: number) => tripoCalls(from).map((c) => c.name);

let roots = 0;
/** The tab as main wires it, with a mode setting of its own and the Tripo stand-in. */
async function tab(opts: { mode?: Model3dMode; approve?: (req: ApprovalRequest) => ApprovalDecision; addToMograph?: (id: string, abs: string) => Promise<string>; signedIn?: boolean; vision?: boolean; references?: (film: string) => TaggableRef[] } = {}) {
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const events: Model3dEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const root = path.join(dataDir, `tab-${++roots}`);
  let mode: Model3dMode = opts.mode ?? "forma";
  const toMograph: Array<[string, string]> = [];
  const host = registerModel3d({
    handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn),
    send: (_ch: string, payload: unknown) => events.push(payload as Model3dEvent),
    root,
    productions: (id: string) => (id === P ? { name: "Test film", folder: path.join(root, "film") } : null),
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => opts.vision ?? false,
    modelRates: () => null,
    ...(opts.references ? { references: (id: string) => (id === P ? opts.references!(path.join(root, "film")) : []) } : {}),
    requestApproval: async (req: ApprovalRequest) => {
      asked.push(req);
      return opts.approve?.(req) ?? "allow";
    },
    mcpConfigPath: path.join(dataDir, "mcp.json"),
    selectedServers: () => ["forma"],
    skill: (m) => (m === "tripo" ? "TRIPO SKILL" : "FORMA SKILL"),
    mode: () => mode,
    setMode: (m) => (mode = m),
    tripo: { authDir: path.join(root, "tripo-auth"), url: standin.url, openUrl: (u: string) => void fetch(u, { redirect: "follow" }).catch(() => {}), callbackPort: await freePort() },
    // "other-video" belongs to another production; every other video to this one.
    mographProduction: (id: string) => (id === "other-video" ? "mt0002-otherfilm" : P),
    addToMograph:
      opts.addToMograph ??
      (async (id, abs) => {
        toMograph.push([id, abs]);
        return `assets/${path.basename(abs)}`;
      }),
    missingKeyMessage: () => "No key.",
    log: () => {},
  });
  tabs.push(host);
  const call = (channel: string, ...args: unknown[]): unknown => handlers.get(channel)!({}, ...args);
  const idle = async (): Promise<void> => {
    for (let i = 0; i < 1500 && host.assistantBusy(); i++) await sleep(10);
  };
  const send = async (text: unknown, pictures?: unknown): Promise<unknown> => {
    const started = await call("model3d:send", P, text, pictures);
    if (started) await idle();
    return started;
  };
  const work = path.join(root, "film", "3d");
  if (opts.signedIn) expect(await call("model3d:tripoSignIn")).toMatchObject({ state: "connected" });
  return { host, events, asked, root, work, call, send, idle, toMograph, mode: () => mode };
}

/** A .glb in the gallery is an ordinary textured model Mograph can load. */
async function usable(file: string): Promise<void> {
  const bytes = fs.readFileSync(file);
  expect(isMeshoptGlb(bytes)).toBe(false);
  const json = readGlb(bytes)!.json as unknown as { images?: unknown[]; materials?: Array<{ pbrMetallicRoughness?: { baseColorTexture?: unknown } }>; extensionsRequired?: string[] };
  expect(json.extensionsRequired ?? []).not.toContain("EXT_meshopt_compression");
  expect(json.images).toHaveLength(1);
  expect(json.materials?.[0].pbrMetallicRoughness?.baseColorTexture).toBeTruthy();
  await expect(loadModelFile(file)).resolves.toBeTruthy();
}
const noSecrets = (s: string): void => {
  expect(s).not.toMatch(/sig=|X-Amz|\/s3\/|object_key|upload_url|https?:\/\//);
};

describe("the Forma/Tripo mode", () => {
  it("is saved through the toggle's channel; an unknown value changes nothing", async () => {
    const t = await tab();
    expect(((await t.call("model3d:open", P)) as Model3dView).mode).toBe("forma");
    expect(((await t.call("model3d:setMode", P, "tripo")) as Model3dView).mode).toBe("tripo");
    expect(t.mode()).toBe("tripo");
    expect(((await t.call("model3d:setMode", P, "blender")) as Model3dView).mode).toBe("tripo");
  });

  it("Tripo mode while signed out: one sentence, no model call, and no request to Tripo at all", async () => {
    const t = await tab({ mode: "tripo" });
    const before = { regs: standin.state.registrations.length, calls: standin.state.calls.length };
    await t.send("A treasure chest.");
    expect(requests).toHaveLength(0);
    expect(t.events).toContainEqual({ type: "notice", productionId: P, text: NO_TRIPO });
    expect(standin.state.registrations.length).toBe(before.regs);
    expect(standin.state.calls.length).toBe(before.calls);
  });
});

describe("what was asked, kept with each model (2026-12-08)", () => {
  it("a saved model records the chat's messages up to the one that saved it, with their attached pictures (saved once, by content); New chat starts again; a model without a record gets the chat before a tool call first worked on its file", async () => {
    const t = await tab({ mode: "forma" });
    const png = checker();
    const picture = { name: "dummy-side.png", mime: "image/png", dataUrl: `data:image/png;base64,${png.toString("base64")}` };
    // The words that asked, then the message that made the model (as in 4521 Rolltek: "Try again, but use Forma instead").
    script = [{ text: "Which engine?" }];
    await t.send("@[Crash Test Dummy] Create this crash test dummy in an A-Pose", [picture]);
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["crash-test-dummy-forma.glb"], scene: true } }] }, { text: "Built it." }];
    await t.send("Try again, but use Forma instead");
    const attached = expect.stringMatching(/^3d\/pictures\/attached-[0-9a-f]{12}\.png$/);
    const asked = (await t.call("model3d:asked", P, "crash-test-dummy-forma")) as Model3dAsk[];
    expect(asked).toEqual([
      { text: "@[Crash Test Dummy] Create this crash test dummy in an A-Pose", pictures: [{ name: "dummy-side.png", path: attached }] },
      { text: "Try again, but use Forma instead", pictures: [] },
    ]);
    // The attached picture is in the production's folder, as sent, and written once however often it is read.
    const file = path.join(t.root, "film", asked[0]!.pictures[0]!.path!);
    expect(fs.readFileSync(file).equals(png)).toBe(true);
    const written = fs.statSync(file).mtimeMs;
    await t.call("model3d:asked", P, "crash-test-dummy-forma");
    expect(fs.statSync(file).mtimeMs).toBe(written);
    expect(fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith("attached-"))).toHaveLength(1);
    // The gallery's record is what the call returned.
    const view = (await t.call("model3d:open", P)) as Model3dView;
    expect(view.models.find((m) => m.stem === "crash-test-dummy-forma")!.made!.asked).toEqual(asked);
    // New chat: the next model's record starts with the new chat; the dummy keeps its own.
    await t.call("model3d:clear", P);
    script = [{ calls: [{ name: "forma__eval", args: { code: "b = box(2,1,1)", out: ["bench.glb"], scene: true } }] }, { text: "A bench." }];
    await t.send("A bench.");
    expect(await t.call("model3d:asked", P, "bench")).toEqual([{ text: "A bench.", pictures: [] }]);
    expect(await t.call("model3d:asked", P, "crash-test-dummy-forma")).toEqual(asked);
    // A model saved before records kept what was asked: the chat's messages before the first tool call that worked on
    // its model file. Not named in this chat: nothing. Only its script read by name: nothing either (a chat started
    // after the model was made says nothing of what was asked for it).
    fs.copyFileSync(path.join(t.work, "bench.glb"), path.join(t.work, "old-lamp.glb"));
    expect(await t.call("model3d:asked", P, "old-lamp")).toEqual([]);
    script = [{ calls: [{ name: "model3d_read_script", args: { name: "old-lamp" } }] }, { text: "It has no script." }];
    await t.send("What is old-lamp's script?");
    expect(await t.call("model3d:asked", P, "old-lamp")).toEqual([]);
    script = [{ calls: [{ name: "forma__eval", args: { code: "# look at old-lamp.glb", scene: true } }] }, { text: "It is a lamp." }];
    await t.send("Make old-lamp brighter.");
    expect(await t.call("model3d:asked", P, "old-lamp")).toEqual([
      { text: "A bench.", pictures: [] },
      { text: "What is old-lamp's script?", pictures: [] },
      { text: "Make old-lamp brighter.", pictures: [] },
    ]);
    // A name is matched whole: "lamp" is not "old-lamp".
    expect(await t.call("model3d:asked", P, "lamp")).toEqual([]);
  }, 30_000);
});

describe("Tripo mode: a textured model from words", () => {
  it("one approved call: Tripo HD 3.1 makes it textured; an ordinary .glb and Tripo's .webp preview land in the gallery; the cost line counts the job", async () => {
    const t = await tab({ mode: "tripo", signedIn: true });
    const from = standin.state.calls.length;
    const prompt = "A weathered wooden treasure chest with iron bands and a brass lock.";
    script = [{ calls: [{ name: "tripo_text_to_model", args: { name: "treasure-chest", prompt_text: prompt } }] }, { text: "Made the chest." }];
    await t.send("Make a treasure chest for the cave scene.");

    // The agent has Tripo's tools only, and is told so.
    expect(toolNames(0).every((n) => n.startsWith("tripo_"))).toBe(true);
    expect(systemOf(0)).toBe(`${tripoIntro(t.work)}\n\nTRIPO SKILL`);
    // Asked once, in words that name the spend.
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0].summary).toBe("Tripo Studio: make treasure-chest.glb from words (spends your Tripo Studio credits)");
    expect(t.asked[0].detail).toContain(`Words: ${prompt}`);
    expect(t.asked[0].detail).toContain(`Settings: family hd, model_version ${TRIPO_MODEL.model_version}, texture true, texture_quality standard, delight true, face_limit ${TRIPO_DEFAULT_FACES}.`);
    // Tripo's job, as its server asks for it: a stable key, the prompt verbatim, a textured HD model.
    const submitted = tripoCalls(from).find((c) => c.name === "tripo_text_to_model")!;
    expect(submitted.args).toMatchObject({ prompt_text: prompt, ...TRIPO_MODEL, texture: true, texture_quality: "standard", delight: true, face_limit: TRIPO_DEFAULT_FACES });
    expect(String(submitted.args.idempotency_key)).toMatch(/^cascade-[0-9a-f]{40}$/);
    expect(calledNames(from)).toEqual(["tripo_text_to_model", "tripo_get_model_task", "tripo_get_model_asset"]);
    // The gallery: the model (Meshopt decoded, Mograph can load it) and the preview, byte for byte.
    await usable(path.join(t.work, "treasure-chest.glb"));
    expect(Buffer.compare(fs.readFileSync(path.join(t.work, "treasure-chest.webp")), TINY_WEBP)).toBe(0);
    const view = (await t.call("model3d:open", P)) as Model3dView;
    expect(view.models.find((m) => m.stem === "treasure-chest")).toMatchObject({ preview: "treasure-chest.webp" });
    // The agent hears what was made, and nothing of Tripo's signed links.
    const result = toolResults(1)[0];
    expect(result).toMatch(/^Made treasure-chest\.glb and treasure-chest\.webp with Tripo Studio in \d+ s\. Size 1\.00 x 1\.00 x 1\.00 \(Tripo makes a new model about one unit/);
    noSecrets(result);
    // The cost line counts the Tripo job beside the model's tokens.
    const cost = t.events.find((e) => e.type === "cost");
    expect(cost && cost.type === "cost" && cost.cost.tripoJobs).toBe(1);
    expect(model3dCostLine(view.costs.at(-1)!)).toContain(" · 1 Tripo job (Tripo Studio credits) · openai/gpt-test");
    // Shown once, under the composer: not in the chat too.
    expect(view.display.at(-1)).toMatchObject({ kind: "assistant" });
    expect(view.display.some((d) => "text" in d && /cost/i.test(d.text))).toBe(false);
  });

  it("from an attached picture: the picture is kept, uploaded through Tripo's grant, and modelled (image to 3D)", async () => {
    const t = await tab({ mode: "tripo", signedIn: true });
    const from = standin.state.calls.length;
    const png = checker();
    script = [
      (body) => {
        const name = /saved for the Tripo tools as: (reference-\d+-1\.png)/.exec(lastUserText(body))![1];
        return { calls: [{ name: "tripo_image_to_model", args: { name: "robot-toy", picture: name } }] };
      },
      { text: "Done." },
    ];
    await t.send("Model this toy.", [{ name: "toy.png", mime: "image/png", dataUrl: `data:image/png;base64,${png.toString("base64")}` }]);
    expect(calledNames(from)).toEqual(["tripo_create_image_upload_grant", "tripo_image_to_model", "tripo_get_model_task", "tripo_get_model_asset"]);
    expect(tripoCalls(from)[0].args).toEqual({ content_type: "image/png", size_bytes: png.length });
    const key = String(tripoCalls(from)[1].args.image_key);
    expect(Buffer.compare(studio.uploads.get(key).bytes, png)).toBe(0);
    expect(t.asked[0].summary).toMatch(/^Tripo Studio: make robot-toy\.glb from the picture reference-\d+-1\.png \(spends your Tripo Studio credits\)$/);
    expect(t.asked[0].detail).toMatch(/Uploads to your Tripo Studio account: reference-\d+-1\.png \(\d+ KB\)\./);
    await usable(path.join(t.work, "robot-toy.glb"));
  });
});

describe("a message's @ tags (2026-12-07, A4)", () => {
  it("a tagged picture is shown to a seeing model and taken by a Tripo tool by name, read from the production's references (no copy); other tags stay names", async () => {
    const fox = checker();
    const t = await tab({
      mode: "tripo",
      signedIn: true,
      vision: true,
      references: (film) => [
        { id: "r1", name: "Fox sketch", aliases: ["Fox"], kind: "image", styleTagged: false, picture: path.join(film, "references", "fox.png"), media: null },
        { id: "r2", name: "Noir", kind: "image", styleTagged: true, picture: path.join(film, "references", "fox.png"), media: null },
        { id: "r3", name: "Theme", kind: "audio", styleTagged: false, picture: null, media: path.join(film, "references", "theme.mp3") },
      ],
    });
    fs.mkdirSync(path.join(t.root, "film", "references"), { recursive: true });
    fs.writeFileSync(path.join(t.root, "film", "references", "fox.png"), fox);
    const from = standin.state.calls.length;
    let told = "";
    let shown: unknown[] = [];
    script = [
      (body) => {
        const m = [...body.messages].reverse().find((x) => x.role === "user")!;
        const parts = m.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
        told = parts.find((p) => p.type === "text")!.text!;
        shown = parts.filter((p) => p.type === "image_url").map((p) => p.image_url!.url);
        return { calls: [{ name: "tripo_image_to_model", args: { name: "fox-toy", picture: "fox.png" } }] };
      },
      { text: "Done." },
    ];
    await t.send("Model @[Fox] as a toy, in the mood of @[Noir], to @[Theme] and @[Ghost].");
    expect(told.split("\n").slice(0, 6)).toEqual([
      "Model @[Fox] as a toy, in the mood of @[Noir], to @[Theme] and @[Ghost].",
      "",
      "The production references this message tags:",
      `- @[Fox] (the production's "Fox sketch") is a picture of the production's references, attached to this message. A Tripo tool takes it by the name "fox.png".`,
      "- @[Noir] is a style reference: follow its look.",
      "- @[Theme] is an audio reference. 3D Suite can't use audio, so it is only a name here.",
    ]);
    expect(told).toContain("- @[Ghost] is not one of this production's references.");
    expect(shown).toEqual([`data:image/png;base64,${fox.toString("base64")}`]);
    expect(calledNames(from)).toEqual(["tripo_create_image_upload_grant", "tripo_image_to_model", "tripo_get_model_task", "tripo_get_model_asset"]);
    expect(Buffer.compare(studio.uploads.get(String(tripoCalls(from)[1].args.image_key)).bytes, fox)).toBe(0);
    expect(fs.existsSync(path.join(t.work, "pictures"))).toBe(false); // read where it is: nothing copied
    await usable(path.join(t.work, "fox-toy.glb"));
    // The chat shows the words as written.
    const { display } = (await t.call("model3d:open", P)) as { display: Array<{ kind: string; text?: string }> };
    expect(display[0]).toEqual({ kind: "user", text: "Model @[Fox] as a toy, in the mood of @[Noir], to @[Theme] and @[Ghost]." });
  });

  it("in Forma mode a tagged picture is what Forma builds after; its name is for a texture later, not a Tripo model (2026-12-08)", async () => {
    const t = await tab({ mode: "forma", signedIn: true, vision: true, references: (film) => [{ id: "r1", name: "Dummy", kind: "image", styleTagged: false, picture: path.join(film, "references", "dummy.png"), media: null }] });
    fs.mkdirSync(path.join(t.root, "film", "references"), { recursive: true });
    fs.writeFileSync(path.join(t.root, "film", "references", "dummy.png"), checker());
    let told = "";
    script = [
      (body) => {
        const m = [...body.messages].reverse().find((x) => x.role === "user")!;
        told = (m.content as Array<{ type: string; text?: string }>).find((p) => p.type === "text")!.text!;
        return { text: "Building it with Forma." };
      },
    ];
    await t.send("A crash test dummy like @[Dummy].");
    expect(told).toContain(`- @[Dummy] is a picture of the production's references, attached to this message. Build the shape with Forma after it; when the user asks for a texture, Tripo's texturing can take it by the name "dummy.png".`);
    expect(told).not.toContain("A Tripo tool takes it");
    expect(toolNames(0)).not.toContain("tripo_image_to_model");
  }, 30_000);

  it("a model that cannot see is told the picture's name, not shown it", async () => {
    const t = await tab({ mode: "tripo", signedIn: true, references: (film) => [{ id: "r1", name: "Fox", kind: "image", styleTagged: false, picture: path.join(film, "references", "fox.png"), media: null }] });
    fs.mkdirSync(path.join(t.root, "film", "references"), { recursive: true });
    fs.writeFileSync(path.join(t.root, "film", "references", "fox.png"), checker());
    script = [{ text: "Which pose?" }];
    await t.send("Model @[Fox].");
    expect(lastUserText(requests[0])).toContain(`- @[Fox] is a picture of the production's references. A Tripo tool takes it by the name "fox.png".`);
    expect(lastUserText(requests[0])).not.toContain("image_url");
  });
});

describe("Forma mode: a Forma model textured through Tripo Studio's MCP (upload, import, texture)", () => {
  it("Tripo's texturing tools only, once signed in, and not before; the instructions say texturing waits for the user (2026-12-08)", async () => {
    const out = await tab({ mode: "forma" });
    script = [{ text: "Hello." }];
    await out.send("Hi.");
    expect(toolNames(0).filter((n) => n.startsWith("tripo_"))).toEqual([]);
    expect(systemOf(0)).toContain(formaTripo(false));
    expect(systemOf(0)).not.toContain("TRIPO SKILL");

    requests.length = 0;
    const t = await tab({ mode: "forma", signedIn: true });
    script = [{ text: "Hello." }];
    await t.send("Hi.");
    expect(toolNames(0).filter((n) => n.startsWith("tripo_")).sort()).toEqual([...FORMA_MODE_TRIPO].sort());
    expect(toolNames(0)).toContain("model3d_add_uvs");
    expect(toolNames(0).some((n) => n.startsWith("forma__"))).toBe(true);
    expect(systemOf(0)).toContain(formaTripo(true));
    expect(systemOf(0)).toContain("Use them only when the user's latest message asks for a texture, never on your own.");
    // The Tripo skill is Tripo mode's: it would tell the agent to make models with Tripo.
    expect(systemOf(0)).not.toContain("TRIPO SKILL");
    // Two Forma processes start here (about 1 s each alone): the whole suite's load took it past 5 s once.
  }, 30_000);

  it("uploads the .glb (grant, signed PUT), imports it once, textures it, and saves <name>-textured at the Forma model's own size and place", async () => {
    const t = await tab({ mode: "forma", signedIn: true });
    fs.mkdirSync(t.work, { recursive: true });
    // A Forma-like model: 0.4 m across, standing on the ground (Tripo answers with one unit, centred).
    const crate = texturedCubeGlb({ half: 0.2, lift: 0.2 });
    fs.writeFileSync(path.join(t.work, "crate.glb"), crate);
    const from = standin.state.calls.length;
    script = [{ calls: [{ name: "tripo_texture_model", args: { model: "crate", prompt_text: "Old painted wood, chipped green paint." } }] }, { text: "Textured." }];
    await t.send("Texture the crate.");

    expect(calledNames(from)).toEqual(["tripo_create_model_upload_grant", "tripo_import_model", "tripo_get_model_task", "tripo_texture_model", "tripo_get_model_task", "tripo_get_model_asset"]);
    const calls = tripoCalls(from);
    expect(calls[0].args).toEqual({ format: "glb", size_bytes: crate.length });
    const key = String(calls[1].args.resource_key);
    expect(Buffer.compare(studio.uploads.get(key).bytes, crate)).toBe(0);
    expect(studio.uploads.get(key).headers["content-type"]).toBe("application/octet-stream");
    expect(calls[1].args).toMatchObject({ skip_normalization: true });
    expect(calls[3].args).toMatchObject({ prompt_text: "Old painted wood, chipped green paint.", texture_quality: "standard", delight: true });
    expect(t.asked[0].summary).toBe("Tripo Studio: texture crate.glb as crate-textured.glb (spends your Tripo Studio credits)");
    expect(t.asked[0].detail).toMatch(/Uploads to your Tripo Studio account: crate\.glb \(\d+ KB\), imported first: one more Tripo job\./);
    expect(t.asked[0].detail).toContain("Saved in the gallery as crate-textured.glb, at crate's own size and place.");
    // Packed UVs, checked before anything was uploaded; a paid card (asked every time, no "Always").
    expect(t.asked[0].detail.split("\n")[0]).toBe("UVs: Packed, no overlap (Tripo paints onto them)");
    expect(t.asked[0].paid).toBe(true);

    const out = path.join(t.work, "crate-textured.glb");
    await usable(out);
    const want = glbBounds(crate)!;
    const got = glbBounds(fs.readFileSync(out))!;
    for (let k = 0; k < 3; k++) {
      expect(got.min[k]).toBeCloseTo(want.min[k], 5);
      expect(got.max[k]).toBeCloseTo(want.max[k], 5);
    }
    expect(fs.existsSync(path.join(t.work, "crate-textured.webp"))).toBe(true);
    const result = toolResults(1)[0];
    expect(result).toMatch(/^Made crate-textured\.glb and crate-textured\.webp with Tripo Studio in \d+ s \(uploaded and imported first\), at crate's own size and place \(0\.40 x 0\.40 x 0\.40\)\.$/);
    noSecrets(result);
    const cost = t.events.find((e) => e.type === "cost");
    expect(cost && cost.type === "cost" && cost.cost.tripoJobs).toBe(2);

    // A second texture of the same model: Tripo already has it, so nothing is uploaded or imported again.
    const again = standin.state.calls.length;
    t.asked.length = 0;
    script = [{ calls: [{ name: "tripo_texture_model", args: { model: "crate", prompt_text: "Rusty steel.", name: "crate-steel" } }] }, { text: "Done." }];
    await t.send("Now as rusty steel.");
    expect(calledNames(again)).toEqual(["tripo_texture_model", "tripo_get_model_task", "tripo_get_model_asset"]);
    expect(t.asked[0].detail).not.toContain("imported first");
    await usable(path.join(t.work, "crate-steel.glb"));
  }, 30_000);
});

/**
 * Tripo's tools the agent is offered (2026-12-06): every job and the account's read-only lists, under Tripo's own
 * names. The plumbing (upload grants, task reads, imports, cancels) is the app's.
 */
const OFFERED = [
  "tripo_complete_model",
  "tripo_copy_model",
  "tripo_export_model",
  "tripo_generate_multiview_images",
  "tripo_generate_pbr",
  "tripo_get_model_asset",
  "tripo_get_motion_asset",
  "tripo_image_to_model",
  "tripo_list_active_model_tasks",
  "tripo_list_image_assets",
  "tripo_list_model_assets",
  "tripo_list_model_exports",
  "tripo_list_model_tasks",
  "tripo_list_motion_assets",
  "tripo_list_motion_presets",
  "tripo_multiview_to_model",
  "tripo_remesh_model",
  "tripo_retarget_model",
  "tripo_rig_model",
  "tripo_segment_model",
  "tripo_smart_low_poly_model",
  "tripo_split_image",
  "tripo_text_to_model",
  "tripo_text_to_motion",
  "tripo_texture_model",
  "tripo_texture_upscale",
  "tripo_upscale_image",
  "tripo_uv_unwrap",
];

describe("the toggle decides (2026-12-08: Forma was selected, yet the agent made the model with Tripo)", () => {
  it("Forma mode, signed in, and the user names Tripo: still only Tripo's texturing tools; the instructions say to switch the toggle", async () => {
    const t = await tab({ mode: "forma", signedIn: true });
    script = [{ text: "Switch to Tripo for that." }];
    await t.send("Use Tripo to generate a 1990s Soviet gas mask.");
    const names = toolNames(0);
    expect(names.filter((n) => n.startsWith("tripo_")).sort()).toEqual([...FORMA_MODE_TRIPO].sort());
    for (const maker of ["tripo_text_to_model", "tripo_image_to_model", "tripo_multiview_to_model", "tripo_rig_model", "tripo_retarget_model"]) expect(names).not.toContain(maker);
    expect(names.some((n) => n.startsWith("forma__"))).toBe(true);
    expect(systemOf(0)).toContain("Forma builds every model in this mode, whatever the request or its pictures");
    expect(systemOf(0)).toContain("Here Tripo does not make, reshape, rig or animate models, even when the user names it: for that the user switches the toggle above the chat to Tripo, so say so.");
    expect(systemOf(0)).not.toContain("TRIPO SKILL");
  }, 30_000);

  it("Tripo mode, signed in: all of Tripo's tools, and no Forma", async () => {
    const t = await tab({ mode: "tripo", signedIn: true });
    script = [{ text: "Hello." }];
    await t.send("Hi.");
    expect(toolNames(0).sort()).toEqual(OFFERED);
  });
});

describe("the Tripo tools, called directly", () => {
  /** The tools over a real connection, signed in to the stand-in. */
  async function tools(opts: { maxWaitMs?: number } = {}) {
    const root = path.join(dataDir, `direct-${++roots}`);
    const conn = createTripoConnection({ authDir: path.join(root, "auth"), url: standin.url, openUrl: (u) => void fetch(u, { redirect: "follow" }).catch(() => {}), callbackPort: await freePort(), changed: () => {} });
    await conn.signIn();
    let aborter = new AbortController();
    const jobs: string[] = [];
    const made: Array<[string, string]> = [];
    const ctx: Model3dTripoToolContext = { work: path.join(root, "work"), references: path.join(root, "references"), emitModels: () => {}, jobStarted: (task) => jobs.push(task), signal: () => aborter.signal, made: (stem, op) => made.push([stem, op]) };
    const set = createTripoTools({ conn, ...ctx, pollMs: 20, ...(opts.maxWaitMs ? { maxWaitMs: opts.maxWaitMs } : {}) });
    fs.mkdirSync(ctx.work, { recursive: true });
    fs.mkdirSync(ctx.references, { recursive: true });
    return { set, ctx, jobs, made, conn, stop: () => aborter.abort(), renew: () => (aborter = new AbortController()) };
  }
  const refusal = (tool: AgentTool, args: Record<string, unknown>): string | null => tool.refuse!(args, "");

  it("refuses before the user is asked: no name, a bad or taken name, no or an unknown picture, a prompt too long, an unknown model", async () => {
    const { set, ctx } = await tools();
    const words = set.tripo_text_to_model;
    const picture = set.tripo_image_to_model;
    fs.writeFileSync(path.join(ctx.work, "chest.glb"), texturedCubeGlb());
    fs.writeFileSync(path.join(ctx.references, "ref.png"), checker());
    expect(refusal(words, { prompt_text: "x" })).toBe('give the gallery name to save it under ("treasure-chest")');
    expect(refusal(words, { name: "Treasure Chest", prompt_text: "x" })).toMatch(/is not a gallery name/);
    expect(refusal(words, { name: "chest", prompt_text: "x" })).toBe("chest.glb is already in the gallery: choose a new name, or pass replace: true if the user asked to replace it");
    expect(refusal(words, { name: "chest", prompt_text: "x", replace: true })).toBeNull();
    // A picture of the gallery would become a new model's preview, and go: its name is taken as well.
    fs.writeFileSync(path.join(ctx.work, "lamp.png"), checker());
    expect(refusal(words, { name: "lamp", prompt_text: "x" })).toBe("lamp.png is already in the gallery: choose a new name, or pass replace: true if the user asked to replace it");
    expect(refusal(words, { name: "b", prompt_text: "x".repeat(2001) })).toMatch(/prompt_text is longer than Tripo takes \(2000 characters\)/);
    expect(refusal(words, { name: "b", prompt_text: "x".repeat(2000) })).toBeNull();
    expect(refusal(picture, { name: "b" })).toBe("give the picture (its file name)");
    expect(refusal(picture, { name: "b", picture: "nope.png" })).toMatch(/^there is no picture "nope\.png"/);
    expect(refusal(picture, { name: "b", picture: "../ref.png" })).toMatch(/^there is no picture/);
    expect(refusal(picture, { name: "b", picture: "ref.png" })).toBeNull();
    expect(refusal(set.tripo_texture_model, { model: "none", prompt_text: "x" })).toMatch(/^there is no model "none\.glb" in the gallery/);
    expect(refusal(set.tripo_texture_model, { model: "chest.glb", prompt_text: "x" })).toBeNull();
    // A model of the user's Tripo account by its id; the copy's default name says where it came from.
    expect(refusal(set.tripo_texture_model, { model: "01a24df7-0b55-7000-8000-000000000001", prompt_text: "x" })).toBeNull();
    expect(set.tripo_rig_model.describe!({ model: "chest", topology: "biped" }, "").summary).toBe("Tripo Studio: rig chest.glb as chest-rigged.glb (spends your Tripo Studio credits)");
  });

  it("texturing takes a gallery model only with packed UVs: refused before the user is asked or anything is uploaded, with the way to get them (2026-12-08)", async () => {
    const { set, ctx, jobs } = await tools();
    const texture = set.tripo_texture_model;
    const from = standin.state.calls.length;
    // No UVs, no script (an imported model): Blender's steps.
    fs.writeFileSync(path.join(ctx.work, "bare.glb"), texturedCubeGlb({ uvs: "none" }));
    expect(refusal(texture, { model: "bare", prompt_text: "x" })).toBe(
      "bare.glb is not ready for texturing (UVs: none yet): Cascade sends a model for texturing only with packed UVs, the parts that share a material together in one square (it has no Forma script to rebuild it from). The user packs them by hand. In Blender: import bare.glb, select every part, press Tab for Edit Mode and A to select everything, then UV › Smart UV Project. Export glTF Binary (.glb) over bare.glb with UVs on and Compression off. Cascade checks it again."
    );
    // Each face over the whole square: they overlap, so not packed.
    fs.writeFileSync(path.join(ctx.work, "faces.glb"), texturedCubeGlb({ uvs: "faces" }));
    expect(refusal(texture, { model: "faces", prompt_text: "x" })).toMatch(/^faces\.glb is not ready for texturing \(UVs: overlapping on crate \(\d+%\)\)/);
    // Two parts of one material, each over the whole square (Forma's unwrap, 2026-12-08): refused, though each is fine
    // alone. Of two materials, the same layout is ready (each material has its own texture).
    fs.writeFileSync(path.join(ctx.work, "pair.glb"), glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5, uv: true, material: "paint" }], ["lid", { w: 1, d: 1, h: 0.1, x: 0, y: 0, z: 1.05, uv: true, material: "paint" }]]));
    expect(refusal(texture, { model: "pair", prompt_text: "x" })).toMatch(/^pair\.glb is not ready for texturing \(UVs: parts that share a material overlap each other \(\d+%\)\): Cascade sends a model for texturing only with packed UVs, the parts that share a material together in one square \(it has no Forma script to rebuild it from\)\. The user packs them by hand\. In Blender: import pair\.glb, select every part/);
    fs.writeFileSync(path.join(ctx.work, "own.glb"), glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5, uv: true }], ["lid", { w: 1, d: 1, h: 0.1, x: 0, y: 0, z: 1.05, uv: true }]]));
    expect(refusal(texture, { model: "own", prompt_text: "x" })).toBeNull();
    // A Forma model with its script (written with this .glb): Add UVs first.
    const formaGlb = texturedCubeGlb({ uvs: "none" });
    fs.writeFileSync(path.join(ctx.work, "dummy.glb"), formaGlb);
    fs.writeFileSync(path.join(ctx.work, "dummy.forma"), scriptText({ stem: "dummy", files: ["dummy.glb"], blocks: ["crate = box(1,1,1)"], unsure: false, partial: false, at: new Date(), glbSha: createHash("sha256").update(formaGlb).digest("hex") }));
    expect(refusal(texture, { model: "dummy", prompt_text: "x" })).toBe(
      'dummy.glb is not ready for texturing (UVs: none yet): Cascade sends a model for texturing only with packed UVs, the parts that share a material together in one square. Add them with Forma first (free; the shape stays exactly as it is): model3d_add_uvs in Forma mode, or the "Add UVs" button in the model\'s panel. Then texture it.'
    );
    // The run refuses too (an agent that skips the check): nothing reached Tripo, no job.
    const out = await texture.run({ model: "bare", prompt_text: "x" }, "");
    expect(typeof out === "string" ? out : out.text).toMatch(/not ready for texturing/);
    expect(standin.state.calls.length).toBe(from);
    expect(jobs).toEqual([]);
    // By its Tripo id (sent before, say), a gallery model is checked just the same (2026-12-08, found by review).
    const ledgerFile = path.join(path.dirname(ctx.work), "tripo-models.json");
    const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
    const [early, now] = ["01a24df7-0b55-7000-8000-00000000000a", "01a24df7-0b55-7000-8000-00000000000b"];
    fs.writeFileSync(ledgerFile, JSON.stringify({ [sha(formaGlb)]: early }));
    expect(refusal(texture, { model: early, prompt_text: "x" })).toMatch(/^(bare|dummy)\.glb is not ready for texturing \(UVs: none yet\)/);
    // Packed in Blender and exported over the Forma model's .glb: changed outside Cascade, and now it may go.
    fs.writeFileSync(path.join(ctx.work, "dummy.glb"), texturedCubeGlb());
    expect(refusal(texture, { model: "dummy", prompt_text: "x" })).toBeNull();
    // The id Tripo has for the file as it was (no other file in the gallery has those bytes now) is refused: its UVs cannot be checked.
    fs.rmSync(path.join(ctx.work, "bare.glb"));
    expect(refusal(texture, { model: early, prompt_text: "x" })).toMatch(/^the Tripo model 01a24df7-\S+ was made from a gallery file that has changed since, or is not in this gallery: Cascade cannot check its UVs/);
    // The id of the packed file is the gallery model, its UVs on the card.
    fs.writeFileSync(ledgerFile, JSON.stringify({ [sha(formaGlb)]: early, [sha(texturedCubeGlb())]: now }));
    const byId = texture.describe!({ model: now, prompt_text: "x" }, "");
    expect(byId.summary).toBe("Tripo Studio: texture dummy.glb as dummy-textured.glb (spends your Tripo Studio credits)");
    expect(byId.detail.split("\n")[0]).toBe("UVs: Packed, no overlap (Tripo paints onto them)");
    const card = texture.describe!({ model: "dummy", prompt_text: "Satin tan vinyl." }, "");
    expect(card.paid).toBe(true);
    expect(card.detail.split("\n")[0]).toBe("UVs: Packed, no overlap (Tripo paints onto them)");
    // Another job is paid too: no "Always".
    expect(set.tripo_text_to_model.describe!({ name: "b", prompt_text: "x" }, "").paid).toBe(true);
  });

  it("a job that fails in Tripo says so; asked again with the same words, a new job runs (Tripo hands a used key's failed job back forever)", async () => {
    const { set, ctx, jobs } = await tools();
    studio.failJobs = true;
    expect(await set.tripo_text_to_model.run({ name: "lamp", prompt_text: "A lamp." }, "")).toBe("ERROR: Tripo: the text to model job failed in Tripo");
    studio.failJobs = false;
    const tasks = studio.tasks.size;
    const again = await set.tripo_text_to_model.run({ name: "lamp", prompt_text: "A lamp." }, "");
    expect(String((again as { text: string }).text)).toMatch(/^Made lamp\.glb/);
    expect(studio.tasks.size).toBe(tasks + 1);
    expect(fs.existsSync(path.join(ctx.work, "lamp.glb"))).toBe(true);
    // Counted once each: the failed job, and the new one (not the failed one handed back).
    expect(new Set(jobs).size).toBe(2);
    expect(jobs).toHaveLength(2);
  });

  it("a model Tripo no longer has (deleted there, or another account signed in) is uploaded and imported again, not a dead end (2026-12-06, found by review)", async () => {
    const { set, ctx } = await tools();
    fs.writeFileSync(path.join(ctx.work, "box.glb"), texturedCubeGlb());
    const ledgerFile = path.join(path.dirname(ctx.work), "tripo-models.json");
    const hash = require("node:crypto").createHash("sha256").update(texturedCubeGlb()).digest("hex");
    fs.writeFileSync(ledgerFile, JSON.stringify({ [hash]: "no-such-model" }));
    const from = standin.state.calls.length;
    const r = await set.tripo_texture_model.run({ model: "box", prompt_text: "Red." }, "");
    expect(String((r as { text: string }).text)).toMatch(/^Made box-textured\.glb and box-textured\.webp with Tripo Studio in \d+ s \(uploaded and imported first\)/);
    expect(standin.state.calls.slice(from).map((c: { name: string }) => c.name)).toEqual([
      "tripo_texture_model",
      "tripo_create_model_upload_grant",
      "tripo_import_model",
      "tripo_get_model_task",
      "tripo_texture_model",
      "tripo_get_model_task",
      "tripo_get_model_asset",
    ]);
    expect(JSON.parse(fs.readFileSync(ledgerFile, "utf8"))[hash]).not.toBe("no-such-model");
  });

  it("Tripo's own error comes back in words without a link", async () => {
    const { set, ctx } = await tools();
    fs.writeFileSync(path.join(ctx.references, "ref.png"), checker());
    const realGrant = tripoTools.tripo_create_image_upload_grant.run;
    tripoTools.tripo_create_image_upload_grant.run = async () => ({ content: [{ type: "text", text: "quota exceeded, see https://example.test/billing?sig=secret" }], isError: true });
    try {
      expect(await set.tripo_image_to_model.run({ name: "b", picture: "ref.png" }, "")).toBe("ERROR: Tripo: quota exceeded, see (link)");
    } finally {
      tripoTools.tripo_create_image_upload_grant.run = realGrant;
    }
  });

  it("a job still running when the wait ends: asking again with the same words picks up the same job, it does not start a second", async () => {
    const { set, jobs } = await tools({ maxWaitMs: 100 });
    studio.hold = true;
    const tasks = studio.tasks.size;
    const first = String(await set.tripo_text_to_model.run({ name: "anvil", prompt_text: "A blacksmith's anvil." }, ""));
    expect(first).toMatch(/^ERROR: the Tripo job is still running after 1 s \(task [0-9a-f-]+\)\. Call this tool again with the same arguments/);
    expect(studio.tasks.size).toBe(tasks + 1);
    studio.hold = false;
    const second = await set.tripo_text_to_model.run({ name: "anvil", prompt_text: "A blacksmith's anvil." }, "");
    expect(String((second as { text: string }).text)).toMatch(/^Made anvil\.glb/);
    expect(studio.tasks.size).toBe(tasks + 1);
    // Both calls name the one task: the cost line counts it once (the session counts each task once).
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs).size).toBe(1);
  });

  it("Stop during a job: the wait ends at once, the job is cancelled in Tripo, nothing lands in the gallery", async () => {
    const { set, ctx, stop, renew } = await tools();
    studio.hold = true;
    const cancelled = studio.cancelled.length;
    const run = set.tripo_text_to_model.run({ name: "bell", prompt_text: "A ship's bell." }, "");
    await vi.waitFor(() => expect([...studio.tasks.values()].some((x: { args: { prompt_text?: string }; status: string }) => x.args.prompt_text === "A ship's bell." && x.status === "submit")).toBe(true));
    stop();
    expect(await run).toBe("STOPPED: the user pressed Stop. The Tripo job was cancelled (Tripo may still count it against the credits).");
    expect(studio.cancelled.length).toBe(cancelled + 1);
    expect(fs.readdirSync(ctx.work)).toEqual([]);
    // Asked again with the same words: a new job (the cancelled one is not handed back as the answer).
    studio.hold = false;
    renew();
    const tasks = studio.tasks.size;
    const again = await set.tripo_text_to_model.run({ name: "bell", prompt_text: "A ship's bell." }, "");
    expect(String((again as { text: string }).text)).toMatch(/^Made bell\.glb/);
    expect(studio.tasks.size).toBe(tasks + 1);
  });

  // ---- every kind of result (2026-12-06: all of Tripo's tools) ----
  const textOf = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);
  const names = (from: number): string[] => standin.state.calls.slice(from).map((c: { name: string }) => c.name);

  it("every one of Tripo's 39 tools is a job, a read or the app's plumbing; the agent sees no key, grant or upload argument", async () => {
    const all = TRIPO_TOOL_LIST.map((t: { name: string }) => t.name);
    expect(all).toHaveLength(39);
    for (const n of all) expect([n in TRIPO_JOBS, n in TRIPO_READS, TRIPO_PLUMBING.has(n)].filter(Boolean), n).toHaveLength(1);
    const { set } = await tools();
    expect(Object.keys(set).sort()).toEqual(OFFERED);
    for (const [n, tool] of Object.entries(set)) {
      const schema = JSON.stringify(tool.definition.function.parameters);
      expect(schema, n).not.toMatch(/"(idempotency_key|image_key|image_id|resource_key|source_model_id|model_id|style_image_key)"/);
      expect(tool.requiresApproval, n).toBe(n in TRIPO_JOBS);
    }
    const props = (n: string) => (set[n].definition.function.parameters as { properties: Record<string, { description?: string }>; required: string[] });
    expect(props("tripo_texture_model").properties.model.description).toMatch(/gallery model's name/);
    expect(props("tripo_image_to_model").required).toEqual(expect.arrayContaining(["picture", "name"]));
    expect(props("tripo_multiview_to_model").properties.front.description).toMatch(/picture's file name/);
    // The app's defaults are optional for the agent; Tripo's own options stay (its enums and ranges).
    expect(props("tripo_text_to_model").required.sort()).toEqual(["name", "prompt_text"]);
    expect(props("tripo_text_to_model").properties.face_limit.description).toMatch(/HD v3\.1/);
  });

  it("a Smart Mesh model (Tripo's own file is an .fbx) is converted by an export and lands as an ordinary .glb; the approval says so", async () => {
    const { set, ctx, jobs } = await tools();
    const from = standin.state.calls.length;
    expect(set.tripo_text_to_model.describe!({ name: "robot", prompt_text: "A robot.", family: "smart_mesh" }, "").detail).toContain("Quad and Smart Mesh models come as .fbx: an export converts it to .glb, one more Tripo job.");
    const r = textOf(await set.tripo_text_to_model.run({ name: "robot", prompt_text: "A robot.", family: "smart_mesh" }, ""));
    expect(r).toMatch(/^Made robot\.glb and robot\.webp/);
    expect(names(from)).toEqual(["tripo_text_to_model", "tripo_get_model_task", "tripo_get_model_asset", "tripo_export_model", "tripo_get_model_task", "tripo_get_model_export"]);
    expect(standin.state.calls[from].args).toMatchObject({ family: "smart_mesh", model_version: "Nexus-v2.0-20260801" });
    expect(standin.state.calls[from].args.face_limit).toBeUndefined();
    expect(standin.state.calls.slice(from).find((c: { name: string }) => c.name === "tripo_export_model").args).toMatchObject({ format: "glb" });
    await usable(path.join(ctx.work, "robot.glb"));
    expect(jobs).toHaveLength(2);
  });

  it("views: one picture to front/left/right/back pictures in the gallery, then a model from them (each view uploaded again, as Tripo asks)", async () => {
    const { set, ctx, made } = await tools();
    fs.writeFileSync(path.join(ctx.references, "fox.png"), checker());
    expect(set.tripo_generate_multiview_images.describe!({ name: "fox", picture: "fox.png" }, "").summary).toBe("Tripo Studio: draw the front, left, right and back views of the picture fox.png as fox-front/-left/-right/-back.png (spends your Tripo Studio credits)");
    const from = standin.state.calls.length;
    const views = await set.tripo_generate_multiview_images.run({ name: "fox", picture: "fox.png" }, "");
    expect(textOf(views)).toMatch(/^Made fox-front\.png, fox-left\.png, fox-right\.png and fox-back\.png with Tripo Studio in \d+ s\.$/);
    expect((views as { images: string[] }).images).toHaveLength(4);
    expect(names(from)).toEqual(["tripo_create_image_upload_grant", "tripo_generate_multiview_images", "tripo_get_image_task", "tripo_get_image_asset", "tripo_get_image_asset", "tripo_get_image_asset", "tripo_get_image_asset"]);
    for (const v of ["front", "left", "right", "back"]) expect(Buffer.compare(fs.readFileSync(path.join(ctx.work, `fox-${v}.png`)), checker())).toBe(0);

    const next = standin.state.calls.length;
    const model = await set.tripo_multiview_to_model.run({ name: "fox", front: "fox-front.png", left: "fox-left.png", back: "fox-back.png" }, "");
    expect(textOf(model)).toMatch(/^Made fox\.glb and fox\.webp/);
    expect(names(next).filter((n) => n === "tripo_create_image_upload_grant")).toHaveLength(3);
    const submitted = standin.state.calls.slice(next).find((c: { name: string }) => c.name === "tripo_multiview_to_model").args;
    expect(Object.keys(submitted)).toEqual(expect.arrayContaining(["front", "left", "back"]));
    expect(String(submitted.front)).toMatch(/^picture\//);
    expect(made).toEqual([["fox", "generate_multiview_images"], ["fox", "multiview_to_model"]]);
  });

  it("rig, then animate with a preset: the rigged copy and the animated .glb keep the model's size; the clip is baked in by an export and Mograph reads it", async () => {
    const { set, ctx, jobs } = await tools();
    const hero = texturedCubeGlb({ half: 0.9, lift: 0.9 });
    fs.writeFileSync(path.join(ctx.work, "hero.glb"), hero);
    const rigged = textOf(await set.tripo_rig_model.run({ model: "hero", topology: "biped" }, ""));
    expect(rigged).toMatch(/^Made hero-rigged\.glb and hero-rigged\.webp with Tripo Studio in \d+ s \(uploaded and imported first\), at hero's own size and place \(1\.80 x 1\.80 x 1\.80\)\.$/);
    const presets = JSON.parse(textOf(await set.tripo_list_motion_presets.run({ topology: "biped" }, "")));
    expect(presets.motions.map((m: { motion_id: string }) => m.motion_id)).toContain("preset:biped:walk");

    expect(set.tripo_retarget_model.describe!({ model: "hero-rigged", motion_source: "preset", motion_id: "preset:biped:walk", name: "hero-walk" }, "").detail).toContain("Then an export bakes the animation into a .glb: one more Tripo job.");
    const from = standin.state.calls.length;
    const before = jobs.length;
    const r = await set.tripo_retarget_model.run({ model: "hero-rigged", motion_source: "preset", motion_id: "preset:biped:walk", name: "hero-walk" }, "");
    expect(textOf(r)).toMatch(/^Animated hero-rigged\.glb with Tripo Studio in \d+ s: hero-walk\.glb and hero-walk\.webp with the clip "walk", at the model's own size \(1\.80 x 1\.80 x 1\.80\)\. Mograph plays a model's clip\.$/);
    // The rigged copy is known to Tripo (the ledger): nothing is uploaded again.
    expect(names(from)).toEqual(["tripo_retarget_model", "tripo_get_model_task", "tripo_export_model", "tripo_get_model_task", "tripo_get_model_export", "tripo_get_model_asset"]);
    const exportArgs = standin.state.calls.slice(from).find((c: { name: string }) => c.name === "tripo_export_model").args;
    const retargetTask = [...studio.tasks.entries()].find(([, t]: [string, { tool: string }]) => t.tool === "tripo_retarget_model")![0];
    expect(exportArgs).toMatchObject({ format: "glb", animations: [retargetTask] });
    expect((await loadModelFile(path.join(ctx.work, "hero-walk.glb"))).info.animations).toEqual(["walk"]);
    expect(jobs.length - before).toBe(2);
  });

  it("a motion from words gives a motion_id (nothing in the gallery) that animates a rigged model", async () => {
    const { set, ctx } = await tools();
    fs.writeFileSync(path.join(ctx.work, "bot.glb"), texturedCubeGlb());
    await set.tripo_rig_model.run({ model: "bot", topology: "biped" }, "");
    const files = fs.readdirSync(ctx.work).length;
    const r = textOf(await set.tripo_text_to_motion.run({ segments: [{ prompt: "waves hello", duration_seconds: 2 }] }, ""));
    const id = /motion_id ([0-9a-f-]+)/.exec(r)![1];
    expect(r).toMatch(/^Made a motion with Tripo Studio in \d+ s: motion_id [0-9a-f-]+ \("waves hello"\)\. Animate a rigged model with it: tripo_retarget_model with motion_source "user_generated" and this motion_id\.$/);
    expect(fs.readdirSync(ctx.work)).toHaveLength(files);
    const done = textOf(await set.tripo_retarget_model.run({ model: "bot-rigged", motion_source: "user_generated", motion_id: id }, ""));
    expect(done).toMatch(/^Animated bot-rigged\.glb .*: bot-rigged-animated\.glb and bot-rigged-animated\.webp with the clip "waves-hello"/);
  });

  it("parts: a split model names its parts; a low-poly version takes them; a model of the account is read by its gallery name", async () => {
    const { set, ctx } = await tools();
    fs.writeFileSync(path.join(ctx.work, "chest.glb"), texturedCubeGlb());
    const split = textOf(await set.tripo_segment_model.run({ model: "chest", segmentation_granularity: "balanced" }, ""));
    expect(split).toMatch(/^Made chest-parts\.glb .* Parts: body, lid\.$/);
    const read = textOf(await set.tripo_get_model_asset.run({ model: "chest-parts" }, ""));
    expect(JSON.parse(read)).toMatchObject({ parts_known: true, part_names: ["body", "lid"], model: { gallery_name: "chest-parts" } });
    noSecrets(read);
    const low = textOf(await set.tripo_smart_low_poly_model.run({ model: "chest-parts", part_names: ["body", "lid"], face_limit: 2000, quad: false, do_bake: true }, ""));
    expect(low).toMatch(/^Made chest-parts-low-poly\.glb/);
    // Not yet in Tripo: nothing to read (and nothing uploaded for a free read).
    fs.writeFileSync(path.join(ctx.work, "lamp.glb"), texturedCubeGlb({ half: 0.1 }));
    expect(textOf(await set.tripo_get_model_asset.run({ model: "lamp" }, ""))).toBe("ERROR: Tripo does not have lamp.glb yet (it has not been used in Tripo): there is nothing to read");
  });

  it("an export to another format lands as that file in the gallery, its textures inside", async () => {
    const { set, ctx } = await tools();
    fs.writeFileSync(path.join(ctx.work, "crate.glb"), texturedCubeGlb());
    expect(set.tripo_export_model.describe!({ model: "crate", format: "fbx" }, "").summary).toBe("Tripo Studio: export crate.glb as crate.fbx (spends your Tripo Studio credits)");
    const from = standin.state.calls.length;
    const r = textOf(await set.tripo_export_model.run({ model: "crate", format: "fbx" }, ""));
    expect(r).toMatch(/^Exported crate\.glb as crate\.fbx \(\d+ KB\) with Tripo Studio in \d+ s \(uploaded and imported first\)\.$/);
    expect(standin.state.calls.slice(from).find((c: { name: string }) => c.name === "tripo_export_model").args).toMatchObject({ format: "fbx", texture_packaging: "embedded", name: "crate" });
    expect(Buffer.compare(fs.readFileSync(path.join(ctx.work, "crate.fbx")), STANDIN_FBX)).toBe(0);
    expect(refusal(set.tripo_export_model, { model: "crate", format: "zip" })).toBe("the gallery keeps exports as glb, fbx, obj, stl, usdz, 3mf");
  });

  it("pictures: an upscale is one picture; a split is one per object; Stop on a picture job says Tripo cannot cancel it", async () => {
    const { set, ctx, stop } = await tools();
    fs.writeFileSync(path.join(ctx.references, "shelf.png"), checker());
    expect(textOf(await set.tripo_upscale_image.run({ name: "shelf-big", picture: "shelf.png" }, ""))).toMatch(/^Made shelf-big\.png with Tripo Studio/);
    expect(textOf(await set.tripo_split_image.run({ name: "shelf-item", picture: "shelf.png" }, ""))).toMatch(/^Made shelf-item-1\.png and shelf-item-2\.png with Tripo Studio/);
    // A split delivers more than was checked before asking: a picture already in the gallery keeps its name and bytes.
    const mine = Buffer.concat([checker(), Buffer.from("mine")]);
    fs.writeFileSync(path.join(ctx.work, "shelf-thing-2.png"), mine);
    expect(textOf(await set.tripo_split_image.run({ name: "shelf-thing", picture: "shelf.png" }, ""))).toMatch(/^Made shelf-thing-1\.png and shelf-thing-2-2\.png with Tripo Studio/);
    expect(fs.readFileSync(path.join(ctx.work, "shelf-thing-2.png")).equals(mine)).toBe(true);
    studio.hold = true;
    const run = set.tripo_upscale_image.run({ name: "shelf-bigger", picture: "shelf.png" }, "");
    await vi.waitFor(() => expect([...studio.tasks.values()].some((x: { tool: string; status: string; args: { idempotency_key: string } }) => x.tool === "tripo_upscale_image" && x.status === "submit")).toBe(true));
    const cancelled = studio.cancelled.length;
    stop();
    expect(await run).toBe("STOPPED: the user pressed Stop. Tripo cannot cancel a picture job: it may still finish (and count against the credits); nothing was saved.");
    expect(studio.cancelled.length).toBe(cancelled);
    expect(fs.existsSync(path.join(ctx.work, "shelf-bigger.png"))).toBe(false);
  });

  it("the account's lists answer as Tripo does, without links, free, the gallery's names beside the models it has", async () => {
    const { set } = await tools();
    await set.tripo_text_to_model.run({ name: "anchor", prompt_text: "A ship's anchor." }, "");
    const listed = textOf(await set.tripo_list_model_assets.run({ page_size: 50 }, ""));
    noSecrets(listed);
    expect(JSON.parse(listed).models.some((m: { gallery_name?: string }) => m.gallery_name === "anchor")).toBe(true);
    expect(scrub({ a: { model_url: "https://x/y?sig=1", expires_at: "t", note: "see https://x" } })).toEqual({ a: { note: "see (link)" } });
  });
});

describe("Stop and the Tripo tools' waits", () => {
  /** A session in Tripo mode whose one Tripo tool waits for its job until the request's Stop. */
  function waiting() {
    const root = path.join(dataDir, `stop-${++roots}`);
    const seen: Array<"stopped" | "finished"> = [];
    let started = (): void => {};
    // Like createTripoTools: each tool holds the context it was made with.
    const wait = (ctx: Model3dTripoToolContext): AgentTool => ({
      definition: { type: "function", function: { name: "tripo_wait", description: "Wait for a Tripo job.", parameters: { type: "object", properties: {} } } },
      requiresApproval: false,
      run: async () => {
        const signal = ctx.signal();
        started();
        const how = await new Promise<"stopped" | "finished">((resolve) => {
          if (signal.aborted) return resolve("stopped");
          signal.addEventListener("abort", () => resolve("stopped"), { once: true });
          setTimeout(() => resolve("finished"), 300);
        });
        seen.push(how);
        return how;
      },
    });
    const session = createModel3dSession({
      gallery: galleryOf(storeAt(root)),
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "allow",
      mcpTools: () => ({ tools: {}, lazy: {} }),
      skill: () => "TRIPO SKILL",
      mode: () => "tripo",
      tripoTools: (c) => ({ tripo_wait: wait(c) }),
      emit: () => {},
      missingKeyMessage: () => "No key.",
      friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
    });
    const toolStarted = (): Promise<void> => new Promise((r) => (started = r));
    return { session, seen, toolStarted };
  }

  it("Stop ends the wait of this request, and the next request's wait is its own (not the stopped one's)", async () => {
    const { session, seen, toolStarted } = waiting();
    script = [{ calls: [{ name: "tripo_wait", args: {} }] }, { text: "Stopped waiting." }];
    const first = toolStarted();
    const one = session.send(P, "A chest.");
    await first;
    session.stop();
    await one;
    expect(seen).toEqual(["stopped"]);
    // The agent is kept between requests, and with it the tools it was built with.
    script = [{ calls: [{ name: "tripo_wait", args: {} }] }, { text: "Done." }];
    await session.send(P, "Again.");
    expect(seen).toEqual(["stopped", "finished"]);
  });
});

describe("the cost line's Tripo jobs (2026-12-06, found by review)", () => {
  it("counts each Tripo task once: a job picked up again (same request or a later one) is not a second job", async () => {
    const root = path.join(dataDir, `count-${++roots}`);
    const store = storeAt(root);
    const jobs = (ctx: Model3dTripoToolContext): AgentTool => ({
      definition: { type: "function", function: { name: "tripo_jobs", description: "Report Tripo tasks.", parameters: { type: "object", properties: { tasks: { type: "array", items: { type: "string" } } } } } },
      requiresApproval: false,
      run: async (args) => {
        for (const t of args.tasks as string[]) ctx.jobStarted(t, "text to model");
        return "ok";
      },
    });
    const expenses: Array<[string, string]> = [];
    const session = createModel3dSession({
      gallery: galleryOf(store),
      tripoJob: (productionId, label) => expenses.push([productionId, label]),
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "allow",
      mcpTools: () => ({ tools: {}, lazy: {} }),
      skill: () => "TRIPO SKILL",
      mode: () => "tripo",
      tripoTools: (c) => ({ tripo_jobs: jobs(c) }),
      emit: () => {},
      missingKeyMessage: () => "No key.",
      friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
    });
    const line = (): string => model3dCostLine(store.load().costs.at(-1)!);
    script = [{ calls: [{ name: "tripo_jobs", args: { tasks: ["t1", "t1", "t2"] } }] }, { text: "Done." }];
    await session.send(P, "Two jobs, one picked up again.");
    expect(line()).toContain(" · 2 Tripo jobs (Tripo Studio credits)");
    script = [{ calls: [{ name: "tripo_jobs", args: { tasks: ["t2", "t3"] } }] }, { text: "Done." }];
    await session.send(P, "t2 picked up later, and a new one.");
    expect(line()).toContain(" · 1 Tripo job (Tripo Studio credits)");
    // Each new job is a row in the production's expenses, once.
    expect(expenses).toEqual([
      [P, "text to model"],
      [P, "text to model"],
      [P, "text to model"],
    ]);
  });
});

describe("Add to Mograph project", () => {
  it("hands Mograph's import the model's own file in the working folder, and says where it went", async () => {
    const t = await tab();
    fs.mkdirSync(t.work, { recursive: true });
    fs.writeFileSync(path.join(t.work, "chest-textured.glb"), "glTF");
    expect(await t.call("model3d:toMograph", P, "proj-1", "chest-textured.glb")).toEqual({ ok: true, rel: "assets/chest-textured.glb" });
    expect(t.toMograph).toEqual([["proj-1", path.join(t.work, "chest-textured.glb")]]);
    // Only to a video of the same production: its files stay in one production's folder.
    expect(await t.call("model3d:toMograph", P, "other-video", "chest-textured.glb")).toEqual({ ok: false, error: "That video belongs to another production." });
    expect(t.toMograph).toHaveLength(1);
  });

  it("refuses anything but a .glb or .gltf of the gallery, a path, and a missing project; says Mograph's own refusal", async () => {
    const t = await tab({
      addToMograph: async () => {
        throw new Error("chest.glb uses Draco compression, which Cascade cannot read. Export it again without compression.");
      },
    });
    fs.mkdirSync(t.work, { recursive: true });
    fs.writeFileSync(path.join(t.work, "chest.png"), "png");
    fs.writeFileSync(path.join(t.work, "chest.glb"), "glTF");
    expect(await t.call("model3d:toMograph", P, "p", "chest.png")).toMatchObject({ ok: false });
    expect(await t.call("model3d:toMograph", P, "p", "../chest.glb")).toMatchObject({ ok: false });
    expect(await t.call("model3d:toMograph", P, "p", "none.glb")).toMatchObject({ ok: false });
    expect(await t.call("model3d:toMograph", P, "", "chest.glb")).toEqual({ ok: false, error: "Pick a Mograph video." });
    expect(await t.call("model3d:toMograph", P, "p", "chest.glb")).toEqual({ ok: false, error: "chest.glb uses Draco compression, which Cascade cannot read. Export it again without compression." });
  });
});

/**
 * The Mograph Assistant asks the 3D Assistant (2026-12-06): one 3D Assistant, one gallery. A run has the tab's tools
 * and skills in a context of its own (the tab's chat neither shows nor keeps it), the tab shows a bar for it, and what
 * it makes is in the gallery, recorded as made for the project.
 */
describe("the Mograph Assistant asks the 3D Assistant (runFor)", () => {
  const cave = { projectId: "proj-cave", projectName: "Cave" };

  it("Tripo asked for in Forma mode: a fresh context with Tripo's instructions; the model is in the gallery as Tripo's for the project; the tab's chat and costs are untouched", async () => {
    const t = await tab({ mode: "forma", signedIn: true });
    script = [{ text: "Hello." }];
    await t.send("Hi.");
    const before = (await t.call("model3d:open", P)) as Model3dView;
    requests.length = 0;
    t.events.length = 0;
    const lines: string[] = [];
    script = [{ calls: [{ name: "tripo_text_to_model", args: { name: "treasure-chest", prompt_text: "A weathered wooden treasure chest." } }] }, { text: "Made treasure-chest with Tripo." }];
    const r = await t.host.runFor({ productionId: P, brief: "A treasure chest for the cave scene.", name: "treasure-chest", engine: "tripo", from: cave, progress: (l) => lines.push(l) });

    expect(r).toMatchObject({ ok: true, text: "Made treasure-chest with Tripo.", toolCalls: 1, tripoJobs: 1, model: "openai/gpt-test" });
    expect(r.usage.calls).toBe(2);
    expect(r.models.map((m) => m.stem)).toEqual(["treasure-chest"]);
    // A context of its own: the system prompt and one message, nothing of the tab's chat; Tripo's intro (the engine asked for).
    expect(requests[0].messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(systemOf(0)).toBe(`${tripoIntro(t.work)}\n\nTRIPO SKILL`);
    const asked = lastUserText(requests[0]);
    expect(asked).toContain('This request comes from Mograph Suite, for the motion-graphics video "Cave": the user is not in this chat and cannot answer, so ask nothing');
    expect(asked).toContain('Make it with Tripo Studio. Save it in the gallery as "treasure-chest".');
    expect(asked).toContain("Request: A treasure chest for the cave scene.");
    // The same approval as the tab's.
    expect(t.asked.at(-1)!.summary).toBe("Tripo Studio: make treasure-chest.glb from words (spends your Tripo Studio credits)");
    // The gallery: the model, recorded as Tripo's for the project.
    await usable(path.join(t.work, "treasure-chest.glb"));
    const after = (await t.call("model3d:open", P)) as Model3dView;
    expect(after.models.find((m) => m.stem === "treasure-chest")!.made).toMatchObject({ by: "tripo", op: "text_to_model", for: cave, at: expect.any(String) });
    // The tab's conversation and costs are as they were.
    expect(after.display).toEqual(before.display);
    expect(after.costs).toEqual(before.costs);
    expect(t.events.some((e) => e.type === "agent" || e.type === "cost")).toBe(false);
    // The tab's bar: who asked and what it does, then gone; busy meanwhile.
    const bars = t.events.flatMap((e) => (e.type === "external" ? [e.external] : []));
    expect(bars[0]).toMatchObject({ from: "Mograph Suite · Cave", mode: "tripo", line: "Starting" });
    expect(bars.map((b) => b?.line)).toContain("Tripo: text to model");
    expect(bars.at(-1)).toBeNull();
    expect(after.external).toBeNull();
    // Busy for the video's production, then free.
    expect(t.events.filter((e) => e.type === "busy")).toEqual([{ type: "busy", busy: true, owner: { productionId: P, productionName: "Test film" } }, { type: "busy", busy: false, owner: null }]);
    // The asker's status line follows it.
    expect(lines).toEqual(["Starting", "Tripo: text to model", "Tripo: text to model job running"]);
    // The tab's next message continues the tab's own chat.
    requests.length = 0;
    script = [{ text: "Still here." }];
    await t.send("And now?");
    expect(requests[0].messages.filter((m) => m.role === "user").map((m) => String(m.content).split("\n")[0])).toEqual(["Hi.", "And now?"]);
  }, 30_000);

  it("Forma builds it (the tab's toggle): recorded as Forma's for the project; the tab's own Forma models are recorded without one", async () => {
    // Signed in: a Forma run still has no Tripo (2026-12-08).
    const t = await tab({ mode: "forma", signedIn: true });
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["crate.glb", "crate.png"], scene: true } }] }, { text: "A crate, 1 m." }];
    const r = await t.host.runFor({ productionId: P, brief: "A crate.", from: cave });
    expect(r).toMatchObject({ ok: true, text: "A crate, 1 m.", tripoJobs: 0 });
    expect(r.models.map((m) => m.stem)).toEqual(["crate"]);
    // A Forma run has no Tripo at all: its model is delivered untextured (2026-12-08).
    expect(systemOf(0)).toContain(FORMA_RUN);
    expect(toolNames(0).filter((n) => n.startsWith("tripo_"))).toEqual([]);
    expect(lastUserText(requests[0])).toContain("Build it with Forma, untextured: texturing waits for the user in 3D Suite.");
    expect(lastUserText(requests[0])).not.toContain("Make it with");
    script = [{ calls: [{ name: "forma__eval", args: { code: "b = box(2,1,1)", out: ["bench.glb"], scene: true } }] }, { text: "A bench." }];
    await t.send("A bench.");
    const view = (await t.call("model3d:open", P)) as Model3dView;
    // Each record keeps what was asked (2026-12-08): the run's request, and the tab's chat message.
    expect(view.models.find((m) => m.stem === "crate")!.made).toMatchObject({ by: "forma", for: cave, asked: [{ text: "A crate.", pictures: [] }] });
    expect(view.models.find((m) => m.stem === "bench")!.made).toEqual({ by: "forma", at: expect.any(String), asked: [{ text: "A bench.", pictures: [] }] });
  }, 30_000);

  it("a run builds on an empty Forma scene of its own: the tab's scene is emptied only when the run uses Forma, and the tab's next message says so (2026-12-06, found by review)", async () => {
    const t = await tab({ mode: "forma", signedIn: true });
    script = [{ calls: [{ name: "forma__eval", args: { code: "b = box(2,1,1)", out: ["bench.glb"], scene: true } }] }, { text: "A bench." }];
    await t.send("A bench.");
    const bench = fs.readFileSync(path.join(t.work, "bench.forma"), "utf8");
    // A run that only asks Tripo leaves the tab's scene as it was.
    script = [{ calls: [{ name: "tripo_text_to_model", args: { name: "lamp", prompt_text: "A brass lamp." } }] }, { text: "Made lamp." }];
    expect(await t.host.runFor({ productionId: P, brief: "A lamp.", engine: "tripo", from: cave })).toMatchObject({ ok: true });
    requests.length = 0;
    script = [{ text: "Still the bench." }];
    await t.send("What is in the scene?");
    expect(lastUserText(requests[0])).toContain("The 3D scene of forma holds what 1 evaluation in this chat built.");
    // A run that builds with Forma is told its scene is empty, and the script saved with its model is its own.
    requests.length = 0;
    script = [{ calls: [{ name: "forma__eval", args: { code: "c = box(1,1,1)", out: ["crate.glb"], scene: true } }] }, { text: "A crate." }];
    expect(await t.host.runFor({ productionId: P, brief: "A crate.", from: cave })).toMatchObject({ ok: true });
    expect(lastUserText(requests[0])).toContain("The 3D scene of forma is empty");
    const crate = fs.readFileSync(path.join(t.work, "crate.forma"), "utf8");
    expect(crate).toContain("c = box(1,1,1)");
    expect(crate).not.toContain("b = box(2,1,1)");
    // The tab's next message: its scene was emptied for the run, and it is told so; the bench's saved script is as it was.
    requests.length = 0;
    script = [{ text: "Empty now." }];
    await t.send("And now?");
    expect(lastUserText(requests[0])).toContain("The 3D scene of forma is empty");
    expect(fs.readFileSync(path.join(t.work, "bench.forma"), "utf8")).toBe(bench);
  }, 30_000);

  it("the asker's pictures are kept for the Tripo tools by name, and a model from one is made (image to 3D)", async () => {
    const t = await tab({ mode: "tripo", signedIn: true });
    const png = checker();
    const file = path.join(dataDir, `logo-${roots}.png`);
    fs.writeFileSync(file, png);
    const from = standin.state.calls.length;
    script = [
      (body) => {
        const name = /saved for the Tripo tools as: (reference-\d+-1\.png)/.exec(lastUserText(body))![1];
        return { calls: [{ name: "tripo_image_to_model", args: { name: "logo-3d", picture: name } }] };
      },
      { text: "Made logo-3d from the picture." },
    ];
    const r = await t.host.runFor({ productionId: P, brief: "The logo as a 3D object.", pictures: [file], from: cave });
    expect(r).toMatchObject({ ok: true, text: "Made logo-3d from the picture." });
    expect(r.models.map((m) => m.stem)).toEqual(["logo-3d"]);
    expect(r.fresh).toEqual(expect.arrayContaining(["logo-3d.glb", "logo-3d.webp"]));
    const key = String(tripoCalls(from).find((c) => c.name === "tripo_image_to_model")!.args.image_key);
    expect(Buffer.compare(studio.uploads.get(key).bytes, png)).toBe(0);
    await usable(path.join(t.work, "logo-3d.glb"));
    // Its record keeps the request and the picture, as saved for it (2026-12-08).
    expect(r.models[0]!.made!.asked).toEqual([{ text: "The logo as a 3D object.", pictures: [{ name: expect.stringMatching(/^reference-\d+-1\.png$/), path: expect.stringMatching(/^3d\/pictures\/reference-\d+-1\.png$/) }] }]);
  });

  it("Tripo asked for but not signed in: no model call, and the answer says where to sign in", async () => {
    const t = await tab({ mode: "forma" });
    const r = await t.host.runFor({ productionId: P, brief: "A chest.", engine: "tripo", from: cave });
    expect(r).toMatchObject({ ok: false, text: NO_TRIPO_FOR, models: [], toolCalls: 0, tripoJobs: 0 });
    expect(requests).toHaveLength(0);
    expect(t.host.assistantBusy()).toBe(false);
  });
});

describe("a run and the tab's own requests", () => {
  /** A session in Tripo mode whose one Tripo tool waits until it is let go (or the request's Stop). */
  function gated() {
    const root = path.join(dataDir, `gate-${++roots}`);
    const events: Model3dEvent[] = [];
    const gates: Array<() => void> = [];
    let entered = (): void => {};
    const gate = (ctx: Model3dTripoToolContext): AgentTool => ({
      definition: { type: "function", function: { name: "tripo_gate", description: "Wait.", parameters: { type: "object", properties: {} } } },
      requiresApproval: false,
      run: async () => {
        ctx.progress?.("Tripo: gate job running");
        entered();
        await new Promise<void>((resolve) => {
          gates.push(resolve);
          ctx.signal().addEventListener("abort", () => resolve(), { once: true });
        });
        return "let go";
      },
    });
    const session = createModel3dSession({
      gallery: galleryOf(storeAt(root)),
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "allow",
      mcpTools: () => ({ tools: {}, lazy: {} }),
      skill: () => "TRIPO SKILL",
      mode: () => "tripo",
      tripoTools: (c) => ({ tripo_gate: gate(c) }),
      emit: (e) => events.push(e),
      missingKeyMessage: () => "No key.",
      friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
    });
    const inGate = (): Promise<void> => new Promise((r) => (entered = r));
    const open = (): void => gates.shift()?.();
    return { session, events, inGate, open };
  }

  it("waits for the tab's request to end (saying so), then runs in its own context", async () => {
    const { session, inGate, open } = gated();
    script = [{ calls: [{ name: "tripo_gate", args: {} }] }, { text: "Tab done." }, { text: "Run done." }];
    const entered = inGate();
    const own = session.send(P, "The tab's request.");
    await entered;
    const lines: string[] = [];
    const run = session.runFor({ productionId: P, brief: "A chest.", from: { projectId: "p", projectName: "Cave" }, progress: (l) => lines.push(l) });
    await sleep(30);
    expect(lines).toEqual([WAITING]);
    expect(requests).toHaveLength(1);
    // The tab's composer stays locked: a second message is refused while the run waits.
    await expect(session.send(P, "Another.")).rejects.toThrow();
    open();
    await own;
    const r = await run;
    expect(r).toMatchObject({ ok: true, text: "Run done." });
    expect(requests[2].messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(session.isBusy()).toBe(false);
  });

  it("the asker's Stop while it waits: it gives up without taking the tab or calling the model", async () => {
    const { session, events, inGate, open } = gated();
    script = [{ calls: [{ name: "tripo_gate", args: {} }] }, { text: "Tab done." }];
    const entered = inGate();
    const own = session.send(P, "The tab's request.");
    await entered;
    const ac = new AbortController();
    const run = session.runFor({ productionId: P, brief: "A chest.", from: { projectId: "p", projectName: "Cave" }, signal: ac.signal });
    await sleep(10);
    ac.abort();
    expect(await run).toMatchObject({ ok: false, text: "Stopped before 3D Suite started.", toolCalls: 0 });
    open();
    await own;
    expect(requests).toHaveLength(2);
    expect(events.some((e) => e.type === "external")).toBe(false);
    expect(session.isBusy()).toBe(false);
  });

  it("Stop on the tab's bar, or the asker's Stop, ends the running request; the result says so", async () => {
    for (const how of ["tab", "asker"] as const) {
      const { session, events, inGate } = gated();
      requests.length = 0;
      script = [{ calls: [{ name: "tripo_gate", args: {} }] }, { text: "Never." }];
      const entered = inGate();
      const ac = new AbortController();
      const run = session.runFor({ productionId: P, brief: "A chest.", from: { projectId: "p", projectName: "Cave" }, signal: ac.signal });
      await entered;
      expect(session.external()).toMatchObject({ from: "Mograph Suite · Cave", line: "Tripo: gate job running" });
      if (how === "tab") session.stop();
      else ac.abort();
      const r = await run;
      expect(r.ok).toBe(false);
      expect(r.text).toBe("Stopped by user.");
      expect(requests).toHaveLength(1);
      expect(session.external()).toBeNull();
      expect(events.at(-1)).toEqual({ type: "busy", busy: false, owner: null });
    }
  });

  it("each request asks its approvals with its own Stop: Stop denies the one its request waits on, and no other (2026-12-06, found by review)", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let asked = (): void => {};
    const paid: AgentTool = {
      definition: { type: "function", function: { name: "tripo_paid", description: "Spend.", parameters: { type: "object", properties: {} } } },
      requiresApproval: true,
      run: async () => "spent",
    };
    const session = createModel3dSession({
      gallery: galleryOf(storeAt(path.join(dataDir, `approve-${++roots}`))),
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      // The app's approval: open until the user answers, or until the signal it was asked with stops it.
      requestApproval: (_req, signal) =>
        new Promise<ApprovalDecision>((resolve) => {
          signals.push(signal);
          signal?.addEventListener("abort", () => resolve("deny"), { once: true });
          asked();
        }),
      mcpTools: () => ({ tools: {}, lazy: {} }),
      skill: () => "TRIPO SKILL",
      mode: () => "tripo",
      tripoTools: () => ({ tripo_paid: paid }),
      emit: () => {},
      missingKeyMessage: () => "No key.",
      friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
    });
    const approvalAsked = (): Promise<void> => new Promise((r) => (asked = r));
    script = [{ calls: [{ name: "tripo_paid", args: {} }] }, { text: "Never." }];
    let open = approvalAsked();
    const ac = new AbortController();
    const run = session.runFor({ productionId: P, brief: "A chest.", from: { projectId: "p", projectName: "Cave" }, signal: ac.signal });
    await open;
    expect(signals[0]?.aborted).toBe(false);
    ac.abort();
    expect(await run).toMatchObject({ ok: false });
    expect(signals[0]?.aborted).toBe(true);
    // The tab's next request asks with a Stop of its own: the stopped run's does not deny it.
    script = [{ calls: [{ name: "tripo_paid", args: {} }] }, { text: "Never." }];
    open = approvalAsked();
    const own = session.send(P, "Spend.");
    await open;
    expect(signals[1]).not.toBe(signals[0]);
    expect(signals[1]?.aborted).toBe(false);
    session.stop();
    await own;
    expect(signals[1]?.aborted).toBe(true);
    expect(session.isBusy()).toBe(false);
  });
});

/**
 * The Mograph Assistant's 3D tools, end to end (2026-12-06): its agent calls model3d_make, the 3D Assistant (the tab
 * as main wires it, signed in to the Tripo stand-in) makes the model in a context of its own, and the .glb lands in the
 * project's assets and in the 3D gallery, recorded as made for the project. One stub plays both models, in turn.
 */
describe("the Mograph Assistant's model3d_make and mograph_add_model", () => {
  function mograph(t: Awaited<ReturnType<typeof tab>>) {
    const events: MographEvent[] = [];
    /** The status line a project opened at that moment reads (its view's), at each progress event. */
    const held: Array<string | null> = [];
    const project = mgStore.createProject(PROD, "Cave");
    const sessions = createMographSessions({
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "allow",
      emit: (id, e) => {
        events.push(e);
        if (e.type === "progress") held.push(sessions.progress(id));
      },
      skill: () => ({ instructions: "MOGRAPH SKILL", metas: [], readTool: null }),
      listAssets: (id) => mgStore.listAssets(id),
      renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
      missingKeyMessage: () => "No key.",
      friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
      model3d: () => t.host,
      // As register.ts's addModelFile, without the three.js picture: the file into the project's assets.
      addModelFile: async (id, abs) => mgStore.writeAsset(id, path.basename(abs), fs.readFileSync(abs)),
    });
    return { sessions, events, held, project };
  }

  it("asks the 3D Assistant (Tripo here): the .glb lands in the project's assets and the gallery; the status line follows it; the cost line counts both models and the Tripo job", async () => {
    const t = await tab({ mode: "forma", signedIn: true });
    const { sessions, events, held, project } = mograph(t);
    script = [
      { calls: [{ name: "model3d_make", args: { brief: "A weathered wooden treasure chest, about 60 cm wide, seen up close.", name: "treasure-chest", engine: "tripo" } }] },
      { calls: [{ name: "tripo_text_to_model", args: { name: "treasure-chest", prompt_text: "A weathered wooden treasure chest with iron bands." } }] },
      { text: "Made treasure-chest with Tripo, about one unit across." },
      { text: "The chest is in the assets." },
    ];
    await sessions.send(project.id, "Add a treasure chest to the cave scene.");

    // The Mograph Assistant has the tools, and is told who builds and what the gallery holds.
    expect(toolNames(0)).toEqual(expect.arrayContaining(["model3d_make", "mograph_add_model"]));
    expect(lastUserText(requests[0])).toContain(
      '3D Suite (model3d_make): 3D Suite\'s toggle is on Forma, so Forma builds new shapes; Tripo Studio is signed in (textures, rigging, animation, or a model the user asks Tripo for). 3D gallery (mograph_add_model), newest first: empty.'
    );
    // The 3D Assistant's own context, for this project.
    expect(requests[1].messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(systemOf(1)).toBe(`${tripoIntro(t.work)}\n\nTRIPO SKILL`);
    expect(lastUserText(requests[1])).toContain('for the motion-graphics video "Cave"');
    // What the Mograph Assistant hears back.
    const result = toolResults(3)[0];
    expect(result).toContain("3D Suite answered: Made treasure-chest with Tripo, about one unit across.");
    expect(result).toContain("Added to the assets:\nassets/treasure-chest.glb");
    expect(result).toContain("In 3D Suite's gallery: treasure-chest.");
    noSecrets(result);
    // In the project's assets, and in the gallery as made for the project.
    expect(mgStore.listAssets(project.id).map((a) => [a.rel, a.kind])).toEqual([["assets/treasure-chest.glb", "model"]]);
    await usable(path.join(t.work, "treasure-chest.glb"));
    expect(t.host.models(P).find((m) => m.stem === "treasure-chest")!.made).toMatchObject({ by: "tripo", op: "text_to_model", for: { projectId: project.id, projectName: "Cave" } });
    // The status row followed the 3D Assistant, then cleared.
    const lines = events.flatMap((e) => (e.type === "progress" ? [e.text] : []));
    expect(lines).toEqual(["3D Suite · Starting", "3D Suite · Tripo: text to model", "3D Suite · Tripo: text to model job running", null]);
    // A project opened meanwhile reads the same line (2026-12-06, found by review: reopened, it had none).
    expect(held).toEqual(lines);
    // One cost line: both models' calls, and the Tripo job in the 3D tab's words.
    const cost = events.find((e) => e.type === "cost");
    expect(cost && cost.type === "cost" && cost.cost).toMatchObject({ modelCalls: 4, tripoJobs: 1 });
    expect(formatCost(mgStore.loadProject(project.id).costs.at(-1)!)).toContain(" · 1 Tripo job (Tripo Studio credits) · ");
    // The 3D tab's chat is untouched.
    expect(((await t.call("model3d:open", P)) as Model3dView).display).toEqual([]);
  }, 30_000);

  it("mograph_add_model adds a gallery model by its name; an unknown name lists the gallery; model3d_make refuses a bad name or picture before anything runs", async () => {
    const t = await tab({ mode: "forma" });
    fs.mkdirSync(t.work, { recursive: true });
    fs.writeFileSync(path.join(t.work, "crate.glb"), texturedCubeGlb());
    fs.writeFileSync(path.join(t.work, "crate.png"), checker());
    const { sessions, project } = mograph(t);
    script = [
      { calls: [{ name: "mograph_add_model", args: { model: "crate.glb" } }, { name: "mograph_add_model", args: { model: "lamp" } }, { name: "model3d_make", args: { brief: "A lamp.", name: "Brass Lamp" } }, { name: "model3d_make", args: { brief: "A lamp.", pictures: ["assets/none.png"] } }] },
      { text: "Done." },
    ];
    await sessions.send(project.id, "Use the crate.");
    expect(lastUserText(requests[0])).toContain("3D gallery (mograph_add_model), newest first: crate.");
    const [added, unknown, badName, badPicture] = toolResults(1);
    expect(added).toBe("Added to the assets:\nassets/crate.glb  (3D model)\nUse the asset path as a model element's src.");
    expect(unknown).toBe('Nothing was added: there is no model "lamp" with a .glb in 3D Suite\'s gallery. Its models: crate.');
    expect(badName).toBe('Not asked: the name "Brass Lamp" must be short, lowercase letters, digits and hyphens ("treasure-chest").');
    expect(badPicture).toBe("Not asked: assets/none.png is not an image asset of this video. Image assets: none.");
    // Only the two Mograph calls: the 3D Assistant never ran.
    expect(requests).toHaveLength(2);
  }, 30_000);
});
