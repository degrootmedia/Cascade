/**
 * Built-app check: the Animatic Editor's reversed clips and its strip labels (tasks/todo.md, "Animatic: reversed clips
 * and shot-number strip labels"). Launches the BUILT app with a throwaway profile and drives it over CDP.
 *
 *   npx electron-vite build --outDir _verify-build   (leaves a running app's build alone; see tasks/lessons.md)
 *   node scripts/animatic-verify.mjs [--app _verify-build] [--out ../tasks/screenshots] [--gop 250] [--size 1920x1080]
 *                                    [--only O,R1] [--probe] [--keep]
 *
 * The fixture clips burn their frame number into the picture and carry it as an 8-bit strip along the top, so a
 * person can read a screenshot and ffmpeg can read a rendered file. What the monitor shows is read from the browser
 * itself (requestVideoFrameCallback: the timestamp of each frame it presents; for a parked <video>, the time its
 * finished seek landed on), never from the time that was merely asked for.
 *
 * The app runs twice.
 * First with preview proxies impossible to make (a file sits where their folder goes), so reversed clips step
 * through the 1080p original, slowly:
 *   O1-O7  the reverse checks below, with the limits a slow source allows: right direction, right range, never
 *          frozen, never a frame from elsewhere;
 *   L1-L6, L8  the strip labels;
 *   R8     Reverse set in the editor is saved.
 * Then again, as a person would reopen it:
 *   A5     the reversed clips' sources get their preview proxy without being asked;
 *   R1  a trimmed reversed clip plays its range backwards, through the cuts on both sides;
 *   R2  a full reversed clip plays from its last frame to its first, from its start and from its middle;
 *   R3  scrubbing forwards and backwards across a reversed clip shows the frame under the playhead;
 *   R4  reverse with a constant speed and with a speed ramp;
 *   R5  dissolves into and out of a reversed clip;
 *   R6  a loop region inside a reversed clip repeats;
 *   R7  audio: nothing audible plays while a reversed clip runs;
 *   R8  the clip reversed before the restart plays backwards;
 *   R9  the rendered file shows the frames the monitor shows;
 *   L7  the labels after the restart.
 * Output: <out>/<timestamp>-animatic/*.png and report.json. Exit 1 on any failed check or logged error.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const has = (f) => process.argv.includes(f);
const port = Number(arg("--port", "9361"));
const gop = Number(arg("--gop", "250"));
const [W, H] = arg("--size", "1920x1080").split("x").map(Number);
const only = arg("--only", "");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-animatic`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-animatic-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-animatic-prod-"));
fs.mkdirSync(outDir, { recursive: true });
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

const FPS = 24;
const PROD = "animaticcheck";
const results = [];
const problems = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${detail ? ` (${detail})` : ""}`);
};
const note = (id, what, detail) => {
  results.push({ id, what, note: true, detail });
  console.log(`NOTE ${id} ${what}: ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** `--only R2,L` runs the checks whose id starts with one of those (and the groups those sit in). */
const want = (id) => !only || only.split(",").some((p) => id.startsWith(p) || p.startsWith(id));

// ---- fixture media ---------------------------------------------------------------------------------------------
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const ff = (args, opts) => execFileSync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", ...args], opts);
/** A clip whose every frame says which frame it is: a big number, a box that moves left to right, and the number
 *  again as 8 black/white blocks along the top (least significant bit on the left). */
function counterClip(file, seconds, bg, tag, hz) {
  ff([
    "-f", "lavfi", "-i", `color=c=${bg}:s=${W}x${H}:r=${FPS}:d=${seconds}`,
    "-f", "lavfi", "-i", `color=c=black:s=8x1:r=${FPS}:d=${seconds},format=gray,geq=lum='255*mod(floor(N/pow(2,X)),2)'`,
    "-f", "lavfi", "-i", `color=c=orange:s=${Math.round(W / 14)}x${Math.round(H / 4)}:r=${FPS}:d=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=${seconds}`,
    "-filter_complex",
    `[1:v]scale=${W}:${Math.round(H / 9)}:flags=neighbor[code];` +
      `[0:v]drawtext=fontfile='${font}':text='${tag}%{frame_num}':start_number=0:fontsize=${Math.round(H / 4)}:fontcolor=white:x=(w-tw)/2:y=h*0.62[bg];` +
      `[bg][2:v]overlay=x='t*(W-w)/${seconds}':y=H*0.28[mv];[mv][code]overlay=0:0,format=yuv420p[v]`,
    "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", String(gop),
    "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart", file,
  ]);
}
const still = (file, bg, text) =>
  ff(["-f", "lavfi", "-i", `color=c=${bg}:s=1280x720:r=1:d=1`, "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=120:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, "-frames:v", "1", file]);

for (const d of ["boards", "videos", "out", "references", "audio"]) fs.mkdirSync(path.join(folder, d), { recursive: true });
const COUNT = "videos/a very long take name for shot two - final v3.mp4"; // 8 s, frames 0..191
const OTHER = "videos/other.mp4"; // 6 s, frames 0..143
const FRAMES = { [COUNT]: 192, [OTHER]: 144 };
/** How a source's preview proxy is named, up to its hash (out/proxies/<name, tidied>-<hash>.mp4). */
const proxyStem = (src) => `out/proxies/${path.basename(src).replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9-_]+/g, "-")}-`;
counterClip(path.join(folder, COUNT), 8, "0x1c2433", "", 330);
counterClip(path.join(folder, OTHER), 6, "0x203a22", "B", 660);
still(path.join(folder, "boards/s1.jpg"), "gray", "STILL 1");
still(path.join(folder, "boards/s2.jpg"), "gray", "STILL 2");
still(path.join(folder, "boards/s3.jpg"), "teal", "STILL 3");
still(path.join(folder, "boards/s4.jpg"), "maroon", "STILL 4");
still(path.join(folder, "boards/loose.jpg"), "purple", "LOOSE");
ff(["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=6", path.join(folder, "audio/tone.wav")]);
/** Where the proxies' folder goes. A FILE here makes every proxy fail, so the originals preview. */
const proxyDir = path.join(folder, "out/proxies");
fs.writeFileSync(proxyDir, "not a folder: animatic-verify blocks the preview proxies for its first run");

// ---- the production ---------------------------------------------------------------------------------------------
const videoShot = (id, number, board, clip) => ({
  id, number, audio: "", visual: `Frame ${number}`, durationSec: 2, graphMigrated: true,
  graphImageGens: [{ path: board, prompt: "", model: "m", at: "" }], graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
  graphVideoNodes: [{ id: "vid0", prompt: "", model: "m", source: { kind: "imagegen" }, gens: [{ path: clip, prompt: "", model: "m", at: "" }], genIndex: 0 }],
});
const stillShot = (id, number, board) => ({
  id, number, audio: "", visual: `Frame ${number}`, durationSec: 2, graphMigrated: true,
  graphImageGens: [{ path: board, prompt: "", model: "m", at: "" }], graphOutputSource: "imagegen",
});
const shots = [
  videoShot("s1", "0100", "boards/s1.jpg", OTHER), videoShot("s2", "0200", "boards/s2.jpg", COUNT),
  stillShot("s3", "0300", "boards/s3.jpg"), stillShot("s4", "0400", "boards/s4.jpg"),
];

/** The timeline's clips, in order on V1. `in`/`out` are source seconds. */
const V = [
  { id: "c-a", src: OTHER, in: 0, out: 2, shotId: "s1" },
  { id: "c-revtrim", src: COUNT, in: 1, out: 5, reversed: true, shotId: "s2" },
  { id: "c-b", src: OTHER, in: 2, out: 4 },
  { id: "c-revfull", src: COUNT, in: 0, out: 8, reversed: true },
  { id: "c-rev2x", src: COUNT, in: 2, out: 6, reversed: true, speed: 2 },
  { id: "c-revramp", src: COUNT, in: 1, out: 5, reversed: true, speedCurve: [{ atSec: 0, speed: 0.5 }, { atSec: 2, speed: 2 }] },
  { id: "c-c", src: OTHER, in: 0, out: 2 },
  { id: "c-revdis", src: COUNT, in: 2, out: 5, reversed: true },
  { id: "c-d", src: OTHER, in: 2, out: 4 },
  { id: "c-still", still: "boards/s3.jpg", hold: 2, shotId: "s3" },
  { id: "c-loose", still: "boards/loose.jpg", hold: 2 },
  { id: "c-still4", still: "boards/s4.jpg", hold: 2, shotId: "s4" },
  { id: "c-e", src: OTHER, in: 4, out: 6 }, // reversed in the editor during the first run (R8)
];
/** Source seconds a clip has used up `local` seconds into its place on the timeline (its speed, or the ramp's
 *  integral: straight lines between keyframes, flat after the last). Written out here, not imported, so the check
 *  does not test the app's timing code against itself. */
function consumed(c, local) {
  if (!c.speedCurve) return local * (c.speed ?? 1);
  const k = c.speedCurve;
  const at = (t) => {
    if (t <= k[0].atSec) return k[0].speed;
    for (let i = 1; i < k.length; i++) if (t <= k[i].atSec) return k[i - 1].speed + ((k[i].speed - k[i - 1].speed) * (t - k[i - 1].atSec)) / (k[i].atSec - k[i - 1].atSec);
    return k[k.length - 1].speed;
  };
  let acc = 0;
  const steps = 4000;
  for (let i = 0; i < steps; i++) acc += at(((i + 0.5) / steps) * local) * (local / steps);
  return acc;
}
const durOf = (c) => {
  if (c.still) return c.hold;
  if (!c.speedCurve) return (c.out - c.in) / (c.speed ?? 1);
  let lo = 0, hi = 60;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (consumed(c, mid) < c.out - c.in) lo = mid; else hi = mid; }
  return Math.round(((lo + hi) / 2) * FPS) / FPS;
};
let cursor = 0;
for (const c of V) { c.start = cursor; c.dur = durOf(c); cursor += c.dur; c.end = cursor; }
const TOTAL = cursor;
const clip = (id) => V.find((c) => c.id === id);
/** The source second a clip shows `local` seconds in (also before its start and after its end: a dissolve's handles). */
const sourceAt = (c, local, reversed = c.reversed) => {
  const used = local < 0 ? local * (c.speedCurve ? c.speedCurve[0].speed : c.speed ?? 1) : consumed(c, local);
  return reversed ? c.out - used : c.in + used;
};
/** The frame of the file on show at a source second. Going backwards, a frame is on show until the second reaches
 *  its start, so the frame AT a boundary is the one before it - as the render, which reverses whole frames, has it. */
const frameAt = (c, sec, reversed = c.reversed) =>
  Math.max(0, Math.min(FRAMES[c.src] - 1, reversed ? Math.ceil(sec * FPS - 1e-6) - 1 : Math.floor(sec * FPS + 1e-6)));
const timelineDoc = {
  version: 1,
  tracks: [{ id: "v1", kind: "video", name: "V1" }, { id: "a1", kind: "audio", name: "A1" }],
  clips: [
    ...V.map((c) => c.still
      ? { id: c.id, trackId: "v1", sourceKind: "still", srcRel: c.still, holdSec: c.hold, timelineStartSec: c.start, ...(c.shotId ? { shotId: c.shotId } : {}) }
      : { id: c.id, trackId: "v1", sourceKind: "video", srcRel: c.src, sourceInSec: c.in, sourceOutSec: c.out, timelineStartSec: c.start,
          ...(c.reversed ? { reversed: true } : {}), ...(c.speed ? { speed: c.speed } : {}), ...(c.speedCurve ? { speedCurve: c.speedCurve } : {}), ...(c.shotId ? { shotId: c.shotId } : {}) }),
    // An audio-track clip, reversed, under the full reversed picture.
    { id: "a-rev", trackId: "a1", sourceKind: "audio", srcRel: "audio/tone.wav", name: "tone.wav", sourceInSec: 0, sourceOutSec: 4, timelineStartSec: clip("c-revfull").start, reversed: true },
  ],
  transitions: [
    { id: "tr1", type: "dissolve", outgoingClipId: "c-c", incomingClipId: "c-revdis", durationSec: 1 },
    { id: "tr2", type: "dissolve", outgoingClipId: "c-revdis", incomingClipId: "c-d", durationSec: 1 },
  ],
};
const now = new Date().toISOString();
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
const docFile = path.join(userData, "productions", `${PROD}.json`);
fs.writeFileSync(docFile, JSON.stringify({
  meta: { id: PROD, name: "Animatic check", folder, createdAt: now, updatedAt: now }, currentStep: 4,
  visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots }], characters: [], products: [], references: [],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assembly: { fps: FPS, width: 1280, height: 720, exportDir: "out/assembly" },
  timeline: timelineDoc,
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));
const savedDoc = () => JSON.parse(fs.readFileSync(docFile, "utf8"));

// ---- the app ------------------------------------------------------------------------------------------------------
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(electronPath, [launchDir], { cwd: appDir, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); }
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
  await page.addStyleTag({ content: ".modal-backdrop:not(.confirm-layer){display:none !important}" });
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await openAnimatic(page);
  return { child, browser, page };
}
async function openAnimatic(page) {
  await page.locator("nav.prod-steps button", { hasText: /^Animatic$/ }).click();
  await page.locator(".prod-animatic-scrub").waitFor({ timeout: 10_000 });
  await sleep(2500); // the pool mounts and the filmstrips load
  await page.evaluate(installRecorder);
}
/** Quit like a user (tasks/lessons.md: a hard kill is not a restart). */
async function quit(run) {
  try { await run.page.evaluate(() => window.close()); } catch { /* already closing */ }
  for (let i = 0; i < 40 && run.child.exitCode === null; i++) await sleep(250);
  if (run.child.exitCode === null) run.child.kill();
  try { await run.browser.close(); } catch { /* gone */ }
  await sleep(500);
}

/** In the page: note every frame each monitor <video> presents, and once per animation frame where the playhead is
 *  and what the <video> on show (and the one under it in a dissolve) is doing. */
function installRecorder() {
  if (window.__rec) return;
  const rec = (window.__rec = { samples: [], frames: [], nextId: 1 });
  const hook = (v) => {
    if (v.__recId) return;
    v.__recId = rec.nextId++;
    const cb = (at, md) => {
      rec.frames.push({ el: v.__recId, at, t: md.mediaTime });
      v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
  };
  const file = (m) => decodeURIComponent((m.currentSrc || m.src || "").replace(/^cascade-media:\/\/[^/]+\//, "").replace(/[?#].*$/, ""));
  const state = (v) => (v ? { el: v.__recId, file: file(v), ct: v.currentTime, paused: v.paused, seeking: v.seeking, rs: v.readyState } : null);
  /** The playhead, as a percentage of the timeline. The browser hands a style back to six digits, which here is a
   *  thousandth of a frame: enough to put a playhead parked on a frame boundary in the frame next door. The value
   *  React was given for it is exact. */
  window.__headPct = () => {
    const el = document.querySelector(".prod-animatic-scrub-head");
    if (!el) return NaN;
    const props = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    const exact = parseFloat(props ? el[props]?.style?.left : "");
    return Number.isFinite(exact) ? exact : parseFloat(el.style.left);
  };
  const loop = () => {
    const root = document.querySelector(".prod-animatic-preview");
    const head = document.querySelector(".prod-animatic-scrub-head");
    if (root && head) {
      const vids = [...root.querySelectorAll("video")];
      vids.forEach(hook);
      const body = document.querySelector(".prod-animatic-body");
      const audible = [...body.querySelectorAll("video, audio")]
        .filter((m) => !m.paused && !m.muted && m.volume > 0)
        .map((m) => ({ tag: m.tagName, file: file(m), t: m.currentTime, rate: m.playbackRate }));
      rec.samples.push({
        at: performance.now(), pct: window.__headPct(),
        live: state(vids.find((v) => v.classList.contains("live"))), under: state(vids.find((v) => v.classList.contains("blend-under"))),
        // Every monitor <video>, on show or not: one parked out of sight presents no frames to report, so where
        // its seek landed is the only record of what it will show the moment a cut puts it up.
        all: vids.map(state),
        audible,
      });
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

const pageNow = (page) => page.evaluate(() => performance.now());
const head = (page) => page.evaluate((total) => (window.__headPct() / 100) * total, TOTAL);
const scrubBox = (page) => page.locator(".prod-animatic-scrub").boundingBox();
async function seekTo(page, sec) {
  const b = await scrubBox(page);
  await page.mouse.click(b.x + (sec / TOTAL) * b.width, b.y + b.height / 2);
  await sleep(700);
}
const playButton = (page) => page.locator(".prod-animatic-transport button").first();
/** Play from where the playhead is until it passes `sec` (or for `forMs`), then pause. */
async function playUntil(page, sec, { forMs } = {}) {
  await playButton(page).click();
  const t0 = Date.now();
  for (;;) {
    await sleep(40);
    if (forMs != null ? Date.now() - t0 >= forMs : (await head(page)) >= sec) break;
    if (Date.now() - t0 > 60_000) throw new Error(`playback did not reach ${sec}s`);
  }
  await playButton(page).click();
  await sleep(300);
}
const recording = (page, from, to) =>
  page.evaluate(([from, to]) => ({
    samples: window.__rec.samples.filter((s) => s.at >= from && s.at <= to),
    frames: window.__rec.frames.filter((f) => f.at >= from - 5000 && f.at <= to),
  }), [from, to]);

/**
 * What the monitor showed while the playhead was in [fromSec, toSec): for each animation frame, the frame the
 * element on show had on screen, against the frame the timeline asks for there.
 * On screen: for a parked <video> whose seek has landed, the frame at its time; otherwise the last one the browser
 * said it presented (while a seek is in flight the old frame stays up). Every monitor <video> is followed, shown or
 * not, so the frame one was parked on out of sight is known when a cut puts it up.
 * Asked for: a reversed clip is stepped, one whole timeline frame at a time like the render, so it is asked for the
 * frame of the timeline frame the playhead is in; a forward clip plays, and is asked for the frame at the playhead.
 */
function measure(rec, c, fromSec, toSec, { role = "live", reversed = c.reversed } = {}) {
  const byEl = new Map();
  for (const f of rec.frames) { if (!byEl.has(f.el)) byEl.set(f.el, []); byEl.get(f.el).push(f); }
  const read = new Map(); // per <video>: how many of its presented frames the samples have passed
  const onShow = new Map(); // per <video>: the frame it has up
  const lastFrame = FRAMES[c.src] - 1;
  const rows = [];
  let before = null;
  for (const s of rec.samples) {
    for (const m of s.all) {
      const list = byEl.get(m.el) ?? [];
      let i = read.get(m.el) ?? 0;
      for (; i < list.length && list[i].at <= s.at + 0.5; i++) onShow.set(m.el, Math.round(list[i].t * FPS));
      read.set(m.el, i);
      if (m.paused && !m.seeking && m.rs >= 2) onShow.set(m.el, Math.floor(m.ct * FPS + 1e-6));
    }
    // Time the playhead spent moving since the sample before: a picture standing still while the transport is
    // parked (before Play takes, after Pause) is not a picture that froze.
    const ranMs = before && s.pct !== before.pct ? s.at - before.at : 0;
    before = s;
    const p = (s.pct / 100) * TOTAL;
    if (p < fromSec || p >= toSec) continue;
    const m = s[role];
    const up = m ? onShow.get(m.el) ?? null : null;
    const local = (reversed ? Math.floor(p * FPS + 1e-6) / FPS : p) - c.start;
    rows.push({
      at: s.at, p, ranMs, el: m?.el ?? null, shown: up == null ? null : Math.max(0, Math.min(lastFrame, up)),
      rightFile: !!m && (m.file === c.src || m.file.startsWith(proxyStem(c.src))),
      want: frameAt(c, sourceAt(c, local, reversed), reversed), audible: s.audible,
    });
  }
  const known = rows.filter((r) => r.shown != null && r.rightFile);
  const errs = known.map((r) => r.shown - r.want);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  let distinct = 0, forward = 0, backward = 0, longestHoldMs = 0, heldMs = 0, prev = null;
  for (const r of known) {
    if (prev == null || r.shown !== prev) {
      distinct++;
      if (prev != null) { if (r.shown > prev) forward++; else backward++; }
      longestHoldMs = Math.max(longestHoldMs, heldMs);
      heldMs = 0; prev = r.shown;
    } else heldMs += r.ranMs;
  }
  longestHoldMs = Math.max(longestHoldMs, heldMs);
  const ranSec = rows.reduce((n, r) => n + r.ranMs, 0) / 1000;
  const shownList = known.map((r) => r.shown);
  const worst = [...known].sort((a, b) => Math.abs(b.shown - b.want) - Math.abs(a.shown - a.want)).slice(0, 4);
  return {
    samples: rows.length, missing: rows.length - known.length, distinct, shownFps: ranSec > 0 ? +(distinct / ranSec).toFixed(1) : 0,
    forward, backward, longestHoldMs: Math.round(longestHoldMs),
    maxErr: abs.length ? abs[abs.length - 1] : null, p90Err: abs.length ? abs[Math.floor(abs.length * 0.9)] : null,
    meanErr: errs.length ? +(errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(1) : null,
    lowest: shownList.length ? Math.min(...shownList) : null, highest: shownList.length ? Math.max(...shownList) : null,
    first: known.length ? `shown ${known[0].shown} want ${known[0].want}` : "nothing shown",
    last: known.length ? `shown ${known[known.length - 1].shown} want ${known[known.length - 1].want}` : "nothing shown",
    firstFrames: shownList.slice(0, 10),
    worst: worst.map((r) => ({ p: +r.p.toFixed(6), timelineFrame: +(r.p * FPS).toFixed(4), el: r.el, shown: r.shown, want: r.want })),
    rows,
  };
}
const brief = (m) => `${m.samples} samples, ${m.distinct} frames shown (${m.shownFps}/s), frames off: max ${m.maxErr} p90 ${m.p90Err} mean ${m.meanErr}, steps back ${m.backward} forward ${m.forward}, longest hold ${m.longestHoldMs} ms, first ${m.first}, last ${m.last}, missing ${m.missing}`;
const slim = (m) => ({ ...m, rows: undefined });
const shotOf = async (page, name) => { await page.screenshot({ path: path.join(outDir, `${name}.png`) }); };
const label = (page, id) => page.evaluate((id) => document.querySelector(`.prod-tl-clip[data-clip-id="${id}"] .prod-tl-clip-label`)?.textContent ?? null, id);
const title = (page, id) => page.evaluate((id) => document.querySelector(`.prod-tl-clip[data-clip-id="${id}"]`)?.getAttribute("title") ?? null, id);

/** What "played backwards" has to mean, per run. On the proxy: every frame or nearly, in step with the playhead.
 *  On a 1080p original with one keyframe each step takes ~150 ms here, so: coarse and late, but never the wrong
 *  way, never stuck, and never a frame from outside the clip's range. */
const LIMITS = {
  original: { p90: 12, fps: 4, holdMs: 800 },
  proxy: { p90: 2, fps: 20, holdMs: 160 },
};
function playedBackwards(m, lim, { fps = lim.fps, p90 = lim.p90, forward = 0 } = {}) {
  return m.samples > 20 && m.missing === 0 && m.forward <= forward && m.backward > 0 && m.p90Err != null && m.p90Err <= p90 && m.shownFps >= fps && m.longestHoldMs <= lim.holdMs;
}

const report = {
  fixture: { size: `${W}x${H}`, gop, fps: FPS, total: TOTAL, clips: V.map((c) => ({ id: c.id, start: c.start, dur: c.dur, in: c.in, out: c.out, reversed: !!c.reversed })) },
  measures: {},
};

/** The reverse checks, for one run. `P` is the id prefix: "O" on the originals, "R" on the proxies. */
async function reverseChecks(page, P, lim) {
  const M = (report.measures[P] = {});

  // ---- 1: a trimmed reversed clip, through the cut in and the cut out ---------------------------------------------
  if (want(`${P}1`)) {
    const c = clip("c-revtrim"), b = clip("c-b");
    await seekTo(page, c.start - 1);
    const t0 = await pageNow(page);
    await playUntil(page, c.end + 0.8);
    const rec = await recording(page, t0, await pageNow(page));
    const m = measure(rec, c, c.start, c.end);
    M.trimmed = slim(m);
    check(`${P}1`, "a trimmed reversed clip plays its range backwards (source 5 s down to 1 s)", playedBackwards(m, lim), brief(m));
    const cutIn = measure(rec, c, c.start, c.start + 0.2);
    check(`${P}1a`, "the cut into it starts on the end of its range, not on a frame from elsewhere", cutIn.samples > 3 && cutIn.missing === 0 && cutIn.maxErr <= lim.p90, `frames shown: ${cutIn.firstFrames.join(" ")}; the range ends on ${frameAt(c, c.out)}`);
    const after = measure(rec, b, b.start, b.start + 0.6);
    check(`${P}1b`, "the cut out of it goes on with the next clip, forwards", after.samples > 5 && after.missing === 0 && after.backward === 0 && after.forward > 5 && after.p90Err <= 3, brief(after));
    const lo = Math.round(c.in * FPS), hi = Math.round(c.out * FPS) - 1;
    check(`${P}1c`, "it never shows a frame outside the trimmed range", m.lowest >= lo && m.highest <= hi, `shown ${m.lowest}..${m.highest}; the range is ${lo}..${hi}`);
  }

  // ---- 2: a full reversed clip, from its start and from its middle ------------------------------------------------
  if (want(`${P}2`)) {
    const c = clip("c-revfull");
    await seekTo(page, c.start - 0.6);
    let t0 = await pageNow(page);
    await playUntil(page, c.end + 0.4);
    let rec = await recording(page, t0, await pageNow(page));
    const m = measure(rec, c, c.start, c.end);
    M.full = slim(m);
    check(`${P}2`, "a full reversed clip plays from its last frame to its first", playedBackwards(m, lim) && m.highest >= 191 - lim.p90 && m.lowest <= lim.p90, brief(m));
    await seekTo(page, c.start + 4);
    t0 = await pageNow(page);
    await playUntil(page, c.start + 6.5);
    rec = await recording(page, t0, await pageNow(page));
    const mid = measure(rec, c, c.start + 4.05, c.start + 6.4);
    M.fromMiddle = slim(mid);
    check(`${P}2a`, "played from its middle, it goes on backwards from there", playedBackwards(mid, lim), brief(mid));
    await seekTo(page, c.start + 3);
    await playButton(page).click();
    await sleep(1200);
    await shotOf(page, `${P}2-playing-reversed`);
    await playButton(page).click();
    await sleep(300);
  }

  // ---- 3: scrubbing across a reversed clip ----------------------------------------------------------------------
  if (want(`${P}3`)) {
    const c = clip("c-revfull");
    const b = await scrubBox(page);
    const x = (sec) => b.x + (sec / TOTAL) * b.width;
    const y = b.y + b.height / 2;
    const stops = [];
    const settle = async (name) => {
      await sleep(350);
      const s = await page.evaluate(() => {
        const live = document.querySelector(".prod-animatic-preview video.live");
        return { pct: window.__headPct(), ct: live?.currentTime ?? -1, seeking: live?.seeking ?? true };
      });
      const p = (s.pct / 100) * TOTAL;
      // Parked, the monitor shows the timeline frame the playhead is in (as the render does), not a point in time.
      stops.push({ name, p, shown: s.seeking ? null : Math.floor(s.ct * FPS + 1e-6), want: frameAt(c, sourceAt(c, Math.floor(p * FPS + 1e-6) / FPS - c.start)) });
    };
    await page.mouse.move(x(c.start + 0.5), y);
    await page.mouse.down();
    await settle("down");
    for (let i = 1; i <= 12; i++) { await page.mouse.move(x(c.start + 0.5 + i * 0.55), y); await settle(`fwd ${i}`); }
    await shotOf(page, `${P}3-scrub-forward-end`);
    for (let i = 11; i >= 0; i--) { await page.mouse.move(x(c.start + 0.5 + i * 0.55), y); await settle(`back ${i}`); }
    // A fast drag, then a stop: the frame under the playhead, not one from along the way.
    for (let i = 0; i <= 40; i++) { await page.mouse.move(x(c.start + 0.5 + (i / 40) * 6.5), y); await sleep(12); }
    await settle("after a fast drag");
    await page.mouse.up();
    const off = stops.map((s) => (s.shown == null ? 999 : Math.abs(s.shown - s.want)));
    M.scrub = stops;
    check(`${P}3`, "scrubbing forwards and backwards across a reversed clip shows the frame under the playhead", Math.max(...off) === 0, `frames off at ${stops.length} stops: ${off.join(" ")}`);
    const fwd = stops.filter((s) => s.name.startsWith("fwd")).map((s) => s.shown);
    check(`${P}3a`, "dragging the playhead forwards steps the picture backwards", fwd.every((v, i) => i === 0 || v < fwd[i - 1]), fwd.join(" "));
  }

  // ---- 4: reverse with a speed and with a ramp -------------------------------------------------------------------
  if (want(`${P}4`)) {
    const a = clip("c-rev2x"), r = clip("c-revramp");
    await seekTo(page, a.start - 0.6);
    const t0 = await pageNow(page);
    await playUntil(page, r.end + 0.4);
    const rec = await recording(page, t0, await pageNow(page));
    const m2 = measure(rec, a, a.start, a.end);
    M.speed2x = slim(m2);
    // At 2x the source moves two frames for each timeline frame, so "in step" is twice as many frames wide.
    check(`${P}4`, "reverse at 2x plays backwards at twice the speed (source 6 s down to 2 s in 2 s)", playedBackwards(m2, lim, { p90: lim.p90 * 2 }), brief(m2));
    const mr = measure(rec, r, r.start, r.end);
    M.ramp = slim(mr);
    // The ramp starts at 0.5x, where the source only has 12 frames a second to show.
    check(`${P}4a`, "reverse with a speed ramp (0.5x up to 2x) follows the ramp backwards", playedBackwards(mr, lim, { p90: lim.p90 * 2, fps: Math.min(lim.fps, 12) }), brief(mr));
  }

  // ---- 5: dissolves into and out of a reversed clip ---------------------------------------------------------------
  if (want(`${P}5`)) {
    const pre = clip("c-c"), c = clip("c-revdis"), post = clip("c-d");
    await seekTo(page, pre.start + 0.3);
    const t0 = await pageNow(page);
    await playButton(page).click();
    const until = async (sec) => { for (;;) { await sleep(30); if ((await head(page)) >= sec) break; } };
    await until(c.start - 0.1);
    await shotOf(page, `${P}5-dissolve-in`);
    await until(c.end + 0.1);
    await shotOf(page, `${P}5-dissolve-out`);
    await until(post.end - 0.3);
    await playButton(page).click();
    await sleep(300);
    const rec = await recording(page, t0, await pageNow(page));
    // In: the reversed clip comes up over the outgoing one, already running backwards from before its start.
    const dIn = measure(rec, c, c.start - 0.5, c.start + 0.5);
    M.dissolveIn = slim(dIn);
    check(`${P}5`, "dissolve into a reversed clip: it comes up already running backwards", playedBackwards(dIn, lim), brief(dIn));
    const fwdUnder = measure(rec, pre, c.start - 0.5, c.start + 0.5, { role: "under" });
    check(`${P}5c`, "the clip it dissolves from goes on forwards underneath", fwdUnder.samples > 20 && fwdUnder.missing === 0 && fwdUnder.backward === 0 && fwdUnder.forward > 8 && fwdUnder.p90Err <= 4, brief(fwdUnder));
    const body = measure(rec, c, c.start + 0.5, c.end - 0.5);
    M.dissolveBody = slim(body);
    check(`${P}5a`, "between the dissolves it plays backwards", playedBackwards(body, lim), brief(body));
    // Out: the reversed clip is the layer underneath, still running backwards past its end.
    const dOut = measure(rec, c, c.end - 0.5, c.end + 0.5, { role: "under" });
    M.dissolveOut = slim(dOut);
    check(`${P}5b`, "dissolve out of a reversed clip: it goes on backwards underneath", playedBackwards(dOut, lim), brief(dOut));
  }

  // ---- 6: a loop region inside a reversed clip ---------------------------------------------------------------------
  if (want(`${P}6`)) {
    const c = clip("c-revtrim");
    const editor = page.locator(".prod-tl-editor").first();
    const loopButton = page.locator(".prod-tl-editor button", { hasText: /^Loop$/ });
    await seekTo(page, c.start + 0.5);
    await editor.focus();
    await page.keyboard.press("i");
    await seekTo(page, c.start + 2.5);
    await editor.focus();
    await page.keyboard.press("o");
    await loopButton.click();
    await seekTo(page, c.start + 1);
    const t0 = await pageNow(page);
    await playUntil(page, 0, { forMs: 6500 });
    const rec = await recording(page, t0, await pageNow(page));
    const heads = rec.samples.map((s) => (s.pct / 100) * TOTAL);
    const wraps = heads.filter((h, i) => i > 0 && h < heads[i - 1] - 1).length;
    const m = measure(rec, c, c.start + 0.5, c.start + 2.5);
    M.loop = { ...slim(m), wraps };
    // Each wrap is one step forward in the source (back to the loop's In): those, and nothing else.
    check(`${P}6`, "a loop region inside a reversed clip repeats, backwards each time", wraps >= 2 && playedBackwards(m, lim, { forward: wraps }), `${wraps} wraps; ${brief(m)}`);
    await shotOf(page, `${P}6-loop`);
    await loopButton.click();
    await editor.focus();
    await page.keyboard.press("Alt+i");
    await page.keyboard.press("Alt+o");
  }

  // ---- 7: audio --------------------------------------------------------------------------------------------------
  if (want(`${P}7`)) {
    const c = clip("c-revfull");
    await seekTo(page, c.start + 0.5);
    const t0 = await pageNow(page);
    await playUntil(page, c.start + 3);
    const rec = await recording(page, t0, await pageNow(page));
    const inClip = rec.samples.filter((s) => { const p = (s.pct / 100) * TOTAL; return p >= c.start + 0.6 && p < c.start + 2.9; });
    const heard = inClip.flatMap((s) => s.audible);
    M.audio = { samples: inClip.length, heard: heard.slice(0, 5) };
    check(`${P}7`, "a reversed clip (picture and audio-track clip) plays without sound in the preview, not out of step", inClip.length > 20 && heard.length === 0, heard.length ? `${heard.length} audible samples, e.g. ${JSON.stringify(heard[0])}` : `${inClip.length} samples, nothing audible`);
    const b = clip("c-a");
    await seekTo(page, b.start + 0.2);
    const t1 = await pageNow(page);
    await playUntil(page, b.start + 1.5);
    const fwd = (await recording(page, t1, await pageNow(page))).samples.filter((s) => { const p = (s.pct / 100) * TOTAL; return p >= b.start + 0.5 && p < b.start + 1.4; });
    check(`${P}7a`, "a forward clip still plays with its sound", fwd.length > 10 && fwd.every((s) => s.audible.length === 1), `${fwd.filter((s) => s.audible.length === 1).length} of ${fwd.length} samples audible`);
  }
}

/** The frame number each frame of a rendered file carries in its top strip. */
function renderedFrames(abs) {
  const raw = ff(["-i", abs, "-vf", "crop=iw:ih/18:0:0,scale=8:1:flags=area,format=gray", "-f", "rawvideo", "-"], { maxBuffer: 256 * 1024 * 1024 });
  const out = [];
  for (let k = 0; k + 8 <= raw.length; k += 8) { let n = 0; for (let i = 0; i < 8; i++) if (raw[k + i] > 127) n |= 1 << i; out.push(n); }
  return out;
}

let run;
try {
  // =================== first run: no proxies can be made ===========================================================
  run = await launch();
  let { page } = run;
  report.devicePixelRatio = await page.evaluate(() => devicePixelRatio);
  await shotOf(page, "00-animatic");

  // ---- --probe: how long one backwards step takes here (a seek, until its frame is on screen) ----------------------
  if (has("--probe")) {
    fs.mkdirSync(path.join(folder, "out/probe"), { recursive: true });
    const variants = { original: COUNT };
    for (const [name, g, h] of [["720p-gop24", 24, 720], ["720p-gop6", 6, 720], ["720p-intra", 1, 720], ["1080p-intra", 1, 1080]]) {
      variants[name] = `out/probe/${name}.mp4`;
      ff(["-i", path.join(folder, COUNT), "-vf", `scale=-2:'min(${h},ih)'`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-g", String(g), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", path.join(folder, variants[name])]);
    }
    for (const [name, rel] of Object.entries(variants)) {
      const ms = await page.evaluate(async ([prod, rel]) => {
        const v = document.createElement("video");
        v.muted = true; v.preload = "auto"; v.src = `cascade-media://${prod}/${encodeURIComponent(rel)}`;
        v.style.cssText = "position:fixed;left:0;top:0;width:480px;height:270px;z-index:99999";
        document.body.appendChild(v);
        await new Promise((r) => v.addEventListener("loadeddata", r, { once: true }));
        const step = (t) => new Promise((res) => { const t0 = performance.now(); v.requestVideoFrameCallback(() => res(performance.now() - t0)); v.currentTime = t; });
        await step(160.5 / 24);
        const out = [];
        for (let f = 159; f > 99; f--) out.push(await step((f + 0.5) / 24));
        v.remove();
        return out;
      }, [PROD, rel]);
      const sorted = [...ms].sort((a, b) => a - b);
      const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
      note("probe", `one step backwards, ${name} (${(fs.statSync(path.join(folder, rel)).size / 1e6).toFixed(1)} MB)`, `mean ${mean.toFixed(1)} ms (${(1000 / mean).toFixed(1)} steps/s), median ${sorted[30].toFixed(1)} ms, worst ${sorted[59].toFixed(1)} ms`);
    }
  }

  if (want("O")) {
    await sleep(1500); // the proxies job has been asked for, and has failed
    check("O0", "with no proxy to be had, the reversed clips preview from the original", !((await label(page, "c-revtrim")) ?? "").includes("proxy") && fs.statSync(proxyDir).isFile(), JSON.stringify(await label(page, "c-revtrim")));
    await reverseChecks(page, "O", LIMITS.original);
  }

  // ---- Labels -----------------------------------------------------------------------------------------------------
  if (want("L")) {
    const l = {};
    for (const id of ["c-a", "c-revtrim", "c-still", "c-b", "c-loose", "a-rev", "c-rev2x", "c-revramp"]) l[id] = await label(page, id);
    report.labels = l;
    check("L1", "a video strip tied to a shot shows the shot number, not the file name", l["c-a"] === "Shot 0100", JSON.stringify(l["c-a"]));
    check("L1a", "a reversed video strip keeps its reverse mark in front of the shot number", l["c-revtrim"] === "◀ Shot 0200", JSON.stringify(l["c-revtrim"]));
    check("L2", "an image strip tied to a shot shows the shot number", l["c-still"] === "Shot 0300", JSON.stringify(l["c-still"]));
    check("L4", "strips tied to no shot show their file name, never nothing", l["c-b"] === "other.mp4" && l["c-loose"] === "loose.jpg" && l["c-rev2x"] === `◀ ${path.basename(COUNT)} · 2×`, JSON.stringify([l["c-b"], l["c-loose"], l["c-rev2x"]]));
    const t = { a: await title(page, "c-a"), rev: await title(page, "c-revtrim"), still: await title(page, "c-still"), loose: await title(page, "c-b") };
    check("L5", "the file name is in the strip's tooltip, once", (t.a ?? "").startsWith("Shot 0100 · other.mp4 · ") && (t.rev ?? "").startsWith(`◀ Shot 0200 · ${path.basename(COUNT)} · `) && (t.still ?? "").startsWith("Shot 0300 · s3.jpg · ") && (t.loose ?? "").startsWith("other.mp4 · 2.00s"), JSON.stringify(t));
    check("L8", "audio strips are labelled as before, by their file", l["a-rev"] === "◀ tone.wav", JSON.stringify(l["a-rev"]));
    await shotOf(page, "L-labels");

    // Narrow strips: the label is cut short inside its own strip.
    const zoomOut = page.locator('.prod-tl-editor button[aria-label="Zoom out"]');
    for (let i = 0; i < 3; i++) await zoomOut.click();
    await sleep(400);
    const narrow = await page.evaluate(() => [...document.querySelectorAll(".prod-tl-clip.video, .prod-tl-clip.still")].map((el) => {
      const lab = el.querySelector(".prod-tl-clip-label");
      const c = el.getBoundingClientRect();
      if (!lab) return { id: el.dataset.clipId, clipW: Math.round(c.width), label: false, named: !!el.getAttribute("title") };
      const r = lab.getBoundingClientRect();
      const st = getComputedStyle(lab);
      // Everything else a strip carries: trim handles, fade handles, the volume line, the linked mark.
      const hits = [...el.querySelectorAll(".prod-tl-clip-edge, .prod-tl-clip-link, .prod-tl-fade-handle, .prod-tl-vol-line")].filter((o) => {
        const q = o.getBoundingClientRect();
        return q.width > 0 && q.height > 0 && q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom;
      }).map((o) => o.className);
      return { id: el.dataset.clipId, clipW: Math.round(c.width), label: true, text: lab.textContent, inside: r.left >= c.left && r.right <= c.right, cut: lab.scrollWidth > lab.clientWidth, ellipsis: st.textOverflow === "ellipsis" && st.whiteSpace === "nowrap" && st.overflow === "hidden", height: Math.round(r.height), hits };
    }));
    report.narrow = narrow;
    const withLabel = narrow.filter((n) => n.label), without = narrow.filter((n) => !n.label);
    check("L6", "on narrow strips the label is cut short inside its own strip, on one line, clear of the trim handles and marks",
      narrow.length === V.length && withLabel.every((n) => n.inside && n.ellipsis && n.height <= 20 && n.hits.length === 0) && withLabel.some((n) => n.cut) && without.every((n) => n.clipW < 32 && n.named),
      `${withLabel.filter((n) => n.cut).length} labels cut, ${without.length} strips too narrow for one; strip widths ${narrow.map((n) => n.clipW).join(" ")}; overlapping: ${JSON.stringify(withLabel.filter((n) => n.hits.length || !n.inside).map((n) => [n.id, n.hits]))}`);
    await shotOf(page, "L6-narrow");
    await page.locator('.prod-tl-editor button[aria-label="Zoom to fit"]').click();

    // Renumber a shot on the Script page: its strip follows.
    await page.locator("nav.prod-steps button", { hasText: /^Script$/ }).click();
    await page.locator("button.shot-number-value", { hasText: "0400" }).click();
    await page.locator("input.shot-number-input").fill("0450");
    await page.keyboard.press("Enter");
    await sleep(1200);
    await openAnimatic(page);
    const renumbered = await label(page, "c-still4");
    check("L3", "renumbering a shot renames its strip", renumbered === "Shot 0450" && (await label(page, "c-still")) === "Shot 0300", JSON.stringify(renumbered));
  }

  // ---- R8, first half: Reverse set in the editor is saved ----------------------------------------------------------
  if (want("R8")) {
    await page.locator('.prod-tl-clip[data-clip-id="c-e"]').click({ position: { x: 20, y: 20 } });
    await page.locator('.prod-tl-editor button[aria-label="Reverse"]').click();
    await sleep(1500);
    const saved = savedDoc().timeline?.clips?.find((c) => c.id === "c-e");
    check("R8", "Reverse set in the editor is saved with the production", saved?.reversed === true && saved.sourceInSec === 4 && saved.sourceOutSec === 6, JSON.stringify(saved));
    clip("c-e").reversed = true;
  }
  await quit(run);
  run = null;

  // =================== second run: reopened, proxies allowed =========================================================
  if (want("R") || want("A") || want("L7")) {
    fs.rmSync(proxyDir, { force: true });
    run = await launch();
    page = run.page;
    let proxied = null;
    for (let i = 0; i < 120 && !(proxied ?? "").includes("· proxy"); i++) { await sleep(250); proxied = await label(page, "c-revtrim"); }
    const made = fs.existsSync(proxyDir) && fs.statSync(proxyDir).isDirectory() ? fs.readdirSync(proxyDir) : [];
    check("A5", "the reversed clips' sources get their preview proxy without being asked", (proxied ?? "").includes("· proxy") && made.length >= 1, `${JSON.stringify(proxied)}; out/proxies: ${made.join(", ")}`);
    await sleep(1500); // the monitor reloads onto the proxy
    if (want("L7")) {
      const l = { a: await label(page, "c-a"), rev: await label(page, "c-revtrim"), still: await label(page, "c-still"), still4: await label(page, "c-still4"), loose: await label(page, "c-loose") };
      check("L7", "after closing and reopening, the strips still read as their shots", (l.a ?? "").startsWith("Shot 0100") && l.rev === "◀ Shot 0200 · proxy" && l.still === "Shot 0300" && (!want("L") || l.still4 === "Shot 0450") && l.loose === "loose.jpg", JSON.stringify(l));
    }
    await reverseChecks(page, "R", LIMITS.proxy);

    if (want("R8") && clip("c-e").reversed) {
      const c = clip("c-e");
      const lab = await label(page, "c-e");
      await seekTo(page, c.start - 0.5);
      const t0 = await pageNow(page);
      await playUntil(page, 0, { forMs: 2300 });
      const rec = await recording(page, t0, await pageNow(page));
      const m = measure(rec, c, c.start, c.end - 0.1);
      report.measures.reopened = slim(m);
      check("R8a", "after closing and reopening, the clip reversed in the editor plays backwards (source 6 s down to 4 s)", (lab ?? "").startsWith("◀ ") && playedBackwards(m, LIMITS.proxy), `${JSON.stringify(lab)}; ${brief(m)}`);
    }

    // ---- R9: the rendered file -----------------------------------------------------------------------------------
    if (want("R9")) {
      const rel = await page.evaluate((id) => window.cascade.assemblyRender(id).then((p) => p.assembly?.renderPath ?? null, (e) => `ERR ${e}`), PROD);
      const abs = rel && !rel.startsWith("ERR") ? path.join(folder, rel) : null;
      if (!abs || !fs.existsSync(abs)) check("R9", "the timeline renders", false, String(rel));
      else {
        const frames = renderedFrames(abs);
        report.render = { file: rel, frames: frames.length };
        // The render against the timeline: every frame of each reversed clip, outside the dissolves.
        const spans = [["c-revtrim", 0, 0, 0], ["c-revfull", 0, 0, 0], ["c-rev2x", 0, 0, 1], ["c-revramp", 0, 0, 2], ["c-revdis", 0.5, 0.5, 0], ["c-e", 0, 0, 0]];
        const bad = [];
        let n = 0;
        for (const [id, headSec, tailSec, tol] of spans) {
          const c = clip(id);
          if (!c.reversed) continue;
          for (let k = Math.round((c.start + headSec) * FPS); k < Math.round((c.end - tailSec) * FPS); k++) {
            const wantFrame = frameAt(c, sourceAt(c, k / FPS - c.start)) % 256;
            n++;
            if (Math.abs(frames[k] - wantFrame) > tol) bad.push(`${id} frame ${k - Math.round(c.start * FPS)}: ${frames[k]} for ${wantFrame}`);
          }
        }
        check("R9", "the rendered file plays the reversed clips backwards over the same range", frames.length === Math.round(TOTAL * FPS) && bad.length === 0, bad.length ? `${bad.length} of ${n} frames differ, e.g. ${bad.slice(0, 4).join("; ")}` : `${n} frames of 6 reversed clips match (${frames.length} frames rendered)`);
        // The monitor against the render: park the playhead on whole timeline frames (the editor's ruler snaps to
        // them) and compare the frame on screen with that frame of the file.
        const ed = await page.evaluate(() => {
          const e = document.querySelector(".prod-tl-editor"), r = e.querySelector(".prod-tl-lanes").getBoundingClientRect(), s = e.querySelector(".prod-tl-scroll").getBoundingClientRect();
          return { pps: Number(e.dataset.pps), left: r.left, top: r.top, viewLeft: s.left, viewRight: s.right };
        });
        const parked = [];
        const spots = [];
        for (const id of ["c-revtrim", "c-revfull", "c-revdis", "c-e", "c-a", "c-b"]) {
          const c = clip(id);
          const pad = id === "c-revdis" ? 0.6 : 0;
          for (const f of [0, 0.13, 0.31, 0.5, 0.77, 0.999]) spots.push({ id, sec: c.start + pad + f * (c.dur - 2 * pad - 1 / FPS) });
        }
        for (const spot of spots) {
          const x = ed.left + spot.sec * ed.pps;
          if (x < ed.viewLeft + 2 || x > ed.viewRight - 2) { parked.push({ ...spot, skipped: "out of view" }); continue; }
          await page.mouse.click(x, ed.top + 6);
          await sleep(450);
          const s = await page.evaluate(() => {
            const live = document.querySelector(".prod-animatic-preview video.live");
            return { pct: window.__headPct(), ct: live?.currentTime ?? -1, seeking: live?.seeking ?? true };
          });
          const k = Math.round(((s.pct / 100) * TOTAL) * FPS);
          parked.push({ ...spot, frame: k, monitor: s.seeking ? null : Math.floor(s.ct * FPS + 1e-6) % 256, render: frames[k] });
        }
        report.parked = parked;
        const seen = parked.filter((p) => !p.skipped);
        const rev = seen.filter((p) => clip(p.id).reversed), fwd = seen.filter((p) => !clip(p.id).reversed);
        const differ = (list) => list.filter((p) => p.monitor !== p.render);
        check("R9a", "parked on a frame of a reversed clip, the monitor shows the frame the render has there", rev.length >= 18 && differ(rev).length === 0, differ(rev).length ? differ(rev).map((p) => `${p.id} timeline frame ${p.frame}: monitor ${p.monitor}, render ${p.render}`).join("; ") : `${rev.length} parked frames match`);
        check("R9b", "and the same on forward clips, as before", fwd.length >= 8 && differ(fwd).length === 0, differ(fwd).length ? differ(fwd).map((p) => `${p.id} timeline frame ${p.frame}: monitor ${p.monitor}, render ${p.render}`).join("; ") : `${fwd.length} parked frames match`);
        await shotOf(page, "R9-parked");
      }
    }
    await quit(run);
    run = null;
  }
} catch (e) {
  check("run", "the check ran to its end", false, String(e?.stack ?? e).slice(0, 600));
} finally {
  if (run) await quit(run).catch(() => {});
}

for (const p of [...new Set(problems)]) console.log(`PROBLEM ${p}`);
report.results = results;
report.problems = [...new Set(problems)];
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(outDir);
if (!has("--keep")) for (const d of [userData, folder]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
const failed = results.filter((r) => !r.note && !r.ok).length;
console.log(`${results.filter((r) => !r.note && r.ok).length} passed, ${failed} failed, ${report.problems.length} problem(s) logged`);
process.exit(failed || report.problems.length ? 1 : 0);
