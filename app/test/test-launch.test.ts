/**
 * scripts/lib/launch.mjs: how a script starts Cascade. Hidden unless a person asked to watch, always on a
 * profile of the run's own, and gone with the script.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { HIDDEN_PRELOAD, buildKnowsHidden, cascadeLaunch, spawnCascade, visibleAsked } from "../scripts/lib/launch.mjs";

const ELECTRON = "D:\\Cascade\\app\\node_modules\\electron\\dist\\electron.exe";
const script = (argv: string[] = [], env: Record<string, string> = {}) => ({ argv: ["node", "scripts/x-verify.mjs", ...argv], env, pid: 777 });
const profile = { CASCADE_USER_DATA: "C:\\Temp\\cascade-ui-1" };

describe("a script's launch of Cascade", () => {
  it("is hidden by default: nobody has to remember a flag", () => {
    const launch = cascadeLaunch(ELECTRON, ["--force-device-scale-factor=1", "D:\\Cascade\\app"], { env: { ...profile, CASCADE_DEBUG_PORT: "9333" } }, script());
    expect(launch.visible).toBe(false);
    expect(launch.env.CASCADE_TEST_HIDDEN).toBe("1");
    expect(launch.env.CASCADE_USER_DATA).toBe(profile.CASCADE_USER_DATA);
    expect(launch.env.CASCADE_DEBUG_PORT).toBe("9333");
    // The start-up failure handler first, then the script's own arguments, untouched.
    expect(launch.args).toEqual(["-r", HIDDEN_PRELOAD, "--force-device-scale-factor=1", "D:\\Cascade\\app"]);
    expect(fs.existsSync(HIDDEN_PRELOAD)).toBe(true);
  });

  it("is shown only when a person asks: --visible, CASCADE_TEST_VISIBLE=1, or the option", () => {
    for (const asked of [script(["--scale", "1", "--visible"]), script([], { CASCADE_TEST_VISIBLE: "1" })]) {
      const launch = cascadeLaunch(ELECTRON, ["app"], { env: { ...profile, CASCADE_TEST_HIDDEN: "1" } }, asked);
      expect(launch.visible).toBe(true);
      // Not even a hidden flag left over from the shell.
      expect(launch.env).not.toHaveProperty("CASCADE_TEST_HIDDEN");
      expect(launch.args).toEqual(["app"]);
    }
    expect(cascadeLaunch(ELECTRON, ["app"], { env: profile, visible: true }, script()).visible).toBe(true);
    expect(cascadeLaunch(ELECTRON, ["app"], { env: profile, visible: false }, script(["--visible"])).visible).toBe(false);
    expect(visibleAsked(["node", "x.mjs"], {})).toBe(false);
    expect(visibleAsked(["node", "x.mjs"], { CASCADE_TEST_VISIBLE: "0" })).toBe(false);
  });

  it("refuses to start without a profile of the run's own", () => {
    expect(() => cascadeLaunch(ELECTRON, ["app"], { env: {} }, script())).toThrow(/profile of its own/);
    expect(() => cascadeLaunch(ELECTRON, ["app"], { env: {}, visible: true }, script())).toThrow(/profile of its own/);
    // The script's own environment counts when it passes none.
    expect(cascadeLaunch(ELECTRON, ["app"], {}, script([], profile)).env.CASCADE_USER_DATA).toBe(profile.CASCADE_USER_DATA);
  });

  it("only a live check that says so uses the real profile, and it is hidden all the same", () => {
    const launch = cascadeLaunch(ELECTRON, ["app"], { env: { CASCADE_USER_DATA: "left over" }, realProfile: true }, script());
    expect(launch.env).not.toHaveProperty("CASCADE_USER_DATA");
    expect(launch.env.CASCADE_TEST_REAL_PROFILE).toBe("1");
    expect(launch.env.CASCADE_TEST_HIDDEN).toBe("1");
    // Nothing else may bring the permission in from the shell.
    expect(cascadeLaunch(ELECTRON, ["app"], { env: { ...profile, CASCADE_TEST_REAL_PROFILE: "1" } }, script()).env).not.toHaveProperty("CASCADE_TEST_REAL_PROFILE");
  });

  it("tells the app which script started it, so the app leaves when the script is gone", () => {
    expect(cascadeLaunch(ELECTRON, ["app"], { env: profile }, script()).env.CASCADE_TEST_PARENT_PID).toBe("777");
    expect(cascadeLaunch(ELECTRON, ["app"], { env: profile, visible: true }, script()).env.CASCADE_TEST_PARENT_PID).toBe("777");
  });

  it("removes ELECTRON_RUN_AS_NODE and leaves the script's own environment object alone", () => {
    const env = { ...profile, ELECTRON_RUN_AS_NODE: "1" };
    const launch = cascadeLaunch(ELECTRON, ["app"], { env }, script());
    expect(launch.env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(env).toEqual({ ...profile, ELECTRON_RUN_AS_NODE: "1" });
  });

  it("gives a packaged Cascade the flag but not Electron's -r, which only the unpackaged Electron reads", () => {
    const launch = cascadeLaunch("C:\\Program Files\\Cascade\\Cascade.exe", [], { env: profile }, script());
    expect(launch.args).toEqual([]);
    expect(launch.env.CASCADE_TEST_HIDDEN).toBe("1");
  });
});

describe("a build made before hidden mode", () => {
  // A build folder left from an earlier day (`_verify-build`) has no hidden mode in it: given the flag it
  // opens a window all the same. The launcher reads the build before it starts it.
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  function build(main: Record<string, string> | null, pkg: object = { name: "b", main: "main/index.js" }): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-launch-test-"));
    made.push(dir);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    if (main) {
      fs.mkdirSync(path.join(dir, "main"));
      for (const [name, text] of Object.entries(main)) fs.writeFileSync(path.join(dir, "main", name), text);
    }
    return dir;
  }

  it("is told from one that has it, wherever the bundler put the code", () => {
    expect(buildKnowsHidden([build({ "index.js": 'const HIDDEN_ENV = "CASCADE_TEST_HIDDEN";' })])).toBe(true);
    expect(buildKnowsHidden(["--force-device-scale-factor=1", build({ "index.js": 'require("./chunk.js")', "chunk.js": 'const HIDDEN_ENV = "CASCADE_TEST_HIDDEN";' })])).toBe(true);
    expect(buildKnowsHidden([build({ "index.js": "new BrowserWindow({ width: 1100 });" })])).toBe(false);
  });

  it("is found from the script's folder when the path is relative", () => {
    const dir = build({ "index.js": "new BrowserWindow({});" });
    expect(buildKnowsHidden([path.basename(dir)], path.dirname(dir))).toBe(false);
  });

  it("nothing is said of what cannot be read: a packaged Cascade, a folder that is not there, a build with no main file", () => {
    expect(buildKnowsHidden([])).toBeNull();
    expect(buildKnowsHidden(["--inspect=9229", "D:\\not\\there"])).toBeNull();
    expect(buildKnowsHidden([build(null)])).toBeNull();
  });

  it("is not started hidden: the script is told to build it again", () => {
    // Should the refusal ever be lost, this build does nothing but leave.
    const stale = build({ "index.js": "process.exit(0);" });
    expect(() => spawnCascade(ELECTRON, [stale], { env: profile, stdio: "ignore" })).toThrow(/before hidden test mode/);
    expect(() => spawnCascade(ELECTRON, [stale], { env: profile, stdio: "ignore" })).toThrow(stale);
  });
});

describe("the start-up failure handler", () => {
  it("is plain CommonJS that needs nothing but Electron and Node", () => {
    const text = fs.readFileSync(HIDDEN_PRELOAD, "utf8");
    const required = [...text.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(required.sort()).toEqual(["electron", "node:fs", "node:path"]);
    expect(path.extname(HIDDEN_PRELOAD)).toBe(".cjs");
    expect(text).toContain("dialog.showErrorBox =");
  });
});
