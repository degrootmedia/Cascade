/**
 * Hidden test mode, checked in the BUILT app. The unit tests (test/test-hidden.test.ts) put plain objects in
 * Electron's place; this starts the real thing, hidden, and looks at it from the page (Playwright over CDP) and
 * from the main process (Node's inspector).
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/hidden-mode-verify.mjs [--app <dir with package.json + main>] [--port 9411]
 *   node scripts/focus-audit.mjs -- node scripts/hidden-mode-verify.mjs      (the same, with the desktop recorded)
 *
 * It checks that a hidden Cascade
 *   1. has a window that is not visible and not focused, on the profile the script gave it;
 *   2. still draws: the page counts as visible, animation runs at full rate, a Playwright screenshot and
 *      capturePage both give a picture with the app in it, the mouse works;
 *   3. stays hidden through show, focus, maximize, restore, flashFrame and app.focus;
 *   4. keeps dialogs, message boxes, menus and the browser off the desktop and writes each to main.log,
 *      also on the real path: the "Choose folder..." button of the Production Assistant;
 *   5. leaves another running Cascade alone (its page is not reloaded, its profile is not written);
 *   6. given its own real profile, uses a temporary one, and the real one is not even created (nor written
 *      to by the report of a build that cannot start);
 *   7. leaves by itself when the script that started it is killed;
 *   8. exits 1 with the reason, and no error box, when the build cannot start;
 *   9. quits cleanly when its window closes.
 *
 * Always hidden: --visible is ignored here, the hidden mode is the thing under test.
 * Exit 1 when a check fails.
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { HIDDEN_FLAG, spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const arg = (f, d) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const gone = async (pid, ms) => {
  for (const until = Date.now() + ms; Date.now() < until; ) {
    if (!alive(pid)) return true;
    await sleep(200);
  }
  return !alive(pid);
};

/* ---------- step 7's helper: a script that starts Cascade and then just sits there ---------- */
if (process.argv.includes("--as-starter")) {
  const child = spawnCascade(electronPath, [arg("--app")], { env: { ...process.env, CASCADE_USER_DATA: arg("--profile"), CASCADE_DEBUG_PORT: arg("--port") }, stdio: "ignore", visible: false });
  console.log(`cascade ${child.pid}`);
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

const { chromium } = require("playwright-core");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const launchDir = path.resolve(appDir, arg("--app", "."));
const pkg = JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8"));
const mainEntry = path.join(launchDir, pkg.main ?? "");
if (!fs.existsSync(mainEntry) || !fs.statSync(mainEntry).isFile()) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}
const port = Number(arg("--port", "9411"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-hidden-verify-"));
const profile = (name) => fs.mkdtempSync(path.join(scratch, `${name}-`));

let failed = 0;
const check = (n, name, ok, got) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)})`}`);
};

/* ---------- starting and reaching a Cascade ---------- */
const children = [];
function start(userData, cdpPort, { inspectPort, dir = launchDir } = {}) {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(cdpPort) };
  const child = spawnCascade(electronPath, [...(inspectPort ? [`--inspect=${inspectPort}`] : []), dir], { cwd: scratch, env, stdio: ["ignore", "ignore", "pipe"], visible: false });
  child.errText = "";
  child.stderr.on("data", (d) => (child.errText += d));
  child.left = new Promise((r) => child.once("exit", (code) => r(code)));
  children.push(child);
  return child;
}

async function pageOf(cdpPort, child) {
  let browser;
  for (let i = 0; i < 60 && !browser && (!child || child.exitCode === null); i++) browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => sleep(500));
  if (!browser) throw new Error(`Could not attach to the app over CDP (port ${cdpPort})${child?.exitCode != null ? `: it left with code ${child.exitCode}. ${child.errText.slice(0, 400)}` : ""}`);
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  await page.waitForLoadState("domcontentloaded");
  return { browser, page };
}

/** Node's inspector on the main process: `evaluate(expression)` runs there. */
async function inspector(inspectPort) {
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

const logOf = (userData) => {
  try {
    return fs.readFileSync(path.join(userData, "main.log"), "utf8");
  } catch {
    return "";
  }
};
const kept = (userData) => logOf(userData).split("\n").filter((l) => l.includes("[test-hidden]") && l.includes("kept off the desktop"));
/** The app's main window, in the main process. */
const WIN = `require("electron").BrowserWindow.getAllWindows().find((w) => !w.webContents.isOffscreen())`;
const windowState = (main) => main.evaluate(`(() => { const all = require("electron").BrowserWindow.getAllWindows(); const w = ${WIN}; return { windows: all.length, visible: all.some((x) => x.isVisible()), focused: all.some((x) => x.isFocused()), minimized: w.isMinimized(), maximized: w.isMaximized() }; })()`);
/** What the app itself keeps in a profile (Chromium's caches change on their own): name, size and time of each file. */
function appFiles(userData) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (rel === "" && !["sessions", "suites", "skills", "productions"].includes(e.name)) continue;
        walk(abs, `${rel}${e.name}/`);
      } else if (rel !== "" || /\.json$/.test(e.name)) {
        const s = fs.statSync(abs);
        out.push(`${rel}${e.name} ${s.size} ${s.mtimeMs}`);
      }
    }
  };
  walk(userData, "");
  return out.sort();
}

let exitCode = 1;
let named = null;
try {
  /* ================= 1-4, 9: one hidden Cascade ================= */
  const profileA = profile("a");
  const a = start(profileA, port, { inspectPort: port + 1 });
  const { browser: browserA, page: pageA } = await pageOf(port);
  const mainA = await inspector(port + 1);
  await pageA.waitForTimeout(1500);

  const state = await windowState(mainA);
  const hiddenNoted = /hidden test mode: no window is shown/.test(logOf(profileA));
  check("1", "a hidden Cascade has one window, not visible, not focused, not minimized to the taskbar", state.windows === 1 && !state.visible && !state.focused && !state.minimized, state);
  check("1", "main.log says the run is hidden", hiddenNoted, logOf(profileA).split("\n").slice(0, 4));
  const usedProfile = await mainA.evaluate(`require("electron").app.getPath("userData")`);
  check("1", "it runs on the profile the script gave it", path.resolve(usedProfile) === path.resolve(profileA), usedProfile);

  const pageSees = await pageA.evaluate(() => ({ visibility: document.visibilityState, width: innerWidth, height: innerHeight }));
  const frames = await pageA.evaluate(() => new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; performance.now() - t0 < 1000 ? requestAnimationFrame(f) : r(n); }; requestAnimationFrame(f); }));
  check("2", "the page counts as visible and has a size", pageSees.visibility === "visible" && pageSees.width > 600 && pageSees.height > 400, pageSees);
  check("2", "animation runs at full rate (a window that was never shown gets about 2 frames a second on its own)", frames >= 30, `${frames} frames in a second`);
  const shot = await pageA.screenshot({ timeout: 10000 }).catch((e) => e);
  check("2", "a Playwright screenshot comes back, with a picture in it", Buffer.isBuffer(shot) && shot.length > 20000, Buffer.isBuffer(shot) ? `${shot.length} bytes` : String(shot).split("\n")[0]);
  const captured = await mainA.evaluate(`(async () => { const img = await ${WIN}.webContents.capturePage(); const b = img.toBitmap(); const seen = new Set(); for (let i = 0; i + 4 <= b.length; i += 4 * 997) seen.add(b.readUInt32LE(i)); return { size: img.getSize(), colours: seen.size }; })()`);
  check("2", "capturePage gives the app's picture at the window's size", captured.size.width >= pageSees.width && captured.colours > 20, captured);
  // A fresh profile has no API key, so Settings is open: it is there to be clicked.
  const settingsOpen = (await pageA.locator(".modal-backdrop").count()) > 0;
  await pageA.addStyleTag({ content: ".modal-backdrop{display:none !important}" });
  await pageA.getByRole("tab", { name: "Production Assistant" }).first().click({ timeout: 5000 });
  const onTab = await pageA.getByRole("button", { name: /Choose folder/ }).first().isVisible();
  check("2", "the mouse works: a click on a tab opens it", onTab, { settingsOpen, onTab });

  if (!hiddenNoted || state.visible) {
    check("3-4", "the rest of this Cascade's checks call what hidden mode stops; skipped because hidden mode is not on", false, "not hidden");
  } else {
    const pageSize = () => pageA.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    const sizeBefore = await pageSize();
    const workArea = await mainA.evaluate(`(() => { const { screen } = require("electron"); const w = ${WIN}; return screen.getDisplayMatching(w.getBounds()).workArea; })()`);
    await mainA.evaluate(`(() => { const { app } = require("electron"); const w = ${WIN}; w.show(); w.showInactive(); w.focus(); w.moveTop(); w.maximize(); w.restore(); w.flashFrame(true); w.setFullScreen(true); app.focus(); return true; })()`);
    await sleep(600);
    const after = await windowState(mainA);
    check("3", "show, focus, maximize, restore, flashFrame, full screen and app.focus leave the window hidden", !after.visible && !after.focused && !after.minimized, after);
    for (const call of ["window.show()", "window.focus()", "window.flashFrame()", "app.focus()"]) {
      check("3", `main.log names ${call}`, kept(profileA).some((l) => l.includes(`${call} kept off the desktop`)), kept(profileA).slice(-12));
    }
    // A maximized window is as wide as the display's work area; the hidden one must be too, or a check that
    // asks for a maximized window lays the page out smaller than a person sees it.
    const sizeMax = await pageSize();
    check("3", "maximize() gives the page a maximized window's size (the work area's width) and the window says it is maximized, still hidden", after.maximized && sizeMax.w === workArea.width && sizeMax.h > sizeBefore.h && sizeMax.h <= workArea.height, { sizeBefore, sizeMax, workArea });
    check("3", "main.log names window.maximize()", kept(profileA).some((l) => l.includes("window.maximize(): given a maximized window's size")), kept(profileA).slice(-12));
    await mainA.evaluate(`(() => { ${WIN}.unmaximize(); return true; })()`);
    await sleep(400);
    const afterUn = await windowState(mainA);
    const sizeBack = await pageSize();
    check("3", "unmaximize() puts the window back at its size, still hidden", !afterUn.maximized && !afterUn.visible && sizeBack.w === sizeBefore.w && sizeBack.h === sizeBefore.h, { sizeBefore, sizeBack });

    const answers = await mainA.evaluate(`(async () => {
      const { dialog, shell, Menu, Notification } = require("electron");
      const w = ${WIN};
      const within = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("NO ANSWER"), 3000))]);
      let menuClosed = false;
      Menu.buildFromTemplate([{ label: "Copy" }]).popup({ callback: () => { menuClosed = true; } });
      new Notification({ title: "hidden-mode-verify", body: "must not appear" }).show();
      return {
        open: await within(dialog.showOpenDialog(w, { title: "hidden-mode-verify open", properties: ["openDirectory"] })),
        save: await within(dialog.showSaveDialog(w, { title: "hidden-mode-verify save" })),
        box: await within(dialog.showMessageBox(w, { type: "question", message: "hidden-mode-verify box", buttons: ["Convert", "Cancel"], defaultId: 0, cancelId: 1 })),
        error: (dialog.showErrorBox("hidden-mode-verify error", "must not appear"), "returned"),
        external: await within(shell.openExternal("https://example.invalid/hidden-mode-verify").then(() => "resolved")),
        openPath: await within(shell.openPath(${JSON.stringify(profileA)})),
        reveal: (shell.showItemInFolder(${JSON.stringify(path.join(profileA, "main.log"))}), "returned"),
        menuClosed,
      };
    })()`);
    check("4", "file dialogs answer as cancelled at once", answers.open?.canceled === true && answers.save?.canceled === true, answers);
    check("4", "a message box answers as dismissed (its Cancel button)", answers.box?.response === 1, answers.box);
    check("4", "an error box, a native menu, a notification, the browser and Explorer all return without opening anything", answers.error === "returned" && answers.menuClosed === true && answers.external === "resolved" && answers.openPath === "" && answers.reveal === "returned", answers);
    const lines = kept(profileA);
    for (const what of ["dialog.showOpenDialog", "dialog.showSaveDialog", "dialog.showMessageBox", "dialog.showErrorBox", "menu.popup()", "notification.show()", "shell.openExternal", "shell.openPath", "shell.showItemInFolder"]) {
      check("4", `main.log says ${what} was kept off the desktop`, lines.some((l) => l.includes(`${what} kept off the desktop`)), lines.slice(-14));
    }
    check("4", "the log carries the words of the box nobody saw", lines.some((l) => l.includes("hidden-mode-verify box") && l.includes("answered 1")), lines.filter((l) => l.includes("showMessageBox")));

    // The real path: a button in the app that opens a folder dialog.
    const before = kept(profileA).filter((l) => l.includes("dialog.showOpenDialog")).length;
    await pageA.getByRole("button", { name: /Choose folder/ }).first().click({ timeout: 5000 });
    let viaButton = 0;
    for (let i = 0; i < 20 && viaButton <= before; i++) {
      await sleep(150);
      viaButton = kept(profileA).filter((l) => l.includes("dialog.showOpenDialog")).length;
    }
    const stillUsable = await pageA.getByRole("tab", { name: "Chat" }).first().click({ timeout: 5000 }).then(() => true, () => false);
    check("4", "\"Choose folder...\" in the Production Assistant: the dialog is logged, not shown, and the app goes on", viaButton === before + 1 && stillUsable && !(await windowState(mainA)).visible, { before, viaButton, stillUsable });
  }

  /* ================= 5: a second Cascade leaves the first alone ================= */
  await pageA.evaluate(() => { window.__neighbour = "still here"; });
  await sleep(1200); // the first one's own start-up writes are done
  const filesBefore = appFiles(profileA);
  const profileB = profile("b");
  const b = start(profileB, port + 2);
  const { browser: browserB, page: pageB } = await pageOf(port + 2);
  await pageB.waitForTimeout(1500);
  const shotB = await pageB.screenshot({ timeout: 10000 }).catch((e) => e);
  await pageB.evaluate(() => window.close()).catch(() => {});
  const bLeft = await Promise.race([b.left, sleep(10000).then(() => "STILL RUNNING")]);
  await browserB.close().catch(() => {});
  const neighbour = { marker: await pageA.evaluate(() => window.__neighbour).catch((e) => String(e)), ...(await windowState(mainA)), alive: a.exitCode === null };
  const filesAfter = appFiles(profileA);
  check("5", "a second hidden Cascade starts, draws and quits on a profile of its own", Buffer.isBuffer(shotB) && shotB.length > 20000 && bLeft === 0 && fs.existsSync(path.join(profileB, "main.log")), { bLeft, shot: Buffer.isBuffer(shotB) ? shotB.length : String(shotB).split("\n")[0] });
  check("5", "the Cascade that was already running is not reloaded, shown or closed by it", neighbour.marker === "still here" && neighbour.alive && neighbour.windows === 1 && !neighbour.visible, neighbour);
  check("5", "and nothing in its profile was written (settings, chats, suites)", filesBefore.length > 0 && JSON.stringify(filesBefore) === JSON.stringify(filesAfter), { before: filesBefore.length, after: filesAfter.length, changed: filesAfter.filter((f) => !filesBefore.includes(f)).slice(0, 5) });

  /* ================= 9: quitting ================= */
  mainA.close();
  await pageA.evaluate(() => window.close()).catch(() => {});
  const aLeft = await Promise.race([a.left, sleep(10000).then(() => "STILL RUNNING")]);
  await browserA.close().catch(() => {});
  check("9", "closing the window ends the hidden Cascade (exit 0)", aLeft === 0, aLeft);

  /* ================= 6: its own real profile ================= */
  // A copy of the build under a name of its own: Electron's folder for THAT name stands in for the person's
  // profile, so a failure here cannot touch the real one.
  const name = `cascade-hidden-verify-${path.basename(scratch).slice(-6).toLowerCase()}`;
  // Inside app/, where the build finds node_modules; "_" keeps it out of git. Removed at the end.
  named = path.join(appDir, `_${name}`);
  fs.cpSync(path.dirname(mainEntry), path.join(named, "main"), { recursive: true });
  for (const part of ["preload", "renderer"]) fs.cpSync(path.join(path.dirname(mainEntry), "..", part), path.join(named, part), { recursive: true });
  for (const part of ["skills", "surface-skills"]) if (fs.existsSync(path.join(appDir, part))) fs.cpSync(path.join(appDir, part), path.join(named, part), { recursive: true });
  fs.writeFileSync(path.join(named, "package.json"), JSON.stringify({ name, version: pkg.version ?? "0.0.0", main: "main/index.js" }));
  const itsRealProfile = path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), name);
  const existedBefore = fs.existsSync(itsRealProfile);
  const c = start(itsRealProfile, port + 4, { inspectPort: port + 5, dir: named });
  const { browser: browserC, page: pageC } = await pageOf(port + 4, c);
  const mainC = await inspector(port + 5);
  const used = await mainC.evaluate(`require("electron").app.getPath("userData")`);
  mainC.close();
  await pageC.evaluate(() => window.close()).catch(() => {});
  await Promise.race([c.left, sleep(10000)]);
  await browserC.close().catch(() => {});
  const createdReal = !existedBefore && fs.existsSync(itsRealProfile);
  check("6", "pointed at its own real profile, a hidden Cascade uses a temporary one", path.resolve(used) !== path.resolve(itsRealProfile) && path.resolve(used).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase()) && /cascade-test-/.test(used), { used, itsRealProfile });
  check("6", "the real one is not even created", !createdReal, itsRealProfile);
  if (createdReal) fs.rmSync(itsRealProfile, { recursive: true, force: true });
  // The app cannot remove its own profile while it runs (Chromium holds files in it); this script can, now.
  await sleep(500);
  if (/cascade-test-/.test(used)) fs.rmSync(used, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });

  // The same mistake with a build that cannot start: the failure report must not land in the real profile either.
  const brokenNamed = path.join(scratch, "broken-named");
  fs.mkdirSync(brokenNamed);
  fs.writeFileSync(path.join(brokenNamed, "package.json"), JSON.stringify({ name, version: "0.0.0", main: "main.js" }));
  // The first line is what the launcher looks for before it starts a build hidden (launch.mjs, buildKnowsHidden).
  fs.writeFileSync(path.join(brokenNamed, "main.js"), `// A build with hidden mode in it (${HIDDEN_FLAG}) that cannot start.\nrequire("a-module-that-is-not-there");\n`);
  const g = start(itsRealProfile, port + 7, { dir: brokenNamed });
  const gLeft = await Promise.race([g.left, sleep(10000).then(() => "STILL RUNNING")]);
  check("6", "a build that cannot start, pointed at its real profile, reports on stderr only: no folder, no crash.log there", gLeft === 1 && /could not start/.test(g.errText) && !fs.existsSync(itsRealProfile), { gLeft, exists: fs.existsSync(itsRealProfile) });
  fs.rmSync(itsRealProfile, { recursive: true, force: true });

  /* ================= 7: the script that started it is killed ================= */
  const profileD = profile("d");
  const starter = spawn(process.execPath, [fileURLToPath(import.meta.url), "--as-starter", "--app", launchDir, "--profile", profileD, "--port", String(port + 6)], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let said = "";
  starter.stdout.on("data", (d) => (said += d));
  for (let i = 0; i < 100 && !/cascade \d+/.test(said); i++) await sleep(100);
  const orphan = Number(/cascade (\d+)/.exec(said)?.[1]);
  const up = await pageOf(port + 6).then(({ browser }) => browser.close().then(() => true), () => false);
  // Only the starter, not its tree: what a timeout or a crash of the script leaves behind.
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(starter.pid), "/F"], { windowsHide: true, stdio: "ignore" });
  else starter.kill("SIGKILL");
  const killedAt = Date.now();
  const left = orphan ? await gone(orphan, 20000) : false;
  check("7", "a hidden Cascade whose script was killed leaves by itself", up && left, { orphan, up, left, seconds: Math.round((Date.now() - killedAt) / 100) / 10 });
  if (orphan && !left) spawnSync("taskkill", ["/PID", String(orphan), "/T", "/F"], { windowsHide: true, stdio: "ignore" });

  /* ================= 8: a build that cannot start ================= */
  const broken = path.join(scratch, "broken-build");
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, "package.json"), JSON.stringify({ name: "cascade-broken-build", version: "0.0.0", main: "main.js" }));
  fs.writeFileSync(path.join(broken, "main.js"), `// A build with hidden mode in it (${HIDDEN_FLAG}) that cannot start.\nrequire("electron");\nrequire("a-module-that-is-not-there");\n`);
  const profileE = profile("e");
  const e = start(profileE, port + 8, { dir: broken });
  const eLeft = await Promise.race([e.left, sleep(10000).then(() => "STILL RUNNING")]);
  const crashLog = fs.existsSync(path.join(profileE, "crash.log")) ? fs.readFileSync(path.join(profileE, "crash.log"), "utf8") : "";
  check("8", "a build that cannot start exits 1 instead of waiting behind an error box", eLeft === 1, eLeft);
  check("8", "and says why, on stderr and in crash.log", /Cascade could not start: Error: Cannot find module 'a-module-that-is-not-there'/.test(e.errText) && /Cannot find module/.test(crashLog), { stderr: e.errText.slice(0, 200), crashLog: crashLog.slice(0, 200) });
  const none = start(profile("f"), port + 9, { dir: path.join(scratch, "no-build-here") });
  const noneLeft = await Promise.race([none.left, sleep(10000).then(() => "STILL RUNNING")]);
  check("8", "no app at that path: exits 1 with Electron's own words on stderr", noneLeft === 1 && /Error launching app/.test(none.errText), { noneLeft, stderr: none.errText.slice(0, 200) });

  // A build folder from before hidden mode ignores the flag and opens a window: the launcher does not start it.
  // (Should it ever be started, this one only leaves.)
  const stale = path.join(scratch, "stale-build");
  fs.mkdirSync(stale);
  fs.writeFileSync(path.join(stale, "package.json"), JSON.stringify({ name: "cascade-stale-build", version: "0.0.0", main: "main.js" }));
  fs.writeFileSync(path.join(stale, "main.js"), "process.exit(0);\n");
  let refusal = "";
  try {
    const started = start(profile("g"), port + 9, { dir: stale });
    refusal = `STARTED (pid ${started.pid ?? "?"})`;
  } catch (err) {
    refusal = String(err.message ?? err);
  }
  check("8", "a build made before hidden mode is not started hidden: the launcher says to build it again", /before hidden test mode/.test(refusal) && refusal.includes(stale), refusal.slice(0, 240));

  exitCode = failed ? 1 : 0;
} catch (err) {
  failed++;
  console.log(`FAIL  harness: ${err.stack ?? err}`);
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  await sleep(500);
  for (const dir of [scratch, named]) if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed: hidden test mode keeps Cascade off the desktop.");
process.exit(exitCode);
