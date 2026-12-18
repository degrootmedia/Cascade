// Built-app check for three node-view features, in the real app (real layout, real pointer):
//   #35  nodes are colored by the media they output: image blue, video purple, the rest neutral,
//        and a wire is the color of the node it leaves;
//   #71  prompt nodes resize in width and height: the text rewraps and scrolls inside, the stored
//        prompt is untouched, the size is saved, comes back, and is one undo step per drag;
//   #72  Frame output has the magnifier the other media nodes have, opening the same large preview.
// No credits and no real account: a throwaway profile, project and temp folder; node.exe stands in
// for the Higgsfield CLI (it only answers the model list).
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "name", "version", "main": "main/index.js" } in _verify-build/package.json
//   node scripts/node-view-verify.mjs --app _verify-build --scale 1      (and again with --scale 1.5)
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", "9397"));
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) { console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`); process.exit(2); }
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-node-view-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-nodeview-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli"), appTemp = tmp("temp");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));

/* ---------- media ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (rel, color, text, size, video) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=24:d=2`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=40:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), path.join(folder, rel)]);
draw("references/alpha.png", "darkred", "ALPHA", "480x270", false);
draw("references/long.png", "darkgreen", "LONG", "480x270", false);
draw("references/clip.mp4", "navy", "REF CLIP", "640x360", true);
draw("boards/take-new.jpg", "teal", "TAKE NEW", "640x360", false);
draw("boards/take-old.jpg", "maroon", "TAKE OLD", "640x360", false);
draw("boards/edit.jpg", "olive", "EDIT", "640x360", false);
draw("boards/upscaled.jpg", "sienna", "UPSCALED", "640x360", false);
draw("boards/sheet.jpg", "gray", "SHEET", "640x640", false);
draw("boards/s3-new.jpg", "purple", "S3 NEW", "640x360", false);
draw("boards/s3-old.jpg", "darkorange", "S3 OLD", "640x360", false);
draw("videos/clip-a.mp4", "darkslateblue", "CLIP A", "640x360", true);
draw("videos/clip-edit.mp4", "indigo", "CLIP EDIT", "640x360", true);

/* ---------- the stand-in vendor: only the model list is asked for ---------- */
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_video", name: "Fake Video", type: "video" }, { job_type: "fake_image", name: "Fake Image", type: "image" }]));
else console.log(JSON.stringify({ job_type: process.argv[3] || "fake_video", parameters: [{ name: "prompt", type: "string", required: true }], medias: [{ roles: ["image_references"] }] }));`);
fs.writeFileSync(path.join(cwd, "generate"), `console.log("{}")`);

/* ---------- the project ---------- */
const now = new Date().toISOString();
const gen = (p) => ({ path: p, prompt: "", model: "m", at: now });
const LONG_NAME = "A very long reference name that keeps going to test how a chip wraps in a narrow prompt node";
const URL_RUN = "https://example.com/reference/boards/2026/harbour-dawn/a-very-long-unbroken-url-with-no-spaces-at-all-0123456789-abcdefghijklmnopqrstuvwxyz.png";
const PATH_RUN = "D:\\Projects\\Cascade\\references\\harbour\\final-final-v7\\an_extremely_long_unbroken_file_path_name_for_wrapping_checks.exr";
const VIDEO_PROMPT = `@[Alpha] walks through the old harbour at dawn, slow dolly in, soft golden light on the water and the gulls wheeling overhead.\n\nSecond paragraph: hold on the lamp,  two spaces here, then cut to @[Clip] for the motion, then @[${LONG_NAME}] for the look.\n\n${URL_RUN}\n${PATH_RUN}\nmodel-id:higgsfield-cli/fake_video_with_a_really_long_identifier_v12.5-turbo-preview`;
const FRAME_PROMPT = "A lighthouse keeper at the top of the stairs, storm light through the lantern room, wide shot.\n\nSecond paragraph of the frame prompt, long enough to wrap over several lines in a prompt node of the default width.";
const pos1 = {
  style: { x: 0, y: -420 }, composer: { x: 0, y: 0 }, "editprompt:edit0": { x: 0, y: 820 },
  imagegen: { x: 480, y: 0 }, "editgen:edit0": { x: 480, y: 820 },
  "ref:r1": { x: 860, y: 0 }, "ref:r2": { x: 860, y: 260 }, "ref:r3": { x: 860, y: 520 }, upscale: { x: 860, y: 820 }, cameraGrid: { x: 860, y: 1400 },
  videoprompt: { x: 1180, y: 0 }, editvideoprompt: { x: 1180, y: 1000 },
  // Room to the right of the video prompt: the check makes it much wider.
  videogen: { x: 2700, y: 0 }, editvideo: { x: 2700, y: 1000 }, tween: { x: 2700, y: 1600 },
  output: { x: 3100, y: 0 },
};
const shot1 = { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: FRAME_PROMPT, promptManual: true,
  graphLayout: { positions: pos1 },
  graphImageGens: [gen("boards/take-new.jpg"), gen("boards/take-old.jpg")], graphImageGenIndex: 0,
  graphEditNodes: [{ id: "edit0", prompt: "Make it dusk", source: { kind: "imagegen" }, gens: [gen("boards/edit.jpg")], genIndex: 0 }],
  graphVideoNodes: [
    { id: "vid0", prompt: VIDEO_PROMPT, source: { kind: "imagegen" }, gens: [gen("videos/clip-a.mp4")], genIndex: 0 },
    { id: "ev0", mode: "edit", prompt: "Recolor the sky", source: { kind: "video", nodeId: "vid0" }, gens: [gen("videos/clip-edit.mp4")], genIndex: 0 },
  ],
  graphTweenRefIds: ["imagegen", "r1"],
  graphUpscale: { source: { kind: "imagegen" }, gens: [gen("boards/upscaled.jpg")], genIndex: 0 },
  graphCameraGrid: { cols: 4, rows: 4, source: { kind: "imagegen" }, sheetPath: "boards/sheet.jpg" },
  graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0" };
const shot2 = { id: "s2", number: "0200", audio: "", visual: "Shot 0200", durationSec: 3, graphMigrated: true, prompt: "An empty shot", promptManual: true,
  graphLayout: { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, output: { x: 860, y: 0 } } } };
const shot3 = { id: "s3", number: "0300", audio: "", visual: "Shot 0300", durationSec: 3, graphMigrated: true, prompt: "The harbour at noon", promptManual: true,
  graphLayout: { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, output: { x: 860, y: 0 } } },
  graphImageGens: [gen("boards/s3-new.jpg"), gen("boards/s3-old.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen" };
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli", windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
const doc = path.join(userData, "productions", "nodeview.json");
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "nodeview", name: "Node view check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [shot1, shot2, shot3] }],
  references: [
    { id: "r1", name: "Alpha", imagePath: "references/alpha.png", shotIds: [] },
    { id: "r2", name: "Clip", media: "video", mediaPath: "references/clip.mp4", shotIds: [] },
    { id: "r3", name: LONG_NAME, imagePath: "references/long.png", shotIds: [] },
  ],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const read = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const shotDoc = (id) => read().scenes[0].shots.find((s) => s.id === id);
const vid0 = () => shotDoc("s1")?.graphVideoNodes?.find((n) => n.id === "vid0");
const savedSize = (node, shot = "s1") => shotDoc(shot)?.graphLayout?.sizes?.[node] ?? null;
const savedPos = (node, shot = "s1") => shotDoc(shot)?.graphLayout?.positions?.[node] ?? null;
/** Everything of a shot but its canvas layout: what a resize or a preview must never change. */
const withoutLayout = (id) => { const { graphLayout: _l, ...rest } = shotDoc(id); return JSON.stringify(rest); };
/** The fields of a shot (canvas layout aside) that differ from an earlier `withoutLayout` reading. */
const changedFields = (id, was) => { const a = JSON.parse(was), { graphLayout: _l, ...b } = shotDoc(id); return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])); };

const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(150); } return false; };
const near = (a, b, tol = 2) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= tol;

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

const IMAGE = "rgb(59, 130, 196)", VIDEO = "rgb(168, 85, 247)";
// The media bar is a 3px top border, a plain node's a 1px one; a scaled display snaps both to whole device pixels.
const thick = (n) => parseFloat(n.barW) >= 2.5, thin = (n) => parseFloat(n.barW) <= 1;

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
  const openGraph = async (num) => {
    await page.evaluate((num) => {
      const b = [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === num);
      b?.querySelector(".prod-board-nodes").click();
    }, num);
    await page.locator('.react-flow__node[data-id="output"]').waitFor({ timeout: 15000 });
    await sleep(2200);
  };
  const closeGraph = async () => { await page.evaluate(() => [...document.querySelectorAll(".prod-graph-overlay .prod-btn")].find((b) => b.textContent.trim() === "Close")?.click()); await sleep(900); };
  const nodeSel = (id) => `.react-flow__node[data-id="${id}"]`;

  /** What the canvas shows: zoom and pan. */
  const view = () => page.evaluate(() => {
    const t = document.querySelector(".react-flow__viewport")?.style.transform ?? "";
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(t);
    return m ? { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) } : null;
  });
  /** A node as it is drawn: its place and size in canvas units, its media color, and (prompt nodes) its text box. */
  const node = (id) => page.evaluate((sel) => {
    const w = document.querySelector(sel); if (!w) return null;
    const body = w.querySelector(".prod-graph-node");
    const cs = getComputedStyle(body);
    const tr = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(w.style.transform) ?? [];
    const r = w.getBoundingClientRect();
    const ed = w.querySelector(".prompt-content-editor");
    const out = {
      x: Number(tr[1]), y: Number(tr[2]), w: w.offsetWidth, h: w.offsetHeight, bodyW: body.offsetWidth, bodyH: body.offsetHeight,
      styleW: w.style.width, styleH: w.style.height, screen: { x: r.x, y: r.y, w: r.width, h: r.height },
      media: body.getAttribute("data-media"), border: cs.borderLeftColor, bar: cs.borderTopColor, barW: cs.borderTopWidth,
      title: body.querySelector(":scope > .prod-graph-node-title") ? getComputedStyle(body.querySelector(":scope > .prod-graph-node-title")).color : null,
      sized: body.classList.contains("sized"), selected: w.classList.contains("selected"),
    };
    if (ed) {
      const er = ed.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(ed);
      const tops = [...range.getClientRects()].filter((q) => q.width > 0).map((q) => q.top).sort((a, b) => a - b);
      let lines = 0, last = -1e9; for (const t of tops) { if (t - last > 6) { lines++; last = t; } }
      const chips = [...ed.querySelectorAll(".prompt-tag-chip")].map((c) => { const q = c.getBoundingClientRect(); return { tag: c.dataset.tag, left: q.left - er.left, right: er.right - q.right, w: q.width, h: q.height }; });
      // Every drawn piece of text and every chip, against the box's left and right edges.
      const pieces = [...range.getClientRects()].filter((q) => q.width > 0);
      out.editor = {
        text: ed.textContent, clientW: ed.clientWidth, scrollW: ed.scrollWidth, clientH: ed.clientHeight, scrollH: ed.scrollHeight, offsetW: ed.offsetWidth,
        lines, chips, spillRight: Math.max(0, ...pieces.map((q) => q.right - er.right)), spillLeft: Math.max(0, ...pieces.map((q) => er.left - q.left)),
        insideNode: er.left >= r.left - 0.5 && er.right <= r.right + 0.5 && er.top >= r.top - 0.5 && er.bottom <= r.bottom + 0.5,
        scrollbarW: ed.offsetWidth - ed.clientWidth - 2, overflowY: getComputedStyle(ed).overflowY, overflowX: getComputedStyle(ed).overflowX,
      };
      // The node's own parts stay inside it: title, labels, side boxes.
      out.partsInside = [...body.querySelectorAll(".prod-graph-node-title, .prod-prompt-box-label, textarea, .prod-graph-socket-label")].every((el) => { const q = el.getBoundingClientRect(); return q.width === 0 || (q.top >= r.top - 1 && q.bottom <= r.bottom + 1 && q.left >= r.left - 1 && q.right <= r.right + 1); });
    }
    // Sockets: on the node's left (inputs) or right (output) edge, inside its height.
    out.sockets = [...w.querySelectorAll(".react-flow__handle")].map((h) => { const q = h.getBoundingClientRect(); const cx = q.left + q.width / 2, cy = q.top + q.height / 2;
      return { id: h.dataset.handleid ?? "out", source: h.classList.contains("source"), dx: h.classList.contains("source") ? cx - r.right : cx - r.left, inY: cy >= r.top && cy <= r.bottom, cx, cy }; });
    return out;
  }, nodeSel(id));
  /** The wires drawn into or out of a node: stroke, and how far each end is from the socket it belongs to. */
  const wires = (id) => page.evaluate((id) => {
    const out = [];
    for (const g of document.querySelectorAll(".react-flow__edge")) {
      const eid = g.getAttribute("data-id") ?? (g.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "");
      const p = g.querySelector("path.react-flow__edge-path") ?? g.querySelector("path"); if (!p) continue;
      const m = p.getScreenCTM(), len = p.getTotalLength();
      const at = (l) => { const pt = p.getPointAtLength(l); return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f }; };
      out.push({ id: eid, stroke: getComputedStyle(p).stroke, a: at(0), b: at(len) });
    }
    return out.filter((e) => e.id.includes(id));
  }, id);
  /** The canvas on screen, and the spots of it where nothing but empty canvas is under the pointer. */
  const canvas = () => page.evaluate(() => {
    const r = document.querySelector(".prod-graph-canvas .react-flow").getBoundingClientRect();
    const free = [];
    for (let fy = 0.06; fy < 1; fy += 0.08) for (let fx = 0.04; fx < 1; fx += 0.06) {
      const x = r.x + r.width * fx, y = r.y + r.height * fy;
      if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) free.push({ x, y });
    }
    return { x: r.x, y: r.y, w: r.width, h: r.height, iw: innerWidth, ih: innerHeight, free };
  });
  /** Pan the canvas by (dx, dy) screen pixels, the way a user does: a middle-button drag on empty canvas. */
  const panBy = async (dx, dy) => {
    for (let i = 0; i < 14 && (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5); i++) {
      const c = await canvas();
      const sx = Math.max(-c.w * 0.7, Math.min(c.w * 0.7, dx)), sy = Math.max(-c.h * 0.7, Math.min(c.h * 0.7, dy));
      // An empty spot whose drag ends inside the window.
      const from = c.free.find((p) => p.x + sx > 4 && p.x + sx < c.iw - 4 && p.y + sy > 4 && p.y + sy < c.ih - 4) ?? c.free[0];
      if (!from) throw new Error("no empty canvas to pan from");
      const was = await view();
      await page.mouse.move(from.x, from.y); await page.mouse.down({ button: "middle" });
      await page.mouse.move(from.x + sx, from.y + sy, { steps: 6 }); await page.mouse.up({ button: "middle" });
      await sleep(200);
      const now = await view();
      if (now.x === was.x && now.y === was.y) throw new Error("the canvas did not pan");
      dx -= now.x - was.x; dy -= now.y - was.y;
    }
    await sleep(150);
  };
  /** Pan so a node's upper-left corner sits near the canvas's (room around it for its edges and grips). */
  const bring = async (id, ox = 70, oy = 50) => { const n = await node(id), c = await canvas(); await panBy(c.x + ox - n.screen.x, c.y + oy - n.screen.y); };
  const zoomTo = async (target, id) => {
    for (let i = 0; i < 14; i++) {
      const v = await view(); if (!v || Math.abs(v.zoom - target) < 0.01) break;
      const c = await canvas(); const p = c.free[Math.floor(c.free.length / 2)];
      if (!p) { await bring(id, 300, 250); continue; }
      await page.mouse.move(p.x, p.y);
      await page.mouse.wheel(0, -Math.max(-240, Math.min(240, Math.log2(target / v.zoom) / 0.002)));
      await sleep(350);
    }
    await sleep(400);
    await bring(id);
    return (await view())?.zoom;
  };
  const ctl = (id, where) => `${nodeSel(id)} > .react-flow__resize-control${where}`;
  /** A point on a resize control, as fractions of its box, panned into the canvas (with room for a drag of
   *  (dx, dy) to end inside the window), and what the pointer would hit there. */
  const grab = async (sel, fx = 0.5, fy = 0.5, dx = 0, dy = 0) => {
    const at = async () => { const b = await page.locator(sel).first().boundingBox(); if (!b) throw new Error(`not on screen: ${sel}`); return { x: b.x + b.width * fx, y: b.y + b.height * fy, box: b }; };
    let p = await at();
    const c = await canvas();
    const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
    const tx = clamp(p.x, Math.max(c.x + 30, 6 - dx), Math.min(c.x + c.w - 30, c.iw - 6 - dx)), ty = clamp(p.y, Math.max(c.y + 30, 6 - dy), Math.min(c.y + c.h - 30, c.ih - 6 - dy));
    if (Math.abs(tx - p.x) > 1 || Math.abs(ty - p.y) > 1) { await panBy(tx - p.x, ty - p.y); p = await at(); }
    const hit = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return el ? { resize: el.classList.contains("react-flow__resize-control"), cls: String(el.className).slice(0, 90) } : null; }, { x: p.x, y: p.y });
    return { ...p, hit };
  };
  /** Press on a resize control and drag by (dx, dy) screen pixels; `pauseMs` holds still half-way.
   *  Returns what was grabbed and the canvas's zoom and pan just before and just after the drag. */
  const dragCtl = async (sel, dx, dy, { fx = 0.5, fy = 0.5, pauseMs = 0 } = {}) => {
    const g = await grab(sel, fx, fy, dx, dy);
    const viewBefore = JSON.stringify(await view());
    await page.mouse.move(g.x, g.y); await sleep(150); await page.mouse.down();
    await page.mouse.move(g.x + dx / 2, g.y + dy / 2, { steps: 8 });
    if (pauseMs) await sleep(pauseMs);
    await page.mouse.move(g.x + dx, g.y + dy, { steps: 8 }); await sleep(120);
    await page.mouse.up(); await sleep(900);
    return { ...g, still: JSON.stringify(await view()) === viewBefore };
  };
  const shoot = async (name, nodeId) => {
    if (nodeId) await bring(nodeId);
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    if (!nodeId) return;
    const b = await page.locator(nodeSel(nodeId)).boundingBox();
    if (!b) { problems.push(`node shot: ${nodeId} not on screen`); return; }
    const cdp = await page.context().newCDPSession(page);
    const pad = 10;
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad, scale: 2 } });
    fs.writeFileSync(path.join(outDir, `${name}-node.png`), Buffer.from(data, "base64"));
    await cdp.detach();
  };
  /** Click empty canvas: deselects, and takes the keyboard focus out of any text box. */
  const paneClick = async () => { const c = await canvas(); const p = c.free[0]; if (!p) throw new Error("no empty canvas to click"); await page.mouse.click(p.x, p.y); await sleep(300); };
  const ZOOM = "button.prod-graph-ref-zoom.prod-graph-gen-zoom";
  /** A node's magnifier: where it sits in the node's media, and how it is drawn. */
  const magnifier = (id) => page.evaluate(({ sel, ZOOM }) => {
    const w = document.querySelector(sel); const b = w?.querySelector(ZOOM); if (!b) return null;
    const host = b.parentElement.getBoundingClientRect(), q = b.getBoundingClientRect(), r = w.getBoundingClientRect(), cs = getComputedStyle(b);
    const z = Number(/scale\(([-\d.]+)\)/.exec(document.querySelector(".react-flow__viewport").style.transform)?.[1] ?? 1);
    const title = w.querySelector(".prod-graph-node-title")?.getBoundingClientRect();
    const hit = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
    return {
      count: w.querySelectorAll(ZOOM).length, title: b.getAttribute("title"), html: b.outerHTML,
      insetX: (q.left - host.left) / z, insetY: (q.top - host.top) / z, w: q.width / z, h: q.height / z,
      cursor: cs.cursor, border: cs.borderTopColor, color: cs.color, radius: cs.borderTopLeftRadius, bg: cs.backgroundColor,
      insideNode: q.left >= r.left && q.right <= r.right && q.top >= r.top && q.bottom <= r.bottom,
      clearOfTitle: !title || q.top >= title.bottom - 0.5, clearOfSockets: [...w.querySelectorAll(".react-flow__handle")].every((h) => { const s = h.getBoundingClientRect(); return s.right < q.left || s.left > q.right || s.bottom < q.top || s.top > q.bottom; }),
      reachable: hit === b || b.contains(hit),
    };
  }, { sel: nodeSel(id), ZOOM });
  const lightbox = () => page.evaluate(() => {
    const box = document.querySelector(".prod-ref-lightbox.prod-graph-lightbox"); if (!box) return null;
    const v = box.querySelector("video"); const imgs = [...box.querySelectorAll("img:not(.cascade-icon)")].map((i) => decodeURIComponent(i.getAttribute("src") ?? ""));
    return { video: v ? { src: decodeURIComponent(v.getAttribute("src") ?? ""), controls: v.controls } : null, imgs, name: box.querySelector("figcaption")?.textContent ?? "" };
  });
  const closeLightbox = async () => { await page.evaluate(() => document.querySelector(".prod-graph-lightbox .media-lightbox-close")?.click()); await sleep(400); };

  await open(); await openGraph("0100");

  /* =====================  #35  media colors  ===================== */
  const ids = await page.evaluate(() => [...document.querySelectorAll(".react-flow__node")].map((n) => n.getAttribute("data-id")));
  console.log(`      nodes on the canvas: ${ids.join(", ")}`);
  await shoot("35-01-all-nodes");
  const IMAGE_NODES = ["imagegen", "editgen:edit0", "upscale", "cameraGrid", "ref:r1", "ref:r3"];
  const VIDEO_NODES = ["videogen", "editvideo", "tween", "ref:r2"];
  const NEUTRAL_NODES = ["composer", "videoprompt", "editprompt:edit0", "editvideoprompt", "style"];
  const seen = {};
  for (const id of [...IMAGE_NODES, ...VIDEO_NODES, ...NEUTRAL_NODES, "output"]) seen[id] = await node(id);
  const neutralBorder = seen.style?.border;
  check("35.1 every image node (image, edit image, upscale, camera grid, picture references) is blue: border, top bar, data-media",
    IMAGE_NODES.every((id) => seen[id]?.media === "image" && seen[id].border === IMAGE && seen[id].bar === IMAGE && thick(seen[id])), Object.fromEntries(IMAGE_NODES.map((id) => [id, seen[id] && [seen[id].media, seen[id].border, seen[id].barW]])));
  check("35.1 every video node (video, edit video, in-betweener, video reference) is purple: border, top bar, data-media",
    VIDEO_NODES.every((id) => seen[id]?.media === "video" && seen[id].border === VIDEO && seen[id].bar === VIDEO && thick(seen[id])), Object.fromEntries(VIDEO_NODES.map((id) => [id, seen[id] && [seen[id].media, seen[id].border, seen[id].barW]])));
  check("35.1 text nodes (every prompt node, Style) stay neutral: the default border, no data-media",
    !!neutralBorder && neutralBorder !== IMAGE && neutralBorder !== VIDEO && NEUTRAL_NODES.every((id) => seen[id] && seen[id].media === null && seen[id].border === neutralBorder && thin(seen[id])), Object.fromEntries(NEUTRAL_NODES.map((id) => [id, seen[id] && [seen[id].media, seen[id].border, seen[id].barW]])));
  check("35.1 a colored node's title is tinted with its color; a neutral node's is the default", seen.imagegen?.title !== seen.composer?.title && seen.videogen?.title !== seen.composer?.title && seen.imagegen?.title !== seen.videogen?.title, { image: seen.imagegen?.title, video: seen.videogen?.title, neutral: seen.composer?.title });
  check("35.2 Frame output with a video piped in is purple", seen.output?.media === "video" && seen.output.border === VIDEO, seen.output && [seen.output.media, seen.output.border]);
  // Wires: the color of the node they leave.
  const all = await wires("");
  const strokeFrom = (prefix) => [...new Set(all.filter((e) => e.id.startsWith(prefix)).map((e) => e.stroke))];
  console.log(`      wires drawn: ${all.map((e) => e.id).join(", ")}`);
  const edges = shotDoc("s1").graph?.edges ?? [];
  const byFrom = (from) => edges.filter((e) => e.from.node === from).map((e) => all.find((w) => w.id === e.id)?.stroke).filter(Boolean);
  check("35.3 wires leaving image nodes are the image nodes' blue", ["imagegen", "ref:r1"].every((n) => byFrom(n).length > 0 && byFrom(n).every((s) => s === IMAGE)), { imagegen: byFrom("imagegen"), r1: byFrom("ref:r1") });
  check("35.3 wires leaving video nodes are the video nodes' purple", ["videogen", "ref:r2"].every((n) => byFrom(n).length > 0 && byFrom(n).every((s) => s === VIDEO)), { videogen: byFrom("videogen"), r2: byFrom("ref:r2") });
  check("35.3 wires leaving text nodes are neither", ["composer", "videoprompt"].every((n) => byFrom(n).length > 0 && byFrom(n).every((s) => s !== IMAGE && s !== VIDEO)), { composer: byFrom("composer"), videoprompt: byFrom("videoprompt"), any: strokeFrom("e-") });
  for (const id of ["imagegen", "videogen", "output", "ref:r1", "ref:r2", "composer"]) await shoot(`35-02-${id.replace(/[:]/g, "-")}`, id).catch(() => {});
  // A selected node keeps its media bar under the selection ring.
  { await bring("imagegen"); const n = await node("imagegen"); await page.mouse.click(n.screen.x + n.screen.w / 2, n.screen.y + 6 * (n.screen.h / n.h)); await sleep(400);
    const sel = await node("imagegen");
    check("35.4 a selected image node keeps its blue top bar (the selection ring is the accent)", sel.selected && sel.bar === IMAGE, sel && [sel.selected, sel.bar, sel.border]);
    await paneClick(); }

  /* =====================  #71  resizable prompt nodes  ===================== */
  const P = "videoprompt";
  let z = await zoomTo(1, P);
  console.log(`      zoom ${z}`);
  const base = await node(P);
  // The app pins the wired source frame's chip at the head of a video prompt when the graph opens (as before this work).
  const SAVED = vid0().prompt;
  check("71.0 the saved prompt is the fixture's, character for character (after the app's own pinned source chip)", SAVED === `@[source]

${VIDEO_PROMPT}`, SAVED);
  check("71.0 an unsized prompt node is its default size: 360 wide, as tall as its content, no saved size", base.w === 360 && !base.sized && base.styleW === "" && base.styleH === "" && savedSize(P) === null, { w: base.w, sized: base.sized, saved: savedSize(P) });
  check("71.0 its text is on screen in full and wraps inside the box", base.editor.spillRight <= 0.5 && base.editor.scrollW <= base.editor.clientW && base.editor.text.includes(URL_RUN), base.editor);
  // The controls: the bottom-right grip always shows; the others show on hover.
  const opacity = (where) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, ctl(P, where));
  await paneClick();
  const idle = { grip: await opacity(".handle.bottom.right"), corner: await opacity(".handle.top.left"), edge: await opacity(".line.right") };
  await page.mouse.move(base.screen.x + base.screen.w / 2, base.screen.y + 8); await sleep(400);
  const hover = { grip: await opacity(".handle.bottom.right"), corner: await opacity(".handle.top.left"), edge: await opacity(".line.right") };
  check("71.1 the corner grip always shows (dimmed until the node is hovered); the other corners and the edges show on hover", idle.grip === "0.5" &&idle.corner === "0" && idle.edge === "0" && hover.grip === "1" && hover.corner === "1" && hover.edge === "1", { idle, hover });
  /** The resize controls a node offers (those drawn), and whether it has a delete × on its upper-right corner. */
  const offered = (id) => page.evaluate((sel) => { const on = (q) => [...document.querySelectorAll(`${sel} > .react-flow__resize-control${q}`)].filter((el) => getComputedStyle(el).display !== "none");
    return { lines: on(".line").length, corners: on(".handle").map((el) => ["top", "bottom"].find((c) => el.classList.contains(c)) + "-" + ["left", "right"].find((c) => el.classList.contains(c))).sort().join(" "), del: !!document.querySelector(`${sel} .prod-graph-node-del`) }; }, nodeSel(id));
  const offP = await offered(P), offC = await offered("composer");
  check("71.1 four edges can be dragged, and every corner that is free: all four on the frame prompt", offC.lines === 4 && !offC.del && offC.corners === "bottom-left bottom-right top-left top-right", offC);
  // A video prompt has its delete × on the upper-right corner: that corner is the ×'s alone, no handle hides under it.
  check("71.1 a prompt node with a delete × on its upper-right corner offers the four edges and the other three corners", offP.lines === 4 && offP.del && offP.corners === "bottom-left bottom-right top-left", offP);
  const del = await page.evaluate((sel) => { const b = document.querySelector(`${sel} .prod-graph-node-del`); if (!b) return null; const q = b.getBoundingClientRect(); return { on: document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2) === b }; }, nodeSel(P));
  check("71.1 a press on that corner lands on the ×, as before", del?.on === true, del);
  await shoot("71-01-default", P);

  // ---- wider, by the right edge (one dimension) ----
  const before = { doc: withoutLayout("s1"), others: { videogen: savedPos("videogen"), output: savedPos("output") } };
  let g = await dragCtl(ctl(P, ".line.right"), 180, 0, { fy: 0.22 });
  let n = await node(P);
  check("71.2 the right edge is what the pointer grabs", g.hit?.resize === true, g.hit);
  check("71.2 dragging the right edge 180px makes the node 180px wider, its height held", near(n.w, base.w + 180) && near(n.h, base.h, 3) && n.sized, { w: n.w, h: n.h, base: [base.w, base.h] });
  check("71.2 the node did not move, the canvas did not pan", near(n.x, base.x, 0.5) && near(n.y, base.y, 0.5) && g.still, { n: [n.x, n.y], base: [base.x, base.y], still: g.still });
  check("71.2 the text rewrapped to the wider box: fewer lines, nothing clipped or spilling", n.editor.lines < base.editor.lines && n.editor.spillRight <= 0.5 && n.editor.scrollW <= n.editor.clientW && n.editor.clientW > base.editor.clientW + 150, { lines: [base.editor.lines, n.editor.lines], spill: n.editor.spillRight, w: [n.editor.clientW, n.editor.scrollW] });
  check("71.2 the text is the same text, and no text was selected by the drag", n.editor.text === base.editor.text && (await page.evaluate(() => window.getSelection().toString())) === "", null);
  await until(() => savedSize(P)?.width === n.w);
  check("71.2 the size is saved for this node only", savedSize(P)?.width === n.w && savedSize(P)?.height === n.h && savedSize("composer") === null && savedSize("editprompt:edit0") === null, shotDoc("s1").graphLayout.sizes);
  check("71.2 nothing but the layout changed in the saved shot: prompt, wiring, takes, output", withoutLayout("s1") === before.doc && vid0().prompt === SAVED, changedFields("s1", before.doc));
  await shoot("71-02-wider", P);
  const wide = n;

  // ---- narrower, by the left edge (the node's right side stays put) ----
  g = await dragCtl(ctl(P, ".line.left"), 230, 0, { fy: 0.97 });
  n = await node(P);
  check("71.3 the left edge is what the pointer grabs (clear of the sockets on it)", g.hit?.resize === true, g.hit);
  check("71.3 dragging the left edge in makes the node narrower, its right edge where it was", near(n.w, wide.w - 230) && near(n.x + n.w, wide.x + wide.w, 1), { w: n.w, right: n.x + n.w, was: wide.x + wide.w });
  check("71.3 the text rewrapped to the narrower box: more lines, nothing clipped or spilling", n.editor.lines > wide.editor.lines && n.editor.spillRight <= 0.5 && n.editor.scrollW <= n.editor.clientW, { lines: [wide.editor.lines, n.editor.lines], spill: n.editor.spillRight, w: [n.editor.clientW, n.editor.scrollW] });
  check("71.3 the taller text scrolls inside the box; the box stays inside the node", n.editor.scrollH > n.editor.clientH && n.editor.overflowY === "auto" && n.editor.insideNode && n.partsInside, n.editor);
  check("71.3 the scrollbar is the text box's own (inside its border, clear of sockets and controls)", n.editor.scrollbarW > 0 && n.editor.insideNode, n.editor.scrollbarW);
  await shoot("71-03-narrower", P);

  // ---- taller and shorter, by the bottom edge ----
  const narrow = n;
  g = await dragCtl(ctl(P, ".line.bottom"), 0, 220, { fx: 0.3 });
  n = await node(P);
  check("71.4 dragging the bottom edge down 220px makes the node 220px taller, its width held", g.hit?.resize === true && near(n.h, narrow.h + 220) && near(n.w, narrow.w, 0.5), { h: n.h, was: narrow.h });
  check("71.4 taller shows more lines of the same wrapping", near(n.editor.clientH, narrow.editor.clientH + 220, 3) && n.editor.lines === narrow.editor.lines, { clientH: [narrow.editor.clientH, n.editor.clientH], lines: [narrow.editor.lines, n.editor.lines] });
  await shoot("71-04-taller", P);
  const tall = n;
  g = await dragCtl(ctl(P, ".line.bottom"), 0, -300, { fx: 0.3 });
  n = await node(P);
  check("71.4 dragging it up makes the node shorter; the text scrolls inside", n.h < tall.h - 200 && n.editor.scrollH > n.editor.clientH && n.editor.insideNode && n.partsInside, { h: n.h, was: tall.h, editor: n.editor });
  // Scroll the text box to its end: the last line is reachable.
  const scrolled = await page.evaluate((sel) => { const ed = document.querySelector(`${sel} .prompt-content-editor`); ed.scrollTop = ed.scrollHeight; const end = ed.scrollTop + ed.clientHeight >= ed.scrollHeight - 1; const top = ed.scrollTop; ed.scrollTop = 0; return { end, top }; }, nodeSel(P));
  check("71.4 the text box scrolls to its last line", scrolled.end && scrolled.top > 0, scrolled);
  await shoot("71-05-shorter-scrolls", P);

  // ---- the corner: both dimensions, down to the minimum ----
  // Keep dragging the corner in until the node stops getting smaller.
  for (let i = 0, last = null; i < 10; i++) {
    g = await dragCtl(ctl(P, ".handle.bottom.right"), -230, -230);
    n = await node(P);
    if (last && last.w === n.w && last.h === n.h) break;
    last = n;
  }
  const chrome = n.bodyH - n.editor.clientH;
  check("71.5 the corner grip is what the pointer grabs, and changes both dimensions", g.hit?.resize === true && n.w < narrow.w && n.h < tall.h, g.hit);
  check("71.5 the node stops at its minimum: 300 wide, 240 tall (or its parts plus a 64px text box, when that is more)", n.w === 300 && n.h === Math.max(240, Math.round(chrome - 2 + 64)) && n.editor.clientH + 2 >= 64, { w: n.w, h: n.h, editorH: n.editor.clientH, chrome });
  check("71.5 at the minimum the long URL, the path and the model id wrap inside the box", n.editor.spillRight <= 0.5 && n.editor.spillLeft <= 0.5 && n.editor.scrollW <= n.editor.clientW && n.editor.overflowX === "hidden", n.editor);
  const longChip = n.editor.chips.find((c) => c.tag === `@[${LONG_NAME}]`);
  check("71.5 the long reference chip wraps inside itself and stays in the box; the short ones stay whole", !!longChip && longChip.right >= -0.5 && longChip.left >= -0.5 && longChip.h > n.editor.chips.find((c) => c.tag === "@[Alpha]").h * 1.6, n.editor.chips);
  check("71.5 at the minimum: text unchanged, parts inside the node, sockets on its edges", n.editor.text === base.editor.text && n.partsInside && n.sockets.every((s) => Math.abs(s.dx) <= 1.5 && s.inY), n.sockets);
  await shoot("71-06-minimum", P);
  const ownWires = new Set(edges.filter((e) => e.from.node === P || e.to.node === P).map((e) => e.id));
  const wiresAt = async (label) => { const nn = await node(P); const ws = (await wires("")).filter((e) => ownWires.has(e.id)); const bad = ws.filter((e) => !nn.sockets.some((s) => Math.hypot(s.cx - e.b.x, s.cy - e.b.y) <= 10 || Math.hypot(s.cx - e.a.x, s.cy - e.a.y) <= 10));
    check(`71.6 at the ${label} size every wire of the node ends on one of its sockets (${ws.length} wires)`, ws.length >= 4 && bad.length === 0, bad); };
  await wiresAt("minimum");

  // ---- large, by the top-left corner (moves the node's corner, keeps the opposite one) ----
  const min = n;
  g = await dragCtl(ctl(P, ".handle.bottom.right"), 420, 380);
  n = await node(P);
  check("71.6 the corner grip grows the node in both dimensions at once", near(n.w, min.w + 420) && near(n.h, min.h + 380), { w: n.w, h: n.h });
  check("71.6 at a large size: text unchanged, nothing spilling, sockets on its edges, parts inside", n.editor.text === base.editor.text && n.editor.spillRight <= 0.5 && n.partsInside && n.sockets.every((s) => Math.abs(s.dx) <= 1.5 && s.inY), n.sockets);
  await wiresAt("large");
  await shoot("71-07-large", P);
  // The node's own controls still work at this size: its text box takes the caret and typing.
  const big = n;
  await page.evaluate((sel) => { const ed = document.querySelector(`${sel} .prompt-content-editor`); ed.focus(); const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }, nodeSel(P));
  await page.keyboard.type(" Typed after resizing."); await sleep(300);
  await page.evaluate(() => document.activeElement?.blur?.());
  const PROMPT_NOW = `${SAVED} Typed after resizing.`;
  await until(() => vid0().prompt === PROMPT_NOW);
  n = await node(P);
  check("71.7 typing in the resized node adds exactly the typed words to the saved prompt", vid0().prompt === PROMPT_NOW, vid0().prompt);
  check("71.7 and the node keeps the size it was given (it neither grows nor shrinks with the text)", n.w === big.w && n.h === big.h && savedSize(P).width === big.w && savedSize(P).height === big.h, { n: [n.w, n.h], saved: savedSize(P) });

  // ---- one undo step per drag ----
  await paneClick();
  const sizeA = savedSize(P);
  g = await dragCtl(ctl(P, ".handle.bottom.right"), -160, -120, { pauseMs: 1600 });
  n = await node(P);
  const sizeB = savedSize(P);
  check("71.8 a slow drag (held still 1.6 s half-way) ends at the new size", near(n.w, big.w - 160) && near(n.h, big.h - 120) && sizeB.width === n.w && sizeB.height === n.h, { n: [n.w, n.h], sizeB });
  await paneClick();
  await page.keyboard.press("Control+z");
  await until(() => savedSize(P)?.width === sizeA.width && savedSize(P)?.height === sizeA.height, 6000);
  await sleep(600);
  n = await node(P);
  check("71.8 one Undo returns the node to the size before the drag — not to a half-way size", savedSize(P)?.width === sizeA.width && savedSize(P)?.height === sizeA.height && n.w === sizeA.width && n.h === sizeA.height, { saved: savedSize(P), n: [n.w, n.h], sizeA });
  check("71.8 Undo of a resize leaves the prompt alone", vid0().prompt === PROMPT_NOW, vid0().prompt);
  await page.keyboard.press("Control+Shift+z");
  await until(() => savedSize(P)?.width === sizeB.width && savedSize(P)?.height === sizeB.height, 6000);
  await sleep(600);
  n = await node(P);
  check("71.8 Redo applies the new size again", savedSize(P)?.width === sizeB.width && n.w === sizeB.width && n.h === sizeB.height, { saved: savedSize(P), n: [n.w, n.h], sizeB });

  // ---- other zoom levels ----
  for (const target of [0.5, 1.5]) {
    z = await zoomTo(target, P);
    const at = await node(P);
    const grip = await grab(ctl(P, ".handle.bottom.right"));
    g = await dragCtl(ctl(P, ".handle.bottom.right"), 90, 60);
    n = await node(P);
    // The grip never gets smaller than its 11px on screen (zoomed in, it grows with the node — as on the other resizable nodes).
    check(`71.9 at zoom ${z.toFixed(2)}: the corner grip is ${grip.box.width.toFixed(1)}px on screen and is what the pointer grabs`, g.hit?.resize === true && near(grip.box.width, 11 * Math.max(1, z), 0.6), { box: grip.box, hit: g.hit });
    check(`71.9 at zoom ${z.toFixed(2)}: a 90x60px drag resizes by 90x60 screen pixels (${(90 / z).toFixed(0)}x${(60 / z).toFixed(0)} canvas units)`, near(n.w, at.w + 90 / z, 3) && near(n.h, at.h + 60 / z, 3), { n: [n.w, n.h], at: [at.w, at.h] });
    check(`71.9 at zoom ${z.toFixed(2)}: the node did not move and the canvas did not pan or zoom`, near(n.x, at.x, 0.5) && near(n.y, at.y, 0.5) && g.still, { n: [n.x, n.y], at: [at.x, at.y], still: g.still });
    check(`71.9 at zoom ${z.toFixed(2)}: text unchanged, wrapped inside the box`, n.editor.text === at.editor.text && n.editor.spillRight <= 0.5 * z + 0.5, n.editor.spillRight);
    await shoot(`71-08-zoom-${String(z.toFixed(2)).replace(".", "_")}`, P);
  }
  z = await zoomTo(1, P);
  n = await node(P);
  await until(() => savedSize(P)?.width === n.w && savedSize(P)?.height === n.h);
  const finalSize = savedSize(P);

  // ---- a second prompt node keeps its own size ----
  z = await zoomTo(0.6, "composer");
  const comp0 = await node("composer");
  await dragCtl(ctl("composer", ".handle.bottom.right"), 80, 60);
  const comp1 = await node("composer");
  await until(() => savedSize("composer") !== null);
  check("71.10 the frame prompt node resizes too, and each prompt node keeps its own size", comp1.w > comp0.w && comp1.h > comp0.h && savedSize("composer")?.width === comp1.w && savedSize(P)?.width === finalSize.width && savedSize("editprompt:edit0") === null, shotDoc("s1").graphLayout.sizes);
  check("71.10 the frame prompt is unchanged by its resize", shotDoc("s1").prompt === FRAME_PROMPT, shotDoc("s1").prompt);
  const compSize = savedSize("composer");
  check("71.10 the other shot fields are as they were before any resize (but for the typed words)", withoutLayout("s1").replace(" Typed after resizing.", "") === before.doc, changedFields("s1", before.doc));
  check("71.10 no other node moved", JSON.stringify(savedPos("videogen")) === JSON.stringify(before.others.videogen) && JSON.stringify(savedPos("output")) === JSON.stringify(before.others.output), [savedPos("videogen"), savedPos("output")]);

  // ---- the fallback: the node grows rather than spill if its parts need more than its height ----
  const squeezed = await page.evaluate((sel) => { const w = document.querySelector(sel), body = w.querySelector(".prod-graph-node"), ed = w.querySelector(".prompt-content-editor"); const keep = w.style.height;
    w.style.height = "120px"; const r = { wrapper: w.offsetHeight, body: body.offsetHeight, editor: ed.clientHeight, chrome: body.offsetHeight - ed.offsetHeight }; w.style.height = keep; return r; }, nodeSel(P));
  check("71.11 given less height than its parts need, the node keeps them and a 64px text box instead of spilling", squeezed.wrapper === 120 && squeezed.body > 120 && near(squeezed.editor + 2, 64, 3), squeezed);

  // ---- leave and come back; reload; restart ----
  await closeGraph(); await openGraph("0100");
  n = await node(P);
  const c1 = await node("composer"), e1 = await node("editprompt:edit0");
  check("71.12 leaving and returning to the node view: both sizes are as chosen, the unsized node is default", n.w === finalSize.width && n.h === finalSize.height && n.sized && c1.w === compSize.width && c1.h === compSize.height && e1.w === 360 && !e1.sized && e1.styleH === "", { P: [n.w, n.h], finalSize, composer: [c1.w, c1.h], compSize, edit: [e1.w, e1.sized] });
  await page.reload(); await sleep(2000); await open(); await openGraph("0100");
  n = await node(P);
  check("71.12 after the window is reloaded: the same sizes, the same prompt", n.w === finalSize.width && n.h === finalSize.height && (await node("composer")).w === compSize.width && vid0().prompt === PROMPT_NOW, { P: [n.w, n.h], finalSize });
  check("71.12 opening the graph saved no size for the node nobody sized", savedSize("editprompt:edit0") === null && savedSize("editvideoprompt") === null, shotDoc("s1").graphLayout.sizes);

  /* =====================  #72  Frame output's magnifier  ===================== */
  z = await zoomTo(1, "output");
  const mOut = await magnifier("output"), mVid = await magnifier("videogen"), mImg = await magnifier("imagegen"), mRef = await magnifier("ref:r1");
  check("72.1 Frame output showing a video has one magnifier", mOut?.count === 1 && mOut.title === "View larger", mOut);
  check("72.1 it is the same control as the image, video and reference nodes': same markup", !!mOut && mOut.html === mVid?.html && mOut.html === mImg?.html && mOut.html === mRef?.html, { out: mOut?.html, vid: mVid?.html });
  const look = (m) => m && JSON.stringify([m.w.toFixed(1), m.h.toFixed(1), m.cursor, m.border, m.color, m.radius, m.bg, m.insetX.toFixed(1), m.insetY.toFixed(1)]);
  check("72.1 same size, cursor, colors, radius and 6px inset from the media's upper-left corner as the video node's", look(mOut) === look(mVid) && near(mOut.insetX, 6, 0.6) && near(mOut.insetY, 6, 0.6) && near(mOut.w, 22, 0.3) &&mOut.cursor === "zoom-in", { out: look(mOut), vid: look(mVid), img: look(mImg) });
  const clickZoom = async (id) => { const b = await page.locator(`${nodeSel(id)} ${ZOOM}`).boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await sleep(900); };
  const hoverLook =async (id) => { const b = await page.locator(`${nodeSel(id)} ${ZOOM}`).boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await sleep(250); return page.evaluate(({ sel, ZOOM }) => { const cs = getComputedStyle(document.querySelector(`${sel} ${ZOOM}`)); return [cs.borderTopColor, cs.color, cs.cursor].join("|"); }, { sel: nodeSel(id), ZOOM }); };
  // The video node's own magnifier first, for comparison (the two nodes need not fit the canvas together at this zoom).
  await shoot("72-01-videogen-for-comparison", "videogen");
  const hVid = await hoverLook("videogen");
  await clickZoom("videogen");
  const lbVid = await lightbox();
  await closeLightbox();
  await shoot("72-01-output-video", "output");
  const reach = await magnifier("output");
  check("72.1 it is inside the node, below the title, clear of the sockets, and reachable by the pointer", reach.insideNode && reach.clearOfTitle && reach.clearOfSockets && reach.reachable, { ...reach, html: undefined });
  const hOut = await hoverLook("output");
  check("72.1 its hover state is the video node's (accent border and icon)", hOut === hVid && hOut !== [mOut.border, mOut.color, mOut.cursor].join("|"), { hOut, hVid });

  const quiet = { doc: JSON.stringify(shotDoc("s1")), view: JSON.stringify(await view()), out: await node("output") };
  await clickZoom("output");
  let lb = await lightbox();
  check("72.2 clicking it opens the large preview of the output's clip, as a video with playback controls", !!lb?.video && lb.video.src.includes("videos/clip-a.mp4") && lb.video.controls === true, lb);
  await page.screenshot({ path: path.join(outDir, "72-02-output-video-preview.png") });
  await closeLightbox();
  check("72.2 the same preview the video node's own magnifier opens (same clip, same viewer)", !!lbVid?.video && !!lb?.video && lbVid.video.src === lb.video.src && lbVid.video.controls === lb.video.controls, lbVid);
  { const o = await node("output");
    check("72.3 previewing changed nothing: wiring, takes, output, layout, and the node did not move or get dragged", JSON.stringify(shotDoc("s1")) === quiet.doc && JSON.stringify(await view()) === quiet.view && o.x === quiet.out.x && o.y === quiet.out.y && o.w === quiet.out.w, { o: [o.x, o.y, o.w], was: [quiet.out.x, quiet.out.y, quiet.out.w] }); }

  // The output resized (select it, drag its corner): the magnifier keeps its place.
  { const o = await node("output"); await page.mouse.click(o.screen.x + o.screen.w / 2, o.screen.y + 8); await sleep(400);
    const hs = `${nodeSel("output")} > .react-flow__resize-control.handle.bottom.right`;
    if (await page.locator(hs).count()) { await dragCtl(hs, 140, 110); }
    const o2 = await node("output"); const m2 = await magnifier("output");
    check("72.4 the output still resizes, and at the larger size the magnifier is 6px from the media's corner, same size", o2.w > o.w + 100 && !!m2 && near(m2.insetX, 6, 0.6) && near(m2.insetY, 6, 0.6) && near(m2.w, 22, 0.3) && m2.insideNode && m2.clearOfTitle && m2.clearOfSockets, { o: [o.w, o2.w], m2 });
    await shoot("72-03-output-resized", "output");
    await paneClick(); }
  for (const target of [0.5, 1.5]) {
    z = await zoomTo(target, "output");
    const m = await magnifier("output");
    check(`72.4 at zoom ${z.toFixed(2)}: same place and size in the node, reachable, and it opens the preview`, !!m && near(m.insetX, 6, 0.8) && near(m.insetY, 6, 0.8) && near(m.w, 22, 0.5) && m.reachable && m.clearOfSockets, m && { ...m, html: undefined });
    await clickZoom("output");
    const l = await lightbox();
    check(`72.4 at zoom ${z.toFixed(2)}: the click opens the video preview`, !!l?.video, l);
    await closeLightbox();
  }
  z = await zoomTo(1, "output");

  // A picture output: its own magnifier, and the preview follows the selected take.
  await closeGraph(); await openGraph("0300");
  let o3 = await node("output");
  const m3 = await magnifier("output"), m3img = await magnifier("imagegen");
  check("72.5 Frame output showing an image is blue (#35) and has the magnifier, like the image node's", o3.media === "image" && o3.border === IMAGE && m3?.count === 1 && m3.html === m3img?.html && look(m3) === look(m3img), { o3: [o3.media, o3.border], m3: look(m3), img: look(m3img) });
  await shoot("72-04-output-image", "output");
  await clickZoom("output");
  lb = await lightbox();
  check("72.5 clicking it opens the large preview of the current image (full size, no video)", !!lb && !lb.video && lb.imgs.some((s) => s.includes("boards/s3-new.jpg")), lb);
  await page.screenshot({ path: path.join(outDir, "72-05-output-image-preview.png") });
  await closeLightbox();
  await page.evaluate((sel) => document.querySelector(`${sel} button[title="Older generation"]`)?.click(), nodeSel("imagegen"));
  await until(() => shotDoc("s3").graphImageGenIndex === 1);
  await sleep(900);
  await clickZoom("output");
  lb = await lightbox();
  check("72.6 after the output's media changes (another take selected), the preview shows the new one, not the old", !!lb && lb.imgs.some((s) => s.includes("boards/s3-old.jpg")) && !lb.imgs.some((s) => s.includes("boards/s3-new.jpg")), lb);
  await closeLightbox();

  // An empty output.
  await closeGraph(); await openGraph("0200");
  const empty = await page.evaluate(({ sel, ZOOM }) => { const w = document.querySelector(sel); return { blank: w.querySelector(".prod-graph-output-blank")?.textContent ?? null, zoom: w.querySelectorAll(ZOOM).length, buttons: w.querySelectorAll("button").length }; }, { sel: nodeSel("output"), ZOOM });
  const o2 = await node("output"), i2 = await magnifier("imagegen");
  check("72.7 an empty Frame output has no magnifier (like the image node with no takes) and nothing to open", empty.blank === "No output yet" && empty.zoom === 0 && i2 === null && (await lightbox()) === null, { empty, i2 });
  check("72.7 and stays neutral (#35): no media color until something is piped in", o2.media === null && o2.border !== IMAGE && o2.border !== VIDEO && thin(o2), [o2.media, o2.border]);
  await shoot("72-06-output-empty", "output");

  /* ---------- restart: the sizes are still there ---------- */
  await closeGraph();
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
  if (child.exitCode === null) child.kill();
  await sleep(1500);
  ({ page, exited } = await launch());
  await open(); await openGraph("0100");
  n = await node(P);
  const cR = await node("composer"), eR = await node("editprompt:edit0");
  check("restart: each prompt node opens at its chosen size; the one nobody sized at its default", n.w === finalSize.width && n.h === finalSize.height && cR.w === compSize.width && cR.h === compSize.height && eR.w === 360 && !eR.sized, { P: [n.w, n.h], finalSize, composer: [cR.w, cR.h], compSize, edit: eR.w });
  check("restart: the prompt is the fixture's plus the typed words, exactly", vid0().prompt === PROMPT_NOW && (await node(P)).editor.text.endsWith("Typed after resizing."), vid0().prompt);
  const oR = await node("output");
  check("restart: colors as before (image blue, video purple, output purple with its video)", (await node("imagegen")).border === IMAGE && (await node("videogen")).border === VIDEO && oR.border === VIDEO, null);
  await shoot("99-after-restart");

  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check(`the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, dprEnd);
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
} catch (e) { failed++; console.log("ERROR", String(e?.stack ?? e).slice(0, 1200)); } finally { if (child && child.exitCode === null) child.kill(); }
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
await sleep(1000);
for (const dir of [userData, folder, cwd, appTemp]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);
