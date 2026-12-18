// Built-app check: Seedance 2.5 drafts. A 480p Seedance 2.5 job is sent as a draft, the draft is
// marked wherever it is seen, and an upgrade puts the final in the draft's place without paying twice.
// No credits: a stand-in vendor (node.exe posing as the Higgsfield CLI) and a throwaway profile and
// project. CASCADE_HIGGSFIELD_BUNDLED=none keeps the real hf.exe in app/resources out of reach.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "main": "main/index.js" } in _verify-build/package.json
//   node scripts/draft-upgrade-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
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
const port = Number(arg("--port", "9391")), web = port + 1;
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
if (!process.argv.includes("--app")) console.warn("No --app given: this runs the build in app/out, which may be older than the source (pass --app _verify-build).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) { console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`); process.exit(2); }
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-draft-upgrade-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-draft-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const jobsDir = path.join(cwd, "jobs"); fs.mkdirSync(jobsDir);
const clipsDir = path.join(cwd, "clips"); fs.mkdirSync(clipsDir);

/* ---------- media ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const ff = (args) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", ...args]);
const still = (file, color, text) => ff(["-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=24:d=1`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=56:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, "-frames:v", "1", file]);
const clip = (file, color, size, text, ink = "white") => ff(["-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=24:d=6`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=h/8:fontcolor=${ink}:x=(w-tw)/2:y=(h-th)/2`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", file]);
still(path.join(folder, "boards/s1.jpg"), "gray", "FRAME 0100");
clip(path.join(clipsDir, "draft.mp4"), "darkblue", "854x480", "NEW DRAFT 480p");
clip(path.join(clipsDir, "final.mp4"), "darkgreen", "1920x1080", "FINAL");
// One bright and one dark draft: the mark has to read over both.
const SEEDED = [
  { id: "s2", number: "0200", color: "white", ink: "black" },
  { id: "s3", number: "0300", color: "gray", ink: "white" },
  { id: "s4", number: "0400", color: "sienna", ink: "white" },
  { id: "s5", number: "0500", color: "purple", ink: "white" },
  { id: "s6", number: "0600", color: "black", ink: "white" },
];
for (const s of SEEDED) clip(path.join(folder, `videos/${s.number}-draft.mp4`), s.color, "854x480", `DRAFT ${s.number}`, s.ink);
const server = http.createServer((q, r) => {
  const file = path.join(clipsDir, /final-/.test(q.url ?? "") ? "final.mp4" : "draft.mp4");
  r.writeHead(200, { "Content-Type": "video/mp4" });
  r.end(fs.readFileSync(file));
}).listen(web);

/* ---------- the stand-in vendor: `node.exe <subcommand> …` runs the file of that name in the working folder ----------
   A job is a file in jobs/. Files in the working folder set its mood:
     finish-in-wait   a new job is done at once (else it stays in_progress until this script marks it done)
     lose-answer      `generate create` takes the job, then dies without an answer (a lost reply)
     cost-delay       milliseconds `generate cost` takes to answer
     ver.txt          the line `version` prints
   Every `generate create` and `generate cost` is written down (creates.jsonl, costs.jsonl). Prices are
   the ones read live on 2026-12-11; Cascade must show whatever is answered here, never a number of its own. */
const SEEDANCE = { display_name: "Seedance 2.5", job_type: "seedance_2_5", type: "video", params: [
  { name: "aspect_ratio", type: "string", default: "16:9", required: false, enum: ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
  { name: "audio_references", type: "array", default: null, required: false },
  { name: "bitrate_mode", type: "string", default: "standard", required: false, enum: ["standard", "high"] },
  { name: "draft", type: "boolean", default: false, required: false },
  { name: "draft_job_id", type: "string|null", default: null, required: false },
  { name: "duration", type: "integer", default: 5, required: false },
  { name: "end_image", type: "object|null", default: null, required: false },
  { name: "extension_mode", type: "string|null", default: null, required: false, enum: ["backward", "forward"] },
  { name: "generate_audio", type: "boolean", default: true, required: false },
  { name: "image_references", type: "array", default: null, required: false },
  { name: "mode", type: "string", default: "t2v", required: false, enum: ["t2v", "omni_reference", "video_edit", "video_extension"] },
  { name: "prompt", type: "string", default: null, required: true },
  { name: "resolution", type: "string", default: "720p", required: false, enum: ["480p", "720p", "1080p", "4k"] },
  { name: "start_image", type: "object|null", default: null, required: false },
  { name: "video_references", type: "array", default: null, required: false },
] };
fs.writeFileSync(path.join(cwd, "version"), `const fs = require("fs");
let line = "higgsfield 1.2.3 (4cdf0a1) built 2026-12-01";
try { line = fs.readFileSync("ver.txt", "utf8").trim() || line; } catch {}
console.log(line);`);
fs.writeFileSync(path.join(cwd, "account"), `if (process.argv[2] === "transactions") console.log(JSON.stringify({ items: [] }));
else console.log(JSON.stringify({ status: "ok", email: "x", credits: 1000 }));`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2], argv = process.argv.slice(3);
const seedance = ${JSON.stringify(SEEDANCE)};
if (a === "list") console.log(JSON.stringify(argv.includes("--video") ? [{ job_type: "seedance_2_5", name: "Seedance 2.5", type: "video" }] : [{ job_type: "fake_image", name: "Fake Image", type: "image" }]));
else if (argv[0] === "seedance_2_5") console.log(JSON.stringify(seedance));
else console.log(JSON.stringify({ job_type: "fake_image", parameters: [{ name: "prompt", type: "string", required: true }], medias: [{ roles: ["image_references"] }] }));`);
fs.writeFileSync(path.join(cwd, "generate"), `const fs = require("fs"), path = require("path");
const dir = path.join(process.cwd(), "jobs");
const a = process.argv[2], argv = process.argv.slice(3);
const has = (f) => fs.existsSync(path.join(process.cwd(), f));
const flag = (name) => { const i = argv.findIndex((x) => x.startsWith("--") && x.slice(2).replace(/-/g, "_") === name); return i >= 0 ? argv[i + 1] : undefined; };
const read = (id) => { try { return JSON.parse(fs.readFileSync(path.join(dir, id + ".json"), "utf8")); } catch { return null; } };
const view = (j) => ({ id: j.id, status: j.done ? "completed" : "in_progress", created_at: j.createdAt, job_type: "seedance_2_5", display_name: "Seedance 2.5",
  ...(j.done ? { result_url: "http://127.0.0.1:${web}/" + (j.draftJobId ? "final" : "draft") + "-" + j.n + ".mp4" } : {}),
  params: { prompt: j.prompt, resolution: j.resolution, duration: 5, aspect_ratio: "16:9", draft: !!j.draft, draft_job_id: j.draftJobId ?? null,
    width: j.draftJobId ? 1920 : 854, height: j.draftJobId ? 1080 : 480, medias: j.medias ?? [] } });
const MEDIA = { "--image": "image", "--image-references": "image", "--start-image": "start_image", "--end-image": "end_image", "--video": "video", "--video-references": "video", "--audio": "audio", "--audio-references": "audio" };
if (a === "cost") {
  fs.appendFileSync(path.join(process.cwd(), "costs.jsonl"), JSON.stringify(argv) + "\\n");
  let ms = 0; try { ms = Number(fs.readFileSync("cost-delay", "utf8")) || 0; } catch {}
  if (ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const r = flag("resolution"), finalize = flag("draft_job_id") !== undefined;
  console.log(JSON.stringify({ credits: r === "4k" ? 140 : r === "1080p" ? 80 : finalize ? 80 : r === "720p" ? 35 : 15 }));
} else if (a === "create") {
  fs.appendFileSync(path.join(process.cwd(), "creates.jsonl"), JSON.stringify(argv) + "\\n");
  const n = fs.readdirSync(dir).length + 1;
  const id = "11111111-2222-4333-8444-" + String(n).padStart(12, "0");
  const medias = [];
  for (let i = 1; i + 1 < argv.length; i += 2) if (MEDIA[argv[i]]) medias.push({ role: MEDIA[argv[i]], data: { id: "upl-" + n + "-" + (medias.length + 1), type: "image", url: "http://127.0.0.1:${web}/ref.png" } });
  const job = { id, n, prompt: flag("prompt") ?? "", resolution: flag("resolution") ?? "720p", draft: flag("draft") === "true", draftJobId: flag("draft_job_id"),
    medias, createdAt: new Date().toISOString(), done: has("finish-in-wait") };
  fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify(job));
  if (has("lose-answer")) { console.error("Error: read ECONNRESET"); process.exit(1); }
  console.log(JSON.stringify({ id, status: "queued" }));
} else if (a === "wait" || a === "get") {
  const j = read(argv[0]);
  console.log(JSON.stringify(j ? view(j) : { id: argv[0], status: "in_progress" }));
} else if (a === "list") {
  const all = fs.readdirSync(dir).map((f) => read(f.replace(/\\.json$/, ""))).filter(Boolean).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  console.log(JSON.stringify(argv.includes("--video") ? all.map(view) : []));
} else console.log("{}");`);
const mood = (name, on) => { const f = path.join(cwd, name); if (on === false || on === undefined) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, String(on)); };
const lines = (name) => { try { return fs.readFileSync(path.join(cwd, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const creates = () => lines("creates.jsonl");
const flagOf = (argv, name) => { const i = argv.findIndex((x) => x.startsWith("--") && x.slice(2).replace(/-/g, "_") === name); return i >= 0 ? argv[i + 1] : undefined; };
const jobs = () => fs.readdirSync(jobsDir).map((f) => JSON.parse(fs.readFileSync(path.join(jobsDir, f), "utf8")));
const finishJob = (id) => { const f = path.join(jobsDir, `${id}.json`); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), done: true })); };

/* ---------- the project: one shot with a frame only, five shots whose clip is a draft ---------- */
const HOUR = 3600_000, DAY = 24 * HOUR;
const seededAt = Date.now();
const draftJob = (number) => `dddddddd-0000-4000-8000-00000000${number}`;
// When each draft stops being upgradeable. 0500 ends while this check runs.
const EXPIRES = { "0200": seededAt + 6.5 * HOUR, "0300": seededAt - 2 * HOUR, "0400": seededAt + 6 * DAY + 5 * HOUR, "0500": seededAt + 110_000, "0600": seededAt + 3 * DAY + 2 * HOUR };
const M = "higgsfield-cli:seedance_2_5";
const PROD = "draftcheck";
const DRAFT_PROMPT = "a paper boat drifts down the gutter";
const draftShot = ({ id, number }) => {
  const expires = EXPIRES[number], made = expires - 7 * DAY;
  const rel = `videos/${number}-draft.mp4`;
  // 0400 has no upload on record for its reference: the upgrade has to read it from the vendor.
  const media = [{ flag: "--image", ...(number === "0400" ? {} : { uploadId: `upl-${number}` }) }];
  fs.writeFileSync(path.join(jobsDir, `${draftJob(number)}.json`), JSON.stringify({ id: draftJob(number), n: Number(number), prompt: DRAFT_PROMPT, resolution: "480p", draft: true,
    medias: [{ role: "image", data: { id: `upl-${number}`, type: "image", url: `http://127.0.0.1:${web}/ref.png` } }], createdAt: new Date(made).toISOString(), done: true }));
  // 0600 also holds six older, ordinary takes: enough for the node to offer its full take history.
  const older = number === "0600" ? [1, 2, 3, 4, 5, 6].map((n) => {
    const oldRel = `videos/${number}-old-${n}.mp4`;
    fs.copyFileSync(path.join(folder, rel), path.join(folder, oldRel));
    return { path: oldRel, prompt: `older take ${n}`, model: "higgsfield-cli:kling3_0", at: new Date(made - n * HOUR).toISOString() };
  }) : [];
  return { id, number, audio: "", visual: `Shot ${number}`, durationSec: 5, graphMigrated: true, videoPath: rel,
    graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
    // The node's settings were changed after the draft was made: none of this may reach the upgrade.
    graphVideoNodes: [{ id: "vid0", prompt: "CHANGED AFTER THE DRAFT", model: M, resolution: "720p", genIndex: 0, gens: [{
      path: rel, prompt: DRAFT_PROMPT, model: M, at: new Date(made).toISOString(), jobId: draftJob(number), select: number === "0200", size: { width: 854, height: 480 },
      draft: { provider: "higgsfield-cli", jobId: draftJob(number), createdAt: new Date(made).toISOString(), completedAt: new Date(made + 120_000).toISOString(), expiresAt: new Date(expires).toISOString(),
        submitted: { model: "seedance_2_5", args: ["--prompt", DRAFT_PROMPT, "--mode", "omni_reference", "--resolution", "480p", "--duration", "5", "--aspect_ratio", "16:9", "--draft", "true"], media },
        credits: { estimated: 15, actual: 15 } },
    }, ...older] }] };
};
const now = new Date().toISOString();
const frameShot = { id: "s1", number: "0100", audio: "", visual: "Frame 1", durationSec: 5, graphMigrated: true, graphVideoPrompt: "the camera pushes in slowly",
  graphImageGens: [{ path: "boards/s1.jpg", prompt: "the frame", model: "m", at: "2026-01-01T00:00:00.000Z" }], graphImageGenIndex: 0, graphOutputSource: "imagegen" };
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", `${PROD}.json`);
const TRIM = { sourceInSec: 0.5, sourceOutSec: 5.5 };
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: PROD, name: "Draft upgrade check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots: [frameShot, ...SEEDED.map(draftShot)] }], characters: [], products: [], references: [],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  timeline: { version: 1, tracks: [{ id: "v1", kind: "video", name: "V1" }],
    clips: SEEDED.map((s, i) => ({ id: `c${i + 1}`, trackId: "v1", sourceKind: "video", srcRel: `videos/${s.number}-draft.mp4`, ...TRIM, timelineStartSec: i * 5, shotId: s.id })) },
}));

/* ---------- what is saved ---------- */
const prodDoc = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const shotDoc = (id) => prodDoc().scenes[0].shots.find((s) => s.id === id);
/** Every video take of a shot (its nodes' lists), without the versions kept under a take. */
const takes = (id) => (shotDoc(id).graphVideoNodes ?? []).flatMap((n) => n.gens ?? []).concat(shotDoc(id).graphVideoGens ?? []);
const clipOf = (shotId) => (prodDoc().timeline?.clips ?? []).find((c) => c.shotId === shotId);
const onDisk = (rel) => !!rel && fs.existsSync(path.join(folder, rel));
const logFile = path.join(userData, "generations", `${PROD}.json`);
const rows = () => { try { const j = JSON.parse(fs.readFileSync(logFile, "utf8")); return Array.isArray(j) ? j : j.rows ?? []; } catch { return []; } };

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_HIGGSFIELD_BUNDLED: "none" };
delete env.ELECTRON_RUN_AS_NODE;
const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)?.slice(0, 700)})`}`); };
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
/** Close the window as a user does (lessons: never kill a built app that may be writing). */
const quit = async () => { const gone = new Promise((r) => child.once("exit", r)); await page.evaluate(() => window.close()).catch(() => {}); if (!(await Promise.race([gone.then(() => true), sleep(10000).then(() => false)]))) child.kill(); await sleep(1500); };
const open = async () => {
  await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)):not(:has(.prod-video-panel)):not(:has(.prod-export-drafts)){display:none !important}" });
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
  await sleep(1500);
};
const goStep = async (title) => { await page.locator(".prod-step", { has: page.locator(".prod-step-title", { hasText: new RegExp(`^${title}$`) }) }).first().click(); await sleep(1500); };
const card = (number) => page.locator(".prod-board", { has: page.locator(".prod-board-number", { hasText: number }) }).first();
const markText = (within) => within.locator(".draft-mark").first().evaluate((el) => el.textContent.replace(/\s+/g, " ").trim()).catch(() => null);
const markButton = (within) => within.locator(".draft-bar-btn, .draft-chip").first();
const panel = () => page.locator("[data-draft-panel]");
const confirmBtn = () => page.locator("[data-draft-confirm]");
const confirmText = () => confirmBtn().evaluate((b) => b.textContent.trim()).catch(() => null);
const panelText = () => panel().evaluate((el) => el.textContent.replace(/\s+/g, " ").trim()).catch(() => "");
const choices = () => page.evaluate(() => [...document.querySelectorAll("[data-draft-panel] [data-choice]")].map((el) => `${el.dataset.choice} | ${el.textContent.replace(/\s+/g, " ").trim()}`));
const inWindow = (sel) => page.evaluate((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return !!r && r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5; }, sel);
/** True when the first match of `inner` lies inside the first match of `outer` on screen. */
const inside = async (inner, outer) => { const a = await inner.boundingBox(), b = await outer.boundingBox(); return !!a && !!b && a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1; };
const openGraph = async (number) => { await card(number).locator(".prod-board-nodes").click(); await page.locator('.react-flow__node[data-id="videogen"]').waitFor({ timeout: 15000 }); await sleep(1000);
  // The seeded shots have no saved layout (their nodes lie on top of each other): Tidy, as a user would.
  await page.locator(".prod-graph-head button", { hasText: /^Tidy$/ }).click(); await sleep(1500); };
const closeGraph = async () => { await page.locator(".prod-graph-head button", { hasText: /^Close$/ }).click(); await sleep(800); };
const shoot = (name) => page.screenshot({ path: path.join(outDir, name) });
const videoNode = () => page.locator('.react-flow__node[data-id="videogen"]');

try {
  await launch();
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  console.log(`Display scale: ${dpr}`);
  await open();

  /* ---- 1. The mark on the storyboard, and the countdown's three forms ---- */
  await until(async () => (await page.locator(".prod-board .draft-mark").count()) >= 5, 15000);
  const marks = {};
  for (const s of SEEDED) marks[s.number] = await markText(card(s.number));
  check("storyboard: every draft clip carries the mark, the frame-only shot does not", SEEDED.every((s) => /draft/i.test(marks[s.number] ?? "")) && (await card("0100").locator(".draft-mark").count()) === 0, marks);
  check("more than a day left reads in whole days (6d, 3d)", /6d/.test(marks["0400"] ?? "") && /3d/.test(marks["0600"] ?? ""), marks);
  check("the last day reads in hours (7h, and 1h for the one about to end)", /7h/.test(marks["0200"] ?? "") && /1h/.test(marks["0500"] ?? ""), marks);
  check("after the window it reads expired", /expired/i.test(marks["0300"] ?? ""), marks["0300"]);
  const barForm = (await card("0200").locator(".draft-bar").count()) === 1;
  console.log(`      (the storyboard card shows the ${barForm ? "bar" : "compact"} form at this size: "${marks["0200"]}")`);
  check("the mark sits inside its frame, over a white clip and a black one", await inside(card("0200").locator(".draft-mark").first(), card("0200").locator(".prod-board-frame").first()) && await inside(card("0600").locator(".draft-mark").first(), card("0600").locator(".prod-board-frame").first()));
  check("nothing was asked of the vendor's paid side by opening the project", creates().length === 0, creates());
  await shoot("01-storyboard-marks.png");

  /* ---- 2. A window that ends while its panel is open ---- */
  mood("cost-delay", 2500);
  await markButton(card("0500")).click();
  await panel().waitFor({ timeout: 10000 });
  check("while the vendor is asked for prices, the button reads Checking cost… and is disabled", (await confirmText()) === "Checking cost…" && await confirmBtn().isDisabled(), await confirmText());
  mood("cost-delay", false);
  check("0500: once the costs are in, the panel offers the upgrade", await until(async () => /^Upgrade to 1080p · 80 credits$/.test((await confirmText()) ?? ""), 20000), { confirm: await confirmText(), text: await panelText() });
  check("it says how long is left in minutes", /Expires in \d+ min\./.test(await panelText()), await panelText());
  await shoot("02-panel-about-to-expire.png");
  const ended = await until(async () => /Upgrade expired\./.test(await panelText()), Math.max(5000, EXPIRES["0500"] - Date.now() + 45000));
  check("the window ends with the panel open: the panel says so without being reopened", ended, await panelText());
  await until(async () => !/Checking/.test((await confirmText()) ?? "Checking"), 20000);
  const afterEnd = await choices();
  check("no upgrade is offered any more, only new takes", afterEnd.length > 0 && afterEnd.every((c) => c.startsWith("regenerate:")) && /Generate a new take/.test(await panelText()), afterEnd);
  check("nothing is chosen for the user and the button sends nothing", (await confirmText()) === "Pick a resolution" && await confirmBtn().isDisabled(), await confirmText());
  check("the storyboard mark changed too, with the app left open", /expired/i.test((await markText(card("0500"))) ?? ""), await markText(card("0500")));
  await shoot("03-panel-expired-while-open.png");
  await page.locator(".draft-panel-cancel").click(); await sleep(400);
  check("still nothing sent", creates().length === 0, creates());

  /* ---- 3. A 480p Seedance 2.5 job is a draft: the label, the price, what is sent ---- */
  mood("finish-in-wait", 1);
  await card("0100").locator(".prod-board-video").click();
  await page.locator(".prod-video-panel").waitFor({ timeout: 10000 });
  await page.locator('.prod-video-panel select[title="Video model"]').selectOption(M);
  const resSelect = page.locator(".prod-video-panel .prod-video-row select").first();
  await until(async () => (await resSelect.locator("option").count()) >= 3, 15000);
  const resLabels = await resSelect.locator("option").evaluateAll((os) => os.map((o) => `${o.value}=${o.textContent.trim()}`));
  check("classic dialog: 480p is offered as \"480p Draft\", the others plainly", resLabels.includes("480p=480p Draft") && resLabels.includes("720p=720p") && resLabels.includes("1080p=1080p"), resLabels);
  const goText = () => page.locator(".prod-video-panel .prod-edit-go").evaluate((b) => b.textContent.replace(/\s+/g, " ").trim());
  await resSelect.selectOption("720p");
  check("the price on Generate is the vendor's for 720p (35)", await until(async () => /35/.test(await goText()), 15000), await goText());
  await resSelect.selectOption("480p");
  check("and the vendor's for a draft at 480p (15)", await until(async () => /15/.test(await goText()) && !/35/.test(await goText()), 15000), await goText());
  const optionLabels = await page.locator(".prod-video-panel label").evaluateAll((ls) => ls.map((l) => (l.childNodes[0]?.textContent ?? "").trim()));
  check("there is no draft switch and no draft job field among the model's options: the resolution decides", optionLabels.length > 0 && !optionLabels.some((t) => /^draft/i.test(t)), optionLabels);
  await shoot("04-dialog-480p-draft.png");
  const costAsked = lines("costs.jsonl").filter((a) => flagOf(a, "resolution") === "480p").pop() ?? [];
  check("the price asked for 480p was the draft's price", flagOf(costAsked, "draft") === "true", costAsked);
  if (await page.locator(".prod-video-panel .prod-edit-go").isDisabled()) { await page.locator(".prod-video-prompt").click(); await page.keyboard.type("the camera pushes in slowly"); }
  await page.locator(".prod-video-panel .prod-edit-go").click();
  const landedDraft = await until(() => takes("s1").some((t) => t.draft?.jobId), 60000);
  const sentDraft = creates()[0] ?? [];
  check("what was sent: seedance_2_5 at 480p with --draft true", creates().length === 1 && sentDraft[0] === "seedance_2_5" && flagOf(sentDraft, "resolution") === "480p" && flagOf(sentDraft, "draft") === "true", sentDraft);
  const newDraft = takes("s1").find((t) => t.draft?.jobId);
  check("the clip is recorded as a draft: job, times, expiry seven days after the vendor's own time, what was sent, the measured size", landedDraft && !!newDraft
    && Math.abs(Date.parse(newDraft.draft.expiresAt) - Date.parse(newDraft.draft.createdAt) - 7 * DAY) < 1000
    && newDraft.draft.submitted?.args.includes("--draft") && newDraft.size?.width === 854 && newDraft.size?.height === 480 && newDraft.draft.credits?.estimated === 15, newDraft);
  check("its reference is kept as the upload the vendor holds, not as a file path", !!newDraft && newDraft.draft.submitted.media.length >= 1 && newDraft.draft.submitted.media.every((m) => /^upl-/.test(m.uploadId ?? "")), newDraft?.draft?.submitted?.media);
  check("the new draft shows the mark with 6 days left", await until(async () => /6d/.test((await markText(card("0100"))) ?? ""), 15000), await markText(card("0100")));
  mood("finish-in-wait", false);

  /* ---- 3b. Timeline strips and the animatic monitor, before anything is upgraded ---- */
  await goStep("Animatic");
  await until(async () => (await page.locator(".prod-tl-clip .draft-chip").count()) >= 5, 15000);
  const chipsBefore = (await page.locator(".prod-tl-clip .draft-chip").allTextContents()).map((t) => t.trim());
  check("timeline: each of the five draft clips carries the compact mark with its time left", chipsBefore.length === 5 && ["7h", "6d", "3d"].every((w) => chipsBefore.some((t) => t === `DRAFT · ${w}`)) && chipsBefore.filter((t) => t === "DRAFT · expired").length === 2, chipsBefore);
  check("the marks stay inside their clips", await page.evaluate(() => [...document.querySelectorAll(".prod-tl-clip .draft-chip")].every((c) => { const a = c.getBoundingClientRect(), b = c.closest(".prod-tl-clip").getBoundingClientRect(); return a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1; })));
  check("the animatic monitor shows the first shot's draft with the mark", await until(async () => /7h/.test((await markText(page.locator(".prod-animatic-preview"))) ?? ""), 10000), await markText(page.locator(".prod-animatic-preview")));
  await shoot("05a-timeline-marks.png");

  /* ---- 3c. Export: warned before it starts, with the live cost of upgrading them all ---- */
  await goStep("Assembly");
  await page.locator("button", { hasText: /^Build package$/ }).click();
  await page.locator(".prod-export-drafts").waitFor({ timeout: 10000 });
  const exportText = async () => (await page.locator(".prod-export-drafts").textContent()).replace(/\s+/g, " ").trim();
  const openList = await page.locator("[data-export-open] li").allTextContents(), expiredList = await page.locator("[data-export-expired] li").allTextContents();
  check("export: the dialog lists the three drafts that can still be upgraded and, apart, the two expired ones", /This export has 480p drafts/.test(await exportText()) && openList.length === 3 && ["0200", "0400", "0600"].every((n) => openList.some((t) => t.includes(n))) && expiredList.length === 2 && ["0300", "0500"].every((n) => expiredList.some((t) => t.includes(n))), { openList, expiredList });
  const allBtn = page.locator("[data-upgrade-all]");
  check("Upgrade all shows the vendor's combined price: three upgrades at 80 make 240", await until(async () => (await allBtn.textContent()).trim() === "Upgrade all to 1080p · 240 credits", 30000), await allBtn.textContent().catch(() => null));
  check("the dialog is inside the window", await inWindow(".prod-export-drafts"));
  await shoot("05b-export-warning.png");
  const beforeExport = creates().length;
  await page.locator(".prod-export-drafts button", { hasText: /^Export anyway$/ }).click();
  const manifest = path.join(folder, "out", "assembly", "MANIFEST.md");
  check("Export anyway builds the package", await until(() => fs.existsSync(manifest), 60000), fs.existsSync(path.join(folder, "out")) ? fs.readdirSync(path.join(folder, "out")) : null);
  const manifestText = fs.existsSync(manifest) ? fs.readFileSync(manifest, "utf8") : "";
  check("the manifest warns which clips are 480p drafts, the expired ones apart", /WARNING: 5 clips in this export are 480p drafts/.test(manifestText) && /Shot 0600/.test(manifestText) && /expired/i.test(manifestText), manifestText.split("\n").filter((l) => /WARNING/.test(l)));
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  const exportedFiles = walk(path.join(folder, "out"));
  const exported = exportedFiles.find((f) => /clips[\\/]0600\.mp4$/.test(f));
  check("the exported draft clip is the file as generated, byte for byte (nothing drawn into it)", !!exported && fs.readFileSync(exported).equals(fs.readFileSync(path.join(folder, "videos/0600-draft.mp4"))), exportedFiles.map((f) => path.relative(folder, f)));
  check("exporting sent nothing", creates().length === beforeExport, creates().length);
  await goStep("Storyboard");

  /* ---- 4. The panel: prices are checked live, nothing can be confirmed before they are known ---- */
  await markButton(card("0200")).click();
  await panel().waitFor({ timeout: 10000 });
  check("the button names the outcome and the price", await until(async () => (await confirmText()) === "Upgrade to 1080p · 80 credits", 40000) && await confirmBtn().isEnabled(), await confirmText());
  const offered = await choices();
  check("upgrades: 1080p for 80 and 4K for 140, as the same take", offered.some((c) => /^finalize:1080p \| 1080p — Finalize same take ?80 credits$/.test(c)) && offered.some((c) => /^finalize:4k \| 4K — Finalize same take ?140 credits$/.test(c)), offered);
  check("720p is under Other resolutions as a new take for 35, with the warning that it may differ", offered.some((c) => /^regenerate:720p \| 720p — Generate a new take ?35 credits$/.test(c)) && /Other resolutions/.test(await panelText()) && /may look different/.test(await panelText()), offered);
  check("no line calls a new take a finalize", offered.filter((c) => c.startsWith("regenerate:")).every((c) => !/Finalize/.test(c)), offered);
  check("title, what it is, and the time left", /Upgrade this draft/.test(await panelText()) && /Same take, finalized at higher resolution\./.test(await panelText()) && /Expires in 6h \d+m\./.test(await panelText()), await panelText());
  check("the panel is inside the window", await inWindow("[data-draft-panel]"));
  await shoot("05-upgrade-panel.png");

  /* ---- 5. Confirm twice in one breath: one job. The draft stays in use while it renders ---- */
  const before = creates().length;
  await page.evaluate(() => { const b = document.querySelector("[data-draft-confirm]"); b.click(); b.click(); });
  check("the upgrade is sent", await until(() => creates().length > before, 30000), creates().length);
  await sleep(4000);
  const sentFinal = creates()[before] ?? [];
  check("two clicks, one job at the vendor", creates().length === before + 1, creates().slice(before));
  check("what was sent: the draft named, 1080p, no draft switch", flagOf(sentFinal, "draft_job_id") === draftJob("0200") && flagOf(sentFinal, "resolution") === "1080p" && flagOf(sentFinal, "draft") === undefined, sentFinal);
  check("it is the draft's own request (its prompt, mode, length), not the node's later settings", flagOf(sentFinal, "prompt") === DRAFT_PROMPT && flagOf(sentFinal, "mode") === "omni_reference" && flagOf(sentFinal, "duration") === "5" && !sentFinal.includes("CHANGED AFTER THE DRAFT"), sentFinal);
  check("the reference rides as the upload the vendor already holds", flagOf(sentFinal, "image") === "upl-0200", sentFinal);
  check("the mark reads Upgrading to 1080p… and the draft is still the shot's clip", await until(async () => /upgrading/i.test((await markText(card("0200"))) ?? ""), 20000) && shotDoc("s2").videoPath === "videos/0200-draft.mp4", { mark: await markText(card("0200")), clip: shotDoc("s2").videoPath });
  await shoot("06-upgrading.png");
  // A second request from anywhere (another window, the agent) while one is out.
  const again = await page.evaluate(({ prod, rel }) => window.cascade.upgradeDraft(prod, { rel, resolution: "1080p", mode: "finalize" }).then(() => "resolved", (e) => String(e?.message ?? e)), { prod: PROD, rel: "videos/0200-draft.mp4" });
  await sleep(2500);
  check("asking again while it renders sends nothing more", creates().length === before + 1, { again, creates: creates().length });
  console.log(`      (the second request answered: ${String(again).slice(0, 200)})`);

  /* ---- 6. Close and reopen: the status is still there; the final then takes the draft's place ---- */
  const upgradeRow = () => rows().find((r) => r.receipt?.finalizesDraft === draftJob("0200"));
  check("the job is on record as rendering", await until(() => upgradeRow()?.state === "rendering", 30000), upgradeRow());
  await quit();
  await launch();
  await open();
  check("after a restart the mark still reads upgrading, with the countdown and the other marks as before", await until(async () => /upgrading/i.test((await markText(card("0200"))) ?? ""), 20000) && /6d/.test((await markText(card("0400"))) ?? "") && /expired/i.test((await markText(card("0300"))) ?? ""), { m200: await markText(card("0200")), m400: await markText(card("0400")) });
  const finalJob = jobs().find((j) => j.draftJobId === draftJob("0200"));
  finishJob(finalJob.id);
  const landed = await until(() => shotDoc("s2").videoPath !== "videos/0200-draft.mp4" && upgradeRow()?.state === "landed", 100000);
  const s2 = shotDoc("s2"), node2 = s2.graphVideoNodes[0], final2 = node2.gens[0];
  check("the final comes in and is the shot's clip", landed && onDisk(s2.videoPath) && final2.path === s2.videoPath, { clip: s2.videoPath, row: upgradeRow()?.state });
  check("same node, same slot, still selected, still tagged as a select, the node still feeds the output", node2.id === "vid0" && node2.gens.length === 1 && (node2.genIndex ?? 0) === 0 && final2.select === true && s2.graphOutputSource === "videogen" && s2.graphOutputVideoNodeId === "vid0", { gens: node2.gens.length, genIndex: node2.genIndex, select: final2.select });
  check("the final is 1920x1080, is not a draft, and names the draft it came from", final2.size?.width === 1920 && final2.size?.height === 1080 && !final2.draft && final2.fromDraft?.jobId === draftJob("0200") && final2.fromDraft?.path === "videos/0200-draft.mp4" && final2.jobId === finalJob.id, final2);
  const kept = final2.versions?.[0];
  check("the 480p draft is kept under it with its file, and names the final that replaced it", !!kept && kept.path === "videos/0200-draft.mp4" && onDisk(kept.path) && kept.draft?.replacedBy?.path === final2.path && kept.draft?.replacedBy?.resolution === "1080p", kept);
  const clip2 = clipOf("s2");
  check("the timeline clip plays the final at the same place with the same trims", clip2?.srcRel === final2.path && clip2.sourceInSec === TRIM.sourceInSec && clip2.sourceOutSec === TRIM.sourceOutSec && clip2.timelineStartSec === 0, clip2);
  check("the mark is gone from the upgraded shot", await until(async () => (await card("0200").locator(".draft-mark").count()) === 0, 15000), await markText(card("0200")));
  check("one job in all for this upgrade", creates().length === before + 1, creates().length);
  await shoot("07-upgraded-storyboard.png");

  /* ---- 7. Take history: the original draft, restored and put back ---- */
  await openGraph("0200");
  check("node graph: the video node shows the final with no mark", (await videoNode().locator(".draft-mark").count()) === 0);
  await videoNode().locator(".prod-graph-gen-history").click();
  await page.locator(".prod-graph-history").waitFor({ timeout: 10000 });
  const original = page.locator(".prod-graph-history .draft-original");
  check("history: the take lists \"Original 480p draft\" with View and Restore", await until(async () => (await original.count()) === 1, 10000) && /Original 480p draft/.test(await original.textContent()) && (await original.locator("button").allTextContents()).join("|") === "View|Restore", await original.textContent().catch(() => null));
  check("the name is readable in full (not cut short) and the line stays inside its tile's column", await original.locator(".draft-original-name").evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height > 0) && await inside(original, page.locator(".prod-graph-history-cell").first()));
  await shoot("08-history-original-draft.png");
  const finalRel = final2.path;
  await original.locator("button", { hasText: "Restore" }).click();
  check("Restore puts the draft back in the same slot and keeps the final under it, file and all", await until(() => shotDoc("s2").videoPath === "videos/0200-draft.mp4", 15000) && takes("s2").length === 1 && takes("s2")[0].versions?.[0]?.path === finalRel && onDisk(finalRel) && clipOf("s2").srcRel === "videos/0200-draft.mp4" && clipOf("s2").sourceInSec === TRIM.sourceInSec, { clip: shotDoc("s2").videoPath, takes: takes("s2") });
  await page.locator(".prod-graph-history-close").click(); await sleep(600);
  check("the restored draft is marked again", await until(async () => (await videoNode().locator(".draft-mark").count()) === 1, 10000), await markText(videoNode()));
  await markButton(videoNode()).click(); await sleep(600);
  if (await panel().count()) {
    check("its panel offers the kept final for free, and no second upgrade", /already upgraded to 1080p/.test(await panelText()) && (await choices()).every((c) => !c.startsWith("finalize:")), await panelText());
    await shoot("09-restored-draft-panel.png");
    await page.locator(".draft-panel-final button").click();
  }
  check("the final is put back: same state as after the upgrade, and nothing was sent or paid", await until(() => shotDoc("s2").videoPath === finalRel, 15000) && takes("s2")[0].path === finalRel && takes("s2")[0].versions?.[0]?.path === "videos/0200-draft.mp4" && clipOf("s2").srcRel === finalRel && creates().length === before + 1, { clip: shotDoc("s2").videoPath, creates: creates().length });
  await closeGraph();

  /* ---- 8. The mark on the other places a draft is seen ---- */
  await openGraph("0600");
  const outNode = page.locator('.react-flow__node[data-id="output"]');
  check("node graph: the video node and the output node carry the mark", await until(async () => (await videoNode().locator(".draft-mark").count()) === 1 && (await outNode.locator(".draft-mark").count()) === 1, 10000), { video: await markText(videoNode()), output: await markText(outNode) });
  check("the take strip marks the draft take", (await videoNode().locator(".prod-graph-gen-strip .draft-dot").count()) === 1);
  check("the mark stays inside the video node", await inside(videoNode().locator(".draft-mark").first(), videoNode()));
  await shoot("10-node-graph-marks.png");
  await videoNode().locator(".prod-graph-gen-history").click();
  await page.locator(".prod-graph-history").waitFor({ timeout: 10000 });
  check("take history: the draft take carries the compact mark with its tooltip", await until(async () => (await page.locator(".prod-graph-history .draft-chip").count()) === 1, 10000) && /480p draft — 3 days left to upgrade\./.test((await page.locator(".prod-graph-history .draft-chip").getAttribute("title")) ?? ""), await page.locator(".prod-graph-history .draft-chip").getAttribute("title").catch(() => null));
  await shoot("11-history-compact-mark.png");
  await page.locator(".prod-graph-history-close").click(); await sleep(500);
  await closeGraph();
  await card("0600").locator(".prod-board-zoom").click(); await sleep(1200);
  check("the large preview carries the bar with Upgrade", await until(async () => (await page.locator(".media-lightbox-video-host .draft-bar").count()) === 1, 8000) && /480p Draft · 3d left/.test((await markText(page.locator(".media-lightbox-video-host"))) ?? ""), await markText(page.locator(".media-lightbox-video-host")));
  check("the preview's own Close button is not under the bar, and Upgrade is not under Close", await page.evaluate(() => {
    const top = (el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === el || el.contains(hit)); };
    const close = document.querySelector(".media-lightbox-close"), up = document.querySelector(".media-lightbox-video-host .draft-bar-btn");
    const a = close.getBoundingClientRect(), b = up.getBoundingClientRect();
    return top(close) && top(up) && (a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom);
  }));
  await shoot("12-preview-bar.png");
  await page.keyboard.press("Escape"); await sleep(600);

  /* ---- 9. The answer to a submission is lost: the vendor is asked before anything is sent again ---- */
  mood("finish-in-wait", 1); mood("lose-answer", 1);
  const beforeLost = creates().length;
  await markButton(card("0400")).click();
  await until(async () => (await confirmText()) === "Upgrade to 1080p · 80 credits", 30000);
  await page.locator('[data-draft-panel] [data-choice="finalize:4k"] input').check();
  check("choosing 4K changes the button to its outcome and price", await until(async () => (await confirmText()) === "Upgrade to 4K · 140 credits", 5000), await confirmText());
  await confirmBtn().click();
  const lostLanded = await until(() => takes("s4")[0]?.fromDraft?.jobId === draftJob("0400"), 90000);
  mood("lose-answer", false); mood("finish-in-wait", false);
  const sentLost = creates()[beforeLost] ?? [];
  check("the job the vendor took is found in its list and collected: the final lands", lostLanded && shotDoc("s4").videoPath === takes("s4")[0].path && takes("s4")[0].versions?.[0]?.path === "videos/0400-draft.mp4", { clip: shotDoc("s4").videoPath, take: takes("s4")[0] });
  check("it was sent once, never again", creates().length === beforeLost + 1 && jobs().filter((j) => j.draftJobId === draftJob("0400")).length === 1, creates().slice(beforeLost));
  check("a reference with no upload on record is taken from the vendor's record of the draft", flagOf(sentLost, "image") === "upl-0400" && flagOf(sentLost, "resolution") === "4k" && flagOf(sentLost, "draft_job_id") === draftJob("0400"), sentLost);

  /* ---- 10. An expired draft: only a new take, and it is not called an upgrade ---- */
  mood("finish-in-wait", 1);
  const beforeNew = creates().length;
  await markButton(card("0300")).click();
  check("0300 (expired): the panel says so and offers only new takes", await until(async () => (await choices()).length > 0 && !/Checking/.test((await confirmText()) ?? "Checking"), 30000) && (await choices()).every((c) => c.startsWith("regenerate:")) && /The upgrade window has ended/.test(await panelText()), { choices: await choices(), text: await panelText() });
  await page.locator('[data-draft-panel] [data-choice="regenerate:720p"] input').check();
  check("the button names it a new take, with its price", await until(async () => (await confirmText()) === "Generate new 720p take · 35 credits", 5000), await confirmText());
  await shoot("13-expired-panel.png");
  await confirmBtn().click();
  const newTake = await until(() => takes("s3").length === 2, 90000);
  mood("finish-in-wait", false);
  const sentNew = creates()[beforeNew] ?? [];
  check("what was sent is a plain 720p job from the draft's request: no draft named, no draft switch", creates().length === beforeNew + 1 && flagOf(sentNew, "resolution") === "720p" && flagOf(sentNew, "draft_job_id") === undefined && flagOf(sentNew, "draft") === undefined && flagOf(sentNew, "prompt") === DRAFT_PROMPT, sentNew);
  check("it joins the node as a new take; the expired draft is untouched and still has its file", newTake && takes("s3").some((t) => t.path === "videos/0300-draft.mp4" && t.draft && !t.draft.replacedBy) && takes("s3").some((t) => !t.draft && !t.fromDraft) && onDisk("videos/0300-draft.mp4"), takes("s3"));

  /* ---- 11. The timeline and the monitor after the upgrades: the upgraded clips are no longer marked ---- */
  await goStep("Animatic");
  const chipsAfter = async () => (await page.locator(".prod-tl-clip .draft-chip").allTextContents()).map((t) => t.trim());
  check("timeline: the two upgraded clips lost the mark, the drafts kept it", await until(async () => { const c = await chipsAfter(); return c.length >= 2 && c.length < chipsBefore.length && !c.some((t) => /7h|6d/.test(t)); }, 15000), { before: chipsBefore, after: await chipsAfter() });
  check("the animatic monitor shows no mark on the upgraded first shot", (await page.locator(".prod-animatic-preview .draft-mark").count()) === 0, await markText(page.locator(".prod-animatic-preview")));
  await shoot("15-timeline-after-upgrades.png");

  /* ---- 13. An old CLI and no bundled copy: the upgrade is off, with the reason, and nothing is sent ---- */
  await quit();
  fs.writeFileSync(path.join(cwd, "ver.txt"), "higgsfield 1.1.25 (0a1b2c3) built 2026-10-02");
  await launch();
  await open();
  await goStep("Storyboard");
  const beforeOld = creates().length;
  await markButton(card("0600")).click();
  await panel().waitFor({ timeout: 10000 });
  await until(async () => !/Checking/.test((await confirmText()) ?? "Checking"), 30000);
  const oldText = await panelText(), oldChoices = await choices();
  check("CLI 1.1.25: the panel says an upgrade needs 1.2.3 or newer and what was found", /needs the Higgsfield CLI 1\.2\.3 or newer/.test(oldText) && /1\.1\.25/.test(oldText), oldText);
  check("no upgrade can be confirmed", !oldChoices.some((c) => c.startsWith("finalize:") && /\d+ credits$/.test(c)) && !/^Upgrade to/.test((await confirmText()) ?? ""), { oldChoices, confirm: await confirmText() });
  await shoot("16-old-cli.png");
  await page.locator(".draft-panel-cancel").click(); await sleep(300);
  const refused = await page.evaluate(({ prod, rel }) => window.cascade.upgradeDraft(prod, { rel, resolution: "1080p", mode: "finalize" }).then(() => "resolved", (e) => String(e?.message ?? e)), { prod: PROD, rel: "videos/0600-draft.mp4" });
  await sleep(2000);
  check("a request sent all the same is refused before anything leaves, and the draft is unchanged", creates().length === beforeOld && shotDoc("s6").videoPath === "videos/0600-draft.mp4" && takes("s6").some((t) => t.path === "videos/0600-draft.mp4" && t.draft && !t.draft.replacedBy) && takes("s6").length === 7, { refused, creates: creates().length });
  console.log(`      (refusal: ${String(refused).slice(0, 300)})`);

  check("the vendor was asked for four jobs in all: one draft, two upgrades, one new take", creates().length === 4, creates().map((a) => `${flagOf(a, "resolution")}${flagOf(a, "draft") ? " draft" : ""}${flagOf(a, "draft_job_id") ? " finalize" : ""}`));
  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check(`the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, dprEnd);
  await quit();
} catch (e) { failed++; console.log("ERROR", String(e?.stack ?? e?.message ?? e).slice(0, 900)); try { await shoot("99-error.png"); } catch { /* no page */ } } finally { await sleep(1000); try { child?.kill(); } catch { /* gone */ } server.close(); }
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
// `--keep` leaves the throwaway profile, production and fake vendor on disk, to look at after a failure.
if (process.argv.includes("--keep")) console.log(`Kept: ${[userData, folder, cwd].join(" | ")}`);
else for (const d of [userData, folder, cwd]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);
