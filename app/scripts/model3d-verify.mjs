/**
 * The 3D Assistant (beta) in the BUILT app with the REAL Forma MCP server (2026-12-06): an isolated profile, a local
 * stand-in for the model API (no key, no network), and forma-3d's own forma-mcp over stdio, as installed for the
 * evaluation (npm install --ignore-scripts --prefix %LOCALAPPDATA%\forma-3d forma-3d@0.4.5). Drives the real UI with
 * Playwright over CDP:
 *
 *   1. Settings > MCP Servers: forma connects; its "3D" switch is off, and ticking it is saved
 *   2. the "3D Assistant (beta)" tab sits with the other three, with the same tab look; forma shows as connected
 *   3. the first Forma call asks in the app's approval window, with the real paths in the working folder
 *   4. Forma models a valve: a real .glb and .png land in the working folder, the gallery shows the picture, the model
 *      (which can see) gets it, and the detail view opens
 *   5. a strict eval that would leave nothing is rolled back: the model is told, no file is written
 *   6. a path outside the working folder is refused before the user is asked, and no file appears there
 *   7. the request ends with its cost line
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/model3d-verify.mjs [--app <dir>] [--out ../tasks/screenshots] [--port 9345] [--forma <forma-mcp.mjs>]
 *
 * Output: <out>/<timestamp>-model3d/*.png and report.json. Exit 1 if a check fails or an error was logged; exit 2 when
 * there is no build or no Forma.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9345"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const formaMcp = path.resolve(arg("--forma", path.join(process.env.LOCALAPPDATA ?? os.homedir(), "forma-3d", "node_modules", "forma-3d", "bin", "forma-mcp.mjs")));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-model3d`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}
if (!fs.existsSync(formaMcp)) {
  console.error(`Forma's MCP server is not at ${formaMcp}: install forma-3d (see docs/forma-evaluation.md) or pass --forma.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-model3d-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-model3d-scratch-"));
fs.mkdirSync(outDir, { recursive: true });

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

/* ---------- the stand-in model: what an agent with Forma does for "model a valve" ---------- */
const VALVE = [
  'units("mm")',
  "pipe = cyl(40, 300, axis=x) | add(cyl(70, 16, axis=x), at=[(-142, 0, 0), (142, 0, 0)]) | add(cyl(55, 120, z0=-60)) | mat(\"iron\", color=(0.4, 0.25, 0.16), metallic=0.5, roughness=0.9)",
  "stem = cyl(10, 110, z0=55)",
  "wheel = torus(110, 12, at=(0, 0, 160)) | add(cyl(7, 110, axis=x) | move(55, 0, 160) | radial(4)) | add(cyl(22, 30, at=(0, 0, 160))) | mat(\"red\", color=(0.55, 0.08, 0.06), roughness=0.6)",
].join("\n");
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
const ASK = "Model a small metro valve wheel on a pipe section.";
function respond(body) {
  const turn = turnOf(body);
  if (!turn.text.includes(ASK)) return { blocks: [{ type: "text", text: "(stand-in: no script for this request)" }], usage: usage(10, 5) };
  seen.push({ tools: (body.tools ?? []).map((t) => t.name), system: systemOf(body), turn });
  const n = turn.results.length;
  if (n === 0) return { blocks: [use("forma__eval", { code: VALVE, out: ["test-valve.glb", "test-valve.png"], scene: true, view: "iso", size: 512 })], usage: usage(4000, 400) };
  if (n === 1) return { blocks: [use("forma__inspect", { lint: true })], usage: usage(5000, 30) };
  // A deliberate bad input: a cut that leaves nothing. Strict mode must roll it back.
  if (n === 2) return { blocks: [use("forma__eval", { code: "bad = box(10, 10, 10) | cut(box(20, 20, 20))", out: ["bad.glb"] })], usage: usage(5200, 40) };
  if (n === 3) return { blocks: [use("forma__export", { path: "../escape.glb", scene: true })], usage: usage(5300, 30) };
  return { blocks: [{ type: "text", text: "A valve wheel on a pipe, 0.30 m long and 0.29 m high: test-valve.glb with test-valve.png." }], usage: usage(5400, 40) };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- the profile: forma as the user has it ("On demand" in Chat), not yet ticked "3D" ---------- */
fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [formaMcp] } } }, null, 2));
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ mcpOnDemand: ["forma"] }));
const work = path.join(userData, "model3d", "work");

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawn(electronPath, [offline, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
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
const pictureSize = (loc) => loc.evaluate((i) => (i.complete && i.naturalWidth > 0 ? `${i.naturalWidth}x${i.naturalHeight}` : null)).catch(() => null);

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

  /* ---------- 1. Settings > MCP Servers: the 3D switch ---------- */
  await openSection("MCP Servers");
  const row = page.locator(".mcp-server", { has: page.locator(".mcp-server-name", { hasText: /^forma$/ }) });
  await row.locator(".mcp-model3d input").waitFor({ timeout: 30_000 }); // shown once the server has connected
  const status = (await row.textContent())?.replace(/\s+/g, " ").trim();
  const before = await row.locator(".mcp-model3d input").isChecked();
  await row.locator(".mcp-model3d input").check();
  await sleep(500);
  const saved = await page.evaluate(() => window.cascade.getMcpModel3d());
  await shot(page, "01-settings-3d-switch");
  check("1", "the real Forma server connects; its 3D switch is off at first, and ticking it is saved (On demand stays as it was)", before === false && JSON.stringify(saved) === '["forma"]' && (await row.locator(".mcp-on-demand input").isChecked()), `row: ${status}; saved: ${JSON.stringify(saved)}`);
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  /* ---------- 2. the tab ---------- */
  const tabs = await page.locator('[role="tab"].view-tab').allTextContents();
  const tab = page.getByRole("tab", { name: "3D Assistant (beta)", exact: true }).first();
  await tab.click();
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
  await page.locator('[data-testid="model3d-servers"]', { hasText: "forma · 4 tools" }).waitFor({ timeout: 15_000 });
  const look = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[role="tab"].view-tab')];
    const style = (el) => { const s = getComputedStyle(el); return [s.fontSize, s.fontWeight, s.borderTopLeftRadius, s.paddingTop, s.height].join("/"); };
    const active = all.find((t) => t.getAttribute("aria-selected") === "true");
    return { styles: all.map(style), active: active?.textContent?.trim() ?? null, setup: !!document.querySelector('[data-testid="model3d-setup"]') };
  });
  await shot(page, "02-tab-empty");
  const sameLook = new Set(look.styles.map((s) => s.split("/").slice(0, 3).join("/"))).size === 1;
  check("2", "the 3D Assistant (beta) tab sits with the other three, looks like them, opens, and shows Forma connected", JSON.stringify(tabs.map((t) => t.trim())) === JSON.stringify(["Chat", "Production Assistant", "Mograph Assistant (beta)", "3D Assistant (beta)"]) && look.active === "3D Assistant (beta)" && sameLook && !look.setup, `tabs: ${tabs.join(" | ")}; same look: ${sameLook} (${look.styles[3]}); active: ${look.active}`);

  /* ---------- 3-7. the assistant uses Forma ---------- */
  await page.locator(".m3-composer textarea").fill(ASK);
  await page.locator(".m3-composer .send").click();
  const modal = page.locator(".modal", { has: page.locator(".approval-detail") });
  await modal.waitFor({ timeout: 30_000 });
  const asked = (await modal.locator("h3").textContent())?.trim();
  const detail = (await modal.locator(".approval-detail").textContent()) ?? "";
  await shot(page, "03-approval");
  await modal.getByRole("button", { name: "Allow all forma tools this session" }).click();
  await page.locator('[data-testid="model3d-cost"]').waitFor({ timeout: 120_000 });
  await page.locator(".m3-composer .send").waitFor({ timeout: 30_000 });
  await sleep(1000);
  const modalsLater = await page.locator(".approval-detail").count();
  const glbJson = JSON.stringify(path.join(work, "test-valve.glb")).slice(1, -1);
  check("3", "the first Forma call asks in the approval window, showing the real path in the 3D working folder; 'Allow all forma tools' covers the rest", asked === "Cascade wants to: forma: eval" && detail.includes(glbJson) && modalsLater === 0, `asked: ${asked}; path shown: ${detail.includes(glbJson)}`);

  // 4. The model: real files, the gallery, the picture seen by the model, the detail view.
  const files = fs.existsSync(work) ? fs.readdirSync(work).sort() : [];
  const glbHead = files.includes("test-valve.glb") ? fs.readFileSync(path.join(work, "test-valve.glb")).subarray(0, 4).toString("latin1") : "";
  const card = page.locator('.m3-card[data-stem="test-valve"]');
  await card.waitFor({ timeout: 15_000 });
  const cardPicture = await pictureSize(card.locator("img"));
  await card.click();
  await page.locator('[data-testid="model3d-detail"] img').waitFor({ timeout: 10_000 });
  const detailPicture = await pictureSize(page.locator('[data-testid="model3d-detail"] img'));
  const firstResult = seen[1]?.turn.results[0] ?? "";
  await shot(page, "04-gallery-detail");
  check("4", "Forma wrote a real .glb and .png into the working folder; the gallery and its detail view show the picture; the model got it", JSON.stringify(files) === '["test-valve.glb","test-valve.png"]' && glbHead === "glTF" && !!cardPicture && !!detailPicture && (seen[1]?.turn.images ?? 0) >= 1 && /WT=ok/.test(firstResult), `files: ${files.join(", ")}; glb magic: ${glbHead}; card ${cardPicture}, detail ${detailPicture}; pictures to the model: ${seen[1]?.turn.images ?? 0}; result: ${firstResult.split("\n")[0]}`);

  // 5. The bad input.
  const bad = seen[3]?.turn;
  check("5", "a cut that leaves nothing is rolled back by strict eval: the model is told it failed, and nothing is written", !!bad && /^ERROR:/.test(bad.results[2]) && /empty result/.test(bad.results[2]) && /auto-rolled back/.test(bad.results[2]) && !fs.existsSync(path.join(work, "bad.glb")), bad ? bad.results[2].split("\n")[0] : "no request was seen");

  // 6. The way out.
  const out = seen[4]?.turn;
  check("6", "a path outside the working folder is refused before anyone is asked, and nothing is written there", !!out && /outside the 3D working folder/.test(out.results[3]) && !fs.existsSync(path.join(userData, "model3d", "escape.glb")), out ? out.results[3].split("\n")[0] : "no request was seen");

  // 7. The cost.
  const cost = (await page.locator('[data-testid="model3d-cost"]').textContent())?.trim() ?? "";
  const first = seen[0];
  await page.locator('[data-testid="model3d-detail"] button', { hasText: "Close" }).click();
  await shot(page, "05-after-run");
  check("7", "the request ends with its cost line; the first request had the four Forma tools and the 3d:forma skill", /^Last request: \$\d/.test(cost) && /model calls/.test(cost) && /4 tool calls/.test(cost) && !!first && ["forma__eval", "forma__inspect", "forma__tx", "forma__export"].every((n) => first.tools.includes(n)) && first.system.includes("# 3D props with Forma"), `${cost}; tools: ${first?.tools.filter((n) => n.startsWith("forma__")).join(", ")}`);

  // The narrowest window the app allows: the four tabs still fit on one line.
  await page.setViewportSize({ width: 720, height: 720 });
  await sleep(500);
  const rows = await page.evaluate(() => new Set([...document.querySelectorAll('[role="tab"].view-tab')].map((t) => Math.round(t.getBoundingClientRect().top))).size);
  await shot(page, "06-narrow");
  check("8", "at 720 px wide the four tabs stay on one row", rows === 1, `rows: ${rows}`);
} catch (e) {
  check("run", "the run finished", false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  if (run) await quit(run);
  await stub.close?.();
}

const mainLog = [userData, path.join(userData, "logs")].map((d) => path.join(d, "main.log")).find((f) => fs.existsSync(f));
const report = { at: new Date().toISOString(), app: launchDir, forma: formaMcp, checks, problems, shots, mainLog: mainLog ? fs.readFileSync(mainLog, "utf8").split("\n").filter((l) => /model3d|mcp|forma|error/i.test(l)).slice(-60) : [] };
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
for (const p of problems) console.log(`PROBLEM  ${p}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed${problems.length ? `, ${problems.length} problems logged` : ""}. Report: ${path.join(outDir, "report.json")}`);
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true });
process.exit(failed || problems.length ? 1 : 0);
