/**
 * Mograph Suite: main-process wiring. Everything the surface needs from
 * the rest of the app comes in through `MographHostDeps` (the provider layer,
 * the approval prompt, ffmpeg), and the only things it gives back are its own
 * IPC handlers and its hooks (reset agents, serve its media, a production
 * gone, dispose).
 *
 * Each video belongs to a production (`deps.productions` says where its folder
 * is); it never reads or writes chats, sessions, production documents or the
 * node graph.
 */
import { BrowserWindow, dialog, nativeImage, session as electronSession, shell } from "electron";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentTool, ApprovalDecision, ApprovalRequest, SkillMeta } from "@core";
import { staysOnApprovedSite } from "../../shared/mograph/capture-rules.js";
import { assetPortrait } from "../../shared/mograph/elements.js";
import { inspectLottie, MAX_LOTTIE_BYTES } from "../../shared/mograph/lottie-file.js";
import { usesAsset } from "../../shared/mograph/ops.js";
import type { RenderQuality } from "../../shared/mograph/post.js";
import { validateSpec, type MographSpec } from "../../shared/mograph/spec.js";
import { needsStoryboard, type MographStoryboard, type StoryboardApproval } from "../../shared/mograph/storyboard.js";
import type { MographAsset, MographAssetSource, MographEvent, MographExport, MographMeta, MographProjectView, MographSaveResult, ProductionMediaItem, TtsStatus, VoiceoverOutcome } from "../../shared/mograph/types.js";
import type { McpToolSet } from "../mcp-tools.js";
import type { TaggableRef } from "../reference-tags.js";
import type { ProductionBrand } from "../../shared/look.js";
import { imagePixelSize } from "../providers/image-size.js";
import { buildStillArgs, convertClip, isVideoFile, VIDEO_EXTENSIONS } from "./clip-import.js";
import { createImageMaker, type ArtHost } from "./image-maker.js";
import { isModelFile, loadModelFile, MODEL_EXTENSIONS } from "./model-import.js";
import { captureFrame, clipSound, EXPORT_DIR_PREFIX, exportVideo, renderCheck, sweepStaleExportDirs } from "./render.js";
import { createMographSessions, REFINE_HOLDS, storyboardEvent, surfaceSkill, type Model3dLink } from "./session.js";
import type { RefineEvent } from "../../shared/refine/types.js";
import type { RefineBackend } from "../refine/backend.js";
import { createMographRefineBackend, openSetupEvent } from "../refine/backends/mograph.js";
import { createStageWindow } from "./stage-window.js";
import * as store from "./store.js";
import { svgSize } from "./svg-size.js";
import { createTaggedImport } from "./tagged.js";
import { createBringFile, listProductionFiles, type ImageResult } from "./production-files.js";
import { generateVoiceover, listVoices } from "./voiceover.js";
import { requestWords, type TrackSuiteJob } from "../suite-jobs.js";

type Handle = (channel: string, listener: (event: unknown, ...args: any[]) => unknown) => void;

export interface MographHostDeps {
  handle: Handle;
  /** A production's name and folder, or null when it is gone: every file of its videos goes in that folder. */
  productions: store.ProductionLookup;
  on: Handle;
  /** Send to the app window (never throws). */
  send(channel: string, payload: unknown): void;
  mainWindow(): BrowserWindow | null;
  provider(): { id: string; apiKey: string | null; model: string; baseUrl: string; helperModel: string; maxIterations: number; promptCache?: { ttl: "1h" | "5m" } | false; compactAtTokens?: number };
  modelHasVision(model: string): boolean;
  /** The model's listed prices in USD per million tokens, when the provider lists them. */
  modelRates(model: string): { input: number | null; output: number } | null;
  /** `signal`: the project's Stop for the request that asks; once it stops, this approval is denied (no other one). */
  requestApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
  /** The tools of the MCP servers the user lets the assistant use (Settings > MCP servers > "Mograph Suite"). */
  mcpTools(): McpToolSet;
  missingKeyMessage(): string;
  /** The folder holding the bundled mograph skill (a folder skill: SKILL.md + references) and the motion skills. */
  skillDir(): string;
  loadSkillBody(dir: string): string | null;
  loadSkills(dir: string): SkillMeta[];
  makeReadSkillTool(dir: string): AgentTool;
  stagePage(): { url: string } | { file: string };
  resolveFfmpeg(): Promise<string | null>;
  runFfmpeg(bin: string, argv: string[], emit?: (line: string) => void, opts?: { isCancelled?: () => boolean }): Promise<void>;
  probeDurationSec(bin: string, abs: string): Promise<number | null>;
  captureScreenPng(): Promise<Buffer>;
  /** The art generator the rest of Cascade uses (images only). */
  art: ArtHost;
  getTtsKey(): string | null;
  setTtsKey(key: string | null): void;
  log(line: string): void;
  /** Enter a request or an export in the production's Generations, until it ends (suite-jobs.ts). */
  track?: TrackSuiteJob;
  /** 3D Suite, once it is registered (it is after this): the agent's model3d_make and mograph_add_model. */
  model3d?(): Model3dLink | null;
  /** A production's references, for the `@[Name]` tags of a message (none when the production is gone). */
  references?(productionId: string): TaggableRef[];
  /** A production's brand (Design's palette, font and styles), for "Use production brand"; null when it has none. */
  brand?(productionId: string): ProductionBrand | null;
  /** Image Suite's results in a production, newest first, for the Assets tab's "From this production". */
  imageResults?(productionId: string): ImageResult[];
  /** "Use in storyboard": the export file becomes the shot's clip (a reference video piped to its output); the
   *  production is saved and every window told. The shot's number and the reference's name. */
  pipeToShot?(productionId: string, shotId: string, file: string, name: string): { shot: string; reference: string };
  /** Tell the page about the refinement loops (the agent's "open the loop's setup" tool). Absent: no such tool. */
  refineEvent?(e: RefineEvent): void;
}

const MAX_ASSET_BYTES = 30 * 1024 * 1024;
const TTS_HINT = (key: string | null): TtsStatus => ({ hasKey: !!key, keyHint: key ? key.slice(-4) : null });

function sizeOfFile(abs: string): { width: number; height: number } | null {
  try {
    const fd = fs.openSync(abs, "r");
    try {
      const head = Buffer.alloc(256 * 1024);
      const n = fs.readSync(fd, head, 0, head.length, 0);
      return /\.svg$/i.test(abs) ? svgSize(head.toString("utf8", 0, n)) : imagePixelSize(head.subarray(0, n));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

const friendly = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return /abort/i.test(m) ? "Stopped." : `Mograph Suite ran into a problem: ${m}`;
};

export interface MographHost {
  resetAgents(): void;
  assistantBusy(): boolean;
  mediaFolderForHost(host: string): string | null;
  addModelFile(id: string, file: string): Promise<string>;
  /** The production a video belongs to, or null. */
  productionOf(id: string): string | null;
  /** A production was archived or deleted: its videos stop what they are doing and their documents go with it. */
  productionRemoved(productionId: string, mode: "archive" | "delete"): void;
  /** The refinement loop's backend for these videos (refine/backends/mograph.ts). */
  refineBackend: RefineBackend;
  dispose(): void;
}

export function registerMograph(deps: MographHostDeps): MographHost {
  store.setProductions(deps.productions);
  const stage = createStageWindow({ stagePage: deps.stagePage, log: deps.log });
  const emit = (projectId: string, event: MographEvent): void => {
    deps.send("mograph:event", { projectId, event });
    // A request just ended: the video's folder may take its new name now (the assistant may have renamed it).
    if (event.type === "busy" && !event.busy) tidyFolder(projectId);
  };
  const assetsOf = (id: string): MographAsset[] => store.listAssets(id, sizeOfFile);
  const images = createImageMaker(deps.art, { landed: (id) => emit(id, { type: "assets", assets: assetsOf(id) }), log: deps.log });
  const exporting = new Map<string, { cancelled: boolean }>();
  /** Projects that files are being added to (converting a video takes a while). */
  const importing = new Set<string>();
  /** Other work that writes into a video's folder while it runs (a voiceover, a frame), by video. */
  const writing = new Map<string, number>();
  let closing = false;

  /** Run `fn` with the video's folder held: it is not renamed meanwhile. */
  async function holding<T>(id: string, fn: () => Promise<T>): Promise<T> {
    writing.set(id, (writing.get(id) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const n = (writing.get(id) ?? 1) - 1;
      if (n > 0) writing.set(id, n);
      else writing.delete(id);
    }
  }
  /** Nothing of the app reads or writes the video's folder right now. */
  const folderIdle = (id: string): boolean => !sessions.isBusy(id) && !exporting.has(id) && !importing.has(id) && !images.isMaking(id) && !writing.has(id);
  /** Give the video's folder its title's name when nothing uses it (a refusal from Windows is left for next time). */
  function tidyFolder(id: string): void {
    try {
      if (folderIdle(id)) store.syncFolder(id);
    } catch (e) {
      deps.log(`[mograph] could not rename the folder of ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Run `fn` with a temporary folder that is gone afterwards. */
  async function inTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), EXPORT_DIR_PREFIX));
    try {
      return await fn(dir);
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function ffmpegOr(what: string): Promise<string> {
    const bin = await deps.resolveFfmpeg();
    if (!bin) throw new Error(`ffmpeg was not found, so ${what}.`);
    return bin;
  }

  /** A picture of an asset that is drawn rather than decoded (an SVG, a 3D model, a Lottie animation), from the recorder's own stage. */
  function portraitOf(id: string, asset: MographAsset, atMs = 0): Promise<Buffer> {
    return stage.withStage((s) => captureFrame(s, assetPortrait(asset), store.assetBaseFor(id), atMs));
  }

  /** The moment of a Lottie animation that shows what it is: most begin on an empty frame. */
  const lottieLook = (asset: MographAsset): number => Math.round((asset.durationMs ?? 0) * 0.6);

  /** A Lottie animation file (JSON). Checked before it is kept: only what the player can show, and nothing it would fetch. */
  async function addLottie(id: string, file: string): Promise<void> {
    if (fs.statSync(file).size > MAX_LOTTIE_BYTES) throw new Error(`${path.basename(file)} is larger than ${MAX_LOTTIE_BYTES / (1024 * 1024)} MB.`);
    const bytes = await fs.promises.readFile(file);
    let data: unknown;
    try {
      data = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error(`${path.basename(file)} is not a Lottie animation (it is not valid JSON).`);
    }
    const info = inspectLottie(data);
    if (!info.ok) throw new Error(`${path.basename(file)}: ${info.error}`);
    const rel = await store.addImported(id, path.basename(file), ".lottie.json", { bytes }, { width: info.width, height: info.height, durationMs: info.durationMs });
    try {
      const asset = assetsOf(id).find((a) => a.rel === rel)!;
      store.writeThumb(id, rel, await portraitOf(id, asset, lottieLook(asset)));
    } catch (e) {
      // An animation that cannot be drawn is of no use in the project.
      store.deleteAsset(id, rel);
      throw e;
    }
  }

  async function addModel(id: string, file: string, fromRef?: MographAssetSource): Promise<string> {
    const { glb, info } = await loadModelFile(file);
    const rel = await store.addImported(id, fromRef ? fromRef.name : path.basename(file), ".glb", { bytes: glb }, fromRef ? { ...info, fromRef } : info);
    try {
      store.writeThumb(id, rel, await portraitOf(id, assetsOf(id).find((a) => a.rel === rel)!));
    } catch (e) {
      // A model that cannot be drawn is of no use in the project.
      store.deleteAsset(id, rel);
      throw e;
    }
    return rel;
  }

  /** Copy images into the project, and convert videos and 3D models for it, one after the other. */
  async function addFiles(id: string, files: string[]): Promise<MographAsset[]> {
    store.loadProject(id); // a missing project fails here, before anything starts
    if (importing.has(id)) throw new Error("A clip is still being added to this video. Try again when it is done.");
    // Dragged out of a web page, a file exists only in the page.
    if (files.some((f) => !path.isAbsolute(f))) throw new Error("This file is not on your disk yet. Save it first, then add it.");
    importing.add(id);
    try {
      for (const file of files) {
        if (isModelFile(file)) {
          emit(id, { type: "importing", name: path.basename(file) });
          await addModel(id, file);
          continue;
        }
        if (/\.json$/i.test(file)) {
          emit(id, { type: "importing", name: path.basename(file) });
          await addLottie(id, file);
          continue;
        }
        if (!isVideoFile(file)) {
          if (fs.statSync(file).size > MAX_ASSET_BYTES) throw new Error(`${path.basename(file)} is larger than 30 MB.`);
          store.importAssetFile(id, file);
          continue;
        }
        emit(id, { type: "importing", name: path.basename(file) });
        const bin = await ffmpegOr("the video cannot be added");
        await inTempDir(async (dir) => {
          const out = path.join(dir, "clip.mp4");
          const info = await convertClip(bin, file, out, () => closing);
          await store.addImported(id, path.basename(file), ".mp4", { abs: out }, info);
        });
      }
    } finally {
      importing.delete(id);
      emit(id, { type: "importing", name: null });
      emit(id, { type: "assets", assets: assetsOf(id) });
    }
    return assetsOf(id);
  }

  /**
   * A model of 3D Suite's gallery into a video (its "Add to Mograph video", and the agent's model3d_make and
   * mograph_add_model): the same import as a drop on the Assets tab (checked, packed into one .glb, its picture drawn
   * with three.js); an open Mograph Suite hears of it as of a drop. The new asset's path.
   */
  async function addModelFile(id: string, file: string): Promise<string> {
    if (!isModelFile(file)) throw new Error("Only a .glb or .gltf model can be added.");
    const before = new Set(assetsOf(id).map((a) => a.rel));
    await addFiles(id, [file]);
    const added = assetsOf(id).find((a) => a.kind === "model" && !before.has(a.rel));
    if (!added) throw new Error(`${path.basename(file)} was not added to the video.`);
    return added.rel;
  }

  /**
   * A file another program saved in the project's working folder (a model Blender exported), added the way a
   * drag-in adds it. Nothing outside that folder: the assistant reads no other file of the user's. Returns the assets
   * it added.
   */
  async function importWorkFile(id: string, file: string): Promise<MographAsset[]> {
    const abs = store.workFile(id, file);
    const before = new Set(assetsOf(id).map((a) => a.rel));
    await addFiles(id, [abs]);
    return assetsOf(id).filter((a) => !before.has(a.rel));
  }

  /**
   * A production's file in a video's assets, once per file (production-files.ts): a reference a message tags, or a
   * file dragged in from the Assets tab's "From this production". A video is converted and a model imported as a drop
   * does it, with the "importing" line showing meanwhile.
   */
  const bringFile = createBringFile({
    assets: assetsOf,
    importVideo: async (id, name, file, fromRef) => {
      emit(id, { type: "importing", name });
      try {
        const bin = await ffmpegOr("the video cannot be added");
        return await inTempDir(async (dir) => {
          const out = path.join(dir, "clip.mp4");
          const info = await convertClip(bin, file, out, () => closing);
          return store.addImported(id, name, ".mp4", { abs: out }, { ...info, fromRef });
        });
      } finally {
        emit(id, { type: "importing", name: null });
      }
    },
    importModel: async (id, name, file, fromRef) => {
      emit(id, { type: "importing", name });
      try {
        return await addModel(id, file, fromRef);
      } finally {
        emit(id, { type: "importing", name: null });
      }
    },
  });

  /** The production references a message tags, brought into the video's assets before the agent hears of them. */
  const bringTagged = createTaggedImport({
    references: (productionId) => deps.references?.(productionId) ?? [],
    assets: assetsOf,
    bringFile,
    emit,
    log: deps.log,
  });

  /** The production's files a video can use: its references, 3D Suite's models, Image Suite's pictures (the newest,
   *  for the Assets tab's list; all of them, to find one by its key). */
  const productionFiles = (productionId: string, imageLimit?: number) =>
    listProductionFiles(
      {
        folder: (pid) => deps.productions(pid)?.folder ?? null,
        references: (pid) => deps.references?.(pid) ?? [],
        models: (pid) => deps.model3d?.()?.models(pid) ?? [],
        modelFile: (pid, name) => deps.model3d?.()?.fileInWork(pid, name) ?? null,
        imageResults: (pid) => deps.imageResults?.(pid) ?? [],
      },
      productionId,
      imageLimit
    );

  // Frame folders from an export that was cut short by a quit or a crash.
  void sweepStaleExportDirs().catch(() => undefined);

  const view = (p: store.MographProject): MographProjectView => ({
    id: p.id,
    title: p.title,
    updatedAt: p.updatedAt,
    rev: p.rev,
    spec: p.spec,
    versions: store.versionMetas(p),
    display: p.display,
    costs: p.costs,
    exports: p.exports,
    assets: assetsOf(p.id),
    assetBase: store.assetBaseFor(p.id),
    busy: sessions.isBusy(p.id),
    progress: sessions.progress(p.id),
    storyboard: p.storyboard ?? null,
    storyboardNeeded: needsStoryboard(p),
    useBrand: !p.brandOff,
  });

  /** An edit that makes the project a video of the artist's own (or a revert) means it no longer needs a storyboard: say so. */
  const boardNeedChanged = (needed: boolean, p: store.MographProject): void => {
    if (needsStoryboard(p) !== needed) emit(p.id, storyboardEvent(p));
  };

  /** Shrink a stage screenshot to what a vision model needs to judge layout. */
  const forModel = (png: Buffer): string => {
    const img = nativeImage.createFromBuffer(png);
    const { width } = img.getSize();
    const small = width > 768 ? img.resize({ width: 768, quality: "good" }) : img;
    return `data:image/jpeg;base64,${small.toJPEG(80).toString("base64")}`;
  };

  /** A private, throwaway browser: no logins, no storage kept, nothing it asks for is granted. */
  async function captureUrl(projectId: string, a: { url: string; width: number; height: number; name: string; waitMs: number; fullPage: boolean }): Promise<MographAsset> {
    const ses = electronSession.fromPartition("mograph-capture");
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    // One listener for the life of the app, not one more per capture.
    if (ses.listenerCount("will-download") === 0) ses.on("will-download", (e) => e.preventDefault());
    const win = new BrowserWindow({ show: false, width: a.width, height: a.height, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, session: ses } });
    /** Nothing in a capture may wait forever: a page that hangs would leave the project busy. */
    const within = <T>(ms: number, what: string, p: Promise<T>): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      return Promise.race([
        p,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(what)), ms);
        }),
      ]).finally(() => clearTimeout(timer));
    };
    // The user approved one address. The page may move within that site, not to another one.
    const left = { url: null as string | null };
    const guard = (e: { preventDefault(): void }, url: string): void => {
      if (staysOnApprovedSite(a.url, url)) return;
      left.url = url;
      e.preventDefault();
    };
    const stopIfLeft = (): void => {
      if (!left.url) return;
      let host = "another address";
      try {
        host = new URL(left.url).host;
      } catch {
        /* keep the general wording */
      }
      throw new Error(`The page sent the capture to another site (${host}), which is not the one that was approved. If that is the page wanted, capture its address directly.`);
    };
    try {
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.setAudioMuted(true);
      win.webContents.on("will-redirect", guard);
      win.webContents.on("will-navigate", guard);
      try {
        await within(45_000, "The page took more than 45 seconds to load.", win.loadURL(a.url));
      } catch (e) {
        stopIfLeft(); // a blocked redirect ends the load with an error of its own; say the real reason
        throw e;
      }
      stopIfLeft();
      const dbg = win.webContents.debugger;
      dbg.attach("1.3");
      const send = <T>(method: string, params?: Record<string, unknown>): Promise<T> => within(30_000, "The page stopped responding while it was being captured.", dbg.sendCommand(method, params) as Promise<T>);
      await send("Emulation.setDeviceMetricsOverride", { width: a.width, height: a.height, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, a.waitMs));
      stopIfLeft();
      let clip: { x: number; y: number; width: number; height: number; scale: number } | undefined;
      if (a.fullPage) {
        const m = await send<{ cssContentSize?: { width: number; height: number } }>("Page.getLayoutMetrics");
        const h = Math.min(Math.ceil(m.cssContentSize?.height ?? a.height), 12_000);
        clip = { x: 0, y: 0, width: a.width, height: Math.max(a.height, h), scale: 1 };
      }
      const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png", ...(clip ? { clip, captureBeyondViewport: true } : {}) });
      const rel = store.writeAsset(projectId, a.name, Buffer.from(shot.data, "base64"));
      const asset = assetsOf(projectId).find((x) => x.rel === rel);
      if (!asset) throw new Error("The screenshot could not be saved.");
      return asset;
    } finally {
      try {
        win.destroy();
      } catch {
        /* already gone */
      }
      void ses.clearStorageData().catch(() => undefined);
    }
  }

  async function captureScreen(projectId: string, name: string): Promise<MographAsset> {
    const rel = store.writeAsset(projectId, name, await deps.captureScreenPng());
    const asset = assetsOf(projectId).find((x) => x.rel === rel);
    if (!asset) throw new Error("The screenshot could not be saved.");
    return asset;
  }

  const sessions = createMographSessions({
    provider: deps.provider,
    modelHasVision: deps.modelHasVision,
    modelRates: deps.modelRates,
    requestApproval: deps.requestApproval,
    mcpTools: deps.mcpTools,
    importFile: importWorkFile,
    tagged: bringTagged,
    brand: deps.brand,
    emit,
    skill: () => surfaceSkill(deps.skillDir(), deps),
    listAssets: assetsOf,
    renderCheck: (projectId, spec, wantImages) =>
      stage.withStage(async (s) => {
        const r = await renderCheck(s, spec, store.assetBaseFor(projectId), wantImages);
        return { report: r.report, images: r.shots.map(forModel) };
      }),
    captureUrl,
    captureScreen,
    art: {
      status: () => ({ name: deps.art.active().displayName, ready: deps.art.active().isAvailable() }),
      generate: images.make,
    },
    viewAsset: async (projectId, rel, atMs, longEdge = 1568) => {
      const abs = store.assetAbs(projectId, rel);
      const asset = assetsOf(projectId).find((a) => a.rel === rel);
      if (!abs || !asset) return null;
      // (Electron's own decoder reads PNG and JPEG only.)
      if (asset.kind === "model" || asset.kind === "lottie" || /\.(svg|webp)$/i.test(rel)) {
        const png = await portraitOf(projectId, asset, asset.kind === "lottie" ? (atMs > 0 ? atMs : lottieLook(asset)) : 0);
        const drawn = nativeImage.createFromBuffer(png).getSize();
        return { dataUrl: `data:image/png;base64,${png.toString("base64")}`, scale: asset.width ? drawn.width / asset.width : 1 };
      }
      const img =
        asset.kind !== "video"
          ? nativeImage.createFromPath(abs)
          : await inTempDir(async (dir) => {
              const still = path.join(dir, "still.png");
              await deps.runFfmpeg(await ffmpegOr("the video cannot be looked at"), buildStillArgs(abs, atMs, still));
              return nativeImage.createFromBuffer(await fs.promises.readFile(still));
            });
      const { width, height } = img.getSize();
      if (!width || !height) return null;
      // 1568 px is enough to read an interface, and small enough to send.
      const scale = Math.min(1, longEdge / Math.max(width, height));
      const shown = scale < 1 ? img.resize({ width: Math.round(width * scale), quality: "best" }) : img;
      return { dataUrl: `data:image/png;base64,${shown.toPNG().toString("base64")}`, scale };
    },
    missingKeyMessage: deps.missingKeyMessage,
    friendlyError: friendly,
    log: deps.log,
    ...(deps.model3d ? { model3d: deps.model3d, addModelFile } : {}),
    // The agent opens the refinement loop's setup, filled in; starting one stays the user's click.
    ...(deps.refineEvent ? { openRefinement: (projectId: string, o: { brief: string; maxPasses?: number }) => deps.refineEvent!(openSetupEvent(store.loadProject(projectId), o)) } : {}),
  });

  /** Why a video is busy, in words: a refinement loop holds it, or else `words`. */
  const busyWords = (id: string, words: string): string => (sessions.held(id) ? REFINE_HOLDS : words);

  const refineBackend = createMographRefineBackend({
    withStage: (fn) => stage.withStage(fn),
    decodePng: (png) => {
      const img = nativeImage.createFromBuffer(png);
      const { width, height } = img.getSize();
      // Electron's raw bitmap is BGRA: turned into RGBA for the frame measurements.
      const rgba = Buffer.from(img.toBitmap());
      for (let i = 0; i + 3 < rgba.length; i += 4) {
        const b = rgba[i];
        rgba[i] = rgba[i + 2];
        rgba[i + 2] = b;
      }
      return { width, height, rgba };
    },
    // The judge and the panel see a smaller JPEG of each frame.
    picture: (png) => {
      const img = nativeImage.createFromBuffer(png);
      const small = img.getSize().width > 960 ? img.resize({ width: 960, quality: "good" }) : img;
      return { bytes: small.toJPEG(85), ext: "jpg" };
    },
    assets: assetsOf,
    sessions,
    ...(deps.brand ? { brand: deps.brand } : {}),
    builderModel: () => deps.provider().model || null,
    log: deps.log,
  });

  /** The videos of the production `id` belongs to. */
  const metasOf = (id: string): MographMeta[] => store.listProjects(store.loadProject(id).productionId);
  const { handle, on } = deps;

  handle("mograph:list", (_e, productionId: string) => store.listProjects(productionId));
  handle("mograph:create", (_e, productionId: string, title?: string) => view(store.createProject(productionId, title ?? undefined)));
  handle("mograph:open", (_e, id: string) => {
    try {
      // Nothing of this video is shown yet: a good moment for its folder to take its name.
      tidyFolder(id);
      const opened = view(store.loadProject(id));
      void images.collect(id); // images that were still being made when Cascade was closed
      return opened;
    } catch {
      return null;
    }
  });
  handle("mograph:rename", (_e, id: string, title: string) => {
    const p = store.renameProject(id, title);
    emit(id, { type: "spec", rev: p.rev, spec: p.spec, source: "artist", versions: store.versionMetas(p) });
    tidyFolder(id);
    return metasOf(id);
  });
  handle("mograph:setUseBrand", (_e, id: string, on: boolean) => !store.setUseBrand(id, on).brandOff);
  handle("mograph:delete", (_e, id: string) => {
    if (sessions.isBusy(id) || exporting.has(id)) throw new Error(busyWords(id, "This video is busy. Stop the assistant or the export first."));
    if (importing.has(id)) throw new Error("A clip is still being added to this video. Delete it when that is done.");
    if (images.isMaking(id)) throw new Error("Images are still being made for this video. Delete it when they have arrived.");
    const productionId = store.loadProject(id).productionId;
    sessions.forget(id);
    store.removeProject(id);
    return store.listProjects(productionId);
  });

  handle("mograph:send", (_e, id: string, text: string) => {
    if (sessions.isBusy(id)) throw new Error(busyWords(id, "Mograph Suite is still working on the last request."));
    const p = store.loadProject(id); // a missing project fails here, before anything starts
    const job = deps.track?.({ productionId: p.productionId, kind: "mograph", label: `${p.title}: ${requestWords(text)}`, itemId: id, model: deps.provider().model, stop: () => sessions.stop(id) });
    void sessions.send(id, text).then(
      (end) => job?.end(end),
      (err) => {
        const message = err instanceof Error ? err.message : String(err);
        job?.end({ error: message });
        deps.log(`mograph send failed: ${message}`);
      }
    );
    return true;
  });
  // The request's Stop also denies the approval it waits on (its own, or 3D Suite's working for it), no other.
  on("mograph:stop", (_e, id: string) => sessions.stop(id));

  handle("mograph:saveSpec", (_e, id: string, baseRev: number, raw: MographSpec): MographSaveResult => {
    const p = store.loadProject(id);
    const refuse = (error: string): MographSaveResult => ({ ok: false, error, rev: p.rev, spec: p.spec });
    if (sessions.isBusy(id)) return refuse(busyWords(id, "The assistant is changing this video. Your edit was not saved; try again when it has finished."));
    if (baseRev !== p.rev) return refuse("The video changed while you were editing. Showing the current version.");
    // The voiceover belongs to the app, whatever the editor's copy says.
    const candidate: Record<string, unknown> = { ...(raw as unknown as Record<string, unknown>) };
    if (p.spec.voiceover) candidate.voiceover = p.spec.voiceover;
    else delete candidate.voiceover;
    const checked = validateSpec(candidate);
    if (!checked.ok) return refuse(`That edit would make the video invalid: ${checked.errors[0]}`);
    const needed = needsStoryboard(p);
    const saved = store.commitSpec(p, checked.spec, "artist", "");
    boardNeedChanged(needed, saved);
    return { ok: true, rev: saved.rev };
  });
  handle("mograph:saveVersion", (_e, id: string, label: string) => {
    const p = store.loadProject(id);
    store.pushVersion(p, p.spec, "artist", label.trim() || "Saved by you");
    store.saveProject(p);
    return store.versionMetas(p);
  });
  handle("mograph:getVersion", (_e, id: string, versionId: string) => store.loadProject(id).versions.find((v) => v.id === versionId) ?? null);
  handle("mograph:revert", (_e, id: string, versionId: string) => {
    if (sessions.isBusy(id)) throw new Error(busyWords(id, "The assistant is changing this video. Try again when it has finished."));
    const p = store.loadProject(id);
    const needed = needsStoryboard(p);
    const board = p.storyboard;
    // A version from before the build is not built to the board: revertSpec drops that record, and the page is told.
    const saved = store.revertSpec(p, versionId);
    emit(id, { type: "spec", rev: saved.rev, spec: saved.spec, source: "revert", versions: store.versionMetas(saved) });
    if (saved.storyboard !== board) emit(id, storyboardEvent(saved));
    else boardNeedChanged(needed, saved);
    return view(saved);
  });
  // The storyboard: each is refused while the assistant works on the project (the session checks), and for an old revision.
  handle("mograph:approveStoryboard", (_e, id: string, rev: number): StoryboardApproval => sessions.approveStoryboard(id, rev));
  handle("mograph:reorderStoryboard", (_e, id: string, rev: number, order: string[]): MographStoryboard => sessions.reorderStoryboard(id, rev, order));
  handle("mograph:discardStoryboardChange", (_e, id: string): MographStoryboard => sessions.discardStoryboardChange(id));

  handle("mograph:addAssets", async (_e, id: string) => {
    store.loadProject(id);
    const win = deps.mainWindow();
    const images = ["png", "jpg", "jpeg", "webp", "gif", "svg"];
    const opts: Electron.OpenDialogOptions = {
      title: "Add images, videos, 3D models or Lottie animations",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Images, videos, 3D models and Lottie animations", extensions: [...images, ...VIDEO_EXTENSIONS, ...MODEL_EXTENSIONS, "json"] },
        { name: "Images", extensions: images },
        { name: "Videos", extensions: VIDEO_EXTENSIONS },
        { name: "3D models", extensions: MODEL_EXTENSIONS },
        { name: "Lottie animations", extensions: ["json"] },
      ],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? assetsOf(id) : addFiles(id, res.filePaths);
  });
  // Dropped files arrive by path: a video is too big to send through the page, and a .gltf needs the files beside it.
  handle("mograph:addAssetFiles", (_e, id: string, files: string[]) => addFiles(id, files));
  handle("mograph:productionMedia", (_e, id: string): ProductionMediaItem[] => productionFiles(store.loadProject(id).productionId).map(({ source: _source, ...item }) => item));
  handle("mograph:addFromProduction", async (_e, id: string, key: string): Promise<MographAsset> => {
    const item = productionFiles(store.loadProject(id).productionId, Infinity).find((f) => f.key === key);
    if (!item) throw new Error("That file is no longer in the production.");
    if (importing.has(id)) throw new Error("A clip is still being added to this video. Try again when it is done.");
    importing.add(id);
    try {
      const { asset, made } = await bringFile(id, item.source);
      if (made) emit(id, { type: "assets", assets: assetsOf(id) });
      return asset;
    } finally {
      importing.delete(id);
    }
  });
  handle("mograph:useInStoryboard", (_e, id: string, file: string, shotId: string): { shot: string; reference: string } => {
    const p = store.loadProject(id);
    if (!deps.pipeToShot) throw new Error("The storyboard cannot take videos here.");
    const name = path.basename(file);
    if (!p.exports.some((e) => e.file === name)) throw new Error("That export is not one of this video's.");
    return deps.pipeToShot(p.productionId, shotId, path.join(store.outDir(id), name), p.title);
  });
  // An export to the Recycle Bin, and off the Export tab's list. Shots and references that use it have their own copy.
  handle("mograph:deleteExport", async (_e, id: string, file: string): Promise<MographExport[]> => {
    const name = path.basename(file);
    if (!store.loadProject(id).exports.some((e) => e.file === name)) throw new Error("That export is not one of this video's.");
    const abs = path.join(store.outDir(id), name);
    if (fs.existsSync(abs)) {
      try {
        await shell.trashItem(abs);
      } catch {
        throw new Error(`Could not move ${name} to the Recycle Bin.`);
      }
    }
    const fresh = store.loadProject(id);
    fresh.exports = fresh.exports.filter((e) => e.file !== name);
    store.saveProject(fresh);
    return fresh.exports;
  });
  handle("mograph:addAssetData", (_e, id: string, name: string, dataUrl: string) => {
    store.loadProject(id);
    const m = /^data:image\/(png|jpeg|webp|gif);base64,(.+)$/.exec(dataUrl);
    if (!m) throw new Error("Only PNG, JPEG, WebP and GIF images can be added.");
    const bytes = Buffer.from(m[2], "base64");
    if (bytes.length > MAX_ASSET_BYTES) throw new Error("That image is larger than 30 MB.");
    if (!imagePixelSize(bytes)) throw new Error("That file is not a readable image.");
    const ext = m[1] === "jpeg" ? ".jpg" : `.${m[1]}`;
    const base = store.safeAssetName(name).replace(/\.[A-Za-z0-9]+$/, "") || "image";
    store.writeAsset(id, `${base}${ext}`, bytes);
    const assets = assetsOf(id);
    emit(id, { type: "assets", assets });
    return assets;
  });
  handle("mograph:deleteAsset", (_e, id: string, rel: string) => {
    const p = store.loadProject(id);
    if (usesAsset(p.spec, rel)) throw new Error("This file is used in the video. Remove it from the video first.");
    if (p.spec.voiceover?.file === rel) throw new Error("This is the video's voiceover. Remove the voiceover instead.");
    store.deleteAsset(id, rel);
    const assets = assetsOf(id);
    emit(id, { type: "assets", assets });
    return assets;
  });

  handle("mograph:export", async (_e, id: string, quality?: RenderQuality): Promise<MographExport> => {
    if (exporting.has(id)) throw new Error("This video is already being exported.");
    if (sessions.isBusy(id)) throw new Error("The assistant is changing this video. Export when it has finished.");
    const p = store.loadProject(id);
    // Claimed before the first await: a second click must not start a second export.
    const job = { cancelled: false };
    exporting.set(id, job);
    const tracked = deps.track?.({ productionId: p.productionId, kind: "mographExport", label: `${p.title}${quality === "draft" ? " (draft)" : ""}`, itemId: id, stop: () => void (job.cancelled = true) });
    try {
      const bin = await deps.resolveFfmpeg();
      if (!bin) throw new Error("ffmpeg was not found, so the video cannot be assembled.");
      const spec = structuredClone(p.spec);
      const voiceAbs = spec.voiceover ? store.assetAbs(id, spec.voiceover.file) : null;
      const sound = [...(voiceAbs ? [{ abs: voiceAbs }] : []), ...clipSound(spec, assetsOf(id), (rel) => store.assetAbs(id, rel))];
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
      const file = `${store.fileStem(p)} ${stamp}.mp4`;
      const outAbs = path.join(store.outDir(id), file);
      const result = await stage.withStage((s) =>
        exportVideo(s, spec, store.assetBaseFor(id), outAbs, sound, {
          ffmpegBin: bin,
          runFfmpeg: deps.runFfmpeg,
          isCancelled: () => job.cancelled,
          onProgress: (phase, done, total) => {
            emit(id, { type: "export", phase, done, total });
            // Drawing the frames is most of an export; assembling the MP4 is the last bit.
            if (phase === "frames" && total) tracked?.progress((done / total) * 95);
          },
          quality: quality === "draft" ? "draft" : "final",
        })
      );
      const exp: MographExport = {
        file,
        at: new Date().toISOString(),
        bytes: fs.statSync(outAbs).size,
        durationMs: Math.round((result.frames / spec.meta.fps) * 1000),
        hasAudio: result.hasAudio,
        renderMs: Math.round(result.renderMs),
        framesMs: Math.round(result.framesMs),
        ...(quality === "draft" ? { quality: "draft" as const } : {}),
      };
      deps.log?.(`[mograph] export of ${result.frames} frames took ${(exp.renderMs! / 1000).toFixed(1)} s (${(exp.framesMs! / 1000).toFixed(1)} s drawing frames${quality === "draft" ? ", draft quality" : ""})`);
      const fresh = store.loadProject(id);
      store.addExport(fresh, exp);
      store.saveProject(fresh);
      emit(id, { type: "export", phase: "done", export: exp });
      tracked?.end();
      return exp;
    } catch (err) {
      const message = job.cancelled ? "Export cancelled." : err instanceof Error ? err.message : String(err);
      emit(id, { type: "export", phase: job.cancelled ? "cancelled" : "error", message });
      tracked?.end(job.cancelled ? { stopped: true } : { error: message });
      throw new Error(message);
    } finally {
      if (exporting.get(id) === job) exporting.delete(id);
    }
  });
  handle("mograph:exportFrame", (_e, id: string, timeMs: number): Promise<{ file: string; bytes: number }> =>
    holding(id, async () => {
      const p = store.loadProject(id);
      const png = await stage.withStage((s) => captureFrame(s, structuredClone(p.spec), store.assetBaseFor(id), timeMs));
      const file = `${store.fileStem(p)} frame ${(Math.max(0, timeMs) / 1000).toFixed(2)}s.png`;
      await fs.promises.mkdir(store.outDir(id), { recursive: true });
      await fs.promises.writeFile(path.join(store.outDir(id), file), png);
      return { file, bytes: png.length };
    })
  );
  on("mograph:cancelExport", (_e, id: string) => {
    const job = exporting.get(id);
    if (job) job.cancelled = true;
  });
  handle("mograph:revealExport", (_e, id: string, file: string) => {
    const abs = path.join(store.outDir(id), path.basename(file));
    if (!fs.existsSync(abs)) return false;
    shell.showItemInFolder(abs);
    return true;
  });

  handle("mograph:tts", () => TTS_HINT(deps.getTtsKey()));
  handle("mograph:setTtsKey", (_e, key: string | null) => {
    deps.setTtsKey(key === null ? null : key.trim());
    return TTS_HINT(deps.getTtsKey());
  });
  handle("mograph:voices", async () => {
    const key = deps.getTtsKey();
    if (!key) throw new Error("Add your ElevenLabs API key first.");
    return listVoices(key);
  });
  handle("mograph:voiceover", (_e, id: string, voiceId: string): Promise<VoiceoverOutcome> => holding(id, () => voiceover(id, voiceId)));
  async function voiceover(id: string, voiceId: string): Promise<VoiceoverOutcome> {
    const key = deps.getTtsKey();
    if (!key) throw new Error("Add your ElevenLabs API key first.");
    if (sessions.isBusy(id)) throw new Error(busyWords(id, "The assistant is changing this video. Try again when it has finished."));
    const bin = await deps.resolveFfmpeg();
    if (!bin) throw new Error("ffmpeg was not found, so the voiceover cannot be assembled.");
    const before = store.loadProject(id);
    const rel = "assets/voiceover.m4a";
    const outAbs = path.join(store.assetsDir(id), "voiceover.m4a");
    const made = await generateVoiceover(before.spec, voiceId, outAbs, { apiKey: key, ffmpegBin: bin, runFfmpeg: (b, argv) => deps.runFfmpeg(b, argv), probeDurationSec: (abs) => deps.probeDurationSec(bin, abs) });
    const p = store.loadProject(id);
    const spec: MographSpec = { ...p.spec, voiceover: { file: rel, text: made.text, voiceId, durationMs: p.spec.meta.durationMs } };
    const saved = store.commitSpec(p, spec, "artist", "");
    emit(id, { type: "spec", rev: saved.rev, spec: saved.spec, source: "artist", versions: store.versionMetas(saved) });
    emit(id, { type: "assets", assets: assetsOf(id) });
    return { project: view(saved), characters: made.characters, warnings: made.warnings };
  }
  handle("mograph:removeVoiceover", (_e, id: string) => {
    const p = store.loadProject(id);
    if (!p.spec.voiceover) return view(p);
    const file = p.spec.voiceover.file;
    const { voiceover: _gone, ...rest } = p.spec;
    const saved = store.commitSpec(p, rest, "artist", "");
    store.deleteAsset(id, file);
    emit(id, { type: "spec", rev: saved.rev, spec: saved.spec, source: "artist", versions: store.versionMetas(saved) });
    emit(id, { type: "assets", assets: assetsOf(id) });
    return view(saved);
  });

  return {
    resetAgents: () => sessions.resetAll(),
    assistantBusy: () => sessions.anyBusy(),
    mediaFolderForHost: store.mediaFolderForHost,
    addModelFile,
    productionOf: (id) => store.productionFor(id)?.id ?? null,
    productionRemoved: (productionId, mode) => {
      for (const id of store.listProjects(productionId).map((m) => m.id)) {
        sessions.forget(id); // stops a running request
        const job = exporting.get(id);
        if (job) job.cancelled = true;
      }
      store.removeProductionVideos(productionId, mode);
    },
    refineBackend,
    dispose: () => {
      // The app is closing: an export in progress stops instead of running on without a window.
      closing = true;
      for (const job of exporting.values()) job.cancelled = true;
      stage.dispose();
    },
  };
}
