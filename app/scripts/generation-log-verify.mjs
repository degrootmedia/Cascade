// Built-app check: a generation that outlives its wait can always be fetched.
// No credits: a stand-in vendor (node.exe posing as the Higgsfield CLI) whose jobs finish only when
// this script says so, and a throwaway profile and project.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "main": "main/index.js" } in _verify-build/package.json
//   node scripts/generation-log-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", "9381")), web = port + 1;
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) { console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`); process.exit(2); }
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-generation-log-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-genlog-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const jobsDir = path.join(cwd, "jobs"); fs.mkdirSync(jobsDir);
const picsDir = path.join(cwd, "pics"); fs.mkdirSync(picsDir);

/* ---------- media: every job's picture is its own (its number is written on it) ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (file, color, text) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=24:d=1`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=56:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, "-frames:v", "1", file]);
draw(path.join(folder, "boards/s1.jpg"), "gray", "OLD STILL");
const COLORS = ["darkgreen", "darkblue", "purple", "darkred", "teal", "sienna", "olive"];
const server = http.createServer((q, r) => {
  const n = /job-(\d+)\.png/.exec(q.url ?? "")?.[1] ?? "0";
  const file = path.join(picsDir, `job-${n}.png`);
  if (!fs.existsSync(file)) draw(file, COLORS[Number(n) % COLORS.length], `JOB ${n}`);
  r.writeHead(200, { "Content-Type": "image/png" });
  r.end(fs.readFileSync(file));
}).listen(web);

/* ---------- the stand-in vendor: `node.exe <subcommand> …` runs the file of that name in the working folder ----------
   A job is a file in jobs/. It stays "in_progress" until this script marks it done, so `generate wait`
   comes back with no result and Cascade's own wait ends (the provider's "still rendering" path). With the
   file `finish-in-wait` present a new job is done at once: a generation that finishes inside its wait. */
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_image", name: "Fake Image", type: "image" }]));
else console.log(JSON.stringify({ job_type: "fake_image", parameters: [{ name: "prompt", type: "string", required: true }], medias: [{ roles: ["image_references"] }] }));`);
fs.writeFileSync(path.join(cwd, "generate"), `const fs = require("fs"), path = require("path");
const dir = path.join(process.cwd(), "jobs");
const a = process.argv[2], argv = process.argv.slice(3);
const read = (id) => { try { return JSON.parse(fs.readFileSync(path.join(dir, id + ".json"), "utf8")); } catch { return null; } };
const view = (j) => ({ id: j.id, status: j.done ? "completed" : "in_progress", created_at: j.createdAt, job_type: "fake_image", display_name: "Fake Image",
  ...(j.done ? { result_url: "http://127.0.0.1:${web}/job-" + j.n + ".png" } : {}), params: { prompt: j.prompt, aspect_ratio: "16:9" } });
if (a === "create") {
  const n = fs.readdirSync(dir).length + 1;
  const id = "11111111-2222-4333-8444-" + String(n).padStart(12, "0");
  const at = argv.indexOf("--prompt");
  const job = { id, n, prompt: at >= 0 ? argv[at + 1] : "", createdAt: new Date().toISOString(), done: fs.existsSync(path.join(process.cwd(), "finish-in-wait")) };
  fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify(job));
  console.log(JSON.stringify({ id, status: "queued" }));
} else if (a === "wait" || a === "get") {
  const j = read(argv[0]);
  console.log(JSON.stringify(j ? view(j) : { id: argv[0], status: "in_progress" }));
} else if (a === "list") {
  const all = fs.readdirSync(dir).map((f) => read(f.replace(/\\.json$/, ""))).filter(Boolean).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  console.log(JSON.stringify(argv.includes("--video") ? [] : all.map(view)));
} else console.log("{}");`);
const jobFiles = () => fs.readdirSync(jobsDir).sort();
const jobId = (n) => `11111111-2222-4333-8444-${String(n).padStart(12, "0")}`;
const finishJob = (n) => { const f = path.join(jobsDir, `${jobId(n)}.json`); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), done: true })); };
const finishInWait = (on) => { const f = path.join(cwd, "finish-in-wait"); if (on) fs.writeFileSync(f, "1"); else fs.rmSync(f, { force: true }); };

/* ---------- the project: one shot whose image node has one old take ---------- */
const now = new Date().toISOString();
const M = "higgsfield-cli:fake_image";
const PROD = "genlog";
const shot = { id: "s1", number: "0100", audio: "", visual: "Frame 1", durationSec: 3, graphMigrated: true,
  graphImageGens: [{ path: "boards/s1.jpg", prompt: "the old still", model: "m", at: "2026-01-01T00:00:00.000Z" }], graphImageGenIndex: 0, graphOutputSource: "imagegen" };
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", `${PROD}.json`);
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: PROD, name: "Generation log check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots: [shot] }], characters: [], products: [], references: [],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

/* ---------- what is saved ---------- */
const shotDoc = () => JSON.parse(fs.readFileSync(doc, "utf8")).scenes[0].shots[0];
const takes = () => shotDoc().graphImageGens ?? [];
const takeJobs = () => takes().map((g) => (g.jobId ? Number(g.jobId.slice(-12)) : 0));
const selectedJob = () => { const s = shotDoc(); const g = s.graphImageGens?.[s.graphImageGenIndex ?? 0]; return g?.jobId ? Number(g.jobId.slice(-12)) : 0; };
const logFile = path.join(userData, "generations", `${PROD}.json`);
const rows = () => { try { const j = JSON.parse(fs.readFileSync(logFile, "utf8")); return Array.isArray(j) ? j : j.rows ?? []; } catch { return []; } };
const rowOf = (n) => rows().find((r) => r.receipt?.historyId === jobId(n));
const expenses = () => { try { const j = JSON.parse(fs.readFileSync(path.join(userData, "ledger", `${PROD}.json`), "utf8")); return (Array.isArray(j) ? j : j.entries ?? []).length; } catch { return 0; } };

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
delete env.ELECTRON_RUN_AS_NODE;
const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(200); } return false; };

let child, page;
const launch = async () => {
  child = spawnCascade(require("electron"), [...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); } }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  page = undefined;
  for (let i = 0; i < 60 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools")); if (!page) await sleep(250); }
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await sleep(2500);
};
const quit = async () => { const gone = new Promise((r) => child.once("exit", r)); child.kill(); await Promise.race([gone, sleep(8000)]); await sleep(1000); };
const open = async () => {
  await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)){display:none !important}" });
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
  await sleep(1500);
};
const openGraph = async () => {
  await page.evaluate(() => [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === "0100").querySelector(".prod-board-nodes").click());
  await page.locator('.react-flow__node[data-id="imagegen"]').waitFor({ timeout: 15000 });
  await sleep(1500);
};
const closeGraph = async () => { await page.locator(".prod-graph-head button", { hasText: /^Close$/ }).click(); await sleep(800); };
/** Send a picture job for the image node from outside this window's own promise (as the agent's tools and the queue do). */
const generate = (prompt) => page.evaluate(({ prod, prompt, model }) => {
  window.__genErr = null;
  window.cascade.generateFrameNode(prod, "s1", { prompt, model, resolution: "1k" }).catch((e) => { window.__genErr = String(e); });
}, { prod: PROD, prompt, model: M });
const text = (sel) => page.evaluate((sel) => document.querySelector(sel)?.textContent?.trim() ?? null, sel);
const buttonNamed = (within, label) => page.locator(`${within} button`, { hasText: label }).first();
const node = '.react-flow__node[data-id="imagegen"]';
/** True when `inner` lies inside `outer` on screen (nothing sticks out at this scale). */
const inside = async (inner, outer) => { const a = await page.locator(inner).first().boundingBox(), b = await page.locator(outer).first().boundingBox(); return !!a && !!b && a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1; };

try {
  await launch();
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  console.log(`Display scale: ${dpr}`);
  await open();

  /* ---- 1. Job 1 outlives its wait ---- */
  await generate("job one, the slow one");
  check("job 1 was accepted and its wait ran out: a row says rendering, nothing landed", await until(() => rowOf(1)?.state === "rendering" && page.evaluate(() => !!window.__genErr), 30000) && takes().length === 1, { row: rowOf(1)?.state, takes: takes().length });
  check("the shot itself holds no receipt (the row is the record)", !shotDoc().pendingImageGen, shotDoc().pendingImageGen);
  check("storyboard: the frame is marked pending", await until(() => page.evaluate(() => !!document.querySelector(".prod-board .prod-board-pending:not(.prod-board-pending-video)"))));
  check("storyboard: the button reads Fetch generations (1)", await until(async () => (await page.locator("button", { hasText: "Fetch generations (1)" }).count()) === 1), await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.textContent).filter((t) => /Fetch/.test(t ?? ""))));
  await page.screenshot({ path: path.join(outDir, "01-storyboard-pending.png") });

  // The queue: not a failure, no Retry.
  await page.locator(".prod-queue-btn").click(); await sleep(800);
  const queueRow = await page.evaluate(() => { const r = document.querySelector(".prod-queue-row--rendering"); return r ? { text: r.textContent, buttons: [...r.querySelectorAll("button")].map((b) => b.textContent.trim()) } : null; });
  check("queue: the job reads Rendering at Higgsfield, with Fetch and Stop tracking and no Retry", !!queueRow && /Rendering at Higgsfield/.test(queueRow.text) && queueRow.buttons.includes("Fetch") && queueRow.buttons.includes("Stop tracking") && !queueRow.buttons.includes("Retry"), queueRow);
  await page.screenshot({ path: path.join(outDir, "02-queue-rendering.png") });
  await page.keyboard.press("Escape"); await sleep(400);
  if (await page.locator(".prod-queue-panel, .prod-queue").count()) await page.locator(".prod-queue-btn").click().catch(() => {});
  await sleep(400);

  /* ---- 2. Job 2 on the same node finishes inside its wait; job 1 keeps its row ---- */
  finishInWait(true);
  await generate("job two, the quick one");
  check("job 2 lands on the node and is selected; job 1's row is still rendering (the reported bug)", await until(() => selectedJob() === 2, 30000) && rowOf(1)?.state === "rendering" && rowOf(2)?.state === "landed", { selected: selectedJob(), row1: rowOf(1)?.state, row2: rowOf(2)?.state });
  finishInWait(false);

  await openGraph();
  check("node graph: the image node offers ⤓ Fetch (1)", await until(async () => (await text(`${node} .prod-graph-gen-fetch`)) === "⤓ Fetch (1)"), await text(`${node} .prod-graph-gen-fetch`));
  await page.locator(`${node} .prod-graph-gen-fetch-caret`).click(); await sleep(600);
  const listed = await page.evaluate((node) => [...document.querySelectorAll(`${node} .prod-graph-gen-row`)].map((li) => ({ prompt: li.querySelector(".prod-graph-gen-row-prompt")?.textContent, buttons: [...li.querySelectorAll("button")].map((b) => b.textContent.trim()) })), node);
  check("its list names the job with Check now and Stop tracking", listed.length === 1 && /job one/.test(listed[0].prompt ?? "") && listed[0].buttons.join("|") === "Check now|Stop tracking", listed);
  check("the list stays inside the node", await inside(`${node} .prod-graph-gen-pending`, node));
  await page.screenshot({ path: path.join(outDir, "03-node-fetch-list.png") });
  // Check now while the provider is still making it: nothing lands, the row stays.
  await buttonNamed(`${node} .prod-graph-gen-row`, "Check now").click();
  await sleep(4000);
  check("Check now on a job still rendering changes nothing and keeps the row", rowOf(1)?.state === "rendering" && takes().length === 2 && (rowOf(1)?.checks ?? 0) >= 1, { row: rowOf(1), takes: takes().length });

  /* ---- 3. Job 1 finishes at the provider: it is collected with no click ---- */
  const billedBefore = expenses();
  finishJob(1);
  check("job 1 comes in by itself (no click) and joins the node's takes", await until(() => rowOf(1)?.state === "landed" && takeJobs().includes(1), 70000), { row: rowOf(1)?.state, takes: takeJobs() });
  check("job 2 stays selected (it was asked after job 1); job 1 is marked as arrived", selectedJob() === 2 && rowOf(1)?.arrived === true, { selected: selectedJob(), arrived: rowOf(1)?.arrived });
  check("each job has one take, with its own job id", takeJobs().filter((n) => n === 1).length === 1 && takeJobs().filter((n) => n === 2).length === 1, takeJobs());
  await until(() => expenses() > billedBefore, 15000); await sleep(1500);
  check("the late result is recorded in Expenses once", expenses() === billedBefore + 1, { before: billedBefore, after: expenses() });
  check("node graph: the node says 1 new take and no longer offers Fetch", await until(async () => (await text(`${node} .prod-graph-gen-arrived`)) === "1 new take") && (await page.locator(`${node} .prod-graph-gen-fetch`).count()) === 0, await text(`${node} .prod-graph-gen-arrived`));
  await page.screenshot({ path: path.join(outDir, "04-node-new-take.png") });
  await closeGraph();
  check("storyboard: the card says new take, and the pending mark is gone", await until(() => page.evaluate(() => document.querySelector(".prod-board-arrived")?.textContent === "new take" && !document.querySelector(".prod-board .prod-board-pending:not(.prod-board-pending-video)"))));
  await page.screenshot({ path: path.join(outDir, "05-storyboard-new-take.png") });
  await page.locator(".prod-board-arrived").click(); await sleep(800);
  check("clicking the mark dismisses it", (await page.locator(".prod-board-arrived").count()) === 0 && !rowOf(1)?.arrived, rowOf(1)?.arrived);

  /* ---- 4. Job 3 outlives its wait; Fetch on the node brings it in ---- */
  await generate("job three, fetched by hand");
  check("job 3: its wait ran out", await until(() => rowOf(3)?.state === "rendering" && page.evaluate(() => !!window.__genErr), 30000), rowOf(3)?.state);
  await openGraph();
  await until(async () => (await text(`${node} .prod-graph-gen-fetch`)) === "⤓ Fetch (1)");
  finishJob(3);
  await page.locator(`${node} .prod-graph-gen-fetch`).click();
  check("Fetch lands job 3 on the node, selected (nothing newer was asked), once", await until(() => rowOf(3)?.state === "landed" && selectedJob() === 3, 30000) && takeJobs().filter((n) => n === 3).length === 1, { row: rowOf(3)?.state, selected: selectedJob(), takes: takeJobs() });
  await closeGraph();

  /* ---- 5. Job 4 outlives its wait; the app is closed, the job finishes, the app is opened again ---- */
  await generate("job four, across a restart");
  check("job 4: its wait ran out", await until(() => rowOf(4)?.state === "rendering" && page.evaluate(() => !!window.__genErr), 30000), rowOf(4)?.state);
  await quit();
  finishJob(4);
  const billedAtRestart = expenses();
  await launch();
  check("after a restart job 4 comes in by itself, before the project is even opened", await until(() => rowOf(4)?.state === "landed" && selectedJob() === 4, 70000), { row: rowOf(4)?.state, selected: selectedJob(), takes: takeJobs() });
  await until(() => expenses() > billedAtRestart, 15000); await sleep(1500);
  check("it is recorded in Expenses once", expenses() === billedAtRestart + 1, { before: billedAtRestart, after: expenses() });
  await open();
  check("storyboard after the restart: nothing pending, Fetch generations shows no count", await until(async () => (await page.locator("button", { hasText: /^Fetch generations$/ }).count()) === 1) && (await page.locator(".prod-board .prod-board-pending").count()) === 0);

  /* ---- 6. Find lost generations: a job made outside Cascade ---- */
  fs.writeFileSync(path.join(jobsDir, `${jobId(9)}.json`), JSON.stringify({ id: jobId(9), n: 9, prompt: "made on the website", createdAt: "2026-12-09T10:00:00.000Z", done: true }));
  await openGraph();
  // The header has one more button now: every button of it, Close included, must still be inside the header.
  const outside = await page.evaluate(() => { const h = document.querySelector(".prod-graph-head").getBoundingClientRect(); return [...document.querySelectorAll(".prod-graph-head > button, .prod-graph-head > select")].filter((b) => { const r = b.getBoundingClientRect(); return r.left < h.left - 0.5 || r.right > h.right + 0.5 || r.top < h.top - 0.5 || r.bottom > h.bottom + 0.5; }).map((b) => b.textContent); });
  check("every header button of the node graph is inside the header, Close included", outside.length === 0 && (await page.locator(".prod-graph-head button", { hasText: /^Close$/ }).count()) === 1, outside);
  await page.locator(".prod-graph-head button", { hasText: "Find lost generations" }).click();
  check("Find lost generations lists the one job this project does not have", await until(async () => (await page.locator(".prod-lost-tile").count()) === 1, 20000) && /made on the website/.test((await text(".prod-lost-tile .prod-lost-prompt")) ?? ""), await page.evaluate(() => [...document.querySelectorAll(".prod-lost-tile")].map((t) => t.textContent)));
  check("the dialog fits the window", await page.evaluate(() => { const r = document.querySelector(".prod-lost")?.getBoundingClientRect(); return !!r && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight; }));
  await page.locator(".prod-lost-tile").click(); await sleep(400);
  check("a picture can go on the image node", (await page.evaluate(() => [...document.querySelectorAll(".prod-lost select option")].map((o) => o.textContent))).includes("Image generation"));
  await page.screenshot({ path: path.join(outDir, "06-lost-generations.png") });
  const billedBeforeLost = expenses();
  await buttonNamed(".prod-lost", "Add to node").click();
  check("the found job lands on the image node with its job id, and the selection stays (it is older)", await until(() => takeJobs().includes(9) && rowOf(9)?.state === "landed", 30000) && selectedJob() === 4 && rowOf(9)?.origin === "found", { takes: takeJobs(), selected: selectedJob(), row: rowOf(9) });
  // The cost entry is written after the take is saved (the provider is asked for the price first).
  await until(() => expenses() > billedBeforeLost, 15000); await sleep(1500);
  check("its cost is recorded in Expenses once (it was never counted)", expenses() === billedBeforeLost + 1, { before: billedBeforeLost, after: expenses() });
  check("the dialog says where it went and no longer lists it", await until(async () => /Added to Image generation of Shot 0100/.test((await text(".prod-lost-notice")) ?? "")) && (await page.locator(".prod-lost-tile").count()) === 0, await text(".prod-lost-notice"));
  await page.screenshot({ path: path.join(outDir, "07-lost-added.png") });
  await buttonNamed(".prod-lost", /^Close$/).click(); await sleep(400);
  await closeGraph();

  /* ---- 7. Refresh Storyboard Images: a take whose file is gone is downloaded again by its job ---- */
  const lost = takes().find((g) => g.jobId === jobId(3)).path;
  fs.rmSync(path.join(folder, lost));
  fs.rmSync(path.join(folder, lost.replace(/\/([^/]+)\.jpg$/, "/originals/$1.png")), { force: true });
  const before = { takes: takes().length, selected: selectedJob(), billed: expenses(), jobs: jobFiles().length };
  await page.locator("button", { hasText: "Refresh Storyboard Images" }).click();
  const back = await until(() => { const g = takes().find((t) => t.jobId === jobId(3)); return !!g && g.path !== lost && fs.existsSync(path.join(folder, g.path)); }, 30000);
  check("Refresh downloads the lost take again from the provider: same take, same job, a file on disk", back, takes().find((t) => t.jobId === jobId(3)));
  check("no take was added, the selection did not move, nothing was billed, nothing was generated", takes().length === before.takes && selectedJob() === before.selected && expenses() === before.billed && jobFiles().length === before.jobs, { now: { takes: takes().length, selected: selectedJob(), billed: expenses(), jobs: jobFiles().length }, before });
  await page.screenshot({ path: path.join(outDir, "08-after-refresh.png") });

  check("the vendor was asked for five jobs in all, never twice for one", jobFiles().length === 5, jobFiles());
  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check(`the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, dprEnd);
  await page.evaluate(() => window.close()).catch(() => {});
} catch (e) { failed++; console.log("ERROR", String(e?.message ?? e).slice(0, 600)); } finally { await sleep(1000); try { child?.kill(); } catch { /* gone */ } server.close(); }
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
for (const d of [userData, folder, cwd]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);
