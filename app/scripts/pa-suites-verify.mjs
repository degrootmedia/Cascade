/**
 * Built-app check: Mograph Suite and 3D Suite inside the Production Assistant (tasks/todo.md, "Mograph Suite and 3D
 * Suite inside the Production Assistant"). Launches the BUILT app with a throwaway profile and drives it over CDP.
 *
 *   npm run build   (or a side build: --app _verify-build)
 *   node scripts/pa-suites-verify.mjs [--app _verify-build] [--out ../tasks/screenshots] [--scale 1.5]
 *
 * Checks:
 *   1. the top bar has two tabs, Chat and Production Assistant;
 *   2. the start page says the suites are inside a production;
 *   3. the nav: the pages, then Moodboard, Image Suite, Mograph Suite (beta), 3D Suite (beta), Expenses; no numbers;
 *   4. the nav stays on one row at 1280 px and every tool stays reachable at 900 px;
 *   5. Mograph Suite opens inside the production; with no video it shows the start card and makes none on its own;
 *       "Start empty" asks for a name; the editor fills the body, with the videos as a menu in its header (no rail)
 *       and "Use production brand" (on, with the production's palette, kept with the video);
 *       a page visit keeps it mounted (same editor);
 *   5b. its video's document is in app data, tagged with the production; the video's files are in the production's
 *       folder (mograph/<title>), and a rename from the header's menu renames that folder;
 *   6. 3D Suite opens inside the production; the header's Undo is off there;
 *   5d. the Assets tab's "From this production" lists the reference; dragged onto the preview it goes into the video;
 *   5c/6c. each suite's composer: @ tags a production reference as a chip, Enter picks it from the menu, Shift+Enter
 *       makes a new line, Enter sends, and the transcript shows the tag as the reference's chip;
 *   6b. its gallery is the production's 3d folder, served from the production's media host;
 *   6g. the node graph's prompt boxes: @ opens the same reference menu, at the caret, above the zoomed canvas;
 *   6i. the @ menu's pictures: Shift+wheel over the open menu zooms them (a grid from 80 px) and back; the size is kept
 *       for the next menu, and the menu stays in the window (run it with --scale 1.5 too); the plain wheel leaves it;
 *   6h. the app's zoom in and out with Mograph Suite in front: its nav button in view, nothing sideways, all reachable;
 *   5g. Pop out: Mograph Suite in a window of its own, this window saying where it went; its events reach the
 *       window; Bring it back here;
 *   7. reopening the app lands on the production and the tool it was left on;
 *   8. no renderer or main errors;
 *   9. Image Suite: its tabs, no second quote line, History grouped, "Starting from"; "Use as frame for shot…" puts a
 *       result on a shot; Edit starts from the image shown and its picker is grouped and searchable.
 * Output: <out>/<timestamp>-pa-suites/*.png and report.json. Exit 1 on any failed check or logged error.
 */
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9341"));
const scale = arg("--scale", null);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-pa-suites`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-pa-suites-"));
const prodParent = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-pa-prod-"));
fs.mkdirSync(outDir, { recursive: true });
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

const results = [];
const problems = [];
const shots = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [launchDir, ...(scale ? [`--force-device-scale-factor=${scale}`] : [])];
  const child = spawnCascade(electronPath, args, { cwd: appDir, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);
  // A fresh profile has no API key, so Settings opens on its own; hide it for navigation. (Not the name and confirm
  // prompts the checks answer: they are on a layer of their own.)
  await page.addStyleTag({ content: ".modal-backdrop:not(.confirm-layer){display:none !important}" });
  return { child, browser, page };
}

/** Quit like a user (lessons: a hard kill is not a restart). */
async function quit(run) {
  try {
    await run.page.evaluate(() => window.close());
  } catch {
    /* already closing */
  }
  for (let i = 0; i < 40 && run.child.exitCode === null; i++) await sleep(250);
  if (run.child.exitCode === null) run.child.kill();
  try {
    await run.browser.close();
  } catch {
    /* gone */
  }
  await sleep(500);
}

async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}

/** The page's size in CSS px at the window's own scale. Never `page.setViewportSize`: over CDP it also sets
 *  devicePixelRatio to 1, so a `--scale 1.5` run would go on at 1 (tasks/lessons.md, "--scale"). */
const cdpOf = new WeakMap();
async function setSize(page, width, height) {
  if (!cdpOf.has(page)) cdpOf.set(page, await page.context().newCDPSession(page));
  await cdpOf.get(page).send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
}

const navLabels = (page) => page.locator("nav.prod-steps button").evaluateAll((bs) => bs.map((b) => b.textContent.trim()));
const navRows = (page) => page.locator("nav.prod-steps button").evaluateAll((bs) => new Set(bs.map((b) => Math.round(b.getBoundingClientRect().top))).size);

let run;
try {
  run = await launch();
  let { page } = run;
  await setSize(page, 1280, 860);

  /* 1. top bar */
  const tabs = (await page.locator(".view-tabs [role=tab]").allTextContents()).map((t) => t.trim());
  check("1", "the top bar has two tabs, Chat and Production Assistant", JSON.stringify(tabs) === JSON.stringify(["Chat", "Production Assistant"]), tabs.join(" | "));

  /* make a production before the Production Assistant first mounts (its picker reads the list on mount) */
  const parent = path.join(prodParent, "Bright Future"); // the production is made in a folder of its own inside this one
  const created = await page.evaluate(async (f) => {
    const p = await window.cascade.createProduction("Bright Future", f);
    return { id: p.meta.id, folder: p.meta.folder, refs: p.assets.referencesDir };
  }, parent);
  /* a reference the suites' @ menus offer: a picture dropped in the references folder, adopted by a rescan */
  const red = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const g = c.getContext("2d");
    g.fillStyle = "#e33";
    g.fillRect(0, 0, 8, 8);
    return c.toDataURL("image/png").split(",")[1];
  });
  fs.mkdirSync(path.join(created.folder, created.refs), { recursive: true });
  fs.writeFileSync(path.join(created.folder, created.refs, "Logo.png"), Buffer.from(red, "base64"));
  await page.evaluate(async (id) => window.cascade.scanReferencesFolder(id), created.id);
  /* a brand, as Design sets it: Mograph Suite's "Use production brand" offers it */
  await page.evaluate(async (id) => {
    const p = await window.cascade.loadProduction(id);
    await window.cascade.saveProduction({ ...p, brand: { colors: ["#0d1117", "#a371f7", "#2ea043"], font: "Inter" } });
  }, created.id);
  /* one shot, for "Use in storyboard" (shots come from script ingestion, which needs a model; written in the document here) */
  const prodDoc = path.join(userData, "productions", `${created.id}.json`);
  const seeded = JSON.parse(fs.readFileSync(prodDoc, "utf8"));
  seeded.scenes = [{ number: 1, title: "Opening", shots: [{ id: "shot-0100", number: "0100", audio: "", visual: "The city at night." }] }];
  await sleep(50);
  fs.writeFileSync(prodDoc, JSON.stringify(seeded, null, 2));

  /* 2. start page */
  await page.getByRole("tab", { name: "Production Assistant" }).click();
  await sleep(600);
  const hint = (await page.locator(".prod-welcome-suites").textContent().catch(() => "")) ?? "";
  check("2", "the start page says the suites are inside a production", /Mograph Suite/.test(hint) && /3D Suite/.test(hint), hint);
  await shot(page, "01-start-page");

  /* open it */
  await page.locator(".prod-card-open", { hasText: "Bright Future" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await sleep(500);

  /* 3. nav */
  const labels = await navLabels(page);
  const want = ["Script", "Design", "Storyboard", "Animatic", "Assembly", "Moodboard", "Image Suite", "Mograph Suitebeta", "3D Suitebeta", "Expenses"];
  check("3", "the nav lists the pages, then Moodboard, Image Suite, Mograph Suite (beta), 3D Suite (beta), Expenses", JSON.stringify(labels) === JSON.stringify(want), labels.join(" | "));
  check("3", "no page is numbered", labels.every((l) => !/^\d+\s|\d\s*·|step\s*\d/i.test(l)));
  const headings = await page.locator(".prod-body h3").allTextContents();
  check("3", "the page heading has no number", headings.length > 0 && headings.every((h) => !/^\s*\d\s*·/.test(h)), headings.slice(0, 2).join(" | "));
  await shot(page, "02-nav-1280");

  /* 4. widths */
  check("4", "at 1280 px the nav is one row", (await navRows(page)) === 1, `rows: ${await navRows(page)}`);
  await setSize(page, 900, 860);
  await sleep(300);
  const reachable = await page.locator("nav.prod-steps").evaluate((nav) => {
    const tools = [...nav.querySelectorAll("button[data-panel]")];
    return tools.every((b) => {
      b.scrollIntoView({ inline: "nearest" });
      const r = b.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      return r.left >= n.left - 1 && r.right <= n.right + 1;
    });
  });
  check("4", "at 900 px every tool can be scrolled into view and clicked", reachable);
  await shot(page, "03-nav-900");
  await setSize(page, 1280, 860);
  await page.locator("nav.prod-steps").evaluate((nav) => (nav.scrollLeft = 0));
  await sleep(300);

  /* 5. Mograph Suite */
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-start"]').waitFor({ timeout: 15_000 });
  const startCard = await page.evaluate(async () => {
    const card = document.querySelector('[data-testid="mograph-start"]');
    const prod = (await window.cascade.listProductions()).find((p) => p.name === "Bright Future");
    return {
      composer: !!card.querySelector('[role="textbox"][aria-label="Message to Mograph Suite"]'),
      examples: card.querySelectorAll(".mg-example").length,
      tags: [...card.querySelectorAll(".mg-example")].map((b) => [...b.querySelectorAll(".example-tag")].map((t) => t.textContent).join("+")),
      empty: card.querySelector('[data-testid="mograph-start-empty"]')?.textContent ?? null,
      videos: prod ? (await window.cascade.listMographs(prod.id)).length : -1,
    };
  });
  check("5", "a production with no video shows one card (composer, three examples, Start empty) and makes no video on its own", startCard.composer && startCard.examples === 3 && startCard.empty === "Start empty" && startCard.videos === 0, JSON.stringify(startCard));
  check("5", "the start card's first example names the production's reference (Logo)", startCard.tags[0] === "Logo", JSON.stringify(startCard.tags));
  await shot(page, "04a-mograph-start");
  await page.locator('[data-testid="mograph-start-empty"]').click();
  await page.locator('form.modal[aria-label="Name the new video"] input.name-prompt-input').fill("Opening");
  await page.locator('form.modal[aria-label="Name the new video"] button[type="submit"]').click();
  await page.locator('[data-testid="mograph-root"]').waitFor({ timeout: 15_000 });
  await sleep(1200);
  const head = await page.evaluate(() => ({ menu: document.querySelector('[data-testid="mograph-video-menu"]')?.textContent ?? null, rail: !!document.querySelector(".mg-projects"), newVideo: !!document.querySelector('[data-testid="mograph-new-video"]') }));
  check("5", "Start empty asks for a name; the editor's header has the video menu and New video, and there is no left rail", head.menu === "Opening▾" && !head.rail && head.newVideo, JSON.stringify(head));
  const brandBox = page.locator('[data-testid="mograph-brand"] input');
  const brandOn = await brandBox.isChecked().catch(() => null);
  await brandBox.click().catch(() => {});
  await sleep(300);
  const kept = await page.evaluate(async () => {
    const id = document.querySelector('[data-testid="mograph-root"]').dataset.projectId;
    return (await window.cascade.openMograph(id))?.useBrand;
  });
  await brandBox.click().catch(() => {});
  await sleep(300);
  const swatches = await page.locator('[data-testid="mograph-brand"] .mg-swatches span').count();
  check("5", "the header's Use production brand is on by default, shows the palette, and is kept with the video", brandOn === true && kept === false && swatches === 3 && (await brandBox.isChecked()), `on: ${brandOn}, saved after turning off: ${kept}, swatches: ${swatches}`);
  const fill = await page.evaluate(() => {
    const body = document.querySelector(".prod-body").getBoundingClientRect();
    const root = document.querySelector('[data-testid="mograph-root"]').getBoundingClientRect();
    return { body: [Math.round(body.width), Math.round(body.height)], root: [Math.round(root.width), Math.round(root.height)] };
  });
  check("5", "Mograph Suite opens inside the production and fills its body", Math.abs(fill.body[0] - fill.root[0]) <= 1 && Math.abs(fill.body[1] - fill.root[1]) <= 1, JSON.stringify(fill));
  await shot(page, "04-mograph-suite");
  await page.evaluate(() => (document.querySelector('[data-testid="mograph-root"]').dataset.marker = "first"));
  await page.locator("nav.prod-steps button", { hasText: /^Storyboard$/ }).click();
  await sleep(400);
  const hiddenWhileAway = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="mograph-root"]').parentElement).display === "none");
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await sleep(400);
  const same = await page.evaluate(() => document.querySelector('[data-testid="mograph-root"]')?.dataset.marker === "first");
  check("5", "a visit to Storyboard hides Mograph Suite and comes back to the same editor", hiddenWhileAway && same, `hidden: ${hiddenWhileAway}, same: ${same}`);
  const owner = await page.locator(".prod-history-btns").getAttribute("data-undo-owner");
  check("5", "in Mograph Suite the header's Undo acts on the video", owner === "panel", owner);

  /* 5b. Mograph storage */
  const meta = await page.evaluate(async () => (await window.cascade.listProductions()).find((p) => p.name === "Bright Future") ?? null);
  const prodId = meta?.id ?? null;
  const prodFolder = meta?.folder ?? ""; // the production's own folder, made inside the one it was given
  const videos = await page.evaluate(async (id) => window.cascade.listMographs(id), prodId);
  const video = videos[0];
  const docFile = video ? path.join(userData, "mograph-videos", `${video.id}.json`) : "";
  const doc = docFile && fs.existsSync(docFile) ? JSON.parse(fs.readFileSync(docFile, "utf8")) : null;
  const videoDir = doc ? path.join(prodFolder, "mograph", doc.folder) : "";
  check(
    "5b",
    "the video's document is in app data, tagged with its production; its files are in the production's folder",
    videos.length === 1 && doc?.productionId === prodId && fs.existsSync(path.join(videoDir, "assets")) && !fs.existsSync(path.join(userData, "mographs")),
    `videos: ${videos.length}, doc: ${!!doc}, production: ${doc?.productionId === prodId}, folder: ${videoDir}`,
  );
  if (video) {
    await page.locator('[data-testid="mograph-video-menu"]').click();
    const listed = (await page.locator('.mg-video-list [role="menuitemradio"]').allTextContents()).map((t) => t.trim());
    await shot(page, "04c-mograph-video-menu");
    await page.locator(".mg-video-list button", { hasText: "Rename this video…" }).click();
    await page.locator('form.modal[aria-label="Rename video"] input.name-prompt-input').fill("Opening titles");
    await page.locator('form.modal[aria-label="Rename video"] button[type="submit"]').click();
    await sleep(600);
    const after = fs.readdirSync(path.join(prodFolder, "mograph"));
    const shown = await page.locator('[data-testid="mograph-video-menu"]').textContent();
    check("5b", "the header's menu lists the video; Rename this video… renames it and its folder in the production", JSON.stringify(listed) === JSON.stringify(["Opening"]) && JSON.stringify(after) === JSON.stringify(["Opening titles"]) && shown === "Opening titles▾", `listed: ${listed.join(" | ")}, folders: ${after.join(" | ")}, header: ${shown}`);
  }

  /* 5c. Mograph Suite's composer: @ tags a reference, Enter picks it, Enter sends; the transcript shows a chip */
  const mgBox = page.locator('.mg-chat [role="textbox"][aria-label="Message to Mograph Suite"]');
  await mgBox.click();
  await page.keyboard.type("Animate @Lo");
  await sleep(200);
  const mgMenu = (await page.locator(".prod-ref-autocomplete-items button").allTextContents()).map((t) => t.trim());
  await page.keyboard.press("Enter");
  await sleep(200);
  const mgChip = await mgBox.locator(".prompt-tag-chip").allTextContents();
  const mgSentEarly = await page.locator(".mg-chat .msg.user").count();
  check("5c", "Mograph Suite: typing @Lo offers the production's reference; Enter picks it as a chip and sends nothing", JSON.stringify(mgMenu) === JSON.stringify(["@[Logo]"]) && JSON.stringify(mgChip) === JSON.stringify(["@[Logo]"]) && mgSentEarly === 0, `menu: ${mgMenu.join(" | ")}, chip: ${mgChip.join(" | ")}, sent: ${mgSentEarly}`);
  await page.keyboard.type(" in from the left");
  await page.keyboard.press("Enter");
  const mgSent = page.locator(".mg-chat .msg.user .msg-tag-chip");
  await mgSent.first().waitFor({ timeout: 10_000 }).catch(() => {});
  const mgShown = await mgSent
    .first()
    .evaluate(async (chip) => {
      const img = chip.querySelector("img");
      if (img && !img.complete) await new Promise((r) => img.addEventListener("load", r, { once: true }));
      return { text: chip.textContent, width: img?.naturalWidth ?? 0, message: chip.parentElement.textContent };
    })
    .catch(() => null);
  check("5c", "Mograph Suite: Enter sends; the message shows the tag as the reference's chip (its picture and name)", mgShown?.text === "Logo" && mgShown.width === 8 && mgShown.message === "Animate Logo in from the left", JSON.stringify(mgShown));
  const mgStatus = (await page.locator(".mg-chat .assistant-status").textContent().catch(() => "")) ?? "";
  check("5c", "Mograph Suite: one status line under the composer names the model", mgStatus.length > 0, mgStatus);
  await shot(page, "04b-mograph-composer");

  /* 5d. The Assets tab's "From this production": the reference drags onto the preview and goes into the video */
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  const fromTile = page.locator('.mg-from-tile[data-key^="ref:"]', { hasText: "Logo" });
  await fromTile.waitFor({ timeout: 10_000 }).catch(() => {});
  const groups = (await page.locator('[data-testid="mograph-from-production"] h5').allTextContents()).map((t) => t.trim());
  await shot(page, "04d-mograph-from-production");
  await fromTile.locator(".mg-from-pic").dragTo(page.locator(".mg-stages"));
  await sleep(1500);
  const placed = await page.evaluate(async () => {
    const id = document.querySelector('[data-testid="mograph-root"]').dataset.projectId;
    const v = await window.cascade.openMograph(id);
    return { srcs: v.spec.elements.flatMap((e) => (e.src ? [e.src] : [])), assets: v.assets.map((a) => a.rel) };
  });
  check("5d", "From this production lists the reference; dragged onto the preview, it is copied into the video's assets (once) and put in the video", groups.includes("References") && placed.srcs.includes("assets/Logo.png") && placed.assets.filter((a) => /Logo/.test(a)).length === 1, JSON.stringify({ groups, ...placed }));

  /* 5e. The Export tab's "Use as clip for shot…": a finished export becomes a shot's clip (a reference video piped to its output) */
  // Started without waiting: while it runs, Mograph Suite's nav button has the working dot (its job is in Generations).
  await page.evaluate(() => {
    const id = document.querySelector('[data-testid="mograph-root"]').dataset.projectId;
    window.__mgExport = window.cascade.exportMograph(id, "draft").catch((e) => ({ error: String(e) }));
  });
  const dotWhile = await page.locator('[data-testid="prod-working-mograph"]').waitFor({ timeout: 10_000 }).then(() => true, () => false);
  await shot(page, "04h-mograph-working-dot");
  const exported = await page.evaluate(() => window.__mgExport);
  const dotAfter = await page.locator('[data-testid="prod-working-mograph"]').waitFor({ state: "detached", timeout: 10_000 }).then(() => true, () => false);
  check("5e", "while the export runs, Mograph Suite's nav button has the working dot; it goes when the export is done", dotWhile && dotAfter && !exported.error, JSON.stringify({ dotWhile, dotAfter, error: exported.error ?? null }));
  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  const useBtn = page.locator('[data-testid="mograph-use-in-storyboard"]').first();
  await useBtn.waitFor({ timeout: 10_000 }).catch(() => {});
  await useBtn.click().catch(() => {});
  const pickerTiles = (await page.locator('[data-testid="shot-picker"] .shot-pick-tile').allTextContents().catch(() => [])).map((t) => t.trim());
  await shot(page, "04e-mograph-use-in-storyboard");
  await page.locator('[data-testid="shot-picker"] .shot-pick-tile[data-shot="shot-0100"]').click().catch(() => {});
  await page.locator('[data-testid="mograph-export-status"]').waitFor({ timeout: 15_000 }).catch(() => {});
  const placedLine = (await page.locator('[data-testid="mograph-export-status"]').textContent().catch(() => "")) ?? "";
  const onShot = await page.evaluate(async (id) => {
    const p = await window.cascade.loadProduction(id);
    const s = p.scenes[0].shots[0];
    const ref = (p.references ?? []).find((r) => r.id === s.graphOutputRefId);
    return { source: s.graphOutputSource ?? null, videoPath: s.videoPath ?? null, ref: ref?.name ?? null, media: ref?.media ?? null };
  }, prodId);
  const copied = !!onShot.videoPath && fs.existsSync(path.join(prodFolder, onShot.videoPath)) && fs.existsSync(path.join(prodFolder, "out", "mograph", exported.file ?? "none"));
  check(
    "5e",
    "Export tab: Use as clip for shot… lists the production's shots; picking one makes the export that shot's clip, a reference video in References (the export stays in out/mograph)",
    !exported.error && JSON.stringify(pickerTiles) === JSON.stringify(["Shot 0100The city at night."]) && onShot.source === "ref" && onShot.media === "video" && onShot.ref === "Opening titles" && /^references\//.test(onShot.videoPath ?? "") && copied && placedLine === "Shot 0100 plays Opening titles now, in Animatic and Assembly.",
    JSON.stringify({ exported, pickerTiles, onShot, copied, placedLine }),
  );
  await useBtn.click().catch(() => {});
  const refreshed = (await page.locator('[data-testid="shot-picker"] .shot-pick-tile').allTextContents().catch(() => [])).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await sleep(200);
  await shot(page, "04f-mograph-export-placed");
  check("5e", "the Production Assistant took the change: picking again, the shot has a clip", JSON.stringify(refreshed) === JSON.stringify(["Shot 0100Has a clipThe city at night."]), refreshed.join(" | "));

  /* 5f. The Export tab's result actions, as in every suite: an export's, its right-click, Save as reference…, and the saved frame's
     (Delete… is left out: it uses the real Recycle Bin) */
  const exportRow = page.locator('[data-testid="mograph-exports"] li').first();
  const rowActions = (await exportRow.locator(".mg-export-actions > button").allTextContents()).map((t) => t.trim());
  await exportRow.click({ button: "right", position: { x: 20, y: 6 } });
  const rowMenu = (await page.locator(".session-context-menu .ctx-item").allTextContents()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await exportRow.locator('[data-testid="mograph-export-reference"]').click();
  const clipDialog = page.locator('form.modal[aria-label="Save as reference"]');
  await clipDialog.locator("input.name-prompt-input").fill("Titles clip");
  await clipDialog.locator('button[type="submit"]').click();
  await page.locator('[data-testid="mograph-export-status"]', { hasText: "Titles clip" }).waitFor({ timeout: 10_000 }).catch(() => {});
  const clipLine = (await page.locator('[data-testid="mograph-export-status"]').textContent().catch(() => "")) ?? "";
  const clipRef = await page.evaluate(async (id) => ((await window.cascade.loadProduction(id)).references ?? []).find((r) => r.name === "Titles clip") ?? null, prodId);
  check(
    "5f",
    "an export's actions read Use as clip for shot… · Save as reference… · Show in folder · Delete…, the same first on its right-click (Show in folder once); Save as reference… makes the video a reference",
    JSON.stringify(rowActions) === JSON.stringify(["Use as clip for shot…", "Save as reference…", "Show in folder", "Delete…"]) &&
      JSON.stringify(rowMenu.slice(0, 4)) === JSON.stringify(rowActions) &&
      !rowMenu.includes("Open file folder") &&
      clipLine === "Saved as the reference @[Titles clip]: prompts can tag it." &&
      clipRef?.media === "video" &&
      fs.existsSync(path.join(prodFolder, clipRef?.mediaPath ?? "-")),
    JSON.stringify({ rowActions, rowMenu, clipLine, clipRef }),
  );
  await page.locator('[data-testid="mograph-export-frame"]').click();
  const stillBox = page.locator('[data-testid="mograph-still"]');
  await stillBox.waitFor({ timeout: 15_000 }).catch(() => {});
  const still = await stillBox
    .evaluate(async (el) => {
      const img = el.querySelector("img");
      if (img && !img.complete) await new Promise((r) => img.addEventListener("load", r, { once: true }));
      return { width: img?.naturalWidth ?? 0, actions: [...el.querySelectorAll(".mg-export-actions > button")].map((b) => b.textContent) };
    })
    .catch(() => null);
  await shot(page, "04g-mograph-export-actions");
  check(
    "5f",
    "Save this frame shows the frame as a picture, with Use as frame for shot… · Save as reference… · Edit in Image Suite · Show in folder",
    !!still && still.width > 0 && JSON.stringify(still.actions) === JSON.stringify(["Use as frame for shot…", "Save as reference…", "Edit in Image Suite", "Show in folder"]),
    JSON.stringify(still),
  );

  /* 5g. Pop out: Mograph Suite in a window of its own; this window says where it went; the suite's events reach the
     window; Bring it back here closes it and the suite is back */
  const popVideo = await page.locator('[data-testid="mograph-root"]').getAttribute("data-project-id");
  const popTitle = (await page.locator('[data-testid="mograph-video-menu"]').textContent())?.replace(/\s*▾\s*$/, "").trim();
  const detachedPage = () => run.browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes("window=detached"));
  await page.locator('[data-testid="mograph-pop-out"]').click();
  let pop = null;
  for (let i = 0; i < 60 && !pop; i++) {
    pop = detachedPage() ?? null;
    if (!pop) await sleep(250);
  }
  if (pop) {
    pop.on("pageerror", (e) => problems.push(`pageerror (popped out): ${e.message}`));
    pop.on("console", (m) => m.type() === "error" && problems.push(`console.error (popped out): ${m.text()}`));
    await pop.locator('[data-testid="mograph-root"]').waitFor({ timeout: 15_000 }).catch(() => {});
  }
  const popState = pop
    ? await pop.evaluate(() => ({
        bar: document.querySelector(".detached-canvas-title")?.textContent ?? null,
        video: document.querySelector('[data-testid="mograph-root"]')?.getAttribute("data-project-id") ?? null,
        putBack: !!document.querySelector('[data-testid="mograph-put-back"]'),
        popOut: !!document.querySelector('[data-testid="mograph-pop-out"]'),
        nav: !!document.querySelector("nav.prod-steps:not([hidden])") && getComputedStyle(document.querySelector("nav.prod-steps")).display !== "none",
      }))
    : null;
  await sleep(300);
  const away = await page.evaluate(() => ({
    text: document.querySelector('[data-testid="mograph-away"]')?.textContent ?? null,
    editors: document.querySelectorAll('[data-testid="mograph-root"]').length,
  }));
  if (pop) await shot(pop, "04h-mograph-popped-out");
  await shot(page, "04i-mograph-away");
  check(
    "5g",
    "Pop out opens Mograph Suite in its own window on the same video, with Put back; this window says where it went and has no editor of its own",
    !!popState && popState.video === popVideo && popState.bar === "Bright Future — Mograph Suite" && popState.putBack && !popState.popOut && !popState.nav && /open in its own window/.test(away.text ?? "") && away.editors === 0,
    JSON.stringify({ popVideo, popState, away }),
  );
  // The suite's events reach the window: a rename (main sends the video's new spec) shows in its header.
  await page.evaluate(([id]) => window.cascade.renameMograph(id, "Opening titles, popped"), [popVideo]);
  const renamedThere = pop ? await pop.locator('[data-testid="mograph-video-menu"]', { hasText: "Opening titles, popped" }).waitFor({ timeout: 5000 }).then(() => true).catch(() => false) : false;
  await page.evaluate(([id, t]) => window.cascade.renameMograph(id, t), [popVideo, popTitle]);
  // A Generations row of the suite's (the export of 5e), clicked here, shows its job in that window: the Export tab.
  await page.locator(".prod-queue-btn").click();
  await page.locator(".prod-queue-row", { hasText: "Opening titles (draft)" }).first().locator(".prod-queue-row-open").click().catch(() => {});
  const popTab = pop
    ? await pop.locator('.mg-side-tab[aria-selected="true"]', { hasText: "Export" }).waitFor({ timeout: 5000 }).then(() => "Export").catch(async () => (await pop.locator('.mg-side-tab[aria-selected="true"]').textContent().catch(() => null)))
    : null;
  const stillAway = await page.locator('[data-testid="mograph-away"]').count();
  check("5g", "popped out, a Mograph job's Generations row shows the job in that window (its video, on the Export tab); this window keeps saying where the suite went", popTab === "Export" && stillAway === 1, JSON.stringify({ popTab, stillAway }));
  await page.locator('[data-testid="mograph-away-back"]').click();
  let closed = false;
  for (let i = 0; i < 40 && !closed; i++) {
    closed = !detachedPage();
    if (!closed) await sleep(250);
  }
  await page.locator('[data-testid="mograph-root"]').waitFor({ timeout: 10_000 }).catch(() => {});
  const popBack = await page.evaluate(() => ({ video: document.querySelector('[data-testid="mograph-root"]')?.getAttribute("data-project-id") ?? null, away: !!document.querySelector('[data-testid="mograph-away"]') }));
  check(
    "5g",
    "the popped-out window gets the suite's events (a rename shows there); Bring it back here closes it and the suite is back here on the same video",
    renamedThere && closed && popBack.video === popVideo && !popBack.away,
    JSON.stringify({ renamedThere, closed, popBack }),
  );

  /* 9. Image Suite: a history of two images (one made from the other), as its document and files */
  const suitePng = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 36;
    const g = c.getContext("2d");
    g.fillStyle = "#7a1f2b";
    g.fillRect(0, 0, 64, 36);
    g.fillStyle = "#f2c14e";
    g.fillRect(20, 10, 24, 14);
    return c.toDataURL("image/png").split(",")[1];
  });
  fs.mkdirSync(path.join(prodFolder, "out", "suite"), { recursive: true });
  for (const f of ["gondola-dusk.png", "gondola-night.png", "gondola-dusk-darker.png"]) fs.writeFileSync(path.join(prodFolder, "out", "suite", f), Buffer.from(suitePng, "base64"));
  const suiteEntry = (id, parentId, prompt, file, n, over = {}) => ({ id, parentId, kind: "generate", createdAt: `2026-12-07T10:00:0${n}.000Z`, model: "openart:x", resolution: "1k", prompt, promptRefs: [], outputPath: `out/suite/${file}`, refIds: [], ...over });
  fs.mkdirSync(path.join(userData, "suites"), { recursive: true });
  fs.writeFileSync(
    path.join(userData, "suites", `${prodId}.json`),
    JSON.stringify({
      productionId: prodId,
      session: {
        version: 1,
        // e2 is a Generate an older suite filed under the image selected then (e1): History puts it at the top level.
        // e3 is an Edit of e1: it sits under e1.
        entries: [
          suiteEntry("e1", null, "A red gondola at dusk", "gondola-dusk.png", 1),
          suiteEntry("e2", "e1", "A red gondola at night", "gondola-night.png", 2),
          suiteEntry("e3", null, "Make the sky darker", "gondola-dusk-darker.png", 3, { kind: "edit", sourcePath: "out/suite/gondola-dusk.png" }),
        ],
        selectedId: "e2",
        draft: { mode: "generate", prompt: "A red gondola at night", model: "openart:x", resolution: "1k", refIds: [] },
      },
    }),
  );
  await page.locator('nav.prod-steps button[data-panel="image"]').click();
  await page.locator(".suite").waitFor({ timeout: 10_000 });
  await page.locator(".suite-rail-list .suite-rail-row").first().waitFor({ timeout: 10_000 }).catch(() => {});
  await sleep(400);
  const imageSuite = await page.evaluate(() => ({
    tabs: [...document.querySelectorAll(".suite-prompt-tab")].map((t) => t.textContent),
    quote: /Last quote/.test(document.querySelector(".suite-prompt")?.textContent ?? ""),
    rail: [...document.querySelectorAll(".suite-rail-list .suite-rail-row")].map((r) => `${r.classList.contains("variation") ? "  " : ""}${r.querySelector(".suite-rail-prompt")?.textContent}`),
    banner: !!document.querySelector('[data-testid="suite-starting-from"]') || /Starting from|Start fresh/.test(document.querySelector(".suite-prompt")?.textContent ?? ""),
    actions: [...document.querySelectorAll(".suite-canvas-actions button")].map((b) => b.textContent),
  }));
  check(
    "9",
    "Image Suite: tabs Generate · Edit · Upscale, no quote line; History puts an edit under the image it was made from and every Generate at the top level (an old file's filing too); no Starting from / Start fresh; the image's actions as in every suite",
    JSON.stringify(imageSuite.tabs) === JSON.stringify(["Generate", "Edit", "Upscale"]) &&
      !imageSuite.quote &&
      JSON.stringify(imageSuite.rail) === JSON.stringify(["A red gondola at dusk", "  Make the sky darker", "A red gondola at night"]) &&
      !imageSuite.banner &&
      JSON.stringify(imageSuite.actions) === JSON.stringify(["Use in… ▾", "Save as reference…", "Edit this image", "Show in folder", "Delete…"]),
    JSON.stringify(imageSuite),
  );
  await shot(page, "07-image-suite");
  /* Use in… ▸ Use as frame for shot…: the shot that plays the Mograph clip (5e) gets the image as its frame */
  await page.locator('.suite-canvas [data-testid="result-use"]').click();
  const useItems = (await page.locator('.suite-canvas .result-use-menu [role="menuitem"]').allTextContents()).map((t) => t.trim());
  await shot(page, "07a-image-suite-use-in");
  check("9", "Use in… opens its places: a shot's frame, a Mograph video", JSON.stringify(useItems) === JSON.stringify(["Use as frame for shot…", "Add to Mograph video…"]), JSON.stringify(useItems));
  await page.locator('[data-testid="suite-use-as-frame"]').click();
  await page.locator('[data-testid="shot-picker"] button.shot-pick-tile[data-shot="shot-0100"]').click();
  await page.locator('[data-testid="suite-canvas-status"]').waitFor({ timeout: 10_000 }).catch(() => {});
  const framed = {
    status: await page.locator('[data-testid="suite-canvas-status"]').textContent().catch(() => null),
    pickerOpen: await page.locator('[data-testid="shot-picker"]').count(),
    shot: await page.evaluate(async (id) => {
      const s = (await window.cascade.loadProduction(id)).scenes[0].shots[0];
      return { source: s.graphOutputSource, take: s.graphImageGens?.[s.graphImageGenIndex ?? 0] ?? null };
    }, prodId),
  };
  check(
    "9",
    "Use as frame for shot… puts the image on the picked shot as its frame (a new take, piped to the output, over the clip it played) and says so",
    framed.status === "Shot 0100 shows this image now, on the storyboard and in the animatic." &&
      framed.pickerOpen === 0 &&
      framed.shot.source === "imagegen" &&
      framed.shot.take?.prompt === "A red gondola at night" &&
      /^boards\/0100\/shot-0100-\w+\.jpg$/.test(framed.shot.take?.path ?? "") &&
      fs.existsSync(path.join(prodFolder, framed.shot.take?.path ?? "-")),
    JSON.stringify(framed),
  );
  await shot(page, "07b-image-suite-frame");
  /* Use in… ▸ Add to Mograph video…: the image goes into the video's assets */
  await page.locator('.suite-canvas [data-testid="result-use"]').click();
  await page.locator('[data-testid="suite-to-mograph"]').click();
  const videoPicker = page.locator('[data-testid="mograph-video-picker"]');
  await videoPicker.locator("button[data-video]").first().waitFor({ timeout: 10_000 }).catch(() => {});
  const videoTiles = (await videoPicker.locator("button[data-video] strong").allTextContents()).map((t) => t.trim());
  await shot(page, "07d-image-suite-to-mograph");
  await videoPicker.locator("button[data-video]").first().click();
  await page.locator('[data-testid="suite-canvas-status"]', { hasText: "Mograph" }).waitFor({ timeout: 15_000 }).catch(() => {});
  const toVideo = {
    status: await page.locator('[data-testid="suite-canvas-status"]').textContent().catch(() => null),
    pickerOpen: await videoPicker.count(),
    assets: await page.evaluate(async (id) => {
      const [v] = await window.cascade.listMographs(id);
      return v ? (await window.cascade.openMograph(v.id)).assets.filter((a) => a.fromRef?.id === "image:e2").map((a) => a.rel) : null;
    }, prodId),
  };
  check(
    "9",
    "Add to Mograph video… lists the production's videos; picking one puts the image in its assets and says so",
    JSON.stringify(videoTiles) === JSON.stringify(["Opening titles"]) &&
      toVideo.status === "This image is in the assets of the Mograph video “Opening titles” now." &&
      toVideo.pickerOpen === 0 &&
      toVideo.assets?.length === 1,
    JSON.stringify({ videoTiles, ...toVideo }),
  );
  /* Edit starts from the image on the canvas; Change… opens the grouped, searchable picker */
  await page.locator(".suite-prompt-tab", { hasText: "Edit" }).click();
  const editFrom = await page.locator('[data-testid="suite-source"] .suite-source-name').textContent().catch(() => null);
  await page.locator('[data-testid="suite-source"] button', { hasText: "Change…" }).click();
  const srcPicker = page.locator('[data-testid="suite-source-picker"]');
  await srcPicker.waitFor({ timeout: 5_000 }).catch(() => {});
  await sleep(300);
  const srcGroups = (await srcPicker.locator(".suite-src-group h4").allTextContents()).map((t) => t.trim());
  await shot(page, "07c-image-suite-source-picker");
  await srcPicker.locator('input[type="search"]').fill("logo");
  await page.keyboard.press("Enter");
  await sleep(200);
  const picked = await page.locator('[data-testid="suite-source"] .suite-source-name').textContent().catch(() => null);
  check(
    "9",
    "Edit starts from the image on the canvas; Change… groups recent results, storyboard frames and references, and a search plus Enter picks one",
    editFrom === "A red gondola at night" && JSON.stringify(srcGroups) === JSON.stringify(["Recent results 3", "Storyboard frames 1", "Uncategorized 1"]) && picked === "Logo",
    JSON.stringify({ editFrom, srcGroups, picked }),
  );
  await page.locator(".suite-prompt-tab", { hasText: "Generate" }).click();
  /* Generations lists the Mograph export (5e) as Mograph Suite's; its row opens that video on the Export tab */
  await page.locator(".prod-queue-btn").click();
  const exportRowEl = page.locator(".prod-queue-row", { hasText: "Opening titles (draft)" }).first();
  await exportRowEl.waitFor({ timeout: 5_000 }).catch(() => {});
  const exportJob = {
    label: (await exportRowEl.locator(".prod-queue-row-label").textContent().catch(() => null))?.trim() ?? null,
    state: (await exportRowEl.locator(".prod-queue-row-state").textContent().catch(() => null))?.trim() ?? null,
    meta: (await exportRowEl.locator(".prod-queue-row-meta").textContent().catch(() => null))?.trim() ?? null,
  };
  await shot(page, "07e-generations-suite-jobs");
  await exportRowEl.locator(".prod-queue-row-open").click().catch(() => {});
  await page.locator('[data-testid="mograph-root"]').waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  const openedTo = await page.evaluate(() => ({
    panel: document.querySelector("nav.prod-steps button.active")?.getAttribute("data-panel") ?? null,
    tab: document.querySelector('.mg-side-tab[aria-selected="true"]')?.textContent ?? null,
    queueOpen: !!document.querySelector(".prod-queue-panel"),
  }));
  check(
    "9",
    "Generations lists the Mograph export as Mograph Suite's; clicking it opens Mograph Suite on its video's Export tab",
    exportJob.label === "Opening titles (draft)" && exportJob.state === "Done" && /^Mograph Suite · MP4/.test(exportJob.meta ?? "") && openedTo.panel === "mograph" && openedTo.tab === "Export" && !openedTo.queueOpen,
    JSON.stringify({ exportJob, openedTo }),
  );

  /* a model in the production's 3d folder before 3D Suite opens: a small tetrahedron (named "triangle"), and its preview */
  fs.mkdirSync(path.join(prodFolder, "3d"), { recursive: true });
  fs.writeFileSync(path.join(prodFolder, "3d", "triangle.obj"), ["v 0 0 0", "v 1 0 0", "v 0 1 0", "v 0 0 1", "f 1 3 2", "f 1 2 4", "f 1 4 3", "f 2 3 4", ""].join("\n"));
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    c.getContext("2d").fillRect(0, 0, 8, 8);
    return c.toDataURL("image/png").split(",")[1];
  });
  fs.writeFileSync(path.join(prodFolder, "3d", "triangle.png"), Buffer.from(png, "base64"));

  /* 6. 3D Suite */
  await page.locator('nav.prod-steps button[data-panel="model3d"]').click();
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
  await sleep(800);
  const undoOff = await page.locator('[data-testid="prod-undo"]').isDisabled();
  check("6", "3D Suite opens inside the production; the header's Undo is off there", undoOff);

  /* 6b. 3D storage */
  const card = page.locator('[data-testid="model3d-grid"] .m3-card[data-stem="triangle"]');
  await card.waitFor({ timeout: 10_000 }).catch(() => {});
  const shown = await card
    .locator("img")
    .evaluate(async (img) => {
      if (!img.complete) await new Promise((r) => img.addEventListener("load", r, { once: true }));
      return { src: img.getAttribute("src"), width: img.naturalWidth };
    })
    .catch(() => null);
  check(
    "6b",
    "the gallery lists the model in the production's 3d folder; its preview is served from the production's host",
    !!shown && shown.width === 8 && shown.src.startsWith(`cascade-media://${prodId}/3d/triangle.png`),
    JSON.stringify(shown),
  );
  await shot(page, "05-3d-suite");

  /* 6d. The setup strip; a model in a side panel: its actions, Use as frame for shot…, Save as reference, Rename (Delete is left out: it
     uses the real Recycle Bin) */
  const strip = await page.evaluate(() => ({
    forma: document.querySelector('[data-testid="model3d-forma"]')?.textContent ?? null,
    tripo: document.querySelector('[data-testid="model3d-tripo"]')?.textContent ?? null,
    panels: !!document.querySelector('[data-testid="model3d-tripo-setup"]'),
  }));
  check("6d", "one setup strip says Forma is not set up and Tripo is signed out, each with what to do; no setup panels in the gallery", strip.forma === "Forma: not set upSet up Forma" && strip.tripo === "Tripo: signed outSign in" && !strip.panels, JSON.stringify(strip));
  const gridBefore = await page.locator('[data-testid="model3d-grid"]').boundingBox();
  await card.click();
  await page.locator('[data-testid="model3d-detail"]').waitFor({ timeout: 5_000 }).catch(() => {});
  const side = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="model3d-detail"]')?.getBoundingClientRect();
    const g = document.querySelector('[data-testid="model3d-grid"]')?.getBoundingClientRect();
    return d && g ? { detailLeft: Math.round(d.left), gridRight: Math.round(g.right), gridTop: Math.round(g.top), actions: [...document.querySelector(".m3-detail-actions").children].map((b) => b.textContent) } : null;
  });
  check(
    "6d",
    "a model opens in a side panel to the right of the grid, which does not move, with its actions",
    !!side && side.detailLeft >= side.gridRight && Math.abs(side.gridTop - Math.round(gridBefore?.y ?? -1)) <= 1 && JSON.stringify(side.actions) === JSON.stringify(["Use in… ▾", "Save as reference…", "Edit in Image Suite", "Show in folder", "Rename…", "Delete…"]),
    JSON.stringify({ side, gridTop: gridBefore?.y }),
  );
  await shot(page, "05c-3d-side-panel");
  await page.locator('[data-testid="model3d-detail"] .m3-detail-img').click({ button: "right" });
  const m3Menu = (await page.locator(".session-context-menu .ctx-item").allTextContents()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="model3d-detail"] [data-testid="result-use"]').click();
  const m3ToVideo = await page.locator('[data-testid="model3d-to-mograph"]').evaluate((b) => ({ disabled: b.disabled, title: b.title })).catch(() => null);
  await page.locator('[data-testid="model3d-use-as-frame"]').click();
  await page.locator('[data-testid="shot-picker"] button.shot-pick-tile[data-shot="shot-0100"]').click();
  await page.locator('[data-testid="model3d-note"]').waitFor({ timeout: 10_000 }).catch(() => {});
  const m3Framed = {
    note: await page.locator('[data-testid="model3d-note"]').textContent().catch(() => null),
    take: await page.evaluate(async (id) => {
      const s = (await window.cascade.loadProduction(id)).scenes[0].shots[0];
      return { source: s.graphOutputSource, path: s.graphImageGens?.[s.graphImageGenIndex ?? 0]?.path ?? null };
    }, prodId),
  };
  check(
    "6d",
    "the picture's right-click offers the same actions first; an .obj cannot go into a Mograph video (it says why); Use as frame for shot… makes the model's picture the shot's frame",
      JSON.stringify(m3Menu.slice(0, 6)) === JSON.stringify(["Use as frame for shot…", "Save as reference…", "Edit in Image Suite", "Show in folder", "Rename…", "Delete…"]) &&
      m3ToVideo?.disabled === true &&
      m3ToVideo.title === "Only a .glb or .gltf model can go into a Mograph video." &&
      m3Framed.note === "Shot 0100 shows the picture of triangle now, on the storyboard and in the animatic." &&
      m3Framed.take.source === "imagegen" &&
      fs.existsSync(path.join(prodFolder, m3Framed.take.path ?? "-")),
    JSON.stringify({ m3Menu, m3ToVideo, m3Framed }),
  );
  await page.locator('[data-testid="model3d-save-reference"]').click();
  const refDialog = page.locator('form.modal[aria-label="Save as reference"]');
  await refDialog.locator("input.name-prompt-input").fill("Triangle prop");
  await refDialog.locator('button[type="submit"]').click();
  await page.locator('[data-testid="model3d-note"]').waitFor({ timeout: 10_000 }).catch(() => {});
  const refNote = (await page.locator('[data-testid="model3d-note"]').textContent().catch(() => "")) ?? "";
  const savedRef = await page.evaluate(async (id) => ((await window.cascade.loadProduction(id)).references ?? []).find((r) => r.name === "Triangle prop") ?? null, prodId);
  check(
    "6d",
    "Save as reference… names the model's picture and it becomes a production reference, copied into References",
    refNote === "Saved as the reference @[Triangle prop]: storyboard prompts can tag it." && !!savedRef?.imagePath && fs.existsSync(path.join(prodFolder, savedRef.imagePath)) && savedRef.imagePath.startsWith("references/"),
    JSON.stringify({ refNote, savedRef }),
  );
  await page.locator('[data-testid="model3d-rename"]').click();
  const renameDialog = page.locator('form.modal[aria-label="Rename model"]');
  await renameDialog.locator("input.name-prompt-input").fill("pyramid");
  await renameDialog.locator('button[type="submit"]').click();
  await page.locator('[data-testid="model3d-grid"] .m3-card[data-stem="pyramid"]').waitFor({ timeout: 10_000 }).catch(() => {});
  const renamed = fs.readdirSync(path.join(prodFolder, "3d")).filter((f) => !fs.statSync(path.join(prodFolder, "3d", f)).isDirectory()).sort();
  const openName = await page.locator('[data-testid="model3d-detail"] strong').textContent().catch(() => null);
  check("6d", "Rename… renames every file of the model and keeps it open under its new name", JSON.stringify(renamed) === JSON.stringify(["pyramid.obj", "pyramid.png"]) && openName === "pyramid", JSON.stringify({ renamed, openName }));
  /* the model in 3D: three.js loads only now; a drag turns it, Reset view puts it back */
  // three.js is not in the page's own script: it loads with the viewer (and the Mograph stage's 3D), on demand.
  // The renderer sits beside main in the build (out/renderer, or _verify-build/renderer for a side build).
  const rendererDir = path.join(path.dirname(mainEntry), "..", "renderer");
  const pageScript = /src="\.\/assets\/(index-[^"]+\.js)"/.exec(fs.readFileSync(path.join(rendererDir, "index.html"), "utf8"))?.[1];
  const threeInPage = pageScript ? fs.readFileSync(path.join(rendererDir, "assets", pageScript), "utf8").includes("THREE.WebGLRenderer") : null;
  await page.locator('[data-testid="model3d-look"] button', { hasText: "3D" }).click();
  const canvas3d = page.locator('[data-testid="model3d-viewer"] .m3-viewer-canvas');
  await canvas3d.locator("canvas").waitFor({ timeout: 15_000 }).catch(() => {});
  await sleep(500);
  const first = await canvas3d.screenshot().catch(() => null);
  await shot(page, "05e-3d-viewer");
  // How much of the canvas is the model: pixels well away from the viewer's light grey page.
  const inked = first
    ? await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - 0xf4) + Math.abs(px[i + 1] - 0xf6) + Math.abs(px[i + 2] - 0xf9) > 60) n++;
        return n / (px.length / 4);
      }, first.toString("base64"))
    : 0;
  const box3d = await canvas3d.boundingBox();
  if (box3d) {
    await page.mouse.move(box3d.x + box3d.width / 2, box3d.y + box3d.height / 2);
    await page.mouse.down();
    await page.mouse.move(box3d.x + box3d.width / 2 + 90, box3d.y + box3d.height / 2 + 20, { steps: 8 });
    await page.mouse.up();
  }
  await sleep(300);
  const turned = await canvas3d.screenshot().catch(() => null);
  await shot(page, "05f-3d-viewer-turned");
  await page.locator('[data-testid="model3d-viewer"] button', { hasText: "Reset view" }).click();
  await sleep(300);
  const back = await canvas3d.screenshot().catch(() => null);
  const viewerMsg = await page.locator('[data-testid="model3d-viewer"] .m3-viewer-msg').textContent().catch(() => null);
  check(
    "6d",
    "Picture | 3D: three.js loads only for 3D; the model draws, a drag turns it, Reset view puts it back",
    threeInPage === false && inked > 0.03 && !!first && !!turned && !!back && !first.equals(turned) && first.equals(back) && viewerMsg === null,
    JSON.stringify({ threeInPage, inked: Math.round(inked * 1000) / 1000, first: first?.length, turned: turned?.length, same: first && turned ? first.equals(turned) : null, reset: first && back ? first.equals(back) : null, viewerMsg }),
  );
  await page.locator('[data-testid="model3d-look"] button', { hasText: "Picture" }).click();
  await page.locator('[data-testid="model3d-detail"] button[aria-label="Close"]').click();
  /* the attach menu: pictures, or a production reference (the @ menu) */
  await page.locator(".m3-composer button.attach").click();
  const attachItems = (await page.locator('.attach-menu [role="menuitem"]').allTextContents()).map((t) => t.trim());
  await shot(page, "05d-3d-attach-menu");
  await page.locator('.attach-menu [role="menuitem"]', { hasText: "Production reference…" }).click();
  await sleep(200);
  const atMenu = (await page.locator(".prod-ref-autocomplete-items button").allTextContents()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await page.locator('.m3-chat [role="textbox"][aria-label="Message to 3D Suite"]').evaluate((el) => {
    el.textContent = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  check("6d", "the attach button offers pictures or a production reference; the latter opens the @ menu of references", JSON.stringify(attachItems) === JSON.stringify(["Pictures from this computer…", "Production reference…"]) && atMenu.includes("@[Logo]"), JSON.stringify({ attachItems, atMenu }));

  /* 6i. the @ menu's pictures (2026-12-08; Shift since 2026-12-18): Shift+wheel over the open menu makes them bigger,
     a grid from 80 px, and smaller again; the size is kept for the next menu; the menu stays inside the window at the
     app's scale; the plain wheel leaves the size */
  const atBox = page.locator('.m3-chat [role="textbox"][aria-label="Message to 3D Suite"]');
  const menuNow = () =>
    page.evaluate(() => {
      const m = document.querySelector(".prod-ref-autocomplete");
      if (!m) return null;
      const r = m.getBoundingClientRect();
      const img = m.querySelector("img:not(.cascade-icon)")?.getBoundingClientRect();
      // The pointer goes by the caret: the menu's edge there stays put as the menu grows and shrinks (its left edge,
      // and its bottom when it opens above the box, its top when below).
      const box = document.querySelector('.m3-chat [role="textbox"][aria-label="Message to 3D Suite"]').getBoundingClientRect();
      const above = r.top < box.top;
      return { pic: img ? Math.round(img.width) : null, grid: m.classList.contains("grid"), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, hint: m.querySelector(".prod-ref-autocomplete-hint")?.textContent ?? null, above, x: r.left + 20, y: above ? r.bottom - 14 : r.top + 14 };
    });
  const wheelOnMenu = async (notches, { shift = true } = {}) => {
    const m = await menuNow();
    await page.mouse.move(m.x, m.y);
    if (shift) await page.keyboard.down("Shift");
    for (let i = 0; i < Math.abs(notches); i++) {
      await page.mouse.wheel(0, notches < 0 ? -120 : 120);
      await sleep(120);
    }
    if (shift) await page.keyboard.up("Shift");
    await sleep(200);
  };
  const dpr = await page.evaluate(() => devicePixelRatio);
  await atBox.click();
  await page.keyboard.type("@");
  await sleep(250);
  const atSmall = await menuNow();
  await shot(page, "05g-at-menu-small");
  await wheelOnMenu(-3);
  const atBig = await menuNow();
  await shot(page, "05h-at-menu-zoomed");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("@");
  await sleep(250);
  const atKept = await menuNow();
  // The plain wheel leaves the size (it scrolls the menu: one reference here, so nothing to scroll; the unit test
  // ref-tag-menu-zoom.test.ts checks the scroll).
  await wheelOnMenu(1, { shift: false });
  const atScrolled = await menuNow();
  await wheelOnMenu(3);
  const atBack = await menuNow();
  await page.keyboard.press("Escape");
  await atBox.evaluate((el) => {
    el.textContent = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  check(
    "6i",
    "the @ menu: Shift+wheel over it zooms its pictures (three notches: 28 to 128 px, a grid) and back; the size is kept for the next menu; the menu stays in the window; the plain wheel leaves the size",
    (!scale || dpr === Number(scale)) && atSmall?.pic === 28 && !atSmall.grid && atBig?.pic === 128 && atBig.grid && atBig.inside && atKept?.pic === 128 && atScrolled?.pic === 128 && atBack?.pic === 28 && !atBack.grid && /Shift\+wheel: picture size/.test(atSmall.hint ?? ""),
    JSON.stringify({ scale, devicePixelRatio: dpr, atSmall, atBig, atKept, atScrolled, atBack }),
  );

  /* 6c. 3D Suite's composer: the same @ tags; Shift+Enter makes a new line; Enter sends */
  const m3Box = page.locator('.m3-chat [role="textbox"][aria-label="Message to 3D Suite"]');
  await m3Box.click();
  await page.keyboard.type("A toy of @Lo");
  await sleep(200);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("in red");
  const m3Chip = await m3Box.locator(".prompt-tag-chip").allTextContents();
  const m3Early = await page.locator(".m3-chat .msg.user").count();
  check("6c", "3D Suite: @ picks the reference as a chip; Shift+Enter makes a new line and sends nothing", JSON.stringify(m3Chip) === JSON.stringify(["@[Logo]"]) && m3Early === 0, `chip: ${m3Chip.join(" | ")}, sent: ${m3Early}`);
  await page.keyboard.press("Enter");
  await page.locator(".m3-chat .msg.user .msg-tag-chip").first().waitFor({ timeout: 10_000 }).catch(() => {});
  const m3Message = (await page.locator(".m3-chat .msg.user").first().textContent().catch(() => "")) ?? "";
  check("6c", "3D Suite: Enter sends; the message shows the chip and keeps the new line", m3Message === "A toy of Logo\nin red", JSON.stringify(m3Message));
  await shot(page, "05b-3d-composer");

  /* 6g. the node graph's prompt boxes say "type @": @ there opens the same menu, at the caret above the zoomed canvas */
  await page.locator("nav.prod-steps button", { hasText: /^Storyboard$/ }).click();
  await page.locator(".prod-board .prod-board-nodes").first().click();
  const graphBox = page.locator(".react-flow__node .prod-graph-composer .prompt-content-editor").first();
  await graphBox.waitFor({ timeout: 10_000 });
  await sleep(800);
  await graphBox.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" @Lo");
  await sleep(250);
  const graphMenu = await page.evaluate(() => {
    const m = document.querySelector(".prod-ref-autocomplete");
    const box = document.querySelector(".react-flow__node .prod-graph-composer .prompt-content-editor");
    if (!m || !box) return null;
    const mr = m.getBoundingClientRect(), br = box.getBoundingClientRect(), z = getComputedStyle(m).zIndex;
    const top = document.elementFromPoint(mr.left + mr.width / 2, mr.top + 12);
    return {
      items: [...m.querySelectorAll(".prod-ref-autocomplete-items button")].map((b) => b.textContent.trim()),
      inBody: m.parentElement === document.body,
      onTop: !!top && m.contains(top),
      nearBox: mr.left >= br.left - 4 && mr.left <= br.right && mr.top >= br.top && mr.top <= br.bottom + 40,
      z,
    };
  });
  await shot(page, "07-graph-at-menu");
  await page.keyboard.press("Enter");
  await sleep(300);
  const graphChips = await graphBox.locator(".prompt-tag-chip").allTextContents();
  const graphWired = await page.locator('.react-flow__node[data-id^="ref:"]').count();
  check(
    "6g",
    "node graph: @ in the frame prompt opens the reference menu at the caret, on top; Enter makes the chip, and the reference is wired in",
    !!graphMenu && graphMenu.items.includes("@[Logo]") && graphMenu.inBody && graphMenu.onTop && graphMenu.nearBox && graphChips.includes("@[Logo]") && graphWired > 0,
    JSON.stringify({ graphMenu, graphChips, graphWired }),
  );
  await shot(page, "07b-graph-chip");
  /* an @query left unfinished goes when the box loses focus (a click on the canvas) */
  await graphBox.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" @Tri");
  await sleep(250);
  const leftMenu = await page.locator(".prod-ref-autocomplete-items button").allTextContents();
  const pane = await page.locator(".react-flow__pane").boundingBox();
  await page.mouse.click(pane.x + 40, pane.y + pane.height - 40);
  await sleep(500);
  const afterBlur = (await graphBox.textContent()) ?? "";
  check("6g", "node graph: an @query left unfinished is gone once the box loses focus; the chip stays", leftMenu.map((t) => t.trim()).includes("@[Triangle prop]") && !afterBlur.includes("@Tri") && afterBlur.includes("@[Logo]"), JSON.stringify({ leftMenu, afterBlur }));
  await page.locator(".prod-graph-overlay button", { hasText: /^Close$/ }).first().click();
  await sleep(300);

  /* 6h. the app's own zoom (Ctrl+= / Ctrl+-), in and out, with Mograph Suite in front: the tool's nav button is in view,
     nothing scrolls sideways, and the editor's lower part is in the window or the body scrolls to it */
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-root"]').waitFor({ timeout: 10_000 }).catch(() => {});
  const zoomed = {};
  for (const [name, delta] of [["in", 2], ["out", -4]]) {
    await page.evaluate((d) => window.cascade.zoomPageBy(d), delta);
    await sleep(900);
    zoomed[name] = await page.evaluate(() => {
      const nav = document.querySelector("nav.prod-steps").getBoundingClientRect();
      const active = document.querySelector("nav.prod-steps button.active")?.getBoundingClientRect();
      const lower = document.querySelector(".mg-lower")?.getBoundingClientRect();
      const body = document.querySelector(".prod-body");
      return {
        width: innerWidth,
        navActiveInView: !!active && active.left >= nav.left - 1 && active.right <= nav.right + 1,
        sideways: document.documentElement.scrollWidth > innerWidth + 1,
        reachable: !!lower && lower.bottom <= innerHeight + 1 + (body.scrollHeight - body.clientHeight),
      };
    });
    await shot(page, `08-zoom-${name}`);
  }
  await page.evaluate(() => window.cascade.zoomPageBy(2));
  await sleep(600);
  check(
    "6h",
    "app zoom in and out: Mograph Suite's nav button stays in view, nothing scrolls sideways, and the whole editor can be reached",
    ["in", "out"].every((k) => zoomed[k].navActiveInView && !zoomed[k].sideways && zoomed[k].reachable) && zoomed.in.width < zoomed.out.width,
    JSON.stringify(zoomed),
  );
  await page.locator('nav.prod-steps button[data-panel="model3d"]').click(); // check 7 reopens on the tool left open
  await sleep(300);

  /* 7. reopen */
  await quit(run);
  run = await launch();
  page = run.page;
  await setSize(page, 1280, 860);
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 }).catch(() => {});
  const active = await page.locator("nav.prod-steps button.active").getAttribute("data-panel").catch(() => null);
  check("7", "reopening the app lands on the production and the tool it was left on (3D Suite)", active === "model3d", String(active));
  await shot(page, "06-after-restart");
} catch (e) {
  problems.push(`harness: ${e.stack ?? e.message}`);
} finally {
  if (run) await quit(run);
}

for (const f of ["main.log", "crash.log"]) {
  const p = path.join(userData, f);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (/\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(line)) problems.push(`${f}: ${line}`);
  }
}
try {
  fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log"));
} catch {
  /* none */
}
check("8", "no renderer or main errors", problems.length === 0, problems.slice(0, 5).join(" || "));
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ results, shots, problems }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${outDir}`);
process.exit(failed.length ? 1 : 0);
