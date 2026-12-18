/**
 * Guards for hidden test mode. Reported by Chuck (2026-12-17): every test or check an agent ran put a new
 * Cascade window in front of whatever he was using. These keep the hidden path the only path:
 *
 *  - a script starts Cascade through scripts/lib/launch.mjs and no other way;
 *  - every window the main process makes goes through hidden mode;
 *  - the mode is installed before anything else of the app runs;
 *  - the test command and the agent's instructions say so.
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const appDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(appDir, "..");
/** As git checks it out on any machine: see tasks/lessons.md, "Source guards read the file as git checks it out". */
const read = (file: string): string => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function listFiles(dir: string, keep: (name: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : listFiles(abs, keep);
    return e.isFile() && keep(e.name) ? [abs] : [];
  });
}

const isScript = (name: string): boolean => /\.(mjs|cjs|js|ts)$/.test(name) && !name.endsWith(".d.mts");
const scripts = [path.join(appDir, "scripts"), path.join(repoDir, "core", "scripts"), path.join(repoDir, "scripts")].flatMap((dir) => listFiles(dir, isScript));
const rel = (file: string): string => path.relative(repoDir, file).replace(/\\/g, "/");
const LAUNCHER = "app/scripts/lib/launch.mjs";

/** The comments of a script say what it does in words; only its code is searched. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Whether a script starts the Cascade app: it gives a process the app's test hooks, or runs the Electron binary. */
function startsCascade(text: string): boolean {
  const c = code(text);
  return /CASCADE_DEBUG_PORT\s*:|CASCADE_USER_DATA\s*:|env\.CASCADE_(DEBUG_PORT|USER_DATA)\s*=/.test(c) || /spawn\w*\(\s*(electronPath|require\("electron"\))/.test(c);
}

describe("scripts start Cascade hidden", () => {
  it("finds the scripts", () => {
    expect(scripts.length).toBeGreaterThan(40);
    expect(scripts.map(rel)).toContain("app/scripts/ui-verify.mjs");
  });

  it("every script that starts Cascade does it with spawnCascade from scripts/lib/launch.mjs", () => {
    const starters = scripts.filter((f) => rel(f) !== LAUNCHER && startsCascade(read(f)));
    // If this number drops to zero the rule below is checking nothing.
    expect(starters.length).toBeGreaterThanOrEqual(38);
    const wrong = starters.filter((f) => {
      const text = code(read(f));
      return !/import \{[^}]*\bspawnCascade\b[^}]*\} from "\.\/lib\/launch\.mjs";/.test(text) || !/\bspawnCascade\(/.test(text);
    });
    expect(wrong.map(rel), "these start Cascade without the launcher, so they would open a window on the desktop").toEqual([]);
  });

  it("no script runs the Electron binary with child_process itself", () => {
    const direct = /(?<![\w.])(spawn|spawnSync|execFile|execFileSync|fork)\(\s*(electronPath|electron|require\("electron"\))\s*[,)]/;
    const wrong = scripts.filter((f) => rel(f) !== LAUNCHER && direct.test(code(read(f))));
    expect(wrong.map(rel), "use spawnCascade (scripts/lib/launch.mjs)").toEqual([]);
  });

  it("no script sets the hidden flag or the real-profile permission by hand: the launcher owns both", () => {
    const wrong = scripts.filter((f) => rel(f) !== LAUNCHER && !rel(f).endsWith("focus-audit.mjs") && /CASCADE_TEST_(HIDDEN|REAL_PROFILE|PARENT_PID)/.test(code(read(f))));
    expect(wrong.map(rel)).toEqual([]);
  });

  it("only the live checks that need the person's sign-ins ask for the real profile", () => {
    const real = scripts.filter((f) => rel(f) !== LAUNCHER && /realProfile\s*:\s*true/.test(code(read(f)))).map(rel);
    expect(real.sort()).toEqual(["app/scripts/model3d-live.mjs", "app/scripts/mograph-live-images.mjs", "app/scripts/mograph-live-metro.mjs"]);
  });

  it("the launcher makes hidden the default and a profile of the run's own a must", () => {
    const text = read(path.join(repoDir, LAUNCHER));
    expect(text).toContain('env.CASCADE_TEST_HIDDEN = "1"');
    expect(text).toContain("env.CASCADE_TEST_PARENT_PID = String(script.pid)");
    expect(text).toMatch(/if \(!env\.CASCADE_USER_DATA\) \{\s*throw new Error/);
    expect(text).toMatch(/process\.on\("exit", endAll\)/);
  });
});

describe("the main process in hidden mode", () => {
  const mainDir = path.join(appDir, "src", "main");
  const index = read(path.join(mainDir, "index.ts"));

  it("installs hidden mode before any other module of the app runs", () => {
    const firstImport = /^import .*$/m.exec(index)?.[0];
    expect(firstImport).toBe('import { TEST_HIDDEN_NOTE, testWindowOptions } from "./test-hidden-boot.js";');
    // The boot module is the only place the profile is set: a second place could set the real one back.
    const setters = listFiles(mainDir, (n) => n.endsWith(".ts")).filter((f) => /app\.setPath\(\s*"userData"/.test(read(f)));
    expect(setters.map((f) => path.basename(f))).toEqual(["test-hidden-boot.ts"]);
  });

  it("every window is made through hidden mode, or is one that is never shown", () => {
    const wrong: string[] = [];
    for (const file of listFiles(mainDir, (n) => n.endsWith(".ts"))) {
      const text = code(read(file));
      for (const m of text.matchAll(/new BrowserWindow\(/g)) {
        // What the window is made with: the call's arguments, up to the closing of its statement.
        const made = text.slice(m.index, text.indexOf(";", m.index));
        if (/^new BrowserWindow\(testWindowOptions\(/.test(made)) continue;
        if (/^new BrowserWindow\(\{\s*show: false,/.test(made)) continue;
        wrong.push(`${path.basename(file)}: ${made.slice(0, 80)}`);
      }
    }
    expect(wrong, "wrap the options in testWindowOptions(...) from test-hidden-boot.ts").toEqual([]);
    expect(index.match(/new BrowserWindow\(testWindowOptions\(/g)?.length).toBe(2);
  });

  it("the boot module hands every window to keepHidden and watches the script that started it", () => {
    const boot = read(path.join(mainDir, "test-hidden-boot.ts"));
    expect(boot).toContain('app.on("browser-window-created", (_e, win) => keepHidden(');
    expect(boot).toContain("installHiddenMode({ app, BrowserWindow, Menu, Notification, dialog, shell, workArea:");
    expect(boot).toContain("watchParent({");
    // Asking Electron for its userData path creates that folder: the person's profile folder, in a run
    // that must not touch it. The boot works the path out from appData and the app's name instead.
    expect(code(boot)).not.toMatch(/getPath\(\s*"userData"\s*\)/);
    expect(code(read(path.join(appDir, "scripts", "lib", "hidden-preload.cjs")))).not.toMatch(/getPath\(\s*"userData"\s*\)|mkdirSync/);
    // Nothing in the app shows or focuses a window behind hidden mode's back.
    const tray = listFiles(mainDir, (n) => n.endsWith(".ts")).filter((f) => /new Tray\(|setAppUserModelId\(/.test(read(f)));
    expect(tray.map((f) => path.basename(f)), "a tray icon or a taskbar identity needs a hidden-mode rule first").toEqual([]);
  });
});

describe("the workflow", () => {
  it("the test command runs with hidden mode on", () => {
    expect(read(path.join(appDir, "vitest.config.ts"))).toContain('env: { CASCADE_TEST_HIDDEN: "1" }');
  });

  it("the agent's instructions carry the standing rule, word for word", () => {
    const rules = read(path.join(repoDir, "CASCADE.md"));
    expect(rules).toContain("Never launch the Cascade GUI visibly during tests or verification. Use hidden/headless test mode. If a visible launch is genuinely required to verify something, ask first.");
    expect(rules).toContain("--visible");
    expect(rules).toContain("CASCADE_TEST_HIDDEN");
  });
});
