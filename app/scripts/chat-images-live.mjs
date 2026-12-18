/**
 * Live check of Chat's picture tool (`cascade_generate_images`): ONE real picture through the user's own art generator
 * and account. SPENDS REAL CREDITS (one image at 1k). Run it only when asked.
 *
 * The app runs with a profile of its own, so a Cascade that is open is left alone. Into that profile go only the
 * user's media choices (which generator, the model order, hidden models, the models last used), read from the real
 * profile's settings.json, so the picture is made with the model their own Chat would use. The generator's CLI keeps
 * its sign-in itself, so the real account is used. The chat model is a stand-in (no key, no model cost) that orders
 * exactly one picture and never a second one, whatever comes back.
 *
 *   npx electron-vite build --outDir _verify-build   (or npm run build; pass the folder with package.json + main)
 *   node scripts/chat-images-live.mjs [--app <dir>] [--out ../tasks/screenshots] [--port 9352] [--settings <settings.json>]
 *
 * Output: <out>/<timestamp>-chat-images-live/: the picture, the approval card and the chat as screenshots, report.json.
 * Exit 1 if a check fails; exit 2 when there is no build.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9352"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const realSettings = arg("--settings", path.join(process.env.APPDATA ?? "", "cascade-app", "settings.json"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-chat-images-live`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`);
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-chat-images-live-"));
const userData = path.join(scratch, "profile");
const workspace = path.join(scratch, "chat folder");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const checks = [];
const problems = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = async (fn, ms, step = 500) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) if (await fn()) return true;
  return false;
};

/* ---------- the profile: the user's media choices, nothing else of theirs ---------- */
const MEDIA_KEYS = ["mediaProvider", "higgsfieldCliBinary", "openartCliBinary", "mediaModelOrder", "hiddenMediaModels", "mediaDefaults", "modelSurfaces", "modelKindOverrides", "modelOptionExposure", "modelParamDefaults", "higgsfieldCreditUsd"];
let media = {};
try {
  const real = JSON.parse(fs.readFileSync(realSettings, "utf8"));
  media = Object.fromEntries(MEDIA_KEYS.filter((k) => real[k] !== undefined && real[k] !== null).map((k) => [k, real[k]]));
} catch (e) {
  console.error(`Could not read the media choices from ${realSettings} (${e.message}); the app's defaults are used.`);
}
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(media));

/* ---------- the stand-in model: one order, never a second ---------- */
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("\n"));
const TOOL = "cascade_generate_images";
const ORDER = { prompt: "a red paper kite flying high over an empty sandy beach, bright blue sky, a few small clouds", style: "photo, soft morning light", name: "kite" };
let ordered = 0;
const results = [];
const tools = [];
function respond(body) {
  if (!systemOf(body)) return { blocks: [{ type: "text", text: "Kite" }], usage: { input_tokens: 200, output_tokens: 5 } };
  if (!tools.length) tools.push(...(body.tools ?? []).map((t) => t.name));
  const back = (body.messages ?? []).flatMap(blocksOf).filter((b) => b.type === "tool_result").map(resultText);
  if (back.length > results.length) results.push(...back.slice(results.length));
  if (!back.length && ordered === 0) {
    ordered++;
    return { blocks: [{ type: "text", text: "Ordering one picture." }, { type: "tool_use", id: `toolu_${rand(6)}`, name: TOOL, input: { images: [ORDER] } }], usage: { input_tokens: 4000, output_tokens: 80 } };
  }
  return { blocks: [{ type: "text", text: back.length ? `Tool said: ${back.at(-1)}` : "Nothing more is ordered." }], usage: { input_tokens: 4000, output_tokens: 40 } };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- the app ---------- */
const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawnCascade(electronPath, ["--force-device-scale-factor=1", launchDir], { cwd: scratch, env, stdio: "ignore" });
const exited = new Promise((r) => child.once("exit", r));
const card = (page) => page.locator('[data-testid="approval-card"]');
const CHAT = ".transcript:not(.mg-chat .transcript)";
const saved = () => (fs.existsSync(path.join(workspace, "cascade-images")) ? fs.readdirSync(path.join(workspace, "cascade-images")).sort() : []);
const report = { order: ORDER, media: { provider: media.mediaProvider ?? "(default)" } };
let page;
try {
  let browser;
  for (let i = 0; i < 60 && !browser; i++) browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => sleep(500));
  for (let i = 0; i < 60 && !page; i++) {
    page = browser?.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);

  // The chat model (the stand-in), as a person sets one.
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const providersButton = () => page.locator(".settings-rail-scroll button").filter({ hasText: /^\s*Providers\s*$/ });
  if (!(await providersButton().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await providersButton().first().click({ timeout: 5000 });
  const panel = page.locator("#settings-panel-providers");
  await panel.locator("select").first().selectOption("anthropic");
  await panel.locator('input[type="password"]').fill(KEY);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  // The real generator: connected once it lists its models.
  report.media.provider = await page.evaluate(() => window.cascade.getMediaProvider());
  let models = [];
  await within(async () => (models = await page.evaluate(() => window.cascade.listOpenArtModels())).length > 0, 90_000, 1000);
  if (!models.length) throw new Error(`The art generator (${report.media.provider}) is not connected: nothing was ordered.`);
  const creditsOf = async () => (await page.evaluate(() => window.cascade.getMediaCredits()).catch(() => ({})))[report.media.provider] ?? null;
  report.creditsBefore = await creditsOf();
  console.log(`Generator ${report.media.provider} connected, ${models.length} models; credits before: ${report.creditsBefore}`);

  await page.evaluate((dir) => window.cascade.setSessionWorkspace(dir), workspace);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.locator(".composer textarea").first().waitFor({ timeout: 10_000 });
  await sleep(1200);

  const box = page.locator(".composer textarea").first();
  await box.fill("Make me a picture of a kite over a beach.");
  await box.press("Enter");
  await card(page).waitFor({ timeout: 60_000 });
  report.card = { title: ((await card(page).locator("h3").textContent()) ?? "").trim(), detail: (await card(page).locator(".approval-detail").textContent()) ?? "" };
  await page.screenshot({ path: path.join(outDir, "01-approval-card.png") });
  check("the card asks before anything is ordered, for one image", /^Cascade wants to: Make 1 image with /.test(report.card.title) && saved().length === 0, report.card.title);
  const started = Date.now();
  await card(page).getByRole("button", { name: "Allow once", exact: true }).click();

  // A real picture takes from half a minute to a few minutes.
  const answered = await within(() => results.length > 0, 10 * 60_000, 1000);
  await page.locator(".composer .send").first().waitFor({ timeout: 60_000 }).catch(() => undefined);
  report.seconds = Math.round((Date.now() - started) / 1000);
  report.told = results.at(-1) ?? "";
  check("the request ended with the tool's answer", answered, `${report.seconds} s; the model was told: ${report.told.replace(/\s+/g, " ").trim()}`);
  // A picture that was not ready in time is fetched by its receipt: wait for that too.
  if (/still being made/.test(report.told)) {
    console.log("The picture was not ready in time; waiting for Cascade to fetch it by its receipt…");
    await within(() => saved().length > 0, 12 * 60_000, 2000);
    report.late = true;
  }
  await sleep(1500);
  const files = saved();
  const pictures = files.map((f) => {
    const bytes = fs.readFileSync(path.join(workspace, "cascade-images", f));
    fs.copyFileSync(path.join(workspace, "cascade-images", f), path.join(outDir, f));
    const kind = bytes.subarray(1, 4).toString("latin1") === "PNG" ? "png" : bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg" : bytes.subarray(8, 12).toString("latin1") === "WEBP" ? "webp" : "unknown";
    return { file: f, bytes: bytes.length, kind };
  });
  report.pictures = pictures;
  check("one real picture is saved in cascade-images/ in the chat's folder", pictures.length === 1 && pictures[0].bytes > 20_000 && pictures[0].kind !== "unknown", pictures.map((p) => `${p.file} (${p.kind}, ${Math.round(p.bytes / 1024)} KB)`).join(", ") || "no file");
  check("the agent was told where it is and what it cost", report.late ? /still being made/.test(report.told) : /Saved cascade-images\/kite\.\w+/.test(report.told), report.told.split("\n")[0]);
  const previews = await page.locator(`${CHAT} .tool-images img`).count();
  await page.locator(`${CHAT} .msg.assistant`).last().scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(500);
  await page.screenshot({ path: path.join(outDir, "02-picture-in-chat.png") });
  check("the picture shows in the chat", report.late ? true : previews === 1, report.late ? "it arrived after the request (a notice says so)" : `${previews} shown`);
  let owed = {};
  try {
    owed = JSON.parse(fs.readFileSync(path.join(userData, "chat-images.json"), "utf8"));
  } catch {
    /* no receipts file: nothing was ever owed, or all of it arrived */
  }
  report.receiptsLeft = owed;
  check("no receipt is left: nothing is still owed, nothing will be fetched twice", Object.keys(owed).length === 0, JSON.stringify(owed).slice(0, 200));
  check("exactly one picture was ordered", ordered === 1 && files.length === 1, `${ordered} order(s) by the model, ${files.length} file(s)`);
  await sleep(3000);
  report.creditsAfter = await creditsOf();
  report.tools = tools.length;
  console.log(`Credits after: ${report.creditsAfter}${report.creditsBefore !== null && report.creditsAfter !== null ? ` (spent ${Math.round((report.creditsBefore - report.creditsAfter) * 100) / 100})` : ""}`);
} catch (e) {
  problems.push(`the check itself failed: ${e?.stack ?? e}`);
} finally {
  // Close it as a user would.
  await page?.evaluate(() => window.close()).catch(() => undefined);
  if ((await Promise.race([exited.then(() => "exited"), sleep(20_000)])) !== "exited") {
    problems.push("the app did not close by itself and was stopped");
    child.kill();
  }
  await stub.close();
}
check("no errors in the window", problems.length === 0, problems.join(" | "));
try {
  report.log = fs.readFileSync(path.join(userData, "main.log"), "utf8").split("\n").filter((l) => /chat image|\[chat\]|higgsfield/i.test(l)).slice(-40);
} catch {
  report.log = [];
}
const failed = checks.filter((c) => !c.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ checks, problems, ...report }, null, 2));
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed. ${outDir}`);
// The profile is kept when a picture is still owed: its receipt is the only way to fetch it.
if (!Object.keys(report.receiptsLeft ?? {}).length) fs.rmSync(scratch, { recursive: true, force: true });
else console.log(`A picture is still owed. Its receipt is in ${userData}`);
process.exit(failed.length ? 1 : 0);
