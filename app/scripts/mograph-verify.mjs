/**
 * End-to-end check of Mograph Suite (in a production of the Production Assistant) in the BUILT app, with an isolated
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
 *   7. video clips, SVG drawings and 3D models go into a video, and the timeline
 *      folds, files, turns off and edits several keyframes at once
 *   8. the assistant makes images with the active art generator (a stand-in, no credits)
 *   9. files are dragged into the project, and assets onto the timeline and the preview
 *  10. layers: colors, finding an object in the timeline, clicking through a pile, deselecting, reordering;
 *      the wheel zooms the timeline around the playhead, numpad minus and plus close and open every row
 *  11. the graph editor, and the values of several keyframes changed together
 *  12. the properties panel: always there, and nothing moves when the selection changes
 *  13. layer blocks: an object, or all of a folder, trimmed to part of the video
 *  14. a text's words: typed over it in the preview, in the properties panel,
 *      and changed by the assistant; undo puts them back
 *  15. parenting: a child follows its parent in the preview and the export;
 *      parenting and unparenting in the timeline keep it in place; loops refused
 *  16. storyboard first: a new video's brief gets a shot list before any spec;
 *      the pause blocks nothing; reorder, ask for changes, approve; the spec is
 *      built one folder per shot; a change after approval rebuilds only the
 *      shots it touches (the scope check and its fix pass); the tab badges in
 *      a narrow window. Every flow above that starts a new video approves its
 *      storyboard in the Storyboard tab first (sendPrompt), as a user does
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/mograph-verify.mjs [--app <dir with package.json + main>] [--scale 1.5] [--out ../tasks/screenshots] [--port 9341]
 *
 * --scale runs the app at that display scale. The recorder must give the same
 * pixels at every scale, so run it at 1 and at 1.5 after touching the recorder.
 *
 * Output: <out>/<timestamp>-mograph/*.png, the exported video, report.json.
 * Exit 1 if a check fails or a renderer/main error was logged. This proves the
 * pipeline; what a real model writes for a prompt needs a real key, so that is
 * checked by hand in the app (Settings -> Providers, then a prompt in Mograph).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { answerKites, startArt, verifyImages } from "./mograph-verify-images.mjs";
import { verifyBlocks } from "./mograph-verify-blocks.mjs";
import { verifyCurves } from "./mograph-verify-curves.mjs";
import { verifyDrops } from "./mograph-verify-drop.mjs";
import { verifyLayers } from "./mograph-verify-layers.mjs";
import { answerMetro, verifyLibs } from "./mograph-verify-libs.mjs";
import { composerBox, newVideo, openVideo, titleShown, typeIn, verifyObjects } from "./mograph-verify-objects.mjs";
import { verifyPanel } from "./mograph-verify-panel.mjs";
import { answerParent, verifyParent } from "./mograph-verify-parent.mjs";
import { BOARD_BRIEF, answerBoard, asBrief, briefOf, holdStill, sendPrompt as sendThroughBoard, splitWords, storyboardStep, verifyStoryboard } from "./mograph-verify-storyboard.mjs";
import { answerText, verifyText } from "./mograph-verify-text.mjs";
import { verifyZoomFold } from "./mograph-verify-zoom.mjs";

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
// Where the built app is: app/ itself, or a side build (see tasks/lessons.md: the dev app owns app/out).
const launchDir = path.resolve(appDir, arg("--app", "."));
// The display scale to run at (1, 1.5, ...). Without it the app uses the display's own.
const displayScale = arg("--scale", "");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-mograph`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-mograph-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-mograph-scratch-"));
// (Not named after the feature: the chat's instructions quote this path, and the script checks they do not mention it.)
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-verify-ws-"));
fs.writeFileSync(path.join(workspace, "notes.txt"), "a folder for the chat to work in\n", "utf8");
fs.mkdirSync(outDir, { recursive: true });
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry) || !fs.statSync(mainEntry).isFile()) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}
if (displayScale && !(Number(displayScale) > 0)) {
  console.error(`--scale must be a number above 0, not ${displayScale}.`);
  process.exit(2);
}

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const TTS_KEY = `sk_${randomBytes(24).toString("hex")}`;

const checks = [];
const problems = [];
/** Log lines a check provoked on purpose (a refusal the app writes down): patterns, added by the check itself. */
const expectedLog = [];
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
    // The tagline settles until the storyboard's final hold (the last 1 s) begins: the card never stands still longer than that.
    { target: "tagline", property: "y", keyframes: [{ t: 1400, value: 436 }, { t: 3000, value: 420, ease: "outCubic" }] },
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
      // The ring is gone by 4.2 s: the storyboard's final hold (the last 0.8 s) stays still.
      { target: "ring", property: "opacity", keyframes: [{ t: 2200, value: 0 }, { t: 2400, value: 1, ease: "outCubic" }, { t: 3900, value: 1 }, { t: 4200, value: 0, ease: "inCubic" }] },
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
const seen = { title: [], demo: [], three: [], explainer: [], chat: [] };
/** The explainer's storyboard: one shot per scene of the reference's scene list (title 3 s, steps 6.5 s, stat 3.5 s, bullets 4.5 s, statement 3.5 s). */
const EXPLAINER_SHOTS = [
  ["intro", 3000, "The title"],
  ["steps", 6500, "Three steps"],
  ["stat", 3500, "The number"],
  ["bullets", 4500, "What you get"],
  ["close", 3500, "The closing line"],
];
/**
 * The storyboard the stand-in proposes for each flow's brief (storyboardStep), routed as respond routes: as long as
 * the video its script writes, the final hold where that video stands still. The shots' reads name none of the words
 * respond routes on.
 */
function boardFor(words) {
  if (/a price tag that follows a moving van/.test(words)) return { ms: 4000 }; // the van stops at 3.2 s
  if (/kites/.test(words)) return { ms: 4000 }; // the sky's push ends at 3.2 s
  if (/Metro 2033/.test(words)) return { ms: 10_000, holdMs: 1000 }; // both Metro scenes stop moving at 9 s
  if (/Northwind/.test(words)) return { ms: 4000, holdMs: 1000 }; // the tagline settles until 3 s
  if (/screenshot/i.test(words)) return { ms: 5000 }; // the ring is gone by 4.2 s
  if (/\b3D\b/.test(words)) return { ms: 5000, holdMs: 1000 }; // the reference's moves end at 4 s (holdStill)
  if (/explain/i.test(words)) return { shots: EXPLAINER_SHOTS, holdMs: 1000 }; // the template keeps the last 1 s still
  return {};
}
function respond(body) {
  const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
  if (!systemOf(body).includes("You are the Mograph Suite assistant")) {
    if (!body?.tools?.length) return { blocks: [{ type: "text", text: "Chat check" }], usage: usage(30, 4) };
    seen.chat.push(body);
    return { blocks: [{ type: "text", text: "Chat is still here, answering as before." }], usage: usage(900, 12) };
  }
  // Storyboard first (#53). The storyboard group's brief has a stand-in of its own (every request of that video).
  if (BOARD_BRIEF.test(briefOf(body))) return answerBoard(body, use, usage);
  // Any other brief on a new video gets its storyboard first. The request that Approve starts reads as that brief
  // (asBrief), so each script below runs as it always did, its steps counted from the approval.
  const board = storyboardStep(body, use, usage, { board: boardFor });
  if (board) return board;
  const turn = turnOf(asBrief(body));
  // Routed on the user's own words, never on the project state the app adds under them (which names 3D Suite).
  const words = splitWords(turn.text).words;
  if (/a price tag that follows a moving van/.test(words)) return answerParent(turn, use, usage, systemOf(body));
  if (/^Change the title to/.test(words)) return answerText(turn, use, usage, systemOf(body));
  if (/kites/.test(words)) return answerKites({ ...turn, text: words }, use, usage);
  if (/Metro 2033/.test(words)) return answerMetro({ ...turn, text: words }, use, usage);
  if (/Northwind/.test(words)) {
    seen.title.push({ body, turn });
    if (turn.results.length === 0) return { blocks: [{ type: "text", text: "I'll build this as a title card." }, use("mograph_set_spec", { spec: titleSpec })], usage: usage(5200, 640) };
    if (turn.results.length === 1) return { blocks: [use("mograph_patch_spec", { ops: [{ op: "replace", path: "/elements/2/props/x", value: 240 }] })], usage: usage(6400, 70) };
    return { blocks: [{ type: "text", text: "**Approach:** explainer, because this is a title card with no real software in it.\n**What it shows:** the name fades up, a line draws under it, then the tagline appears.\n**Length:** 4 s, 1280 × 720, 30 fps.\n**Still wrong:** nothing.\nDrag the keyframes in the timeline to retime it, or ask for changes." }], usage: usage(6900, 90) };
  }
  if (/screenshot/i.test(words)) {
    seen.demo.push({ body, turn });
    if (turn.results.length === 0) return { blocks: [use("mograph_list_assets", {})], usage: usage(5300, 30) };
    if (turn.results.length === 1) {
      const m = /(assets\/\S+\.png)\s+(\d+)x(\d+)/.exec(turn.results[0]);
      if (!m) return { blocks: [{ type: "text", text: "I could not find a screenshot in the assets." }], usage: usage(5400, 20) };
      return { blocks: [use("mograph_set_spec", { spec: demoSpec({ rel: m[1], width: Number(m[2]), height: Number(m[3]) }, demoTarget) })], usage: usage(5600, 900) };
    }
    return { blocks: [{ type: "text", text: "**Approach:** screenshots, because the project has a real screenshot of the app.\n**What it shows:** the whole window, then a zoom to the Send button, which is ringed and clicked.\n**Length:** 5 s.\n**Still wrong:** nothing." }], usage: usage(7200, 80) };
  }
  if (/\b3D\b/.test(words)) {
    seen.three.push({ body, turn });
    // As the skill says: load the 3D reference first, then write the scene from it.
    if (turn.results.length === 0) return { blocks: [use("read_skill", { name: "mograph", file: "references/spec-3d.md" })], usage: usage(5300, 40) };
    if (turn.results.length === 1) {
      const m = /```json\n([\s\S]*?)```/.exec(turn.results[0]);
      if (!m) return { blocks: [{ type: "text", text: "The 3D reference could not be loaded." }], usage: usage(5400, 20) };
      // The reference turns its shapes and moves its camera to the last frame; the storyboard holds the last 1 s still.
      return { blocks: [use("mograph_set_spec", { spec: holdStill(JSON.parse(m[1]), 1000) })], usage: usage(8200, 1100) };
    }
    return { blocks: [{ type: "text", text: "**Approach:** three, because the request is for 3D shapes and a camera move.\n**What it shows:** a cube and a ring pop in and turn while the camera arcs around them; a title fades in.\n**Length:** 5 s.\n**Still wrong:** nothing." }], usage: usage(9600, 80) };
  }
  if (/explain/i.test(words)) {
    seen.explainer.push({ body, turn });
    // As the skill says: read the explainer reference, then give the template tool a scene list.
    if (turn.results.length === 0) return { blocks: [use("read_skill", { name: "mograph", file: "references/explainer.md" })], usage: usage(5300, 40) };
    if (turn.results.length === 1) {
      const m = /```json\n([\s\S]*?)```/.exec(turn.results[0]);
      if (!m) return { blocks: [{ type: "text", text: "The explainer reference could not be loaded." }], usage: usage(5400, 20) };
      // One scene per shot of the approved storyboard, in its order: the template takes each shot's length and holds the end still.
      const input = JSON.parse(m[1]);
      return { blocks: [use("mograph_build_explainer", { ...input, scenes: input.scenes.map((s, i) => ({ ...s, shot: EXPLAINER_SHOTS[i][0] })) })], usage: usage(7100, 420) };
    }
    return { blocks: [{ type: "text", text: "**Approach:** explainer, because the request is to explain a process, with no real software on screen.\n**What it shows:** a title, three steps, one number, three benefits and a closing line.\n**Length:** 21 s.\n**Still wrong:** nothing." }], usage: usage(8300, 70) };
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

/* ---------- the stand-in art generator, selected in the profile as the user would in Settings ---------- */
const art = await startArt(path.join(scratch, "art"), ffmpegBin);
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(art.settings));

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url, CASCADE_ELEVENLABS_BASE_URL: voiceUrl };
  delete env.ELECTRON_RUN_AS_NODE;
  // No page of the app can look up a name on the internet (this machine's own stand-in servers are reached by number):
  // whatever the renderer shows, it shows from the app's own files.
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [offline, ...(displayScale ? [`--force-device-scale-factor=${displayScale}`] : []), launchDir], { cwd: art.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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
/** The page inside one of the preview iframes ("mograph-stage" is the current video, "mograph-stage-compare" a saved version). */
const frameOf = async (page, testId) => (await page.locator(`[data-testid="${testId}"]`).elementHandle()).contentFrame();
/** Where an element is drawn, in stage pixels. */
const rectIn = (frame, id) =>
  frame.evaluate((el) => {
    const r = document.querySelector(`[data-el="${el}"]`).getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, id);
const centerOf = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** Press, move and release the mouse as a person does: a pause after pressing, then steps. */
async function dragMouse(page, from, to, opts = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await sleep(200);
  if (opts.shift) await page.keyboard.down("Shift");
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
  await sleep(120);
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up("Shift");
  await sleep(1100); // the debounced save
}
const opacityOf = (page, id) => stageFrame(page).evaluate((el) => Number(getComputedStyle(document.querySelector(`[data-el="${el}"]`)).opacity), id);
/** Send through the composer. A brief on a new video gets its storyboard approved in the Storyboard tab first (mograph-verify-storyboard.mjs). */
const sendPrompt = sendThroughBoard;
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
/** The production the videos belong to (made before the Production Assistant first opens), in a folder of its own. */
const prodParent = path.join(scratch, "productions");
let production = null;
/** Exports and frames: the production's out/mograph. */
const outFile = (id, file) => path.join(production.folder, "out", "mograph", file);
/** A video's own files: <production>/mograph/<its folder>, named in its document in app data. */
const videoDir = (id) => path.join(production.folder, "mograph", JSON.parse(fs.readFileSync(path.join(userData, "mograph-videos", `${id}.json`), "utf8")).folder);

let run;
let exportedCopy = null;
/** The page's devicePixelRatio at the start: what "the display's own" scale was (a run without --scale on a 150% display is a run at 1.5, not at 1). */
let measuredScale = null;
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

  /* ---------- the two tabs: Mograph Suite is inside the Production Assistant ---------- */
  const tabNames = await page.locator(".view-tabs [role=tab]").allTextContents();
  check("2", "the top bar has two tabs, Chat and Production Assistant (Mograph Suite is inside a production)", JSON.stringify(tabNames.map((t) => t.trim())) === JSON.stringify(["Chat", "Production Assistant"]), tabNames.join(" | "));
  await page.locator(".composer textarea").first().waitFor({ timeout: 10_000 });
  await sleep(600);
  // A real screenshot of real software: this app's own Chat view. It becomes the demo's source pixels.
  const productShot = await page.screenshot();
  fs.writeFileSync(path.join(outDir, "01-chat-before.png"), productShot);
  shots.push(path.join(outDir, "01-chat-before.png"));
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  measuredScale = dpr;
  const sendBox = await page.locator(".composer .send, .composer button").last().boundingBox();
  demoTarget = { x: Math.round(sendBox.x * dpr), y: Math.round(sendBox.y * dpr), width: Math.round(sendBox.width * dpr), height: Math.round(sendBox.height * dpr) };

  // A production, made before the Production Assistant first opens (its picker reads the list when it mounts).
  production = await page.evaluate(async (f) => (await window.cascade.createProduction("Verify Mograph", f)).meta, path.join(prodParent, "Verify Mograph"));
  await tab(page, "Production Assistant").click();
  await page.locator(".prod-card-open", { hasText: "Verify Mograph" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-start"]').waitFor({ timeout: 15_000 });
  const list00 = await page.evaluate((id) => window.cascade.listMographs(id), production.id);
  await shot(page, "02a-mograph-start-card");
  await newVideo(page, "Northwind");
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  await sleep(800);
  await shot(page, "02-mograph-first-open");
  const list0 = await page.evaluate((id) => window.cascade.listMographs(id), production.id);
  check("2", "Mograph Suite opens in the production with no video of its own; Start empty, once named, opens a starter video that already plays", list00.length === 0 && list0.length === 1 && !!stageFrame(page), `${list00.length} video(s) before, ${list0.length} after`);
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
  // (model3d_make is Mograph's own too: it asks the production's 3D Suite for a model.)
  check("2", "the Mograph agent has its own tools and none of Chat's (no file, shell or media tools)", toolNames.length >= 6 && toolNames.every((n) => n.startsWith("mograph_") || n === "read_skill" || n === "model3d_make"), toolNames.join(", "));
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
  // The cost shows once, in the status line under the composer (no "Generation cost" message in the transcript).
  check("4", "the agent states which approach it picked and why; the cost shows once, in the composer's status line, not in the transcript", /Approach:\s*explainer, because/.test(transcript) && !/Generation cost/.test(transcript) && /^Last request: \$\d/.test(costText.trim()), costText.trim());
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
  await marker.scrollIntoViewIfNeeded();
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
  for (let i = 0; i < 4; i++) await page.locator('[data-testid="prod-undo"]').click();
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
  const did = await newVideo(page, "Sending a message");
  await sleep(100);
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
  const voFile = path.join(videoDir(did), "assets", "voiceover.m4a");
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
  const tid = await newVideo(page, "Built in 3D");
  await sleep(100);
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

  /* ---------- 5c. an explainer from scene templates ---------- */
  const eid = await newVideo(page, "How sync works");
  await sleep(100);
  await sendPrompt(page, "Explain how sync works in a few short scenes, with narration.");
  await page.waitForFunction(() => /explainer, because the request/.test(document.querySelector(".mg-chat")?.textContent ?? ""), null, { timeout: 90_000 });
  await page.locator(".mg-composer .send").waitFor({ timeout: 30_000 });
  await sleep(800);
  const ex = seen.explainer;
  const exResult = ex[2]?.turn.results[1] ?? "";
  const pex = await project(page, eid);
  const scenes = pex.spec.elements.filter((e) => e.type === "group").map((e) => e.id);
  check("7", "an explainer is built from scene templates: the model sends words, the app lays out and animates them", pex.spec.kind === "explainer" && pex.spec.approach.id === "explainer" && scenes.join() === "s1,s2,s3,s4,s5" && pex.spec.meta.durationMs === 21000 && (pex.spec.narration ?? []).length === 2 && /## Templates/.test(ex[1]?.turn.results[0] ?? ""), `${scenes.length} scenes, ${pex.spec.elements.length} elements, ${pex.spec.tracks.length} tracks, ${pex.spec.meta.durationMs / 1000} s, ${(pex.spec.narration ?? []).length} narration cues`);
  check("7", "the templates' layout passes the real render check on the first try (nothing overlaps, leaves the frame or never shows)", /^Saved \(first version of this request\)/.test(exResult) && /Render check passed/.test(exResult) && ex.length === 3, exResult.split("\n").filter((l) => /^\d+\. |Render check|Saved/.test(l)).join(" | ").slice(0, 500));
  for (const [name, ms] of [["17-explainer-title", 1800], ["18-explainer-steps", 8500], ["19-explainer-stat", 11500], ["20-explainer-bullets", 16500]]) {
    const still = await page.evaluate(({ id, t }) => window.cascade.exportMographFrame(id, t), { id: eid, t: ms });
    fs.copyFileSync(outFile(eid, still.file), path.join(outDir, `${name}.png`));
    shots.push(path.join(outDir, `${name}.png`));
  }

  /* ---------- 5d. the transform gizmo ---------- */
  await scrubTo(page, 1500, 21000);
  const stage = await frameOf(page, "mograph-stage");
  const gz = await page.locator('[data-testid="mograph-gizmo"]').boundingBox();
  const k = gz.width / 1280; // screen pixels per stage pixel
  const toScreen = (r) => ({ x: gz.x + (r.x + r.w / 2) * k, y: gz.y + (r.y + r.h / 2) * k });
  const head0 = await rectIn(stage, "s1-heading");
  const requestsBeforeGizmo = stub.requests.length;
  await page.mouse.click(toScreen(head0).x, toScreen(head0).y);
  const gbox = page.locator('[data-testid="mograph-gizmo-box"]');
  await gbox.waitFor({ timeout: 5000 });
  const gb = await gbox.boundingBox();
  check("6", "clicking an element in the preview selects it: the gizmo box sits on what is drawn", (await gbox.getAttribute("data-el")) === "s1-heading" && Math.abs(gb.x - (gz.x + head0.x * k)) < 2 && Math.abs(gb.y - (gz.y + head0.y * k)) < 2 && Math.abs(gb.width - head0.w * k) < 2 && Math.abs(gb.height - head0.h * k) < 2, `box ${Math.round(gb.width)} × ${Math.round(gb.height)} px on screen for an element ${Math.round(head0.w)} × ${Math.round(head0.h)} px on the ${Math.round(k * 100)}% preview`);
  const before = await project(page, eid);
  const headEl = (p) => p.spec.elements.find((e) => e.id === "s1-heading");
  const trackOf = (p, prop) => p.spec.tracks.find((tr) => tr.target === "s1-heading" && tr.property === prop);

  // Move: 60 px right, 40 px down on screen.
  await dragMouse(page, toScreen(head0), { x: toScreen(head0).x + 60, y: toScreen(head0).y + 40 });
  const moved2 = await project(page, eid);
  const head1 = await rectIn(stage, "s1-heading");
  const wantDx = 60 / k;
  const wantDy = 40 / k;
  const yKey = trackOf(moved2, "y").keyframes.find((f) => Math.abs(f.t - 1500) < 1);
  check("6", "dragging the element moves it: a static x changes, an animated y gets a keyframe at the playhead", Math.abs(headEl(moved2).props.x - headEl(before).props.x - wantDx) <= 1.5 && !!yKey && Math.abs(yKey.value - headEl(before).props.y - wantDy) <= 1.5 && trackOf(moved2, "y").keyframes.length === trackOf(before, "y").keyframes.length + 1, `x ${headEl(before).props.x} → ${headEl(moved2).props.x} (wanted +${wantDx.toFixed(1)}); y keyframe at 1500 ms = ${yKey?.value} (wanted ${(headEl(before).props.y + wantDy).toFixed(1)})`);
  check("6", "the preview follows the drag, with no model call", Math.abs(head1.x - head0.x - wantDx) <= 2 && Math.abs(head1.y - head0.y - wantDy) <= 2 && stub.requests.length === requestsBeforeGizmo, `drawn at ${Math.round(head1.x)}, ${Math.round(head1.y)} (was ${Math.round(head0.x)}, ${Math.round(head0.y)}); model requests: ${stub.requests.length - requestsBeforeGizmo}`);
  await page.locator('[data-testid="prod-undo"]').click();
  await sleep(1100);
  check("6", "one undo takes back the whole drag", JSON.stringify((await project(page, eid)).spec) === JSON.stringify(before.spec));

  // Scale: pull the bottom-right corner 40% of the way to the centre.
  const gb2 = await gbox.boundingBox();
  const c2 = centerOf(gb2);
  const corner = centerOf(await page.locator('[data-testid="mograph-gizmo-scale-se"]').boundingBox());
  await dragMouse(page, corner, { x: c2.x + (corner.x - c2.x) * 0.6, y: c2.y + (corner.y - c2.y) * 0.6 });
  const scaled = await project(page, eid);
  const head2 = await rectIn(stage, "s1-heading");
  check("6", "dragging a corner handle scales the element", Math.abs(headEl(scaled).props.scale - 0.6) <= 0.03 && Math.abs(head2.w / head0.w - headEl(scaled).props.scale) < 0.02, `scale ${headEl(scaled).props.scale}; drawn ${Math.round(head2.w)} px wide (was ${Math.round(head0.w)})`);

  // Rotate: sweep the round handle 30 degrees clockwise around the box centre.
  const gb3 = await gbox.boundingBox();
  const c3 = centerOf(gb3);
  const knob = centerOf(await page.locator('[data-testid="mograph-gizmo-rotate"]').boundingBox());
  const vx = knob.x - c3.x;
  const vy = knob.y - c3.y;
  const rad = (30 * Math.PI) / 180;
  await dragMouse(page, knob, { x: c3.x + vx * Math.cos(rad) - vy * Math.sin(rad), y: c3.y + vx * Math.sin(rad) + vy * Math.cos(rad) });
  const turned = await project(page, eid);
  check("6", "dragging the round handle turns the element", Math.abs(headEl(turned).props.rotate - 30) <= 1 && headEl(turned).props.scale === headEl(scaled).props.scale && stub.requests.length === requestsBeforeGizmo, `rotate ${headEl(turned).props.rotate}° after a 30° sweep; model requests during all gizmo edits: ${stub.requests.length - requestsBeforeGizmo}`);
  await shot(page, "21-gizmo-scaled-and-turned");
  await page.locator('[data-testid="prod-undo"]').click();
  await page.locator('[data-testid="prod-undo"]').click();
  await sleep(1100);
  check("6", "undo takes back the turn and the scale, one step each", JSON.stringify((await project(page, eid)).spec) === JSON.stringify(before.spec));
  await page.keyboard.press("Escape");

  /* ---------- 5e. versions: compare and go back ---------- */
  await openVideo(page, "Northwind");
  await sleep(1200);
  // An edit of the artist's own, made after the assistant's last version: move the title 80 px right.
  await scrubTo(page, 3000, 4000);
  const nStage = await frameOf(page, "mograph-stage");
  const title0 = await rectIn(nStage, "title");
  const ngz = await page.locator('[data-testid="mograph-gizmo"]').boundingBox();
  const nk = ngz.width / 1280;
  const titleAt = { x: ngz.x + (title0.x + title0.w / 2) * nk, y: ngz.y + (title0.y + title0.h / 2) * nk };
  await dragMouse(page, titleAt, { x: titleAt.x + 80, y: titleAt.y + 9 }, { shift: true }); // Shift: along one axis
  const mine = await project(page, pid);
  const xOf = (p, id) => p.spec.elements.find((e) => e.id === id).props.x;
  check("6", "with Shift held, a drag moves along one axis only", Math.abs(xOf(mine, "title") - 80 / nk) <= 1.5 && JSON.stringify(mine.spec.tracks) === JSON.stringify(p1.spec.tracks), `title x 0 → ${xOf(mine, "title")}, y untouched`);
  await page.locator(".mg-side-tab", { hasText: "Versions" }).click();
  const rows = page.locator(".mg-version-list li");
  const labelsBefore = await rows.locator(".mg-version-label").allTextContents();
  check("6", "every version the assistant wrote is listed, newest first", labelsBefore.join(" | ") === "Agent fix pass 1 | Agent version | Starting point", labelsBefore.join(" | "));
  await rows.filter({ hasText: "Agent version" }).getByRole("button", { name: "Compare" }).click();
  await page.locator('[data-testid="mograph-stage-compare"]').waitFor({ timeout: 10_000 });
  const oldStage = await frameOf(page, "mograph-stage-compare");
  await oldStage.waitForSelector('[data-el="tagline"]', { state: "attached", timeout: 10_000 });
  await scrubTo(page, 1750, 4000); // mid-fade of the tagline: both previews must be at the same instant
  const curStage = await frameOf(page, "mograph-stage");
  const opOld = await oldStage.evaluate(() => Number(getComputedStyle(document.querySelector('[data-el="tagline"]')).opacity));
  const opNew = await curStage.evaluate(() => Number(getComputedStyle(document.querySelector('[data-el="tagline"]')).opacity));
  const tagOld = await rectIn(oldStage, "tagline");
  const tagNew = await rectIn(curStage, "tagline");
  const summary = (await page.locator('[data-testid="mograph-compare-summary"]').textContent()) ?? "";
  check("6", "a version is shown beside the current video, both on the same playhead", Math.abs(tagOld.x - 900) < 1 && Math.abs(tagNew.x - 240) < 1 && opOld > 0.05 && opOld < 0.95 && Math.abs(opOld - opNew) < 0.001, `tagline drawn at x ${Math.round(tagOld.x)} in the old version and ${Math.round(tagNew.x)} now; opacity at 1.75 s: ${opOld.toFixed(3)} and ${opNew.toFixed(3)}`);
  check("6", "the panel says in words what changed since that version", /Changed: title \(x\), tagline \(x\)\./.test(summary), summary.replace(/^.*?video/, "").trim());
  await shot(page, "22-version-compare");
  await rows.filter({ hasText: "Agent version" }).getByRole("button", { name: "Go back to this" }).click();
  await page.locator('[data-testid="mograph-stage-compare"]').waitFor({ state: "detached", timeout: 10_000 });
  await sleep(900);
  const back = await project(page, pid);
  const labelsAfter = await rows.locator(".mg-version-label").allTextContents();
  check("6", "going back makes that version the current video, and keeps what was there as a version first", xOf(back, "tagline") === 900 && xOf(back, "title") === 0 && labelsAfter.slice(0, 2).join(" | ") === 'Back to "Agent version" | Before going back' && labelsAfter.length === labelsBefore.length + 2 && Math.abs((await rectIn(curStage, "tagline")).x - 900) < 1, labelsAfter.join(" | "));
  await rows.filter({ hasText: "Before going back" }).getByRole("button", { name: "Go back to this" }).click();
  await sleep(1200);
  const forward = await project(page, pid);
  check("6", "the artist's own edit was not lost: going back to the kept version restores it", JSON.stringify(forward.spec) === JSON.stringify(mine.spec), `title x ${xOf(forward, "title")}, tagline x ${xOf(forward, "tagline")}`);
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- 5f. the editor keeps its keys to itself and cannot lose work ---------- */
  // What a view hidden behind this one would receive on the window (Production's undo, the animatic's Space, the node graph's Delete).
  await page.evaluate(() => {
    window.__leaked = [];
    window.addEventListener("keydown", (e) => window.__leaked.push(e.key));
    window.addEventListener("keyup", (e) => window.__leaked.push(`up:${e.key}`));
  });
  await page.locator('[data-testid="mograph-facts"]').click();
  for (const key of ["Control+z", "Control+y", "Space", "Space", "Delete", "Backspace", "ArrowRight", "Home"]) await page.keyboard.press(key);
  const leakedEditor = (await page.evaluate(() => window.__leaked)).filter((k) => !/^(up:)?Control$/.test(k));
  await composerBox(page).click();
  await page.keyboard.type("a ");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  const leakedTyping = (await page.evaluate(() => window.__leaked)).slice(-8).filter((k) => !k.startsWith("up:"));
  check("6", "the editor's shortcuts do not reach the views hidden behind it, and typing in a field is left alone", leakedEditor.length === 0 && leakedTyping.join("|") === "a| |Backspace|Backspace", `keys seen by a window listener after undo, redo, Space, Delete, Backspace, arrow, Home in the editor: ${leakedEditor.length ? leakedEditor.join(", ") : "none"}; while typing in the prompt box: ${leakedTyping.map((k) => JSON.stringify(k)).join(", ")}`);

  // Length: typing "15" passes through "1" (one second), which must not cut the animation for good.
  const beforeLen = await project(page, pid);
  await page.locator('[data-testid="mograph-length"]').click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("1");
  await sleep(900); // long enough for the passing value to be saved
  const passing = await project(page, pid);
  await page.keyboard.type("5");
  await page.keyboard.press("Tab");
  await sleep(1100);
  const longer = await project(page, pid);
  check("6", "typing a new length digit by digit keeps every keyframe", passing.spec.meta.durationMs === 1000 && longer.spec.meta.durationMs === 15000 && JSON.stringify(longer.spec.tracks) === JSON.stringify(beforeLen.spec.tracks), `4 s → "1" (${passing.spec.meta.durationMs / 1000} s) → "15" (${longer.spec.meta.durationMs / 1000} s); keyframe times after: ${longer.spec.tracks.map((tr) => tr.keyframes.map((f) => f.t).join("/")).join(", ")}`);
  await page.locator('[data-testid="prod-undo"]').click();
  await sleep(1100);
  check("6", "and one undo brings the old length back", JSON.stringify((await project(page, pid)).spec) === JSON.stringify(beforeLen.spec));

  // A color typed by hand: half-typed text is not a color, and must not be saved or reset the editor.
  await page.locator('select[aria-label="Animate a property of title"]').selectOption("color");
  await sleep(600);
  const withColor = await project(page, pid);
  const ci = withColor.spec.tracks.findIndex((tr) => tr.target === "title" && tr.property === "color");
  // A keyframe at 0 s sits half under the row labels: click its visible half.
  await page.locator(`[data-kf="${ci}:0"]`).scrollIntoViewIfNeeded();
  const kfBox = await page.locator(`[data-kf="${ci}:0"]`).boundingBox();
  await page.mouse.click(kfBox.x + kfBox.width * 0.75, kfBox.y + kfBox.height / 2);
  await page.locator('[data-testid="mograph-color"]').click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("#f");
  await sleep(900);
  const halfTyped = await project(page, pid);
  const refusedNote = await page.locator(".mg-notices .mg-warn").allTextContents();
  await page.keyboard.type("f0000");
  await page.keyboard.press("Tab");
  await sleep(1100);
  const colored = await project(page, pid);
  check("6", "a half-typed color changes nothing; the finished one is applied, with the undo history intact", ci >= 0 && halfTyped.spec.tracks[ci].keyframes[0].value === withColor.spec.tracks[ci].keyframes[0].value && refusedNote.length === 0 && colored.spec.tracks[ci].keyframes[0].value === "#ff0000" && (await page.locator('[data-testid="prod-undo"]').isEnabled()), `"${withColor.spec.tracks[ci]?.keyframes[0].value}" while "#f" was in the field, then "${colored.spec.tracks[ci]?.keyframes[0].value}"; messages shown: ${refusedNote.length}`);

  /* ---------- 5g. the app's own zoom does not reach the recording ---------- */
  const stillAt = async (id, ms) => fs.readFileSync(outFile(id, (await page.evaluate(({ id, t }) => window.cascade.exportMographFrame(id, t), { id, t: ms })).file));
  const asUsual = [await stillAt(eid, 8500), await stillAt(tid, 1500)];
  const dprBefore = await page.evaluate(() => devicePixelRatio);
  for (const [level, name] of [[1.94, "zoomed in"], [-1, "zoomed out"]]) {
    await page.evaluate((l) => window.cascade.zoomPageBy(l), level);
    await sleep(500);
    const dprNow = await page.evaluate(() => devicePixelRatio);
    const got = [await stillAt(eid, 8500), await stillAt(tid, 1500)];
    const review = await page.evaluate((id) => window.cascade.exportMographFrame(id, 0).then(() => "ok", (e) => String(e)), did);
    await page.evaluate((l) => window.cascade.zoomPageBy(-l), level);
    await sleep(500);
    const diffs = [await comparePngs(page, asUsual[0], got[0]), await comparePngs(page, asUsual[1], got[1])];
    check("7", `with Cascade ${name}, the recorder still gives the whole frame, pixel for pixel`, Math.abs(dprNow - dprBefore) > 0.1 && review === "ok" && diffs.every((d) => d.b.join() === "1280,720" && d.differing === 0), `window at ${Math.round((dprNow / dprBefore) * 100)}%: ${diffs.map((d) => `${d.b.join("x")}, ${d.differing} pixels differ`).join("; ")}; ${review}`);
  }

  /* ---------- 5h. resolution and frame rate ---------- */
  await openVideo(page, "How sync works");
  await sleep(600);
  const beforeRes = await project(page, eid);
  await page.locator('[data-testid="mograph-resolution"]').selectOption("1080");
  await sleep(1100);
  const hd = await project(page, eid);
  const hdFrame = await stillAt(eid, 8500);
  fs.writeFileSync(path.join(outDir, "23-explainer-steps-1080p.png"), hdFrame);
  // The same picture at 720p: shrink the 1080p frame and compare. A moved element or a line that wraps differently would show.
  const shrink = (png) => {
    const from = path.join(scratch, "large.png");
    const to = path.join(scratch, "shrunk.png");
    fs.writeFileSync(from, png);
    spawnSync(ffmpegBin, ["-y", "-i", from, "-vf", "scale=1280:720:flags=area", to]);
    return fs.readFileSync(to);
  };
  const layoutSame = await comparePngs(page, asUsual[0], shrink(hdFrame));
  check("6", "choosing 1080p records 1920x1080 with the same layout", hd.spec.meta.resolution === 1080 && JSON.stringify(hd.spec.elements) === JSON.stringify(beforeRes.spec.elements) && (await comparePngs(page, hdFrame, hdFrame)).a.join() === "1920,1080" && layoutSame.meanDiff < 1.5, `frame ${(await comparePngs(page, hdFrame, hdFrame)).a.join("x")}; mean difference from the 720p frame, shrunk to its size: ${layoutSame.meanDiff.toFixed(2)} of 255`);
  await shot(page, "24-resolution-and-frame-rate");
  await page.locator('[data-testid="prod-undo"]').click();
  await sleep(1100);
  check("6", "and undo puts the resolution back", JSON.stringify((await project(page, eid)).spec) === JSON.stringify(beforeRes.spec));

  await openVideo(page, "Built in 3D");
  await sleep(800);
  await page.locator('[data-testid="mograph-resolution"]').selectOption("1080");
  await page.locator('[data-testid="mograph-fps"]').selectOption("60");
  await sleep(1100);
  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  await page.locator('[data-testid="mograph-export"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mograph-exports"] li').length === 2, null, { timeout: 300_000 });
  const pHd = await project(page, tid);
  const probeHd = pHd.exports.map((x) => spawnSync(ffmpegBin, ["-hide_banner", "-i", outFile(tid, x.file)], { encoding: "utf8" }).stderr ?? "").map((t) => /Video: h264.*?(\d{3,5})x(\d{3,5}).*?([\d.]+) fps/.exec(t)).filter(Boolean).map((m) => `${m[1]}x${m[2]} ${m[3]} fps`);
  const hd3d = await stillAt(tid, 1500);
  // A frame out of the 1080p MP4 itself, shrunk, against the 720p frame: the whole scene must be there.
  const hdPulled = path.join(scratch, "pulled-hd.png");
  spawnSync(ffmpegBin, ["-y", "-ss", "1.5", "-i", outFile(tid, pHd.exports[pHd.exports.length - 1].file), "-frames:v", "1", hdPulled]);
  const sceneSame = await comparePngs(page, asUsual[1], shrink(fs.readFileSync(hdPulled)));
  check("9", "a video set to 1080p and 60 fps exports as 1920x1080 at 60 fps, with the whole 3D scene in it", probeHd.includes("1920x1080 60 fps") && probeHd.includes("1280x720 30 fps") && sceneSame.meanDiff < 3, `this video's exports: ${probeHd.join(", ")}; mean difference from the 720p frame: ${sceneSame.meanDiff.toFixed(2)} of 255`);
  fs.writeFileSync(path.join(outDir, "25-3d-1080p.png"), hd3d);
  shots.push(path.join(outDir, "23-explainer-steps-1080p.png"), path.join(outDir, "25-3d-1080p.png"));
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- 5i. a video clip in the video ---------- */
  // Each frame of this clip says its own number, as eight black or white bars: a wrong frame anywhere shows.
  const clipSource = path.join(scratch, "Numbered frames.mov");
  spawnSync(ffmpegBin, ["-y", "-f", "lavfi", "-i", "color=black:s=640x360:r=30:d=3,format=gray,geq=lum='if(mod(floor(N/pow(2,floor(X/80))),2),235,16)'", "-f", "lavfi", "-i", "aevalsrc='if(gte(t,2),0.5*sin(2*PI*440*t),0)':d=3", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-crf", "16", "-c:a", "aac", clipSource]);
  const numberOf = (bytes) => Array.from(bytes).reduce((n, v, i) => n + (v > 128 ? 2 ** i : 0), 0);
  /** The frame number in a picture (a PNG), or in every frame of a video. */
  const numbersIn = (input, crop = "") => {
    const raw = spawnSync(ffmpegBin, ["-v", "error", "-i", input, "-vf", `${crop}scale=8:1:flags=area,format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1e8 }).stdout;
    return Array.from({ length: Math.floor(raw.length / 8) }, (_, i) => numberOf(raw.subarray(i * 8, i * 8 + 8)));
  };
  /** The frame number the preview shows right now, as seen on the screen. */
  const previewNumber = async () => {
    const png = path.join(scratch, "preview.png");
    fs.writeFileSync(png, await page.locator('[data-testid="mograph-stage"]').screenshot());
    return numbersIn(png, "crop=iw:ih/5:0:ih*0.4,")[0];
  };
  const cid = await newVideo(page, "Numbered clip");
  await sleep(200);
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  // Drop the file on the panel, as from a folder window: a real file with a real path.
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<input type="file" id="verify-file" multiple style="position:fixed;opacity:0">'));
  const cdp = await page.context().newCDPSession(page);
  const dropFiles = async (...files) => {
    // (Not setInputFiles: over CDP it sends the bytes, and a dropped file has a path.)
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#verify-file" });
    await cdp.send("DOM.setFileInputFiles", { files, nodeId });
    await page.evaluate(() => {
      const dataTransfer = new DataTransfer();
      for (const f of document.getElementById("verify-file").files) dataTransfer.items.add(f);
      document.querySelector(".mg-assets").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    });
  };
  await dropFiles(clipSource);
  await page.getByRole("button", { name: "Add to video" }).waitFor({ timeout: 60_000 });
  const clipAsset = (await project(page, cid)).assets.find((a) => a.kind === "video");
  check("11", "a video file dropped on the Assets tab is converted and listed", clipAsset?.rel === "assets/Numbered frames.mp4" && clipAsset.width === 640 && clipAsset.hasAudio && Math.abs(clipAsset.durationMs - 3000) < 60, clipAsset ? `${clipAsset.rel}, ${clipAsset.width} × ${clipAsset.height}, ${clipAsset.durationMs} ms, sound: ${clipAsset.hasAudio}` : "no video asset");
  const lenBefore = (await project(page, cid)).spec.meta.durationMs;
  await scrubTo(page, 1000, lenBefore);
  await page.getByRole("button", { name: "Add to video" }).click();
  await sleep(1300);
  const withClip = (await project(page, cid)).spec;
  const added = withClip.elements.find((e) => e.type === "video");
  const startFrame = Math.round((added.start / 1000) * 30);
  check("11", "Add to video puts it at the playhead, whole, with its sound on, and the video is long enough for it", Math.abs(added.start - 1000) < 40 && Math.abs(added.length - 3000) < 60 && added.props.width === 1280 && added.props.height === 720 && added.volume === 1 && withClip.meta.durationMs >= added.start + added.length - 1, `start ${added.start}, length ${added.length}, video ${lenBefore} → ${withClip.meta.durationMs} ms`);
  const scrubbed = [];
  for (const ms of [2500, 1200, 3700]) {
    await scrubTo(page, ms, withClip.meta.durationMs);
    await sleep(250);
    scrubbed.push([Math.round(((await timeMs(page)) / 1000) * 30) - startFrame, await previewNumber()]);
  }
  check("11", "scrubbing the preview, back and forth, shows the right frame of the clip", scrubbed.every(([want, got]) => Math.abs(want - got) <= 1), scrubbed.map(([want, got]) => `frame ${want}: ${got}`).join(", "));
  await shot(page, "26-video-clip-in-the-editor");
  await scrubTo(page, 1100, withClip.meta.durationMs);
  await page.locator('[data-testid="mograph-play"]').click();
  await sleep(900);
  const t0 = await timeMs(page);
  const playingNumber = await previewNumber();
  const t1 = await timeMs(page);
  await page.locator('[data-testid="mograph-play"]').click();
  const [lo, hi] = [t0, t1].map((t) => ((t - added.start) / 1000) * 30);
  check("11", "while playing, the clip runs along with the playhead", playingNumber >= lo - 6 && playingNumber <= hi + 6 && hi > lo, `frame ${playingNumber} on screen between playhead frames ${lo.toFixed(0)} and ${hi.toFixed(0)}`);

  // The bar on the timeline: drag the body to move, an end to trim. One undo step each.
  const bar = page.locator(`[data-clip="${added.id}"]`);
  const barBox = await bar.boundingBox();
  const perMs = barBox.width / added.length;
  const mid = centerOf(barBox);
  await dragMouse(page, mid, { x: mid.x - 500 * perMs, y: mid.y });
  const movedClip = (await project(page, cid)).spec.elements.find((e) => e.type === "video");
  const endBox = centerOf(await bar.locator('[data-clip-end="end"]').boundingBox());
  await dragMouse(page, endBox, { x: endBox.x - 1000 * perMs, y: endBox.y });
  const frontBox = centerOf(await bar.locator('[data-clip-end="start"]').boundingBox());
  await dragMouse(page, frontBox, { x: frontBox.x + 500 * perMs, y: frontBox.y });
  const trimmed = (await project(page, cid)).spec.elements.find((e) => e.type === "video");
  check("11", "dragging the bar moves the clip; dragging its ends trims it without shifting the picture", Math.abs(movedClip.start - 500) < 40 && movedClip.length === added.length && Math.abs(trimmed.start - 1000) < 70 && Math.abs(trimmed.trim - 500) < 70 && Math.abs(trimmed.length - 1500) < 100, `moved to ${movedClip.start}; trimmed to start ${trimmed.start}, length ${trimmed.length}, ${trimmed.trim} ms into the file`);
  await shot(page, "27-video-clip-trimmed");
  await page.locator('[data-testid="mograph-clip-speed"]').selectOption("2");
  await sleep(1100);
  const faster = (await project(page, cid)).spec.elements.find((e) => e.type === "video");
  for (let i = 0; i < 4; i++) await page.locator('[data-testid="prod-undo"]').click();
  await sleep(1100);
  check("11", "speed 2× halves its length, and four undos take back the four edits", faster.speed === 2 && Math.abs(faster.length - trimmed.length / 2) < 1 && JSON.stringify((await project(page, cid)).spec) === JSON.stringify(withClip), `length ${trimmed.length} → ${faster.length}`);

  // Dragging a clip that is not selected: its settings open under the preview and resize it, which must not throw the drag off.
  await page.keyboard.press("Escape");
  await scrubTo(page, 2000, withClip.meta.durationMs);
  const well = await page.locator('[data-testid="mograph-gizmo"]').boundingBox();
  const grabbed = centerOf(well);
  await dragMouse(page, grabbed, { x: grabbed.x + 60, y: grabbed.y + 30 });
  const clipAt = (await project(page, cid)).spec.elements.find((e) => e.type === "video").props;
  const perPx = 1280 / well.width;
  check("11", "a clip dragged in the preview follows the pointer exactly, also when it was not selected before", Math.abs(clipAt.x - added.props.x - 60 * perPx) < 4 && Math.abs(clipAt.y - added.props.y - 30 * perPx) < 4 && (await page.locator('[data-testid="mograph-clip"]').count()) === 1, `moved ${clipAt.x - added.props.x}, ${clipAt.y - added.props.y}; expected ${(60 * perPx).toFixed(0)}, ${(30 * perPx).toFixed(0)}`);
  await page.locator('[data-testid="prod-undo"]').click();
  await sleep(1100);

  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  await page.locator('[data-testid="mograph-export"]').click();
  await page.locator('[data-testid="mograph-exports"] li').first().waitFor({ timeout: 300_000 });
  const clipVideo = outFile(cid, (await project(page, cid)).exports[0].file);
  const shownNumbers = numbersIn(clipVideo, "crop=iw:ih/5:0:ih*0.1,");
  const clipFrames = Math.round((added.length / 1000) * 30);
  const wrong = Array.from({ length: clipFrames }, (_, i) => i).filter((i) => shownNumbers[startFrame + i] !== i);
  check("11", "every frame of the exported video shows exactly its own frame of the clip", wrong.length === 0 && clipFrames >= 89, `${clipFrames - wrong.length} of ${clipFrames} frames right${wrong.length ? `; wrong: ${wrong.slice(0, 8).map((i) => `${i} shows ${shownNumbers[startFrame + i]}`).join(", ")}` : ""}`);
  const loudness = (from, len) => Number((/mean_volume: (-?[\d.]+)/.exec(spawnSync(ffmpegBin, ["-hide_banner", "-ss", String(from), "-t", String(len), "-i", clipVideo, "-vn", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr ?? "") ?? [])[1] ?? "-999");
  const s0 = added.start / 1000;
  const [quiet, loud] = [loudness(0.1, s0 + 1.7), loudness(s0 + 2.1, 0.8)];
  check("11", "and its sound is in the video, at the moment it belongs to", quiet < -60 && loud > -20, `before the tone ${quiet} dB, during it ${loud} dB`);
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- 5j. tidy timeline, several keyframes at once, SVG and 3D models ---------- */
  await verifyObjects({ page, check, shot, shots, sleep, project, stageFrame, centerOf, dragMouse, comparePngs, stillAt, dropFiles, scrubTo, outDir, scratch, ffmpegBin });

  /* ---------- 5j2. layers: colors, find, click through, deselect, reorder ---------- */
  await verifyLayers({ page, check, shot, sleep, project, stageFrame, centerOf, dragMouse, comparePngs, stillAt });

  /* ---------- 5j2b. the timeline: wheel zoom around the playhead, numpad minus and plus close and open every row ---------- */
  await verifyZoomFold({ page, check, shot, sleep, scrubTo });

  /* ---------- 5j3. the graph editor, values of several keyframes, the properties panel, layer blocks ---------- */
  await verifyCurves({ page, check, shot, sleep, project, stageFrame, centerOf, dragMouse, scrubTo });
  await verifyPanel({ page, check, shot, sleep });
  await verifyBlocks({ page, check, shot, sleep, project, stageFrame, centerOf, scrubTo, stillAt });

  /* ---------- 5j4. a text's words: in the preview, in the panel, by the assistant ---------- */
  await verifyText({ page, check, shot, sleep, project, stageFrame, sendPrompt, problems });

  /* ---------- 5j5. parenting: in the spec, in the export, in the timeline, by the assistant ---------- */
  await verifyParent({ page, check, shot, sleep, project, stageFrame, sendPrompt, problems, stillAt, comparePngs, scrubTo, centerOf, outFile, outDir, scratch, ffmpegBin, displayScale });

  /* ---------- 5k. images from the art generator ---------- */
  await verifyImages({ page, check, shot, sleep, project, art, sendPrompt, stageFrame, scrubTo });

  /* ---------- 5k2. drag and drop: files into the project, assets into the video ---------- */
  await verifyDrops({ page, check, shot, sleep, project, scratch, ffmpegBin });

  /* ---------- 5l. animation libraries: GSAP, Lottie, particles, post-processing ---------- */
  await verifyLibs({ page, check, shot, sleep, project, stageFrame, sendPrompt, stillAt, dropFiles, scrubTo, outDir, scratch, ffmpegBin, userData, problems, expectedLog, outFile });

  /* ---------- 5m. storyboard first: the shot list, approved, before any spec ---------- */
  await verifyStoryboard({ page, check, shot, shots, project, outDir, problems, modelRequests: () => stub.requests.length });
  await openVideo(page, "Built in 3D");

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
  // Chat's skill list names Mograph Suite once: the 3d:forma skill's line says its .glb can go into a Mograph video.
  // Nothing else of Mograph's may be there (its instructions, its skill, its tools).
  const chatSystem = systemOf(chatReq);
  const mographLines = chatSystem.split("\n").filter((l) => /mograph/i.test(l));
  const mographElsewhere = mographLines.filter((l) => !l.startsWith("- 3d:forma: "));
  check("6", "Chat still answers, with its own tools and instructions and nothing of Mograph's", chatTools.includes("read_file") && !chatTools.some((n) => n.startsWith("mograph_")) && mographElsewhere.length === 0, `${chatTools.length} tools (read_file: ${chatTools.includes("read_file")}), ${chatTools.filter((n) => n.startsWith("mograph_")).length} named mograph_*; lines of its instructions that name Mograph: ${mographLines.length}, besides the 3d:forma skill's: ${mographElsewhere.length}${mographElsewhere.length ? ` ("${mographElsewhere[0].slice(0, 120)}")` : ""}`);
  await shot(page, "11-chat-after");
  await tab(page, "Production Assistant").click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 }).catch(() => {});
  await page.locator("nav.prod-steps button", { hasText: /^Script$/ }).click().catch(() => {});
  await sleep(1500);
  // Mograph Suite is a tool of the production now: the Production Assistant opens on the production, and its own pages show without the suite.
  const paOpen = { selected: await tab(page, "Production Assistant").getAttribute("aria-selected"), nav: await page.locator("nav.prod-steps").isVisible(), active: await page.locator("nav.prod-steps button.active").textContent().catch(() => null), mograph: await page.locator('[data-testid="mograph-root"]').isVisible() };
  check("6", "Production Assistant opens as before, on the production; its pages show without Mograph Suite", paOpen.selected === "true" && paOpen.nav && paOpen.active?.trim() === "Script" && paOpen.mograph === false, JSON.stringify(paOpen));
  await shot(page, "12-production-after");
  const videoDocs = fs.existsSync(path.join(userData, "mograph-videos")) ? fs.readdirSync(path.join(userData, "mograph-videos")).filter((f) => f.endsWith(".json")) : [];
  const videoFolders = fs.existsSync(path.join(production.folder, "mograph")) ? fs.readdirSync(path.join(production.folder, "mograph")) : [];
  const listedVideos = await page.evaluate((id) => window.cascade.listMographs(id), production.id);
  check(
    "6",
    "Mograph keeps its videos' documents in app data (mograph-videos), their files in the production's folder, and adds nothing to the user's skills",
    videoDocs.length === listedVideos.length && videoFolders.length === listedVideos.length && !fs.existsSync(path.join(userData, "mographs")) && !fs.existsSync(path.join(userData, "skills", "mograph")) && !fs.existsSync(path.join(userData, "skills", "surface-skills")),
    `mograph-videos/ holds ${videoDocs.length} documents for the ${listedVideos.length} videos listed; <production>/mograph holds ${videoFolders.length} folders`
  );

  // The view is remembered, and the app still quits (the hidden recorder window must not keep it alive).
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-root"]').waitFor({ timeout: 10_000 });
  await sleep(500);
  await quit(run);
  run = await launch();
  await run.page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  await sleep(1200);
  const reopened = await run.page.evaluate(() => ({ selected: document.querySelector('.view-tabs [role=tab][aria-selected="true"]')?.textContent?.trim(), panel: document.querySelector("nav.prod-steps button.active")?.getAttribute("data-panel") ?? null, title: document.querySelector('[data-testid="mograph-video-menu"] .mg-video-title')?.textContent, chat: document.querySelector(".mg-chat")?.textContent ?? "" }));
  const canvasAfterRestart = await stageFrame(run.page).evaluate(() => document.querySelectorAll("canvas[data-mograph3d]").length);
  check("2", "after a restart the app reopens on the production's Mograph Suite with the same video, its conversation and its 3D preview", reopened.selected === "Production Assistant" && reopened.panel === "mograph" && reopened.title === "Built in 3D" && /three, because/.test(reopened.chat) && canvasAfterRestart === 1, `${reopened.selected} / ${reopened.panel} / ${reopened.title}`);
  await shot(run.page, "13-after-restart");
  await quit(run);
  run = null;
} catch (e) {
  problems.push(`harness: ${e.stack ?? e.message}`);
  try { if (run) await shot(run.page, "failure"); } catch { /* ignore */ }
  if (run) await quit(run);
}
await stub.close();
art.close();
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
    if (/\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(line) && !expectedLog.some((re) => re.test(line))) problems.push(`${f}: ${line}`);
  }
}
try { fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log")); } catch { /* none */ }
const failed = checks.filter((c) => !c.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ displayScale: displayScale || "the display's own", devicePixelRatio: measuredScale, checks, problems, shots, video: exportedCopy, modelRequests: stub.requests.length, voiceRequests: voiceRequests.length }, null, 2));
fs.rmSync(userData, { recursive: true, force: true });
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(workspace, { recursive: true, force: true });

console.log(`\nOutput: ${outDir}`);
console.log(`Display scale: ${displayScale || "the display's own"} (devicePixelRatio ${measuredScale ?? "not measured"}).`);
console.log(problems.length ? `PROBLEMS (${problems.length}):\n${problems.map((p) => "  " + p).join("\n")}` : "No renderer/main errors logged.");
console.log(`${checks.length - failed.length}/${checks.length} checks passed.`);
process.exit(failed.length || problems.length ? 1 : 0);
