/**
 * Hidden test mode, switched on. This is the FIRST thing the main process imports (a test keeps it there):
 * the profile is chosen and the desktop is closed off before any other module of the app has run, so a
 * failure while the rest loads cannot put a message box on the screen either.
 *
 * A normal start does one thing here: it uses `CASCADE_USER_DATA` as its profile when that is set.
 * See test-hidden.ts for what the mode is and why.
 */
import { app, BrowserWindow, Menu, Notification, dialog, screen, shell } from "electron";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DIALOG_FOLDER_ENV, PARENT_PID_ENV, chooseProfile, hiddenRequested, hiddenWindowOptions, installHiddenMode, keepHidden, processAlive, watchParent, type HiddenWindow } from "./test-hidden.js";

/** Whether this Cascade was started hidden, by a test or an agent's check. */
export const TEST_HIDDEN = hiddenRequested(process.env, process.argv);

// index.ts sends console.warn and console.error on to main.log; before it has, these reach stderr only.
const log = (line: string): void => console.warn(`[test-hidden] ${line}`);
const fail = (line: string): void => console.error(`[test-hidden] ${line}`);

if (TEST_HIDDEN) {
  // `screen` is asked only when a window is maximized, which is after the app is ready.
  installHiddenMode({ app, BrowserWindow, Menu, Notification, dialog, shell, workArea: (bounds) => screen.getDisplayMatching(bounds).workArea, log, dialogFolder: () => process.env[DIALOG_FOLDER_ENV]?.trim() || null });
  app.on("browser-window-created", (_e, win) => keepHidden(win as unknown as HiddenWindow, log, fail));
}

const appData = app.getPath("appData");
const profile = chooseProfile({
  hidden: TEST_HIDDEN,
  env: process.env,
  // Electron's own folder for this build, and the folder the installed and the dev Cascade share.
  // Worked out by hand: app.getPath("userData") CREATES the folder it names, and a hidden run must not
  // leave even an empty folder where the person's profile goes (found by scripts/hidden-mode-verify.mjs).
  realProfiles: [path.join(appData, app.getName()), path.join(appData, "cascade-app")],
  // Left in the temp folder afterwards: Chromium still holds files in it while this process can run code.
  makeTemp: () => fs.mkdtempSync(path.join(os.tmpdir(), "cascade-test-")),
});
if (profile.dir) app.setPath("userData", profile.dir);

// Set by scripts/lib/launch.mjs for every Cascade a script starts, shown or not.
const parent = Number(process.env[PARENT_PID_ENV]);
if (Number.isInteger(parent) && parent > 0) {
  watchParent({ pid: parent, alive: (pid) => processAlive(pid), quit: () => app.quit(), exit: () => app.exit(0), log });
}

/** What the log says about this start, once main.log is open. Null for a normal start. */
export const TEST_HIDDEN_NOTE = TEST_HIDDEN ? `hidden test mode: no window is shown, dialogs and menus are logged instead${profile.note ? `; ${profile.note}` : ""}` : null;

/** Every `new BrowserWindow(...)` in the app takes its options through this: unchanged in a normal start. */
export function testWindowOptions<T extends object>(options: T): T {
  return TEST_HIDDEN ? hiddenWindowOptions(options) : options;
}
