/**
 * Feature #76 (New category in the save-as-reference dropdown) and #77 (Left/Right through enlarged references on
 * the Design page), in the BUILT app. Nothing is stubbed: the real popup, the real IPC, the real production file.
 *
 * Seeded production: categories "Vehicles" and "Sets"; references Loose still (no category), Hero car, Car pass (a
 * video), Engine hum (audio), No picture yet (an empty card) in Vehicles, Garage and Rooftop in Sets; shot 0100 with a
 * frame, shot 0200 with a frame and a clip.
 *
 * #76 checks
 *   - Design, a pasted image: "New category…" is pinned first in the dropdown; Escape in its name field returns to
 *     the dropdown with nothing changed; Enter creates (trimmed), selects, and the saved reference lands in it.
 *   - A name that exists in another letter case selects the existing category; the project keeps one.
 *   - An empty name is refused.
 *   - Storyboard (classic view): a shot's clip and a shot's frame, right-click → Save as reference.
 *   - Node view: a pasted video file.
 *   - A video's "Save this frame": Escape and the arrows typed in the popup stay in the popup.
 *   - A write that fails (the project file made read-only): the error shows in the popup, nothing is lost, a retry works.
 *   - After a restart the categories and their references are still there.
 * #77 checks
 *   - Left/Right step in display order, both ways, and stop at the ends; audio and the empty card are passed over.
 *   - A collapsed category is passed over.
 *   - A video plays when stepped onto as it does opened directly, and is paused and gone when stepped off (as on close).
 *   - Arrows typed into a text field don't step. Zoom keys, Escape, the grid's selection: as before.
 *   - The storyboard's own stepping is as before.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-category-nav-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9371]
 *
 * Output: <out>/<timestamp>-ref-category-nav-<scale>/*.png and report.json. Exit 1 if a check fails.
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
const port = Number(arg("--port", "9371"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-category-nav-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refnav-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refnav-scratch-"));
const folder = path.join(scratch, "Ref nav");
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
picture("references/loose.png", "0x777777");
picture("references/hero-car.png", "0xcc2222");
picture("references/garage.png", "0x2244cc");
picture("references/rooftop.png", "0x33aa55");
clip("references/car-pass.mp4");
ff(["-f", "lavfi", "-i", "sine=d=1"], path.join(folder, "references/hum.mp3"));
picture("boards/s1.jpg", "0xaa8833");
picture("boards/s2.jpg", "0x8833aa");
clip("videos/s2-clip.mp4");
const pastedPicture = picture("pasted.png", "0x118888", scratch);
const pastedClip = clip("pasted clip.mp4", scratch);

const now = new Date().toISOString();
const gen = (p) => ({ path: p, prompt: "", model: "m", at: now });
const layout = { positions: { composer: { x: 0, y: 0 }, imagegen: { x: 480, y: 0 }, videoprompt: { x: 860, y: 0 }, videogen: { x: 1300, y: 0 }, output: { x: 1700, y: 0 } } };
const doc = path.join(userData, "productions", "refnav.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "refnav", name: "Ref nav", folder, createdAt: now, updatedAt: now }, currentStep: 2,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, graphMigrated: true, prompt: "A frame", promptManual: true, graphLayout: layout,
      graphImageGens: [gen("boards/s1.jpg")], graphImageGenIndex: 0, graphOutputSource: "imagegen" },
    { id: "s2", number: "0200", audio: "", visual: "Shot 0200", durationSec: 3, graphMigrated: true, prompt: "A clip", promptManual: true, graphLayout: layout,
      graphImageGens: [gen("boards/s2.jpg")], graphImageGenIndex: 0,
      graphVideoNodes: [{ id: "vid0", prompt: "Slow push in", source: { kind: "imagegen" }, gens: [gen("videos/s2-clip.mp4")], genIndex: 0 }],
      graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0" },
  ] }],
  referenceCategories: [{ id: "cat-veh", name: "Vehicles" }, { id: "cat-sets", name: "Sets" }],
  // Stored out of display order on purpose: the page groups by category.
  references: [
    { id: "b1", name: "Garage", categoryId: "cat-sets", imagePath: "references/garage.png", shotIds: [] },
    { id: "a1", name: "Hero car", categoryId: "cat-veh", imagePath: "references/hero-car.png", shotIds: [] },
    { id: "u1", name: "Loose still", imagePath: "references/loose.png", shotIds: [] },
    { id: "a2", name: "Car pass", categoryId: "cat-veh", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] },
    { id: "a3", name: "Engine hum", categoryId: "cat-veh", media: "audio", mediaPath: "references/hum.mp3", shotIds: [] },
    { id: "a4", name: "No picture yet", categoryId: "cat-veh", shotIds: [] },
    { id: "b2", name: "Rooftop", categoryId: "cat-sets", imagePath: "references/rooftop.png", shotIds: [] },
  ],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const saved = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const cats = () => saved().referenceCategories ?? [];
const catNamed = (name) => cats().find((c) => c.name === name);
const refs = () => saved().references ?? [];
const refNamed = (name) => refs().find((r) => r.name === name);
const fileOf = (r) => path.join(folder, r?.imagePath ?? r?.mediaPath ?? "?");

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
  await page.locator("figure.prod-ref").first().waitFor({ timeout: 10_000 });
  await sleep(500);
}

/* ---------- the save popup ---------- */
const NEW = "__new-category__";
const popupOpen = () => page.locator("form.modal .name-prompt-input").first().isVisible().catch(() => false);
const waitPopup = () => until(() => page.locator("#name-prompt-category").isVisible(), 10_000);
const waitPopupClosed = () => until(async () => !(await page.locator("form.modal .name-prompt-input").count()), 10_000);
const popup = () =>
  page.evaluate(() => {
    const select = document.querySelector("#name-prompt-category");
    const field = document.querySelector("#name-prompt-new-category");
    return {
      title: document.querySelector("form.modal h3")?.textContent ?? null,
      name: document.querySelector("form.modal > input.name-prompt-input")?.value ?? null,
      options: select ? [...select.options].map((o) => ({ text: o.textContent, value: o.value, disabled: o.disabled })) : null,
      value: select ? select.value : null,
      selectedText: select ? select.options[select.selectedIndex]?.textContent ?? null : null,
      field: field ? { value: field.value, focused: document.activeElement === field, disabled: field.disabled } : null,
      focus: document.activeElement?.id || document.activeElement?.tagName || null,
      alerts: [...document.querySelectorAll("form.modal [role=alert]")].map((e) => e.textContent),
      note: document.querySelector("form.modal .name-prompt-note")?.textContent ?? null,
      saveDisabled: document.querySelector('form.modal button[type="submit"]')?.disabled ?? null,
    };
  });
const chooseNew = async () => {
  await page.locator("#name-prompt-category").selectOption(NEW);
  await page.locator("#name-prompt-new-category").waitFor({ timeout: 5000 });
};
const pressSave = () => page.locator('form.modal button[type="submit"]').click();
const pressCancel = () => page.locator("form.modal .modal-actions button", { hasText: "Cancel" }).click();
/** New category by name (Enter), then Save: the whole flow in one go. */
async function saveIntoNew(categoryName, how = "Enter") {
  await chooseNew();
  await page.keyboard.type(categoryName);
  if (how === "Enter") await page.keyboard.press("Enter");
  else await page.locator(".name-prompt-new-category button", { hasText: "Create" }).click();
  await page.locator("#name-prompt-category").waitFor({ timeout: 8000 });
  const state = await popup();
  await pressSave();
  await waitPopupClosed();
  await sleep(500);
  return state;
}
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
const panels = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".prod-category")].map((p) => ({
      name: p.querySelector(".prod-category-name")?.value,
      count: p.querySelector(".prod-category-count")?.textContent,
      refs: [...p.querySelectorAll("figure.prod-ref input.prod-ref-name")].map((i) => i.value),
    }))
  );
const tileSel = (id) => `figure.prod-ref[data-ref-zoom="${id}"]`;
async function enlarge(id) {
  const t = page.locator(tileSel(id));
  await t.scrollIntoViewIfNeeded();
  await t.hover();
  await t.locator(".prod-ref-zoom").click();
  await page.locator(".prod-ref-lightbox").waitFor({ timeout: 5000 });
  await sleep(350);
}
const view = () =>
  page.evaluate(() => {
    const boxes = document.querySelectorAll(".prod-ref-lightbox");
    if (!boxes.length) return null;
    const box = boxes[0];
    const v = box.querySelector("video");
    return {
      boxes: boxes.length,
      caption: box.querySelector("figcaption")?.textContent ?? "",
      video: v ? { paused: v.paused, time: v.currentTime, loop: v.loop, controls: v.controls, autoplay: v.autoplay, src: decodeURIComponent(v.currentSrc || v.src) } : null,
      pct: box.querySelector(".media-lightbox-pct")?.textContent ?? null,
    };
  });
const shownName = async () => {
  const v = await view();
  return v ? v.caption.split(" — ")[0].split(" · ")[0] : null;
};
const key = async (k) => {
  await page.keyboard.press(k);
  await sleep(300);
};
const selectedTiles = () => page.evaluate(() => [...document.querySelectorAll("figure.prod-ref.selected input.prod-ref-name")].map((i) => i.value));

let run;
let exitCode = 0;
try {
  run = await launch();
  await openProject();
  await openDesign();
  await shot("00-design");

  /* ================= #77: arrows through the enlarged references ================= */
  {
    const before = JSON.stringify(saved());
    await enlarge("u1");
    const first = await view();
    check("77", "an enlarged reference carries the storyboard's cue, for references", first?.caption.includes("use ← → to move between references"), first?.caption);
    const forward = [];
    for (let i = 0; i < 6; i++) {
      await key("ArrowRight");
      forward.push(await shownName());
      if (i === 0) await shot("77-01-stepped-to-hero-car");
    }
    check("77", "Right steps in display order (Uncategorized, Vehicles, Sets), passes over audio and the empty card, and stops at the last", JSON.stringify(forward) === JSON.stringify(["Hero car", "Car pass", "Garage", "Rooftop", "Rooftop", "Rooftop"]), forward);
    const back = [];
    for (let i = 0; i < 6; i++) {
      await key("ArrowLeft");
      back.push(await shownName());
    }
    check("77", "Left steps back the same way and stops at the first", JSON.stringify(back) === JSON.stringify(["Garage", "Car pass", "Hero car", "Loose still", "Loose still", "Loose still"]), back);
    check("77", "one enlarged view at a time", (await view())?.boxes === 1);
    // Space and Enter go to the magnifier that still has focus behind the view (the one first clicked).
    await key("ArrowRight");
    await key("Space");
    const afterSpace = await shownName();
    await key("Enter");
    check("77", "Space or Enter after stepping does not pull the view back to the reference first opened", afterSpace === "Hero car" && (await shownName()) === "Hero car", { afterSpace, now: await shownName() });

    // A video: opened directly, then stepped onto, then stepped off / closed.
    await key("Escape");
    check("77", "Escape closes the enlarged view", (await view()) === null);
    await enlarge("a2");
    await sleep(900);
    const direct = (await view())?.video;
    await shot("77-02-video-opened-directly");
    await page.evaluate(() => { window.__directVideo = document.querySelector(".prod-ref-lightbox video"); });
    await key("Escape");
    await sleep(300);
    const afterClose = await page.evaluate(() => ({ connected: window.__directVideo.isConnected, paused: window.__directVideo.paused }));
    await enlarge("a1");
    await key("ArrowRight");
    await sleep(900);
    const stepped = (await view())?.video;
    await shot("77-03-video-stepped-onto");
    const playing = (v) => !!v && !v.paused && v.time > 0 && v.loop && v.controls && v.autoplay && v.src.includes("car-pass.mp4");
    check("77", "a video opened directly plays (looping, with its controls)", playing(direct), direct);
    check("77", "a video stepped onto plays the same way", playing(stepped), stepped);
    await page.evaluate(() => { window.__steppedVideo = document.querySelector(".prod-ref-lightbox video"); });
    await key("ArrowRight");
    const afterStep = await page.evaluate(() => ({ connected: window.__steppedVideo.isConnected, paused: window.__steppedVideo.paused, left: document.querySelectorAll(".prod-ref-lightbox video").length }));
    check("77", "stepping off a video stops it exactly as closing does (paused, removed)", !afterStep.connected && afterStep.paused && afterStep.left === 0 && !afterClose.connected && afterClose.paused, { afterStep, afterClose });
    check("77", "…and the next reference is shown", (await shownName()) === "Garage", await shownName());

    // Zoom keys as before, and each stepped-to picture starts at fit.
    await until(async () => (await view())?.pct === "100%", 4000);
    await key("+");
    const zoomed = (await view())?.pct;
    await shot("77-04-zoomed-in");
    await key("ArrowRight");
    await until(async () => (await view())?.pct === "100%", 4000);
    const fresh = { name: await shownName(), pct: (await view())?.pct };
    await key("+");
    await key("0");
    check("77", "the + and 0 zoom keys work as before; a stepped-to picture opens at fit", zoomed === "125%" && fresh.name === "Rooftop" && fresh.pct === "100%" && (await view())?.pct === "100%", { zoomed, fresh });

    // A text field keeps its arrows.
    await key("ArrowLeft");
    const caret = await page.evaluate(() => {
      const input = document.querySelector('figure.prod-ref[data-ref-zoom="b1"] input.prod-ref-name');
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      return input.selectionStart;
    });
    await key("ArrowLeft");
    await key("ArrowLeft");
    const typed = await page.evaluate(() => document.activeElement.selectionStart);
    const stayed = await shownName();
    await page.evaluate(() => document.activeElement.blur());
    await key("ArrowLeft");
    check("77", "arrows typed into a text field move the caret, not the enlarged view", stayed === "Garage" && typed === caret - 2, { stayed, caret, typed });
    check("77", "…and step again once the field is left", (await shownName()) === "Car pass", await shownName());
    await page.locator(".prod-ref-lightbox .media-lightbox-close").click();
    await sleep(300);
    check("77", "the close button returns to the grid; nothing was selected or saved by stepping", (await view()) === null && (await selectedTiles()).length === 0 && JSON.stringify(saved()) === before, await selectedTiles());

    // A selection made beforehand is kept.
    await page.locator(`${tileSel("b1")} img`).first().click();
    const sel = await selectedTiles();
    await enlarge("b1");
    await key("ArrowLeft");
    const selAfter = await selectedTiles();
    await key("Escape");
    check("77", "a tile selected beforehand stays the selection while stepping away from it", JSON.stringify(sel) === '["Garage"]' && JSON.stringify(selAfter) === '["Garage"]' && JSON.stringify(await selectedTiles()) === '["Garage"]', { sel, selAfter });
    await key("Escape"); // clears the selection, as before

    // A collapsed category is passed over.
    await page.evaluate(() => [...document.querySelectorAll(".prod-category")].find((p) => p.querySelector(".prod-category-name")?.value === "Vehicles").querySelector(".prod-category-toggle").click());
    await sleep(300);
    await enlarge("u1");
    await key("ArrowRight");
    const skipped = await shownName();
    await key("ArrowLeft");
    const backTo = await shownName();
    await shot("77-05-collapsed-category-passed-over");
    await key("Escape");
    check("77", "with Vehicles collapsed, the arrows move through only the references shown", skipped === "Garage" && backTo === "Loose still", { skipped, backTo });
    await page.evaluate(() => [...document.querySelectorAll(".prod-category")].find((p) => p.querySelector(".prod-category-name")?.value === "Vehicles").querySelector(".prod-category-toggle").click());
    await sleep(300);
  }

  /* ================= #76: New category from the save popup ================= */
  /* Design: a pasted image */
  {
    const before = { cats: cats().length, refs: refs().length };
    await pasteFile(".prod-workspace", pastedPicture, "image/png");
    check("76", "pasting an image on the Design page opens the save popup", await waitPopup());
    const p0 = await popup();
    await shot("76-01-save-popup");
    check("76", "New category is pinned first in the dropdown, set apart from the categories, and the default pick is unchanged", /New category/.test(p0.options?.[0]?.text ?? "") && p0.options?.[0]?.value === NEW && p0.options?.[1]?.disabled === true && JSON.stringify(p0.options?.slice(2).map((o) => o.text)) === '["Uncategorized","Vehicles","Sets"]' && p0.value === "", p0.options);

    await chooseNew();
    const entering = await popup();
    await shot("76-02-name-field");
    check("76", "choosing it opens a focused name field; Save waits for it", entering.field?.focused === true && entering.saveDisabled === true && entering.options === null, entering);
    await page.keyboard.type("Half typed");
    await page.keyboard.press("Escape");
    await sleep(300);
    const escaped = await popup();
    check("76", "Escape returns to the dropdown with nothing changed and the save still open", escaped.field === null && escaped.value === "" && escaped.name === p0.name && escaped.alerts.length === 0 && cats().length === before.cats && (await popupOpen()), escaped);

    await chooseNew();
    await page.keyboard.press("Enter");
    const empty = await popup();
    await page.keyboard.type("   ");
    await page.keyboard.press("Enter");
    const blank = await popup();
    check("76", "an empty or whitespace-only name is refused with a message", empty.alerts.length === 1 && blank.alerts.length === 1 && blank.field !== null && cats().length === before.cats, { empty: empty.alerts, blank: blank.alerts });
    await shot("76-03-empty-name-refused");
    await page.locator("#name-prompt-new-category").fill("");

    await page.keyboard.type("  Props  ");
    await page.keyboard.press("Enter");
    await page.locator("#name-prompt-category").waitFor({ timeout: 8000 });
    const made = await popup();
    const props = catNamed("Props");
    await shot("76-04-created-and-selected");
    check("76", "Enter creates the category (trimmed), saved at once, shown in the dropdown and selected", !!props && made.value === props.id && made.selectedText === "Props" && made.options.filter((o) => o.text === "Props").length === 1 && /created/.test(made.note ?? "") && cats().length === before.cats + 1, { made, cats: cats() });
    check("76", "…with the reference not saved yet, and focus back on the dropdown", refs().length === before.refs && made.focus === "name-prompt-category", made.focus);
    await pressSave();
    await waitPopupClosed();
    await sleep(600);
    const ref = refNamed("Ref");
    check("76", "Save finishes in the same popup: the image reference lands in the new category, on disk", !!ref && ref.categoryId === props?.id && fs.existsSync(fileOf(ref)) && cats().length === before.cats + 1 && !!catNamed("Props"), ref);
    const propsPanel = (await panels()).find((p) => p.name === "Props");
    await page.evaluate(() => [...document.querySelectorAll(".prod-category")].find((p) => p.querySelector(".prod-category-name")?.value === "Props")?.scrollIntoView({ block: "center" }));
    await sleep(400);
    await shot("76-05-design-shows-new-category");
    check("76", "the Design page shows the new category with the reference in it", propsPanel?.count === "(1)" && JSON.stringify(propsPanel.refs) === '["Ref"]', propsPanel);

    // Renaming a category that was already on the page must not write an older list over the new one.
    const setsName = page.locator(".prod-category", { has: page.locator(`figure.prod-ref[data-ref-zoom="b1"]`) }).locator(".prod-category-name");
    await setsName.fill("Set pieces");
    await sleep(900);
    const renamed = cats().map((c) => c.name);
    await setsName.fill("Sets");
    await sleep(900);
    check("76", "renaming another category afterwards keeps the new one and its reference", renamed.includes("Set pieces") && renamed.includes("Props") && !!catNamed("Sets") && catNamed("Props")?.id === props?.id && refNamed("Ref")?.categoryId === props?.id, { renamed, now: cats().map((c) => c.name) });
  }

  /* A duplicate name, then Cancel */
  {
    const before = { cats: JSON.stringify(cats()), refs: refs().length };
    await pasteFile(".prod-workspace", pastedPicture, "image/png");
    await waitPopup();
    const offered = (await popup()).options.map((o) => o.text);
    await chooseNew();
    await page.keyboard.type(" pROPS ");
    await page.keyboard.press("Enter");
    await sleep(500);
    const dup = await popup();
    await shot("76-06-duplicate-selects-existing");
    check("76", "the next save popup offers the new category", offered.includes("Props"), offered);
    check("76", "a name that exists in another letter case selects the existing category, says so, and makes nothing", dup.value === catNamed("Props").id && /already exists/.test(dup.note ?? "") && JSON.stringify(cats()) === before.cats && dup.options.filter((o) => o.text.toLowerCase() === "props").length === 1, dup);
    await pressCancel();
    await waitPopupClosed();
    await sleep(300);
    check("76", "Cancel saves nothing", refs().length === before.refs && JSON.stringify(cats()) === before.cats);
  }

  /* A write that fails */
  {
    const before = { cats: JSON.stringify(cats()), refs: refs().length };
    await pasteFile(".prod-workspace", pastedPicture, "image/png");
    await waitPopup();
    await page.locator("form.modal > input.name-prompt-input").fill("Kept name");
    await chooseNew();
    await page.keyboard.type("Blocked");
    fs.chmodSync(doc, 0o444);
    let failed;
    try {
      await page.keyboard.press("Enter");
      await until(async () => (await popup()).alerts.length > 0, 8000);
      failed = await popup();
      await shot("76-07-create-failed");
    } finally {
      fs.chmodSync(doc, 0o666);
    }
    check("76", "a failed write shows the error in the popup and loses nothing (the typed names, the open save)", /Couldn't create the category/.test(failed.alerts[0] ?? "") && failed.field?.value === "Blocked" && failed.field?.disabled === false && failed.name === "Kept name" && JSON.stringify(cats()) === before.cats && refs().length === before.refs, failed);
    check("76", "the error reads as its own words (no \"Error invoking remote method\" wrapping)", /^Couldn't create the category: (?!Error)/.test(failed.alerts[0] ?? "") && !/remote method/.test(failed.alerts[0] ?? ""), failed.alerts);
    await page.locator(".name-prompt-new-category button", { hasText: "Create" }).click();
    await page.locator("#name-prompt-category").waitFor({ timeout: 8000 });
    const retried = await popup();
    await pressSave();
    await waitPopupClosed();
    await sleep(600);
    const ref = refNamed("Kept name");
    check("76", "trying again works, and the save completes into it", retried.selectedText === "Blocked" && !!ref && ref.categoryId === catNamed("Blocked")?.id, { retried: retried.selectedText, ref });
  }

  /* A video's "Save this frame": the popup over the enlarged view keeps its own keys */
  {
    await enlarge("a2");
    await sleep(700);
    await page.locator(".prod-ref-lightbox .prod-still-save button").click();
    await waitPopup();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    const inName = await shownName();
    await chooseNew();
    await page.keyboard.type("Sti");
    await page.keyboard.press("ArrowLeft");
    const typed = await popup();
    await page.keyboard.press("Escape");
    await sleep(300);
    const afterEsc = { popup: await popupOpen(), state: await popup(), view: await shownName() };
    await shot("76-08-save-this-frame-popup-over-video");
    check("76", "over an enlarged video, arrows and Escape typed in the popup stay in the popup (the view neither steps nor closes)", inName === "Car pass" && typed.field?.value === "Sti" && typed.field.focused && afterEsc.popup && afterEsc.state.field === null && afterEsc.view === "Car pass", { inName, typed: typed.field, afterEsc });
    const state = await saveIntoNew("Stills", "Create");
    const ref = refs().find((r) => /^Video still(\.\d{3})?$/.test(r.name));
    check("76", "Save this frame: the still lands in a category made with the Create button", state.selectedText === "Stills" && !!ref && ref.categoryId === catNamed("Stills")?.id && fs.existsSync(fileOf(ref)), { state: state.selectedText, ref });
    if (await view()) await key("Escape");
  }

  /* Storyboard (classic view): a shot's clip, then a shot's frame */
  {
    await step("Storyboard");
    await page.locator(".prod-board").first().waitFor({ timeout: 15_000 });
    await sleep(1200);
    const menuSave = async (num) => {
      const board = page.locator(".prod-board", { has: page.locator(".prod-board-number", { hasText: num }) }).first();
      await board.scrollIntoViewIfNeeded();
      await board.locator(".prod-board-number").click({ button: "right" });
      await page.locator(".session-context-menu button", { hasText: "Save as reference" }).first().click();
      return waitPopup();
    };
    check("76", "storyboard: right-click a shot with a clip → Save as reference opens the popup", await menuSave("0200"));
    const state = await saveIntoNew("Clips");
    await shot("76-09-storyboard-video-saved");
    const video = refs().find((r) => r.categoryId === catNamed("Clips")?.id);
    check("76", "storyboard: the VIDEO reference lands in the category made from the popup", state.selectedText === "Clips" && video?.media === "video" && /\.mp4$/.test(video?.mediaPath ?? "") && fs.existsSync(fileOf(video)), video);

    await menuSave("0100");
    const offered = (await popup()).options.map((o) => o.text);
    await page.locator("#name-prompt-category").selectOption({ label: "Clips" });
    await pressSave();
    await waitPopupClosed();
    await sleep(600);
    const inClips = refs().filter((r) => r.categoryId === catNamed("Clips")?.id);
    check("76", "storyboard: an image saved next picks that category from the list like any other", offered.includes("Clips") && inClips.length === 2 && inClips.some((r) => r.imagePath && !r.media), inClips);

    // #77's other half: the storyboard's own stepping is as it was.
    await page.locator(".prod-board", { has: page.locator(".prod-board-number", { hasText: "0100" }) }).first().locator(".prod-board-zoom").click();
    await page.locator(".prod-ref-lightbox").waitFor({ timeout: 5000 });
    const s1 = (await view())?.caption ?? "";
    await key("ArrowRight");
    const s2 = (await view())?.caption ?? "";
    await key("ArrowRight");
    const s2again = (await view())?.caption ?? "";
    await key("ArrowLeft");
    const s1again = (await view())?.caption ?? "";
    await shot("77-06-storyboard-unchanged");
    await key("Escape");
    check("77", "storyboard frames step exactly as before (same cue, stop at the ends)", s1.startsWith("Shot 0100") && s1.includes("use ← → to move between shots") && s2.startsWith("Shot 0200") && s2again.startsWith("Shot 0200") && s1again.startsWith("Shot 0100") && (await view()) === null, { s1, s2, s2again, s1again });
  }

  /* Node view: a pasted video file */
  {
    await page.evaluate(() => [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === "0100")?.querySelector(".prod-board-nodes").click());
    await page.locator('.react-flow__node[data-id="output"]').waitFor({ timeout: 15_000 });
    await sleep(1800);
    await pasteFile(".prod-graph-overlay", pastedClip, "video/mp4");
    check("76", "node view: pasting a video file opens the save popup", await waitPopup());
    const state = await saveIntoNew("Node clips");
    await sleep(600);
    await shot("76-10-node-view-video-saved");
    const video = refs().find((r) => r.categoryId === catNamed("Node clips")?.id);
    check("76", "node view: the VIDEO reference lands in the category made from the popup, and no category was lost by its save", state.selectedText === "Node clips" && video?.media === "video" && fs.existsSync(fileOf(video)) && ["Vehicles", "Sets", "Props", "Blocked", "Stills", "Clips", "Node clips"].every((n) => cats().filter((c) => c.name === n).length === 1) && cats().length === 7, { video, cats: cats().map((c) => c.name) });
    await page.evaluate(() => [...document.querySelectorAll(".prod-graph-overlay .prod-btn")].find((b) => b.textContent.trim() === "Close")?.click());
    await sleep(900);
  }

  /* Restart */
  {
    const before = { cats: JSON.stringify(cats()), refs: JSON.stringify(refs().map((r) => [r.name, r.categoryId ?? ""])) };
    await quit(run);
    run = await launch();
    await openProject();
    await openDesign();
    const shown = await panels();
    await page.evaluate(() => [...document.querySelectorAll(".prod-category")].find((p) => p.querySelector(".prod-category-name")?.value === "Props")?.scrollIntoView({ block: "start" }));
    await sleep(500);
    await shot("76-11-after-restart");
    const byName = Object.fromEntries(shown.map((p) => [p.name, p.count]));
    check("76", "after closing and reopening, the categories and their references are still there (page and disk)", JSON.stringify(cats()) === before.cats && JSON.stringify(refs().map((r) => [r.name, r.categoryId ?? ""])) === before.refs && byName.Props === "(1)" && byName.Blocked === "(1)" && byName.Stills === "(1)" && byName.Clips === "(2)" && byName["Node clips"] === "(1)", byName);
    await pasteFile(".prod-workspace", pastedPicture, "image/png");
    await waitPopup();
    const offered = (await popup()).options.map((o) => o.text);
    await pressCancel();
    await waitPopupClosed();
    check("76", "…and every save popup offers them", ["Props", "Blocked", "Stills", "Clips", "Node clips"].every((n) => offered.includes(n)), offered);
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
