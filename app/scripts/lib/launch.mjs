/**
 * The one way a script starts Cascade: `spawnCascade(program, args, options)`, used like `spawn`.
 *
 * A Cascade started here is HIDDEN unless a person asked to watch: no window on the desktop, no taskbar
 * button, no dialog, no sound, and the keyboard stays with whatever the person is doing. The window is still
 * a real one that draws at full rate, so the page, Playwright and screenshots work as they do on screen
 * (app/src/main/test-hidden.ts). Hidden is the default so that nobody has to remember a flag.
 *
 *   node scripts/<any>-verify.mjs              hidden
 *   node scripts/<any>-verify.mjs --visible    a window opens, for debugging by eye
 *   CASCADE_TEST_VISIBLE=1 node scripts/...    the same, for a script that is strict about its arguments
 *
 * What it does to the launch:
 *  - sets CASCADE_TEST_HIDDEN=1 (not with --visible);
 *  - refuses a build folder made before hidden mode existed: it would ignore the flag and open a window;
 *  - refuses to start without a profile of the run's own (CASCADE_USER_DATA, a temp folder). A live check that
 *    needs the person's sign-ins passes `realProfile: true`, and says so in its header;
 *  - tells the app which script started it (CASCADE_TEST_PARENT_PID): the app leaves when that script is gone;
 *  - loads hidden-preload.cjs first (unpackaged Electron only), so a build that cannot start writes why
 *    instead of putting an error box on the screen;
 *  - removes ELECTRON_RUN_AS_NODE, which some shells set and which makes Electron run as plain Node;
 *  - ends every Cascade it started, with its whole process tree, when the script ends or is interrupted.
 *
 * app/test/test-hidden-guards.test.ts fails when a script starts Cascade any other way.
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const HIDDEN_PRELOAD = path.join(path.dirname(fileURLToPath(import.meta.url)), "hidden-preload.cjs");
/** The flag's name: what the app reads (src/main/test-hidden.ts), and what a build that has hidden mode contains. */
export const HIDDEN_FLAG = "CASCADE_TEST_HIDDEN";

const on = (value) => !!value && value !== "0" && String(value).toLowerCase() !== "false";

/** Whether the person asked to watch this run. */
export function visibleAsked(argv = process.argv, env = process.env) {
  return argv.includes("--visible") || on(env.CASCADE_TEST_VISIBLE);
}

/** The Electron of node_modules (which takes `-r`), as opposed to a packaged Cascade.exe. */
const isDevElectron = (program) => /^electron(\.exe)?$/i.test(path.basename(String(program)));

/**
 * The arguments and environment of a launch. Separate from `spawnCascade` so a test can read them.
 * `options.env` is the environment the script built (default: the script's own);
 * `options.visible` overrides the command line; `options.realProfile` is for live checks only.
 */
export function cascadeLaunch(program, args = [], options = {}, script = { argv: process.argv, env: process.env, pid: process.pid }) {
  const env = { ...(options.env ?? script.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  if (options.realProfile) {
    delete env.CASCADE_USER_DATA;
    env.CASCADE_TEST_REAL_PROFILE = "1";
  } else {
    delete env.CASCADE_TEST_REAL_PROFILE;
    if (!env.CASCADE_USER_DATA) {
      throw new Error("A script starts Cascade on a profile of its own: set CASCADE_USER_DATA to a temp folder (fs.mkdtempSync). Only a live check that needs the real sign-ins passes { realProfile: true }.");
    }
  }
  const visible = options.visible ?? visibleAsked(script.argv, script.env);
  if (visible) delete env.CASCADE_TEST_HIDDEN;
  else env.CASCADE_TEST_HIDDEN = "1";
  env.CASCADE_TEST_PARENT_PID = String(script.pid);
  const preload = !visible && isDevElectron(program) ? ["-r", HIDDEN_PRELOAD] : [];
  return { args: [...preload, ...args], env, visible };
}

/**
 * Whether the build about to be started has hidden mode in it. A build folder left from before hidden mode
 * existed (an old `_verify-build`) ignores the flag and opens a window, so it must not be started hidden.
 * The build is the first argument that is a folder with a package.json; its main process is the .js files
 * beside its main file. null: nothing to read (a packaged Cascade, no such folder, no main file).
 */
export function buildKnowsHidden(args = [], cwd = process.cwd()) {
  for (const arg of args) {
    if (String(arg).startsWith("-")) continue;
    const dir = path.resolve(cwd, String(arg));
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      const mainDir = path.dirname(path.join(dir, pkg.main ?? "index.js"));
      const files = fs.readdirSync(mainDir).filter((f) => /\.[cm]?js$/.test(f));
      if (!files.length) return null;
      return files.some((f) => fs.readFileSync(path.join(mainDir, f), "utf8").includes(HIDDEN_FLAG));
    } catch {
      /* not a build folder */
    }
  }
  return null;
}

/** Every Cascade this script started that has not ended yet. */
const running = new Set();

function endTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else child.kill("SIGKILL");
  } catch {
    /* it ended on its own in the meantime */
  }
}

let watching = false;
function endAllWithTheScript() {
  if (watching) return;
  watching = true;
  const endAll = () => {
    for (const child of running) endTree(child);
    running.clear();
  };
  process.on("exit", endAll);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    process.once(signal, () => {
      endAll();
      process.exit(130);
    });
  }
}

/** Start Cascade. Same arguments and result as `child_process.spawn`, plus `visible` and `realProfile` in the options. */
export function spawnCascade(program, args = [], options = {}) {
  const { visible: _visible, realProfile: _realProfile, env: _env, ...spawnOptions } = options;
  const launch = cascadeLaunch(program, args, options);
  if (launch.visible) console.log("[launch] --visible: this run opens a Cascade window on the desktop.");
  else if (buildKnowsHidden(args, spawnOptions.cwd ? String(spawnOptions.cwd) : process.cwd()) === false) {
    const dir = args.find((a) => !String(a).startsWith("-"));
    throw new Error(`${dir} was built before hidden test mode: started now it would open a window. Build it again (npm run build, or npx electron-vite build --outDir <that folder>) and run the script again.`);
  }
  endAllWithTheScript();
  const child = spawn(program, launch.args, { ...spawnOptions, env: launch.env });
  running.add(child);
  child.once("exit", () => running.delete(child));
  return child;
}
