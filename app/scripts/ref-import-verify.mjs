/**
 * Bug #43: importing an image into an EXISTING reference card (Design → References), in the BUILT app.
 *
 * The file picker is native, so the main process is reached through Node's inspector (`--inspect`) and
 * `dialog.showOpenDialog` answers from a queue the script fills (a chosen file, or Cancel); message boxes are recorded
 * instead of shown. Everything else is the real app: the card's own import button, the real IPC, the real save.
 *
 * Seeded production (six cards, in this order): "Leading Card" (picture), "Empty Card" (no picture; purpose, card
 * text, aliases, category "Sets"), "Full Card" (picture; purpose, card text, aliases, "Sets"), "Trailing Card" (no
 * picture, "Sets"), 'Night? "Kitchen"' (no picture; a name Windows can't use as a file name, "Sets"), "Board Card"
 * (no picture, placed on the Moodboard).
 *
 * Checks (each also in report.json):
 *   1. Cancel: the saved production is unchanged, no error shows, no file is written.
 *   2. A plain import, and one into the card with the odd name: the picture lands on that card.
 *   3. A file that cannot be read, and a ".png" holding text: an error on screen beside the cards; card, save and
 *      references/ unchanged.
 *   4. A valid picture into the empty card: shown at once; saved on THAT card (same id, same place, every other field
 *      kept), byte for byte the picked file; no card added.
 *   5. Replace on the populated card: the new picture, metadata kept, the old file in the undo trash.
 *   6. Two quick clicks: one picker, one import. The same picture again: still one card. The hover rail stays inside
 *      the picture, clear of the name. On the Moodboard: a failed import's error shows there; a valid one lands.
 *   7. Leaving Design and coming back, and restarting the app: the pictures are still on the cards and in the save.
 *   8. No errors logged by the page.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-import-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9361] [--inspect 9362]
 *
 * Output: <out>/<timestamp>-ref-import-scale<s>/*.png and report.json. Exit 1 if a check fails.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const ffmpegBin = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9361"));
const inspectPort = Number(arg("--inspect", "9362"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-import-scale${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
if (!scale) console.warn("No --scale given: the run is at the display's own scale (pass --scale 1 and --scale 1.5).");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refimport-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refimport-scratch-"));
fs.mkdirSync(outDir, { recursive: true });

const checks = [];
const problems = [];
const processOutput = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ---------- a stand-in model API: the app wants a provider before it opens (no request is made to it here) ---------- */
const KEY = `sk-ant-api03-${randomBytes(54).toString("base64url")}-${randomBytes(3).toString("base64url")}`;
const stub = await startAnthropicStub({ validKey: KEY, respond: () => ({ blocks: [{ type: "text", text: "ok" }] }) });

/* ---------- the files a person would pick ---------- */
const make = (name, color, size = "320x240") => {
  const file = path.join(scratch, name);
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=${color}:s=${size}`, "-frames:v", "1", file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`Could not make ${name}: ${r.stderr}`);
  return file;
};
const seedPicture = make("seed.png", "0x33aa55");
const leadPicture = make("lead.png", "0x777777");
const red = make("red picked.png", "0xcc2222", "400x300");
const blue = make("blue picked.jpg", "0x2244cc", "360x200");
const notAPicture = path.join(scratch, "notes.png");
fs.writeFileSync(notAPicture, "these are meeting notes, not a picture\n".repeat(40));
const gone = path.join(scratch, "deleted before reading.png");

/* ---------- Node's inspector on the main process ---------- */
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

/** Installed in main: the open dialog answers from `__pickProbe.queue` (after `delayMs`), message boxes are recorded. */
const PROBE = `(() => {
  const { dialog } = require("electron");
  if (globalThis.__pickProbe) return "already";
  const P = (globalThis.__pickProbe = { queue: [], opened: 0, boxes: [], delayMs: 0 });
  dialog.showOpenDialog = async () => {
    P.opened++;
    if (P.delayMs) await new Promise((r) => setTimeout(r, P.delayMs));
    const next = P.queue.shift();
    return next ? { canceled: false, filePaths: [next] } : { canceled: true, filePaths: [] };
  };
  const box = (o) => { P.boxes.push({ title: o && o.title, message: o && o.message }); };
  dialog.showMessageBox = async (a, b) => { box(b && b.message !== undefined ? b : a); return { response: 0, checkboxChecked: false }; };
  dialog.showMessageBoxSync = (a, b) => { box(b && b.message !== undefined ? b : a); return 0; };
  dialog.showErrorBox = (title, message) => box({ title, message });
  return "installed";
})()`;
let main;
const queuePick = (file) => main.evaluate(`(globalThis.__pickProbe.queue.push(${JSON.stringify(file)}), true)`);
const pickProbe = () => main.evaluate("({ opened: globalThis.__pickProbe.opened, boxes: globalThis.__pickProbe.boxes, queue: globalThis.__pickProbe.queue.length })");
const setPickDelay = (ms) => main.evaluate(`(globalThis.__pickProbe.delayMs = ${ms}, true)`);

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const flags = [`--inspect=${inspectPort}`, offline];
  if (scale) flags.push(`--force-device-scale-factor=${scale}`);
  const child = spawnCascade(electronPath, [...flags, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(d));
  child.stderr.on("data", (d) => processOutput.push(d));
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
  main = await inspector();
  // The main process may still be settling right after launch ("Promise was collected"): try the install again.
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
  return { child, browser, page };
}
async function quit({ child, browser, page }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  try {
    main?.close();
  } catch {
    /* ignore */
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
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
}

/* ---------- the saved production, read from disk (not from the page) ---------- */
let prodId;
let prodFolder;
const saved = () => JSON.parse(fs.readFileSync(path.join(userData, "productions", `${prodId}.json`), "utf8"));
const savedRefs = () => saved().references ?? [];
const savedRef = (id) => savedRefs().find((r) => r.id === id);
const refFiles = () => {
  const dir = path.join(prodFolder, "references");
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};
const sameBytes = (a, b) => fs.existsSync(a) && fs.existsSync(b) && Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) === 0;
/** Every field of a card except its picture. */
const meta = (r) => {
  if (!r) return null;
  const { imagePath: _i, artwork: _a, ...rest } = r;
  return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));
};
const order = () => savedRefs().map((r) => r.id).join(",");

/* ---------- the card on screen ---------- */
const cardIndex = (page, name) =>
  page.evaluate((n) => [...document.querySelectorAll("figure.prod-ref")].findIndex((f) => f.querySelector("input.prod-ref-name")?.value === n), name);
async function card(page, name) {
  const i = await cardIndex(page, name);
  if (i < 0) throw new Error(`No card named ${name} on screen`);
  return page.locator("figure.prod-ref").nth(i);
}
/** What the card shows: the picture's src and whether it decoded, or null for no picture. */
async function cardPicture(page, name) {
  return page.evaluate((n) => {
    const fig = [...document.querySelectorAll("figure.prod-ref")].find((f) => f.querySelector("input.prod-ref-name")?.value === n);
    const img = fig?.querySelector(":scope > img");
    return img ? { src: img.getAttribute("src"), ok: img.complete && img.naturalWidth > 0 } : null;
  }, name);
}
async function waitForPicture(page, name, srcIncludes, ms = 8000) {
  const until = Date.now() + ms;
  let last = null;
  while (Date.now() < until) {
    last = await cardPicture(page, name);
    if (last?.ok && (!srcIncludes || decodeURIComponent(last.src ?? "").includes(srcIncludes))) return last;
    await sleep(150);
  }
  return last;
}
/** The first element matching `sel` is inside the window and not covered (what a person can see). */
const onScreen = (page, sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) return false;
    const hit = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + r.height / 2);
    return !!hit && el.contains(hit);
  }, sel);
const errorShown = (page) => page.evaluate(() => [...document.querySelectorAll(".prod-error, [role=alert]")].map((e) => e.textContent?.trim()).filter(Boolean));
async function clearErrors(page) {
  for (const b of await page.locator(".prod-error button").all()) await b.click().catch(() => {});
}
async function clickImport(page, name) {
  const c = await card(page, name);
  await c.scrollIntoViewIfNeeded();
  await c.hover();
  const btn = c.locator(".prod-ref-addimg, .prod-ref-replace").first();
  if (!(await btn.count())) return false;
  await btn.click();
  return true;
}
async function openDesign(page) {
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Design" }).first().click();
  const head = page.locator(".prod-design-head", { hasText: "References" }).first();
  await head.waitFor({ timeout: 10_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await page.locator("figure.prod-ref").first().waitFor({ timeout: 10_000 });
}

/* ---------- the run ---------- */
let run;
let exitCode = 0;
try {
  run = await launch();
  let { page } = run;
  if (scale) check("setup", `the window is at the asked scale (${scale})`, Math.abs((await page.evaluate(() => devicePixelRatio)) - Number(scale)) < 0.01, `devicePixelRatio ${await page.evaluate(() => devicePixelRatio)}`);

  // First launch opens Settings: a provider key, as a person adds it.
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const providersButton = () => page.locator(".settings-rail-scroll button").filter({ hasText: /^\s*Providers\s*$/ });
  if (!(await providersButton().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await providersButton().first().click({ timeout: 5000 });
  const providers = page.locator("#settings-panel-providers");
  await providers.locator("select").first().selectOption("anthropic");
  await providers.locator('input[type="password"]').fill(KEY);
  await providers.getByRole("button", { name: "Save", exact: true }).click();
  await providers.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  /* ---------- the production and its four cards ---------- */
  const dataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
  const seeded = await page.evaluate(
    async ({ folder, seed, lead }) => {
      const p = await window.cascade.createProduction("Ref import", folder);
      const full = await window.cascade.addReferenceImage(p.meta.id, "full seed.png", seed);
      const leading = await window.cascade.addReferenceImage(p.meta.id, "leading.png", lead);
      p.referenceCategories = [{ id: "cat-sets", name: "Sets" }];
      p.references = [
        { id: "ref-lead", name: "Leading Card", imagePath: leading.path, shotIds: [] },
        { id: "ref-empty", name: "Empty Card", categoryId: "cat-sets", purpose: "environment", visualSummary: "A narrow alley of matchboxes", aliases: ["Matchbox Alley"], shotIds: [] },
        { id: "ref-full", name: "Full Card", categoryId: "cat-sets", imagePath: full.path, purpose: "subject", visualSummary: "A brass key with a red tag", aliases: ["The Key"], shotIds: [] },
        { id: "ref-trail", name: "Trailing Card", categoryId: "cat-sets", shotIds: [] },
        // The inline "Add reference" form takes any name; Windows forbids ? and " in a file name.
        { id: "ref-odd", name: 'Night? "Kitchen"', categoryId: "cat-sets", purpose: "environment", shotIds: [] },
        // Placed on the Moodboard, where the same import runs.
        { id: "ref-board", name: "Board Card", shotIds: [] },
      ];
      p.moodboard = { version: 1, nodes: [{ refId: "ref-board", x: 60, y: 80, w: 240, h: 220, z: 1 }], viewport: { x: 0, y: 0, zoom: 1 } };
      const s = await window.cascade.saveProduction(p);
      return { id: s.meta.id, folder: s.meta.folder, fullPath: full.path };
    },
    { folder: path.join(scratch, "productions", "Ref import"), seed: dataUrl(seedPicture), lead: dataUrl(leadPicture) }
  );
  prodId = seeded.id;
  prodFolder = seeded.folder;
  const before = { empty: meta(savedRef("ref-empty")), full: meta(savedRef("ref-full")), order: order(), files: refFiles() };
  check("setup", "the seeded production has six cards in order, the empty one without a picture", before.order === "ref-lead,ref-empty,ref-full,ref-trail,ref-odd,ref-board" && !savedRef("ref-empty").imagePath, before.order);

  await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
  await page.locator(".prod-card-open", { hasText: "Ref import" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await openDesign(page);
  await waitForPicture(page, "Full Card");
  await shot(page, "01-design-before");

  /* 1. Cancel */
  {
    const savedBefore = JSON.stringify(savedRefs());
    const opened = (await pickProbe()).opened;
    const clicked = await clickImport(page, "Empty Card");
    await sleep(1200);
    const after = await pickProbe();
    const errs = await errorShown(page);
    check("cancel", "the empty card offers an import button and it opens the picker", clicked && after.opened === opened + 1, `clicked ${clicked}, picker opened ${after.opened - opened}×`);
    check("cancel", "Cancel changes nothing: the save, the card and the references folder are as before, and no error shows", JSON.stringify(savedRefs()) === savedBefore && (await cardPicture(page, "Empty Card")) === null && JSON.stringify(refFiles()) === JSON.stringify(before.files) && errs.length === 0 && after.boxes.length === 0, `errors: ${JSON.stringify(errs)}; boxes: ${JSON.stringify(after.boxes)}`);
  }

  /* 1b. The plain path on a fresh empty card ("Trailing Card"), before any failed attempt */
  {
    const trailBefore = meta(savedRef("ref-trail"));
    await queuePick(red);
    const clicked = await clickImport(page, "Trailing Card");
    const shown = await waitForPicture(page, "Trailing Card");
    await sleep(800);
    const r = savedRef("ref-trail");
    check("import-plain", "a valid picture into a fresh empty card: the card shows it at once", clicked && !!shown?.ok, JSON.stringify(shown));
    check("import-plain", "…the save has it on that card, byte for byte, metadata and order kept", !!r?.imagePath && sameBytes(path.join(prodFolder, r.imagePath), red) && meta(r) === trailBefore && order() === before.order, r?.imagePath);
    // The same, into a card whose name Windows can't use as a file name.
    const oddBefore = meta(savedRef("ref-odd"));
    await queuePick(blue);
    const clickedOdd = await clickImport(page, 'Night? "Kitchen"');
    const shownOdd = await waitForPicture(page, 'Night? "Kitchen"');
    await sleep(800);
    const odd = savedRef("ref-odd");
    const oddErrs = await errorShown(page);
    check("import-plain", "a valid picture into a card named with ? and \": the card shows it", clickedOdd && !!shownOdd?.ok, `${JSON.stringify(shownOdd)}; errors ${JSON.stringify(oddErrs)}`);
    check("import-plain", "…the save has it on that card, byte for byte, metadata kept", !!odd?.imagePath && sameBytes(path.join(prodFolder, odd.imagePath), blue) && meta(odd) === oddBefore && order() === before.order, JSON.stringify(odd));
    await clearErrors(page);
    before.files = refFiles();
  }

  /* 2. A file that cannot be read */
  {
    const savedBefore = JSON.stringify(savedRefs());
    await queuePick(gone);
    await clickImport(page, "Empty Card");
    await sleep(1500);
    const errs = await errorShown(page);
    const boxes = (await pickProbe()).boxes;
    await shot(page, "02-unreadable");
    check("unreadable", "a file that cannot be read shows a visible error", errs.length > 0 || boxes.length > 0, `errors: ${JSON.stringify(errs)}; boxes: ${JSON.stringify(boxes)}`);
    check("unreadable", "…and the card and the save are unchanged", JSON.stringify(savedRefs()) === savedBefore && (await cardPicture(page, "Empty Card")) === null && JSON.stringify(refFiles()) === JSON.stringify(before.files));
    await clearErrors(page);
  }

  /* 3. A file that is not a picture */
  {
    const savedBefore = JSON.stringify(savedRefs());
    await queuePick(notAPicture);
    await clickImport(page, "Empty Card");
    await sleep(2000);
    const errs = await errorShown(page);
    const boxes = (await pickProbe()).boxes;
    await shot(page, "03-not-a-picture");
    check("undecodable", "a .png that is not a picture shows a visible error", errs.length > 0 || boxes.length > 0, `errors: ${JSON.stringify(errs)}; boxes: ${JSON.stringify(boxes)}`);
    check("undecodable", "…on screen where the user is (inside the window, not scrolled away)", await onScreen(page, ".prod-error"), JSON.stringify(await page.evaluate(() => document.querySelector(".prod-error")?.getBoundingClientRect())));
    check("undecodable", "…and the card, the save and the references folder are unchanged", JSON.stringify(savedRefs()) === savedBefore && (await cardPicture(page, "Empty Card")) === null && JSON.stringify(refFiles()) === JSON.stringify(before.files), `saved empty card: ${JSON.stringify(savedRef("ref-empty"))}; files: ${refFiles().join(", ")}`);
    await clearErrors(page);
  }

  /* 4. A valid picture into the empty card */
  let emptyPath;
  {
    await queuePick(red);
    await clickImport(page, "Empty Card");
    const shown = await waitForPicture(page, "Empty Card");
    await sleep(800);
    await shot(page, "04-empty-card-imported");
    const r = savedRef("ref-empty");
    emptyPath = r?.imagePath;
    check("import", "the empty card shows the picked picture at once", !!shown?.ok, JSON.stringify(shown));
    check("import", "the save has the picture on that same card (same id, same place), no card added", !!emptyPath && order() === before.order, `imagePath ${emptyPath}; order ${order()}`);
    check("import", "the file in references/ is byte for byte the picked file", !!emptyPath && sameBytes(path.join(prodFolder, emptyPath), red), emptyPath);
    check("import", "the card keeps its name, category, purpose, card text and aliases", meta(r) === before.empty, `${meta(r)} vs ${before.empty}`);
    check("import", "the other cards are untouched", meta(savedRef("ref-full")) === before.full && savedRef("ref-full").imagePath === seeded.fullPath);
    check("import", "no error shows", (await errorShown(page)).length === 0, JSON.stringify(await errorShown(page)));
  }

  /* 5 + 6. The populated card: replace (when offered) and two quick clicks */
  {
    const c = await card(page, "Full Card");
    await c.hover();
    const offered = (await c.locator(".prod-ref-replace").count()) > 0;
    check("replace", "the populated card offers a way to import a new picture", offered);
    if (offered) {
      const filesBefore = refFiles().length;
      const openedBefore = (await pickProbe()).opened;
      await setPickDelay(400);
      await queuePick(blue);
      const btn = c.locator(".prod-ref-replace").first();
      await btn.click();
      await btn.click({ timeout: 2000 }).catch(() => {});
      await sleep(400);
      await sleep(1500);
      await setPickDelay(0);
      const r = savedRef("ref-full");
      const shown = await waitForPicture(page, "Full Card", r?.imagePath ?? "?");
      await shot(page, "05-full-card-replaced");
      const probe = await pickProbe();
      check("replace", "the populated card shows the new picture (the saved file, not the old one)", !!shown?.ok && r?.imagePath !== seeded.fullPath && decodeURIComponent(shown.src).includes(r?.imagePath ?? "?"), JSON.stringify(shown));
      check("replace", "the save points the same card at the new file, byte for byte the picked one", !!r?.imagePath && r.imagePath !== seeded.fullPath && sameBytes(path.join(prodFolder, r.imagePath), blue), r?.imagePath);
      check("replace", "the card keeps its metadata and place", meta(r) === before.full && order() === before.order, `${meta(r)}; order ${order()}`);
      // The replaced picture goes to the undo trash, so the folder holds the same count as before.
      check("repeat", "two quick clicks: one picker, no duplicate card, no extra file", probe.opened - openedBefore === 1 && savedRefs().length === 6 && refFiles().length === filesBefore, `picker opened ${probe.opened - openedBefore}×; cards ${savedRefs().length}; files ${refFiles().join(", ")}`);
      const trash = path.join(prodFolder, "boards", "undo-trash");
      const trashed = fs.existsSync(trash) ? fs.readdirSync(trash) : [];
      check("replace", "the replaced picture is in the undo trash, byte for byte (Undo can bring it back)", trashed.includes("full seed.png") && sameBytes(path.join(trash, "full seed.png"), seedPicture), trashed.join(", "));
      // The same picture again: nothing breaks, no card added.
      await queuePick(blue);
      await c.hover();
      await c.locator(".prod-ref-replace").first().click();
      await sleep(1500);
      const again = savedRef("ref-full");
      check("repeat", "picking the same picture again keeps one card, whole and showing it", savedRefs().length === 6 && meta(again) === before.full && !!(await waitForPicture(page, "Full Card"))?.ok && sameBytes(path.join(prodFolder, again.imagePath), blue), again?.imagePath);
    }
  }

  /* 6b. The hover rail of a card with a picture stays inside the picture, clear of the card's name */
  {
    const c = await card(page, "Full Card");
    await c.scrollIntoViewIfNeeded();
    await c.hover();
    await sleep(300);
    const geo = await page.evaluate(() => {
      const fig = [...document.querySelectorAll("figure.prod-ref")].find((f) => f.querySelector("input.prod-ref-name")?.value === "Full Card");
      const img = fig.querySelector(":scope > img").getBoundingClientRect();
      const name = fig.querySelector("input.prod-ref-name").getBoundingClientRect();
      const buttons = [...fig.querySelectorAll(".prod-ref-actions button")].map((b) => ({ cls: b.className, r: b.getBoundingClientRect() }));
      const inside = buttons.every(({ r }) => r.top >= img.top - 0.5 && r.bottom <= img.bottom + 0.5 && r.left >= img.left - 0.5 && r.right <= img.right + 0.5);
      const clearOfName = buttons.every(({ r }) => r.bottom <= name.top || r.top >= name.bottom || r.right <= name.left || r.left >= name.right);
      return { inside, clearOfName, count: buttons.length, img: { w: img.width, h: img.height }, classes: buttons.map((b) => b.cls).join(" ") };
    });
    await shot(page, "05b-rail");
    check("layout", "the hover rail (enlarge, replace, edit, suite, delete) sits inside the picture and clear of the card's name", geo.inside && geo.clearOfName && geo.count === 5, JSON.stringify(geo));
    // The picture under the rail still takes a click (it selects the card).
    await c.locator(":scope > img").click({ position: { x: 120, y: 60 } });
    check("layout", "the picture under the rail still takes a click (selects the card)", (await c.getAttribute("aria-selected")) === "true");
  }

  /* 6c. The Moodboard: the same import, its error shown there */
  {
    await page.locator('nav.prod-steps button[data-panel="moodboard"]').click();
    const node = page.locator(".prod-ref-node").filter({ has: page.locator('input.prod-ref-name[value="Board Card"]') }).first();
    await node.waitFor({ timeout: 10_000 });
    await node.hover();
    await queuePick(notAPicture);
    await node.locator(".prod-ref-addimg").click();
    await sleep(1500);
    await shot(page, "06c-moodboard-error");
    check("moodboard", "a failed import on the Moodboard shows its error on screen there", await onScreen(page, ".prod-error"), JSON.stringify(await errorShown(page)));
    check("moodboard", "…and leaves that card without a picture", !savedRef("ref-board").imagePath);
    await page.locator(".prod-error-clear").first().click();
    await queuePick(red);
    await node.hover();
    await node.locator(".prod-ref-addimg").click();
    const shown = await page.waitForFunction(() => {
      const n = [...document.querySelectorAll(".prod-ref-node")].find((f) => f.querySelector("input.prod-ref-name")?.value === "Board Card");
      const img = n?.querySelector(":scope > img");
      return !!img && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 8000 }).then(() => true, () => false);
    await shot(page, "06d-moodboard-imported");
    const b = savedRef("ref-board");
    check("moodboard", "a valid picture on the Moodboard lands on that card and shows", shown && !!b?.imagePath && sameBytes(path.join(prodFolder, b.imagePath), red), b?.imagePath);
  }

  /* 7. Leave Design and come back */
  {
    await page.locator("nav.prod-steps button.prod-step", { hasText: "Storyboard" }).first().click();
    await sleep(800);
    await openDesign(page);
    const empty = await waitForPicture(page, "Empty Card");
    check("persist", "after leaving Design and coming back the empty card still shows its picture", !!empty?.ok && decodeURIComponent(empty.src).includes(emptyPath ?? "?"), JSON.stringify(empty));
  }

  /* 8. Restart */
  {
    const savedNow = JSON.stringify(savedRefs());
    await quit(run);
    run = await launch();
    page = run.page;
    await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
    const open = page.locator(".prod-card-open", { hasText: "Ref import" }).first();
    if (await open.count()) await open.click();
    await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
    await openDesign(page);
    const empty = await waitForPicture(page, "Empty Card");
    await shot(page, "06-after-restart");
    check("restart", "after a restart the empty card shows the imported picture", !!empty?.ok && decodeURIComponent(empty.src).includes(emptyPath ?? "?"), JSON.stringify(empty));
    check("restart", "the save is the same after the restart", JSON.stringify(savedRefs()) === savedNow);
  }

  check("clean", "no page errors were logged", problems.length === 0, problems.join(" | "));
} catch (e) {
  check("run", "the run finished", false, String(e?.stack ?? e));
} finally {
  if (run) await quit(run).catch(() => {});
  await stub.close?.();
  const failed = checks.filter((c) => !c.ok);
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale, checks, problems, log: Buffer.concat(processOutput).toString("utf8").slice(-20000) }, null, 2));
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
