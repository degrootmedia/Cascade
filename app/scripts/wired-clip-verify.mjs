// Built-app check: a video node's clip plugs straight into another video prompt's reference socket.
// No credits: a stand-in vendor (node.exe posing as the Higgsfield CLI) that keeps every file it is
// sent, and a throwaway profile, project and temp folder.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "name", "version", "main": "main/index.js" } in _verify-build/package.json
//   node scripts/wired-clip-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
import { spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as crypto from "node:crypto";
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
const port = Number(arg("--port", "9371")), web = port + 1;
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) { console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`); process.exit(2); }
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-wired-clip-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-wired-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli"), appTemp = tmp("temp");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const calls = path.join(cwd, "calls"); fs.mkdirSync(calls);
const workDir = path.join(appTemp, "cascade-wired-clips");

/* ---------- media ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (file, color, text, size, video) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=24:d=2`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=48:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), file]);
const ws = (rel) => path.join(folder, rel);
draw(ws("boards/s1.jpg"), "gray", "STILL", "640x360", false);
draw(ws("videos/v1-a.mp4"), "darkgreen", "TAKE A 360", "640x360", true);
draw(ws("videos/v1-b.mp4"), "darkblue", "TAKE B 1080", "1920x1080", true);
draw(ws("videos/v2.mp4"), "purple", "SOURCE", "640x360", true);
draw(ws("videos/e0.mp4"), "darkred", "EDITED", "640x360", true);
const result = path.join(cwd, "result.mp4"); draw(result, "teal", "GENERATED", "640x360", true);
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
const heightOf = (file) => { const m = /, (\d{2,5})x(\d{2,5})[\s,]/.exec(spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr ?? ""); return m ? Number(m[2]) : null; };
const SHA = { a: sha(ws("videos/v1-a.mp4")), b: sha(ws("videos/v1-b.mp4")), src: sha(ws("videos/v2.mp4")), edit: sha(ws("videos/e0.mp4")) };
const server = http.createServer((_q, r) => { r.writeHead(200, { "Content-Type": "video/mp4" }); r.end(fs.readFileSync(result)); }).listen(web);

/* ---------- the stand-in vendor: `node.exe <subcommand> …` runs the file of that name in the working folder ---------- */
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_video", name: "Fake Video", type: "video" }]));
else console.log(JSON.stringify({ job_type: "fake_video", parameters: [{ name: "prompt", type: "string", required: true }, { name: "duration", type: "integer", enum: [3, 5] }], medias: [{ roles: ["image_references"] }, { roles: ["video_references"] }] }));`);
// `generate create` keeps a copy of every file it is handed (the app deletes its upload files afterwards).
fs.writeFileSync(path.join(cwd, "generate"), `const fs = require("fs"), path = require("path");
const a = process.argv[2]; const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
if (a === "create") {
  const dir = path.join(process.cwd(), "calls");
  const n = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length + 1;
  const argv = process.argv.slice(3);
  const keep = (flag, tag) => argv.flatMap((v, i) => argv[i - 1] === flag ? [v] : []).map((f, i) => { const to = n + "-" + tag + "-" + i + path.extname(f); fs.copyFileSync(f, path.join(dir, to)); return to; });
  const rec = { argv, videos: keep("--video-references", "video"), images: keep("--image-references", "image") };
  const fail = path.join(process.cwd(), "fail-next");
  if (fs.existsSync(fail)) { fs.unlinkSync(fail); rec.failed = true; }
  fs.writeFileSync(path.join(dir, n + ".json"), JSON.stringify(rec));
  if (rec.failed) { console.error("Error: input video is too large, the maximum is 1280x720"); process.exit(1); }
  console.log(JSON.stringify({ id, status: "queued" }));
} else if (a === "wait" || a === "get") setTimeout(() => console.log(JSON.stringify({ id: process.argv[3], status: "completed", result_url: "http://127.0.0.1:${web}/out-" + Date.now() + ".mp4" })), a === "wait" ? 1500 : 0);
else console.log("{}");`);

/* ---------- the project: one shot, five video nodes and an Edit Image node ---------- */
const now = new Date().toISOString();
const M = "higgsfield-cli:fake_video";
const gen = (p) => ({ path: p, prompt: "", model: "m", at: now });
// Laid out as a user would leave it: nothing on top of anything else.
const at = (col, row) => ({ x: col * 310, y: row * 500 });
const positions = {
  composer: at(0, 0), imagegen: at(1, 0), videoprompt: at(2, 0), videogen: at(3, 0), editvideoprompt: at(4, 0), editvideo: at(5, 0), output: at(6, 0),
  "editprompt:edit0": at(0, 1), "editgen:edit0": at(1, 1), "videoprompt:vid1": at(2, 1), "videogen:vid1": at(3, 1), "editvideoprompt:gm0": at(4, 1), "editvideo:gm0": at(5, 1),
  style: at(0, 2), "videoprompt:vid2": at(2, 2), "videogen:vid2": at(3, 2),
};
const shot = { id: "s1", number: "0100", audio: "", visual: "Frame 1", durationSec: 3, graphMigrated: true, graphLayout: { positions },
  graphImageGens: [gen("boards/s1.jpg")], graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
  graphEditNodes: [{ id: "edit0", prompt: "" }],
  graphVideoNodes: [
    { id: "vid0", prompt: "the camera pans slowly", model: M, source: { kind: "imagegen" } },
    // Two takes; the older one (360p) is selected, the newer one is 1080p.
    { id: "vid1", prompt: "", model: M, gens: [gen("videos/v1-b.mp4"), gen("videos/v1-a.mp4")], genIndex: 1 },
    { id: "vid2", prompt: "", model: M, gens: [gen("videos/v2.mp4")], genIndex: 0 },
    { id: "ev0", mode: "edit", prompt: "make it night", model: M, source: { kind: "video", nodeId: "vid2" }, gens: [gen("videos/e0.mp4")], genIndex: 0 },
    { id: "gm0", mode: "genjutsu-motion", prompt: "" },
  ] };
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", "wiredclip.json");
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "wiredclip", name: "Wired clip check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots: [shot] }], characters: [], products: [], references: [],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

/* ---------- what is saved, and what the vendor got ---------- */
const read = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const shotDoc = () => read().scenes[0].shots[0];
const vnode = (id) => shotDoc().graphVideoNodes?.find((n) => n.id === id);
const refIds = (id) => vnode(id)?.refIds ?? [];
const savedWires = () => (shotDoc().graph?.edges ?? []).filter((e) => /^in-ref-/.test(e.to?.port ?? "")).map((e) => `${e.from.node}>${e.to.node}`).sort();
const refsHeld = () => `${read().references.length} saved, ${fs.readdirSync(ws("references")).length} files`;
/** Every file in the project folder, relative, with forward slashes. */
const projectFiles = (dir = folder) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? projectFiles(path.join(dir, e.name)) : [path.relative(folder, path.join(dir, e.name)).replace(/\\/g, "/")])).sort();
/** The selected take of a video node: its file's fingerprint. */
const takeSha = (id) => { const n = vnode(id); return sha(ws(n.gens[n.genIndex ?? 0].path)); };
const callCount = () => fs.readdirSync(calls).filter((f) => f.endsWith(".json")).length;
const call = (n) => { const c = JSON.parse(fs.readFileSync(path.join(calls, `${n}.json`), "utf8")); return { ...c, videoShas: c.videos.map((f) => sha(path.join(calls, f))), videoHeights: c.videos.map((f) => heightOf(path.join(calls, f))) }; };
const workFiles = () => (fs.existsSync(workDir) ? fs.readdirSync(workDir).sort() : []);

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), TEMP: appTemp, TMP: appTemp };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawnCascade(require("electron"), [...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd, env, stdio: "ignore" });
const exited = new Promise((r) => child.once("exit", r));
const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(150); } return false; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  let browser;
  for (let i = 0; i < 80 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); } }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 60 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools")); if (!page) await sleep(250); }
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await sleep(2500);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  console.log(`Display scale: ${dpr}`);

  const open = async () => {
    await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)){display:none !important}" });
    await page.getByText("Production Assistant", { exact: true }).first().click();
    if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
    await sleep(1500);
  };
  const openGraph = async () => {
    await page.evaluate(() => [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === "0100").querySelector(".prod-board-nodes").click());
    await page.locator('.react-flow__node[data-id="videogen"]').waitFor({ timeout: 15000 });
    await sleep(2000);
  };
  const nodeSel = (id) => `.react-flow__node[data-id="${id}"]`;
  const handleSel = (id, handle) => `${nodeSel(id)} .react-flow__handle[data-handleid="${handle}"]`;
  const centre = async (sel) => { const b = await page.locator(sel).first().boundingBox(); if (!b) throw new Error(`not on screen: ${sel}`); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  /** Drag a node's output onto a socket, by position. Returns what the page showed with the pointer
   *  over the socket, before letting go: whether the pointer was on that socket, and whether the
   *  page marked the socket as one that takes this wire. */
  const drag = async (fromNode, toNode, toHandle = "in-ref-open") => {
    const from = `${nodeSel(fromNode)} .react-flow__handle.source`, to = handleSel(toNode, toHandle);
    const a = await centre(from), b = await centre(to);
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    await page.mouse.move(a.x + 14, a.y + 6, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 18 }); await sleep(250);
    const over = await page.evaluate(({ to, x, y }) => { const h = document.querySelector(to); const el = document.elementFromPoint(x, y);
      return { onSocket: !!h && !!el && (el === h || h.contains(el) || el.contains(h)), cls: h?.className ?? "" }; }, { to, x: b.x, y: b.y });
    await page.mouse.up(); await sleep(1200);
    return { onSocket: over.onSocket, accepted: /\bvalid\b/.test(over.cls), cls: over.cls };
  };
  const wiresOnCanvas = () => page.evaluate(() => [...document.querySelectorAll(".react-flow__edge")].map((e) => e.getAttribute("data-id") ?? (e.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "")));
  const hasWire = async (from, to) => (await wiresOnCanvas()).some((id) => id.startsWith(`e-${from}-${to}-`));
  const press = (nodeId, label) => page.evaluate(({ sel, label }) => { const b = [...document.querySelectorAll(`${sel} button`)].find((b) => b.textContent.trim().toLowerCase().startsWith(label)); if (!b || b.disabled) return `${b ? "disabled" : "missing"}: ${[...document.querySelectorAll(`${sel} button`)].map((x) => x.textContent.trim()).join(" | ")}`; b.click(); return "ok"; }, { sel: nodeSel(nodeId), label });
  /** Press a node's go button and wait for the vendor to be called and the node to settle. */
  const run = async (nodeId, label, vid, { fails = false } = {}) => {
    const before = callCount(), takes = vnode(vid)?.gens?.length ?? 0;
    // The button comes back a moment after the last job is saved.
    let pressed = "";
    await until(async () => (pressed = await press(nodeId, label)) === "ok", 20000);
    if (pressed !== "ok") { check(`"${label}" pressed on ${nodeId}`, false, pressed); return null; }
    if (!(await until(() => callCount() > before, 30000))) { check(`the vendor was called from ${nodeId}`, false, await page.evaluate(() => document.querySelector(".prod-log")?.innerText?.slice(-400) ?? "")); return null; }
    if (!fails) await until(() => (vnode(vid)?.gens?.length ?? 0) > takes && !shotDoc().pendingVideoGen, 45000);
    else await sleep(2500);
    return call(callCount());
  };
  const logText = async () => { await page.evaluate(() => { const lines = document.querySelector(".prod-log-lines"); if (!lines) document.querySelector(".prod-log-toggle")?.click(); }); await sleep(300); return page.evaluate(() => document.querySelector(".prod-log")?.innerText ?? ""); };

  await open(); await openGraph();
  const refs0 = refsHeld();
  check("the canvas shows the five video nodes, the Image prompt and the Edit Image prompt", (await page.locator(".react-flow__node").evaluateAll((els) => els.map((e) => e.dataset.id))).filter((id) => ["videogen", "videogen:vid1", "videogen:vid2", "editvideo", "editvideo:gm0", "composer", "editprompt:edit0", "videoprompt", "editvideoprompt", "editvideoprompt:gm0"].includes(id)).length === 10, await page.locator(".react-flow__node").evaluateAll((els) => els.map((e) => e.dataset.id)));

  /* ---------- 1. the wire ---------- */
  let d = await drag("videogen:vid1", "videoprompt");
  await until(() => refIds("vid0").length > 0);
  check("1a. dragging Video node #2's output onto Video node #1's prompt socket: the page takes it", d.onSocket && d.accepted, d);
  check("1a. the wire is drawn", await hasWire("videogen:vid1", "videoprompt"), await wiresOnCanvas());
  check("1a. it is saved on the node as a direct wire", same(refIds("vid0"), ["videogen:vid1"]) && savedWires().includes("videogen:vid1>videoprompt"), { refIds: refIds("vid0"), wires: savedWires() });
  check("1a. no reference was saved for it", refsHeld() === refs0, refsHeld());
  await page.screenshot({ path: path.join(outDir, "01-wired.png") });

  await page.reload(); await sleep(2000); await open(); await openGraph();
  check("1b. after the window is reloaded and the canvas reopened, the wire is still drawn", await hasWire("videogen:vid1", "videoprompt"), await wiresOnCanvas());
  check("1b. and still saved", same(refIds("vid0"), ["videogen:vid1"]), refIds("vid0"));

  /* ---------- 2. what is sent ---------- */
  let c = await run("videogen", "generate", "vid0");
  check("2a. Generate sends the wired node's selected take as a video reference", !!c && same(c.videoShas, [SHA.a]), c && { sent: c.videoShas, want: [SHA.a], argv: c.argv });
  check("2a. beside the source frame", !!c && c.images.length === 1, c?.images);
  await page.evaluate((sel) => document.querySelector(`${sel} button[title="Newer clip"]`)?.click(), nodeSel("videogen:vid1"));
  await until(() => (vnode("vid1")?.genIndex ?? 0) === 0);
  check("2b. another take is selected on the wired node", vnode("vid1")?.genIndex === 0, vnode("vid1")?.genIndex);
  c = await run("videogen", "generate", "vid0");
  check("2b. the next Generate sends that take", !!c && same(c.videoShas, [SHA.b]), c && { sent: c.videoShas, want: [SHA.b] });
  check("2b. at its own size (1080p), the 720p tick being off", !!c && c.videoHeights[0] === 1080 && workFiles().length === 0, c && { heights: c.videoHeights, work: workFiles() });

  /* ---------- 3. the 720p tick ---------- */
  const tick = (nodeId, on) => page.evaluate(({ sel, on }) => { const l = [...document.querySelectorAll(`${sel} label`)].find((l) => l.textContent.includes("Downsample reference video to 720p")); const i = l?.querySelector("input"); if (!i) return "missing"; if (i.checked !== on) i.click(); return "ok"; }, { sel: nodeSel(nodeId), on });
  check("3a. the node has the tick, and it starts off", (await tick("videogen", false)) === "ok" && !vnode("vid0")?.downsampleVideoRefs, vnode("vid0")?.downsampleVideoRefs);
  await tick("videogen", true); await until(() => vnode("vid0")?.downsampleVideoRefs === true);
  check("3a. ticking it is saved on the node", vnode("vid0")?.downsampleVideoRefs === true, vnode("vid0")?.downsampleVideoRefs);
  c = await run("videogen", "generate", "vid0");
  check("3a. with the tick on, the vendor gets a 720p file in the clip's place", !!c && c.videoHeights.length === 1 && c.videoHeights[0] === 720 && c.videoShas[0] !== SHA.b, c && { heights: c.videoHeights, sent: c.videoShas });
  check("3a. the take's own file is untouched", sha(ws("videos/v1-b.mp4")) === SHA.b && heightOf(ws("videos/v1-b.mp4")) === 1080, heightOf(ws("videos/v1-b.mp4")));
  // The only 720p-high video the run makes is the working file: none may be in the project folder.
  const shrunk = projectFiles().filter((f) => /720p/i.test(f) || (/\.(mp4|mov|webm)$/i.test(f) && heightOf(ws(f)) === 720));
  check("3a. References gained nothing, and the project folder holds no 720p copy", refsHeld() === refs0 && shrunk.length === 0, { refs: refsHeld(), shrunk, files: projectFiles() });
  const work1 = workFiles();
  check("3a. the 720p file is a working file in the temp folder, whole", work1.length === 1 && /^clip-[0-9a-f]{24}-720p\.mp4$/.test(work1[0]), work1);
  const madeAt = work1.length ? fs.statSync(path.join(workDir, work1[0])).mtimeMs : 0;
  c = await run("videogen", "generate", "vid0");
  check("3b. generating again uses the same working file (not made twice)", !!c && c.videoHeights[0] === 720 && same(workFiles(), work1) && fs.statSync(path.join(workDir, work1[0])).mtimeMs === madeAt, { work: workFiles() });
  await tick("videogen", false); await until(() => !vnode("vid0")?.downsampleVideoRefs);
  fs.writeFileSync(path.join(cwd, "fail-next"), "");
  c = await run("videogen", "generate", "vid0", { fails: true });
  check("3c. tick off, the vendor refuses: the clip went at 1080p", !!c && c.failed === true && c.videoHeights[0] === 1080, c && { failed: c.failed, heights: c.videoHeights });
  const log = await logText();
  check("3c. the activity log names the clip, its size and the tick", /Video node #2 clip \(1080p\) is over 720p/.test(log) && /tick "Downsample reference video to 720p" on the node/.test(log), log.slice(-600));
  check("3c. nothing was shrunk or saved unasked", refsHeld() === refs0 && same(workFiles(), work1), { refs: refsHeld(), work: workFiles() });
  await page.screenshot({ path: path.join(outDir, "02-tick-and-log.png") });

  /* ---------- 4. what does not connect ---------- */
  const refuse = async (name, fromNode, toNode) => {
    const wires = savedWires(), ids = JSON.stringify(shotDoc().graphVideoNodes.map((n) => n.refIds ?? [])), drawn = (await wiresOnCanvas()).length;
    const r = await drag(fromNode, toNode); await sleep(1500);
    check(`4. ${name}: the pointer was on the socket and the page did not take the wire`, r.onSocket && !r.accepted, r);
    check(`4. ${name}: nothing was wired, saved or added to References`, same(savedWires(), wires) && JSON.stringify(shotDoc().graphVideoNodes.map((n) => n.refIds ?? [])) === ids && (await wiresOnCanvas()).length === drawn && refsHeld() === refs0, { wires: savedWires(), refs: refsHeld() });
  };
  await refuse("a Video node into its own prompt", "videogen", "videoprompt");
  await refuse("a clip into the Image prompt", "videogen:vid1", "composer");
  await refuse("a clip into the Edit Image prompt", "videogen:vid1", "editprompt:edit0");
  await refuse("a clip into a Genjutsu prompt", "videogen:vid1", "editvideoprompt:gm0");
  await refuse("an Edit Video node into its own prompt", "editvideo", "editvideoprompt");

  /* ---------- 5. Edit Video nodes, as source and as target ---------- */
  d = await drag("editvideo", "videoprompt");
  await until(() => refIds("vid0").length === 2);
  check("5a. an Edit Video node's clip wires into a Video prompt, after the first wire", d.onSocket && d.accepted && same(refIds("vid0"), ["videogen:vid1", "editvideo"]) && (await hasWire("editvideo", "videoprompt")), { d, refIds: refIds("vid0") });
  d = await drag("videogen:vid1", "editvideoprompt");
  await until(() => refIds("ev0").length === 1);
  check("5b. a Video node's clip wires into an Edit Video prompt", d.onSocket && d.accepted && same(refIds("ev0"), ["videogen:vid1"]) && (await hasWire("videogen:vid1", "editvideoprompt")), { d, refIds: refIds("ev0") });
  check("5. still no reference saved", refsHeld() === refs0, refsHeld());
  c = await run("videogen", "generate", "vid0");
  check("5a. Generate sends both clips, in wire order", !!c && same(c.videoShas, [SHA.b, SHA.edit]), c && { sent: c.videoShas, want: [SHA.b, SHA.edit] });
  c = await run("editvideo", "edit video", "ev0");
  check("5b. Edit video sends its source clip, then the wired clip", !!c && same(c.videoShas, [SHA.src, SHA.b]), c && { sent: c.videoShas, want: [SHA.src, SHA.b], argv: c.argv });
  await page.screenshot({ path: path.join(outDir, "03-edit-video-wires.png") });

  /* ---------- 5c-5f. taking a wire off again ---------- */
  // A point on the drawn wire that the pointer can reach (nothing on top of it there).
  const onWire = (prefix) => page.evaluate((prefix) => {
    const g = [...document.querySelectorAll(".react-flow__edge")].find((e) => (e.getAttribute("data-id") ?? (e.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "")).startsWith(prefix));
    const p = g?.querySelector("path"); if (!p) return null;
    for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.15, 0.85]) {
      const pt = p.getPointAtLength(p.getTotalLength() * f), m = p.getScreenCTM();
      const x = pt.x * m.a + pt.y * m.c + m.e, y = pt.x * m.b + pt.y * m.d + m.f;
      if (document.elementFromPoint(x, y)?.closest(".react-flow__edge") === g) return { x, y };
    }
    return null;
  }, prefix);
  const wireSelected = (prefix) => page.evaluate((prefix) => [...document.querySelectorAll(".react-flow__edge")].some((e) => (e.getAttribute("data-id") ?? (e.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "")).startsWith(prefix) && e.classList.contains("selected")), prefix);
  let pt = await onWire("e-videogen:vid1-editvideoprompt-");
  if (pt) { await page.mouse.click(pt.x, pt.y); await sleep(400); }
  const picked = await wireSelected("e-videogen:vid1-editvideoprompt-");
  await page.keyboard.press("Delete");
  await until(() => refIds("ev0").length === 0);
  check("5c. a clip wire into an Edit Video prompt can be selected and deleted with the Delete key", !!pt && picked && same(refIds("ev0"), []) && !(await hasWire("videogen:vid1", "editvideoprompt")), { pt, picked, ev0: refIds("ev0") });
  check("5c. the other node's wires and both nodes are untouched", same(refIds("vid0"), ["videogen:vid1", "editvideo"]) && !!vnode("vid1") && !!vnode("ev0"), { vid0: refIds("vid0") });
  d = await drag("videogen:vid1", "editvideoprompt");
  await until(() => refIds("ev0").length === 1);
  check("5d. and wired again", d.accepted && same(refIds("ev0"), ["videogen:vid1"]), { d, ev0: refIds("ev0") });
  // Dragging a wire off: take it at its socket and let go over empty canvas.
  const promptBefore = vnode("vid0")?.prompt;
  const socket = await centre(handleSel("videoprompt", "in-ref-1"));
  const empty = await page.evaluate(() => { const pane = document.querySelector(".react-flow__pane"); const r = pane.getBoundingClientRect();
    for (let y = r.bottom - 40; y > r.top + 40; y -= 30) for (let x = r.right - 40; x > r.left + 40; x -= 30) if (document.elementFromPoint(x, y) === pane) return { x, y };
    return null; });
  if (empty) { await page.mouse.move(socket.x, socket.y); await page.mouse.down(); await page.mouse.move(socket.x - 20, socket.y + 20, { steps: 4 }); await page.mouse.move(empty.x, empty.y, { steps: 18 }); await sleep(250); await page.mouse.up(); }
  await until(() => refIds("vid0").length === 1);
  check("5e. a clip wire dragged off its socket onto empty canvas is gone, the other wire and the prompt text stay", !!empty && same(refIds("vid0"), ["videogen:vid1"]) && !(await hasWire("editvideo", "videoprompt")) && (await hasWire("videogen:vid1", "videoprompt")) && vnode("vid0")?.prompt === promptBefore, { empty, vid0: refIds("vid0"), prompt: vnode("vid0")?.prompt });
  d = await drag("editvideo", "videoprompt");
  await until(() => refIds("vid0").length === 2);
  check("5f. and wired again", d.accepted && same(refIds("vid0"), ["videogen:vid1", "editvideo"]), { d, vid0: refIds("vid0") });
  check("5. after all of it, still no reference saved", refsHeld() === refs0, refsHeld());

  /* ---------- 6. the source node is deleted ---------- */
  await page.evaluate((sel) => document.querySelector(`${sel} .prod-graph-node-del`)?.click(), nodeSel("videogen:vid1"));
  await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll(".modal-actions button")].find((b) => b.textContent === "Delete")?.click());
  await until(async () => !(await page.locator(nodeSel("videogen:vid1")).count()) && !refIds("vid0").includes("videogen:vid1"));
  check("6. the wired node is deleted", !(await page.locator(nodeSel("videogen:vid1")).count()) && !vnode("vid1"), { onCanvas: await page.locator(nodeSel("videogen:vid1")).count(), saved: !!vnode("vid1") });
  check("6. its wires are gone from both nodes, the other wire stays", same(refIds("vid0"), ["editvideo"]) && same(refIds("ev0"), []) && same(savedWires(), ["editvideo>videoprompt"]) && !(await hasWire("videogen:vid1", "videoprompt")), { vid0: refIds("vid0"), ev0: refIds("ev0"), wires: savedWires() });
  c = await run("videogen", "generate", "vid0");
  // The Edit Video node made a take in 5b and that one is selected now: the wire follows it.
  check("6. the next Generate sends only the clip still wired (the Edit Video node's selected take)", !!c && same(c.videoShas, [takeSha("ev0")]) && takeSha("ev0") !== SHA.edit, c && { sent: c.videoShas, want: [takeSha("ev0")] });
  await page.screenshot({ path: path.join(outDir, "04-after-delete.png") });

  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check(`the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, dprEnd);
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
} catch (e) { failed++; console.log("ERROR", String(e?.stack ?? e).slice(0, 900)); } finally { if (child.exitCode === null) child.kill(); server.close(); }
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
await sleep(1000);
for (const dir of [userData, folder, cwd, appTemp]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);
