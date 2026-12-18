/**
 * Cascade main process: window creation, IPC wiring, agent lifecycle.
 * All privileged work (API key, file tools, shell) stays in this process.
 */
// First, before anything else of the app runs: the profile, and hidden test mode (see test-hidden-boot.ts).
import { TEST_HIDDEN_NOTE, testWindowOptions } from "./test-hidden-boot.js";
import { GENERATION_CHANNELS, generationBlocked } from "../shared/graph/frames.js";
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, session, shell, Menu, nativeImage, protocol, screen } from "electron";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { prettierFormat, Agent, ChatClient, LlmError, ratesFor, suggestChatTitle, friendlyApiError, restoreUserMessages, stopMessages, listAnthropicModels, overrideAnthropicEndpoint, protocolForBaseUrl, recommendedAnthropicModel, loadWorkspaceInstructions, workspaceInstructionsFile, planContinuation, continuationPrompt, type AgentEvent, type ChatMessage, type AgentTool, type GoalRecord } from "@core";
import { ReplyCalls, addToChat, estimateCalls } from "./chat-usage.js";
import type { CallUsage } from "../shared/usage.js";
import * as settings from "./settings.js";
import { createUserPrompts } from "./user-prompts.js";
import * as sessions from "./sessions.js";
import { searchSessions } from "./session-search.js";
import * as agents from "./agents.js";
import * as productions from "./productions.js";
import { taggableRefs, type TaggableRef } from "./reference-tags.js";
import { installProductionHistory, undoProduction, redoProduction, historyState, setNextHistoryMeta } from "./production-history.js";
import type { HistoryCommitMeta } from "../shared/production-history.js";
import { sanitizeReferenceName } from "../shared/ref-names.js";
import { parseStylePreset, STYLE_PRESET_SEEDS, type StylePreset } from "../shared/style-presets.js";
import * as shotter from "./shotter.js";
import { ingestScript, refineStylePrompt, refineCharacterDescription, generateStyleSet, stylePromptFromImage, assetPath, scriptMarkdown, generateBoards, planAnimatic, exportBoardPrompts, importBoards, importBoardDataUrl, importBoardVideo, pipeVideoFileToShot, pipeImageFileToShot,renameReference, assignReferenceAlias, dismissCitedRefName, describeReference, applyMagicRefDecision, deleteGeneration, saveGenerationAsReference, saveVideoStillAsReference, createReferenceCategory, validReferenceCategoryId, newRefId, uniqueReferenceName, scanBoardImportFolder, effectivePrompt, shotReferences, refArtworkDataUrl, refMediaDataUrl, recordBoardArtwork, recordGraphImageGen, recordGraphVideoGen, completeImageGeneration, setTakeJob, takeAtPath, ensureEditNode, newClassicEditNode, applyJobShotChanges, completeVideoGeneration, completeEditGeneration, completeUpscaleGeneration, swapTakeVersion, setTakeDraft, findTakeByJob, landPendingVideo, recordGraphEditGen, hookImageGenToOutput, hookVideoGenToOutput, writeBoardFrame, writeStyleFrame, brandPrompt, archiveAsset, generateMagicPrompts, composeVideoPrompt, stripMagicLeakage, originalForJpegRel, regenerateBoardJpeg, relocateBoardsForRenumber, refreshBoardLinks, boardRefreshLines, refreshShotVideos, restoreOutdatedShot, removeOutdatedShot, deleteShotBoards, scanBoardRelinks, applyBoardRelinks, rehomeJobFilesAfterRenumber, characterSheetPrompt, upsertCharacterSheetRef, recordTweenBlockGen, tweenSelectedClips, tweenClampGap, syncTweenBlocks, buildTweenConcatList, unstitchTween, removeShotSequence, removeShotsFromSequences, relocateClipToSequence, deleteSequenceTake, effectiveShotStyle, styleFrameDataUrl } from "./pipeline.js";
import { create720pReference, pipedReferencePictureChanges, referencePictures, renameReferences, setReferenceImage, undoTrashDir } from "./pipeline.js";
import { collectExternalUsage, dropTrashItem, emptyReferenceTrash, listReferenceTrash, planReferencePurge, purgeReferences, reservedReferencePaths, restoreReferenceFromTrash, saveOrRollBack, trashReferences, trashReferencesEach, trashReplacedPicture } from "./reference-trash.js";
import { referenceDeleteReasons, referencesDeleteReasons, type ExternalUsageSource } from "../shared/reference-purge.js";
import type { ReferenceBulkDeleteResult, ReferenceBulkRenameResult, ReferencePurgePreview, ReferencePurgeResult, ReferenceRestoreResult, ReferenceSaveResult, ReferenceTrashEmptied, ReferenceTrashListing } from "../shared/ipc.js";
import { referenceSaveDialogDefaults, saveReferenceToFile, saveReferencesToFolder } from "./reference-export.js";
import { createGenerationLog } from "./generation-log.js";
import { createGenerationService } from "./generations.js";
import { createLostThumbs, findLostGenerations, trackFoundJob } from "./lost-generations.js";
import { productionBrandOf, styleFramePrompt, withLookClause, styleFrameForShot } from "../shared/look.js";
import { resolvePromptTemplate, renderPromptTemplate, cameraGridPromptVars } from "../shared/prompt-templates.js";
import { McpManager } from "./mcp.js";
import { lazyGroupNotes, splitMcpTools } from "./mcp-tools.js";
import { assetPathInFolder } from "./pipeline.js";
import { effectivePromptContent } from "./pipeline.js";
import { claimSequenceMagicWrite, magicSubmissionRefusal, sceneSubmissionPlan, sequenceMagicContext, SequenceMagicError, unreadableFramesRefusal, validSequenceTarget, writeSequenceMagicPrompt } from "./sequence-magic.js";
import { formatSequenceLength } from "../shared/sequence-magic.js";
import type { SequenceRun } from "../shared/ipc.js";
import { resolveProductionFile, classifyCopyImageSource, mediaMenuTargets, type CopyImageTarget } from "./media-menu.js";import { recordBoardEdit, selectBoardFrame, rebaseGenIndex, mergeJobShotNodes, buildEditGenPrompt, getEditNode, editNodeSelection, recordGraphUpscaleGen, shotVideoDir, shotVideoRelPath, writeShotVideo, resolveOutputRef, applyRefToOutput, refreshRefCopyFromFile, setShotSelectedOutput, syncShotGraphOutput, getVideoNode, mediaFiles } from "./pipeline.js";
import { findGeneration } from "../shared/generations.js";
import { createJobLedger, currentJobControls, recordProviderTask, resumeRecoveredJobs, runWithJobLedger, type ResumePoll } from "./jobs.js";
import { createSuiteJobs } from "./suite-jobs.js";
import { capabilitiesFor, providerFromModel } from "./providers/capabilities.js";
import { externalEditorLabel } from "../shared/editor-label.js";
import { MEDIA_MENU_LABELS } from "../shared/menu-labels.js";
import { createRefWatcher, type RefChange } from "./ref-watch.js";
import { boardFrameHistory } from "../shared/board-frames.js";
import { createProviders, listAllModelLadders, applyKindOverrides, resolveProviderId, mediaForModel, getMediaCredits, PROVIDER_IDS, PROVIDER_META } from "./providers/registry.js";
import { getHiggsfieldCliStatus, resolveHiggsfieldCliBinary, setHiggsfieldCliWorkspace, getOpenArtCliStatus, resolveOpenArtCliBinary, applyOptionExposure, startCliSignIn, defaultCliRun } from "./providers/api.js";
import { createAccounts, accountJobProvider, type Accounts } from "./accounts.js";
import { accountOfMcpServer, type AccountSignInSpec } from "../shared/accounts.js";
import { citeWiredGenRefs, resolvePromptRefs } from "./providers/refs.js";
import { styleTaggedRefIds } from "../shared/magic-refs.js";
import { applyRefSwapsToIds, applyRefSwapsToPrompt, mergeRefSwaps, proactive720pSwaps, probeVideoInputs, resolveRefSwaps, retry720pOffer, unionVideoInputs, videoRefForEditSource, videoRefsForIds, videoRefsForPromptTags, type ResolvedRefSwap, type VideoInputRef } from "./video-retry.js";
import type { MediaProvider, MediaProviderId } from "./providers/types.js";
import { GenerationFailedError } from "./providers/job-outcome.js";
import * as ledger from "./ledger.js";
import { assemble, renderAnimatic, assemblyPlan, sendAssetToAssembly } from "./assembly.js";
import { generateProxies, listReadyProxies, timelineVideoSources } from "./proxies.js";
import { buildStoryboardPdf, buildStyleFramePdf, detectImageKind, loadLogoImage, loadPanelImage, sanitizeVersion, storyboardPdfFileName, styleFramePanelsFor, styleFramePdfFileName } from "./storyboard-pdf.js";
import { probeMedia, probeVideoSize, resolveFfmpeg, runFfmpeg } from "./ffmpeg.js";
import { transcodeVideoFileTo720p } from "./video-ref.js";
import { oversizeWiredClips, probeWiredClips, wiredClips720p } from "./wired-clips.js";
import { resolveWhisperBinary, ensureWhisperModel, isModelReady, whisperModelPath, pcm16ToWav, transcribeWav } from "./voice.js";
import { bundledTool, exeName, withBundledNode } from "./bundled.js";
import { FORMA_SERVER, followForma, formaEntry, nodeWithNpm, setUpForma } from "./model3d/forma-setup.js";
import type { VoiceStatusIpc, WhisperModel } from "../shared/voice.js";
import { autoUpdater } from "electron-updater";
import { canUpdate, startUpdater, trackRequests } from "./updater.js";
import { fetchTeamText, startTeamSettings, teamAddress, type TeamStore } from "./team-settings.js";
import { makeVisionTools, type VisionHost } from "./vision-tools.js";
import { makeVerificationResolver, type VerificationConsentStore } from "./verify-consent.js";
import { capturePrimaryDisplay } from "./screen-capture.js";
import { loadSkills, makeReadSkillTool, ensureSkillsDir, seedSkills, parseFrontmatter, MAX_SKILL_CHARS, FILM_SKILL, chatRoutableSkills, skillInstructions } from "./skills.js";
import { registerMograph } from "./mograph/register.js";
import { registerModel3d } from "./model3d/register.js";
import { registerRefine } from "./refine/register.js";
import { createBlenderRefineBackend } from "./refine/backends/blender.js";
import { createFormaRefineBackend } from "./refine/backends/forma.js";
import type { RefineBackend } from "./refine/backend.js";
import type { RefineBackendKind } from "../shared/refine/types.js";
import { RECORDER_SWITCHES, STAGE_PARTITION } from "./mograph/stage-window.js";
import { overrideTtsEndpoint } from "./mograph/voiceover.js";
import { loadSessionTasks, makeSessionTodoTools } from "./session-tasks.js";
import { loadSessionGoal, makeSessionGoalTools, patchSessionGoal } from "./session-goals.js";
import { makeOpenArtUploadTool } from "./openart-upload.js";
import { PIPELINE_OFF, gateProductionTools, makeProductionAgentTools, type ProductionOp } from "./production-tools.js";
import { createChatImages, type ChatImages } from "./chat-images.js";
import type { ArtHost } from "./image-maker.js";
import { ipcContract, generationProviderName, TWEEN_KEY_IMGGEN, isVideoGenRef, isGenRefChipName, genRefLabel, genRefTakePath, wiredClips, type WiredClip, parseEditNodeKeyframe, sanitizeGenParams, sortByModelOrder,
styleFrameOverride, normalizeCanvasBusy, nextPageZoomLevel, normalizeCameraGridData, recordSequenceVideoGen, sequenceSelectedTake, CAMERA_GRID_CATEGORY_ID, CAMERA_GRID_CATEGORY_NAME, 
CAMERA_GRID_COLS, CAMERA_GRID_ROWS, type DisplayItem, type GraphSource, type ChatAttachment } from "../shared/ipc.js";
import { validateIpcArgs } from "../shared/ipc-schemas.js";
import type { DefaultMediaModelsView, DefaultModelChoices } from "../shared/default-models.js";
import { createModelLists, namesModel } from "./default-models.js";
import { isTrustedSender } from "./ipc/handle.js";
import { DetachedCanvasController } from "./detached-window.js";
import { pathToFileURL } from "node:url";
import { dataUrlToBytes, parsePromptBoxes, stripReferenceClause, addStyleParagraph } from "../shared/prompt-grammar.js";
import { appendNoMusicInstruction } from "../shared/no-music.js";
import type { OpenArtModelChoice, RefSwap, Retry720pAction, GenerationRow, GenerationSnapshot, LostGenerationJob, LostGenerationsResult } from "../shared/ipc.js";
import { stripSharedSections } from "../shared/graph/render.js";
import { cleanApiKey, extractModelList, getProvider, normalizeModelList, rawModelsFromAnthropic, tokenRates } from "../shared/providers.js";
import { loadSuiteSession, saveSuitePageState, removeSuiteEntry, onSuiteEntriesChanged, uniqueSuiteRel, unlinkSuiteFile } from "./suite.js";
import { createSuiteGenerations, suiteEntryBase, suiteJobEntryId, suiteRequestEntryId } from "./suite-generations.js";
import { cutoutCameraGrid } from "./camera-grid.js";
import { shrinkImageToJpeg, imageDataUrlToBuffer } from "./image-downsample.js";
import { IMAGE_IMPORT_LIMIT_BYTES, OVERSIZE_IMAGE_MESSAGE, OVERSIZE_IMAGE_CONVERT_LABEL } from "../shared/image-import.js";
import { emptySuiteSession, imageAspectRatio, suiteEntryState, type SuiteSession, type SuiteSessionState, type SuiteChanged, type SuiteGenerateRequest, type SuiteEntry, type JobRecord, type ReceiptSink, type SuiteExportTarget, type SuiteExportResult, type SuiteFrameResult } from "../shared/ipc.js";
import type { AgentEventIpc, ApprovalDecisionIpc, VerificationDecisionIpc, VerifyCommandIpc, SandboxModeIpc, Production, ProductionEvent, ReferencesExternalUpdate, ProductionShot, ShotSequence, VideoGenOptions, VideoModelOptions, ImageModelOptions, GenerationCostRequest, GenParams, CliModelSchema, ModelParamExposure, ModelParamDefaultValue, ModelProbeResult, HiggsfieldCliStatus, OpenArtCliStatus, ReferenceImageGenOptions, CustomRef, ReferenceSaveOptions, ReferenceCategoryCreated, CharacterSheetGenOptions, CharacterSheetView, CharacterSheetBuilder, LedgerView, ExpensePriceRule, MediaModelLadder, CanvasBusySnapshot, DetachedCanvasContext, CameraGridCutoutRequest, CameraGridCutoutResult, CameraGridGenOptions, CameraGridImportResult, ImageGenAspectRatio, WorkspaceState, ActiveProductionInfo, GraphGenItem, GraphLayoutPatch, JobSnapshot, PendingImageGen, PendingImageTarget, PendingVideoGen, PendingVideoTarget } from "../shared/ipc.js";
import type { SelectGraphTakeRequest } from "../shared/selected-output.js";
import type { McpStatusIpc } from "../shared/ipc.js";
import { resolveShotDisplay, shotStillRel } from "../shared/selected-output.js";
import { effectiveTimeline, isActiveJobState, jobForChannel, jobLabel } from "../shared/ipc.js";
import { draftTakeIndex, exportDraftWarning, finalOfDraft, resolutionName, type DraftTakeHit } from "../shared/draft.js";
import { planVideoInputs } from "../shared/video-inputs.js";
import type { DraftUpgradeOptions, DraftUpgradeRequest, TakeDraft } from "../shared/ipc.js";
import { defaultGenjutsuModelId, genjutsuModeForModelId, isGenjutsuMode } from "../shared/ipc.js";

let win: BrowserWindow | null = null;
let mcp: McpManager;
/* Model rediscovery after MCP (re)connects rides McpManager.onReloaded,
 * wired in registerIpc — see rediscoverMediaModels there. */
/**
 * Production Assistant tools exposed to the chat agent. Built in `registerIpc`
 * (they wrap the same production handlers the UI calls) and merged into every
 * workspace-bound agent in `ensureAgent`. See `production-tools.ts`.
 */
let agentProductionTools: Record<string, AgentTool> = {};
/** Pictures a chat makes with the selected art generator (`cascade_generate_images`), built in registerIpc. */
let chatImages: ChatImages | null = null;
/** The single detached canvas window (Spec 03) — created in `whenReady`. */
let detached: DetachedCanvasController | null = null;
/** The Mograph Suite surface (its own agent, store and recorder). */
let mograph: ReturnType<typeof registerMograph> | null = null;
/** The 3D Suite (beta) surface (its own agent and working folder; Forma over MCP). */
let model3d: ReturnType<typeof registerModel3d> | null = null;
/**
 * Done when Forma on this computer is the version this Cascade names (see `followForma`, started with the app).
 * 3D Suite starts its own Forma after it, and "Set up Forma" waits for it. Never rejects.
 */
let formaFollowed: Promise<void> = Promise.resolve();
/** The team's settings (see team-settings.ts); set in registerIpc. */
let teamStore: TeamStore | null = null;
/** Settings → Models & Providers → Accounts (made in registerIpc, after 3D Suite: it drives Tripo's connection). */
let accounts: Accounts | null = null;
/** The refinement loops' backends, given by the suites as they register (3D Suite: Forma, Blender; Mograph Suite). */
const refineBackends: Partial<Record<RefineBackendKind, RefineBackend>> = {};

/**
 * Append an internal error to `<userData>/crash.log` and surface a short notice
 * to the renderer. A desktop app must never die silently: a stray exception or
 * an unhandled rejection from a tool/stream would otherwise close the whole
 * window with no trace. Logging the stack (and keeping the app alive) turns the
 * next occurrence into something we can actually diagnose.
 */
/** Append one line to `<userData>/main.log`, rotating at ~2 MB. Best-effort. */
function mainLog(line: string): void {
  try {
    const dir = app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, "main.log");
    try {
      if (fs.statSync(p).size > 2_000_000) fs.renameSync(p, `${p}.1`);
    } catch {
      /* no existing log */
    }
    fs.appendFileSync(p, `[${new Date().toISOString()}] ${line}\n`, "utf8");
  } catch {
    /* logging is best-effort */
  }
}

/** A one-line, stack-preserving string for a log argument. */
function logArg(a: unknown): string {
  if (a instanceof Error) return a.stack ?? `${a.name}: ${a.message}`;
  if (typeof a === "string") return a;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}

function reportCrash(kind: string, err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  const line = `[${new Date().toISOString()}] ${kind}: ${detail}\n`;
  try {
    const dir = app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "crash.log"), line, "utf8");
  } catch {
    /* logging is best-effort */
  }
  mainLog(`${kind}: ${detail}`);
  console.error(`[cascade] ${kind}:`, err);
  try {
    if (win && !win.isDestroyed()) {
      win.webContents.send("agent:event", {
        sessionId: curId ?? "",
        event: { type: "error", message: `Cascade hit an internal error (${kind}). Details were saved to crash.log.` },
      });
    }
  } catch {
    /* the window may already be gone */
  }
}

// UI-verification hooks (scripts/ui-verify.mjs). All are opt-in via env and
// inert in normal use: an isolated profile dir (CASCADE_USER_DATA) and hidden
// test mode (CASCADE_TEST_HIDDEN), both applied in test-hidden-boot.ts before
// this file runs, and a local-only CDP port that Playwright attaches to.
// Cascade's own Node answers `node`, `npm` and `npx` for whatever Cascade starts (MCP servers, skill scripts, the
// agent's commands) on a computer without one; a Node the person installed stays first (bundled.ts).
process.env.PATH = withBundledNode(process.env.PATH);
if (process.env.CASCADE_DEBUG_PORT) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.CASCADE_DEBUG_PORT);
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}

// The Mograph recorder's frames must not depend on what was drawn before them (see RECORDER_SWITCHES).
// Before the app is ready, so every renderer starts with them.
for (const name of RECORDER_SWITCHES) app.commandLine.appendSwitch(name);
// Same kind of hook for the Anthropic provider (scripts/anthropic-verify.mjs):
// send its requests to a local stand-in for the API. Unpackaged builds only,
// and the core accepts nothing but a loopback address, so an installed app can
// never be made to send a real key anywhere but api.anthropic.com.
if (process.env.CASCADE_ANTHROPIC_BASE_URL && !app.isPackaged) {
  try {
    overrideAnthropicEndpoint(process.env.CASCADE_ANTHROPIC_BASE_URL);
    console.warn(`[dev] Anthropic requests are redirected to ${process.env.CASCADE_ANTHROPIC_BASE_URL}`);
  } catch (e) {
    console.warn(`[dev] CASCADE_ANTHROPIC_BASE_URL ignored: ${String(e)}`);
  }
}

// And for the Mograph voiceover (scripts/mograph-verify.mjs): a local stand-in
// for the voice service, under the same two limits.
if (process.env.CASCADE_ELEVENLABS_BASE_URL && !app.isPackaged) {
  try {
    overrideTtsEndpoint(process.env.CASCADE_ELEVENLABS_BASE_URL);
    console.warn(`[dev] Voiceover requests are redirected to ${process.env.CASCADE_ELEVENLABS_BASE_URL}`);
  } catch (e) {
    console.warn(`[dev] CASCADE_ELEVENLABS_BASE_URL ignored: ${String(e)}`);
  }
}

// Keep the app alive and diagnosable instead of dying on an uncaught error.
process.on("uncaughtException", (err) => reportCrash("uncaughtException", err));
process.on("unhandledRejection", (reason) => reportCrash("unhandledRejection", reason));

// Record main-process warnings/errors to main.log too: the dev console is often
// minimized, so a library/agent error would otherwise vanish.
{
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    mainLog(`ERROR ${args.map(logArg).join(" ")}`);
    origError(...args);
  };
  console.warn = (...args: unknown[]) => {
    mainLog(`WARN ${args.map(logArg).join(" ")}`);
    origWarn(...args);
  };
}

// A crashed renderer/child process is the most common way a desktop app
// "disappears"; capture it (and the reason) so it isn't a silent dead end.
let lastRendererReloadAt = 0;
app.on("render-process-gone", (_e, wc, details) => {
  reportCrash("render-process-gone", new Error(`${details.reason} exitCode=${details.exitCode} url=${safeUrl(wc)}`));
  // Keep the app usable: a dead main-window renderer otherwise leaves a blank
  // window the user just closes. Reload once, guarded against a reload loop.
  if (wc === win?.webContents && details.reason !== "clean-exit" && details.reason !== "killed") {
    if (Date.now() - lastRendererReloadAt > 30_000) {
      lastRendererReloadAt = Date.now();
      try {
        wc.reload();
      } catch {
        try {
          win?.reload();
        } catch {
          /* window already gone */
        }
      }
    }
  }
});
app.on("child-process-gone", (_e, details) => {
  reportCrash("child-process-gone", new Error(`${details.type} ${details.reason} exitCode=${details.exitCode}`));
});

function safeUrl(wc: Electron.WebContents): string {
  try {
    return wc.getURL();
  } catch {
    return "(gone)";
  }
}

// Memory watchdog: leave a trail when the main process approaches an OOM, so a
// crash that bypasses the JS handlers (V8 abort) is still diagnosable.
{
  let warned = false;
  const timer = setInterval(() => {
    try {
      const m = process.memoryUsage();
      const rssMb = Math.round(m.rss / 1048576);
      if (rssMb > 1500 && !warned) {
        warned = true;
        mainLog(`high memory: rss=${rssMb}MB heapUsed=${Math.round(m.heapUsed / 1048576)}MB`);
      } else if (rssMb <= 1500) {
        warned = false;
      }
    } catch {
      /* ignore */
    }
  }, 30_000);
  timer.unref?.();
}

/** Send to the main window, tolerating a destroyed/closed window or a payload
 *  that can't be cloned — a failed send must never throw into the caller (an
 *  agent turn, a generation runner, an IPC listener). */
function safeSend(channel: string, payload: unknown): void {
  try {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  } catch (e) {
    mainLog(`send ${channel} failed: ${logArg(e)}`);
  }
}

/** Send an agent event to the renderer without ever throwing back into the
 *  agent loop (a destroyed window or an uncloneable payload must not abort a
 *  turn). */
function sendAgentEvent(sessionId: string, event: AgentEventIpc): void {
  safeSend("agent:event", { sessionId, event });
}

/** Perf 1.3: memoized 480px board thumbnails. Keyed by
 *  productionId:shotId:framePath, validated by artworkPath:mtimeMs so a
 *  re-generated frame naturally misses. Bounded LRU (~1k entries of tens-of-KB
 *  base64) — repeat paints become string returns with no disk decode/resize. */
const BOARD_THUMB_CACHE_MAX = 1000;
const BOARD_THUMB_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const boardThumbCache = new Map<string, { key: string; dataUrl: string }>();
let boardThumbCacheBytes = 0;
function boardThumbGet(cacheKey: string, fileKey: string): string | null {
  const hit = boardThumbCache.get(cacheKey);
  if (!hit || hit.key !== fileKey) return null;
  // LRU touch.
  boardThumbCache.delete(cacheKey);
  boardThumbCache.set(cacheKey, hit);
  return hit.dataUrl;
}
function boardThumbSet(cacheKey: string, fileKey: string, dataUrl: string): void {
  const prev = boardThumbCache.get(cacheKey);
  if (prev) boardThumbCacheBytes -= prev.dataUrl.length;
  boardThumbCache.delete(cacheKey);
  boardThumbCache.set(cacheKey, { key: fileKey, dataUrl });
  boardThumbCacheBytes += dataUrl.length;
  // Bound by count AND estimated bytes (base64 length tracks byte size):
  // large thumbnails vary too much for count alone to control memory.
  while (boardThumbCache.size > BOARD_THUMB_CACHE_MAX || boardThumbCacheBytes > BOARD_THUMB_CACHE_MAX_BYTES) {
    const oldest = boardThumbCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = boardThumbCache.get(oldest);
    boardThumbCache.delete(oldest);
    if (evicted) boardThumbCacheBytes -= evicted.dataUrl.length;
  }
}
/** Resolve + validate a board frame request. Returns null for unknown shots
 *  or paths outside the shot's history (same guard as the single handler).
 *  The default frame resolves through the shared display helper (the pipe
 *  when bound, the legacy mirrors otherwise) — never a hand-rolled mirror. */
function resolveBoardFrame(p: productions.ProductionFile, shotId: string, framePath?: string, knownShot?: ProductionShot): { rel: string; abs: string } | null {
  const shot = knownShot ?? p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
  if (!shot) return null;
  const display = resolveShotDisplay(shot);
  // A clip's thumbnail/full still is its feed still, never the clip file.
  const rel = framePath ?? (display.media === "still" ? display.path : display.stillPath);
  if (!rel || (rel !== display.path && rel !== display.stillPath && !boardFrameHistory(shot).includes(rel))) return null;
  return { rel, abs: assetPath(p, rel) };
}
function renderBoardThumb(abs: string): string | null {
  try {
    const image = nativeImage.createFromPath(abs).resize({ width: 480 });
    return `data:image/jpeg;base64,${image.toJPEG(72).toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * Custom scheme for streaming production assets (voiceover, music) to the
 * renderer. Registered privileged + streaming so <audio> can range-request
 * and play multi-MB files without base64 / data-URL length limits — the
 * previous IPC data-URL approach silently failed for 90 s+ clips.
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: "cascade-media",
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      bypassCSP: false,
    },
  },
]);

import { mediaMimeForPath, parseCascadeMediaRange, CSP_PROD, cspForEnv, serveMediaFile, etagFor, CACHE_REVALIDATE } from "./media-protocol.js";
import { loadRefThumbnail, setThumbCacheDir, setVideoPosterDeps, regenerateRefThumbnails, thumbEdgeForParam } from "./thumbnails.js";
import { setFastStartDeps, queueVideoFilePostProcess } from "./video-faststart.js";
import { validateExternalEditor, openWithExternalEditor } from "./external-editor.js";
export { mediaMimeForPath, parseCascadeMediaRange, CSP_PROD, cspForEnv, validateExternalEditor, openWithExternalEditor };

function installCsp(ses: Electron.Session = session.defaultSession): void {
  ses.webRequest.onHeadersReceived((details, cb) => {
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [cspForEnv(!!process.env.ELECTRON_RENDERER_URL)],
      },
    });
  });
}

/**
 * The folder behind a `cascade-media` host that is not a production's: a Mograph video's files (`mograph-<id>`, inside
 * its production's folder). The protocol serves from it and the media menu's file items (Open file folder, Edit
 * externally, Copy image) read from it, so every picture the page can show, the menu can find. (The 3D Suite's gallery
 * is served by its production's own host: `<productionId>/3d/...`.)
 */
function appMediaFolder(host: string): string | null {
  return mograph?.mediaFolderForHost(host) ?? null;
}

/** A media target's file on disk when it is a Mograph video's (confined to that folder), or null. */
function appMediaFile(file: { productionId: string; relPath: string }): string | null {
  const folder = appMediaFolder(file.productionId);
  return folder ? assetPathInFolder(folder, file.relPath) : null;
}

/**
 * Serve `cascade-media://<productionId>/<urlencoded-relpath>` from disk by
 * streaming with Range support so <audio>/<video> can seek without buffering
 * whole multi-GB files in the main process. `assetPath` confines the path to
 * the production folder (realpath-verified). A `?thumb=<tier>` query serves a
 * small compressed JPEG instead of the full file — an image resized to a tile,
 * or a video's middle-frame 720p poster — the node graph and moodboard tiles
 * use it; zoom/lightbox URLs keep the original.
 */
function registerMediaProtocol(ses: Electron.Session = session.defaultSession): void {
  ses.protocol.handle("cascade-media", async (req) => {
    let abs: string;
    let thumbEdge: number | null = null;
    try {
      const url = new URL(req.url);
      // Folder-only resolution: one media request must not load, clone,
      // or media-bootstrap the whole production document.
      // A Mograph video's files live under their own host (mograph-<id>); the 3D Suite's under its production's.
      const folder = appMediaFolder(url.hostname) ?? productions.productionFolder(url.hostname);
      if (!folder) return new Response("Unknown production", { status: 404 });
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      abs = assetPathInFolder(folder, rel);
      thumbEdge = thumbEdgeForParam(url.searchParams.get("thumb"));
    } catch {
      return new Response("Forbidden", { status: 403 });
    }
    if (thumbEdge !== null) {
      // Thumbs are derived from the source file, so the source's stat is a
      // valid strong validator. Answer a matching If-None-Match with 304 before
      // regenerating (an image resize or an ffmpeg poster) — the renderer then
      // reuses its cached decoded thumbnail.
      let etag: string | null = null;
      try { etag = `${etagFor(await fs.promises.stat(abs)).slice(0, -1)}-t${thumbEdge}"`; } catch { etag = null; }
      if (etag && req.headers.get("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": CACHE_REVALIDATE } });
      }
      const jpeg = await loadRefThumbnail(abs, thumbEdge);
      if (jpeg) {
        return new Response(new Uint8Array(jpeg), {
          status: 200,
          headers: {
            "Content-Type": "image/jpeg",
            "Content-Length": String(jpeg.length),
            ...(etag ? { ETag: etag } : {}),
            "Cache-Control": CACHE_REVALIDATE,
          },
        });
      }
    }
    return serveMediaFile(abs, req.headers.get("range"), req.headers.get("if-none-match"));
  });
}

/**
 * External-edit watch. A board frame hands its archived original to the editor
 * and must re-encode the served JPEG when that original changes. `mtimeMs/size`
 * are captured at open time; on window focus we compare and refresh when the
 * file has changed.
 *
 * References (character/product/custom) are watched separately and
 * immediately by `refWatcher` (see `ref-watch.ts`) — a reference piped to a
 * shot's frame output is a *copy* in the boards dir, so an external edit must
 * re-apply it to the output, and every surface that paints the reference
 * bitmap must reload it, or the storyboard/grid/shelf stays stale while the
 * node canvas (which reads the live reference) already shows the new pixels.
 */
interface BoardEditWatch {
  productionId: string;
  jpegRel: string;
  originalRel: string;
  originalAbs: string;
  mtimeMs: number;
  size: number;
}
const externalEditWatches = new Map<string, BoardEditWatch>();

function trackExternalEdit(p: Production, jpegRel: string, originalRel: string): void {
  try {
    const originalAbs = assetPath(p, originalRel);
    const st = fs.statSync(originalAbs);
    externalEditWatches.set(originalAbs, {
      productionId: p.meta.id,
      jpegRel,
      originalRel,
      originalAbs,
      mtimeMs: st.mtimeMs,
      size: st.size,
    });
  } catch {}
}

/** Every image/video file backing a character, product, or custom reference. */
function referenceAssetPaths(p: Production): Array<{ id: string; rel: string }> {
  const out: Array<{ id: string; rel: string }> = [];
  const push = (id: string, rel?: string) => { if (rel) out.push({ id, rel }); };
  for (const c of p.characters ?? []) push(c.id, c.imagePath);
  for (const pr of p.products ?? []) push(pr.id, pr.imagePath);
  for (const r of p.references ?? []) { push(r.id, r.imagePath); push(r.id, r.mediaPath); }
  return out;
}

/** An external save landed on a reference file: re-apply it wherever it is
 *  piped to a shot's frame output, then tell the renderer to reload the
 *  reference pixels (and those board copies) — no whole-document reload, so
 *  unsaved renderer edits can't be clobbered. `quiet`: the change is the
 *  app's own (an undo or redo), so the log does not call it an external edit. */
function handleExternalRefChanges(productionId: string, changes: RefChange[], quiet = false): void {
  const p = productions.loadProduction(productionId);
  if (!p) return;
  const shots = p.scenes.flatMap((s) => s.shots);
  let touched = false;
  for (const change of changes) {
    const shotIds: string[] = [];
    for (const shot of shots) {
      if (shot.graphOutputSource !== "ref" || shot.graphOutputRefId !== change.id) continue;
      if (!refreshRefCopyFromFile(p, shot, change.rel)) continue;
      touched = true;
      if (resolveShotDisplay(shot).path) shotIds.push(shot.id);
    }
    safeSend("references:externalUpdate", {
      productionId,
      refId: change.id,
      refRel: change.rel,
      shotIds,
    } satisfies ReferencesExternalUpdate);
  }
  if (touched && !quiet) {
    safeSend("production:event", {
      id: productionId,
      message: `External edit applied — refreshed the storyboard frame for reference ${changes.map((c) => c.rel).join(", ")}`,
      level: "done",
    } satisfies ProductionEvent);
  }
}

const refWatcher = createRefWatcher(
  {
    loadProduction: (id) => productions.loadProduction(id),
    collectRefs: referenceAssetPaths,
    assetPath,
    stat: (abs) => {
      try {
        const st = fs.statSync(abs);
        return { mtimeMs: st.mtimeMs, size: st.size };
      } catch {
        return null;
      }
    },
    watchDir: (dir, onChange) => fs.watch(dir, () => onChange()),
  },
  handleExternalRefChanges
);

async function checkExternalEdits(): Promise<void> {
  for (const [key, w] of externalEditWatches) {
    let st: fs.Stats;
    try {
      st = fs.statSync(w.originalAbs);
    } catch {
      continue;
    }
    if (!(st.mtimeMs > w.mtimeMs + 50 || st.size !== w.size)) continue;
    const p = productions.loadProduction(w.productionId);
    if (!p) continue;
    const ok = regenerateBoardJpeg(p, w.originalRel, w.jpegRel);
    if (ok) {
      w.mtimeMs = st.mtimeMs;
      w.size = st.size;
      safeSend("board:externalUpdate", { productionId: w.productionId, jpegRel: w.jpegRel, originalRel: w.originalRel });
      safeSend("production:event", { id: w.productionId, message: `External edit applied — refreshed preview for ${w.jpegRel}`, level: "done" } satisfies ProductionEvent);
    }
  }
  // Catch any reference change the directory watchers missed while backgrounded.
  refWatcher.scan();
}

/** Open a data-URL image in the external editor via a temp file. */
async function openDataUrlExternally(win: BrowserWindow, dataUrl: string): Promise<void> {
  const bytes = dataUrlToBytes(dataUrl);
  if (!bytes || !bytes.length) throw new Error("Couldn't decode that image.");
  const comma = dataUrl.indexOf(",");
  const mime = comma !== -1 ? dataUrl.slice(5, comma).split(";")[0] : "image/png";
  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "png";
  const tmp = path.join(os.tmpdir(), `cascade-external-${Date.now()}.${ext}`);
  fs.writeFileSync(tmp, Buffer.from(bytes));
  await openWithExternalEditor(tmp);
}

/** Reveal a media file (a production's, a Mograph video's or 3D Suite's) in the OS file manager, selecting
 *  it when the platform supports it. No-op when it isn't a real file. */
function revealProductionFile(target: { productionId?: string; relPath?: string; src?: string }): void {
  try {
    const file = resolveProductionFile(target);
    if (!file) return;
    const own = appMediaFile(file);
    const p = own ? null : productions.loadProduction(file.productionId);
    const abs = own ?? (p ? assetPath(p, file.relPath) : null);
    if (abs && fs.existsSync(abs)) shell.showItemInFolder(abs);
  } catch { /* not a resolvable/contained file — nothing to reveal */ }
}

/** Open an image in the external editor. Accepts an explicit production file
 *  (`productionId`+`relPath`), an inline data URL, or a raw src URL (cascade-
 *  media / data: / http). Shared by every image context menu so "Edit
 *  externally" behaves identically no matter where the image lives. */
async function openImageExternally(win: BrowserWindow, target: { productionId?: string; relPath?: string; dataUrl?: string; src?: string }): Promise<void> {
  try {
    const file = resolveProductionFile(target);
    // A Mograph video's or 3D Suite's picture: the file itself (the folder also holds files tools wrote, so
    // only a picture goes to the image editor).
    const own = file && appMediaFile(file);
    if (own) {
      if (!mediaMimeForPath(own).startsWith("image/")) throw new Error(`Not a picture: ${file.relPath}`);
      if (!fs.existsSync(own)) throw new Error(`Image not found on disk: ${file.relPath}`);
      await openWithExternalEditor(own);
      return;
    }
    if (file) {
      const p = productions.loadProduction(file.productionId);
      if (!p) throw new Error("Production not found.");
      // Board frames: hand the original (high-quality) file to the editor, and
      // watch it so the JPEG preview is re-encoded when the user returns.
      const originalRel = originalForJpegRel(p, file.relPath);
      if (originalRel) {
        const originalAbs = assetPath(p, originalRel);
        if (fs.existsSync(originalAbs)) {
          trackExternalEdit(p, file.relPath, originalRel);
          await openWithExternalEditor(originalAbs);
          return;
        }
      }
      const abs = assetPath(p, file.relPath);
      if (!fs.existsSync(abs)) throw new Error(`Image not found on disk: ${file.relPath}`);
      // A reference image has no JPEG/original pair — `refWatcher` already
      // follows the open production's references, so opening it is enough.
      await openWithExternalEditor(abs);
      return;
    }
    if (target.dataUrl) {
      await openDataUrlExternally(win, target.dataUrl);
      return;
    }
    const src = target.src ?? "";
    if (src.startsWith("data:image/")) {
      await openDataUrlExternally(win, src);
      return;
    }
    if (/^https?:\/\//.test(src)) {
      void shell.openExternal(src);
      return;
    }
    throw new Error("No image to open — provide a production file or a data URL.");
  } catch (err) {
    void dialog.showMessageBox(win, {
      type: "error",
      title: "Couldn't open in external editor",
      message: String(err).replace(/^Error:\s*/, ""),
    });
  }
}

/** Copy an image to the OS clipboard from its own source: the production
 *  file on disk (preferring the full-res original behind a JPEG preview),
 *  an inline data URL, or a remote URL fetched here. Only when none of
 *  those decode does it fall back to `copyImageAt(x, y)` page hit-testing —
 *  that used to be the ONLY path, and it silently no-ops whenever the
 *  point is covered (e.g. by the still-open custom context menu) or the
 *  layout shifted between right-click and menu choice. */
async function copyImageToClipboard(win: BrowserWindow, target: CopyImageTarget): Promise<void> {
  const fallbackToCoords = (): void => {
    if (typeof target.x === "number" && typeof target.y === "number") {
      win.webContents.copyImageAt(target.x, target.y);
    }
  };
  try {
    const source = classifyCopyImageSource(target);
    let img: Electron.NativeImage | null = null;
    if (source.kind === "file") {
      // A Mograph video's or 3D Suite's picture is its own file; a production's may have an original behind it.
      const own = appMediaFile(source.file);
      const p = own ? null : productions.loadProduction(source.file.productionId);
      const candidates: string[] = own ? [own] : [];
      if (p) {
        const originalRel = originalForJpegRel(p, source.file.relPath);
        if (originalRel) candidates.push(assetPath(p, originalRel));
        candidates.push(assetPath(p, source.file.relPath));
      }
      for (const abs of candidates) {
        if (!fs.existsSync(abs)) continue;
        const candidate = nativeImage.createFromPath(abs);
        if (!candidate.isEmpty()) { img = candidate; break; }
      }
    } else if (source.kind === "dataUrl") {
      const bytes = dataUrlToBytes(source.dataUrl);
      if (bytes && bytes.length) img = nativeImage.createFromBuffer(Buffer.from(bytes));
    } else if (source.kind === "url") {
      const res = await fetch(source.url, { signal: AbortSignal.timeout(15_000) });
      if (res.ok) img = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
    }
    if (img && !img.isEmpty()) {
      clipboard.writeImage(img);
      return;
    }
    fallbackToCoords();
  } catch {
    fallbackToCoords();
  }
}

/** Pop the right-click menu for an image or video: Save as… / Copy image /
 *  Edit externally / Open file folder. This is the single menu builder — the
 *  native `context-menu` event and the renderer-triggered `image:showMenu` IPC
 *  both funnel through it, so every media element in the app gets the same
 *  options with the same wording. `edit` pins the full-res target when the
 *  renderer knows it; `previewOf` names the file a picture stands for (see
 *  `mediaMenuTargets`); "Open file folder" only appears for real files on
 *  disk (not inline data URLs or remote links). */
function popMediaContextMenu(win: BrowserWindow, opts: { media: "image" | "video"; src: string; x: number; y: number; edit?: { productionId: string; relPath: string } | { dataUrl: string }; previewOf?: string }): void {
  const src = opts.src;
  const isVideo = opts.media === "video";
  const targets = mediaMenuTargets(opts);
  const editorLabel = externalEditorLabel(settings.getExternalEditor());
  const fileTarget = targets.folder;
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: isVideo ? MEDIA_MENU_LABELS.saveVideoAs : MEDIA_MENU_LABELS.saveImageAs,
      click: () => win.webContents.downloadURL(src), // triggers the native save dialog
    },
  ];
  if (!isVideo) {
    template.push({
      label: MEDIA_MENU_LABELS.copyImage,
      click: () => {
        void copyImageToClipboard(win, {
          src,
          productionId: opts.edit && "relPath" in opts.edit ? opts.edit.productionId : undefined,
          relPath: opts.edit && "relPath" in opts.edit ? opts.edit.relPath : undefined,
          dataUrl: opts.edit && "dataUrl" in opts.edit ? opts.edit.dataUrl : undefined,
          x: opts.x,
          y: opts.y,
        });
      },
    });
  }
  const editTarget = targets.edit;
  if (editTarget) {
    template.push({
      label: editorLabel,
      click: () => {
        void openImageExternally(win, editTarget);
      },
    });
  }
  if (fileTarget) {
    template.push({ type: "separator" }, {
      label: MEDIA_MENU_LABELS.openFolder,
      click: () => revealProductionFile(fileTarget),
    });
  }
  Menu.buildFromTemplate(template).popup();
}

/**
 * One live chat = one in-memory session + a lazy Agent. Keeping every open/
 * background chat here (instead of a single global agent) is what lets chats
 * stream in parallel and survive being switched away from.
 */
interface LiveChat {
  session: import("./sessions.js").SessionFile;
  agent: Agent | null;
  running: boolean;
  /** Bumped on stop/new-send so a superseded in-flight send can't clobber state. */
  sendToken: number;
  /** The agent running the current request (`agent` may be replaced while it runs), for Stop to save its history. */
  turnAgent?: Agent | null;
}
const chats = new Map<string, LiveChat>();
/** Chats whose agent rebuild was deferred because a turn was running: a
 *  follower chat when the active production changed (see `rebindFollowChats`),
 *  any chat when the team's settings did (see `resetAgentsBetweenTurns`). */
const deferredProductionRebind = new Set<string>();
/** Per-model vision capability, recorded from each `models:list` response so
 *  agent construction (synchronous) can decide whether to attach the on-demand
 *  vision tools. Unknown models default to no vision (tools omitted). */
const modelVisionCache = new Map<string, boolean>();
/** Per-model token prices (USD per million), recorded from the same listing,
 *  for a provider that lists prices but does not report what a request cost. */
const modelRatesCache = new Map<string, { input: number | null; output: number }>();
/** The currently-focused chat id (what the transcript sidebar shows). */
let curId: string | null = null;
/** Chat's cost readout: each chat's model calls for the reply in progress. */
const replyCalls = new ReplyCalls();

/**
 * A chat agent's event, on its way to the window. Every model call is counted for the readout; when the reply
 * ends (its last event is agent-done, or an error such as Stop), its usage line goes out first, so the window
 * shows it under the reply and saves it with the transcript.
 */
function forwardChatEvent(entry: LiveChat, e: AgentEvent): void {
  const id = entry.session.id;
  if (e.type === "turn-done") replyCalls.add(id, "agent", e.model ?? settings.getModel(), e.usage);
  else if (e.type === "usage") replyCalls.add(id, e.purpose, e.model, e.usage);
  else if (e.type === "agent-done" || e.type === "error") closeReplyUsage(entry);
  sendAgentEvent(id, e as AgentEventIpc);
}

/** The reply ended (or was stopped): add its calls to the chat's total and send its usage line, if it made any. */
function closeReplyUsage(entry: LiveChat): void {
  const calls = replyCalls.take(entry.session.id);
  if (!calls.length) return;
  const estimate = estimateCalls(calls, (model) => modelRatesCache.get(model));
  entry.session.usage = addToChat(entry.session.usage, calls, estimate);
  sendAgentEvent(entry.session.id, { type: "turn-usage", calls, estimateUsd: estimate, chat: entry.session.usage });
}

/** Ensure a session id has a live entry (loading it from disk if needed). */
function live(id: string): LiveChat {
  let e = chats.get(id);
  if (!e) {
    const loaded = sessions.loadSession(id) ?? sessions.newSessionFile(settings.getWorkspace(), null, settings.getFollowProduction(), settings.getAutonomousByDefault());
    e = { session: loaded, agent: null, running: false, sendToken: 0 };
    chats.set(id, e);
  }
  return e;
}

function cur(): LiveChat | null {
  return curId ? chats.get(curId) ?? null : null;
}

function broadcastSessions(): void {
  safeSend("sessions:updated", sessions.listSessions());
}

/** Working folder for a given chat: following the active production wins, then
 *  pure chat, then per-session, then the default. */
function workspaceFor(e: LiveChat | null): string | null {
  if (!e) return null;
  return sessions.resolveWorkspace(e.session, activeProductionFolder(), settings.getWorkspace());
}

/** The active Production Assistant project (id/name/folder), or null. */
function activeProduction(): ActiveProductionInfo | null {
  const id = settings.getActiveProductionId();
  if (!id) return null;
  const meta = productions.getProductionMeta(id);
  return meta ? { id: meta.id, name: meta.name, folder: meta.folder } : null;
}

function activeProductionFolder(): string | null {
  return activeProduction()?.folder ?? null;
}

/** The production a folder is, or is inside (the nearest one), or null. */
function productionOfFolder(folder: string): { id: string; name: string; folder: string } | null {
  const inside = productions.listProductions().filter((p) => {
    if (!p.folder) return false;
    const rel = path.relative(path.resolve(p.folder), path.resolve(folder));
    // (A folder inside whose name begins with two dots, "..drafts", is inside.)
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  });
  const nearest = inside.sort((a, b) => path.resolve(b.folder).length - path.resolve(a.folder).length)[0];
  return nearest ? { id: nearest.id, name: nearest.name, folder: nearest.folder } : null;
}

/** Whether a chat's production tools may make changes: it follows a production, its folder is (inside) a
 *  production's, or the film skill was loaded for one of its requests. */
function filmPipelineOn(e: LiveChat): boolean {
  if (e.session.followProduction || e.session.filmPipeline) return true;
  const ws = workspaceFor(e);
  if (!ws) return false;
  return productionOfFolder(ws) !== null;
}

/** Rebuild the agents of chats whose folder mirrors the active production.
 *  A chat mid-turn is NOT stopped here (that would abort the running agent —
 *  e.g. the `cascade_create_production` tool switching the active production
 *  while the agent is executing); it is deferred until its turn ends. */
function rebindFollowChats(): void {
  for (const e of chats.values()) {
    if (!e.session.followProduction) continue;
    if (e.running) {
      deferredProductionRebind.add(e.session.id);
      continue;
    }
    e.agent?.stop();
    e.agent = null;
  }
}

/** Tell the renderer the current chat's folder binding may have changed. */
function emitWorkspaceChanged(): void {
  safeSend("workspace:changed", undefined);
}

/** Record which production is open; re-point follower chats when it changes. */
function setActiveProduction(id: string | null): void {
  if (settings.getActiveProductionId() === id) return;
  settings.setActiveProductionId(id);
  rebindFollowChats();
  emitWorkspaceChanged();
}

// ---- approval and verification consent cards (user-prompts.ts) -------------
// A card is answered by the user, or withdrawn when the request that asked stops: then it is denied and taken off the
// screen. A Stop withdraws its own request's cards only; another surface's card stays up, waiting.

/** Flash the taskbar icon so a card that comes up while the app is in the background gets noticed. */
const flashIfAway = (): void => {
  if (win && !win.isFocused() && !detached?.isFocused()) win.flashFrame(true);
};
/**
 * An approval card shows on the main window and on the detached one while it is open: an assistant may be working in
 * either (Mograph Suite popped out). Answered on one, it leaves the other.
 */
const approvalCard = (channel: "approval:request" | "approval:cancel", payload: unknown): void => {
  win?.webContents.send(channel, payload);
  detached?.showCard(channel, payload);
};
const stopFlashIfAnswered = (): void => {
  if (approvals.waiting() === 0 && verifications.waiting() === 0) win?.flashFrame(false);
};
const approvals = createUserPrompts<{ tool: string; summary: string; detail: string; paid?: boolean }, ApprovalDecisionIpc>(
  {
    show: (card) => {
      approvalCard("approval:request", card);
      flashIfAway();
    },
    hide: (id) => approvalCard("approval:cancel", id),
    settled: stopFlashIfAnswered,
  },
  "deny"
);
const verifications = createUserPrompts<{ commands: VerifyCommandIpc[] }, VerificationDecisionIpc>(
  {
    show: (card) => {
      win?.webContents.send("verification:request", card);
      flashIfAway();
    },
    hide: (id) => win?.webContents.send("verification:cancel", id),
    settled: stopFlashIfAnswered,
  },
  "deny"
);

/** `signal`: the asking request's Stop; once it stops, this card is withdrawn (denied), and no other. */
function requestApprovalFromUser(req: { tool: string; summary: string; detail: string; paid?: boolean }, signal?: AbortSignal) {
  return approvals.ask(req, { signal });
}

/** Ask the user once whether the agent may auto-run detected checks. `chatId`: the chat asking (its Stop withdraws it). */
function requestVerificationFromUser(commands: VerifyCommandIpc[], chatId: string) {
  return verifications.ask({ commands }, { owner: chatId });
}

/** The per-chat store backing the verification-consent decision. */
function verificationStoreFor(entry: LiveChat): VerificationConsentStore {
  return {
    getWorkspaceCommands: (ws) => settings.getVerifyCommands(ws),
    setWorkspaceCommands: (ws, cmds) => settings.setVerifyCommands(ws, cmds),
    getSessionCommands: () => (entry.session.verifyCommands?.length ? entry.session.verifyCommands : null),
    setSessionCommands: (cmds) => {
      entry.session.verifyCommands = cmds;
      sessions.saveSession(entry.session);
    },
    isDeclined: () => entry.session.verifyDeclined === true,
    setDeclined: () => {
      entry.session.verifyDeclined = true;
      sessions.saveSession(entry.session);
    },
  };
}

// ---- agent lifecycle ------------------------------------------------------
/** Working folder for the current chat: per-session first, default second. */
function effectiveWorkspace(): string | null {
  return workspaceFor(cur());
}

function isToolAllowed(name: string, allowed: "all" | string[]): boolean {
  if (allowed === "all") return true;
  if (allowed.includes(name)) return true;
  for (const pat of allowed) {
    if (pat.endsWith("__*")) {
      const prefix = pat.slice(0, -1); // keep "__"
      if (name.startsWith(prefix)) return true;
    }
    if (pat.endsWith("*") && !pat.includes("__")) {
      if (name.startsWith(pat.slice(0, -1))) return true;
    }
  }
  return false;
}

function filterTools(
  tools: Record<string, AgentTool>,
  allowed: "all" | string[]
): Record<string, AgentTool> {
  if (allowed === "all") return { ...tools };
  const out: Record<string, AgentTool> = {};
  for (const [k, v] of Object.entries(tools)) {
    if (isToolAllowed(k, allowed)) out[k] = v;
  }
  return out;
}

/** Build the vision-tools host: real screen capture + image encoding. Injected
 *  into `makeVisionTools` so the tool module stays testable without Electron. */
function makeVisionHost(): VisionHost {
  return {
    captureDisplay: () => capturePrimaryDisplay(),
    saveCapture: (dataUrl, workspaceRoot) => {
      const dir = path.join(workspaceRoot, "cascade-images");
      fs.mkdirSync(dir, { recursive: true });
      const name = `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      fs.writeFileSync(path.join(dir, name), Buffer.from(b64, "base64"));
      return `cascade-images/${name}`;
    },
    toModelImage: (bytes, mime) => {
      try {
        const img = nativeImage.createFromBuffer(bytes);
        if (!img.isEmpty()) {
          const { width, height } = img.getSize();
          const long = Math.max(width, height);
          const resized = long > 1024 ? img.resize(width >= height ? { width: 1024 } : { height: 1024 }) : img;
          return `data:image/jpeg;base64,${resized.toJPEG(82).toString("base64")}`;
        }
      } catch {
        /* fall through to the raw bytes */
      }
      return `data:${mime};base64,${bytes.toString("base64")}`;
    },
  };
}

/**
 * The chat's saved history, for a new agent. A history compacted before 2026-12-04 lost the user's earlier
 * messages: the chat still shows them, so they go back in. `sending` is the message about to be sent (not an
 * earlier one, should the chat already show it).
 */
function historyFor(entry: LiveChat, sending?: string): ChatMessage[] {
  const said = entry.session.display.flatMap((d) => (d.kind === "user" ? [d.text] : []));
  if (sending !== undefined && said[said.length - 1] === sending) said.pop();
  const history = restoreUserMessages(entry.session.history, said);
  if (history !== entry.session.history) mainLog(`[chat ${entry.session.id}] gave the history back the user's messages an earlier compaction removed`);
  return history;
}

/** Create (lazily) the Agent that streams a specific chat, bound to its entry. `sending`: see historyFor. */
function ensureAgent(entry: LiveChat, sending?: string): Agent {
  const apiKey = settings.getApiKey();
  if (!apiKey) throw new Error("NO_API_KEY");
  const workspace = workspaceFor(entry);
  if (!entry.agent) {
    // Pure chat: no folder selected → web-chat-like mode with no tools at all.
    if (!workspace) {
      const pureAgent = new Agent({
        apiKey,
        model: settings.getModel(),
        baseUrl: settings.getBaseUrl(),
        helperModel: settings.getHelperModel(),
        ...agentContext(),
        pureChat: true,
        requestApproval: (req, signal) => requestApprovalFromUser(req, signal),
        onEvent: (e) => {
          if (entry.agent === pureAgent) forwardChatEvent(entry, e);
        },
        log: (line) => mainLog(`[chat ${entry.session.id}] ${line}`),
      });
      pureAgent.loadHistory(historyFor(entry, sending));
      entry.agent = pureAgent;
      return pureAgent;
    }
    const agentId = (entry.session.agentId as string | null) ?? null;
    const agentMeta = agentId ? agents.getAgentMeta(agentId) : null;
    const agentPrompt = agentId ? agents.getAgentPrompt(agentId) : "";
    const agentModel = agentMeta?.model;
    const allowedTools: "all" | string[] = agentMeta?.allowedTools ?? "all";
    // If agent was deleted, quietly fall back to Default for this chat.
    if (agentId && !agentMeta) {
      entry.session.agentId = null;
      sessions.saveSession(entry.session);
    }

    const skillsDir = path.join(app.getPath("userData"), "skills");
    const skillsList = loadSkills(skillsDir);
    const openArtUpload = makeOpenArtUploadTool(win, mcp, (dataUrl, filename) => {
      entry.session.mentionImages = [...(entry.session.mentionImages ?? []), dataUrl];
      win?.webContents.send("mention:added", { sessionId: entry.session.id, dataUrl, filename });
    });
    const mcpTools = mcp.getTools();
    // Every connected server; those marked "On demand" wait until the user names them (as in Mograph Suite).
    const mcpSet = splitMcpTools(mcpTools, settings.getMcpOnDemand());
    let extraTools: Record<string, AgentTool> = { ...mcpSet.tools };
    let lazyTools: Record<string, AgentTool> = { ...mcpSet.lazy };
    lazyTools["openart_upload_reference"] = openArtUpload;
    if (skillsList.length) {
      // The model says why it reads a skill (shown on the tool's card); the film pipeline's skill only while it is on.
      extraTools["read_skill"] = makeReadSkillTool(skillsDir, {
        requireReason: true,
        refuse: (label) => (label === FILM_SKILL && !filmPipelineOn(entry) ? `${FILM_SKILL} is not given out now: ${PIPELINE_OFF}` : null),
      });
    }
    // Production Assistant tools (built in registerIpc): let the chat agent create and drive a Cascade production
    // so assets land in its folder. Those that make changes run only while the film pipeline is on for this chat.
    for (const [name, tool] of Object.entries(gateProductionTools(agentProductionTools, () => filmPipelineOn(entry)))) extraTools[name] = tool;
    // Pictures with the selected art generator, saved in the chat's folder: no production needed, so not behind the
    // film pipeline's gate.
    for (const [name, tool] of Object.entries(chatImages?.tools ?? {})) extraTools[name] = tool;
    // Session todo list (step 02): same tool names as core's workspace-backed
    // defaults, so these session-scoped versions shadow them for app chats.
    // Reads the entry's session id live; emits todos:changed after persisting.
    const sessionTodos = makeSessionTodoTools(
      () => entry.session.id,
      (tasks) => {
        win?.webContents.send("todos:changed", { sessionId: entry.session.id, tasks });
      }
    );
    extraTools["todo_read"] = sessionTodos.todo_read;
    extraTools["todo_write"] = sessionTodos.todo_write;
    // Session goal (step 08): same tool names as core's workspace-backed
    // defaults, so these session-scoped versions shadow them for app chats.
    const sessionGoals = makeSessionGoalTools(
      () => entry.session.id,
      (goal) => {
        win?.webContents.send("goals:changed", { sessionId: entry.session.id, goal });
      }
    );
    extraTools["goal_read"] = sessionGoals.goal_read;
    extraTools["goal_set"] = sessionGoals.goal_set;
    extraTools["goal_update_status"] = sessionGoals.goal_update_status;
    if (mcpTools["openart__openart_upload_pick"]) {
      lazyTools["openart__openart_upload_pick"] = openArtUpload;
    }
    // Apply per-agent allowlist
    if (allowedTools !== "all") {
      // also filter built-ins: TOOLS are injected inside Agent via config.extraTools? No,
      // Agent always includes TOOLS internally; filter via extraTools would miss them.
      // So we pass an explicit extraTools that includes filtered built-ins by
      // signaling via a synthetic "builtin" filter: the Agent's TOOLS will be
      // filtered by wrapping. Simplest: pass filtered built-ins as extraTools
      // and let Agent merge — but Agent's TOOLS are always present.
      // Instead, filter after construction by removing disallowed definitions.
      // For now, filter the MCP sets; built-in filtering is applied by pruning
      // the Agent's toolDefinitions post-construction (see below).
    }
    // On-demand vision tools (view_image + capture_screen): offered only when
    // the active model can actually see images (its flag was recorded from the
    // last models:list). `capture_screen` is additionally gated by the Settings
    // toggle. The core loop only feeds modelImages back when visionEnabled.
    // An agent's own model too is one the team allows, or the team's default.
    const effModel = agentModel ? settings.allowedModel(agentModel) : settings.getModel();
    const visionOn = modelVisionCache.get(effModel) === true;
    if (visionOn) {
      const visionTools = makeVisionTools(makeVisionHost(), { capture: settings.getScreenCaptureEnabled() });
      for (const [name, tool] of Object.entries(visionTools)) extraTools[name] = tool;
    }
    extraTools = filterTools(extraTools, allowedTools);
    lazyTools = filterTools(lazyTools, allowedTools);

    const lazyNotes = lazyGroupNotes(lazyTools);

    // Filter built-in tools if agent restricts them
    const builtinAllowed = (name: string) => isToolAllowed(name, allowedTools);

    const thisAgent = new Agent({
      apiKey,
      // An empty agent model means "follow the app default".
      model: effModel,
      baseUrl: settings.getBaseUrl(),
      helperModel: settings.getHelperModel(),
      workspaceRoot: workspace,
      agentPrompt: agentPrompt || undefined,
      skills: skillsList,
      planMode: !!entry.session.planMode,
      autonomousMode: !!entry.session.autonomousMode,
      visionEnabled: visionOn,
      maxIterations: settings.getMaxIterations(),
      ...agentContext(),
      // A request that names a skill, or says a film skill's trigger phrase, loads it; the chat says which and why.
      // The film skill where its tools are offered, any other where read_skill is (the agent's allowlist decides).
      skillRouting: {
        skills: chatRoutableSkills(skillsDir, (tool) => !!extraTools[tool]),
        load: (label) => skillInstructions(skillsDir, label),
        onRoute: (route) => {
          if (route.skill !== FILM_SKILL || entry.session.filmPipeline) return;
          entry.session.filmPipeline = true;
          sessions.saveSession(entry.session);
        },
      },
      sandbox: settings.getSandboxMode(),
      // Session grants persisted on the chat file survive this rebuild, so an
      // "always allow" decision doesn't get asked for again after a production
      // switch or settings change.
      initialAllowedTools: entry.session.allowedTools ?? [],
      initialAllowedGroups: entry.session.allowedToolGroups ?? [],
      onApprovalGrant: (grant) => {
        entry.session.allowedTools ??= [];
        entry.session.allowedToolGroups ??= [];
        if (grant.kind === "tool") {
          if (!entry.session.allowedTools.includes(grant.value)) entry.session.allowedTools.push(grant.value);
        } else if (!entry.session.allowedToolGroups.includes(grant.value)) {
          entry.session.allowedToolGroups.push(grant.value);
        }
        sessions.saveSession(entry.session);
      },
      // Automated verification feedback: the first successful mutation asks the
      // user once whether detected checks (typecheck/lint/test) may auto-run;
      // the decision is persisted per workspace or per session, and nothing runs
      // when no config/detection exists.
      resolveVerification: makeVerificationResolver({
        workspace,
        store: verificationStoreFor(entry),
        prompt: (commands) => requestVerificationFromUser(commands, entry.session.id),
      }),
      // Feed-forward: tell the model which checks exist once the user has
      // approved them (session grant or workspace grant).
      verificationCommands: (
        entry.session.verifyCommands?.length
          ? entry.session.verifyCommands
          : (settings.getVerifyCommands(workspace) ?? [])
      ).map((c) => c.name),
      // Formatting is the harness's job: Prettier runs on each edited file when
      // the workspace has it installed (silent no-op otherwise).
      formatFile: prettierFormat,
      extraTools,
      lazyTools,
      lazyGroupNotes: lazyNotes,
      requestApproval: (req, signal) => requestApprovalFromUser(req, signal),
      onEvent: (e) => {
        if (entry.agent === thisAgent) forwardChatEvent(entry, e);
      },
      log: (line) => mainLog(`[chat ${entry.session.id}] ${line}`),
    });
    // Prune built-in tool definitions if agent has a restricted allowlist
    if (allowedTools !== "all") {
      // @ts-ignore — reach into private for filtering (same process)
      const t = (thisAgent as unknown as { tools: Record<string, AgentTool>; toolDefinitions: import("@core").ToolDefinition[] });
      for (const k of Object.keys(t.tools)) {
        if (!builtinAllowed(k) && !extraTools[k] && !lazyTools[k]) {
          // This is a built-in that the agent didn't allow
          if (["read_file","write_file","edit_file","list_directory","glob","grep","run_command","read_skill","todo_read","todo_write","goal_read","goal_set","goal_update_status"].includes(k)) {
            delete t.tools[k];
          }
        }
      }
      // Filtered, not rebuilt: the agent keeps its definitions in name order, so the cached part of each
      // request (which they open) stays the same between two builds of the agent.
      t.toolDefinitions = t.toolDefinitions.filter((d) => t.tools[d.function.name]);
    }
    entry.agent = thisAgent;
    entry.agent.loadHistory(historyFor(entry, sending));
  }
  return entry.agent;
}

/** Prompt caching (only where the endpoint speaks the Anthropic API) and the compaction threshold, for an agent
 *  built now (Settings → Advanced → Agent). */
function agentContext(): { promptCache: { ttl: "1h" | "5m" } | false; compactAtTokens: number } {
  return settings.contextFor(protocolForBaseUrl(settings.getBaseUrl()) === "anthropic");
}

/** Drop every live agent (settings/workspace/model changed); histories live in session files. */
function resetAllAgents() {
  for (const e of chats.values()) {
    e.agent?.stop();
    e.agent = null;
  }
  // The Mograph and 3D agents use the same provider, model and key.
  mograph?.resetAgents();
  model3d?.resetAgent();
}

/** Where Cascade keeps the Forma it fetched (never part of Cascade: see forma-setup.ts). */
const formaDir = (): string => path.join(app.getPath("userData"), "forma-3d");
/** Fetch the Forma this Cascade names into that folder, unless it is there already. Gives what starts it. */
const fetchForma = (dir: string) => setUpForma({ dir, node: nodeWithNpm(bundledTool("node", exeName("node")), process.env.PATH) });

/**
 * Rebuild every agent without cutting a reply short (the team's settings
 * changed, or a tool set arrived by itself): an idle chat's at once, an
 * answering chat's when its turn ends. Mograph's and 3D Suite's wait for their
 * own requests the same way.
 */
function resetAgentsBetweenTurns() {
  for (const e of chats.values()) {
    if (e.running) {
      deferredProductionRebind.add(e.session.id);
      continue;
    }
    e.agent?.stop();
    e.agent = null;
  }
  mograph?.resetAgents();
  model3d?.resetAgent();
}

/** Provider-aware prompt for a missing API key (label comes from the registry). */
function apiKeyRequired(): string {
  return `Add your ${getProvider(settings.getProviderId())?.label ?? "LLM provider"} API key in Settings first.`;
}

/**
 * Ask the cheap model to name a conversation from its history, then persist
 * and broadcast it. `force` controls whether an already-named chat is
 * overwritten: auto-naming (force=false) only names chats that are still
 * "New chat", while the explicit right-click refresh (force=true) re-derives
 * the name unconditionally. Returns the new title, or null if nothing changed.
 */
async function applyChatTitle(history: ChatMessage[], targetId: string, force: boolean): Promise<string | null> {
  const apiKey = settings.getApiKey();
  if (!apiKey) return null;
  const client = new ChatClient(apiKey, settings.getBaseUrl());
  let paid: CallUsage | null = null;
  const title = await suggestChatTitle(history, client, settings.getHelperModel(), (usage, model) => (paid = { purpose: "title", model, usage }));
  const entry = chats.get(targetId) ?? null;
  const loaded = entry ? entry.session : sessions.loadSession(targetId);
  if (!loaded) return null;
  // The call is paid for even when its answer is not used: it counts toward the chat's total.
  if (paid) {
    loaded.usage = addToChat(loaded.usage, [paid], estimateCalls([paid], (model) => modelRatesCache.get(model)));
    sendAgentEvent(targetId, { type: "chat-usage", chat: loaded.usage });
    if (title === "New chat") sessions.saveSession(loaded);
  }
  if (title === "New chat") return null;
  if (!force && loaded.title !== "New chat") return loaded.title; // auto-name: don't clobber a real name
  loaded.title = title;
  if (entry) sessions.saveSession(entry.session);
  else sessions.saveSession(loaded);
  win?.webContents.send("session:renamed", { id: targetId, title });
  return title;
}

/** Fire-and-forget auto-name right after a chat's first request. Never rejects:
 *  a failed title call must not surface as an unhandled rejection. */
function autoNameSession(entry: LiveChat): Promise<string | null> {
  return applyChatTitle(entry.session.history, entry.session.id, false).catch(() => null);
}

// ---- IPC ------------------------------------------------------------------
function registerIpc() {
  // App-wide undo: hook the document-save funnel before any handler can
  // write. State changes broadcast to every window (main + detached
  // share the one main-side history) and refresh the Edit menu.
  installProductionHistory((productionId, state) => {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("production:historyChanged", { productionId, ...state });
      } catch { /* a destroyed window must not break the broadcast */ }
    }
    if (settings.getActiveProductionId() === productionId) {
      historyMenuState = state;
      installApplicationMenu();
    }
  });
  // Every successful generation feeds the expenses ledger, which prices it
  // against the user's rules and keeps the CSV tally in sync.
  // The CLI binaries (Higgsfield/OpenArt CLI transports): an explicit
  // Settings path wins; otherwise a PATH probe (`where`/`which`, no network).
  // Resolution is async AND maps npm `.cmd` shims to their real vendor
  // binary (spawning a shim shell-free fails with EINVAL), so the sync
  // getters below serve the last RESOLVED path — never the raw Settings
  // string. `refresh*CliBinary` re-resolves on startup, on every Settings
  // path save, and on every status check, so installing a CLI (or fixing
  // its path) after launch is picked up without a restart. Lazy getters so
  // a Settings change applies without rebuilding providers.
  let higgsCliPathCache: string | null | undefined;
  let higgsCliCustomCache: { raw: string; resolved: string | null } | null = null;
  const refreshHiggsCliBinary = async (): Promise<string | null> => {
    const custom = settings.getHiggsfieldCliBinary();
    const resolved = await resolveHiggsfieldCliBinary(custom).catch(() => null);
    if (custom) higgsCliCustomCache = { raw: custom, resolved };
    else higgsCliPathCache = resolved;
    return resolved;
  };
  void refreshHiggsCliBinary();
  const higgsCliBinary = (): string | null => {
    const custom = settings.getHiggsfieldCliBinary();
    if (custom) return higgsCliCustomCache?.raw === custom ? higgsCliCustomCache.resolved : null;
    return higgsCliPathCache ?? null;
  };
  let openArtCliPathCache: string | null | undefined;
  let openArtCliCustomCache: { raw: string; resolved: string | null } | null = null;
  const refreshOpenArtCliBinary = async (): Promise<string | null> => {
    const custom = settings.getOpenArtCliBinary();
    const resolved = await resolveOpenArtCliBinary(custom).catch(() => null);
    if (custom) openArtCliCustomCache = { raw: custom, resolved };
    else openArtCliPathCache = resolved;
    return resolved;
  };
  void refreshOpenArtCliBinary();
  const openArtCliBinary = (): string | null => {
    const custom = settings.getOpenArtCliBinary();
    if (custom) return openArtCliCustomCache?.raw === custom ? openArtCliCustomCache.resolved : null;
    return openArtCliPathCache ?? null;
  };
  const providers = createProviders(mcp, { onGeneration: (meta) => ledger.recordGeneration(meta, settings.getHiggsfieldCreditUsd()) }, higgsCliBinary, openArtCliBinary);
  // The active media vendor (OpenArt/Higgsfield/Higgsfield CLI) — a global setting resolved
  // per call, so every generation flow follows a Settings change immediately.
  const media = (): MediaProvider => providers[resolveProviderId(settings.getMediaProvider())];
  /** Tell EVERY window its model lists are stale (DOM events don't cross
   *  BrowserWindows, so a detached canvas would otherwise keep serving a
   *  pre-discovery catalog). */
  const broadcastModelsChanged = () => {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("media:modelsChanged");
      } catch { /* a destroyed window must not break the broadcast */ }
    }
  };
  /** Force a fresh model discovery for every vendor that tracks it, then
   *  broadcast so pickers, the customizer, and Settings all re-read. Runs
   *  after every MCP (re)connect — connection alone must never leave the
   *  app "connected" with zero models behind it. Failures land in the
   *  provider's discovery state (Settings shows them), never silently. */
  const rediscoverMediaModels = () => {
    for (const id of PROVIDER_IDS) {
      const p = providers[id];
      if (!p.modelDiscovery) continue;
      void (async () => {
        try {
          p.refreshProbes?.();
          await p.listModelChoices();
        } catch (e) {
          console.warn(`[media] ${id} model discovery failed: ${String(e)}`);
        }
        broadcastModelsChanged();
      })();
    }
  };
  mcp.onReloaded = () => {
    rediscoverMediaModels();
    // Servers connect in the background (at startup a command server can take seconds): a Mograph agent built
    // meanwhile has none of their tools. A running request finishes on the agent it started with.
    mograph?.resetAgents();
    // The tab's own servers restart only if a ticked server's entry changed.
    model3d?.serversChanged();
    // Settings → Accounts: the MCP sign-in lines follow the servers' new states.
    accounts?.recheck("mcp");
  };
  /** MCP statuses for the renderer, with media-backed servers carrying
   *  their model-discovery truth alongside the transport state. */
  const mcpStatusesIpc = (): McpStatusIpc[] =>
    mcp.getStatuses().map((s) => {
      if (s.status !== "connected") return s;
      const provider = (PROVIDER_IDS as readonly string[]).includes(s.name)
        ? providers[s.name as MediaProviderId]
        : undefined;
      const discovery = provider?.modelDiscovery?.();
      return discovery ? { ...s, discovery } : s;
    });
  // Per-model routing: an explicit `higgsfield:…` pick rides Higgsfield even
  // when the global is OpenArt (and vice versa via the active fallback), so a
  // saved cross-vendor pick can't silently fall back to the active vendor's
  // first model. "auto"/empty defers to the global.
  const mediaFor = (model?: string): MediaProvider =>
    mediaForModel(providers, resolveProviderId(settings.getMediaProvider()), model);
  // What each provider's pickers offer, and the model a request that names
  // none is sent with (Settings → Default Models; see ./default-models.ts).
  const modelLists = createModelLists({
    providers,
    activeId: () => resolveProviderId(settings.getMediaProvider()),
    hidden: settings.getHiddenMediaModels,
    kinds: settings.getModelKindOverrides,
    surfaces: settings.getModelSurfaces,
    order: settings.getMediaModelOrder,
    defaults: settings.getDefaultMediaModels,
  });
  const { defaultModelFor, modelOrDefault, imageDefaultFor } = modelLists;
  // No-music instruction (Settings → Media & Storage, ON by default):
  // appended to the SUBMITTED prompt of every video generation below —
  // classic and node view, every backend (all submits resolve through
  // MediaProvider here). `clean.prompt` is the per-submit copy, so the
  // prompt stored on the shot/node/block is never rewritten; the take
  // history honestly records what was sent, like the 720p ref swaps.
  // Image submits never call this. The draft-finalize submit sends no
  // prompt at all and is deliberately excluded.
  const withNoMusicInstruction = (prompt: string): string =>
    appendNoMusicInstruction(prompt, settings.getAppendNoMusicToVideoPrompts());

  // IPC channels are declared in the shared contract (shared/ipc.ts), which the
  // preload adapter also consumes — so adding a channel means editing one map,
  // not three files. These wrappers enforce the contract on the main side: an
  // undeclared channel (or a declared channel with no handler) fails loudly
  // instead of silently breaking the renderer.
  const ipcHandlers = new Set<string>();
  // The raw handlers, kept so first-party host code (the Production Assistant
  // agent tools) can invoke a production operation directly without a renderer
  // round-trip or the sender/schema gate. Only mapped channels are reachable.
  const ipcListeners = new Map<string, (event: any, ...args: any[]) => unknown>();

  // ---- Main job ledger (architecture hardening WS3) -----------------------
  // One authoritative lifecycle for every generation job. Every generation
  // channel passing through `handle` is recorded here (queued → running →
  // succeeded/failed); renderers subscribe to snapshots so busy/result state
  // is identical across windows and survives a reload. Non-terminal jobs are
  // persisted to userData so a crash leaves them as `interrupted` — visible and
  // recoverable (paired with the pending*/recheck affordances), never a
  // silent drop or an indefinite spinner.
  const jobLedgerFile = path.join(app.getPath("userData"), "jobs.json");
  const jobLedger = createJobLedger({
    // Resume only where the provider can look a task up by id.
    canResume: (j) => capabilitiesFor(j.provider).canResume,
    persist(active) {
      try {
        const tmp = `${jobLedgerFile}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(active), "utf8");
        fs.renameSync(tmp, jobLedgerFile);
      } catch { /* persistence is best-effort; losing it only loses recovery metadata */ }
    },
    loadPersisted() {
      try {
        const parsed = JSON.parse(fs.readFileSync(jobLedgerFile, "utf8"));
        return Array.isArray(parsed) ? (parsed as JobSnapshot["jobs"]) : [];
      } catch {
        return [];
      }
    },
  });
  // Interrupted and failed jobs stay in the file until dismissed or retried
  // (the ledger persists them); recovery is idempotent, so a second crash
  // cannot re-mark or resubmit anything.
  const broadcastJobs = (snapshot: JobSnapshot): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("production:jobsChanged", snapshot);
      } catch { /* a destroyed window must not break the broadcast */ }
    }
  };
  jobLedger.subscribe(broadcastJobs);
  /** Set where Image Suite's jobs are wired (below, with its handlers); the resume step runs after all of this. */
  let resumeSuiteJob: (job: JobRecord) => Promise<ResumePoll> = async () => {
    throw new Error("Image Suite is not ready yet.");
  };
  // Restart recovery: the ledger was reconciled at construction (before any
  // handler exists). Resumable jobs are polled by task id through the existing
  // recheck handlers - never resubmitted - which fetch, save and apply the
  // result with the same wiring rules as an uninterrupted run.
  setTimeout(() => {
    if (!jobLedger.resumable.length) return;
    void resumeRecoveredJobs(jobLedger, {
      async poll(job) {
        // An Image Suite job keeps its receipt on its History entry (no shot): asked about by the provider's id,
        // landed by the one fetch every door uses. Its entry gone means the user deleted it: nothing to land.
        if (job.channel === "suite:generate") return resumeSuiteJob(job);
        const video = ["video", "videoNode", "editVideoNode", "sequenceVideo", "sequenceEditVideo", "recheckVideo", "tweenBlock", "fetchVideos"].includes(job.kind);
        const channel = job.kind === "styleFrame" || job.kind === "recheckStyleFrame" ? "production:recheckStyleFrame"
          : video ? "production:recheckVideo" : "production:recheckBoard";
        const fn = ipcListeners.get(channel);
        if (!fn || !job.shotId) throw new Error("Cannot resume this job: its target is unknown.");
        await fn(undefined, job.productionId, job.shotId);
        // Done when the job's own row left "rendering" (by its provider id;
        // a shot may have other rows still rendering, which are not this
        // job's business). A style frame keeps its receipt on the style.
        if (channel === "production:recheckStyleFrame") {
          const p = productions.loadProduction(job.productionId);
          return p?.styles?.some((s) => s.id === job.shotId && s.pendingImageGen) ? "pending" : "done";
        }
        const row = job.taskId ? generationLog.byJobId(job.productionId, job.taskId) : undefined;
        return row?.state === "rendering" ? "pending" : "done";
      },
    });
  }, 2000);

  const requests = trackRequests();
  function handle(channel: string, listener: (event: import("electron").IpcMainInvokeEvent, ...args: any[]) => unknown): void {
    if (!(channel in ipcContract)) throw new Error(`Undeclared IPC channel "${channel}" — add it to ipcContract in shared/ipc.ts`);
    ipcHandlers.add(channel);
    ipcListeners.set(channel, listener);
    ipcMain.handle(channel, async (event, ...args) => { // security-allow: sole registration point — sender + schema checked above
      if (!isTrustedSender(event)) throw new Error(`IPC ${channel}: untrusted sender`);
      validateIpcArgs(channel, args);
      // Deactivated frames: member nodes are skipped at generation time.
      if (GENERATION_CHANNELS.has(channel) && typeof args[0] === "string" && typeof args[1] === "string") {
        const gp = productions.loadProduction(args[0]);
        const gs = gp?.scenes.flatMap((s) => s.shots).find((s) => s.id === args[1]);
        const nid = channel === "production:generateTweenBlock" ? undefined : (args[2] as { nodeId?: string } | undefined)?.nodeId;
        if (gs && generationBlocked(gs.graphLayout, channel, nid)) throw new Error("This node is in a deactivated group - reactivate the group to generate.");
      }
      // Record generation jobs on the ledger — the wrapper, not the call
      // site, so a generation can't ship without a job record.
      return await requests.run(channel, () => runWithJobLedger(jobLedger, channel, args, () => listener(event, ...args)));
    });
  }
  function on(channel: string, listener: (event: import("electron").IpcMainEvent, ...args: any[]) => void): void {
    if (!(channel in ipcContract)) throw new Error(`Undeclared IPC channel "${channel}" — add it to ipcContract in shared/ipc.ts`);
    ipcHandlers.add(channel);
    ipcMain.on(channel, (event, ...args) => {
      if (!isTrustedSender(event)) return;
      try {
        validateIpcArgs(channel, args);
      } catch {
        return;
      }
      // A synchronous throw in a `send` listener is an uncaughtException (it
      // would close the app); contain it to this channel.
      try {
        listener(event, ...args);
      } catch (e) {
        reportCrash(`ipc ${channel}`, e);
      }
    });
  }

  // `production:jobsChanged` is a main→renderer broadcast (the ledger emits;
  // renderers subscribe in preload) — the renderer never sends on it. The
  // no-op listener keeps the contract-drift guard happy (every declared
  // channel must be handled).
  on("production:jobsChanged", () => {});
  // The generation log's broadcast, same pattern (generations.ts).
  on("production:generationsChanged", () => {});
  // Image Suite's History, same pattern (suite.ts tells; suite-generations.ts is what changes it).
  on("suite:changed", () => {});
  // Same broadcast pattern for undo/redo availability (main emits on
  // every history change; renderers only subscribe).
  on("production:historyChanged", () => {});
  on("production:changed", () => {});

  // Detached canvas window (Spec 03): a single window, retargeted on reopen.
  // `detached` is assigned in `whenReady` before registerIpc() runs, so these
  // handlers always have a controller by the time the renderer can invoke them.
  handle("window:openDetachedCanvas", (_e, ctx: DetachedCanvasContext) => detached!.open(ctx));
  handle("window:closeDetachedCanvas", () => detached!.close());
  handle("window:detachedState", () => detached!.state());
  // Panel-aware Ctrl+wheel page zoom (renderer fallback): step the sender
  // window's own zoom level — main or detached, whichever sent it — within
  // the same range as the Ctrl+= / Ctrl+- shortcuts, and tell that window
  // to re-rasterize like the shortcut path does.
  on("window:zoomPageBy", (e, levelDelta: number) => {
    const wc = e.sender;
    if (!wc || wc.isDestroyed()) return;
    wc.setZoomLevel(nextPageZoomLevel(wc.getZoomLevel(), levelDelta));
    wc.send("zoom:changed");
  });
  on("canvas:selectionChanged", (_e, frameId: string | null) => detached?.selectionChanged(frameId ?? null));

  // Cross-window in-flight canvas jobs (Spec 03, retired Phase 4): the main
  // job ledger drives both windows' busy display, so no renderer-to-renderer
  // mirroring crosses here anymore. The no-op listener keeps the
  // contract-drift guard happy (every declared channel must be handled).
  on("canvas:busyChanged", () => {});

  /** Run one user turn on a chat through the normal agent path (approval gate
   *  and all). Shared by `chat:send` and goal auto-continuation. */
  async function sendTurn(entry: LiveChat, text: string, attachments?: ChatAttachment[]): Promise<void> {    if (entry.running) throw new Error("BUSY");
    entry.running = true;
    const token = ++entry.sendToken;
    try {
      // Write the chat to disk the moment a question is asked (not only once
      // the response finishes) so it shows up in the sidebar immediately.
      sessions.saveSession(entry.session);
      broadcastSessions();
      const a = ensureAgent(entry, text);
      entry.turnAgent = a;
      const turn = a.send(text, attachments);
      // The message is in the history now: save it, so it is not lost if the app closes during the request. Saved
      // as unfinished (replaced when the request ends), so that is how it reads if the app does close. The window
      // saved the message to the chat before sending it, so the chat shows what the history holds.
      const started = a.getHistory();
      entry.session.history = [...started, ...stopMessages(started)];
      sessions.saveSession(entry.session);
      await turn;
      if (token !== entry.sendToken) return; // superseded by Stop — don't clobber newer state
      entry.session.history = a.getHistory();
      if (entry.session.title === "New chat") {
        // Auto-name the chat from its first request using the cheap model.
        // Fire-and-forget: never block the send or fail the message on a bad call.
        void autoNameSession(entry);
      }
      sessions.saveSession(entry.session);
      broadcastSessions();
    } finally {
      if (token === entry.sendToken) {
        entry.running = false;
        entry.turnAgent = null;
        // A production switch during this turn deferred the follower rebuild so
        // it couldn't abort the running agent; do it now that the turn is over.
        if (deferredProductionRebind.delete(entry.session.id)) {
          entry.agent?.stop();
          entry.agent = null;
        }
      }
    }
  }

  handle("chat:send", async (_e, sessionId: string, text: string, attachments?: ChatAttachment[]) => {
    const entry = live(sessionId);
    curId = sessionId;
    await sendTurn(entry, text, attachments);
  });

  // Sessions already offered a goal continuation this launch — so switching
  // back to a chat never re-runs it. Reset on app restart (the point of the
  // opt-in flag).
  const goalContinuedThisLaunch = new Set<string>();
  /**
   * Opt-in auto-continuation (step 08 T3): only when the goal explicitly set
   * autoContinue AND is active. Continuation is an ordinary agent turn, so the
   * approval gate still governs every mutating action — it can never bypass it.
   * Off by default; a goal without the flag never continues.
   */
  function maybeContinueGoal(sessionId: string): void {
    if (!settings.getApiKey()) return;
    if (goalContinuedThisLaunch.has(sessionId)) return;
    let goal: ReturnType<typeof loadSessionGoal>;
    try {
      goal = loadSessionGoal(sessionId);
    } catch {
      return;
    }
    const record: GoalRecord = {
      goal: goal.goal,
      status: goal.status,
      updatedAt: goal.updatedAt,
      ...(goal.lastCheckpoint ? { lastCheckpoint: goal.lastCheckpoint } : {}),
      ...(goal.productionId ? { productionId: goal.productionId } : {}),
      ...(goal.autoContinue ? { autoContinue: true } : {}),
    };
    if (!planContinuation(record, !!goal.autoContinue).continue) return;
    const entry = chats.get(sessionId);
    if (!entry || entry.running) return;
    goalContinuedThisLaunch.add(sessionId);
    entry.agent = null; // rebuild fresh so the continuation turn reads the goal
    void sendTurn(entry, continuationPrompt(record)).catch(() => { /* surfaced via the normal error event */ });
  }

  on("chat:stop", (_e, sessionId: string) => {
    const entry = chats.get(sessionId);
    if (!entry) return;
    // Abort the in-flight request for THIS chat: its agent, and the one the request began on should that differ.
    entry.agent?.stop();
    if (entry.running && entry.turnAgent !== entry.agent) entry.turnAgent?.stop();
    // The calls it finished are paid for: count them now, as its events are no longer forwarded.
    closeReplyUsage(entry);
    // Keep what the stopped request got to (the user's message first of all), marked as stopped: the next
    // message starts a new agent from the saved history, and the stopped one is no longer saved when it ends.
    const stopped = entry.running ? entry.turnAgent : null;
    if (stopped) {
      const history = stopped.getHistory();
      entry.session.history = [...history, ...stopMessages(history)];
      sessions.saveSession(entry.session);
    }
    entry.turnAgent = null;
    entry.agent = null; // next prompt in this chat starts a clean loop
    // Its approval card went with its agent's Stop (the card is asked with that request's signal); its verification
    // consent card goes now. Other chats' and surfaces' cards stay up.
    verifications.withdraw(sessionId);
    entry.sendToken++; // invalidate the in-flight handler so it can't overwrite newer state
    entry.running = false; // unblock THIS chat's composer immediately
    // Clear the streaming cursor in that chat's transcript.
    sendAgentEvent(sessionId, { type: "error", message: "Stopped by user." });
  });

  // Turn plan mode on/off for a chat. Persists per session and rebuilds that
  // chat's agent so the gate + system-prompt directive take effect immediately.
  handle("chat:setPlanMode", (_e, sessionId: string, on: boolean) => {
    const entry = chats.get(sessionId);
    if (!entry) return;
    entry.session.planMode = !!on;
    // Plan mode and autonomous mode are opposites (gate everything vs. gate
    // nothing), so enabling one clears the other.
    if (entry.session.planMode) entry.session.autonomousMode = false;
    sessions.saveSession(entry.session);
    entry.agent?.stop();
    entry.agent = null; // rebuild with the new plan-mode flag next message
    sendAgentEvent(sessionId, {
      type: "notice",
      text: entry.session.planMode
        ? "Plan mode ON — Cascade will research and write a plan first; file edits and commands are gated until you approve it."
        : "Plan mode OFF.",
    });
  });

  handle("chat:getPlanMode", (_e, sessionId: string) => {
    return chats.get(sessionId)?.session.planMode ?? false;
  });

  // Turn autonomous mode on/off for a chat: the approval gate is skipped
  // entirely. Persists per session and rebuilds the agent so the system-prompt
  // directive takes effect immediately.
  handle("chat:setAutonomousMode", (_e, sessionId: string, on: boolean) => {
    const entry = chats.get(sessionId);
    if (!entry) return;
    entry.session.autonomousMode = !!on;
    if (entry.session.autonomousMode) entry.session.planMode = false;
    sessions.saveSession(entry.session);
    if (entry.running && entry.agent) {
      // Mid-response: update the live agent in place; stopping/dropping it would abort the turn.
      entry.agent.setAutonomousMode(entry.session.autonomousMode);
    } else {
      entry.agent?.stop();
      entry.agent = null;
    }
    sendAgentEvent(sessionId, {
      type: "notice",
      text: entry.session.autonomousMode
        ? "Autonomous mode ON — Cascade will act without asking for approval. Turn it off any time."
        : "Autonomous mode OFF.",
      // Feature #28: the ON warning is a caution, not an error, so it renders
      // in the autonomous button's yellow instead of the notice red.
      ...(entry.session.autonomousMode ? { tone: "caution" as const } : {}),
    });
  });

  handle("chat:getAutonomousMode", (_e, sessionId: string) => {
    return chats.get(sessionId)?.session.autonomousMode ?? false;
  });

  // Undo the file changes made by a chat's most recent agent turn.
  handle("chat:undo", (_e, sessionId: string) => {
    const entry = chats.get(sessionId);
    if (!entry || !entry.agent) return { restored: 0, files: [] };
    const workspace = workspaceFor(entry);
    const outcome = entry.agent.undoLastTurn();
    const rel = (p: string) => (workspace ? path.relative(workspace, p) : p);
    return { restored: outcome.restored, files: outcome.files.map(rel) };
  });

  on("approval:response", (_e, id: number, decision: ApprovalDecisionIpc) => {
    approvals.answer(id, decision);
    // The window that answered has closed its card; the other one may still show it.
    approvalCard("approval:cancel", id);
  });

  on("verification:response", (_e, id: number, decision: VerificationDecisionIpc) => verifications.answer(id, decision));

  on("display:sync", (_e, sessionId: string, display: DisplayItem[]) => {
    // Renderer owns display items; mirror them into that chat's session file.
    const entry = chats.get(sessionId);
    if (!entry) return;
    entry.session.display = display;
    sessions.saveSession(entry.session);
  });

  // Default folder for new chats (Settings).
  handle("workspace:pick", async () => {
    const res = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] });
    if (res.canceled || !res.filePaths[0]) return null;
    settings.setWorkspace(res.filePaths[0]);
    settings.setFollowProduction(false);
    settings.addRecentWorkspace(res.filePaths[0]);
    resetAllAgents();
    return res.filePaths[0];
  });

  // Working folder for the CURRENT chat (header chip).
  handle("workspace:pickSession", async () => {
    const res = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] });
    if (res.canceled || !res.filePaths[0]) return null;
    const entry = cur();
    const dir = res.filePaths[0];
    if (entry) {
      entry.session.workspace = dir;
      entry.session.pureChat = false;
      entry.session.followProduction = false;
    }
    settings.addRecentWorkspace(dir);
    if (entry?.session.history.length) sessions.saveSession(entry.session);
    if (entry) {
      entry.agent?.stop();
      entry.agent = null; // workspace changed → rebuild this chat's agent
    }
    return dir;
  });

  // Set the current chat's folder to a recent one without opening a dialog.
  handle("workspace:setSession", (_e, dir: string) => {
    if (typeof dir !== "string" || !dir) return;
    const entry = cur();
    if (entry) {
      entry.session.workspace = dir;
      entry.session.pureChat = false;
      entry.session.followProduction = false;
    }
    settings.addRecentWorkspace(dir);
    if (entry?.session.history.length) sessions.saveSession(entry.session);
    if (entry) {
      entry.agent?.stop();
      entry.agent = null;
    }
  });

  // Bind the current chat's folder to the active Production Assistant project.
  handle("workspace:setSessionProduction", () => {
    const entry = cur();
    if (!entry) return;
    entry.session.followProduction = true;
    entry.session.pureChat = false;
    sessions.saveSession(entry.session);
    entry.agent?.stop();
    entry.agent = null; // rebuild against the active production's folder next message
    emitWorkspaceChanged();
  });

  // Switch the current chat to pure-chat mode (no folder, no tools).
  handle("workspace:setSessionNone", () => {
    const entry = cur();
    if (!entry) return;
    entry.session.workspace = null;
    entry.session.pureChat = true;
    entry.session.followProduction = false;
    entry.session.agentId = null; // agents require a workspace — drop the binding
    sessions.saveSession(entry.session);
    entry.agent?.stop();
    entry.agent = null; // rebuild as a pure-chat agent next message
  });

  // Clear the default folder for new chats (Settings → None).
  handle("settings:clearWorkspace", () => {
    settings.setWorkspace(null);
    settings.setFollowProduction(false);
    resetAllAgents();
  });

  // Default for new chats: mirror the active Production Assistant project.
  handle("settings:setWorkspaceProduction", () => {
    settings.setFollowProduction(true);
    resetAllAgents();
  });

  // Recent folders for the header dropdown.
  handle("workspace:recent", () => settings.getRecentWorkspaces());

  // The current chat's folder binding for the header chip.
  handle("workspace:state", (): WorkspaceState => {
    const e = cur();
    return {
      workspace: workspaceFor(e),
      followProduction: !!e?.session.followProduction,
      production: activeProduction(),
    };
  });

  handle("settings:get", () => ({
    provider: settings.getProviderId(),
    hasApiKey: settings.hasApiKey(),
    apiKeyHint: settings.getApiKeyHint(),
    model: settings.getModel(),
    workspace: settings.getWorkspace(),
    followProduction: settings.getFollowProduction(),
    accent: settings.getAccent(),
    theme: settings.getTheme(),
    iconSet: settings.getIconSet(),
    externalEditor: settings.getExternalEditor(),
    audioEditor: settings.getAudioEditor(),
  }));

  handle("settings:setApiKey", (_e, key: string) => {
    const cleaned = cleanApiKey(key);
    if (!cleaned) throw new Error("The API key is empty.");
    settings.setApiKey(cleaned);
    resetAllAgents();
  });

  handle("settings:clearApiKey", () => {
    settings.clearApiKey();
    resetAllAgents();
  });

  handle("settings:getHiddenMediaModels", () => settings.getHiddenMediaModels());

  handle("settings:setHiddenMediaModels", (_e, ids: string[]) => {
    settings.setHiddenMediaModels(Array.isArray(ids) ? ids.map(String) : []);
  });

  handle("settings:getHiddenLlmModels", () => settings.getHiddenLlmModels());

  handle("settings:setHiddenLlmModels", (_e, ids: string[]) => {
    settings.setHiddenLlmModels(Array.isArray(ids) ? ids.map(String) : []);
  });

  handle("settings:getModelKindOverrides", () => settings.getModelKindOverrides());

  handle("settings:setModelKindOverrides", (_e, overrides: Record<string, "image" | "video">) => {
    settings.setModelKindOverrides(overrides ?? {});
  });

  // The generation dropdowns' remembered last choices (context → model +
  // settings). Each dropdown seeds from its context and writes back on change.
  handle("settings:getMediaDefaults", () => settings.getMediaDefaults());

  handle("settings:setMediaDefault", (_e, ctx: string, patch: Record<string, unknown>) => {
    settings.setMediaDefault(ctx, patch ?? {});
  });

  // Settings → Default Models: the model each generator starts on, per media
  // provider (shared/default-models.ts). A picker reads `effective`.
  handle("settings:getDefaultMediaModels", async (): Promise<DefaultMediaModelsView> => {
    const active = resolveProviderId(settings.getMediaProvider());
    return {
      active,
      models: settings.getDefaultMediaModels(),
      effective: await modelLists.effectiveDefaults(active),
      team: settings.getTeamDefaultMediaRows(),
    };
  });

  // A change reaches every window through the model-list broadcast: the
  // pickers read their starting model again (a detached canvas too).
  handle("settings:setDefaultMediaModel", (_e, provider: string, row: string, model: string | null) => {
    settings.setDefaultMediaModel(String(provider), String(row), typeof model === "string" ? model : null);
    broadcastModelsChanged();
  });

  // What each provider's rows offer, for the dropdowns in Settings. A provider
  // that is not connected (or whose list cannot be read) has empty rows.
  handle("media:defaultModelChoices", (): Promise<DefaultModelChoices[]> => modelLists.rowChoices());

  handle("settings:getMediaModelOrder", () => settings.getMediaModelOrder());

  handle("settings:setMediaModelOrder", (_e, ids: string[]) => {
    settings.setMediaModelOrder(Array.isArray(ids) ? ids.map(String) : []);
  });

  // Creative prompt-template overrides (Settings → Advanced → Prompts). Absent
  // ids fall back to the built-ins in shared/prompt-templates.ts.
  handle("settings:getPromptTemplates", () => settings.getPromptTemplates());

  // Prompt-snippet library (global user setting; seeds in
  // shared/prompt-snippets.ts until the user customizes the library).
  handle("settings:getPromptSnippets", () => settings.getPromptSnippets());

  handle("settings:setPromptSnippets", (_e, snippets: import("../shared/prompt-snippets.js").PromptSnippet[]) => {
    settings.setPromptSnippets(snippets ?? []);
  });

  handle("settings:setPromptTemplates", (_e, overrides: Record<string, string>) => {
    settings.setPromptTemplates(overrides ?? {});
  });

  // Dev Model Customizer: per-parameter placement (modelId::flag → placement).
  handle("modelCustomizer:getExposure", () => settings.getModelOptionExposure());

  handle("modelCustomizer:setExposure", (_e, key: string, placement: ModelParamExposure | null) => {
    settings.setModelOptionExposure(String(key ?? ""), placement ?? null);
  });

  handle("modelCustomizer:resetExposure", () => {
    settings.resetModelOptionExposure();
  });

  handle("modelCustomizer:getSurfaces", () => settings.getModelSurfaces());

  handle("modelCustomizer:setSurfaces", (_e, surfaces: Record<string, string[]>) => {
    settings.setModelSurfaces(surfaces ?? {});
  });

  handle("modelCustomizer:resetSurfaces", () => {
    settings.resetModelSurfaces();
  });

  // Dev Model Customizer: per-surface parameter defaults
  // (`<modelId>::<surface>::<flag>` → value).
  handle("modelCustomizer:getParamDefaults", () => settings.getModelParamDefaults());

  handle("modelCustomizer:setParamDefault", (_e, key: string, value: ModelParamDefaultValue | null) => {
    settings.setModelParamDefault(String(key ?? ""), value ?? null);
  });

  handle("modelCustomizer:resetParamDefaults", () => {
    settings.resetModelParamDefaults();
  });

  handle("settings:getAppendNoMusicToVideoPrompts", () => settings.getAppendNoMusicToVideoPrompts());

  handle("settings:setAppendNoMusicToVideoPrompts", (_e, v: boolean) => {
    settings.setAppendNoMusicToVideoPrompts(v === true);
  });

  handle("settings:getDevMode", () => settings.getDevMode());

  handle("settings:setDevMode", (_e, v: boolean) => {
    settings.setDevMode(v === true);
  });

  handle("settings:getMaxIterations", () => settings.getMaxIterations());

  handle("settings:setMaxIterations", (_e, v: number) => {
    const next = settings.setMaxIterations(v);
    resetAllAgents(); // rebuilt agents pick up the new cap next message
    return next;
  });

  handle("settings:getContextSettings", () => settings.getContextSettings());

  handle("settings:setContextSettings", (_e, v: Partial<settings.ContextSettings>) => {
    const next = settings.setContextSettings(v);
    resetAllAgents(); // rebuilt agents (Chat's and Mograph's) pick it up next message
    return next;
  });

  handle("settings:getAutonomousByDefault", () => settings.getAutonomousByDefault());

  handle("settings:setAutonomousByDefault", (_e, v: boolean) => {
    settings.setAutonomousByDefault(v === true);
  });

  handle("settings:getScreenCaptureEnabled", () => settings.getScreenCaptureEnabled());
  handle("settings:setScreenCaptureEnabled", (_e, v: boolean) => {
    settings.setScreenCaptureEnabled(v === true);
    resetAllAgents(); // rebuilt agents drop/restore the capture tool next message
  });

  handle("settings:getSandboxMode", () => settings.getSandboxMode());
  handle("settings:setSandboxMode", (_e, v: SandboxModeIpc) => {
    settings.setSandboxMode(v);
    resetAllAgents(); // rebuilt agents wrap run_command with the new sandbox
  });

  // Local voice input (Whisper): locate the CLI + ggml model, download the
  // model on first use, and transcribe the renderer's microphone PCM. The
  // engine seam (voice.ts) is pure node; these handlers only resolve app paths
  // and persist settings.
  const voiceModelDir = (): string => path.join(app.getPath("userData"), "whisper");
  let voiceDownloading = false;
  /** Work under way that a restart, or dropping the agents, would cut short. */
  const working = () =>
    jobLedger.snapshot().jobs.some((j) => isActiveJobState(j.state)) ||
    [...chats.values()].some((c) => c.running) ||
    !!mograph?.assistantBusy() ||
    !!model3d?.assistantBusy() ||
    requests.any();
  const updater = startUpdater(canUpdate(app.isPackaged, process.resourcesPath) ? autoUpdater : null, {
    isBusy: working,
    onReady: (version) => safeSend("update:ready", version),
  });
  handle("app:getVersion", () => app.getVersion());
  handle("update:getReady", () => updater.ready());
  handle("update:restart", () => updater.restart());

  // The team's settings sit beside the updates. An agent keeps the model it was
  // built with, so a change rebuilds them: at once where nothing is answering,
  // at the end of its turn where a reply is under way.
  teamStore = startTeamSettings({
    dir: app.getPath("userData"),
    // A run that is not an installed build has no address; a test gives it one.
    address: app.isPackaged ? teamAddress(process.resourcesPath) : process.env.CASCADE_TEAM_SETTINGS_URL || null,
    fetchText: (url) => fetchTeamText(url, (u, init) => net.fetch(u, init)),
    onChange: (team, makesHere) => {
      settings.setTeam(team, makesHere);
      mainLog(`team settings ${team ? `published ${team.published}` : "none"}${makesHere ? " (made on this computer: not applied here)" : ""}`);
      resetAgentsBetweenTurns();
      broadcastModelsChanged();
      for (const w of BrowserWindow.getAllWindows()) {
        try {
          if (!w.isDestroyed()) w.webContents.send("team:changed");
        } catch { /* a destroyed window must not break the broadcast */ }
      }
    },
  });
  settings.setTeam(teamStore.current(), teamStore.makesHere());
  handle("team:get", () => settings.getTeamView());

  const voiceStatus = (): VoiceStatusIpc => {
    const binary = resolveWhisperBinary(settings.getWhisperCliBinary());
    const model = settings.getWhisperModel();
    return { available: !!binary, binary, model, modelReady: isModelReady(voiceModelDir(), model), downloading: voiceDownloading };
  };

  handle("voice:status", () => voiceStatus());

  handle("voice:prepare", async () => {
    const binary = resolveWhisperBinary(settings.getWhisperCliBinary());
    const model = settings.getWhisperModel();
    if (binary && !isModelReady(voiceModelDir(), model)) {
      voiceDownloading = true;
      try {
        await ensureWhisperModel(voiceModelDir(), model, (received, total) => {
          win?.webContents.send("voice:progress", { model, received, total });
        });
      } finally {
        voiceDownloading = false;
      }
    }
    return voiceStatus();
  });

  handle("voice:transcribe", async (_e, samples: ArrayBuffer, sampleRate: number) => {
    const binary = resolveWhisperBinary(settings.getWhisperCliBinary());
    if (!binary) throw new Error("Voice input is unavailable — the whisper.cpp binary was not found.");
    const model = settings.getWhisperModel();
    const modelPath = whisperModelPath(voiceModelDir(), model);
    if (!isModelReady(voiceModelDir(), model)) {
      throw new Error("The Whisper model isn't downloaded yet — enable voice input in Settings to download it.");
    }
    const view = samples as ArrayBuffer | ArrayBufferView;
    const bytes = ArrayBuffer.isView(view)
      ? Buffer.from(view.buffer, view.byteOffset, view.byteLength)
      : Buffer.from(view);
    const count = Math.floor(bytes.byteLength / 2);
    if (count === 0) return { text: "" };
    const pcm = new Int16Array(count);
    for (let i = 0; i < count; i++) pcm[i] = (bytes[i * 2]! | (bytes[i * 2 + 1]! << 8)) << 16 >> 16;
    const dir = path.join(app.getPath("temp"), "cascade-voice");
    fs.mkdirSync(dir, { recursive: true });
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const wavPath = path.join(dir, `${id}.wav`);
    try {
      fs.writeFileSync(wavPath, pcm16ToWav(pcm, sampleRate === 16000 ? 16000 : sampleRate || 16000));
      const text = await transcribeWav({ bin: binary, modelPath, wavPath, outBase: path.join(dir, id) });
      return { text };
    } finally {
      try {
        fs.unlinkSync(wavPath);
      } catch {
        /* best effort */
      }
    }
  });

  handle("voice:getEnabled", () => settings.getVoiceEnabled());
  handle("voice:setEnabled", (_e, v: boolean) => {
    settings.setVoiceEnabled(v === true);
  });
  handle("voice:getModel", () => settings.getWhisperModel());
  handle("voice:setModel", (_e, m: WhisperModel) => {
    settings.setWhisperModel(m);
  });
  handle("voice:getCliBinary", () => settings.getWhisperCliBinary());
  handle("voice:setCliBinary", (_e, p: string | null) => {
    settings.setWhisperCliBinary(typeof p === "string" && p.trim() ? p.trim() : null);
  });

  handle("settings:getSubmissionDryRun", () => settings.getSubmissionDryRun());

  handle("settings:setSubmissionDryRun", (_e, v: boolean) => {
    settings.setSubmissionDryRun(v === true);
  });

  handle("settings:openSubmissionLog", () => {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "submissions.md");
    if (!fs.existsSync(file)) fs.writeFileSync(file, "# Cascade submissions\n", "utf8");
    void shell.openPath(file);
  });

  handle("settings:setModel", (_e, model: string) => {
    settings.setModel(model);
    resetAllAgents();
  });

  handle("settings:setProvider", (_e, id: string) => {
    settings.setProvider(id);
    resetAllAgents();
  });

  handle("settings:setAccent", (_e, color: string) => {
    if (typeof color === "string") settings.setAccent(color);
  });

  handle("settings:setIconSet", (_e, iconSet: string) => {
    if (typeof iconSet === "string") settings.setIconSet(iconSet);
  });

  handle("settings:setTheme", (_e, theme: string) => {
    if (typeof theme === "string") settings.setTheme(theme);
  });

  handle("settings:pickExternalEditor", async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: "Choose external image editor",
      properties: ["openFile"],
      filters: [
        { name: "Executables", extensions: ["exe", "app", "*"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const validated = await validateExternalEditor(res.filePaths[0]);
    settings.setExternalEditor(validated);
    return validated;
  });

  handle("settings:setExternalEditor", async (_e, p: string | null) => {
    if (p === null || (typeof p === "string" && p.trim() === "")) {
      settings.setExternalEditor(null);
      return { ok: true };
    }
    if (typeof p !== "string") throw new Error("Invalid external editor value.");
    const validated = await validateExternalEditor(p.trim());
    settings.setExternalEditor(validated);
    return { ok: true, path: validated };
  });

  handle("settings:pickAudioEditor", async () => {
    const res = await dialog.showOpenDialog(win!, { title: "Choose external audio editor", properties: ["openFile"], filters: [{ name: "All files", extensions: ["*"] }] });
    if (res.canceled || !res.filePaths[0]) return null;
    const validated = await validateExternalEditor(res.filePaths[0]);
    settings.setAudioEditor(validated);
    return validated;
  });

  handle("settings:setAudioEditor", async (_e, p: string | null) => {
    if (p === null || (typeof p === "string" && p.trim() === "")) { settings.setAudioEditor(null); return; }
    if (typeof p !== "string") throw new Error("Invalid audio editor value.");
    settings.setAudioEditor(await validateExternalEditor(p.trim()));
  });

  handle("audio:editExternally", async (_e, opts: { src?: string }) => {
    const file = resolveProductionFile({ src: typeof opts?.src === "string" ? opts.src : undefined });
    if (!file) throw new Error("That audio file is not part of a production.");
    const p = productions.loadProduction(file.productionId);
    if (!p) throw new Error("Production not found.");
    const abs = assetPath(p, file.relPath);
    if (!fs.existsSync(abs)) throw new Error(`Audio not found on disk: ${file.relPath}`);
    await openWithExternalEditor(abs, { getEditor: () => settings.getAudioEditor() });
  });

  handle("image:showMenu", (_e, opts: { src?: string; x?: number; y?: number; media?: "image" | "video"; productionId?: string; relPath?: string; dataUrl?: string; previewOf?: string }) => {
    if (!win || typeof opts?.src !== "string" || !opts.src) return;
    const edit = opts.productionId && opts.relPath
      ? { productionId: String(opts.productionId), relPath: String(opts.relPath) }
      : opts.dataUrl
        ? { dataUrl: String(opts.dataUrl) }
        : undefined;
    const previewOf = typeof opts.previewOf === "string" && opts.previewOf.startsWith("cascade-media://") ? opts.previewOf : undefined;
    popMediaContextMenu(win, { media: opts.media === "video" ? "video" : "image", src: opts.src, x: Number(opts.x) || 0, y: Number(opts.y) || 0, edit, previewOf });
  });

  // Direct image actions for the storyboard panel's single custom menu (same
  // behaviors as the native menu items, without popping a second menu).
  handle("image:save", (_e, src: string) => {
    if (!win || typeof src !== "string" || !src) return;
    win.webContents.downloadURL(src);
  });

  handle("image:copy", (_e, opts: { src?: string; productionId?: string; relPath?: string; dataUrl?: string; x?: number; y?: number }) => {
    if (!win) return;
    void copyImageToClipboard(win, {
      src: typeof opts?.src === "string" ? opts.src : undefined,
      productionId: typeof opts?.productionId === "string" ? opts.productionId : undefined,
      relPath: typeof opts?.relPath === "string" ? opts.relPath : undefined,
      dataUrl: typeof opts?.dataUrl === "string" ? opts.dataUrl : undefined,
      x: typeof opts?.x === "number" ? opts.x : undefined,
      y: typeof opts?.y === "number" ? opts.y : undefined,
    });
  });

  handle("image:editExternally", (_e, opts: { src?: string; productionId?: string; relPath?: string; dataUrl?: string }) => {
    if (!win) return;
    void openImageExternally(win, {
      src: typeof opts?.src === "string" ? opts.src : undefined,
      productionId: typeof opts?.productionId === "string" ? opts.productionId : undefined,
      relPath: typeof opts?.relPath === "string" ? opts.relPath : undefined,
      dataUrl: typeof opts?.dataUrl === "string" ? opts.dataUrl : undefined,
    });
  });

  handle("image:showInFolder", (_e, opts: { productionId?: string; relPath?: string; src?: string }) => {
    revealProductionFile({
      productionId: typeof opts?.productionId === "string" ? opts.productionId : undefined,
      relPath: typeof opts?.relPath === "string" ? opts.relPath : undefined,
      src: typeof opts?.src === "string" ? opts.src : undefined,
    });
  });

  /** What a provider listed, as the pickers get it: recorded whole (the team's
   *  list of allowed models is made from it), then narrowed to the models the
   *  team allows. The background model is the cheapest of these. */
  const offered = <T extends { id: string }>(models: T[], providerId: string): T[] => {
    settings.setKnownLlmModels(providerId, models.map((m) => m.id));
    const allowed = settings.getAllowedLlmModels(providerId);
    return allowed ? models.filter((m) => allowed.includes(m.id)) : models;
  };
  const NONE_OFFERED = "None of the models your team has chosen is offered for this API key.";

  handle("models:list", async (): Promise<import("../shared/ipc.js").ModelListResult> => {
    const apiKey = settings.getApiKey();
    if (!apiKey) return { ok: false, error: "No API key saved for this provider." };
    const provider = getProvider(settings.getProviderId());
    if (provider?.protocol === "anthropic") {
      // The Models API through the SDK; prices come from the one rates table.
      try {
        const listed = await listAnthropicModels(apiKey, provider.baseUrl);
        const all = normalizeModelList(rawModelsFromAnthropic(listed));
        if (all.length === 0) return { ok: false, error: "Anthropic listed no models for this API key." };
        for (const m of all) modelVisionCache.set(m.id, m.vision);
        const models = offered(all, provider.id);
        if (models.length === 0) return { ok: false, error: NONE_OFFERED };
        // The background model (compaction, chat titles) is the cheapest the team allows.
        const ranked = [...models].sort((a, b) => a.baseCost - b.baseCost || a.id.localeCompare(b.id));
        settings.setHelperModel(ranked[0].id, provider.id);
        // The newest active Sonnet becomes the default until the user picks.
        const recommended = recommendedAnthropicModel(listed) ?? undefined;
        if (recommended) settings.setRecommendedModel(recommended, provider.id);
        // `selected` is read after the recommendation is recorded: recording
        // it can change which model is in effect, and the caller shows that.
        // A recommendation the team does not allow is not shown as one.
        const shown = recommended && models.some((m) => m.id === recommended) ? { recommended } : {};
        return { ok: true, models, ...shown, selected: settings.getModel(provider.id) };
      } catch (e) {
        if (e instanceof LlmError) console.warn(`[models] anthropic model list failed (${e.kind}): ${e.detail}`);
        return { ok: false, error: friendlyApiError(e) };
      }
    }
    try {
      const res = await fetch(`${settings.getBaseUrl()}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const text = await res.text().catch(() => "");
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, error: `Non-JSON response from ${settings.getBaseUrl()}/models: ${text.slice(0, 200)}` };
      }
      const rawModels = extractModelList(json);
      const providerId = settings.getProviderId();
      const all = normalizeModelList(rawModels, providerId);
      // Record each model's vision flag so agent construction can decide
      // whether the on-demand vision tools apply (see modelVisionCache).
      for (const m of all) modelVisionCache.set(m.id, m.vision);
      for (const m of rawModels) {
        const rates = tokenRates(m, providerId);
        if (rates) modelRatesCache.set(m.id, rates);
      }
      if (all.length === 0) {
        // An unrecognized /models shape silently hiding models is worse than
        // showing the raw reply so the schema can be fixed.
        return { ok: false, error: `No usable models in response: ${JSON.stringify(json).slice(0, 200)}` };
      }
      // Remember the cheapest usable model as this provider's background
      // model (compaction, chat titles). When no pricing is advertised
      // (baseCost unknown across the list), the first listed model serves.
      // Recorded for the provider that was listed: by now the user may have
      // switched, and another provider must never get this one's model.
      // Taken from the models the team allows, like every other call.
      const models = offered(all, provider?.id ?? providerId);
      if (models.length === 0) return { ok: false, error: NONE_OFFERED };
      const ranked = [...models].sort((a, b) => a.baseCost - b.baseCost || a.id.localeCompare(b.id));
      settings.setHelperModel(ranked[0].id, provider?.id);
      return { ok: true, models };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  // Settings "Test connection": listing models proves only that the key can
  // read the catalog — a key restricted by model/IP or missing the
  // inference scope (e.g. Cheaper Inference) passes that yet fails at the
  // first pipeline step. Probe the real submit shape too: one 1-token
  // completion on the selected model via the same ChatClient path ingest
  // uses, so a restriction surfaces here with the provider's own reason.
  handle("models:testConnection", async (): Promise<import("../shared/ipc.js").ModelListResult> => {
    const list = ipcListeners.get("models:list");
    if (!list) return { ok: false, error: "Model list is unavailable (no handler registered)." };
    const listed = (await list(undefined)) as import("../shared/ipc.js").ModelListResult;
    if (!listed.ok) return listed;
    const apiKey = settings.getApiKey();
    if (!apiKey) return listed;
    const model = settings.getModel() || listed.models[0]?.id;
    if (!model) return listed;
    try {
      await new ChatClient(apiKey, settings.getBaseUrl()).completeOnce(
        model,
        [{ role: "user", content: "Reply with the word ok." }],
        1
      );
      return { ...listed, tested: model };
    } catch (e) {
      if (e instanceof LlmError) {
        // Already in the user's terms (bad key, no credits, rate limited, no
        // network…) — shown as it is; the diagnostic detail goes to the log.
        console.warn(`[settings] connection test: ${model} probe failed (${e.kind}): ${e.detail}`);
        return { ok: false, error: e.message };
      }
      console.warn(`[settings] connection test: models listed but ${model} probe failed: ${String(e)}`);
      return { ok: false, error: `Models listed, but a test request to ${model} failed — ${friendlyApiError(e)}` };
    }
  });

  handle("credits:get", async () => {
    const apiKey = settings.getApiKey();
    // Only providers that declare a balance endpoint get a request — the
    // shape (path + field + unit) is provider data in shared/providers.ts.
    const provider = getProvider(settings.getProviderId());
    if (!apiKey || !provider?.balance) return null;
    try {
      const amount = await new ChatClient(apiKey, settings.getBaseUrl()).balance(provider.balance);
      return amount === null ? null : { amount, unit: provider.balance.unit };
    } catch (e) {
      // The footer hides the line on failure, so leave a breadcrumb for the
      // operator — a rejected/scope-limited key otherwise looks like "no balance".
      const hint = provider.balance.errorHint ? ` (${provider.balance.errorHint})` : "";
      console.warn(`[credits] ${provider.id} balance fetch failed: ${String(e)}${hint}`);
      return null;
    }
  });

  handle("sessions:list", () => sessions.listSessions());

  // Full-text search over existing session JSON (step 09 T1) — read-only, an
  // in-memory cache only; no storage change.
  handle("sessions:search", (_e, query: string, limit?: number) => searchSessions(typeof query === "string" ? query : "", { limit }));

  handle("sessions:usage", (_e, id: string) => (chats.get(id)?.session ?? sessions.loadSession(id))?.usage ?? null);

  handle("sessions:load", (_e, id: string) => {
    const entry = live(id);
    curId = id;
    const s = entry.session;
    if (!Array.isArray(s.mentionImages)) s.mentionImages = [];
    // Older sessions saved mention images only in `mentionImages` (not in the
    // display list). Rehydrate any that are missing into the transcript.
    const display = s.display ?? [];
    for (const dataUrl of s.mentionImages) {
      const alreadyShown = display.some((it) => it.kind === "mention" && it.image === dataUrl);
      if (!alreadyShown) {
        display.push({
          kind: "mention",
          filename: "OpenArt reference",
          image: dataUrl,
        });
      }
    }
    s.display = display;
    // Opt-in goal continuation (step 08): fires at most once per launch, and
    // only for a goal that explicitly set autoContinue. An ordinary turn, so
    // approvals still gate every mutating action.
    maybeContinueGoal(id);
    return display;
  });

  // Renderer focus changed to another chat — keep main's active-chat pointer
  // in sync without reloading from disk (the transcript stays in memory).
  on("sessions:activate", (_e, id: string) => {
    if (typeof id === "string" && id) curId = id;
    // The focused chat's folder binding may differ (follow flag) — refresh the chip.
    emitWorkspaceChanged();
  });

  handle("sessions:new", () => {
    const s = sessions.newSessionFile(settings.getWorkspace(), null, settings.getFollowProduction(), settings.getAutonomousByDefault());
    sessions.saveSession(s); // persist so it's visible in the sidebar immediately
    const entry: LiveChat = { session: s, agent: null, running: false, sendToken: 0 };
    chats.set(s.id, entry);
    curId = s.id;
    return s.id;
  });

  handle("sessions:current", () => curId);

  // Durable per-chat task list (step 02): the file is the truth, so the panel
  // restores from disk on mount/restart; live updates arrive via todos:changed.
  handle("todos:get", (_e, sessionId: string) => loadSessionTasks(sessionId));

  // Durable per-chat goal (step 08): the file is the truth; the renderer reads
  // it on mount and mutates via goals:set (status / opt-in continuation).
  handle("goals:get", (_e, sessionId: string) => loadSessionGoal(sessionId));
  handle("goals:set", (_e, sessionId: string, patch: import("../shared/ipc.js").SessionGoalPatch) => {
    const goal = patchSessionGoal(sessionId, patch ?? {});
    win?.webContents.send("goals:changed", { sessionId, goal });
    return goal;
  });

  handle("sessions:remove", (_e, id: string, mode: "delete" | "archive") => {
    chats.delete(id);
    const ok = mode === "archive" ? sessions.archiveSession(id) : sessions.deleteSession(id);
    // If the removed chat was the one open, start a fresh one so the live
    // session object doesn't point at a deleted/dead file.
    if (ok && id === curId) {
      const s = sessions.newSessionFile(settings.getWorkspace(), null, settings.getFollowProduction(), settings.getAutonomousByDefault());
      chats.set(s.id, { session: s, agent: null, running: false, sendToken: 0 });
      curId = s.id;
    }
    return ok;
  });

  // Re-derive a chat's name from its full (condensed) context using Arya.
  handle("sessions:rename", async (_e, id: string) => {
    if (typeof id !== "string" || !id) return null;
    const loaded = sessions.loadSession(id);
    if (!loaded) return null;
    return applyChatTitle(loaded.history ?? [], id, true);
  });

  // ---- skills ----
  handle("skills:list", () => loadSkills(path.join(app.getPath("userData"), "skills")));

  handle("skills:openFolder", () => {
    const dir = path.join(app.getPath("userData"), "skills");
    ensureSkillsDir(dir);
    void shell.openPath(dir);
    resetAllAgents(); // reload skill list next message (cheap; also picks up edits)
  });

  // ---- reference thumbnails ----
  // Pre-generate the compressed node-graph thumbnails for every production's
  // reference images (Settings → Regenerate thumbnail cache), so older/larger
  // projects don't pay the first-open decode cost. Idempotent + prunes stale
  // entries whose source file is gone.
  handle("settings:regenerateThumbnails", async () => {
    const paths: string[] = [];
    const projects = new Set<string>();
    for (const meta of productions.listProductions()) {
      const p = productions.loadProduction(meta.id);
      if (!p) continue;
      projects.add(p.meta.id);
      paths.push(...productions.referenceThumbnailPaths(p));
      paths.push(...productions.generationVideoThumbnailPaths(p));
      paths.push(...productions.generationImageThumbnailPaths(p));
    }
    const counts = await regenerateRefThumbnails(paths);
    return { ...counts, projects: projects.size };
  });

  // ---- per-directory instructions (CASCADE.md) ----
  handle("workspace:instructions", () => {
    const ws = effectiveWorkspace();
    if (!ws) return { workspace: null, active: false, file: null };
    const active = loadWorkspaceInstructions(ws).length > 0;
    const file = workspaceInstructionsFile(ws);
    return { workspace: ws, active, file: file ?? ws };
  });

  handle("workspace:openInstructions", () => {
    const ws = effectiveWorkspace();
    if (!ws) return;
    const file = workspaceInstructionsFile(ws);
    void shell.openPath(file ?? ws); // open the file, or reveal the folder so the user can add one
    resetAllAgents(); // pick up any edited/added instructions on the next message
  });

  // ---- MCP ----
  handle("mcp:getConfig", () => mcp.readConfigText());

  handle("mcp:setConfig", async (_e, text: string) => {
    mcp.writeConfigText(text); // throws on invalid JSON; surfaces to renderer
    const statuses = await mcp.reload();
    resetAllAgents(); // next agent picks up the new tool set
    return statuses;
  });

  handle("mcp:status", () => {
    // Settings opened before the startup discovery landed: kick it now so
    // the status line can move past "connected" to the model truth.
    for (const id of PROVIDER_IDS) {
      const p = providers[id];
      if (p.modelDiscovery?.().state === "idle" && p.isAvailable()) rediscoverMediaModels();
    }
    return mcpStatusesIpc();
  });

  handle("mcp:reload", async () => {
    const statuses = await mcp.reload();
    resetAllAgents();
    return statuses;
  });

  // Sign in to a URL server that was signed out on this computer and has no line in Settings → Accounts (the user's
  // own server; a vendor's is signed in from Accounts, which also switches accounts and reads who is signed in).
  // `mcp.signIn` tells the suites and Accounts itself (`onReloaded`); Chat's agents are reset here.
  const mcpSignIns = new Map<string, { abort: AbortController; done: Promise<McpStatusIpc[]> }>();
  handle("mcp:signIn", async (_e, name: unknown) => {
    if (typeof name !== "string" || !name) throw new Error("No server was named.");
    if (accountOfMcpServer(mcp.serverEntries(), name)) throw new Error(`Sign in to "${name}" from Models & Providers → Accounts.`);
    // Pressed again while one waits (Settings was closed and opened meanwhile): the same sign-in, not a second one.
    const waiting = mcpSignIns.get(name);
    if (waiting) return waiting.done;
    const abort = new AbortController();
    const done = mcp
      .signIn(name, { signal: abort.signal })
      .then(() => {
        resetAllAgents();
        return mcpStatusesIpc();
      })
      .finally(() => mcpSignIns.delete(name));
    mcpSignIns.set(name, { abort, done });
    return done;
  });
  on("mcp:cancelSignIn", (_e, name: unknown) => {
    if (typeof name === "string") mcpSignIns.get(name)?.abort.abort();
  });

  handle("mcp:onDemand", () => settings.getMcpOnDemand());

  handle("mcp:setOnDemand", (_e, names: string[]) => {
    settings.setMcpOnDemand(Array.isArray(names) ? names : []);
    resetAllAgents();
  });

  // The servers Mograph Suite may use too: only its agents change.
  handle("mcp:mograph", () => settings.getMcpMograph());

  handle("mcp:setMograph", (_e, names: unknown) => {
    settings.setMcpMograph(Array.isArray(names) ? [...new Set(names.filter((n): n is string => typeof n === "string"))] : []);
    mograph?.resetAgents();
  });

  // The servers 3D Suite (beta) may use: only its agent changes.
  handle("mcp:model3d", () => settings.getMcpModel3d());

  handle("mcp:setModel3d", (_e, names: unknown) => {
    settings.setMcpModel3d(Array.isArray(names) ? [...new Set(names.filter((n): n is string => typeof n === "string"))] : []);
    model3d?.serversChanged();
  });

  handle("media:listProviders", () =>
    PROVIDER_IDS.map((id) => ({ id, displayName: PROVIDER_META[id].displayName, available: providers[id].isAvailable(), discovery: providers[id].modelDiscovery?.() }))
  );

  handle("media:getProvider", (): MediaProviderId => resolveProviderId(settings.getMediaProvider()));

  handle("media:setProvider", (_e, id: MediaProviderId) => {
    settings.setMediaProvider(id);
  });

  // Top-bar dial: every vendor's balance at once (each isolated — one vendor
  // down or unconnected resolves to null without blanking the others).
  handle("media:getCredits", async (): Promise<Record<MediaProviderId, number | null>> =>
    getMediaCredits(providers)
  );

  // Higgsfield CLI transport config: custom binary path + read-only status
  // (resolved binary, version, auth). The status probe is read-only and
  // never spends credits.
  handle("media:getHiggsCliBinary", async (): Promise<string | null> => settings.getHiggsfieldCliBinary());
  handle("media:setHiggsCliBinary", (_e, p: string | null) => {
    settings.setHiggsfieldCliBinary(typeof p === "string" ? p : null);
    void refreshHiggsCliBinary();
  });
  // Fresh-resolve on every check: a CLI installed (or a path fixed) after
  // launch must be found without restarting the app.
  handle("media:getHiggsCliStatus", async (): Promise<HiggsfieldCliStatus> =>
    getHiggsfieldCliStatus(await refreshHiggsCliBinary())
  );

  // OpenArt CLI transport config: custom binary path + read-only status.
  handle("media:getOpenArtCliBinary", async (): Promise<string | null> => settings.getOpenArtCliBinary());
  handle("media:setOpenArtCliBinary", (_e, p: string | null) => {
    settings.setOpenArtCliBinary(typeof p === "string" ? p : null);
    void refreshOpenArtCliBinary();
  });
  handle("media:getOpenArtCliStatus", async (): Promise<OpenArtCliStatus> =>
    getOpenArtCliStatus(await refreshOpenArtCliBinary())
  );

  // ---- agents ----
  handle("agents:list", () => agents.listAgents());
  handle("agents:get", (_e, id: string) => {
    const r = agents.getAgent(id);
    if (!r) return null;
    const avatarDataUrl = r.meta.avatar?.kind === "image" ? agents.getAvatarDataUrl(id, r.meta.avatar) : null;
    return { meta: r.meta, prompt: r.prompt, avatarDataUrl };
  });
  handle("agents:create", (_e, data: { name: string; description?: string; avatar?: unknown; model?: string; allowedTools?: "all" | string[]; prompt?: string }) => {
    const id = agents.createAgent(data as never);
    return id;
  });
  handle("agents:update", (_e, id: string, patch: Record<string, unknown>) => {
    agents.updateAgent(id, patch as never);
  });
  handle("agents:uploadAvatar", async (_e, id: string, dataUrl: string) => {
    const filename = agents.saveAgentAvatar(id, dataUrl);
    agents.updateAgent(id, { avatar: { kind: "image", path: filename } } as never);
    return filename;
  });
  handle("agents:duplicate", (_e, id: string) => agents.duplicateAgent(id));
  handle("agents:remove", (_e, id: string, mode: "delete" | "archive") => {
    const ok = mode === "archive" ? agents.archiveAgent(id) : agents.deleteAgent(id);
    if (ok) {
      // chats bound to this agent revert to Default
      for (const e of chats.values()) {
        if (e.session.agentId === id) {
          e.session.agentId = null;
          sessions.saveSession(e.session);
          e.agent?.stop();
          e.agent = null;
        }
      }
    }
    return ok;
  });
  handle("agents:export", (_e, id: string) => {
    const r = agents.getAgent(id);
    if (!r) return null;
    return { json: JSON.stringify(r.meta, null, 2), md: r.prompt };
  });
  handle("agents:import", (_e, json: string, md: string) => agents.importAgent(json, md));

  // ---- productions (Production Assistant) ----
  /** Stream a log line to the Production UI. */
  const productionEmit = (id: string, message: string, level: ProductionEvent["level"] = "info", action?: Retry720pAction) => {
    safeSend("production:event", { id, message, level, ...(action ? { action } : {}) } satisfies ProductionEvent);
  };

  handle("production:list", () => productions.listProductions());

  handle("production:pickFolder", async () => {
    const res = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  });

  handle("production:create", (_e, name: string, folder: string) => {
    if (typeof folder !== "string" || !folder || typeof name !== "string") throw new Error("BAD_ARGS");
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch {
      throw new Error(`Can't create or open that folder: ${folder}`);
    }
    // `folder` is the parent the user picked; newProduction creates a
    // subfolder named after the production inside it.
    const p = productions.newProduction(name, folder);
    settings.addRecentProduction(p.meta.folder);
    setActiveProduction(p.meta.id);
    return p;
  });

  handle("production:import", (_e, folder: string) => {
    if (typeof folder !== "string" || !folder) throw new Error("BAD_ARGS");
    try {
      fs.statSync(folder);
    } catch {
      throw new Error(`That folder doesn't exist: ${folder}`);
    }
    // The picked folder IS the production folder (no subfolder is created —
    // its boards/, script.md, … are adopted as-is).
    const p = productions.importProduction(folder);
    settings.addRecentProduction(p.meta.folder);
    setActiveProduction(p.meta.id);
    // Follow the imported production's references like a normal open does.
    refWatcher.watch(p.meta.id, p);
    return p;
  });

  handle("production:load", (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (p) {
      settings.addRecentProduction(p.meta.folder);
      setActiveProduction(p.meta.id);
    }
    // Follow the open production's references so an external save lands
    // immediately (not just on the next window focus).
    refWatcher.watch(p ? p.meta.id : null);
    // Edit menu tracks the newly active production's undo availability.
    historyMenuState = historyState(id);
    installApplicationMenu();
    return p;
  });

  // The saved project, without `production:load`'s "the user opened this" side effects.
  handle("production:read", (_e, id: string) => productions.loadProduction(id));

  handle("production:save", (_e, p: Production, meta?: HistoryCommitMeta) => {
    // Persist renderer-owned state (edited shots, step focus, style…). The id
    // must exist already; new productions go through production:create. The
    // field-whitelist merge lives in the productions module (applyRendererState)
    // so the document's shape rules stay in one place, next to normalize.
    const existing = productions.loadProduction(p?.meta?.id);
    if (!existing) throw new Error("Production not found — it may have been deleted.");
    const next = productions.applyRendererState(existing, p);
    // The renderer's history meta (gesture coalescing) rides the write.
    productions.saveProduction(next, meta);
    // Keep script.md in sync (renames and renderer-side edits land here too).
    if (next.scenes.some((s) => s.shots.length)) {
      try {
        fs.writeFileSync(assetPath(next, next.assets.scriptMd), scriptMarkdown(next.meta.name, next.scenes), "utf8");
      } catch {
        /* non-fatal */
      }
    }
    // A save may have added/removed references — keep the watcher following them.
    refWatcher.watch(next.meta.id, next);
    return next;
  });

  // App-wide undo/redo (document-layer history). Serialized on the
  // per-production queue like every structural write, so a restore can
  // never interleave with a prompt save or a generation commit. Null =
  // nothing to undo/redo (the renderer keeps its current snapshot).
  //
  // A step that changes which picture a reference shows (the undo of a
  // replace) also re-makes the frame of every shot piped from it: that frame
  // is a copy in the boards folder, the same file before and after, so the
  // restored document alone would leave it showing the other picture.
  const restoreStep = (id: string, step: (id: string) => productions.ProductionFile | null): productions.ProductionFile | null => {
    const current = productions.loadProduction(id);
    const picturesBefore = current ? referencePictures(current) : null;
    const restored = step(id);
    if (restored && picturesBefore) {
      // The files behind the references are other files now: follow those.
      refWatcher.watch(id, restored);
      const changes = pipedReferencePictureChanges(picturesBefore, restored);
      if (changes.length) handleExternalRefChanges(id, changes, true);
    }
    return restored;
  };
  handle("production:undo", (_e, id: string) =>
    enqueueProduction(id, async () => restoreStep(id, undoProduction))
  );
  handle("production:redo", (_e, id: string) =>
    enqueueProduction(id, async () => restoreStep(id, redoProduction))
  );
  handle("production:historyState", (_e, id: string) => historyState(id));

  handle("production:remove", (_e, id: string, mode: "delete" | "archive") => {
    const ok = mode === "archive" ? productions.archiveProduction(id) : productions.deleteProduction(id);
    // The production's expense ledger is per-project; follow the same lifecycle.
    if (ok) {
      if (mode === "archive") ledger.archiveProject(id);
      else ledger.removeProject(id);
      // So do its Mograph videos' documents and its 3D chat (their files are in its folder, which is never touched).
      mograph?.productionRemoved(id, mode === "archive" ? "archive" : "delete");
      model3d?.productionRemoved(id, mode === "archive" ? "archive" : "delete");
      // A hard-deleted active production stops being a valid chat workspace.
      if (mode === "delete" && settings.getActiveProductionId() === id) setActiveProduction(null);
    }
    return ok;
  });

  handle("production:pickScriptFile", async () => {
    const res = await dialog.showOpenDialog(win!, {
      properties: ["openFile"],
      filters: [
        { name: "Scripts", extensions: ["pdf", "docx", "doc", "txt", "md", "markdown", "fountain"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  });

  handle("production:pickReferenceImage", async () => {
    const res = await dialog.showOpenDialog(win!, {
      properties: ["openFile"],
      filters: [
        { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    const file = res.canceled ? null : res.filePaths[0];
    if (!file) return null;
    try {
      let buf: Buffer = fs.readFileSync(file);
      let ext = path.extname(file).slice(1).toLowerCase().replace("jpg", "jpeg") || "png";
      // "All files" can pick a clip: never mint a fake `data:image/<video ext>`
      // (it would be saved as a .png holding video bytes). Videos enter as
      // media references via drag/paste instead.
      if (/^(mp4|m4v|mov|webm|mkv|avi|mpg|mpeg|wmv|flv|3gp)$/.test(ext)) throw new Error("That's a video file — drag it onto the references panel (or a storyboard frame) to add it as a video reference.");
      if (/^(mp3|wav|m4a|aac|ogg|flac)$/.test(ext)) throw new Error("That's an audio file — drag it onto the references panel (or the node graph) to add it as an audio reference.");
      if (buf.length > IMAGE_IMPORT_LIMIT_BYTES) {
        // Oversize: offer a JPEG downsample instead of refusing the import.
        // The picked file is only read — the original is never modified;
        // the converted bytes are what the caller imports.
        const choice = await dialog.showMessageBox(win!, {
          type: "question",
          message: OVERSIZE_IMAGE_MESSAGE,
          buttons: [OVERSIZE_IMAGE_CONVERT_LABEL, "Cancel"],
          defaultId: 0,
          cancelId: 1,
        });
        if (choice.response !== 0) return null;
        buf = shrinkImageToJpeg(buf, { decode: (b) => nativeImage.createFromBuffer(b) });
        ext = "jpeg";
      }
      return `data:image/${ext};base64,${buf.toString("base64")}`;
    } catch (e) {
      throw new Error(`Couldn't read that image: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  handle("production:ingest", async (_e, id: string, source: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (typeof source !== "string" || !source.trim()) throw new Error("Pick a script file or paste a Google Docs link first.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    p.status[1] = "running";
    productions.saveProduction(p);
    productionEmit(id, `Script ingestion started: ${source}`);
    try {
      await ingestScript(p, source, apiKey, settings.getModel(), (m, level) => productionEmit(id, m, level), settings.getBaseUrl());
      p.status[1] = "done";
    } catch (e) {
      p.status[1] = "error";
      productionEmit(id, friendlyApiError(e), "error");
      productions.saveProduction(p); // persist the error status
      throw new Error(friendlyApiError(e));
    }
    productions.saveProduction(p);
    return p;
  });

  // Step 2 magic wand: refine the style notes via one bounded LLM call.
  // Returns the refined string; the renderer keeps it in the draft until the
  // user saves (same flow as typing it by hand).
  handle("production:refineStyle", async (_e, id: string, style: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (typeof style !== "string" || !style.trim()) throw new Error("Write some style notes first, then refine them.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, "Refining the master style prompt…");
    try {
      // A short excerpt of the first scene's visuals gives tone context.
      const excerpt = (p.scenes[0]?.shots ?? []).slice(0, 5).map((s) => s.visual).join(" ").slice(0, 800);
      const refined = await refineStylePrompt(style.trim(), excerpt, apiKey, settings.getModel(), settings.getBaseUrl());
      productionEmit(id, "Style prompt refined.", "done");
      return refined;
    } catch (e) {
      const msg = friendlyApiError(e);
      productionEmit(id, msg, "error");
      throw new Error(msg);
    }
  });

  // Step 2 character builder: refine the character description via one LLM
  // call. Returns the refined text; the renderer keeps it in the description
  // box until the user generates (same flow as typing it by hand).
  handle("production:refineCharacterDescription", async (_e, id: string, description: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (typeof description !== "string" || !description.trim()) throw new Error("Describe the character first, then refine it.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, "Refining the character description…");
    try {
      const excerpt = (p.scenes[0]?.shots ?? []).slice(0, 5).map((s) => s.visual).join(" ").slice(0, 800);
      const refined = await refineCharacterDescription(description.trim(), excerpt, apiKey, settings.getModel(), settings.getBaseUrl());
      productionEmit(id, "Character description refined.", "done");
      return refined;
    } catch (e) {
      const msg = friendlyApiError(e);
      productionEmit(id, msg, "error");
      throw new Error(msg);
    }
  });

  // Step 2: fan rough style notes out into up to 5 distinct named styles.
  // Returns the list; the renderer numbers, ids, and persists them as the
  // production's `styles` set (which drives the Step 3 style dropdown).
  handle("production:generateStyles", async (_e, id: string, notes: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (typeof notes !== "string" || !notes.trim()) throw new Error("Write some style notes first, then generate styles.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, "Generating up to 5 named visual styles…");
    try {
      const excerpt = (p.scenes[0]?.shots ?? []).slice(0, 5).map((s) => s.visual).join(" ").slice(0, 800);
      const styles = await generateStyleSet(notes.trim(), excerpt, apiKey, settings.getModel(), undefined, settings.getBaseUrl());
      productionEmit(id, `Generated ${styles.length} style${styles.length === 1 ? "" : "s"}.`, "done");
      return styles;
    } catch (e) {
      const msg = friendlyApiError(e);
      productionEmit(id, msg, "error");
      throw new Error(msg);
    }
  });

  // Step 2: look at a reference image and distill one named style from it.
  // Keeps the input image as the style's frame (the look anchor) instead of
  // discarding it — the distilled text stays for text-only compatibility.
  // Markdown style presets (userData/style-presets, one .md per preset).
  // Seeded with the bundled defaults on first list; user edits/additions in
  // the folder are the whole point, so seeding never overwrites a file.
  const stylePresetsDir = (): string => path.join(app.getPath("userData"), "style-presets");
  const ensureStylePresets = (): string => {
    const dir = stylePresetsDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const seed of STYLE_PRESET_SEEDS) {
        const file = path.join(dir, seed.file);
        if (!fs.existsSync(file)) fs.writeFileSync(file, seed.content, "utf8");
      }
    } catch { /* listing below still returns what it can read */ }
    return dir;
  };
  handle("production:listStylePresets", (): StylePreset[] => {
    const dir = ensureStylePresets();
    const out: StylePreset[] = [];
    let files: string[] = [];
    try { files = fs.readdirSync(dir).filter((f) => /\.md$/i.test(f)).sort(); } catch { return out; }
    for (const file of files) {
      try {
        const preset = parseStylePreset(fs.readFileSync(path.join(dir, file), "utf8"), file);
        if (preset) out.push(preset);
      } catch { /* unreadable/malformed preset file: skip it, keep the rest */ }
    }
    return out;
  });
  handle("production:openStylePresetsFolder", async (): Promise<void> => {
    const dir = ensureStylePresets();
    await shell.openPath(dir);
  });

  handle("production:styleFromImage", async (_e, id: string, imageDataUrl: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (typeof imageDataUrl !== "string" || !imageDataUrl.startsWith("data:image/")) {
      throw new Error("Pick or paste an image first.");
    }
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, "Generating a style prompt from the image…");
    try {
      const excerpt = (p.scenes[0]?.shots ?? []).slice(0, 5).map((s) => s.visual).join(" ").slice(0, 800);
      const style = await stylePromptFromImage(imageDataUrl, excerpt, apiKey, settings.getModel(), settings.getBaseUrl());
      // Persist the source image as the style frame (frameSource "reference").
      let imagePath: string | undefined;
      try {
        imagePath = writeStyleFrame(p, `style-${Date.now().toString(36)}`, imageDataUrl);
        productions.saveProduction(p);
      } catch {
        imagePath = undefined;
      }
      productionEmit(id, `Style "${style.name}" generated from the image.`, "done");
      return { ...style, ...(imagePath ? { imagePath } : {}) };
    } catch (e) {
      const msg = friendlyApiError(e);
      productionEmit(id, msg, "error");
      throw new Error(msg);
    }
  });

  // Step 2: generate a style frame (look plate) for one style via the active
  // media provider — fixed neutral-subject scaffold + style text + brand.
  handle("production:generateStyleFrame", (_e, id: string, styleId: string, model?: string, resolution?: string, params?: Record<string, string | number | boolean | string[]>) =>
    runProductionJob(id, "generating a style frame", async (p, emit) => {
      const style = (p.styles ?? []).find((s) => s.id === styleId);
      if (!style) throw new Error("Style not found.");
      if (!style.prompt.trim() && !style.name.trim()) throw new Error("Write the style prompt first.");
      const refMedia = mediaFor(undefined);
      // Per-style overrides ride straight through; "auto"/blank means the
      // production default (the provider treats undefined and "auto" alike),
      // and for a production still on Auto, the default set in Settings.
      const modelOverride = styleFrameOverride(model) ?? (await imageDefaultFor(p));
      const resolutionOverride = styleFrameOverride(resolution);
      const gen = refMedia.imageGenFn(p, modelOverride, resolutionOverride, (m) => emit(m, "info"), "16:9");
      if (!gen) throw new Error(`${refMedia.displayName} isn't connected, so style frames can't be generated in-app.`);
      const prompt = styleFramePrompt(style.prompt || style.name, brandPrompt(p), settings.getPromptTemplates().styleFrame);
      emit(`Generating a style frame for "${style.name || `Style ${style.index}`}” (16:9)…`);
      // A fresh submission supersedes any earlier pending style-frame job.
      delete style.pendingImageGen;
      let buf: Buffer;
      try {
        buf = await gen(prompt, [], undefined, sanitizeGenParams(params), (rec) => {
          // The provider reports the receipt at submission (it keeps
          // rendering server-side if the wait is outlived) — keep it on the
          // style and persist immediately, so a quit mid-wait can still
          // reclaim it via production:recheckStyleFrame. Null = job spent.
          if (rec) style.pendingImageGen = rec;
          else delete style.pendingImageGen;
          void enqueueProduction(id, async () => {
            const fresh = productions.loadProduction(id);
            const st = fresh?.styles?.find((s) => s.id === styleId);
            if (!fresh || !st) return;
            if (rec) st.pendingImageGen = rec;
            else delete st.pendingImageGen;
            saveJobResult(fresh);
          }).catch(() => {});
        });
      } catch (e) {
        if (style.pendingImageGen) {
          emit(`Style "${style.name || `Style ${style.index}`}" frame is still rendering — recheck to download it when ready.`, "info");
          return;
        }
        throw e;
      }
      const ext = buf[0] === 0xff && buf[1] === 0xd8 ? "jpg" : "png";
      const rel = writeStyleFrame(p, style.id, `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${buf.toString("base64")}`);
      style.imagePath = rel;
      style.frameSource = "generated";
      delete style.pendingImageGen;
    })
  );

  // Step 2: attach an uploaded/pasted image as one style's frame.
  handle("production:setStyleFrame", (_e, id: string, styleId: string, imageDataUrl: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const style = (p.styles ?? []).find((s) => s.id === styleId);
    if (!style) throw new Error("Style not found.");
    if (typeof imageDataUrl !== "string" || !imageDataUrl.startsWith("data:image/")) {
      throw new Error("Pick or paste an image first.");
    }
    const rel = writeStyleFrame(p, style.id, imageDataUrl);
    // Replaced frame goes to the undo trash first (the unlink below then no-ops).
    if (style.imagePath && style.imagePath !== rel) mediaFiles.trashFile(p, style.imagePath, undoTrashDir(p));
    if (style.imagePath && style.imagePath !== rel) {
      try { fs.unlinkSync(assetPath(p, style.imagePath)); } catch { /* old frame already gone */ }
    }
    style.imagePath = rel;
    style.frameSource = "upload";
    productions.saveProduction(p);
    productionEmit(id, `Style frame set for "${style.name || `Style ${style.index}`}".`, "done");
    return p;
  });

  // Step 3: lock the look — copy an approved shot frame to styles/ and point
  // the shot's style (or the master) at it.
  handle("production:useShotAsStyleFrame", (_e, id: string, shotId: string, styleId?: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    // Lock the shot's CURRENT frame (the pipe when bound — a videogen-piped
    // shot contributes its feed still).
    const frame = resolveShotDisplay(shot);
    const srcRel = frame.media === "still" ? frame.path : frame.stillPath;
    if (!srcRel) throw new Error("That shot has no frame yet — generate it first.");
    const target = (p.styles ?? []).find((s) => s.id === (styleId || shot.style)) ?? p.styles?.[0];
    if (!target) throw new Error("No style to attach the frame to.");
    const buf = fs.readFileSync(assetPath(p, srcRel));
    const ext = path.extname(srcRel).slice(1).toLowerCase() || "jpg";
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "png" ? "image/png" : "image/jpeg";
    const rel = writeStyleFrame(p, target.id, `data:${mime};base64,${buf.toString("base64")}`);
    if (target.imagePath && target.imagePath !== rel) {
      mediaFiles.trashFile(p, target.imagePath, undoTrashDir(p));
    }
    target.imagePath = rel;
    target.frameSource = "anchor";
    p.anchorShotId = shot.id;
    productions.saveProduction(p);
    productionEmit(id, `Locked the look to shot ${shot.number} for "${target.name || `Style ${target.index}`}".`, "done");
    return p;
  });

  const mutateShots = (
    id: string,
    mutate: (p: Production) => void,
    baseRev?: number,
    meta?: HistoryCommitMeta
  ): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    // A stale destructive edit is rejected with a recoverable conflict
    // instead of being silently applied (the caller refreshes and retries).
    productions.assertFreshRevision(p, baseRev);
    mutate(p);
    setNextHistoryMeta(id, meta);
    // Keep the human-readable two-column markdown in sync with every edit.
    if (p.scenes.some((s) => s.shots.length)) {
      try {
        fs.writeFileSync(assetPath(p, p.assets.scriptMd), scriptMarkdown(p.meta.name, p.scenes), "utf8");
      } catch {
        /* folder may have been moved — non-fatal for an in-app edit */
      }
    }
    productions.saveProduction(p);
    return p;
  };

  /** Surface orphaned board folders a renumber had to park (a deleted
   *  shot's leftovers) instead of silently moving user files. */
  const emitParkedOrphans = (id: string, result: { parkedOrphans: Array<{ from: string; to: string }> }) => {
    for (const orphan of result.parkedOrphans) {
      productionEmit(id, `Orphaned board folder ${orphan.from} (no shot owns that number) was moved to ${orphan.to} so the renumber could proceed — no frames were deleted.`, "info");
    }
  };

  handle("production:insertShot", (_e, id: string, sceneNumber: number, index: number, shotId?: string) =>
    // Serialized per production (Fix B): insert/delete/prompt saves each
    // return whole-Production snapshots, so production order must match
    // request order — otherwise a prompt-save response produced before a
    // structural edit can resolve after it and overwrite newer state.
    // A caller-supplied shot id makes creation idempotent: repeating the call
    // after an uncertain response returns the already-created shot instead of
    // duplicating it.
    enqueueProduction(id, async () =>
      mutateShots(id, (p) => {
        const oldNumbers = new Map<string, string>();
        for (const scene of p.scenes) for (const shot of scene.shots) oldNumbers.set(shot.id, shot.number);
        shotter.insertShotAt(p.scenes, sceneNumber, index, "", "", typeof shotId === "string" && shotId ? shotId : undefined);
        // A front insert (or an exhausted mid-number gap) re-derives the whole
        // 100-grid; relocate board folders so files follow their shots.
        emitParkedOrphans(id, relocateBoardsForRenumber(p, oldNumbers));
      })
    )
  );

  handle("production:deleteShot", (_e, id: string, shotId: string, baseRev?: number) =>
    enqueueProduction(id, async () =>
      mutateShots(id, (p) => {
        // Archive the shot's board folder out of the numbered namespace
        // first, so deleting a shot never leaves an orphaned boards/<NNNN>
        // behind for a later reorder to trip over.
        const doomed = p.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
        if (doomed) deleteShotBoards(p, doomed);
        // Idempotent delete: a retry after an uncertain response finds nothing
        // and succeeds without changing the document instead of failing loudly.
        if (shotter.removeShotById(p.scenes, shotId)) {
          // A shot sequence never outlives its span: dissolve any sequence
          // this was the last member of (its clip is preserved as a
          // reference, exactly like an explicit sequence delete).
          removeShotsFromSequences(p, [shotId]);
        }
      }, baseRev)
    )
  );

  handle("production:updateShot", (_e, id: string, shotId: string, patch: { audio?: string; visual?: string }) =>
    mutateShots(id, (p) => {
      for (const scene of p.scenes) {
        const shot = scene.shots.find((s) => s.id === shotId);
        if (shot) {
          if (typeof patch.audio === "string") shot.audio = patch.audio;
          if (typeof patch.visual === "string") shot.visual = patch.visual;
          return;
        }
      }
      throw new Error("Shot not found.");
    })
  );

  handle("production:setShotNumber", (_e, id: string, shotId: string, number: string) =>
    mutateShots(id, (p) => {
      const { oldNumbers } = shotter.setShotNumber(p.scenes, shotId, number);
      emitParkedOrphans(id, relocateBoardsForRenumber(p, oldNumbers));
    })
  );

  handle("production:reorderShot", (_e, id: string, shotId: string, beforeShotId: string | null, endSceneNumber?: number, baseRev?: number) =>
    mutateShots(id, (p) => {
      const { oldNumbers } = shotter.reorderShot(p.scenes, shotId, beforeShotId, endSceneNumber);
      emitParkedOrphans(id, relocateBoardsForRenumber(p, oldNumbers));
    }, baseRev)
  );

  // Outdated panels (preserved from a previous script re-ingest). Restore pulls
  // one back into the active storyboard with a fresh number and relocates its
  // board files; remove permanently drops it and its files. Both are serialized
  // per production so they can't race an in-flight generation job.
  handle("production:restoreOutdatedShot", (_e, id: string, shotId: string) =>
    enqueueProduction(id, async () =>
      mutateShots(id, (p) => {
        const shot = restoreOutdatedShot(p, shotId);
        productionEmit(id, `Restored outdated panel as shot ${shot.number}.`, "done");
      })
    )
  );

  handle("production:removeOutdatedShot", (_e, id: string, shotId: string, baseRev?: number) =>
    enqueueProduction(id, async () =>
      mutateShots(id, (p) => {
        // Idempotent delete: a retry after an uncertain response finds
        // nothing and succeeds without changing the document.
        if ((p.outdatedShots ?? []).some((s) => s.id === shotId)) {
          removeOutdatedShot(p, shotId);
          // Permanent removal also drops the shot from any sequence span.
          removeShotsFromSequences(p, [shotId]);
        }
      }, baseRev)
    )
  );

  // Shot sequence delete (the storyboard bar's delete). A generated sequence
  // video is preserved as a "Shot Sequences" reference first — the confirm
  // dialog warns about this. Thin wiring — the preserve/drop lives in
  // pipeline.removeShotSequence.
  handle("production:deleteShotSequence", (_e, id: string, sequenceId: string, baseRev?: number) =>
    enqueueProduction(id, async () =>
      mutateShots(id, (p) => {
        // Idempotent delete: a retry after an uncertain response finds
        // nothing and succeeds without changing the document.
        if (!(p.shotSequences ?? []).some((s) => s.id === sequenceId)) return;
        const { seq, saved } = removeShotSequence(p, sequenceId);
        productionEmit(
          id,
          saved
            ? `Deleted ${seq.name} — its video was saved to references as "${saved.name}".`
            : `Deleted ${seq.name}.`,
          "done"
        );
      }, baseRev)
    )
  );

  handle("production:startBlank", (_e, id: string) =>
    mutateShots(id, (p) => {
      if (p.scenes.length) throw new Error("This production already has scenes — re-ingest or edit instead.");
      p.scenes = shotter.blankScenes();
      p.scriptSource = "Blank start";
      p.status[1] = "done";
    })
  );

  handle("production:addScene", (_e, id: string, afterSceneNumber: number | null) =>
    mutateShots(id, (p) => {
      shotter.insertScene(p.scenes, afterSceneNumber);
    })
  );

  // Scene delete (Feature #12, unblocked by app-wide undo): the scene's
  // shots archive their board folders exactly like a shot delete
  // (recoverable under boards/outdated/<shotId>/), dissolved sequences
  // preserve their clip as a reference like a shot delete, and the whole
  // removal is ONE undo step — one mutateShots transaction, forced so
  // it can never coalesce into a neighboring gesture.
  handle("production:deleteScene", (_e, id: string, sceneNumber: number, baseRev?: number) =>
    enqueueProduction(id, async () =>
      mutateShots(id, (p) => {
        const scene = p.scenes.find((s) => s.number === sceneNumber);
        if (!scene) return; // idempotent: already gone (retry-safe)
        const shotIds = scene.shots.map((s) => s.id);
        for (const s of [...scene.shots]) deleteShotBoards(p, s);
        shotter.deleteScene(p.scenes, sceneNumber);
        if (shotIds.length) removeShotsFromSequences(p, shotIds);
        productionEmit(id, `Deleted scene ${sceneNumber} "${scene.title}" (${shotIds.length} shot${shotIds.length === 1 ? "" : "s"}). Undo with Ctrl+Z.`, "done");
      }, baseRev, { forceStep: true })
    )
  );

  handle("production:renameScene", (_e, id: string, sceneNumber: number, title: string) =>
    mutateShots(id, (p) => {
      shotter.renameScene(p.scenes, sceneNumber, title);
    })
  );

  /** Per-production FIFO for SHORT critical sections that return whole-
   *  production snapshots — structural edits (`insertShot`/`deleteShot`/…),
   *  prompt saves (`updateBoardPrompt`), and the rebased commit every
   *  generation runner performs. Serializing them keeps response order matching
   *  request order and prevents two load→mutate→save blocks from clobbering
   *  each other. Long-running generation work runs off this queue (see
   *  `enqueueGeneration`) so it can't block a prompt save for minutes. */
  const productionQueues = new Map<string, Promise<unknown>>();
  function enqueueProduction<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = productionQueues.get(id) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    productionQueues.set(id, next.catch(() => {}));
    return next;
  }

  /** Per-production chain for LONG-RUNNING generation jobs (image batches,
   *  per-frame/node generations, LLM prompt batches). The work runs OFF the
   *  shared production queue so the short writes that share it — prompt saves
   *  (`updateBoardPrompt`), structural edits — commit immediately while a
   *  frame renders; a job's finished work is committed back through
   *  `enqueueProduction` (every runner rebases onto the freshest on-disk
   *  production), so the commit stays mutually exclusive with those writes.
   *  Jobs still serialize among themselves per production, so each sees the
   *  frames recorded by earlier jobs. `runVideoJob` runs even its work fully
   *  concurrently (long vendor polls). */
  const generationQueues = new Map<string, Promise<unknown>>();
  function enqueueGeneration<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = generationQueues.get(id) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    generationQueues.set(id, next.catch(() => {}));
    return next;
  }

  /** Save what a background job produced and tell every window. The job's IPC
   *  reply only reaches the caller that awaited it - a queue retry, a resumed
   *  job, the agent's tools, a reloaded window or the other canvas window would
   *  otherwise keep showing the frame as it was before the job. */
  function saveJobResult(p: Production): void {
    productions.saveProduction(p);
    announceProductionChanged(p.meta.id);
  }
  /** Tell every window a production changed on disk, so each reloads it. */
  function announceProductionChanged(id: string): void {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("production:changed", id);
      } catch { /* a destroyed window must not break the broadcast */ }
    }
  }

  /** Rebase a finished generation onto the latest on-disk production. Long
   *  jobs (board generation, board edits) hold their own copy of the
   *  production for minutes; meanwhile the user may edit prompts, switch the
   *  model, etc. (each persisted immediately by the renderer). Saving the job's
   *  stale copy would silently revert those edits. Instead: reload the current
   *  production and copy over ONLY the fields this job actually changed,
   *  so concurrent user edits survive. */
  function rebaseProduction(before: Production, after: Production): Production {
    const fresh = productions.loadProduction(after.meta.id);
    if (!fresh) return after;
    // Top-level fields the pipeline owns (step status markers + magic prompt
    // state + Step 5 assembly bookkeeping). `assembly` is included so an
    // assemble()/renderAnimatic() run persists its assembledAt/renderPath.
    // `characters`/`references`/`referenceCategories` are included so the
    // runProductionJob-based generators (reference-image gen, character
    // builder) persist their new/updated entries — without them those changes
    // were silently dropped on save. `styles` is included so the style-frame
    // generator's written frame + pending-job record persist the same way.
    for (const k of ["status", "currentStep", "magicEnabled", "magicBible", "magicRefDecisions", "assembly", "characters", "referenceCategories", "styles"] as const) {
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
        (fresh as unknown as Record<string, unknown>)[k] = after[k];
      }
    }
    // `references` is edited one reference at a time while a job runs (a
    // delete or purge to the Trash, a restore, an import): copy ONLY the
    // entries this job added or changed. Copying its whole list would bring
    // back references trashed meanwhile and drop ones restored meanwhile.
    if (JSON.stringify(before.references) !== JSON.stringify(after.references)) {
      fresh.references = productions.applyReferenceDelta(fresh.references, before.references, after.references);
    }
    // magicPrompts is keyed by shot id and written one entry at a time (bulk
    // generation, per-shot regeneration, and the prompt drawer's
    // updateBoardPrompt all mutate single keys). Copy ONLY the keys this job
    // actually changed — copying the whole map would revert any other shot's
    // prompt that landed while the job ran, which is how an edit on one frame
    // surfaced on another.
    const beforeMagic = before.magicPrompts ?? {};
    const afterMagic = after.magicPrompts ?? {};
    if (JSON.stringify(beforeMagic) !== JSON.stringify(afterMagic)) {
      fresh.magicPrompts = productions.applyMagicPromptDelta(fresh.magicPrompts, beforeMagic, afterMagic);
    }
    const flat = (p: Production) => p.scenes.flatMap((s) => s.shots);
    const prevById = new Map(flat(before).map((s) => [s.id, s]));
    const nextById = new Map(flat(after).map((s) => [s.id, s]));
    for (const shot of flat(fresh)) {
      const prev = prevById.get(shot.id);
      const next = nextById.get(shot.id);
      if (!prev || !next) continue;
      // The freshest disk node state + stored graph, captured before the
      // wholesale field copy below overwrites them with the job's copies.
      const freshNodeState = {
        graphEditNodes: shot.graphEditNodes,
        graphVideoNodes: shot.graphVideoNodes,
        graphUpscale: shot.graphUpscale,
        graphImageGens: shot.graphImageGens,
        graphImageGenIndex: shot.graphImageGenIndex,
        graphTweenBlocks: shot.graphTweenBlocks,
      } as ProductionShot;
      const freshVideoGens = { gens: shot.graphVideoGens, genIndex: shot.graphVideoGenIndex };
      const freshGraph = shot.graph;
      // Copy every shot field the job mutated (artwork, artworkHistory,
      // durationSec/transition for timing, …) but leave untouched fields —
      // e.g. prompt / style / ref overrides edited mid-run — at their
      // fresher on-disk values.
      applyJobShotChanges(prev, next, shot);
      // A mid-job selection change (Make Primary / node cycling) must survive
      // the job's copied generation array — re-anchor at the user's path.
      // (The old flat video list; the image node's list is merged below.)
      if (JSON.stringify(prev.graphVideoGens) !== JSON.stringify(next.graphVideoGens)) {
        shot.graphVideoGenIndex = rebaseGenIndex(
          prev.graphVideoGens, prev.graphVideoGenIndex, freshVideoGens.gens, freshVideoGens.genIndex, next.graphVideoGens, next.graphVideoGenIndex,
        );
      }
      // Take lists are the job's additions on top of what reached disk while
      // it ran (a late result fetched meanwhile, another job's take); every
      // other node field (prompt/tags, source wiring, reference lists, picks)
      // and node membership belong to the fresher disk state, so a node
      // rewired mid-job keeps its wire.
      const mergedNodes = mergeJobShotNodes(prev, freshNodeState, next);
      if (mergedNodes.graphEditNodes !== undefined) shot.graphEditNodes = mergedNodes.graphEditNodes;
      if (mergedNodes.graphVideoNodes !== undefined) shot.graphVideoNodes = mergedNodes.graphVideoNodes;
      if (mergedNodes.graphUpscale !== undefined) shot.graphUpscale = mergedNodes.graphUpscale;
      if ("graphImageGens" in mergedNodes) {
        if (mergedNodes.graphImageGens !== undefined) shot.graphImageGens = mergedNodes.graphImageGens;
        else delete shot.graphImageGens;
        if (mergedNodes.graphImageGenIndex !== undefined) shot.graphImageGenIndex = mergedNodes.graphImageGenIndex;
        else delete shot.graphImageGenIndex;
      }
      if (mergedNodes.graphTweenBlocks !== undefined) shot.graphTweenBlocks = mergedNodes.graphTweenBlocks;
      // The stored graph is wiring the user may have edited mid-job. When
      // both sides changed it, the disk wiring wins and only the job's
      // output binding is re-applied onto it.
      if (
        freshGraph &&
        JSON.stringify(prev.graph) !== JSON.stringify(next.graph) &&
        JSON.stringify(prev.graph) !== JSON.stringify(freshGraph)
      ) {
        shot.graph = freshGraph;
        syncShotGraphOutput(shot);
      }
      // A reorder that committed mid-job renumbered this shot and relocated
      // its folder; files THIS job just wrote landed under the stale number
      // (possibly inside another shot's folder now). Rehome exactly those
      // files so document numbers and folder names cannot drift apart.
      if (prev.number !== shot.number) rehomeJobFilesAfterRenumber(fresh, shot, prev.number);
      // (Phase 4: the artwork/videoPath mirrors are no longer re-derived
      // after the re-anchor — every surface resolves the pipe live, so the
      // committed pipe + take selections are the whole truth.)
    }
    // Shot sequences hold their video-node histories like the shot graph does
    // (a sequence generation commits its takes through here): copy only the
    // entries this job changed onto the freshest disk list — never the whole
    // array, which would revert a concurrent edit on some other sequence —
    // and re-anchor each changed node's take selection.
    const beforeSeqs = before.shotSequences ?? [];
    const afterSeqs = after.shotSequences ?? [];
    if (JSON.stringify(beforeSeqs) !== JSON.stringify(afterSeqs)) {
      const prevSeqById = new Map(beforeSeqs.map((s) => [s.id, s]));
      const nextSeqById = new Map(afterSeqs.map((s) => [s.id, s]));
      for (const seq of fresh.shotSequences ?? []) {
        const prevSeq = prevSeqById.get(seq.id);
        const nextSeq = nextSeqById.get(seq.id);
        if (!prevSeq || !nextSeq) continue;
        const freshSeqGraph = seq.graph;
        for (const key of Object.keys(nextSeq) as (keyof ShotSequence)[]) {
          if (JSON.stringify(prevSeq[key]) !== JSON.stringify(nextSeq[key])) {
            (seq as unknown as Record<string, unknown>)[key] = nextSeq[key];
          }
        }
        // Same rule as the shot graph: the job lands only the sequence
        // nodes' take histories; wiring/prompts edited mid-job survive.
        if (seq.graph && nextSeq.graph) {
          const mergedSeqNodes = mergeJobShotNodes(
            prevSeq.graph ?? ({} as ProductionShot),
            freshSeqGraph ?? ({} as ProductionShot),
            nextSeq.graph
          );
          if (mergedSeqNodes.graphVideoNodes !== undefined) seq.graph.graphVideoNodes = mergedSeqNodes.graphVideoNodes;
        }
      }
    }
    return fresh;
  }

  // ---- The generation log ---------------------------------------------------
  // One row per job a provider accepted, in a file of main's own per
  // production (not in the production document: a job's save copies its own
  // copy of the shot over the disk, so two jobs on one shot dropped each
  // other's receipts, and the next job on a shot took the one slot a shot
  // had). A row is how a result that outlived its wait is fetched later, on
  // the node that asked. See generations.ts.
  const generationLog = createGenerationLog({
    dir: path.join(app.getPath("userData"), "generations"),
    // The rows stay in memory and go out with the next change.
    onWriteError: (file, e) => mainLog(`generation log: could not write ${file}: ${e instanceof Error ? e.message : String(e)}`),
  });
  /** What a fetched result costs, recorded as its direct generation would
   *  have been (the submit never reached its own recorder: the wait ran out
   *  or the download failed). Uses the settings kept on the receipt. */
  async function billFetchedGeneration(productionId: string, row: GenerationRow): Promise<void> {
    const pending = row.receipt;
    const params = pending.params && Object.keys(pending.params).length ? { params: { ...pending.params } } : {};
    if (row.media === "image") {
      const credits = await mediaFor(row.receipt.model).getGenerationCost?.({
        model: row.receipt.model, kind: "image",
        ...(row.receipt.resolution ? { resolution: row.receipt.resolution } : {}),
        ...(row.receipt.aspectRatio ? { aspectRatio: row.receipt.aspectRatio } : {}),
        ...(row.receipt.quality ? { quality: row.receipt.quality } : {}),
        ...params,
      }) ?? undefined;
      ledger.recordGeneration({
        kind: "image", model: row.receipt.model, resolution: row.receipt.resolution ?? "", aspectRatio: row.receipt.aspectRatio,
        ...params, credits, at: Date.now(), productionId, shotId: row.shotId,
      }, settings.getHiggsfieldCreditUsd());
      return;
    }
    const credits = await mediaFor(row.receipt.model).getGenerationCost?.({
      model: row.receipt.model, kind: "video",
      ...(row.receipt.resolution ? { resolution: row.receipt.resolution } : {}),
      ...(row.receipt.durationSec ? { durationSec: row.receipt.durationSec } : {}),
      ...params,
    }) ?? undefined;
    ledger.recordGeneration({
      kind: "video", model: row.receipt.model, resolution: row.receipt.resolution ?? "", durationSec: row.receipt.durationSec,
      ...params, credits, at: Date.now(), productionId, shotId: row.shotId,
    }, settings.getHiggsfieldCreditUsd());
  }
  const generations = createGenerationService({
    log: generationLog,
    loadProduction: (id) => productions.loadProduction(id),
    enqueueProduction,
    saveJobResult,
    provider: (model) => mediaFor(model),
    // The provider accepted the job: its id goes on the queue job that is
    // running (synchronously, still inside that job's async context).
    onAccepted: (jobId, model) => recordProviderTask(jobId, providerFromModel(model), model),
    bill: billFetchedGeneration,
    videoSize: (p, rel) => clipSize(p, rel),
    // A receipt that kept no hashes of what was uploaded: work them out from
    // the shot's style frame and references, so a fetch can still tell an
    // echoed input (usually the style frame) from the finished picture.
    imageRefHashes(p, shot) {
      const style = styleFrameForShot(p, shot);
      const styleDataUrl = style ? styleFrameDataUrl(p, style) : undefined;
      const dataUrls = [
        ...(styleDataUrl ? [styleDataUrl] : []),
        ...shotReferences(p, shot).filter((r) => r.artwork).map((r) => r.artwork!),
      ];
      const hashes = new Set<string>();
      for (const du of dataUrls) {
        const bytes = dataUrlToBytes(du);
        if (bytes && bytes.length) hashes.add(createHash("sha1").update(bytes).digest("hex"));
      }
      return [...hashes];
    },
    // The queue row of the job whose wait ran out said "failed": its result
    // is in now, so the row goes.
    onLanded(_productionId, row) {
      const jobId = row.receipt.historyId;
      if (!jobId) return;
      for (const job of jobLedger.snapshot().jobs) {
        if (job.taskId === jobId && (job.state === "failed" || job.state === "interrupted")) jobLedger.dismiss(job.id);
      }
    },
    emit: (id, text, level) => productionEmit(id, text, level),
  });
  generations.subscribe((snapshot) => {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("production:generationsChanged", snapshot);
      } catch { /* a destroyed window must not break the broadcast */ }
    }
  });
  /** Ids of the shots with a video job still rendering at a provider (empty
   *  when the log cannot be read: this only feeds warnings and summaries). */
  function renderingVideoShots(productionId: string): Set<string> {
    try {
      return new Set(generationLog.rows(productionId).filter((r) => r.state === "rendering" && r.media === "video").map((r) => r.shotId));
    } catch {
      return new Set();
    }
  }
  // Late results are collected without a click (generations.ts, collector).
  const stopGenerationCollector = generations.startCollector();
  app.once("before-quit", stopGenerationCollector);

  /** After a failed video submission: if an oversize (>720p) saved video
   *  reference took part and this job is not still pending, offer the
   *  one-click 720p-copy retry on the production log. Best-effort — a probe
   *  failure simply means no offer; the original error still surfaces.
   *  `leftPending`: this job was accepted and is still rendering (its row
   *  is in the generation log), so there is nothing to retry. */
  async function emit720pRetryOffer(
    id: string,
    p: Production,
    shot: ProductionShot,
    args: { inputs: ReturnType<typeof videoRefsForIds>; providerId: string; surface: Retry720pAction["surface"]; nodeId?: string; mayHaveBilled: boolean; leftPending: boolean }
  ): Promise<void> {
    try {
      const leftPending = args.leftPending;
      if (!args.inputs.length || leftPending) return;
      const bin = await resolveFfmpeg();
      if (!bin) return;
      const probed = await probeVideoInputs(p, args.inputs, (abs) => probeVideoSize(bin, abs));
      const offer = retry720pOffer({
        inputs: probed,
        hasPending: leftPending,
        providerId: args.providerId,
        shotId: shot.id,
        nodeId: args.nodeId,
        surface: args.surface,
        mayHaveBilled: args.mayHaveBilled,
      });
      if (!offer) return;
      const names = offer.refs.map((r) => `"${r.name}" (${r.height}p)`).join(", ");
      productionEmit(
        id,
        `Shot ${shot.number}: video reference${offer.refs.length === 1 ? "" : "s"} ${names} over 720p — if the model rejected the size, create a 720p copy and retry:`,
        "info",
        offer
      );
    } catch { /* the offer is best-effort; the real error is rethrown by the caller */ }
  }

  /** Proactive counterpart of the retry offer, for a video node's ticked
   *  "Downsample reference video to 720p": build this submission's swaps by
   *  creating/reusing each oversize input's 720p duplicate up front. Unlike
   *  the best-effort offer this THROWS (no encoder / failed transcode) so
   *  the caller submits nothing instead of uploading at native resolution
   *  against the user's tick. New duplicates ride the job's save. */
  async function buildProactive720pSwaps(p: Production, inputs: VideoInputRef[]): Promise<ResolvedRefSwap[]> {
    if (!inputs.length) return [];
    const bin = await resolveFfmpeg();
    if (!bin) throw new Error("Downsample reference video to 720p is on, but no video encoder is available — nothing was submitted.");
    return proactive720pSwaps(p, inputs, {
      probe: (abs) => probeVideoSize(bin, abs),
      createDup: (refId) => create720pReference(p, refId, {
        resolveBin: resolveFfmpeg,
        run: (b, argv) => runFfmpeg(b, argv),
        probe: (b, abs) => probeVideoSize(b, abs),
      }),
    });
  }

  /** The same tick for clips wired straight from a video node (no saved
   *  reference to duplicate): each one over 720p gets a 720p working file
   *  outside the production, uploaded in its place for this submission (see
   *  wired-clips.ts). Take path → that file. Like the swaps above this THROWS
   *  when there is no encoder or a transcode fails, so nothing is submitted
   *  at full size against the user's tick. */
  async function buildWiredClip720p(p: Production, clips: WiredClip[]): Promise<Map<string, string>> {
    if (!clips.length) return new Map();
    const bin = await resolveFfmpeg();
    if (!bin) throw new Error("Downsample reference video to 720p is on, but no video encoder is available — nothing was submitted.");
    return wiredClips720p(clips, {
      dir: path.join(os.tmpdir(), "cascade-wired-clips"),
      abs: (rel) => assetPath(p, rel),
      probe: (abs) => probeVideoSize(bin, abs),
      transcode: (src, dest) => transcodeVideoFileTo720p(src, dest, {
        resolveBin: resolveFfmpeg,
        run: (b, argv) => runFfmpeg(b, argv),
        probe: (b, abs) => probeVideoSize(b, abs),
      }),
    });
  }

  /** After a failed video submission that sent wired clips at their own size
   *  (the tick was off): name each one over 720p and the tick that shrinks
   *  it. A line in the log only; nothing is retried. Best-effort, like the
   *  offer above, and silent while this job is still pending. */
  async function emitWiredClipSizeHint(
    id: string,
    p: Production,
    shot: ProductionShot,
    args: { clips: WiredClip[]; providerId: string; leftPending: boolean }
  ): Promise<void> {
    try {
      if (!args.clips.length) return;
      const leftPending = args.leftPending;
      if (leftPending) return;
      const bin = await resolveFfmpeg();
      if (!bin) return;
      const probed = await probeWiredClips(args.clips, (rel) => assetPath(p, rel), (abs) => probeVideoSize(bin, abs));
      const over = oversizeWiredClips({ clips: probed, hasPending: leftPending, providerId: args.providerId });
      if (!over.length) return;
      const names = over.map((c) => `${c.name} (${c.height}p)`).join(", ");
      productionEmit(
        id,
        `Shot ${shot.number}: ${names} ${over.length === 1 ? "is" : "are"} over 720p — if the model rejected the size, tick "Downsample reference video to 720p" on the node and generate again.`,
        "info"
      );
    } catch { /* the hint is best-effort; the real error is rethrown by the caller */ }
  }

  /** Shared runner for the LLM/image-driven steps (3 & 4): status + log + persist. */
  async function runProductionStep(
    id: string,
    step: 3 | 4 | 5,
    label: string,
    fn: (p: Production, emit: (m: string, l?: ProductionEvent["level"]) => void) => Promise<void>,
    opts: { needsApiKey?: boolean } = {}
  ): Promise<Production> {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (!p.scenes.some((s) => s.shots.length)) throw new Error("No shots yet — ingest a script on the Script page first.");
    if (opts.needsApiKey !== false && !settings.getApiKey()) {
      throw new Error(apiKeyRequired());
    }
    p.status[step] = "running";
    productions.saveProduction(p);
    productionEmit(id, `Step ${step} started: ${label}`);
    try {
      // The generation runs under the generation chain (off the shared
      // production queue) so a prompt edit made while a frame renders commits
      // immediately; the rebased save commits back on the shared queue. The
      // production is loaded INSIDE the generation chain so this job sees
      // every frame recorded by earlier jobs, and its commit can't clobber
      // them.
      await enqueueGeneration(id, async () => {
        const pq = productions.loadProduction(id);
        if (!pq) throw new Error("Production not found.");
        pq.status[step] = "running";
        const before = structuredClone(pq);
        let failure: unknown = null;
        try {
          await fn(pq, (m, l) => productionEmit(id, m, l));
        } catch (e) {
          failure = e;
          pq.status[step] = "error";
        }
        // Persist even on failure: a batch whose last step throws (e.g. every
        // board failed) still recorded a pending job per shot — the only
        // handle on a vendor job still rendering — and its error status. A
        // skipped save here dropped the pending record and stranded the frame.
        // The commit rides the shared queue (rebase is synchronous), so a
        // concurrent prompt save can't be lost.
        await enqueueProduction(id, async () => {
          saveJobResult(rebaseProduction(before, pq));
        });
        if (failure) throw failure;
      });
    } catch (e) {
      productionEmit(id, friendlyApiError(e), "error");
      throw new Error(friendlyApiError(e));
    }
    return productions.loadProduction(id) ?? p;
  }

  /** Background job runner for per-shot work that isn't tied to a pipeline step
   *  (video generation, removal) — serialized per production, rebased onto the
   *  freshest on-disk state before saving, logged via productionEmit. Like
   *  `runProductionStep`, the job runs off the shared production queue and only
   *  its rebased commit rides `enqueueProduction`. */
  async function runProductionJob(
    id: string,
    label: string,
    fn: (p: Production, emit: (m: string, l?: ProductionEvent["level"]) => void) => Promise<void>
  ): Promise<Production> {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    productionEmit(id, `${label}…`);
    try {
      await enqueueGeneration(id, async () => {
        const pq = productions.loadProduction(id);
        if (!pq) throw new Error("Production not found.");
        const before = structuredClone(pq);
        let failure: unknown = null;
        try {
          await fn(pq, (m, l) => productionEmit(id, m, l));
        } catch (e) {
          failure = e;
        }
        // Persist even on failure: a recheck that finds a dead job deletes its
        // pending record (which must stick), and a job that records one must
        // keep it. Dropping the save left the shot stuck showing as pending.
        await enqueueProduction(id, async () => {
          saveJobResult(rebaseProduction(before, pq));
        });
        if (failure) throw failure;
      });
    } catch (e) {
      productionEmit(id, friendlyApiError(e), "error");
      throw new Error(friendlyApiError(e));
    }
    return productions.loadProduction(id) ?? p;
  }

  /** Video-job runner: generations run CONCURRENTLY (submit + 20-min poll off
   *  the queue) so N shots/blocks can render at once; only the short
   *  load→rebase→save commit rides the per-production FIFO. Each job mutates
   *  its own loaded copy, so concurrent jobs never share objects — the commit
   *  replays only that job's field diffs onto the freshest disk state. */
  async function runVideoJob(
    id: string,
    label: string,
    fn: (p: Production, emit: (m: string, l?: ProductionEvent["level"]) => void) => Promise<void>
  ): Promise<Production> {
    const snap = productions.loadProduction(id);
    if (!snap) throw new Error("Production not found.");
    productionEmit(id, `${label}…`);
    const before = structuredClone(snap);
    let failure: unknown = null;
    try {
      await fn(snap, (m, l) => productionEmit(id, m, l));
    } catch (e) {
      productionEmit(id, friendlyApiError(e), "error");
      failure = e;
    }
    // Persist even on failure: a job that outlives its wait records a pending
    // record on the shot that a later Fetch must see — dropping the save would
    // lose the only handle on the still-rendering vendor job.
    await enqueueProduction(id, async () => {
      saveJobResult(rebaseProduction(before, snap));
    });
    if (failure) throw new Error(friendlyApiError(failure));
    return productions.loadProduction(id) ?? snap;
  }

  // Step 3: storyboard frame generation (batched or single-shot). In-app
  // generation goes through the active media provider; when that isn't
  // connected we export per-shot prompts instead so the user can generate
  // the frames elsewhere and import them (production:importBoards).
  const boardsOrPrompts = async (
    p: Production,
    emit: (m: string, l?: ProductionEvent["level"]) => void,
    genOpts: { maxShots?: number; regenerateAll?: boolean; onlyShotId?: string; shotIds?: string[] }
  ): Promise<void> => {
    // Route by the production's stored pick, not the global vendor: an
    // explicit `higgsfield-cli:…` (or legacy `higgsfield:…`) pick rides
    // Higgsfield even when the global is OpenArt (mirrors the video-node
    // path via mediaFor). "auto"/empty defers to the global, and takes the
    // model Settings → Default Models sets for the storyboard, if any.
    const routed = mediaFor(p.openArt?.model);
    const gen = routed.imageGenFn(p, await imageDefaultFor(p), undefined, (m) => emit(m, "info"));
    if (!gen) {
      emit(`${routed.displayName} isn't connected (no image-generation tool found), so frames can't be generated in-app.`, "error");
      exportBoardPrompts(p, emit, settings.getPromptTemplates().lookClause);
      emit("Generate the frames with those prompts, then use “Import frames…” (name each file with its shot number, e.g. 0100.png).", "info");
      p.status[3] = "todo";
      return;
    }
    emit(`Using ${routed.displayName} for image generation.`);
    await generateBoards(p, gen, emit, { ...genOpts, providerName: routed.displayName, lookClause: settings.getPromptTemplates().lookClause, receipts: (shot) => generations.imageReceipts(p.meta.id, shot.id) });
  };

  handle("production:generateBoards", (_e, id: string, opts?: { maxShots?: number; regenerateAll?: boolean }) =>
    runProductionStep(id, 3, opts?.regenerateAll ? "regenerating all storyboards" : "storyboard generation", async (p, emit) => {
      await boardsOrPrompts(p, emit, opts ?? {});
    }, { needsApiKey: false })
  );

  handle("production:regenerateBoard", (_e, id: string, shotId: string) =>
    runProductionStep(id, 3, `regenerating one board`, async (p, emit) => {
      await boardsOrPrompts(p, emit, { onlyShotId: shotId });
    }, { needsApiKey: false })
  );

  // Step 3: regenerate several frames in parallel within ONE shared production
  // (single load + save, concurrency handled inside generateBoards — avoids
  // the clobber that parallel per-frame saves would cause).
  handle("production:regenerateBoards", (_e, id: string, shotIds: string[]) =>
    runProductionStep(id, 3, `regenerating ${(shotIds ?? []).length} boards`, async (p, emit) => {
      await boardsOrPrompts(p, emit, { shotIds: Array.isArray(shotIds) ? shotIds : [shotIds] });
    }, { needsApiKey: false })
  );

  // Step 3: reclaim a frame whose async vendor job outlived the generating
  // call — the active provider re-polls it via recheckPendingImage.
  // the wait timed out or the finished image couldn't be downloaded. The job
  // keeps rendering server-side, so a recheck re-polls it and downloads the
  // image when ready, recovering the frame without a second generation.
  // The fetch itself is `generations.check`: it asks the provider by the
  // job's own id, lands the result on the node that asked, marks the row and
  // then bills, in that order, so a billing failure can never leave a landed
  // result looking as if it were still rendering.
  /** Move the receipts an older Cascade kept on the shot into the log, once. */
  async function adoptOldReceipts(id: string): Promise<void> {
    await enqueueProduction(id, async () => {
      const fresh = productions.loadProduction(id);
      if (fresh && generations.adoptShotReceipts(fresh)) saveJobResult(fresh);
    });
  }
  /** Check `rows` and answer with the production as it is now. The first
   *  thing that went wrong is thrown after every row was tried, so the
   *  caller sees why a result did not come in. */
  async function fetchGenerationRows(id: string, rows: GenerationRow[]): Promise<Production> {
    const tally = await generations.checkRows(id, rows);
    if (tally.firstError) {
      productionEmit(id, friendlyApiError(tally.firstError), "error");
      throw new Error(friendlyApiError(tally.firstError));
    }
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return p;
  }
  function shotOrThrow(id: string, shotId: string): { p: Production; shot: ProductionShot } {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    return { p, shot };
  }

  handle("production:recheckBoard", async (_e, id: string, shotId: string): Promise<Production> => {
    const { p, shot } = shotOrThrow(id, shotId);
    await adoptOldReceipts(id);
    const rows = generations.rendering(id, shotId, "image");
    if (!rows.length) {
      productionEmit(id, `Shot ${shot.number}: nothing pending to recheck.`, "info");
      return productions.loadProduction(id) ?? p;
    }
    return fetchGenerationRows(id, rows);
  });

  // One row: the node's own "Check now".
  handle("production:recheckGeneration", async (_e, id: string, rowId: string): Promise<Production> => {
    const row = generationLog.get(id, rowId);
    if (!row) throw new Error("That generation is no longer in the list.");
    return fetchGenerationRows(id, [row]);
  });

  // Stop tracking one row. It stays in the log as stopped; the provider may
  // still finish the job, and "Find lost generations" can bring it in.
  handle("production:stopGeneration", (_e, id: string, rowId: string): GenerationSnapshot => {
    const row = generationLog.get(id, rowId);
    if (row && generations.stop(id, rowId)) {
      const shot = productions.loadProduction(id)?.scenes.flatMap((s) => s.shots).find((s) => s.id === row.shotId);
      productionEmit(id, `${shot ? `Shot ${shot.number}: s` : "S"}topped tracking a ${row.media === "image" ? "frame" : "video"} still rendering at ${generationProviderName(row.receipt.model)}. Generate again to try again.`, "info");
    }
    return generations.snapshot(id);
  });

  // "A take arrived" was seen: the mark comes off.
  handle("production:acknowledgeGeneration", (_e, id: string, rowId: string): GenerationSnapshot => {
    generations.acknowledge(id, rowId);
    return generations.snapshot(id);
  });

  handle("production:generationsSnapshot", async (_e, id: string): Promise<GenerationSnapshot> => {
    await adoptOldReceipts(id);
    return generations.snapshot(id);
  });

  const lostThumbs = createLostThumbs({ fetch: (url, init) => fetch(url, init) });
  // Find lost generations (lost-generations.ts): each connected provider's
  // recent jobs that this production has no take of and no live row for.
  // Read-only. A provider that cannot be asked, or that throws, is reported
  // in its own entry.
  handle("production:lostGenerations", async (_e, id: string, opts?: { limit?: number }): Promise<LostGenerationsResult> => {
    if (!productions.loadProduction(id)) throw new Error("Production not found.");
    await adoptOldReceipts(id);
    const result = await findLostGenerations({
      providers: PROVIDER_IDS.map((pid) => providers[pid])
        .filter((provider) => provider.isAvailable())
        .map((provider) => ({ id: provider.id, name: provider.displayName, listRecentJobs: provider.listRecentJobs?.bind(provider) })),
      // Read after the providers answered: a result may land meanwhile.
      known() {
        const production = productions.loadProduction(id);
        if (!production) throw new Error("Production not found.");
        return { rows: generationLog.rows(id), production };
      },
      limit: opts?.limit,
    });
    lostThumbs.remember(id, result);
    return result;
  });

  // The preview picture of one job of that list, as a data URL (a window may
  // not load a provider's address itself). Only what the last lookup listed.
  handle("production:lostGenerationThumb", (_e, id: string, jobId: string): Promise<string | null> =>
    lostThumbs.get(String(id), String(jobId)));

  // Add one of those jobs to a shot: a row in the log (or its stopped row,
  // tracked again), then the same fetch as "Check now", so it lands and is
  // recorded in Expenses exactly as a late result is.
  handle("production:addLostGeneration", async (_e, id: string, shotId: string, job: LostGenerationJob, target?: PendingImageTarget | PendingVideoTarget): Promise<Production> => {
    await adoptOldReceipts(id);
    const { p } = shotOrThrow(id, shotId);
    const row = trackFoundJob({ production: p, shotId, job, target, track: (found) => generations.track(id, found) });
    return fetchGenerationRows(id, [row]);
  });

  // Step 3/4: discard a shot's pending vendor job without reclaiming it.
  // The escape hatch for a job stuck past recovery (an expired result URL or
  // a dead vendor job that never reported FAILED): the pending record is
  // dropped so the shot stops showing as pending, and a later Regenerate
  // submits fresh. A discarded job can't be reclaimed afterwards.
  handle("production:clearPending", async (_e, id: string, shotId: string, kind?: "image" | "video"): Promise<Production> => {
    if (kind !== undefined && kind !== "image" && kind !== "video") throw new Error(`Unknown pending kind "${kind}".`);
    const { shot } = shotOrThrow(id, shotId);
    await adoptOldReceipts(id);
    const cleared = new Set<string>();
    for (const row of generations.rendering(id, shotId, kind)) {
      if (generations.stop(id, row.id)) cleared.add(row.media === "image" ? "frame" : "video");
    }
    if (!cleared.size) throw new Error(`Shot ${shot.number}: nothing pending to clear.`);
    productionEmit(id, `Shot ${shot.number}: stopped tracking the ${[...cleared].join(" + ")} still rendering. Generate again to try again.`, "info");
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return p;
  });

  // Step 3/4: reclaim a video clip whose vendor job outlived the generating
  // call — the wait timed out or the finished clip couldn't be downloaded. The
  // active provider re-polls the job via recheckPendingVideo and the clip is
  // applied to whichever node/field submitted it (`pendingVideoGen.target`):
  // the shot's video (classic), the video node, the edit-video node, or a
  // tween action block.
  handle("production:recheckVideo", async (_e, id: string, shotId: string): Promise<Production> => {
    const { shot } = shotOrThrow(id, shotId);
    await adoptOldReceipts(id);
    const rows = generations.rendering(id, shotId, "video");
    if (rows.length) return fetchGenerationRows(id, rows);
    // Nothing rendering: but a clip may have downloaded without ever being
    // recorded (a file in the shot's video/ folder, left by a crash or a
    // dropped commit between the provider's file write and the job's save).
    // Fetch repairs that too.
    let adopted = 0;
    await enqueueProduction(id, async () => {
      const fresh = productions.loadProduction(id);
      if (!fresh) return;
      adopted = refreshShotVideos(fresh, shotId);
      if (adopted > 0) saveJobResult(fresh);
    });
    productionEmit(
      id,
      adopted > 0
        ? `Shot ${shot.number}: recovered ${adopted} clip${adopted === 1 ? "" : "s"} already on disk that hadn't been applied to the shot.`
        : `Shot ${shot.number}: nothing pending to fetch.`,
      adopted > 0 ? "done" : "info"
    );
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return p;
  });

  // Step 3/4: fetch EVERY pending video in the production at once, then adopt
  // any clips that downloaded to a shot's video/ folder without ever being
  // recorded. The one-click recovery after a batch of generations left some
  // shots unpopulated in the node tree / storyboard. Each shot reclaims
  // through the existing per-shot recheck handler (dispatched in-process,
  // ledger-wrapped like the agent door), so the apply/billing logic lives in
  // exactly one place; rechecks run concurrently like the generations
  // themselves did, and one shot's dead job never stops the others.
  async function fetchAllGenerations(id: string): Promise<Production> {
    const p0 = productions.loadProduction(id);
    if (!p0) throw new Error("Production not found.");
    await adoptOldReceipts(id);
    const rows = generations.rendering(id);
    // Style frames keep their one receipt on the style itself (a style has
    // one frame, no takes); they are fetched here with everything else.
    const pendingStyles = (p0.styles ?? []).filter((s) => s.pendingImageGen);
    // Image Suite pictures keep theirs on the entry (one entry, one job).
    const suitePending = (): string[] => {
      try {
        return loadSuiteSession(id).entries.filter((e) => e.pending).map((e) => e.id);
      } catch { return []; }
    };
    const pendingSuite = suitePending();
    const total = rows.length + pendingStyles.length + pendingSuite.length;
    if (total) productionEmit(id, `Fetching ${total} generation${total === 1 ? "" : "s"} still rendering…`);
    // Rows of one shot go one at a time, oldest first, so two late results
    // of one node land in the order they were sent; shots side by side.
    const byShot = new Map<string, GenerationRow[]>();
    for (const row of rows) byShot.set(row.shotId, [...(byShot.get(row.shotId) ?? []), row]);
    const tallies = await Promise.all([...byShot.values()].map((list) => generations.checkRows(id, list, { quiet: true })));
    let recovered = tallies.reduce((n, t) => n + t.recovered, 0);
    let stillRendering = tallies.reduce((n, t) => n + t.rendering, 0);
    let dead = tallies.reduce((n, t) => n + t.dead, 0);
    let undownloadable = tallies.reduce((n, t) => n + t.errors, 0);
    for (const t of tallies) if (t.firstError) productionEmit(id, friendlyApiError(t.firstError), "error");
    const recheckStyle = ipcListeners.get("production:recheckStyleFrame");
    const styleNow = (styleId: string) => productions.loadProduction(id)?.styles?.find((s) => s.id === styleId);
    for (const style of pendingStyles) {
      try {
        await recheckStyle?.(undefined, id, style.id);
        if (styleNow(style.id)?.pendingImageGen) stillRendering++;
        else recovered++;
      } catch {
        // The recheck logged why. A job the provider called failed had its
        // receipt taken off; anything else keeps it for another Fetch.
        if (styleNow(style.id)?.pendingImageGen) undownloadable++;
        else dead++;
      }
    }
    const recheckSuite = ipcListeners.get("suite:recheckEntry");
    for (const entryId of pendingSuite) {
      try {
        // Answers with the entry: still pending, landed, or ended as failed.
        const entry = (await recheckSuite?.(undefined, id, entryId)) as SuiteEntry | undefined;
        if (entry?.pending) stillRendering++;
        else if (entry?.error) dead++;
        else recovered++;
      } catch (e) {
        productionEmit(id, friendlyApiError(e), "error");
        undownloadable++;
      }
    }
    let adopted = 0;
    await enqueueProduction(id, async () => {
      const fresh = productions.loadProduction(id);
      if (!fresh) return;
      adopted = refreshShotVideos(fresh);
      if (adopted > 0) saveJobResult(fresh);
    });
    if (recovered + stillRendering + dead + undownloadable + adopted === 0) {
      productionEmit(id, "Fetch generations: nothing is still rendering and no unrecorded clips are on disk. Every result is in.", "info");
    } else {
      const parts: string[] = [];
      if (recovered) parts.push(`${recovered} came in`);
      if (adopted) parts.push(`applied ${adopted} clip${adopted === 1 ? "" : "s"} already on disk`);
      if (stillRendering) parts.push(`${stillRendering} still rendering (Cascade keeps checking)`);
      if (undownloadable) parts.push(`${undownloadable} could not be checked or downloaded (kept; fetch again)`);
      if (dead) parts.push(`${dead} failed at the provider (generate those again)`);
      productionEmit(id, `Fetch generations: ${parts.join(", ")}.`, recovered + adopted > 0 ? "done" : "info");
    }
    return productions.loadProduction(id) ?? p0;
  }
  handle("production:fetchGenerations", (_e, id: string): Promise<Production> => fetchAllGenerations(id));
  // The name this had while it covered videos only (the assistant's tool and
  // older callers still send it).
  handle("production:fetchPendingVideos", (_e, id: string): Promise<Production> => fetchAllGenerations(id));

  // Step 2: reclaim a style frame whose async vendor job outlived the
  // generating call. Same contingency as production:recheckBoard, but the
  // target is a style (its own pending record), not a shot.
  handle("production:recheckStyleFrame", (_e, id: string, styleId: string) =>
    runProductionJob(id, "rechecking a pending style frame", async (p, emit) => {
      const style = (p.styles ?? []).find((s) => s.id === styleId);
      if (!style) throw new Error("Style not found.");
      const pending = style.pendingImageGen;
      if (!pending) {
        emit(`Style "${style.name || `Style ${style.index}`}": nothing pending to recheck.`, "info");
        return;
      }
      emit(`Style "${style.name || `Style ${style.index}`}": rechecking the pending generation job…`, "info");
      let buf: Buffer;
      try {
        const got = await mediaFor(pending.model).recheckPendingImage(pending);
        if (!got) {
          emit(`Style "${style.name || `Style ${style.index}`}": the frame is still rendering — check again in a minute.`, "info");
          return;
        }
        buf = got;
      } catch (e) {
        // Only a job the vendor reports FAILED/CANCELLED is dead: drop its
        // record so the style stops showing as pending (the user regenerates).
        // Any other error keeps the receipt for the next recheck.
        if (e instanceof GenerationFailedError) delete style.pendingImageGen;
        throw e;
      }
      const ext = buf[0] === 0xff && buf[1] === 0xd8 ? "jpg" : "png";
      const rel = writeStyleFrame(p, style.id, `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${buf.toString("base64")}`);
      if (style.imagePath && style.imagePath !== rel) {
        try { fs.unlinkSync(assetPath(p, style.imagePath)); } catch { /* old frame already gone */ }
      }
      style.imagePath = rel;
      style.frameSource = "generated";
      // The original submit never reached its generation recorder (the wait
      // timed out), so the cost was unbilled. Bill it now, once, using the
      // submit-time resolution/aspect kept on the pending record.
      // The frame is downloaded and recorded: clear the pending record NOW,
      // before billing, so a billing failure can never strand the style's
      // pending tag after a successful reclaim.
      delete style.pendingImageGen;
      try {
        const reclaimCredits = await mediaFor(pending.model).getGenerationCost?.({
          model: pending.model, kind: "image",
          ...(pending.resolution ? { resolution: pending.resolution } : {}),
          ...(pending.aspectRatio ? { aspectRatio: pending.aspectRatio } : {}),
          ...(pending.quality ? { quality: pending.quality } : {}),
          ...(pending.params && Object.keys(pending.params).length ? { params: { ...pending.params } } : {}),
        }) ?? undefined;
        ledger.recordGeneration({
          kind: "image",
          model: pending.model,
          resolution: pending.resolution ?? "",
          aspectRatio: pending.aspectRatio,
          ...(pending.params && Object.keys(pending.params).length ? { params: { ...pending.params } } : {}),
          credits: reclaimCredits,
          at: Date.now(),
          productionId: p.meta.id,
        }, settings.getHiggsfieldCreditUsd());
      } catch { /* billing is best-effort — the reclaim itself succeeded */ }
      emit(`Style "${style.name || `Style ${style.index}`}": frame recovered from the pending generation job.`, "done");
    })
  );

  // Step 3 fallback: write boards/prompts.md for manual generation.
  handle("production:boardPrompts", (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (!p.scenes.some((s) => s.shots.length)) throw new Error("No shots yet — ingest a script on the Script page first.");
    productionEmit(id, "Exporting storyboard prompts…");
    exportBoardPrompts(p, (m, l) => productionEmit(id, m, l), settings.getPromptTemplates().lookClause);
    productions.saveProduction(p);
    return p;
  });

  // Step 3: storyboard PDF — landscape pages (1 or 3 panels per page), each
  // panel a still frame (or placeholder) over Audio:/Visual: boxes, with the
  // production name + version lower-left and the stored logo lower-right.
  handle("production:exportStoryboardPdf", async (_e, id: string, opts?: { panelsPerPage?: 1 | 3; version?: string }) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shots = p.scenes.flatMap((s) => s.shots);
    if (!shots.length) throw new Error("No shots yet — ingest a script on the Script page first.");
    const panelsPerPage = opts?.panelsPerPage === 3 ? 3 : 1;
    const version = sanitizeVersion(opts?.version ?? p.storyboardPdf?.version ?? "v1");
    const readFile = (abs: string): Uint8Array | null => {
      try {
        return new Uint8Array(fs.readFileSync(abs));
      } catch {
        return null;
      }
    };
    const panels = shots.map((shot) => ({
      number: shot.number,
      audio: shot.audio,
      visual: shot.visual,
      image: loadPanelImage(p, shot, readFile),
    }));
    const pdfBytes = await buildStoryboardPdf(panels, {
      productionName: p.meta.name,
      version,
      panelsPerPage,
      logo: loadLogoImage(p, readFile),
    });
    const res = await dialog.showSaveDialog(win!, {
      title: "Export storyboard PDF",
      defaultPath: path.join(p.meta.folder, p.assets.outDir, storyboardPdfFileName(p.meta.name, version)),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (res.canceled || !res.filePath) return { filePath: null as string | null, production: p };
    p.storyboardPdf = { ...p.storyboardPdf, version, panelsPerPage };
    productions.saveProduction(p);
    fs.mkdirSync(path.dirname(res.filePath), { recursive: true });
    fs.writeFileSync(res.filePath, Buffer.from(pdfBytes));
    productionEmit(id, `Storyboard PDF exported: ${res.filePath}`, "done");
    return { filePath: res.filePath as string | null, production: p };
  });

  // Step 3: style-frame deck — only the selected shots, one frame image
  // per landscape page in storyboard order (the storyboard multi-selection:
  // Shift-click range, Ctrl-click toggle). Selected shots with no frame
  // are skipped and counted; nothing is remembered on the production.
  handle("production:exportStyleFramePdf", async (_e, id: string, opts?: { shotIds?: string[] }) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shotIds = Array.isArray(opts?.shotIds) ? opts.shotIds.filter((s) => typeof s === "string") : [];
    if (!shotIds.length) throw new Error("No panels selected — select storyboard panels first (Shift+click for a range, Ctrl+click to add panels).");
    const shots = p.scenes.flatMap((s) => s.shots);
    const readFile = (abs: string): Uint8Array | null => {
      try {
        return new Uint8Array(fs.readFileSync(abs));
      } catch {
        return null;
      }
    };
    const { panels, skipped } = styleFramePanelsFor(p, shots, shotIds, readFile);
    if (!panels.length) throw new Error("None of the selected panels has a frame yet — generate or import frames first.");
    const pdfBytes = await buildStyleFramePdf(panels, { productionName: p.meta.name });
    const res = await dialog.showSaveDialog(win!, {
      title: "Export style frames PDF",
      defaultPath: path.join(p.meta.folder, p.assets.outDir, styleFramePdfFileName(p.meta.name)),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (res.canceled || !res.filePath) return { filePath: null as string | null, exported: panels.length, skipped };
    fs.mkdirSync(path.dirname(res.filePath), { recursive: true });
    fs.writeFileSync(res.filePath, Buffer.from(pdfBytes));
    productionEmit(id, `Style frame PDF exported: ${res.filePath} (${panels.length} frame${panels.length === 1 ? "" : "s"}${skipped ? `, ${skipped} selected without a frame skipped` : ""})`, "done");
    return { filePath: res.filePath as string | null, exported: panels.length, skipped };
  });

  // Step 3: pick the storyboard-PDF logo (PNG/JPG) — copied into the
  // production folder and printed in the lower-right corner of every page.
  handle("production:pickStoryboardLogo", async (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const res = await dialog.showOpenDialog(win!, {
      title: "Choose storyboard logo",
      properties: ["openFile"],
      filters: [
        { name: "Images", extensions: ["png", "jpg", "jpeg"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    const file = res.canceled ? null : res.filePaths[0];
    if (!file) return null;
    const buf = fs.readFileSync(file);
    if (buf.length > 15 * 1024 * 1024) throw new Error("Image is larger than 15 MB.");
    const kind = detectImageKind(new Uint8Array(buf));
    if (!kind) throw new Error("That file isn't a PNG or JPEG image.");
    const rel = `${p.assets.boardsDir}/storyboard-logo.${kind === "png" ? "png" : "jpg"}`;
    const prev = p.storyboardPdf?.logoRel;
    if (prev && prev !== rel) archiveAsset(p, prev);
    fs.mkdirSync(path.dirname(assetPath(p, rel)), { recursive: true });
    fs.writeFileSync(assetPath(p, rel), buf);
    p.storyboardPdf = { ...p.storyboardPdf, logoRel: rel };
    productions.saveProduction(p);
    return p;
  });

  // Step 3: remove the stored storyboard-PDF logo (file + setting).
  handle("production:clearStoryboardLogo", (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (p.storyboardPdf?.logoRel) {
      try {
        mediaFiles.trashFile(p, p.storyboardPdf.logoRel, undoTrashDir(p));
      } catch { /* missing file is already removed */ }
      delete p.storyboardPdf.logoRel;
      productions.saveProduction(p);
    }
    return p;
  });

  // Step 3: data URL of the stored storyboard-PDF logo for the export dialog
  // preview (null when none is attached).
  handle("production:storyboardLogoImage", (_e, id: string) => {
    const p = productions.loadProduction(id);
    const rel = p?.storyboardPdf?.logoRel;
    if (!p || !rel) return null;
    try {
      const buf = fs.readFileSync(assetPath(p, rel));
      const mime = rel.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  });

  // Step 3: per-frame copy — return the effective prompt (same source the export uses).
  handle("production:boardPrompt", (_e, id: string, shotId: string) => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    // Keep human @[name] tags in the editor; transport conversion happens only
    // inside the active provider's imageGenFn immediately before MCP submission.
    return shot ? stripReferenceClause(effectivePrompt(p, shot)) : null;
  });

  // Step 3: persist a shot's editable board-prompt override (empty clears it).
  // When Magic Prompt is enabled, edits target the magicPrompts map (content-only)
  // instead of the normal shot.prompt field; the original prompts stay untouched.
  handle("production:updateBoardPrompt", (_e, id: string, shotId: string, prompt: string, meta?: HistoryCommitMeta) =>
    // Serialized per production (Fix B): see insertShot/deleteShot above.
    enqueueProduction(id, async () => {
      const p = productions.loadProduction(id);
      if (!p) throw new Error("Production not found.");
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const text = typeof prompt === "string" ? prompt.trim() : "";
      setNextHistoryMeta(id, meta);
      const clean = text ? stripReferenceClause(text) : "";
      if (p.magicEnabled) {
        p.magicPrompts ??= {};
        if (clean) {
          // Persist only the content box — Style/Brand stay derived from the style system
          const content = parsePromptBoxes(clean).content.trim() || stripMagicLeakage(clean);
          if (content) p.magicPrompts[shotId] = content.slice(0, 2000);
          else delete p.magicPrompts[shotId];
        } else if (text && !clean) {
          delete p.magicPrompts[shotId];
        } else {
          delete p.magicPrompts[shotId];
        }
        productions.saveProduction(p);
        return p;
      }
      if (clean) {
        // Store content only — Style/Brand render from the plugged references
        // on read (step 04), so the sidebar/graph never persist shared copies.
        shot.prompt = stripSharedSections(clean);
        shot.promptManual = true; // manual: survives re-ingestion & design changes
      } else if (text && !clean) {
        // User erased everything except the auto-appended clause — treat as cleared.
        delete shot.prompt;
        shot.promptManual = false;
      } else {
        delete shot.prompt;
        shot.promptManual = false; // cleared → auto-derived prompt applies again
      }
      productions.saveProduction(p);
      return p;
    })
  );

  // Step 3: refresh — discard a shot's manual prompt and re-derive it from the
  // current design (style, brand, references) + script text.
  // When Magic Prompt is enabled, clears the magic content for that shot so
  // it falls back to the normal derived prompt until Magic is regenerated.
  handle("production:refreshBoardPrompt", (_e, id: string, shotId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    if (p.magicEnabled && p.magicPrompts?.[shotId]) {
      delete p.magicPrompts[shotId];
      productions.saveProduction(p);
      productionEmit(id, `Shot ${shot.number}: magic prompt cleared — showing original prompt.`);
      return p;
    }
    delete shot.prompt;
    shot.promptManual = false;
    if (p.promptOverrides) delete p.promptOverrides[shot.number];
    productions.saveProduction(p);
    productionEmit(id, `Shot ${shot.number}: prompt refreshed from the current design.`);
    return p;
  });

  // Step 3: Magic Prompt — generate content-only prompts for the full storyboard (enables magic toggle).
  // `unmappedTextOnly`: Cast & Sets' Write — entries left with no reference are saved as text only, in the same run.
  handle("production:generateMagicPrompts", async (_e, id: string, opts?: { unmappedTextOnly?: boolean }) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (!p.scenes.some((s) => s.shots.length)) throw new Error("No shots yet — ingest a script on the Script page first.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, "Magic Prompt: generating content prompts for all shots…");
    try {
      // Runs off the shared production queue so a prompt edit committed while
      // the LLM batch runs isn't blocked; the rebased save takes the queue.
      await enqueueGeneration(id, async () => {
        const pq = productions.loadProduction(id);
        if (!pq) throw new Error("Production not found.");
        const before = structuredClone(pq);
        await generateMagicPrompts(pq, apiKey, settings.getModel(), (m, l) => productionEmit(id, m, l), settings.getBaseUrl(), undefined, { unmappedTextOnly: opts?.unmappedTextOnly === true });
        await enqueueProduction(id, async () => {
          saveJobResult(rebaseProduction(before, pq));
        });
      });
    } catch (e) {
      productionEmit(id, friendlyApiError(e), "error");
      throw new Error(friendlyApiError(e));
    }
    return productions.loadProduction(id) ?? p;
  });

  // Step 3: Magic Prompt — regenerate ONE shot's content prompt (the per-frame
  // escape hatch). Replaces just that entry; every other shot is untouched.
  handle("production:regenerateMagicPrompt", async (_e, id: string, shotId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, `Magic Prompt: regenerating shot ${shot.number}…`);
    try {
      // Off the shared production queue (see generateMagicPrompts above).
      await enqueueGeneration(id, async () => {
        const pq = productions.loadProduction(id);
        if (!pq) throw new Error("Production not found.");
        const before = structuredClone(pq);
        await generateMagicPrompts(pq, apiKey, settings.getModel(), (m, l) => productionEmit(id, m, l), settings.getBaseUrl(), [shotId]);
        await enqueueProduction(id, async () => {
          saveJobResult(rebaseProduction(before, pq));
        });
      });
    } catch (e) {
      productionEmit(id, friendlyApiError(e), "error");
      throw new Error(friendlyApiError(e));
    }
    return productions.loadProduction(id) ?? p;
  });

  handle("production:setMagicEnabled", (_e, id: string, enabled: boolean) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const next = !!enabled;
    p.magicEnabled = next;
    // If enabling but nothing generated yet, keep it off and warn via log
    if (next && (!p.magicPrompts || !Object.keys(p.magicPrompts).length)) {
      p.magicEnabled = false;
      productions.saveProduction(p);
      productionEmit(id, "No Magic Prompts yet — generate them first.", "error");
      throw new Error("No Magic Prompts yet — generate them first.");
    }
    productions.saveProduction(p);
    productionEmit(id, next ? "Magic Prompt enabled — showing AI-generated content prompts." : "Magic Prompt disabled — restored original prompts.", "done");
    return p;
  });

  handle("production:checkExternalEdits", async () => {
    await checkExternalEdits();
  });

  // Re-derive a board frame's JPEG preview from its archived original (the
  // high-quality file an external editor edits), so a UI "Refresh" picks up a
  // change the focus sweep may have missed (e.g. the original was edited before
  // "Edit externally" registered a watch). No-op when the file has no original.
  handle("production:refreshMedia", (_e, id: string, rel: string): "refreshed" | "up-to-date" | "no-original" | "missing" => {
    const p = productions.loadProduction(id);
    if (!p || typeof rel !== "string" || !rel) return "missing";
    const originalRel = originalForJpegRel(p, rel);
    if (!originalRel || originalRel === rel) return "no-original";
    // Only re-encode when the original is the newer file - i.e. the external
    // editor's save is what's stale in the preview. If the JPEG itself is newer
    // (edited directly), leave it so Refresh can't revert the user's work. The
    // result tells the UI which branch ran, so Refresh never silently no-ops.
    try {
      const jpg = fs.statSync(assetPath(p, rel));
      const orig = fs.statSync(assetPath(p, originalRel));
      if (orig.mtimeMs <= jpg.mtimeMs) return "up-to-date";
      if (!regenerateBoardJpeg(p, originalRel, rel)) return "missing";
      // Consume the watch so the focus sweep doesn't redo this re-encode, and
      // notify renderers exactly like the sweep does — the storyboard busts
      // the piped frame's thumbnail now, not on the next window focus.
      const watch = externalEditWatches.get(assetPath(p, originalRel));
      if (watch) { watch.mtimeMs = orig.mtimeMs; watch.size = orig.size; }
      safeSend("board:externalUpdate", { productionId: p.meta.id, jpegRel: rel, originalRel });
      return "refreshed";
    } catch { return "missing"; }
  });

  // Step 3: image/video-capable models for the model dropdowns. Empty on
  // failure — the renderer shows the empty state instead of a synthetic pick.
  // Models the user hides (Settings → Models & expenses) are filtered out here
  // and manual kind assignments are applied, so every generation dropdown
  // respects the list without renderer changes. The list is then sorted into
  // the user's saved drag-to-reorder arrangement (same tab) — every dropdown
  // follows it.
  handle("production:openArtModels", async () => {
    try {
      return await modelLists.pickerModels(media(), true);
    } catch {
      return [];
    }
  });

  // Image Generation & Editing Suite (Spec 01): session persistence + a
  // vendor-blind generate/edit submit. No suite code knows a vendor — the
  // model id routes through the registry exactly like every other generation.
  handle("suite:loadSession", (_e, id: string): SuiteSession => {
    const p = productions.loadProduction(id);
    if (!p) return emptySuiteSession();
    return loadSuiteSession(id);
  });

  // The page keeps what the user is composing and which entry is open. History is main's (suite.ts): a page that
  // saved its own copy of the entries wiped every picture and receipt it had not been told of.
  handle("suite:saveSession", (_e, id: string, state: SuiteSessionState): void => {
    saveSuitePageState(id, state);
  });

  /** A fetched picture's cost in Expenses, as its own job would have recorded it (that job's wait ran out before its
   *  recorder), from the settings kept on the receipt. */
  async function billFetchedSuiteImage(productionId: string, entry: SuiteEntry, pending: PendingImageGen): Promise<void> {
    const model = pending.model || entry.model;
    const params = pending.params && Object.keys(pending.params).length ? { params: { ...pending.params } } : {};
    const credits = await mediaFor(model || undefined).getGenerationCost?.({
      model, kind: "image",
      ...(pending.resolution ? { resolution: pending.resolution } : {}),
      ...(pending.aspectRatio ? { aspectRatio: pending.aspectRatio } : {}),
      ...(pending.quality ? { quality: pending.quality } : {}),
      ...params,
    }) ?? undefined;
    ledger.recordGeneration({
      kind: "image", model, resolution: pending.resolution ?? entry.resolution, aspectRatio: pending.aspectRatio,
      ...params, credits, at: Date.now(), productionId,
    }, settings.getHiggsfieldCreditUsd());
  }
  /** One ask about an Image Suite job Cascade closed on (the restart resume, `resumeRecoveredJobs`). Never sends. */
  resumeSuiteJob = async (job) => {
    // Every receipt in History is asked about from the moment Cascade starts (the collector below), so all the
    // queue's job has left to do is make sure its receipt is there. It ends here: History shows the entry as still
    // rendering until its picture is in, and the button is not held "Generating…" by a job that only waits.
    const entry = suiteJobEntry(job);
    if (entry?.pending) void suiteGenerations.recheck(job.productionId, entry.id).catch(() => { /* the collector asks again */ });
    return "done";
  };
  /** The History entry of a queue job of Image Suite, made again from the job's own record when the provider accepted
   *  it and its receipt was never written (suite-generations.ts, `entryOfJob`). Null: never accepted, no entry. */
  function suiteJobEntry(job: JobRecord): SuiteEntry | null {
    const p = productions.loadProduction(job.productionId);
    return suiteGenerations.entryOfJob(job, (styleId) => (p?.styles ?? []).some((s) => s.id === styleId));
  }
  // One job's life, from sent to in History, and the fetching of pictures that outlived their wait (suite-generations.ts).
  const suiteGenerations = createSuiteGenerations({
    loadProduction: (id) => productions.loadProduction(id),
    provider: (model) => mediaFor(model),
    // The provider accepted the job: its id goes on the queue job that is running, so a restart resumes it by id.
    onAccepted: (jobId, model) => recordProviderTask(jobId, providerFromModel(model), model),
    bill: billFetchedSuiteImage,
    // The queue row of the job whose wait ran out (or that Cascade closed on) said failed or interrupted: its picture
    // is in now, so the row goes.
    onLanded(productionId, entry, jobId) {
      for (const job of jobLedger.snapshot(productionId).jobs) {
        if (job.state !== "failed" && job.state !== "interrupted") continue;
        if ((jobId && job.taskId === jobId) || suiteJobEntryId(job) === entry.id) jobLedger.dismiss(job.id);
      }
    },
    emit: (id, text, level) => productionEmit(id, text, level),
    log: (line) => mainLog(line),
  });
  // Every change to History goes to every window: a page shows the jobs of a page that is gone, and of the last run.
  onSuiteEntriesChanged((productionId, entries) => {
    const change: SuiteChanged = { productionId, entries };
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("suite:changed", change);
      } catch { /* a destroyed window must not break the broadcast */ }
    }
  });
  // Pictures still rendering when their wait ran out are fetched without a click, from the moment Cascade starts.
  const stopSuiteCollector = suiteGenerations.startCollector();
  app.once("before-quit", stopSuiteCollector);

  handle("suite:deleteEntry", (_e, id: string, entryId: string): SuiteSession => {
    // Its own job would put it back when it ends; deleted first, that picture would be paid for and never shown.
    if (suiteGenerations.isWaiting(id, entryId)) throw new Error("This picture is being made right now. It can be deleted once it is in History.");
    const session = loadSuiteSession(id);
    // What History could not be written with (suite-generations.ts, `unsaved`) is the entry as it is: nothing held
    // for a deleted entry is written back, and a picture it names goes with it.
    const held = suiteGenerations.forget(id, entryId);
    const entry = held ?? session.entries.find((e) => e.id === entryId);
    const p = productions.loadProduction(id);
    if (p && entry) {
      unlinkSuiteFile(p.meta.folder, entry.outputPath);
    }
    const next = removeSuiteEntry(id, entryId);
    // Its queue rows go with it: a resumed job stops asking, a failed or interrupted row has nothing left to retry.
    for (const job of jobLedger.snapshot(id).jobs) {
      if (suiteJobEntryId(job) !== entryId && !(entry?.pending?.historyId && job.taskId === entry.pending.historyId)) continue;
      if (isActiveJobState(job.state)) jobLedger.cancel(job.id);
      else jobLedger.dismiss(job.id);
    }
    return next;
  });

  handle("suite:exportEntry", (_e, id: string, entryId: string, target: SuiteExportTarget, name?: string, categoryId?: string): SuiteExportResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (target !== "references") throw new Error("A suite picture can only be exported to the production's references.");
    const entry = loadSuiteSession(id).entries.find((e) => e.id === entryId);
    if (!entry) throw new Error("That suite entry wasn't found.");
    // A failed or still-rendering entry has no picture yet.
    if (!entry.outputPath) throw new Error("That entry has no image to save yet.");
    const src = assetPath(p, entry.outputPath);
    if (!fs.existsSync(src)) throw new Error("The suite entry's file is missing on disk.");
    const ext = (path.extname(entry.outputPath) || ".png").replace(/^\./, "");
    const asked = typeof name === "string" ? sanitizeReferenceName(name) : "";
    const refId = `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const base = uniqueReferenceName(p, refId, asked || "Image Suite Gen");
    const dir = p.assets.referencesDir;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    const rel = uniqueSuiteRel(dir, base, ext, (r) => fs.existsSync(assetPath(p, r)));
    fs.copyFileSync(src, assetPath(p, rel));
    const validCategoryId = validReferenceCategoryId(p, categoryId);
    const ref: CustomRef = {
      id: refId,
      name: base,
      imagePath: rel,
      shotIds: [],
      ...(validCategoryId ? { categoryId: validCategoryId } : {}),
    };
    p.references = [...(p.references ?? []), ref];
    saveJobResult(p); // broadcast: the workspace showing this production holds its own copy of the list
    productionEmit(id, `Saved suite entry to references → ${rel}.`, "done");
    return { path: rel, ref, production: p };
  });

  // "Use as frame for shot": the picture becomes the shot's frame (pipeline `pipeImageFileToShot`), saved and
  // broadcast so every window showing the production re-reads it.
  handle("suite:useAsFrame", (_e, id: string, entryId: string, shotId: string): SuiteFrameResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const entry = loadSuiteSession(id).entries.find((e) => e.id === entryId);
    if (!entry?.outputPath) throw new Error("That picture is no longer in Image Suite.");
    const { shotNumber } = pipeImageFileToShot(p, shotId, assetPath(p, entry.outputPath), { prompt: entry.prompt, model: entry.model }, (m, l) => productionEmit(id, m, l));
    saveJobResult(p);
    return { shotNumber, production: p };
  });

  // Run one suite generation/edit through the active MediaProvider. The
  // production is READ (references + asset dirs) but never mutated — the
  // suite is non-destructive by design, so its outputs live in out/suite/ and
  // no reference is created or replaced.
  handle("suite:generate", async (_e, id: string, req: SuiteGenerateRequest): Promise<SuiteEntry> => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const text = typeof req?.prompt === "string" ? req.prompt.trim() : "";
    const kind: "generate" | "edit" | "upscale" =
      req?.kind === "edit" ? "edit" : req?.kind === "upscale" ? "upscale" : "generate";
    // Upscale takes no prompt (the model enhances the source image), so only
    // generate/edit require one.
    if (!text && kind !== "upscale") {
      throw new Error('Describe what to generate or edit first (e.g. "a red gondola interior, moody light").');
    }
    // The job's entry, from the request alone: whatever happens from here on, the job is in History as something
    // (its picture, still rendering, or failed with the reason). The page chooses the id, so it knows its own job's
    // entry among the changes it is told of; a request sent again with the id of a picture that is in History, or
    // that the provider still has, is refused before anything is sent (suite-generations.ts, `refusal`).
    const entryId = suiteRequestEntryId(req);
    const base = suiteEntryBase(req, {
      id: entryId,
      createdAt: new Date().toISOString(),
      entries: loadSuiteSession(id).entries,
      hasStyle: (styleId) => (p.styles ?? []).some((s) => s.id === styleId),
    });
    // This request replaces the earlier tries of the same entry: their queue rows go (the new job is on the queue
    // already, recorded before this handler ran).
    for (const job of jobLedger.snapshot(id).jobs) {
      if ((job.state !== "failed" && job.state !== "interrupted") || suiteJobEntryId(job) !== entryId) continue;
      // A row that carries the provider's id is a job the provider accepted. Before it goes, its receipt is made
      // sure of (`entryOfJob`): if the entry only shows an older failure, it becomes "still rendering", and `run`
      // below answers with that entry instead of sending the job, and paying for it, again.
      if (job.taskId) suiteJobEntry(job);
      if (!suiteGenerations.isUnsaved(id, entryId)) jobLedger.dismiss(job.id);
    }
    return suiteGenerations.run({ productionId: id, entry: base, make: (onReceipt) => makeSuiteImage(p, id, req, kind, text, onReceipt) });
  });

  /** Send one Image Suite job and wait for its picture (the provider's own wait). `onReceipt`: the provider's
   *  receipt sink. Resolves to the picture and the name its file takes. */
  async function makeSuiteImage(
    p: Production,
    id: string,
    req: SuiteGenerateRequest,
    kind: "generate" | "edit" | "upscale",
    text: string,
    onReceipt: ReceiptSink<PendingImageGen>
  ): Promise<{ buf: Buffer; name: string }> {
    // A request that names no model takes the mode's default (Settings → Default Models), if there is one.
    const modelId = namesModel(req?.model) ? req.model.trim() : await defaultModelFor(kind === "edit" ? "edit" : kind === "upscale" ? "upscale" : "reference");
    const resolution = typeof req?.resolution === "string" && req.resolution.trim() ? req.resolution.trim() : undefined;
    // Any ratio an image can be asked for; the provider sends it only when the model lists it.
    const aspectRatio: ReferenceImageGenOptions["aspectRatio"] = imageAspectRatio(req?.aspectRatio) ?? "16:9";
    const provider = mediaFor(modelId);
    // Provider notices (submission diagnostics, project fallbacks) go to the
    // production log — discarding them made failed suite downloads
    // undebuggable from the user's side.
    const gen = provider.imageGenFn(p, modelId, resolution, (msg) => productionEmit(id, msg), aspectRatio);
    if (!gen) throw new Error(`${provider.displayName} isn't connected (no image-generation tool found), so the suite can't generate in-app.`);

    // Edit: the source image is uploaded first (@image1). The source is either
    // a production reference or a production-relative frame path (a node-graph
    // frame / shot board frame). Generate: only the cited references ride along.
    let sourceRef: CustomRef | undefined;
    let sourceLabel = "Suite";
    let sourceDataUrl: string | undefined;
    if (kind === "edit" || kind === "upscale") {
      const verb = kind === "upscale" ? "upscale" : "edit";
      if (typeof req.sourceRefId === "string" && req.sourceRefId) {
        sourceRef = (p.references ?? []).find((r) => r.id === req.sourceRefId);
        if (!sourceRef) throw new Error(`The reference to ${verb} wasn't found.`);
        sourceLabel = sourceRef.name;
        sourceDataUrl = refArtworkDataUrl(p, sourceRef);
      } else if (typeof req.sourcePath === "string" && req.sourcePath) {
        const abs = assetPath(p, req.sourcePath);
        if (!fs.existsSync(abs)) throw new Error("The source image isn't on disk.");
        sourceLabel = path.basename(req.sourcePath).replace(/\.[^.]+$/, "") || "source";
        sourceDataUrl = `data:${mediaMimeForPath(req.sourcePath)};base64,${fs.readFileSync(abs).toString("base64")}`;
      } else {
        throw new Error(`Pick a reference or frame to ${verb}.`);
      }
      if (!sourceDataUrl) throw new Error(`This source has no image to ${verb}.`);
    }

    // Generate mode may apply one Design style: its text is the prompt's Style
    // paragraph (the renderer mirrors it into the text; re-applied here so a
    // stale draft can't lose it) and, when the style owns a look frame, the
    // frame is uploaded at reference 0 with the shared LOOK clause — the same
    // cohesion storyboard generation uses. styleId is ignored for edit/upscale
    // (their source image already owns reference 0).
    const styleId = kind === "generate" && typeof req?.styleId === "string" && req.styleId ? req.styleId : undefined;
    const style = styleId ? (p.styles ?? []).find((s) => s.id === styleId) : undefined;
    const styleFrameDataUrl = style?.imagePath ? refArtworkDataUrl(p, { imagePath: style.imagePath }) : undefined;
    const styleFrame = styleFrameDataUrl
      ? { name: style!.name || `Style ${style!.index}`, dataUrl: styleFrameDataUrl }
      : undefined;

    let promptText: string;
    let refs: { name: string; dataUrl: string }[];
    if (kind === "upscale") {
      // Upscalers reject `--prompt`; the source is the sole reference (models
      // like Bytedance Image Upscale accept exactly one).
      promptText = "";
      refs = [{ name: sourceLabel, dataUrl: sourceDataUrl! }];
    } else if (kind === "edit") {
      const { resolved, extras } = resolvePromptRefs(p, text, 1);
      promptText = buildEditGenPrompt(resolved, settings.getPromptTemplates().editImage);
      refs = [{ name: sourceLabel, dataUrl: sourceDataUrl! }, ...extras];
    } else {
      // The style frame takes reference 0, so tag resolution starts at token 1.
      const { resolved, extras } = resolvePromptRefs(p, text, styleFrame ? 1 : 0);
      let genPrompt = style ? addStyleParagraph(resolved, style.prompt) : resolved;
      if (styleFrame) genPrompt = withLookClause(genPrompt, resolvePromptTemplate("lookClause", settings.getPromptTemplates()));
      promptText = genPrompt;
      refs = styleFrame ? [styleFrame, ...extras] : extras;
    }
    // Explicitly attached reference ids (a handoff seed's refIds) upload too,
    // deduped against the @tag-resolved refs already in `refs`. Ids may point
    // at characters/products/custom references.
    const refPool: { id: string; name: string; imagePath?: string; artwork?: string }[] = [
      ...(p.characters ?? []),
      ...(p.products ?? []),
      ...(p.references ?? []),
    ];
    // Upscale submits exactly one image (the source) — extra references would
    // fail the model's single-image rule, so its refIds are ignored.
    if (kind !== "upscale") {
      const styleTagged = styleTaggedRefIds(p);
      for (const id of Array.isArray(req?.refIds) ? req.refIds : []) {
        if (typeof id !== "string" || !id) continue;
        // Style-tagged references never upload, even when attached by id.
        if (styleTagged.has(id)) continue;
        const r = refPool.find((x) => x.id === id);
        if (!r) continue;
        const dataUrl = refArtworkDataUrl(p, r);
        if (!dataUrl || refs.some((e) => e.name.toLowerCase() === r.name.toLowerCase())) continue;
        refs.push({ name: r.name, dataUrl });
      }
    }
    // The provider's receipt goes to `onReceipt` the moment the job is accepted (suite-generations.ts keeps it on
    // the job's entry), so a wait that runs out, or a picture that would not download, is fetched later and never
    // paid for twice.
    const buf = await gen(promptText, refs, undefined, sanitizeGenParams(req?.params), onReceipt);
    return { buf, name: sourceLabel };
  }

  // Ask the provider about an entry whose picture outlived its job's wait, and land it (suite-generations.ts,
  // `recheck`): still rendering answers with the entry unchanged, a job the provider calls failed keeps the entry as
  // failed. Never sends anything, so fetching cannot be paid for twice.
  handle("suite:recheckEntry", (_e, id: string, entryId: string): Promise<SuiteEntry> => suiteGenerations.recheck(id, entryId));

  // Settings → Models & expenses: probe both vendors and bake every model's
  // pricing ladder (resolution ladder + video length range).
  handle("media:listAllModels", async (): Promise<MediaModelLadder[]> => {
    return listAllModelLadders(providers, settings.getModelKindOverrides());
  });

  // Step 3: the signed-in OpenArt account's remaining credit balance (shown
  // in the video-generation dialog). Null when OpenArt isn't connected or the
  // account lookup fails.
  handle("production:openArtCredits", async (): Promise<number | null> => media().getCredits());

  // Step 3 manual workflow: pick generated frames anywhere on disk.
  handle("production:pickBoardImages", async () => {
    const res = await dialog.showOpenDialog(win!, {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    return res.canceled ? [] : res.filePaths;
  });

  // Step 3 manual workflow: import frames. Without explicit files, scans
  // <boards>/import/; with `shotId`, the first file goes to that shot;
  // otherwise files are matched by the 4-digit shot number in the filename.
  handle("production:importBoards", (_e, id: string, files?: string[], shotId?: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (!p.scenes.some((s) => s.shots.length)) throw new Error("No shots yet — ingest a script on the Script page first.");
    const useFiles = Array.isArray(files) && files.length ? files : scanBoardImportFolder(p);
    if (!useFiles.length) {
      productionEmit(id, `No images found. Pick files with “Import frames…”, or drop shot-numbered images (e.g. 0100.png) into ${p.assets.boardsDir}/import/ and click “Scan import folder”.`, "error");
      return p;
    }
    productionEmit(id, `Importing ${useFiles.length} frame(s)…`);
    importBoards(p, useFiles, (m, l) => productionEmit(id, m, l), { shotId: typeof shotId === "string" ? shotId : undefined });
    productions.saveProduction(p);
    return p;
  });

  // Step 3 panel drop-target: one renderer-supplied image (data URL) onto one
  // shot. Thin wiring — the frame write lives in pipeline.importBoardDataUrl.
  handle("production:importBoardImage", (_e, id: string, shotId: string, fileName: string, dataUrl: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    importBoardDataUrl(p, shotId, fileName, dataUrl, (m, l) => productionEmit(id, m, l));
    productions.saveProduction(p);
    return p;
  });

  // Step 3 panel drop-target: one dropped video file onto one shot — saved
  // as a reference video and piped into the frame output. Thin wiring — the
  // ref creation + output bind live in pipeline.importBoardVideo.
  handle("production:importBoardVideo", (_e, id: string, shotId: string, fileName: string, mime: string, bytes: ArrayBuffer) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    importBoardVideo(p, shotId, fileName, mime, Buffer.from(bytes), (m, l) => productionEmit(id, m, l));
    productions.saveProduction(p);
    return p;
  });

  // Full-resolution board frame for the zoom lightbox. Perf 2.5: returns a
  // cascade-media:// URL (streamed + range-capable by media-protocol.ts),
  // not a re-encoded base64 blob — no synchronous file read, no ~33% base64
  // inflation, no giant IPC payload. The renderer uses it directly as <img>
  // src. Base64 stays only for the tiny 480px thumbnails where the round-trip
  // cost dominates.
  handle("production:boardImageFull", (_e, id: string, shotId: string, framePath?: string) => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const resolved = resolveBoardFrame(p, shotId, framePath);
    if (!resolved) return null;
    try {
      if (!fs.statSync(resolved.abs).isFile()) return null;
    } catch {
      return null;
    }
    return `cascade-media://${id}/${encodeURIComponent(resolved.rel)}`;
  });

handle("production:boardThumbnail", (_e, id: string, shotId: string, framePath?: string) => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const resolved = resolveBoardFrame(p, shotId, framePath);
    if (!resolved) return null;
    const cacheKey = `${id}:${shotId}:${framePath ?? ""}`;
    try {
      const mtimeMs = fs.statSync(resolved.abs).mtimeMs;
      const hit = boardThumbGet(cacheKey, `${resolved.abs}:${mtimeMs}`);
      if (hit) return hit;
      const dataUrl = renderBoardThumb(resolved.abs);
      if (dataUrl) boardThumbSet(cacheKey, `${resolved.abs}:${mtimeMs}`, dataUrl);
      return dataUrl;
    } catch { return null; }
  });

  // Perf 1.4: batch thumbnails — one loadProduction + one pass for N shots.
  // The scheduler calls this in MAX_CONCURRENT_THUMBS-sized chunks, turning
  // ~100 IPC round-trips into a handful. Per-shot handler stays for single
  // refresh paths.
  handle("production:boardThumbnails", (_e, id: string, shotIds: string[]) => {
    const p = productions.loadProduction(id);
    if (!p) return {};
    const out: Record<string, string> = {};
    const ids = Array.isArray(shotIds) ? shotIds.slice(0, 200) : [];
    // One shot lookup for the whole batch (was a full scan per thumbnail).
    const shotById = new Map<string, ProductionShot>();
    for (const sc of p.scenes) for (const s of sc.shots) if (!shotById.has(s.id)) shotById.set(s.id, s);
    for (const shotId of ids) {
      if (typeof shotId !== "string" || !shotId) continue;
      const resolved = resolveBoardFrame(p, shotId, undefined, shotById.get(shotId));
      if (!resolved) continue;
      const cacheKey = `${id}:${shotId}:`;
      try {
        const mtimeMs = fs.statSync(resolved.abs).mtimeMs;
        const hit = boardThumbGet(cacheKey, `${resolved.abs}:${mtimeMs}`);
        if (hit) { out[shotId] = hit; continue; }
        const dataUrl = renderBoardThumb(resolved.abs);
        if (dataUrl) { boardThumbSet(cacheKey, `${resolved.abs}:${mtimeMs}`, dataUrl); out[shotId] = dataUrl; }
      } catch { /* skip missing frames */ }
    }
    return out;
  });

  // Repair a production whose shot numbers and board folders drifted apart:
  // scan proposes relinks from the node graph's wiring (the canvas truth);
  // apply — and only apply, on the user's confirmation — renames folders to
  // their shots' current numbers and re-registers the frames. Serialized
  // per production like the other structural writes.
  handle("production:scanBoardRelinks", (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return scanBoardRelinks(p);
  });

  handle("production:applyBoardRelinks", (_e, id: string) =>
    enqueueProduction(id, async () => {
      const p = productions.loadProduction(id);
      if (!p) throw new Error("Production not found.");
      const report = scanBoardRelinks(p);
      const { applied, pipeRestored, failures } = applyBoardRelinks(p, report);
      if (applied || pipeRestored) productions.saveProduction(p);
      if (applied) productionEmit(id, `Repair: relinked ${applied} shot folder(s) to their current numbers.`, "done");
      if (pipeRestored) productionEmit(id, `Repair: restored the frame output on ${pipeRestored} shot(s) from the node graph.`, "done");
      for (const f of failures) productionEmit(id, `Repair: shot could not be relinked — ${f.reason}`, "error");
      if (report.missing.length) {
        productionEmit(id, `Repair: ${report.missing.length} shot(s) have no frames anywhere on disk (${report.missing.map((m) => m.number).join(", ")}).`, "error");
      }
      if (!applied && !pipeRestored && !failures.length) productionEmit(id, "Repair: nothing to relink — folders and shots already agree.", "info");
      return p;
    })
  );

  // Refresh Storyboard Images: a stored path whose file was moved or renamed
  // is linked to that same file again (`refreshBoardLinks`). It makes no take
  // and moves no selection; what cannot be found is reported and marked.
  handle("production:refreshBoardLinks", async (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const report = refreshBoardLinks(p);
    if (report.changed) productions.saveProduction(p);
    // A take whose file is nowhere on disk but which says what job made it:
    // that job's result is asked of the provider again (free, nothing is
    // generated). What does not come back stays marked "missing file".
    const shotsById = new Map(p.scenes.flatMap((s) => s.shots).map((s) => [s.id, s]));
    const stillMissing: typeof report.missing = [];
    let downloaded = 0;
    for (const lost of report.missing) {
      const shot = shotsById.get(lost.shotId);
      let restored: string | null = null;
      if (shot && takeAtPath(shot, lost.path)?.jobId) {
        try {
          restored = await generations.restoreTake(id, lost.shotId, lost.path);
        } catch { /* the provider no longer has it, or could not be asked */ }
      }
      if (restored) downloaded++;
      else stillMissing.push(lost);
    }
    for (const line of boardRefreshLines({ ...report, missing: stillMissing, downloaded })) productionEmit(id, line.text, line.level);
    return downloaded ? productions.loadProduction(id) ?? p : p;
  });

  handle("production:deleteBoardImage", (_e, id: string, shotId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    // (No renderer caller — kept for compatibility.) Deletes the displayed
    // still's file and unbinds a still pipe so the display goes blank; the
    // take entry stays in history (now missing, therefore recoverable).
    const display = resolveShotDisplay(shot);
    const still = display.media === "still" ? display.path : display.stillPath;
    if (still) mediaFiles.trashFile(p, still, undoTrashDir(p));
    if (display.source === "imagegen" || display.source === "editgen" || display.source === "upscale") {
      setShotSelectedOutput(shot, { kind: "unpipe" });
    }
    productions.saveProduction(p);
    return p;
  });

  // Select the owning generation and output pipe together, using a stable
  // path so a completed generation cannot shift the frame being promoted.
  handle("production:promoteBoardHistory", (_e, id: string, shotId: string, framePath: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    selectBoardFrame(shot, framePath);
    productions.saveProduction(p);
    productionEmit(id, `Shot ${shot.number}: history frame restored as the primary frame.`);
    return p;
  });

  // Permanently delete one stored generation (a node history take or a tween
  // block take) — removes the entry and unlinks the file. Rejected while the
  // take still feeds the storyboard, the animatic, or a node pipe.
  handle("production:deleteGeneration", (_e, id: string, shotId: string, rel: string): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    deleteGeneration(p, shot, rel);
    productions.saveProduction(p);
    productionEmit(id, `Shot ${shot.number}: generation deleted.`);
    return p;
  });

  // Save any stored generated image/clip as a new reference: copy the file
  // into referencesDir and add a reference (no prompt tag). The renderer's
  // save popup supplies the name/category; the default is "Saved Ref_001".
  // The source generation can then be deleted without orphaning the reference.
  handle("production:saveGenerationAsReference", (_e, id: string, shotId: string, rel: string, sequenceId?: string, opts?: ReferenceSaveOptions): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    // A shot canvas passes its shot id; a sequence canvas passes `sequenceId`
    // (the take lives on the sequence's graph, not a shot).
    if (sequenceId) {
      if (!(p.shotSequences ?? []).some((s) => s.id === sequenceId)) throw new Error("Shot sequence not found.");
    } else {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
    }
    const ref = saveGenerationAsReference(p, rel, opts);
    // Broadcast: a window still holding the reference list as it was (the
    // detached canvas) would write that older list back with its next save.
    saveJobResult(p);
    productionEmit(id, `Saved "${ref.name}" as a reference.`, "done");
    return p;
  });

  handle("production:saveFileAsReference", (_e, id: string, rel: string, opts?: ReferenceSaveOptions): { reference: CustomRef; production: Production } => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const reference = saveGenerationAsReference(p, rel, opts);
    saveJobResult(p);
    productionEmit(id, `Saved "${reference.name}" as a reference.`, "done");
    return { reference, production: p };
  });

  // The save-reference popup's "New category": find-or-create by name, saved
  // before the reply so the reference being saved can go straight into it.
  // Broadcast, because the popup opens from surfaces (suites, a video
  // lightbox) that don't hold the production the workspace renders.
  handle("production:createReferenceCategory", (_e, id: string, name: string): ReferenceCategoryCreated => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const { category, existed } = createReferenceCategory(p, name);
    if (!existed) saveJobResult(p);
    return { category, existed, production: p };
  });

  handle("production:useFileAsFrame", (_e, id: string, rel: string, shotId: string): { shotNumber: string; production: Production } => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const { shotNumber } = pipeImageFileToShot(p, shotId, assetPath(p, rel), { prompt: "", model: "import" }, (m, l) => productionEmit(id, m, l));
    saveJobResult(p);
    return { shotNumber, production: p };
  });

  // Any video lightbox: save the paused frame as a new image (default name
  // "Video still_001"; the popup may override name/category)
  // reference. Main extracts the exact timestamp via ffmpeg — the renderer only
  // sends the clip path + currentTime, so no canvas/CORS pitfalls.
  handle("production:saveVideoStill", async (_e, id: string, videoRel: string, timeSec: number, opts?: ReferenceSaveOptions): Promise<Production> => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const ref = await saveVideoStillAsReference(p, videoRel, timeSec, {
      resolveBin: resolveFfmpeg,
      run: (bin, argv) => runFfmpeg(bin, argv),
    }, opts);
    saveJobResult(p); // broadcast, as above
    productionEmit(id, `Saved "${ref.name}" as a reference.`, "done");
    return p;
  });

  // Shot sequence canvas: delete one stored take (right-click a take). The
  // file is unlinked and the history entry dropped; a take still feeding the
  // output leaves the sequence unbound (the animatic's slate) when it was last.
  // Create (or reuse) the 720p duplicate of a video reference — the manual
  // oversize-recovery flow's transcode half. Returns the updated production
  // plus the duplicate reference so the renderer can swap it into a retry.
  handle("production:createReference720p", async (_e, id: string, refId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const ref = await create720pReference(p, String(refId ?? ""), {
      resolveBin: resolveFfmpeg,
      run: (bin, argv) => runFfmpeg(bin, argv),
      probe: (bin, abs) => probeVideoSize(bin, abs),
    });
    productions.saveProduction(p);
    productionEmit(id, `Saved "${ref.name}" as a reference.`, "done");
    return { production: p, ref };
  });

  handle("production:deleteSequenceTake", (_e, id: string, sequenceId: string, rel: string): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    deleteSequenceTake(p, sequenceId, rel);
    productions.saveProduction(p);
    productionEmit(id, "Deleted a sequence take.", "done");
    return p;
  });

  // Per-shot video generation: the shot's current frame (full resolution) plus
  // any @[name] references in the prompt are uploaded to the active provider
  // as visual references; the finished clip is stored in the shot's board
  // folder under video/ and played by the animatic timeline for this shot's
  // duration window.
  handle("production:generateVideo", (_e, id: string, shotId: string, opts: VideoGenOptions) =>
    runVideoJob(id, `Generating a video for a shot`, async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      // The video animates the shot's current frame (the pipe when bound);
      // with no frame, the prompt's references alone (decided below, once
      // the prompt is final).
      const frame = resolveShotDisplay(shot);
      const frameRel = frame.media === "still" ? frame.path : frame.stillPath;
      const clean: VideoGenOptions = {
        model: await modelOrDefault("video", opts?.model),
        resolution: typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : "1080p",
        durationSec: Number(opts?.durationSec) > 0 ? Number(opts.durationSec) : 5,
        prompt: typeof opts?.prompt === "string" ? opts.prompt.trim() : "",
        // Schema-driven extras ride through opaquely; the provider's arg
        // builder drops anything the active model's schema doesn't allow.
        ...(opts?.params && typeof opts.params === "object" ? { params: opts.params } : {}),
        // Classic interface: reference mode — the frame and every @[name]
        // reference ride the model's reference arrays, never the start/end
        // frame slots (those belong to the in-betweener). Several Higgsfield
        // models reject mixing frame slots with reference media outright.
        refsOnly: true,
      };
      if (!clean.prompt) throw new Error("Describe the motion first (e.g. \"camera pans left, leaves drift\").");
      emit(`Shot ${shot.number}: generating a ${clean.durationSec}s video${clean.model !== "auto" ? ` via ${clean.model}` : ""}…`);
      const classicProvider = mediaFor(clean.model);
      // 720p-retry substitution: swap prompt tags to the duplicate refs for
      // this submission only (saved prompts/wiring are never rewritten).
      const classicSwaps = resolveRefSwaps(p, opts?.refSwaps);
      if (classicSwaps.length) clean.prompt = applyRefSwapsToPrompt(clean.prompt, classicSwaps);
      clean.prompt = withNoMusicInstruction(clean.prompt);
      // Generators wired straight into the shot's video prompt (no saved
      // reference) are cited by their chip (`@[Image node frame]`) in the
      // text both views share: send each one's selected take as the node
      // view does, cited as the image it uploads as - never the bare tag.
      const classicNode = (shot.graphVideoNodes ?? []).find((n) => n.id === "vid0");
      const classicGenIds = (classicNode?.refIds ?? []).filter(isVideoGenRef);
      const classicClipFiles = classicNode?.downsampleVideoRefs ? await buildWiredClip720p(p, wiredClips(shot, classicGenIds)) : new Map<string, string>();
      const classicGens = resolveGenRefIds(p, shot, classicGenIds, classicClipFiles);
      clean.prompt = citeWiredGenRefs(clean.prompt, classicGens.refs.map((r) => r.name), classicGens.unsent);
      if (classicGens.unsent.length) emit(`Shot ${shot.number}: ${unsentWiresLine(classicGens.unsent)}`);
      // What the clip is made from - the rule the video node shares
      // (`planVideoInputs`): the shot's frame, else the prompt's references
      // alone. Refused here, before anything is sent, when neither exists.
      const classicPlan = planVideoInputs({ surface: "classic", hasSource: !!frameRel, prompt: clean.prompt, wiredReferences: classicGens.refs.length, unsentReferences: classicGens.unsent });
      if (classicPlan.mode === "refused") throw new Error(classicPlan.message);
      if (classicPlan.mode === "references") {
        clean.withoutSource = true;
        emit(`Shot ${shot.number}: no frame yet — making the video from the prompt's references alone.`);
      }
      const classicVideoInputs = videoRefsForPromptTags(p, clean.prompt);
      // A job that outlives its wait is tagged so a later fetch applies the
      // clip as the shot's video (the classic flow).
      const classicReceipts = generations.videoReceipts(id, shotId, { kind: "videoPath" });
      let rel: string;
      let classicDraft: TakeDraft | undefined;
      try {
        const res = await classicReceipts.run((onPending) => classicProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, undefined, classicGens.refs));
        rel = res.rel;
        classicDraft = res.draft;
      } catch (e) {
        await emit720pRetryOffer(id, p, shot, { inputs: classicVideoInputs, providerId: classicProvider.id, surface: "classic", mayHaveBilled: classicReceipts.submitted(), leftPending: classicReceipts.rendering() });
        throw e;
      }
      // The finished clip replaces any clip the shot showed before (the old
      // file is unlinked; the recorded take + pipe bind resolve the new one).
      const showing = resolveShotDisplay(shot);
      if (showing.media === "clip" && showing.path && showing.path !== rel) {
        mediaFiles.trashFile(p, showing.path, undoTrashDir(p));
      }
      completeVideoGeneration(shot, "vid0", rel, clean.prompt, clean.model, "classic");
      setTakeJob(shot, rel, classicReceipts.jobId());
      await markDraftTake(p, shot, rel, classicDraft);
      emit(`Shot ${shot.number}: video ready — it will play for the shot's ${shot.durationSec ?? 3}s window in the animatic.`, "done");
    })
  );

  handle("production:videoUrl", (_e, id: string, shotId: string): string | null => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    const clip = shot ? resolveShotDisplay(shot) : undefined;
    if (!shot || clip?.media !== "clip" || !clip.path) return null;
    return `cascade-media://${p.meta.id}/${encodeURIComponent(clip.path)}`;
  });

  // Step 3 node graph: generate one frame from a custom prompt (the prompt
  // composer's text) without touching the shot's artwork — the result is
  // stored on the image generation node and cycled/applied from there.
  handle("production:generateFrameNode", (_e, id: string, shotId: string, opts: { prompt?: string; model?: string; resolution?: string; params?: Record<string, string | number | boolean | string[]> }) =>
    runProductionStep(id, 3, "generating a frame (node graph)", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const prompt = typeof opts?.prompt === "string" ? opts.prompt.trim() : "";
      if (!prompt) throw new Error("The prompt is empty — write something in the prompt node first.");
      // A request that names no model uses the production's own image model;
      // where that names none either, the default set in Settings.
      const frameModel = typeof opts?.model === "string" && opts.model.trim() ? opts.model.trim() : await imageDefaultFor(p);
      const frameResolution = typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : undefined;
      const frameMedia = mediaFor(frameModel);
      const gen = frameMedia.imageGenFn(p, frameModel, frameResolution, (m) => emit(m, "info"));
      if (!gen) throw new Error(`${frameMedia.displayName} MCP isn't connected, so frames can't be generated in-app.`);
      // References: the @[name] tags the composer prompt actually cites.
      const { resolved, extras } = resolvePromptRefs(p, prompt, 0);
      emit(`Shot ${shot.number}: generating a node-graph frame…`);
      // A timed-out node-view job is reclaimed later on this node, and stays
      // local to it.
      const frameReceipts = generations.imageReceipts(id, shotId, { surface: "node", target: { kind: "imagegen" } });
      const png = await frameReceipts.run((onPending) => gen(resolved, extras, shot, opts?.params, onPending));
      const { jpegRel } = writeBoardFrame(p, shot, png, "png");
      // Node-view generation: record on the node only — Frame Output
      // never changes until the user wires this node explicitly.
      completeImageGeneration(shot, jpegRel, prompt, frameModel ?? "auto", "node");
      setTakeJob(shot, jpegRel, frameReceipts.jobId());
      emit(`Shot ${shot.number}: node frame ready.`, "done");
    }, { needsApiKey: false })
  );

  // Step 3 node graph: generate one video clip for the video generation node.
  // The animated source frame comes from the node's image pipe when one is
  // connected, otherwise the shot's current frame. The clip is stored on the
  // node; it becomes shot.videoPath only when the node is piped to the output.
  handle("production:generateVideoNode", (_e, id: string, shotId: string, opts: { nodeId?: string; prompt?: string; model?: string; resolution?: string; durationSec?: number; sourcePath?: string; refIds?: string[]; refSwaps?: RefSwap[]; params?: Record<string, string | number | boolean | string[]> }) =>
    runVideoJob(id, "generating a video (node graph)", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const nodeId = typeof opts?.nodeId === "string" && opts.nodeId ? opts.nodeId : "vid0";
      const modelChoice = await modelOrDefault("video", opts?.model);
      // Whether the job is a draft is the provider's rule (Seedance 2.5 at
      // 480p, see `applyDraftRule`): a `draft` left in saved options is
      // taken out there, for every surface at once.
      const paramBag = opts?.params && typeof opts.params === "object" ? { ...opts.params } : undefined;
      const clean: VideoGenOptions = {
        model: modelChoice,
        resolution: typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : "1080p",
        durationSec: Number(opts?.durationSec) > 0 ? Number(opts.durationSec) : 5,
        prompt: typeof opts?.prompt === "string" ? opts.prompt.trim() : "",
        // Schema-driven extras ride through opaquely; the provider's arg
        // builder drops anything the active model's schema doesn't allow.
        ...(paramBag && Object.keys(paramBag).length ? { params: paramBag } : {}),
        // Video generation node: reference mode — every input rides the
        // model's reference arrays, never the start/end frame slots (those
        // belong to the in-betweener). Several Higgsfield models reject
        // mixing frame slots with reference media outright.
        refsOnly: true,
      };
      if (!clean.prompt) throw new Error("Describe the motion first (e.g. \"camera pans left, leaves drift\").");
      // Additional references plugged into the video node's open sockets. Both
      // image artwork and dropped video clips upload as visual references.
      // Direct generation wires (no saved reference) resolve to the wired
      // node's selected take.
      // 720p substitution for this submission only (see classic flow): the
      // explicit retry swaps, plus — when the node's "Downsample reference
      // video to 720p" is ticked — proactive swaps for its oversize inputs.
      const genNode = (shot.graphVideoNodes ?? []).find((n) => n.id === nodeId);
      const proactiveSwaps = genNode?.downsampleVideoRefs
        ? await buildProactive720pSwaps(p, unionVideoInputs(videoRefsForIds(p, opts?.refIds), videoRefsForPromptTags(p, clean.prompt)))
        : [];
      // Clips wired straight from another video node (no saved reference)
      // upload at their own size; the same tick shrinks the ones over 720p
      // to a working file for this submission.
      const nodeWiredClips = wiredClips(shot, opts?.refIds);
      const nodeClipFiles = genNode?.downsampleVideoRefs ? await buildWiredClip720p(p, nodeWiredClips) : new Map<string, string>();
      const nodeDownsampled = proactiveSwaps.length + nodeClipFiles.size;
      if (nodeDownsampled) emit(`Shot ${shot.number}: downsampling ${nodeDownsampled} reference video${nodeDownsampled === 1 ? "" : "s"} to 720p for this submission…`);
      const nodeSwaps = mergeRefSwaps(resolveRefSwaps(p, opts?.refSwaps), proactiveSwaps);
      if (nodeSwaps.length) clean.prompt = applyRefSwapsToPrompt(clean.prompt, nodeSwaps);
      clean.prompt = withNoMusicInstruction(clean.prompt);
      const effectiveRefIds = applyRefSwapsToIds(opts?.refIds, nodeSwaps);
      const { refs: extraRefs, unsent: nodeUnsent, missing: nodeMissing } = resolveGenRefIds(p, shot, effectiveRefIds, nodeClipFiles);
      // Each wired generator is cited by its chip (`@[Image node frame]`),
      // numbered by the provider as the image its take uploads as.
      clean.prompt = citeWiredGenRefs(clean.prompt, extraRefs.filter((r) => isGenRefChipName(r.name)).map((r) => r.name), nodeUnsent);
      const sourcePath = typeof opts?.sourcePath === "string" && opts.sourcePath.trim() ? opts.sourcePath.trim() : undefined;
      // What the clip is made from - the rule the classic dialog shares
      // (`planVideoInputs`): the wired source, else the shot's frame (the
      // provider's fallback, shown as "Source: shot frame"), else the
      // prompt's references alone. Refused here, before anything is sent,
      // when none of those has something to send.
      const nodePlan = planVideoInputs({
        surface: "node",
        hasSource: !!sourcePath || !!shot.artwork?.trim(),
        sourceWired: !!genNode?.source,
        prompt: clean.prompt,
        wiredReferences: extraRefs.length,
        unsentReferences: [...nodeUnsent, ...nodeMissing],
      });
      if (nodePlan.mode === "refused") throw new Error(nodePlan.message);
      if (nodePlan.mode === "references") clean.withoutSource = true;
      if (nodeUnsent.length) emit(`Shot ${shot.number}: ${unsentWiresLine(nodeUnsent)}`);
      const nodeProvider = mediaFor(clean.model);
      const nodeVideoInputs = unionVideoInputs(
        videoRefsForIds(p, effectiveRefIds),
        videoRefsForPromptTags(p, clean.prompt)
      );
      emit(`Shot ${shot.number}: generating a ${clean.durationSec}s video${clean.model !== "auto" ? ` via ${clean.model}` : ""}${extraRefs.length ? ` (${extraRefs.length} reference${extraRefs.length === 1 ? "" : "s"})` : ""}${clean.withoutSource ? " from the prompt's references alone (no source frame)" : ""}…`);
      // A job that outlives its wait is tagged so a later fetch stores the
      // clip on the video generation node (and the output when it feeds it).
      const nodeReceipts = generations.videoReceipts(id, shotId, { kind: "videoNode", ...(sourcePath ? { sourcePath } : {}), nodeId });
      let rel: string;
      let nodeDraft: TakeDraft | undefined;
      try {
        const res = await nodeReceipts.run((onPending) => nodeProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, sourcePath, extraRefs));
        rel = res.rel;
        nodeDraft = res.draft;
      } catch (e) {
        await emit720pRetryOffer(id, p, shot, { inputs: nodeVideoInputs, providerId: nodeProvider.id, surface: "videoNode", nodeId, mayHaveBilled: nodeReceipts.submitted(), leftPending: nodeReceipts.rendering() });
        await emitWiredClipSizeHint(id, p, shot, { clips: genNode?.downsampleVideoRefs ? [] : nodeWiredClips, providerId: nodeProvider.id, leftPending: nodeReceipts.rendering() });
        throw e;
      }
      // Node-view generation: record on the node only — Frame Output
      // never changes until the user wires this node explicitly.
      completeVideoGeneration(shot, nodeId, rel, clean.prompt, clean.model, "node");
      setTakeJob(shot, rel, nodeReceipts.jobId());
      await markDraftTake(p, shot, rel, nodeDraft);
      emit(`Shot ${shot.number}: node video ready.`, "done");
    })
  );

  // ---- drafts (Seedance 2.5 at 480p; see shared/draft.ts) ---------------------

  /** A draft take named by its file, with what a job made from it needs: the
   *  shot the provider call runs against (a sequence borrows its first member
   *  shot, as its generations do) and where the result belongs. */
  function draftJobTarget(p: Production, rel: string): { hit: DraftTakeHit; anchor: ProductionShot; target: Extract<PendingVideoTarget, { kind: "videoNode" | "tween" | "sequence" }> } {
    const hit = draftTakeIndex(p).get(rel);
    if (!hit) throw new Error("That take is not a draft any more, so there is nothing to upgrade.");
    const { ref } = hit;
    const allShots = [...p.scenes.flatMap((s) => s.shots), ...(p.outdatedShots ?? [])];
    if (ref.sequenceId) {
      const seq = (p.shotSequences ?? []).find((s) => s.id === ref.sequenceId);
      const anchor = seq && allShots.find((s) => seq.shotIds.includes(s.id));
      if (!seq || !anchor) throw new Error("This sequence has no member shots left to generate against.");
      // The final is made from the draft's own request: it keeps the draft's
      // run record (mode, Magic length, references), also if it lands late.
      const run = (seq.graph?.graphVideoNodes ?? []).flatMap((n) => n.gens ?? []).find((g) => g.path === rel)?.sequence;
      return { hit, anchor, target: { kind: "sequence", sequenceId: seq.id, nodeId: ref.nodeId ?? "vid0", ...(run ? { run } : {}) } };
    }
    const anchor = allShots.find((s) => s.id === ref.shotId);
    if (!anchor) throw new Error("Shot not found.");
    return { hit, anchor, target: ref.blockId ? { kind: "tween", blockId: ref.blockId } : { kind: "videoNode", nodeId: ref.nodeId ?? "vid0" } };
  }

  /** Put a version of the take at `rel` in its place, on the saved document
   *  (`swapTakeVersion`). */
  function swapVersionOnSaved(id: string, rel: string, versionRel: string): Promise<Production> {
    return enqueueProduction(id, async () => {
      const p = productions.loadProduction(id);
      if (!p) throw new Error("Production not found.");
      const holders = [...p.scenes.flatMap((s) => s.shots), ...(p.shotSequences ?? []).flatMap((s) => (s.graph ? [s.graph] : []))];
      if (!holders.some((h) => swapTakeVersion(p, h, rel, versionRel))) throw new Error("That version is no longer kept with this take.");
      saveJobResult(p);
      return p;
    });
  }

  // What the Upgrade panel shows for one draft: what it can become, each with
  // the provider's live price. Asked each time the panel opens; spends nothing.
  handle("production:draftUpgradeOptions", async (_e, id: string, rel: string): Promise<DraftUpgradeOptions> => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const { hit } = draftJobTarget(p, rel);
    const provider = providers[hit.draft.provider];
    if (!provider.draftUpgradeOptions) throw new Error(`${provider.displayName} has no draft upgrade.`);
    return provider.draftUpgradeOptions(hit.draft, hit.item.model);
  });

  // Upgrade a draft (`finalize`: the same take at a higher resolution, which
  // takes the draft's place) or generate a new take from the draft's own
  // request at another resolution (`regenerate`: a take of its own, which may
  // differ). Everything sent comes from what was kept with the draft, never
  // from the node as it is now.
  //
  // An upgrade is paid once: a job already sent for this draft is fetched,
  // not sent again (here, by its row in the generation log; in the provider,
  // by its lock and by the vendor's own job list).
  handle("production:upgradeDraft", (_e, id: string, req: DraftUpgradeRequest) =>
    runVideoJob(id, req?.mode === "regenerate" ? "generating a new take from a draft" : "upgrading a draft", async (p, emit) => {
      const rel = typeof req?.rel === "string" ? req.rel : "";
      const resolution = typeof req?.resolution === "string" ? req.resolution.trim() : "";
      if (!rel || !resolution) throw new Error("Pick a resolution first. Nothing was sent.");
      // A request that does not say which of the two it is spends nothing.
      if (req.mode !== "finalize" && req.mode !== "regenerate") throw new Error("That is neither an upgrade nor a new take. Nothing was sent.");
      const finalize = req.mode === "finalize";
      const { hit, anchor, target } = draftJobTarget(p, rel);
      const provider = providers[hit.draft.provider];
      if (!provider.generateFromDraft) throw new Error(`${provider.displayName} has no draft upgrade.`);
      const generateFromDraft = provider.generateFromDraft.bind(provider);
      if (finalize) {
        // A draft that was put back in place of its final still has that
        // final: it goes back in its place. An upgrade is never bought twice.
        const kept = finalOfDraft(hit.item);
        if (kept) {
          await swapVersionOnSaved(id, rel, kept.path);
          emit(`${hit.where}: this draft was already upgraded${hit.draft.replacedBy?.resolution ? ` to ${resolutionName(hit.draft.replacedBy.resolution)}` : ""}. The upgraded take is back in its place; nothing was sent or paid.`, "done");
          return;
        }
        const sent = generations.rendering(id, undefined, "video").find((r) => r.media === "video" && r.receipt.finalizesDraft === hit.draft.jobId);
        if (sent) {
          emit(`${hit.where}: an upgrade of this draft was already sent. Fetching it; nothing is sent again.`, "info");
          if ((await generations.check(id, sent.id)) === "rendering") {
            emit(`${hit.where}: the upgrade is still rendering at Higgsfield. It takes the draft's place on its own when it is done.`, "info");
          }
          return;
        }
      }
      const jobTarget: PendingVideoTarget = finalize ? { ...target, replacesTake: rel } : target;
      const receipts = generations.videoReceipts(id, anchor.id, jobTarget);
      const from = { draft: hit.draft, model: hit.item.model, resolution, finalize, prompt: hit.item.prompt };
      const res = await receipts.run((onPending) => generateFromDraft(p, anchor, { ...from, onPending }, emit));
      const size = await clipSize(p, res.rel);
      // Landed on the document as it is now, not on this job's copy: the final
      // takes over the draft's registry entry and timeline clips, which only
      // the saved document holds. The same landing a late fetch uses.
      const inPlace = await enqueueProduction(id, async (): Promise<boolean> => {
        const fresh = productions.loadProduction(id);
        const freshAnchor = fresh && [...fresh.scenes.flatMap((s) => s.shots), ...(fresh.outdatedShots ?? [])].find((s) => s.id === anchor.id);
        if (!fresh || !freshAnchor) return false;
        // A fetch that landed this job's result meanwhile leaves nothing to do.
        const already = findTakeByJob(fresh, res.jobId);
        if (already) return !!already.fromDraft;
        const receipt: PendingVideoGen = {
          historyId: res.jobId, prompt: hit.item.prompt, model: hit.item.model, resolution: res.resolution,
          at: new Date().toISOString(), target: jobTarget,
          ...(finalize ? { finalizesDraft: hit.draft.jobId } : {}),
        };
        const credits = res.estimated !== undefined || res.actual !== undefined
          ? { ...(res.estimated !== undefined ? { estimated: res.estimated } : {}), ...(res.actual !== undefined ? { actual: res.actual } : {}) }
          : undefined;
        landPendingVideo(fresh, freshAnchor, res.rel, receipt, { jobId: res.jobId, select: true, ...(size ? { size } : {}), ...(credits ? { credits } : {}) });
        saveJobResult(fresh);
        return !!findTakeByJob(fresh, res.jobId)?.fromDraft;
      });
      // Said as it happened: a draft deleted while its upgrade rendered leaves
      // the paid clip as a take of its own. A stitched in-betweener clip is a
      // copy made from the block's takes as they were: it is stitched again
      // by hand, as after any change of a block's take (exports use the
      // blocks' own clips, so they carry the upgrade either way).
      const restitch = finalize && inPlace && target.kind === "tween" && anchor.graphTweenOutput
        ? " The stitched clip was made from the draft: stitch the in-betweener again to see the upgrade there. Exports use the blocks' own clips and already carry it."
        : "";
      emit(
        !finalize
          ? `${hit.where}: new ${resolutionName(res.resolution)} take ready.`
          : inPlace
            ? `${hit.where}: upgraded to ${resolutionName(res.resolution)}. It took the draft's place; the 480p draft is kept in the take's history.${restitch}`
            : `${hit.where}: the ${resolutionName(res.resolution)} upgrade is in, as a take of its own: the draft it was made from is no longer there to replace.`,
        "done"
      );
    })
  );

  // Put another version of a take in its place: the original draft back in
  // place of its final, or the final back. Free, and nothing is deleted: the
  // version that leaves the place is kept under the one that takes it.
  handle("production:restoreTakeVersion", (_e, id: string, rel: string, versionRel: string) => swapVersionOnSaved(id, rel, versionRel));

  // Shot sequence canvas: generate a clip for one of its video nodes. In
  // Scene References (the default) the wired inputs (member frames +
  // references, in socket order) ride as visual references ONLY — no
  // start/end frame slot. In Magic Sequence Prompt (`opts.mode === "magic"`)
  // the written prompt and its reference chips are the whole input; no member
  // frame is sent. The member frames are peer
  // references for a multi-shot timeline, not one animated still, and some
  // Higgsfield models reject mixing reference media with frame slots. The
  // finished clip is relocated into the sequence's own folder so a board
  // renumber can never orphan it. Stored on the video node's take history;
  // the frame output node decides what actually feeds the animatic.
  handle("production:generateSequenceVideo", (_e, id: string, sequenceId: string, opts: { nodeId?: string; prompt?: string; model?: string; resolution?: string; durationSec?: number; refIds?: string[]; params?: Record<string, string | number | boolean | string[]>; mode?: string; targetSec?: unknown }) =>
    runVideoJob(id, "generating a shot sequence video", async (p, emit) => {
      const seq = (p.shotSequences ?? []).find((s) => s.id === sequenceId);
      if (!seq) throw new Error("Shot sequence not found.");
      const nodeId = typeof opts?.nodeId === "string" && opts.nodeId ? opts.nodeId : "vid0";
      const clean: VideoGenOptions = {
        model: await modelOrDefault("video", opts?.model),
        resolution: typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : "1080p",
        durationSec: Number(opts?.durationSec) > 0 ? Number(opts.durationSec) : 5,
        prompt: typeof opts?.prompt === "string" ? opts.prompt.trim() : "",
        ...(opts?.params && typeof opts.params === "object" ? { params: opts.params } : {}),
        // Peer-frame timeline: references only, never a start/end slot.
        refsOnly: true,
      };
      if (!clean.prompt) throw new Error("Describe the motion first (e.g. \"camera pans left, leaves drift\").");
      const shots = [...p.scenes.flatMap((s) => s.shots), ...(p.outdatedShots ?? [])];
      // Magic Sequence Prompt: the written prompt and its general references
      // are the whole input. No member frame, no source frame, and no
      // fallback to the span: the chips upload in their order and the
      // provider labels them from what it sent (`withoutSource`).
      if (opts?.mode === "magic") {
        clean.withoutSource = true;
        const { extras, unsendable } = resolvePromptRefs(p, clean.prompt, 0, true);
        const refusal = magicSubmissionRefusal({
          prompt: clean.prompt,
          memberFrameNames: shots.filter((s) => seq.shotIds.includes(s.id)).map((s) => `Shot ${s.number}`),
          sendable: extras.map((r) => r.name),
          unsendable,
        });
        if (refusal) throw new Error(refusal);
        const targetSec = validSequenceTarget(opts.targetSec);
        const run: SequenceRun = { mode: "magic", ...(targetSec !== null ? { targetSec } : {}), references: extras.map((r) => r.name) };
        await runSequenceClip(p, seq, nodeId, clean, emit, undefined, [], run, `from the Magic Sequence Prompt (${extras.length} reference${extras.length === 1 ? "" : "s"})`);
        return;
      }
      // Scene References: wired inputs in socket order (falls back to the
      // span): member frames resolve to their shot's current artwork,
      // everything else to the reference it names. Only inputs with
      // uploadable media count — a blank panel has nothing to animate; when
      // none do, say so instead of submitting an empty job.
      const node = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? (seq.graph?.graphVideoNodes ?? [])[0];
      const inputIds = Array.isArray(opts?.refIds) && opts.refIds.length ? opts.refIds : (node?.refIds ?? seq.shotIds);
      const inputs: { name: string; dataUrl: string; imageRel?: string }[] = [];
      const unreadable: { shot: string; rel: string }[] = [];
      for (const iid of inputIds) {
        const shot = shots.find((s) => s.id === iid);
        // Member frames resolve through the shared display (the pipe when
        // bound): a clip member contributes its feed still.
        const frame = shot ? resolveShotDisplay(shot) : undefined;
        const frameRel = frame?.media === "still" ? frame.path : frame?.stillPath;
        if (frameRel) {
          const data = refArtworkDataUrl(p, { imagePath: frameRel });
          if (data) inputs.push({ name: `Shot ${shot!.number}`, dataUrl: data, imageRel: frameRel });
          else unreadable.push({ shot: shot!.number, rel: frameRel });
          continue;
        }
        const ref = (p.references ?? []).find((r) => r.id === iid);
        if (ref) {
          const data = ref.media ? (refMediaDataUrl(p, ref) ?? refArtworkDataUrl(p, ref)) : refArtworkDataUrl(p, ref);
          if (data) inputs.push({ name: ref.name, dataUrl: data, ...(!ref.media && ref.imagePath ? { imageRel: ref.imagePath } : {}) });
        }
      }
      // The Visuals' reference chips upload after the inputs (the provider
      // resolves them from the text). With no member frame yet they are the
      // whole input, sent with no source frame.
      // The canvas numbered the frames as they upload: one that can't be read
      // would shift every later number, so stop before anything is sent.
      const unreadableRefusal = unreadableFramesRefusal(unreadable);
      if (unreadableRefusal) throw new Error(unreadableRefusal);
      const chipRefs = resolvePromptRefs(p, clean.prompt, inputs.length, true).extras;
      const plan = sceneSubmissionPlan(inputs.length, chipRefs.length);
      if (plan.refusal) throw new Error(plan.refusal);
      if (plan.withoutSource) clean.withoutSource = true;
      // Every input rides as a visual reference (refsOnly) — there is no
      // animated source frame. Image member frames upload from disk via
      // sourcePath only when a provider needs a file path; the data URLs
      // below are what actually travel.
      const firstImage = inputs.find((r) => r.imageRel);
      const sourcePath = firstImage?.imageRel;
      const extraRefs = inputs.filter((r) => r !== firstImage).map((r) => ({ name: r.name, dataUrl: r.dataUrl }));
      // What uploads, in order (the provider's assembly): the inputs, then the
      // prompt's own reference chips.
      const run: SequenceRun = { mode: "scenes", references: [...inputs.map((r) => r.name), ...chipRefs.map((r) => r.name)] };
      await runSequenceClip(p, seq, nodeId, clean, emit, sourcePath, extraRefs, run, `from ${inputs.length} input${inputs.length === 1 ? "" : "s"}`);
    })
  );

  /** Submit one sequence clip and store it on the sequence's video node. */
  async function runSequenceClip(
    p: Production,
    seq: ShotSequence,
    nodeId: string,
    clean: VideoGenOptions,
    emit: (message: string, level?: ProductionEvent["level"]) => void,
    sourcePath: string | undefined,
    extraRefs: { name: string; dataUrl: string }[],
    run: SequenceRun,
    madeFrom: string,
  ): Promise<void> {
    const id = p.meta.id;
    const shots = [...p.scenes.flatMap((s) => s.shots), ...(p.outdatedShots ?? [])];
    // Providers are shot-parameterized (they write into a board folder), so
    // borrow the first member shot for the vendor call and detach the result
    // from it afterwards.
    const anchor = shots.find((s) => seq.shotIds.includes(s.id));
    if (!anchor) throw new Error("This sequence has no member shots left to generate against.");
    emit(`${seq.name}: generating a ${clean.durationSec}s video${clean.model !== "auto" ? ` via ${clean.model}` : ""} ${madeFrom}…`);
    clean.prompt = withNoMusicInstruction(clean.prompt);
    // A job that outlives its wait is logged under the anchor shot and
    // names this sequence node (and what the run sent), so a fetch lands the
    // clip here, not on the anchor.
    const seqReceipts = generations.videoReceipts(id, anchor.id, { kind: "sequence", sequenceId: seq.id, nodeId, run });
    const res = await seqReceipts.run((onPending) => mediaFor(clean.model).generateVideoClip(p, anchor, { ...clean, onPending }, emit, sourcePath, extraRefs));
    const rel = relocateClipToSequence(p, seq, res.rel);
    recordSequenceVideoGen(seq, nodeId, rel, clean.prompt, clean.model, run);
    if (seq.graph) {
      setTakeJob(seq.graph, rel, seqReceipts.jobId());
      await markDraftTake(p, seq.graph, rel, res.draft);
    }
    emit(`${seq.name}: sequence video ready.`, "done");
  }

  // Magic Sequence Prompt: write one prompt for the whole sequence, its scenes
  // separated by timecodes from 0:00 to the chosen length, citing only the
  // general references wired in. Nothing is saved here: the canvas owns the
  // sequence's graph and applies the result, so a failure (or a reply that
  // misses the length twice) replaces nothing.
  handle("production:writeSequenceMagicPrompt", async (_e, id: string, sequenceId: string, opts: { targetSec?: unknown; referenceIds?: unknown }) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const seq = (p.shotSequences ?? []).find((s) => s.id === sequenceId);
    if (!seq) throw new Error("Shot sequence not found.");
    const targetSec = validSequenceTarget(opts?.targetSec);
    if (targetSec === null) throw new Error("Choose a length from 0:01 to 10:00 for the sequence.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    const referenceIds = Array.isArray(opts?.referenceIds) ? opts.referenceIds.filter((r): r is string => typeof r === "string") : [];
    const ctx = sequenceMagicContext(p, seq, referenceIds, targetSec, (shot) => effectivePromptContent(p, shot));
    const model = settings.getModel();
    // One write per sequence at a time, whichever window asks.
    const release = claimSequenceMagicWrite(id, sequenceId);
    if (!release) throw new Error(`A Magic Sequence Prompt for ${seq.name} is already being written. Wait for it to come back.`);
    productionEmit(id, `${seq.name}: writing a ${formatSequenceLength(targetSec)} Magic Sequence Prompt…`);
    try {
      const client = new ChatClient(apiKey, settings.getBaseUrl());
      const out = await writeSequenceMagicPrompt(ctx, async (messages, maxTokens) => (await client.completeOnce(model, messages, maxTokens)).text);
      productionEmit(id, `${seq.name}: Magic Sequence Prompt written for ${formatSequenceLength(targetSec)}.`, "done");
      return { prompt: out.prompt, referenceIds: out.referenceIds, targetSec, writtenAt: new Date().toISOString() };
    } catch (e) {
      const message = e instanceof SequenceMagicError ? e.message : friendlyApiError(e);
      productionEmit(id, `${seq.name}: ${message}`, "error");
      throw new Error(message);
    } finally {
      release();
    }
  });

  /** A clip's length in seconds as ffmpeg reads it, or null (no ffmpeg, no
   *  such file, unreadable). Edit-video's Auto length asks the model for the
   *  source clip's length and its quote prices that length: both measure
   *  here, so they agree. */
  /** A clip's picture size as ffmpeg reads it, or undefined (no ffmpeg, no
   *  such file, unreadable). */
  async function clipSize(p: Production, rel: string): Promise<{ width: number; height: number } | undefined> {
    try {
      const bin = await resolveFfmpeg();
      return bin ? (await probeVideoSize(bin, assetPath(p, rel))) ?? undefined : undefined;
    } catch {
      return undefined;
    }
  }

  /** Mark a clip that was just recorded as the draft it is (see
   *  `shared/draft.ts`), with its measured size. A no-op for any other clip. */
  async function markDraftTake(p: Production, holder: ProductionShot, rel: string, draft: TakeDraft | undefined): Promise<void> {
    if (draft) setTakeDraft(holder, rel, draft, await clipSize(p, rel));
  }

  async function clipLengthSec(p: Production, rel: string): Promise<number | null> {
    try {
      const bin = await resolveFfmpeg();
      if (!bin) return null;
      const { durationSec } = await probeMedia(bin, assetPath(p, rel));
      return durationSec != null && durationSec > 0 ? durationSec : null;
    } catch {
      return null;
    }
  }

  // Shot sequence canvas: edit one video on one of its edit-mode video nodes.
  // The source clip is the wired sequence take (or an explicit path), and the
  // prompt's `@[name]` references resolve inside the provider exactly like the
  // shot edit-video flow. Only providers with a video-edit path can run it.
  handle("production:generateSequenceEditVideo", (_e, id: string, sequenceId: string, opts: { nodeId?: string; prompt?: string; model?: string; resolution?: string; durationSec?: number; sourcePath?: string; sourceRefId?: string; refIds?: string[]; params?: Record<string, string | number | boolean | string[]> }) =>
    runVideoJob(id, "editing a shot sequence video", async (p, emit) => {
      const seq = (p.shotSequences ?? []).find((s) => s.id === sequenceId);
      if (!seq) throw new Error("Shot sequence not found.");
      const nodeId = typeof opts?.nodeId === "string" && opts.nodeId ? opts.nodeId : "ev0";
      const node = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === nodeId);
      const clean: VideoGenOptions = {
        model: await modelOrDefault("editvideo", opts?.model),
        resolution: typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : "",
        // 0 = Auto: no length pick; the edit asks for the source clip's own length (set below).
        durationSec: typeof opts?.durationSec === "number" && Number.isFinite(opts.durationSec) ? Math.max(0, Math.round(opts.durationSec)) : 0,
        prompt: typeof opts?.prompt === "string" ? opts.prompt.trim() : "",
        ...(opts?.params && typeof opts.params === "object" ? { params: opts.params } : {}),
      };
      if (!clean.prompt) throw new Error("Describe the edit first (e.g. \"replace the sky with a sunset\").");
      let sourcePath = typeof opts?.sourcePath === "string" && opts.sourcePath.trim() ? opts.sourcePath.trim() : undefined;
      if (!sourcePath && typeof opts?.sourceRefId === "string" && opts.sourceRefId) {
        const ref = (p.references ?? []).find((r) => r.id === opts.sourceRefId && r.media === "video");
        if (ref?.mediaPath) sourcePath = ref.mediaPath;
      }
      if (!sourcePath) {
        const src = node?.source;
        if (src?.kind === "ref") {
          const ref = (p.references ?? []).find((r) => r.id === src.refId && r.media === "video");
          if (ref?.mediaPath) sourcePath = ref.mediaPath;
        } else if (src?.kind === "video") {
          sourcePath = sequenceSelectedTake(seq, src.nodeId);
        }
      }
      if (!sourcePath) sourcePath = sequenceSelectedTake(seq);
      if (!sourcePath) throw new Error("The edit-video node needs a source video — wire a clip in or generate one first. Nothing was submitted.");
      // Auto length: the provider asks for the source clip's own length.
      if (clean.durationSec === 0) {
        const sourceSec = await clipLengthSec(p, sourcePath);
        if (sourceSec) clean.sourceDurationSec = sourceSec;
      }
      const provider = mediaFor(clean.model);
      if (!provider.generateVideoEdit) {
        throw new Error(`${provider.displayName} can't edit videos yet — switch to a provider with a video-edit path (Higgsfield CLI).`);
      }
      const anchor = [...p.scenes.flatMap((s) => s.shots), ...(p.outdatedShots ?? [])].find((s) => seq.shotIds.includes(s.id));
      if (!anchor) throw new Error("This sequence has no member shots left to generate against.");
      emit(`${seq.name}: editing the video${clean.model !== "auto" ? ` via ${clean.model}` : ""}…`);
      const { refs: extraRefs } = resolveGenRefIds(p, seq.graph ?? anchor, opts?.refIds);
      clean.prompt = withNoMusicInstruction(clean.prompt);
      // A job that outlives its wait is logged under the anchor shot and
      // names this sequence node, so a fetch lands the clip here, not on the
      // anchor.
      const seqReceipts = generations.videoReceipts(id, anchor.id, { kind: "sequence", sequenceId: seq.id, nodeId });
      const generateVideoEdit = provider.generateVideoEdit.bind(provider);
      const res = await seqReceipts.run((onPending) => generateVideoEdit(p, anchor, { ...clean, onPending }, emit, sourcePath, extraRefs));
      const rel = relocateClipToSequence(p, seq, res.rel);
      recordSequenceVideoGen(seq, nodeId, rel, clean.prompt, clean.model);
      if (seq.graph) {
        setTakeJob(seq.graph, rel, seqReceipts.jobId());
        await markDraftTake(p, seq.graph, rel, res.draft);
      }
      emit(`${seq.name}: sequence edit ready.`, "done");
    })
  );

  // Step 3 node graph: edit one video (mandatory source clip + prompt +
  // references). The source may be an explicit path (piped from the video
  // node or a generated clip), a video reference id, or the shot's current
  // video. Only providers with a video-edit path (Higgsfield CLI) can run it.
  handle("production:generateEditVideoNode", (_e, id: string, shotId: string, opts: { nodeId?: string; prompt?: string; model?: string; resolution?: string; durationSec?: number; sourcePath?: string; sourceRefId?: string; refIds?: string[]; refSwaps?: RefSwap[]; params?: Record<string, string | number | boolean | string[]> }) =>
    runVideoJob(id, "editing a video (node graph)", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const nodeId = typeof opts?.nodeId === "string" && opts.nodeId ? opts.nodeId : "ev0";
      const node = (shot.graphVideoNodes ?? []).find((n) => n.id === nodeId);
      const clean: VideoGenOptions = {
        model: typeof opts?.model === "string" && opts.model.trim() ? opts.model.trim() : "auto",
        resolution: typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : "",
        // 0 = Auto: no length pick; the edit asks for the source clip's own length (set below).
        durationSec: typeof opts?.durationSec === "number" && Number.isFinite(opts.durationSec) ? Math.max(0, Math.round(opts.durationSec)) : 0,
        prompt: typeof opts?.prompt === "string" ? opts.prompt.trim() : "",
        ...(opts?.params && typeof opts.params === "object" ? { params: opts.params } : {}),
      };
      // Genjutsu nodes (Motion Transfer / Object Swap) ride this handler:
      // their description is optional, their model is locked to the
      // node's feature pair, and they keep the source clip's timing.
      const genjutsuMode = node && isGenjutsuMode(node.mode) ? node.mode : null;
      if (genjutsuMode) {
        if (clean.model === "auto") clean.model = defaultGenjutsuModelId(genjutsuMode);
        else if (genjutsuModeForModelId(clean.model) !== genjutsuMode) {
          throw new Error(`"${clean.model}" isn't a ${genjutsuMode === "genjutsu-motion" ? "Motion Transfer" : "Object Swap"} model — pick Genjutsu or Genjutsu Lite on this node. Nothing was submitted.`);
        }
        clean.durationSec = 0;
      } else if (!clean.prompt) {
        throw new Error("Describe the edit first (e.g. \"replace the sky with a sunset\").");
      } else if (clean.model === "auto") {
        // An Edit Video request that names no model: the default set in Settings, if there is one.
        clean.model = (await defaultModelFor("editvideo")) ?? "auto";
      }
      // 720p substitution for this submission only (see classic flow):
      // prompt tags, the source reference, and its file path all follow.
      // A ticked "Downsample reference video to 720p" adds proactive swaps
      // for oversize inputs — never on Genjutsu (its one source clip
      // uploads as-is; the node doesn't offer the option).
      const editProactiveSwaps = !genjutsuMode && node?.downsampleVideoRefs
        ? await buildProactive720pSwaps(p, unionVideoInputs(
            videoRefForEditSource(p, { sourceRefId: opts?.sourceRefId, sourcePath: opts?.sourcePath }),
            node?.source?.kind === "ref" ? videoRefForEditSource(p, { sourceRefId: node.source.refId }) : [],
            videoRefsForIds(p, opts?.refIds),
            videoRefsForPromptTags(p, clean.prompt)
          ))
        : [];
      // Clips wired straight from another video node (no saved reference)
      // upload at their own size; the same tick shrinks the ones over 720p
      // to a working file for this submission.
      const editDownsample = !genjutsuMode && !!node?.downsampleVideoRefs;
      const editWiredClips = wiredClips(shot, opts?.refIds);
      const editClipFiles = editDownsample ? await buildWiredClip720p(p, editWiredClips) : new Map<string, string>();
      const editDownsampled = editProactiveSwaps.length + editClipFiles.size;
      if (editDownsampled) emit(`Shot ${shot.number}: downsampling ${editDownsampled} reference video${editDownsampled === 1 ? "" : "s"} to 720p for this submission…`);
      const editSwaps = mergeRefSwaps(resolveRefSwaps(p, opts?.refSwaps), editProactiveSwaps);
      if (editSwaps.length) clean.prompt = applyRefSwapsToPrompt(clean.prompt, editSwaps);
      clean.prompt = withNoMusicInstruction(clean.prompt);
      let sourcePath = typeof opts?.sourcePath === "string" && opts.sourcePath.trim() ? opts.sourcePath.trim() : undefined;
      if (sourcePath) {
        const byPath = editSwaps.find((s) => s.fromPath === sourcePath);
        if (byPath?.toPath) sourcePath = byPath.toPath;
      }
      let sourceRefId = typeof opts?.sourceRefId === "string" && opts.sourceRefId ? opts.sourceRefId : undefined;
      if (sourceRefId) {
        const byId = editSwaps.find((s) => s.fromId === sourceRefId);
        if (byId) sourceRefId = byId.toId;
      }
      if (!sourcePath && sourceRefId) {
        const ref = (p.references ?? []).find((r) => r.id === sourceRefId && r.media === "video");
        if (ref?.mediaPath) sourcePath = ref.mediaPath;
      }
      if (!sourcePath) {
        const src = node?.source;
        if (src?.kind === "ref") {
          const srcRefId = editSwaps.find((s) => s.fromId === src.refId)?.toId ?? src.refId;
          const ref = (p.references ?? []).find((r) => r.id === srcRefId && r.media === "video");
          if (ref?.mediaPath) sourcePath = ref.mediaPath;
        } else if (src?.kind === "video") {
          const other = (shot.graphVideoNodes ?? []).find((n) => n.id === src.nodeId);
          sourcePath = other?.gens?.[other.genIndex ?? 0]?.path;
        }
      }
      if (!sourcePath) {
        const display = resolveShotDisplay(shot);
        if (display.media === "clip") sourcePath = display.path;
      }
      if (!sourcePath) throw new Error("The edit-video node needs a source video — pipe a clip in, pick a video reference, or generate a clip first. Nothing was submitted.");
      // Auto length: the provider asks for the source clip's own length.
      // Genjutsu keeps the source's timing by itself and is sent none.
      if (!genjutsuMode && clean.durationSec === 0) {
        const sourceSec = await clipLengthSec(p, sourcePath);
        if (sourceSec) clean.sourceDurationSec = sourceSec;
      }
      const provider = mediaFor(clean.model);
      if (!provider.generateVideoEdit) {
        throw new Error(`${provider.displayName} can't edit videos yet — switch to a provider with a video-edit path (Higgsfield CLI).`);
      }
      // References: @[name] tags resolve inside the provider; direct
      // generation wires + saved refs ride the node's refIds (resolved here,
      // the same pass-through the video-generate submit uses).
      const editEffectiveRefIds = applyRefSwapsToIds(opts?.refIds, editSwaps);
      const { refs: extraRefs, unsent: editUnsent } = resolveGenRefIds(p, shot, editEffectiveRefIds, editClipFiles);
      // Each wired generator is cited by its chip, like the video node's.
      clean.prompt = citeWiredGenRefs(clean.prompt, extraRefs.filter((r) => isGenRefChipName(r.name)).map((r) => r.name), editUnsent);
      if (editUnsent.length) emit(`Shot ${shot.number}: ${unsentWiresLine(editUnsent)}`);
      const editVideoInputs = unionVideoInputs(
        videoRefForEditSource(p, { sourceRefId, sourcePath }),
        videoRefsForIds(p, editEffectiveRefIds),
        videoRefsForPromptTags(p, clean.prompt)
      );
      if (genjutsuMode) {
        // Exactly one video may ride a Genjutsu submit — the source clip.
        // (Saved-ref inventory here; the provider re-checks every ref,
        // direct generation wires included, before submitting.)
        const extraVideo = editVideoInputs.find((v) => v.relPath !== sourcePath && v.refId !== sourceRefId);
        if (extraVideo) {
          throw new Error(`Genjutsu takes exactly one video (the source clip) — "${extraVideo.name}" is also a video. Remove it from the references and retry. Nothing was submitted.`);
        }
        // Genjutsu accepts 4-30s sources (the site's limits). Probe when
        // ffmpeg is resolvable; an unreadable duration lets the vendor
        // rule speak rather than blocking a good clip.
        try {
          const bin = await resolveFfmpeg();
          if (bin) {
            const probed = await probeMedia(bin, assetPath(p, sourcePath));
            if (probed.durationSec != null && (probed.durationSec < 4 || probed.durationSec > 30)) {
              throw new Error(`Genjutsu needs a source clip between 4 and 30 seconds — this one is ${Math.round(probed.durationSec)}s. Trim it and retry. Nothing was submitted.`);
            }
          }
        } catch (e) {
          if (e instanceof Error && e.message.includes("between 4 and 30 seconds")) throw e;
        }
      }
      emit(`Shot ${shot.number}: ${genjutsuMode ? (genjutsuMode === "genjutsu-motion" ? "Genjutsu motion transfer" : "Genjutsu object swap") : "editing the video"}${clean.model !== "auto" ? ` via ${clean.model}` : ""}…`);
      // A job that outlives its wait is tagged so a later fetch stores the
      // edit clip on this video node (and the output when it feeds it). It
      // uses the video-node target, so it lands like any video node's clip.
      const editReceipts = generations.videoReceipts(id, shotId, { kind: "videoNode", ...(sourcePath ? { sourcePath } : {}), nodeId });
      let rel: string;
      let editDraft: TakeDraft | undefined;
      try {
        const generateVideoEdit = provider.generateVideoEdit.bind(provider);
        const res = await editReceipts.run((onPending) => generateVideoEdit(p, shot, { ...clean, onPending }, emit, sourcePath, extraRefs));
        rel = res.rel;
        editDraft = res.draft;
      } catch (e) {
        await emit720pRetryOffer(id, p, shot, { inputs: editVideoInputs, providerId: provider.id, surface: "editVideoNode", nodeId, mayHaveBilled: editReceipts.submitted(), leftPending: editReceipts.rendering() });
        await emitWiredClipSizeHint(id, p, shot, { clips: editDownsample || genjutsuMode ? [] : editWiredClips, providerId: provider.id, leftPending: editReceipts.rendering() });
        throw e;
      }
      // Node-view generation: record on the node only — Frame Output
      // never changes until the user wires this node explicitly.
      completeVideoGeneration(shot, nodeId, rel, clean.prompt, clean.model, "node");
      setTakeJob(shot, rel, editReceipts.jobId());
      await markDraftTake(p, shot, rel, editDraft);
      emit(`Shot ${shot.number}: edited video ready.`, "done");
    })
  );

  /** Read a workspace-relative asset as an uploadable data URL (JPEG/PNG/WebP
   *  by extension), for feeding stored generations into image-input models. */
  function fileDataUrl(p: Production, rel: string): string | null {
    return absFileDataUrl(assetPath(p, rel));
  }

  /** A file on disk as a data URL, typed by its extension (null when it
   *  cannot be read). */
  function absFileDataUrl(abs: string): string | null {
    try {
      const buf = fs.readFileSync(abs);
      const ext = (path.extname(abs).slice(1).toLowerCase() || "jpg").replace("jpeg", "jpg");
      const mime =
        ext === "jpg" ? "image/jpeg"
        : ext === "webp" ? "image/webp"
        : ext === "gif" ? "image/gif"
        : ext === "mp4" ? "video/mp4"
        : ext === "webm" ? "video/webm"
        : ext === "mov" ? "video/quicktime"
        : ext === "m4v" ? "video/x-m4v"
        : "image/png";
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  }

  /** Resolve a node's `refIds` to uploadable references: saved references
   *  by id, plus direct generation wires (gen-ref sentinels resolve to the
   *  wired node's selected take — no saved reference involved; a video
   *  node's clip travels as a video, by its file type). `clipFiles` names,
   *  per take path, a file to upload in that take's place (a wired clip's
   *  720p working copy). `unsent` lists the direct wires that sent nothing
   *  (the node is gone, holds no take, or its file cannot be read), for the
   *  caller's activity line. `missing` names the saved references wired by
   *  id whose media can't be read (a video with no source frame refuses on
   *  them, `planVideoInputs`). Shared by the video-generate and video-edit
   *  submits. */
  function resolveGenRefIds(
    p: Production,
    shot: Parameters<typeof genRefTakePath>[0],
    refIds: unknown,
    clipFiles?: ReadonlyMap<string, string>
  ): { refs: { name: string; dataUrl: string }[]; unsent: string[]; missing: string[] } {
    const extraRefs: { name: string; dataUrl: string }[] = [];
    const unsent: string[] = [];
    const missing: string[] = [];
    if (!Array.isArray(refIds)) return { refs: extraRefs, unsent, missing };
    // Style-tagged references never upload, even when wired by id.
    const styleTagged = styleTaggedRefIds(p);
    const pool = [
      ...p.characters.map((c) => ({ id: c.id, name: c.name, data: refArtworkDataUrl(p, c) })),
      ...p.products.map((pr) => ({ id: pr.id, name: pr.name, data: refArtworkDataUrl(p, pr) })),
      ...(p.references ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        data: r.media ? (refMediaDataUrl(p, r) ?? refArtworkDataUrl(p, r)) : refArtworkDataUrl(p, r),
      })),
    ];
    for (const rid of refIds) {
      if (typeof rid === "string" && isVideoGenRef(rid)) {
        const genPath = genRefTakePath(shot, rid);
        const inPlace = genPath ? clipFiles?.get(genPath) : undefined;
        const dataUrl = inPlace ? absFileDataUrl(inPlace) : genPath ? fileDataUrl(p, genPath) : null;
        const name = genRefLabel(rid);
        if (!dataUrl) {
          if (!unsent.includes(name)) unsent.push(name);
        } else if (!extraRefs.some((e) => e.name === name && e.dataUrl === dataUrl)) {
          extraRefs.push({ name, dataUrl });
        }
        continue;
      }
      if (typeof rid === "string" && styleTagged.has(rid)) continue;
      const ref = pool.find((r) => r.id === rid && r.data);
      if (ref?.data) {
        extraRefs.push({ name: ref.name, dataUrl: ref.data });
      } else {
        const known = pool.find((r) => r.id === rid);
        if (known && !missing.includes(known.name)) missing.push(known.name);
      }
    }
    return { refs: extraRefs, unsent, missing };
  }

  /** The activity line for direct wires that sent nothing, or "" when every
   *  wire sent its take. */
  function unsentWiresLine(unsent: string[]): string {
    if (!unsent.length) return "";
    return `not sent, the wired node has no take to send: ${unsent.join(", ")}.`;
  }

  /** Resolve a generation-source descriptor (`GraphSource`) to the uploadable
   *  image it points at: the image node's selected frame, an edit node's
   *  selected edit, or a reference's artwork. Null when unset/unresolvable.
   *  Shared by the edit-image and camera-grid flows. */
  function resolveGraphSourceImage(
    p: Production,
    shot: ProductionShot,
    source: GraphSource | undefined | null
  ): { name: string; dataUrl: string } | null {
    if (source?.kind === "imagegen") {
      const src = shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path;
      const dataUrl = src ? fileDataUrl(p, src) : null;
      return dataUrl ? { name: "Image node frame", dataUrl } : null;
    }
    if (source?.kind === "editgen") {
      const sel = editNodeSelection(shot, source.nodeId);
      const dataUrl = sel?.path ? fileDataUrl(p, sel.path) : null;
      return dataUrl ? { name: "Edit node frame", dataUrl } : null;
    }
    if (source?.kind === "ref") {
      const ref = [
        ...p.characters.map((c) => ({ id: c.id, name: c.name, imagePath: c.imagePath, artwork: c.artwork })),
        ...p.products.map((pr) => ({ id: pr.id, name: pr.name, imagePath: pr.imagePath, artwork: pr.artwork })),
        ...(p.references ?? []).map((r) => ({ id: r.id, name: r.name, imagePath: r.imagePath, artwork: r.artwork })),
      ].find((r) => r.id === source.refId);
      const dataUrl = ref ? refArtworkDataUrl(p, ref) : undefined;
      return dataUrl ? { name: ref!.name, dataUrl } : null;
    }
    return null;
  }

  /** Submit one image generation from a source frame + references — the shared
   *  path the edit-image node and the camera-grid node both use, so their
   *  submissions are identical apart from the prompt. The source occupies
   *  reference 0, `@[name]` tags resolve from token 1, and extra references
   *  (the camera grid's wired sockets) follow. No aspect override — the edit
   *  node doesn't set one, so neither does this. Returns the finished bytes +
   *  the serving provider. */
  async function submitGraphImage(args: {
    p: Production;
    shot: ProductionShot;
    source: GraphSource | undefined | null;
    extraRefs?: { name: string; dataUrl: string }[];
    /** Which node submitted (tagged on the pending record so a reclaim
     *  lands back on this node). */
    pendingTarget: PendingImageTarget;
    prompt: string;
    frame?: (resolved: string) => string;
    modelId?: string;
    resolution?: string;
    params?: Record<string, string | number | boolean | string[]>;
    emit: (m: string, l?: "info" | "error" | "done") => void;
    describeSource: (sourceName: string) => string;
  }): Promise<{ buf: Buffer; providerId: string; jobId: string | undefined }> {
    const media = mediaFor(args.modelId);
    const gen = media.imageGenFn(args.p, args.modelId, args.resolution, (m) => args.emit(m, "info"));
    if (!gen) throw new Error(`${media.displayName} isn't connected (no image-generation tool found).`);
    const resolvedSource = resolveGraphSourceImage(args.p, args.shot, args.source);
    let dataUrl = resolvedSource?.dataUrl;
    const sourceName = resolvedSource?.name ?? `Shot ${args.shot.number} frame`;
    // Fall back to the shot's current frame (resolved through the shared
    // display) when the wired source didn't resolve to bytes.
    const fallbackFrame = resolveShotDisplay(args.shot);
    const fallbackRel = fallbackFrame.media === "still" ? fallbackFrame.path : fallbackFrame.stillPath;
    if (!dataUrl && fallbackRel) dataUrl = fileDataUrl(args.p, fallbackRel) ?? undefined;
    if (!dataUrl) throw new Error("No source image — wire a frame or reference in, or generate a frame first.");
    const { resolved, extras } = resolvePromptRefs(args.p, args.prompt, 1);
    const refs = [{ name: sourceName, dataUrl }, ...(args.extraRefs ?? []), ...extras];
    args.emit(args.describeSource(sourceName), "info");
    const receipts = generations.imageReceipts(args.p.meta.id, args.shot.id, { surface: "node", target: args.pendingTarget });
    const buf = await receipts.run((onPending) => gen(args.frame ? args.frame(resolved) : resolved, refs, args.shot, args.params, onPending));
    return { buf, providerId: media.id, jobId: receipts.jobId() };
  }

  /** Resolve an in-betweener keyframe source id to its display name + image
   *  data URL. A generation-node sentinel resolves to that node's selected
   *  generation (`@imagegen` → the image node's selected frame, `@editgen` →
   *  the edit node's selected edit); anything else is a reference id looked
   *  up in characters, products, and custom image references — only entries
   *  with artwork can be keyframes. Returns null when the source is
   *  unresolvable. */
  function tweenKeyframeArtwork(p: Production, shot: ProductionShot, sourceId: string): { name: string; dataUrl: string } | null {
    if (sourceId === TWEEN_KEY_IMGGEN) {
      const g = shot.graphImageGens?.[shot.graphImageGenIndex ?? 0];
      const dataUrl = g?.path ? fileDataUrl(p, g.path) : null;
      return dataUrl ? { name: "Image-gen frame", dataUrl } : null;
    }
    const editNodeId = parseEditNodeKeyframe(sourceId);
    if (editNodeId) {
      const g = editNodeSelection(shot, editNodeId);
      const dataUrl = g?.path ? fileDataUrl(p, g.path) : null;
      return dataUrl ? { name: "Edit frame", dataUrl } : null;
    }
    const pool = [
      ...p.characters.map((c) => ({ id: c.id, name: c.name, artwork: refArtworkDataUrl(p, c) })),
      ...p.products.map((pr) => ({ id: pr.id, name: pr.name, artwork: refArtworkDataUrl(p, pr) })),
      ...(p.references ?? []).map((r) => ({ id: r.id, name: r.name, artwork: refArtworkDataUrl(p, r) })),
    ];
    const ref = pool.find((r) => r.id === sourceId);
    return ref?.artwork ? { name: ref.name, dataUrl: ref.artwork } : null;
  }

  // Step 3 in-betweener node: generate one action block's clip — a start→end
  // keyframe interpolation driven by the block's action prompt. Blocks are
  // re-derived from the wired keyframes on every call so a stale renderer save
  // can't submit phantom blocks; prompts and history survive via the pair-key
  // match in deriveTweenBlocks. The clip lands on the block's history — it
  // joins the continuous output only through production:stitchTween.
  handle("production:generateTweenBlock", (_e, id: string, shotId: string, blockId: string, opts: { model?: string; resolution?: string; durationSec?: number; params?: Record<string, string | number | boolean | string[]> }) =>
    runVideoJob(id, "generating an in-between", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      syncTweenBlocks(p, shot);
      const block = (shot.graphTweenBlocks ?? []).find((b) => b.id === blockId);
      if (!block) throw new Error("Action block not found — reconnect the keyframes and try again.");
      const prompt = block.prompt.trim();
      if (!prompt) throw new Error("Describe the action first (e.g. \"she turns toward the window, coat trailing\").");
      const start = tweenKeyframeArtwork(p, shot, block.startRefId);
      const end = tweenKeyframeArtwork(p, shot, block.endRefId);
      if (!start || !end) {
        const missing = !start && !end ? "start and end frames" : !start ? "start frame" : "end frame";
        throw new Error(`Block ${block.id}: missing ${missing} — pick references with artwork or generate a frame first. Nothing was submitted.`);
      }
      const clean: VideoGenOptions = {
        model: await modelOrDefault("tween", opts?.model),
        resolution: typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : "1080p",
        durationSec: tweenClampGap(Number(opts?.durationSec) > 0 ? Number(opts.durationSec) : block.durationSec),
        prompt,
        ...(opts?.params && typeof opts.params === "object" ? { params: opts.params } : {}),
        // In-betweener: ALWAYS start/end frame mode (the frameRefs pair
        // below) — never the reference arrays the generation surfaces use.
        refsOnly: false,
      };
      emit(`Shot ${shot.number}: in-betweening ${start.name} → ${end.name} (${clean.durationSec}s)${clean.model !== "auto" ? ` via ${clean.model}` : ""}…`);
      clean.prompt = withNoMusicInstruction(clean.prompt);
      // A job that outlives its wait is tagged so a later fetch stores the
      // clip back on its action block.
      const tweenReceipts = generations.videoReceipts(id, shotId, { kind: "tween", blockId });
      const tweenRes = await tweenReceipts.run((onPending) => mediaFor(clean.model).generateVideoClip(p, shot, { ...clean, onPending }, emit, undefined, [], { start, end }));
      const rel = tweenRes.rel;
      recordTweenBlockGen(block, rel, prompt, clean.model);
      setTakeJob(shot, rel, tweenReceipts.jobId());
      await markDraftTake(p, shot, rel, tweenRes.draft);
      emit(`Shot ${shot.number}: in-between ready — pick it in the block's dropdown to preview.`, "done");
    })
  );

  // Step 3 in-betweener node: stitch every action block's selected clip (in
  // timeline order) into one continuous clip for the frame output node and the
  // animatic. The concat demuxer with `-c copy` is lossless (no recompression)
  // when all block clips share a codec; when they differ the copy fails and we
  // fall back to a re-encoded preview stitch — flagged on
  // `graphTweenReencoded` — while the assembly package (Step 5) always lays
  // the ORIGINAL per-block clips back-to-back instead (see assemblyPlan).
  handle("production:stitchTween", (_e, id: string, shotId: string) =>
    runProductionJob(id, "stitching the in-between", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      syncTweenBlocks(p, shot);
      const blocks = shot.graphTweenBlocks ?? [];
      if (!blocks.length) throw new Error("Wire at least two keyframes into the in-betweener first.");
      const clips = tweenSelectedClips(blocks);
      if (clips.length < blocks.length) {
        const missing = blocks.filter((b) => !clips.some((c) => c.blockId === b.id)).map((b) => b.id).join(", ");
        throw new Error(`Generate every action block first — still missing: ${missing}.`);
      }
      const absPaths = clips.map((c) => assetPath(p, c.path));
      for (const [i, abs] of absPaths.entries()) {
        if (!fs.existsSync(abs)) throw new Error(`Block ${clips[i].blockId}: clip file is gone — regenerate it.`);
      }
      const bin = await resolveFfmpeg();
      if (!bin) throw new Error("No ffmpeg found — install it or keep previewing the per-block clips.");
      const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      const rel = shotVideoRelPath(p, shot, "mp4", "tween");
      const absOut = assetPath(p, rel);
      fs.mkdirSync(assetPath(p, shotVideoDir(p, shot)), { recursive: true });
      const listPath = path.join(os.tmpdir(), `cascade-tween-${tag}.txt`);
      fs.writeFileSync(listPath, buildTweenConcatList(absPaths));
      try {
        try {
          await runFfmpeg(bin, ["-hide_banner", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", absOut], (m) => emit(m, "info"));
          shot.graphTweenReencoded = undefined;
          emit(`Shot ${shot.number}: stitched ${clips.length} blocks losslessly (no recompression).`, "info");
        } catch {
          emit("Block codecs differ — re-encoding the preview stitch (the assembly package still uses the original clips).", "info");
          await runFfmpeg(bin, ["-hide_banner", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", absOut], (m) => emit(m, "info"));
          shot.graphTweenReencoded = true;
        }
      } finally {
        try { fs.unlinkSync(listPath); } catch { /* temp file already gone */ }
      }
      if (shot.graphTweenOutput && shot.graphTweenOutput !== rel) {
        mediaFiles.trashFile(p, shot.graphTweenOutput, undoTrashDir(p));
      }
      shot.graphTweenOutput = rel;
      mediaFiles.register(p, rel, "video", "generated");
      queueVideoFilePostProcess(assetPath(p, rel));
      emit(`Shot ${shot.number}: continuous shot ready.`, "done");
    })
  );

  // Step 3 in-betweener node: undo a stitch — drop the continuous clip and,
  // when the tween feeds the output, unbind the feed. The per-block clips and
  // the timeline stay intact, so the user can view/edit and re-stitch.
  handle("production:unstitchTween", (_e, id: string, shotId: string): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    const { changed, outputRel } = unstitchTween(shot);
    if (!changed) throw new Error("This shot isn't stitched — nothing to revert.");
    if (outputRel) {
      mediaFiles.trashFile(p, outputRel, undoTrashDir(p));
    }
    productions.saveProduction(p);
    productionEmit(id, `Shot ${shot.number}: stitch undone — back to the individual block clips.`, "done");
    return p;
  });

  // Step 3 node graph: AI-edit one image for a specific edit-image node. The
  // source image is that node's source pipe — a parent edit node's selection,
  // the image node's selection, or a reference's artwork — falling back to the
  // shot's current frame. A node-graph edit is an explicit user action on this
  // node, so its fresh take binds as the storyboard frame at once (like
  // selectBoardFrame) instead of waiting for a manual pipe.
  handle("production:generateEditNode", (_e, id: string, shotId: string, opts: { nodeId?: string; prompt?: string; model?: string; resolution?: string; params?: Record<string, string | number | boolean | string[]> }) =>
    runProductionStep(id, 3, "editing an image (node graph)", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const node = getEditNode(shot, opts?.nodeId);
      if (!node) throw new Error("Edit-image node not found — drag one onto the canvas first.");
      const text = typeof opts?.prompt === "string" ? opts.prompt.trim() : "";
      if (!text) throw new Error('Describe the edit first (e.g. "make it night, add rain").');
      const modelId = namesModel(opts?.model) ? opts.model.trim() : await defaultModelFor("edit");
      const resolution = typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : undefined;
      // Source: the node's own pipe (parent edit / image node / reference),
      // then the shot's current frame. The submission is the shared
      // `submitGraphImage` path (identical to the camera-grid node).
      const { buf: png, jobId } = await submitGraphImage({
        p, shot, source: node.source, prompt: text,
        frame: (resolved) => buildEditGenPrompt(resolved, settings.getPromptTemplates().editImage),
        modelId, resolution, params: opts?.params, emit,
        describeSource: (sourceName) => `Shot ${shot.number}: editing ${sourceName}${modelId ? ` via ${modelId}` : ""}…`,
        pendingTarget: { kind: "editgen", nodeId: node.id },
      });
      const { jpegRel } = writeBoardFrame(p, shot, png, "png");
      node.prompt = text;
      // Node-view generation: record on the node only — Frame Output
      // never changes until the user wires this node explicitly.
      completeEditGeneration(shot, node.id, jpegRel, text, modelId ?? "auto", "node");
      setTakeJob(shot, jpegRel, jobId);
      emit(`Shot ${shot.number}: node edit ready.`, "done");
    }, { needsApiKey: false })
  );

  // Step 3 node graph: upscale the upscale node's source image (its source
  // pipe, falling back to the shot's current frame) through an upscale-capable
  // model. An explicit upscale binds its fresh take as the storyboard frame at
  // once (like selectBoardFrame) instead of waiting for a manual pipe.
  handle("production:generateUpscaleNode", (_e, id: string, shotId: string, opts: { model?: string; resolution?: string; params?: Record<string, string | number | boolean | string[]> }) =>
    runProductionStep(id, 3, "upscaling an image (node graph)", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const node = shot.graphUpscale;
      if (!node) throw new Error("Upscale node not found — drag one onto the canvas first.");
      const modelId = namesModel(opts?.model) ? opts.model.trim() : await defaultModelFor("upscale");
      const resolution = typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : undefined;
      // No prompt: upscalers reject `--prompt` and the node has no prompt UI.
      const { buf: png, providerId, jobId } = await submitGraphImage({
        p, shot, source: node.source, prompt: "",
        modelId, resolution, params: opts?.params, emit, pendingTarget: { kind: "upscale" },
        describeSource: (sourceName) => `Shot ${shot.number}: upscaling ${sourceName}${modelId ? ` via ${modelId}` : ""}…`,
      });
      const { jpegRel } = writeBoardFrame(p, shot, png, "png");
      completeUpscaleGeneration(shot, jpegRel, modelId ?? "auto", "node");
      setTakeJob(shot, jpegRel, jobId);
      shot.graphUpscale = { ...(shot.graphUpscale ?? {}), generation: { provider: providerId, model: modelId ?? "auto" } };
      emit(`Shot ${shot.number}: upscaled frame ready.`, "done");
    }, { needsApiKey: false })
  );

  // Step 3 node graph: make a generation node's selected output the shot's
  // primary output — artwork for frames, videoPath for clips.
  handle("production:applyGraphOutput", (_e, id: string, shotId: string, opts: { kind?: string; path?: string }): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    const rel = typeof opts?.path === "string" ? opts.path.trim() : "";
    if (!rel) throw new Error("No output selected — generate something first.");
    if (opts?.kind === "video") {
      // The clip must be a stored video take (the pipe names the node; the
      // display resolves it) — never an arbitrary path.
      const gen = findGeneration(shot, rel);
      if (!gen || gen.kind !== "video") throw new Error("That clip isn't a stored video generation — nothing to apply.");
      if (shot.graphOutputSource !== "videogen") setShotSelectedOutput(shot, { kind: "videogen", nodeId: gen.nodeId });
    } else selectBoardFrame(shot, rel);
    productions.saveProduction(p);
    productionEmit(id, `Shot ${shot.number}: node output applied (${opts?.kind === "video" ? "video" : "frame"}).`);
    return p;
  });

  /** Decode a `data:<mime>;base64,<payload>` URL into raw bytes. */
  function dataUrlToBuffer(dataUrl: string): Buffer | null {
    const bytes = dataUrlToBytes(dataUrl);
    return bytes ? Buffer.from(bytes) : null;
  }

  // Step 3 node graph: apply a reference piped into the frame output as the
  // shot's primary output. Image refs (inline data-URL artwork) are written to
  // the boards dir like any other frame; video refs become the shot's videoPath.
  handle("production:applyGraphRefOutput", (_e, id: string, shotId: string, refId: string): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    const ref = resolveOutputRef(p, refId);
    if (!ref) throw new Error("Reference not found.");
    const jpegRel = applyRefToOutput(p, shot, ref);
    productions.saveProduction(p);
    productionEmit(id, jpegRel ? `Shot ${shot.number}: reference image applied to the output.` : `Shot ${shot.number}: reference video applied to the output.`, "done");
    return p;
  });


  handle("production:removeVideo", (_e, id: string, shotId: string): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    if (shot.videoPath) {
      mediaFiles.trashFile(p, shot.videoPath, undoTrashDir(p));
      // The file is gone — no mirror may keep pointing at it. When the video
      // fed the output, unbind through the write-through so the storyboard
      // falls back to the still (the take history keeps the entry for
      // re-fetch/recover).
      delete shot.videoPath;
      if (shot.graphOutputSource === "videogen" || shot.graphOutputSource === "tween" || shot.graphOutputSource === "editvideo") {
        setShotSelectedOutput(shot, { kind: "unpipe" });
      }
      productions.saveProduction(p);
      productionEmit(id, `Shot ${shot.number}: video removed.`);
    }
    return p;
  });

  // Step 3: select a shot's output take through the ONE write-through — the
  // storyboard's Make Primary (by stored path) and the canvas's take
  // select/cycle (by node kind + index) share this command, so both surfaces
  // always resolve the same selected output. Main validates, applies the
  // selection via `setShotSelectedOutput` (the only writer of the artwork/
  // videoPath mirrors), and returns the updated production.
  handle("production:selectGraphTake", (_e, id: string, shotId: string, req: SelectGraphTakeRequest): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    if ("path" in req) {
      selectBoardFrame(shot, req.path);
    } else if (req.kind === "unpipe") {
      // The canvas's unpipeOutput clears the whole output binding: pipe ids
      // and BOTH mirrors (the storyboard goes blank regardless of which kind
      // was piped).
      shot.graphOutputVideoNodeId = undefined;
      shot.graphOutputEditNodeId = undefined;
      setShotSelectedOutput(shot, { kind: "unpipe" });
      shot.artwork = undefined;
      shot.videoPath = undefined;
    } else {
      const checkIndex = (gens: GraphGenItem[] | undefined): void => {
        if (req.index >= (gens ?? []).length) throw new Error("That take no longer exists.");
      };
      switch (req.kind) {
        case "imagegen": {
          checkIndex(shot.graphImageGens);
          shot.graphImageGenIndex = req.index;
          // Re-derive the mirrors only when this node feeds the output — a
          // selection on an unbound node moves the index alone.
          if (shot.graphOutputSource === "imagegen") setShotSelectedOutput(shot, { kind: "imagegen" });
          break;
        }
        case "editgen": {
          const node = getEditNode(shot, req.nodeId);
          if (!node) throw new Error("That edit node no longer exists.");
          checkIndex(node.gens);
          node.genIndex = req.index;
          if (shot.graphOutputSource === "editgen" && shot.graphOutputEditNodeId === node.id) {
            setShotSelectedOutput(shot, { kind: "editgen", nodeId: node.id });
          }
          break;
        }
        case "upscale": {
          if (!shot.graphUpscale) throw new Error("The upscale node no longer exists.");
          checkIndex(shot.graphUpscale.gens);
          shot.graphUpscale.genIndex = req.index;
          if (shot.graphOutputSource === "upscale") setShotSelectedOutput(shot, { kind: "upscale" });
          break;
        }
        case "videogen": {
          const node = getVideoNode(shot, req.nodeId);
          if (!node) throw new Error("That video node no longer exists.");
          checkIndex(node.gens);
          node.genIndex = req.index;
          const boundId = shot.graphOutputVideoNodeId ?? "vid0";
          if (shot.graphOutputSource === "videogen" && boundId === node.id) {
            setShotSelectedOutput(shot, { kind: "videogen", nodeId: node.id });
          }
          break;
        }
      }
    }
    // The stored graph wire follows the selection, whichever surface moved it.
    syncShotGraphOutput(shot);
    productions.saveProduction(p);
    return p;
  });

  // The main job ledger's current state for one production. A renderer calls
  // this on open (and after a reload), then listens to `production:jobsChanged`
  // — the ledger is authoritative, so a window opened mid-generation shows the
  // live job immediately instead of guessing from its own local state.
  handle("production:jobsSnapshot", (_e, productionId: string): JobSnapshot => {
    return jobLedger.snapshot(typeof productionId === "string" ? productionId : undefined);
  });

  const jobIdArg = (v: unknown): string => {
    if (typeof v !== "string" || !v || v.length > 200) throw new Error("Invalid job id.");
    return v;
  };
  handle("production:jobsCancel", (_e, jobId: string): boolean => jobLedger.cancel(jobIdArg(jobId)));
  handle("production:jobsDismiss", (_e, jobId: string): void => { jobLedger.dismiss(jobIdArg(jobId)); });
  // Retry replays the recorded channel + settings through the same wrapped
  // door as a fresh call (new ledger job). Replayed args come from disk, so
  // they are re-validated like a fresh IPC call. The new job is recorded
  // BEFORE the old record is dropped, so a failure can never lose the job.
  handle("production:jobsRetry", (_e, jobId: string): void => {
    const old = jobLedger.get(jobIdArg(jobId));
    if (!old || isActiveJobState(old.state)) throw new Error("This job can't be retried.");
    // Image Suite keeps a job's outcome on its History entry. A job whose picture is in History, or that the
    // provider accepted, is never sent again: the row goes, and a picture still at the provider is fetched (its
    // entry is made again from the job's own record when its receipt was never written).
    if (old.channel === "suite:generate") {
      const entry = suiteJobEntry(old);
      if (entry && suiteEntryState(entry) !== "failed") {
        // The row is the receipt's only copy on disk while History cannot be written with it: it stays until then.
        if (!suiteGenerations.isUnsaved(old.productionId, entry.id)) jobLedger.dismiss(old.id);
        if (entry.pending) {
          productionEmit(old.productionId, "Image Suite: the provider already has this job. Its picture is fetched; the job is not sent, or paid for, again.");
          void suiteGenerations.recheck(old.productionId, entry.id).catch(() => { /* the collector asks again */ });
        }
        return;
      }
      const entryId = entry?.id ?? suiteJobEntryId(old);
      const refusal = entryId ? suiteGenerations.refusal(old.productionId, entryId) : null;
      if (refusal) throw new Error(refusal);
      // What is left is a job that was never accepted, or one the provider itself called failed (its entry says
      // so): sending it again is what Retry is for.
    } else if (old.taskId && old.state === "interrupted") {
      throw new Error("This job was already accepted by the provider and may still finish there. Check the shot for a pending result (recheck) instead of retrying, to avoid paying twice.");
    }
    // A wait that ran out ends the queue job as failed, but the provider has
    // the job and is still making it: sending it again is paying again.
    if (old.taskId && generationLog.byJobId(old.productionId, old.taskId)?.state === "rendering") {
      throw new Error("The provider accepted this job and is still rendering it. Fetch it instead of sending it again, to avoid paying twice.");
    }
    const channel = old.channel;
    const fn = channel ? ipcListeners.get(channel) : undefined;
    const args = [old.productionId, ...(Array.isArray(old.settings) ? old.settings : [])];
    if (!channel || !fn || !jobForChannel(channel, args)) throw new Error("This job can't be retried: its original request wasn't recorded.");
    validateIpcArgs(channel, args);
    if (GENERATION_CHANNELS.has(channel) && typeof args[1] === "string") {
      const gs = productions.loadProduction(args[0] as string)?.scenes.flatMap((s) => s.shots).find((s) => s.id === args[1]);
      const nid = channel === "production:generateTweenBlock" ? undefined : (args[2] as { nodeId?: string } | undefined)?.nodeId;
      if (gs && generationBlocked(gs.graphLayout, channel, nid)) throw new Error("This node is in a deactivated group - reactivate the group to generate.");
    }
    void runWithJobLedger(jobLedger, channel, args, () => fn(undefined as never, ...args)).catch(() => { /* recorded as failed */ });
    jobLedger.dismiss(old.id);
  });
  // Step 3: persist one shot's canvas state through the ONE layout write-
  // through. The merge is per-key (positions/sizes/collapsed fold node by
  // node; deletions are explicit), so two windows moving different nodes fold
  // together instead of last-write-wins on the whole layout object — and a
  // stale whole-document save carrying an older layout can't wholesale
  // replace the fresher one.
  handle("production:updateGraphLayout", (_e, id: string, shotId: string, patch: GraphLayoutPatch, meta?: HistoryCommitMeta): Production => {
    setNextHistoryMeta(id, meta);
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    shot.graphLayout = productions.mergeGraphLayoutPatch(shot.graphLayout, patch);
    productions.saveProduction(p);
    return p;
  });
  // Narrow graph-field edit for one shot: the patch is applied onto the
  // freshest document (never a renderer whole-project snapshot), with only
  // allow-listed renderer-owned fields taken and per-node generation
  // history kept main-owned by the shared merge. This replaces the old
  // saveGraphShotFields whole-project save for node moves of field data,
  // parameter edits, and pipe/selection changes.
  handle("production:updateGraphShotFields", (_e, id: string, shotId: string, patch: Partial<ProductionShot>, meta?: HistoryCommitMeta): Production => {
    setNextHistoryMeta(id, meta);
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    for (const scene of p.scenes) {
      const idx = scene.shots.findIndex((s) => s.id === shotId);
      if (idx >= 0) {
        scene.shots[idx] = productions.applyGraphShotPatch(scene.shots[idx], patch ?? {});
        productions.saveProduction(p);
        return p;
      }
    }
    throw new Error("Shot not found.");
  });

  // Per-model video options for the generation modal/node: read the model's
  // live form schema and pull out the resolution / duration choices it
  // actually accepts. Mode-aware — image-to-video and text-to-video forms
  // declare different option sets, so the caller says which one it needs.
  // Cached per model+mode (warmed when the OpenArt models are listed) so
  // repeated lookups are instant. Null when the form can't be read — the
  // caller falls back to a generic set.
  handle("production:videoModelOptions", async (_e, modelId: string, withImage?: boolean): Promise<VideoModelOptions | null> => {
    return mediaFor(String(modelId ?? "")).videoModelOptions(String(modelId ?? ""), withImage === true);
  });

  handle("production:imageModelOptions", async (_e, modelId: string): Promise<ImageModelOptions | null> => {
    return mediaFor(String(modelId ?? "")).imageModelOptions(String(modelId ?? ""));
  });

  // Live per-config credit quote (Higgsfield CLI `generate cost` preflight).
  // Providers without a cost surface resolve null with zero spawns; every
  // failure is swallowed to null — the quote is advisory and never blocks
  // submit.
  handle("production:generationCost", async (_e, req: GenerationCostRequest): Promise<number | null> => {
    try {
      const model = String(req?.model ?? "");
      // An edit on Auto length is priced at its source clip's length, which
      // main measures the way the submit does. A window's own figure is not used.
      const from = req?.autoLengthSource;
      const sourceProd = from && !(Number(req.durationSec) > 0) ? productions.loadProduction(String(from.productionId ?? "")) : null;
      const sourceSec = sourceProd && from ? await clipLengthSec(sourceProd, String(from.path ?? "")) : null;
      const { autoLengthSource: _from, sourceDurationSec: _fromWindow, ...rest } = req ?? ({} as GenerationCostRequest);
      return (await mediaFor(model).getGenerationCost?.({ ...rest, ...(sourceSec ? { sourceDurationSec: sourceSec } : {}) })) ?? null;
    } catch {
      return null;
    }
  });

  // Full normalized option schema for a model (live `model get` detail).
  // Optional provider capability — providers without a schema surface
  // resolve null and the renderer falls back to the ladder channels above.
  handle("production:modelOptions", async (_e, modelId: string): Promise<CliModelSchema | null> => {
    const id = String(modelId ?? "");
    const schema = (await mediaFor(id).modelOptions?.(id)) ?? null;
    // Apply the dev Model Customizer's per-parameter placements so every
    // options form follows the user (dedicated/media fields are locked).
    return schema ? applyOptionExposure(schema, id, settings.getModelOptionExposure()) : null;
  });

  // Dev Model Customizer: probe one provider's catalog (read-only). Returns
  // the namespaced choices plus the user's hidden/kind/end-frame state; each
  // model's option schema is fetched lazily by `modelCustomizer:probeOptions`.
  handle("modelCustomizer:probeModels", async (_e, providerId: string): Promise<ModelProbeResult> => {
    const id = resolveProviderId(providerId);
    const provider = providers[id];
    const base: ModelProbeResult = {
      provider: id,
      displayName: PROVIDER_META[id].displayName,
      available: false,
      models: [],
    };
    try {
      base.available = provider.isAvailable();
    } catch {
      base.available = false;
    }
    if (!base.available) {
      base.error = `${PROVIDER_META[id].displayName} isn't available (not connected / not installed).`;
      return base;
    }
    try {
      const overrides = settings.getModelKindOverrides();
      const choices = applyKindOverrides(await provider.listModelChoices(), overrides);
      const hidden = new Set(settings.getHiddenMediaModels());
      const sorted = sortByModelOrder(choices, settings.getMediaModelOrder(), (c) => c.id);
      base.models = sorted.map((choice) => ({
        choice,
        hidden: hidden.has(choice.id),
        kindOverride: overrides[choice.id],
      }));
    } catch (e) {
      base.error = String(e).replace(/^Error:\s*/, "");
    }
    return base;
  });

  handle("modelCustomizer:probeOptions", async (_e, providerId: string, modelId: string): Promise<CliModelSchema | null> => {
    const id = resolveProviderId(providerId);
    const provider = providers[id];
    return (await provider.modelOptions?.(String(modelId ?? ""))) ?? null;
  });

  handle("modelCustomizer:refresh", async (_e, providerId?: string) => {
    if (providerId) {
      providers[resolveProviderId(providerId)].refreshProbes?.();
    } else {
      for (const pid of PROVIDER_IDS) providers[pid].refreshProbes?.();
    }
    // A user-clicked Refresh re-runs discovery itself (not just cache
    // invalidation), so the status the user reads next is the fresh truth
    // even when no picker happens to refetch. Failures stay in the
    // provider's discovery state where Settings shows them.
    const refreshedIds = providerId ? [resolveProviderId(providerId)] : PROVIDER_IDS;
    for (const pid of refreshedIds) {
      const p = providers[pid];
      if (!p.modelDiscovery) continue;
      try {
        await p.listModelChoices();
      } catch (e) {
        console.warn(`[media] ${pid} model discovery failed on refresh: ${String(e)}`);
      }
    }
    // Tell EVERY window to reload its model lists: the renderer's DOM
    // event only reaches the window that clicked Refresh, so a detached
    // canvas window would keep serving the pre-refresh catalog (newly
    // listed models invisible there) until it remounted.
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.webContents.send("media:modelsChanged");
      } catch { /* a destroyed window must not break the broadcast */ }
    }
  });

  // Higgsfield credit value ($/credit) for the Expenses total. Saving
  // re-prices history so the total follows the rate (credit rows keep their
  // credits — the rate is recomputable, like the $ rules).
  handle("modelCustomizer:getCreditRate", async (): Promise<number | null> => settings.getHiggsfieldCreditUsd());
  handle("modelCustomizer:setCreditRate", async (_e, v: number | null): Promise<number | null> => {
    const rate = settings.setHiggsfieldCreditUsd(v);
    ledger.repriceAll(rate);
    return rate;
  });

  // Step 3 in-betweener: which video models accept a dedicated end-frame
  // slot. The live probe is unioned with the models the user explicitly
  // assigned to the in-betweener surface (that assignment IS their capability
  // declaration). Hidden models and models classified as image are excluded.
  handle("production:videoEndFrameModels", (): Promise<string[]> => modelLists.endFrameModelIds(media()));

  // Step 3 edit-video node: which video models accept a video input. Empty
  // for providers with no video-edit path (the node then offers nothing).
  handle("production:videoEditModels", (): Promise<string[]> => modelLists.videoEditModelIds(media()));

  // Upscale node + Image Suite Upscale mode: which image models upscale an
  // existing image (the provider's probe and the models the user assigned to
  // the `image:upscale` surface; see ./default-models.ts).
  handle("production:imageUpscaleModels", (): Promise<string[]> => modelLists.upscaleModelIds(media()));

  // Step 3 per-frame edit (classic storyboard view): appends a new edit-image
  // node to the shot's graph, chained from whatever currently feeds the output
  // (the previous edit node, the image node, or a reference), then pipes the
  // result to the output — so the node view shows the full daisy chain
  // afterwards. The previous frame moves into the shot's history (arrows).
  handle("production:editBoard", (_e, id: string, shotId: string, model: string, prompt: string, params?: Record<string, string | number | boolean | string[]>, resolution?: string) =>
    runProductionStep(id, 3, "editing one board", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const text = typeof prompt === "string" ? prompt.trim() : "";
      if (!text) throw new Error('Describe the edit first (e.g. "make it night, add rain").');
      const modelId = namesModel(model) ? model.trim() : await defaultModelFor("edit");
      const resolutionOverride = typeof resolution === "string" && resolution.trim() ? resolution.trim() : undefined;
      // Schema-driven model options from the classic dialog (variant, seed,
      // …). Sanitized to scalars — the provider ignores unknown keys for the
      // active model, so a stale pick never leaks into another model's submit.
      const editParams = sanitizeGenParams(params) as GenParams | undefined;
      const editMedia = mediaFor(modelId);
      const gen = editMedia.imageGenFn(p, modelId, resolutionOverride, (m) => emit(m, "info"));
      if (!gen) throw new Error(`${editMedia.displayName} MCP isn't connected (no image-generation tool found), so frames can't be edited in-app.`);
      // Create the node up front so the generation rides the same pipe the node
      // view will show: chained from the output edit node / image node / ref.
      // The dialog's picks go on it now: it is stored with the receipt.
      const node = newClassicEditNode(shot, text, modelId ?? "auto", editParams, resolutionOverride);
      const resolvedSource = resolveGraphSourceImage(p, shot, node.source);
      let dataUrl = resolvedSource?.dataUrl;
      const sourceName = resolvedSource?.name ?? `Shot ${shot.number} frame`;
      const editFallback = resolveShotDisplay(shot);
      const editFallbackRel = editFallback.media === "still" ? editFallback.path : editFallback.stillPath;
      if (!dataUrl && editFallbackRel) {
        dataUrl = fileDataUrl(p, editFallbackRel) ?? undefined;
      }
      if (!dataUrl) throw new Error("Generate or import a frame for this shot first - there's nothing to edit.");
      emit(`Shot ${shot.number}: editing ${sourceName}${modelId ? ` via ${modelId}` : ""}...`);
      // Resolve @[name] tags in the edit text against the production's artwork
      // so the cited references are uploaded alongside the frame. The frame
      // occupies @image1 (token 0), so tags start at 1.
      const { resolved: editText, extras } = resolvePromptRefs(p, text, 1);
      // A classic edit that outlives its wait is fetched onto the edit node
      // made above, and becomes the output, as it would have on completion.
      // The node is stored when the job is accepted, so a fetch after a quit
      // mid-wait finds it.
      const editReceipts = generations.imageReceipts(
        id, shot.id,
        { surface: "classic", target: { kind: "editgen", nodeId: node.id } },
        (s) => ensureEditNode(s, node)
      );
      const png = await editReceipts.run((onPending) =>
        gen(
          buildEditGenPrompt(editText, settings.getPromptTemplates().editImage),
          [{ name: sourceName, dataUrl }, ...extras],
          shot,
          editParams,
          onPending
        )
      );
      const { jpegRel } = writeBoardFrame(p, shot, png, "png");
      recordBoardEdit(shot, jpegRel, text, modelId ?? "auto", node, editParams, resolutionOverride);
      setTakeJob(shot, jpegRel, editReceipts.jobId());
      productionEmit(id, `Shot ${shot.number}: frame edited.`);
    }, { needsApiKey: false })
  );

  // Step 4: animatic timing (one bounded LLM call).
  handle("production:planAnimatic", (_e, id: string) =>
    runProductionStep(id, 4, "animatic timing", async (p, emit) => {
      await planAnimatic(p, settings.getApiKey()!, settings.getModel(), emit, settings.getBaseUrl());
    })
  );

  // Step 4: pick an audio file for the timeline. Copies it into the
  // production's audio/ folder and returns its relative path + probed
  // duration; the renderer places it as an ordinary audio-track clip
  // (all audio lives on tracks — no separate VO/music slots).
  handle("production:importTimelineAudio", async (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const res = await dialog.showOpenDialog(win!, {
      title: "Choose an audio file",
      properties: ["openFile"],
      filters: [
        { name: "Audio", extensions: ["mp3", "wav", "m4a", "aac", "ogg", "flac"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const src = res.filePaths[0];
    const ext = (path.extname(src).slice(1).toLowerCase() || "mp3").replace("mpeg", "mp3");
    if (!["mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(ext)) {
      throw new Error(`Unsupported audio format: .${ext}`);
    }
    const dir = "audio";
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    let rel = `${dir}/${path.basename(src)}`;
    if (fs.existsSync(assetPath(p, rel))) {
      const parsed = path.parse(path.basename(src));
      let i = 2;
      while (fs.existsSync(assetPath(p, `${dir}/${parsed.name} (${i})${parsed.ext}`))) i++;
      rel = `${dir}/${parsed.name} (${i})${parsed.ext}`;
    }
    // Validate the destination once, before the copy, and reuse it. Re-checking
    // the just-written copy races sync clients: a file copied out of Dropbox
    // into a Dropbox folder answers lstat with EPERM for ~10ms while Dropbox
    // converts it, which failed the import after the file had landed.
    const abs = assetPath(p, rel);
    fs.copyFileSync(src, abs);
    const ffBin = await resolveFfmpeg();
    const probed = ffBin ? await probeMedia(ffBin, abs).catch(() => null) : null;
    productionEmit(id, `Imported audio -> ${rel}.`);
    return { rel, name: path.basename(src), durationSec: probed?.durationSec ?? null };
  });

  // Step 3 node graph: save a dropped video/audio file into the production's
  // referencesDir (on disk — media never rides the JSON as a data URL).
  // Preserves the original filename; collision-handled like the music import.
  handle("production:addReferenceMedia", (_e, id: string, fileName: string, mime: string, bytes: ArrayBuffer) => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const kind = mime.startsWith("video/") ? "video" as const : mime.startsWith("audio/") ? "audio" as const : null;
    if (!kind) throw new Error(`Unsupported reference media type: ${mime || "unknown"}`);
    // The renderer-supplied MIME only picks the kind — the extension must
    // agree, so an arbitrary file can't be written into referencesDir
    // under a media mime, and an empty payload never lands as a 0-byte ref.
    const ext = path.extname(String(fileName ?? "")).slice(1).toLowerCase();
    const okExt = kind === "video" ? /^(mp4|m4v|mov|webm|mkv|avi)$/ : /^(mp3|wav|m4a|aac|ogg|flac)$/;
    if (!okExt.test(ext)) throw new Error(`Unsupported ${kind} file ".${ext || "?"}" — expected ${kind === "video" ? "mp4/mov/webm/mkv/avi" : "mp3/wav/m4a/aac/ogg/flac"}.`);
    if (!bytes || !(bytes instanceof ArrayBuffer) || bytes.byteLength === 0) throw new Error("The media file is empty.");
    const base = path.basename(String(fileName || "clip")).trim() || "clip";
    const parsed = path.parse(base);
    const dir = p.assets.referencesDir;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    let rel = `${dir}/${base}`;
    let i = 2;
    while (fs.existsSync(assetPath(p, rel))) {
      rel = `${dir}/${parsed.name} (${i})${parsed.ext}`;
      i++;
    }
    fs.writeFileSync(assetPath(p, rel), Buffer.from(bytes));
    productionEmit(id, `Added ${kind} reference → ${rel}.`);
    return { path: rel, kind };
  });

  // Oversize drop/paste imports: shrink a renderer-supplied image data URL
  // to a JPEG at or under the import limit. The renderer shows the convert
  // popup first; the source file on disk is never touched.
  handle("production:downsampleImage", (_e, dataUrl: string): string => {
    const buf = imageDataUrlToBuffer(dataUrl);
    const jpeg = shrinkImageToJpeg(buf, { decode: (b) => nativeImage.createFromBuffer(b) });
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  });

  // Step 2/3: save a reference image (inline data URL) into the production's
  // referencesDir on disk and return its workspace-relative path. Image
  // references stop riding the JSON as data URLs; the file keeps the original
  // extension (derived from the MIME) and is collision-handled like media.
  handle("production:addReferenceImage", (_e, id: string, fileName: string, dataUrl: string): { path: string } | null => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) throw new Error("Not a data-URL image.");
    const comma = dataUrl.indexOf(",");
    if (comma === -1) throw new Error("Not a data-URL image.");
    const mime = dataUrl.slice(5, comma).split(";")[0];
    if (!mime.startsWith("image/")) throw new Error("Not an image — videos and audio are added as media references instead.");
    const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "png";
    let buf: Buffer;
    try { buf = Buffer.from(dataUrl.slice(comma + 1), "base64"); } catch { throw new Error("Couldn't decode the image."); }
    if (!buf.length) throw new Error("The image is empty.");
    const base = path.basename(String(fileName ?? "reference")).replace(/\.[^.]+$/, "").trim() || "reference";
    const dir = p.assets.referencesDir;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    let rel = `${dir}/${base}.${ext}`;
    let i = 2;
    while (fs.existsSync(assetPath(p, rel))) {
      rel = `${dir}/${base} (${i}).${ext}`;
      i++;
    }
    fs.writeFileSync(assetPath(p, rel), buf);
    productionEmit(id, `Added image reference → ${rel}.`);
    return { path: rel };
  });

  // Step 2: a picked picture onto an EXISTING reference card (the empty
  // card's import, the populated card's replace). One atomic op, so the card
  // keeps its id, place and fields, and a failure at any point (not a
  // picture, damaged, can't be written or saved) leaves it as it was.
  handle("production:setReferenceImage", (_e, id: string, refId: string, dataUrl: string): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const bytes = imageDataUrlToBuffer(dataUrl);
    const before = structuredClone((p.references ?? []).find((r) => r.id === refId));
    const { rel, replaced } = setReferenceImage(p, refId, bytes, (b) => nativeImage.createFromBuffer(b), reservedReferencePaths(p));
    try {
      productions.saveProduction(p);
    } catch (e) {
      try { fs.unlinkSync(assetPath(p, rel)); } catch { /* nothing to take back */ }
      throw new Error(`Couldn't save the production: ${e instanceof Error ? e.message : String(e)}`);
    }
    // The picture it replaced goes to the project Trash, never away for good:
    // Undo brings it back onto the card, and it can be restored from the Trash
    // in any later session. If it can't be moved it simply stays in the folder.
    if (replaced && before) {
      try {
        trashReplacedPicture(p, before);
      } catch (e) {
        productionEmit(id, `The picture it replaced stays in the references folder: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    refWatcher.watch(p.meta.id, p);
    // Every window hears of it: one still holding the card with its earlier
    // picture (the detached canvas) would write that path back with its next
    // save, and the file is in the Trash now.
    announceProductionChanged(p.meta.id);
    // Frames piped from this reference follow its new picture, as they do an external edit.
    handleExternalRefChanges(id, [{ id: refId, rel }]);
    const name = (p.references ?? []).find((r) => r.id === refId)?.name ?? "reference";
    productionEmit(id, `${replaced ? "Replaced the picture on" : "Added a picture to"} reference "${name}" → ${rel}.`, "done");
    return p;
  });

  // Step 3: a completed frame dragged onto another frame becomes a reference.
  // Copy the source frame's ORIGINAL file into this production's referencesDir
  // — byte-identical to the board frame, never the 640px data-URL thumbnail
  // `boardImage` returns. The source shot may live in a different production.
  handle("production:addBoardFrameReference", (_e, id: string, sourceProdId: string, sourceShotId: string, fileName: string): { path: string } | null => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const src = productions.loadProduction(sourceProdId);
    if (!src) throw new Error("Source production not found.");
    const resolved = resolveBoardFrame(src, sourceShotId);
    if (!resolved) throw new Error("Couldn't find that frame.");
    if (!fs.existsSync(resolved.abs) || !fs.statSync(resolved.abs).isFile()) throw new Error("That frame isn't on disk.");
    const ext = path.extname(resolved.rel).toLowerCase() || ".png";
    const base = path.basename(String(fileName ?? "Frame")).replace(/\.[^.]+$/, "").trim() || "Frame";
    const dir = p.assets.referencesDir;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    let rel = `${dir}/${base}${ext}`;
    let i = 2;
    while (fs.existsSync(assetPath(p, rel))) {
      rel = `${dir}/${base} (${i})${ext}`;
      i++;
    }
    fs.copyFileSync(resolved.abs, assetPath(p, rel));
    productionEmit(id, `Added image reference → ${rel}.`);
    return { path: rel };
  });

  // Step 2 Design-page delete: remove the reference entry + files and scrub
  // every node/connection it had across all shots. Thin wiring — the scrub
  // lives in pipeline.deleteReference (called by `trashReferences`).
  // Its files are not deleted: they move, with the record, into the project
  // Trash (`reference-trash.ts`). A save that fails puts them back.
  handle("production:deleteReference", (_e, id: string, refId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const done = trashReferences(p, [refId], (m, l) => productionEmit(id, m, l));
    saveReferenceChange(p, done.rollback);
    return p;
  });

  /** Save a change that moved reference files (into or out of the Trash). A
   *  save that fails undoes the moves (`saveOrRollBack`). Once saved, the
   *  watcher follows the files and every window hears of it: a window still
   *  holding the list as it was (the detached canvas) would otherwise write
   *  that older list back with its next save. */
  function saveReferenceChange(p: Production, rollback: () => string[]): void {
    saveOrRollBack(() => productions.saveProduction(p), rollback);
    refWatcher.watch(p.meta.id, p);
    announceProductionChanged(p.meta.id);
  }

  /** What stores outside the project document hold for this production: the
   *  purge accounting sweeps them too (`shared/reference-purge.ts`). */
  function externalReferenceUsage(id: string): ExternalUsageSource[] {
    const userData = app.getPath("userData");
    return collectExternalUsage({
      suiteFile: path.join(userData, "suites", `${id}.json`),
      model3dFile: path.join(userData, "model3d", `${id}.json`),
      jobs: jobLedger.snapshot(id).jobs,
    });
  }

  // What a delete names before it asks: the same accounting purge uses.
  handle("production:referenceDeleteReasons", (_e, id: string, refId: string): string[] => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return referenceDeleteReasons(p, externalReferenceUsage(id), refId);
  });

  handle("production:referencesDeleteReasons", (_e, id: string, refIds: string[]): Record<string, string[]> => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return referencesDeleteReasons(p, externalReferenceUsage(id), refIds);
  });

  // "Delete N references": each to the Trash as a single delete sends it,
  // one save, so one Undo brings them all back. One that can't move stays
  // and is reported; the rest still go.
  handle("production:deleteReferences", (_e, id: string, refIds: string[]): ReferenceBulkDeleteResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const done = trashReferencesEach(p, refIds, (m, l) => productionEmit(id, m, l));
    if (done.deleted.length) saveReferenceChange(p, done.rollback);
    return { production: p, deleted: done.deleted, failed: done.failed, trash: listReferenceTrash(p) };
  });

  // "Rename N references…": one save, so one Undo puts every name back.
  handle("production:renameReferences", (_e, id: string, renames: Array<{ id: string; name: string }>): ReferenceBulkRenameResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const renamed = renameReferences(p, renames, (m, l) => productionEmit(id, m, l));
    if (renamed.length) saveJobResult(p);
    return { production: p, renamed };
  });

  // Save references to disk, named after the reference (not after the file it
  // is stored in, which keeps the name it was first written under). One
  // reference: the save dialog. Several: a folder. See reference-export.ts.
  /** Folders the person picked in "Save N references to a folder" during this run (resolved, lower case). */
  const referenceSaveFolders = new Set<string>();
  handle("production:saveReferencesAs", async (_e, id: string, refIds: string[], folder?: string): Promise<ReferenceSaveResult> => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const ids = [...new Set(refIds)];
    if (!ids.length) return { folder: null, items: [] };
    const report = (result: ReferenceSaveResult): ReferenceSaveResult => {
      const saved = result.items.filter((i) => i.status === "saved").length;
      const already = result.items.filter((i) => i.status === "already").length;
      const failed = result.items.filter((i) => i.status === "failed");
      const parts = [
        saved ? `saved ${saved}` : "",
        already ? `${already} already there` : "",
        failed.length ? `${failed.length} not saved (${failed.map((i) => `${i.name || "a reference"}: ${i.reason}`).join("; ")})` : "",
      ].filter(Boolean);
      productionEmit(id, `References to ${result.folder}: ${parts.join(", ")}.`, failed.length ? "error" : "done");
      return result;
    };
    // A folder is only written to without asking when the person chose it in
    // the folder dialog earlier in this run (the retry of a save that partly
    // failed): the page cannot name a folder of its own.
    if (folder) {
      if (!referenceSaveFolders.has(path.resolve(folder).toLowerCase())) throw new Error("That folder was not chosen in the save dialog. Save the references again to choose one.");
      return report({ folder, items: saveReferencesToFolder(p, ids, folder) });
    }
    // The dialogs below can stay open a long time: what is saved is the
    // project as it is when the person answers, not as it was when they asked.
    const now = (): Production => {
      const fresh = productions.loadProduction(id);
      if (!fresh) throw new Error("Production not found.");
      return fresh;
    };
    if (ids.length === 1) {
      const offer = referenceSaveDialogDefaults(p, ids[0]);
      const res = await dialog.showSaveDialog(win!, {
        title: offer.video ? "Save video as" : "Save image as",
        defaultPath: offer.fileName,
        filters: offer.ext ? [{ name: offer.video ? "Video" : "Image", extensions: [offer.ext] }] : [],
      });
      if (res.canceled || !res.filePath) return { folder: null, items: [] };
      return report({ folder: path.dirname(res.filePath), items: [saveReferenceToFile(now(), ids[0], res.filePath)] });
    }
    const res = await dialog.showOpenDialog(win!, {
      title: `Save ${ids.length} references to a folder`,
      buttonLabel: "Save here",
      properties: ["openDirectory", "createDirectory"],
    });
    const chosen = res.canceled ? undefined : res.filePaths[0];
    if (!chosen) return { folder: null, items: [] };
    referenceSaveFolders.add(path.resolve(chosen).toLowerCase());
    return report({ folder: chosen, items: saveReferencesToFolder(now(), ids, chosen) });
  });

  handle("production:referencePurgePreview", (_e, id: string): ReferencePurgePreview => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return planReferencePurge(p, externalReferenceUsage(id));
  });

  // Purge: only the previewed references, and only those still unused when
  // checked again here. One save, so one Undo brings them all back.
  handle("production:purgeReferences", (_e, id: string, refIds: string[]): ReferencePurgeResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const done = purgeReferences(p, refIds, externalReferenceUsage(id), (m, l) => productionEmit(id, m, l));
    if (done.purged.length) saveReferenceChange(p, done.rollback);
    return { production: p, purged: done.purged, skipped: done.skipped, trash: listReferenceTrash(p) };
  });

  handle("production:listReferenceTrash", (_e, id: string): ReferenceTrashListing => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return listReferenceTrash(p);
  });

  handle("production:restoreReferenceFromTrash", (_e, id: string, itemId: string): ReferenceRestoreResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const done = restoreReferenceFromTrash(p, itemId, (m, l) => productionEmit(id, m, l));
    saveReferenceChange(p, done.rollback);
    dropTrashItem(p, itemId);
    return { production: p, refId: done.ref.id, name: done.ref.name, trash: listReferenceTrash(p) };
  });

  // Empty Trash: the only permanent delete. The renderer names the items its
  // confirmation counted; anything trashed since stays.
  handle("production:emptyReferenceTrash", (_e, id: string, itemIds: string[]): ReferenceTrashEmptied => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const done = emptyReferenceTrash(p, itemIds);
    if (done.removed) productionEmit(id, `Emptied the Trash: ${done.removed} reference${done.removed === 1 ? "" : "s"} permanently deleted.`, "done");
    return { ...done, trash: listReferenceTrash(p) };
  });

  // Step 2 Design-page rename: change the reference's name and rewrite its
  // `@[name]` tags across every prompt store so its node graph follows the
  // new name instead of disconnecting. Thin wiring — the rewrite lives in
  // pipeline.renameReference.
  handle("production:renameReference", (_e, id: string, refId: string, name: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    renameReference(p, refId, name, (m, l) => productionEmit(id, m, l));
    // Broadcast: a window still holding the old name (the detached canvas)
    // would write it back with its next save, undoing the rename.
    saveJobResult(p);
    return p;
  });

  // Magic Prompt reconciliation: slot the user's reference where prompts cite
  // a different name — save it as an alias and rewrite the tags to canonical.
  handle("production:assignReferenceAlias", (_e, id: string, citedName: string, refId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    assignReferenceAlias(p, citedName, refId, (m, l) => productionEmit(id, m, l));
    productions.saveProduction(p);
    return p;
  });

  handle("production:dismissMagicRef", (_e, id: string, citedName: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    dismissCitedRefName(p, citedName, (m, l) => productionEmit(id, m, l));
    productions.saveProduction(p);
    return p;
  });

  // Magic Stage 1: build/refresh the Story Bible only, so the user can
  // review Cast & Sets before any prompt is written. Same queue/rebase
  // discipline as the full generate below.
  handle("production:generateMagicBible", async (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    if (!p.scenes.some((s) => s.shots.length)) throw new Error("No shots yet — ingest a script on the Script page first.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error(apiKeyRequired());
    productionEmit(id, "Magic Prompt: reading the full script…");
    try {
      await enqueueGeneration(id, async () => {
        const pq = productions.loadProduction(id);
        if (!pq) throw new Error("Production not found.");
        const before = structuredClone(pq);
        await generateMagicPrompts(pq, apiKey, settings.getModel(), (m, l) => productionEmit(id, m, l), settings.getBaseUrl(), undefined, { bibleOnly: true });
        await enqueueProduction(id, async () => {
          saveJobResult(rebaseProduction(before, pq));
        });
      });
    } catch (e) {
      productionEmit(id, friendlyApiError(e), "error");
      throw new Error(friendlyApiError(e));
    }
    return productions.loadProduction(id) ?? p;
  });

  handle("production:setMagicRefDecision", (_e, id: string, entityName: string, refIds: string[], textOnly: boolean, pendingCreate: boolean, confirmed: boolean) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    applyMagicRefDecision(p, entityName, { refIds: Array.isArray(refIds) ? refIds : [], textOnly: textOnly === true, pendingCreate: pendingCreate === true, confirmed: confirmed === true }, (m, l) => productionEmit(id, m, l));
    productions.saveProduction(p);
    return p;
  });

  handle("production:describeReference", async (_e, id: string, refId: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const apiKey = settings.getApiKey();
    if (!apiKey) throw new Error("Add your API key in Settings first.");
    await describeReference(p, refId, apiKey, settings.getModel(), (m, l) => productionEmit(id, m, l), settings.getBaseUrl());
    // Draft-only: the returned snapshot carries the drafted card in memory,
    // but it is deliberately NOT persisted — the renderer shows it in the
    // card editor first and saves through the normal field save only when
    // the user confirms, so a draft is never written silently.
    return p;
  });

  // Step 2: generate (or AI-edit) a reference image via OpenArt. Generation
  // adds a brand-new reference (named by opts.name) into the given category;
  // editing (opts.sourceRefId) replaces that reference's image in place. The
  // finished image is written into referencesDir and the reference points at
  // the on-disk file — references never ride the JSON as data URLs.
  handle("production:generateReferenceImage", (_e, id: string, opts: ReferenceImageGenOptions) =>
    runProductionJob(id, "generating a reference image", async (p, emit) => {
      const text = typeof opts?.prompt === "string" ? opts.prompt.trim() : "";
      if (!text) throw new Error('Describe what to generate or edit first (e.g. "a red gondola interior, moody light").');
      // A request that names no model: the default for References, or for Edit image when a reference is edited.
      const modelId = namesModel(opts?.model) ? opts.model.trim() : await defaultModelFor(typeof opts?.sourceRefId === "string" && opts.sourceRefId ? "edit" : "reference");
      const resolution = typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : undefined;
      const aspectRatio: ReferenceImageGenOptions["aspectRatio"] = imageAspectRatio(opts?.aspectRatio) ?? "16:9";
      const refMedia = mediaFor(modelId);
      const gen = refMedia.imageGenFn(p, modelId, resolution, (m) => emit(m, "info"), aspectRatio);
      if (!gen) throw new Error(`${refMedia.displayName} MCP isn't connected (no image-generation tool found), so references can't be generated in-app.`);

      // Editing: the source reference's current image is uploaded as the
      // visual reference (occupies @image1); @[name] tags in the edit text add
      // more, so tags start at token 1. Generation has no fixed source.
      let sourceRef: CustomRef | undefined;
      if (typeof opts?.sourceRefId === "string" && opts.sourceRefId) {
        sourceRef = (p.references ?? []).find((r) => r.id === opts.sourceRefId);
        if (!sourceRef) throw new Error("The reference to edit wasn't found.");
      }
      const sourceDataUrl = sourceRef ? refArtworkDataUrl(p, sourceRef) : undefined;
      if (sourceRef && !sourceDataUrl) throw new Error("This reference has no image to edit — attach or generate one first.");

      let promptText: string;
      let refs: { name: string; dataUrl: string }[];
      if (sourceRef) {
        const { resolved, extras } = resolvePromptRefs(p, text, 1);
        promptText = buildEditGenPrompt(resolved, settings.getPromptTemplates().editImage);
        refs = [{ name: sourceRef.name, dataUrl: sourceDataUrl! }, ...extras];
      } else {
        const { resolved, extras } = resolvePromptRefs(p, text, 0);
        promptText = resolved;
        refs = extras;
      }

      emit(`${sourceRef ? `Editing reference "${sourceRef.name}"` : "Generating a reference image"}${modelId ? ` via ${modelId}` : ""} (${aspectRatio})…`);
      const buf = await gen(promptText, refs, undefined, opts?.params);

      const base = (sourceRef?.name ?? (typeof opts?.name === "string" && opts.name.trim() ? opts.name.trim() : "Generated reference"))
        .replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "reference";
      const dir = p.assets.referencesDir;
      fs.mkdirSync(assetPath(p, dir), { recursive: true });
      const ext = buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP" ? "webp"
        : buf[0] === 0xff && buf[1] === 0xd8 ? "jpg"
        : "png";
      let rel = `${dir}/${base}.${ext}`;
      let i = 2;
      while (fs.existsSync(assetPath(p, rel))) {
        rel = `${dir}/${base} (${i}).${ext}`;
        i++;
      }
      fs.writeFileSync(assetPath(p, rel), buf);

      if (sourceRef) {
        if (sourceRef.imagePath && sourceRef.imagePath !== rel) {
          mediaFiles.trashFile(p, sourceRef.imagePath, undoTrashDir(p));
        }
        sourceRef.imagePath = rel;
        sourceRef.artwork = undefined;
        emit(`Reference "${sourceRef.name}" edited → ${rel}.`, "done");
      } else {
        const newId = `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        // A name another reference has is numbered (".001"), as on every other path.
        const name = uniqueReferenceName(p, newId, base);
        p.references = [...(p.references ?? []), {
          id: newId,
          name,
          imagePath: rel,
          categoryId: typeof opts?.categoryId === "string" && opts.categoryId ? opts.categoryId : undefined,
          shotIds: [],
        }];
        emit(`Added reference "${name}" → ${rel}.`, "done");
      }
    })
  );

  // Step 3: the camera-grid node. Generates a cols x rows sheet (4x4 / 3x3 /
  // 2x2) of camera angles of the node's source image (plus its wired
  // references) through the active media provider (vendor-blind) and writes it
  // in place under referencesDir/grids — regenerating replaces `sheetPath`
  // without adding a node. The sheet's panels are cut out later via
  // `cameraGrid:cutout` (main/camera-grid.ts).
  handle("cameraGrid:generate", (_e, id: string, shotId: string, opts: CameraGridGenOptions) =>
    runProductionJob(id, "generating a camera grid", async (p, emit) => {
      const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
      if (!shot) throw new Error("Shot not found.");
      const prev = normalizeCameraGridData(shot.graphCameraGrid);
      // The geometry is the caller's (the node's live pick), else the saved one.
      const cols = Number.isFinite(opts?.cols) ? Math.max(1, Math.floor(opts.cols as number)) : prev?.cols ?? CAMERA_GRID_COLS;
      const rows = Number.isFinite(opts?.rows) ? Math.max(1, Math.floor(opts.rows as number)) : prev?.rows ?? CAMERA_GRID_ROWS;
      // The prompt is the user-editable `cameraGrid` template (Settings →
      // Prompts), rendered with the grid geometry so the cell count/arrangement
      // and the shot-distribution clause match the chosen size; the node
      // carries no prompt of its own. A wired style socket prepends the shot's
      // effective style (`Style: …`), exactly like every other prompt: the
      // stored graph edge is the authority, with the legacy `styleConnected`
      // flag as the fallback for a not-yet-migrated shot.
      const styleConnected = shot.graph
        ? shot.graph.edges.some((e) => e.from.node === "style" && e.to.node === "cameraGrid" && e.to.port === "in-style")
        : prev?.styleConnected === true;
      const styleText = styleConnected ? effectiveShotStyle(p, shot) : "";
      const text = addStyleParagraph(
        renderPromptTemplate(
          resolvePromptTemplate("cameraGrid", settings.getPromptTemplates()).trim(),
          cameraGridPromptVars(cols, rows),
        ).trim(),
        styleText,
      ).trim();
      if (!text) throw new Error("The camera-grid prompt is empty — set it in Settings → Advanced → Prompts.");
      // The Camera Grid follows the Image node: the production's own image model, else the default set in Settings.
      const modelId = namesModel(opts?.model) ? opts.model.trim() : await imageDefaultFor(p);
      const resolution = typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : undefined;
      // Wired references, in socket order (deduped by name).
      const socketRefs: { name: string; dataUrl: string }[] = [];
      for (const refId of prev?.refIds ?? []) {
        const ref = resolveGraphSourceImage(p, shot, { kind: "ref", refId });
        if (ref && !socketRefs.some((r) => r.name === ref.name)) socketRefs.push(ref);
      }
      // Submission is the shared edit-image path — identical source/reference
      // handling, no aspect override — with the camera-grid prompt instead of
      // an edit instruction.
      const { buf, providerId } = await submitGraphImage({
        p, shot, source: prev?.source, extraRefs: socketRefs, prompt: text,
        modelId, resolution, params: opts?.params, emit, pendingTarget: { kind: "cameragrid" },
        describeSource: () => `Generating a ${cols}x${rows} camera grid${modelId ? ` via ${modelId}` : ""}${socketRefs.length ? ` (+${socketRefs.length} reference${socketRefs.length === 1 ? "" : "s"})` : ""}…`,
      });

      const dir = `${p.assets.referencesDir}/grids`;
      fs.mkdirSync(assetPath(p, dir), { recursive: true });
      const ext = buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP" ? "webp"
        : buf[0] === 0xff && buf[1] === 0xd8 ? "jpg"
        : "png";
      const rel = `${dir}/camera-grid-${shotId}-${Date.now().toString(36)}.${ext}`;
      if (prev?.sheetPath && prev.sheetPath !== rel) {
        try { fs.unlinkSync(assetPath(p, prev.sheetPath)); } catch { /* old sheet already gone */ }
      }
      fs.writeFileSync(assetPath(p, rel), buf);
      // Register the sheet before exposing it (the brief's rule).
      mediaFiles.register(p, rel, "image", "generated");
      // Carry the node's wiring + picks forward; replace only the sheet. A
      // fresh generation supersedes any manually imported grid image. The
      // geometry follows the generated size (panels/labels re-derive from it).
      shot.graphCameraGrid = {
        ...(prev ?? {}),
        cols,
        rows,
        panels: undefined,
        panelLabels: undefined,
        sheetPath: rel,
        sheetAt: new Date().toISOString(),
        gridSource: undefined,
        generation: { provider: providerId, model: modelId ?? "auto", prompt: text },
      };
      emit(`Camera grid ready → ${rel}.`, "done");
    })
  );

  // Step 3: use a wired image (e.g. a grid downloaded from OpenArt by hand) as
  // the sheet to cut panels out of — the manual fallback when the auto download
  // fails. Main resolves the source to bytes and writes a copy under
  // referencesDir/grids (the cutout handler requires the sheet to live in the
  // references folder); the renderer then sets `sheetPath` + `gridSource`
  // itself, so all production state stays renderer-owned (main only writes the
  // file).
  handle("cameraGrid:importGridImage", (_e, id: string, shotId: string, source: GraphSource): CameraGridImportResult => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    const resolved = resolveGraphSourceImage(p, shot, source);
    if (!resolved) throw new Error("That input has no usable image — wire a frame or reference into the Grid image socket.");
    const bytes = dataUrlToBuffer(resolved.dataUrl);
    // (A replaced sheet's old file is unlinked below — see undo report.)
    if (!bytes || !bytes.length) throw new Error("Couldn't read the grid image.");
    const dir = `${p.assets.referencesDir}/grids`;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    const ext = bytes.slice(0, 4).toString("ascii") === "RIFF" && bytes.slice(8, 12).toString("ascii") === "WEBP" ? "webp"
      : bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpg"
      : "png";
    const rel = `${dir}/camera-grid-${shotId}-${Date.now().toString(36)}.${ext}`;
    const prev = normalizeCameraGridData(shot.graphCameraGrid);
    if (prev?.sheetPath && prev.sheetPath !== rel) {
      try { fs.unlinkSync(assetPath(p, prev.sheetPath)); } catch { /* old sheet already gone */ }
    }
    fs.writeFileSync(assetPath(p, rel), bytes);
    productionEmit(id, `Camera grid image imported → ${rel}.`, "done");
    return { sheetPath: rel, sheetAt: new Date().toISOString() };
  });

  // Step 3: cut marqueed camera-grid panels into standalone references. Main
  // decodes/crops the sheet (never the renderer canvas) so exports are
  // pixel-identical to the source; refs land in the "Camera Grid" category.
  handle("cameraGrid:cutout", (_e, req: CameraGridCutoutRequest): CameraGridCutoutResult => {
    const p = productions.loadProduction(req.productionId);
    if (!p) throw new Error("Production not found.");
    const refsDir = p.assets.referencesDir;
    const sheet = typeof req.sheetPath === "string" ? req.sheetPath : "";
    if (sheet !== refsDir && !sheet.startsWith(`${refsDir}/`)) {
      throw new Error("The camera-grid sheet must live in the production's references folder.");
    }
    const categoryId = typeof req.categoryId === "string" && req.categoryId ? req.categoryId : CAMERA_GRID_CATEGORY_ID;
    if (!(p.referenceCategories ?? []).some((c) => c.id === categoryId)) {
      p.referenceCategories = [...(p.referenceCategories ?? []), { id: categoryId, name: CAMERA_GRID_CATEGORY_NAME }];
    }
    const result = cutoutCameraGrid(
      {
        nodeId: req.nodeId,
        referencesDir: refsDir,
        sheetPath: sheet,
        rects: req.rects,
        labels: req.labels,
        categoryId,
        existingNames: [
          ...p.characters.map((c) => c.name),
          ...p.products.map((c) => c.name),
          ...(p.references ?? []).map((r) => r.name),
        ].filter((n): n is string => typeof n === "string"),
      },
      {
        decodeImage: (abs) => nativeImage.createFromPath(abs),
        resolvePath: (rel) => assetPath(p, rel),
        writeFile: (rel, bytes) => {
          const abs = assetPath(p, rel);
          const tmp = `${abs}.${process.pid}.${Date.now().toString(36)}.tmp`;
          fs.writeFileSync(tmp, bytes);
          fs.renameSync(tmp, abs);
        },
        exists: (rel) => fs.existsSync(assetPath(p, rel)),
        newRefId,
      }
    );
    p.references = [...(p.references ?? []), ...result.refs];
    // Register the exported panels before exposing them.
    for (const rel of result.paths) mediaFiles.register(p, rel, "image", "generated");
    productions.saveProduction(p);
    productionEmit(req.productionId, `Exported ${result.refs.length} camera-grid panel${result.refs.length === 1 ? "" : "s"} as references.`, "done");
    return { refs: result.refs, production: p };
  });

  // Step 2 character builder: generate a character-sheet reference image via
  // OpenArt and attach it to a character reference — creating the character
  // when one with that name doesn't exist yet. The prompt is the user's
  // description wrapped in the always-on character-sheet framing (full body
  // shot + face-closeup inset, front or front + back view, neutral pose /
  // expression / lighting on a plain gray background) built by
  // characterSheetPrompt() in pipeline.ts. The finished sheet is written into
  // referencesDir and the character points at the on-disk file.
  handle("production:generateCharacterSheet", (_e, id: string, opts: CharacterSheetGenOptions) =>
    runProductionJob(id, "generating a character reference", async (p, emit) => {
      const name = typeof opts?.name === "string" ? opts.name.trim() : "";
      const description = typeof opts?.description === "string" ? opts.description.trim() : "";
      if (!name) throw new Error('Give the character a name first (e.g. "Captain Mara").');
      if (!description) throw new Error('Describe the character first (e.g. "a scarred space smuggler in a worn leather jacket").');
      const view: CharacterSheetView = opts?.view === "front-back" ? "front-back" : "front";
      const modelId = namesModel(opts?.model) ? opts.model.trim() : await defaultModelFor("character");
      const resolution = typeof opts?.resolution === "string" && opts.resolution.trim() ? opts.resolution.trim() : undefined;
      // Character sheets are always 16:9, whatever the view layout.
      const sheetMedia = mediaFor(modelId);
      const gen = sheetMedia.imageGenFn(p, modelId, resolution, (m) => emit(m, "info"), "16:9");
      if (!gen) throw new Error(`${sheetMedia.displayName} MCP isn't connected (no image-generation tool found), so character sheets can't be generated in-app.`);

      // @[name] tags in the description cite other references (characters,
      // products, custom references) as visual inputs — resolved exactly like
      // every other image path, then wrapped in the sheet framing.
      const { resolved, extras } = resolvePromptRefs(p, description, 0);
      const promptText = characterSheetPrompt(resolved, view, settings.getPromptTemplates().characterSheet);
      emit(`Generating character "${name}" (${view === "front-back" ? "front + back + inset" : "front + inset"}, 16:9)${modelId ? ` via ${modelId}` : ""}${extras.length ? ` with ${extras.length} reference${extras.length === 1 ? "" : "s"}` : ""}…`);
      const buf = await gen(promptText, extras, undefined, sanitizeGenParams(opts?.params));

      const base = name.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "character";
      const dir = p.assets.referencesDir;
      fs.mkdirSync(assetPath(p, dir), { recursive: true });
      const ext = buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP" ? "webp"
        : buf[0] === 0xff && buf[1] === 0xd8 ? "jpg"
        : "png";
      let rel = `${dir}/${base}.${ext}`;
      let i = 2;
      while (fs.existsSync(assetPath(p, rel))) {
        rel = `${dir}/${base} (${i}).${ext}`;
        i++;
      }
      fs.writeFileSync(assetPath(p, rel), buf);

      const existing = p.characters.find((c) => c.name.toLowerCase() === name.toLowerCase());
      const sheetParams = sanitizeGenParams(opts?.params);
      const builder: CharacterSheetBuilder = {
        description,
        view,
        model: typeof opts?.model === "string" && opts.model ? opts.model : "auto",
        resolution: typeof opts?.resolution === "string" && opts.resolution ? opts.resolution : "1k",
        ...(sheetParams ? { params: sheetParams } : {}),
      };
      // Old files replaced by this generation (the character and its mirrored
      // reference usually share one file) — deleted after both point at rel.
      const stale: string[] = [];
      if (existing?.imagePath && existing.imagePath !== rel) stale.push(existing.imagePath);
      const oldRef = (p.references ?? []).find((r) => r.name.toLowerCase() === name.toLowerCase());
      if (oldRef?.imagePath && oldRef.imagePath !== rel) stale.push(oldRef.imagePath);
      if (existing) {
        existing.imagePath = rel;
        existing.artwork = undefined;
        existing.builder = builder;
        emit(`Character "${name}" reference sheet ready → ${rel}.`, "done");
      } else {
        p.characters = [...p.characters, {
          id: `char-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          name,
          key: "",
          imagePath: rel,
          builder,
        }];
        emit(`Added character "${name}" → ${rel}.`, "done");
      }
      // Mirror the sheet into the references panel's "Characters" category so
      // it's manageable there and citable as @[name]. The character and its
      // reference point at the same on-disk file.
      upsertCharacterSheetRef(p, name, rel);
      for (const oldRel of new Set(stale)) {
        mediaFiles.trashFile(p, oldRel, undoTrashDir(p));
      }
    })
  );

  // Delete a reference's on-disk file (image or media) when the reference is
  // removed, so referencesDir doesn't accumulate orphans.
  handle("production:removeReferenceFile", (_e, id: string, rel: string): void => {
    const p = productions.loadProduction(id);
    if (!p) return;
    if (typeof rel !== "string" || !rel) return;
    mediaFiles.trashFile(p, rel, undoTrashDir(p)); // undo-recoverable (session trash)
  });

  // Step 2: rescan referencesDir — adopt media the user dropped into the
  // folder externally. Every image file no reference/character/product claims
  // becomes a reference (name from the filename); a same-name reference with
  // no image is filled in instead of duplicated.
  handle("production:scanReferencesFolder", (_e, id: string): Production | null => {
    const p = productions.loadProduction(id);
    if (!p) return null;
    const dir = p.assets.referencesDir;
    const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;
    const VIDEO_FILE = /\.(mp4|m4v|mov|webm|mkv|avi)$/i;
    const AUDIO_FILE = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;
    let rels: string[] = [];
    try {
      rels = fs.readdirSync(assetPath(p, dir))
        .filter((f) => IMAGE_FILE.test(f) || VIDEO_FILE.test(f) || AUDIO_FILE.test(f))
        .map((f) => `${dir}/${f}`);
    } catch { /* missing folder — nothing to adopt */ }
    const orphans = productions.unclaimedReferenceFiles(rels, p);
    for (const rel of orphans) {
      const name = path.basename(rel).replace(/\.[^.]+$/, "").replace(/\s+/g, " ").trim() || "Reference";
      const kind = VIDEO_FILE.test(rel) ? "video" as const : AUDIO_FILE.test(rel) ? "audio" as const : null;
      const empty = (p.references ?? []).find((r) => !r.imagePath && !r.mediaPath && r.name.trim().toLowerCase() === name.toLowerCase());
      if (empty) {
        if (kind) { empty.media = kind; empty.mediaPath = rel; } else empty.imagePath = rel;
        empty.artwork = undefined;
      } else {
        // A card with that name that already has its picture: the file is a
        // second one of the name, numbered (".001") like any other.
        const newId = `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        p.references = [...(p.references ?? []), {
          id: newId,
          name: uniqueReferenceName(p, newId, name),
          ...(kind ? { media: kind, mediaPath: rel } : { imagePath: rel }),
          shotIds: [],
        }];
      }
    }
    if (orphans.length > 0) {
      productions.saveProduction(p);
      productionEmit(id, `Rescanned ${dir}/ — adopted ${orphans.length} reference file${orphans.length === 1 ? "" : "s"}.`, "done");
    } else {
      productionEmit(id, `Rescanned ${dir}/ — no new reference files.`);
    }
    return p;
  });

  // Step 5: gather all full-res frames + clips + audio into the export folder
  // and write the EDL / After Effects script / manifest. Fast (no render);
  // marks the Assembly step done.
  handle("production:assemblyBuild", (_e, id: string, cfg?: { fps?: number; width?: number; height?: number }) => {
    return runProductionStep(
      id,
      5,
      "Build assembly package",
      async (p, emit) => {
        await assemble(p, cfg, emit, { ffmpegBin: await resolveFfmpeg(), probe: probeMedia, renderingVideoShots: renderingVideoShots(id) });
        p.status[5] = "done";
      },
      { needsApiKey: false }
    );
  });

  // Step 5: render the assembled timeline to render.mp4 via the 3-pass ffmpeg
  // pipeline. Requires an ffmpeg binary (bundled ffmpeg-static, else PATH).
  handle("production:assemblyRender", (_e, id: string) => {
    // Capture the ledger job's cooperative controls before the queue
    // hop (closures read live ledger state; ALS context may not).
    const jobControls = currentJobControls();
    return runProductionJob(id, "Render animatic to MP4", async (p, emit) => {
      const bin = await resolveFfmpeg();
      if (!bin) {
        throw new Error(
          "No ffmpeg available. Install ffmpeg on your system (or bundle ffmpeg-static) to render the animatic to MP4."
        );
      }
      p.status[5] = "running";
      try {
        const renderRel = await renderAnimatic(p, undefined, emit, {
          bin,
          runFfmpeg,
          probe: probeMedia,
          isCancelled: jobControls ? () => jobControls.isCancelled() : undefined,
          onProgress: jobControls ? (pct) => jobControls.setProgress(pct) : undefined,
        });
        p.assembly ??= { fps: 24, width: 1920, height: 1080, exportDir: `${p.assets.outDir}/${p.assets.assemblyDir}` };
        p.assembly.renderPath = renderRel;
        p.assembly.renderedAt = new Date().toISOString();
        p.status[5] = "done";
      } catch (e) {
        if (jobControls?.isCancelled()) {
          delete p.status[5];
          emit("Render cancelled — no partial file was kept.");
        } else {
          p.status[5] = "error";
        }
        throw e;
      }
    });
  });

  handle("production:assemblySend", (_e, id: string, rel: string): string => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const dest = sendAssetToAssembly(p, rel);
    productionEmit(id, `Sent to assembly folder: ${dest}`);
    return dest;
  });

  handle("production:setGenerationSelect", (_e, id: string, shotId: string, rel: string, selected: boolean): Production => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
    if (!shot) throw new Error("Shot not found.");
    let hit = false;
    for (const n of shot.graphVideoNodes ?? []) for (const g of n.gens ?? []) {
      if (g.path === rel) { if (selected) g.select = true; else delete g.select; hit = true; }
    }
    if (!hit) throw new Error("Video generation not found.");
    productions.saveProduction(p);
    return p;
  });

  // Step 5: open the export folder in the OS file manager.
  // Animatic proxies (Item 6): list ready proxies; generate the rest as a
  // ledger job (the channel is in jobForChannel, so the wrapper records
  // it). Preview-only media — nothing here touches the production doc.
  handle("production:listProxies", (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    return listReadyProxies(p);
  });

  handle("production:generateProxies", async (_e, id: string, srcRels?: string[]) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    const bin = await resolveFfmpeg();
    if (!bin) {
      throw new Error("No ffmpeg available. Install ffmpeg on your system (or bundle ffmpeg-static) to generate preview proxies.");
    }
    const rels = Array.isArray(srcRels) && srcRels.length
      ? [...new Set(srcRels.filter((r) => typeof r === "string" && r))]
      : timelineVideoSources(effectiveTimeline(p));
    productionEmit(id, `Generating preview proxies for ${rels.length} source(s).`);
    const result = await generateProxies(
      p,
      rels,
      (args) => runFfmpeg(bin, args),
      (m) => productionEmit(id, m)
    );
    productionEmit(
      id,
      `Proxies ready: ${result.generated} generated, ${result.fresh} already fresh${result.failed.length ? `, ${result.failed.length} failed (originals still preview)` : ""}.`,
      result.failed.length ? "error" : "done"
    );
    return result;
  });

  handle("production:assemblyOpenFolder", (_e, id: string) => {
    const p = productions.loadProduction(id);
    if (!p) throw new Error("Production not found.");
    void shell.openPath(assetPath(p, p.assembly?.exportDir ?? `${p.assets.outDir}/${p.assets.assemblyDir}`));
  });

  // Chat-agent door into the Production Assistant (see production-tools.ts):
  // the `cascade_*` tools call the very same handlers the UI calls, so every
  // asset is written into the production folder by the app (never ad hoc).
  // Two ops have no plain channel: `setStyle` (the renderer persists styles via
  // a document save) writes the productions module directly, and
  // `generateVideo` composes the styled video prompt main-side before
  // dispatching (the UI renders Style/Brand at submit time too).
  const PRODUCTION_OP_CHANNEL: Record<Exclude<ProductionOp, "setStyle" | "generateVideo" | "generateMagicPrompts">, string> = {
    create: "production:create",
    import: "production:import",
    ingest: "production:ingest",
    setShotPrompt: "production:updateBoardPrompt",
    generateMagicBible: "production:generateMagicBible",
    generateStyleFrame: "production:generateStyleFrame",
    generateCharacterSheet: "production:generateCharacterSheet",
    generateBoards: "production:generateBoards",
    regenerateBoards: "production:regenerateBoards",
    recheckVideo: "production:recheckVideo",
    fetchPendingVideos: "production:fetchPendingVideos",
    listModels: "production:openArtModels",
    modelOptions: "production:modelOptions",
    videoModelOptions: "production:videoModelOptions",
    imageModelOptions: "production:imageModelOptions",
    planAnimatic: "production:planAnimatic",
    assemble: "production:assemblyBuild",
    render: "production:assemblyRender",
  };
  agentProductionTools = makeProductionAgentTools({
    run: async (op, ...args) => {
      if (op === "setStyle") {
        const [id, input] = args as [string, { name: string; prompt: string; styleId?: string }];
        const p = productions.loadProduction(id);
        if (!p) throw new Error("Production not found.");
        productions.saveProduction(productions.upsertProductionStyle(p, input));
        return productions.loadProduction(id) ?? p;
      }
      if (op === "generateMagicPrompts") {
        const [id] = args as [string];
        const gen = ipcListeners.get("production:generateMagicPrompts");
        const setEnabled = ipcListeners.get("production:setMagicEnabled");
        if (!gen || !setEnabled) throw new Error(`Production operation "generateMagicPrompts" is unavailable.`);
        await runWithJobLedger(jobLedger, "production:generateMagicPrompts", [id], async () => { await gen(undefined, id); });
        // Magic prompts only take effect while Magic mode is on — mirror the
        // UI's toggle so the fresh prompts (and their @[Name] citations) are
        // what the next storyboard run renders and attaches.
        await setEnabled(undefined, id, true);
        return productions.loadProduction(id);
      }
      if (op === "generateVideo") {
        const [id, shotId, opts] = args as [string, string, VideoGenOptions];
        const p = productions.loadProduction(id);
        const shot = p?.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
        if (!p || !shot) throw new Error("Shot not found.");
        const listener = ipcListeners.get("production:generateVideo");
        if (!listener) throw new Error(`Production operation "generateVideo" is unavailable.`);
        // Style/Brand are rendered from the shot's style system here, mirroring
        // the renderer's submit-time render; content (@[Name] tags included)
        // stays as the agent authored it.
        return await runWithJobLedger(jobLedger, "production:generateVideo", [id, shotId, opts], () => listener(undefined, id, shotId, { ...opts, prompt: composeVideoPrompt(p, shot, opts.prompt) }));
      }
      const listener = ipcListeners.get(PRODUCTION_OP_CHANNEL[op]);
      if (!listener) throw new Error(`Production operation "${op}" is unavailable.`);
      // Same ledger lifecycle as the IPC door (see runWithJobLedger).
      return await runWithJobLedger(jobLedger, PRODUCTION_OP_CHANNEL[op], args, () => listener(undefined, ...args));
    },
    list: () => productions.listProductions(),
    load: (id) => productions.loadProduction(id),
    activeId: () => settings.getActiveProductionId(),
    defaultParentFolder: () => app.getPath("documents"),
    renderingVideoShots: (id) => renderingVideoShots(id),
    assemblyReport: (id) => {
      const p = productions.loadProduction(id);
      if (!p) return { totalSec: 0, stills: [], blanks: [], suspiciousStills: [] };
      const plan = assemblyPlan(p, { renderingVideoShots: renderingVideoShots(id) });
      return {
        totalSec: plan.totalSec,
        stills: plan.events.filter((e) => e.kind === "still").map((e) => e.number),
        blanks: plan.blanks,
        suspiciousStills: plan.suspiciousStills,
        drafts: exportDraftWarning(p, Date.now()),
      };
    },
  });

  // Expenses: per-production AI-generation ledgers (and manual purchased-asset
  // rows), plus the global pricing rules edited from Settings. Higgsfield
  // rows track credits, converted at the credit rate for the $ total.
  handle("ledger:get", async (_e, productionId: string): Promise<LedgerView> => ledger.view(productionId, settings.getHiggsfieldCreditUsd()));
  handle("ledger:getPriceRules", async (): Promise<ExpensePriceRule[]> => ledger.getPriceRules());
  handle("ledger:setPriceRules", async (_e, rules: ExpensePriceRule[]): Promise<void> => {
    ledger.setPriceRules(rules, settings.getHiggsfieldCreditUsd());
  });
  handle("ledger:reprice", async (_e, productionId: string): Promise<LedgerView> => {
    ledger.repriceAll(settings.getHiggsfieldCreditUsd());
    return ledger.view(productionId, settings.getHiggsfieldCreditUsd());
  });
  handle("ledger:addManual", async (_e, productionId: string, label: string, amount: number): Promise<LedgerView> => {
    return ledger.addManualEntry(productionId, label, amount, settings.getHiggsfieldCreditUsd());
  });
  handle("ledger:removeEntry", async (_e, productionId: string, id: string): Promise<LedgerView> => {
    return ledger.removeEntry(productionId, id, settings.getHiggsfieldCreditUsd());
  });
  handle("ledger:openFile", async (_e, productionId: string): Promise<void> => {
    await ledger.openLedgerFile(productionId);
  });
  handle("ledger:exportRules", async (): Promise<string | null> => {
    const res = await dialog.showSaveDialog(win!, {
      title: "Export expense price rules",
      defaultPath: path.join(app.getPath("documents"), "cascade-expense-prices.csv"),
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (res.canceled || !res.filePath) return null;
    ledger.writePriceRulesFile(res.filePath, ledger.getPriceRules());
    return res.filePath;
  });
  handle("ledger:importRules", async (): Promise<{ path: string; rules: ExpensePriceRule[] } | null> => {
    const res = await dialog.showOpenDialog(win!, {
      title: "Import expense price rules",
      properties: ["openFile"],
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    const filePath = res.filePaths[0];
    if (res.canceled || !filePath) return null;
    const rules = await ledger.applyModelOptions(
      ledger.parsePriceRulesCsv(fs.readFileSync(filePath, "utf8")),
      async (modelId) => (await mediaFor(modelId).videoModelOptions(modelId, true)) ?? null
    );
    ledger.setPriceRules(rules, settings.getHiggsfieldCreditUsd());
    return { path: filePath, rules: ledger.getPriceRules() };
  });

  handle("agents:getSessionAgent", (_e, sessionId: string) => {

    const entry = chats.get(sessionId) ?? (sessions.loadSession(sessionId) ? live(sessionId) : null);
    return entry?.session.agentId ?? null;
  });
  handle("agents:setSessionAgent", (_e, sessionId: string, agentId: string | null) => {
    const entry = live(sessionId);
    curId = sessionId;
    const prev = entry.session.agentId ?? null;
    const next = agentId ?? null;
    if (prev === next) return;
    entry.session.agentId = next;
    // Insert a prominent switch frame into the transcript
    const display: DisplayItem[] = entry.session.display ?? [];
    let switchName = "Default";
    let switchAvatar: { kind: "emoji"; value: string } | { kind: "image"; path: string } | null = null;
    let switchDescription = "";
    let switchModel = "";
    if (next) {
      const m = agents.getAgentMeta(next);
      if (m) { switchName = m.name; switchAvatar = m.avatar; switchDescription = m.description ?? ""; switchModel = m.model ?? ""; }
    }
    const frame: DisplayItem = {
      kind: "agent-switch",
      agentId: next,
      name: switchName,
      description: switchDescription,
      model: switchModel,
      avatar: switchAvatar,
      at: new Date().toISOString(),
    };
    // attach avatar data url for rendering if image
    if (switchAvatar && switchAvatar.kind === "image" && next) {
      (frame as { avatarDataUrl?: string | null }).avatarDataUrl = agents.getAvatarDataUrl(next, switchAvatar as never);
    }
    display.push(frame);
    entry.session.display = display;
    sessions.saveSession(entry.session);
    entry.agent?.stop();
    entry.agent = null;
    safeSend("agents:switched", { sessionId, agentId: next, frame });
  });

  // ---- Mograph Suite (its own agent, videos and recorder) ----
  // The surface's own skill lives beside the chat skills folder, not in it, so
  // it is never seeded into the user's skills and Chat's skill list is unchanged.
  const surfaceSkills = app.isPackaged ? path.join(process.resourcesPath, "surface-skills") : path.join(app.getAppPath(), "surface-skills");
  /** A production's references, for the suites' `@[Name]` tags (read at each message: references change). */
  const suiteReferences = (productionId: string): TaggableRef[] => {
    const p = productions.loadProduction(productionId);
    return p ? taggableRefs(p) : [];
  };
  // The art generator selected in Cascade, as Mograph Suite's and Chat's pictures are made with it (image-maker.ts).
  const art: ArtHost = {
    active: media,
    byId: (id) => providers[resolveProviderId(id)],
    models: async () => (await ipcListeners.get("production:openArtModels")!(null)) as OpenArtModelChoice[],
    lastUsed: () => {
      // What Settings → Default Models sets for the provider in use comes
      // first; then the models last chosen in the image pickers.
      const set = settings.getDefaultMediaModels()[resolveProviderId(settings.getMediaProvider())] ?? {};
      const chosen = settings.getMediaDefaults();
      return [
        ...(["image", "reference"] as const).flatMap((row) => set[row] ?? []),
        ...(["image", "reference", "character", "edit"] as const).flatMap((ctx) => chosen[ctx]?.model ?? []),
      ];
    },
    bill: (meta) => ledger.recordGeneration(meta, settings.getHiggsfieldCreditUsd()),
  };
  chatImages = createChatImages({
    art,
    receiptsFile: path.join(app.getPath("userData"), "chat-images.json"),
    productionOf: productionOfFolder,
    preview: (abs) => {
      try {
        const img = nativeImage.createFromPath(abs);
        if (img.isEmpty()) return null; // a format it cannot read (WebP): the chat names the file, without a picture
        return (img.getSize().width > 512 ? img.resize({ width: 512 }) : img).toDataURL();
      } catch {
        return null;
      }
    },
    // A picture that arrived after its request ended: said in the chat on screen, when it is that folder's. (Only
    // that chat: a notice sent to a chat the window has not loaded would stand in for its transcript.)
    arrived: (folder, rel) => {
      mainLog(`[chat images] a picture that was still being made arrived: ${rel} in ${folder}`);
      const shown = cur();
      const ws = workspaceFor(shown);
      if (shown && ws && path.resolve(ws) === path.resolve(folder)) {
        sendAgentEvent(shown.session.id, { type: "notice", tone: "info", text: `A picture that was still being made has arrived: ${rel}` });
      }
    },
    log: (line) => mainLog(line),
  });
  mograph = registerMograph({
    handle,
    on,
    // Its requests and exports show in the production's Generations.
    track: createSuiteJobs(jobLedger),
    // Every file of a video goes in its production's folder.
    productions: (id) => {
      const meta = productions.getProductionMeta(id);
      return meta ? { name: meta.name, folder: meta.folder } : null;
    },
    references: suiteReferences,
    brand: (productionId) => {
      const p = productions.loadProduction(productionId);
      return p ? productionBrandOf(p) : null;
    },
    // Image Suite's pictures, newest first (its session keeps them oldest first).
    imageResults: (productionId) => {
      const p = productions.loadProduction(productionId);
      if (!p) return [];
      return loadSuiteSession(productionId)
        .entries.filter((e) => e.outputPath && !e.pending)
        .reverse()
        .map((e) => ({ id: e.id, prompt: e.prompt, file: assetPath(p, e.outputPath) }));
    },
    // "Use in storyboard": saved as a background job's result is, so the Production Assistant (and any other window) shows it.
    pipeToShot: (productionId, shotId, file, name) => {
      const p = productions.loadProduction(productionId);
      if (!p) throw new Error("This production is gone.");
      const r = pipeVideoFileToShot(p, shotId, file, name, (m, l) => productionEmit(productionId, m, l));
      saveJobResult(p);
      return { shot: r.shotNumber, reference: r.refName };
    },
    // Popped out, Mograph Suite lives in the detached window: its events go there as well.
    send: (channel, payload) => {
      safeSend(channel, payload);
      detached?.forwardMograph(channel, payload);
    },
    mainWindow: () => win,
    provider: () => ({
      id: settings.getProviderId(),
      apiKey: settings.getApiKey(),
      model: settings.getModel(),
      baseUrl: settings.getBaseUrl(),
      helperModel: settings.getHelperModel(),
      maxIterations: settings.getMaxIterations(),
      ...agentContext(),
    }),
    modelHasVision: (model) => modelVisionCache.get(model) === true,
    modelRates: (model) => modelRatesCache.get(model) ?? null,
    // With the asking request's Stop: Stop denies that approval only.
    requestApproval: (req, signal) => requestApprovalFromUser(req, signal),
    // The servers switched on for it in Settings > MCP servers, split by "On demand" as Chat's are.
    mcpTools: () => splitMcpTools(mcp.getTools(), settings.getMcpOnDemand(), settings.getMcpMograph()),
    missingKeyMessage: apiKeyRequired,
    skillDir: () => surfaceSkills,
    loadSkillBody: (dir) => {
      try {
        return parseFrontmatter(fs.readFileSync(path.join(dir, "mograph", "SKILL.md"), "utf8").slice(0, MAX_SKILL_CHARS)).body.trim();
      } catch {
        return null;
      }
    },
    loadSkills,
    makeReadSkillTool,
    stagePage: () => (process.env.ELECTRON_RENDERER_URL ? { url: `${process.env.ELECTRON_RENDERER_URL}/mograph-stage.html` } : { file: path.join(__dirname, "../renderer/mograph-stage.html") }),
    resolveFfmpeg,
    runFfmpeg,
    probeDurationSec: async (bin, abs) => (await probeMedia(bin, abs)).durationSec,
    captureScreenPng: async () => {
      if (!settings.getScreenCaptureEnabled()) throw new Error("Screen capture is turned off in Settings.");
      const dataUrl = await capturePrimaryDisplay();
      return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
    },
    art,
    getTtsKey:() => settings.getApiKey("elevenlabs"),
    setTtsKey: (key) => (key ? settings.setApiKey(key, "elevenlabs") : settings.clearApiKey("elevenlabs")),
    log: (line) => mainLog(line),
    // 3D Suite is registered just below: its agent makes models for Mograph Suite (model3d_make).
    model3d: () => model3d,
    // The video's agent can open a refinement loop's setup, pre-filled (starting it stays the user's click).
    refineEvent: (e) => safeSend("refine:event", e),
  });
  refineBackends.mograph = mograph.refineBackend;

  // ---- 3D Suite (beta): its own agent, and its own processes of the MCP servers ticked "3D Suite" (Forma first) ----
  // Its instructions are the bundled 3d:forma skill (the same file Chat lists), read from the app, not the user's copy.
  const bundledSkills = app.isPackaged ? path.join(process.resourcesPath, "skills") : path.join(app.getAppPath(), "skills");
  model3d = registerModel3d({
    handle,
    on,
    send: safeSend,
    // Its requests show in the production's Generations.
    track: createSuiteJobs(jobLedger),
    root: path.join(app.getPath("userData"), "model3d"),
    // Each production's gallery is <its folder>/3d.
    productions: (id) => {
      const meta = productions.getProductionMeta(id);
      return meta ? { name: meta.name, folder: meta.folder } : null;
    },
    // A Tripo job spends the user's Tripo Studio credits: a row in the production's expenses (Tripo reports no amount).
    tripoJob: (productionId, label) => ledger.recordModel3dJob(productionId, label),
    // "Save as reference": a model's picture (in the production's 3d folder) becomes a reference, as a saved
    // generation does; saved as a background job's result is, so the Production Assistant shows it.
    saveAsReference: (productionId, rel, opts) => {
      const p = productions.loadProduction(productionId);
      if (!p) throw new Error("This production is gone.");
      const ref = saveGenerationAsReference(p, rel, opts);
      saveJobResult(p);
      productionEmit(productionId, `Saved ${rel} from 3D Suite as the reference ${ref.name}.`, "done");
      return { name: ref.name };
    },
    mographProduction: (projectId) => mograph?.productionOf(projectId) ?? null,
    references: suiteReferences,
    provider: () => ({
      id: settings.getProviderId(),
      apiKey: settings.getApiKey(),
      model: settings.getModel(),
      baseUrl: settings.getBaseUrl(),
      helperModel: settings.getHelperModel(),
      maxIterations: settings.getMaxIterations(),
      ...agentContext(),
    }),
    modelHasVision: (model) => modelVisionCache.get(model) === true,
    modelRates: (model) => modelRatesCache.get(model) ?? null,
    requestApproval: (req, signal) => requestApprovalFromUser(req, signal),
    // The suite starts its own processes of these servers (model3d/servers.ts), apart from Chat's.
    mcpConfigPath: path.join(app.getPath("userData"), "mcp.json"),
    selectedServers: () => settings.getMcpModel3d(),
    beforeServers: () => formaFollowed,
    // Forma mode: the 3d:forma skill Chat lists too. Tripo mode: the suite's own file, listed nowhere: not in Chat (Chat
    // has no Tripo tools: the Tripo connection is 3D Suite's own) and not in surface-skills (Mograph Suite
    // lists and reads every skill in that folder).
    skill: (mode = "forma") => {
      try {
        const tripoFile = app.isPackaged ? path.join(process.resourcesPath, "model3d-tripo.md") : path.join(app.getAppPath(), "src", "main", "model3d", "tripo.md");
        const file = mode === "tripo" ? tripoFile : path.join(bundledSkills, "3d", "forma.md");
        return parseFrontmatter(fs.readFileSync(file, "utf8").slice(0, MAX_SKILL_CHARS)).body.trim() || null;
      } catch {
        return null;
      }
    },
    mode: () => settings.getModel3dMode(),
    setMode: (mode) => settings.setModel3dMode(mode),
    // Tripo Studio's hosted MCP server, signed in with the person's own Tripo account (the app's own connection, not
    // an mcp.json entry). CASCADE_TRIPO_MCP_URL points it at a local stand-in for the built-app check only; then the
    // "browser" is a plain fetch of the sign-in page, so the check never opens the person's browser.
    tripo: {
      authDir: path.join(app.getPath("userData"), "model3d", "tripo-auth"),
      ...(process.env.CASCADE_TRIPO_MCP_URL && /^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.CASCADE_TRIPO_MCP_URL)
        ? { url: process.env.CASCADE_TRIPO_MCP_URL, openUrl: (u: string) => void fetch(u, { redirect: "follow" }).catch(() => {}) }
        : {}),
    },
    addToMograph: (id, abs) => {
      if (!mograph) throw new Error("Mograph Suite is not ready yet.");
      return mograph.addModelFile(id, abs);
    },
    missingKeyMessage: apiKeyRequired,
    log: (line) => mainLog(line),
    tripoChanged: () => accounts?.recheck("app"),
    // The suite's agent can open a refinement loop's setup, pre-filled (starting it stays the user's click).
    openRefineSetup: (setup) => safeSend("refine:event", { type: "open-setup", setup }),
  });

  // 3D Suite's "Set up Forma": fetched by this computer into Cascade's folder (never shipped: see forma-setup.ts),
  // named in the MCP list, ticked for 3D Suite, and on demand in Chat as any large tool set is. An entry named
  // "forma" that is not this one is the user's own: it is kept and only ticked. Asked again after an error, Cascade's
  // own is fetched again if the fetch was cut short, and named again with the Node of this install (which may have moved).
  let formaSetup: Promise<void> | null = null;
  handle("model3d:setupForma", async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      await formaFollowed; // Cascade fetching its Forma by itself after an update: not two fetches at once
      await (formaSetup ??= (async () => {
        const dir = formaDir();
        const there = mcp.serverEntry(FORMA_SERVER);
        if (!there || there.args?.[0] === formaEntry(dir)) {
          const entry = await fetchForma(dir);
          mcp.setCommandServer(FORMA_SERVER, entry.command, entry.args);
          await mcp.startServer(FORMA_SERVER);
          resetAgentsBetweenTurns(); // Chat's next agent offers the new tools
        }
        settings.setMcpOnDemand([...new Set([...settings.getMcpOnDemand(), FORMA_SERVER])]);
        settings.setMcpModel3d([...new Set([...settings.getMcpModel3d(), FORMA_SERVER])]);
        model3d?.serversChanged();
      })().finally(() => (formaSetup = null)));
      return { ok: true };
    } catch (e) {
      mainLog(`forma setup failed: ${logArg(e)}`);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // ---- Settings → Models & Providers → Accounts (shared/accounts.ts lists the sign-ins) ----
  // A CLI vendor needs its binary resolver and its account reader here (and its workspace command, if its accounts
  // can require one); an MCP vendor needs nothing but its entry.
  const cliAccounts: Record<string, { binary(): Promise<string | null>; status(binary: string): Promise<HiggsfieldCliStatus | OpenArtCliStatus>; setWorkspace?(binary: string, id: string): Promise<void> }> = {
    "higgsfield-cli": { binary: refreshHiggsCliBinary, status: (b) => getHiggsfieldCliStatus(b), setWorkspace: (b, id) => setHiggsfieldCliWorkspace(b, id) },
    "openart-cli": { binary: refreshOpenArtCliBinary, status: (b) => getOpenArtCliStatus(b) },
  };
  const cliAccount = (spec: AccountSignInSpec) => {
    const c = cliAccounts[spec.id];
    if (!c) throw new Error(`No CLI is wired for ${spec.id}.`);
    return c;
  };
  accounts = createAccounts({
    cli: {
      binary: (spec) => cliAccount(spec).binary(),
      status: (spec, binary) => cliAccount(spec).status(binary),
      setWorkspace: async (spec, binary, id) => {
        const set = cliAccount(spec).setWorkspace;
        if (!set) throw new Error(`The ${spec.cli?.name ?? spec.id} CLI has no workspace to choose.`);
        await set(binary, id);
      },
      signIn: (binary, args, opts) => startCliSignIn(binary, args, opts),
      run: (binary, args) => defaultCliRun(binary)(args, { timeoutMs: 30_000 }),
    },
    mcp,
    tripo: model3d?.tripoAccount ?? null,
    openJobs: (spec) => {
      const provider = accountJobProvider(spec);
      if (!provider) return 0;
      return jobLedger
        .snapshot()
        .jobs.filter((j) => (provider === "model3d" ? j.kind === "model3d" : j.provider === provider) && (isActiveJobState(j.state) || j.state === "interrupted"))
        .length;
    },
    changed: (rows) => {
      for (const w of BrowserWindow.getAllWindows()) {
        try {
          if (!w.isDestroyed()) w.webContents.send("accounts:changed", rows);
        } catch { /* a destroyed window must not break the broadcast */ }
      }
    },
    signInChanged: (spec) => {
      // Another account may offer other models and has other credits; the agents' MCP tools changed with an MCP sign-in.
      if (spec.mediaProvider) providers[spec.mediaProvider].refreshProbes?.();
      rediscoverMediaModels();
      broadcastModelsChanged();
      if (spec.kind === "mcp") {
        resetAllAgents();
        model3d?.serversChanged();
      }
    },
    log: (line) => mainLog(line),
  });
  // A job started or ended: the Accounts lines' "jobs still open" counts.
  jobLedger.subscribe(() => accounts?.jobsChanged());
  handle("accounts:list", (_e, fresh?: unknown) => accounts!.list(fresh === true));
  handle("accounts:signIn", (_e, id: unknown, opts?: unknown) =>
    accounts!.signIn(id, { switchAccount: !!(opts && typeof opts === "object" && (opts as { switchAccount?: unknown }).switchAccount === true) })
  );
  on("accounts:cancelSignIn", (_e, id: unknown) => accounts?.cancelSignIn(id));
  handle("accounts:signOut", (_e, id: unknown) => accounts!.signOut(id));
  handle("accounts:setWorkspace", (_e, id: unknown, workspaceId: unknown) => accounts!.setWorkspace(id, workspaceId));

  // ---- Refinement loops: bounded evaluate-and-correct loops over 3D Suite's models and Mograph Suite's videos ----
  // The judge is one call with a fresh context on the production's provider (a client per call, so a Stop aborts only
  // its own). Cards are the shared approval cards; a loop's run is a row in Generations.
  // The judge's model is named by the request, not by settings.getModel(): it is held to the team's list here,
  // when a loop starts and again at each call (the list may change while a loop is open).
  const notTeamModel = (model: string): string | null =>
    settings.allowedModel(model) === model ? null : `${model} is not one of the models your team has chosen.`;
  const refineController = registerRefine({
    handle,
    send: safeSend,
    backends: () => refineBackends,
    complete: (model, messages, maxTokens, signal) => {
      const apiKey = settings.getApiKey();
      if (!apiKey) throw new Error(apiKeyRequired());
      const refused = notTeamModel(model);
      if (refused) throw new Error(refused);
      return new ChatClient(apiKey, settings.getBaseUrl()).completeOnce(model, messages, maxTokens, signal);
    },
    refusesModel: notTeamModel,
    // The provider's listed prices, else Anthropic's published table (the one core prices its calls from).
    rates: (model) => {
      const listed = modelRatesCache.get(model);
      if (listed) return listed;
      const published = ratesFor(model);
      return published ? { input: published.input, output: published.output } : null;
    },
    sees: (model) => modelVisionCache.get(model) === true,
    productionDir: (id) => productions.productionFolder(id),
    // A goal picture named by a reference is that reference's picture.
    references: suiteReferences,
    shrinkPicture: (bytes, limit) => shrinkImageToJpeg(bytes, { decode: (b) => nativeImage.createFromBuffer(b) }, limit),
    requestApproval: (req, signal) => requestApprovalFromUser(req, signal),
    track: createSuiteJobs(jobLedger),
    log: (line) => mainLog(line),
  });
  // 3D Suite's two backends: a Forma model of the gallery, the open Blender scene. Each holds the suite while its loop
  // runs; the suite bar's Stop stops the loop.
  const suite3d = model3d;
  refineBackends.forma = createFormaRefineBackend({ suite: suite3d, builderModel: () => settings.getModel() || null, stopLoop: (id) => void refineController.stop(id), log: (line) => mainLog(line) });
  refineBackends.blender = createBlenderRefineBackend({ suite: suite3d, builderModel: () => settings.getModel() || null, productionDir: (id) => productions.productionFolder(id), stopLoop: (id) => void refineController.stop(id), log: (line) => mainLog(line) });

  // Every declared channel must be handled — catches contract drift.
  for (const channel of Object.keys(ipcContract)) {
    if (!ipcHandlers.has(channel)) {
      throw new Error(`IPC channel "${channel}" is declared in the contract but has no handler`);
    }
  }
}

// ---- window ---------------------------------------------------------------
// Window title-bar / taskbar icon. In dev it's read straight from the build
// resource; when packaged it's copied into resources/ by extraResources.
function appIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "icon.png")
    : path.join(__dirname, "../../build/icon.png");
}

/** Application menu (File → Settings…, standard Edit/View/Window roles). The
 *  app keeps its own Ctrl+= / Ctrl+- / Ctrl+0 zoom handling in
 *  before-input-event, so the View menu intentionally omits the zoom roles. */
/** Edit-menu undo/redo availability for the active production, kept in
 *  sync by the history broadcast (and on production load). */
let historyMenuState: { canUndo: boolean; canRedo: boolean } = { canUndo: false, canRedo: false };

function installApplicationMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "File",
      submenu: [
        {
          label: "Settings…",
          accelerator: "CmdOrCtrl+,",
          click: () => win?.webContents.send("menu:openSettings"),
        },
        { type: "separator" },
        { role: "quit", label: "Quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        // Document undo (app-wide history), not the native text role:
        // the focused window's workspace decides (in-field Ctrl+Z stays
        // with the field's own editing history; the menu and the global
        // shortcuts drive the document). No accelerator here — the
        // renderer owns Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y so text fields keep
        // their native editing undo.
        {
          label: "Undo",
          enabled: historyMenuState.canUndo,
          click: () => (BrowserWindow.getFocusedWindow() ?? win)?.webContents.send("menu:undo"),
        },
        {
          label: "Redo",
          enabled: historyMenuState.canRedo,
          click: () => (BrowserWindow.getFocusedWindow() ?? win)?.webContents.send("menu:redo"),
        },
{ type: "separator" },
        // Native undo/redo roles omitted: their accelerators would shadow
        // the renderer's document shortcuts; fields keep native Ctrl+Z.
        { type: "separator" },
        { role: "cut", label: "Cut" },
        { role: "copy", label: "Copy" },
        { role: "paste", label: "Paste" },
        { role: "selectAll", label: "Select All" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload", label: "Reload" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Toggle Full Screen" },
      ],
    },
    {
      role: "window",
      label: "Window",
      submenu: [{ role: "minimize", label: "Minimize" }, { role: "close", label: "Close" }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Whether saved bounds overlap any connected display. Guards against
 * restoring an off-screen window after a monitor was unplugged.
 */
function isBoundsVisible(x: number, y: number, width: number, height: number): boolean {
  try {
    const centerX = Math.floor(x + width / 2);
    const centerY = Math.floor(y + height / 2);
    return screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return centerX >= b.x && centerX < b.x + b.width && centerY >= b.y && centerY < b.y + b.height;
    });
  } catch {
    return true; // screen not ready in tests — don't block restore
  }
}

/** Persist the current window geometry. While maximized/fullscreen only the
 *  flag is stored so the previous normal bounds survive for un-maximize. */
function saveWindowState(): void {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized() || win.isFullScreen();
    if (maximized) {
      const prev = settings.getWindowState();
      settings.setWindowState({
        x: prev?.x ?? null,
        y: prev?.y ?? null,
        width: prev?.width ?? 1100,
        height: prev?.height ?? 780,
        isMaximized: true,
      });
      return;
    }
    const b = win.getNormalBounds?.() ?? win.getBounds();
    settings.setWindowState({ x: b.x, y: b.y, width: b.width, height: b.height, isMaximized: false });
  } catch {
    /* non-fatal — window metrics must never break quit */
  }
}

/** Build the detached window's boot URL — the dev-server URL or the packaged
 *  file URL, both carrying `?window=detached&target=…`. The rest of the context
 *  (production + frame) arrives over `canvas:context`. */
function detachedLoadUrl(target: DetachedCanvasContext["target"]): string {
  const query = `window=detached&target=${encodeURIComponent(target)}`;
  if (process.env.ELECTRON_RENDERER_URL) {
    const u = new URL(process.env.ELECTRON_RENDERER_URL);
    return `${u.origin}${u.pathname}?${query}`;
  }
  const file = pathToFileURL(path.join(__dirname, "../renderer/index.html")).toString();
  return `${file}?${query}`;
}

/** Recenter the detached window when the display it was on was unplugged, so a
 *  retarget never focuses an off-screen window. */
function ensureDetachedOnScreen(w: import("./detached-window.js").DetachedWindow): void {
  try {
    const bw = w as unknown as BrowserWindow;
    const b = bw.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const off = b.x >= wa.x + wa.width || b.x + b.width <= wa.x || b.y >= wa.y + wa.height || b.y + b.height <= wa.y;
    if (!off) return;
    const width = Math.min(b.width, wa.width - 80);
    const height = Math.min(b.height, wa.height - 80);
    bw.setBounds({
      x: wa.x + Math.round((wa.width - width) / 2),
      y: wa.y + Math.round((wa.height - height) / 2),
      width,
      height,
    });
  } catch {
    /* window metrics must never break focus */
  }
}

function createWindow() {
  const saved = settings.getWindowState();
  const restored = saved && saved.x !== null && saved.y !== null
    && isBoundsVisible(saved.x, saved.y, saved.width, saved.height)
    ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
    : saved
      ? { width: saved.width, height: saved.height }
      : { width: 1100, height: 780 };
  win = new BrowserWindow(testWindowOptions({
    ...restored,
    minWidth: 720,
    minHeight: 500,
    title: "Cascade",
    icon: appIconPath(),
    backgroundColor: "#111417",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  }));
  if (saved?.isMaximized) win.maximize();

  // Capture renderer errors/warnings into main.log — the renderer's console is
  // invisible when the dev console is minimized, so a render crash would
  // otherwise leave no trace.
  win.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    if (level >= 2) mainLog(`[renderer:${level === 3 ? "error" : "warn"}] ${message} (${sourceId}:${line})`);
  });

  installApplicationMenu();

  // Remember size/position across restarts. Resize/move fire continuously,
  // so debounce to a single write shortly after the user settles; close
  // saves synchronously as a final guarantee.
  let saveTimer: NodeJS.Timeout | null = null;
  const saveSoon = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; saveWindowState(); }, 500);
  };
  win.on("resize", saveSoon);
  win.on("move", saveSoon);
  win.on("maximize", saveSoon);
  win.on("unmaximize", saveSoon);
  win.on("close", () => saveWindowState());

  // Closing the main window takes the detached canvas with it (Spec 03) so it
  // never lingers as a zombie window after the app's primary surface is gone.
  // The Mograph recorder's hidden window must not outlive the app window.
  win.on("closed", () => { detached?.close(); mograph?.dispose(); model3d?.dispose(); });

  // Zoom shortcuts. Chromium's built-in binding misses Ctrl+= / Ctrl++ on
  // some layouts, so handle the whole family explicitly (and swallow the key
  // so it doesn't double-zoom).
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.control || input.alt || !win) return;
    const wc = win.webContents;
    const level = wc.getZoomLevel();
    const zoomTo = (next: number) => {
      wc.setZoomLevel(next);
      // Chromium doesn't fire a DOM resize for zoom changes, so tell the
      // renderer to re-rasterize (canvas backing stores) at the new factor.
      wc.send("zoom:changed");
    };
    if (input.key === "=" || input.key === "+") {
      event.preventDefault();
      zoomTo(nextPageZoomLevel(level, 0.5));
    } else if (input.key === "-" || input.key === "_") {
      event.preventDefault();
      zoomTo(nextPageZoomLevel(level, -0.5));
    } else if (input.key === "0") {
      event.preventDefault();
      zoomTo(0);
    }
  });
  // Pinch / Ctrl+wheel zoom also changes the zoom level; notify for those too.
  win.webContents.on("zoom-changed", () => win?.webContents.send("zoom:changed"));

  // Bringing the window forward cancels any attention flash and checks
  // whether an externally edited original was saved while the app was
  // backgrounded — if so the JPEG preview is re-encoded before the user
  // sees stale pixels.
  win.on("focus", () => {
    win?.flashFrame(false);
    void checkExternalEdits().catch((e) => reportCrash("checkExternalEdits", e));
  });

  // External links open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    const trusted = devUrl ? url.startsWith(devUrl) : url.startsWith("file://");
    if (!trusted) e.preventDefault();
  });

  // Right-click context menu: native edit menu for inputs/textareas (Cut/Copy/
  // Paste/Select All), and a save/copy/edit-externally menu for images.
  win.webContents.on("context-menu", (_e, params) => {
    if ((params.mediaType === "image" || params.mediaType === "video") && params.srcURL) {
      popMediaContextMenu(win!, { media: params.mediaType, src: params.srcURL, x: params.x, y: params.y });
      return;
    }
    if (params.isEditable) {
      Menu.buildFromTemplate([
        { role: "cut", label: "Cut", enabled: params.editFlags.canCut },
        { role: "copy", label: "Copy", enabled: params.editFlags.canCopy },
        { role: "paste", label: "Paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", label: "Select All", enabled: params.editFlags.canSelectAll },
      ]).popup();
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

app.whenReady().then(async () => {
  mainLog(`app ready — electron ${process.versions.electron}, chrome ${process.versions.chrome}, node ${process.versions.node}`);
  if (TEST_HIDDEN_NOTE) mainLog(TEST_HIDDEN_NOTE);
  // First chat inherits the default folder.
  const s = sessions.newSessionFile(settings.getWorkspace(), null, settings.getFollowProduction(), settings.getAutonomousByDefault());
  sessions.saveSession(s); // persist so the active chat shows in the sidebar
  chats.set(s.id, { session: s, agent: null, running: false, sendToken: 0 });
  curId = s.id;
  mcp = new McpManager(path.join(app.getPath("userData"), "mcp.json"));
  // Seed the bundled harness skills (spec/oracle/code) into the user skills
  // folder the first time, so the RPI workflow works out of the box and the
  // user can edit or delete them. In dev the bundled dir is app/skills; when
  // packaged it's resources/skills (extraResources).
  const bundledSkillsDir = app.isPackaged
    ? path.join(process.resourcesPath, "skills")
    : path.join(app.getAppPath(), "skills");
  seedSkills(path.join(app.getPath("userData"), "skills"), bundledSkillsDir);
  setThumbCacheDir(path.join(app.getPath("userData"), "thumb-cache"));
  // Video reference posters (`?thumb=1` on a clip) ride the same cache; wire
  // the ffmpeg seam so a middle frame can be extracted on demand.
  setVideoPosterDeps({
    resolveBin: resolveFfmpeg,
    run: (bin, argv) => runFfmpeg(bin, argv),
    probe: (bin, p) => probeMedia(bin, p),
  });
  // Generated clips arrive non-faststart (moov at EOF); remux on write so
  // node-view playback starts from the front instead of a tail seek.
  setFastStartDeps({
    resolveBin: resolveFfmpeg,
    run: (bin, argv) => runFfmpeg(bin, argv),
  });
  registerMediaProtocol();
  // The single detached canvas window (Spec 03), wired before registerIpc() so
  // its handlers always find a controller.
  detached = new DetachedCanvasController({
    preload: path.join(__dirname, "../preload/index.js"),
    createWindow: (opts) => {
      const bw = new BrowserWindow(testWindowOptions(opts as Electron.BrowserWindowConstructorOptions));
      // Same navigation hardening as the main window: external links open in the
      // default browser, and the renderer can never navigate off the app origin.
      bw.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) void shell.openExternal(url);
        return { action: "deny" };
      });
      bw.webContents.on("will-navigate", (e, url) => {
        const devUrl = process.env.ELECTRON_RENDERER_URL;
        const trusted = devUrl ? url.startsWith(devUrl) : url.startsWith("file://");
        if (!trusted) e.preventDefault();
      });
      return bw as unknown as import("./detached-window.js").DetachedWindow;
    },
    resolveLoadUrl: (ctx) => detachedLoadUrl(ctx.target),
    ensureVisible: ensureDetachedOnScreen,
    onClosed: () => {
      safeSend("window:detachedClosed", {});
    },
  });
  registerIpc();
  installCsp();
  // The Mograph recorder's hidden window has a session of its own (see STAGE_PARTITION):
  // it gets the same page policy and the same media protocol.
  const stageSession = session.fromPartition(STAGE_PARTITION);
  installCsp(stageSession);
  registerMediaProtocol(stageSession);
  // A first start (no key yet, no copy of the team's settings): wait a moment
  // for them, so the window opens on the team's provider and model. Any other
  // start looks in the background.
  const teamLook = teamStore?.refresh().catch(() => false);
  if (teamStore && !teamStore.current() && !settings.hasApiKey()) {
    await Promise.race([teamLook, new Promise((r) => setTimeout(r, 2500))]);
  }
  createWindow();
  // Connect MCP servers in the background; don't block window startup. Then fetch the chats' pictures that were
  // still being made when Cascade was closed (after the servers: OpenArt's are fetched through its MCP server).
  const mcpStarted = mcp.reload().catch(() => {});
  void mcpStarted.then(() => chatImages?.resume());
  // A new Cascade may name another Forma than the one this computer fetched (app/forma.lock.json, changed with
  // Publisher). Where Cascade set Forma up itself, it fetches that one now, in the background, and starts it in the
  // old one's place; a Forma of the user's own is left alone (forma-setup.ts). Nothing at start waits for it.
  formaFollowed =
    followForma({
      dir: formaDir(),
      entry: mcp.serverEntry(FORMA_SERVER),
      fetch: fetchForma,
      started: mcpStarted,
      // Chat's own Forma; a server that is turned off stays off. Chat's next agent offers the new one's tools.
      restart: async () => {
        await mcp.startServer(FORMA_SERVER);
        resetAgentsBetweenTurns();
      },
      log: mainLog,
    }) ?? formaFollowed;
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  // Never quit while any app window (e.g. a detached canvas on another monitor)
  // is still open (Spec 03).
  if (BrowserWindow.getAllWindows().length > 0) return;
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  mograph?.dispose();
  model3d?.dispose();
  void mcp?.shutdown();
});
