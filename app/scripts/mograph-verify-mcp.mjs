/**
 * Mograph Suite (in a production of the Production Assistant) with an MCP server, in the BUILT app (2026-12-06): an isolated profile, a local stand-in for
 * the model API, and a stand-in of the Blender MCP server over stdio (test/fixtures/mcp-standin.mjs). No real keys,
 * no network, no Blender. Drives the real UI with Playwright over CDP:
 *
 *   1. Settings > MCP Servers: the server connects; its "Mograph" switch is off, and ticking it is saved
 *   2. the server is "On demand" (as in the user's own profile): the assistant gets its tools once the message names it
 *   3. the first call asks in the app's approval window, over the Mograph tab; "Allow all Blender tools" covers the next
 *   4. the picture the server returns is shown on the tool's card, saved in the project's working folder, and sent to
 *      the model (which can see)
 *   5. the server exports a real .glb into the working folder; mograph_import_file adds it as a 3D model asset with
 *      its picture, as a drag-in would
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/mograph-verify-mcp.mjs [--app <dir with package.json + main>] [--out ../tasks/screenshots] [--port 9343]
 *
 * Output: <out>/<timestamp>-mograph-mcp/*.png and report.json. Exit 1 if a check fails or an error was logged.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as THREE from "three";
import { spawnCascade } from "./lib/launch.mjs";
import { composerBox, newVideo, typeIn } from "./mograph-verify-objects.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9343"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-mograph-mcp`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-mcp-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-mcp-scratch-"));
fs.mkdirSync(outDir, { recursive: true });
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const checks = [];
const problems = [];
const shots = [];
const processOutput = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- a real 3D model, as Blender's glTF exporter writes one: an orange box in one .glb ---------- */
function writeGlb(file) {
  const box = new THREE.BoxGeometry(30, 30, 30);
  const arrays = [box.attributes.position.array, box.attributes.normal.array, new Uint32Array(box.index.array)];
  const parts = arrays.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  let size = 0;
  const bufferViews = parts.map((b) => ({ buffer: 0, byteOffset: (size += b.length) - b.length, byteLength: b.length }));
  const json = {
    asset: { version: "2.0", generator: "Khronos glTF Blender I/O (stand-in)" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Logo", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0.4, 0, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: size }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-15, -15, -15], max: [15, 15, 15] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: 36, type: "SCALAR" },
    ],
  };
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const jsonChunk = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const binChunk = pad(Buffer.concat(parts), 0);
  const head = (len, type) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(len, 0);
    h.writeUInt32LE(type, 4);
    return h;
  };
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  fs.writeFileSync(file, Buffer.concat([header, head(jsonChunk.length, 0x4e4f534a), jsonChunk, head(binChunk.length, 0x004e4942), binChunk]));
}
const glb = path.join(scratch, "logo-source.glb");
writeGlb(glb);

/* ---------- the stand-in model: what an agent with Blender does for "model a logo and add it" ---------- */
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
function turnOf(body) {
  const messages = body?.messages ?? [];
  let start = -1;
  messages.forEach((m, i) => {
    if (m.role === "user" && !blocksOf(m).some((b) => b.type === "tool_result")) start = i;
  });
  const after = messages.slice(start + 1).filter((m) => m.role === "user").flatMap(blocksOf);
  const results = after.filter((b) => b.type === "tool_result");
  return {
    text: start >= 0 ? blocksOf(messages[start]).filter((b) => b.type === "text").map((b) => b.text).join("\n") : "",
    results: results.map(resultText),
    images: after.filter((b) => b.type === "image").length + results.reduce((n, b) => n + (Array.isArray(b.content) ? b.content.filter((c) => c.type === "image").length : 0), 0),
  };
}
const use = (name, input) => ({ type: "tool_use", id: `toolu_${rand(6)}`, name, input });
const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
const seen = [];
const ASK = "Use Blender to model our logo as a 3D box, and put it in the video.";
function respond(body) {
  const turn = turnOf(body);
  if (!turn.text.startsWith(ASK)) return { blocks: [{ type: "text", text: "(stand-in: no script for this request)" }], usage: usage(10, 5) };
  seen.push({ tools: (body.tools ?? []).map((t) => t.name), system: systemOf(body), turn });
  const work = /Working folder \(for files from other programs, added with mograph_import_file\): (.+)/.exec(turn.text)?.[1]?.trim();
  if (turn.results.length === 0) return { blocks: [use("Blender__look", {})], usage: usage(900, 20) };
  if (turn.results.length === 1) return { blocks: [use("Blender__export_glb", { filepath: path.join(work ?? "missing-working-folder", "logo.glb") })], usage: usage(1000, 30) };
  if (turn.results.length === 2) return { blocks: [use("mograph_import_file", { path: "logo.glb" })], usage: usage(1100, 20) };
  return { blocks: [{ type: "text", text: "The logo is in the assets as assets/logo.glb." }], usage: usage(1200, 20) };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- the profile: one MCP server, "On demand" as in the user's own; not yet switched on for Mograph ---------- */
const callLog = path.join(scratch, "blender-calls.jsonl");
const standin = path.resolve(appDir, "test/fixtures/mcp-standin.mjs");
fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ mcpServers: { Blender: { command: process.execPath, args: [standin], env: { CALL_LOG: callLog, STANDIN_GLB: glb } } } }, null, 2));
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ mcpOnDemand: ["Blender"] }));

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [offline, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(d));
  child.stderr.on("data", (d) => processOutput.push(d));
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);
  return { child, browser, page };
}
async function quit({ child, browser, page }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  try { await page.evaluate(() => window.close()); } catch { /* already gone */ }
  const how = await Promise.race([exited, sleep(10_000).then(() => "timeout")]);
  try { await browser.close(); } catch { /* ignore */ }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
}
async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}
const blenderCalls = () => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).name) : []);

let run;
try {
  run = await launch();
  const { page } = run;

  /* ---------- the key, as a user adds it ---------- */
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const railButton = (label) => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
  const openSection = async (label) => {
    if (!(await railButton(label).count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
    await railButton(label).first().click({ timeout: 5000 });
  };
  await openSection("Providers");
  const providers = page.locator("#settings-panel-providers");
  await providers.locator("select").first().selectOption("anthropic");
  await providers.locator('input[type="password"]').fill(KEY);
  await providers.getByRole("button", { name: "Save", exact: true }).click();
  await providers.locator(".test-result.ok").waitFor({ timeout: 30_000 });

  /* ---------- 1. Settings > MCP Servers: the Mograph switch ---------- */
  await openSection("MCP Servers");
  const row = page.locator(".mcp-server", { has: page.locator(".mcp-server-name", { hasText: /^Blender$/ }) });
  await row.locator(".mcp-mograph input").waitFor({ timeout: 30_000 }); // shown once the server has connected
  const before = await row.locator(".mcp-mograph input").isChecked();
  await row.locator(".mcp-mograph input").check();
  await sleep(500);
  const saved = await page.evaluate(() => window.cascade.getMcpMograph());
  await shot(page, "01-settings-mograph-switch");
  check("1", "a connected server has a Mograph switch, off at first; ticking it is saved", before === false && JSON.stringify(saved) === '["Blender"]' && (await row.locator(".mcp-on-demand input").isChecked()), `before: ${before}; saved: ${JSON.stringify(saved)}; on demand still ticked`);
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  /* ---------- 2-5. Mograph Suite uses Blender: in a production of the Production Assistant, made before it first opens ---------- */
  const production = await page.evaluate(async (f) => (await window.cascade.createProduction("Verify MCP", f)).meta, path.join(scratch, "productions", "Verify MCP"));
  await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
  await page.locator(".prod-card-open", { hasText: "Verify MCP" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-start"]').waitFor({ timeout: 15_000 });
  const pid = await newVideo(page, "Logo"); // (a production starts with no video: Start empty, named)
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  await sleep(800);
  await typeIn(page, composerBox(page), ASK);
  await page.locator(".mg-composer .send").click();

  // 3. The approval window, over the Mograph tab.
  const modal = page.locator(".modal", { has: page.locator(".approval-detail") });
  await modal.waitFor({ timeout: 30_000 });
  const asked = (await modal.locator("h3").textContent())?.trim();
  await shot(page, "02-approval-over-mograph");
  await modal.getByRole("button", { name: "Allow all Blender tools this session" }).click();
  await page.locator('[data-testid="mograph-cost"]').waitFor({ timeout: 60_000 });
  await page.locator(".mg-composer .send").waitFor({ timeout: 30_000 });
  await sleep(1000);
  const modalsLater = await page.locator(".approval-detail").count();
  check("3", "the first Blender call asks in the approval window over the Mograph tab; 'Allow all Blender tools' covers the export", asked === "Cascade wants to: Blender: look" && modalsLater === 0 && JSON.stringify(blenderCalls()) === '["look","export_glb"]', `asked: ${asked}; calls that reached the server: ${blenderCalls().join(", ")}`);

  // 2. On demand: named in the message, the tools were there from its first request.
  const first = seen[0];
  check("2", "an 'On demand' server named in the message: its tools and mograph_import_file are in the request, and the instructions say how its files reach the video", !!first && ["Blender__look", "Blender__export_glb", "Blender__get_scene_info", "mograph_import_file"].every((n) => first.tools.includes(n)) && first.system.includes("MCP servers: Blender (only once the user asks for it by name)") && first.system.includes("- Blender: Activated only on request"), first ? `${first.tools.filter((n) => n.includes("__") || n === "mograph_import_file").join(", ")}` : "no request was seen");

  // 4. The picture: on the card, in the working folder, sent to the model.
  // The video's working folder: <production>/mograph/<its folder>/work.
  const work = path.join(production.folder, "mograph", JSON.parse(fs.readFileSync(path.join(userData, "mograph-videos", `${pid}.json`), "utf8")).folder, "work");
  const savedPictures = fs.existsSync(path.join(work, "cascade-images")) ? fs.readdirSync(path.join(work, "cascade-images")) : [];
  const cardPictures = await page.locator(".mg-chat .tool-images img").evaluateAll((l) => l.filter((i) => i.complete && i.naturalWidth > 0).map((i) => `${i.naturalWidth}x${i.naturalHeight}`));
  await shot(page, "03-chat-with-blender-picture");
  check("4", "the picture Blender returned is on the tool's card, saved in the project's working folder, and sent to the model", savedPictures.length === 1 && cardPictures.length >= 1 && (seen[1]?.turn.images ?? 0) >= 1, `saved: ${savedPictures.join(", ")}; on the card: ${cardPictures.join(", ")}; pictures in the next request: ${seen[1]?.turn.images ?? 0}`);

  // 5. The export, imported as a 3D model with its picture.
  const assets = (await page.evaluate((id) => window.cascade.openMograph(id), pid)).assets;
  const model = assets.find((a) => a.rel === "assets/logo.glb");
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  const tile = page.locator('.mg-asset[data-asset="assets/logo.glb"]');
  await tile.waitFor({ timeout: 15_000 });
  const tilePicture = await tile.locator("img").first().evaluate((i) => (i.complete && i.naturalWidth > 0 ? `${i.naturalWidth}x${i.naturalHeight}` : null)).catch(() => null);
  await shot(page, "04-assets-with-blender-model");
  const importResult = seen[3]?.turn.results[2] ?? "";
  check("5", "Blender's .glb export in the working folder is added with mograph_import_file as a 3D model with its picture", model?.kind === "model" && !!tilePicture && fs.existsSync(path.join(work, "logo.glb")) && importResult.startsWith("Added to the assets:"), `${model?.rel} (${model?.kind}); picture ${tilePicture}; tool result: ${importResult.split("\n")[0]}`);
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();
} catch (e) {
  check("run", "the run finished", false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  if (run) await quit(run);
  await stub.close?.();
}

const mainLog = [userData, path.join(userData, "logs")].map((d) => path.join(d, "main.log")).find((f) => fs.existsSync(f));
const report = { at: new Date().toISOString(), app: launchDir, checks, problems, shots, mainLog: mainLog ? fs.readFileSync(mainLog, "utf8").split("\n").filter((l) => /mograph|mcp|error/i.test(l)).slice(-60) : [] };
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
for (const p of problems) console.log(`PROBLEM  ${p}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed${problems.length ? `, ${problems.length} problems logged` : ""}. Report: ${path.join(outDir, "report.json")}`);
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true });
process.exit(failed || problems.length ? 1 : 0);
