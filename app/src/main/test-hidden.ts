/**
 * Hidden test mode: a Cascade started by a test or by an agent's check puts nothing on the desktop.
 *
 * Asked for with `CASCADE_TEST_HIDDEN=1` or the switch `--test-hidden` (scripts/lib/launch.mjs sets the first
 * for every script, unless the person passed `--visible`). In this mode:
 *
 *  - every window is made with `show: false` and stays that way: the calls that would show, focus, raise,
 *    minimize, restore or flash a window do nothing, and a window that still came up is hidden again
 *    (`maximize()` gives the window a maximized window's size, so the page is as large as on screen);
 *  - the window is a real one, so the page lays out and draws as it does on screen (same size, same GPU path).
 *    A window that was never shown gets about two frames a second from Chromium; a frame subscription and a
 *    steady request to draw (see `keepHidden`) keep it at the display's rate without a pause, so animation,
 *    video, drags and Playwright's own "is it still" checks run as they do on screen;
 *  - nothing else reaches the desktop either: dialogs and message boxes answer as if dismissed, native menus do
 *    not pop up, nothing is handed to the browser or to Explorer, no notification, no sound. Each of these is
 *    written to the log instead (`[test-hidden] ...` in main.log and on stderr);
 *  - the profile is never the person's own: see `chooseProfile`;
 *  - the app leaves when the script that started it is gone: see `watchParent`.
 *
 * Everything Electron is handed in, so this file runs under vitest. test-hidden-boot.ts does the wiring.
 */
import * as path from "node:path";

export const HIDDEN_ENV = "CASCADE_TEST_HIDDEN";
export const HIDDEN_SWITCH = "--test-hidden";
/** A live check that needs the person's own sign-ins says so with this; nothing else may use the real profile hidden. */
export const REAL_PROFILE_ENV = "CASCADE_TEST_REAL_PROFILE";
/** The script that started this Cascade. When that process is gone, so is the reason to run. */
export const PARENT_PID_ENV = "CASCADE_TEST_PARENT_PID";
/** A folder of the check's own. In a hidden run, a folder dialog answers with it and a save dialog with the
 *  offered file name inside it, so a check can follow a save to the file. Unset: file dialogs answer as cancelled. */
export const DIALOG_FOLDER_ENV = "CASCADE_TEST_DIALOG_FOLDER";

type Env = Record<string, string | undefined>;

const on = (value: string | undefined): boolean => !!value && value !== "0" && value.toLowerCase() !== "false";

export function hiddenRequested(env: Env, argv: readonly string[]): boolean {
  return on(env[HIDDEN_ENV]) || argv.includes(HIDDEN_SWITCH);
}

/* ---------- the profile ---------- */

export interface ProfileChoice {
  /** The folder to use as userData, or null to leave Electron's own (a normal start). */
  dir: string | null;
  /** Made here for this run, in the temp folder, because the start named no folder of its own. */
  temporary: boolean;
  /** What to say in the log about the choice, when there is something to say. */
  note: string | null;
}

/**
 * Which profile this start uses. A normal start is unchanged: `CASCADE_USER_DATA` when set, else Electron's own.
 * A hidden start never opens the person's profile unless a live check asked for it by name
 * (`CASCADE_TEST_REAL_PROFILE=1`): with no folder given, or with the real one given, it makes a temporary one.
 */
export function chooseProfile(o: { hidden: boolean; env: Env; realProfiles: readonly string[]; makeTemp: () => string }): ProfileChoice {
  const asked = o.env.CASCADE_USER_DATA?.trim() || null;
  if (!o.hidden) return { dir: asked, temporary: false, note: null };
  if (on(o.env[REAL_PROFILE_ENV])) return { dir: asked, temporary: false, note: `the person's own profile, asked for with ${REAL_PROFILE_ENV}` };
  // Windows paths compare without case; a false "same" only costs a temporary folder.
  const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const real = asked !== null && o.realProfiles.some((r) => same(r, asked));
  if (asked && !real) return { dir: asked, temporary: false, note: null };
  const dir = o.makeTemp();
  return { dir, temporary: true, note: real ? `CASCADE_USER_DATA named the person's own profile (${asked}); using ${dir} instead` : `no CASCADE_USER_DATA given; using ${dir}` };
}

/* ---------- windows ---------- */

/** The options of a window that is never shown. `backgroundThrottling: false`: the page must not slow down or report itself hidden. */
export function hiddenWindowOptions<T extends object>(options: T): T {
  const webPreferences = (options as { webPreferences?: object }).webPreferences;
  return { ...options, show: false, skipTaskbar: true, webPreferences: { ...webPreferences, backgroundThrottling: false } };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a window goes to be as large as a maximized one. Windows puts a maximized window's frame edges just
 * outside the display's work area, so the page fills the width; `bounds` and `content` (the window as it is
 * now) say how thick that edge is. A window with no frame gets the work area itself.
 */
export function maximizedBounds(workArea: Rect, bounds: Rect, content: Rect): Rect {
  const edge = Math.max(0, content.x - bounds.x);
  return { x: workArea.x - edge, y: workArea.y - edge, width: workArea.width + 2 * edge, height: workArea.height + 2 * edge };
}

/** Window calls that put a window on the desktop, give it the keyboard, or draw on the taskbar. `maximize` is not here: see `installHiddenMode`. */
export const WINDOW_CALLS_STOPPED = [
  "show",
  "showInactive",
  "focus",
  "moveTop",
  "minimize",
  "restore",
  "setFullScreen",
  "setSimpleFullScreen",
  "setKiosk",
  "setAlwaysOnTop",
  "setSkipTaskbar",
  "flashFrame",
  "setProgressBar",
  "setOverlayIcon",
  "setThumbarButtons",
] as const;

/** A piece of Electron whose functions are replaced here. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Patchable = Record<string, any>;

export interface HiddenDeps {
  app: Patchable;
  BrowserWindow: { prototype: Patchable };
  Menu: { prototype: Patchable };
  Notification: { prototype: Patchable };
  dialog: Patchable;
  shell: Patchable;
  /** The work area (the display less its taskbar) of the display a window at `bounds` is on. */
  workArea(bounds: Rect): Rect;
  /** One line per thing that was kept off the desktop. */
  log(line: string): void;
  /** The folder a check asked file dialogs to answer with (`DIALOG_FOLDER_ENV`), or null: answer as cancelled. */
  dialogFolder?(): string | null;
}

const brief = (value: unknown): string => {
  if (typeof value === "string") return JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}...` : value);
  if (!value || typeof value !== "object") return "";
  const o = value as Record<string, unknown>;
  const said = ["title", "message", "detail", "defaultPath"].filter((k) => typeof o[k] === "string").map((k) => `${k}: ${brief(o[k])}`);
  if (Array.isArray(o.buttons)) said.push(`buttons: ${JSON.stringify(o.buttons)}`);
  return said.join(", ");
};

/** The options of a dialog call: its last argument (the window, when given, comes first). */
const dialogOptions = (args: unknown[]): Record<string, unknown> => {
  const last = args[args.length - 1];
  return last && typeof last === "object" ? (last as Record<string, unknown>) : {};
};

/**
 * What a message box answers when nobody can see it: what Electron answers when a box is dismissed.
 * That is `cancelId`, else the first button called Cancel or No, else the first button.
 */
export function dismissedResponse(options: { buttons?: unknown; cancelId?: unknown }): number {
  if (typeof options.cancelId === "number") return options.cancelId;
  const buttons = Array.isArray(options.buttons) ? options.buttons : [];
  const cancel = buttons.findIndex((b) => typeof b === "string" && /^(cancel|no)$/i.test(b.replace(/&/g, "").trim()));
  return cancel >= 0 ? cancel : 0;
}

/**
 * Turn off everything that reaches the desktop. Called once, before the app makes a window.
 * The windows themselves are handled one by one as they are made: see `keepHidden`.
 */
export function installHiddenMode(e: HiddenDeps): void {
  const stopped = (what: string, about = ""): void => {
    e.log(`${what} kept off the desktop${about ? ` (${about})` : ""}`);
  };

  for (const name of WINDOW_CALLS_STOPPED) {
    e.BrowserWindow.prototype[name] = function (): void {
      stopped(`window.${name}()`);
    };
  }
  e.app.focus = (): void => stopped("app.focus()");

  // maximize() shows a window that is not on screen, so it cannot be let through; doing nothing would leave
  // the page smaller than the one a person sees (the checks that ask for a maximized window lay out for a
  // full display). The window is given a maximized window's size instead, and answers as one.
  const sizeBefore = new WeakMap<object, Rect>();
  const proto = e.BrowserWindow.prototype;
  proto.maximize = function (this: Patchable): void {
    if (sizeBefore.has(this)) return;
    const bounds = this.getBounds() as Rect;
    const to = maximizedBounds(e.workArea(bounds), bounds, this.getContentBounds() as Rect);
    sizeBefore.set(this, bounds);
    this.setBounds(to);
    e.log(`window.maximize(): given a maximized window's size (${to.width} x ${to.height}) and kept off the desktop`);
    this.emit("maximize");
  };
  proto.unmaximize = function (this: Patchable): void {
    const before = sizeBefore.get(this);
    if (!before) return;
    sizeBefore.delete(this);
    this.setBounds(before);
    this.emit("unmaximize");
  };
  proto.isMaximized = function (this: Patchable): boolean {
    return sizeBefore.has(this);
  };

  // A check that has to follow a save through to the file names the folder it wants (`DIALOG_FOLDER_ENV`):
  // a "choose a folder" dialog then answers with that folder, and a save dialog with the offered file name
  // inside it. Still no dialog on the desktop; every other dialog answers as cancelled, as always.
  const answerFolder = (): string | null => e.dialogFolder?.() || null;
  e.dialog.showOpenDialog = async (...args: unknown[]) => {
    const options = dialogOptions(args);
    const folder = answerFolder();
    if (folder && Array.isArray(options.properties) && options.properties.includes("openDirectory")) {
      e.log(`dialog.showOpenDialog kept off the desktop, answered with the check's folder ${brief(folder)}${brief(options) ? ` (${brief(options)})` : ""}`);
      return { canceled: false, filePaths: [folder] };
    }
    stopped("dialog.showOpenDialog", brief(options));
    return { canceled: true, filePaths: [] };
  };
  e.dialog.showOpenDialogSync = (...args: unknown[]) => (stopped("dialog.showOpenDialogSync", brief(dialogOptions(args))), undefined);
  e.dialog.showSaveDialog = async (...args: unknown[]) => {
    const options = dialogOptions(args);
    const folder = answerFolder();
    const offered = typeof options.defaultPath === "string" ? path.basename(options.defaultPath) : "";
    if (folder && offered) {
      const filePath = path.join(folder, offered);
      e.log(`dialog.showSaveDialog kept off the desktop, answered with ${brief(filePath)} (${brief(options)})`);
      return { canceled: false, filePath };
    }
    stopped("dialog.showSaveDialog", brief(options));
    return { canceled: true, filePath: "" };
  };
  e.dialog.showSaveDialogSync = (...args: unknown[]) => (stopped("dialog.showSaveDialogSync", brief(dialogOptions(args))), undefined);
  e.dialog.showMessageBox = async (...args: unknown[]) => {
    const options = dialogOptions(args);
    const response = dismissedResponse(options);
    stopped("dialog.showMessageBox", `${brief(options)}; answered ${response}`);
    return { response, checkboxChecked: false };
  };
  e.dialog.showMessageBoxSync = (...args: unknown[]) => {
    const options = dialogOptions(args);
    const response = dismissedResponse(options);
    stopped("dialog.showMessageBoxSync", `${brief(options)}; answered ${response}`);
    return response;
  };
  e.dialog.showErrorBox = (title: unknown, content: unknown) => stopped("dialog.showErrorBox", `${brief(title)}: ${brief(content)}`);
  e.dialog.showCertificateTrustDialog = async () => stopped("dialog.showCertificateTrustDialog");

  // A native menu is a window of its own, under the pointer. Whoever asked is told it closed.
  e.Menu.prototype.popup = function (options?: { callback?: () => void }): void {
    stopped("menu.popup()");
    options?.callback?.();
  };
  e.Notification.prototype.show = function (): void {
    stopped("notification.show()");
  };

  // These open the browser, Explorer, or whatever program owns a file: each one takes the keyboard.
  e.shell.openExternal = async (url: unknown) => stopped("shell.openExternal", brief(url));
  e.shell.openPath = async (target: unknown) => (stopped("shell.openPath", brief(target)), "");
  e.shell.showItemInFolder = (target: unknown) => stopped("shell.showItemInFolder", brief(target));
  e.shell.beep = (): void => {};
}

const ONE_PIXEL: Rect = { x: 0, y: 0, width: 1, height: 1 };
/** How often a hidden window is asked to draw (see `keepHidden`), how many answers may be outstanding, and when one is given up. */
const DRAW_EVERY_MS = 50;
const DRAWS_WAITING = 2;
const DRAW_GIVEN_UP_MS = 1000;

export interface HiddenWindow {
  hide(): void;
  on(event: "show", listener: () => void): unknown;
  webContents: {
    isOffscreen(): boolean;
    isLoading(): boolean;
    isDestroyed(): boolean;
    capturePage(rect: Rect): Promise<unknown>;
    setAudioMuted(muted: boolean): void;
    beginFrameSubscription(callback: () => void): void;
    on(event: "did-navigate" | "did-finish-load", listener: () => void): unknown;
  } & Patchable;
}

/**
 * One window of a hidden run, as it is made (`browser-window-created`).
 * It gets frames at full rate, makes no sound, cannot open the inspector's window, and is hidden again
 * should anything show it: that is logged as an error, because it is one.
 */
export function keepHidden(win: HiddenWindow, log: (line: string) => void, fail: (line: string) => void): void {
  win.on("show", () => {
    win.hide();
    fail("a window was shown during a hidden test run; it was hidden again. Find what showed it.");
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  // An offscreen window (the Mograph recorder) draws on its own clock already.
  if (!wc.isOffscreen()) {
    // Electron ties a subscription to the page's view as it is at that moment: a window that has loaded
    // nothing yet has none, and a load can bring a new one. So it is asked for again whenever a page arrives
    // (a new subscription replaces the old one). Measured in the built app: 2 frames a second without, 56 with.
    const subscribe = (): void => wc.beginFrameSubscription(() => {});
    subscribe();
    wc.on("did-navigate", subscribe);
    wc.on("did-finish-load", subscribe);
    // The subscription takes its frames through Chromium's screen-capture sampler, and now and then that
    // sampler stops asking for about 300 ms (it does when something that changes like a video changes pace).
    // Nothing else draws a window that is not shown, so the page got no animation frame for as long, while
    // its timers ran on: reversed playback in the animatic froze (four stalls of 270 to 330 ms in 90 s of
    // scripts/animatic-verify.mjs; none with this). A copy of one pixel asks for a draw whatever the sampler
    // thinks. On its own it is not enough: the page goes back to a frame a second, and screenshots wait.
    let waiting = 0;
    const draw = setInterval(() => {
      if (wc.isDestroyed()) return clearInterval(draw);
      if (waiting >= DRAWS_WAITING || wc.isLoading()) return;
      waiting++;
      let answered = false;
      const done = (): void => {
        if (!answered) waiting--;
        answered = true;
      };
      wc.capturePage(ONE_PIXEL).then(done, done);
      // A copy that never comes back must not end the asking.
      setTimeout(done, DRAW_GIVEN_UP_MS).unref?.();
    }, DRAW_EVERY_MS);
    draw.unref?.();
  }
  for (const name of ["openDevTools", "toggleDevTools", "inspectElement"]) {
    wc[name] = (): void => log(`webContents.${name}() kept off the desktop`);
  }
}

/* ---------- leaving with the script ---------- */

/**
 * Leave when the script that started this Cascade is gone (killed, timed out, crashed): a hidden app nobody
 * can see must not stay behind. `quit` is asked first; `exit` follows if the app is still there after `grace` ms.
 * Gives the function that stops the watch.
 */
export function watchParent(o: { pid: number; alive(pid: number): boolean; quit(): void; exit(): void; log(line: string): void; everyMs?: number; graceMs?: number }): () => void {
  let leaving = false;
  const timer = setInterval(() => {
    if (leaving || o.alive(o.pid)) return;
    leaving = true;
    clearInterval(timer);
    o.log(`the script that started this Cascade (pid ${o.pid}) is gone; leaving`);
    setTimeout(() => o.exit(), o.graceMs ?? 3000).unref?.();
    o.quit();
  }, o.everyMs ?? 2000);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Whether a process is still there. Signal 0 asks without sending anything; EPERM means "there, but not ours". */
export function processAlive(pid: number, kill: (pid: number, signal: 0) => unknown = process.kill.bind(process)): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
