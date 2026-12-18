/**
 * Chat makes pictures through the selected media provider (2026-12-09), in the BUILT app: an isolated profile, a
 * stand-in for the Anthropic API (no key, no network) and a stand-in for the Higgsfield CLI that costs no credits
 * (node.exe runs the file named after the subcommand, see mograph-verify-images.mjs). The real UI is driven with
 * Playwright over CDP. The chat's folder is in no production.
 *
 *   1. a chat in no production is offered `cascade_generate_images`
 *   2. the model orders two pictures: the card asks first (nothing is ordered while it is up) and says how many, with
 *      which generator, where they are saved and whose Expenses they are in
 *   3. allowed: both orders go to the CLI in the shape and size asked for; the pictures are saved in
 *      `cascade-images/` in the chat's folder under their names, shown in the chat, and reported to the model
 *   4. the same name again: a new file beside the first, never over it
 *   5. a reference outside the chat's folder: refused before any card, nothing ordered
 *   6. Settings → Accounts: Higgsfield has one line (its CLI); the Higgsfield server in the MCP list has none
 *   7. Settings → MCP Servers lists that server as the user's own
 *   8. no console errors or page errors
 *
 *   npx electron-vite build --outDir _verify-build   (or npm run build; pass the folder with package.json + main)
 *   node scripts/chat-images-verify.mjs [--app <dir>] [--out ../tasks/screenshots] [--port 9351]
 *
 * Output: <out>/<timestamp>-chat-images/*.png and report.json. Exit 1 if a check fails or an error was logged; exit 2
 * when there is no build.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { startArt } from "./mograph-verify-images.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const ffmpegBin = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9351"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-chat-images`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`);
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-chat-images-"));
const userData = path.join(scratch, "profile");
const workspace = path.join(scratch, "chat folder");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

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
const within = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await fn()) return true;
  return false;
};

/* ---------- the stand-in generator, and a picture outside the chat's folder ---------- */
const art = await startArt(path.join(scratch, "art"), ffmpegBin);
fs.copyFileSync(path.join(art.cwd, "backdrop.png"), path.join(scratch, "outside.png"));
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(art.settings));
// The user's own Higgsfield server, off (nothing here reaches a vendor).
fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ mcpServers: { higgsfield: { url: "https://mcp.higgsfield.ai/mcp", disabled: true } } }, null, 2));

/* ---------- the stand-in model ---------- */
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("\n"));
/** The request being worked on: what the user wrote last, and the tool results that came back since. */
function turnOf(body) {
  const messages = body?.messages ?? [];
  const typed = (m) => blocksOf(m).filter((b) => b.type === "text" && !b.text.startsWith("["));
  let start = -1;
  messages.forEach((m, i) => {
    if (m.role === "user" && typed(m).length && !blocksOf(m).some((b) => b.type === "tool_result")) start = i;
  });
  const text = start >= 0 ? typed(messages[start]).at(-1).text : "";
  const results = messages.slice(start + 1).flatMap(blocksOf).filter((b) => b.type === "tool_result").map(resultText);
  return { text, results };
}
const use = (name, input) => ({ type: "tool_use", id: `toolu_${rand(6)}`, name, input });
const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
const TOOL = "cascade_generate_images";
/** Every request of the chat's agent: its tools, what was asked, what came back. */
const sent = [];
function respond(body) {
  if (!systemOf(body)) return { blocks: [{ type: "text", text: "Kites" }], usage: usage(200, 5) }; // the chat's title
  const turn = turnOf(body);
  sent.push({ tools: (body.tools ?? []).map((t) => t.name), text: turn.text, results: turn.results });
  if (turn.results.length) return { blocks: [{ type: "text", text: `Tool said: ${turn.results.at(-1)}` }], usage: usage(4000, 80) };
  if (/outside/.test(turn.text)) return { blocks: [use(TOOL, { images: [{ prompt: "the same kite at dusk", name: "dusk", references: ["../outside.png"] }] })], usage: usage(4000, 60) };
  if (/again/.test(turn.text)) return { blocks: [use(TOOL, { images: [{ prompt: "a red kite, seen from below", name: "kite", shape: "1:1" }] })], usage: usage(4000, 60) };
  const images = [
    { prompt: "a red kite, seen from below", name: "kite", shape: "1:1" },
    { prompt: "a wide blue sky over a beach", style: "35mm photo", name: "sky", resolution: "2k" },
  ];
  return { blocks: [{ type: "text", text: "Ordering two pictures." }, use(TOOL, { images })], usage: usage(4000, 120) };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  // The stand-in CLI runs the file named after its subcommand in the app's working folder.
  const child = spawnCascade(electronPath, [offline, "--force-device-scale-factor=1", launchDir], { cwd: art.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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
  try {
    await page.evaluate(() => window.close());
  } catch {
    /* already gone */
  }
  const how = await Promise.race([exited, sleep(10_000).then(() => "timeout")]);
  try {
    await browser.close();
  } catch {
    /* ignore */
  }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
}
async function shot(page, name, locator) {
  const file = path.join(outDir, `${name}.png`);
  await (locator ?? page).screenshot({ path: file });
  shots.push(file);
}
async function openSection(page, title) {
  const button = () => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) });
  if (!(await button().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await button().first().click({ timeout: 5000 });
  await sleep(300);
}
const card = (page) => page.locator('[data-testid="approval-card"]');
const CHAT = ".transcript:not(.mg-chat .transcript)";
async function say(page, text) {
  const box = page.locator(".composer textarea").first();
  await box.fill(text);
  await box.press("Enter");
}
/** The turn is over: the model's last words are in the chat and the composer can send again. */
async function answered(page, n) {
  const ok = await within(() => sent.filter((s) => s.results.length).length >= n, 60_000);
  await page.locator(".composer .send").first().waitFor({ timeout: 30_000 });
  await sleep(400);
  return ok;
}
const saved = () => (fs.existsSync(path.join(workspace, "cascade-images")) ? fs.readdirSync(path.join(workspace, "cascade-images")).sort() : []);
const flag = (o, name) => o[o.indexOf(`--${name}`) + 1];

let run;
try {
  run = await launch();
  const { page } = run;

  /* ---------- the model, then a chat in a folder that is in no production ---------- */
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  await openSection(page, "Providers");
  const panel = page.locator("#settings-panel-providers");
  await panel.locator("select").first().selectOption("anthropic");
  await panel.locator('input[type="password"]').fill(KEY);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
  await page.evaluate((dir) => window.cascade.setSessionWorkspace(dir), workspace);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.locator(".composer textarea").first().waitFor({ timeout: 10_000 });
  await sleep(1200);

  /* ---------- 1–3. two pictures, asked first ---------- */
  await say(page, "Make me two pictures of kites.");
  await card(page).waitFor({ timeout: 60_000 });
  const title = ((await card(page).locator("h3").textContent()) ?? "").trim();
  const detail = (await card(page).locator(".approval-detail").textContent()) ?? "";
  const cardButtons = await card(page).locator(".modal-actions button").allTextContents();
  const orderedBefore = art.orders().length;
  await shot(page, "01-approval-card");
  check("1", "a chat in a folder that is in no production is offered cascade_generate_images, and no tool of a Higgsfield MCP server", sent[0]?.tools.includes(TOOL) && !sent[0].tools.some((t) => /^higgsfield__/.test(t)), `${sent[0]?.tools.length} tools, among them ${TOOL}: ${sent[0]?.tools.includes(TOOL)}`);
  check(
    "2",
    "the card asks first: nothing is ordered while it is up, and it says how many pictures, with which generator, where they are saved and whose Expenses they are in",
    orderedBefore === 0 && /^Cascade wants to: Make 2 images with Higgsfield/.test(title) && /kite/.test(detail) && /sky/.test(detail) && /Saved in cascade-images\/ in this chat's folder\. Each image costs credits\./.test(detail) && /in no production's Expenses/.test(detail),
    `"${title}"; ${orderedBefore} orders; buttons ${cardButtons.join(" | ")}; detail: ${detail.replace(/\s+/g, " ").trim()}`
  );
  await card(page).getByRole("button", { name: "Allow once", exact: true }).click();
  const firstDone = await answered(page, 1);
  const orders = art.orders();
  const files = saved();
  const previews = await page.locator(`${CHAT} .tool-images img`).count();
  const told = sent.find((s) => s.results.length)?.results.at(-1) ?? "";
  await page.locator(`${CHAT} .msg.assistant`).last().scrollIntoViewIfNeeded();
  await sleep(400);
  await shot(page, "02-pictures-in-chat");
  check(
    "3",
    "allowed: both orders went to the generator's CLI in the shape and size asked for (the style is part of the prompt)",
    firstDone && orders.length === 2 && orders.some((o) => flag(o, "aspect_ratio") === "1:1") && orders.some((o) => flag(o, "aspect_ratio") === "16:9" && flag(o, "resolution") === "2k" && /Style: 35mm photo/.test(flag(o, "prompt"))),
    orders.map((o) => o.join(" ")).join(" | ")
  );
  check(
    "3",
    "the pictures are saved in cascade-images/ in the chat's folder under their names, shown in the chat, and the model is told where they are and whose Expenses they are in",
    files.join(",") === "kite.png,sky.png" && files.every((f) => fs.statSync(path.join(workspace, "cascade-images", f)).size > 100) && previews >= 2 && /Saved cascade-images\/kite\.png/.test(told) && /Saved cascade-images\/sky\.png/.test(told) && /in no production's Expenses/.test(told),
    `files: ${files.join(", ")}; ${previews} previews in the chat; the model was told: ${told.replace(/\s+/g, " ").trim()}`
  );

  /* ---------- 4. the same name again ---------- */
  const firstKite = fs.readFileSync(path.join(workspace, "cascade-images", "kite.png"));
  await say(page, "Make the kite again.");
  await card(page).waitFor({ timeout: 60_000 });
  await card(page).getByRole("button", { name: "Allow once", exact: true }).click();
  await answered(page, 2);
  const filesAgain = saved();
  check(
    "4",
    "the same name again: a new file beside the first, which is as it was",
    filesAgain.join(",") === "kite (2).png,kite.png,sky.png" && fs.readFileSync(path.join(workspace, "cascade-images", "kite.png")).equals(firstKite) && art.orders().length === 3,
    `files: ${filesAgain.join(", ")}; ${art.orders().length} orders in all`
  );

  /* ---------- 5. a reference outside the chat's folder ---------- */
  await say(page, "Now one from the picture outside this folder.");
  const refusedDone = await answered(page, 3);
  const refusal = sent.filter((s) => s.results.length).at(-1)?.results.at(-1) ?? "";
  check(
    "5",
    "a reference outside the chat's folder is refused before any card, and nothing is ordered",
    refusedDone && (await card(page).count()) === 0 && art.orders().length === 3 && /Nothing was made/.test(refusal) && /cannot be a reference/.test(refusal) && saved().length === 3,
    `the model was told: ${refusal.replace(/\s+/g, " ").trim()}; ${art.orders().length} orders in all`
  );

  /* ---------- 6. Accounts ---------- */
  await page.locator(".sidebar-footer button", { hasText: "Settings" }).click({ timeout: 5000 });
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  await openSection(page, "Accounts");
  const read = await within(async () => (await page.locator(".account-line").count()) > 0 && (await page.locator(".account-line.checking").count()) === 0, 45_000);
  const lines = await page.locator(".account-line").evaluateAll((els) => els.map((el) => (el.getAttribute("data-testid") ?? "").replace("account-line-", "")));
  const higgsCard = ((await page.locator(".account-card", { hasText: "Higgsfield" }).first().textContent()) ?? "").replace(/\s+/g, " ").trim();
  await shot(page, "03-accounts", page.locator(".settings-modal"));
  check(
    "6",
    "Accounts: Higgsfield has one line, its CLI (Media generation); the Higgsfield server in the MCP list has no line",
    read && lines.join(",") === "higgsfield-cli,openart-mcp,openart-cli,tripo-app" && /Media generation/.test(higgsCard) && !/Chat tools/.test(higgsCard),
    `lines: ${lines.join(", ")}; Higgsfield: ${higgsCard}`
  );

  /* ---------- 7. MCP Servers ---------- */
  await openSection(page, "MCP Servers");
  await page.locator(".mcp-server").first().waitFor({ timeout: 10_000 });
  const rows = await page.locator(".mcp-server").evaluateAll((els) =>
    els.map((el) => `${el.querySelector(".mcp-server-name")?.textContent}: ${el.querySelector(".mcp-server-status")?.textContent} [${[...el.querySelectorAll(".mcp-server-actions button")].map((b) => b.textContent).join(", ")}]`)
  );
  await shot(page, "04-mcp-servers", page.locator(".settings-modal"));
  check("7", "MCP Servers lists the Higgsfield server as the user's own (here: off), with Edit and Remove", rows.length === 1 && /^higgsfield: Disabled \[Edit, Remove\]$/.test(rows[0]), rows.join(" | "));
  await page.locator(".settings-modal .modal-actions button.primary").click();
} catch (e) {
  problems.push(`the check itself failed: ${e?.stack ?? e}`);
} finally {
  if (run) await quit(run);
  await stub.close();
  art.close();
}

check("8", "no console errors or page errors", problems.length === 0, problems.join(" | "));
const failed = checks.filter((c) => !c.ok);
let mainLog = "";
try {
  mainLog = fs.readFileSync(path.join(userData, "main.log"), "utf8");
} catch {
  /* no log */
}
fs.writeFileSync(
  path.join(outDir, "report.json"),
  JSON.stringify({ checks, problems, shots, orders: art.orders(), requests: sent, chatLog: mainLog.split("\n").filter((l) => /\[chat\]|chat-images/.test(l)) }, null, 2)
);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed. Screenshots and report: ${outDir}`);
try {
  fs.rmSync(scratch, { recursive: true, force: true });
} catch {
  /* the profile may still be locked for a moment */
}
process.exit(failed.length ? 1 : 0);
