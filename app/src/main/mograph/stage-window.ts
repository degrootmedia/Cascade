/**
 * The recorder's eye: one hidden, offscreen window that loads the same stage
 * page the editor frames. It is driven over the DevTools protocol so a frame
 * is exactly `width x height` pixels whatever the display's scale, and each
 * screenshot is taken after the page has applied the requested instant. Not
 * real-time: every frame is seeked, rendered, then captured.
 *
 * One window, reused, and one user at a time (`withStage` queues callers).
 */
import { BrowserWindow } from "electron";
import type { MeasureSample } from "../../shared/mograph/check.js";
import type { MographSpec } from "../../shared/mograph/spec.js";

export interface StageLoad {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/** What rendering needs from a stage. Tests supply a fake; the app supplies the hidden window. */
export interface StageDriver {
  load(spec: MographSpec, assetBase: string): Promise<StageLoad>;
  seek(ms: number): Promise<void>;
  screenshotPng(): Promise<Buffer>;
  measure(times: number[]): Promise<MeasureSample[]>;
}

export interface StageWindowDeps {
  /** Where the stage page is: a dev-server URL or a built file. */
  stagePage: () => { url: string } | { file: string };
  log?: (line: string) => void;
}

const CALL_TIMEOUT_MS = 20_000;

function within<T>(p: Promise<T>, what: string, ms = CALL_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The Mograph renderer did not answer (${what}).`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createStageWindow(deps: StageWindowDeps): { withStage<T>(fn: (stage: StageDriver) => Promise<T>): Promise<T>; dispose(): void } {
  let win: BrowserWindow | null = null;
  let size = { width: 0, height: 0 };
  let queue: Promise<unknown> = Promise.resolve();

  async function ensure(): Promise<BrowserWindow> {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      useContentSize: true,
      frame: false,
      skipTaskbar: true,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    size = { width: 0, height: 0 };
    const wc = win.webContents;
    // The stage page never navigates and never opens anything.
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.on("console-message", (_e, level, message) => {
      if (level >= 2) deps.log?.(`[mograph-stage] ${message}`);
    });
    const page = deps.stagePage();
    await within("url" in page ? win.loadURL(page.url) : win.loadFile(page.file), "loading the stage page");
    wc.debugger.attach("1.3");
    return win;
  }

  async function resize(w: BrowserWindow, width: number, height: number): Promise<void> {
    if (size.width === width && size.height === height) return;
    w.setContentSize(width, height);
    await within(w.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }), "sizing the stage");
    size = { width, height };
  }

  const call = <T>(w: BrowserWindow, expr: string, what: string): Promise<T> => within(w.webContents.executeJavaScript(expr, true) as Promise<T>, what);

  const driver = (w: BrowserWindow): StageDriver => ({
    async load(spec, assetBase) {
      await resize(w, spec.meta.width, spec.meta.height);
      return call<StageLoad>(w, `window.__mographStage.load(${JSON.stringify(spec)}, ${JSON.stringify(assetBase)})`, "loading the spec");
    },
    async seek(ms) {
      await call(w, `window.__mographStage.seek(${Number(ms)}), true`, "seeking");
    },
    async screenshotPng() {
      const r = (await within(w.webContents.debugger.sendCommand("Page.captureScreenshot", { format: "png" }), "capturing a frame")) as { data: string };
      return Buffer.from(r.data, "base64");
    },
    measure(times) {
      return call<MeasureSample[]>(w, `window.__mographStage.measure(${JSON.stringify(times)})`, "measuring");
    },
  });

  return {
    withStage(fn) {
      const run = queue.then(async () => {
        try {
          return await fn(driver(await ensure()));
        } catch (e) {
          // A stuck or crashed stage is thrown away so the next user gets a fresh one.
          try {
            win?.destroy();
          } catch {
            /* already gone */
          }
          win = null;
          throw e;
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
    dispose() {
      try {
        if (win && !win.isDestroyed()) {
          if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
          win.destroy();
        }
      } catch {
        /* closing anyway */
      }
      win = null;
    },
  };
}
