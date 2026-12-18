// Built-app check for bugs #45 and #46: a prompt's reference chips keep their places when another
// one is removed, and an image generator wired straight into a prompt gets a chip — in the node
// view and in the storyboard's Generate video dialog, which edits the same prompt.
// No credits: a stand-in vendor (node.exe posing as the Higgsfield CLI) that keeps every file and
// prompt it is sent, and a throwaway profile, project and temp folder.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "name", "version", "main": "main/index.js" } in _verify-build/package.json
//   node scripts/ref-chip-verify.mjs --app _verify-build --scale 1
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
const port = Number(arg("--port", "9391")), web = port + 1;
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) { console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`); process.exit(2); }
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-ref-chips-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-refchips-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli"), appTemp = tmp("temp");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const calls = path.join(cwd, "calls"); fs.mkdirSync(calls);

/* ---------- media: every image a different size, so each upload says which one it is ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (file, color, text, size, video) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=24:d=2`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=40:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), file]);
const ws = (rel) => path.join(folder, rel);
draw(ws("references/alpha.png"), "darkred", "ALPHA", "320x320", false);
draw(ws("references/bravo.png"), "darkgreen", "BRAVO", "640x256", false);
draw(ws("references/charlie.png"), "navy", "CHARLIE", "256x512", false);
draw(ws("references/delta.png"), "darkorange", "DELTA", "480x360", false);
draw(ws("boards/take-new.jpg"), "teal", "TAKE NEW", "512x288", false);
draw(ws("boards/take-old.jpg"), "maroon", "TAKE OLD", "288x512", false);
draw(ws("boards/s2-take.jpg"), "purple", "HARBOUR", "352x352", false);
const result = path.join(cwd, "result.mp4"); draw(result, "gray", "GENERATED", "640x360", true);
const dims = (file) => { const m = /, (\d{2,5})x(\d{2,5})[\s,]/.exec(spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr ?? ""); return m ? `${m[1]}x${m[2]}` : null; };
const D = {
  Alpha: dims(ws("references/alpha.png")), Bravo: dims(ws("references/bravo.png")), Charlie: dims(ws("references/charlie.png")), Delta: dims(ws("references/delta.png")),
  takeNew: dims(ws("boards/take-new.jpg")), takeOld: dims(ws("boards/take-old.jpg")), s2: dims(ws("boards/s2-take.jpg")),
};
const server = http.createServer((_q, r) => { r.writeHead(200, { "Content-Type": "video/mp4" }); r.end(fs.readFileSync(result)); }).listen(web);

/* ---------- the stand-in vendor: `node.exe <subcommand> …` runs the file of that name in the working folder ---------- */
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_refs", name: "Fake Refs", type: "video" }]));
else console.log(JSON.stringify({ job_type: "fake_refs", parameters: [{ name: "prompt", type: "string", required: true }, { name: "duration", type: "integer", enum: [3, 5] }], medias: [{ roles: ["image_references"] }, { roles: ["video_references"] }] }));`);
// `generate create` keeps a copy of every file it is handed (the app deletes its upload files afterwards).
fs.writeFileSync(path.join(cwd, "generate"), `const fs = require("fs"), path = require("path");
const a = process.argv[2]; const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
if (a === "create") {
  const dir = path.join(process.cwd(), "calls");
  const n = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length + 1;
  const argv = process.argv.slice(3);
  const keep = (flag, tag) => argv.flatMap((v, i) => argv[i - 1] === flag ? [v] : []).map((f, i) => { const to = n + "-" + tag + "-" + i + path.extname(f); fs.copyFileSync(f, path.join(dir, to)); return to; });
  const rec = { argv, images: keep("--image-references", "image"), videos: keep("--video-references", "video"), starts: keep("--start-image", "start") };
  fs.writeFileSync(path.join(dir, n + ".json"), JSON.stringify(rec));
  console.log(JSON.stringify({ id, status: "queued" }));
} else if (a === "wait" || a === "get") setTimeout(() => console.log(JSON.stringify({ id: process.argv[3], status: "completed", result_url: "http://127.0.0.1:${web}/out-" + Date.now() + ".mp4" })), a === "wait" ? 1200 : 0);
else console.log("{}");`);

/* ---------- the project: shot 0100 has four chips in its video prompt; shot 0200 none ---------- */
const now = new Date().toISOString();
const R = "higgsfield-cli:fake_refs";
const gen = (p) => ({ path: p, prompt: "", model: "m", at: now });
const PROMPT1 = "@[Alpha] opens the door.\n@[Bravo] waves from the porch.\n@[Charlie] carries the lamp.\n@[Delta] closes the gate.";
const PROMPT2 = "a slow push in on the harbour";
const pos1 = {
  composer: { x: 0, y: 0 }, "editprompt:edit0": { x: 0, y: 560 }, imagegen: { x: 340, y: 0 }, "editgen:edit0": { x: 340, y: 560 },
  "ref:r1": { x: 700, y: 0 }, "ref:r2": { x: 700, y: 250 }, "ref:r3": { x: 700, y: 500 }, "ref:r4": { x: 700, y: 750 },
  videoprompt: { x: 960, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1640, y: 0 },
};
const pos2 = { composer: { x: 0, y: 0 }, imagegen: { x: 340, y: 0 }, videoprompt: { x: 700, y: 0 }, videogen: { x: 1040, y: 0 }, output: { x: 1380, y: 0 } };
const shot1 = { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, graphLayout: { positions: pos1 },
  graphImageGens: [gen("boards/take-new.jpg"), gen("boards/take-old.jpg")], graphImageGenIndex: 0,
  graphEditNodes: [{ id: "edit0", prompt: "Make it dusk" }],
  graphVideoNodes: [{ id: "vid0", prompt: PROMPT1, model: R }] };
const shot2 = { id: "s2", number: "0200", audio: "", visual: "Shot 0200", durationSec: 3, graphMigrated: true, graphLayout: { positions: pos2 },
  graphImageGens: [gen("boards/s2-take.jpg")], graphImageGenIndex: 0,
  graphVideoNodes: [{ id: "vid0", prompt: PROMPT2, model: R }] };
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", "refchips.json");
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "refchips", name: "Reference chip places check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [shot1, shot2] }],
  references: [
    { id: "r1", name: "Alpha", imagePath: "references/alpha.png", shotIds: [] },
    { id: "r2", name: "Bravo", imagePath: "references/bravo.png", shotIds: [] },
    { id: "r3", name: "Charlie", imagePath: "references/charlie.png", shotIds: [] },
    { id: "r4", name: "Delta", imagePath: "references/delta.png", shotIds: [] },
  ],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

/* ---------- what is saved, and what the vendor got ---------- */
const read = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const shotDoc = (id) => read().scenes[0].shots.find((s) => s.id === id);
const vid0 = (id) => shotDoc(id)?.graphVideoNodes?.find((n) => n.id === "vid0");
const edit0 = () => shotDoc("s1")?.graphEditNodes?.find((n) => n.id === "edit0");
/** The saved reference places of a prompt node: `{ "<place>": "<source>" }`. */
const places = (id, node = "videoprompt") => Object.fromEntries((shotDoc(id).graph?.edges ?? []).filter((e) => e.to?.node === node && /^in-ref-\d+$/.test(e.to?.port ?? "")).map((e) => [e.to.port.slice(7), e.from.node]).sort((a, b) => a[0] - b[0]));
const outputWired = (id) => { const s = shotDoc(id); return { pipe: s.graphOutputVideoNodeId ?? null, edge: (s.graph?.edges ?? []).some((e) => /^videogen/.test(e.from?.node ?? "") && e.to?.node === "output") }; };
const callCount = () => fs.readdirSync(calls).filter((f) => f.endsWith(".json")).length;
const call = (n) => { const c = JSON.parse(fs.readFileSync(path.join(calls, `${n}.json`), "utf8")); return { ...c, imageDims: c.images.map((f) => dims(path.join(calls, f))), prompt: c.argv[c.argv.indexOf("--prompt") + 1] ?? "" }; };
/** Each name the prompt cites, with the size of the image uploaded at the number it is cited as. */
const citations = (c, names) => Object.fromEntries(names.map((n) => { const m = new RegExp(`${n} \\(reference image (\\d+)\\)`).exec(c.prompt); return [n, m ? { at: Number(m[1]), got: c.imageDims[Number(m[1]) - 1] ?? null } : null]; }));
const count = (s, sub) => s.split(sub).length - 1;
/** Which picture each upload is, by its size. */
const whose = (dimsList) => dimsList.map((d) => Object.entries(D).find(([, v]) => v === d)?.[0] ?? d);
const showCall = (c) => console.log(`      vendor got images [${whose(c.imageDims).join(", ")}] and the prompt ${JSON.stringify(c.prompt)}`);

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
  const openGraph = async (num) => {
    await boardEval(num, `b.querySelector(".prod-board-nodes").click(); return "ok";`);
    await page.locator('.react-flow__node[data-id="videogen"]').waitFor({ timeout: 15000 });
    await sleep(2000);
  };
  const closeGraph = async () => { await page.evaluate(() => [...document.querySelectorAll(".prod-graph-overlay .prod-btn")].find((b) => b.textContent.trim() === "Close")?.click()); await sleep(800); };
  const nodeSel = (id) => `.react-flow__node[data-id="${id}"]`;
  const handleSel = (id, handle) => `${nodeSel(id)} .react-flow__handle[data-handleid="${handle}"]`;
  const centre = async (sel) => { const b = await page.locator(sel).first().boundingBox(); if (!b) throw new Error(`not on screen: ${sel}`); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  /** Drag a node's output onto a socket, by position, as a user does. */
  const drag = async (fromNode, toNode, toHandle = "in-ref-open") => {
    const a = await centre(`${nodeSel(fromNode)} .react-flow__handle.source`), b = await centre(handleSel(toNode, toHandle));
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    await page.mouse.move(a.x + 14, a.y + 6, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 18 }); await sleep(250);
    const cls = await page.evaluate((sel) => document.querySelector(sel)?.className ?? "", handleSel(toNode, toHandle));
    await page.mouse.up(); await sleep(1200);
    return { accepted: /\bvalid\b/.test(cls), cls };
  };
  /** What a prompt node shows: its sockets (place, label, empty) and the chips in its text box. */
  const promptNode = (id) => page.evaluate((sel) => {
    const n = document.querySelector(sel); if (!n) return null;
    const labels = [...n.querySelectorAll(".prod-graph-socket-label")];
    const sockets = [...n.querySelectorAll(".react-flow__handle.target")].filter((h) => /^in-ref-/.test(h.dataset.handleid ?? "")).map((h, i) => ({ id: h.dataset.handleid, empty: h.classList.contains("empty"), label: labels.find((l) => l.style.top === h.style.top)?.textContent ?? "" }));
    return { sockets, chips: [...n.querySelectorAll(".prompt-tag-chip")].map((c) => c.dataset.tag) };
  }, nodeSel(id));
  const emptyPlaces = (pn) => (pn?.sockets ?? []).filter((s) => s.empty).map((s) => s.id);
  // A wired socket is labelled "Reference"; which reference holds it shows in the wire drawn from
  // that reference's node (`e-<source>-<prompt>-<place>`).
  const wiresOnCanvas = () => page.evaluate(() => [...document.querySelectorAll(".react-flow__edge")].map((e) => e.getAttribute("data-id") ?? (e.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "")));
  const drawnPlaces = async (node = "videoprompt") => Object.fromEntries((await wiresOnCanvas()).flatMap((id) => { const m = new RegExp(`^e-(.+)-${node}-(\\d+)$`).exec(id); return m ? [[m[2], m[1]]] : []; }).sort((a, b) => a[0] - b[0]));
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
  const deleteWire = async (prefix) => { const pt = await onWire(prefix); if (!pt) return false; await page.mouse.click(pt.x, pt.y); await sleep(400); await page.keyboard.press("Delete"); return true; };
  /** Put the caret right after a chip in a prompt node's text box and press Backspace, then click off. */
  const backspaceChip = async (id, tag) => {
    const ok = await page.evaluate(({ sel, tag }) => {
      const ed = document.querySelector(`${sel} .prompt-content-editor`);
      const chip = ed && [...ed.querySelectorAll(".prompt-tag-chip")].find((c) => c.dataset.tag === tag);
      if (!chip) return false;
      ed.focus();
      const r = document.createRange();
      if (chip.nextSibling?.nodeType === Node.TEXT_NODE) r.setStart(chip.nextSibling, 0); else r.setStartAfter(chip);
      r.collapse(true);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      return true;
    }, { sel: nodeSel(id), tag });
    if (!ok) return false;
    await page.keyboard.press("Backspace"); await sleep(300);
    await page.evaluate(() => document.activeElement?.blur?.()); await sleep(900);
    return true;
  };
  const press = (nodeId, label) => page.evaluate(({ sel, label }) => { const b = [...document.querySelectorAll(`${sel} button`)].find((b) => b.textContent.trim().toLowerCase().startsWith(label)); if (!b || b.disabled) return b ? "disabled" : "missing"; b.click(); return "ok"; }, { sel: nodeSel(nodeId), label });
  const generate = async (shotId) => {
    const before = callCount(), takes = vid0(shotId)?.gens?.length ?? 0;
    let pressed = "";
    await until(async () => (pressed = await press("videogen", "generate")) === "ok", 20000);
    if (pressed !== "ok") { check(`Generate pressed on ${shotId}`, false, pressed); return null; }
    if (!(await until(() => callCount() > before, 30000))) { check(`the vendor was called for ${shotId}`, false, callCount()); return null; }
    await until(() => (vid0(shotId)?.gens?.length ?? 0) > takes && !shotDoc(shotId).pendingVideoGen, 45000);
    const c = call(callCount());
    showCall(c);
    return c;
  };
  // The whole window, then the one node rendered at 4x (the canvas view itself is left as it is: a
  // zoom would be saved with the layout and move the nodes the later drags aim at).
  const shoot = async (name, nodeId) => {
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    if (!nodeId) return;
    const b = await page.locator(nodeSel(nodeId)).boundingBox();
    if (!b) { problems.push(`node shot: ${nodeId} not on screen`); return; }
    const cdp = await page.context().newCDPSession(page);
    const pad = 6;
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad, scale: 4 } });
    fs.writeFileSync(path.join(outDir, `${name}-node.png`), Buffer.from(data, "base64"));
    await cdp.detach();
  };

  await open(); await openGraph("0100");
  await until(() => Object.keys(places("s1")).length === 4, 8000);

  /* ---------- #45.0 four chips, four places ---------- */
  check("45.0 the prompt's four chips are wired into places 1-4 in chip order", same(places("s1"), { 0: "ref:r1", 1: "ref:r2", 2: "ref:r3", 3: "ref:r4" }), places("s1"));
  let pn = await promptNode("videoprompt");
  check("45.0 the prompt node shows the four chips and no empty place", !!pn && same(pn.chips, ["@[Alpha]", "@[Bravo]", "@[Charlie]", "@[Delta]"]) && emptyPlaces(pn).length === 0, pn);
  await shoot("01-four-chips", "videoprompt");

  /* ---------- #45.1 remove the top chip (its wire, select + Delete) ---------- */
  check("45.1 the top chip's wire (Alpha, place 1) is selected and deleted", await deleteWire("e-ref:r1-videoprompt-"), null);
  await until(() => !Object.values(places("s1")).includes("ref:r1"));
  await sleep(600);
  check("45.1 the other chips keep their places: Bravo 2, Charlie 3, Delta 4", same(places("s1"), { 1: "ref:r2", 2: "ref:r3", 3: "ref:r4" }), places("s1"));
  pn = await promptNode("videoprompt");
  check("45.1 place 1 is shown empty", !!pn && same(emptyPlaces(pn), ["in-ref-0"]) && pn.sockets.find((s) => s.id === "in-ref-0")?.label === "Empty", pn);
  check("45.1 the wires drawn into places 2-4 are still Bravo's, Charlie's and Delta's", same(await drawnPlaces(), { 1: "ref:r2", 2: "ref:r3", 3: "ref:r4" }), await drawnPlaces());
  let text = vid0("s1").prompt;
  check("45.1 only Alpha's chip left the text; each other chip keeps its own words", !text.includes("@[Alpha]") && text.includes("opens the door.") && /@\[Bravo\] waves from the porch/.test(text) && /@\[Charlie\] carries the lamp/.test(text) && /@\[Delta\] closes the gate/.test(text), text);
  check("45.1 the prompt node's text box shows Bravo, Charlie, Delta", !!pn && same(pn.chips, ["@[Bravo]", "@[Charlie]", "@[Delta]"]), pn?.chips);
  await shoot("02-top-chip-removed", "videoprompt");

  /* ---------- #45.2 remove a middle chip (Backspace in the text) ---------- */
  check("45.2 Backspace after Charlie's chip in the prompt's text box", await backspaceChip("videoprompt", "@[Charlie]"), null);
  await until(() => !Object.values(places("s1")).includes("ref:r3"));
  await sleep(600);
  check("45.2 the chips before and after it keep their places: Bravo 2, Delta 4", same(places("s1"), { 1: "ref:r2", 3: "ref:r4" }), places("s1"));
  pn = await promptNode("videoprompt");
  check("45.2 places 1 and 3 are shown empty", !!pn && same(emptyPlaces(pn), ["in-ref-0", "in-ref-2"]), pn);
  text = vid0("s1").prompt;
  check("45.2 the text keeps Bravo and Delta with their words; Charlie's words stay as prose", !text.includes("@[Charlie]") && /@\[Bravo\] waves from the porch/.test(text) && text.includes("carries the lamp.") && /@\[Delta\] closes the gate/.test(text), text);
  await shoot("03-middle-chip-removed", "videoprompt");

  /* ---------- #45.3 leave and come back ---------- */
  await closeGraph(); await openGraph("0100");
  pn = await promptNode("videoprompt");
  check("45.3 leaving and reopening the node view: same places, same empty places, same chips", same(places("s1"), { 1: "ref:r2", 3: "ref:r4" }) && !!pn && same(emptyPlaces(pn), ["in-ref-0", "in-ref-2"]) && same(pn.chips, ["@[Bravo]", "@[Delta]"]), { places: places("s1"), pn });
  await page.reload(); await sleep(2000); await open(); await openGraph("0100");
  pn = await promptNode("videoprompt");
  check("45.3 after the window is reloaded: same places, same empty places, same chips", same(places("s1"), { 1: "ref:r2", 3: "ref:r4" }) && !!pn && same(emptyPlaces(pn), ["in-ref-0", "in-ref-2"]) && same(pn.chips, ["@[Bravo]", "@[Delta]"]), { places: places("s1"), pn });

  /* ---------- #45.4 submit after the removals ---------- */
  let c = await generate("s1");
  let cites = c && citations(c, ["Bravo", "Delta"]);
  check("45.4 the vendor gets exactly Bravo's and Delta's images", !!c && same([...c.imageDims].sort(), [D.Bravo, D.Delta].sort()), c && { images: c.imageDims });
  check("45.4 each name the prompt cites is the image uploaded at that number", !!cites && cites.Bravo?.got === D.Bravo && cites.Delta?.got === D.Delta, { cites, prompt: c?.prompt });
  check("45.4 no chip reaches the vendor as a tag", !!c && !c.prompt.includes("@["), c?.prompt);
  const o1 = outputWired("s1");
  check("45.4 node-view generation does not wire Frame Output", o1.pipe === null && !o1.edge, o1);

  /* ---------- #46.1 the image generator straight into the video prompt ---------- */
  const refCount = read().references.length;
  let d = await drag("imagegen", "videoprompt");
  await until(() => (vid0("s1")?.refIds ?? []).includes("imagegen"));
  await sleep(600);
  pn = await promptNode("videoprompt");
  check("46.1 the page takes the wire", d.accepted, d);
  check("46.1 it goes after the last place (5); Bravo 2 and Delta 4 do not move", same(places("s1"), { 1: "ref:r2", 3: "ref:r4", 4: "imagegen" }), places("s1"));
  check("46.1 the chip appears in the prompt node at once", !!pn && same(pn.chips, ["@[Bravo]", "@[Delta]", "@[Image node frame]"]), pn?.chips);
  check("46.1 and is saved in the prompt, once", count(vid0("s1").prompt, "@[Image node frame]") === 1, vid0("s1").prompt);
  check("46.1 its wire is drawn into place 5, beside Bravo's and Delta's", same(await drawnPlaces(), { 1: "ref:r2", 3: "ref:r4", 4: "imagegen" }), await drawnPlaces());
  check("46.1 no reference was saved for it", read().references.length === refCount, read().references.length);
  await shoot("04-generator-chip", "videoprompt");

  c = await generate("s1");
  cites = c && citations(c, ["Bravo", "Delta", "Image node frame"]);
  check("46.2 Generate sends the generator's selected take with the two references", !!c && same([...c.imageDims].sort(), [D.Bravo, D.Delta, D.takeNew].sort()), c && { images: c.imageDims });
  check("46.2 the chip is cited as the image the take uploaded as", !!cites && cites["Image node frame"]?.got === D.takeNew && cites.Bravo?.got === D.Bravo && cites.Delta?.got === D.Delta, { cites, prompt: c?.prompt });
  check("46.2 no chip reaches the vendor as a tag", !!c && !c.prompt.includes("@["), c?.prompt);

  /* ---------- #46.3 another take selected on the generator ---------- */
  await page.evaluate((sel) => document.querySelector(`${sel} button[title="Older generation"]`)?.click(), nodeSel("imagegen"));
  await until(() => shotDoc("s1").graphImageGenIndex === 1);
  check("46.3 the image node's other take is selected", shotDoc("s1").graphImageGenIndex === 1, shotDoc("s1").graphImageGenIndex);
  pn = await promptNode("videoprompt");
  check("46.3 the chip still names the node (one chip)", !!pn && same(pn.chips, ["@[Bravo]", "@[Delta]", "@[Image node frame]"]), pn?.chips);
  c = await generate("s1");
  cites = c && citations(c, ["Image node frame"]);
  check("46.3 Generate sends the newly selected take, cited by the chip", !!cites && cites["Image node frame"]?.got === D.takeOld && !c.imageDims.includes(D.takeNew), { cites, images: c?.imageDims });

  /* ---------- #46.4 disconnect, reconnect, connect again ---------- */
  check("46.4 the generator's wire is selected and deleted", await deleteWire("e-imagegen-videoprompt-"), null);
  await until(() => !(vid0("s1")?.refIds ?? []).includes("imagegen"));
  await sleep(600);
  pn = await promptNode("videoprompt");
  check("46.4 disconnected: its chip and place go; Bravo 2 and Delta 4 stay", same(places("s1"), { 1: "ref:r2", 3: "ref:r4" }) && !!pn && same(pn.chips, ["@[Bravo]", "@[Delta]"]) && !vid0("s1").prompt.includes("Image node frame"), { places: places("s1"), chips: pn?.chips, prompt: vid0("s1").prompt });
  d = await drag("imagegen", "videoprompt");
  await until(() => (vid0("s1")?.refIds ?? []).includes("imagegen"));
  await sleep(600);
  check("46.4 reconnected: one wire after the last place, one chip", same(places("s1"), { 1: "ref:r2", 3: "ref:r4", 4: "imagegen" }) && count(vid0("s1").prompt, "@[Image node frame]") === 1, { places: places("s1"), prompt: vid0("s1").prompt });
  d = await drag("imagegen", "videoprompt");
  await sleep(800);
  pn = await promptNode("videoprompt");
  check("46.4 connecting it again adds no second wire or chip", same(places("s1"), { 1: "ref:r2", 3: "ref:r4", 4: "imagegen" }) && count(vid0("s1").prompt, "@[Image node frame]") === 1 && !!pn && same(pn.chips, ["@[Bravo]", "@[Delta]", "@[Image node frame]"]) && same(vid0("s1").refIds, ["imagegen"]), { places: places("s1"), chips: pn?.chips, refIds: vid0("s1").refIds });

  /* ---------- #46.5 the image generator into the Edit Image prompt (saved as a reference) ---------- */
  d = await drag("imagegen", "editprompt:edit0");
  await until(() => read().references.length > refCount && Object.keys(places("s1", "editprompt:edit0")).length > 0, 15000);
  await sleep(800);
  const saved = read().references.find((r) => !["r1", "r2", "r3", "r4"].includes(r.id));
  const editPn = await promptNode("editprompt:edit0");
  check("46.5 the take is saved as a reference and wired into the Edit Image prompt's first place", !!saved && same(places("s1", "editprompt:edit0"), { 0: `ref:${saved.id}` }), { saved, places: places("s1", "editprompt:edit0") });
  check("46.5 its chip appears in the Edit Image prompt at once, and is saved", !!saved && !!editPn && same(editPn.chips, [`@[${saved.name}]`]) && (edit0()?.prompt ?? "").includes(`@[${saved.name}]`), { chips: editPn?.chips, prompt: edit0()?.prompt });
  await shoot("05-edit-image-chip", "editprompt:edit0");

  /* ---------- #46.6 the storyboard's Generate video dialog, on a shot whose only reference is the generator ---------- */
  await closeGraph(); await openGraph("0200");
  d = await drag("imagegen", "videoprompt");
  await until(() => (vid0("s2")?.refIds ?? []).includes("imagegen"));
  await sleep(600);
  check("46.6 shot 0200: the generator wired into its video prompt gets its chip", (vid0("s2")?.prompt ?? "").includes("@[Image node frame]") && same(places("s2"), { 0: "imagegen" }), { prompt: vid0("s2")?.prompt, places: places("s2") });
  await closeGraph();
  await boardEval("0200", `b.querySelector(".prod-board-video").click(); return "ok";`);
  await page.locator(".prod-video-overlay").waitFor({ timeout: 10000 }); await sleep(900);
  await page.selectOption('.prod-video-overlay select[title="Video model"]', R).catch(() => {}); await sleep(600);
  const dlg = await page.evaluate(() => { const dd = document.querySelector(".prod-video-overlay"); const go = dd?.querySelector("button.prod-edit-go");
    return { chips: [...(dd?.querySelectorAll(".prompt-tag-chip") ?? [])].map((c) => c.dataset.tag), refusal: dd?.querySelector(".prod-video-refusal")?.textContent ?? null, goDisabled: go?.disabled ?? null, label: dd?.querySelector(".prod-video-frame-label")?.textContent ?? "" }; });
  check("46.6 the storyboard dialog shows the same chip, and does not refuse the frameless shot", same(dlg.chips, ["@[Image node frame]"]) && dlg.refusal === null && dlg.goDisabled === false, dlg);
  await page.screenshot({ path: path.join(outDir, "06-storyboard-dialog.png") });
  let before = callCount();
  await page.click(".prod-video-overlay button.prod-edit-go");
  check("46.6 the vendor is called from the storyboard dialog", await until(() => callCount() > before, 30000), callCount());
  await until(() => (vid0("s2")?.gens?.length ?? 0) > 0 && !shotDoc("s2").pendingVideoGen, 45000);
  c = callCount() > before ? call(callCount()) : null;
  if (c) showCall(c);
  cites = c && citations(c, ["Image node frame"]);
  check("46.6 it sends the generator's take, cited by the chip as that image", !!c && same(c.imageDims, [D.s2]) && cites["Image node frame"]?.got === D.s2 && !c.prompt.includes("@["), c && { images: c.imageDims, cites, prompt: c.prompt });

  /* ---------- restart: everything is still where it was ---------- */
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
  if (child.exitCode === null) child.kill();
  await sleep(1500);
  ({ page, exited } = await launch());
  await open(); await openGraph("0100");
  pn = await promptNode("videoprompt");
  check("restart: shot 0100's places, empty places and chips are as left", same(places("s1"), { 1: "ref:r2", 3: "ref:r4", 4: "imagegen" }) && !!pn && same(emptyPlaces(pn), ["in-ref-0", "in-ref-2"]) && same(pn.chips, ["@[Bravo]", "@[Delta]", "@[Image node frame]"]), { places: places("s1"), pn });
  const editAfter = await promptNode("editprompt:edit0");
  check("restart: the Edit Image prompt's chip and wire are as left", !!saved && same(places("s1", "editprompt:edit0"), { 0: `ref:${saved.id}` }) && !!editAfter && same(editAfter.chips, [`@[${saved.name}]`]), { places: places("s1", "editprompt:edit0"), chips: editAfter?.chips });
  await shoot("07-after-restart", "videoprompt");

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
