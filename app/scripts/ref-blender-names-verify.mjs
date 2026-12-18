/**
 * Reference names the way Blender names things, in the BUILT app, with the real mouse and keyboard.
 * Asked by Chuck (2026-12-18): "Reference names that are the same get renamed with _dup at the end. Lets replace
 * this with Blenders .001, .002 way of doing it. Lets also use Blenders functionality, when removing .001 from a
 * duplicate, it should be applied to the other version so that the names stay different."
 *
 * Seeded production, as a build from before 2026-12-17 left it (schema 3): Hero, Hero_dup (in People, with a
 * card and an alias), Hero_dup_dup (a video, in Sets), Lamp_dup (no "Lamp" left), Villain, and three for the
 * bulk rename (Take 1, Take 1.001, Spare). Shot 0100 cites Hero, Hero_dup and Villain.
 *
 * Checks
 *   - migrate: on opening, the old names are Hero.001, Hero.002 and Lamp, on the page and on disk; ids, order,
 *     categories, files and cards are as they were; the old names are aliases; the prompt cites the new names;
 *     the project as it was is kept in a backup.
 *   - swap: "Hero.001" renamed to "Hero" on its tile: it is Hero, the old Hero is Hero.001, nothing else of
 *     either changes; in the node view each chip keeps its place and its wire; one Undo puts both names back.
 *   - suffix: "Villain" renamed to "Hero": it becomes Hero.003 and the three Heroes are untouched.
 *   - new: three saves all named "Gondola" are Gondola, Gondola.001, Gondola.002, and the popup says so before
 *     Save; a save left at its suggestion is "Saved Ref".
 *   - lowest: with Gondola.001 deleted, another "Gondola" becomes Gondola.001.
 *   - bulk: "Rename 2 references…" to "Take": the preview lists the reference that makes room; Rename does it.
 *   - views: the @ menu and the node view's chips show the names of the moment; nothing anywhere says _dup.
 *   - stays: after closing and reopening Cascade every name is as it was left.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-blender-names-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9384]
 *
 * Output: <out>/<timestamp>-ref-blender-names-<scale>/*.png and report.json. Exit 1 if a check fails.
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
const port = Number(arg("--port", "9384"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-blender-names-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refnames-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refnames-scratch-"));
const folder = path.join(scratch, "Ref names");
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
/** A value with every object's keys in one order, so two maps compare by what they hold, not by how they were built. */
const ordered = (v) =>
  Array.isArray(v) ? v.map(ordered) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordered(v[k])])) : v;
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

/* ---------- the project's files ---------- */
const ff = (args, out) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", ...args, out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${out}: ${r.stderr}`);
  return out;
};
const picture = (rel, color) => ff(["-f", "lavfi", "-i", `color=${color}:s=640x360`, "-frames:v", "1"], path.join(folder, rel));
const clip = (rel) => ff(["-f", "lavfi", "-i", "testsrc=d=2:s=320x180:r=24", "-pix_fmt", "yuv420p", "-c:v", "libx264"], path.join(folder, rel));
picture("references/hero.png", "0xcc2222");
picture("references/hero_dup.png", "0x2244cc");
clip("references/hero_dup_dup.mp4");
picture("references/lamp_dup.png", "0x22aa44");
picture("references/villain.png", "0x333333");
picture("references/take-1.png", "0xaa8833");
picture("references/take-1b.png", "0x8833aa");
picture("references/spare.png", "0x118888");
picture("boards/s1.jpg", "0x555555");

const REFS = [
  { id: "r-hero", name: "Hero", imagePath: "references/hero.png", shotIds: [], purpose: "subject", visualSummary: "The lead, front view." },
  { id: "r-dup", name: "Hero_dup", categoryId: "cat-people", imagePath: "references/hero_dup.png", shotIds: [], purpose: "environment", visualSummary: "The same street at night.", aliases: ["Night hero"] },
  { id: "r-dup2", name: "Hero_dup_dup", categoryId: "cat-sets", media: "video", mediaPath: "references/hero_dup_dup.mp4", shotIds: [] },
  { id: "r-lamp", name: "Lamp_dup", imagePath: "references/lamp_dup.png", shotIds: [] },
  { id: "r-villain", name: "Villain", categoryId: "cat-sets", imagePath: "references/villain.png", shotIds: [] },
  { id: "r-take1", name: "Take 1", categoryId: "cat-sets", imagePath: "references/take-1.png", shotIds: [] },
  { id: "r-take1b", name: "Take 1.001", categoryId: "cat-sets", imagePath: "references/take-1b.png", shotIds: [] },
  { id: "r-spare", name: "Spare", categoryId: "cat-sets", imagePath: "references/spare.png", shotIds: [] },
];
const IDS = REFS.map((r) => r.id);
/** Each reference's name once the project has been opened by this build. */
const MIGRATED = { "r-hero": "Hero", "r-dup": "Hero.001", "r-dup2": "Hero.002", "r-lamp": "Lamp", "r-villain": "Villain", "r-take1": "Take 1", "r-take1b": "Take 1.001", "r-spare": "Spare" };
const PROMPT = "@[Hero] meets @[Hero_dup] while @[Villain] watches.";

const now = new Date().toISOString();
const layout = { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, videoprompt: { x: 860, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1700, y: 0 } } };
const doc = path.join(userData, "productions", "refnames.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
const SEED = {
  meta: { id: "refnames", name: "Ref names", folder, createdAt: now, updatedAt: now }, currentStep: 2,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: PROMPT, promptManual: true, graphLayout: layout,
      graphImageGens: [{ path: "boards/s1.jpg", prompt: "", model: "m", at: now }], graphImageGenIndex: 0, graphOutputSource: "imagegen" },
  ] }],
  referenceCategories: [{ id: "cat-people", name: "People" }, { id: "cat-sets", name: "Sets" }],
  references: REFS,
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  schemaVersion: 3,
};
fs.writeFileSync(doc, JSON.stringify(SEED));

const saved = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const refs = () => saved().references ?? [];
const byId = () => Object.fromEntries(refs().map((r) => [r.id, r.name]));
const refNamed = (name) => refs().find((r) => r.name === name);
const promptNow = () => saved().scenes[0].shots[0].prompt;
/** A reference without what a rename may change: what must stay exactly as it was. */
const rest = (r) => JSON.stringify({ ...r, name: undefined, aliases: undefined });
const restOf = (ids) => Object.fromEntries(refs().filter((r) => ids.includes(r.id)).map((r) => [r.id, rest(r)]));
const dupAnywhere = () => refs().filter((r) => /_dup/i.test(r.name)).map((r) => r.name);

/* ---------- app control ---------- */
const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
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

async function openProject() {
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
}
async function step(name) {
  await page.locator("nav.prod-steps button.prod-step", { hasText: name }).first().click();
  await sleep(700);
}
async function openDesign() {
  await step("Design");
  const head = page.locator(".prod-design-head", { hasText: "References" }).first();
  await head.waitFor({ timeout: 10_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await page.locator("figure.prod-ref[data-ref-id]").first().waitFor({ timeout: 10_000 });
  await sleep(600);
}
async function openStoryboard() {
  await step("Storyboard");
  await page.locator(".prod-board").first().waitFor({ timeout: 15_000 });
  await sleep(900);
}

/* ---------- the Design page ---------- */
const tileSel = (id) => `figure.prod-ref[data-ref-id="${id}"]`;
const pageState = () =>
  page.evaluate(() => ({
    names: Object.fromEntries([...document.querySelectorAll(".prod-category-list figure[data-ref-id]")].map((f) => [f.dataset.refId, f.querySelector("input.prod-ref-name")?.value ?? null])),
    order: [...document.querySelectorAll(".prod-category-list figure[data-ref-id]")].map((f) => f.dataset.refId),
    error: document.querySelector(".prod-error, .prod-err")?.textContent ?? null,
  }));
/** Rename on the tile as a person does: click into the name, replace it, Enter. */
async function renameOnTile(id, name) {
  const field = page.locator(`${tileSel(id)} input.prod-ref-name`);
  await field.scrollIntoViewIfNeeded();
  await field.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await sleep(300);
}
/** A point on a tile's picture that nothing else covers: where a person would press to select the tile. */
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
async function menuClick(label) {
  await page.locator(".prod-ref-menu .ctx-item", { hasText: label }).first().click();
  await sleep(200);
}
const dialog = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`);
const listIn = (label, list) => dialog(label).locator(`ul[aria-label="${list}"] li`).evaluateAll((items) => items.map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim())).catch(() => []);
const pressUndo = async (label = "Undo") => {
  await page.locator("button", { hasText: new RegExp(`^${label}$`) }).first().click();
  await sleep(700);
};

/* ---------- the save popup (Storyboard: right-click a shot, Save as reference) ---------- */
const NAME = "form.modal > input.name-prompt-input";
const waitPopup = () => until(() => page.locator("#name-prompt-category").isVisible(), 10_000);
const waitPopupClosed = () => until(async () => !(await page.locator("form.modal .name-prompt-input").count()), 10_000);
const popup = () =>
  page.evaluate(() => ({
    name: document.querySelector("form.modal > input.name-prompt-input")?.value ?? null,
    note: [...document.querySelectorAll("form.modal .name-prompt-note")].map((e) => e.textContent).join(" | "),
  }));
async function menuSave(num) {
  const board = page.locator(".prod-board", { has: page.locator(".prod-board-number", { hasText: num }) }).first();
  await board.scrollIntoViewIfNeeded();
  await board.locator(".prod-board-number").click({ button: "right" });
  await page.locator(".session-context-menu button", { hasText: "Save as reference" }).first().click();
  return waitPopup();
}
/** Save shot 0100's picture as a reference under `name` (null: leave the suggestion). What the popup said first. */
async function saveAs(name) {
  await menuSave("0100");
  const offered = await popup();
  if (name !== null) {
    await until(() => page.evaluate((sel) => document.activeElement === document.querySelector(sel), NAME), 3000);
    await page.keyboard.type(name);
    await sleep(150);
  }
  const said = await popup();
  await page.keyboard.press("Enter");
  await waitPopupClosed();
  await sleep(400);
  return { offered: offered.name, note: said.note };
}

/* ---------- the node view ---------- */
const nodeSel = (id) => `.react-flow__node[data-id="${id}"]`;
const boardEval = (num, fn) =>
  page.evaluate(({ num, fn }) => {
    const b = [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === num);
    // eslint-disable-next-line no-new-func
    return b ? new Function("b", fn)(b) : "no board";
  }, { num, fn });
async function openGraph(num) {
  await boardEval(num, `b.querySelector(".prod-board-nodes").click(); return "ok";`);
  await page.locator(nodeSel("composer")).waitFor({ timeout: 15_000 });
  await sleep(2000);
}
async function closeGraph() {
  await page.evaluate(() => [...document.querySelectorAll(".prod-graph-overlay .prod-btn")].find((b) => b.textContent.trim() === "Close")?.click());
  await sleep(800);
}
/** The image prompt node: its chips in the order of the text, and which reference's wire holds each socket. */
async function composer() {
  const chips = await page.evaluate((sel) => [...(document.querySelector(sel)?.querySelectorAll(".prompt-tag-chip") ?? [])].map((c) => (c.dataset.tag ?? "").replace(/^@\[|\]$/g, "")), nodeSel("composer"));
  const wires = await page.evaluate(() => [...document.querySelectorAll(".react-flow__edge")].map((e) => e.getAttribute("data-id") ?? (e.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "")));
  const places = Object.fromEntries(wires.flatMap((id) => { const m = /^e-(.+)-composer-(\d+)$/.exec(id); return m ? [[m[2], m[1]]] : []; }).sort((a, b) => a[0] - b[0]));
  const refNodes = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.react-flow__node[data-id^="ref:"]')].map((n) => [n.dataset.id, n.querySelector("input")?.value ?? n.textContent?.trim() ?? ""])));
  return { chips, places, refNodes };
}

/* ---------- the run ---------- */
let run;
let exitCode = 1;
try {
  run = await launch();
  await openProject();
  await openDesign();

  /* migrate */
  let afterMigration;
  {
    const s = await pageState();
    await shot("n-01-design-after-migration");
    check("migrate", "the Design page shows Hero, Hero.001, Hero.002 and Lamp where the old build had _dup names", same(s.names, MIGRATED) && same(s.order.slice().sort(), IDS.slice().sort()), s.names);
    check("migrate", "on disk the names are the same, each on the reference it was on, in the same order", same(byId(), MIGRATED) && same(refs().map((r) => r.id), IDS) && saved().schemaVersion === 4, { names: byId(), schema: saved().schemaVersion });
    const seedRest = Object.fromEntries(REFS.map((r) => [r.id, rest(r)]));
    check("migrate", "ids, categories, files and cards are exactly as they were", same(restOf(IDS), seedRest), restOf(IDS));
    const aliases = Object.fromEntries(refs().filter((r) => r.aliases).map((r) => [r.id, r.aliases]));
    check("migrate", "each old name stays as an alias, beside any it had", same(aliases, { "r-dup": ["Night hero", "Hero_dup"], "r-dup2": ["Hero_dup_dup"], "r-lamp": ["Lamp_dup"] }), aliases);
    check("migrate", "the prompt that cited @[Hero_dup] cites @[Hero.001]", promptNow() === "@[Hero] meets @[Hero.001] while @[Villain] watches.", promptNow());
    const backup = path.join(userData, "productions", "pre-migration", "refnames-v3.json");
    const kept = fs.existsSync(backup) ? JSON.parse(fs.readFileSync(backup, "utf8")).references.map((r) => r.name) : null;
    check("migrate", "the project as it was is kept beside it (pre-migration backup)", same(kept, REFS.map((r) => r.name)), kept);
    check("migrate", "no reference is called _dup any more, and no two share a name", dupAnywhere().length === 0 && new Set(refs().map((r) => r.name.toLowerCase())).size === REFS.length, refs().map((r) => r.name));
    afterMigration = restOf(IDS);
  }

  /* the node view before the swap */
  let before;
  {
    await openStoryboard();
    await openGraph("0100");
    before = await composer();
    await shot("n-02-node-view-before-swap");
    check("views", "node view: the prompt's chips read Hero, Hero.001, Villain", same(before.chips, ["Hero", "Hero.001", "Villain"]), before);
    check("views", "node view: each chip has its own socket and wire", same(before.places, { 0: "ref:r-hero", 1: "ref:r-dup", 2: "ref:r-villain" }), before.places);
    await closeGraph();
  }

  /* swap */
  {
    await openDesign();
    await renameOnTile("r-dup", "Hero");
    const done = await until(() => byId()["r-dup"] === "Hero", 8000);
    await until(async () => (await pageState()).names["r-dup"] === "Hero", 5000);
    const s = await pageState();
    await shot("n-03-design-after-swap");
    const want = { ...MIGRATED, "r-dup": "Hero", "r-hero": "Hero.001" };
    check("swap", '"Hero.001" renamed to "Hero": it is Hero, and the old Hero is Hero.001, on the page', done && same(s.names, want) && !s.error, { names: s.names, error: s.error });
    check("swap", "…and on disk, in one save", same(byId(), want), byId());
    check("swap", "both keep their card, category, picture and place in the list; nothing else moved", same(restOf(IDS), afterMigration) && same(refs().map((r) => r.id), IDS), restOf(["r-hero", "r-dup"]));
    check("swap", "the prompt's tags follow their own reference", promptNow() === "@[Hero.001] meets @[Hero] while @[Villain] watches.", promptNow());
    const aliases = Object.fromEntries(refs().filter((r) => r.aliases).map((r) => [r.id, r.aliases]));
    check("swap", "neither answers to the name the other now has (no alias crosses over)", same(aliases["r-dup"], ["Night hero", "Hero_dup"]) && aliases["r-hero"] === undefined, aliases);

    await openStoryboard();
    await openGraph("0100");
    const after = await composer();
    await shot("n-04-node-view-after-swap");
    check("swap", "node view: the chips keep their places and read the new names (Hero.001, Hero, Villain)", same(after.chips, ["Hero.001", "Hero", "Villain"]), after.chips);
    check("swap", "node view: every socket is held by the reference that held it before", same(after.places, before.places), after.places);
    await closeGraph();

    await openDesign();
    await pressUndo("Undo");
    await until(() => byId()["r-dup"] === "Hero.001", 6000);
    const undone = await pageState();
    check("swap", "one Undo puts both names back, and the prompt with them", same(byId(), MIGRATED) && same(undone.names, MIGRATED) && promptNow() === "@[Hero] meets @[Hero.001] while @[Villain] watches.", { disk: byId(), prompt: promptNow() });
    await pressUndo("Redo");
    await until(() => byId()["r-dup"] === "Hero", 6000);
    check("swap", "Redo makes the swap again", same(byId(), want), byId());
  }

  /* suffix */
  {
    const heroes = restOf(["r-hero", "r-dup", "r-dup2"]);
    const heroNames = ["r-hero", "r-dup", "r-dup2"].map((id) => byId()[id]);
    await renameOnTile("r-villain", "Hero");
    const done = await until(() => byId()["r-villain"] === "Hero.003", 8000);
    await until(async () => (await pageState()).names["r-villain"] === "Hero.003", 5000);
    const s = await pageState();
    await shot("n-05-unrelated-gets-a-number");
    check("suffix", '"Villain" renamed to "Hero" becomes Hero.003, the next number free', done && s.names["r-villain"] === "Hero.003", s.names);
    check("suffix", "the three Heroes are untouched: same names, same everything", same(["r-hero", "r-dup", "r-dup2"].map((id) => byId()[id]), heroNames) && same(restOf(["r-hero", "r-dup", "r-dup2"]), heroes), byId());
    check("suffix", "the prompt cites it under its new name", promptNow() === "@[Hero.001] meets @[Hero] while @[Hero.003] watches.", promptNow());
  }

  /* new */
  {
    await openStoryboard();
    const first = await saveAs("Gondola");
    await until(() => !!refNamed("Gondola"), 6000);
    await menuSave("0100");
    await until(() => page.evaluate((sel) => document.activeElement === document.querySelector(sel), NAME), 3000);
    await page.keyboard.type("Gondola");
    await sleep(200);
    const second = await popup();
    await shot("n-06-popup-says-the-final-name");
    await page.keyboard.press("Enter");
    await waitPopupClosed();
    await until(() => !!refNamed("Gondola.001"), 6000);
    const third = await saveAs("Gondola");
    await until(() => !!refNamed("Gondola.002"), 6000);
    const made = refs().filter((r) => /^Gondola/.test(r.name)).map((r) => r.name);
    check("new", "three saves all named Gondola are Gondola, Gondola.001, Gondola.002", same(made, ["Gondola", "Gondola.001", "Gondola.002"]), made);
    check("new", "the popup says the name it will be saved under before Save", /Gondola\.001/.test(second.note) && /Gondola\.002/.test(third.note) && first.note === "", { first: first.note, second: second.note, third: third.note });
    check("new", 'the suggestion for a save nobody names is "Saved Ref"', first.offered === "Saved Ref", first.offered);
    const left = await saveAs(null);
    await until(() => !!refNamed("Saved Ref"), 6000);
    const again = await saveAs(null);
    await until(() => !!refNamed("Saved Ref.001"), 6000);
    check("new", "left at the suggestion twice: Saved Ref, then Saved Ref.001", !!refNamed("Saved Ref") && !!refNamed("Saved Ref.001") && left.offered === "Saved Ref" && again.offered === "Saved Ref.001", { left: left.offered, again: again.offered, names: refs().map((r) => r.name) });
  }

  /* lowest */
  {
    await openDesign();
    const gone = refNamed("Gondola.001").id;
    await rightClickTile(gone);
    await menuClick("Delete reference");
    // In use nowhere: it goes straight to the Trash. (A question would be answered here.)
    const confirm = page.locator('[role="dialog"] button, .modal button', { hasText: /^Delete/ }).first();
    if (await until(() => confirm.isVisible(), 1200)) await confirm.click();
    const deleted = await until(() => !refNamed("Gondola.001"), 8000);
    await openStoryboard();
    await saveAs("Gondola");
    const back = await until(() => !!refNamed("Gondola.001") && refNamed("Gondola.001").id !== gone, 8000);
    const made = refs().filter((r) => /^Gondola/.test(r.name)).map((r) => r.name);
    check("lowest", "with Gondola.001 deleted, another Gondola becomes Gondola.001, not Gondola.003", deleted && back && same(made.slice().sort(), ["Gondola", "Gondola.001", "Gondola.002"]), made);
  }

  /* bulk */
  {
    await openDesign();
    await page.keyboard.press("Escape");
    await clickTile("r-take1b", "Control");
    await clickTile("r-spare", "Control");
    await rightClickTile("r-spare");
    await menuClick("Rename 2 references");
    await until(() => dialog("Rename 2 references").isVisible(), 4000);
    await page.locator("#prod-ref-bulk-name").fill("Take");
    await sleep(300);
    const rows = await listIn("Rename 2 references", "Old name and new name of each reference");
    await shot("n-07-bulk-preview-with-the-reference-that-makes-room");
    check("bulk", "the preview lists the two selected and the reference that makes room, with its new name", same(rows, ["Take 1.001→Take 1", "Spare→Take 2", "Take 1→Take 1.001not selected: its name goes to “Take 1.001”"]), rows);
    check("bulk", "nothing has changed yet", byId()["r-take1"] === "Take 1" && byId()["r-take1b"] === "Take 1.001" && byId()["r-spare"] === "Spare", byId());
    const restBefore = restOf(["r-take1", "r-take1b", "r-spare"]);
    await dialog("Rename 2 references").locator('button[type="submit"]').click();
    const done = await until(() => byId()["r-take1b"] === "Take 1", 8000);
    await until(async () => (await pageState()).names["r-take1b"] === "Take 1", 5000);
    const s = await pageState();
    check("bulk", "Rename does what the preview showed, on the page and on disk", done && same([s.names["r-take1"], s.names["r-take1b"], s.names["r-spare"]], ["Take 1.001", "Take 1", "Take 2"]) && same([byId()["r-take1"], byId()["r-take1b"], byId()["r-spare"]], ["Take 1.001", "Take 1", "Take 2"]), { page: s.names, disk: byId() });
    check("bulk", "all three keep their cards, categories and files", same(restOf(["r-take1", "r-take1b", "r-spare"]), restBefore), restOf(["r-take1", "r-take1b", "r-spare"]));
    await page.keyboard.press("Escape");
  }

  /* views: the @ menu */
  {
    await openStoryboard();
    await openGraph("0100");
    const editor = page.locator(`${nodeSel("composer")} .prompt-content-editor`).first();
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" @");
    await until(() => page.locator(".prod-ref-autocomplete").isVisible(), 4000);
    const offered = await page.evaluate(() => [...document.querySelectorAll(".prod-ref-autocomplete .prod-ref-autocomplete-name")].map((e) => e.textContent.replace(/^@\[|\]$/g, "")));
    await shot("n-08-at-menu");
    const pictures = refs().filter((r) => r.imagePath || r.mediaPath).map((r) => r.name);
    // The frame Prompt node makes a picture, so its menu leaves out the video Hero.002 (since 2026-12-18).
    check("views", "the @ menu offers every picture reference under the name it has now, and not the video", ["Hero", "Hero.001", "Hero.003", "Lamp", "Take 1", "Take 1.001", "Take 2", "Gondola", "Gondola.001", "Gondola.002", "Saved Ref", "Saved Ref.001"].every((n) => offered.includes(n)) && !offered.includes("Hero.002"), { offered, pictures });
    check("views", "…each name once, and none of them a _dup", new Set(offered).size === offered.length && !offered.some((n) => /_dup/i.test(n)), offered);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await sleep(300);
    const chips = (await composer()).chips;
    check("views", "node view: the chips read Hero.001, Hero, Hero.003 (the same three references, renamed)", same(chips, ["Hero.001", "Hero", "Hero.003"]), chips);
    await closeGraph();
  }

  /* stays */
  {
    await openDesign();
    await sleep(900);
    const beforeNames = byId();
    await quit(run);
    run = await launch();
    await openProject();
    await openDesign();
    const s = await pageState();
    await shot("n-09-after-restart");
    check("stays", "after closing and reopening Cascade: every name as it was left, on the page and on disk", same(byId(), beforeNames) && same(s.names, beforeNames), { disk: byId(), page: s.names });
    check("stays", "no _dup name anywhere, and every name different", dupAnywhere().length === 0 && new Set(refs().map((r) => r.name.toLowerCase())).size === refs().length && !Object.values(s.names).some((n) => /_dup/i.test(n ?? "")), refs().map((r) => r.name));
  }

  check("run", "no page error during the run", problems.length === 0, problems);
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
