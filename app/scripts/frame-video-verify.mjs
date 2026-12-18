// Built-app check: finished videos appear in their storyboard frame. No credits: a fake local
// vendor (node.exe posing as the Higgsfield CLI) and a throwaway profile.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "main": "main/index.js" } in _verify-build/package.json
//   node scripts/frame-video-verify.mjs <label>        storyboard; UI=1 drives the node view
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { spawnCascade } from "./lib/launch.mjs";
const require = createRequire("D:/Cascade/app/package.json");
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const label = process.argv[2] ?? "run";
const port = 9352, web = 9353;
const outDir = path.join("D:/Cascade/tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-frame-video-${label}`);
fs.mkdirSync(outDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-frame-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-frame-ws-"));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-frame-cli-"));
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));

const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (file, color, text, video) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=24:d=3`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=56:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), file]);
const clipDir = path.join(cwd, "clips"); fs.mkdirSync(clipDir);
let made = 0;
const server = http.createServer((_q, r) => { const f = path.join(clipDir, `c${++made}.mp4`); draw(f, ["darkgreen", "darkblue", "purple", "darkred", "teal"][made % 5], `GENERATED ${made}`, true); r.writeHead(200, { "Content-Type": "video/mp4" }); r.end(fs.readFileSync(f)); }).listen(web);

// The fake CLI: `node.exe <subcommand> …` runs the file of that name in the app's working folder.
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_video", name: "Fake Video", type: "video" }]));
else console.log(JSON.stringify({ job_type: "fake_video", parameters: [{ name: "prompt", type: "string", required: true }, { name: "duration", type: "integer", enum: [3, 5] }], medias: [{ roles: ["image_references"] }] }));`);
fs.writeFileSync(path.join(cwd, "generate"), `const a = process.argv[2]; const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
if (a === "create") console.log(JSON.stringify({ id, status: "queued" }));
else if (a === "wait" || a === "get") setTimeout(() => console.log(JSON.stringify({ id: process.argv[3], status: "completed", result_url: "http://127.0.0.1:${web}/out-" + Date.now() + ".mp4" })), a === "wait" ? 6000 : 0);
else console.log("{}");`);

const shots = [1, 2, 3, 4].map((n) => {
  draw(path.join(folder, `boards/s${n}.jpg`), "gray", `STILL ${n}`, false);
  const base = { id: `s${n}`, number: `0${n}00`, audio: "", visual: `Frame ${n}`, durationSec: 3, graphMigrated: true,
    graphImageGens: [{ path: `boards/s${n}.jpg`, prompt: "", model: "m", at: "" }], graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
    graphVideoNodes: [{ id: "vid0", prompt: "the camera pans slowly", model: "higgsfield-cli:fake_video", source: { kind: "imagegen" } }] };
  if (n === 2) { draw(path.join(folder, "videos/s2-old.mp4"), "black", "OLD VIDEO 2", true); base.graphVideoNodes[0].gens = [{ path: "videos/s2-old.mp4", prompt: "", model: "m", at: "" }]; base.graphVideoNodes[0].genIndex = 0; }
  return base;
});
const now = new Date().toISOString();
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", "framecheck.json");
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "framecheck", name: "Frame video check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots }], characters: [], products: [], references: [],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawnCascade(require("electron"), ["D:/Cascade/app/_verify-build"], { cwd, env, stdio: "ignore" });
const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let browser;
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); } }
  let page;
  for (let i = 0; i < 40 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools")); await sleep(250); }
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await sleep(2500);
  const open = async () => {
    await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)){display:none !important}" });
    await page.getByText("Production Assistant", { exact: true }).first().click();
    if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
    await sleep(1500);
  };
  // What the storyboard card of shot n shows, and what the saved project says it should show.
  const card = (n) => page.evaluate((n) => { const c = [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === `0${n}00`);
    const v = c?.querySelector("video")?.getAttribute("src"); return { video: v ? decodeURIComponent(v.replace(/^cascade-media:\/\/[^/]+\//, "")) : null, pending: !!c?.querySelector(".prod-board-pending-video") }; }, n);
  // A job still rendering is a row of the generation log (userData/generations/<id>.json), no longer a field of the shot.
  const rendering = (n) => { try { return (JSON.parse(fs.readFileSync(path.join(userData, "generations", "framecheck.json"), "utf8")).rows ?? []).some((r) => r.shotId === `s${n}` && r.state === "rendering"); } catch { return false; } };
  const disk = (n) => { const s = JSON.parse(fs.readFileSync(doc, "utf8")).scenes[0].shots[n - 1]; const v = s.graphVideoNodes?.[0]; return { take: v?.gens?.[v.genIndex ?? 0]?.path ?? null, count: v?.gens?.length ?? 0, pending: rendering(n) }; };
  const waitTake = async (n, count, ms = 45000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (disk(n).count >= count && !disk(n).pending) return; await sleep(200); } console.log("   (no new take on disk)", JSON.stringify(disk(n)), await page.evaluate(() => window.__genErr ?? "no error"), JSON.stringify(JSON.parse(fs.readFileSync(doc, "utf8")).scenes[0].shots[n - 1].graphVideoNodes)); };
  const gen = (n) => page.evaluate((n) => { window.cascade.generateVideoNode("framecheck", `s${n}`, { nodeId: "vid0", sourcePath: `boards/s${n}.jpg`, prompt: "the camera pans slowly", model: "higgsfield-cli:fake_video", resolution: "1080p", durationSec: 3 }).catch((e) => { window.__genErr = String(e); }); }, n);
  const shows = async (name, n) => { await sleep(1500); const c = await card(n), d = disk(n); check(name, !!d.take && c.video === d.take, { card: c.video, saved: d.take }); };
  await open();

  if (process.env.UI === "1") {
    // The ordinary door: the node view's own Generate button.
    const openGraph = async (n) => { await page.evaluate((n) => [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === `0${n}00`).querySelector(".prod-board-nodes").click(), n); await sleep(2500); };
    const clickGenerate = () => page.evaluate(() => { const b = [...document.querySelectorAll(".react-flow__node button")].filter((b) => /^videogen|^video/.test(b.closest(".react-flow__node").dataset.id) && /^generate/i.test(b.textContent.trim())); b[0]?.click(); return b.map((x) => x.closest(".react-flow__node").dataset.id + ":" + x.textContent.trim() + (x.disabled ? " (disabled)" : "")); });
    // The Output node's media: a clip is drawn as its own poster (`?thumb=`) or a <video>.
    const outputNode = () => page.evaluate(() => { const el = document.querySelector('.react-flow__node[data-id="output"]')?.querySelector("video, img")?.getAttribute("src"); return el ? decodeURIComponent(el.replace(/^cascade-media:\/\/[^/]+\//, "").replace(/[?#].*$/, "")).slice(0, 80) : null; });
    const both = async (name, n) => { await sleep(1500); const c = await card(n), o = await outputNode(), d = disk(n); check(`${name} [frame]`, !!d.take && c.video === d.take, { card: c.video, saved: d.take }); check(`${name} [node view]`, !!d.take && o === d.take, { node: o, saved: d.take }); };
    await openGraph(1);
    console.log("generate buttons:", await clickGenerate());
    await sleep(2500); await page.screenshot({ path: path.join(outDir, "01-node-view-rendering.png") });
    check("pending badge while it renders (Bug #29)", (await card(1)).pending && disk(1).pending, { card: (await card(1)).pending, saved: disk(1).pending });
    await waitTake(1, 1); await both("node view: first video", 1);
    for (let i = 2; i <= 5; i++) {
      await clickGenerate(); await sleep(1500);
      // Ordinary work while it renders: type in another frame's direction (a whole-project save), pan the canvas.
      if (i % 2) await page.evaluate(() => { const t = [...document.querySelectorAll(".prod-board textarea, .prod-board input")][1]; if (t) { t.focus(); document.execCommand("insertText", false, " edited"); t.blur(); } });
      await waitTake(1, i); await both(`node view: regeneration ${i - 1}${i % 2 ? " with an edit meanwhile" : ""}`, 1);
    }
    for (let i = 6; i <= 8; i++) { await gen(1); await waitTake(1, i); await both(`node view open, job started elsewhere (${i - 5})`, 1); }
    await page.screenshot({ path: path.join(outDir, "02-node-view-finished.png") });
  } else {
    // Started outside this window's own promise: same handler as agent tools / queue retry / the detached canvas.
    await gen(1); await sleep(3500);
    check("pending badge on frame 1 while it renders (Bug #29)", (await card(1)).pending && disk(1).pending, { card: (await card(1)).pending, saved: disk(1).pending });
    await page.screenshot({ path: path.join(outDir, "01-rendering.png") });
    await waitTake(1, 1); await shows("first video appears in frame 1", 1);
    await gen(2); await waitTake(2, 2); await shows("regenerated video replaces frame 2's old one", 2);
    for (let i = 2; i <= 4; i++) { await gen(1); await waitTake(1, i); await shows(`frame 1 regeneration ${i - 1}`, 1); }
    // Window reloaded while the job runs.
    await gen(3); await sleep(2500); await page.reload(); await sleep(1500); await open();
    await waitTake(3, 1); await shows("frame 3 after the window was reloaded mid-generation", 3);
    await page.screenshot({ path: path.join(outDir, "02-finished.png") });
    console.log("genErr", await page.evaluate(() => window.__genErr ?? null));
  }
  await page.evaluate(() => window.close()).catch(() => {});
} catch (e) { failed++; console.log("ERROR", e.message.slice(0, 400)); } finally { await sleep(1500); child.kill(); server.close(); }
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
for (const d of [userData, folder, cwd]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);
