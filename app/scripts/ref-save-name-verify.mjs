/**
 * The name typed when a reference is saved is the reference's name, in the BUILT app, with the real mouse and
 * keyboard. Report (Chuck, 2026-12-17): "when right click and saving references, the new custom names weren't
 * always respected".
 *
 * Seeded production: shot 0100 has a frame, shot 0200 has a clip. References: Hero (a picture), Car pass (a
 * video), and "Renamed look", a picture whose stored file is still called "Saved Ref_001.png" (a reference
 * renamed after it was saved keeps its file).
 *
 * Checks
 *   - Storyboard, right-click → Save as reference, ten times across a frame and a clip, typed five different
 *     ways (straight over the suggestion and Enter; filled and the button; before and after making a category
 *     in the popup; with a category picked): the typed name is the name, on disk and on the Design page.
 *   - A name another reference has: saved as Name.001, then Name.002 (any letter case), from the storyboard and
 *     from a paste on the Design page alike, and the popup says so before Save.
 *   - The suggestion left alone: Saved Ref (the one naming rule since 2026-12-18; it was Saved Ref_001).
 *   - The names stay through a purpose change, a card, a move to another category, leaving the Design page and
 *     coming back, and a restart.
 *   - Design page, right-click a reference → Save image as… / Save video as…: the file offered carries the
 *     reference's name, not the stored file's, and the copy written is the reference's file. (A hidden run
 *     never shows the save dialog: it writes what was offered to main.log and, because this script names a
 *     folder of its own in CASCADE_TEST_DIALOG_FOLDER, answers with that file name inside it.)
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-save-name-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9381]
 *
 * Output: <out>/<timestamp>-ref-save-name-<scale>/*.png and report.json. Exit 1 if a check fails.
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
const port = Number(arg("--port", "9381"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-save-name-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refname-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refname-scratch-"));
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

/* ---------- the project's files ---------- */
const ff = (args, out) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", ...args, out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${out}: ${r.stderr}`);
  return out;
};
const picture = (rel, color, root = folder) => ff(["-f", "lavfi", "-i", `color=${color}:s=640x360`, "-frames:v", "1"], path.join(root, rel));
const clip = (rel, root = folder) => ff(["-f", "lavfi", "-i", "testsrc=d=3:s=320x180:r=24", "-pix_fmt", "yuv420p", "-c:v", "libx264"], path.join(root, rel));
picture("references/hero.png", "0xcc2222");
picture("references/Saved Ref_001.png", "0x2244cc");
clip("references/clip-0042.mp4");
picture("boards/s1.jpg", "0xaa8833");
picture("boards/s2.jpg", "0x8833aa");
clip("videos/s2-clip.mp4");
const pastedPicture = picture("pasted.png", "0x118888", scratch);

const now = new Date().toISOString();
const gen = (p) => ({ path: p, prompt: "", model: "m", at: now });
const layout = { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, videoprompt: { x: 860, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1700, y: 0 } } };
const doc = path.join(userData, "productions", "refname.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "refname", name: "Ref names", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: "A frame", promptManual: true, graphLayout: layout,
      graphImageGens: [gen("boards/s1.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen" },
    { id: "s2", number: "0200", audio: "", visual: "Shot 0200", durationSec: 3, graphMigrated: true, prompt: "A clip", promptManual: true, graphLayout: layout,
      graphImageGens: [gen("boards/s2.jpg")], graphImageGenIndex: 0,
      graphVideoNodes: [{ id: "vid0", prompt: "Slow push in", source: { kind: "imagegen" }, gens: [gen("videos/s2-clip.mp4")], genIndex: 0 }],
      graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0" },
  ] }],
  referenceCategories: [{ id: "cat-veh", name: "Vehicles" }],
  references: [
    { id: "h1", name: "Hero", imagePath: "references/hero.png", shotIds: [] },
    { id: "v1", name: "Car pass", categoryId: "cat-veh", media: "video", mediaPath: "references/clip-0042.mp4", shotIds: [] },
    { id: "r1", name: "Renamed look", imagePath: "references/Saved Ref_001.png", aliases: ["Saved Ref_001"], shotIds: [] },
  ],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const saved = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const cats = () => saved().referenceCategories ?? [];
const refs = () => saved().references ?? [];
const names = () => refs().map((r) => r.name);
const refNamed = (name) => refs().find((r) => r.name === name);
const fileOf = (r) => path.join(folder, r?.imagePath ?? r?.mediaPath ?? "?");
const mainLog = () => {
  try {
    return fs.readFileSync(path.join(userData, "main.log"), "utf8");
  } catch {
    return "";
  }
};

/* ---------- app control ---------- */
// The save dialog is never shown in a hidden run; it answers with the offered file name inside this folder.
const exportDir = path.join(scratch, "saved to disk");
fs.mkdirSync(exportDir, { recursive: true });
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
  await page.locator("figure.prod-ref").first().waitFor({ timeout: 10_000 });
  await sleep(500);
}
async function openStoryboard() {
  await step("Storyboard");
  await page.locator(".prod-board").first().waitFor({ timeout: 15_000 });
  await sleep(900);
}

/* ---------- the save popup ---------- */
const NEW = "__new-category__";
const NAME = "form.modal > input.name-prompt-input";
const waitPopup = () => until(() => page.locator("#name-prompt-category").isVisible(), 10_000);
const waitPopupClosed = () => until(async () => !(await page.locator("form.modal .name-prompt-input").count()), 10_000);
const popup = () =>
  page.evaluate(() => ({
    name: document.querySelector("form.modal > input.name-prompt-input")?.value ?? null,
    note: [...document.querySelectorAll("form.modal .name-prompt-note")].map((e) => e.textContent).join(" | "),
    alerts: [...document.querySelectorAll("form.modal [role=alert]")].map((e) => e.textContent),
  }));
const pressSave = () => page.locator('form.modal button[type="submit"]').click();
const pressCancel = () => page.locator("form.modal .modal-actions button", { hasText: "Cancel" }).click();
async function newCategory(name) {
  await page.locator("#name-prompt-category").selectOption(NEW);
  await page.locator("#name-prompt-new-category").waitFor({ timeout: 5000 });
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await page.locator("#name-prompt-category").waitFor({ timeout: 8000 });
}
/** Storyboard: right-click a shot → Save as reference. */
async function menuSave(num) {
  const board = page.locator(".prod-board", { has: page.locator(".prod-board-number", { hasText: num }) }).first();
  await board.scrollIntoViewIfNeeded();
  await board.locator(".prod-board-number").click({ button: "right" });
  await page.locator(".session-context-menu button", { hasText: "Save as reference" }).first().click();
  return waitPopup();
}
/** Five ways a person gets a name into the popup and saves. */
const WAYS = {
  "typed over the suggestion, Enter": async (name) => {
    // The popup selects its suggestion: typing replaces it. No click, no clearing.
    await until(() => page.evaluate((sel) => document.activeElement === document.querySelector(sel), NAME), 3000);
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
  },
  "filled, Save button": async (name) => {
    await page.locator(NAME).fill(name);
    await pressSave();
  },
  "typed, then a category made in the popup": async (name, i) => {
    await page.locator(NAME).fill(name);
    await newCategory(`Made after ${i}`);
    await pressSave();
  },
  "a category made in the popup, then typed": async (name, i) => {
    await newCategory(`Made before ${i}`);
    await page.locator(NAME).click();
    await page.keyboard.press("Control+A");
    await page.keyboard.type(name);
    await pressSave();
  },
  "typed, a category picked, Enter in the name": async (name) => {
    await page.locator(NAME).fill(name);
    await page.locator("#name-prompt-category").selectOption({ label: "Vehicles" });
    await page.locator(NAME).focus();
    await page.keyboard.press("Enter");
  },
};
const b64 = (file) => fs.readFileSync(file).toString("base64");
/** Ctrl+V with a file on the clipboard, as the page receives it. */
const pasteFile = (selector, file, type) =>
  page.evaluate(
    ({ selector, data, name, type }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type }));
      document.querySelector(selector).dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { selector, data: b64(file), name: path.basename(file), type }
  );

/* ---------- the Design page ---------- */
const pageNames = () => page.evaluate(() => [...document.querySelectorAll("figure.prod-ref input.prod-ref-name")].map((i) => i.value));
/** The tile of the reference called `name`, marked so a locator can find it. */
async function tile(name) {
  const found = await page.evaluate((name) => {
    for (const f of document.querySelectorAll("figure.prod-ref")) f.removeAttribute("data-verify-tile");
    const f = [...document.querySelectorAll("figure.prod-ref")].find((el) => el.querySelector("input.prod-ref-name")?.value === name);
    f?.setAttribute("data-verify-tile", "1");
    return !!f;
  }, name);
  if (!found) throw new Error(`no tile called ${name}`);
  const t = page.locator('figure.prod-ref[data-verify-tile="1"]');
  await t.scrollIntoViewIfNeeded();
  return t;
}
const menuItems = () => page.evaluate(() => [...document.querySelectorAll(".session-context-menu .ctx-item")].map((b) => b.textContent.trim()));
/** Right-click a tile's picture and press the menu item that starts with `label`. False when the page offers none. */
async function tileMenu(name, label) {
  const t = await tile(name);
  await t.locator(":scope > *").first().click({ button: "right" });
  const item = page.locator(".session-context-menu .ctx-item", { hasText: label }).first();
  if (!(await until(() => item.isVisible(), 2500))) return false;
  await item.click();
  return true;
}
/** What the last save dialog offered, from the hidden run's log (the dialog itself is never shown). */
const offeredAfter = async (mark) => {
  let line = "";
  await until(() => {
    line = mainLog().slice(mark).split(/\r?\n/).filter((l) => l.includes("dialog.showSaveDialog")).pop() ?? "";
    return !!line;
  }, 5000);
  const m = /defaultPath: ("(?:[^"\\]|\\.)*")/.exec(line);
  return m ? path.basename(JSON.parse(m[1])) : line || null;
};

/* ---------- the run ---------- */
let run;
let exitCode = 1;
try {
  run = await launch();
  await openProject();
  await openStoryboard();

  /* Ten saves, a frame and a clip in turn, five ways */
  const ways = Object.entries(WAYS);
  const tenNames = [];
  for (let i = 0; i < 10; i++) {
    const video = i % 2 === 1;
    const [how, enter] = ways[i % ways.length];
    const name = `${video ? "Clip take" : "Frame look"} ${i + 1}`;
    tenNames.push(name);
    const opened = await menuSave(video ? "0200" : "0100");
    if (opened) await enter(name, i + 1);
    const closed = opened && (await waitPopupClosed());
    await until(() => !!refNamed(name), 4000);
    const ref = refNamed(name);
    if (i === 1) await shot("a-01-storyboard-saved");
    check("ten", `save ${i + 1} (${video ? "video" : "image"}; ${how}): the reference is called "${name}"`, closed && !!ref && (video ? ref.media === "video" : !!ref.imagePath && !ref.media) && fs.existsSync(fileOf(ref)), { closed, names: names() });
    if (!closed) {
      await pressCancel().catch(() => {});
      await waitPopupClosed();
    }
  }

  /* The suggestion left alone */
  {
    await menuSave("0100");
    const offered = (await popup()).name;
    await pressSave();
    await waitPopupClosed();
    await until(() => !!refNamed("Saved Ref"), 4000);
    check("default", "the suggestion left alone is saved under it (Saved Ref)", offered === "Saved Ref" && !!refNamed("Saved Ref"), { offered, names: names() });
  }

  /* A name that is taken */
  {
    await menuSave("0100");
    await page.locator(NAME).fill("Hero");
    await sleep(300);
    const said = await popup();
    await shot("a-02-popup-says-the-final-name");
    await pressSave();
    await waitPopupClosed();
    await until(() => names().filter((n) => /^hero/i.test(n)).length === 2, 4000);
    check("taken", 'a frame saved as "Hero" while a Hero exists is called Hero.001', !!refNamed("Hero.001") && !!refNamed("Hero"), names().filter((n) => /^hero/i.test(n)));
    check("taken", "…and the popup said so before Save", /Hero\.001/.test(said.note), said);

    await menuSave("0200");
    await page.locator(NAME).fill("hero");
    await pressSave();
    await waitPopupClosed();
    await until(() => names().filter((n) => /^hero/i.test(n)).length === 3, 4000);
    check("taken", 'a clip saved as "hero" (another letter case) is called hero.002: the typed name, numbered', !!refNamed("hero.002") && refNamed("hero.002")?.media === "video", names().filter((n) => /^hero/i.test(n)));
  }

  /* The Design page: the same rule from a paste; the names as tiles */
  await openDesign();
  {
    await pasteFile(".prod-workspace", pastedPicture, "image/png");
    await waitPopup();
    await page.locator(NAME).fill("Hero");
    await pressSave();
    await waitPopupClosed();
    await until(() => names().filter((n) => /^hero/i.test(n)).length === 4, 4000);
    check("taken", 'a picture pasted on the Design page as "Hero" follows the same rule (Hero.003)', !!refNamed("Hero.003"), names().filter((n) => /^hero/i.test(n)));
    const shown = await pageNames();
    await shot("a-03-design-page-names");
    check("ten", "the Design page shows all ten under the names typed", tenNames.every((n) => shown.includes(n)), shown);
  }

  /* Later changes leave the name alone */
  {
    const target = tenNames[0];
    const clipTarget = tenNames[1];
    const t = await tile(target);
    await t.locator("select.prod-ref-purpose").selectOption("environment");
    await sleep(500);
    // A card: with no model set the draft comes back empty and the editor opens for typing.
    await (await tile(target)).locator("button.prod-ref-describe").click();
    const editor = page.locator("form.modal > input.name-prompt-input");
    const cardOpen = await until(() => editor.isVisible(), 40_000);
    if (cardOpen) {
      await editor.fill("A warm frame at dusk");
      await pressSave();
      await waitPopupClosed();
    }
    await sleep(500);
    // Into another category: its tile dropped on the Vehicles panel.
    const from = (await tile(clipTarget)).locator(":scope > *").first();
    const fb = await from.boundingBox();
    const panel = page.locator(".prod-category", { has: page.locator('input.prod-category-name[value="Vehicles"]') }).first();
    await panel.scrollIntoViewIfNeeded();
    const fb2 = (await from.boundingBox()) ?? fb;
    const pb = await panel.locator(".prod-category-count").boundingBox();
    await page.mouse.move(fb2.x + fb2.width / 2, fb2.y + fb2.height / 2);
    await page.mouse.down();
    await page.mouse.move(fb2.x + fb2.width / 2 + 12, fb2.y + fb2.height / 2 + 12, { steps: 4 });
    await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2, { steps: 12 });
    await page.mouse.up();
    await sleep(700);
    const a = refNamed(target);
    const b = refNamed(clipTarget);
    check("stays", "a purpose change and a card leave the name as typed", !!a && a.purpose === "environment" && (!cardOpen || a.visualSummary === "A warm frame at dusk"), { a, cardOpen });
    check("stays", "a move to another category leaves the name as typed", !!b && b.categoryId === "cat-veh", b);
    await openStoryboard();
    await openDesign();
    const back = await pageNames();
    check("stays", "leaving the Design page and coming back: every name as typed", tenNames.every((n) => back.includes(n)) && ["Hero.001", "hero.002", "Hero.003", "Saved Ref"].every((n) => back.includes(n)), back);
  }

  /* Save image as… / Save video as… on a reference */
  {
    // The menu itself, for the record.
    await (await tile("Renamed look")).locator(":scope > *").first().click({ button: "right" });
    await until(() => page.locator(".session-context-menu").isVisible(), 2500);
    const items = await menuItems();
    await shot("a-05-tile-menu");
    await page.keyboard.press("Escape");
    check("save-as", "a reference's right-click menu is the page's own, and leads with Save image as…", items[0] === "Save image as…" && items.includes("Rename…") && items.some((i) => i.startsWith("Delete")), items);

    /** The copy the save made, compared with the file the reference is stored in. */
    const savedCopy = async (fileName, refName) => {
      const copy = path.join(exportDir, fileName);
      await until(() => fs.existsSync(copy), 5000);
      return fs.existsSync(copy) && fs.readFileSync(copy).equals(fs.readFileSync(fileOf(refNamed(refName))));
    };
    let mark = mainLog().length;
    const image = await tileMenu("Renamed look", "Save image as");
    const imageOffered = image ? await offeredAfter(mark) : null;
    check("save-as", 'right-click "Renamed look" → Save image as… offers "Renamed look.png" (its file is still "Saved Ref_001.png")', image && imageOffered === "Renamed look.png", { menu: image, offered: imageOffered });
    check("save-as", '…and the copy on disk is "Renamed look.png", the reference\'s picture byte for byte', await savedCopy("Renamed look.png", "Renamed look"), fs.readdirSync(exportDir));
    mark = mainLog().length;
    const video = await tileMenu("Car pass", "Save video as");
    const videoOffered = video ? await offeredAfter(mark) : null;
    check("save-as", 'right-click the video "Car pass" → Save video as… offers "Car pass.mp4" (its file is "clip-0042.mp4")', video && videoOffered === "Car pass.mp4", { menu: video, offered: videoOffered });
    check("save-as", '…and the copy on disk is "Car pass.mp4", the reference\'s video byte for byte', await savedCopy("Car pass.mp4", "Car pass"), fs.readdirSync(exportDir));
    mark = mainLog().length;
    const same = await tileMenu("Hero.001", "Save image as");
    const sameOffered = same ? await offeredAfter(mark) : null;
    check("save-as", 'a name ending in numbers keeps them and gets the file\'s type ("Hero.001.jpg")', same && sameOffered === "Hero.001.jpg", { menu: same, offered: sameOffered });
    check("save-as", "the project's own references are untouched by the saves (same names, same files)", ["Renamed look", "Car pass", "Hero.001"].every((n) => fs.existsSync(fileOf(refNamed(n)))) && refNamed("Renamed look").imagePath === "references/Saved Ref_001.png", refs().map((r) => [r.name, r.imagePath ?? r.mediaPath]));
    await sleep(300);
  }

  /* Restart */
  {
    const before = JSON.stringify(refs().map((r) => [r.id, r.name]));
    await quit(run);
    run = await launch();
    await openProject();
    await openDesign();
    const shown = await pageNames();
    await shot("a-04-after-restart");
    check("stays", "after closing and reopening Cascade: every name as typed, on the page and on disk", JSON.stringify(refs().map((r) => [r.id, r.name])) === before && tenNames.every((n) => shown.includes(n) && !!refNamed(n)) && ["Hero", "Hero.001", "hero.002", "Hero.003", "Saved Ref", "Renamed look", "Car pass"].every((n) => shown.includes(n)), shown);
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
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale, checks, problems, categories: cats().map((c) => c.name) }, null, 2));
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
