/**
 * End-to-end check of the Mograph Assistant in the BUILT app, with an isolated
 * profile, a local stand-in for the model API and one for the voice service
 * (no real keys, no network). Drives the real UI with Playwright over CDP:
 *
 *   1. a prompt becomes a rendered 2D animation: the agent's first spec has a
 *      real fault, the app's render check finds it, a fix pass repairs it, and
 *      a cost readout follows
 *   2. dragging a keyframe in the timeline changes the render, with no model
 *      call and no code; undo, easing and loop-a-section work
 *   3. a demo built on a real screenshot of this app shows those pixels
 *      exactly (compared pixel for pixel against the recorder's own frame)
 *   4. voiceover is generated from the narration and laid under the video
 *   5. the video records to an MP4 that ffmpeg reads back (H.264 + AAC)
 *   6. Chat still answers with its own tools and Production Assistant opens
 *
 *   npm run build
 *   node scripts/mograph-verify.mjs [--out ../tasks/screenshots] [--port 9341]
 *
 * Output: <out>/<timestamp>-mograph/*.png, the exported video, report.json.
 * Exit 1 if a check fails or a renderer/main error was logged. This proves the
 * pipeline; what a real model writes for a prompt needs a real key (see
 * scripts/mograph-live.mjs).
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
const port = Number(arg("--port", "9341"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-mograph`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-mograph-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-mograph-scratch-"));
// (Not named after the feature: the chat's instructions quote this path, and the script checks they do not mention it.)
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-verify-ws-"));
fs.writeFileSync(path.join(workspace, "notes.txt"), "a folder for the chat to work in\n", "utf8");
fs.mkdirSync(outDir, { recursive: true });
if (!fs.existsSync(path.join(appDir, "out", "main", "index.js"))) {
  console.error("No build found: run `npm run build` in app/ first.");
  process.exit(2);
}

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const TTS_KEY = `sk_${randomBytes(24).toString("hex")}`;

const checks = [];
const problems = [];
const shots = [];
const processOutput = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- the stand-in model: scripted the way an agent would work ---------- */
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
/** The request being worked on: the user's words, and the tool results that came back so far. */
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
    // Screenshots a tool hands the model travel beside its result, in the same user turn.
    images: after.filter((b) => b.type === "image").length + results.reduce((n, b) => n + (Array.isArray(b.content) ? b.content.filter((c) => c.type === "image").length : 0), 0),
  };
}
const use = (name, input) => ({ type: "tool_use", id: `toolu_${rand(6)}`, name, input });

const titleSpec = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "A title card: text and a line, with no real software to show." },
  meta: { title: "Northwind", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "title", type: "text", text: "Northwind", fontWeight: 700, align: "center", props: { x: 0, y: 250, width: 1280, fontSize: 96, color: "#f0f6fc", opacity: 0 } },
    { id: "rule", type: "shape", shape: "rect", origin: "left", props: { x: 440, y: 380, width: 400, height: 6, radius: 3, fill: "#a371f7", scaleX: 0 } },
    // The fault: the tagline starts at x 900 and is 800 wide, so it runs off the right edge.
    { id: "tagline", type: "text", text: "Ship your data anywhere", align: "center", props: { x: 900, y: 420, width: 800, fontSize: 36, color: "#8b949e", opacity: 0 } },
  ],
  tracks: [
    { target: "title", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 800, value: 1, ease: "outCubic" }] },
    { target: "title", property: "y", keyframes: [{ t: 0, value: 290 }, { t: 800, value: 250, ease: "outCubic" }] },
    { target: "rule", property: "scaleX", keyframes: [{ t: 600, value: 0 }, { t: 1500, value: 1, ease: "outExpo" }] },
    { target: "tagline", property: "opacity", keyframes: [{ t: 1400, value: 0 }, { t: 2100, value: 1, ease: "outCubic" }] },
  ],
};

/** A demo over a real screenshot: full view first (scale 1), then a zoom to the control. */
function demoSpec(asset, target) {
  const W = asset.width;
  const H = asset.height;
  const CW = W + (W % 2);
  const CH = H + (H % 2);
  const s = 2;
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  const camX = Math.round(Math.min(0, Math.max(CW - W * s, CW / 2 - cx * s)));
  const camY = Math.round(Math.min(0, Math.max(CH - H * s, CH / 2 - cy * s)));
  return {
    version: 1,
    kind: "2d",
    approach: { id: "screenshots", reason: "The project has a real screenshot of the app, so the demo animates those pixels instead of redrawing them." },
    meta: { title: "Sending a message", width: CW, height: CH, fps: 30, durationMs: 5000, background: "#0b0d12" },
    elements: [
      { id: "screen", type: "group", origin: "top left", props: { x: 0, y: 0, width: W, height: H, scale: 1 } },
      { id: "shot", type: "image", parent: "screen", src: asset.rel, props: { x: 0, y: 0 } },
      { id: "ring", type: "highlight", parent: "screen", mode: "outline", props: { x: target.x - 6, y: target.y - 6, width: target.width + 12, height: target.height + 12, radius: 10, stroke: "#ffd33d", strokeWidth: 4, opacity: 0 } },
      { id: "pointer", type: "cursor", parent: "screen", style: "arrow", props: { x: Math.round(cx - 220), y: Math.round(cy - 160), opacity: 0 } },
      { id: "caption-bg", type: "shape", shape: "rect", props: { x: Math.round(CW / 2 - 250), y: 40, width: 500, height: 64, radius: 12, fill: "rgba(0,0,0,0.72)", opacity: 0 } },
      { id: "caption", type: "text", text: "Press Send", fontWeight: 600, align: "center", props: { x: Math.round(CW / 2 - 250), y: 54, width: 500, fontSize: 30, color: "#ffffff", opacity: 0 } },
    ],
    tracks: [
      { target: "screen", property: "scale", keyframes: [{ t: 1200, value: 1 }, { t: 2100, value: s, ease: "inOutCubic" }] },
      { target: "screen", property: "x", keyframes: [{ t: 1200, value: 0 }, { t: 2100, value: camX, ease: "inOutCubic" }] },
      { target: "screen", property: "y", keyframes: [{ t: 1200, value: 0 }, { t: 2100, value: camY, ease: "inOutCubic" }] },
      { target: "ring", property: "opacity", keyframes: [{ t: 2200, value: 0 }, { t: 2400, value: 1, ease: "outCubic" }, { t: 4400, value: 1 }, { t: 4700, value: 0, ease: "inCubic" }] },
      { target: "pointer", property: "opacity", keyframes: [{ t: 2300, value: 0 }, { t: 2500, value: 1 }] },
      { target: "pointer", property: "x", keyframes: [{ t: 2500, value: Math.round(cx - 220) }, { t: 3200, value: Math.round(cx), ease: "inOutCubic" }] },
      { target: "pointer", property: "y", keyframes: [{ t: 2500, value: Math.round(cy - 160) }, { t: 3200, value: Math.round(cy), ease: "inOutCubic" }] },
      { target: "pointer", property: "press", keyframes: [{ t: 3350, value: 0 }, { t: 3450, value: 1, ease: "outQuad" }, { t: 3600, value: 0, ease: "inQuad" }] },
      { target: "caption-bg", property: "opacity", keyframes: [{ t: 2300, value: 0 }, { t: 2600, value: 1, ease: "outCubic" }] },
      { target: "caption", property: "opacity", keyframes: [{ t: 2300, value: 0 }, { t: 2600, value: 1, ease: "outCubic" }] },
    ],
    narration: [
      { t: 300, text: "This is the chat." },
      { t: 2400, text: "Type a message and press Send." },
    ],
  };
}

/** Where the control is in the screenshot; set once the screenshot has been taken. */
let demoTarget = null;
const seen = { title: [], demo: [], three: [], chat: [] };
function respond(body) {
  const turn = turnOf(body);
  const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
  if (!systemOf(body).includes("You are the Mograph Assistant")) {
    if (!body?.tools?.length) return { blocks: [{ type: "text", text: "Chat check" }], usage: usage(30, 4) };
    seen.chat.push(body);
    return { blocks: [{ type: "text", text: "Chat is still here, answering as before." }], usage: usage(900, 12) };
  }
  if (/Northwind/.test(turn.text)) {
    seen.title.push({ body, turn });
    if (turn.results.length === 0) return { blocks: [{ type: "text", text: "I'll build this as a title card." }, use("mograph_set_spec", { spec: titleSpec })], usage: usage(5200, 640) };
    if (turn.results.length === 1) return { blocks: [use("mograph_patch_spec", { ops: [{ op: "replace", path: "/elements/2/props/x", value: 240 }] })], usage: usage(6400, 70) };
    return { blocks: [{ type: "text", text: "**Approach:** explainer, because this is a title card with no real software in it.\n**What it shows:** the name fades up, a line draws under it, then the tagline appears.\n**Length:** 4 s, 1280 × 720, 30 fps.\n**Still wrong:** nothing.\nDrag the keyframes in the timeline to retime it, or ask for changes." }], usage: usage(6900, 90) };
  }
  if (/screenshot/i.test(turn.text)) {
    seen.demo.push({ body, turn });
    if (turn.results.length === 0) return { blocks: [use("mograph_list_assets", {})], usage: usage(5300, 30) };
    if (turn.results.length === 1) {
      const m = /(assets\/\S+\.png)\s+(\d+)x(\d+)/.exec(turn.results[0]);
      if (!m) return { blocks: [{ type: "text", text: "I could not find a screenshot in the assets." }], usage: usage(5400, 20) };
      return { blocks: [use("mograph_set_spec", { spec: demoSpec({ rel: m[1], width: Number(m[2]), height: Number(m[3]) }, demoTarget) })], usage: usage(5600, 900) };
    }
    return { blocks: [{ type: "text", text: "**Approach:** screenshots, because the project has a real screenshot of the app.\n**What it shows:** the whole window, then a zoom to the Send button, which is ringed and clicked.\n**Length:** 5 s.\n**Still wrong:** nothing." }], usage: usage(7200, 80) };
  }
  if (/\b3D\b/.test(turn.text)) {
    seen.three.push({ body, turn });
    // As the skill says: load the 3D reference first, then write the scene from it.
    if (turn.results.length === 0) return { blocks: [use("read_skill", { name: "mograph", file: "references/spec-3d.md" })], usage: usage(5300, 40) };
    if (turn.results.length === 1) {
      const m = /```json\n([\s\S]*?)```/.exec(turn.results[0]);
      if (!m) return { blocks: [{ type: "text", text: "The 3D reference could not be loaded." }], usage: usage(5400, 20) };
      return { blocks: [use("mograph_set_spec", { spec: JSON.parse(m[1]) })], usage: usage(8200, 1100) };
    }
    return { blocks: [{ type: "text", text: "**Approach:** three, because the request is for 3D shapes and a camera move.\n**What it shows:** a cube and a ring pop in and turn while the camera arcs around them; a title fades in.\n**Length:** 5 s.\n**Still wrong:** nothing." }], usage: usage(9600, 80) };
  }
  return { blocks: [{ type: "text", text: "(stand-in: no script for this request)" }], usage: usage(10, 5) };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- the stand-in voice service: real MP3 audio, made here with ffmpeg ---------- */
const clipFile = path.join(scratch, "clip.mp3");
const made = spawnSync(ffmpegBin, ["-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=1.2", "-c:a", "libmp3lame", "-b:a", "128k", clipFile], { encoding: "utf8" });
if (made.status !== 0) {
  console.error(`Could not make the stand-in audio clip: ${made.stderr?.slice(-400)}`);
  process.exit(2);
}
const voiceRequests = [];
const voiceServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const record = { method: req.method, url: req.url, keyOk: req.headers["xi-api-key"] === TTS_KEY, body: Buffer.concat(chunks).toString("utf8") };
  voiceRequests.push(record);
  if (!record.keyOk) return void res.writeHead(401).end("{}");
  if (req.method === "GET" && req.url === "/v1/voices") {
    res.writeHead(200, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ voices: [{ voice_id: "standInVoice01", name: "Stand-in voice" }] }));
  }
  if (req.method === "POST" && req.url?.startsWith("/v1/text-to-speech/standInVoice01")) {
    res.writeHead(200, { "content-type": "audio/mpeg" });
    return void res.end(fs.readFileSync(clipFile));
  }
  res.writeHead(404).end("{}");
});
await new Promise((r) => voiceServer.listen(0, "127.0.0.1", r));
const voiceUrl = `http://127.0.0.1:${voiceServer.address().port}`;

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url, CASCADE_ELEVENLABS_BASE_URL: voiceUrl };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronPath, [appDir], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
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
    problems.push("the app did not exit when its window was closed (a hidden window kept it alive?); it was killed");
    child.kill();
    await exited;
  }
  await sleep(800);
}
async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
  return file;
}
const tab = (page, name) => page.getByRole("tab", { name, exact: true }).first();
const stageFrame = (page) => page.frames().find((f) => /mograph-stage\.html/.test(f.url()));
const project = (page, id) => page.evaluate((pid) => window.cascade.openMograph(pid), id);
const timeMs = async (page) => {
  const m = /^(\d+):(\d+)\.(\d+)/.exec((await page.locator('[data-testid="mograph-time"]').textContent()) ?? "");
  return m ? Number(m[1]) * 60_000 + Number(m[2]) * 1000 + Number(m[3]) * 10 : NaN;
};
/** Put the playhead at a time by clicking the ruler there, as an artist would. */
async function scrubTo(page, ms, durationMs) {
  const box = await page.locator('[data-testid="mograph-ruler"]').boundingBox();
  await page.mouse.click(box.x + (ms / durationMs) * box.width, box.y + box.height / 2);
  await sleep(250);
}
const opacityOf = (page, id) => stageFrame(page).evaluate((el) => Number(getComputedStyle(document.querySelector(`[data-el="${el}"]`)).opacity), id);
async function sendPrompt(page, text) {
  const box = page.locator(".mg-composer textarea");
  await box.fill(text);
  await box.press("Enter");
}
/** Compare two PNGs pixel by pixel inside the app (it has a PNG decoder; this script does not). */
function comparePngs(page, a, b, region) {
  return page.evaluate(
    async ({ a64, b64, region }) => {
      const load = async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return { w: c.width, h: c.height, g };
      };
      const A = await load(a64);
      const B = await load(b64);
      const w = region?.w ?? Math.min(A.w, B.w);
      const h = region?.h ?? Math.min(A.h, B.h);
      const da = A.g.getImageData(0, 0, w, h).data;
      const db = B.g.getImageData(0, 0, w, h).data;
      let differing = 0;
      let maxDiff = 0;
      let sum = 0;
      const colors = new Set();
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]));
        if (d) differing++;
        if (d > maxDiff) maxDiff = d;
        sum += d;
        if (colors.size < 5000) colors.add((da[i] << 16) | (da[i + 1] << 8) | da[i + 2]);
      }
      return { a: [A.w, A.h], b: [B.w, B.h], compared: [w, h], pixels: w * h, differing, maxDiff, meanDiff: sum / (w * h), colorsInA: colors.size };
    },
    { a64: a.toString("base64"), b64: b.toString("base64"), region }
  );
}
const outFile = (id, file) => path.join(userData, "mographs", id, "out", file);

let run;
let exportedCopy = null;
try {
  run = await launch();
  const { page } = run;

  /* ---------- provider: the same Settings every surface uses ---------- */
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const providersButton = () => page.locator(".settings-rail-scroll button").filter({ hasText: /^\s*Providers\s*$/ });
  if (!(await providersButton().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await providersButton().first().click({ timeout: 5000 });
  const panel = page.locator("#settings-panel-providers");
  const providerOptions = await panel.locator("select").first().locator("option").allTextContents();
  check("5", "OpenRouter is offered in the same provider list as the others (GPT and other models)", providerOptions.includes("OpenRouter") && ["Gab.ai", "Cheaper Inference", "OpenAI", "Anthropic"].every((l) => providerOptions.includes(l)), providerOptions.join(", "));
  await panel.locator("select").first().selectOption("anthropic");
  await panel.locator('input[type="password"]').fill(KEY);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  /* ---------- the three tabs ---------- */
  const tabNames = await page.locator(".view-tabs [role=tab]").allTextContents();
  check("2", "Mograph Assistant is a third tab after Chat and Production Assistant", JSON.stringify(tabNames.map((t) => t.trim())) === JSON.stringify(["Chat", "Production Assistant", "Mograph Assistant"]), tabNames.join(" | "));
  await page.locator(".composer textarea").first().waitFor({ timeout: 10_000 });
  await sleep(600);
  // A real screenshot of real software: this app's own Chat view. It becomes the demo's source pixels.
  const productShot = await page.screenshot();
  fs.writeFileSync(path.join(outDir, "01-chat-before.png"), productShot);
  shots.push(path.join(outDir, "01-chat-before.png"));
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const sendBox = await page.locator(".composer .send, .composer button").last().boundingBox();
  demoTarget = { x: Math.round(sendBox.x * dpr), y: Math.round(sendBox.y * dpr), width: Math.round(sendBox.width * dpr), height: Math.round(sendBox.height * dpr) };

  await tab(page, "Mograph Assistant").click();
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  await sleep(800);
  await shot(page, "02-mograph-first-open");
  const list0 = await page.evaluate(() => window.cascade.listMographs());
  check("2", "the first visit opens a starter project that already plays", list0.length === 1 && !!stageFrame(page), `${list0.length} project(s)`);
  const pid = list0[0].id;

  /* ---------- 1. prompt -> spec -> render check -> fix pass -> cost ---------- */
  const PROMPT = "A 4-second title card for a product called Northwind: dark background, the name fades up, a thin accent line draws under it, then a tagline.";
  await sendPrompt(page, PROMPT);
  await page.locator('[data-testid="mograph-cost"]').waitFor({ timeout: 90_000 });
  await page.locator(".mg-composer .send").waitFor({ timeout: 30_000 });
  await sleep(500);
  const t = seen.title;
  const firstReq = t[0]?.body;
  const toolNames = (firstReq?.tools ?? []).map((x) => x.name).sort();
  check("2", "the Mograph agent has its own tools and none of Chat's (no file, shell or media tools)", toolNames.length >= 6 && toolNames.every((n) => n.startsWith("mograph_") || n === "read_skill"), toolNames.join(", "));
  check("4", "the agent runs on the mograph skill: schema, approach table and fix-pass rule are in its instructions", /## 2\. Choosing the approach/.test(systemOf(firstReq)) && /"version": 1/.test(systemOf(firstReq)) && /at most 3 fix passes/.test(systemOf(firstReq)), `${systemOf(firstReq).length} characters of instructions`);
  check("1", "the first spec was saved and rendered, and the render check found the real fault in it", /^Saved \(first version of this request\)/.test(t[1]?.turn.results[0] ?? "") && /Text "tagline" is cut off at the right edge/.test(t[1]?.turn.results[0] ?? ""), (t[1]?.turn.results[0] ?? "").split("\n").find((l) => /cut off/.test(l)) ?? "no such line");
  check("1", "render screenshots went back to the model with the check (it can see images)", (t[1]?.turn.images ?? 0) >= 2, `${t[1]?.turn.images ?? 0} screenshots attached to the first result`);
  check("4", "one fix pass repaired it: the second render check passed", /^Saved \(fix pass 1 of 3\)/.test(t[2]?.turn.results[1] ?? "") && /Render check passed/.test(t[2]?.turn.results[1] ?? ""), (t[2]?.turn.results[1] ?? "").split("\n")[0]);
  const p1 = await project(page, pid);
  check("3", "what was saved is a valid versioned spec with the approach and its reason", p1.spec.version === 1 && p1.spec.approach.id === "explainer" && p1.spec.approach.reason.length > 10 && p1.spec.elements[2].props.x === 240, `approach: ${p1.spec.approach.id} — ${p1.spec.approach.reason}`);
  const status = (await page.locator('[data-testid="mograph-status"]').textContent()) ?? "";
  const costText = (await page.locator('[data-testid="mograph-cost"]').textContent()) ?? "";
  const cost = p1.costs[p1.costs.length - 1];
  check("9", "a cost readout follows the generation: dollars, tokens in and out, model calls, fix passes", !!cost && cost.modelCalls === 3 && cost.inputTokens === 18500 && cost.outputTokens === 800 && cost.fixPasses === 1 && typeof cost.costUsd === "number" && cost.costUsd > 0 && /\$\d/.test(costText), `${costText.trim()} | ${status.replace(costText, "").trim()}`);
  const transcript = (await page.locator(".mg-chat").textContent()) ?? "";
  check("4", "the agent states which approach it picked and why, and the transcript shows the cost line", /Approach:\s*explainer, because/.test(transcript) && /Generation cost: \$/.test(transcript));
  // The render itself: what the preview shows is what was asked for.
  await scrubTo(page, 3000, 4000);
  const rendered = await stageFrame(page).evaluate(() => {
    const box = (id) => {
      const el = document.querySelector(`[data-el="${id}"]`);
      const r = el.getBoundingClientRect();
      return { text: el.textContent, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), opacity: Number(getComputedStyle(el).opacity) };
    };
    return { title: box("title"), tagline: box("tagline"), rule: box("rule"), bg: getComputedStyle(document.body).backgroundColor, w: window.innerWidth, h: window.innerHeight };
  });
  check("1", "the render matches the prompt: name, line and tagline are on screen, inside the frame, at 3 s", rendered.title.text === "Northwind" && rendered.title.opacity === 1 && rendered.tagline.text === "Ship your data anywhere" && rendered.tagline.opacity === 1 && rendered.tagline.right <= 1280 && rendered.tagline.left >= 0 && rendered.rule.right - rendered.rule.left >= 398 && rendered.rule.top > rendered.title.top && rendered.tagline.top > rendered.rule.top, JSON.stringify({ title: rendered.title, rule: rendered.rule, tagline: rendered.tagline }));
  await shot(page, "03-generated-title-card");

  /* ---------- 2. the artist drags a keyframe; the render follows ---------- */
  const requestsBefore = stub.requests.length;
  await scrubTo(page, 600, 4000);
  const at600 = await timeMs(page);
  const opacityBefore = await opacityOf(page, "title");
  const marker = page.locator('[data-kf="0:1"]');
  const laneBefore = await marker.evaluate((el) => el.parentElement.getBoundingClientRect().width);
  await marker.click(); // select it: the inspector opens under the timeline
  await sleep(300);
  const mb = await marker.boundingBox();
  const laneWidth = await marker.evaluate((el) => el.parentElement.getBoundingClientRect().width);
  check("6", "selecting a keyframe does not rescale the timeline under the pointer", Math.abs(laneWidth - laneBefore) < 0.5, `lane ${laneBefore}px before, ${laneWidth}px after`);
  const dx = Math.round(laneWidth * 0.25); // a quarter of the timeline: 1000 ms later
  await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(mb.x + mb.width / 2 + (dx * i) / 10, mb.y + mb.height / 2);
  await page.mouse.up();
  await sleep(1000); // the debounced save
  const p2 = await project(page, pid);
  const newT = p2.spec.tracks[0].keyframes[1].t;
  const expectedT = 800 + (dx / laneWidth) * 4000;
  const opacityAfter = await opacityOf(page, "title");
  check("6", "dragging a keyframe marker retimes it in the saved spec", Math.abs(newT - expectedT) <= 40 && p2.rev > p1.rev, `keyframe moved from 800 ms to ${newT} ms (dragged ${dx}px of a ${Math.round(laneWidth)}px lane)`);
  check("6", "the render updates with no code touched and no model call", opacityAfter < opacityBefore - 0.1 && stub.requests.length === requestsBefore && Math.abs((await timeMs(page)) - at600) < 1, `title opacity at ${at600} ms: ${opacityBefore.toFixed(3)} before, ${opacityAfter.toFixed(3)} after; model requests during the drag: ${stub.requests.length - requestsBefore}`);
  const onlyChange = JSON.stringify({ ...p2.spec, tracks: p2.spec.tracks.map((tr, i) => (i === 0 ? { ...tr, keyframes: tr.keyframes.map((k, j) => (j === 1 ? { ...k, t: 800 } : k)) } : tr)) }) === JSON.stringify(p1.spec);
  check("6", "that one keyframe time is the only thing that changed in the spec", onlyChange);
  await shot(page, "04-keyframe-dragged");

  // The selected keyframe's easing: pick a spring.
  await page.locator('[data-testid="mograph-ease"]').selectOption("type:spring");
  await sleep(900);
  const p3 = await project(page, pid);
  check("6", "the easing picker sets a spring on the selected keyframe", p3.spec.tracks[0].keyframes[1].ease?.type === "spring", JSON.stringify(p3.spec.tracks[0].keyframes[1].ease));
  await page.locator('[data-testid="mograph-ease"]').selectOption("type:steps");
  await sleep(300);
  await page.locator('[data-testid="mograph-ease"]').selectOption("type:irregular");
  await sleep(900);
  const p3b = await project(page, pid);
  check("6", "steps and irregular eases are offered too", p3b.spec.tracks[0].keyframes[1].ease?.type === "irregular", JSON.stringify(p3b.spec.tracks[0].keyframes[1].ease));
  await shot(page, "05-easing-picker");

  // Undo: three ease changes and the drag, back to what the agent wrote.
  for (let i = 0; i < 4; i++) await page.locator('[data-testid="mograph-undo"]').click();
  await sleep(1000);
  const p4 = await project(page, pid);
  check("6", "undo steps back through the edits to the agent's version (one step per drag)", JSON.stringify(p4.spec) === JSON.stringify(p1.spec) && Math.abs((await opacityOf(page, "title")) - opacityBefore) < 0.001, `keyframe back at ${p4.spec.tracks[0].keyframes[1].t} ms`);

  // Loop a section: Shift-drag on the ruler, then play.
  const ruler = await page.locator('[data-testid="mograph-ruler"]').boundingBox();
  await page.keyboard.down("Shift");
  await page.mouse.move(ruler.x + ruler.width * 0.25, ruler.y + ruler.height / 2);
  await page.mouse.down();
  await page.mouse.move(ruler.x + ruler.width * 0.4, ruler.y + ruler.height / 2, { steps: 4 });
  await page.mouse.move(ruler.x + ruler.width * 0.5, ruler.y + ruler.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const hasSection = (await page.locator('[data-testid="mograph-loop-clear"]').count()) === 1;
  await page.locator('[data-testid="mograph-play"]').click();
  const times = [];
  for (let i = 0; i < 14; i++) {
    await sleep(220);
    times.push(await timeMs(page));
  }
  await page.locator('[data-testid="mograph-play"]').click();
  const inside = times.every((ms) => ms >= 1000 - 40 && ms <= 2000 + 40);
  const wrapped = times.some((ms, i) => i > 0 && ms < times[i - 1]);
  check("6", "a section marked on the ruler loops: playback stays inside it and wraps", hasSection && inside && wrapped, `playhead samples (ms): ${times.join(", ")}`);
  await shot(page, "06-loop-section");
  await page.locator('[data-testid="mograph-loop-clear"]').click();

  /* ---------- 3. a demo on real pixels ---------- */
  await page.locator(".mg-new").click();
  await page.waitForFunction(() => document.querySelectorAll(".mg-projects li").length === 2, null, { timeout: 10_000 });
  await sleep(600);
  const list1 = await page.evaluate(() => window.cascade.listMographs());
  const did = list1.find((m) => m.id !== pid).id;
  const assets = await page.evaluate(({ id, data }) => window.cascade.addMographAssetData(id, "cascade-chat.png", data), { id: did, data: `data:image/png;base64,${productShot.toString("base64")}` });
  check("8", "a real screenshot is added to the project as an asset, with its pixel size", assets.length === 1 && assets[0].rel === "assets/cascade-chat.png" && assets[0].width > 400, `${assets[0]?.rel} ${assets[0]?.width}x${assets[0]?.height}`);
  await sendPrompt(page, "Make a short demo from my screenshot: show the whole window, then zoom to the Send button, ring it and click it.");
  await page.waitForFunction(() => /screenshots, because/.test(document.querySelector(".mg-chat")?.textContent ?? ""), null, { timeout: 90_000 });
  await page.locator(".mg-composer .send").waitFor({ timeout: 30_000 });
  await sleep(500);
  const d = seen.demo;
  const demoResult = d[2]?.turn.results[1] ?? "";
  check("8", "the agent looked up the project's assets, chose the screenshots approach, and its spec passed the render check", /assets\/cascade-chat\.png\s+\d+x\d+/.test(d[1]?.turn.results[0] ?? "") && /Render check passed/.test(demoResult), /Render check passed/.test(demoResult) ? demoResult.split("\n")[0] : demoResult.split("\n").filter((l) => /^\d+\. |Render check/.test(l)).join(" | "));
  const pd = await project(page, did);
  const src = pd.spec.elements.find((e) => e.type === "image");
  check("8", "the software in the video is the screenshot itself: one image element, no drawn copy, nothing resizing it", pd.spec.approach.id === "screenshots" && src?.src === "assets/cascade-chat.png" && Object.keys(src.props).sort().join() === "x,y" && pd.spec.elements.filter((e) => e.type === "html").length === 0);
  // The recorder's own frame at 0.5 s (full view, before the zoom) against the source file.
  const still = await page.evaluate((id) => window.cascade.exportMographFrame(id, 500), did);
  const frame = fs.readFileSync(outFile(did, still.file));
  fs.copyFileSync(outFile(did, still.file), path.join(outDir, "07-recorded-frame-0.5s.png"));
  shots.push(path.join(outDir, "07-recorded-frame-0.5s.png"));
  const same = await comparePngs(page, productShot, frame, { w: assets[0].width, h: assets[0].height });
  check("8", "the recorded frame matches the product screenshot pixel for pixel", same.differing === 0 && same.pixels === assets[0].width * assets[0].height && same.colorsInA > 50, `${same.pixels.toLocaleString("en-US")} pixels compared (${same.compared.join("x")}), ${same.differing} differ, largest difference ${same.maxDiff}; ${same.colorsInA}+ distinct colours in the source`);
  const zoomStill = await page.evaluate((id) => window.cascade.exportMographFrame(id, 3600), did);
  const zoomFrame = fs.readFileSync(outFile(did, zoomStill.file));
  fs.copyFileSync(outFile(did, zoomStill.file), path.join(outDir, "08-recorded-frame-3.6s-zoomed.png"));
  shots.push(path.join(outDir, "08-recorded-frame-3.6s-zoomed.png"));
  const zoomed = await comparePngs(page, productShot, zoomFrame, { w: assets[0].width, h: assets[0].height });
  check("8", "later the camera has zoomed in on those pixels (pan, zoom, highlight, cursor)", zoomed.differing > zoomed.pixels * 0.2, `${Math.round((zoomed.differing / zoomed.pixels) * 100)}% of pixels differ from the full view at 3.6 s`);
  await scrubTo(page, 3600, 5000);
  await shot(page, "09-screenshot-demo-in-editor");

  /* ---------- 4. voiceover ---------- */
  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  await page.locator('.mg-key input[type="password"]').fill(TTS_KEY);
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await page.getByRole("button", { name: "Generate voiceover", exact: true }).waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelectorAll(".mg-export select option").length >= 1, null, { timeout: 15_000 });
  const hint = (await page.locator(".mg-export").textContent()) ?? "";
  const keyOnPage = await page.evaluate((k) => document.documentElement.outerHTML.includes(k) || Array.from(document.querySelectorAll("input")).some((el) => el.value.includes(k)), TTS_KEY);
  check("9", "the voice key is saved and only its last four characters are ever shown", hint.includes(`Key ending in ${TTS_KEY.slice(-4)}`) && !keyOnPage);
  await page.getByRole("button", { name: "Generate voiceover", exact: true }).click();
  await page.locator('[data-testid="mograph-vo-cost"]').waitFor({ timeout: 60_000 });
  const pv = await project(page, did);
  const tts = voiceRequests.filter((r) => r.method === "POST");
  const voFile = path.join(userData, "mographs", did, "assets", "voiceover.m4a");
  check("9", "each narration line is spoken by the voice service and assembled into one track", tts.length === 2 && tts.every((r) => r.keyOk) && JSON.parse(tts[0].body).text === "This is the chat." && pv.spec.voiceover?.file === "assets/voiceover.m4a" && fs.existsSync(voFile) && fs.statSync(voFile).size > 2000, `${tts.length} requests; voiceover.m4a ${fs.existsSync(voFile) ? fs.statSync(voFile).size : 0} bytes; ${(await page.locator('[data-testid="mograph-vo-cost"]').textContent())?.trim()}`);

  /* ---------- 5. record and export ---------- */
  await page.locator('[data-testid="mograph-export"]').click();
  await page.locator('[data-testid="mograph-exports"] li').first().waitFor({ timeout: 300_000 });
  await sleep(400);
  await shot(page, "10-exported");
  const pe = await project(page, did);
  const exp = pe.exports[pe.exports.length - 1];
  const mp4 = outFile(did, exp.file);
  exportedCopy = path.join(outDir, "screenshot-demo.mp4");
  fs.copyFileSync(mp4, exportedCopy);
  const probe = spawnSync(ffmpegBin, ["-hide_banner", "-i", mp4, "-f", "null", "-"], { encoding: "utf8" }).stderr ?? "";
  const video = /Stream #0:\d+.*Video: h264.*?(\d{3,5})x(\d{3,5}).*?([\d.]+) fps/.exec(probe);
  const audio = /Stream #0:\d+.*Audio: aac/.test(probe);
  const frames = Number((/frame=\s*(\d+)(?![\s\S]*frame=)/.exec(probe) ?? [])[1]);
  const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe);
  const seconds = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : NaN;
  check("9", "the export is an MP4 that ffmpeg reads back: H.264 picture at the spec's size and rate, AAC voiceover, the spec's length", !!video && Number(video[1]) === pe.spec.meta.width && Number(video[2]) === pe.spec.meta.height && Number(video[3]) === 30 && audio && frames === 150 && Math.abs(seconds - 5) < 0.15 && exp.hasAudio, `${video ? `h264 ${video[1]}x${video[2]} ${video[3]} fps` : "no video stream"}, ${audio ? "aac audio" : "NO audio"}, ${frames} frames, ${seconds.toFixed(2)} s, ${(exp.bytes / 1024).toFixed(0)} KB`);
  // A frame pulled back out of the MP4 against the source: lossy, so close rather than identical.
  const pulled = path.join(scratch, "pulled.png");
  spawnSync(ffmpegBin, ["-y", "-ss", "0.5", "-i", mp4, "-frames:v", "1", pulled]);
  const fromVideo = fs.existsSync(pulled) ? await comparePngs(page, productShot, fs.readFileSync(pulled), { w: assets[0].width, h: assets[0].height }) : null;
  check("8", "the exported video shows the same product pixels (within video compression)", !!fromVideo && fromVideo.meanDiff < 3, fromVideo ? `mean difference ${fromVideo.meanDiff.toFixed(2)} of 255 per pixel at 0.5 s (H.264, 4:2:0)` : "no frame could be read from the video");

  /* ---------- 5b. a three.js scene renders and records ---------- */
  const canvasesIn2d = await stageFrame(page).evaluate(() => document.querySelectorAll("canvas").length);
  await page.locator(".mg-new").click();
  await page.waitForFunction(() => document.querySelectorAll(".mg-projects li").length === 3, null, { timeout: 10_000 });
  await sleep(600);
  const tid = (await page.evaluate(() => window.cascade.listMographs())).find((m) => m.id !== pid && m.id !== did).id;
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();
  await sendPrompt(page, "Make a 5-second 3D scene: a cube and a ring turning on a dark floor, with a slow camera move and a title.");
  await page.waitForFunction(() => /three, because/.test(document.querySelector(".mg-chat")?.textContent ?? ""), null, { timeout: 90_000 });
  await page.locator(".mg-composer .send").waitFor({ timeout: 30_000 });
  await sleep(800);
  const th = seen.three;
  const threeResult = th[2]?.turn.results[1] ?? "";
  check("4", "the 3D reference is loaded on demand with read_skill, not carried in every request", /## Space/.test(th[1]?.turn.results[0] ?? "") && !/## Space/.test(systemOf(th[0]?.body)), `${(th[1]?.turn.results[0] ?? "").length} characters returned by read_skill`);
  const pt = await project(page, tid);
  check("7", "a 3D spec (mesh, light, camera on the same tracks) is saved and passes the render check, meshes included", pt.spec.kind === "3d" && pt.spec.approach.id === "three" && pt.spec.elements.filter((e) => e.type === "mesh").length === 3 && /Render check passed/.test(threeResult), /Render check passed/.test(threeResult) ? threeResult.split("\n")[0] : threeResult.split("\n").filter((l) => /^\d+\. |Render check/.test(l)).join(" | "));
  check("7", "three.js draws into the same stage page, and a 2D video never loads it", canvasesIn2d === 0 && (await stageFrame(page).evaluate(() => document.querySelectorAll("canvas[data-mograph3d]").length)) === 1, `canvases on the stage: ${canvasesIn2d} for the 2D demo, 1 for the 3D scene`);
  const s1 = await page.evaluate((id) => window.cascade.exportMographFrame(id, 1500), tid);
  const s2 = await page.evaluate((id) => window.cascade.exportMographFrame(id, 4000), tid);
  const f1 = fs.readFileSync(outFile(tid, s1.file));
  const f2 = fs.readFileSync(outFile(tid, s2.file));
  fs.writeFileSync(path.join(outDir, "14-3d-recorded-frame-1.5s.png"), f1);
  fs.writeFileSync(path.join(outDir, "15-3d-recorded-frame-4.0s.png"), f2);
  shots.push(path.join(outDir, "14-3d-recorded-frame-1.5s.png"), path.join(outDir, "15-3d-recorded-frame-4.0s.png"));
  const moved = await comparePngs(page, f1, f2);
  check("7", "the recorder captures the WebGL picture: lit, shaded shapes that move between two instants", moved.a.join() === "1280,720" && moved.colorsInA > 1000 && moved.differing > moved.pixels * 0.05, `frame at 1.5 s has ${moved.colorsInA >= 5000 ? "5000+" : moved.colorsInA} distinct colours; ${Math.round((moved.differing / moved.pixels) * 100)}% of pixels differ at 4.0 s`);
  await scrubTo(page, 3000, 5000);
  await shot(page, "16-3d-scene-in-editor");
  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  await page.locator('[data-testid="mograph-export"]').click();
  await page.locator('[data-testid="mograph-exports"] li').first().waitFor({ timeout: 300_000 });
  const pte = await project(page, tid);
  const mp4t = outFile(tid, pte.exports[pte.exports.length - 1].file);
  fs.copyFileSync(mp4t, path.join(outDir, "3d-scene.mp4"));
  const probe3 = spawnSync(ffmpegBin, ["-hide_banner", "-i", mp4t, "-f", "null", "-"], { encoding: "utf8" }).stderr ?? "";
  const v3 = /Stream #0:\d+.*Video: h264.*?(\d{3,5})x(\d{3,5}).*?([\d.]+) fps/.exec(probe3);
  const frames3 = Number((/frame=\s*(\d+)(?![\s\S]*frame=)/.exec(probe3) ?? [])[1]);
  const pulled3 = path.join(scratch, "pulled3.png");
  spawnSync(ffmpegBin, ["-y", "-ss", "1.5", "-i", mp4t, "-frames:v", "1", pulled3]);
  const inVideo = fs.existsSync(pulled3) ? await comparePngs(page, f1, fs.readFileSync(pulled3)) : null;
  check("7", "the three.js scene records to video: an H.264 MP4 whose frames are the rendered scene", !!v3 && `${v3[1]}x${v3[2]}` === "1280x720" && frames3 === 150 && !!inVideo && inVideo.meanDiff < 4, `${v3 ? `h264 ${v3[1]}x${v3[2]} ${v3[3]} fps` : "no video stream"}, ${frames3} frames; frame at 1.5 s differs from the recorder's PNG by ${inVideo ? inVideo.meanDiff.toFixed(2) : "?"} of 255 on average`);
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- 6. the other two surfaces ---------- */
  // Give the chat a folder, as a user working on files has: its tools only exist with one.
  await page.evaluate((dir) => window.cascade.setSessionWorkspace(dir), workspace);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await tab(page, "Chat").click();
  await page.locator(".composer textarea").first().waitFor({ timeout: 10_000 });
  await sleep(1200);
  const chatBox = page.locator(".composer textarea").first();
  await chatBox.fill("Are you still here?");
  await chatBox.press("Enter");
  await page.locator(".msg.assistant", { hasText: "Chat is still here, answering as before." }).waitFor({ timeout: 60_000 });
  const chatReq = seen.chat[seen.chat.length - 1];
  const chatTools = (chatReq?.tools ?? []).map((x) => x.name);
  check("6", "Chat still answers, with its own tools and instructions and nothing of Mograph's", chatTools.includes("read_file") && !chatTools.some((n) => n.startsWith("mograph_")) && !/Mograph/i.test(systemOf(chatReq)), `${chatTools.length} tools (read_file: ${chatTools.includes("read_file")}), ${chatTools.filter((n) => n.startsWith("mograph_")).length} named mograph_*; mentions of Mograph in its instructions: ${(systemOf(chatReq).match(/mograph/gi) ?? []).length}`);
  await shot(page, "11-chat-after");
  await tab(page, "Production Assistant").click();
  await sleep(1500);
  check("6", "Production Assistant opens as before", (await page.locator('[data-testid="mograph-root"]').isVisible()) === false && (await tab(page, "Production Assistant").getAttribute("aria-selected")) === "true");
  await shot(page, "12-production-after");
  const dirs = fs.readdirSync(userData);
  const productions = fs.existsSync(path.join(userData, "productions")) ? fs.readdirSync(path.join(userData, "productions")).filter((f) => f.endsWith(".json")).length : 0;
  check("6", "Mograph keeps its projects in its own folder and adds nothing to the user's skills", dirs.includes("mographs") && !fs.existsSync(path.join(userData, "skills", "mograph")) && !fs.existsSync(path.join(userData, "skills", "surface-skills")), `mographs/ holds ${fs.readdirSync(path.join(userData, "mographs")).filter((f) => f.endsWith(".json")).length} projects; productions written by Mograph: ${productions}`);

  // The view is remembered, and the app still quits (the hidden recorder window must not keep it alive).
  await tab(page, "Mograph Assistant").click();
  await sleep(500);
  await quit(run);
  run = await launch();
  await run.page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  await sleep(1200);
  const reopened = await run.page.evaluate(() => ({ selected: document.querySelector('.view-tab[aria-selected="true"]')?.textContent?.trim(), title: document.querySelector(".mg-head h2")?.textContent, chat: document.querySelector(".mg-chat")?.textContent ?? "" }));
  const canvasAfterRestart = await stageFrame(run.page).evaluate(() => document.querySelectorAll("canvas[data-mograph3d]").length);
  check("2", "after a restart the app reopens on Mograph with the same project, its conversation and its 3D preview", reopened.selected === "Mograph Assistant" && reopened.title === "Built in 3D" && /three, because/.test(reopened.chat) && canvasAfterRestart === 1, `${reopened.selected} / ${reopened.title}`);
  await shot(run.page, "13-after-restart");
  await quit(run);
  run = null;
} catch (e) {
  problems.push(`harness: ${e.stack ?? e.message}`);
  try { if (run) await shot(run.page, "failure"); } catch { /* ignore */ }
  if (run) await quit(run);
}
await stub.close();
voiceServer.closeAllConnections?.();
await new Promise((r) => voiceServer.close(() => r()));

/* ---------- neither key is in the profile, the logs or the output ---------- */
const needles = [];
for (const [label, key] of [["model key", KEY], ["voice key", TTS_KEY]]) {
  needles.push({ label, bytes: Buffer.from(key, "utf8") }, { label: `${label} (utf16)`, bytes: Buffer.from(key, "utf16le") }, { label: `${label} (fragment)`, bytes: Buffer.from(key.slice(8, 40), "utf8") });
}
const hits = [];
let filesScanned = 0;
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.isFile()) {
      let data;
      try { data = fs.readFileSync(p); } catch { continue; }
      filesScanned++;
      for (const n of needles) if (data.includes(n.bytes)) hits.push(`${path.relative(userData, p)}: ${n.label}`);
    }
  }
})(userData);
const output = Buffer.concat(processOutput);
for (const n of needles) if (output.includes(n.bytes)) hits.push(`electron output: ${n.label}`);
check("9", "neither key is readable anywhere in the profile, the logs or the process output", hits.length === 0, hits.length ? hits.join("; ") : `${filesScanned} files scanned`);

for (const f of ["main.log", "crash.log"]) {
  const p = path.join(userData, f);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (/\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(line)) problems.push(`${f}: ${line}`);
  }
}
try { fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log")); } catch { /* none */ }
const failed = checks.filter((c) => !c.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ checks, problems, shots, video: exportedCopy, modelRequests: stub.requests.length, voiceRequests: voiceRequests.length }, null, 2));
fs.rmSync(userData, { recursive: true, force: true });
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(workspace, { recursive: true, force: true });

console.log(`\nOutput: ${outDir}`);
console.log(problems.length ? `PROBLEMS (${problems.length}):\n${problems.map((p) => "  " + p).join("\n")}` : "No renderer/main errors logged.");
console.log(`${checks.length - failed.length}/${checks.length} checks passed.`);
process.exit(failed.length || problems.length ? 1 : 0);
