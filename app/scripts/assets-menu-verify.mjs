/**
 * The right-click menu on Mograph Suite's Assets tab and on 3D Suite's gallery (both inside a production of the
 * Production Assistant), in the BUILT app, with real right-clicks on every kind of tile (picture, SVG, video, 3D model,
 * Lottie; a 3D model's preview).
 *
 * The menu is native (main builds it with Menu.popup), so the page cannot see it. The main process is reached through
 * Node's inspector (`--inspect`): there Menu.popup is recorded instead of shown, and each recorded item's click() runs.
 * What an item does is caught at the edge of the OS (shell.showItemInFolder, shell.openPath, the download a
 * "Save ... as" starts, the clipboard, any message box), so nothing opens on the desktop and no file dialog shows.
 * The files reach the Assets tab the way a person adds them: dropped from a folder (DevTools drag input).
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/assets-menu-verify.mjs [--app <dir with package.json + main>] [--out ../tasks/screenshots] [--port 9351] [--inspect 9352]
 *
 * Output: <out>/<timestamp>-assets-menu/*.png and report.json. Exit 1 if a check fails or an error was logged.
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
const port = Number(arg("--port", "9351"));
const inspectPort = Number(arg("--inspect", "9352"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-assets-menu`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-menu-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-menu-scratch-"));
const downloads = path.join(scratch, "downloads");
fs.mkdirSync(downloads, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

const checks = [];
const problems = [];
const processOutput = [];
const observed = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => fs.existsSync(a) && fs.existsSync(b) && Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) === 0;
const norm = (p) => (p ? path.resolve(p).toLowerCase() : p);

/* ---------- a stand-in model API: the app wants a provider before it opens (no request is made to it here) ---------- */
const KEY = `sk-ant-api03-${randomBytes(54).toString("base64url")}-${randomBytes(3).toString("base64url")}`;
const stub = await startAnthropicStub({ validKey: KEY, respond: () => ({ blocks: [{ type: "text", text: "ok" }] }) });

/* ---------- the files a person would drop in ---------- */
const make = (name, ...args) => {
  const file = path.join(scratch, name);
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", "-f", "lavfi", ...args, file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`Could not make ${name}: ${r.stderr}`);
  return file;
};
const photo = make("photo.png", "-i", "color=0x2266aa:s=800x450", "-frames:v", "1");
const clip = make("clip.mp4", "-i", "testsrc=s=640x360:r=30:d=1", "-pix_fmt", "yuv420p", "-c:v", "libx264");
const svg = path.join(scratch, "badge.svg");
fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90"><rect width="160" height="90" rx="12" fill="#e85d04"/><circle cx="80" cy="45" r="24" fill="#fff"/></svg>');
const lottie = path.join(scratch, "tick.json");
fs.copyFileSync(path.join(appDir, "src/shared/mograph/library/lottie/checkmark.json"), lottie);
/** A one-box .glb: JSON chunk + binary chunk, the way exporters write it. */
function writeGlb(file) {
  const pos = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
  const bin = Buffer.from(pos.buffer);
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "tri", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }],
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (type, data) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, data]);
  };
  fs.writeFileSync(file, Buffer.concat([header, chunk(0x4e4f534a, json), chunk(0x004e4942, bin)]));
}
const glb = path.join(scratch, "tri.glb");
writeGlb(glb);

/* ---------- 3D Suite's gallery is the production's 3d folder: one model the assistant made (a .glb, its preview, its script) ---------- */
/** Written once the production exists (the app makes its folder). */
function writeModel(work) {
  fs.mkdirSync(work, { recursive: true });
  writeGlb(path.join(work, "valve.glb"));
  spawnSync(ffmpegBin, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=0x777777:s=640x480", "-frames:v", "1", path.join(work, "valve.png")]);
  fs.writeFileSync(path.join(work, "valve.forma"), "# valve\n");
}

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

/** Installed in main: menus are recorded, not shown; what their items do is recorded at the OS edge. */
const PROBE = (dir) => `(() => {
  const path = require("node:path");
  const { Menu, shell, clipboard, dialog, session, BrowserWindow } = require("electron");
  if (globalThis.__menuProbe) return "already";
  const P = (globalThis.__menuProbe = { menus: [], events: [], saved: { text: clipboard.readText(), image: clipboard.readImage() } });
  Menu.prototype.popup = function () { P.menus.push(this); };
  shell.showItemInFolder = (p) => { P.events.push({ type: "reveal", path: p }); };
  shell.openPath = async (p) => { P.events.push({ type: "openPath", path: p }); return ""; };
  shell.openExternal = async (u) => { P.events.push({ type: "openExternal", url: u }); };
  const writeImage = clipboard.writeImage.bind(clipboard);
  clipboard.writeImage = (img, t) => { P.events.push({ type: "clipboardImage", size: img.getSize() }); writeImage(img, t); };
  const box = (o) => { P.events.push({ type: "messageBox", title: o && o.title, message: o && o.message }); };
  dialog.showMessageBox = async (a, b) => { box(b && b.message !== undefined ? b : a); return { response: 0, checkboxChecked: false }; };
  dialog.showMessageBoxSync = (a, b) => { box(b && b.message !== undefined ? b : a); return 0; };
  dialog.showErrorBox = (title, message) => box({ title, message });
  dialog.showSaveDialog = async () => { P.events.push({ type: "saveDialog" }); return { canceled: true }; };
  session.defaultSession.on("will-download", (_e, item) => {
    const ev = { type: "download", url: item.getURL(), file: path.join(${JSON.stringify(dir)}, P.events.length + "-" + item.getFilename()), state: "progressing" };
    item.setSavePath(ev.file);
    P.events.push(ev);
    item.once("done", (_x, state) => { ev.state = state; ev.received = item.getReceivedBytes(); ev.total = item.getTotalBytes(); });
  });
  for (const w of BrowserWindow.getAllWindows()) {
    const wc = w.webContents;
    const copyAt = wc.copyImageAt.bind(wc);
    wc.copyImageAt = (x, y) => { P.events.push({ type: "copyImageAt", x, y }); copyAt(x, y); };
  }
  return "installed";
})()`;

let main;
const menuCount = () => main.evaluate("globalThis.__menuProbe.menus.length");
const menuItems = (i) => main.evaluate(`globalThis.__menuProbe.menus[${i}].items.map((m) => ({ type: m.type, label: m.label, enabled: m.enabled, visible: m.visible }))`);
const clearEvents = () => main.evaluate("(globalThis.__menuProbe.events = [], require('electron').clipboard.clear(), true)");
const events = () => main.evaluate("globalThis.__menuProbe.events");
const clipboardSize = () => main.evaluate("require('electron').clipboard.readImage().getSize()");

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [`--inspect=${inspectPort}`, offline, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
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
  return { child, browser, page };
}
async function quit({ child, browser, page }) {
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
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
}

/**
 * Right-click `target` (a locator) as a person does, then, for each item of the menu that shows, right-click again
 * and choose that item. `expect(label)` names what the item must do: { reveal }, { open }, { save, as }, { copy }.
 */
async function tryMenu(page, where, target, expectations) {
  await target.scrollIntoViewIfNeeded();
  const at = async () => {
    const b = await target.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const rightClick = async () => {
    const before = await menuCount();
    const p = await at();
    await page.mouse.click(p.x, p.y, { button: "right" });
    for (let i = 0; i < 20; i++) {
      if ((await menuCount()) > before) return before;
      await sleep(100);
    }
    return null;
  };
  // The menu appears every time (five right-clicks in a row).
  let shown = 0;
  let index = null;
  for (let i = 0; i < 5; i++) {
    const got = await rightClick();
    if (got !== null) {
      shown++;
      index = got;
    }
  }
  const items = index === null ? [] : (await menuItems(index)).filter((m) => m.type !== "separator" && m.visible !== false);
  const labels = items.map((m) => m.label);
  check("menu", `${where}: the menu appears on every right-click`, shown === 5, `${shown}/5; items: ${labels.join(" | ") || "none"}`);
  const wanted = Object.keys(expectations);
  check("menu", `${where}: the menu offers exactly the expected items`, JSON.stringify(labels) === JSON.stringify(wanted), `got [${labels.join(", ")}], expected [${wanted.join(", ")}]`);

  for (const item of items) {
    await clearEvents();
    const i = await rightClick();
    if (i === null) {
      check("item", `${where} > ${item.label}`, false, "the menu did not appear");
      continue;
    }
    const pos = (await menuItems(i)).findIndex((m) => m.label === item.label);
    await main.evaluate(`globalThis.__menuProbe.menus[${i}].items[${pos}].click()`);
    await judge(where, item.label, expectations[item.label]);
  }
}

/** After a menu item was chosen: wait for what it does at the OS edge and check it is `want` ({ reveal }, { open }, { save }, { copy }). */
async function judge(where, label, want) {
  {
    let evs = [];
    for (let t = 0; t < 40; t++) {
      await sleep(150);
      evs = await events();
      const settled = evs.some((e) => e.type === "messageBox") || (want?.save ? evs.some((e) => e.type === "download" && e.state !== "progressing") : evs.length > 0);
      if (settled && t > 3) break;
    }
    const boxes = evs.filter((e) => e.type === "messageBox");
    let ok = false;
    let detail = JSON.stringify(evs);
    if (!want) {
      detail = `not an expected item; ${detail}`;
    } else if (want.reveal) {
      const r = evs.find((e) => e.type === "reveal");
      ok = !!r && norm(r.path) === norm(want.reveal) && boxes.length === 0;
      detail = r ? `revealed ${r.path} (expected ${want.reveal})` : `nothing was revealed; ${detail}`;
    } else if (want.open) {
      const r = evs.find((e) => e.type === "openPath");
      ok = !!r && norm(r.path) === norm(want.open) && boxes.length === 0;
      detail = r ? `opened ${r.path} (expected ${want.open})` : `nothing was opened; ${detail}`;
    } else if (want.save) {
      const d = evs.find((e) => e.type === "download");
      // On Windows Chromium puts the finished file in place (after its attachment scan) a while after the item
      // reports "completed": until then the path holds an empty placeholder or nothing.
      for (let t = 0; t < 150 && d?.state === "completed" && !same(d.file, want.save); t++) await sleep(100);
      ok = !!d && d.state === "completed" && same(d.file, want.save) && boxes.length === 0;
      detail = d ? `download ${d.state}: ${path.basename(d.file)}, ${fs.existsSync(d.file) ? fs.statSync(d.file).size : 0} bytes, ${same(d.file, want.save) ? "same bytes as" : "NOT the bytes of"} ${want.save}` : `no download started; ${detail}`;
    } else if (want.copy) {
      const size = await clipboardSize();
      ok = size.width === want.copy.width && size.height === want.copy.height && boxes.length === 0;
      const how = evs.find((e) => e.type === "clipboardImage") ? "from the file" : evs.find((e) => e.type === "copyImageAt") ? "by hit-testing the page at the click point" : "no copy call";
      detail = `clipboard ${size.width}x${size.height} (expected ${want.copy.width}x${want.copy.height}), ${how}`;
    }
    if (boxes.length) detail += `; message box: ${boxes.map((b) => `"${b.title}: ${b.message}"`).join(", ")}`;
    observed.push({ where, item: label, events: evs });
    check("item", `${where} > ${label}`, ok, detail);
  }
}

/**
 * The same for a menu the page draws itself (a suite result's right-click: its actions, then the picture's own items):
 * right-click `target` as a person does; the menu must list exactly `listed`; then each item of `expectations` is
 * chosen in turn, and what it does is caught at the OS edge as above. (The other items open the suite's own pickers
 * and dialogs: pa-suites-verify.mjs drives those.)
 */
async function tryPageMenu(page, where, target, listed, expectations) {
  await target.scrollIntoViewIfNeeded();
  const nativeBefore = await menuCount();
  const menu = page.locator(".session-context-menu");
  const rightClick = async () => {
    if (await menu.count()) await page.keyboard.press("Escape");
    const b = await target.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: "right" });
    return menu.waitFor({ timeout: 2000 }).then(() => true, () => false);
  };
  let shown = 0;
  for (let i = 0; i < 5; i++) if (await rightClick()) shown++;
  const labels = (await menu.locator(".ctx-item").allTextContents()).map((t) => t.trim());
  const natives = await menuCount();
  check("menu", `${where}: the menu appears on every right-click (the page's own, not the native one)`, shown === 5 && natives === nativeBefore, `${shown}/5; native menus meanwhile: ${natives - nativeBefore}; items: ${labels.join(" | ") || "none"}`);
  check("menu", `${where}: the menu offers exactly the expected items`, JSON.stringify(labels) === JSON.stringify(listed), `got [${labels.join(", ")}], expected [${listed.join(", ")}]`);
  await page.keyboard.press("Escape");
  for (const [label, want] of Object.entries(expectations)) {
    await clearEvents();
    if (!(await rightClick())) {
      check("item", `${where} > ${label}`, false, "the menu did not appear");
      continue;
    }
    await menu.locator(".ctx-item", { hasText: label }).first().click();
    await judge(where, label, want);
  }
}

let run;
try {
  run = await launch();
  const { page } = run;
  main = await inspector();
  check("setup", "the main process's inspector answers and the menu probe is installed", (await main.evaluate(PROBE(downloads))) === "installed");
  // Playwright, attached over DevTools, takes the browser's downloads into its own folder: give them back to the app,
  // so a download goes where the app (here the probe's will-download) puts it, as it does without Playwright.
  await (await run.browser.newBrowserCDPSession()).send("Browser.setDownloadBehavior", { behavior: "default" });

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

  /* ---------- a production, made before the Production Assistant first opens (its picker reads the list then) ---------- */
  const production = await page.evaluate(async (f) => (await window.cascade.createProduction("Assets menu", f)).meta, path.join(scratch, "productions", "Assets menu"));
  await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
  await page.locator(".prod-card-open", { hasText: "Assets menu" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });

  /* ---------- Mograph Suite: the Assets tab ---------- */
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-start"]').waitFor({ timeout: 20_000 });
  // A production starts with no video: Start empty, named.
  await page.locator('[data-testid="mograph-start-empty"]').click();
  await page.locator('form.modal[aria-label="Name the new video"] input.name-prompt-input').fill("Menu check");
  await page.locator('form.modal[aria-label="Name the new video"] button[type="submit"]').click();
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 20_000 });
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  await page.locator(".mg-assets").waitFor({ timeout: 5000 });
  const id = await page.locator('[data-testid="mograph-root"]').getAttribute("data-project-id");
  // The video's files: <production>/mograph/<its folder>, named in its document in app data.
  const projectDir = path.join(production.folder, "mograph", JSON.parse(fs.readFileSync(path.join(userData, "mograph-videos", `${id}.json`), "utf8")).folder);

  // The files, dropped from a folder onto the empty part of the Assets tab (DevTools drag input, as verify-drop does).
  const cdp = await page.context().newCDPSession(page);
  const side = await page.locator(".mg-side").boundingBox();
  const at = { x: side.x + side.width / 2, y: side.y + side.height - 40 };
  const data = { items: [], files: [photo, svg, clip, glb, lottie], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "dragOver", "dragOver", "drop"]) {
    await cdp.send("Input.dispatchDragEvent", { type, ...at, data });
    await sleep(120);
  }
  const tile = (rel) => page.locator(`.mg-asset[data-asset="${rel}"]`);
  const media = (rel) => tile(rel).locator("img, video").first();
  // (A Lottie file is kept as <name>.lottie.json.)
  const rels = ["assets/photo.png", "assets/badge.svg", "assets/clip.mp4", "assets/tri.glb", "assets/tick.lottie.json"];
  const arrived = [];
  for (const rel of rels) arrived.push(await tile(rel).waitFor({ timeout: 90_000 }).then(() => rel, () => null));
  check("drop", "five files (picture, SVG, video, GLB, Lottie) dropped from a folder on the empty part of the Assets tab are all added", arrived.every(Boolean), arrived.map((r, i) => r ?? `missing ${rels[i]}`).join(", "));
  // Bug #32 (drag into the asset panel): also let go right over a tile's picture, which is itself draggable.
  const second = make("over-a-tile.png", "-i", "color=0xaa2266:s=320x180", "-frames:v", "1");
  const over = await media("assets/photo.png").boundingBox();
  const onTile = { x: over.x + over.width / 2, y: over.y + over.height / 2 };
  let accepted = false;
  for (const type of ["dragEnter", "dragOver", "dragOver", "dragOver"]) {
    await cdp.send("Input.dispatchDragEvent", { type, ...onTile, data: { items: [], files: [second], dragOperationsMask: 1 } });
    await sleep(120);
  }
  accepted = await page.evaluate(() => !!document.querySelector(".mg-side")?.classList.contains("mg-drop"));
  await cdp.send("Input.dispatchDragEvent", { type: "drop", ...onTile, data: { items: [], files: [second], dragOperationsMask: 1 } });
  const secondIn = await tile("assets/over-a-tile.png").waitFor({ timeout: 30_000 }).then(() => true, () => false);
  check("drop", "a file let go right over a tile's picture is taken (the panel lights up) and added", accepted && secondIn, `lit while held: ${accepted}; added: ${secondIn}`);
  // Every picture has loaded (models and Lottie animations show the picture the app made of them).
  await page.waitForFunction(() => [...document.querySelectorAll(".mg-asset img")].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 60_000 }).catch(() => undefined);
  await page.waitForFunction(() => [...document.querySelectorAll(".mg-asset video")].every((v) => v.readyState >= 1), null, { timeout: 30_000 }).catch(() => undefined);
  await shot(page, "01-mograph-assets");

  const assets = await page.evaluate((pid) => window.cascade.openMograph(pid).then((p) => p.assets), id);
  const byRel = Object.fromEntries(assets.map((a) => [a.rel, a]));
  const abs = (rel) => path.join(projectDir, rel);
  const thumbOf = (rel) => abs(`thumbs/${byRel[rel].name}.png`);
  const pngSize = (file) => {
    const b = fs.readFileSync(file);
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  };
  await tryMenu(page, "Mograph Assets > picture (PNG)", media("assets/photo.png"), {
    "Save image as…": { save: abs("assets/photo.png") },
    "Copy image": { copy: { width: 800, height: 450 } },
    "Edit externally": { open: abs("assets/photo.png") },
    "Open file folder": { reveal: abs("assets/photo.png") },
  });
  // An SVG has no pixels of its own: "Copy image" copies it drawn at its own size (160 x 90 here).
  await tryMenu(page, "Mograph Assets > drawing (SVG)", media("assets/badge.svg"), {
    "Save image as…": { save: abs("assets/badge.svg") },
    "Copy image": { copy: { width: 160, height: 90 } },
    "Edit externally": { open: abs("assets/badge.svg") },
    "Open file folder": { reveal: abs("assets/badge.svg") },
  });
  await tryMenu(page, "Mograph Assets > video (MP4)", media("assets/clip.mp4"), {
    "Save video as…": { save: abs("assets/clip.mp4") },
    "Open file folder": { reveal: abs("assets/clip.mp4") },
  });
  // A 3D model and a Lottie animation are shown by a picture the app made of them: the picture can be saved or
  // copied; the folder shown is the model's own, not the app's picture cache.
  for (const [rel, what] of [
    ["assets/tri.glb", "3D model (GLB)"],
    ["assets/tick.lottie.json", "Lottie animation (JSON)"],
  ]) {
    await tryMenu(page, `Mograph Assets > ${what}`, media(rel), {
      "Save image as…": { save: thumbOf(rel) },
      "Copy image": { copy: pngSize(thumbOf(rel)) },
      "Open file folder": { reveal: abs(rel) },
    });
  }
  await shot(page, "02-mograph-after-menus");

  /* ---------- 3D Suite: the gallery (the production's 3d folder) ---------- */
  const work = path.join(production.folder, "3d");
  writeModel(work);
  await page.locator('nav.prod-steps button[data-panel="model3d"]').click();
  const card = page.locator('.m3-card[data-stem="valve"] img');
  await card.waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".m3-card img")].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 20_000 }).catch(() => undefined);
  const preview = path.join(work, "valve.png");
  const m3 = {
    "Save image as…": { save: preview },
    "Copy image": { copy: { width: 640, height: 480 } },
    "Edit externally": { open: preview },
    "Open file folder": { reveal: preview },
  };
  await tryMenu(page, "3D gallery > a model's card", card, m3);
  await page.locator('.m3-card[data-stem="valve"]').click();
  const detail = page.locator('[data-testid="model3d-detail"] img');
  await detail.waitFor({ timeout: 5000 });
  // The open model's picture has the suites' result menu: the model's actions first (what is off is left out: the
  // production has no shots), then the picture's own items; "Show in folder" shows the model's file, so the picture's
  // "Open file folder" is left out.
  await tryPageMenu(
    page,
    "3D gallery > the open model's preview",
    detail,
    ["Add to Mograph video…", "Save as reference…", "Edit in Image Suite", "Show in folder", "Rename…", "Delete…", "Send to assembly folder", "Save image as…", "Copy image", "Edit externally"],
    {
      "Show in folder": { reveal: path.join(work, "valve.glb") },
      "Save image as…": { save: preview },
      "Copy image": { copy: { width: 640, height: 480 } },
      "Edit externally": { open: preview },
    }
  );
  await shot(page, "03-model3d-gallery");

  /* ---------- regression: a production's picture keeps its menu (same main code, production host) ---------- */
  // Main's menu sees only the picture's src, so a production reference shown at its cascade-media address is the case
  // every production panel hands it. (Placed in the page by the check; the panels themselves are not opened.)
  const prodFolder = path.join(scratch, "production");
  fs.mkdirSync(prodFolder, { recursive: true });
  const ref = await page.evaluate(
    async ({ folder, dataUrl }) => {
      const p = await window.cascade.createProduction("Menu check", folder);
      const added = await window.cascade.addReferenceImage(p.meta.id, "hero.png", dataUrl);
      const img = document.createElement("img");
      img.id = "menu-check-production";
      img.src = `cascade-media://${p.meta.id}/${encodeURIComponent(added.path)}`;
      img.style.cssText = "position:fixed;left:40px;top:120px;width:240px;height:135px;z-index:99999";
      document.body.appendChild(img);
      await img.decode();
      return { id: p.meta.id, rel: added.path, folder: p.meta.folder };
    },
    { folder: prodFolder, dataUrl: `data:image/png;base64,${fs.readFileSync(photo).toString("base64")}` }
  );
  const refAbs = path.join(ref.folder, ref.rel);
  await tryMenu(page, "Production reference (regression)", page.locator("#menu-check-production"), {
    "Save image as…": { save: refAbs },
    "Copy image": { copy: { width: 800, height: 450 } },
    "Edit externally": { open: refAbs },
    "Open file folder": { reveal: refAbs },
  });
  await page.evaluate(() => document.getElementById("menu-check-production")?.remove());

  await main.evaluate("(() => { const { clipboard } = require('electron'); const s = globalThis.__menuProbe.saved; if (!s.image.isEmpty()) clipboard.writeImage(s.image); else clipboard.writeText(s.text); return true; })()");
} catch (e) {
  problems.push(`harness: ${e instanceof Error ? e.stack : String(e)}`);
  if (run) await shot(run.page, "zz-where-it-stopped").catch(() => undefined);
} finally {
  main?.close();
  if (run) await quit(run);
}

// The app's own logs, read the way mograph-verify reads them: renderer errors it forwards, crashes, ERROR lines.
for (const f of ["main.log", "crash.log"]) {
  const p = path.join(userData, f);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) if (/\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(line)) problems.push(`${f}: ${line}`);
}
try {
  fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log"));
} catch {
  /* none */
}
await stub.close?.();
check("errors", "no console errors in the page, no errors from main", problems.length === 0, problems.slice(0, 6).join(" || "));
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ app: launchDir, checks, problems, observed }, null, 2));
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} passed. Report: ${path.join(outDir, "report.json")}`);
if (process.env.MENU_DEBUG) console.log("downloads:", fs.readdirSync(downloads).map((f) => `${f} ${fs.statSync(path.join(downloads, f)).size}`).join(", "), JSON.stringify(observed.filter((o) => o.events.some((e) => e.type === "download")).map((o) => o.events)));
for (const dir of [userData, scratch]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
process.exit(failed.length ? 1 : 0);
