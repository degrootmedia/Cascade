/**
 * Design references: the panel's filters, "Purge unused references", and the project Trash, in the BUILT app.
 * Nothing is stubbed: the real page, the real IPC, the real production file and project folder.
 *
 * Seeded production (every file real):
 *   Hero          picture, cited in shot 0100's prompt            → in-use icon
 *   Car pass      video, attached to shot 0100                    → in-use icon
 *   Mood          picture, placed on the moodboard                → in-use icon
 *   Cutaway       video, only on the animatic timeline            → in-use icon
 *   Suite pick    picture, cited only in the Image Suite          → no icon, but purge keeps it
 *   Model pick    picture, named only in the 3D Suite             → no icon, but purge keeps it
 *   Spare, Extra  pictures used nowhere
 *   Loose clip    video used nowhere
 *   Ghost         a picture reference whose file is already gone
 *   Placeholder   a card with no picture yet                      → unused, and purge leaves it alone
 *
 * Checks
 *   Filters   Videos + Unused shows only video references without the icon; Used and the icon always agree;
 *             filtering writes nothing.
 *   Delete    a reference whose file is missing deletes cleanly; a delete moves the file into trash/references;
 *             Restore brings reference and file back and it works; a taken filename is renamed around, not overwritten.
 *   Purge     the preview names exactly the references used nowhere, with the count and total size; nothing moves
 *             before Confirm; after it the files are in the Trash folder and gone from the panel; the moodboard's
 *             reference (and the timeline's clip) survive. Undo brings a purge back, Redo sends it away again.
 *   Trash     survives a restart; Empty Trash states the count, the size and that it cannot be undone, and only then
 *             permanently deletes.
 *   Delete question   names every use the purge would keep the reference for (the timeline, the Image Suite), not
 *             only what the icon shows.
 *   Replace   a picture replaced on a card goes to the Trash; Undo puts it back, Redo returns it; Restore brings it
 *             back as a reference of its own. The file picker is native, so the main process is reached through
 *             Node's inspector and `dialog.showOpenDialog` answers with the file the script names.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-trash-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9373]
 *
 * Output: <out>/<timestamp>-ref-trash-<scale>/*.png and report.json. Exit 1 if a check fails.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const ffmpegBin = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9373"));
const inspectPort = Number(arg("--inspect", "9374"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-trash-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-reftrash-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-reftrash-scratch-"));
const folder = path.join(scratch, "Ref trash");
fs.mkdirSync(outDir, { recursive: true });

const checks = [];
const problems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${ok || !detail ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}
const until = async (fn, ms = 10_000) => {
  for (const t = Date.now(); Date.now() - t < ms; ) {
    try {
      if (await fn()) return true;
    } catch {
      /* not yet */
    }
    await sleep(120);
  }
  return false;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- the project's files ---------- */
const ff = (args, out) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", ...args, out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${out}: ${r.stderr}`);
  return out;
};
const picture = (rel, color, root = folder) => ff(["-f", "lavfi", "-i", `color=${color}:s=640x360`, "-frames:v", "1"], path.join(root, rel));
const clip = (rel, seconds = 3) => ff(["-f", "lavfi", "-i", `testsrc=d=${seconds}:s=320x180:r=24`, "-pix_fmt", "yuv420p", "-c:v", "libx264"], path.join(folder, rel));
picture("references/hero.png", "0xcc2222");
picture("references/mood.png", "0x33aa55");
picture("references/spare.png", "0x777777");
picture("references/extra.png", "0x2244cc");
picture("references/suite-pick.png", "0x884422");
picture("references/model-pick.png", "0x228844");
clip("references/car-pass.mp4");
clip("references/cutaway.mp4", 2);
clip("references/loose-clip.mp4", 4);
picture("boards/s1.jpg", "0xaa8833");
// Shot 0200's frame is piped from the Hero reference: a copy of its picture in the boards folder, with the original beside it.
const PIPED_FRAME = "boards/0200/shot-0200-piped.jpg";
const PIPED_ORIGINAL = "boards/0200/originals/shot-0200-piped.png";
picture(PIPED_FRAME, "0xcc2222");
fs.mkdirSync(path.join(folder, path.dirname(PIPED_ORIGINAL)), { recursive: true });
fs.copyFileSync(path.join(folder, "references/hero.png"), path.join(folder, PIPED_ORIGINAL));
const squatter = picture("squatter.png", "0x118888", scratch);
const newPicture = picture("new hero.png", "0xdd8800", scratch);

const now = new Date().toISOString();
const gen = (p) => ({ path: p, prompt: "", model: "m", at: now });
const layout = { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, videoprompt: { x: 860, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1700, y: 0 } } };
const doc = path.join(userData, "productions", "reftrash.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
const SEEDED = [
  { id: "ref-hero", name: "Hero", categoryId: "cat-cast", imagePath: "references/hero.png", shotIds: [] },
  { id: "ref-clip", name: "Car pass", categoryId: "cat-cast", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] },
  { id: "ref-mood", name: "Mood", imagePath: "references/mood.png", shotIds: [] },
  { id: "ref-cut", name: "Cutaway", media: "video", mediaPath: "references/cutaway.mp4", shotIds: [] },
  { id: "ref-spare", name: "Spare", imagePath: "references/spare.png", shotIds: [] },
  { id: "ref-extra", name: "Extra", categoryId: "cat-cast", imagePath: "references/extra.png", shotIds: [] },
  { id: "ref-loose", name: "Loose clip", media: "video", mediaPath: "references/loose-clip.mp4", shotIds: [] },
  { id: "ref-ghost", name: "Ghost", imagePath: "references/ghost.png", shotIds: [] },
  { id: "ref-suite", name: "Suite pick", imagePath: "references/suite-pick.png", shotIds: [] },
  { id: "ref-model", name: "Model pick", imagePath: "references/model-pick.png", shotIds: [] },
  { id: "ref-empty", name: "Placeholder", shotIds: [] },
];
/** What survives every purge here: in use somewhere, icon or not, and the card with no picture. */
const IN_USE = ["Car pass", "Cutaway", "Hero", "Model pick", "Mood", "Placeholder", "Suite pick"];
// Stores outside the project document: the Image Suite's session and the 3D Suite's document.
const suiteFile = path.join(userData, "suites", "reftrash.json");
const model3dFile = path.join(userData, "model3d", "reftrash.json");
fs.mkdirSync(path.dirname(suiteFile), { recursive: true });
fs.mkdirSync(path.dirname(model3dFile), { recursive: true });
fs.writeFileSync(suiteFile, JSON.stringify({ productionId: "reftrash", session: { entries: [], selectedId: null, draft: { prompt: "Relight @[Suite pick] at dusk" } } }));
fs.writeFileSync(model3dFile, JSON.stringify({ gallery: { bust: { asked: [{ text: "", pictures: [{ name: "Model pick" }] }] } } }));
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "reftrash", name: "Ref trash", folder, createdAt: now, updatedAt: now }, currentStep: 2,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: "@[Hero] walks in.", promptManual: true, graphLayout: layout,
      refIds: ["ref-clip"], graphImageGens: [gen("boards/s1.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen" },
    { id: "s2", number: "0200", audio: "", visual: "Shot 0200", durationSec: 3, graphMigrated: true, prompt: "", promptManual: true, graphLayout: layout,
      graphOutputSource: "ref", graphOutputRefId: "ref-hero", artwork: PIPED_FRAME },
  ] }],
  referenceCategories: [{ id: "cat-cast", name: "Cast" }],
  references: SEEDED,
  moodboard: { version: 1, nodes: [{ refId: "ref-mood", x: 0, y: 0, w: 320, h: 180, z: 1 }], viewport: { x: 0, y: 0, zoom: 1 } },
  timeline: { version: 1, tracks: [{ id: "v1", kind: "video", name: "Video" }], clips: [{ id: "k1", trackId: "v1", sourceKind: "video", srcRel: "references/cutaway.mp4", timelineStartSec: 0, sourceInSec: 0, sourceOutSec: 1 }] },
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const saved = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const refs = () => saved().references ?? [];
const refNames = () => refs().map((r) => r.name);
const refNamed = (name) => refs().find((r) => r.name === name);
const inFolder = (rel) => path.join(folder, rel);
const exists = (rel) => fs.existsSync(inFolder(rel));
const sizeOf = (rel) => fs.statSync(inFolder(rel)).size;
const TRASH = "trash/references";
const trashItems = () => {
  try {
    return fs.readdirSync(inFolder(TRASH)).filter((n) => fs.existsSync(inFolder(`${TRASH}/${n}/item.json`)));
  } catch {
    return [];
  }
};
/** Every reference file the Trash folder holds, by name. */
const trashedFiles = () => trashItems().flatMap((n) => fs.readdirSync(inFolder(`${TRASH}/${n}`)).filter((f) => f !== "item.json")).sort();
const trashedBytes = () => trashItems().reduce((sum, n) => sum + fs.readdirSync(inFolder(`${TRASH}/${n}`)).filter((f) => f !== "item.json").reduce((s, f) => s + fs.statSync(inFolder(`${TRASH}/${n}/${f}`)).size, 0), 0);
/** The page's own wording of a size (components/production/reference-trash.tsx). */
function formatBytes(bytes) {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1024) return `${Math.round(n)} byte${Math.round(n) === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
const trashLabelFor = (count, bytes) => `Trash (${count}${count ? ` · ${formatBytes(bytes)}` : ""})`;

/* ---------- Node's inspector on the main process (to answer the native file picker) ---------- */
async function inspector() {
  let url;
  for (let i = 0; i < 80 && !url; i++) {
    try {
      url = (await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json())[0]?.webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  if (!url) throw new Error("Could not reach the main process's inspector");
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) {
      waiting.get(d.id)(d);
      waiting.delete(d.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    async evaluate(expression) {
      const d = await send("Runtime.evaluate", { expression, includeCommandLineAPI: true, awaitPromise: true, returnByValue: true });
      if (d.error) throw new Error(d.error.message);
      if (d.result.exceptionDetails) throw new Error(d.result.exceptionDetails.exception?.description ?? d.result.exceptionDetails.text);
      return d.result.result.value;
    },
    close: () => ws.close(),
  };
}
/** Installed in main: the open dialog answers from a queue the script fills (no file queued = Cancel). */
const PROBE = `(() => {
  const { dialog } = require("electron");
  if (globalThis.__pickProbe) return "already";
  const P = (globalThis.__pickProbe = { queue: [], opened: 0 });
  dialog.showOpenDialog = async () => {
    P.opened++;
    const next = P.queue.shift();
    return next ? { canceled: false, filePaths: [next] } : { canceled: true, filePaths: [] };
  };
  return "installed";
})()`;
let main;
const queuePick = (file) => main.evaluate(`(globalThis.__pickProbe.queue.push(${JSON.stringify(file)}), true)`);

/* ---------- app control ---------- */
const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
delete env.ELECTRON_RUN_AS_NODE;
let page;
async function launch() {
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [`--inspect=${inspectPort}`, offline, ...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd: scratch, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  page = undefined;
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(2500);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  // A fresh profile opens Settings (no provider yet): out of the way, nothing here needs a model.
  await page.addStyleTag({ content: ".modal-backdrop:has(.settings-modal){display:none !important}" });
  main = await inspector();
  // The main process may still be settling right after launch: try the install again.
  let probe;
  for (let i = 0; i < 5 && probe === undefined; i++) {
    try {
      probe = await main.evaluate(PROBE);
    } catch (e) {
      if (i === 4) throw e;
      await sleep(500);
    }
  }
  if (probe !== "installed") throw new Error(`The picker probe did not install: ${probe}`);
  return { child, browser };
}
/** Quit as a person does (close the window), so what was saved is what a restart reads. */
async function quit({ child, browser }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  try {
    main?.close();
  } catch {
    /* already closed */
  }
  try {
    await page.evaluate(() => window.close());
  } catch {
    /* already gone */
  }
  const how = await Promise.race([exited, sleep(10_000).then(() => "timeout")]);
  try {
    await browser.close();
  } catch {
    /* ignore */
  }
  if (how === "timeout") {
    child.kill();
    await exited;
  }
}
const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });

async function openProject() {
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
}
async function openDesign() {
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Design" }).first().click();
  await sleep(700);
  const head = page.locator(".prod-design-head", { hasText: "References" }).first();
  await head.waitFor({ timeout: 10_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await page.locator("figure.prod-ref").first().waitFor({ timeout: 10_000 });
  await sleep(500);
}

/* ---------- the panel ---------- */
const panel = () =>
  page.evaluate(() => {
    const tiles = [...document.querySelectorAll(".prod-refs figure.prod-ref")];
    const name = (t) => t.querySelector("input.prod-ref-name")?.value ?? "?";
    const checked = (group) => document.querySelector(`.prod-ref-seg[aria-label="${group}"] [role="radio"][aria-checked="true"]`)?.textContent ?? null;
    return {
      names: tiles.map(name),
      withIcon: tiles.filter((t) => t.querySelector(".prod-ref-inuse")).map(name),
      categories: [...document.querySelectorAll(".prod-refs .prod-category .prod-category-name")].map((i) => i.value),
      media: checked("Media type"),
      usage: checked("Usage"),
      count: document.querySelector(".prod-ref-filter-count")?.textContent ?? null,
      empty: document.querySelector(".prod-ref-filter-empty")?.textContent ?? null,
      trash: document.querySelector(".prod-ref-trash-btn")?.textContent?.trim() ?? null,
      errors: [...document.querySelectorAll(".prod-error .error-text")].map((e) => e.textContent),
    };
  });
const names = async () => (await panel()).names;
async function filter(group, label) {
  await page.locator(`.prod-ref-seg[aria-label="${group}"] [role="radio"]`, { hasText: new RegExp(`^${label}$`) }).click();
  await sleep(250);
}
const tileOf = (name) => page.locator(".prod-refs figure.prod-ref", { has: page.locator(`input.prod-ref-name[value="${name}"]`) }).first();
async function deleteTile(name) {
  const t = tileOf(name);
  await t.scrollIntoViewIfNeeded();
  await t.hover();
  await t.locator(".prod-ref-del").click();
}
const waitGone = (name) => until(async () => !(await names()).includes(name) && !refNamed(name), 10_000);
const waitBack = (name) => until(async () => (await names()).includes(name) && !!refNamed(name), 10_000);
const waitTrashLabel = (count, bytes) => until(async () => (await panel()).trash === trashLabelFor(count, bytes), 10_000);

/* ---------- the dialogs ---------- */
const dlg = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`);
const dialogState = (label) =>
  page.evaluate((label) => {
    const d = document.querySelector(`[role="dialog"][aria-label="${label}"]`);
    if (!d) return null;
    const list = (aria) => [...d.querySelectorAll(`ul[aria-label="${aria}"] li`)].map((li) => ({
      name: li.querySelector(".prod-ref-purge-name")?.textContent ?? "",
      text: li.textContent ?? "",
      thumbLoaded: li.querySelector("img") ? li.querySelector("img").complete && li.querySelector("img").naturalWidth > 0 : null,
    }));
    return {
      text: d.textContent ?? "",
      summary: d.querySelector(".prod-ref-purge-summary, .prod-ref-trash-summary")?.textContent ?? null,
      warning: d.querySelector(".prod-ref-trash-warning")?.textContent ?? null,
      purge: list("References that will be purged"),
      kept: list("References kept by the wider check"),
      trashed: list("Trashed references"),
      buttons: [...d.querySelectorAll(".modal-actions button")].map((b) => ({ text: b.textContent.trim(), disabled: b.disabled })),
      alerts: [...d.querySelectorAll(".name-prompt-error")].map((e) => e.textContent),
    };
  }, label);
const PURGE = "Purge unused references";
async function openPurge() {
  await page.locator(".prod-ref-purge-btn").click();
  await dlg(PURGE).waitFor({ timeout: 5000 });
  await until(async () => (await dialogState(PURGE))?.summary != null, 10_000);
  await sleep(250);
}
async function openTrash() {
  await page.locator(".prod-ref-trash-btn").click();
  await dlg("Trash").waitFor({ timeout: 5000 });
  await until(async () => !/Reading the Trash/.test((await dialogState("Trash"))?.text ?? "Reading the Trash"), 10_000);
  await sleep(350);
}
const closeTrash = async () => {
  await dlg("Trash").locator(".modal-actions button", { hasText: "Close" }).click();
  await sleep(250);
};
const restoreFromTrash = (name) => dlg("Trash").locator(".prod-ref-trash-list li", { hasText: name }).locator("button", { hasText: "Restore" }).click();
/** Ctrl+Z / Ctrl+Y with the page (not a field) holding the keys. */
async function pageKey(combo) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press(combo);
}

let run;
let exitCode = 0;
try {
  run = await launch();
  await openProject();
  await openDesign();
  const ALL = SEEDED.map((r) => r.name);
  await until(async () => (await panel()).trash === "Trash (0)", 10_000);
  await page.locator(".prod-ref-filters").scrollIntoViewIfNeeded();
  await shot("00-design-references");

  /* ================= Item 1: the filters ================= */
  {
    const start = await panel();
    check("1", "the panel has the Media type and Usage filters, both on All, every reference shown", start.media === "All" && start.usage === "All" && same([...start.names].sort(), [...ALL].sort()) && start.count === null, start);
    check("1", "the in-use icon is on the cited, the attached, the moodboard-placed and the timeline's reference, and on no other", same([...start.withIcon].sort(), ["Car pass", "Cutaway", "Hero", "Mood"]), start.withIcon);
    const cutawayTitle = await tileOf("Cutaway").locator(".prod-ref-inuse").first().getAttribute("title");
    check("2", "the timeline clip's icon says where it is used", /on the animatic timeline/.test(cutawayTitle ?? ""), cutawayTitle);
    const before = JSON.stringify(saved());

    await filter("Media type", "Videos");
    await filter("Usage", "Unused");
    const unusedVideos = await panel();
    await shot("01-filter-unused-videos");
    check("1", "Videos + Unused shows only the video references without the in-use icon", same([...unusedVideos.names].sort(), ["Loose clip"]) && unusedVideos.withIcon.length === 0 && unusedVideos.count === `1 of ${ALL.length} shown`, unusedVideos);

    await filter("Usage", "Used");
    const usedVideos = await panel();
    check("1", "Videos + Used shows the videos carrying the icon, and only them", same([...usedVideos.names].sort(), ["Car pass", "Cutaway"]) && same([...usedVideos.withIcon].sort(), ["Car pass", "Cutaway"]), usedVideos);

    // Every combination: a tile with the icon is never under Unused, one without it never under Used.
    const disagreements = [];
    const halves = {};
    for (const media of ["All", "Images", "Videos"]) {
      await filter("Media type", media);
      await filter("Usage", "All");
      const whole = await panel();
      await filter("Usage", "Unused");
      const unused = await panel();
      await filter("Usage", "Used");
      const used = await panel();
      if (unused.withIcon.length) disagreements.push({ media, underUnusedWithIcon: unused.withIcon });
      if (used.names.some((n) => !used.withIcon.includes(n))) disagreements.push({ media, underUsedWithoutIcon: used.names.filter((n) => !used.withIcon.includes(n)) });
      if (!same([...used.names, ...unused.names].sort(), [...whole.names].sort())) disagreements.push({ media, whole: whole.names, used: used.names, unused: unused.names });
      halves[media] = { used: used.names, unused: unused.names };
    }
    check("1", "in every combination the filter agrees with the icon, and Used + Unused is the whole", disagreements.length === 0, disagreements.length ? disagreements : halves);
    check("1", "a moodboard-placed reference counts as Used (it carries the icon)", halves.Images.used.includes("Mood") && !halves.All.unused.includes("Mood"), halves);
    check("1", "Images are the picture references and the card waiting for one; Videos the video references", same([...halves.Images.used, ...halves.Images.unused].sort(), ["Extra", "Ghost", "Hero", "Model pick", "Mood", "Placeholder", "Spare", "Suite pick"]) && same([...halves.Videos.used, ...halves.Videos.unused].sort(), ["Car pass", "Cutaway", "Loose clip"]), halves);

    await filter("Media type", "Images");
    await filter("Usage", "Unused");
    const hidden = await panel();
    await shot("02-filter-unused-images");
    await page.locator(".prod-ref-filters button", { hasText: "Clear filters" }).click();
    await sleep(300);
    const cleared = await panel();
    check("1", "Clear filters shows everything again", cleared.media === "All" && cleared.usage === "All" && cleared.names.length === ALL.length && cleared.count === null, cleared);
    check("1", "filtering is a view: the project file is byte-for-byte what it was", JSON.stringify(saved()) === before, hidden.count);
  }

  /* ================= Item 4: delete → Trash → restore ================= */
  {
    // A reference whose file is already missing.
    await deleteTile("Ghost");
    const gone = await waitGone("Ghost");
    await waitTrashLabel(1, 0);
    const after = await panel();
    check("4", "a reference whose file is already missing deletes cleanly: gone from the panel and the project, no error", gone && after.errors.length === 0 && !exists("references/ghost.png"), after);
    check("4", "…and the Trash counts it, with nothing to weigh", after.trash === "Trash (1 · 0 bytes)" || after.trash === trashLabelFor(1, 0), after.trash);

    // A single delete.
    const extraBytes = sizeOf("references/extra.png");
    const extraContent = fs.readFileSync(inFolder("references/extra.png"));
    await deleteTile("Extra");
    const extraGone = await waitGone("Extra");
    await waitTrashLabel(2, extraBytes);
    const asked = await page.locator(".confirm-layer").count();
    check("4", "deleting an unused reference is one click: it leaves the panel and the project file", extraGone && asked === 0, { extraGone, asked });
    check("4", "its file is MOVED into the project's trash/references folder, not deleted", !exists("references/extra.png") && same(trashedFiles(), ["extra.png"]) && trashedBytes() === extraBytes, { inReferences: exists("references/extra.png"), trash: trashedFiles() });
    check("4", "the Trash button shows the count and total size", (await panel()).trash === trashLabelFor(2, extraBytes), (await panel()).trash);

    await openTrash();
    const listing = await dialogState("Trash");
    await until(async () => (await dialogState("Trash"))?.trashed.find((i) => i.name === "Extra")?.thumbLoaded === true, 8000);
    const withThumb = await dialogState("Trash");
    await shot("03-trash-dialog");
    check("4", "the Trash lists what was deleted, with the count, the size and its folder", same(listing.trashed.map((i) => i.name).sort(), ["Extra", "Ghost"]) && listing.summary.includes("2 references") && listing.summary.includes(formatBytes(extraBytes)) && listing.summary.includes(TRASH), listing);
    check("4", "a trashed picture is shown from the Trash folder", withThumb.trashed.find((i) => i.name === "Extra")?.thumbLoaded === true, withThumb.trashed);

    await restoreFromTrash("Extra");
    const back = await waitBack("Extra");
    await waitTrashLabel(1, 0);
    const restored = refNamed("Extra");
    check("4", "Restore returns the reference to the panel and its file to references/, byte for byte", back && restored?.id === "ref-extra" && restored?.imagePath === "references/extra.png" && restored?.categoryId === "cat-cast" && exists("references/extra.png") && fs.readFileSync(inFolder("references/extra.png")).equals(extraContent) && same(trashedFiles(), []), { restored, trash: trashedFiles() });
    check("4", "…and the Trash dialog and button follow", same((await dialogState("Trash")).trashed.map((i) => i.name), ["Ghost"]) && (await panel()).trash === trashLabelFor(1, 0), (await panel()).trash);
    await closeTrash();

    // It works: its picture loads in the tile and it enlarges.
    const tile = tileOf("Extra");
    await tile.scrollIntoViewIfNeeded();
    const loaded = await until(() => tile.locator("img").first().evaluate((img) => img.complete && img.naturalWidth > 0), 8000);
    await tile.hover();
    await tile.locator(".prod-ref-zoom").click();
    await page.locator(".prod-ref-lightbox").waitFor({ timeout: 5000 });
    await sleep(400);
    const enlarged = await page.evaluate(() => {
      const img = document.querySelector(".prod-ref-lightbox .media-lightbox-stage img");
      return { caption: document.querySelector(".prod-ref-lightbox figcaption")?.textContent ?? "", loaded: !!img && img.complete && img.naturalWidth > 0, src: decodeURIComponent(img?.currentSrc ?? "") };
    });
    await shot("04-restored-reference-enlarged");
    await page.keyboard.press("Escape");
    await sleep(300);
    check("4", "the restored reference works: its picture loads in the tile and enlarges from references/", loaded && enlarged.loaded && enlarged.caption.startsWith("Extra") && enlarged.src.includes("references/extra.png"), enlarged);

    // The Ghost restores too, as a card whose file is still missing.
    // A taken filename: delete Extra again, let another file take its name, restore.
    await deleteTile("Extra");
    await waitGone("Extra");
    fs.copyFileSync(squatter, inFolder("references/extra.png"));
    const squatterBytes = fs.readFileSync(squatter);
    await openTrash();
    await restoreFromTrash("Extra");
    await waitBack("Extra");
    const renamed = refNamed("Extra");
    check("4", "restoring when the original filename is taken renames safely: the file that took the name is untouched", renamed?.imagePath === "references/extra (2).png" && fs.readFileSync(inFolder("references/extra.png")).equals(squatterBytes) && fs.readFileSync(inFolder("references/extra (2).png")).equals(extraContent), renamed);
    await closeTrash();
    fs.rmSync(inFolder("references/extra.png"));

    // An in-use reference asks first, and says where it goes.
    await deleteTile("Hero");
    await page.locator(".confirm-layer").waitFor({ timeout: 5000 });
    const question = await page.locator(".confirm-layer").textContent();
    await shot("05-in-use-delete-question");
    const stillThere = exists("references/hero.png") && !!refNamed("Hero");
    await page.locator(".confirm-layer .modal-actions button:not(.danger)").click();
    await sleep(300);
    check("4", "deleting an in-use reference asks first, names where it is used, and says it moves to the Trash", /Shot 0100/.test(question ?? "") && /The reference moves to the Trash/.test(question ?? "") && /can be restored from there/.test(question ?? "") && !/can't be undone/.test(question ?? "") && stillThere && (await names()).includes("Hero"), question);

    // The question comes from the purge accounting: a use the icon does not show is named too.
    const ask = async (name, picture) => {
      await deleteTile(name);
      await page.locator(".confirm-layer").waitFor({ timeout: 5000 });
      const text = await page.locator(".confirm-layer").textContent();
      if (picture) await shot(picture);
      await page.locator(".confirm-layer .modal-actions button:not(.danger)").click();
      await sleep(300);
      return text ?? "";
    };
    const cutawayAsk = await ask("Cutaway");
    check("2", "deleting a clip used only on the animatic timeline asks first and names the timeline", /It's in use — on the animatic timeline\./.test(cutawayAsk) && exists("references/cutaway.mp4") && !!refNamed("Cutaway"), cutawayAsk);
    const suiteAsk = await ask("Suite pick", "05b-delete-question-names-the-suite");
    check("2", "deleting a reference that has no icon but is cited in the Image Suite asks first and names the Suite", /It's in use — cited in the Image Suite\./.test(suiteAsk) && exists("references/suite-pick.png") && !!refNamed("Suite pick"), suiteAsk);
    const modelAsk = await ask("Model pick");
    check("2", "…and one named only in the 3D Suite names that", /named in the 3D Suite/.test(modelAsk) && !!refNamed("Model pick"), modelAsk);
  }

  /* ================= A replaced picture goes to the Trash (run near the end, once the Trash is empty) ================= */
  const replacedPictureChecks = async () => {
    const heroBefore = fs.readFileSync(inFolder("references/hero.png"));
    const heroBytes = heroBefore.length;
    const pipedJpegAtStart = fs.readFileSync(inFolder(PIPED_FRAME));
    const newBytes = fs.readFileSync(newPicture);
    const trashBefore = (await panel()).trash;
    const itemsBefore = trashItems().length;
    await queuePick(newPicture);
    const hero = tileOf("Hero");
    await hero.scrollIntoViewIfNeeded();
    await hero.hover();
    await hero.locator(".prod-ref-replace").click();
    const replaced = await until(() => refNamed("Hero")?.imagePath && refNamed("Hero").imagePath !== "references/hero.png", 10_000);
    const nowAt = refNamed("Hero")?.imagePath;
    await until(async () => (await panel()).trash !== trashBefore, 8000);
    const pictureItem = trashItems().find((n) => fs.existsSync(inFolder(`${TRASH}/${n}/hero.png`)));
    check("5", "replacing a card's picture keeps the card, pointing at the new file, byte for byte the picked one", replaced && !!nowAt && fs.readFileSync(inFolder(nowAt)).equals(newBytes) && (await names()).includes("Hero") && refNamed("Hero")?.id === "ref-hero", { nowAt });
    check("5", "the replaced picture is MOVED into the project Trash, byte for byte, not deleted", !exists("references/hero.png") && !!pictureItem && fs.readFileSync(inFolder(`${TRASH}/${pictureItem}/hero.png`)).equals(heroBefore) && trashItems().length === itemsBefore + 1, trashedFiles());
    check("5", "the Trash button counts it", (await panel()).trash === trashLabelFor(itemsBefore + 1, heroBytes), (await panel()).trash);
    await openTrash();
    const listing = await dialogState("Trash");
    await until(async () => (await dialogState("Trash"))?.trashed.find((i) => i.name === "Hero")?.thumbLoaded === true, 8000);
    await shot("05c-trash-replaced-picture");
    check("5", "the Trash lists it as a replaced picture, not as a deleted reference", /picture replaced/.test(listing.trashed.find((i) => i.name === "Hero")?.text ?? "") && /^1 replaced picture, /.test(listing.summary ?? ""), listing);
    await closeTrash();
    // Shot 0200's frame is a copy of this reference's picture: it follows the replace.
    const frameIs = (bytes) => until(() => fs.readFileSync(inFolder(PIPED_ORIGINAL)).equals(bytes), 8000);
    const frameJpeg = () => fs.readFileSync(inFolder(PIPED_FRAME));
    const followed = await frameIs(newBytes);
    const jpegOfNew = frameJpeg();
    check("6", "the storyboard frame piped from the reference shows the new picture", followed && !jpegOfNew.equals(pipedJpegAtStart), { original: fs.readFileSync(inFolder(PIPED_ORIGINAL)).length });

    const externalEditLines = async () => (await page.locator(".prod-log-line").allTextContents()).filter((t) => t.includes("External edit applied")).length;
    const externalEditsBeforeUndo = await externalEditLines();

    // Undo puts the earlier picture back on the card; Redo sends it to the Trash again.
    await pageKey("Control+z");
    const undone = await until(() => refNamed("Hero")?.imagePath === "references/hero.png" && exists("references/hero.png"), 10_000);
    await until(async () => (await panel()).trash === trashLabelFor(itemsBefore, 0), 8000);
    check("5", "Undo puts the earlier picture back on the card, out of the Trash", undone && fs.readFileSync(inFolder("references/hero.png")).equals(heroBefore) && trashItems().length === itemsBefore, { at: refNamed("Hero")?.imagePath, trash: trashedFiles() });
    const frameBack = await frameIs(heroBefore);
    const jpegOfEarlier = frameJpeg();
    check("6", "Undo puts the earlier picture back on the piped storyboard frame too", frameBack && !jpegOfEarlier.equals(jpegOfNew), { originalIsNew: fs.readFileSync(inFolder(PIPED_ORIGINAL)).equals(newBytes), jpegUnchanged: jpegOfEarlier.equals(jpegOfNew) });
    check("6", "…and the activity log does not call that an external edit", (await externalEditLines()) === externalEditsBeforeUndo, await page.locator(".prod-log-line").allTextContents());
    await pageKey("Control+y");
    const redone = await until(() => refNamed("Hero")?.imagePath === nowAt && !exists("references/hero.png"), 10_000);
    await until(async () => (await panel()).trash === trashLabelFor(itemsBefore + 1, heroBytes), 8000);
    check("5", "Redo shows the new picture again and returns the earlier one to the Trash", redone && trashItems().length === itemsBefore + 1 && same(trashedFiles().filter((f) => f === "hero.png"), ["hero.png"]), { at: refNamed("Hero")?.imagePath, trash: trashedFiles() });
    const frameForward = await frameIs(newBytes);
    check("6", "Redo shows the new picture on the piped frame again", frameForward && frameJpeg().equals(jpegOfNew), { originalIsEarlier: fs.readFileSync(inFolder(PIPED_ORIGINAL)).equals(heroBefore) });

    // Restore: the card has a picture, so the earlier one comes back as a reference of its own.
    await openTrash();
    await restoreFromTrash("Hero");
    // A taken name is numbered: Hero.001 (the one rule since 2026-12-17; it was Hero_dup).
    const dup = await waitBack("Hero.001");
    const dupRef = refNamed("Hero.001");
    check("5", "Restore brings the earlier picture back as a reference of its own; the card keeps its new picture", dup && dupRef?.imagePath === "references/hero.png" && fs.readFileSync(inFolder("references/hero.png")).equals(heroBefore) && refNamed("Hero")?.imagePath === nowAt && fs.readFileSync(inFolder(nowAt)).equals(newBytes) && trashItems().length === itemsBefore, { dupRef, hero: refNamed("Hero")?.imagePath });
    await closeTrash();
    check("5", "no error was shown along the way", (await panel()).errors.length === 0, (await panel()).errors);
  };

  /* ================= Items 2 + 3: purge ================= */
  const purgeNames = ["Extra", "Loose clip", "Spare"];
  const purgeFiles = { Spare: "references/spare.png", Extra: "references/extra (2).png", "Loose clip": "references/loose-clip.mp4" };
  const purgeBytes = Object.values(purgeFiles).reduce((sum, rel) => sum + sizeOf(rel), 0);
  {
    const before = { doc: JSON.stringify(saved()), panel: await names(), trash: trashItems().length };
    await openPurge();
    const preview = await dialogState(PURGE);
    await shot("06-purge-preview");
    check("3", "the preview names exactly the references with no use anywhere", same(preview.purge.map((i) => i.name).sort(), purgeNames), preview.purge.map((i) => i.name));
    check("3", "…with how many and their total size", preview.summary.includes("3 references") && preview.summary.includes(`${formatBytes(purgeBytes)} in total`) && preview.buttons.some((b) => b.text === "Move 3 references to Trash" && !b.disabled), preview.summary);
    check("3", "each listed reference shows its kind, category and size", preview.purge.every((i) => i.text.includes(formatBytes(sizeOf(purgeFiles[i.name])))) && preview.purge.find((i) => i.name === "Loose clip")?.text.includes("Video · Uncategorized") && preview.purge.find((i) => i.name === "Extra")?.text.includes("Image · Cast"), preview.purge.map((i) => i.text));
    const keptWhy = Object.fromEntries(preview.kept.map((i) => [i.name, i.text]));
    check("2", "a reference used only in the Image Suite, and one only in the 3D Suite, are kept though they carry no icon, and the preview says why", /the Image Suite/.test(keptWhy["Suite pick"] ?? "") && /the 3D Suite/.test(keptWhy["Model pick"] ?? ""), preview.kept);
    check("2", "those two are everything kept without the icon: the timeline's clip carries the icon now", same(preview.kept.map((i) => i.name).sort(), ["Model pick", "Suite pick"]), preview.kept.map((i) => i.name));
    check("3", "the unused card with no picture is not in the list: the preview says it is left alone", !preview.purge.some((i) => i.name === "Placeholder") && /1 unused card with no picture is left alone/.test(preview.text), preview.text);
    check("3", "nothing is removed before Confirm: panel, project file and disk are as they were", JSON.stringify(saved()) === before.doc && same(await names(), before.panel) && Object.values(purgeFiles).every(exists) && trashItems().length === before.trash);

    await dlg(PURGE).locator(".modal-actions button", { hasText: "Cancel" }).click();
    await sleep(400);
    check("3", "Cancel closes the preview and changes nothing", (await dlg(PURGE).count()) === 0 && JSON.stringify(saved()) === before.doc && Object.values(purgeFiles).every(exists));

    await openPurge();
    await dlg(PURGE).locator(".modal-actions button", { hasText: "Move 3 references to Trash" }).click();
    await until(async () => (await dlg(PURGE).count()) === 0, 10_000);
    await until(async () => !refNamed("Spare"), 10_000);
    await waitTrashLabel(4, purgeBytes);
    const after = await panel();
    await shot("07-after-purge");
    check("3", "after confirming, the purged references are gone from the panel and the project file", same([...after.names].sort(), IN_USE) && same([...refNames()].sort(), IN_USE) && after.errors.length === 0, after);
    check("3", "their files are in the Trash folder on disk, moved not deleted", Object.values(purgeFiles).every((rel) => !exists(rel)) && same(trashedFiles(), ["extra (2).png", "loose-clip.mp4", "spare.png"]) && trashedBytes() === purgeBytes, { trash: trashedFiles(), bytes: trashedBytes(), expected: purgeBytes });
    check("3", "the moodboard-placed reference survives the purge, file and placement", exists("references/mood.png") && !!refNamed("Mood") && same((saved().moodboard?.nodes ?? []).map((n) => n.refId), ["ref-mood"]) && after.names.includes("Mood"));
    check("2", "everything else in use survives: the cited picture, the attached clip, the timeline's clip, the two suites' picks", ["references/hero.png", "references/car-pass.mp4", "references/cutaway.mp4", "references/suite-pick.png", "references/model-pick.png"].every(exists) && same((saved().timeline?.clips ?? []).map((c) => c.srcRel), ["references/cutaway.mp4"]) && /@\[Hero\]/.test(JSON.stringify(saved().scenes)));
    check("3", "the Trash button counts the purge", after.trash === trashLabelFor(4, purgeBytes), after.trash);

    await openPurge();
    const again = await dialogState(PURGE);
    check("3", "purging again finds nothing to purge; the card with no picture is still left alone", /Nothing to purge: every reference with a picture or media file is used somewhere/.test(again.text) && /1 unused card with no picture is left alone/.test(again.text) && !again.buttons.some((b) => /Move/.test(b.text)) && !!refNamed("Placeholder"), again.text);
    await dlg(PURGE).locator(".modal-actions button", { hasText: "Close" }).click();
    await sleep(300);

    // One Undo brings the whole purge back (files too); Redo sends it away again.
    await pageKey("Control+z");
    const undone = await until(async () => purgeNames.every((n) => !!refNamed(n)) && Object.values(purgeFiles).every(exists), 10_000);
    await waitTrashLabel(1, 0);
    const afterUndo = await panel();
    check("3", "one Undo brings back every purged reference with its file, out of the Trash", undone && purgeNames.every((n) => afterUndo.names.includes(n)) && same(trashedFiles(), []) && afterUndo.trash === trashLabelFor(1, 0), { names: afterUndo.names, trash: trashedFiles(), label: afterUndo.trash });
    await pageKey("Control+y");
    const redone = await until(async () => purgeNames.every((n) => !refNamed(n)) && Object.values(purgeFiles).every((rel) => !exists(rel)), 10_000);
    await waitTrashLabel(4, purgeBytes);
    check("3", "Redo purges them again, back into the Trash", redone && same(trashedFiles(), ["extra (2).png", "loose-clip.mp4", "spare.png"]) && (await panel()).trash === trashLabelFor(4, purgeBytes), { trash: trashedFiles(), label: (await panel()).trash });
  }

  /* ================= Item 4: the Trash across a restart, then Empty Trash ================= */
  {
    await quit(run);
    run = await launch();
    await openProject();
    await openDesign();
    await waitTrashLabel(4, purgeBytes);
    const reopened = await panel();
    await openTrash();
    const listing = await dialogState("Trash");
    await until(async () => (await dialogState("Trash"))?.trashed.find((i) => i.name === "Spare")?.thumbLoaded === true, 8000);
    await shot("08-trash-after-restart");
    check("4", "after closing and reopening the app, the Trash is still there (it is on disk)", reopened.trash === trashLabelFor(4, purgeBytes) && same(listing.trashed.map((i) => i.name).sort(), ["Extra", "Ghost", "Loose clip", "Spare"]) && same([...reopened.names].sort(), IN_USE), { label: reopened.trash, listed: listing.trashed.map((i) => i.name) });
    check("4", "purged items say so; deleted ones too", /purged/.test(listing.trashed.find((i) => i.name === "Spare")?.text ?? "") && /deleted/.test(listing.trashed.find((i) => i.name === "Ghost")?.text ?? ""), listing.trashed.map((i) => i.text));

    // Restore one after the restart: a video, back where it was.
    const looseBytes = fs.statSync(inFolder(`${TRASH}/${trashItems().find((n) => fs.existsSync(inFolder(`${TRASH}/${n}/loose-clip.mp4`)))}/loose-clip.mp4`)).size;
    await restoreFromTrash("Loose clip");
    const back = await waitBack("Loose clip");
    const restored = refNamed("Loose clip");
    check("4", "an item restored after the restart returns as it was (a video reference, its file in references/)", back && restored?.media === "video" && restored?.mediaPath === "references/loose-clip.mp4" && sizeOf("references/loose-clip.mp4") === looseBytes, restored);
    const leftBytes = purgeBytes - looseBytes;
    await waitTrashLabel(3, leftBytes);

    // Empty Trash.
    const filesBefore = trashedFiles();
    await dlg("Trash").locator(".modal-actions button", { hasText: "Empty Trash" }).click();
    await dlg("Empty the Trash").waitFor({ timeout: 5000 });
    await sleep(300);
    const ask = await dialogState("Empty the Trash");
    await shot("09-empty-trash-question");
    check("4", "Empty Trash asks first, stating the count, the size, and that it cannot be undone", ask.warning === `This permanently deletes 3 references (${formatBytes(leftBytes)}) from this project. It cannot be undone.` && ask.buttons.some((b) => b.text === "Delete 3 references permanently"), ask.warning);
    check("4", "asking deletes nothing", same(trashedFiles(), filesBefore) && trashItems().length === 3, trashedFiles());

    await dlg("Empty the Trash").locator(".modal-actions button", { hasText: "Cancel" }).click();
    await sleep(300);
    check("4", "Cancel returns to the Trash with everything still in it", (await dlg("Trash").count()) === 1 && same(trashedFiles(), filesBefore) && (await dialogState("Trash")).trashed.length === 3);

    await dlg("Trash").locator(".modal-actions button", { hasText: "Empty Trash" }).click();
    await dlg("Empty the Trash").waitFor({ timeout: 5000 });
    await dlg("Empty the Trash").locator(".modal-actions button", { hasText: "Delete 3 references permanently" }).click();
    await waitTrashLabel(0, 0);
    await until(() => trashItems().length === 0, 8000);
    await sleep(300);
    const emptied = await dialogState("Trash");
    await shot("10-trash-emptied");
    check("4", "after confirming, the trashed files are permanently gone from the project folder", trashItems().length === 0 && same(trashedFiles(), []) && !exists("references/spare.png") && !exists("references/extra (2).png"), trashedFiles());
    check("4", "…the Trash reads empty, and nothing else was touched", /The Trash is empty/.test(emptied?.text ?? "") && (await panel()).trash === "Trash (0)" && same([...refNames()].sort(), [...IN_USE, "Loose clip"].sort()) && ["references/hero.png", "references/car-pass.mp4", "references/mood.png", "references/cutaway.mp4", "references/loose-clip.mp4", "references/suite-pick.png", "references/model-pick.png"].every(exists), { names: refNames(), label: (await panel()).trash });
    await closeTrash();
    await shot("11-design-at-the-end");
    check("4", "no error was shown anywhere along the way", (await panel()).errors.length === 0, (await panel()).errors);
  }

  await replacedPictureChecks();

  /* ================= Item 2: a store the purge can't read ================= */
  {
    const before = JSON.stringify(saved());
    fs.rmSync(model3dFile);
    fs.mkdirSync(model3dFile); // there, but not readable as a file
    await page.locator(".prod-ref-purge-btn").click();
    await dlg(PURGE).waitFor({ timeout: 5000 });
    await until(async () => ((await dialogState(PURGE))?.alerts.length ?? 0) > 0, 8000);
    const blocked = await dialogState(PURGE);
    await shot("12-purge-stopped-by-unreadable-store");
    check("2", "when a store it must check can't be read, the purge stops and says so instead of guessing", /Couldn't read the 3D Suite/.test(blocked?.alerts[0] ?? "") && !/remote method/.test(blocked?.alerts[0] ?? "") && !blocked.buttons.some((b) => /Move/.test(b.text)) && JSON.stringify(saved()) === before && exists("references/loose-clip.mp4"), blocked);
    await dlg(PURGE).locator(".modal-actions button", { hasText: "Close" }).click();
    await sleep(300);
    fs.rmdirSync(model3dFile);
  }

  check("clean", "no page errors were logged", problems.length === 0, problems.join(" | "));
} catch (e) {
  check("run", "the run finished", false, String(e?.stack ?? e));
  try {
    await shot("zz-at-failure");
  } catch {
    /* the window may be gone */
  }
} finally {
  if (run) await quit(run).catch(() => {});
  const failed = checks.filter((c) => !c.ok);
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale, checks, problems }, null, 2));
  console.log(`\n${checks.length - failed.length} of ${checks.length} passed. Report: ${path.join(outDir, "report.json")}`);
  exitCode = failed.length ? 1 : 0;
  try {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* Windows may hold a file a moment longer */
  }
}
process.exit(exitCode);
