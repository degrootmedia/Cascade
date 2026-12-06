/**
 * The recorder's eye: one hidden, offscreen window that loads the same stage
 * page the editor frames. It is driven over the DevTools protocol, and sized
 * so that a frame is exactly `width x height` pixels with one spec pixel per
 * frame pixel whatever the display's scale (stage-fit.ts). Each screenshot is
 * taken after the page has applied the requested instant. Not real-time:
 * every frame is seeked, rendered, then captured.
 *
 * One window, reused, and one user at a time (`withStage` queues callers).
 */
import { BrowserWindow, nativeImage } from "electron";
import type { OutputSize } from "../../shared/mograph/output.js";
import { fitStage, frameAction, pngSize } from "./stage-fit.js";
import type { MeasureSample } from "../../shared/mograph/check.js";
import type { RenderQuality } from "../../shared/mograph/post.js";
import type { MographSpec } from "../../shared/mograph/spec.js";

export interface StageLoad {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/** What rendering needs from a stage. Tests supply a fake; the app supplies the hidden window. */
export interface StageDriver {
  /**
   * `output`: the size frames are captured at. Left out, it is the layout's own size.
   * `quality`: "draft" for a quick look (no bloom, half the particles). Left out, everything is drawn.
   */
  load(spec: MographSpec, assetBase: string, output?: OutputSize, quality?: RenderQuality): Promise<StageLoad>;
  seek(ms: number): Promise<void>;
  screenshotPng(): Promise<Buffer>;
  measure(times: number[]): Promise<MeasureSample[]>;
}

export interface StageWindowDeps {
  /** Where the stage page is: a dev-server URL or a built file. */
  stagePage: () => { url: string } | { file: string };
  log?: (line: string) => void;
}

/**
 * The hidden window's own browser session (in memory). Chromium keeps one zoom
 * level per site for a whole session, so in the app's session this window took
 * on whatever zoom the person had set in Cascade, and every frame was cropped.
 * The app attaches the page policy and the media protocol to this session too.
 */
export const STAGE_PARTITION = "mograph-stage";

/**
 * Chromium switches the recorder needs. They cannot be set for one window, so the app sets them
 * for all of its renderers before it is ready (index.ts).
 *
 * disable-partial-raster: Chromium redraws only the part of a tile that changed since the last
 * frame and keeps the rest of the tile from earlier frames. A part redrawn on its own can come out
 * one level off along its edges where a scaled picture lies under it, so one instant of a video
 * came out as different pictures depending on what the stage showed before it (the Metro 2033 live
 * check, 2026-12-06: the title card at 9.25 s, taken again after 9.95 s). With the switch a changed
 * tile is drawn whole, the same way every time, and a frame depends only on the instant it shows.
 */
export const RECORDER_SWITCHES = ["disable-partial-raster"] as const;

const CALL_TIMEOUT_MS = 20_000;
/**
 * Extra waiting time for a seek, per millisecond of video before it, when the
 * spec has particle layers. Measured: two layers at the particle cap take
 * about 0.07 s for each second of video; this allows four times that.
 */
const SIMULATION_ALLOWANCE = 0.3;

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
  /** The video the window is sized for, and the display scale it was sized against. */
  let size = { width: 0, height: 0, density: 0, scale: 0 };
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;

  async function ensure(): Promise<BrowserWindow> {
    if (win && !win.isDestroyed()) return win;
    // The app is closing: a render still queued must not open a new window behind it.
    if (disposed) throw new Error("Cascade is closing, so the Mograph renderer has stopped.");
    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      useContentSize: true,
      frame: false,
      skipTaskbar: true,
      webPreferences: { partition: STAGE_PARTITION, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    size = { width: 0, height: 0, density: 0, scale: 0 };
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

  const call = <T>(w: BrowserWindow, expr: string, what: string, ms = CALL_TIMEOUT_MS): Promise<T> => within(w.webContents.executeJavaScript(expr, true) as Promise<T>, what, ms);
  /** Whether the spec on the stage has particle layers: those are worked out step by step from the start of the video. */
  let simulated = false;

  /**
   * Size the window for the recorded frame. The display's scale is read from
   * the page every time (a display can change while the app is open) and
   * cancelled inside the page, so one spec pixel is one pixel of the frame, or
   * `output.scale` of them at a higher resolution: see stage-fit.ts.
   */
  async function resize(w: BrowserWindow, output: OutputSize): Promise<void> {
    const { width, height, scale: density } = output;
    const fit = fitStage(width, height, await call<number>(w, "window.devicePixelRatio", "reading the display scale"));
    if (size.width === width && size.height === height && size.density === density && size.scale === fit.scale) return;
    w.setContentSize(fit.viewWidth, fit.viewHeight);
    // 0 leaves the device scale as the display has it: only the size is set here.
    await within(w.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: fit.viewWidth, height: fit.viewHeight, deviceScaleFactor: 0, mobile: false }), "sizing the stage");
    await call(w, `window.__mographStage.setZoom(${fit.zoom}, ${density}), true`, "sizing the stage");
    size = { width, height, density, scale: fit.scale };
  }

  const driver = (w: BrowserWindow): StageDriver => ({
    async load(spec, assetBase, output = { width: spec.meta.width, height: spec.meta.height, scale: 1 }, quality = "final") {
      await resize(w, output);
      simulated = spec.elements.some((e) => e.type === "particles");
      // The window is shared: every load says which quality it wants, so a draft never leaks into the next export.
      return call<StageLoad>(w, `(window.__mographStage.setQuality(${JSON.stringify(quality === "draft" ? "draft" : "final")}), window.__mographStage.load(${JSON.stringify(spec)}, ${JSON.stringify(assetBase)}))`, "loading the spec");
    },
    async seek(ms) {
      // Settled, not just seeked: a video clip's frame has to be on the stage before it is captured.
      // A jump far into a long video with particle layers has all of that time to work through first.
      await call(w, `window.__mographStage.seek(${Number(ms)}), window.__mographStage.settle()`, "seeking", CALL_TIMEOUT_MS + (simulated ? Math.max(0, Number(ms)) * SIMULATION_ALLOWANCE : 0));
    },
    async screenshotPng() {
      const r = (await within(w.webContents.debugger.sendCommand("Page.captureScreenshot", { format: "png" }), "capturing a frame")) as { data: string };
      const png = Buffer.from(r.data, "base64");
      // On a scaled display the window covers a little more than the video: cut the frame to size.
      const got = pngSize(png);
      const action = frameAction(got, size.width, size.height);
      if (action === "keep") return png;
      if (action === "refuse") throw new Error(`The Mograph renderer produced a ${got ? `${got.width} x ${got.height}` : "unreadable"} frame for a ${size.width} x ${size.height} video.`);
      return nativeImage.createFromBuffer(png).crop({ x: 0, y: 0, width: size.width, height: size.height }).toPNG();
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
      disposed = true;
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
