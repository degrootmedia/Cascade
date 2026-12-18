/**
 * Loaded by Electron before the app (`electron -r hidden-preload.cjs <app>`) on every hidden launch: see launch.mjs.
 *
 * A build that cannot start (a missing module, an error while the main process loads) makes Electron put an
 * error box on the desktop and wait there. In a hidden run nobody is looking: the reason is written to stderr
 * and to crash.log in the run's profile, and the process ends with code 1 so the script sees it at once.
 *
 * Once the app has loaded it handles its own errors (reportCrash in src/main/index.ts) and this does nothing.
 */
const { app, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

function report(text) {
  const line = `[test-hidden] ${text}`;
  try {
    process.stderr.write(`${line}\n`);
  } catch {
    /* no stderr to write to */
  }
  try {
    // Only into the run's own profile: a folder the script made. Never a folder that is not there yet, and
    // never the person's profile, even when the launch was pointed at it by mistake (the app would refuse it too).
    const dir = process.env.CASCADE_USER_DATA;
    const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    const appData = app.getPath("appData");
    const real = dir && [app.getName(), "cascade-app"].some((name) => same(dir, path.join(appData, name)));
    if (dir && !real && fs.existsSync(dir)) fs.appendFileSync(path.join(dir, "crash.log"), `[${new Date().toISOString()}] ${line}\n`, "utf8");
  } catch {
    /* the report is best-effort */
  }
}

// Electron's own "Error launching app" (no app at that path) and "A JavaScript error occurred in the main process".
dialog.showErrorBox = (title, content) => report(`${title}: ${content}`);
app.focus = () => {};

process.on("uncaughtException", (err) => {
  // Electron's default listener and this one make two. A third is the app's own: it has loaded and takes over.
  if (process.listenerCount("uncaughtException") > 2) return;
  report(`Cascade could not start: ${(err && err.stack) || err}`);
  app.exit(1);
});
