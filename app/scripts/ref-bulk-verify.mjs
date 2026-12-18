/**
 * Bulk actions for references on the Design page, in the BUILT app, with the real mouse and keyboard.
 * Asked by Chuck (2026-12-17): "selecting multiple and right click and saving saves them all. Maybe also bulk
 * renaming and bulk deleting."
 *
 * Seeded production: eight references in three groups (Uncategorized: Alpha, Bravo, Charlie clip, Delta;
 * Vehicles: Echo, Foxtrot clip; Locations: Golf, Hero 2), pictures and two videos. Bravo's stored file has
 * another name (first-name.png). Shot 0100 cites Alpha and Bravo.
 *
 * Checks
 *   - Selection: Ctrl+click three, Shift+click the sixth (across a category) → "6 selected"; a plain click
 *     selects one; Esc and a click on empty space clear; Ctrl+A takes every reference shown, and under a
 *     filter only what the filter shows; a filter that hides selected references takes them out, and says so.
 *   - The right-click menu acts on the selection and says the count; on a tile outside it, that tile alone.
 *   - Save 6 references…: one folder question, one file each named after the reference; a second save makes
 *     no duplicates; one reference whose file is missing is reported by name and the other five are saved,
 *     and Retry saves just that one into the same folder with no second question.
 *   - Rename 6 references…: the preview shows every old → new name and flags a taken one; Cancel changes
 *     nothing; Rename gives Hero 1 … Hero 6 in page order with ids, categories, files and cards as they were
 *     and the prompt's tags following; one Undo puts all six names back.
 *   - Delete: the Delete key asks once ("Delete 6 references?"), naming those in use; Cancel changes nothing;
 *     confirmed, all six are in the Trash; one Undo brings them back with their files.
 *   - Dragging one of two selected tiles onto a category moves both; a restart keeps the names.
 *
 * (A hidden run never shows a folder dialog: it answers with the folder this script names in
 * CASCADE_TEST_DIALOG_FOLDER and logs the question to main.log, which is how "asked once" is counted.)
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-bulk-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9382]
 *
 * Output: <out>/<timestamp>-ref-bulk-<scale>/*.png and report.json. Exit 1 if a check fails.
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
const port = Number(arg("--port", "9382"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-bulk-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refbulk-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refbulk-scratch-"));
const folder = path.join(scratch, "Ref bulk");
const exportDir = path.join(scratch, "saved to disk");
fs.mkdirSync(exportDir, { recursive: true });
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
const picture = (rel, color) => ff(["-f", "lavfi", "-i", `color=${color}:s=640x360`, "-frames:v", "1"], path.join(folder, rel));
const clip = (rel) => ff(["-f", "lavfi", "-i", "testsrc=d=2:s=320x180:r=24", "-pix_fmt", "yuv420p", "-c:v", "libx264"], path.join(folder, rel));
picture("references/alpha.png", "0xcc2222");
picture("references/first-name.png", "0x2244cc");
clip("references/import-0042.mp4");
picture("references/delta.png", "0x22aa44");
picture("references/echo.png", "0xaa8833");
clip("references/foxtrot.mp4");
picture("references/golf.png", "0x8833aa");
picture("references/hero-two.png", "0x118888");
picture("boards/s1.jpg", "0x555555");

const REFS = [
  { id: "r-alpha", name: "Alpha", imagePath: "references/alpha.png", shotIds: [], purpose: "subject", visualSummary: "The lead, front view." },
  { id: "r-bravo", name: "Bravo", imagePath: "references/first-name.png", shotIds: [] },
  { id: "r-clip", name: "Charlie clip", media: "video", mediaPath: "references/import-0042.mp4", shotIds: [] },
  { id: "r-delta", name: "Delta", imagePath: "references/delta.png", shotIds: [] },
  { id: "r-echo", name: "Echo", categoryId: "cat-veh", imagePath: "references/echo.png", shotIds: [] },
  { id: "r-fox", name: "Foxtrot clip", categoryId: "cat-veh", media: "video", mediaPath: "references/foxtrot.mp4", shotIds: [] },
  { id: "r-golf", name: "Golf", categoryId: "cat-loc", imagePath: "references/golf.png", shotIds: [] },
  { id: "r-hero2", name: "Hero 2", categoryId: "cat-loc", imagePath: "references/hero-two.png", shotIds: [] },
];
const ALL = REFS.map((r) => r.id);
const SIX = ["r-alpha", "r-bravo", "r-clip", "r-delta", "r-echo", "r-fox"];
const PROMPT = "@[Alpha] meets @[Bravo], then @[Golf] stays.";

const now = new Date().toISOString();
const layout = { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, videoprompt: { x: 860, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1700, y: 0 } } };
const doc = path.join(userData, "productions", "refbulk.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "refbulk", name: "Ref bulk", folder, createdAt: now, updatedAt: now }, currentStep: 2,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: PROMPT, promptManual: true, graphLayout: layout,
      graphImageGens: [{ path: "boards/s1.jpg", prompt: "", model: "m", at: now }], graphImageGenIndex: 0, graphOutputSource: "imagegen" },
  ] }],
  referenceCategories: [{ id: "cat-veh", name: "Vehicles" }, { id: "cat-loc", name: "Locations" }],
  references: REFS,
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const saved = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const refs = () => saved().references ?? [];
const names = () => refs().map((r) => r.name);
const refOf = (id) => refs().find((r) => r.id === id);
const promptNow = () => saved().scenes[0].shots[0].prompt;
const inProject = (rel) => path.join(folder, rel);
const exported = () => fs.readdirSync(exportDir).sort();
const trashed = () => {
  const root = inProject("trash/references");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((f) => fs.readdirSync(path.join(root, f)).filter((n) => n !== "item.json")).sort();
};
const mainLog = () => {
  try {
    return fs.readFileSync(path.join(userData, "main.log"), "utf8");
  } catch {
    return "";
  }
};
/** How many times a folder was asked for since `mark` (a hidden run logs each question instead of showing it). */
const folderQuestionsSince = (mark) => mainLog().slice(mark).split(/\r?\n/).filter((l) => l.includes("dialog.showOpenDialog")).length;

/* ---------- app control ---------- */
const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_TEST_DIALOG_FOLDER: exportDir };
delete env.ELECTRON_RUN_AS_NODE;
let page;
async function launch() {
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [offline, ...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd: scratch, env, stdio: "ignore" });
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
  return { child, browser };
}
/** Quit as a person does (close the window), so what was saved is what a restart reads. */
async function quit({ child, browser }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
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

async function openDesign() {
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Design" }).first().click();
  const head = page.locator(".prod-design-head", { hasText: "References" }).first();
  await head.waitFor({ timeout: 10_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await page.locator("figure.prod-ref[data-ref-id]").first().waitFor({ timeout: 10_000 });
  await sleep(600);
}

/* ---------- the Design page ---------- */
const tileSel = (id) => `figure.prod-ref[data-ref-id="${id}"]`;
const pageState = () =>
  page.evaluate(() => ({
    order: [...document.querySelectorAll(".prod-category-list figure[data-ref-id]")].map((f) => f.dataset.refId),
    names: [...document.querySelectorAll(".prod-category-list figure[data-ref-id] input.prod-ref-name")].map((i) => i.value),
    selected: [...document.querySelectorAll(".prod-category-list figure[data-ref-id].selected")].map((f) => f.dataset.refId),
    count: document.querySelector(".prod-ref-selection-count")?.textContent ?? null,
    bar: document.querySelector(".prod-ref-selection")?.textContent ?? null,
    trash: document.querySelector(".prod-ref-trash-btn")?.textContent?.trim() ?? null,
    error: document.querySelector(".prod-error, .prod-err")?.textContent ?? null,
  }));
/**
 * A point on a tile's picture that nothing else covers (the hover buttons and the in-use chip lie over parts of
 * it): where a person would press to select the tile.
 */
async function picturePoint(id) {
  await page.locator(tileSel(id)).scrollIntoViewIfNeeded();
  await sleep(120);
  const point = await page.evaluate((sel) => {
    const figure = document.querySelector(sel);
    const media = figure?.firstElementChild;
    if (!media) return null;
    const box = media.getBoundingClientRect();
    for (const [fx, fy] of [[0.5, 0.8], [0.2, 0.85], [0.8, 0.85], [0.5, 0.6], [0.3, 0.5]]) {
      const x = box.left + box.width * fx;
      const y = box.top + box.height * fy;
      const at = document.elementFromPoint(x, y);
      if (at && figure.contains(at) && !at.closest("button, input, select, a, figcaption")) return { x, y };
    }
    return null;
  }, tileSel(id));
  if (!point) throw new Error(`no free point on the tile ${id}`);
  return point;
}
async function clickTile(id, modifier) {
  const p = await picturePoint(id);
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.click(p.x, p.y);
  if (modifier) await page.keyboard.up(modifier);
  await sleep(150);
}
async function rightClickTile(id) {
  const p = await picturePoint(id);
  await page.mouse.click(p.x, p.y, { button: "right" });
  await until(() => page.locator(".prod-ref-menu").isVisible(), 3000);
}
const menuItems = () => page.evaluate(() => [...document.querySelectorAll(".prod-ref-menu .ctx-item")].map((b) => (b.querySelector("span")?.textContent ?? b.textContent).trim()));
async function menuClick(label) {
  await page.locator(".prod-ref-menu .ctx-item", { hasText: label }).first().click();
  await sleep(200);
}
async function selectSix() {
  await page.keyboard.press("Escape");
  await clickTile("r-alpha", "Control");
  await clickTile("r-bravo", "Control");
  await clickTile("r-clip", "Control");
  await clickTile("r-fox", "Shift");
}
const dialog = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`);
const dialogText = (label) => dialog(label).evaluate((d) => d.textContent ?? "").catch(() => "");
const listIn = (label, list) => dialog(label).locator(`ul[aria-label="${list}"] li`).evaluateAll((items) => items.map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim())).catch(() => []);
const pressIn = (label, text) => dialog(label).locator("button", { hasText: text }).first().click();
/** Click a point in the references section that has nothing on it: no tile, field, button or label. */
async function clickEmptySpace() {
  await page.locator(".prod-ref-filters").scrollIntoViewIfNeeded();
  const point = await page.evaluate(() => {
    // Several parts of the Design page share the class; the references are the one with the category list.
    const section = document.querySelector(".prod-category-list").closest(".prod-refs");
    const box = section.getBoundingClientRect();
    for (let y = Math.max(box.top, 0) + 6; y < Math.min(box.bottom, window.innerHeight) - 6; y += 9) {
      for (let x = box.right - 8; x > box.left + 8; x -= 23) {
        const at = document.elementFromPoint(x, y);
        if (at && section.contains(at) && !at.closest("figure, input, button, textarea, select, a, label, .prod-ref-selection")) return { x, y, on: `${at.tagName.toLowerCase()}.${at.className}` };
      }
    }
    return null;
  });
  if (!point) throw new Error("no empty space found in the references section");
  await page.mouse.click(point.x, point.y);
  await sleep(150);
  return point;
}
const filter = async (group, label) => {
  await page.locator(`.prod-ref-seg[aria-label="${group}"] [role="radio"]`, { hasText: new RegExp(`^${label}$`) }).click();
  await sleep(250);
};
const pressUndo = async (label = "Undo") => {
  await page.locator("button", { hasText: new RegExp(`^${label}$`) }).first().click();
  await sleep(700);
};

/* ---------- the run ---------- */
let run;
let exitCode = 1;
try {
  run = await launch();
  await openDesign();
  {
    const s = await pageState();
    check("open", "the page shows the eight references in their groups", same(s.order, ALL), s.order);
  }

  /* Selection */
  {
    await clickTile("r-alpha", "Control");
    await clickTile("r-bravo", "Control");
    await clickTile("r-clip", "Control");
    const three = await pageState();
    await clickTile("r-fox", "Shift");
    const six = await pageState();
    await shot("b-01-six-selected");
    check("select", 'Ctrl+click three, then Shift+click the sixth: the count reads "6 selected"', three.count === "3 selected" && six.count === "6 selected" && same(six.selected, SIX), { three: three.count, six: six.count, selected: six.selected });
    check("select", "the range runs in the order shown, on into the next category (Echo and Foxtrot clip are in Vehicles)", six.selected.includes("r-echo") && six.selected.includes("r-fox") && !six.selected.includes("r-golf"), six.selected);

    await rightClickTile("r-clip");
    const items = await menuItems();
    const kept = await pageState();
    await shot("b-02-menu-for-six");
    check("menu", 'the right-click menu on the selection says "Save 6 references…" and counts every action', same(items, ["Save 6 references…", "Rename 6 references…", "Move 6 references to", "Delete 6 references…"]) && same(kept.selected, SIX), items);
    await page.keyboard.press("Escape");
    await sleep(150);
    const afterEsc = await pageState();
    check("menu", "Esc closes the menu and keeps the selection", (await page.locator(".prod-ref-menu").count()) === 0 && same(afterEsc.selected, SIX), afterEsc.selected);

    await rightClickTile("r-golf");
    const single = await menuItems();
    const one = await pageState();
    await shot("b-03-menu-for-one");
    check("menu", "right-clicking a reference outside the selection selects just that one and offers the same actions for it", same(one.selected, ["r-golf"]) && one.count === "1 selected" && single[0] === "Save image as…" && single.includes("Rename…") && single.includes("Delete reference"), { selected: one.selected, items: single });
    await page.keyboard.press("Escape");
  }

  /* Save N references… */
  {
    await selectSix();
    let mark = mainLog().length;
    await rightClickTile("r-alpha");
    await menuClick("Save 6 references");
    const reported = await until(() => dialog("Save references").isVisible(), 8000);
    const text = await dialogText("Save references");
    await shot("b-04-saved-six");
    const want = ["Alpha.png", "Bravo.png", "Charlie clip.mp4", "Delta.png", "Echo.png", "Foxtrot clip.mp4"];
    check("save", "Save 6 references… asks for the folder once and writes six files, each named after its reference", reported && same(exported(), want) && folderQuestionsSince(mark) === 1 && /Saved 6 references/.test(text), { files: exported(), questions: folderQuestionsSince(mark), text });
    check("save", "a copy carries the reference's name and the stored file's bytes (Bravo is stored as first-name.png)", fs.existsSync(path.join(exportDir, "Bravo.png")) && fs.readFileSync(path.join(exportDir, "Bravo.png")).equals(fs.readFileSync(inProject("references/first-name.png"))) && fs.readFileSync(path.join(exportDir, "Charlie clip.mp4")).equals(fs.readFileSync(inProject("references/import-0042.mp4"))));
    await pressIn("Save references", "Done");
    const still = await pageState();
    check("save", "the selection and the project are as they were", same(still.selected, SIX) && same(names(), REFS.map((r) => r.name)), { selected: still.selected, names: names() });

    mark = mainLog().length;
    await rightClickTile("r-alpha");
    await menuClick("Save 6 references");
    await until(() => dialog("Save references").isVisible(), 8000);
    const again = await dialogText("Save references");
    check("save", "saving the same selection a second time makes no duplicates, and says the files were already there", same(exported(), want) && /6 were already there, the same file, so no second copy was made/.test(again), { files: exported(), again });
    await pressIn("Save references", "Done");

    // One bad item: Delta's file goes missing from the project folder.
    for (const f of exported()) fs.rmSync(path.join(exportDir, f));
    const deltaBytes = fs.readFileSync(inProject("references/delta.png"));
    fs.rmSync(inProject("references/delta.png"));
    mark = mainLog().length;
    await rightClickTile("r-alpha");
    await menuClick("Save 6 references");
    await until(() => dialog("Save references").isVisible(), 8000);
    const failedList = await listIn("Save references", "References that were not saved");
    const head = await dialog("Save references").locator("h3").textContent();
    await shot("b-05-one-not-saved");
    check("partial", "one reference whose file is missing does not stop the other five, and is named with the reason", head === "1 of 6 references was not saved" && failedList.length === 1 && /^Delta.*missing from the project folder/.test(failedList[0]) && same(exported(), want.filter((f) => f !== "Delta.png")), { head, failedList, files: exported() });
    fs.writeFileSync(inProject("references/delta.png"), deltaBytes);
    await pressIn("Save references", "Retry");
    const retried = await until(async () => (await dialog("Save references").locator("h3").textContent()) === "Saved 6 references", 8000);
    check("partial", "Retry saves just the one that failed, into the same folder, without asking for it again", retried && same(exported(), want) && folderQuestionsSince(mark) === 1, { files: exported(), questions: folderQuestionsSince(mark) });
    await pressIn("Save references", "Done");
  }

  /* Rename N references… */
  {
    const before = JSON.stringify(saved().references);
    await rightClickTile("r-alpha");
    await menuClick("Rename 6 references");
    await until(() => dialog("Rename 6 references").isVisible(), 5000);
    await page.keyboard.type("Hero");
    await sleep(300);
    const preview = await listIn("Rename 6 references", "Old name and new name of each reference");
    await shot("b-06-rename-preview");
    check("rename", "the preview shows every old name beside its new one, in the order shown, before anything changes", preview.length === 6 && /^Alpha→Hero 1$/.test(preview[0]) && /^Charlie clip→Hero 3$/.test(preview[2]) && /^Foxtrot clip→Hero 6$/.test(preview[5]) && JSON.stringify(saved().references) === before, preview);
    check("rename", 'a name another reference has is flagged and numbered, not overwritten ("Hero 2" exists → Hero 2.001)', /^Bravo→Hero 2\.001.*another reference/.test(preview[1]), preview[1]);
    await pressIn("Rename 6 references", "Cancel");
    await sleep(300);
    const cancelled = await pageState();
    check("rename", "Cancel changes nothing", JSON.stringify(saved().references) === before && same(cancelled.names, REFS.map((r) => r.name)) && same(cancelled.selected, SIX), cancelled.names);

    await rightClickTile("r-alpha");
    await menuClick("Rename 6 references");
    await until(() => dialog("Rename 6 references").isVisible(), 5000);
    await page.keyboard.type("Hero");
    await page.keyboard.press("Enter");
    await until(async () => (await dialog("Rename 6 references").count()) === 0, 8000);
    await until(() => names()[0] === "Hero 1", 5000);
    const want = ["Hero 1", "Hero 2.001", "Hero 3", "Hero 4", "Hero 5", "Hero 6", "Golf", "Hero 2"];
    const shown = await pageState();
    await shot("b-07-renamed");
    check("rename", "Rename: Hero 1 … Hero 6 in the order shown, on the page and on disk", same(names(), want) && same(shown.names, want), { disk: names(), page: shown.names });
    const untouched = REFS.every((r) => {
      const n = refOf(r.id);
      return n && n.categoryId === r.categoryId && n.imagePath === r.imagePath && n.mediaPath === r.mediaPath && n.purpose === r.purpose && n.visualSummary === r.visualSummary;
    });
    check("rename", "ids, order, categories, files and cards are as they were; the prompt's tags follow the new names", untouched && same(refs().map((r) => r.id), ALL) && promptNow() === "@[Hero 1] meets @[Hero 2.001], then @[Golf] stays.", { prompt: promptNow() });
    check("rename", "the same six are still selected, under their new names", same(shown.selected, SIX), shown.selected);

    await pressUndo("Undo");
    await until(() => names()[0] === "Alpha", 5000);
    const undone = await pageState();
    check("rename", "one Undo puts all six names back, and the prompt with them", same(names(), REFS.map((r) => r.name)) && same(undone.names, REFS.map((r) => r.name)) && promptNow() === PROMPT, { disk: names(), prompt: promptNow() });
    await pressUndo("Redo");
    await until(() => names()[0] === "Hero 1", 5000);
    check("rename", "Redo renames them again", same(names(), want), names());
  }

  /* The gestures that were there before */
  {
    await page.keyboard.press("Escape");
    await sleep(150);
    await clickTile("r-delta");
    const one = await pageState();
    check("gestures", "a plain click selects one reference", same(one.selected, ["r-delta"]) && one.count === "1 selected", one);
    await page.keyboard.press("Escape");
    await sleep(150);
    const none = await pageState();
    check("gestures", "Esc clears the selection", none.selected.length === 0 && none.bar === null, none);

    await clickTile("r-delta");
    await page.keyboard.press("Control+a");
    await sleep(200);
    const all = await pageState();
    await shot("b-08-ctrl-a");
    check("gestures", "Ctrl+A selects every reference shown", same(all.selected, ALL) && all.count === "8 selected", all.selected);
    const empty = await clickEmptySpace();
    const cleared = await pageState();
    check("gestures", "a click on empty space clears the selection", cleared.selected.length === 0, { clicked: empty, selected: cleared.selected });

    await selectSix();
    await filter("Media type", "Images");
    const filtered = await pageState();
    await shot("b-09-filter-hides-part-of-the-selection");
    check("filter", "a filter that hides two of the six takes them out of the selection, and the bar says so", same(filtered.selected, ["r-alpha", "r-bravo", "r-delta", "r-echo"]) && filtered.count === "4 selected" && /2 references left the selection because they are no longer shown/.test(filtered.bar ?? ""), filtered);
    await rightClickTile("r-alpha");
    const items = await menuItems();
    check("filter", "…and the menu acts on, and counts, only the four still shown", items[0] === "Save 4 references…", items);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await filter("Media type", "Videos");
    await clickTile("r-clip");
    await page.keyboard.press("Control+a");
    await sleep(200);
    const videos = await pageState();
    check("filter", "Ctrl+A under a filter selects only what the filter shows (the two videos)", same(videos.selected, ["r-clip", "r-fox"]) && videos.count === "2 selected", videos.selected);
    await page.keyboard.press("Escape");
    await filter("Media type", "All");

    // Dragging one of two selected tiles carries both: onto the Locations panel.
    await clickTile("r-alpha", "Control");
    await clickTile("r-bravo", "Control");
    const from = await picturePoint("r-alpha");
    const panel = page.locator(".prod-category", { has: page.locator('input.prod-category-name[value="Locations"]') }).first();
    const pb = await panel.locator(".prod-category-count").boundingBox();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 12, { steps: 4 });
    await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2, { steps: 14 });
    await page.mouse.up();
    await until(() => refOf("r-alpha")?.categoryId === "cat-loc" && refOf("r-bravo")?.categoryId === "cat-loc", 5000);
    check("gestures", "dragging one of two selected tiles onto a category moves both (the selection travels together)", refOf("r-alpha")?.categoryId === "cat-loc" && refOf("r-bravo")?.categoryId === "cat-loc" && refOf("r-delta")?.categoryId === undefined, refs().map((r) => [r.name, r.categoryId ?? ""]));
    // Back where they were, through the menu's Move to.
    await rightClickTile("r-alpha");
    await menuClick("Move 2 references to");
    await menuClick("Uncategorized");
    await until(() => !refOf("r-alpha")?.categoryId && !refOf("r-bravo")?.categoryId, 5000);
    check("menu", "Move 2 references to ▸ Uncategorized puts both back", !refOf("r-alpha")?.categoryId && !refOf("r-bravo")?.categoryId, refs().map((r) => [r.name, r.categoryId ?? ""]));
    await page.keyboard.press("Escape");
  }

  /* Delete */
  {
    // The six again, wherever the moves above left them in the order.
    await page.keyboard.press("Escape");
    for (const id of SIX) await clickTile(id, "Control");
    const six = await pageState();
    await page.keyboard.press("Delete");
    const asked = await until(() => dialog("Delete 6 references").isVisible(), 5000);
    await until(async () => (await listIn("Delete 6 references", "References in use")).length > 0, 6000);
    const text = await dialogText("Delete 6 references");
    const inUse = await listIn("Delete 6 references", "References in use");
    await shot("b-10-delete-question");
    check("delete", 'the Delete key asks once: "Delete 6 references?", saying they go to the Trash and can be restored', asked && six.selected.length === 6 && /Delete 6 references\?/.test(text) && /They move to the Trash/.test(text) && /can be restored from there/.test(text), text);
    check("delete", "…and names the ones in use, in a single delete's words", inUse.length === 2 && /^Hero 1/.test(inUse[0]) && /^Hero 2\.001/.test(inUse[1]) && /Deleting removes them from those places, or leaves them without it/.test(text), inUse);
    await pressIn("Delete 6 references", "Cancel");
    await sleep(300);
    check("delete", "Cancel changes nothing", refs().length === 8 && trashed().length === 0 && (await pageState()).selected.length === 6, { refs: refs().length, trash: trashed() });

    await page.keyboard.press("Delete");
    await until(() => dialog("Delete 6 references").isVisible(), 5000);
    const confirm = dialog("Delete 6 references").locator("button.danger");
    await until(() => confirm.isEnabled(), 6000);
    await confirm.click();
    await until(() => refs().length === 2, 8000);
    await sleep(500);
    const after = await pageState();
    await shot("b-11-six-deleted");
    check("delete", "confirmed: the six are gone from the page and their files are in the project Trash", same(names(), ["Golf", "Hero 2"]) && same(after.names, ["Golf", "Hero 2"]) && trashed().length === 6 && /Trash \(6/.test(after.trash ?? ""), { names: names(), trash: trashed(), button: after.trash });
    check("delete", "no dialog is left open and nothing is selected", (await page.locator('[role="dialog"][aria-label^="Delete"]').count()) === 0 && after.bar === null, after.bar);

    await pressUndo("Undo");
    await until(() => refs().length === 8, 8000);
    await sleep(500);
    const back = await pageState();
    check("delete", "one Undo brings all six back, with their files", refs().length === 8 && back.names.length === 8 && trashed().length === 0 && ["references/alpha.png", "references/first-name.png", "references/import-0042.mp4", "references/delta.png", "references/echo.png", "references/foxtrot.mp4"].every((rel) => fs.existsSync(inProject(rel))), { names: names(), trash: trashed() });
  }

  /* Restart */
  {
    const before = JSON.stringify(refs().map((r) => [r.id, r.name]));
    await quit(run);
    run = await launch();
    await openDesign();
    const shown = await pageState();
    await shot("b-12-after-restart");
    check("restart", "after closing and reopening Cascade the names are as they were left", JSON.stringify(refs().map((r) => [r.id, r.name])) === before && ["Hero 1", "Hero 2.001", "Hero 3", "Hero 4", "Hero 5", "Hero 6", "Golf", "Hero 2"].every((n) => shown.names.includes(n)), shown.names);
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
  try {
    fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log"));
  } catch {
    /* no log was written */
  }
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
