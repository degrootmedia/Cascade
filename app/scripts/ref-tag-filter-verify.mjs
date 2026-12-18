/**
 * The @ menu's filters in the BUILT app, with the real mouse and keyboard.
 * Asked by Chuck (2026-12-17): "When tagging references in the image suite, lets make sure videos are filtered out.
 * And as a matter of fact, whenever the tagging window pops up after typing @, lets add a filter to the top so we can
 * choose categories and filter by reference type - Image/Video/Audio/All"
 *
 * Seeded production: Characters (Hero, Heroine), Sets (Harbor, the video Harbor flyover, the sound Theme), and two
 * uncategorized (the video Hero walk, Logo). Shot 0100 has a frame and a video node.
 *
 * Checks
 *   - suite: Image Suite's @ lists the four pictures only, also with a video filter remembered for it; Video and Audio
 *     are greyed with the reason; a press on Video changes nothing and keeps the focus; ArrowDown + Enter tags a
 *     picture; text that names only a video says why.
 *   - dialog: the storyboard's Generate video prompt opens on All (seven); Image, Video, Audio and All each list what
 *     they should, the focus and the typed @ stay; a category, then a type, narrow together; text searches within;
 *     an empty result names the filters and Clear filters brings the list back; keyboard only: Alt+arrows, arrows,
 *     Enter, Esc; the filters are there again after closing and reopening the dialog.
 *   - nodes: the node view's frame Prompt node offers no video or sound; its Video prompt node offers all seven.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-tag-filter-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9386]
 *
 * Output: <out>/<timestamp>-ref-tag-filter-<scale>/*.png and report.json. Exit 1 if a check fails.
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
const port = Number(arg("--port", "9386"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-tag-filter-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-tagfilter-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-tagfilter-scratch-"));
const folder = path.join(scratch, "Tag filters");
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

/* ---------- the project ---------- */
const ff = (args, out) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", ...args, out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${out}: ${r.stderr}`);
  return out;
};
const picture = (rel, color) => ff(["-f", "lavfi", "-i", `color=${color}:s=640x360`, "-frames:v", "1"], path.join(folder, rel));
const clip = (rel) => ff(["-f", "lavfi", "-i", "testsrc=d=2:s=320x180:r=24", "-pix_fmt", "yuv420p", "-c:v", "libx264"], path.join(folder, rel));
const sound = (rel) => ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=1"], path.join(folder, rel));
picture("references/hero.png", "0xcc2222");
picture("references/heroine.png", "0xcc22aa");
picture("references/harbor.png", "0x2244cc");
clip("references/harbor-flyover.mp4");
clip("references/hero-walk.mp4");
sound("references/theme.wav");
picture("references/logo.png", "0x22aa44");
picture("boards/s1.jpg", "0x555555");

const REFS = [
  { id: "r-hero", name: "Hero", categoryId: "cat-chars", imagePath: "references/hero.png", shotIds: [] },
  { id: "r-heroine", name: "Heroine", categoryId: "cat-chars", imagePath: "references/heroine.png", shotIds: [] },
  { id: "r-harbor", name: "Harbor", categoryId: "cat-sets", imagePath: "references/harbor.png", shotIds: [] },
  { id: "r-flyover", name: "Harbor flyover", categoryId: "cat-sets", media: "video", mediaPath: "references/harbor-flyover.mp4", shotIds: [] },
  { id: "r-walk", name: "Hero walk", media: "video", mediaPath: "references/hero-walk.mp4", shotIds: [] },
  { id: "r-theme", name: "Theme", categoryId: "cat-sets", media: "audio", mediaPath: "references/theme.wav", shotIds: [] },
  { id: "r-logo", name: "Logo", imagePath: "references/logo.png", shotIds: [] },
];
const ALL = ["@[Hero]", "@[Heroine]", "@[Harbor]", "@[Harbor flyover]", "@[Hero walk]", "@[Theme]", "@[Logo]"];
const IMAGES = ["@[Hero]", "@[Heroine]", "@[Harbor]", "@[Logo]"];
const PICTURE_REFUSAL = "This prompt makes a picture: a video or sound reference can't be sent with it.";

const now = new Date().toISOString();
const layout = { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, videoprompt: { x: 860, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1700, y: 0 } } };
const doc = path.join(userData, "productions", "tagfilters.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
fs.writeFileSync(
  doc,
  JSON.stringify({
    meta: { id: "tagfilters", name: "Tag filters", folder, createdAt: now, updatedAt: now },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    characters: [],
    products: [],
    scenes: [{ number: 1, title: "Scene 1", shots: [
      { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: "A harbor at dawn.", promptManual: true, graphLayout: layout,
        graphImageGens: [{ path: "boards/s1.jpg", prompt: "", model: "m", at: now }], graphImageGenIndex: 0, graphOutputSource: "imagegen", graphVideoNodes: [{ id: "vid0", prompt: "" }] },
    ] }],
    referenceCategories: [{ id: "cat-chars", name: "Characters" }, { id: "cat-sets", name: "Sets" }],
    references: REFS,
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  })
);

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
/** Quit as a person does (close the window). */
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
const boardEval = (num, fn) =>
  page.evaluate(({ num, fn }) => {
    const b = [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === num);
    // eslint-disable-next-line no-new-func
    return b ? new Function("b", fn)(b) : "no board";
  }, { num, fn });

/* ---------- the menu ---------- */
/** What the open @ menu shows, and where the keyboard focus is. */
const menuState = () =>
  page.evaluate(() => {
    const m = document.querySelector(".prod-ref-autocomplete");
    const focusInBox = !!document.activeElement?.classList.contains("prompt-content-editor");
    if (!m) return { open: false, focusInBox };
    const r = m.getBoundingClientRect();
    return {
      open: true,
      surface: m.dataset.surface,
      names: [...m.querySelectorAll(".prod-ref-autocomplete-items .prod-ref-autocomplete-name")].map((e) => e.textContent),
      types: [...m.querySelectorAll(".prod-ref-filter-type")].map((b) => [b.textContent, b.getAttribute("aria-checked") === "true", b.getAttribute("aria-disabled") === "true"]),
      greyedWhy: [...m.querySelectorAll('.prod-ref-filter-type[aria-disabled="true"]')].map((b) => b.title),
      category: m.querySelector(".prod-ref-filter-cat .prod-ref-filter-cat-label")?.textContent ?? null,
      cats: [...m.querySelectorAll(".prod-ref-autocomplete-cats button")].map((b) => b.textContent),
      empty: m.querySelector(".prod-ref-autocomplete-empty > span")?.textContent ?? null,
      why: m.querySelector(".prod-ref-autocomplete-why")?.textContent ?? null,
      clear: !!m.querySelector(".prod-ref-filter-clear"),
      focusInBox,
      inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    };
  });
/** Press on what `loc` finds with the real mouse, at its centre, after checking nothing covers it there. */
async function clickOn(loc, what) {
  const el = loc.first();
  const box = await el.boundingBox();
  if (!box) throw new Error(`${what}: not on screen`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const hit = await el.evaluate((node, p) => node.contains(document.elementFromPoint(p.x, p.y)), { x, y });
  if (!hit) throw new Error(`${what}: covered at its centre`);
  await page.mouse.click(x, y);
  await sleep(200);
}
const typeButton = (t) => page.locator(`.prod-ref-filter-type[data-type="${t}"]`);
const catButton = () => page.locator(".prod-ref-filter-cat");
const catEntry = (name) => page.locator(".prod-ref-autocomplete-cats button").filter({ has: page.locator(".prod-ref-filter-cat-label", { hasText: new RegExp(`^${name}$`) }) });
const boxText = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent ?? null, sel);
const boxChips = (sel) => page.evaluate((s) => [...(document.querySelector(s)?.querySelectorAll(".prompt-tag-chip") ?? [])].map((c) => c.dataset.tag), sel);

/* ---------- the run ---------- */
let run;
let exitCode = 1;
try {
  run = await launch();
  await openProject();

  /* suite: the Image Suite */
  {
    if (!(await page.locator(".suite").count())) await page.locator('nav.prod-steps button[data-panel="image"]').click();
    await page.locator(".suite-prompt .prompt-content-editor").first().waitFor({ timeout: 15_000 });
    await sleep(800);
    // A video filter left for the Image Suite (by hand: the app never stores one there) must not show a video.
    await page.evaluate(() => localStorage.setItem("cascade.refTagMenu.filters", JSON.stringify({ "image-suite": { type: "video", category: null } })));
    const box = ".suite-prompt .prompt-content-editor";
    await page.locator(box).first().click();
    await page.keyboard.type("@");
    await until(async () => (await menuState()).open, 4000);
    let s = await menuState();
    await shot("s-01-image-suite-menu");
    check("suite", "Image Suite: @ lists the four pictures and no video or sound, though a video filter was remembered for it", s.open && s.surface === "image-suite" && same(s.names, IMAGES), s);
    check("suite", "…the type filter shows Image on, Video and Audio greyed with the reason, and no All", same(s.types, [["Image", true, false], ["Video", false, true], ["Audio", false, true]]) && s.greyedWhy.every((w) => w === PICTURE_REFUSAL), s);
    await clickOn(typeButton("video"), "the Video button");
    s = await menuState();
    check("suite", "a press on the greyed Video changes nothing; the menu stays, the box keeps the focus and the @", s.open && same(s.names, IMAGES) && s.focusInBox && (await boxText(box)) === "@", { s, text: await boxText(box) });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await sleep(300);
    const chips = await boxChips(box);
    check("suite", "ArrowDown + Enter tags the second picture as a chip, and the menu closes", same(chips, ["@[Heroine]"]) && !(await menuState()).open, { chips });
    await page.keyboard.type(" @walk");
    await until(async () => (await menuState()).open, 4000);
    s = await menuState();
    await shot("s-02-image-suite-only-a-video-matches");
    check("suite", "text naming only a video: the menu says no image reference matches, and why", s.open && s.names.length === 0 && s.empty === 'No image references match "walk".' && s.why === PICTURE_REFUSAL && !s.clear, s);
    await page.keyboard.press("Escape");
    s = await menuState();
    check("suite", "Esc closes it and leaves the text", !s.open && /@walk$/.test((await boxText(box)) ?? ""), { s, text: await boxText(box) });
  }

  /* dialog: the storyboard's Generate video */
  const dialogBox = ".prod-video-overlay .prompt-content-editor";
  const openDialog = async () => {
    await boardEval("0100", `b.querySelector(".prod-board-video").click(); return "ok";`);
    await page.locator(dialogBox).first().waitFor({ timeout: 10_000 });
    await sleep(700);
    await page.locator(dialogBox).first().click();
    await page.keyboard.press("Control+End");
  };
  const closeDialog = async () => {
    await page.evaluate(() => [...document.querySelectorAll(".prod-video-overlay button")].find((b) => b.textContent.trim() === "Cancel")?.click());
    await sleep(500);
  };
  {
    await step("Storyboard");
    await page.locator(".prod-board").first().waitFor({ timeout: 15_000 });
    await sleep(900);
    await openDialog();
    await page.keyboard.type(" @");
    await until(async () => (await menuState()).open, 4000);
    let s = await menuState();
    check("dialog", "the Generate video prompt opens on All and lists all seven", s.open && s.surface === "video-dialog" && same(s.types.map(([l, on, off]) => [l, on, off]), [["All", true, false], ["Image", false, false], ["Video", false, false], ["Audio", false, false]]) && same(s.names, ALL), s);
    const seen = {};
    for (const t of ["image", "video", "audio", "all"]) {
      await clickOn(typeButton(t), `the ${t} button`);
      const m = await menuState();
      seen[t] = { names: m.names, focus: m.focusInBox, open: m.open };
      if (t === "video") await shot("d-03-video-filter");
    }
    const text = await boxText(dialogBox);
    check("dialog", "Image, Video, Audio and All each list what they should", same(seen.image.names, IMAGES) && same(seen.video.names, ["@[Harbor flyover]", "@[Hero walk]"]) && same(seen.audio.names, ["@[Theme]"]) && same(seen.all.names, ALL), seen);
    check("dialog", "…the menu stays open, the box keeps the focus and the typed @ through every press", Object.values(seen).every((v) => v.open && v.focus) && /@$/.test(text ?? ""), { seen, text });

    await clickOn(catButton(), "the category button");
    s = await menuState();
    await shot("d-04-category-list");
    check("dialog", "the category button lists the categories in Design order, with counts", same(s.cats, ["All categories7", "Uncategorized2", "Characters2", "Sets3"]) && s.focusInBox, s);
    await clickOn(catEntry("Sets"), "Sets");
    s = await menuState();
    check("dialog", "Sets shows only its references", s.category === "Sets" && same(s.names, ["@[Harbor]", "@[Harbor flyover]", "@[Theme]"]), s);
    await clickOn(typeButton("video"), "the Video button");
    s = await menuState();
    check("dialog", "Sets + Video: both apply", same(s.names, ["@[Harbor flyover]"]), s);
    await page.keyboard.type("Harb");
    await sleep(200);
    s = await menuState();
    const typed = await boxText(dialogBox);
    check("dialog", "typing searches within the filters (Sets + Video + \"Harb\")", same(s.names, ["@[Harbor flyover]"]) && /@Harb$/.test(typed ?? ""), { s, typed });
    await page.keyboard.press("Alt+ArrowLeft");
    await page.keyboard.press("Alt+ArrowLeft");
    s = await menuState();
    check("dialog", "Alt+Left twice (Video, Image, All): Sets + All + \"Harb\"", s.types.find(([, on]) => on)?.[0] === "All" && same(s.names, ["@[Harbor]", "@[Harbor flyover]"]), s);
    await page.keyboard.press("Alt+ArrowUp");
    s = await menuState();
    check("dialog", "Alt+Up: from Sets to Characters", s.category === "Characters", s);
    await clickOn(typeButton("video"), "the Video button");
    s = await menuState();
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await sleep(200);
    s = await menuState();
    await shot("d-05-empty-filters");
    check("dialog", "Characters + Video matches nothing: 'No video references in Characters.' with Clear filters", s.open && s.names.length === 0 && s.empty === "No video references in Characters." && s.clear, s);
    await clickOn(page.locator(".prod-ref-filter-clear"), "Clear filters");
    s = await menuState();
    check("dialog", "Clear filters brings every reference back, the box keeps the focus and the @", same(s.names, ALL) && s.category === "All categories" && s.types.find(([, on]) => on)?.[0] === "All" && s.focusInBox && /@$/.test((await boxText(dialogBox)) ?? ""), s);
    check("dialog", "the menu stays inside the window", s.inside, s);

    // Keyboard only: a filter by Alt+Right, the second picture by ArrowDown, Enter.
    await page.keyboard.press("Alt+ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await sleep(300);
    const chips = await boxChips(dialogBox);
    check("dialog", "keyboard only: Alt+Right (Image), ArrowDown, Enter tags the second picture", same(chips, ["@[Heroine]"]) && !(await menuState()).open, chips);
    await page.keyboard.type(" @");
    await until(async () => (await menuState()).open, 4000);
    s = await menuState();
    check("dialog", "the next @ in the same box opens on the filter last picked (Image)", s.types.find(([, on]) => on)?.[0] === "Image" && same(s.names, IMAGES), s);
    await page.keyboard.press("Escape");
    s = await menuState();
    const afterEsc = await boxText(dialogBox);
    check("dialog", "Esc closes it without tagging and keeps the text and the focus", !s.open && s.focusInBox && /@$/.test(afterEsc ?? "") && same(await boxChips(dialogBox), ["@[Heroine]"]), { s, afterEsc });
    await closeDialog();
    await openDialog();
    await page.keyboard.type(" @");
    await until(async () => (await menuState()).open, 4000);
    s = await menuState();
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("cascade.refTagMenu.filters") ?? "null"));
    check("dialog", "after closing and reopening the dialog: still Image, remembered for this kind of box only", s.types.find(([, on]) => on)?.[0] === "Image" && same(s.names, IMAGES) && same(stored?.["video-dialog"], { type: "image", category: null }), { s, stored });
    await page.keyboard.press("Escape");
    await closeDialog();
  }

  /* nodes: the node view */
  {
    await boardEval("0100", `b.querySelector(".prod-board-nodes").click(); return "ok";`);
    const nodeSel = (id) => `.react-flow__node[data-id="${id}"]`;
    await page.locator(nodeSel("composer")).waitFor({ timeout: 15_000 });
    await sleep(2000);
    const frameBox = `${nodeSel("composer")} .prompt-content-editor`;
    await page.locator(frameBox).first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" @");
    await until(async () => (await menuState()).open, 4000);
    let s = await menuState();
    await shot("n-06-frame-prompt-node");
    check("nodes", "the frame Prompt node's @ offers the four pictures only, Video and Audio greyed", s.surface === "graph-frame-prompt" && same(s.names, IMAGES) && same(s.types, [["Image", true, false], ["Video", false, true], ["Audio", false, true]]), s);
    // The node view blurs a focused box on Escape (its own document listener): the menu's Escape must not reach it.
    await clickOn(catButton(), "the category button");
    await page.keyboard.press("Escape");
    await sleep(400); // past the box's 120 ms clean-up of an unfinished @ after a blur
    s = await menuState();
    const afterListEsc = await boxText(frameBox);
    check("nodes", "Esc with the category list open closes only the list: the menu stays, the box keeps the focus and the @", s.open && s.cats.length === 0 && s.names.length > 0 && s.focusInBox && /@$/.test(afterListEsc ?? ""), { s, afterListEsc });
    await page.keyboard.press("Escape");
    await sleep(400);
    s = await menuState();
    const afterMenuEsc = await boxText(frameBox);
    check("nodes", "a second Esc closes the menu; the box keeps the focus and the @, and the node view stays open", !s.open && s.focusInBox && /@$/.test(afterMenuEsc ?? "") && (await page.locator(nodeSel("composer")).count()) === 1, { s, afterMenuEsc });
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    const videoBox = `${nodeSel("videoprompt")} .prompt-content-editor`;
    if (await page.locator(videoBox).count()) {
      await page.locator(videoBox).first().click();
      await page.keyboard.type("@");
      await until(async () => (await menuState()).open, 4000);
      s = await menuState();
      await shot("n-07-video-prompt-node");
      check("nodes", "the Video prompt node's @ offers all seven, on All (its own memory, not the dialog's)", s.surface === "graph-video-prompt" && same(s.names, ALL) && s.types[0]?.[0] === "All" && s.types[0]?.[1], s);
      await page.keyboard.press("Escape");
      await sleep(400);
      s = await menuState();
      check("nodes", "Esc in the Video prompt node closes the menu and keeps the focus and the @", !s.open && s.focusInBox && /@$/.test((await boxText(videoBox)) ?? ""), { s, text: await boxText(videoBox) });
    } else {
      check("nodes", "the Video prompt node is on the canvas", false, await page.locator(".react-flow__node").evaluateAll((els) => els.map((e) => e.dataset.id)));
    }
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
