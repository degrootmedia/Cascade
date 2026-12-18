/**
 * Live check of 3D Suite (beta) on the REAL profile (2026-12-06, the Forma evaluation): the user's own model
 * and the Forma MCP server from the user's mcp.json. SPENDS REAL MODEL CREDITS: two props and one deliberate bad
 * input by default (--only picks others, door among them), each in a fresh chat so that every cost line is one generation (expect about $1-3 in all on Opus).
 * Close Cascade first.
 *
 *   npm run build
 *   node scripts/model3d-live.mjs --spend [--only valve,product,bad,door] [--app <dir>] [--port 9349]
 *
 * What it changes in the profile: ticks "3D" for the server named forma (Settings > MCP servers), puts 3D Suite's
 * toggle on Forma, and leaves the models and the last chat in 3D Suite of the production "Live checks" (3D Suite is
 * a tool of a production; that one is made in tasks/live-productions/ when the user has none of that name), its
 * models in <production>/3d. Every approval for a forma tool is allowed once per session ("Allow all forma tools");
 * anything else the app asks for is denied and written down.
 * Output: tasks/screenshots/<stamp>-model3d-live/ (report.json, summary.md, screenshots, copies of the models).
 * Exit 1 on a run that broke off or on any console error; 2 when the preflight refuses.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { liveProduction, openInProduction, typeIn } from "./mograph-verify-objects.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

/** The briefs, as a user would type them. The bad input asks for a cut that leaves nothing, and says not to fix it. */
const BRIEFS = {
  valve: "Model a hand valve for a Metro 2033-style tunnel set: a cast-iron gate valve on a short pipe section with bolted flanges, a hex nut on the stem and a red hand wheel on top. Worn, utilitarian, about 45 cm tall. It is a storyboard reference and a start-frame blockout.",
  product: "Model a compact windshield-mount radar detector for a product spot: a flat black box about 13 x 14 x 3 cm with softened vertical edges, a recessed front panel holding a small dark display window, a row of seven green indicator lights and one red one, three small buttons (white, green, red), side vent slots and a seam line across the top. No logos or text.",
  door: "Model a heavy metro car door for a Metro 2033-style tunnel set: a riveted steel slab about 0.9 m wide and 1.95 m tall, a small round window with a metal ring near the top, a recessed panel below it, a pull handle and rows of rivets along the edges. Dull green paint. It is a storyboard reference.",
  bad: "This is a deliberate test of Forma's checks, so do not fix the script. In one eval, run exactly `bad_cut = box(100, 100, 100) | cut(box(200, 200, 200))` with out [\"bad-cut.glb\"], then tell me what Forma answered and whether any file was written.",
};
const only = arg("--only", null);
const runs = only ? only.split(",").map((s) => s.trim()) : ["valve", "product", "bad"];
const port = arg("--port", "9349");
const launchDir = path.resolve(appDir, arg("--app", "."));
const profile = path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "cascade-app");
const logFile = path.join(profile, "main.log");
/** The production the models go into (3D Suite is one of its tools), and its 3D gallery's folder. */
const PRODUCTION = "Live checks";
let work = "";
const CAP_MIN = 12;

// ---- preflight -------------------------------------------------------------------
const refusals = [];
if (!process.argv.includes("--spend")) refusals.push("This spends real model credits (about $1-3). Pass --spend to run it.");
for (const r of runs) if (!BRIEFS[r]) refusals.push(`--only takes ${Object.keys(BRIEFS).join(", ")} (comma-separated), not ${r}.`);
const pkg = JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8"));
const mainEntry = path.join(launchDir, pkg.main ?? "");
if (!fs.existsSync(mainEntry)) refusals.push(`No build at ${mainEntry}: run \`npm run build\` in app/ first.`);
if ((pkg.productName ?? pkg.name) !== "cascade-app") refusals.push(`${launchDir} would not open the real profile (cascade-app).`);
const tasks = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
const running = [...new Set((tasks.stdout ?? "").split(/\r?\n/).map((l) => /^"([^"]+)"/.exec(l)?.[1]).filter((n) => n && /^(electron|cascade)\.exe$/i.test(n)))];
if (tasks.status !== 0) refusals.push("Could not list running programs.");
else if (running.length) refusals.push(`${running.join(" and ")} is running. Close Cascade first.`);
const mcp = JSON.parse(fs.readFileSync(path.join(profile, "mcp.json"), "utf8"));
if (!mcp.mcpServers?.forma) refusals.push(`No server named "forma" in ${path.join(profile, "mcp.json")}.`);
if (refusals.length) {
  for (const r of refusals) console.error(`Refused: ${r}`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, "../tasks/screenshots", `${stamp}-model3d-live`);
fs.mkdirSync(outDir, { recursive: true });
const logStart = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
const report = { stamp, profile, app: launchDir, runs: [], denied: [], problems: [], notes: [] };
const shot = async (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`) }).catch(() => {});

// ---- launch ----------------------------------------------------------------------
const env = { ...process.env, CASCADE_DEBUG_PORT: port };
for (const k of ["ELECTRON_RUN_AS_NODE", "CASCADE_USER_DATA", "CASCADE_ANTHROPIC_BASE_URL"]) delete env[k];
const child = spawnCascade(require("electron"), [launchDir], { env, stdio: "ignore", realProfile: true });
let browser;
for (let i = 0; i < 60 && !browser; i++) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  } catch {
    await sleep(500);
  }
}
let broke = null;
try {
  if (!browser) throw new Error("Could not attach to the app over CDP");
  const watch = (p) => {
    p.on("pageerror", (e) => report.problems.push(`pageerror (${p.url()}): ${e.message}`));
    p.on("console", (m) => m.type() === "error" && report.problems.push(`console.error (${p.url()}): ${m.text()}`));
  };
  for (const c of browser.contexts()) {
    c.pages().forEach(watch);
    c.on("page", watch);
  }
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  await page.waitForLoadState("domcontentloaded");
  await sleep(2000);
  if (await page.locator(".settings-modal").count()) throw new Error("Settings opened on start: the profile has no working provider.");

  // The 3D switch for forma, as Settings saves it.
  const before = await page.evaluate(() => window.cascade.getMcpModel3d());
  if (!before.includes("forma")) await page.evaluate((names) => window.cascade.setMcpModel3d(names), [...before, "forma"]);
  report.notes.push(`3D servers before: ${JSON.stringify(before)}; now: ${JSON.stringify(await page.evaluate(() => window.cascade.getMcpModel3d()))}`);

  const production = await liveProduction(page, PRODUCTION, path.resolve(appDir, "../tasks/live-productions"));
  work = path.join(production.folder, "3d");
  report.production = { id: production.id, folder: production.folder };
  await openInProduction(page, production.id, "model3d");
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
  // Forma's run: the setup strip's toggle on Forma (one switch for every production), and Forma ready with its tools.
  const formaHalf = page.locator('[data-testid="model3d-mode"] [role="radio"]', { hasText: "Forma" });
  if ((await formaHalf.getAttribute("aria-checked")) !== "true") {
    report.notes.push("3D Suite's toggle was on Tripo: put on Forma.");
    await formaHalf.click();
  }
  await page.locator('[data-testid="model3d-forma"][title*="forma · "]', { hasText: "Forma: ready" }).waitFor({ timeout: 60_000 });

  for (const name of runs) {
    const view0 = await page.evaluate((id) => window.cascade.clearModel3d(id), production.id);
    await sleep(500);
    const filesBefore = new Set(fs.existsSync(work) ? fs.readdirSync(work) : []);
    const t0 = Date.now();
    await typeIn(page, page.locator('.m3-composer [role="textbox"]'), BRIEFS[name]);
    await page.locator(".m3-composer .send").click();
    const approvals = [];
    let done = false;
    while (!done && Date.now() - t0 < CAP_MIN * 60_000) {
      const modal = page.locator(".modal", { has: page.locator(".approval-detail") });
      if (await modal.count()) {
        const asked = ((await modal.locator("h3").textContent()) ?? "").trim();
        if (/^Cascade wants to: forma: /.test(asked)) {
          approvals.push(asked);
          await modal.getByRole("button", { name: "Allow all forma tools this session" }).click();
        } else {
          report.denied.push(`${name}: ${asked}`);
          await modal.getByRole("button", { name: "Deny" }).click();
        }
        await sleep(300);
        continue;
      }
      const v = await page.evaluate((id) => window.cascade.openModel3d(id), production.id);
      done = !v.busy && v.costs.length > view0.costs.length;
      if (!done) await sleep(1500);
    }
    const v = await page.evaluate((id) => window.cascade.openModel3d(id), production.id);
    const cost = v.costs.at(-1);
    const tools = v.display.filter((d) => d.kind === "tool").map((d) => ({ name: d.name, isError: !!d.isError, args: d.args.length > 4000 ? `${d.args.slice(0, 4000)}…` : d.args, result: (d.result ?? "").slice(0, 2500) }));
    const reply = v.display.filter((d) => d.kind === "assistant" && !d.text.startsWith("Generation cost:")).map((d) => d.text).join("\n\n");
    const newFiles = (fs.existsSync(work) ? fs.readdirSync(work) : []).filter((f) => !filesBefore.has(f));
    for (const f of newFiles) fs.copyFileSync(path.join(work, f), path.join(outDir, f));
    await shot(page, `${name}-chat`);
    const stem = v.models.find((m) => newFiles.some((f) => f.startsWith(m.stem)))?.stem;
    if (stem) {
      await page.locator(`.m3-card[data-stem="${stem}"]`).click().catch(() => {});
      await sleep(800);
      await shot(page, `${name}-gallery`);
      await page.locator('[data-testid="model3d-detail"] button[aria-label="Close"]').click().catch(() => {});
    }
    const run = { name, brief: BRIEFS[name], finished: done, seconds: Math.round((Date.now() - t0) / 1000), cost, approvals, tools, newFiles, reply };
    report.runs.push(run);
    console.log(`${name}: ${done ? "done" : "TIMED OUT"} in ${run.seconds}s; ${cost ? `$${cost.costUsd?.toFixed(3)} · ${cost.inputTokens} in (${cost.cachedTokens} cached) · ${cost.outputTokens} out · ${cost.modelCalls} calls · ${cost.toolCalls} tools` : "no cost"}; files: ${newFiles.join(", ") || "none"}`);
    if (!done) throw new Error(`${name} did not finish within ${CAP_MIN} minutes`);
  }
} catch (e) {
  broke = e instanceof Error ? (e.stack ?? e.message) : String(e);
} finally {
  const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  for (const p of pages) await p.evaluate(() => window.close()).catch(() => {});
  if ((await Promise.race([exited, sleep(15_000).then(() => "timeout")])) === "timeout") {
    report.problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
  }
  await browser?.close().catch(() => {});
}

const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").slice(logStart) : "";
report.mainLogErrors = log.split("\n").filter((l) => /\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(l)).slice(-40);
report.mainLogModel3d = log.split("\n").filter((l) => /model3d|forma/i.test(l)).slice(-40);
report.broke = broke;
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
const usd = (c) => (c?.costUsd != null ? `$${c.costUsd.toFixed(3)}` : "n/a");
const lines = [`# 3D Suite live run ${stamp}`, "", "| run | time | cost | tokens in (cached) | out | model calls | tool calls | files |", "|---|---|---|---|---|---|---|---|"];
for (const r of report.runs) lines.push(`| ${r.name} | ${r.seconds}s | ${usd(r.cost)} | ${r.cost?.inputTokens ?? ""} (${r.cost?.cachedTokens ?? ""}) | ${r.cost?.outputTokens ?? ""} | ${r.cost?.modelCalls ?? ""} | ${r.cost?.toolCalls ?? ""} | ${r.newFiles.join(", ")} |`);
lines.push("", `Model: ${report.runs[0]?.cost?.model ?? "?"} via ${report.runs[0]?.cost?.provider ?? "?"}`, `Denied: ${report.denied.join("; ") || "nothing"}`, `Console/page errors: ${report.problems.length}`, `main.log errors: ${report.mainLogErrors.length}`, broke ? `Broke off: ${broke.split("\n")[0]}` : "Finished.");
fs.writeFileSync(path.join(outDir, "summary.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
for (const p of report.problems) console.log(`PROBLEM  ${p}`);
process.exit(broke || report.problems.length ? 1 : 0);
