/**
 * A gallery model, ready for Tripo's texturing (2026-12-08, texturing.ts):
 *   - its UVs, as the panel and the texture tool's gate read them (glb-stats.ts rasterises each part's UV triangles);
 *   - a .glb changed outside Cascade (packed in Blender, exported over it): its script records the .glb it wrote;
 *   - Add UVs: rebuilt from its script in the suite's Forma scene, unwrapped, checked, then put in the gallery; from the
 *     panel (session.addUvs) and from the chat (model3d_add_uvs, approved); refused, the gallery is as it was.
 * Forma is the parts-mode stand-in (test/fixtures/forma-standin.mjs: boxes, and `p = p | unwrap(...)`), the model a
 * local stub on the OpenAI-compatible wire.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-texturing-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  nativeImage: {
    createFromBuffer: (b: Buffer) => {
      const img = { isEmpty: () => b.length === 0, getSize: () => ({ width: 8, height: 8 }), resize: () => img, toDataURL: () => `data:image/png;base64,${b.toString("base64")}` };
      return img;
    },
  },
}));

import type { ApprovalRequest } from "@core";
import { McpManager } from "../src/main/mcp.js";
import { createModel3dSession, scripted } from "../src/main/model3d/session.js";
import { glbStats } from "../src/main/model3d/glb-stats.js";
import { createSceneScript, scriptGlbSha, scriptText, scriptUvPack } from "../src/main/model3d/script.js";
import { glbAgainstScript, texturingOf, uvRefusal, uvVerdict } from "../src/main/model3d/texturing.js";
import { packUvs } from "../src/main/model3d/uv-pack.js";
import { PICTURE_STALE_MS, type Model3dEvent } from "../src/shared/model3d.js";
import { P, galleryOf, storeAt } from "./model3d-test-gallery.js";
// @ts-expect-error a plain .mjs fixture
import { glbOfBoxes } from "./fixtures/standin-3d.mjs";
// @ts-expect-error a plain .mjs fixture
import { texturedCubeGlb } from "./fixtures/textured-glb.mjs";

type Reply = { text?: string; calls?: Array<{ name: string; args: unknown }> };
const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> }> = [];
let replies: Reply[] = [];
let server: http.Server;
let baseUrl = "";
let mcp: McpManager;
const callLog = path.join(dataDir, "forma-calls.jsonl");
let roots = 0;

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
    const reply = replies.shift() ?? { text: "stub: no scripted reply" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant", content: "" });
    if (reply.text) chunk({ content: reply.text });
    (reply.calls ?? []).forEach((c, index) => chunk({ tool_calls: [{ index, id: `call_${requests.length}_${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
    chunk({}, reply.calls?.length ? "tool_calls" : "stop");
    res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  fs.mkdirSync(dataDir, { recursive: true });
  const configPath = path.join(dataDir, "mcp.json");
  const standin = path.resolve(__dirname, "fixtures/forma-standin.mjs");
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [standin], env: { FORMA_STANDIN_PARTS: "1", CALL_LOG: callLog, STANDIN_CWD: path.join(dataDir, "server-cwd") } } } }));
  mcp = new McpManager(configPath);
  const statuses = await mcp.reload();
  expect(statuses.map((s) => `${s.name} ${s.status} ${s.toolCount}`)).toEqual(["forma connected 4"]);
}, 60_000);

afterAll(async () => {
  await mcp?.shutdown();
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  requests.length = 0;
  replies = [];
  fs.rmSync(callLog, { force: true });
});

const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const calls = (): Array<{ name: string; args: Record<string, unknown> }> => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const run = async (tool: string, args: Record<string, unknown>): Promise<string> => {
  const out = await mcp.getTools()[`forma__${tool}`]!.run(args, dataDir);
  return typeof out === "string" ? out : out.text;
};

/** A dummy of two parts of one material, in the stand-in's language (Forma's unwrap overlaps them: they are packed together). */
const DUMMY = ["part body box 0.4 0.3 0.6 at 0 0 0.3 color 0.8 0.6 0.4 mat vinyl", "part head box 0.2 0.2 0.2 at 0 0 0.7 color 0.8 0.6 0.4 mat vinyl"].join("\n");

/** A suite on a fresh gallery, with `stem` built by `code` in Forma (its .glb exported by the stand-in) and its script beside it. */
async function suite(o: { stem?: string; code?: string; script?: string } = {}) {
  const root = path.join(dataDir, `t${++roots}`);
  const store = storeAt(root);
  const work = store.workDir();
  const events: Model3dEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const session = createModel3dSession({
    gallery: galleryOf(store),
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => false,
    modelRates: () => null,
    requestApproval: async (req) => {
      asked.push(req);
      return "allow";
    },
    mcpTools: () => ({ tools: mcp.getTools(), lazy: {} }),
    resetScenes: async () => {
      await run("tx", { action: "reset" });
      return ["forma"];
    },
    skill: () => "FORMA SKILL",
    emit: (e) => events.push(e),
    missingKeyMessage: () => "No key.",
    friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
  });
  const stem = o.stem ?? "dummy";
  const glb = path.join(work, `${stem}.glb`);
  if (o.code !== undefined) {
    expect(await run("tx", { action: "reset" })).toMatch(/^OK reset/);
    expect(await run("eval", { code: o.code, out: [glb] })).toMatch(/^OK/);
    await run("tx", { action: "reset" });
    const bytes = fs.readFileSync(glb);
    fs.writeFileSync(path.join(work, `${stem}.forma`), scriptText({ stem, files: [`${stem}.glb`], blocks: [o.script ?? o.code], unsure: false, partial: false, at: new Date(), glbSha: sha(bytes) }));
  }
  fs.rmSync(callLog, { force: true });
  return { session, store, work, events, asked, glb, stem, forma: path.join(work, `${stem}.forma`) };
}

describe("a model's UVs, as the panel and the texture tool read them", () => {
  it("packed (a 3 x 2 atlas), none, overlapping (each face over the whole square), outside the square", () => {
    const atlas = glbStats(texturedCubeGlb()).parts[0]!.uv;
    expect(atlas).toMatchObject({ triangles: 12, mapped: 12, outside: 0, zeroArea: 0, overlap: 0 });
    expect(atlas.coverage).toBeGreaterThan(0.85);
    expect(uvVerdict(glbStats(texturedCubeGlb()))).toMatchObject({ uvs: "ready", words: "Packed, no overlap" });

    expect(glbStats(texturedCubeGlb({ uvs: "none" })).parts[0]!.uv).toMatchObject({ triangles: 12, mapped: 0 });
    expect(uvVerdict(glbStats(texturedCubeGlb({ uvs: "none" })))).toEqual({ uvs: "none", words: "None yet", detail: "crate: no UVs" });

    const faces = glbStats(texturedCubeGlb({ uvs: "faces" })).parts[0]!.uv;
    expect(faces.overlap).toBe(1);
    expect(uvVerdict(glbStats(texturedCubeGlb({ uvs: "faces" })))).toMatchObject({ uvs: "bad", words: "Overlapping on crate (100%)" });

    // Every UV at one point: nothing covered, so nothing overlaps either, yet nothing can be painted (2026-12-08, found by review).
    const zero = glbStats(texturedCubeGlb({ uvs: "zero" })).parts[0]!.uv;
    expect(zero).toMatchObject({ mapped: 12, zeroArea: 12, coverage: 0, overlap: 0 });
    expect(uvVerdict(glbStats(texturedCubeGlb({ uvs: "zero" })))).toEqual({ uvs: "bad", words: "Collapsed on crate", detail: "crate: 0.0% of the square used, no overlap, 12 of 12 triangles with no area in the square" });

    // Two parts: one unwrapped by the stand-in, one not; then both, and one whose faces overlap.
    const two = glbStats(glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5, uv: true }], ["lid", { w: 1, d: 1, h: 0.1, x: 0, y: 0, z: 1.05 }]]));
    expect(uvVerdict(two)).toMatchObject({ uvs: "bad", words: "None on lid" });
    expect(uvVerdict(two).detail).toBe("body: 90% of the square used, no overlap\nlid: no UVs");
    // Both unwrapped, each over the whole square (as Forma's unwrap does), of one material: fine alone, overlapping
    // each other.
    const bothBytes = glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5, uv: true, material: "paint" }], ["lid", { w: 1, d: 1, h: 0.1, x: 0, y: 0, z: 1.05, uv: true, material: "paint" }]]);
    const both = glbStats(bothBytes);
    expect(both.uvShared).toBeGreaterThan(0.5);
    expect(uvVerdict(both)).toMatchObject({ uvs: "parts", words: `Parts that share a material overlap each other (${Math.round(both.uvShared * 100)}%)` });
    expect(uvVerdict(both).detail).toMatch(/\nParts that share a material, overlapping each other: \d+% of what they cover$/);
    // Packed together (uv-pack.ts): one square, no overlap.
    const packed = glbStats(packUvs(bothBytes)!.bytes);
    expect(packed.uvShared).toBe(0);
    expect(uvVerdict(packed)).toMatchObject({ uvs: "ready", words: "Packed together: 2 parts in one square, no overlap" });
    // The same two parts, each of its own material (Tripo bakes each its own texture): ready as they are.
    const own = glbStats(glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5, uv: true }], ["lid", { w: 1, d: 1, h: 0.1, x: 0, y: 0, z: 1.05, uv: true }]]));
    expect(own.uvShared).toBe(0);
    expect(uvVerdict(own)).toMatchObject({ uvs: "ready", words: "Packed by material: 2 parts, 2 materials, no overlap" });
    expect(uvVerdict(own).detail).toMatch(/\nParts that share a material share one square; each material has a square of its own\.$/);
    const lapped = glbStats(glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5, uv: true }], ["lidOverlap", { w: 1, d: 1, h: 0.1, x: 0, y: 0, z: 1.05, uv: true }]]));
    expect(uvVerdict(lapped).words).toBe("Overlapping on lidOverlap (100%)");
  });

  it("a .glb that cannot be read, or has no surfaces, cannot be checked", () => {
    const work = path.join(dataDir, "unreadable");
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, "junk.glb"), Buffer.from("not a glb at all"));
    expect(texturingOf(work, "junk")).toMatchObject({ uvs: "unreadable", script: false, outside: null });
    expect(texturingOf(work, "junk")!.words).toMatch(/^Cannot be checked: /);
    expect(uvRefusal(work, "junk")).toMatch(/^Cascade cannot check the UVs of junk\.glb \(.+\), and it sends a model for texturing only with packed UVs\. Export it again as glTF Binary with Compression off\.$/);
    fs.writeFileSync(path.join(work, "empty.glb"), glbOfBoxes([]));
    expect(texturingOf(work, "empty")).toMatchObject({ uvs: "unreadable", words: "The .glb has no surfaces to paint" });
    expect(texturingOf(work, "none")).toBeNull();
  });

  it("a picture kept outside the model is read only from beside it: another folder, a drive, a network path or a link is never opened (2026-12-08, found by review)", () => {
    const root = path.join(dataDir, "uris");
    const work = path.join(root, "gallery");
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(root, "secret.png"), "outside");
    fs.writeFileSync(path.join(work, "skin.png"), "beside");
    const away = ["../secret.png", "..%2Fsecret.png", path.join(root, "secret.png"), "\\\\server\\share\\secret.png", "file:///C:/secret.png", "https://example.com/secret.png"];
    // The cube with these pictures: the glb's JSON chunk rewritten.
    const glb = texturedCubeGlb();
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString("utf8"));
    json.images = ["skin.png", ...away].map((uri) => ({ uri }));
    let text = Buffer.from(JSON.stringify(json));
    text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
    const bin = glb.subarray(20 + jsonLength);
    const head = Buffer.alloc(20);
    head.write("glTF", 0, "latin1");
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(20 + text.length + bin.length, 8);
    head.writeUInt32LE(text.length, 12);
    head.writeUInt32LE(0x4e4f534a, 16);
    const stats = glbStats(Buffer.concat([head, text, bin]), work);
    expect(stats.images).toBe(7);
    // Each refused, as decoded ("..%2F" is "../"); none read.
    expect(stats.missing).toEqual([...new Set(away.map((u) => decodeURIComponent(u)))]);
  });
});

describe("a .glb changed outside Cascade", () => {
  it("is told by the hash its script recorded, and the program that wrote it is named; an older script goes by the times", () => {
    const work = path.join(dataDir, "outside");
    fs.mkdirSync(work, { recursive: true });
    const mine = glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5 }]]);
    fs.writeFileSync(path.join(work, "box.glb"), mine);
    fs.writeFileSync(path.join(work, "box.forma"), scriptText({ stem: "box", files: ["box.glb"], blocks: ["part body box 1 1 1 at 0 0 0.5"], unsure: false, partial: false, at: new Date(), glbSha: sha(mine) }));
    expect(scriptGlbSha(fs.readFileSync(path.join(work, "box.forma"), "utf8"))).toBe(sha(mine));
    expect(glbAgainstScript(work, "box")).toEqual({ script: true, outside: null });
    // Blender exported over it.
    const blender = texturedCubeGlb();
    const json = JSON.parse(blender.subarray(20, 20 + blender.readUInt32LE(12)).toString("utf8"));
    expect(json.asset.generator).toBe("cascade test fixture");
    fs.writeFileSync(path.join(work, "box.glb"), blender);
    expect(glbAgainstScript(work, "box")).toEqual({ script: true, outside: { by: "cascade test fixture" } });
    // Packed there, it may go for texturing; Add UVs is not offered (it would rebuild from the script).
    expect(texturingOf(work, "box")).toMatchObject({ uvs: "ready", script: true, outside: { by: "cascade test fixture" } });
    expect(uvRefusal(work, "box")).toBeNull();
    // A script saved before 2026-12-08 records no hash: a .glb written more than 2 s after it was changed after.
    fs.writeFileSync(path.join(work, "old.glb"), mine);
    fs.writeFileSync(path.join(work, "old.forma"), "#: old: the Forma-Pipe script of old.glb\n\npart body box 1 1 1 at 0 0 0.5\n");
    const t = Date.now() / 1000;
    fs.utimesSync(path.join(work, "old.forma"), t - 60, t - 60);
    fs.utimesSync(path.join(work, "old.glb"), t - 59, t - 59);
    expect(glbAgainstScript(work, "old").outside).toBeNull();
    fs.utimesSync(path.join(work, "old.glb"), t, t);
    expect(glbAgainstScript(work, "old").outside).toEqual({ by: "cascade 3d stand-in" });
    expect(glbAgainstScript(work, "nothing")).toEqual({ script: false, outside: null });
  });

  it("a Forma eval that writes the model records its .glb's hash in the script", async () => {
    const { session, work } = await suite();
    replies = [{ calls: [{ name: "forma__tx", args: { action: "reset" } }, { name: "forma__eval", args: { code: DUMMY, out: ["dummy.glb"], scene: true } }] }, { text: "A dummy." }];
    await session.send(P, "A dummy.");
    const text = fs.readFileSync(path.join(work, "dummy.forma"), "utf8");
    expect(text).toContain(`#: Written with dummy.glb (sha256 ${sha(fs.readFileSync(path.join(work, "dummy.glb")))}): a dummy.glb that no longer matches was changed outside Cascade.`);
    expect(glbAgainstScript(work, "dummy").outside).toBeNull();
    // The chat's other tools: the script read back warns, and no loop is set up for it.
    fs.writeFileSync(path.join(work, "dummy.glb"), texturedCubeGlb());
    replies = [{ calls: [{ name: "model3d_read_script", args: { name: "dummy" } }] }, { text: "Noted." }];
    await session.send(P, "Change the head.");
    const result = requests.at(-1)!.messages.filter((m) => m.role === "tool").at(-1)!.content as string;
    expect(result.startsWith("WARNING: dummy.glb was changed outside Cascade (written by cascade test fixture) after its Forma script was saved, so rebuilding it from the script would undo that change. Do not rebuild it from this script")).toBe(true);
    expect(result).toContain(DUMMY.split("\n")[0]);
  }, 30_000);

  it("a script saved without its .glb (an .obj of that name) keeps the .glb's mark: carried, recorded, or the script kept (2026-12-08, found by review)", async () => {
    const { work } = await suite();
    const logs: string[] = [];
    const scene = createSceneScript();
    scene.evaluated("part body box 1 1 1 at 0 0 0.5", true, "OK");
    const exportTool = scripted({ definition: { type: "function", function: { name: "forma__export", description: "", parameters: {} } }, requiresApproval: false, run: async () => "OK wrote it" }, "export", scene, (l) => logs.push(l));
    const exportObj = (stem: string) => exportTool.run({ path: path.join(work, `${stem}.obj`), scene: true }, work);
    const mine = texturedCubeGlb({ uvs: "none" });
    // Its script recorded the .glb's hash: the new script carries it, so a .glb changed later is still told.
    fs.writeFileSync(path.join(work, "box.glb"), mine);
    fs.writeFileSync(path.join(work, "box.forma"), scriptText({ stem: "box", files: ["box.glb"], blocks: ["a"], unsure: false, partial: false, at: new Date(), glbSha: sha(mine) }));
    await exportObj("box");
    expect(scriptGlbSha(fs.readFileSync(path.join(work, "box.forma"), "utf8"))).toBe(sha(mine));
    expect(fs.readFileSync(path.join(work, "box.forma"), "utf8")).toContain("part body box");
    // Changed outside Cascade (Blender): the script is kept as it was, and the .glb is still told.
    fs.writeFileSync(path.join(work, "box.glb"), texturedCubeGlb());
    const kept = fs.readFileSync(path.join(work, "box.forma"), "utf8");
    scene.evaluated("part lid box 1 1 0.1 at 0 0 1.05", true, "OK");
    await exportObj("box");
    expect(fs.readFileSync(path.join(work, "box.forma"), "utf8")).toBe(kept);
    expect(glbAgainstScript(work, "box").outside).not.toBeNull();
    expect(logs).toEqual(["[model3d] kept box.forma as it was: box.glb was changed outside Cascade, and a new script would hide that"]);
    // An older script (no hash) of a .glb still its: the .glb's hash is recorded now.
    fs.writeFileSync(path.join(work, "old.glb"), mine);
    fs.writeFileSync(path.join(work, "old.forma"), "#: old: the Forma-Pipe script of old.glb\n\npart body box 1 1 1 at 0 0 0.5\n");
    await exportObj("old");
    expect(scriptGlbSha(fs.readFileSync(path.join(work, "old.forma"), "utf8"))).toBe(sha(mine));
    // Written whole: nothing half-written is left beside them.
    expect(fs.readdirSync(work).filter((f) => f.endsWith(".part"))).toEqual([]);
  });
});

describe("Add UVs (2026-12-08)", () => {
  it("from the panel: rebuilt from its script, unwrapped, checked, then the gallery's .glb and script replaced; the suite's bar shows it", async () => {
    const s = await suite({ code: DUMMY });
    const before = glbStats(fs.readFileSync(s.glb));
    const scriptBefore = fs.readFileSync(s.forma, "utf8");
    expect(texturingOf(s.work, "dummy")).toMatchObject({ uvs: "none", script: true, outside: null });
    const t = await s.session.addUvs(P, "dummy");
    expect(t).toMatchObject({ uvs: "ready", words: "Packed together: 2 parts in one square, no overlap", script: true, outside: null });
    // The calls: the scene emptied, the script in one eval, an export to compare, the unwrap, an export to check; the
    // scene emptied again (the chat did not build what it held: 2026-12-08, found by review).
    expect(calls().map((c) => c.name)).toEqual(["tx", "eval", "export", "eval", "export", "tx"]);
    expect(s.session.sceneOf()).toBeNull();
    expect(calls()[1]!.args.code).toBe(scriptBefore);
    expect(calls()[3]!.args.code).toBe("body = body | unwrap(angle=45, margin=0.01)\nhead = head | unwrap(angle=45, margin=0.01)");
    for (const c of [calls()[2]!, calls()[4]!]) {
      expect(c.args).toMatchObject({ scene: true });
      expect(path.dirname(String(c.args.path))).toBe(path.join(s.store.scratch, "uvs"));
    }
    // The checks' files are gone; nothing else landed in the gallery.
    expect(fs.readdirSync(path.join(s.store.scratch, "uvs"))).toEqual([]);
    expect(fs.readdirSync(s.work).sort()).toEqual(["dummy.forma", "dummy.glb"]);
    // The same model, with UVs.
    const after = glbStats(fs.readFileSync(s.glb));
    expect(after.parts.map((p) => [p.name, p.triangles, p.bounds, p.materials])).toEqual(before.parts.map((p) => [p.name, p.triangles, p.bounds, p.materials]));
    expect(after.parts.every((p) => p.uv.mapped === p.uv.triangles && p.uv.overlap === 0)).toBe(true);
    expect(after.uvShared).toBe(0);
    // The script builds it, and records it, with the pack that follows Forma's export.
    const script = fs.readFileSync(s.forma, "utf8");
    expect(script).toContain("#: --- evaluation 2 of 2 ---\nbody = body | unwrap(angle=45, margin=0.01)");
    expect(script).toContain("#: Rebuild: forma-3d eval --scene --out dummy.glb dummy.forma, then Cascade's UV pack");
    expect(scriptUvPack(script)).toBe(true);
    expect(scriptGlbSha(script)).toBe(sha(fs.readFileSync(s.glb)));
    expect(glbAgainstScript(s.work, "dummy").outside).toBeNull();
    // Busy meanwhile, its bar with what it does, then free; the gallery told.
    expect(s.events.filter((e) => e.type === "busy")).toEqual([{ type: "busy", busy: true, owner: { productionId: P, productionName: "Test film" } }, { type: "busy", busy: false, owner: null }]);
    const bars = s.events.flatMap((e) => (e.type === "external" ? [e.external] : []));
    expect(bars.map((b) => b && [b.from, b.mode, b.line])).toEqual([["Add UVs · dummy", "forma", "Starting Forma"], ["Add UVs · dummy", "forma", "Rebuilding dummy from its script"], ["Add UVs · dummy", "forma", "Adding UVs to dummy"], ["Add UVs · dummy", "forma", "Packing dummy's UVs"], null]);
    expect(s.events.some((e) => e.type === "models")).toBe(true);
    expect(s.session.isBusy()).toBe(false);
    // Packed now: nothing more to do.
    await expect(s.session.addUvs(P, "dummy")).rejects.toThrow("dummy.glb already has packed UVs (packed together: 2 parts in one square, no overlap): it can be textured as it is.");
    // The chat's next message is told the scene is empty (not that its own evaluations built it).
    replies = [{ text: "Hello." }];
    await s.session.send(P, "Hi.");
    const told = requests.at(-1)!.messages.filter((m) => m.role === "user").at(-1)!.content as string;
    expect(String(told)).toContain("The 3D scene of forma is empty: to change a model of the gallery, rebuild it from its script first.");
  }, 30_000);

  it("a model whose parts each have their own material: unwrapped, nothing packed, each part keeps the whole square", async () => {
    const own = ["part body box 0.4 0.3 0.6 at 0 0 0.3 color 0.8 0.6 0.4", "part head box 0.2 0.2 0.2 at 0 0 0.7 color 0.9 0.9 0.9"].join("\n");
    const s = await suite({ code: own });
    const t = await s.session.addUvs(P, "dummy");
    expect(t).toMatchObject({ uvs: "ready", words: "Packed by material: 2 parts, 2 materials, no overlap" });
    const after = glbStats(fs.readFileSync(s.glb));
    expect(after.parts.map((p) => [p.name, p.materials, Math.round(p.uv.coverage * 100)])).toEqual([
      ["body", ["body-material"], 90],
      ["head", ["head-material"], 90],
    ]);
    const script = fs.readFileSync(s.forma, "utf8");
    expect(scriptUvPack(script)).toBe(false);
    expect(script).not.toContain("Cascade's UV pack");
  }, 30_000);

  it("its picture: touched when it showed the model, so it does not read as stale; one already stale stays so, to be drawn again (2026-12-08, found by review)", async () => {
    for (const [behind, staleAfter] of [
      [0, false],
      [10 * 60_000, true],
    ] as const) {
      const s = await suite({ code: DUMMY });
      const png = path.join(s.work, "dummy.png");
      fs.writeFileSync(png, "picture");
      const at = new Date(fs.statSync(s.glb).mtimeMs - behind);
      fs.utimesSync(png, at, at);
      await s.session.addUvs(P, "dummy");
      expect(fs.statSync(s.glb).mtimeMs - fs.statSync(png).mtimeMs > PICTURE_STALE_MS).toBe(staleAfter);
    }
  }, 60_000);

  it("refused before Forma is called: no such model, no script, changed outside Cascade, a bad name; the suite stays free", async () => {
    const s = await suite({ code: DUMMY });
    await expect(s.session.addUvs(P, "ghost")).rejects.toThrow('There is no model "ghost.glb" in the gallery.');
    await expect(s.session.addUvs(P, "../dummy")).rejects.toThrow();
    fs.writeFileSync(path.join(s.work, "bare.glb"), texturedCubeGlb({ uvs: "none" }));
    await expect(s.session.addUvs(P, "bare")).rejects.toThrow("bare has no Forma script (bare.forma), so Cascade cannot add UVs to it. The user packs them by hand. In Blender: import bare.glb, select every part, press Tab for Edit Mode");
    fs.writeFileSync(s.glb, glbOfBoxes([["body", { w: 1, d: 1, h: 1, x: 0, y: 0, z: 0.5 }]]));
    await expect(s.session.addUvs(P, "dummy")).rejects.toThrow("dummy.glb was changed outside Cascade (written by cascade 3d stand-in) after its Forma script was saved, so rebuilding it from the script would undo that change. Its UVs are packed in that program instead, exported over dummy.glb.");
    expect(calls()).toEqual([]);
    expect(s.events.filter((e) => e.type === "busy")).toEqual([]);
  }, 30_000);

  it("a script that no longer builds its .glb, a part Forma cannot unwrap into packed UVs, a part name the unwrap cannot be written for: refused, the gallery as it was", async () => {
    // The script says one thing, the .glb (recorded with it) holds another: rebuilt, it does not match.
    const wrong = await suite({ code: DUMMY, script: DUMMY.replace("0.2 0.2 0.2", "0.25 0.2 0.2") });
    const bytes = fs.readFileSync(wrong.glb);
    const script = fs.readFileSync(wrong.forma, "utf8");
    await expect(wrong.session.addUvs(P, "dummy")).rejects.toThrow("dummy's script does not rebuild dummy.glb as it is (a part's shape, place or material differs), so Cascade does not replace it. Pack the UVs in Blender instead.");
    expect(fs.readFileSync(wrong.glb).equals(bytes)).toBe(true);
    expect(fs.readFileSync(wrong.forma, "utf8")).toBe(script);
    expect(wrong.session.isBusy()).toBe(false);

    // One part (nothing to pack together), its unwrap overlapping itself.
    const lapped = await suite({ stem: "lamp", code: "part baseOverlap box 0.3 0.3 0.05 at 0 0 0.025" });
    const lampBytes = fs.readFileSync(lapped.glb);
    await expect(lapped.session.addUvs(P, "lamp")).rejects.toThrow("Forma's unwrap of lamp is not packed (UVs: overlapping on baseOverlap (100%)): pack the UVs in Blender instead.");
    expect(fs.readFileSync(lapped.glb).equals(lampBytes)).toBe(true);
    expect(fs.readdirSync(path.join(lapped.store.scratch, "uvs"))).toEqual([]);

    const odd = await suite({ stem: "crate", code: "part crate-lid box 0.3 0.3 0.05 at 0 0 0.025" });
    await expect(odd.session.addUvs(P, "crate")).rejects.toThrow('The part "crate-lid" of crate is not a name Forma\'s unwrap can be written for.');
  }, 30_000);

  it("from the chat: model3d_add_uvs asks first (free, said so), then the next message's scene is the model with its UVs", async () => {
    const s = await suite({ code: DUMMY });
    replies = [{ calls: [{ name: "model3d_add_uvs", args: { name: "dummy.glb" } }] }, { text: "Ready for texturing." }];
    await s.session.send(P, "Get the dummy ready for texturing.");
    expect(requests[0]!.tools!.map((t) => t.function.name)).toContain("model3d_add_uvs");
    expect(s.asked.map((a) => [a.tool, a.summary, a.paid])).toEqual([["model3d_add_uvs", "Add UVs to dummy.glb with Forma (free)", undefined]]);
    expect(s.asked[0]!.detail).toContain("Only then does it replace dummy.glb and dummy.forma. Nothing is uploaded or spent. Forma's scene is emptied for it: afterwards it holds dummy with its UVs, not what it holds now.");
    const result = requests[1]!.messages.filter((m) => m.role === "tool").at(-1)!.content as string;
    expect(result).toBe("Added UVs to dummy.glb with Forma and packed them (packed together: 2 parts in one square, no overlap); its shape is unchanged. Its script dummy.forma now ends with the unwrap.");
    expect(texturingOf(s.work, "dummy")!.uvs).toBe("ready");
    // Refused before the user is asked: packed already.
    replies = [{ calls: [{ name: "model3d_add_uvs", args: { name: "dummy" } }] }, { text: "Already done." }];
    await s.session.send(P, "Again.");
    expect(s.asked).toHaveLength(1);
    const again = requests.at(-1)!.messages.filter((m) => m.role === "tool").at(-1)!.content as string;
    expect(again).toBe("ERROR: dummy.glb already has packed UVs (packed together: 2 parts in one square, no overlap): it can be textured as it is.");
    // The scene holds the model as the script now builds it (2 evaluations).
    const told = requests.at(-1)!.messages.filter((m) => m.role === "user").at(-1)!.content as string;
    expect(String(told)).toContain("The 3D scene of forma holds what 2 evaluations in this chat built.");
  }, 30_000);
});
