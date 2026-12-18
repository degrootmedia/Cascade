/**
 * Hidden test mode (src/main/test-hidden.ts): a Cascade started by a test or an agent's check never reaches
 * the desktop, and never opens the person's own profile. Electron is replaced by plain objects here; the
 * built app is checked for real by scripts/focus-audit.mjs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as path from "node:path";
import {
  HIDDEN_ENV,
  HIDDEN_SWITCH,
  PARENT_PID_ENV,
  REAL_PROFILE_ENV,
  WINDOW_CALLS_STOPPED,
  chooseProfile,
  dismissedResponse,
  hiddenRequested,
  hiddenWindowOptions,
  installHiddenMode,
  keepHidden,
  processAlive,
  watchParent,
  type HiddenDeps,
} from "../src/main/test-hidden";

afterEach(() => vi.useRealTimers());

describe("asking for hidden test mode", () => {
  it("is off unless the flag or the switch is there", () => {
    expect(hiddenRequested({}, ["electron", "."])).toBe(false);
    expect(hiddenRequested({ [HIDDEN_ENV]: "" }, [])).toBe(false);
    expect(hiddenRequested({ [HIDDEN_ENV]: "0" }, [])).toBe(false);
    expect(hiddenRequested({ [HIDDEN_ENV]: "false" }, [])).toBe(false);
    // A profile of its own does not make a start hidden: a person may run a second profile on screen.
    expect(hiddenRequested({ CASCADE_USER_DATA: "C:/tmp/p", CASCADE_DEBUG_PORT: "9333" }, [])).toBe(false);
  });

  it("is on with CASCADE_TEST_HIDDEN=1 or --test-hidden", () => {
    expect(hiddenRequested({ [HIDDEN_ENV]: "1" }, [])).toBe(true);
    expect(hiddenRequested({ [HIDDEN_ENV]: "true" }, [])).toBe(true);
    expect(hiddenRequested({}, ["electron", HIDDEN_SWITCH, "."])).toBe(true);
  });

  it("uses the names the launcher and the docs use", () => {
    expect([HIDDEN_ENV, HIDDEN_SWITCH, REAL_PROFILE_ENV, PARENT_PID_ENV]).toEqual(["CASCADE_TEST_HIDDEN", "--test-hidden", "CASCADE_TEST_REAL_PROFILE", "CASCADE_TEST_PARENT_PID"]);
  });
});

describe("the profile of a start", () => {
  const real = ["C:\\Users\\chuck\\AppData\\Roaming\\cascade-app", "C:\\Users\\chuck\\AppData\\Roaming\\Electron"];
  const choose = (hidden: boolean, env: Record<string, string>) => {
    const makeTemp = vi.fn(() => "C:\\Temp\\cascade-test-abc");
    return { choice: chooseProfile({ hidden, env, realProfiles: real, makeTemp }), makeTemp };
  };

  it("a normal start is as it was: CASCADE_USER_DATA when set, else Electron's own folder", () => {
    expect(choose(false, {}).choice).toEqual({ dir: null, temporary: false, note: null });
    expect(choose(false, { CASCADE_USER_DATA: "D:\\second" }).choice).toEqual({ dir: "D:\\second", temporary: false, note: null });
    expect(choose(false, {}).makeTemp).not.toHaveBeenCalled();
  });

  it("a hidden start uses the folder the script made", () => {
    const { choice, makeTemp } = choose(true, { CASCADE_USER_DATA: "C:\\Temp\\cascade-ui-1" });
    expect(choice).toEqual({ dir: "C:\\Temp\\cascade-ui-1", temporary: false, note: null });
    expect(makeTemp).not.toHaveBeenCalled();
  });

  it("a hidden start with no folder makes a temporary one, never the person's", () => {
    const { choice } = choose(true, {});
    expect(choice.dir).toBe("C:\\Temp\\cascade-test-abc");
    expect(choice.temporary).toBe(true);
    expect(choice.note).toMatch(/no CASCADE_USER_DATA/);
  });

  it("a hidden start pointed at the person's own profile gets a temporary one instead", () => {
    for (const asked of [real[0], real[0].toUpperCase(), `${real[0]}\\`, real[0].replace(/\\/g, "/"), real[1]]) {
      const { choice } = choose(true, { CASCADE_USER_DATA: asked });
      expect(choice.dir, asked).toBe("C:\\Temp\\cascade-test-abc");
      expect(choice.temporary, asked).toBe(true);
      expect(choice.note, asked).toContain("own profile");
    }
  });

  it.runIf(path.sep === "\\")("a folder inside the real profile is not the real profile", () => {
    expect(choose(true, { CASCADE_USER_DATA: `${real[0]}\\sub` }).choice.temporary).toBe(false);
  });

  it("only a live check that says so by name gets the person's profile hidden", () => {
    const { choice, makeTemp } = choose(true, { [REAL_PROFILE_ENV]: "1" });
    expect(choice.dir).toBeNull();
    expect(choice.temporary).toBe(false);
    expect(choice.note).toContain(REAL_PROFILE_ENV);
    expect(makeTemp).not.toHaveBeenCalled();
    // The name means nothing in a normal start.
    expect(choose(false, { [REAL_PROFILE_ENV]: "1" }).choice).toEqual({ dir: null, temporary: false, note: null });
  });
});

describe("a hidden window's options", () => {
  it("are never shown, never on the taskbar, never throttled; everything else is kept", () => {
    const given = { width: 1100, height: 780, title: "Cascade", show: true, webPreferences: { preload: "p.js", sandbox: true, contextIsolation: true, nodeIntegration: false } };
    const hidden = hiddenWindowOptions(given);
    expect(hidden).toEqual({
      width: 1100,
      height: 780,
      title: "Cascade",
      show: false,
      skipTaskbar: true,
      webPreferences: { preload: "p.js", sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    expect(given.show).toBe(true);
    expect(given.webPreferences).not.toHaveProperty("backgroundThrottling");
  });

  it("work for a window with no webPreferences", () => {
    expect(hiddenWindowOptions({ width: 10 })).toEqual({ width: 10, show: false, skipTaskbar: true, webPreferences: { backgroundThrottling: false } });
  });
});

/** Electron as far as hidden mode touches it, with the real thing's calls recorded. */
function fakeElectron() {
  const real = vi.fn();
  const windowProto: Record<string, unknown> = { hide: () => real("hide"), isVisible: () => false };
  for (const name of [...WINDOW_CALLS_STOPPED, "maximize", "unmaximize", "isMaximized"]) windowProto[name] = () => real(`window.${name}`);
  const lines: string[] = [];
  const deps: HiddenDeps = {
    // A 2560 x 1440 display with a 40 px taskbar.
    workArea: () => ({ x: 0, y: 0, width: 2560, height: 1400 }),
    app: { focus: () => real("app.focus") },
    BrowserWindow: { prototype: windowProto },
    Menu: { prototype: { popup: () => real("menu.popup") } },
    Notification: { prototype: { show: () => real("notification.show") } },
    dialog: {
      showOpenDialog: async () => real("showOpenDialog"),
      showOpenDialogSync: () => real("showOpenDialogSync"),
      showSaveDialog: async () => real("showSaveDialog"),
      showSaveDialogSync: () => real("showSaveDialogSync"),
      showMessageBox: async () => real("showMessageBox"),
      showMessageBoxSync: () => real("showMessageBoxSync"),
      showErrorBox: () => real("showErrorBox"),
      showCertificateTrustDialog: async () => real("showCertificateTrustDialog"),
    },
    shell: { openExternal: async () => real("openExternal"), openPath: async () => real("openPath"), showItemInFolder: () => real("showItemInFolder"), beep: () => real("beep"), trashItem: async () => real("trashItem") },
    log: (line) => lines.push(line),
  };
  return { deps, real, lines };
}

describe("hidden mode, installed", () => {
  it("no window call that shows, focuses, raises or flashes reaches Electron, and each is logged", () => {
    const { deps, real, lines } = fakeElectron();
    installHiddenMode(deps);
    const win = Object.create(deps.BrowserWindow.prototype) as Record<string, (...a: unknown[]) => unknown>;
    for (const name of WINDOW_CALLS_STOPPED) win[name](true);
    deps.app.focus();
    expect(real).not.toHaveBeenCalled();
    for (const name of WINDOW_CALLS_STOPPED) expect(lines).toContain(`window.${name}() kept off the desktop`);
    expect(lines).toContain("app.focus() kept off the desktop");
    // Everything a window is shown, focused or announced with on Windows (maximize has a test of its own below).
    for (const must of ["show", "showInactive", "focus", "moveTop", "minimize", "restore", "flashFrame", "setFullScreen"]) expect(WINDOW_CALLS_STOPPED).toContain(must);
  });

  /** A window with a frame as Windows draws it: 7 px at the sides and bottom, title bar and menu on top. */
  function framedWindow(deps: HiddenDeps, at: { x: number; y: number; width: number; height: number }) {
    let bounds = { ...at };
    const emitted: string[] = [];
    const win = Object.assign(Object.create(deps.BrowserWindow.prototype) as Record<string, (...a: unknown[]) => unknown>, {
      getBounds: () => ({ ...bounds }),
      getContentBounds: () => ({ x: bounds.x + 7, y: bounds.y + 56, width: bounds.width - 14, height: bounds.height - 63 }),
      setBounds: (b: typeof at) => void (bounds = { ...b }),
      emit: (name: string) => emitted.push(name),
    });
    return { win, emitted };
  }

  it("a window asked to be maximized gets a maximized window's size, without being shown", () => {
    // The checks that seed `isMaximized: true` lay the page out for a full display; maximize() itself shows the window.
    const { deps, real, lines } = fakeElectron();
    installHiddenMode(deps);
    const { win, emitted } = framedWindow(deps, { x: 530, y: 230, width: 1500, height: 940 });
    expect(win.isMaximized()).toBe(false);
    win.maximize();
    // The page fills the work area's width; the frame's edges lie outside it, as Windows puts them.
    expect(win.getBounds()).toEqual({ x: -7, y: -7, width: 2574, height: 1414 });
    expect((win.getContentBounds() as { width: number }).width).toBe(2560);
    expect(win.isMaximized()).toBe(true);
    expect(emitted).toEqual(["maximize"]);
    win.maximize();
    expect(emitted).toEqual(["maximize"]);
    expect(lines.some((l) => l.includes("window.maximize()") && l.includes("2574 x 1414"))).toBe(true);

    win.unmaximize();
    expect(win.getBounds()).toEqual({ x: 530, y: 230, width: 1500, height: 940 });
    expect(win.isMaximized()).toBe(false);
    expect(emitted).toEqual(["maximize", "unmaximize"]);
    win.unmaximize();
    expect(emitted).toEqual(["maximize", "unmaximize"]);
    expect(real).not.toHaveBeenCalled();
  });

  it("hiding still works: it is what puts a shown window away", () => {
    const { deps, real } = fakeElectron();
    installHiddenMode(deps);
    (Object.create(deps.BrowserWindow.prototype) as { hide(): void }).hide();
    expect(real).toHaveBeenCalledWith("hide");
  });

  it("file dialogs answer as cancelled, with or without a window, and say what was asked", async () => {
    const { deps, real, lines } = fakeElectron();
    installHiddenMode(deps);
    const win = {};
    expect(await deps.dialog.showOpenDialog(win, { title: "Choose external audio editor", properties: ["openFile"] })).toEqual({ canceled: true, filePaths: [] });
    expect(await deps.dialog.showOpenDialog({ properties: ["openDirectory"] })).toEqual({ canceled: true, filePaths: [] });
    expect(await deps.dialog.showSaveDialog(win, { defaultPath: "C:/out/prices.csv" })).toEqual({ canceled: true, filePath: "" });
    expect(deps.dialog.showOpenDialogSync(win, {})).toBeUndefined();
    expect(deps.dialog.showSaveDialogSync({})).toBeUndefined();
    expect(real).not.toHaveBeenCalled();
    expect(lines[0]).toBe('dialog.showOpenDialog kept off the desktop (title: "Choose external audio editor")');
    expect(lines[2]).toBe('dialog.showSaveDialog kept off the desktop (defaultPath: "C:/out/prices.csv")');
  });

  it("a check that named a folder gets it as the answer to a folder or save dialog, still with nothing shown", async () => {
    const { deps, real, lines } = fakeElectron();
    const folder = path.join("C:", "checks", "out");
    installHiddenMode({ ...deps, dialogFolder: () => folder });
    expect(await deps.dialog.showOpenDialog({}, { title: "Save 3 references to a folder", properties: ["openDirectory", "createDirectory"] })).toEqual({ canceled: false, filePaths: [folder] });
    expect(await deps.dialog.showSaveDialog({}, { defaultPath: "Renamed look.png" })).toEqual({ canceled: false, filePath: path.join(folder, "Renamed look.png") });
    // The offered name only, wherever the app pointed the dialog: the answer never leaves the check's folder.
    expect(await deps.dialog.showSaveDialog({ defaultPath: "D:/elsewhere/Car pass.mp4" })).toEqual({ canceled: false, filePath: path.join(folder, "Car pass.mp4") });
    // A dialog that picks files, or a save with no name offered, is not answered.
    expect(await deps.dialog.showOpenDialog({ properties: ["openFile"] })).toEqual({ canceled: true, filePaths: [] });
    expect(await deps.dialog.showSaveDialog({})).toEqual({ canceled: true, filePath: "" });
    expect(real).not.toHaveBeenCalled();
    expect(lines[0]).toContain("kept off the desktop, answered with the check's folder");
    expect(lines[1]).toContain('defaultPath: "Renamed look.png"');
  });

  it("a message box answers as dismissed, and its words go to the log", async () => {
    const { deps, real, lines } = fakeElectron();
    installHiddenMode(deps);
    // The app's own two boxes: an error with one button, and a question with Cancel.
    expect(await deps.dialog.showMessageBox({}, { type: "error", title: "Couldn't open in external editor", message: "No editor set." })).toEqual({ response: 0, checkboxChecked: false });
    expect(await deps.dialog.showMessageBox({}, { type: "question", message: "This image is too large.", buttons: ["Convert to JPEG", "Cancel"], defaultId: 0, cancelId: 1 })).toEqual({ response: 1, checkboxChecked: false });
    expect(deps.dialog.showMessageBoxSync({ message: "Sure?", buttons: ["Yes", "No"] })).toBe(1);
    deps.dialog.showErrorBox("A JavaScript error occurred in the main process", "TypeError: x");
    expect(real).not.toHaveBeenCalled();
    expect(lines[0]).toContain('title: "Couldn\'t open in external editor", message: "No editor set."');
    expect(lines[1]).toContain("answered 1");
    expect(lines[3]).toBe('dialog.showErrorBox kept off the desktop ("A JavaScript error occurred in the main process": "TypeError: x")');
  });

  it("a dismissed box answers what Electron answers: cancelId, else Cancel or No, else the first button", () => {
    expect(dismissedResponse({ buttons: ["Delete", "Keep"], cancelId: 1 })).toBe(1);
    expect(dismissedResponse({ buttons: ["Delete", "&Cancel"] })).toBe(1);
    expect(dismissedResponse({ buttons: ["Yes", "no "] })).toBe(1);
    expect(dismissedResponse({ buttons: ["OK"] })).toBe(0);
    expect(dismissedResponse({})).toBe(0);
    // A button that only contains the word is not the cancel button.
    expect(dismissedResponse({ buttons: ["Open", "Cancel upload and keep", "Nothing"] })).toBe(0);
  });

  it("no native menu pops up; whoever asked is told it closed", () => {
    const { deps, real, lines } = fakeElectron();
    installHiddenMode(deps);
    const closed = vi.fn();
    const menu = Object.create(deps.Menu.prototype) as { popup(o?: { callback?: () => void }): void };
    menu.popup({ callback: closed });
    menu.popup();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(real).not.toHaveBeenCalled();
    expect(lines).toEqual(["menu.popup() kept off the desktop", "menu.popup() kept off the desktop"]);
  });

  it("nothing is handed to the browser, Explorer or another program, and no notification or beep", async () => {
    const { deps, real, lines } = fakeElectron();
    installHiddenMode(deps);
    await expect(deps.shell.openExternal("https://openart.ai/authorize?x=1")).resolves.toBeUndefined();
    // openPath answers "" for "opened": the caller must not report a failure that did not happen.
    await expect(deps.shell.openPath("D:\\prod\\out")).resolves.toBe("");
    deps.shell.showItemInFolder("D:\\prod\\out\\a.png");
    deps.shell.beep();
    (Object.create(deps.Notification.prototype) as { show(): void }).show();
    expect(real).not.toHaveBeenCalled();
    expect(lines).toEqual([
      'shell.openExternal kept off the desktop ("https://openart.ai/authorize?x=1")',
      'shell.openPath kept off the desktop ("D:\\\\prod\\\\out")',
      'shell.showItemInFolder kept off the desktop ("D:\\\\prod\\\\out\\\\a.png")',
      "notification.show() kept off the desktop",
    ]);
  });

  it("what puts nothing on the desktop is left alone", async () => {
    const { deps, real } = fakeElectron();
    installHiddenMode(deps);
    await deps.shell.trashItem("x");
    expect(real).toHaveBeenCalledWith("trashItem");
  });
});

describe("one window of a hidden run", () => {
  function fakeWindow(offscreen = false) {
    const listeners: Record<string, () => void> = {};
    const real = vi.fn();
    const state = { loading: false, destroyed: false };
    /** The copies asked for and not yet answered: call one to answer it. */
    const copies: (() => void)[] = [];
    const win = {
      hide: vi.fn(),
      on: (event: "show", cb: () => void) => void (listeners[event] = cb),
      webContents: {
        isOffscreen: () => offscreen,
        isLoading: () => state.loading,
        isDestroyed: () => state.destroyed,
        capturePage: vi.fn((_rect: { x: number; y: number; width: number; height: number }) => new Promise<void>((answer) => copies.push(answer))),
        setAudioMuted: vi.fn(),
        beginFrameSubscription: vi.fn(),
        on: (event: string, cb: () => void) => void (listeners[event] = cb),
        openDevTools: () => real("openDevTools"),
        toggleDevTools: () => real("toggleDevTools"),
        inspectElement: () => real("inspectElement"),
      },
    };
    return { win, listeners, real, state, copies };
  }

  it("asks for a draw 20 times a second, so the page's frames never wait on the capture sampler", async () => {
    // Found with scripts/animatic-verify.mjs: with the subscription alone the page got no animation frame for
    // 270 to 330 ms, four times in 90 s (its timers ran on), and reversed playback froze for as long.
    vi.useFakeTimers();
    const { win, state, copies } = fakeWindow();
    const copy = win.webContents.capturePage;
    keepHidden(win, vi.fn(), vi.fn());
    expect(copy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(copy).toHaveBeenCalledTimes(1);
    // One pixel: the draw is what is wanted, not the picture.
    expect(copy).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1, height: 1 });
    copies.shift()!();
    await vi.advanceTimersByTimeAsync(250);
    // Answered each time: one every 50 ms.
    for (let i = 0; i < 5; i++) {
      copies.shift()?.();
      await vi.advanceTimersByTimeAsync(50);
    }
    const answered = copy.mock.calls.length;
    expect(answered).toBeGreaterThanOrEqual(6);

    // Copies that do not come back are not piled up: two wait at most...
    copies.length = 0;
    await vi.advanceTimersByTimeAsync(400);
    expect(copy.mock.calls.length - answered).toBeLessThanOrEqual(3);
    // ...and one that never comes back does not end the asking.
    const stuck = copy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(copy.mock.calls.length).toBeGreaterThan(stuck);

    // Not while a page is loading (there is nothing to copy yet), and never again once the window is gone.
    state.loading = true;
    const loading = copy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(copy.mock.calls.length).toBe(loading);
    state.loading = false;
    state.destroyed = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(copy.mock.calls.length).toBe(loading);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("draws at full rate, makes no sound, and cannot open the inspector's window", () => {
    const { win, real, listeners } = fakeWindow();
    const log = vi.fn();
    keepHidden(win, log, vi.fn());
    expect(win.webContents.beginFrameSubscription).toHaveBeenCalledTimes(1);
    // Found in the built app: a subscription made before the page arrived gave 2 frames a second and a
    // screenshot that never came back. It is renewed whenever a page arrives.
    listeners["did-navigate"]();
    listeners["did-finish-load"]();
    expect(win.webContents.beginFrameSubscription).toHaveBeenCalledTimes(3);
    expect(win.webContents.setAudioMuted).toHaveBeenCalledWith(true);
    win.webContents.openDevTools();
    win.webContents.toggleDevTools();
    win.webContents.inspectElement();
    expect(real).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("an offscreen window (the Mograph recorder) keeps its own clock", () => {
    vi.useFakeTimers();
    const { win, listeners } = fakeWindow(true);
    keepHidden(win, vi.fn(), vi.fn());
    vi.advanceTimersByTime(1000);
    expect(win.webContents.capturePage).not.toHaveBeenCalled();
    expect(win.webContents.beginFrameSubscription).not.toHaveBeenCalled();
    expect(listeners).not.toHaveProperty("did-navigate");
    expect(win.webContents.setAudioMuted).toHaveBeenCalledWith(true);
  });

  it("is hidden again if anything shows it, and that is an error in the log", () => {
    const { win, listeners } = fakeWindow();
    const fail = vi.fn();
    keepHidden(win, vi.fn(), fail);
    expect(win.hide).not.toHaveBeenCalled();
    listeners.show();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(fail).toHaveBeenCalledWith(expect.stringContaining("a window was shown during a hidden test run"));
  });
});

describe("leaving with the script that started it", () => {
  it("stays while the script is there, asks to quit when it is gone, and exits if that is not enough", () => {
    vi.useFakeTimers();
    let there = true;
    const quit = vi.fn();
    const exit = vi.fn();
    const log = vi.fn();
    watchParent({ pid: 4242, alive: () => there, quit, exit, log, everyMs: 2000, graceMs: 3000 });
    vi.advanceTimersByTime(60_000);
    expect(quit).not.toHaveBeenCalled();
    there = false;
    vi.advanceTimersByTime(2000);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("pid 4242"));
    vi.advanceTimersByTime(3000);
    expect(exit).toHaveBeenCalledTimes(1);
    // Once, however long the app takes to go.
    vi.advanceTimersByTime(60_000);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("the watch can be stopped", () => {
    vi.useFakeTimers();
    const quit = vi.fn();
    const stop = watchParent({ pid: 1, alive: () => false, quit, exit: vi.fn(), log: vi.fn() });
    stop();
    vi.advanceTimersByTime(60_000);
    expect(quit).not.toHaveBeenCalled();
  });

  it("knows a process that is there from one that is gone", () => {
    expect(processAlive(process.pid)).toBe(true);
    const gone = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    expect(processAlive(99999, gone("ESRCH"))).toBe(false);
    // There, but owned by someone else: still there.
    expect(processAlive(4, gone("EPERM"))).toBe(true);
  });
});
