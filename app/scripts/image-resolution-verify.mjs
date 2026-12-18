/**
 * Built-app check: every image picker offers the tiers the model lists (8k on Nano Banana 3), and a failed job with
 * no reason says so (tasks/todo.md, "Image Suite: Nano Banana 3 at 4K fails, 8K missing from the dropdown").
 * Launches the BUILT app with a throwaway profile and drives the real UI over CDP. Nothing reaches a real vendor and
 * no credits are spent: node.exe stands in for the Higgsfield CLI (`node.exe <subcommand> …` runs the file of that
 * name in the app's working folder, as scripts/default-models-verify.mjs does). Every call is written to calls.log.
 *
 *   npx electron-vite build --outDir _verify-build   and   { "main": "main/index.js" } in _verify-build/package.json
 *   node scripts/image-resolution-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
 *
 * The stand-in lists two image models: Nano Banana 3 with Higgsfield's own answer of 2026-12-16 (1k, 2k, 4k, 8k) and
 * Plain Image (1k, 2k, 4k). A job whose prompt holds "fail it" ends as job 8c8bc1ca did: status "failed", no reason.
 *
 * Checks:
 *   1. Storyboard's production-wide picker offers 1k 2k 4k 8k for Nano Banana 3 and shows the saved 4k;
 *   2. picking 8k there is saved in the production;
 *   3. with Plain Image chosen the box offers 1k 2k 4k and shows 4k, and the saved pick is still 8k; back on
 *      Nano Banana 3 it shows 8k again;
 *   4. the frame-edit popup offers 1k 2k 4k 8k;
 *   5. Design: a style's frame offers Auto (8k), 1k, 2k, 4k, 8k; the character builder offers 1k 2k 4k 8k;
 *   6. Image Suite offers 1k 2k 4k 8k; with 8k picked, Generate sends --resolution 8k to the vendor;
 *   7. a job that fails with no reason: the suite says Higgsfield gave no reason and that sending it again can go
 *      through, and shows nothing of the job's record; the message starts with what happened, not with Electron's
 *      "Error invoking remote method" wrapper;
 *   8. no renderer errors.
 *
 * Output: <out>/<timestamp>-image-resolution-<scale>/*.png and report.json. Exit 1 on any failed check or logged error.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9367"));
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`);
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-image-resolution-${scale ?? "own"}`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-imgres-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-imgres-film-"));
const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-imgres-cli-"));
fs.mkdirSync(outDir, { recursive: true });

const results = [];
const problems = [];
const shots = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const within = async (cond, ms = 20_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(150)) if (await cond()) return true;
  return false;
};

/* ---------- the vendor's stand-in ---------- */

const H = "higgsfield-cli:";
const NB3 = `${H}nano_banana_3`;
const PLAIN = `${H}plain_image`;
const ALL = ["1k", "2k", "4k", "8k"];
const UP_TO_4K = ["1k", "2k", "4k"];

const still = (file, color, text) =>
  execFileSync(ffmpeg, [
    "-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=24:d=1`,
    "-vf", `drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text='${text}':fontsize=56:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`,
    "-frames:v", "1", file,
  ]);
const made = path.join(cliDir, "made.png");
still(made, "darkgreen", "GENERATED");
const web = http.createServer((_q, r) => {
  r.writeHead(200, { "Content-Type": "image/png" });
  r.end(fs.readFileSync(made));
});
await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
const webPort = web.address().port;

const logLine = `require("fs").appendFileSync(require("path").join(__dirname, "calls.log"), require("path").basename(__filename) + " " + process.argv.slice(2).join(" ") + "\\n");`;
fs.writeFileSync(path.join(cliDir, "version"), `console.log("1.2.3")`);
fs.writeFileSync(path.join(cliDir, "account"), `console.log(JSON.stringify({ status: "ok", email: "maker@studio.test", credits: 100 }))`);
fs.writeFileSync(
  path.join(cliDir, "model"),
  `${logLine}
const a = process.argv.slice(2);
if (a[0] === "list") {
  console.log(JSON.stringify(a.includes("--image")
    ? [{ job_type: "nano_banana_3", name: "Nano Banana 3", type: "image" }, { job_type: "plain_image", name: "Plain Image", type: "image" }]
    : []));
} else {
  // \`model get nano_banana_3\` as Higgsfield answered it on 2026-12-16 (CLI 1.2.3), the parameters the pickers read.
  console.log(JSON.stringify({
    display_name: a[1] === "nano_banana_3" ? "Nano Banana 3" : "Plain Image",
    job_type: a[1],
    type: "image",
    params: [
      { name: "aspect_ratio", type: "string", default: "auto", required: false, enum: ["auto", "1:1", "4:3", "16:9", "9:16"] },
      { name: "image_references", type: "array", default: null, required: false },
      { name: "prompt", type: "string", default: null, required: true },
      { name: "resolution", type: "string", default: "1k", required: false, enum: a[1] === "nano_banana_3" ? ["1k", "2k", "4k", "8k"] : ["1k", "2k", "4k"] },
    ],
    rules: [],
  }));
}`
);
fs.writeFileSync(
  path.join(cliDir, "generate"),
  `${logLine}
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
const mark = (id) => path.join(__dirname, id + ".failed");
if (a[0] === "create") {
  const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
  if (a.join(" ").includes("fail it")) fs.writeFileSync(mark(id), "");
  console.log(JSON.stringify([id]));
} else if (a[0] === "cost") {
  console.log(JSON.stringify({ credits: 2 }));
} else if (a[0] === "wait" || a[0] === "get") {
  if (fs.existsSync(mark(a[1]))) {
    if (a[0] === "wait") {
      console.error('Error: job ' + a[1] + ' ended with status "failed"');
      process.exit(1);
    }
    // The record of job 8c8bc1ca as \`generate get\` gave it: the request, and the word "failed".
    console.log(JSON.stringify({
      created_at: "2026-12-16T19:40:22.563705Z", display_name: "Nano Banana 3", id: a[1], job_type: "nano_banana_3", min_result_url: null,
      params: { aspect_ratio: "16:9", background: "auto", batch_size: 1, height: 768, medias: [], output_format: "png", prompt: "fail it", reference_elements: [], resolution: "4k", thinking_level: "medium", width: 1344 },
      result_url: null, status: "failed",
    }, null, 2));
  } else {
    setTimeout(() => console.log(JSON.stringify([{ id: a[1], status: "completed", result_url: "http://127.0.0.1:${webPort}/out-" + Date.now() + ".png" }])), 300);
  }
} else if (a[0] === "list") {
  console.log("[]");
} else {
  console.log("{}");
}`
);
const calls = () => (fs.existsSync(path.join(cliDir, "calls.log")) ? fs.readFileSync(path.join(cliDir, "calls.log"), "utf8").split(/\r?\n/).filter(Boolean) : []);
const creates = () => calls().filter((l) => l.startsWith("generate create "));

/* ---------- the chat provider's stand-in: only so that a key can be saved (Settings does not close without one) ---------- */

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`; // shaped like a real key, valid only for the stand-in
const stub = await startAnthropicStub({ validKey: KEY, respond: () => ({ blocks: [{ type: "text", text: "Not asked for here." }], usage: { output_tokens: 4 } }) });

/* ---------- the profile and the production ---------- */

const PROD = "imagerescheck";
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
still(path.join(folder, "boards/s1.png"), "gray", "STILL 1");
const now = new Date().toISOString();
const docFile = path.join(userData, "productions", `${PROD}.json`);
fs.writeFileSync(
  docFile,
  JSON.stringify({
    meta: { id: PROD, name: "Image resolution check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
    visualStyle: "", styles: [{ id: "st1", index: 1, name: "Warm film", prompt: "Warm film look" }],
    scenes: [{ number: 1, title: "Scene 1", shots: [{ id: "s1", number: "0100", audio: "", visual: "Frame 1", durationSec: 3, graphMigrated: true, graphOutputSource: "imagegen", graphImageGenIndex: 0, graphImageGens: [{ path: "boards/s1.png", prompt: "", model: "m", at: "" }] }] }],
    characters: [], products: [], references: [],
    openArt: { model: NB3, resolution: "4k" }, status: {}, magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  })
);
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const savedConfig = () => JSON.parse(fs.readFileSync(docFile, "utf8")).openArt;

/* ---------- the app ---------- */

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(require("electron"), [...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd: cliDir, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(2500);
  return { child, browser, page };
}

/** Quit like a user (lessons: a hard kill is not a restart). */
async function quit(run) {
  const exited = new Promise((r) => run.child.once("exit", () => r("exited")));
  try {
    await run.page.evaluate(() => window.close());
  } catch {
    /* already closing */
  }
  const how = await Promise.race([exited, sleep(12_000).then(() => "timeout")]);
  try {
    await run.browser.close();
  } catch {
    /* gone */
  }
  if (how === "timeout") {
    run.child.kill();
    await exited;
  }
}

async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}

/** The Resolution box inside `scope` (a CSS selector): the select its "Resolution" label holds. */
const resBox = (page, scope) => page.locator(`${scope} label`).filter({ hasText: /^Resolution/ }).locator("select").first();
/** What a box offers (the options' words) and shows (the chosen option's words). */
const boxState = (box) => box.evaluate((s) => ({ offers: [...s.options].map((o) => o.textContent), shows: s.selectedOptions[0]?.textContent ?? "" }));
/** Wait for a box to offer `want`, then give its state. */
async function offered(box, want) {
  await within(async () => (await box.count()) > 0 && same((await boxState(box)).offers, want), 30_000);
  return (await box.count()) ? boxState(box) : { offers: [], shows: "(no box)" };
}

const run = await launch();
const { page } = run;
try {
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  console.log(`The page is at ${dpr} times.`);

  // A key for the chat provider, so that Settings can be closed.
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const providersPanel = page.locator("#settings-panel-providers");
  await providersPanel.locator("select").first().selectOption("anthropic");
  await providersPanel.locator('input[type="password"]').fill(KEY);
  await providersPanel.getByRole("button", { name: "Save", exact: true }).click();
  await providersPanel.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  await page.getByRole("tab", { name: "Production Assistant" }).click();
  await sleep(600);
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Storyboard" }).first().click();

  /* 1. Storyboard's production-wide picker */
  const board = resBox(page, ".prod-boards-config-row");
  const b1 = await offered(board, ALL);
  check("1", "Storyboard's picker offers 1k 2k 4k 8k for Nano Banana 3 and shows the saved 4k", same(b1.offers, ALL) && b1.shows === "4k", JSON.stringify(b1));
  await shot(page, "01-storyboard");

  /* 2. picking 8k is saved */
  await board.selectOption("8k");
  const saved8 = await within(() => savedConfig().resolution === "8k", 10_000);
  check("2", "8k picked on Storyboard is saved in the production", saved8, JSON.stringify(savedConfig()));

  /* 3. a model without 8k shows the tier the pick is sent as; the pick is kept */
  const boardModel = page.locator('.prod-boards-config-row select[title="Model for in-app generation"]');
  await boardModel.selectOption(PLAIN);
  const b3 = await offered(board, UP_TO_4K);
  await within(() => savedConfig().model === PLAIN, 10_000);
  const kept = savedConfig();
  await boardModel.selectOption(NB3);
  const b3back = await offered(board, ALL);
  check(
    "3",
    "with Plain Image the box offers 1k 2k 4k and shows 4k while the saved pick stays 8k; back on Nano Banana 3 it shows 8k",
    same(b3.offers, UP_TO_4K) && b3.shows === "4k" && kept.model === PLAIN && kept.resolution === "8k" && same(b3back.offers, ALL) && b3back.shows === "8k",
    JSON.stringify({ plain: b3, saved: kept, back: b3back }),
  );
  await within(() => savedConfig().model === NB3, 10_000);

  /* 4. the frame-edit popup */
  await page.locator(".prod-board-edit:not([disabled])").first().click({ timeout: 20_000 });
  await page.locator(".prod-edit-panel").waitFor({ timeout: 10_000 });
  await page.locator('.prod-edit-panel select[title="Image model that accepts a reference image"]').selectOption(NB3);
  const e4 = await offered(resBox(page, ".prod-edit-panel"), ALL);
  check("4", "the frame-edit popup offers 1k 2k 4k 8k", same(e4.offers, ALL), JSON.stringify(e4));
  await shot(page, "04-frame-edit");
  await page.locator(".prod-edit-panel .prod-edit-head button", { hasText: "Cancel" }).click();

  /* 5. Design: a style's frame, and the character builder */
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Design" }).first().click();
  await page.locator(".prod-style-card").first().waitFor({ timeout: 10_000 });
  const styleWant = ["Auto (8k)", ...ALL];
  const s5 = await offered(resBox(page, ".prod-style-card"), styleWant);
  check("5a", "a style's frame offers Auto (8k), 1k, 2k, 4k, 8k and shows Auto", same(s5.offers, styleWant) && s5.shows === "Auto (8k)", JSON.stringify(s5));
  const charRow = page.locator(".prod-video-row").filter({ has: page.locator('select[title="Image model"]') }).filter({ has: page.locator("label", { hasText: /^Resolution/ }) });
  const charBox = charRow.locator("label").filter({ hasText: /^Resolution/ }).locator("select").first();
  if (await charRow.count()) await charRow.locator('select[title="Image model"]').first().selectOption(NB3);
  const c5 = await offered(charBox, ALL);
  check("5b", "the character builder offers 1k 2k 4k 8k", same(c5.offers, ALL), JSON.stringify(c5));
  await charBox.scrollIntoViewIfNeeded().catch(() => {});
  await shot(page, "05-design");

  /* 6. Image Suite: 8k is offered, and sent */
  await page.locator('nav.prod-steps button[data-panel="image"]').click();
  await page.locator(".suite").waitFor({ timeout: 10_000 });
  await page.locator('.suite-prompt select[title="Image model"]').selectOption(NB3);
  const suite = resBox(page, ".suite-prompt");
  const u6 = await offered(suite, ALL);
  await suite.selectOption("8k");
  const editor = page.locator(".suite-prompt .prompt-content-editor").first();
  await editor.click();
  await editor.pressSequentially("a red kite over a field");
  await shot(page, "06-suite-8k");
  const before = creates().length;
  await page.locator(".suite-prompt .prod-edit-go").click();
  await within(() => creates().length > before, 30_000);
  const sent = creates()[before] ?? "";
  check(
    "6",
    "Image Suite offers 1k 2k 4k 8k; with 8k picked, Generate sends --resolution 8k",
    same(u6.offers, ALL) && /^generate create nano_banana_3 /.test(sent) && / --resolution 8k( |$)/.test(sent),
    JSON.stringify({ box: u6, sent: sent.slice(0, 200) }),
  );
  await within(async () => (await page.locator(".suite-canvas img").count()) > 0, 30_000);

  /* 7. a job that fails with no reason */
  await editor.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await editor.pressSequentially("fail it");
  await page.locator(".suite-prompt .prod-edit-go").click();
  const NO_REASON = "Higgsfield gave no reason. Sending it again can go through.";
  const told = await within(async () => ((await page.locator(".suite").textContent()) ?? "").includes(NO_REASON), 40_000);
  const words = (await page.locator(".suite").textContent()) ?? "";
  const said = (await page.locator(".suite .error-text").allTextContents()).join(" | ");
  check(
    "7",
    "a job that fails with no reason says so and suggests sending it again, with nothing of the job's record",
    told && !/"params"|"job_type"|batch_size|min_result_url/.test(words),
    said.slice(0, 300) || words.slice(0, 300),
  );
  check("7b", "the message starts with what happened, not with Electron's wrapper", /^Higgsfield generation failed \(job [0-9a-f]{8}…\)\. /.test(said) && !/remote method|GenerationFailedError/.test(words), said.slice(0, 200));
  await shot(page, "07-failed-no-reason");
} catch (e) {
  problems.push(`the check stopped: ${e?.stack ?? e}`);
  await shot(page, "99-stopped").catch(() => {});
}

/* 8. errors */
check("8", "no renderer errors", problems.length === 0, problems.join(" | ").slice(0, 600));

await quit(run);
web.close();
await stub.close?.();
const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale: scale ?? "own", results, problems, shots, calls: calls() }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed. Report: ${path.join(outDir, "report.json")}`);
for (const d of [userData, folder, cliDir]) fs.rmSync(d, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
