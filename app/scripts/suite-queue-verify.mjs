/**
 * Built-app check: every Image Suite generation reaches History, and the button shows what queueing another costs
 * (tasks/todo.md, "Image Suite: queued generations missing from History").
 * Launches the BUILT app with a throwaway profile and drives the real UI over CDP. Nothing reaches a real vendor and
 * no credits are spent: node.exe stands in for the Higgsfield CLI (`node.exe <subcommand> …` runs the file of that
 * name in the app's working folder). A job finishes only when this script says so, so the order is exact.
 *
 *   npx electron-vite build --outDir _verify-build   and   { "main": "main/index.js" } in _verify-build/package.json
 *   node scripts/suite-queue-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
 *
 * The stand-in: two image models with prices that differ by model and resolution (Nano Banana 3: 1k 4, 2k 8, 4k 16;
 * Plain Image: 1k 1, 2k 2, 4k 3). A job stays "in_progress" inside `generate wait` until the script finishes it; a
 * job whose prompt holds "slow" outlives its wait (the wait answers "in_progress" at once); the file `fail-next`
 * makes the next job end as failed.
 *
 * Checks:
 *   A  three jobs queued with the suite open, while the next prompt is typed: the button shows the running state
 *      and the live cost of queueing another, the cost follows the model and the resolution, History shows which job
 *      is generating and which are queued, the receipt survives the page's own save, all three land in History in
 *      the order they finished with their own prompts and settings, once each, and what is being typed is not
 *      replaced by a finished job's prompt;
 *   B  two jobs queued, another page opened, the suite opened again: both appear in History when they finish and
 *      are still there after the page saves;
 *   C  a job that outlives its wait is shown as rendering at the provider and comes in by itself, billed once;
 *   D  a job the provider fails stays in History as failed, with the reason and Try again; Try again lands;
 *   E  the app is closed with one job accepted and one queued; the accepted job finishes meanwhile: after reopening
 *      it comes in by itself, nothing is sent twice, and the queued one is shown as not sent, with Retry;
 *   F  no renderer errors.
 *
 * Output: <out>/<timestamp>-suite-queue-<scale>/*.png and report.json. Exit 1 on any failed check or logged error.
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
const port = Number(arg("--port", "9391"));
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`);
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-suite-queue-${scale ?? "own"}`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-suiteq-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-suiteq-film-"));
const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-suiteq-cli-"));
const jobsDir = path.join(cliDir, "jobs");
const picsDir = path.join(cliDir, "pics");
for (const d of [outDir, jobsDir, picsDir]) fs.mkdirSync(d, { recursive: true });

const results = [];
const problems = [];
const shots = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = async (cond, ms = 20_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(150)) {
    try {
      if (await cond()) return true;
    } catch {
      /* not yet */
    }
  }
  return false;
};

/* ---------- the vendor's stand-in ---------- */

const H = "higgsfield-cli:";
const NB3 = `${H}nano_banana_3`;
const PLAIN = `${H}plain_image`;
const COLORS = ["darkgreen", "darkblue", "purple", "darkred", "teal", "sienna", "olive", "indigo", "maroon", "navy"];
const still = (file, color, text) =>
  execFileSync(ffmpeg, [
    "-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=24:d=1`,
    "-vf", `drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text='${text}':fontsize=56:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`,
    "-frames:v", "1", file,
  ]);
// Every job's picture is its own: its number is written on it.
const web = http.createServer((q, r) => {
  const n = /job-(\d+)\.png/.exec(q.url ?? "")?.[1] ?? "0";
  const file = path.join(picsDir, `job-${n}.png`);
  if (!fs.existsSync(file)) still(file, COLORS[Number(n) % COLORS.length], `JOB ${n}`);
  r.writeHead(200, { "Content-Type": "image/png" });
  r.end(fs.readFileSync(file));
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
  console.log(JSON.stringify({
    display_name: a[1] === "nano_banana_3" ? "Nano Banana 3" : "Plain Image",
    job_type: a[1],
    type: "image",
    params: [
      { name: "aspect_ratio", type: "string", default: "auto", required: false, enum: ["auto", "1:1", "4:3", "16:9", "9:16"] },
      { name: "image_references", type: "array", default: null, required: false },
      { name: "prompt", type: "string", default: null, required: true },
      { name: "resolution", type: "string", default: "1k", required: false, enum: ["1k", "2k", "4k"] },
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
const dir = path.join(__dirname, "jobs");
const file = (id) => path.join(dir, id + ".json");
const read = (id) => { try { return JSON.parse(fs.readFileSync(file(id), "utf8")); } catch { return null; } };
const flag = (name) => { const i = a.indexOf(name); return i >= 0 ? a[i + 1] : undefined; };
const view = (j) => ({ id: j.id, status: j.state === "done" ? "completed" : j.state === "failed" ? "failed" : "in_progress", created_at: j.createdAt, job_type: j.model, display_name: j.model,
  ...(j.state === "done" ? { result_url: "http://127.0.0.1:${webPort}/job-" + j.n + ".png" } : { result_url: null }), params: { prompt: j.prompt, resolution: j.resolution, medias: [] } });
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (a[0] === "create") {
  const n = fs.readdirSync(dir).length + 1;
  const id = "11111111-2222-4333-8444-" + String(n).padStart(12, "0");
  const failMark = path.join(__dirname, "fail-next");
  const failing = fs.existsSync(failMark);
  if (failing) fs.rmSync(failMark, { force: true });
  const prompt = flag("--prompt") ?? "";
  fs.writeFileSync(file(id), JSON.stringify({ id, n, prompt, model: a[1], resolution: flag("--resolution") ?? "", createdAt: new Date().toISOString(), state: failing ? "failed" : "running", late: /slow/.test(prompt) }));
  console.log(JSON.stringify([id]));
} else if (a[0] === "cost") {
  const base = a[1] === "nano_banana_3" ? { "1k": 4, "2k": 8, "4k": 16 } : { "1k": 1, "2k": 2, "4k": 3 };
  console.log(JSON.stringify({ credits: base[flag("--resolution") ?? "1k"] ?? base["1k"] }));
} else if (a[0] === "wait") {
  const id = a[1];
  const first = read(id);
  // A slow job outlives its wait: the wait answers "still going" at once.
  if (!first || (first.late && first.state === "running")) { console.log(JSON.stringify(first ? view(first) : { id, status: "in_progress" })); process.exit(0); }
  const until = Date.now() + (parseInt(flag("--timeout") ?? "30", 10) || 30) * 1000;
  for (;;) {
    const j = read(id);
    if (j && j.state === "done") { console.log(JSON.stringify([view(j)])); break; }
    if (j && j.state === "failed") { console.error('Error: job ' + id + ' ended with status "failed"'); process.exit(1); }
    if (Date.now() > until) { console.error('Error: timed out waiting for job ' + id + ' (last status "in_progress")'); process.exit(1); }
    nap(150);
  }
} else if (a[0] === "get") {
  const j = read(a[1]);
  console.log(JSON.stringify(j ? view(j) : { id: a[1], status: "in_progress" }, null, 2));
} else if (a[0] === "list") {
  console.log("[]");
} else {
  console.log("{}");
}`
);
const calls = () => (fs.existsSync(path.join(cliDir, "calls.log")) ? fs.readFileSync(path.join(cliDir, "calls.log"), "utf8").split(/\r?\n/).filter(Boolean) : []);
const creates = () => calls().filter((l) => l.startsWith("generate create "));
const jobId = (n) => `11111111-2222-4333-8444-${String(n).padStart(12, "0")}`;
const finishJob = (n) => {
  const f = path.join(jobsDir, `${jobId(n)}.json`);
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), state: "done" }));
};
const failNext = () => fs.writeFileSync(path.join(cliDir, "fail-next"), "1");

/* ---------- the chat provider's stand-in: only so that a key can be saved (Settings does not close without one) ---------- */

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`; // shaped like a real key, valid only for the stand-in
const stub = await startAnthropicStub({ validKey: KEY, respond: () => ({ blocks: [{ type: "text", text: "Not asked for here." }], usage: { output_tokens: 4 } }) });

/* ---------- the profile and the production ---------- */

const PROD = "suitequeue";
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
still(path.join(folder, "boards/s1.png"), "gray", "STILL 1");
const now = new Date().toISOString();
fs.writeFileSync(
  path.join(userData, "productions", `${PROD}.json`),
  JSON.stringify({
    meta: { id: PROD, name: "Suite queue check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
    visualStyle: "", styles: [],
    scenes: [{ number: 1, title: "Scene 1", shots: [{ id: "s1", number: "0100", audio: "", visual: "Frame 1", durationSec: 3, graphMigrated: true, graphOutputSource: "imagegen", graphImageGenIndex: 0, graphImageGens: [{ path: "boards/s1.png", prompt: "", model: "m", at: "" }] }] }],
    characters: [], products: [], references: [],
    openArt: { model: NB3, resolution: "1k" }, status: {}, magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  })
);
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));

/* ---------- what is saved ---------- */

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
/** History as the session file holds it. */
const entries = () => readJson(path.join(userData, "suites", `${PROD}.json`), { session: { entries: [] } }).session.entries;
const entryOf = (prompt) => entries().filter((e) => e.prompt === prompt);
const landed = (prompt) => entryOf(prompt).some((e) => e.outputPath && !e.pending && !e.error && fs.existsSync(path.join(folder, e.outputPath)));
/** The queue's jobs that are kept across a restart (unfinished, interrupted, failed). */
const ledgerJobs = () => readJson(path.join(userData, "jobs.json"), []).filter((j) => j.kind === "suite");
const expenses = () => {
  const j = readJson(path.join(userData, "ledger", `${PROD}.json`), []);
  return (Array.isArray(j) ? j : j.entries ?? []).length;
};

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

let page;
async function shot(name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}

/** Open the production's Image Suite. */
async function openSuite() {
  await page.getByRole("tab", { name: "Production Assistant" }).click();
  await sleep(600);
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
  if (!(await page.locator(".suite").count())) await page.locator('nav.prod-steps button[data-panel="image"]').click();
  await page.locator(".suite").waitFor({ timeout: 10_000 });
  await within(async () => (await page.locator('.suite-prompt select[title="Image model"] option').count()) >= 2, 30_000);
}
const editor = () => page.locator(".suite-prompt .prompt-content-editor").first();
const go = () => page.locator(".suite-prompt .prod-edit-go");
const goText = async () => ((await go().textContent()) ?? "").replace(/\s+/g, " ").trim();
/** Replace the prompt box's text, typing as a user does. */
async function typePrompt(text) {
  await editor().click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await editor().pressSequentially(text);
}
const promptText = async () => ((await editor().textContent()) ?? "").trim();
const resBox = () => page.locator(".suite-prompt label").filter({ hasText: /^Resolution/ }).locator("select").first();
const modelBox = () => page.locator('.suite-prompt select[title="Image model"]');
/** History as the page shows it: each row's prompt and state, top to bottom. */
const rail = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".suite-rail-row[data-entry], .suite-rail-row[data-job]")].map((row) => ({
      prompt: row.querySelector(".suite-rail-prompt")?.textContent ?? "",
      state: row.getAttribute("data-state") ?? "",
      job: row.hasAttribute("data-job"),
      thumb: !!row.querySelector("img"),
    }))
  );
const railOf = async (prompt) => (await rail()).filter((r) => r.prompt === prompt);
const send = async (prompt) => {
  const before = creates().length + ledgerJobs().length;
  await typePrompt(prompt);
  await go().click();
  return before;
};

let run = await launch();
page = run.page;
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

  await openSuite();
  await modelBox().selectOption(NB3);
  await resBox().selectOption("1k");

  /* ---- A. Three jobs queued with the suite open ---- */
  await typePrompt("job one");
  const idleOk = await within(async () => /^Generate ?4$/.test(await goText()), 20_000);
  check("A1", "idle: the button reads Generate with the cost (4)", idleOk, await goText());
  await go().click();
  await within(() => creates().length === 1, 30_000);
  const runningOk = await within(async () => /Generating…/.test(await goText()) && /Queue another ?4$/.test(await goText()), 15_000);
  check("A2", "while a job runs the button says so and shows the cost of queueing another (4)", runningOk, await goText());
  await shot("A2-button-while-running");
  await resBox().selectOption("2k");
  const cost2k = await within(async () => /Queue another ?8$/.test(await goText()), 15_000);
  const at2k = await goText();
  await modelBox().selectOption(PLAIN);
  const costPlain = await within(async () => /Queue another ?2$/.test(await goText()), 15_000);
  const atPlain = await goText();
  check("A3", "the cost follows the resolution (2k: 8) and the model (Plain Image at 2k: 2) while the job runs", cost2k && costPlain, JSON.stringify({ at2k, atPlain }));
  await shot("A3-cost-follows-settings");

  // Job two is queued at the shown price (Plain Image, 2k: 2), job three on Nano Banana 3 at 1k (4).
  await typePrompt("job two");
  await go().click();
  await modelBox().selectOption(NB3);
  await resBox().selectOption("1k");
  await typePrompt("job three");
  await within(async () => /Queue another ?4$/.test(await goText()), 15_000);
  await go().click();
  const queuedLabel = await within(async () => /Generating… \(2 queued\)/.test(await goText()) && /Queue another ?4$/.test(await goText()), 15_000);
  check("A4", "with two more queued the button reads Generating… (2 queued) and still shows the cost", queuedLabel, await goText());

  // What is typed next is the user's: it must survive every job that finishes.
  await typePrompt("the next idea");
  await sleep(1200); // past the page's own save of the draft
  const receiptKept = entryOf("job one").some((e) => e.pending?.historyId === jobId(1));
  check("A5", "the receipt of the running job is still in the session file after the page saved its draft", receiptKept, JSON.stringify(entries().map((e) => ({ prompt: e.prompt, pending: e.pending?.historyId ?? null }))));
  const states = await rail();
  const generating = states.filter((r) => r.state === "generating").map((r) => r.prompt);
  const queued = states.filter((r) => r.state === "queued").map((r) => r.prompt).sort();
  check("A6", "History shows which job is generating (job one) and which are queued (job two, job three)", generating.join("|") === "job one" && queued.join("|") === "job three|job two", JSON.stringify(states));
  const counts = ((await page.locator(".suite-rail-counts").textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
  check("A7", "the History header counts them: 1 generating, 2 queued", /1 generating/.test(counts) && /2 queued/.test(counts), counts);
  await shot("A6-history-states");

  finishJob(1);
  const oneIn = await within(async () => landed("job one") && (await railOf("job one")).some((r) => r.state === "done" && r.thumb), 60_000);
  await within(() => creates().length === 2, 30_000);
  finishJob(2);
  const twoIn = await within(async () => landed("job two") && (await railOf("job two")).some((r) => r.state === "done" && r.thumb), 60_000);
  await within(() => creates().length === 3, 30_000);
  finishJob(3);
  const threeIn = await within(async () => landed("job three") && (await railOf("job three")).some((r) => r.state === "done" && r.thumb), 60_000);
  check("A8", "all three land in History, on the page and in the session file", oneIn && twoIn && threeIn, JSON.stringify({ file: entries().map((e) => e.prompt), page: await rail() }));
  const three = ["job one", "job two", "job three"].map((p) => entryOf(p));
  const settings = three.map((list) => (list[0] ? `${list[0].model} ${list[0].resolution} ${list[0].quotedCredits ?? "-"}` : "missing"));
  check(
    "A9",
    "once each, in the order they finished, each with its own model, resolution and the cost shown when it was queued",
    three.every((list) => list.length === 1) &&
      entries().map((e) => e.prompt).join("|") === "job one|job two|job three" &&
      settings.join("|") === `${NB3} 1k 4|${PLAIN} 2k 2|${NB3} 1k 4` &&
      creates().length === 3,
    JSON.stringify({ order: entries().map((e) => e.prompt), settings, creates: creates().length })
  );
  check("A10", "what was being typed is still in the prompt box", (await promptText()) === "the next idea", await promptText());
  check("A11", "the button is back to Generate with its cost", await within(async () => /^Generate ?4$/.test(await goText()), 15_000), await goText());
  await shot("A8-three-landed");

  /* ---- B. Two jobs queued, another page opened, the suite opened again ---- */
  await send("job four");
  await within(() => creates().length === 4, 30_000);
  await typePrompt("job five");
  await go().click();
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Storyboard" }).first().click();
  await page.locator(".suite").waitFor({ state: "detached", timeout: 10_000 });
  await sleep(800);
  await page.locator('nav.prod-steps button[data-panel="image"]').click();
  await page.locator(".suite").waitFor({ timeout: 10_000 });
  await sleep(800);
  finishJob(4);
  await within(() => creates().length === 5, 60_000);
  finishJob(5);
  const bothShown = await within(async () => (await railOf("job four")).some((r) => r.state === "done") && (await railOf("job five")).some((r) => r.state === "done"), 60_000);
  check("B1", "both jobs appear in History of the reopened suite when they finish", bothShown, JSON.stringify(await rail()));
  // The reopened page saves its draft: History must not go back to what the page had when it opened.
  await typePrompt("after coming back");
  await sleep(1500);
  check("B2", "both are still in the session file after the page saved", landed("job four") && landed("job five"), JSON.stringify(entries().map((e) => e.prompt)));
  await shot("B1-after-leaving-and-returning");

  /* ---- C. A job that outlives its wait comes in by itself ---- */
  const billedBefore = expenses();
  await send("slow six");
  const pendingSaved = await within(() => entryOf("slow six").some((e) => e.pending?.historyId === jobId(6)), 40_000);
  const renderingShown = await within(async () => (await railOf("slow six")).some((r) => r.state === "rendering"), 15_000);
  check("C1", "its wait ran out: the receipt is saved and History shows it as rendering at the provider", pendingSaved && renderingShown, JSON.stringify({ file: entryOf("slow six").map((e) => !!e.pending), page: await railOf("slow six") }));
  await shot("C1-rendering-at-provider");
  finishJob(6);
  const cameIn = await within(async () => landed("slow six") && (await railOf("slow six")).some((r) => r.state === "done" && r.thumb), 80_000);
  check("C2", "it comes in by itself, with no click", cameIn, JSON.stringify({ file: entryOf("slow six").map((e) => ({ out: e.outputPath, pending: !!e.pending })), page: await railOf("slow six") }));
  await within(() => expenses() > billedBefore, 15_000);
  await sleep(1500);
  check("C3", "it is recorded in Expenses once", expenses() === billedBefore + 1, JSON.stringify({ before: billedBefore, after: expenses() }));

  /* ---- D. A job the provider fails ---- */
  failNext();
  await send("job seven");
  const failedSaved = await within(() => entryOf("job seven").some((e) => /Higgsfield generation failed/.test(e.error ?? "") && !e.outputPath && !e.pending), 40_000);
  const failedShown = await within(async () => (await railOf("job seven")).some((r) => r.state === "failed"), 15_000);
  check("D1", "it stays in History as failed, with the provider's reason", failedSaved && failedShown, JSON.stringify({ file: entryOf("job seven").map((e) => e.error ?? null), page: await railOf("job seven") }));
  await page.locator(".suite-rail-row[data-state='failed'] .suite-rail-label").first().click().catch(() => {});
  const pane = page.locator(".suite-canvas-failed");
  const paneOk = await within(async () => (await pane.count()) === 1 && /Higgsfield generation failed/.test((await pane.textContent()) ?? "") && (await pane.locator("button", { hasText: "Try again" }).count()) === 1, 10_000);
  check("D2", "selected, it says why and offers Try again", paneOk, ((await pane.textContent().catch(() => "")) ?? "").slice(0, 200));
  await shot("D2-failed");
  await pane.locator("button", { hasText: "Try again" }).click().catch(() => {});
  await within(() => creates().length === 8, 30_000);
  if (creates().length === 8) finishJob(8);
  const retried = await within(() => landed("job seven") && entryOf("job seven").length === 1, 60_000);
  check("D3", "Try again sends it once more and the result lands; the failed one is gone", retried && creates().length === 8, JSON.stringify({ creates: creates().length, file: entryOf("job seven").map((e) => ({ out: e.outputPath, error: e.error ?? null })) }));

  /* ---- E. Closed with one job accepted and one queued ---- */
  await send("job nine");
  await within(() => creates().length === 9, 30_000);
  await typePrompt("job ten");
  await go().click();
  await within(() => ledgerJobs().filter((j) => j.state === "queued").length === 1, 15_000);
  await sleep(1200);
  await quit(run);
  finishJob(9);
  const createsAtClose = creates().length;
  const billedAtClose = expenses();
  run = await launch();
  page = run.page;
  const nineIn = await within(() => landed("job nine"), 80_000);
  check("E1", "after reopening, the accepted job comes in by itself, before the project is even opened", nineIn, JSON.stringify(entryOf("job nine").map((e) => ({ out: e.outputPath, pending: !!e.pending }))));
  await within(() => expenses() > billedAtClose, 15_000);
  await sleep(1500);
  check("E2", "nothing was sent again and it is in Expenses once", creates().length === createsAtClose && entryOf("job nine").length === 1 && expenses() === billedAtClose + 1, JSON.stringify({ creates: creates().length, atClose: createsAtClose, expenses: expenses() - billedAtClose }));
  await openSuite();
  const nineShown = await within(async () => (await railOf("job nine")).some((r) => r.state === "done" && r.thumb), 20_000);
  const tenRow = page.locator(".suite-rail-row[data-job][data-state='interrupted']");
  const tenShown = await within(async () => (await tenRow.count()) === 1 && /job ten/.test((await tenRow.textContent()) ?? "") && (await tenRow.locator("button", { hasText: "Retry" }).count()) === 1, 15_000);
  check("E3", "History shows job nine, and job ten as not sent, with Retry", nineShown && tenShown, JSON.stringify(await rail()));
  await shot("E3-after-restart");
  await tenRow.locator("button", { hasText: "Retry" }).click().catch(() => {});
  await within(() => creates().length === createsAtClose + 1, 30_000);
  if (creates().length === createsAtClose + 1) finishJob(createsAtClose + 1);
  const tenIn = await within(() => landed("job ten") && entryOf("job ten").length === 1, 60_000);
  check("E4", "Retry sends job ten once and it lands", tenIn && creates().length === createsAtClose + 1, JSON.stringify({ creates: creates().length - createsAtClose, file: entryOf("job ten").length }));

  // Every picture in the suite's folder is named by an entry, and every entry's picture is there.
  const files = fs.readdirSync(path.join(folder, "out", "suite"));
  const named = new Set(entries().map((e) => path.basename(e.outputPath || "")));
  check("E5", "no picture is in the suite's folder without an entry", files.every((f) => named.has(f)), JSON.stringify({ files, entries: entries().length }));
  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check("E6", `the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, String(dprEnd));
  await shot("E5-end");
} catch (e) {
  problems.push(`the check stopped: ${e?.stack ?? e}`);
  await shot("99-stopped").catch(() => {});
}

/* F. errors */
check("F", "no renderer errors", problems.length === 0, problems.join(" | ").slice(0, 600));

await quit(run);
web.close();
await stub.close?.();
const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale: scale ?? "own", results, problems, shots, calls: calls() }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed. Report: ${path.join(outDir, "report.json")}`);
for (const d of [userData, folder, cliDir]) {
  try {
    fs.rmSync(d, { recursive: true, force: true });
  } catch {
    /* still held by a stand-in that is waiting */
  }
}
process.exit(failed.length ? 1 : 0);
