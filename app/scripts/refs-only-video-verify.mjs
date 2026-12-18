// Built-app check: Generate Video with no source frame, made from the prompt's references alone,
// in the storyboard's Generate video dialog (classic) and on the video node (node view).
// No credits: a stand-in vendor (node.exe posing as the Higgsfield CLI) that keeps every file it is
// sent, and a throwaway profile, project and temp folder. Two stand-in models: one that takes image
// references, one that only animates a start frame.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "name", "version", "main": "main/index.js" } in _verify-build/package.json
//   node scripts/refs-only-video-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
import { spawnSync, execFileSync } from "node:child_process";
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
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-refs-only-video-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-refsonly-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli"), appTemp = tmp("temp");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const calls = path.join(cwd, "calls"); fs.mkdirSync(calls);

/* ---------- media: two references of different sizes, so each upload says which one it is ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (file, color, text, size, video) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=24:d=2`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=48:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), file]);
const ws = (rel) => path.join(folder, rel);
draw(ws("references/hero.png"), "darkred", "HERO", "320x320", false);
draw(ws("references/villain.png"), "navy", "VILLAIN", "640x256", false);
const result = path.join(cwd, "result.mp4"); draw(result, "teal", "GENERATED", "640x360", true);
const dims = (file) => { const m = /, (\d{2,5})x(\d{2,5})[\s,]/.exec(spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr ?? ""); return m ? `${m[1]}x${m[2]}` : null; };
const HERO = dims(ws("references/hero.png")), VILLAIN = dims(ws("references/villain.png"));
const server = http.createServer((_q, r) => { r.writeHead(200, { "Content-Type": "video/mp4" }); r.end(fs.readFileSync(result)); }).listen(web);

/* ---------- the stand-in vendor: `node.exe <subcommand> …` runs the file of that name in the working folder ---------- */
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2], id = process.argv[3];
const base = [{ name: "prompt", type: "string", required: true }, { name: "duration", type: "integer", enum: [3, 5] }];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_refs", name: "Fake Refs", type: "video" }, { job_type: "fake_start", name: "Fake Start", type: "video" }]));
else if (id === "fake_start") console.log(JSON.stringify({ job_type: "fake_start", parameters: [...base, { name: "start_image", type: "object|null", required: false }], medias: [{ roles: ["start_image"] }] }));
else console.log(JSON.stringify({ job_type: "fake_refs", parameters: base, medias: [{ roles: ["image_references"] }, { roles: ["video_references"] }] }));`);
// `generate create` keeps a copy of every file it is handed (the app deletes its upload files afterwards).
fs.writeFileSync(path.join(cwd, "generate"), `const fs = require("fs"), path = require("path");
const a = process.argv[2]; const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
if (a === "create") {
  const dir = path.join(process.cwd(), "calls");
  const n = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length + 1;
  const argv = process.argv.slice(3);
  const keep = (flag, tag) => argv.flatMap((v, i) => argv[i - 1] === flag ? [v] : []).map((f, i) => { const to = n + "-" + tag + "-" + i + path.extname(f); fs.copyFileSync(f, path.join(dir, to)); return to; });
  const rec = { argv, images: keep("--image-references", "image"), videos: keep("--video-references", "video"), starts: keep("--start-image", "start"), singles: keep("--image", "single") };
  fs.writeFileSync(path.join(dir, n + ".json"), JSON.stringify(rec));
  console.log(JSON.stringify({ id, status: "queued" }));
} else if (a === "wait" || a === "get") setTimeout(() => console.log(JSON.stringify({ id: process.argv[3], status: "completed", result_url: "http://127.0.0.1:${web}/out-" + Date.now() + ".mp4" })), a === "wait" ? 1200 : 0);
else console.log("{}");`);

/* ---------- the project: four shots, none with a frame ---------- */
const now = new Date().toISOString();
const R = "higgsfield-cli:fake_refs", S = "higgsfield-cli:fake_start";
const shot = (id, number, prompt, model) => ({ id, number, audio: "", visual: `Shot ${number}`, durationSec: 3, graphVideoNodes: [{ id: "vid0", prompt, model }] });
const PROMPT = {
  classic: "@[Villain] corners @[Hero] in the rain",
  node: "@[Hero] runs past @[Villain]",
  start: "@[Hero] waves",
  none: "camera pans left, leaves drift",
};
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", "refsonly.json");
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "refsonly", name: "References-only video check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    shot("s1", "0100", PROMPT.classic, R),
    shot("s2", "0200", PROMPT.node, R),
    shot("s3", "0300", PROMPT.start, S),
    shot("s4", "0400", PROMPT.none, R),
  ] }],
  references: [
    { id: "r1", name: "Hero", imagePath: "references/hero.png", shotIds: [] },
    { id: "r2", name: "Villain", imagePath: "references/villain.png", shotIds: [] },
  ],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

/* ---------- what is saved, and what the vendor got ---------- */
const read = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const shotDoc = (id) => read().scenes[0].shots.find((s) => s.id === id);
const vid0 = (id) => shotDoc(id)?.graphVideoNodes?.find((n) => n.id === "vid0");
const outputWired = (id) => { const s = shotDoc(id); return { pipe: s.graphOutputVideoNodeId ?? null, source: s.graphOutputSource ?? null, edge: (s.graph?.edges ?? []).some((e) => /^videogen/.test(e.from?.node ?? "") && e.to?.node === "output") }; };
const callCount = () => fs.readdirSync(calls).filter((f) => f.endsWith(".json")).length;
const call = (n) => { const c = JSON.parse(fs.readFileSync(path.join(calls, `${n}.json`), "utf8")); const d = (fs2) => fs2.map((f) => dims(path.join(calls, f)));
  return { ...c, imageDims: d(c.images), startDims: d(c.starts), singleDims: d(c.singles), prompt: c.argv[c.argv.indexOf("--prompt") + 1] ?? "" }; };

const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(150); } return false; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), TEMP: appTemp, TMP: appTemp };
delete env.ELECTRON_RUN_AS_NODE;
let child = null;

async function launch() {
  child = spawnCascade(require("electron"), [...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd, env, stdio: "ignore" });
  const exited = new Promise((r) => child.once("exit", r));
  let browser;
  for (let i = 0; i < 80 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); } }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 60 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools")); if (!page) await sleep(250); }
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await sleep(2500);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  return { page, exited, dpr };
}

try {
  let { page, exited, dpr } = await launch();
  console.log(`Display scale: ${dpr}`);

  const open = async () => {
    await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)){display:none !important}" });
    await page.getByText("Production Assistant", { exact: true }).first().click();
    if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
    await page.locator(".prod-board").first().waitFor({ timeout: 15000 });
    await sleep(1200);
  };
  const boardEval = (num, fn) => page.evaluate(({ num, fn }) => {
    const b = [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === num);
    // eslint-disable-next-line no-new-func
    return b ? new Function("b", fn)(b) : "no board";
  }, { num, fn });
  const videoButton = (num) => boardEval(num, `const v = b.querySelector(".prod-board-video"); return v ? { disabled: v.disabled, title: v.title } : null;`);
  const dialogSel = ".prod-video-overlay";
  const openDialog = async (num) => {
    await boardEval(num, `b.querySelector(".prod-board-video").click(); return "ok";`);
    await page.locator(dialogSel).waitFor({ timeout: 10000 });
    await sleep(900);
  };
  const dialog = () => page.evaluate((sel) => {
    const d = document.querySelector(sel); if (!d) return null;
    const go = d.querySelector("button.prod-edit-go");
    return { label: d.querySelector(".prod-video-frame-label")?.textContent ?? "", refusal: d.querySelector(".prod-video-refusal")?.textContent ?? null, goDisabled: go?.disabled ?? null,
      prompt: d.querySelector(".prompt-content-editor")?.textContent ?? "", model: d.querySelector('select[title="Video model"]')?.value ?? "" };
  }, dialogSel);
  const pickModel = async (id) => { await page.selectOption(`${dialogSel} select[title="Video model"]`, id); await sleep(600); };
  const closeDialog = () => page.evaluate((sel) => [...document.querySelectorAll(`${sel} button`)].find((b) => b.textContent.trim() === "Cancel")?.click(), dialogSel);
  const pageText = () => page.evaluate(() => document.body.innerText);
  const logText = async () => { await page.evaluate(() => { if (!document.querySelector(".prod-log-lines")) document.querySelector(".prod-log-toggle")?.click(); }); await sleep(300); return page.evaluate(() => document.querySelector(".prod-log")?.innerText ?? ""); };
  const waitTake = (id, takes) => until(() => (vid0(id)?.gens?.length ?? 0) > takes && !shotDoc(id).pendingVideoGen, 45000);

  await open();

  /* ---------- 1. classic: a shot with no frame, references in the prompt ---------- */
  const b1 = await videoButton("0100");
  check("1. the board's video button is on for a shot with no frame, and says what the video is made from", !!b1 && !b1.disabled && b1.title === "Generate a video from the prompt's references (this shot has no frame yet)", b1);
  await openDialog("0100");
  await pickModel(R);
  let d = await dialog();
  check("1. the dialog shows the shot's video prompt, with its two reference chips", !!d && d.prompt.includes("Villain") && d.prompt.includes("Hero") && d.prompt.includes("corners"), d);
  check("1. it says there is no source frame and the references are the input", !!d && d.label.startsWith("No source frame — this shot has no frame yet, so the video is made from the prompt's references alone"), d?.label);
  check("1. Generate is on, with nothing to refuse", !!d && d.goDisabled === false && d.refusal === null, d);
  await page.screenshot({ path: path.join(outDir, "01-classic-dialog-references.png") });
  let before = callCount();
  await page.click(`${dialogSel} button.prod-edit-go`);
  check("1. the vendor is called", await until(() => callCount() > before, 30000), callCount());
  await waitTake("s1", 0);
  let c = callCount() > before ? call(callCount()) : null;
  check("1. it gets the references in chip order (Villain, then Hero) as image references, and nothing else", !!c && same(c.imageDims, [VILLAIN, HERO]) && !c.startDims.length && !c.singleDims.length && !c.videos.length, c && { images: c.imageDims, want: [VILLAIN, HERO], starts: c.startDims, singles: c.singleDims });
  check("1. the prompt's labels follow that order", !!c && c.prompt.startsWith("Villain (reference image 1) corners Hero (reference image 2) in the rain"), c?.prompt);
  check("1. the clip lands on the shot's video node, which still has no source", (vid0("s1")?.gens?.length ?? 0) === 1 && !vid0("s1")?.source, vid0("s1"));
  const o1 = outputWired("s1");
  check("1. classic wires its clip to Frame Output, as a real wire in the saved graph", o1.pipe === "vid0" && o1.source === "videogen" && o1.edge, o1);
  check("1. the shot gained no frame", !shotDoc("s1").artwork, shotDoc("s1").artwork);

  /* ---------- 2. classic: no frame and no reference ---------- */
  await openDialog("0400");
  await pickModel(R);
  d = await dialog();
  check("2. with no reference in the prompt, Generate is off", !!d && d.goDisabled === true, d);
  check("2. and the dialog says what's missing", !!d && d.refusal === "Generate or import a frame for this shot first — the frame is the video's source — or add a reference (@) to the prompt to make the video from references alone.", d?.refusal);
  await page.screenshot({ path: path.join(outDir, "02-classic-dialog-nothing-to-send.png") });
  await closeDialog(); await sleep(400);

  /* ---------- 3. classic: a model that only animates a start frame ---------- */
  await openDialog("0300");
  await pickModel(S);
  d = await dialog();
  check("3. a start-frame-only model is picked for a shot with no frame", !!d && d.model === S && d.goDisabled === false, d);
  before = callCount();
  await page.click(`${dialogSel} button.prod-edit-go`);
  const startMsg = `"fake_start" only animates a start frame (it has no reference input), so it can't make a video from the prompt's references alone`;
  const said = await until(async () => (await pageText()).includes(startMsg), 20000);
  check("3. it is refused by name, with what to do", said, (await pageText()).slice(0, 600));
  await sleep(1500);
  check("3. and nothing reached the vendor", callCount() === before, callCount());
  check("3. the shot is unchanged (no take, no frame)", !(vid0("s3")?.gens?.length) && !shotDoc("s3").artwork, vid0("s3"));
  await page.screenshot({ path: path.join(outDir, "03-classic-start-frame-only-refused.png") });

  /* ---------- 4. node view: a video node with no source, references wired into its prompt ---------- */
  const vg = '.react-flow__node[data-id="videogen"]';
  const openGraph = async (num) => {
    await boardEval(num, `b.querySelector(".prod-board-nodes").click(); return "ok";`);
    await page.locator(vg).waitFor({ timeout: 15000 });
    await sleep(2000);
  };
  const hint = () => page.evaluate((sel) => { const h = document.querySelector(`${sel} .prod-graph-gen-hint`); return h ? { text: h.textContent, warn: h.classList.contains("warn") } : null; }, vg);
  const press = (label) => page.evaluate(({ sel, label }) => { const b = [...document.querySelectorAll(`${sel} button`)].find((b) => b.textContent.trim().toLowerCase().startsWith(label)); if (!b || b.disabled) return b ? "disabled" : "missing"; b.click(); return "ok"; }, { sel: vg, label });
  const refWires = (id) => (shotDoc(id).graph?.edges ?? []).filter((e) => /^in-ref-/.test(e.to?.port ?? "") && /^videoprompt/.test(e.to?.node ?? "")).map((e) => `${e.from.node}>${e.to.port}`);
  await page.reload(); await sleep(2000); await open();
  await openGraph("0200");
  let h = await hint();
  check("4. the video node says it has no source frame and is made from the prompt's 2 references", !!h && h.text === "No source frame: made from the prompt's 2 references" && !h.warn, h);
  await until(() => refWires("s2").length === 2, 8000);
  check("4. the two references are drawn as wires into the prompt, in chip order", same(refWires("s2"), ["ref:r1>in-ref-0", "ref:r2>in-ref-1"]), refWires("s2"));
  check("4. nothing is wired into the node's Source", !vid0("s2")?.source, vid0("s2")?.source);
  await page.screenshot({ path: path.join(outDir, "04-node-no-source.png") });
  before = callCount();
  let pressed = "";
  await until(async () => (pressed = await press("generate")) === "ok", 15000);
  check("4. Generate on the node", pressed === "ok", pressed);
  check("4. the vendor is called", await until(() => callCount() > before, 30000), callCount());
  await waitTake("s2", 0);
  c = callCount() > before ? call(callCount()) : null;
  check("4. it gets the references in chip order (Hero, then Villain), and no start frame", !!c && same(c.imageDims, [HERO, VILLAIN]) && !c.startDims.length && !c.singleDims.length, c && { images: c.imageDims, want: [HERO, VILLAIN], starts: c.startDims });
  check("4. the prompt's labels follow that order", !!c && c.prompt.startsWith("Hero (reference image 1) runs past Villain (reference image 2)"), c?.prompt);
  const o2 = outputWired("s2");
  check("4. the node keeps its take; Frame Output is not wired to it", (vid0("s2")?.gens?.length ?? 0) === 1 && o2.pipe === null && !o2.edge, { takes: vid0("s2")?.gens?.length, output: o2 });
  check("4. and the node still has no source", !vid0("s2")?.source, vid0("s2")?.source);
  await page.screenshot({ path: path.join(outDir, "05-node-generated.png") });

  /* ---------- 5. node view: no source, no reference ---------- */
  await page.reload(); await sleep(2000); await open();
  await openGraph("0400");
  h = await hint();
  check("5. with nothing plugged in, the node warns before anything is pressed", !!h && h.text === "No source frame: wire one in, or plug a reference into the prompt" && h.warn, h);
  before = callCount();
  pressed = await press("generate");
  const noneMsg = "No source frame — pipe a frame into the video node or generate one first, or plug a reference into its prompt";
  const toldNone = pressed === "ok" ? await until(async () => (await pageText()).includes(noneMsg) || (await logText()).includes(noneMsg), 15000) : pressed === "disabled";
  check("5. Generate is refused with what to do", toldNone, { pressed, log: (await logText()).slice(-400) });
  await sleep(1000);
  check("5. and nothing reached the vendor", callCount() === before, callCount());
  await page.screenshot({ path: path.join(outDir, "06-node-nothing-to-send.png") });

  /* ---------- 6. the classic shot's graph: its auto-wire is a visible wire ---------- */
  await page.reload(); await sleep(2000); await open();
  await openGraph("0100");
  const drawn = await page.evaluate(() => [...document.querySelectorAll(".react-flow__edge")].map((e) => e.getAttribute("data-id") ?? (e.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "")));
  // The saved graph's own wire from the video node into Frame Output, and that same wire on the canvas.
  const outEdge = (shotDoc("s1").graph?.edges ?? []).find((e) => /^videogen/.test(e.from?.node ?? "") && e.to?.node === "output");
  check("6. in the node view, the classic take's wire into Frame Output is drawn", !!outEdge && drawn.includes(outEdge.id), { saved: outEdge, drawn });
  const s1Refs = (shotDoc("s1").graph?.edges ?? []).filter((e) => /^in-ref-/.test(e.to?.port ?? "")).map((e) => `${e.from.node}>${e.to.port}`);
  check("6. its references are wired in chip order (Villain, then Hero)", same(s1Refs, ["ref:r2>in-ref-0", "ref:r1>in-ref-1"]), s1Refs);
  h = await hint();
  check("6. and the node says it is made from the prompt's references", !!h && h.text === "No source frame: made from the prompt's 2 references", h);
  await page.screenshot({ path: path.join(outDir, "07-classic-shot-in-node-view.png") });

  /* ---------- 7. restart: the setup is still there ---------- */
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
  if (child.exitCode === null) child.kill();
  await sleep(1500);
  ({ page, exited } = await launch());
  await open();
  const b7 = await videoButton("0100");
  check("7. after a restart, the board's video button is still on for the frameless shot", !!b7 && !b7.disabled, b7);
  await openDialog("0200");
  d = await dialog();
  check("7. the node-view shot's prompt still has its chips, with no source frame", !!d && d.prompt.includes("Hero") && d.prompt.includes("Villain") && d.label.startsWith("No source frame") && d.goDisabled === false, d);
  check("7. saved: both prompts as written, no source on either node", vid0("s1")?.prompt === PROMPT.classic && vid0("s2")?.prompt === PROMPT.node && !vid0("s1")?.source && !vid0("s2")?.source, { s1: vid0("s1"), s2: vid0("s2") });
  await page.screenshot({ path: path.join(outDir, "08-after-restart.png") });
  await closeDialog();

  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check(`the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, dprEnd);
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
} catch (e) { failed++; console.log("ERROR", String(e?.stack ?? e).slice(0, 900)); } finally { if (child && child.exitCode === null) child.kill(); server.close(); }
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
await sleep(1000);
for (const dir of [userData, folder, cwd, appTemp]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);
