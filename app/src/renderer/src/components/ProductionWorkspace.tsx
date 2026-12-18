/**
 * Production Assistant workspace: production picker/creator on first entry,
 * then a 5-step pipeline view. Step 1 (script ingestion + shot table) is live;
 * later steps show their planned surface and keep persisted state (style).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { clipboardText } from "../clipboard.js";
import { TWEEN_KEY_IMGGEN, TWEEN_KEY_EDITGEN, TWEEN_KEY_EDITGEN_PREFIX, isImageModel, isVideoModel, modelOnSurface, styleFrameOverride, providerSupportsUpscale, unusableRefsMessage, wiredClips, providerSupportsVideoEdit,providerSupportsGenjutsu, isVideoEditFamilyMode, createShotSequence, sequenceOverlapReason, sequenceOutputMedia, sequenceSelectedTake, effectiveTimeline, reconcileTimelineShotMedia, type ProductionTimeline, type MediaProviderId, type Production, type ProductionMeta, type ProductionShot, type ShotColorTag, type OpenArtModelChoice, type SuggestedReference, type ReferenceCategory, type CustomRef, type VideoGenOptions, type RefSwap, type Retry720pAction, type VideoModelOptions, type CliModelSchema, type GenerationCostRequest, type GraphLayout, type GraphLayoutPatch, type GraphEditNode, type GraphVideoNode, type ReferenceImageGenOptions, type CharacterSheetGenOptions, type DetachedCanvasContext, type DetachedMographShow, type CanvasBusySnapshot, type CameraGridGenOptions, type CameraGridCutoutRequest, type CameraGridImportResult, type GraphSource, type ShotSequence, type HistoryCommitMeta, type ProductionHistoryState } from "../../../shared/ipc.js";
import { addRefTag, composePromptBoxes, parsePromptBoxes, refTagNames } from "../../../shared/prompt-grammar.js";
import { productionBrandOf } from "../../../shared/look.js";
import { applySavedRevision, isForCurrentProduction, isFresh, isStaleRevisionError, revOf, sameSnapshotExceptRev } from "../../../shared/snapshot-freshness.js";
import { findGeneration, generationInUse, generationInUseMessage } from "../../../shared/generations.js";
import { addTakeToAnimatic, animaticTakeUse, clipTakeOf, segmentTakeLabel, shotTakes } from "../../../shared/animatic-takes.js";
import { shotSegmentLetters } from "../../../shared/ipc/timeline.js";
import { formatReferenceUsage, referenceUsage } from "../../../shared/reference-usage.js";
import { ShotTable } from "./ShotTable.js";
import { MediaLightbox } from "./common/MediaLightbox.js";
import { HelpTip } from "./common/HelpTip.js";
import { useCtrlWheelZoom, zoomedSliderValue } from "./common/ctrl-wheel-zoom.js";
import { confirmDestructive } from "./ConfirmDialog.js";
import { importableImageDataUrl, beginImportableImageDataUrl } from "./production/image-downsample.js";
import { askReferenceSave, type ReferenceSaveChoice } from "./NamePromptDialog.js";
import { referenceCategoryCreator } from "./reference-category-create.js";
import { collisionFreeRefName } from "../../../shared/ref-names.js";
import { NodeGraphModal, type GraphRef } from "./NodeGraphModal.js";
import { filterTweenModels } from "./TweenTimelineModal.js";
import { TriplePrompt, type PromptContentHandle } from "./TriplePrompt.js";
import { TimelinePreview, cascadeMedia, ProdLog, type LogLine, formatRuntime, STEPS } from "./production/animatic.js";
import { TimelineEditor } from "./production/timeline-editor.js";
import { buildTimelineOverride, EMPTY_LOOP_REGION, reversedSourcesNeedingProxy, timelineTotalSec, type TimelineLoopRegion, type TimelineOverride } from "./production/timeline-preview.js";
import { ReferenceCategorySection, RefGenModal, CharacterBuilderSection, allPromptRefs, referenceNamesById, promptRefsForShot, shotStyleSelectValue, reorderRefGroup, uniqueRefName, runDescribeCardFlow, applyRefCard, applyCategoryTileSize, refTileSize } from "./production/references.js";
import { PromptSidePanel } from "./production/prompt-panel.js";
import { MagicCastReview } from "./production/magic-cast-review.js";
import { magicCastReviewCount, type MagicCastNeed } from "../../../shared/magic-refs.js";
import { askName } from "./NamePromptDialog.js";
import { BoardCard, EditBoardModal, StoryboardPdfModal, VideoGenModal } from "./production/boards.js";
import { OutdatedSection } from "./production/outdated.js";
import { pickableShots } from "./production/ShotPicker.js";
import { SequenceBarChrome, SequenceBarLayer, SequenceCreateStrip, type SequenceBarTarget } from "./production/sequence-bar.js";
import { SequenceGraphModal, errorWords, type SequenceVideoGenOpts, type SequenceEditVideoGenOpts } from "./production/sequence-graph.js";
import { PurgePreviewDialog, ReferenceTrashDialog } from "./production/reference-trash.js";
import { useReferenceBulk } from "./production/reference-bulk.js";
import type { ReferencePurgePreview, ReferencePurgeResult, ReferenceTrashListing } from "../../../shared/ipc.js";
import { ModelOptionsForm, pruneModelOptionValues, type ModelOptionValues } from "./ModelOptionsForm.js";
import { AssemblyPanel } from "./production/assembly.js";
import { ExpensesPanel } from "./production/expenses.js";
import { BrandSwatchRow } from "./production/brand.js";
import { uid } from "./production/hex.js";
import { usePersistedCollapsed } from "./production/persisted-state.js";
import { ImageSuite } from "../features/suite/ImageSuite.js";
import { MographWorkspace, type MographShow, type PanelUndo } from "../mograph/MographWorkspace.js";
import { Model3dWorkspace } from "../model3d/Model3dWorkspace.js";
import { PROD_TOOLS, keepMounted, readStoredPanel, storePanel, undoOwner, type KeptState, type ProdPanel } from "./production/prod-view.js";
import { SUITE_OPEN_EVENT, openImageSuite, takePendingSuiteSeed } from "../features/suite/suite-handoff.js";
import { MoodboardCanvas } from "../features/moodboard/MoodboardCanvas.js";
import { getMediaDefault, primeMediaDefaults, rememberMediaDefault, rememberedModel } from "./production/media-defaults.js";
import { bumpMediaRev } from "./production/media-rev.js";
import { StyleParamsForm } from "./production/style-params.js";
import { ImageResolutionSelect, ModelImageResolutionSelect } from "./production/ImageResolutionSelect.js";
import { GenButtonLabel, GenerationCostSuffix } from "./production/generation-cost-label.js";
import { isQuotableCostModel } from "./production/generation-cost.js";
import { primeModelParamDefaults, seedModelOptionValues } from "./production/model-param-defaults.js";
import { getPromptTemplate, primePromptTemplates } from "./production/prompt-templates.js";
import { SnippetsShelfHost } from "./snippets/SnippetsShelf.js";
import { primePromptSnippets } from "./snippets/snippet-store.js";
import { countByShot, genQueue, genKeys, nextRegenRound } from "./production/gen-queue.js";
import { renderShotPrompt, renderPromptText, promptRefsFor, promptContent, wiredPromptTarget, stripSharedSections, reconcileRefTags, classicVideoPromptText, classicVideoPromptPatch } from "../../../shared/graph/render.js";
import { editVideoGenNodeId, videoGenNodeId } from "../../../shared/ipc/graph.js";
import { setBrandEdge, setStyleEdge } from "../../../shared/graph/connect.js";
import { resolveSelectedOutput, resolveShotDisplay } from "../../../shared/selected-output.js";
import { isContiguousSelection, nextBoardSelection, orderedSelection, type BoardSelectMode } from "../../../shared/board-selection.js";
import { QueuePanel } from "./production/QueuePanel.js";
import { useQueueButton } from "./production/useQueueButton.js";
import { jobOpensNodeView, jobSuite, mographTab, suitesWorking } from "./production/queue-format.js";
import { fetchableRows, jobsToCanvasBusy, type GenerationRow, type GenerationSnapshot, type JobRecord, type LostGenerationJob, type PendingImageTarget, type PendingVideoTarget } from "../../../shared/ipc.js";
import { shotGenerationMarks } from "./production/generation-rows.js";
import { DraftProvider } from "./production/draft-ui.js";

/** One list for "no rows", so the drafts provider is not handed a new one each render. */
const EMPTY_GENERATION_ROWS: GenerationRow[] = [];
import { mergeGraphLayoutPatch } from "../../../shared/graph/layout.js";
import { pickGraphShotPatch } from "../../../shared/graph/shot-patch.js";
import { Cube3dIcon, EditIcon, ExpensesIcon, ImageIcon, MagicIcon, MagnifyIcon, MographIcon, MoodboardIcon, PlusIcon, RegenerateIcon, TrashIcon, XIcon } from "./icons.js";

/** Hard cap on the Step 2 style set. */
const MAX_STYLES = 5;

/** True when a key event lands in a text-editing surface (its own
 *  editing undo owns Ctrl+Z there; the document history must not fire).
 *  Mirrors the node graph's guard. */
function isEditingTarget(el: unknown): boolean {
  const node = el as HTMLElement | null;
  if (!node || typeof node.tagName !== "string") return false;
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return typeof node.closest === "function"
    && !!node.closest(".prompt-content-editor, .prod-ref-prompt-editor, .prod-graph-composer");
}

/** The one warning shown before any generation is deleted. */
const DELETE_GENERATION_WARNING =
  "Are you sure you want to delete this generation? This permanently removes it from your disk, but you can always access it again on your Higgsfield/OpenArt account.";

/** Shown before a shot sequence is deleted. The video clause is appended only
 *  when the sequence actually has a generated clip to preserve. */
const DELETE_SEQUENCE_WARNING =
  "Are you sure you want to delete this shot sequence? You can undo with Ctrl+Z.";
const DELETE_SEQUENCE_VIDEO_WARNING =
  "Are you sure you want to delete this shot sequence? Its generated video will be saved to your references under \"Shot Sequences\". You can undo with Ctrl+Z.";

/** Last video-generation attempt per surface target, remembered so the
 *  activity log's 720p-retry action can resubmit with identical settings
 *  (plus the freshly created _720p reference swaps). */
type VideoAttempt =
  | { surface: "classic"; shotId: string; opts: VideoGenOptions }
  | { surface: "videoNode"; shotId: string; nodeId: string; model: string; resolution: string; durationSec: number; params?: Record<string, string> }
  | { surface: "editVideoNode"; shotId: string; nodeId: string; model: string; resolution: string; durationSec: number; prompt: string; params?: Record<string, string> };

function videoAttemptKey(surface: VideoAttempt["surface"], shotId: string, nodeId?: string): string {
  return `${surface}:${shotId}:${nodeId ?? ""}`;
}

/** localStorage key remembering the production that was open, so switching to
 *  Chat and back resumes it instead of dropping the user on the picker. */
const LAST_PROD_KEY = "cascade.lastProduction";

function readLastProductionId(): string | null {
  try { return localStorage.getItem(LAST_PROD_KEY); } catch { return null; }
}
function rememberProduction(id: string | null): void {
  try {
    if (id) localStorage.setItem(LAST_PROD_KEY, id);
    else localStorage.removeItem(LAST_PROD_KEY);
  } catch { /* ignore */ }
}
/** A tool's icon in the nav (prod-view.ts's PROD_TOOLS). */
function ProdToolIcon({ panel }: { panel: ProdPanel }) {
  const p = { size: 14, className: "prod-step-icon" };
  switch (panel) {
    case "moodboard": return <MoodboardIcon {...p} />;
    case "image": return <ImageIcon {...p} />;
    case "mograph": return <MographIcon {...p} />;
    case "model3d": return <Cube3dIcon {...p} />;
    case "expenses": return <ExpensesIcon {...p} />;
  }
}
/** This window's localStorage, or null where it can't be reached. */
function safeLocalStorage(): Storage | null {
  try { return localStorage; } catch { return null; }
}

/** True while focus is inside a prompt editor (the classic side panel, the
 *  node composer, the Style/Brand boxes, or any tag chip within them), so an
 *  async prompt refresh must never overwrite what the user is typing. The
 *  Content box is a `contentEditable` (not a `TEXTAREA`), so the check is
 *  structural via `closest` as well as tag-name based — and defensively built
 *  so a missing DOM global can never throw: a throw here would be swallowed by
 *  the surrounding `.catch` and silently discard a fetched prompt. */
function isPromptTextarea(el: unknown): boolean {
  const node = el as HTMLElement | null;
  if (!node || typeof node.tagName !== "string") return false;
  if (node.tagName === "TEXTAREA") {
    const cls = node.classList;
    return typeof cls?.contains === "function"
      && (cls.contains("prod-board-prompt") || cls.contains("prod-prompt-drawer-text"));
  }
  return typeof node.closest === "function"
    && !!node.closest(".prompt-content-editor, .prod-ref-prompt-editor, .prod-graph-composer");
}

/** Collapsible Step 2 panel — one per Design section (Visual styles / Brand
 * identity / References) so each reads as its own block. Collapse state is
 * persisted per production so it survives step switches and app restarts. */
function DesignSection({ title, prodId, help, children }: {
  title: string;
  prodId: string;
  /** Section guidance shown from the "?" marker by the heading (Item 2). */
  help?: string;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = usePersistedCollapsed(`cascade.prod.${prodId}.design.${title}`);
  const open = !collapsed;
  return (
    <div className="prod-design-section">
      <button className="prod-design-head" onClick={() => setCollapsed(!collapsed)} aria-expanded={open}>
        <span className={"prod-caret" + (open ? " open" : "")}>▸</span>
        <span className="prod-design-title">{title}</span>
        {help && <HelpTip text={help} label={title} />}
      </button>
      {open && <div className="prod-design-body">{children}</div>}
    </div>
  );
}

/** The step-level error line: the last failed action's message with a dismiss
 *  button so a stale error doesn't linger at the top of a step. `overCanvas`:
 *  a node canvas covers the step, so the line floats above it instead (a
 *  Generate refused there would otherwise fail out of sight). */
function ErrorNotice({ message, onClear, overCanvas = false }: { message: string; onClear: () => void; overCanvas?: boolean }) {
  return (
    <div className={"prod-error" + (overCanvas ? " over-canvas" : "")} role="alert">
      <span className="error-text">{message}</span>
      <button className="prod-error-clear" onClick={onClear} title="Dismiss error" aria-label="Dismiss error">
        Clear
      </button>
    </div>
  );
}


/** Step 4 timeline surface: the preview monitor above, the multi-track
 *  editor below, one shared playhead between them. Owns the playback
 *  state so per-frame playhead updates re-render only this section. */
function TimelineSection({
  prodId, production, timelineOverride,
  proxyBySrc, onTimelineChange, onGenerateProxies, onImportAudio, onSaveAsReference, onDocUndo, onDocRedo, canUndo, canRedo,
}: {
  prodId: string;
  production: Production;
  timelineOverride: TimelineOverride;
  proxyBySrc: Readonly<Record<string, string>>;
  onTimelineChange: (timeline: ProductionTimeline, meta?: HistoryCommitMeta) => void;
  onDocUndo?: () => void;
  onDocRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onGenerateProxies: (srcRels?: string[]) => Promise<void>;
  onImportAudio: () => Promise<{ rel: string; name: string; durationSec: number | null } | null>;
  onSaveAsReference: (shotId: string, rel: string) => void;
}) {
  const [playheadSec, setPlayheadSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  // Loop In/Out region: marked in the editor (I/O keys + Loop
  // toggle), honored by the preview transport above.
  const [loopRegion, setLoopRegion] = useState<TimelineLoopRegion>(EMPTY_LOOP_REGION);
  // Playhead is view state (never in history): after an undo shortens
  // the timeline, clamp it back inside the restored document.
  const timelineTotal = production.timeline ? timelineTotalSec(production.timeline) : 0;
  useEffect(() => {
    setPlayheadSec((s) => Math.min(s, timelineTotal));
  }, [timelineTotal]);
  const seek = useCallback((sec: number) => {
    setPlaying(false);
    setPlayheadSec(sec);
  }, []);
  return (
    <>
      <TimelinePreview
        prodId={prodId}
        timelineOverride={timelineOverride}
        fps={Math.max(1, Math.round(production.assembly?.fps ?? 24))}
        playheadSec={playheadSec}
        onPlayheadChange={setPlayheadSec}
        playing={playing}
        onPlayingChange={setPlaying}
        onSaveAsReference={onSaveAsReference}
        loopRegion={loopRegion}
      />
      <TimelineEditor
        prodId={prodId}
        production={production}
        onTimelineChange={onTimelineChange}
        onDocUndo={onDocUndo}
        onDocRedo={onDocRedo}
        canUndo={canUndo}
        canRedo={canRedo}
        proxyBySrc={proxyBySrc}
        onGenerateProxies={onGenerateProxies}
        onImportAudio={onImportAudio}
        playheadSec={playheadSec}
        onSeek={seek}
        loopRegion={loopRegion}
        onLoopRegionChange={setLoopRegion}
      />
    </>
  );
}

export function ProductionWorkspace({ onOpenSettings, detached = null, onDetachedTitle, active = true, model = "", canSee }: {
  onOpenSettings?: () => void;
  /** The Production Assistant is the view on screen (App's tab). A hidden one's
   *  suites take no keyboard shortcuts. */
  active?: boolean;
  /** The model the Production Assistant and its suites use (Settings' model). */
  model?: string;
  /** That model reads pictures. */
  canSee?: boolean;
  /** When set, this workspace is rendered inside the detached canvas window
   *  (Spec 03): it loads the production directly, opens the requested canvas,
   *  follows the main window's frame selection, and hides its chrome. */
  detached?: DetachedCanvasContext | null;
  /** Detached only: report a human-readable `Production · Frame` title so the
   *  detached window's slim bar can show what it hosts. */
  onDetachedTitle?: (title: string) => void;
}) {
  const [list, setList] = useState<ProductionMeta[]>([]);
  const [prod, setProd] = useState<Production | null>(null);
  // App-wide undo (document-layer history in main): availability for the
  // open production + a restore tick the node graph uses to re-apply
  // live node positions after an undo/redo lands.
  const [histState, setHistState] = useState<ProductionHistoryState>({ canUndo: false, canRedo: false, depth: 0 });
  const [historyRestoreTick, setHistoryRestoreTick] = useState(0);
  /** One-shot history meta for the next whole-document save (saveField
   *  sets it; persistProduction consumes it synchronously). */
  const pendingSaveMetaRef = useRef<HistoryCommitMeta | undefined>(undefined);
  const [log, setLog] = useState<LogLine[]>([]);
  const videoAttemptsRef = useRef(new Map<string, VideoAttempt>());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // The tool in front of the page (Moodboard, a suite, Expenses), or null for the
  // page itself. One value, so opening one closes the others; each production
  // remembers its own (prod-view.ts). `suiteSeed` carries an "Open in Suite"
  // handoff from a popup; the Image Suite drains it.
  const [panel, setPanelState] = useState<ProdPanel | null>(null);
  const panelProdIdRef = useRef<string | null>(null);
  const showPanel = useCallback((next: ProdPanel | null) => {
    setPanelState(next);
    if (!detached && panelProdIdRef.current) storePanel(safeLocalStorage(), panelProdIdRef.current, next);
  }, [detached]);
  const [suiteSeed, setSuiteSeed] = useState<import("../features/suite/suite-types.js").SuiteSeed | null>(null);
  /** Mograph Suite and 3D Suite stay mounted (hidden) once opened, until another production opens. */
  const [kept, setKept] = useState<KeptState>({ prodId: null, panels: [] });
  /** Undo/Redo of the tool in front when it owns them (Mograph Suite's video): its
   *  state for the header buttons, its actions in a ref. */
  const panelUndoRef = useRef<PanelUndo | null>(null);
  const [panelUndo, setPanelUndo] = useState({ canUndo: false, canRedo: false });
  const onPanelUndo = useCallback((u: PanelUndo | null) => {
    panelUndoRef.current = u;
    const canUndo = !!u?.canUndo;
    const canRedo = !!u?.canRedo;
    setPanelUndo((prev) => (prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo }));
  }, []);
  /** Detached canvas window state (Spec 03) — the main window guards its own
   *  graph as read-only while the detached window hosts it. */
  const [detachedWindow, setDetachedWindow] = useState<import("../../../shared/ipc/window.js").DetachedCanvasState | null>(null);
  // A popup's "Open in Suite": open the panel and hand over its setup.
  useEffect(() => {
    const onOpen = () => {
      const pending = takePendingSuiteSeed();
      if (pending) setSuiteSeed(pending.seed);
      showPanel("image");
      // The node graph / sequence canvas / frame lightbox render OVER the
      // step content — without closing them the suite opens invisibly
      // underneath and "Edit in Suite" from a graph take does nothing.
      setGraphShotId(null);
      setSeqCanvasId(null);
      setBoardZoomId(null);
    };
    window.addEventListener(SUITE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SUITE_OPEN_EVENT, onOpen);
  }, [showPanel]);
  // creation form
  const [newName, setNewName] = useState("");
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  // step 1 form
  const [gdocUrl, setGdocUrl] = useState("");
  const [source, setSource] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  // step 2: per-style refinement (tracks which style card is refining)
  const [refiningStyleId, setRefiningStyleId] = useState<string | null>(null);
  /** Reference tile whose "+ card" vision draft is in flight (Drafting state). */
  const [describingRefId, setDescribingRefId] = useState<string | null>(null);
  // step 2: generating a style from an imported/pasted image (spinner on buttons)
  const [styleImgBusy, setStyleImgBusy] = useState(false);
  const [stylePresets, setStylePresets] = useState<{ name: string; prompt: string; file: string }[]>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const presets = await window.cascade.listStylePresets?.();
        if (live && Array.isArray(presets)) setStylePresets(presets);
      } catch { /* presets are an enhancement - the section works without them */ }
    })();
    return () => { live = false; };
  }, []);
  // Ref mirror of styleImgBusy for re-entry guards inside async flows, where
  // the render-scope state value is frozen at call time.
  const styleImgBusyRef = useRef(false);
  const markStyleImgBusy = useCallback((v: boolean) => {
    styleImgBusyRef.current = v;
    setStyleImgBusy(v);
  }, []);
  // step 2: which style card is generating/uploading its frame (look anchor)
  const [styleFrameBusy, setStyleFrameBusy] = useState<string | null>(null);
  /** Style ids whose pending style-frame job is being rechecked. */
  const [styleRecheckIds, setStyleRecheckIds] = useState<Set<string>>(new Set());
  // step 2: enlarged style-frame image (lightbox), or null when closed
  const [styleZoom, setStyleZoom] = useState<string | null>(null);
  // step 2: set when the active chat model can't see images (shows a popup)
  const [visionWarnModel, setVisionWarnModel] = useState<string | null>(null);
  // Re-render when any generation queue changes so surfaces that read
  // `genQueue.status(key)` during render (the style frames) show live counts.
  const [, bumpGenQueue] = useReducer((n: number) => n + 1, 0);
  useEffect(() => genQueue.subscribe(bumpGenQueue), []);
  // step 3: board generation
  const [frameZoom, setFrameZoom] = useState(250);
  // step 2: Design panel column width — the bottom "Panel width" slider,
  // modeled on Step 3's Frame size bar (UI-only, like frameZoom).
  const [designPanelWidth, setDesignPanelWidth] = useState(1100);
  // step 1: Script panel uniform zoom (%) — the bottom "Script zoom" slider,
  // same fixed bar as Steps 2/3 (UI-only, like frameZoom).
  const [scriptZoom, setScriptZoom] = useState(100);
  // Ctrl+wheel over the Script / Storyboard panels steps those panels' own
  // zoom sliders (same ranges as their bottom bars); anywhere else the
  // gesture falls through to the whole-page zoom.
  const scriptZoomPanelRef = useCtrlWheelZoom<HTMLElement>((f) => setScriptZoom((z) => zoomedSliderValue(z, f, 80, 180)));
  const frameZoomPanelRef = useCtrlWheelZoom<HTMLDivElement>((f) => setFrameZoom((z) => zoomedSliderValue(z, f, 180, 440)));
  const [boardsBusy, setBoardsBusy] = useState(false);
  // Step 3: whether the Audio/Visual direction boxes render under each frame.
  const [showBoardText, setShowBoardText] = useState(true);
  /** Shot ids currently regenerating (a Set so several frames can run in parallel). */
  const [regenIds, setRegenIds] = useState<Set<string>>(new Set());
  /** Per-shot count of regen clicks waiting behind the running batch. Reads as
   *  "Generating… (N queued)" on the frame buttons. */
  const [regenQueued, setRegenQueued] = useState<Record<string, number>>({});
  /** Shot ids whose pictures still rendering are being fetched. */
  const [recheckIds, setRecheckIds] = useState<Set<string>>(new Set());
  /** Shot ids whose videos still rendering are being fetched. */
  const [videoRecheckIds, setVideoRecheckIds] = useState<Set<string>>(new Set());
  /** A "Fetch generations" pass (everything still rendering + disk recovery) is running. */
  const [fetchGenerationsBusy, setFetchGenerationsBusy] = useState(false);
  // Regeneration batches are dispatched via `regenerateBoards` (one shared
  // production → parallel workers → a single save). Overlapping batches would
  // each load/save the whole production and clobber each other, so batches run
  // strictly one at a time; every extra click during a run joins the next
  // round (distinct shots stay parallel within one batch, repeats get their
  // own round).
  const regenRunningRef = useRef(false);
  const regenPendingRef = useRef<string[]>([]);
  // Per-shot thumbnail cache-busters: bumping one shot reloads only that
  // card's thumbnail (BoardCard's effect depends on its own bust value).
  // `boardBustAll` is the global epoch for bulk changes (generate-all,
  // reorder, import-scan) that genuinely touch every frame.
  const [boardBustMap, setBoardBustMap] = useState<Record<string, number>>({});
  const [boardBustAll, setBoardBustAll] = useState(0);
  const bustOne = useCallback((shotId: string) => {
    setBoardBustMap((prev) => ({ ...prev, [shotId]: (prev[shotId] ?? 0) + 1 }));
  }, []);
  const bustMany = useCallback((ids: string[]) => {
    setBoardBustMap((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = (next[id] ?? 0) + 1;
      return next;
    });
  }, []);
  const bustAll = useCallback(() => { setBoardBustAll((b) => b + 1); }, []);
  const boardBustFor = useCallback((shotId: string) => (boardBustMap[shotId] ?? 0) + boardBustAll * 1_000_000, [boardBustMap, boardBustAll]);
  const [boardDragId, setBoardDragId] = useState<string | null>(null);
  const [boardDropTarget, setBoardDropTarget] = useState<string | null>(null);
  const boardDragRef = useRef<string | null>(null);
  const [magicBusy, setMagicBusy] = useState(false);
  /** Cast & Sets review modal visibility + the entity currently saving. */
  const [castReviewOpen, setCastReviewOpen] = useState(false);
  const [castBusy, setCastBusy] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  /** Reference ids with a delete in flight — guards double-clicks while the
   *  atomic main-side delete runs. */
  const [removingRefIds, setRemovingRefIds] = useState<Set<string>>(new Set());
  /** The project Trash as main last read it from disk (count and size for
   *  the panel's Trash button, the items for its dialog). */
  const [refTrash, setRefTrash] = useState<ReferenceTrashListing | null>(null);
  const [refTrashOpen, setRefTrashOpen] = useState(false);
  const [refTrashBusy, setRefTrashBusy] = useState<string | null>(null);
  const [refTrashErr, setRefTrashErr] = useState<string | null>(null);
  /** The "Purge unused references" dialog: null = closed. `prodId` is the
   *  project the preview was worked out for. */
  const [refPurge, setRefPurge] = useState<{ prodId: string; preview: ReferencePurgePreview | null; busy: boolean; error: string | null; result: Pick<ReferencePurgeResult, "purged" | "skipped"> | null } | null>(null);
  /** A purge, restore or Empty Trash is under way (a ref, not state: the
   *  second click of a double-click lands before any re-render). */
  const refTrashWorking = useRef(false);
  /** References whose delete is still asking (the usage check, then the
   *  question): a second click on the same one does nothing meanwhile. */
  const refDeleteAsking = useRef(new Set<string>());
  /** Reference cards with a picture import in flight (a ref, not state: the
   *  second click of a double-click lands before any re-render). */
  const refImportsRef = useRef(new Set<string>());
  /** Why the last picture import into a reference card failed. Shown beside
   *  the cards (References section, Moodboard), not at the top of the Design
   *  page where it would be scrolled out of sight. */
  const [refImportErr, setRefImportErr] = useState<string | null>(null);
  const refImportErrRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (refImportErr) refImportErrRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [refImportErr]);
  const [mediaOk, setMediaOk] = useState<boolean | null>(null);
  const [mediaModels, setMediaModels] = useState<OpenArtModelChoice[]>([]);
  /** The dropdowns' remembered last choices are async-loaded once — the
   *  prod.openArt seed below waits for them so a fresh production starts at
   *  the last chosen model, not whatever loaded first. */
  const [mediaDefaultsReady, setMediaDefaultsReady] = useState(false);
  /** Active media provider display name (global setting). */
  const [mediaProviderName, setMediaProviderName] = useState<string>("OpenArt");
  /** Active media provider id — tracked so model lists refetch when the
   *  provider is switched in Settings while the workspace is open. */
  const [mediaProviderId, setMediaProviderId] = useState<MediaProviderId>("openart");

  // Live volume targets for the inline preview players (so the sliders can
  // adjust playback volume during the drag, not just after release).

  // step 3: per-frame AI edit (modal open on this shot id); edits run in the
  // background so more can be queued while others generate.
  const [editShotId, setEditShotId] = useState<string | null>(null);
  const [editBusyIds, setEditBusyIds] = useState<string[]>([]);
  // Per-shot video generation: modal opens on this shot id; generation runs in
  // the background (videoBusyIds tracks in-flight shots for button spinners).
  const [videoShotId, setVideoShotId] = useState<string | null>(null);
  const [videoBusyIds, setVideoBusyIds] = useState<string[]>([]);
  // Step 3 node graph generations also run in the background: the graph modal
  // (and its node views) unmount when the user moves elsewhere, so in-flight
  // state lives here — keyed per shot — so reopening the graph still shows
  // "Generating…". Sets survive step switches and shot switches.
  const [nodeImageBusyIds, setNodeImageBusyIds] = useState<Set<string>>(new Set());
  const [nodeVideoBusyIds, setNodeVideoBusyIds] = useState<Set<string>>(new Set());
  const [nodeEditVideoBusyIds, setNodeEditVideoBusyIds] = useState<Set<string>>(new Set());
  const [nodeEditBusyIds, setNodeEditBusyIds] = useState<Set<string>>(new Set());
  /** In-betweener block currently generating, keyed by shot id → block id. */
  const [tweenBusyByShot, setTweenBusyByShot] = useState<Record<string, string>>({});
  /** Shot ids with a stitch/unstitch in flight. */
  const [tweenStitchingIds, setTweenStitchingIds] = useState<Set<string>>(new Set());
  // Step 3 storyboard-PDF export dialog (layout + version + logo options).
  const [pdfOpen, setPdfOpen] = useState(false);
  // Step 2 reference-image generation/edit modal. `refId` preselects edit mode
  // (that reference becomes the AI source); `categoryId` defaults the generate
  // mode's target category.
  const [refGen, setRefGen] = useState<{ categoryId?: string; refId?: string } | null>(null);
  const [promptShotId, setPromptShotId] = useState<string | null>(null);
  const [focusedPrompt, setFocusedPrompt] = useState("");
  // Which shot `focusedPrompt` belongs to. The side panel and the node graph
  // are two views of ONE prompt; rendering it under the wrong shot is the
  // "shows the other frame's prompt" bug. Deriving the displayed value only
  // when this matches the focused shot makes a cross-shot display impossible,
  // regardless of which async path last wrote `focusedPrompt`.
  const [focusedPromptShot, setFocusedPromptShot] = useState<string | null>(null);
  /** Set the live prompt together with the shot it belongs to. */
  function setPromptForShot(shotId: string | null, text: string) {
    setFocusedPromptShot(shotId);
    setFocusedPrompt(text);
  }

  // Storyboard multi-selection (UI-only, never persisted): plain click
  // re-anchors, Shift-click extends the range over the flattened storyboard
  // order, Ctrl/Cmd-click toggles individual panels, Esc clears it. A
  // contiguous selection can become a shot sequence; any selection can be
  // exported as a style-frame PDF. The focused shot (`promptShotId`) stays
  // put while a selection is being built so the prompt panel doesn't jump.
  // The transitions live in the pure `board-selection` helper.
  const [seqSelection, setSeqSelection] = useState<Set<string>>(() => new Set());
  const seqAnchorRef = useRef<string | null>(null);
  /** The board grid the sequence bar layer measures card rects against. */
  const boardsGridRef = useRef<HTMLDivElement | null>(null);
  const selectFrame = useCallback((id: string, mode: BoardSelectMode) => {
    const order = (prodRef.current?.scenes ?? []).flatMap((sc) => sc.shots.map((s) => s.id));
    setSeqSelection((prev) => {
      const next = nextBoardSelection(order, prev, seqAnchorRef.current, id, mode);
      seqAnchorRef.current = next.anchor;
      return next.selection;
    });
  }, []);
  // Step 3: export the selected panels as a style-frame PDF (one frame per
  // page, storyboard order). The Save dialog + a log line report the
  // result; a selection with no framed panel surfaces as an error notice.
  const [styleFramePdfBusy, setStyleFramePdfBusy] = useState(false);
  async function exportStyleFrames() {
    const current = prodRef.current;
    if (!current || styleFramePdfBusy) return;
    const shotIds = orderedSelection(current.scenes.flatMap((sc) => sc.shots.map((s) => s.id)), seqSelection);
    if (!shotIds.length) return;
    setStyleFramePdfBusy(true);
    setErr(null);
    try {
      await window.cascade.exportStyleFramePdf(current.meta.id, { shotIds });
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setStyleFramePdfBusy(false);
    }
  }
  const clearSeqSelection = useCallback(() => {
    seqAnchorRef.current = null;
    setSeqSelection((prev) => (prev.size ? new Set() : prev));
  }, []);
  // Drop vanished shots so a stale id can never widen a later Shift-click range.
  useEffect(() => {
    setSeqSelection((prev) => {
      if (!prev.size) return prev;
      const live = new Set((prodRef.current?.scenes ?? []).flatMap((sc) => sc.shots.map((s) => s.id)));
      const next = new Set<string>();
      for (const id of prev) if (live.has(id)) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, [prod?.scenes]);
  useEffect(() => {
    if (!seqSelection.size) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isPromptTextarea(e.target)) clearSeqSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seqSelection.size, clearSeqSelection]);

  // The storyboard's enlarged-frame lightbox: which shot's full frame is on
  // screen (null = closed). Owned here, not per-card, so ← / → can step the
  // lightbox to a neighbouring shot (a card only knows its own shot).
  const [boardZoomId, setBoardZoomId] = useState<string | null>(null);
  // Step 3 node graph: opens for the focused shot; overlays the storyboard.
  const [graphShotId, setGraphShotId] = useState<string | null>(null);
  // The shot sequence's own node canvas (Spec 06): one sequence open at a time.
  const [seqCanvasId, setSeqCanvasId] = useState<string | null>(null);
  /** `${sequenceId}:${nodeId}` with a clip generation in flight. */
  const [seqBusyIds, setSeqBusyIds] = useState<Set<string>>(() => new Set());
  const promptSaveQueue = useRef(Promise.resolve());
  const latestPromptRef = useRef<Record<string, string>>({});
  const promptCacheRef = useRef<Record<string, string>>({});
  // Current side-panel / graph focus, mirrored in refs so async completions
  // (style/brand/text saves resolving after a frame switch) can check what is
  // STILL focused instead of trusting their stale render closure — writing
  // another shot's prompt into the live editor is what stuck the side panel
  // on the wrong frame. Rule: the cache follows the shot, the editor follows
  // the focus.
  const promptShotIdRef = useRef<string | null>(null);
  promptShotIdRef.current = promptShotId;
  const seqCanvasIdRef = useRef<string | null>(null);
  seqCanvasIdRef.current = seqCanvasId;
  const detachedWindowRef = useRef(detachedWindow);
  detachedWindowRef.current = detachedWindow;
  const graphShotIdRef = useRef<string | null>(null);
  graphShotIdRef.current = graphShotId;
  /** Newest Production.rev applied so far. Whole-object IPC snapshots with an
   *  older rev are stale (e.g. a prompt save produced before an insert/delete
   *  resolving after it) and must not overwrite newer structural state — that
   *  stale overwrite resurrected deleted "ghost" shots and broke prompt editing
   *  until restart. */
  const prodRevRef = useRef(0);
  /** Consecutive prompt-refetch failures per shot (Fix D retry cap). Reset on
   *  success so a persistently-missing shot can't bust in a tight loop. */
  const promptRetryRef = useRef<Record<string, number>>({});
  /** The shot whose effective prompt was last written into the live editor.
   *  A frame switch must ALWAYS populate the new shot even if a prompt
   *  textarea still holds DOM focus (React reuses the same element across
   *  shots): otherwise the focused-textarea guard below returns early, the
   *  fetch is skipped, and the side panel stays blank on the new frame. The
   *  guard only protects the SAME shot's editor from a round-trip clobber. */
  const lastLoadedPromptShotRef = useRef<string | null>(null);
  // Latest production kept in a ref (updated every render) so effect-registered
  // listeners — the Ctrl+V paste handlers — never write stale field state back
  // over newer saves (e.g. dismissing a suggestion, then pasting an image used
  // to resurrect the dismissed suggestion from the stale closure).
  const prodRef = useRef<Production | null>(prod);
  prodRef.current = prod;

  // Board cards are memoized, so their callback props must keep a stable
  // identity — otherwise every card re-renders on unrelated state changes
  // (opening the node graph, shelf updates, etc.), which is the bulk of the
  // cost on large productions. These delegates read the current render's
  // closures through a ref, so they are stable AND never stale.
  const boardHandlerRef = useRef<{
    regenerate: (id: string) => void;
    recheck: (id: string) => void;
    recheckVideo: (id: string) => void;
    clearPending: (id: string, kind: "image" | "video") => void;
    acknowledgeArrived: (id: string) => void;
    importFrame: (id: string) => void;
    openGraph: (id: string) => void;
    edit: (id: string) => void;
    video: (id: string) => void;
    textChange: (id: string, patch: { audio: string; visual: string }) => void;
    promptFocus: (id: string, prompt: string) => void;
    frameSelect: (id: string, mode: BoardSelectMode) => void;
    dropFrame: (id: string, source: { prodId: string; shotId: string; number: number }) => void;
    dropFiles: (id: string, files: FileList | File[]) => void;
    promoteHistory: (id: string, framePath: string) => void;
    deleteGeneration: (id: string, rel: string) => void;
    saveAsReference: (id: string, rel: string) => void;
    videoStillSaved: (next: Production) => void;
    reorderDragStart: (id: string, e: React.DragEvent) => void;
    reorderDrop: (id: string, e: React.DragEvent) => void;
    reorderDragOver: (id: string) => void;
    reorderDragEnd: () => void;
    insertAfter: (id: string) => void;
    remove: (id: string) => void;
    toggleDisabled: (id: string) => void;
    setColorTag: (id: string, tag: ShotColorTag | undefined) => void;
    zoomChange: (id: string | null) => void;
    zoomNavigate: (id: string, dir: -1 | 1) => void;
  }>(null as never);
  boardHandlerRef.current = {
    regenerate: (id) => void regenBoard(id),
    recheck: (id) => void recheckBoard(id),
    recheckVideo: (id) => void recheckVideo(id),
    clearPending: (id, kind) => void clearPending(id, kind),
    acknowledgeArrived: (id) => void acknowledgeGenerationRows(generationMarks(id).arrived).catch(() => {}),
    importFrame: (id) => void importFrames(id),
    // Focus first: the graph composer reads the prompt scoped to
    // promptShotId, so opening for an unfocused shot must move focus to it
    // (the side-panel Nodes button never needs this — its shot is focused).
    openGraph: (id) => { focusPrompt(id, ""); setGraphShotId(id); },
    edit: (id) => setEditShotId(id),
    video: (id) => setVideoShotId(id),
    textChange: (id, patch) => void saveShotText(id, patch),
    promptFocus: (id, prompt) => focusPrompt(id, prompt),
    frameSelect: (id, mode) => selectFrame(id, mode),
    dropFrame: (id, source) => void dropFrameAsReference(id, source),
    dropFiles: (id, files) => void dropBoardFiles(id, files),
    promoteHistory: (id, framePath) => void promoteHistory(id, framePath),
    deleteGeneration: (id, rel) => deleteGeneration(id, rel),
    saveAsReference: (id, rel) => saveAsReference(id, rel),
    videoStillSaved: (next) => { applySnapshot(next); void refreshList(); },
    reorderDragStart: (id, e) => {
      boardDragRef.current = id;
      setBoardDragId(id);
      e.dataTransfer.setData("application/x-cascade-shot-order", id);
      e.dataTransfer.effectAllowed = "move";
    },
    reorderDrop: (targetId) => {
      const src = boardDragRef.current;
      setBoardDropTarget(null);
      setBoardDragId(null);
      boardDragRef.current = null;
      if (!src || src === targetId) return;
      reorderShot(src, targetId);
    },
    reorderDragOver: (id) => { if (boardDropTarget !== id) setBoardDropTarget(id); },
    reorderDragEnd: () => {
      setBoardDropTarget(null);
      setTimeout(() => {
        if (boardDragRef.current) { setBoardDragId(null); boardDragRef.current = null; }
      }, 0);
    },
    insertAfter: (id) => {
      const current = prodRef.current;
      if (!current) return;
      const flat = current.scenes.flatMap((sc) => sc.shots.map((shot) => ({ sc, shot })));
      const i = flat.findIndex(({ shot }) => shot.id === id);
      if (i >= 0) insertBlankShot(flat, i);
    },
    remove: (id) => deleteBoardShot(id),
    toggleDisabled: (id) => toggleShotDisabled(id),
    setColorTag: (id, tag) => setShotColorTag(id, tag),
    zoomChange: (id) => setBoardZoomId(id),
    zoomNavigate: (id, dir) => {
      const current = prodRef.current;
      if (!current) return;
      const flat = current.scenes.flatMap((sc) => sc.shots);
      const i = flat.findIndex((s) => s.id === id);
      if (i < 0) return;
      // Skip frameless shots: a blank panel has nothing to enlarge (its zoom
      // button is disabled), so stepping onto one would strand the lightbox.
      // "Has a frame" resolves through the shared display (pipe, else legacy).
      for (let j = i + dir; j >= 0 && j < flat.length; j += dir) {
        const s = flat[j];
        if (resolveShotDisplay(s).path) { setBoardZoomId(s.id); return; }
      }
    },
  };
  const boardActions = useMemo(() => ({
    onRegenerate: (id: string) => boardHandlerRef.current.regenerate(id),
    onRecheck: (id: string) => boardHandlerRef.current.recheck(id),
    onRecheckVideo: (id: string) => boardHandlerRef.current.recheckVideo(id),
    onClearPending: (id: string, kind: "image" | "video") => boardHandlerRef.current.clearPending(id, kind),
    onAcknowledgeArrived: (id: string) => boardHandlerRef.current.acknowledgeArrived(id),
    onImport: (id: string) => boardHandlerRef.current.importFrame(id),
    onOpenGraph: (id: string) => boardHandlerRef.current.openGraph(id),
    onEdit: (id: string) => boardHandlerRef.current.edit(id),
    onVideo: (id: string) => boardHandlerRef.current.video(id),
    onTextChange: (id: string, patch: { audio: string; visual: string }) => boardHandlerRef.current.textChange(id, patch),
    onPromptFocus: (id: string, prompt: string) => boardHandlerRef.current.promptFocus(id, prompt),
    onFrameSelect: (id: string, mode: BoardSelectMode) => boardHandlerRef.current.frameSelect(id, mode),
    onDropFrame: (id: string, source: { prodId: string; shotId: string; number: number }) => boardHandlerRef.current.dropFrame(id, source),
    onDropFiles: (id: string, files: FileList | File[]) => boardHandlerRef.current.dropFiles(id, files),
    onPromoteHistory: (id: string, framePath: string) => boardHandlerRef.current.promoteHistory(id, framePath),
    onDeleteGeneration: (id: string, rel: string) => boardHandlerRef.current.deleteGeneration(id, rel),
    onSaveAsReference: (id: string, rel: string) => boardHandlerRef.current.saveAsReference(id, rel),
    onVideoStillSaved: (next: Production) => boardHandlerRef.current.videoStillSaved(next),
    onReorderDragStart: (id: string, e: React.DragEvent) => boardHandlerRef.current.reorderDragStart(id, e),
    onReorderDrop: (id: string, e: React.DragEvent) => boardHandlerRef.current.reorderDrop(id, e),
    onReorderDragOver: (id: string) => boardHandlerRef.current.reorderDragOver(id),
    onReorderDragEnd: () => boardHandlerRef.current.reorderDragEnd(),
    onInsertAfter: (id: string) => boardHandlerRef.current.insertAfter(id),
    onDelete: (id: string) => boardHandlerRef.current.remove(id),
    onToggleDisabled: (id: string) => boardHandlerRef.current.toggleDisabled(id),
    onSetColorTag: (id: string, tag: ShotColorTag | undefined) => boardHandlerRef.current.setColorTag(id, tag),
    onZoomChange: (id: string | null) => boardHandlerRef.current.zoomChange(id),
    onZoomNavigate: (id: string, dir: -1 | 1) => boardHandlerRef.current.zoomNavigate(id, dir),
  }), []);

  // ---- Shot-sequence storyboard chrome (accent bars + create strip) ----
  // While a range is being built the strip owns the slot space (the bars step
  // aside, so the two never overlap); once created/cleared the bars return.
  // Only an unbroken run can become a sequence; a ctrl-clicked (gappy)
  // selection keeps the normal sequence bars and feeds the PDF export.
  const showCreateStrip = seqSelection.size >= 2
    && isContiguousSelection((prod?.scenes ?? []).flatMap((sc) => sc.shots.map((s) => s.id)), seqSelection);
  // Which references are tag-cited or wired into a node anywhere in the
  // production — drives the in-use badge on Design/moodboard tiles.
  const refUsage = useMemo(() => (prod ? referenceUsage(prod) : undefined), [prod]);
  /** What the suites' @ menus offer (Mograph Suite, 3D Suite): the production's references, as every prompt's. */
  const suiteRefs = useMemo(() => (prod ? allPromptRefs(prod) : []), [prod]);
  // Design's palette, font and styles, for Mograph Suite's "Use production brand".
  const suiteBrand = useMemo(() => (prod ? productionBrandOf(prod) : null), [prod]);
  const suiteShots = useMemo(() => (prod ? pickableShots(prod) : []), [prod]);
  const seqMemberIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of prod?.shotSequences ?? []) for (const id of s.shotIds) set.add(id);
    return set;
  }, [prod?.shotSequences]);
  const seqBarTargets = useMemo((): SequenceBarTarget[] => {
    if (!prod) return [];
    const flat = prod.scenes.flatMap((sc) => sc.shots);
    const live = new Set(flat.map((s) => s.id));
    if (showCreateStrip) {
      const ids = flat.map((s) => s.id).filter((id) => seqSelection.has(id));
      return [{
        key: "__create__",
        shotIds: ids,
        render: (i, n) =>
          i === n - 1 ? (
            <SequenceCreateStrip
              frameCount={ids.length}
              reason={sequenceOverlapReason(ids, prod.shotSequences ?? [])}
              onCreate={createSequenceFromSelection}
              onCancel={clearSeqSelection}
            />
          ) : null,
      }];
    }
    const bars: SequenceBarTarget[] = [];
    for (const seq of prod.shotSequences ?? []) {
      const ids = seq.shotIds.filter((id) => live.has(id));
      if (!ids.length) continue;
      bars.push({
        key: seq.id,
        shotIds: ids,
        render: (i) => (
          <SequenceBarChrome
            seq={seq}
            frameCount={ids.length}
            outputMedia={sequenceOutputMedia(seq, { shots: flat, refs: prod.references })?.kind ?? null}
            collapsed={i > 0}
            onOpen={openSequence}
            onToggle={toggleSequence}
            onDelete={deleteSequence}
            onAccent={setSequenceAccent}
          />
        ),
      });
    }
    return bars;
  }, [prod, seqSelection, showCreateStrip]);

  const refreshList = useCallback(async () => {
    try { setList(await window.cascade.listProductions()); } catch {}
  }, []);

  useEffect(() => {
    void refreshList();
    const off = window.cascade.onProductionEvent((e) => {
      setLog((prev) => [...prev.slice(-200), { id: e.id, at: new Date().toLocaleTimeString(), message: e.message, level: e.level, ...(e.action ? { action: e.action } : {}) }]);
    });
    return off;
  }, [refreshList]);

  // External edit: when the high-quality original is edited in Photoshop etc.,
  // main re-encodes the JPEG preview on window focus and notifies here — bump
  // only that frame's cache-buster and reload the production so it shows.
  useEffect(() => {
    const off = window.cascade.onBoardExternalUpdate(async (e) => {
      if (prod?.meta.id && e.productionId !== prod.meta.id) return;
      // Bump the edited frame's media revision first: every surface that builds
      // its URL via `cascadeMedia`/`graphMediaUrl` (the node graph's generated
      // takes included) then re-fetches the fresh pixels on the re-render below.
      bumpMediaRev(e.productionId, e.jpegRel);
      try {
        const next = await window.cascade.loadProduction(e.productionId);
        if (next) {
          // Find the shot showing the edited frame (the display resolves the
          // pipe; the legacy mirror covers ref/classic frames).
          const hit = next.scenes.flatMap((sc) => sc.shots).find((s) => resolveShotDisplay(s).path === e.jpegRel || s.artwork === e.jpegRel);
          if (hit) bustOne(hit.id);
          else bustAll();
          prodRevRef.current = Math.max(prodRevRef.current, revOf(next));
          setProd(next);
        } else {
          bustAll();
        }
      } catch { bustAll(); }
      void refreshList();
    });
    const offRef = window.cascade.onReferencesExternalUpdate((e) => {
      if (prod?.meta.id && e.productionId !== prod.meta.id) return;
      // A reference file was saved over outside Cascade: bump its revision so
      // every surface re-fetches the pixels, refresh the copied board frames,
      // and clone the reference object so the memoized tile re-renders. No
      // whole-document reload — unsaved renderer edits stay intact.
      bumpMediaRev(e.productionId, e.refRel);
      if (e.shotIds.length) bustMany(e.shotIds);
      setProd((p) => {
        if (!p || p.meta.id !== e.productionId) return p;
        const touch = <T extends { id: string }>(list: T[]): T[] =>
          list.map((x) => (x.id === e.refId ? { ...x } : x));
        return { ...p, references: p.references ? touch(p.references) : p.references, characters: touch(p.characters), products: touch(p.products) };
      });
    });
    const onWindowFocus = () => {
      void window.cascade.checkExternalEdits().catch(() => {});
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      off();
      offRef();
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [prod?.meta.id, refreshList, bustOne, bustAll, bustMany]);

  /** Seed the Step 1 source controls from the persisted `scriptSource`: a
   *  Google Docs URL refills the URL input (one-click re-ingest), a local file
   *  path refills the picked-file state. */
  function applyScriptSource(src: string | null) {
    const url = src && /^https?:\/\//i.test(src) ? src : null;
    setGdocUrl(url ?? "");
    setSource(url ? null : src);
  }

  // Keep the rename draft and Step 1 source in sync when switching productions.
  useEffect(() => { setNameDraft(prod?.meta.name ?? ""); applyScriptSource(prod?.scriptSource ?? null); }, [prod?.meta.id]);

  // Warm the dropdowns' remembered last choices once (media-defaults.ts),
  // the per-surface parameter defaults (model-param-defaults.ts), and the
  // prompt-template overrides (prompt-templates.ts).
  useEffect(() => {
    void primeMediaDefaults().then(() => setMediaDefaultsReady(true));
    void primeModelParamDefaults();
    void primePromptTemplates();
    void primePromptSnippets();
  }, []);

  // The Step-3 image dropdown starts at the user's last chosen model: a
  // production without a saved model of its own (fresh, or its saved model
  // no longer exists) inherits the remembered choice — so the dropdown and
  // the Generate Storyboard button always agree.
  const imageModelIdsKey = mediaModels.filter(isImageModel).map((m) => m.id).join(",");
  useEffect(() => {
    if (!mediaDefaultsReady || !prod || !imageModelIdsKey) return;
    const ids = imageModelIdsKey.split(",");
    if (prod.openArt?.model && ids.includes(prod.openArt.model)) return;
    // Keep an explicit cross-vendor pick (e.g. `higgsfield-cli:…` while the
    // active vendor is OpenArt): it routes to its own vendor at submit time,
    // so overwriting it here would silently lose the user's choice.
    if (prod.openArt?.model && (prod.openArt.model.startsWith("higgsfield-cli:") || prod.openArt.model.startsWith("higgsfield:"))) return;
    const model = rememberedModel("image", ids, prod.openArt?.model ?? "") || ids[0];
    if (model === prod.openArt?.model) return;
    saveField({ openArt: { model, resolution: prod.openArt?.resolution ?? getMediaDefault("image")?.resolution ?? "1k", ...(prod.openArt?.quality ? { quality: prod.openArt.quality } : {}), ...(prod.openArt?.params ? { params: prod.openArt.params } : {}) } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prod?.meta.id, imageModelIdsKey, mediaDefaultsReady]);

  // Step 2 (reference-image generation) + Step 3 (in-app board generation):
  // is the active media provider connected, and which models does it expose?
  // Settings can switch the active media provider at any moment (Settings →
  // Media generation dispatches "cascade:media-provider-changed" — same string
  // in SettingsPanel). Re-read it so the refetch below runs with the new
  // vendor's models. The event also carries hidden-model, kind-override, and
  // drag-reorder changes — refetch the model list directly, since a same-id
  // provider "change" wouldn't retrigger the effect below.
  useEffect(() => {
    const refetchModels = () => {
      void window.cascade.listOpenArtModels()
        .then((m) => setMediaModels(m))
        .catch(() => setMediaModels([]));
    };
    const onChange = () => {
      void window.cascade.getMediaProvider().then(setMediaProviderId);
      refetchModels();
    };
    window.addEventListener("cascade:media-provider-changed", onChange);
    // Main also broadcasts catalog invalidations over IPC (Model
    // Customizer refresh) — the only signal a detached canvas window
    // receives, since DOM events don't cross BrowserWindows.
    const offModels = typeof window.cascade.onModelsChanged === "function"
      ? window.cascade.onModelsChanged(onChange)
      : undefined;
    return () => {
      window.removeEventListener("cascade:media-provider-changed", onChange);
      offModels?.();
    };
  }, []);

  useEffect(() => {
    // The active provider id is tracked on every step (not just generation
    // steps) so provider-dependent UI — e.g. the OpenArt-MCP upscale gate —
    // stays correct wherever it's shown. Models and availability stay gated.
    const onGenStep = prod?.currentStep === 2 || prod?.currentStep === 3;
    const step = prod?.currentStep;
    let live = true;
    window.cascade.getMediaProvider()
      .then((id) => {
        if (!live) return;
        setMediaProviderId(id);
        return window.cascade.listMediaProviders().then((ps) => {
          if (!live) return;
          const active = ps.find((p) => p.id === id) ?? ps[0];
          if (active) {
            setMediaProviderName(active.displayName);
            if (step === 3) setMediaOk(active.available);
          }
        });
      })
      .catch(() => { if (live && step === 3) setMediaOk(null); });
    if (onGenStep) {
      window.cascade.listOpenArtModels()
        .then((m) => { if (live) setMediaModels(m); })
        .catch(() => { if (live) setMediaModels([]); });
    }
    return () => { live = false; };
  }, [prod?.meta.id, prod?.currentStep, mediaProviderId]);

  // Image Suite opens from any step, so it never relies on the step-gated load above: each time it opens (a
  // production reopening with the suite in front included) the active provider, whether it is available, and its
  // models are read again. `refresh` first has main run the provider's model discovery again (the empty model box's
  // Refresh). Only the latest load may set state, so a slow earlier one can't overwrite it.
  const [suiteModelsLoading, setSuiteModelsLoading] = useState(false);
  const suiteLoadSeq = useRef(0);
  const loadSuiteMedia = useCallback(async (refresh = false) => {
    const seq = ++suiteLoadSeq.current;
    const current = () => seq === suiteLoadSeq.current;
    setSuiteModelsLoading(true);
    try {
      try {
        const id = await window.cascade.getMediaProvider();
        if (!current()) return;
        setMediaProviderId(id);
        // Refresh asks the active provider only, as Settings' Refresh does.
        if (refresh) await window.cascade.refreshModelProbe(id).catch(() => {});
        if (!current()) return;
        const ps = await window.cascade.listMediaProviders();
        if (!current()) return;
        const active = ps.find((p) => p.id === id) ?? ps[0];
        if (active) {
          setMediaProviderName(active.displayName);
          setMediaOk(active.available);
        }
      } catch {
        if (current()) setMediaOk(null);
      }
      try {
        const m = await window.cascade.listOpenArtModels();
        if (current()) setMediaModels(m);
      } catch {
        if (current()) setMediaModels([]);
      }
    } finally {
      if (current()) setSuiteModelsLoading(false);
    }
  }, []);
  const suiteOpen = panel === "image" && !!prod;
  useEffect(() => {
    if (!suiteOpen) return;
    void loadSuiteMedia();
    // Leaving the suite mid-load: that load may no longer set anything.
    return () => { suiteLoadSeq.current++; setSuiteModelsLoading(false); };
  }, [suiteOpen, prod?.meta.id, loadSuiteMedia]);
  // The provider switched (or its models changed) while the suite is open: read it all again, whether it is
  // available included (the step-gated load above sets that on step 3 only). A newer load also drops a slower one
  // still reading the old provider.
  useEffect(() => {
    if (!suiteOpen) return;
    const again = (): void => void loadSuiteMedia();
    window.addEventListener("cascade:media-provider-changed", again);
    const offModels = typeof window.cascade.onModelsChanged === "function" ? window.cascade.onModelsChanged(again) : undefined;
    return () => {
      window.removeEventListener("cascade:media-provider-changed", again);
      offModels?.();
    };
  }, [suiteOpen, loadSuiteMedia]);

  // Animatic proxies (Item 6): ready proxy per source, refreshed on
  // production switch and after a generation pass. Preview prefers
  // proxies; render/export never read them.
  const [proxyBySrc, setProxyBySrc] = useState<Record<string, string>>({});
  /** The production `proxyBySrc` was last read for ("" = not read yet). */
  const [proxiesListedFor, setProxiesListedFor] = useState("");
  const refreshProxies = useCallback(async (id: string) => {
    try {
      setProxyBySrc(await window.cascade.listProxies(id));
      setProxiesListedFor(id);
    } catch { setProxyBySrc({}); }
  }, []);
  useEffect(() => {
    if (prod?.meta.id) void refreshProxies(prod.meta.id);
  }, [prod?.meta.id, refreshProxies]);
  // What the preview and the editor both show. Until a first edit saves a
  // timeline this is derived from the storyboard, so opening Step 4 never
  // freezes the frames or their order.
  const animaticProd = useMemo(() => (prod ? { ...prod, timeline: effectiveTimeline(prod) } : undefined), [prod]);
  const timelineOverride = useMemo(() => {
    if (!animaticProd) return undefined;
    const shotNumbers = new Map<string, string>();
    for (const sc of animaticProd.scenes) for (const sh of sc.shots) shotNumbers.set(sh.id, sh.number);
    return buildTimelineOverride(animaticProd.timeline, animaticProd.media, proxyBySrc, shotNumbers);
  }, [animaticProd, proxyBySrc]);

  // A reversed clip is stepped frame by frame, not played (a browser cannot
  // play backwards), and a step is only quick on a proxy's short GOP:
  // measured at 7 a second on a 1080p original with one keyframe, 60 on its
  // proxy. So the Animatic makes the proxies of reversed clips' sources
  // itself, in the background; the original steps meanwhile. Each source is
  // asked for once per session, so one ffmpeg cannot read is not retried.
  const proxyAskedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const id = prod?.meta.id;
    if (!id || !animaticProd || prod.currentStep !== 4 || proxiesListedFor !== id) return;
    const rels = reversedSourcesNeedingProxy(animaticProd.timeline, animaticProd.media, proxyBySrc)
      .filter((rel) => !proxyAskedRef.current.has(`${id}\n${rel}`));
    if (!rels.length) return;
    for (const rel of rels) proxyAskedRef.current.add(`${id}\n${rel}`);
    void window.cascade.generateProxies(id, rels)
      .then((res) => {
        // Only into the production it was made for.
        if (prodRef.current?.meta.id === id) setProxyBySrc((prev) => ({ ...prev, ...res.proxies }));
      })
      .catch(() => { /* no ffmpeg here: the original goes on stepping, more slowly */ });
    // prod is read for its id and step only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prod?.meta.id, prod?.currentStep, animaticProd, proxyBySrc, proxiesListedFor]);

  // A saved timeline follows each frame's current primary shot/video, in the
  // animatic and before an export reads it. Not an undo step: undoing it would
  // only bring the stale clip back for this to replace again. (Legacy VO/music
  // fields migrated to track clips at load in main.)
  useEffect(() => {
    if (!prod?.timeline || (prod.currentStep !== 4 && prod.currentStep !== 5)) return;
    const next = reconcileTimelineShotMedia(prod.timeline, prod);
    if (next !== prod.timeline) saveField({ timeline: next }, { suppress: true });
    // saveField identity churns per render; prod state is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prod]);

  // Re-fetch the focused shot's effective prompt whenever the data it derives
  // from changes (manual override, style, references, characters/products,
  // brand, magic prompts). Without this, a reference drop that mutates prod
  // wouldn't refresh the side panel if the shot was already focused (the
  // focused-bust/promptShotId deps alone miss it).
  const focusedShot = promptShotId ? prod?.scenes.flatMap((s) => s.shots).find((s) => s.id === promptShotId) : undefined;
  // The live prompt is shown ONLY when it belongs to the focused shot — a
  // stale/async write for another shot can never surface in this editor.
  const liveFocusedPrompt = focusedPromptShot === promptShotId ? focusedPrompt : "";
  const focusedSig = promptShotId ? JSON.stringify([
    promptShotId,
    prod?.magicEnabled,
    prod?.magicPrompts?.[promptShotId],
    focusedShot?.prompt,
    focusedShot?.style,
    focusedShot?.styleNone,
    focusedShot?.includeBrandIdentity,
    focusedShot?.refIds,
    focusedShot?.refExcluded,
    prod?.styles ?? [],
    prod?.brand ?? {},
    (prod?.characters ?? []).map((c) => [c.id, c.name, c.key, !!(c.artwork || c.imagePath)]),
    (prod?.products ?? []).map((p) => [p.id, p.name, !!(p.artwork || p.imagePath)]),
    (prod?.references ?? []).map((r) => [r.name, !!(r.artwork || r.imagePath || r.media)]),
  ]) : "";
  // Only the focused shot's bust (plus bulk epochs) should refetch its prompt —
  // an unrelated shot's frame change must not touch this editor.
  const focusedBust = promptShotId ? (boardBustMap[promptShotId] ?? 0) + boardBustAll * 1_000_000 : 0;
  useEffect(() => {
    if (!promptShotId) return;
    let live = true;
    const shotId = promptShotId;
    // Wait for a pending prompt save to land before reading — but only briefly.
    // A save is enqueued behind main's per-production generation queue, so a
    // bulk magic-prompt run (minutes) would otherwise block this read: the
    // side panel stayed blank on the newly focused frame until the job
    // finished. The post-save snapshot bumps focusedSig and refetches, so a
    // read that slips ahead of the write self-corrects.
    const saveSettled = Promise.race([
      promptSaveQueue.current.catch(() => {}),
      new Promise<void>((resolve) => window.setTimeout(resolve, 300)),
    ]);
    void saveSettled.then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const next = await window.cascade.getBoardPrompt(prod?.meta.id ?? "", shotId);
        if (next != null) {
          delete promptRetryRef.current[shotId];
          if (live) {
            // While the user is typing in this shot's editor, never clobber the
            // live value: a just-fired save changes focusedSig, re-runs this
            // effect, and a round-tripped (normalized) string would reset the
            // textarea's DOM value and yank the caret to the end. But a FRAME
            // SWITCH must always win — the reused textarea element can still be
            // focused when the new shot's fetch lands, and skipping it would
            // leave the side panel blank.
            const shotChanged = lastLoadedPromptShotRef.current !== shotId;
            if (!shotChanged && isPromptTextarea(document.activeElement)) return;
            lastLoadedPromptShotRef.current = shotId;
            promptCacheRef.current[shotId] = next; setPromptForShot(shotId, next);
          }
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
      // Fix D: don't give up permanently. A null after 3 tries can be a
      // transient race (structural snapshot still in flight) rather than a
      // ghost id — schedule one more refetch via the bust map when the shot
      // is still present. Capped so a genuinely-missing shot can't loop: the
      // dangling-focus cleanup above clears focus for ids absent from prod,
      // which unmounts this effect and ends the chain.
      if (!live) return;
      const failures = (promptRetryRef.current[shotId] ?? 0) + 1;
      promptRetryRef.current[shotId] = failures;
      if (failures > 3) { delete promptRetryRef.current[shotId]; return; }
      const stillThere = prodRef.current?.scenes.flatMap((s) => s.shots).some((s) => s.id === shotId);
      if (stillThere) {
        window.setTimeout(() => {
          if (prodRef.current?.scenes.flatMap((s) => s.shots).some((s) => s.id === shotId)) bustOne(shotId);
        }, 500);
      } else {
        delete promptRetryRef.current[shotId];
      }
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedBust, promptShotId, prod?.meta.id, focusedSig]);

  async function pickFolder() {
    const dir = await window.cascade.pickProductionFolder();
    if (dir) {
      setNewFolder(dir);
      if (!newName.trim()) setNewName(dir.split(/[\\/]/).filter(Boolean).pop() ?? "");
    }
  }

  async function create() {
    if (!newFolder) { setErr("Choose a production folder first."); return; }
    if (!newName.trim()) { setErr("Enter a production name first."); return; }
    setCreating(true); setErr(null);
    try {
      const p = await window.cascade.createProduction(newName, newFolder);
      prodRevRef.current = revOf(p);
      setProd(p);
      rememberProduction(p.meta.id);
      setNewName(""); setNewFolder(null);
      await refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setCreating(false);
    }
  }

  async function importExisting() {
    const dir = await window.cascade.pickProductionFolder();
    if (!dir) return;
    setImporting(true); setErr(null);
    try {
      const p = await window.cascade.importProduction(dir);
      prodRevRef.current = revOf(p);
      setProd(p);
      rememberProduction(p.meta.id);
      setNewName(""); setNewFolder(null);
      await refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setImporting(false);
    }
  }

  async function open(id: string) {
    setErr(null);
    try {
      const p = await window.cascade.loadProduction(id);
      if (p) {
        prodRevRef.current = revOf(p);
        setProd(p);
        setLog([]);
        if (!detached) rememberProduction(p.meta.id);
        await refreshList();
      } else if (readLastProductionId() === id) {
        // The remembered production is gone — forget it so the picker shows.
        rememberProduction(null);
      }
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  async function remove(id: string) {
    try { await window.cascade.removeProduction(id, "delete"); } catch { return; }
    if (prod?.meta.id === id) { prodRevRef.current = 0; setProd(null); }
    if (readLastProductionId() === id) rememberProduction(null);
    await refreshList();
  }

  function close() {
    prodRevRef.current = 0;
    setProd(null);
    // An explicit close opts out of the resume — reopening is a deliberate pick.
    rememberProduction(null);
    void refreshList();
  }

  // Resume the production that was open when the user last left this view, so
  // switching to Chat and back lands them where they were. The detached window
  // loads its own target and never touches the main window's remembered id.
  const resumedRef = useRef(false);
  useEffect(() => {
    if (detached || resumedRef.current) return;
    resumedRef.current = true;
    if (prodRef.current) return;
    const id = readLastProductionId();
    if (id) void open(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Guarded whole-snapshot apply: rejects snapshots of another production
   *  (a finished generation must not reopen its project of origin), rejects stale IPC snapshots (Fix A) and
   *  drops dangling focus + dead prompt cache entries (Fix C). Returns true
   *  when the snapshot was applied. */
  const applySnapshot = useCallback((next: Production): boolean => {
    if (!isForCurrentProduction(next.meta.id, prodRef.current?.meta.id)) return false;
    const rev = revOf(next);
    if (!isFresh(rev, prodRevRef.current)) return false;
    prodRevRef.current = rev;
    prodRef.current = next;
    setProd(next);
    const ids = new Set(next.scenes.flatMap((s) => s.shots).map((s) => s.id));
    for (const k of Object.keys(promptCacheRef.current)) {
      if (!ids.has(k)) delete promptCacheRef.current[k];
    }
    return true;
  }, []);

  // A background job saved a result (or a pending receipt): show it, whoever
  // started the job. An edit made here while the read was in flight isn't in
  // the answer, so read again rather than overwrite it.
  useEffect(() => {
    if (typeof window.cascade.onProductionChanged !== "function") return;
    return window.cascade.onProductionChanged(async (id) => {
      for (;;) {
        const before = prodRef.current;
        if (before?.meta.id !== id) return;
        const saved = await window.cascade.readProduction(id).catch(() => null);
        if (!saved) return;
        if (prodRef.current === before) { applySnapshot(saved); return; }
      }
    });
  }, [applySnapshot]);

  /** Adopt the revision a whole-document save stamped on disk. Optimistic
   *  saves (`saveField`, step switches, style toggles) keep rendering their
   *  local snapshot, whose `rev` otherwise lags the disk by one per save —
   *  and every rev-gated structural command (Delete shot, reorder) then
   *  fails as a stale edit. Only the rev moves; in-flight optimistic fields
   *  stay. */
  const adoptSavedRev = useCallback((saved: Production) => {
    const rev = revOf(saved);
    if (!rev) return;
    prodRevRef.current = Math.max(prodRevRef.current, rev);
    setProd((prev) => (prev && prev.meta.id === saved.meta.id ? applySavedRevision(prev, rev) : prev));
  }, []);

  /** `window.cascade.saveProduction` + revision adoption (above). Every
   *  whole-document save in this workspace goes through here. */
  const persistProduction = useCallback(async (next: Production, meta?: HistoryCommitMeta): Promise<Production> => {
    const effectiveMeta = meta ?? pendingSaveMetaRef.current;
    pendingSaveMetaRef.current = undefined;
    const saved = await window.cascade.saveProduction(next, effectiveMeta);
    if (saved) adoptSavedRev(saved);
    return saved ?? next;
  }, [adoptSavedRev]);

  // ---- App-wide undo/redo (document-layer history in main) ----------
  // Availability streams in from main (which owns the one history); the
  // initial fetch covers opening a production with existing steps.
  const activeProdIdForHistory = prod?.meta.id ?? "";
  useEffect(() => {
    if (!activeProdIdForHistory) {
      setHistState({ canUndo: false, canRedo: false, depth: 0 });
      return;
    }
    if (typeof window.cascade.productionHistoryState !== "function") return;
    let live = true;
    void window.cascade.productionHistoryState(activeProdIdForHistory)
      .then((s) => { if (live && s) setHistState(s); })
      .catch(() => {});
    return () => { live = false; };
  }, [activeProdIdForHistory]);
  useEffect(() => {
    if (typeof window.cascade.onHistoryChanged !== "function") return;
    return window.cascade.onHistoryChanged((e) => {
      if (e.productionId === prodRef.current?.meta.id) {
        setHistState({ canUndo: e.canUndo, canRedo: e.canRedo, depth: e.depth });
      }
    });
  }, []);

  /** One document undo/redo step. View state (selection, viewport,
   *  playhead) is untouched — only focus pointing at entities the
   *  restore removed is clamped by the Fix C effect below. A pending
   *  prompt save settles first so the restore can't cross it. */
  const runDocHistory = useCallback(async (direction: "undo" | "redo"): Promise<void> => {
    const current = prodRef.current;
    if (!current) return;
    const api = direction === "undo" ? window.cascade.undoProduction : window.cascade.redoProduction;
    if (typeof api !== "function") return;
    try {
      await promptSaveQueue.current.catch(() => {});
      const next = await api(current.meta.id);
      if (!next) return;
      // The restore may have removed the open sequence canvas' span.
      if (seqCanvasIdRef.current && !(next.shotSequences ?? []).some((s) => s.id === seqCanvasIdRef.current)) {
        setSeqCanvasId(null);
      }
      if (applySnapshot(next)) {
        setHistoryRestoreTick((n) => n + 1);
        void refreshList();
      }
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }, [applySnapshot, refreshList]);
  const doDocUndo = useCallback(() => { void runDocHistory("undo"); }, [runDocHistory]);
  const doDocRedo = useCallback(() => { void runDocHistory("redo"); }, [runDocHistory]);
  const doDocUndoRef = useRef(doDocUndo);
  doDocUndoRef.current = doDocUndo;
  const doDocRedoRef = useRef(doDocRedo);
  doDocRedoRef.current = doDocRedo;

  // Global shortcuts: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y drive the document
  // history — except inside text fields, where the field's own editing
  // undo owns the keys (prompt fields commit to the document on blur,
  // which is when the document step is recorded). While the detached
  // canvas hosts this production, the main window stands down: the
  // detached window's workspace owns editing (and these shortcuts). So does
  // the production when a tool in front owns Undo (Mograph Suite's video) or
  // has none (3D Suite): Ctrl+Z never undoes a change the user can't see.
  const panelRef = useRef(panel);
  panelRef.current = panel;
  useEffect(() => {
    if (!activeProdIdForHistory) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing || e.defaultPrevented) return;
      if (isEditingTarget(e.target)) return;
      if (!detached && detachedWindowRef.current?.open) return;
      if (undoOwner(panelRef.current) !== "production") return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) { e.preventDefault(); doDocUndoRef.current(); }
      else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); doDocRedoRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeProdIdForHistory, detached]);

  // Edit-menu Undo/Redo: committing the focused field first (blur =
  // the Bug #18 commit boundary) makes the step being undone the one
  // the user just finished, never a half-typed draft.
  useEffect(() => {
    if (typeof window.cascade.onUndoRequest !== "function") return;
    const commitFocusedField = (): void => {
      const ae = document.activeElement as HTMLElement | null;
      if (ae && isEditingTarget(ae) && typeof ae.blur === "function") ae.blur();
    };
    const offUndo = window.cascade.onUndoRequest(() => { commitFocusedField(); doDocUndoRef.current(); });
    const offRedo = window.cascade.onRedoRequest(() => { commitFocusedField(); doDocRedoRef.current(); });
    return () => { offUndo(); offRedo(); };
  }, []);

  // Dangling-focus cleanup (Fix C): whenever the production's shot set changes,
  // clear sidebar/graph focus that points at a shot id no longer present and
  // prune its cache entry — otherwise the sidebar keeps a dead editor whose
  // boardPrompt lookup returns null forever.
  useEffect(() => {
    if (!prod) return;
    const ids = new Set(prod.scenes.flatMap((s) => s.shots).map((s) => s.id));
    if (promptShotId && !ids.has(promptShotId)) {
      setPromptShotId(null);
      setPromptForShot(null, "");
      delete promptCacheRef.current[promptShotId];
      delete latestPromptRef.current[promptShotId];
    }
    if (graphShotId && !ids.has(graphShotId)) setGraphShotId(null);
    if (boardZoomId && !ids.has(boardZoomId)) setBoardZoomId(null);
    // Selection is view state: an undo never restores it, but ids the
    // restore removed are clamped out so range math stays honest.
    setSeqSelection((prev) => {
      if (![...prev].some((id) => !ids.has(id))) return prev;
      if (seqAnchorRef.current && !ids.has(seqAnchorRef.current)) seqAnchorRef.current = null;
      return new Set([...prev].filter((id) => ids.has(id)));
    });
    for (const k of Object.keys(promptCacheRef.current)) {
      if (!ids.has(k)) delete promptCacheRef.current[k];
    }
  }, [prod, promptShotId, graphShotId, boardZoomId]);

  // ---- Detached canvas window (Spec 03) ----------------------------------
  // The detached renderer has no picker: load the requested production directly.
  useEffect(() => {
    if (!detached) return;
    if (prodRef.current?.meta.id === detached.productionId) return;
    void open(detached.productionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detached?.productionId]);

  // Open the target canvas once the production is present, and follow the main
  // window's frame selection (the context's `frameId`).
  useEffect(() => {
    if (!detached || !prod || prod.meta.id !== detached.productionId) return;
    if (detached.target === "moodboard" || detached.target === "mograph") {
      showPanel(detached.target);
      return;
    }
    // The graph and the sequence canvas render inside the Step-3 surface;
    // force it there (and off a tool a retargeted window showed before).
    showPanel(null);
    if (prod.currentStep !== 3) {
      const next: Production = { ...prod, currentStep: 3 };
      prodRef.current = next;
      setProd(next);
      void persistProduction(next).catch(() => {});
    }
    if (detached.target === "sequence") {
      setSeqCanvasId(detached.sequenceId ?? null);
      return;
    }
    const frameId = detached.frameId ?? null;
    setGraphShotId(frameId);
    // Follow the composer prompt too, via the same path `focusPrompt` uses: the
    // graph's composer node reads `focusedPrompt`, which is otherwise never
    // loaded in the detached window (only the shot-derived video/edit prompt
    // nodes update on a selection change). Setting `promptShotId` drives the
    // board-prompt fetch effect below to load the authoritative text.
    setPromptShotId(frameId);
    setPromptForShot(frameId, frameId ? (promptCacheRef.current[frameId] ?? "") : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detached?.productionId, detached?.target, detached?.frameId, prod?.meta.id]);

  // Keep the detached window's slim title bar in sync.
  useEffect(() => {
    if (!detached || !onDetachedTitle) return;
    if (!prod || prod.meta.id !== detached.productionId) { onDetachedTitle("Canvas"); return; }
    if (detached.target === "moodboard") { onDetachedTitle(`${prod.meta.name} — Moodboard`); return; }
    if (detached.target === "mograph") { onDetachedTitle(`${prod.meta.name} — Mograph Suite`); return; }
    if (detached.target === "sequence") {
      const seq = (prod.shotSequences ?? []).find((s) => s.id === detached.sequenceId);
      onDetachedTitle(seq ? `${prod.meta.name} — ${seq.name}` : `${prod.meta.name} — Sequence`);
      return;
    }
    const shot = detached.frameId ? prod.scenes.flatMap((s) => s.shots).find((s) => s.id === detached.frameId) : undefined;
    onDetachedTitle(shot ? `${prod.meta.name} — Shot ${shot.number}` : prod.meta.name);
  }, [detached, prod, onDetachedTitle]);

  // Main window only: track the detached window so this window's graph can go
  // read-only while the detached one hosts it, and refresh after a detached
  // edit when it closes.
  useEffect(() => {
    if (detached) return;
    // Feature-detect so renderer test harnesses with a partial `window.cascade`
    // fake (and older preloads) don't break the workspace.
    if (typeof window.cascade.getDetachedCanvasState !== "function") return;
    if (typeof window.cascade.onDetachedClosed !== "function") return;
    let live = true;
    void window.cascade.getDetachedCanvasState().then((s) => { if (live) setDetachedWindow(s); }).catch(() => {});
    const off = window.cascade.onDetachedClosed(() => {
      setDetachedWindow({ open: false, productionId: null, target: null, frameId: null, sequenceId: null });
      const id = prodRef.current?.meta.id;
      if (id) void window.cascade.loadProduction(id).then((p) => { if (p) applySnapshot(p); }).catch(() => {});
    });
    return () => { live = false; off(); };
  }, [detached, applySnapshot]);

  // Re-validate the detached lock whenever an embedded canvas opens. The
  // close notification above is best-effort (a killed/crashed detached window
  // never sends it), and the state above is otherwise fetched once on mount —
  // so a missed close would leave every embedded graph permanently read-only
  // ("Editing in separate window") until reload. Re-reading main's live state
  // on open self-heals a stale lock; an accurate `open:true` still locks.
  useEffect(() => {
    if (detached) return;
    if (!graphShotId && !seqCanvasId && panel !== "moodboard" && panel !== "mograph") return;
    if (typeof window.cascade.getDetachedCanvasState !== "function") return;
    let live = true;
    void window.cascade.getDetachedCanvasState().then((s) => { if (live) setDetachedWindow(s); }).catch(() => {});
    return () => { live = false; };
  }, [detached, graphShotId, seqCanvasId, panel]);

  // Each production opens on the tool it was left on (its page when none), and
  // the suites kept mounted for the last production are let go.
  const panelProdId = prod?.meta.id ?? null;
  useEffect(() => {
    if (detached || panelProdIdRef.current === panelProdId) return;
    panelProdIdRef.current = panelProdId;
    setPanelState(panelProdId ? readStoredPanel(safeLocalStorage(), panelProdId) : null);
  }, [detached, panelProdId]);
  useEffect(() => {
    setKept((prev) => keepMounted(prev, panelProdId, panel));
  }, [panelProdId, panel]);

  const activeProdId = prod?.meta.id ?? "";

  // ---- Main job ledger (the ONLY cross-window busy source) ----------------
  // Every window requests the ledger snapshot for the production on screen
  // and then subscribes, so busy/result state is identical across windows
  // and survives a reload. (Phase 4 removed the old peer `canvas:busyChanged`
  // mirror — the ledger drives both windows, so no renderer-to-renderer
  // state ever crosses.)
  const [ledgerJobs, setLedgerJobs] = useState<JobRecord[]>([]);
  /** The suites with work running (a dot on their nav buttons): from the same jobs Generations lists. */
  const working = useMemo(() => suitesWorking(ledgerJobs), [ledgerJobs]);
  /** A Generations row asked Mograph Suite for a video, on the tab that shows its job. */
  const [mographShow, setMographShow] = useState<MographShow | null>(null);
  /** The nav scrolls sideways in a narrow window: the page or tool in front is scrolled into it (the suites sit at
   *  the far end, where a narrow window cuts them off). */
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = navRef.current?.querySelector("button.active");
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [panel, prod?.currentStep]);
  /** Mograph Suite is popped out (this production's, into the detached window): this window shows where it went. */
  const mographAway = !detached && detachedWindow?.open === true && detachedWindow.target === "mograph" && detachedWindow.productionId === prod?.meta.id;
  const [queueOpen, setQueueOpen] = useState(false);
  const queueBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!activeProdId || typeof window.cascade.jobsSnapshot !== "function") return;
    let live = true;
    void window.cascade.jobsSnapshot(activeProdId)
      .then((s) => { if (live) { setLedgerJobs(s.jobs); genQueue.setLedgerJobs(s.jobs); } })
      .catch(() => {});
    return () => { live = false; };
  }, [activeProdId]);
  useEffect(() => {
    if (typeof window.cascade.onJobsChanged !== "function") return;
    return window.cascade.onJobsChanged((s) => {
      if (s.productionId === prodRef.current?.meta.id) { setLedgerJobs(s.jobs); genQueue.setLedgerJobs(s.jobs); }
    });
  }, []);
  // ---- The generation log (one row per job a provider accepted) ----------
  // Same pattern as the ledger: the snapshot of the production on screen,
  // then every change. A row still rendering whose wait ran out is what a
  // Fetch asks for; the storyboard cards, the node graph, the sequence
  // canvas, the queue and the Fetch generations button all read it here.
  const [generationLog, setGenerationLog] = useState<GenerationSnapshot | null>(null);
  /** The snapshot, only while it is the open production's. */
  const generations = generationLog && generationLog.productionId === activeProdId ? generationLog : null;
  const applyGenerations = useCallback((s: GenerationSnapshot | null | undefined) => {
    if (s && Array.isArray(s.rows) && s.productionId === prodRef.current?.meta.id) setGenerationLog(s);
  }, []);
  useEffect(() => {
    if (!activeProdId || typeof window.cascade.generationsSnapshot !== "function") return;
    let live = true;
    void window.cascade.generationsSnapshot(activeProdId)
      .then((s) => { if (live) applyGenerations(s); })
      .catch(() => {});
    return () => { live = false; };
  }, [activeProdId, applyGenerations]);
  useEffect(() => {
    if (typeof window.cascade.onGenerationsChanged !== "function") return;
    return window.cascade.onGenerationsChanged(applyGenerations);
  }, [applyGenerations]);
  /** What each storyboard card marks: pictures or videos to fetch, takes that arrived. */
  const generationMarks = useMemo(() => shotGenerationMarks(generations), [generations]);
  const queueBtn = useQueueButton(ledgerJobs, generations);
  // The ledger's running jobs, projected onto the canvas busy shape the node
  // graph (and the storyboard cards, through the derived sets below) renders.
  const remoteBusy = useMemo(
    () => (activeProdId ? jobsToCanvasBusy(activeProdId, ledgerJobs) : null),
    [activeProdId, ledgerJobs],
  );
  /** `${sequenceId}:${nodeId}` generating here OR in the sibling window. */
  const seqBusyAll = useMemo(
    () => (remoteBusy ? new Set([...seqBusyIds, ...(remoteBusy.sequences ?? [])]) : seqBusyIds),
    [seqBusyIds, remoteBusy],
  );
  const nodeImageBusyAll = useMemo(
    () => (remoteBusy ? new Set([...nodeImageBusyIds, ...remoteBusy.image]) : nodeImageBusyIds),
    [nodeImageBusyIds, remoteBusy],
  );
  const nodeVideoBusyAll = useMemo(
    () => (remoteBusy ? new Set([...nodeVideoBusyIds, ...remoteBusy.video]) : nodeVideoBusyIds),
    [nodeVideoBusyIds, remoteBusy],
  );
  /** Shot ids with any video node generating (`nodeVideoBusyIds` holds
   *  `shotId:nodeId` keys, mirroring the per-edit-node busy set). */
  const nodeVideoBusyShots = useMemo(() => {
    const out = new Set<string>();
    for (const key of nodeVideoBusyAll) out.add(key.slice(0, key.indexOf(":")));
    return out;
  }, [nodeVideoBusyAll]);
  const nodeEditVideoBusyAll = useMemo(
    () => (remoteBusy ? new Set([...nodeEditVideoBusyIds, ...remoteBusy.editVideo]) : nodeEditVideoBusyIds),
    [nodeEditVideoBusyIds, remoteBusy],
  );
  const nodeEditBusyAll = useMemo(
    () => (remoteBusy ? new Set([...nodeEditBusyIds, ...remoteBusy.editNodes]) : nodeEditBusyIds),
    [nodeEditBusyIds, remoteBusy],
  );
  const tweenBusyAll = useMemo(
    () => (remoteBusy ? { ...remoteBusy.tween, ...tweenBusyByShot } : tweenBusyByShot),
    [tweenBusyByShot, remoteBusy],
  );
  const tweenStitchingAll = useMemo(
    () => (remoteBusy ? new Set([...tweenStitchingIds, ...remoteBusy.stitching]) : tweenStitchingIds),
    [tweenStitchingIds, remoteBusy],
  );

  /** Apply a mutation promise coming back from main with fresh state. A
   *  revision conflict ("Stale edit: …") is recoverable: refresh to the fresh
   *  document (named in the error) so the user sees current state and can
   *  retry, instead of silently applying onto a moved document. */
  const apply = useCallback(async (p: Promise<Production>): Promise<string | undefined> => {
    setBusy(true); setErr(null);
    try {
      const next = await p;
      applySnapshot(next); void refreshList();
      return undefined;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/, "");
      if (isStaleRevisionError(e) && prodRef.current) {
        try {
          const fresh = await window.cascade.loadProduction(prodRef.current.meta.id);
          if (fresh) applySnapshot(fresh);
        } catch { /* the message stands regardless */ }
      }
      setErr(msg);
      return msg;
    } finally {
      setBusy(false);
    }
  }, [refreshList, applySnapshot]);

  function setStep(n: 1 | 2 | 3 | 4 | 5) {
    if (panel) showPanel(null);
    if (!prod || prod.currentStep === n) return;
    const next = { ...prod, currentStep: n };
    setProd(next);
    void persistProduction(next).then(() => refreshList()).catch(() => {});
  }

  function saveField(patch: Partial<Production>, meta?: HistoryCommitMeta) {
    if (meta !== undefined) pendingSaveMetaRef.current = meta;
    const current = prodRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    prodRef.current = next;
    setProd(next);
    void persistProduction(next).then(() => refreshList()).catch(() => {});
  }

  /** Attach/remove a reference image on a character or product. Images are
   *  saved into the production's referencesDir on disk (imagePath), not inline.
   *  Lists are read from prodRef (never the render-scope prod): tiles are
   *  memoized past membership changes, so a stale closure must not resurrect
   *  or clobber entries. */
  async function attachArtwork(kind: "characters" | "products", id: string) {
    const dataUrl = await window.cascade.pickReferenceImage();
    if (!dataUrl) return;
    const current = prodRef.current;
    if (!current) return;
    const item = current[kind].find((c) => c.id === id);
    const imagePath = await persistRefImage(dataUrl, item?.name ?? kind);
    const latest = prodRef.current;
    if (!latest) return;
    saveField({ [kind]: latest[kind].map((c) => (c.id === id ? { ...c, imagePath, artwork: undefined } : c)) } as Partial<Production>);
  }
  function removeArtwork(kind: "characters" | "products", id: string) {
    const current = prodRef.current;
    if (!current) return;
    const item = current[kind].find((c) => c.id === id);
    if (item?.imagePath) void window.cascade.removeReferenceFile(current.meta.id, item.imagePath).catch(() => {});
    saveField({ [kind]: current[kind].map((c) => (c.id === id ? { ...c, artwork: undefined, imagePath: undefined } : c)) } as Partial<Production>);
  }

  /** Add a brand-new custom reference (materials, textures, hero props). A
   *  name that already exists gets a numbered suffix so a save never silently
   *  merges into (or collides with) the existing reference. Drops (artwork
   *  present) go through the save popup first — pre-filled with the file name
   *  and the panel's category; the inline "Add reference" form already
   *  collected both, so it saves directly. */
  async function addRef(name: string, categoryId?: string, artwork?: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    let chosenName = trimmed;
    let chosenCategoryId = categoryId;
    if (artwork) {
      const prodId = prodRef.current?.meta.id;
      const choice = await promptReferenceSave(trimmed, { title: "Save dropped image as reference", defaultCategoryId: categoryId });
      if (!choice || prodRef.current?.meta.id !== prodId) return;
      chosenName = choice.name;
      chosenCategoryId = choice.categoryId;
    }
    const imagePath = artwork ? await persistRefImage(artwork, chosenName) : undefined;
    const current = prodRef.current;
    if (!current) return;
    const finalName = uniqueRefName((current.references ?? []).map((r) => r.name), chosenName);
    saveField({ references: [...(current.references ?? []), { id: uid("ref"), name: finalName, categoryId: chosenCategoryId, imagePath, shotIds: [] }] });
  }
  /** Reference Moodboard: pick one image and add it as a new reference via
   *  the save popup, returning the id so the board can place the node where
   *  the user is. Cancelling either prompt saves nothing. */
  async function addMoodboardReference(): Promise<string | undefined> {
    const dataUrl = await window.cascade.pickReferenceImage();
    if (!dataUrl) return undefined;
    const prodId = prodRef.current?.meta.id;
    const choice = await promptReferenceSave(nextRefName(), { title: "Save picked image as reference" });
    if (!choice || prodRef.current?.meta.id !== prodId) return undefined;
    const imagePath = await persistRefImage(dataUrl, choice.name);
    if (!imagePath) return undefined;
    const latest = prodRef.current;
    if (!latest) return undefined;
    const finalName = uniqueRefName((latest.references ?? []).map((r) => r.name), choice.name);
    const id = uid("ref");
    saveField({ references: [...(latest.references ?? []), { id, name: finalName, ...(choice.categoryId ? { categoryId: choice.categoryId } : {}), imagePath, shotIds: [] }] });
    return id;
  }
  /** Reference Moodboard: dropped files become references (image/video/audio),
   *  returning their ids for board placement. */
  async function addMoodboardFiles(files: File[]): Promise<string[]> {
    const ids: string[] = [];
    for (const file of files) {
      const ref = await addFileReference("", file);
      if (ref?.id) ids.push(ref.id);
    }
    return ids;
  }
  /** Delete a custom reference entirely — entry, files, and every node +
   *  connection it had — via one atomic main-side op. The returned snapshot
   *  is authoritative: never filter locally, so a memoized tile holding a
   *  stale callback can't resurrect a deleted entry (zombie broken tile). */
  async function removeRef(id: string) {
    const current = prodRef.current;
    if (!current || removingRefIds.has(id) || refDeleteAsking.current.has(id)) return;
    // Guard the accident the in-use badge warns about: deleting a reference
    // something uses takes it out of those places, or leaves them without
    // their file, so name them. Main answers with the accounting purge uses
    // (the whole project document, the suites, the job queue), so a delete
    // never passes silently over a use purge would have kept the reference
    // for. If that check can't be made, the icon's verdict is what is known,
    // and the question says the check failed: unknown counts as used.
    refDeleteAsking.current.add(id);
    try {
      let reasons: string[];
      let unchecked = "";
      try {
        reasons = await window.cascade.referenceDeleteReasons(current.meta.id, id);
      } catch (e) {
        const usage = referenceUsage(current).get(id);
        reasons = usage ? [formatReferenceUsage(usage)] : [];
        unchecked = errorWords(e);
      }
      if (prodRef.current?.meta.id !== current.meta.id) return;
      if (reasons.length || unchecked) {
        const ref = (current.references ?? []).find((r) => r.id === id);
        const shown = reasons.slice(0, 4).join(" · ") + (reasons.length > 4 ? ` · and ${reasons.length - 4} more` : "");
        const body = [
          reasons.length ? `It's in use — ${shown}. Deleting it removes it from those places, or leaves them without it.` : "",
          unchecked ? `Cascade couldn't check every place it might be used (${unchecked}).` : "",
          "The reference moves to the Trash, with its file unless something else in the project shares that file, and can be restored from there. Restoring does not put it back where it was used.",
        ].filter(Boolean).join(" ");
        if (!(await confirmDestructive({ title: `Delete ${ref?.name ?? "this reference"}?`, body, confirmLabel: "Delete anyway" }))) return;
      }
    } finally {
      refDeleteAsking.current.delete(id);
    }
    if (prodRef.current?.meta.id !== current.meta.id) return;
    setRemovingRefIds((prev) => new Set(prev).add(id));
    setErr(null);
    try {
      const next = await window.cascade.deleteReference(current.meta.id, id);
      applySnapshot(next);
      bustAll();
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setRemovingRefIds((prev) => {
        const n = new Set(prev);
        n.delete(id);
        return n;
      });
    }
  }
  /** Read the project Trash from disk (main). A project that just closed, or
   *  a failed read, changes nothing shown. */
  const refreshRefTrash = useCallback((prodId: string) => {
    void Promise.resolve()
      .then(() => window.cascade.listReferenceTrash(prodId))
      .then((listing) => { if (prodRef.current?.meta.id === prodId) setRefTrash(listing); })
      .catch(() => { /* the button keeps its last count */ });
  }, []);
  // The Trash changes whenever a reference leaves or returns — a delete, a
  // purge, a restore, an undo or redo — or a card's picture is replaced, so
  // it is re-read when the set of references or one's file changes (and when
  // another project opens).
  const refTrashKey = prod ? `${prod.meta.id}|${(prod.references ?? []).map((r) => `${r.id}:${r.imagePath ?? ""}:${r.mediaPath ?? ""}`).join(",")}` : "";
  useEffect(() => {
    const prodId = prodRef.current?.meta.id;
    if (!refTrashKey || !prodId) { setRefTrash(null); return; }
    refreshRefTrash(prodId);
  }, [refTrashKey, refreshRefTrash]);
  // Both dialogs speak about one project: another one opening closes them.
  const refTrashProdId = prod?.meta.id ?? "";
  useEffect(() => {
    setRefPurge(null);
    setRefTrashOpen(false);
    setRefTrashErr(null);
  }, [refTrashProdId]);

  /** "Purge unused references": ask main what nothing uses. Nothing moves here. */
  async function openRefPurge() {
    const current = prodRef.current;
    if (!current) return;
    const prodId = current.meta.id;
    const mine = <T extends { prodId: string } | null>(s: T): boolean => !!s && s.prodId === prodId && prodRef.current?.meta.id === prodId;
    setRefPurge({ prodId, preview: null, busy: false, error: null, result: null });
    try {
      const preview = await window.cascade.referencePurgePreview(prodId);
      setRefPurge((s) => (mine(s) ? { ...s!, preview } : s));
    } catch (e) {
      setRefPurge((s) => (mine(s) ? { ...s!, error: `Couldn't work out which references are unused: ${errorWords(e)}` } : s));
    }
  }
  /** The preview's Confirm: purge exactly the references it listed (main
   *  checks each again and skips any that came into use since). */
  async function confirmRefPurge() {
    const current = prodRef.current;
    const purge = refPurge;
    // The preview is for one project: it is only ever confirmed for that one.
    if (!current || !purge?.preview || purge.prodId !== current.meta.id || refTrashWorking.current) return;
    const preview = purge.preview;
    refTrashWorking.current = true;
    setRefPurge((s) => (s ? { ...s, busy: true, error: null } : s));
    try {
      const res = await window.cascade.purgeReferences(current.meta.id, preview.items.map((i) => i.id));
      if (prodRef.current?.meta.id !== current.meta.id) return;
      applySnapshot(res.production);
      bustAll();
      void refreshList();
      setRefTrash(res.trash);
      setRefPurge(res.skipped.length ? { prodId: current.meta.id, preview, busy: false, error: null, result: { purged: res.purged, skipped: res.skipped } } : null);
    } catch (e) {
      setRefPurge((s) => (s ? { ...s, busy: false, error: `Nothing was purged: ${errorWords(e)}` } : s));
    } finally {
      refTrashWorking.current = false;
    }
  }
  async function restoreRefFromTrash(itemId: string) {
    const current = prodRef.current;
    if (!current || refTrashWorking.current) return;
    refTrashWorking.current = true;
    setRefTrashBusy(itemId);
    setRefTrashErr(null);
    try {
      const res = await window.cascade.restoreReferenceFromTrash(current.meta.id, itemId);
      if (prodRef.current?.meta.id !== current.meta.id) return;
      applySnapshot(res.production);
      bustAll();
      void refreshList();
      setRefTrash(res.trash);
    } catch (e) {
      setRefTrashErr(`Couldn't restore it: ${errorWords(e)}`);
      refreshRefTrash(current.meta.id);
    } finally {
      refTrashWorking.current = false;
      setRefTrashBusy(null);
    }
  }
  /** Empty Trash: permanently delete the items the confirmation counted. */
  async function emptyRefTrash(itemIds: string[]) {
    const current = prodRef.current;
    if (!current || refTrashWorking.current) return;
    refTrashWorking.current = true;
    setRefTrashBusy("empty");
    setRefTrashErr(null);
    try {
      const res = await window.cascade.emptyReferenceTrash(current.meta.id, itemIds);
      if (prodRef.current?.meta.id !== current.meta.id) return;
      setRefTrash(res.trash);
      if (res.failed.length) setRefTrashErr(`Couldn't delete ${res.failed.join(", ")}: a file may be open in another program. The rest is gone.`);
    } catch (e) {
      setRefTrashErr(`Couldn't empty the Trash: ${errorWords(e)}`);
      refreshRefTrash(current.meta.id);
    } finally {
      refTrashWorking.current = false;
      setRefTrashBusy(null);
    }
  }
  // What the reference tiles' right-click menu does to the selection: save
  // to disk (a copy named after the reference), rename, delete. The state,
  // the calls to main and the dialogs are in reference-bulk.tsx; a rename or
  // a delete comes back as the project main saved, which is what is shown.
  const currentProduction = useCallback(() => prodRef.current, []);
  const refBulkChanged = useCallback((next: Production) => { applySnapshot(next); bustAll(); void refreshList(); }, [applySnapshot, bustAll, refreshList]);
  const refBulk = useReferenceBulk({ production: currentProduction, onChanged: refBulkChanged, onError: setErr });
  /** The menu's "Move to ▸ New category…": the name is asked, main makes the
   *  category (or finds the one already called that) and saves it, and the
   *  selection moves in. Cancelling the name changes nothing. */
  async function moveRefsToNewCategory(ids: string[]) {
    const current = prodRef.current;
    if (!current || !ids.length) return;
    const name = await askName({
      title: ids.length === 1 ? "Move to a new category" : `Move ${ids.length} references to a new category`,
      label: "Category name",
      initial: "",
      confirmLabel: "Create and move",
    });
    if (!name?.trim() || prodRef.current?.meta.id !== current.meta.id) return;
    setErr(null);
    try {
      const res = await window.cascade.createReferenceCategory(current.meta.id, name.trim());
      if (prodRef.current?.meta.id !== current.meta.id) return;
      applySnapshot(res.production);
      moveReference(ids, res.category.id);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }
  /** Rename a custom reference in place. Main rewrites the reference's
   *  `@[name]` tags across every prompt store in the same atomic op, so its
   *  node graph follows the new name instead of disconnecting. */
  async function updateRef(id: string, name: string) {
    const current = prodRef.current;
    if (!current) return;
    const ref = (current.references ?? []).find((r) => r.id === id);
    if (!ref || ref.name === name) return;
    setErr(null);
    try {
      const next = await window.cascade.renameReference(current.meta.id, id, name);
      applySnapshot(next);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }
  /** Step 2: a video/audio file dropped on a references category becomes a
   *  media reference in that category — the panel already chose the name
   *  (filename) and category, so no save popup like the graph drop shows. */
  async function addDroppedMediaReference(file: File, categoryId?: string) {
    const current = prodRef.current;
    if (!current) return;
    const name = uniqueRefName((current.references ?? []).map((r) => r.name), file.name.trim().replace(/\.[^.]+$/, "").replace(/\s+/g, " ").slice(0, 60) || "Dropped reference");
    try {
      const saved = await window.cascade.addReferenceMedia(current.meta.id, file.name, file.type, await file.arrayBuffer());
      if (!saved) { setErr("Couldn't save the dropped media file."); return; }
      saveRefOnly(name, { media: saved.kind, mediaPath: saved.path, categoryId });
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }
  /** Set an audio reference's waveform color (per-file; follows the asset
   *  into every canvas that shows it). */
  function setRefWaveformColor(id: string, colorId: string) {
    const current = prodRef.current;
    if (!current) return;
    const refs = current.references ?? [];
    if (!refs.some((r) => r.id === id && r.waveformColor !== colorId)) return;
    saveField({ references: refs.map((r) => (r.id === id ? { ...r, waveformColor: colorId } : r)) });
  }
  /** Put a picked picture on an EXISTING reference card: the empty card's
   *  import and the populated card's replace. One atomic main-side op whose
   *  snapshot is authoritative, so the card keeps its id, place and fields.
   *  Cancel changes nothing and says nothing; any failure (unreadable, not a
   *  picture, can't be written or saved) is shown and leaves the card as it
   *  was — it used to be logged to the console only, or saved as a broken
   *  picture. One import per card at a time. */
  async function attachRefArtwork(id: string) {
    const current = prodRef.current;
    if (!current || refImportsRef.current.has(id)) return;
    refImportsRef.current.add(id);
    try {
      const dataUrl = await window.cascade.pickReferenceImage();
      if (!dataUrl || prodRef.current?.meta.id !== current.meta.id) return;
      setRefImportErr(null);
      const next = await window.cascade.setReferenceImage(current.meta.id, id, dataUrl);
      applySnapshot(next);
      void refreshList();
    } catch (e) {
      const name = (prodRef.current?.references ?? []).find((r) => r.id === id)?.name;
      const why = String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "");
      setRefImportErr(`Couldn't import the picture${name ? ` into "${name}"` : ""}: ${why}`);
    } finally {
      refImportsRef.current.delete(id);
    }
  }
  function removeRefArtwork(id: string) {
    const current = prodRef.current;
    if (!current) return;
    const ref = (current.references ?? []).find((r) => r.id === id);
    if (ref?.imagePath) void window.cascade.removeReferenceFile(current.meta.id, ref.imagePath).catch(() => {});
    saveField({ references: (current.references ?? []).map((r) => (r.id === id ? { ...r, artwork: undefined, imagePath: undefined } : r)) });
  }

  /** Step 2: rescan the production's references folder — images added externally
   *  (dropped straight into references/) are adopted as references. */
  async function rescanRefFolder() {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.scanReferencesFolder(prod.meta.id);
      applySnapshot(next);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }
  /** Step 2: generate or AI-edit a reference image via the media provider. The modal
   *  stays open (and shows errors) until the call succeeds. */
  async function runRefGen(opts: ReferenceImageGenOptions) {
    if (!prod) return;
    setErr(null);
    const next = await window.cascade.generateReferenceImage(prod.meta.id, opts);
    applySnapshot(next);
    void refreshList();
  }
  /** Step 2: generate a character-sheet reference via the media provider (the character
   *  is created/updated with the finished sheet). */
  async function runCharacterGen(opts: CharacterSheetGenOptions) {
    if (!prod) return;
    setErr(null);
    const next = await window.cascade.generateCharacterSheet(prod.meta.id, opts);
    applySnapshot(next);
    void refreshList();
  }
  /** Add a person/product the script-detection missed. */
  function addPerson(name: string, key: string) {
    if (!prod || !name.trim()) return;
    saveField({ characters: [...prod.characters, { id: uid("char"), name: name.trim(), key: key.trim() }] });
  }
  function addProduct(name: string) {
    if (!prod || !name.trim()) return;
    saveField({ products: [...prod.products, { id: uid("prod"), name: name.trim() }] });
  }

  function addCategory(name: string) {
    if (!prod || !name.trim()) return;
    saveField({ referenceCategories: [...(prod.referenceCategories ?? []), { id: uid("cat"), name: name.trim() }] });
  }

  /** Reads prodRef, as the size slider below does: a category panel that did
   *  not repaint keeps this callback from an older render, and the list it was
   *  drawn with can be missing a category made since (the save popup's New
   *  category) — writing that list back would delete it. */
  function renameCategory(id: string, name: string) {
    const current = prodRef.current;
    if (!current || !name.trim()) return;
    saveField({ referenceCategories: (current.referenceCategories ?? []).map((c) => c.id === id ? { ...c, name: name.trim() } : c) });
  }

  /** Persist a category's "Reference size" slider value (same saveField path
   *  as renames). Reads prodRef — not the render-scope prod — so a
   *  memoized panel's long-lived callback never writes a stale category
   *  list back during a drag. */
  function setCategoryTileSize(id: string, size: number) {
    const current = prodRef.current;
    if (!current) return;
    // The Uncategorized group ("") has no category record: its size lives
    // on the production itself (`uncategorizedTileSize`).
    if (!id) {
      saveField({ uncategorizedTileSize: refTileSize({ tileSize: size }) }, { coalesceKey: `tilesize:${id}`, coalesceMs: 800 });
      return;
    }
    saveField({ referenceCategories: applyCategoryTileSize(current.referenceCategories ?? [], id, size) }, { coalesceKey: `tilesize:${id}`, coalesceMs: 800 });
  }

  /** Reads prodRef, not the render-scope prod: a tile the last change never
   *  redrew still holds the callback it was drawn with, and must not write
   *  the list as it was then (a reference deleted since would come back). */
  function setRefPurpose(id: string, purpose: CustomRef["purpose"]) {
    const current = prodRef.current;
    if (!current) return;
    saveField({ references: (current.references ?? []).map((r) => (r.id === id ? { ...r, purpose, styleOnly: purpose === "style" ? true : undefined } : r)) });
  }

  /** Edit a reference's one-line "what this shows" card (Magic binding aid).
   *  Empty input clears it; when empty, offer a vision auto-draft first. */
  function describeRef(ref: CustomRef) {
    if (!prod || describingRefId === ref.id) return;
    const prodId = prod.meta.id;
    void runDescribeCardFlow(ref, {
      // The IPC returns a draft-only snapshot (main does not persist it):
      // read the drafted line out of it, but never apply it as saved state —
      // the card is only written when the user confirms the editor below.
      describe: async () => {
        const drafted = await window.cascade.describeReference(prodId, ref.id);
        return (drafted.references ?? []).find((r) => r.id === ref.id)?.visualSummary ?? "";
      },
      ask: (initial) => askName({
        title: `What does “${ref.name}” show?`,
        label: "One line Magic uses to cast this reference correctly (not prompt direction). Clear it to remove.",
        initial,
        confirmLabel: "Save card",
        validate: () => null,
      }),
      save: (clean) => {
        const latest = prodRef.current;
        if (!latest) return;
        saveField({ references: applyRefCard(latest.references ?? [], ref.id, clean) });
      },
      onDraftingChange: (drafting) => setDescribingRefId(drafting ? ref.id : null),
    });
  }

  function moveReference(ids: string[], categoryId?: string) {
    const current = prodRef.current;
    if (!current || !ids.length) return;
    const set = new Set(ids);
    saveField({ references: (current.references ?? []).map((r) => set.has(r.id) ? { ...r, categoryId } : r) });
  }

  /** Drag one reference tile — or the whole multi-selection — onto another to
   *  reorder it. The saved array order is what both the Design grid and the
   *  node editor's shelf render from; the dragged refs also adopt the target's
   *  category, so dropping across categories both moves and positions them. */
  function reorderReference(draggedIds: string[], targetId: string, after: boolean) {
    const current = prodRef.current;
    if (!current || !draggedIds.length) return;
    const refs = current.references ?? [];
    const reordered = reorderRefGroup(refs, draggedIds, targetId, after);
    if (reordered === refs) return;
    const target = refs.find((r) => r.id === targetId);
    const moved = new Set(draggedIds);
    const next = reordered.map((r) => (moved.has(r.id) ? { ...r, categoryId: target?.categoryId } : r));
    saveField({ references: next });
  }

  function approveSuggestion(suggestion: SuggestedReference) {
    if (!prod) return;
    saveField({
      references: [...(prod.references ?? []), { id: uid("ref"), name: uniqueRefName((prod.references ?? []).map((r) => r.name), suggestion.name), shotIds: [] }],
      suggestedReferences: (prod.suggestedReferences ?? []).filter((s) => s.id !== suggestion.id),
    });
  }

  function dismissSuggestion(suggestion: SuggestedReference) {
    if (!prod) return;
    saveField({
      suggestedReferences: (prod.suggestedReferences ?? []).filter((s) => s.id !== suggestion.id),
    });
  }

  /** Step 2: magic-wand refine one style's prompt in place (one LLM call). */
  async function refineStyle(id: string) {
    if (!prod || refiningStyleId) return;
    const s = (prod.styles ?? []).find((st) => st.id === id);
    if (!s || !s.prompt.trim()) return;
    setRefiningStyleId(id); setErr(null);
    try {
      const refined = await window.cascade.refineStylePrompt(prod.meta.id, s.prompt);
      saveField({ styles: (prod.styles ?? []).map((st) => (st.id === id ? { ...st, prompt: refined } : st)) });
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setRefiningStyleId(null);
    }
  }

  /** Step 2: edit one style's field (persisted immediately). */
  function setStyle(idx: number, patch: Partial<{ name: string; prompt: string; index: number; imagePath?: string; frameSource?: "upload" | "generated" | "reference" | "anchor"; model?: string; resolution?: string; params?: Record<string, string | number | boolean | string[]> }>) {
    if (!prod) return;
    saveField({
      styles: (prod.styles ?? []).map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    });
  }

  /** Step 2: append an empty style slot (up to 5). */
  function addStyle() {
    if (!prod || (prod.styles?.length ?? 0) >= MAX_STYLES) return;
    saveField({
      styles: [...(prod.styles ?? []), { id: uid("style"), index: (prod.styles?.length ?? 0) + 1, name: "", prompt: "" }],
    });
  }

  /** Step 2: append a style from a markdown preset (name + prompt copied in;
   *  the frame then comes from the usual upload/generate flow). */
  function addStyleFromPreset(file: string) {
    if (!prod || (prod.styles?.length ?? 0) >= MAX_STYLES) return;
    const preset = stylePresets.find((p) => p.file === file);
    if (!preset) return;
    saveField({
      styles: [...(prod.styles ?? []), { id: uid("style"), index: (prod.styles?.length ?? 0) + 1, name: preset.name, prompt: preset.prompt }],
    });
  }

  /**
   * Step 2: distill a style (name + prompt) from an image the user imported or
   * pasted. Refuses up front — with a popup — when the active chat model can't
   * see images.
   */
  async function styleFromImageDataUrl(dataUrl: string) {
    if (!prodRef.current || styleImgBusyRef.current) return;
    markStyleImgBusy(true);
    try {
      await distillStyleFromImage(dataUrl);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      markStyleImgBusy(false);
    }
  }

  /** The style-from-image work itself; the caller owns the busy flag so the
   *  "From image…" button can mark it before the file picker even opens. */
  async function distillStyleFromImage(dataUrl: string) {
    const start = prodRef.current;
    if (!start) return;
    if ((start.styles?.length ?? 0) >= MAX_STYLES) {
      setErr(`Style list is full — remove a style before adding one from an image.`);
      return;
    }
    setErr(null);
    // Vision check against the live model list; if it can't be verified we let
    // the request run and surface whatever the API reports.
    try {
      const [s, res] = await Promise.all([window.cascade.getSettings(), window.cascade.listModels()]);
      const models = res.ok ? res.models : [];
      const info = models.find((m) => m.id === s.model);
      if (info && !info.vision) {
        setVisionWarnModel(info.id);
        return;
      }
    } catch { /* fall through — the generation call reports its own errors */ }
    const style = await window.cascade.styleFromImage(start.meta.id, dataUrl);
    // Append against the freshest production (never the render-scope one):
    // the LLM call above can take seconds, during which styles may have
    // been edited — or another production opened.
    const current = prodRef.current;
    if (!current || current.meta.id !== start.meta.id) return;
    if ((current.styles?.length ?? 0) >= MAX_STYLES) {
      setErr(`Style list is full — remove a style before adding one from an image.`);
      return;
    }
    saveField({
      styles: [...(current.styles ?? []), { id: uid("style"), index: (current.styles?.length ?? 0) + 1, name: style.name, prompt: style.prompt, ...(style.imagePath ? { imagePath: style.imagePath, frameSource: "reference" as const } : {}) }],
    });
  }

  /** Step 2: generate a style frame (look plate) for one style via IPC,
   *  forwarding its per-style model/resolution/params overrides ("auto"/
   *  absent = inherit the production default). Queued per style so repeated
   *  clicks wait their turn and the button shows the queued count. */
  function generateStyleFrame(styleId: string) {
    const current = prodRef.current;
    if (!current) return;
    const style = (current.styles ?? []).find((s) => s.id === styleId);
    // A stored pick missing from the active vendor's list falls back to the
    // production default instead of billing (or failing on) a stale slug.
    const liveModel = style?.model && style.model !== "auto" && imageMasterModels.some((m) => m.id === style.model)
      ? style.model
      : undefined;
    const model = styleFrameOverride(liveModel);
    const resolution = styleFrameOverride(style?.resolution);
    const params = style?.params && Object.keys(style.params).length ? { ...style.params } : undefined;
    setErr(null);
    genQueue.enqueue(genKeys.styleFrame(styleId), () => {
      // Keep the sibling style-frame controls disabled while this job runs.
      setStyleFrameBusy(styleId);
      return window.cascade.generateStyleFrame(current.meta.id, styleId, model, resolution, params)
        .then((next) => { applySnapshot(next); void refreshList(); })
        .catch((e) => setErr(String(e).replace(/^Error:\s*/, "")))
        .finally(() => setStyleFrameBusy(null));
    });
  }

  /** Step 2: reclaim a style frame from a vendor job that outlived the
   *  generating call (the wait timed out or a transient error hit). The job
   *  keeps rendering server-side, so rechecking polls it again and downloads
   *  the finished frame when ready. */
  async function recheckStyleFrame(styleId: string) {
    if (!prod || styleRecheckIds.has(styleId)) return;
    setErr(null);
    setStyleRecheckIds((prev) => new Set(prev).add(styleId));
    try {
      const next = await window.cascade.recheckStyleFrame(prod.meta.id, styleId);
      applySnapshot(next);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setStyleRecheckIds((prev) => {
        const n = new Set(prev);
        n.delete(styleId);
        return n;
      });
    }
  }

  /** Step 2: attach a picked file as one style's frame. The busy flag is
   *  marked before the picker opens so the button shows it is working
   *  through the picker and the attach. */
  async function uploadStyleFrame(styleId: string) {
    if (!prodRef.current || styleFrameBusy) return;
    setStyleFrameBusy(styleId);
    setErr(null);
    let dataUrl: string | null;
    try {
      dataUrl = await window.cascade.pickReferenceImage();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      setStyleFrameBusy(null);
      return;
    }
    const current = prodRef.current;
    if (!dataUrl || !current) {
      setStyleFrameBusy(null);
      return;
    }
    apply(window.cascade.setStyleFrame(current.meta.id, styleId, dataUrl).finally(() => setStyleFrameBusy(null)));
  }

  /** Step 2: drop files onto a style card to set its frame. */
  async function dropStyleFrame(styleId: string, files: FileList | File[]) {
    if (!prod || styleFrameBusy) return;
    const file = Array.from(files).find((f) => f.type.startsWith("image/"));
    if (!file) return;
    setStyleFrameBusy(styleId);
    setErr(null);
    try {
      const dataUrl = await importableImageDataUrl(file);
      if (!dataUrl) { setStyleFrameBusy(null); return; }
      if (!prodRef.current) { setStyleFrameBusy(null); return; }
      apply(window.cascade.setStyleFrame(prodRef.current.meta.id, styleId, dataUrl).finally(() => setStyleFrameBusy(null)));
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      setStyleFrameBusy(null);
    }
  }

  /** Step 2: pick an image file and generate a style from it. The busy flag
   *  is marked before the picker opens so the button shows it is working
   *  through the picker, the model preflight, and the LLM call. */
  async function pickStyleImage() {
    if (!prodRef.current || styleImgBusyRef.current) return;
    markStyleImgBusy(true);
    setErr(null);
    try {
      const dataUrl = await window.cascade.pickReferenceImage();
      if (!dataUrl) return;
      await distillStyleFromImage(dataUrl);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      markStyleImgBusy(false);
    }
  }

  /** The name suggested for a reference that has none yet (a pasted or picked
   *  picture): "Ref", then "Ref.001", "Ref.002", … by the one rule for a
   *  taken name. */
  function nextRefName(): string {
    return collisionFreeRefName((prodRef.current?.references ?? []).map((r) => r.name), "Ref");
  }

  /** The save-reference popup: name + category for a brand-new reference.
   *  Null means the user cancelled — callers must create nothing. */
  async function promptReferenceSave(initialName: string, opts?: { title?: string; defaultCategoryId?: string; onConfirm?: (choice: ReferenceSaveChoice) => Promise<string | null>; busyLabel?: string }): Promise<ReferenceSaveChoice | null> {
    const current = prodRef.current;
    if (!current) return null;
    return askReferenceSave({
      title: opts?.title ?? "Save reference",
      label: "This name is how prompts cite the reference (@[name]).",
      confirmLabel: "Save reference",
      initialName,
      categories: current.referenceCategories ?? [],
      existingNames: (current.references ?? []).map((r) => r.name),
      defaultCategoryId: opts?.defaultCategoryId,
      onConfirm: opts?.onConfirm,
      busyLabel: opts?.busyLabel,
      onCreateCategory: createCategoryForSave(current.meta.id),
    });
  }

  /** The popup's "New category…": main adds (or finds) the category and this
   *  workspace takes the saved production before the popup lets Save through,
   *  so the reference's own save — a whole-document save on several paths —
   *  carries the category instead of writing the list back without it. */
  function createCategoryForSave(prodId: string) {
    const create = referenceCategoryCreator(prodId, (next) => { applySnapshot(next); });
    return async (name: string) => {
      const made = await create(name);
      if (!(prodRef.current?.referenceCategories ?? []).some((c) => c.id === made.id)) {
        throw new Error("the project changed while the category was being made");
      }
      return made;
    };
  }

  /** Shared: read a File as a data URL. */
  function fileToDataUrl(file: File): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  /** Resolve a reference's image to a data URL (legacy inline or on-disk file). */
  async function referenceToDataUrl(refId: string): Promise<string | null> {
    if (!prod) return null;
    const all: Array<{ id: string; artwork?: string; imagePath?: string }> = [
      ...prod.characters,
      ...prod.products,
      ...(prod.references ?? []),
    ];
    const ref = all.find((r) => r.id === refId);
    if (!ref) return null;
    if (ref.artwork) return ref.artwork;
    if (ref.imagePath) {
      try {
        const url = cascadeMedia(prod.meta.id, ref.imagePath);
        const res = await fetch(url);
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result as string);
          fr.onerror = reject;
          fr.readAsDataURL(blob);
        });
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Step 2: drag a reference image onto the "From image" button to generate a style from it. */
  async function styleFromReferenceId(refId: string) {
    const dataUrl = await referenceToDataUrl(refId);
    if (!dataUrl) { setErr("Couldn't load that reference image."); return; }
    await styleFromImageDataUrl(dataUrl);
  }

  /** Create a pasted image as a new reference. The image data is
   *  materialized at paste time; the save popup (next Ref_001-style name,
   *  Uncategorized by default) then commits inside the dialog — busy while
   *  writing, inline error + retry on failure, closing only once the saved
   *  production verifiably contains the reference. Cancelling saves
   *  nothing. Returns the created reference (for the node graph). */
  async function createReferenceFromFile(file: File): Promise<{ id: string; name: string; artwork: string } | null> {
    if (!prodRef.current) return null;
    if (!file.type.startsWith("image/")) {
      setErr(`${file.name}: not an image file.`);
      return null;
    }
    const prodId = prodRef.current.meta.id;
    // Materialize the image NOW, at paste time — the Save commit must never
    // run against unfinished data. Declining the oversize conversion aborts
    // here, explicitly, before the save popup ever opens.
    const pendingData = await beginImportableImageDataUrl(file);
    if (!pendingData || prodRef.current?.meta.id !== prodId) return null;
    let dataUrl: string | null = null;
    let inFlight: Promise<string> = pendingData.dataUrl;
    void inFlight.catch(() => {}); // awaited (and surfaced) at commit; avoid an unhandled rejection while the popup waits
    const ensureDataUrl = async (): Promise<string> => {
      if (dataUrl) return dataUrl;
      try {
        dataUrl = await inFlight;
        return dataUrl;
      } catch (e) {
        // A retry re-reads the file instead of re-awaiting the failed read.
        inFlight = (async () => {
          const again = await beginImportableImageDataUrl(file);
          if (!again) throw new Error("Image conversion was cancelled.");
          return again.dataUrl;
        })();
        void inFlight.catch(() => {});
        throw e;
      }
    };
    // One id per pasted image, minted up front: retries and double-clicks
    // can only ever produce this one reference.
    const id = uid("ref");
    let finalName: string | null = null;
    let imagePath: string | undefined;
    let created: { id: string; name: string; artwork: string } | null = null;
    const commit = async (choice: ReferenceSaveChoice): Promise<string | null> => {
      try {
        if (prodRef.current?.meta.id !== prodId) throw new Error("the production changed — paste the image again.");
        const url = await ensureDataUrl();
        const chosen = uniqueRefName((prodRef.current?.references ?? []).map((r) => r.name), choice.name);
        if (chosen !== finalName) { finalName = chosen; imagePath = undefined; }
        imagePath ??= await persistRefImageOrThrow(url, finalName);
        await commitReferenceRecord({ id, name: finalName, categoryId: choice.categoryId, imagePath });
        created = { id, name: finalName, artwork: cascadeMedia(prodId, imagePath) };
        return null;
      } catch (e) {
        const reason = String(e).replace(/^Error:\s*/, "");
        console.error(`[paste-reference] Couldn't save pasted image as reference "${choice.name}": ${reason}`);
        return `Couldn't save the pasted image: ${reason} Your image is still here — try Save again.`;
      }
    };
    const choice = await promptReferenceSave(nextRefName(), { title: "Save pasted image as reference", onConfirm: commit });
    if (!choice) return null;
    return created;
  }

  // Step 2: while the Design panel is open, Ctrl+V with an image creates a
  // reference via the save popup (one prompt per image, sequentially).
  // Text pastes are untouched. When the node graph is open, it owns paste (see NodeGraphModal).
  useEffect(() => {
    if (prod?.currentStep !== 2) return;
    const onPaste = (e: ClipboardEvent) => {
      // If the node graph modal is open, let it handle paste (creates a ref via its own handler).
      if (document.querySelector(".prod-graph-overlay")) return;
      // A paste carrying text into a text field stays the field's; an image-only paste registers even from one (it could never land there).
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) && (clipboardText(e.clipboardData) || !t.closest?.(".prod-workspace"))) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (!files.length) return;
      e.preventDefault();
      void (async () => {
        try {
          for (const f of files) await createReferenceFromFile(f);
        } catch (e) {
          console.error(`[paste-reference] Paste failed: ${String(e).replace(/^Error:\s*/, "")}`);
          setErr("Couldn't save the pasted image. Try pasting it again.");
        }
      })();
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [prod?.currentStep, prod?.references, prod?.meta.id]);

  // Node-graph paste is owned by NodeGraphModal (it creates the reference via
  // onDropFile and places the node on the canvas at the paste point).

  // In-betweener: which video models accept a dedicated end frame (live
  // capability data, warmed when the media models were listed, so this is
  // usually instant), unioned with the user's manual allowlist in main.
  // Null = not loaded yet → the tween lists show every video model until it
  // resolves; once resolved the lists are strictly limited to these ids.
  // Refetched on provider change so the tween list always tracks the global
  // provider's models (the probe is per-vendor, like the model list itself).
  const [endFrameModelIds, setEndFrameModelIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (!graphShotId) return;
    let live = true;
    const load = () => {
      setEndFrameModelIds(null);
      window.cascade.videoEndFrameModels()
        .then((ids) => { if (live) setEndFrameModelIds(ids); })
        .catch(() => { if (live) setEndFrameModelIds([]); });
    };
    load();
    // The dev customizer declares end-frame capability by assigning the
    // `video:tween` surface; refresh so the tween list follows without a reopen.
    window.addEventListener("cascade:media-provider-changed", load);
    return () => { live = false; window.removeEventListener("cascade:media-provider-changed", load); };
  }, [graphShotId, prod?.meta.id, mediaProviderId]);

  /** Step 2: remove a style and renumber the rest. */
  function removeStyle(idx: number) {
    if (!prod) return;
    saveField({
      styles: (prod.styles ?? []).filter((_, i) => i !== idx).map((s, i) => ({ ...s, index: i + 1 })),
    });
  }

  /** Step 2: global brand palette/font (applied to every style's prompts). */
  function setBrandColor(idx: number, value: string) {
    if (!prod) return;
    const colors = [...(prod.brand?.colors ?? [])].slice(0, 5);
    // Grow only as far as the touched slot — never pad the whole palette.
    while (colors.length <= Math.min(idx, 4)) colors.push("");
    colors[Math.min(idx, 4)] = value;
    saveField({ brand: { colors, font: prod.brand?.font ?? "" } });
  }
  function removeBrandColor(idx: number) {
    if (!prod) return;
    const colors = (prod.brand?.colors ?? []).filter((_, i) => i !== idx);
    saveField({ brand: { colors, font: prod.brand?.font ?? "" } });
  }
  function setBrandFont(font: string) {
    if (!prod) return;
    saveField({ brand: { colors: (prod.brand?.colors ?? []).slice(0, 5), font } });
  }

  async function ingest(src: string) {
    if (!prod || !src.trim()) return;
    setBusy(true); setErr(null);
    try {
      const next = await window.cascade.ingestScript(prod.meta.id, src.trim());
      setProd(next);
      applyScriptSource(next.scriptSource ?? null);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  /** Step 1: skip ingestion entirely — seed one scene with five blank shots. */
  async function startBlank() {
    if (!prod) return;
    setBusy(true); setErr(null);
    try {
      const next = await window.cascade.startBlank(prod.meta.id);
      setProd(next);
      applyScriptSource(next.scriptSource ?? null);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  /** Step 3: generate frames for shots missing artwork. Uncapped up to the
   *  pipeline's own 200-frame ceiling (the per-run cap field was removed). */
  async function genBoards() {
    if (!prod || boardsBusy) return;
    setBoardsBusy(true); setErr(null);
    try {
      const next = await window.cascade.generateBoards(prod.meta.id, { maxShots: 200 });
      applySnapshot(next);
      bustAll();
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBoardsBusy(false);
    }
  }

  /** Step 3: regenerate shot frames. Clicks are batched into serialised
   * `regenerateBoards` runs — several frames generate in parallel inside one
   * shared production (so their artwork never clobbers each other on save),
   * while batches themselves never overlap. Each shot tracks its own in-flight
   * state in `regenIds`; repeated clicks queue another round and are counted in
   * `regenQueued` so the button reads "Generating… (N queued)". */
  async function runRegenBatch(batch: string[]) {
    if (!prod) return;
    regenRunningRef.current = true;
    setRegenIds((prev) => new Set([...prev, ...batch]));
    try {
      const next = await window.cascade.regenerateBoards(prod.meta.id, batch);
      applySnapshot(next);
      bustMany(batch);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      const pending = regenPendingRef.current;
      // Keep a frame spinning while it still has a queued round, so the button
      // never flickers to idle between batches.
      setRegenIds((prev) => {
        const n = new Set(prev);
        batch.forEach((id) => { if (!pending.includes(id)) n.delete(id); });
        return n;
      });
      regenRunningRef.current = false;
      // Dispatch the next round (distinct shots together, repeats next round).
      const { batch: nextBatch, remaining } = nextRegenRound(pending);
      regenPendingRef.current = remaining;
      setRegenQueued(countByShot(remaining));
      if (nextBatch.length) void runRegenBatch(nextBatch);
    }
  }

  async function regenBoard(shotId: string) {
    if (!prod) return;
    await promptSaveQueue.current;
    if (regenRunningRef.current) {
      // A batch is in flight; queue another round for this shot.
      regenPendingRef.current.push(shotId);
      setRegenQueued(countByShot(regenPendingRef.current));
    } else {
      void runRegenBatch([shotId]);
    }
  }

  /** Step 3: reclaim a shot's frame from a vendor job that outlived the
   *  generating call (the wait timed out or the download failed). The job keeps
   *  rendering server-side, so rechecking polls it again and downloads the
   *  finished frame when ready. */
  async function recheckBoard(shotId: string) {
    if (!prod || recheckIds.has(shotId)) return;
    setErr(null);
    setRecheckIds((prev) => new Set(prev).add(shotId));
    try {
      const next = await window.cascade.recheckBoard(prod.meta.id, shotId);
      applySnapshot(next);
      bustOne(shotId);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setRecheckIds((prev) => {
        const n = new Set(prev);
        n.delete(shotId);
        return n;
      });
    }
  }

  /** Fetch a shot's clip from a video job that outlived the generating call
   *  (the wait timed out or the download failed). The job keeps rendering
   *  server-side, so fetching polls it again and downloads the clip when ready;
   *  main applies it to whichever node/field submitted it. */
  async function recheckVideo(shotId: string) {
    if (!prod || videoRecheckIds.has(shotId)) return;
    setErr(null);
    setVideoRecheckIds((prev) => new Set(prev).add(shotId));
    try {
      const next = await window.cascade.recheckVideo(prod.meta.id, shotId);
      applySnapshot(next);
      bustOne(shotId);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setVideoRecheckIds((prev) => {
        const n = new Set(prev);
        n.delete(shotId);
        return n;
      });
    }
  }

  /** Check EVERY generation of this production that is still rendering,
   *  pictures and videos, oldest first, and apply any clips that downloaded
   *  without being recorded. Main tallies recovered / still rendering / failed
   *  in the production log; here we just apply the fresh snapshot and repaint
   *  every thumbnail. */
  async function fetchGenerations() {
    if (!prod || fetchGenerationsBusy) return;
    setErr(null);
    setFetchGenerationsBusy(true);
    try {
      const next = await window.cascade.fetchGenerations(prod.meta.id);
      applySnapshot(next);
      bustAll();
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setFetchGenerationsBusy(false);
    }
  }

  /** Check these rows of the generation log with their provider, one after
   *  another in the order given (a node's Fetch passes them oldest first), and
   *  bring in what is ready. Each answer is the production as main left it.
   *  Rejects with the reason of the first check that failed, so the node that
   *  asked can say it beside its button; the rest are left for the next Fetch. */
  async function fetchGenerationRows(rowIds: string[]): Promise<void> {
    const current = prodRef.current;
    if (!current || rowIds.length === 0) return;
    const prodId = current.meta.id;
    const shotOf = new Map((generations?.rows ?? []).map((r) => [r.id, r.shotId]));
    try {
      for (const rowId of rowIds) {
        const next = await window.cascade.recheckGeneration(prodId, rowId);
        if (prodRef.current?.meta.id !== prodId) return;
        applySnapshot(next);
        const shotId = shotOf.get(rowId);
        if (shotId) bustOne(shotId);
      }
    } finally {
      void refreshList();
    }
  }

  /** Stop tracking one generation: its row stays in the log as stopped and no
   *  Fetch asks for it again. The provider may still finish it. */
  async function stopGenerationRow(rowId: string): Promise<void> {
    const prodId = prodRef.current?.meta.id;
    if (!prodId) return;
    applyGenerations(await window.cascade.stopGeneration(prodId, rowId));
  }

  /** Add a generation found in a provider's own list of recent jobs to a node
   *  of a shot ("Find lost generations"). Main tracks it and lands it as any
   *  late result lands; the answer is the production as main left it. */
  async function addLostGeneration(shotId: string, job: LostGenerationJob, target: PendingImageTarget | PendingVideoTarget): Promise<void> {
    const prodId = prodRef.current?.meta.id;
    if (!prodId) return;
    const next = await window.cascade.addLostGeneration(prodId, shotId, job, target);
    if (prodRef.current?.meta.id !== prodId) return;
    applySnapshot(next);
    bustOne(shotId);
    void refreshList();
  }

  /** The user has seen the takes that arrived without being selected. */
  async function acknowledgeGenerationRows(rowIds: string[]): Promise<void> {
    const prodId = prodRef.current?.meta.id;
    if (!prodId) return;
    for (const rowId of rowIds) applyGenerations(await window.cascade.acknowledgeGeneration(prodId, rowId));
  }

  /** Discard a shot's pending vendor job without reclaiming it (right-click
   *  menu escape hatch). The job can't be rechecked afterwards — Regenerate
   *  submits fresh. */
  async function clearPending(shotId: string, kind: "image" | "video") {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.clearPending(prod.meta.id, shotId, kind);
      applySnapshot(next);
      bustOne(shotId);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 3: export every shot's prompt to boards/prompts.md. */
  async function exportPrompts() {
    if (!prod) return;
    setErr(null);
    try {
      await window.cascade.exportBoardPrompts(prod.meta.id);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /**
   * Step 3 manual workflow: pick externally generated frames and match them
   * to shots by the 4-digit number in the filename (or one file → one shot
   * when `shotId` is given). No files picked + no shotId = scan the
   * boards/import/ folder instead.
   */
  async function importFrames(shotId?: string) {
    if (!prod || importBusy) return;
    setImportBusy(true); setErr(null);
    try {
      const files = await window.cascade.pickBoardImages();
      if (!files.length) return;
      const next = await window.cascade.importBoards(prod.meta.id, files, shotId);
      setProd(next);
      if (shotId) bustOne(shotId);
      else bustAll();
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setImportBusy(false);
    }
  }

  /** Step 3: import one OS file dropped onto a panel as that shot's frame
   *  (image) or clip (video). Browser File drops carry no disk path: images
   *  are read as a data URL and sent via `importBoardImage` (the picker's
   *  disk-path `importBoards` can't consume them); videos ride raw bytes via
   *  `importBoardVideo`, which saves the clip as a reference video piped to
   *  the frame output. */
  async function dropBoardFiles(shotId: string, files: FileList | File[]) {
    if (!prod || importBusy) return;
    const list = Array.from(files);
    if (!list.length) return;
    const media = list.find((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
    if (!media) { setErr("Only image or video files can be dropped onto panels."); return; }
    if (media.type.startsWith("video/")) {
      setImportBusy(true); setErr(null);
      try {
        const bytes = await media.arrayBuffer();
        const next = await window.cascade.importBoardVideo(prod.meta.id, shotId, media.name, media.type, bytes);
        setProd(next);
        bustOne(shotId);
        void refreshList();
      } catch (e) {
        setErr(String(e).replace(/^Error:\s*/, ""));
      } finally {
        setImportBusy(false);
      }
      return;
    }
    const file = media;
    setImportBusy(true); setErr(null);
    try {
      const dataUrl = await importableImageDataUrl(file);
      if (!dataUrl) return;
      const next = await window.cascade.importBoardImage(prod.meta.id, shotId, file.name, dataUrl);
      setProd(next);
      bustOne(shotId);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setImportBusy(false);
    }
  }

  /** Step 3: scan boards/import/ for shot-numbered images dropped there. */
  async function scanImportFolder() {
    if (!prod || importBusy) return;
    setImportBusy(true); setErr(null);
    try {
      const next = await window.cascade.importBoards(prod.meta.id);
      setProd(next);
      bustAll();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setImportBusy(false);
    }
  }

  /** Refresh Storyboard Images: takes whose files were moved or renamed are
   *  linked to those same files again. No take is added and nothing is
   *  reselected; what cannot be found is marked "missing file". */
  async function refreshBoardLinks() {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.refreshBoardLinks(prod.meta.id);
      setProd(next);
      bustAll();
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 3: repair drift between shot numbers and board folders. The scan
   *  (read-only) lists every proposed relink from the node graph's wiring,
   *  every shot with no frames on disk, and any orphaned folders; nothing
   *  moves until the user confirms, and the repair never deletes files. */
  async function repairBoardLinks() {
    if (!prod) return;
    setErr(null);
    try {
      const report = await window.cascade.scanBoardRelinks(prod.meta.id);
      const parts: string[] = [];
      for (const r of report.relinks) parts.push(`Shot ${r.number}: rename ${r.foundFolder} → ${r.expectedFolder}`);
      for (const r of report.pipeRestores) parts.push(`Shot ${r.number}: restore its frame output from the node graph`);
      for (const m of report.missing) parts.push(`Shot ${m.number}: no frames found anywhere on disk`);
      for (const c of report.conflicts) parts.push(`Shot ${c.number}: cannot relink — ${c.reason}`);
      for (const o of report.orphans) parts.push(`Orphaned folder ${o} (no shot owns that number; left untouched)`);
      if (!report.relinks.length && !report.pipeRestores.length) {
        setErr(parts.length ? `Repair scan: nothing to relink. ${parts.join(" • ")}` : "Repair scan: shot numbers and board folders already agree.");
        return;
      }
      const ok = await confirmDestructive({
        title: "Repair storyboard frame links?",
        body: `${parts.join(" • ")}. Folders are renamed to their shots' current numbers and each frame is re-registered from the node graph. Nothing is deleted.`,
        confirmLabel: "Repair frames",
        danger: false,
      });
      if (!ok) return;
      const next = await window.cascade.applyBoardRelinks(prod.meta.id);
      setProd(next);
      bustAll();
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 4: pick an audio file for the timeline (the editor's
   *  Import audio button). Main copies + probes; the editor places
   *  the clip on an audio track. */
  async function importTimelineAudioFile(): Promise<{ rel: string; name: string; durationSec: number | null } | null> {
    if (!prod) return null;
    setErr(null);
    try {
      return await window.cascade.importTimelineAudio(prod.meta.id);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      return null;
    }
  }

  /** Re-render a shot's composer prompt after a style-selection change.
   *  The content currently on display (the Magic Prompt text while Magic is
   *  on) is preserved as-is — only the Style paragraph is re-derived from
   *  the new selection. Re-deriving content from the stored original
   *  (`renderShotPrompt` reads `shot.prompt`) would silently swap the magic
   *  text back to the original on every style change, and a later
   *  blur-commit would overwrite the stored magic entry with it. Falls back
   *  to the stored-prompt render when nothing is on display for the shot. */
  function rerenderComposerForStyle(base: Production, shot: ProductionShot): string {
    const displayed = promptCacheRef.current[shot.id]?.trim();
    const magic = base.magicEnabled ? base.magicPrompts?.[shot.id]?.trim() : undefined;
    const source = displayed || magic;
    if (!source) return renderShotPrompt(base, shot, "composer");
    const content = stripSharedSections(source);
    return reconcileRefTags(base, shot, "composer", renderPromptText(content, promptRefsFor(base, shot, "composer")));
  }

  /** Step 3: pick one shot's render style (stores the style's stable id and
   *  mirrors the stored graph's style edge). The prompt itself stays content-only
   *  — the Style section renders from the plugged library entry on read, so
   *  editing the style in Design reaches every consumer with no stored copy.
   *  Selection and wire always mirror: a style <> plugged edge, None <> no edge. */
  async function updateShotStyle(shotId: string, styleId: string) {
    if (!prod) return;
    const target = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!target) return;
    const patch: Partial<ProductionShot> = { style: styleId || undefined, styleNone: !styleId };
    if (target.graph) patch.graph = setStyleEdge(target.graph, "composer", !!styleId);
    else patch.graphStyleConnected = !!styleId; // pre-graph fallback
    const next: Production = { ...prod, scenes: prod.scenes.map((sc) => ({
      ...sc,
      shots: sc.shots.map((s) => s.id === shotId ? { ...s, ...patch } : s),
    })) };
    setProd(next);
    // Re-derive the focused prompt from the new selection (content-only cache).
    if (promptShotId === shotId) {
      const rerendered = rerenderComposerForStyle(next, next.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId)!);
      promptCacheRef.current[shotId] = rerendered;
      setPromptForShot(shotId, rerendered);
    }
    void persistProduction(next).then(async () => {
      await refreshList();
      // The save may resolve after the user switched frames: always refresh
      // this shot's cache, but only push live text while it is still focused —
      // otherwise the edited shot's prompt overwrites the newly selected frame.
      try {
        const updated = await window.cascade.getBoardPrompt(next.meta.id, shotId);
        if (updated == null) return;
        promptCacheRef.current[shotId] = updated;
        if (promptShotIdRef.current === shotId) setPromptForShot(shotId, updated);
      } catch { /* keep the last good prompt on IPC failure */ }
    }).catch(() => {});
  }

  /** Node-graph style picker: same mirroring as the classic dropdown —
   *  selection + the stored graph's style edge, never a pasted paragraph. */
  function setGraphStyle(shotId: string, styleId: string) {
    if (!prod) return;
    const target = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!target) return;
    const patch: Partial<ProductionShot> = { style: styleId || undefined, styleNone: !styleId };
    if (target.graph) patch.graph = setStyleEdge(target.graph, "composer", !!styleId);
    else patch.graphStyleConnected = !!styleId;
    saveField({
      scenes: prod.scenes.map((sc) => ({
        ...sc,
        shots: sc.shots.map((s) => s.id === shotId ? { ...s, ...patch } : s),
      })),
    });
    // Refresh the shared live prompt (the modal reads it as its composer value).
    const nextShot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (nextShot) {
      const rerendered = rerenderComposerForStyle(prod, { ...nextShot, ...patch });
      promptCacheRef.current[shotId] = rerendered;
      if (promptShotId === shotId || graphShotId === shotId) setPromptForShot(shotId, rerendered);
    }
  }


  /** Create/reuse a reference, optionally recording its shot association.
 *  Returns the new references array (undefined when the production is gone). */
  function upsertReference(name: string, ref: { artwork?: string; imagePath?: string; media?: "video" | "audio"; mediaPath?: string; categoryId?: string }, shotId?: string): Production["references"] | undefined {
    const current = prodRef.current;
    if (!current) return undefined;
    const existing = (current.references ?? []).find((r) => r.name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      return (current.references ?? []).map((r) => r.id === existing.id ? {
        ...r,
        artwork: r.artwork ?? ref.artwork,
        imagePath: r.imagePath ?? ref.imagePath,
        media: r.media ?? ref.media,
        mediaPath: r.mediaPath ?? ref.mediaPath,
        ...(shotId ? { shotIds: Array.from(new Set([...(r.shotIds ?? []), shotId])) } : {}),
      } : r);
    }
    return [...(current.references ?? []), { id: uid("ref"), name, artwork: ref.artwork, imagePath: ref.imagePath, media: ref.media, mediaPath: ref.mediaPath, ...(ref.categoryId ? { categoryId: ref.categoryId } : {}), ...(shotId ? { shotIds: [shotId] } : {}) }];
  }

  /** Step 3: attach a reference (image file, or an on-disk video/audio file)
   *  to a shot and tag it at the end of that shot's prompt, reusing an
   *  existing reference of the same name. Used by frame drops. */
  async function attachReferenceToPrompt(shotId: string, name: string, ref: { artwork?: string; imagePath?: string; media?: "video" | "audio"; mediaPath?: string; categoryId?: string }) {
    if (!prod) return;
    setErr(null);
    try {
      const target = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      if (!target) { setErr("Couldn't find the destination frame."); return; }
      const currentPrompt = target.prompt?.trim() || await window.cascade.getBoardPrompt(prod.meta.id, shotId) || "";
      const prompt = addRefTag(currentPrompt, name);
      // Keep the prompt cache in sync so a later selection of this shot (via
      // focusPrompt, which reads the cache) shows the tagged prompt — the
      // board-refresh effect (focusedBust) may not have fired yet.
      promptCacheRef.current[shotId] = prompt;
      if (promptShotIdRef.current === shotId) setPromptForShot(shotId, prompt);
      const references = upsertReference(name, ref, shotId);
      if (prod.magicEnabled) {
        // Magic prompts keep content-only text in magicPrompts[shotId] — the
        // effective prompt, reference resolution, and the node graph all read
        // magicPrompts first, so a tag written to shot.prompt would be lost.
        // Persist it through the dedicated handler: main owns magicPrompts, so
        // a whole-document save must NOT carry the map (a stale snapshot would
        // revert other shots' prompts). Save the reference first so the
        // handler's reloaded snapshot sees it.
        const base = prodRef.current ?? prod;
        const content = (base.magicPrompts?.[shotId] ?? parsePromptBoxes(currentPrompt).content ?? "").trim();
        const next = addRefTag(content, name);
        const withRefs: Production = { ...base, references };
        prodRef.current = withRefs;
        setProd(withRefs);
        await persistProduction(withRefs);
        const saved = await window.cascade.updateBoardPrompt(withRefs.meta.id, shotId, next);
        if (saved) applySnapshot(saved);
        return;
      }
      saveField({
        references,
        scenes: prod.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((s) => s.id === shotId ? { ...s, prompt, promptManual: true } : s) })),
      });
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Create/reuse a dropped reference WITHOUT tagging the prompt — node-graph
   *  drops just add the reference node, and connecting it to the prompt is an
   *  explicit socket action. Returns the reference id for canvas placement. */
  function saveRefOnly(name: string, ref: { artwork?: string; imagePath?: string; media?: "video" | "audio"; mediaPath?: string; categoryId?: string }): string | undefined {
    const current = prodRef.current;
    if (!current) return undefined;
    const existing = (current.references ?? []).find((r) => r.name.trim().toLowerCase() === name.toLowerCase());
    const references = upsertReference(name, ref);
    if (references) saveField({ references });
    if (existing) return existing.id;
    return references?.find((r) => r.name.trim().toLowerCase() === name.toLowerCase())?.id;
  }

  /** Append one reference record and AWAIT the document save, verifying the
   *  document main persisted actually contains it. Throws with the
   *  underlying reason when the save fails or the record is missing — an
   *  unverified, fire-and-forget save must never read as success. Keyed by
   *  the record's pre-minted id: a retry replaces the same id (never a
   *  duplicate), and a failed attempt rolls the optimistic record back out
   *  so local state can't claim a reference the disk doesn't have. */
  async function commitReferenceRecord(record: { id: string; name: string; categoryId?: string; imagePath?: string; media?: "video" | "audio"; mediaPath?: string }): Promise<void> {
    const current = prodRef.current;
    if (!current) throw new Error("No production is open.");
    const entry: CustomRef = {
      id: record.id,
      name: record.name,
      ...(record.categoryId ? { categoryId: record.categoryId } : {}),
      ...(record.imagePath ? { imagePath: record.imagePath } : {}),
      ...(record.media ? { media: record.media, mediaPath: record.mediaPath } : {}),
      shotIds: [],
    };
    const next = { ...current, references: [...(current.references ?? []).filter((r) => r.id !== record.id), entry] };
    prodRef.current = next;
    setProd(next);
    try {
      const saved = await persistProduction(next);
      if (!(saved.references ?? []).some((r) => r.id === record.id)) {
        throw new Error("the saved production doesn't contain the new reference.");
      }
    } catch (e) {
      const latest = prodRef.current;
      if (latest?.meta.id === current.meta.id) {
        const rolled = { ...latest, references: (latest.references ?? []).filter((r) => r.id !== record.id) };
        prodRef.current = rolled;
        setProd(rolled);
      }
      throw e;
    }
    void refreshList();
  }

  /** persistRefImage that throws with the reason instead of returning
   *  undefined — for commits that must surface and retry a failed write.
   *  A returned path means main has written the file (synchronous write). */
  async function persistRefImageOrThrow(dataUrl: string, baseName: string): Promise<string> {
    const current = prodRef.current;
    if (!current) throw new Error("No production is open.");
    const res = await window.cascade.addReferenceImage(current.meta.id, `${baseName}.png`, dataUrl);
    if (!res?.path) throw new Error("the image file couldn't be written.");
    return res.path;
  }

  /** Save a dropped/picked reference image (inline data URL) into the
   *  production's referencesDir on disk and return its workspace-relative
   *  path — image references live as files, not JSON data URLs. */
  async function persistRefImage(dataUrl: string, baseName: string): Promise<string | undefined> {
    const current = prodRef.current;
    if (!current) return undefined;
    try {
      const res = await window.cascade.addReferenceImage(current.meta.id, `${baseName}.png`, dataUrl);
      return res?.path;
    } catch (e) {
      console.error(`[reference-image] Couldn't write reference image "${baseName}": ${String(e).replace(/^Error:\s*/, "")}`);
      return undefined;
    }
  }

  /** Step 3: a completed frame dragged onto another frame becomes a reference
   *  and is tagged at the end of the destination prompt. The reference is the
   *  frame's original file (full resolution), not the board thumbnail. */
  async function dropFrameAsReference(shotId: string, source: { prodId: string; shotId: string; number: number }) {
    if (!prod) return;
    try {
      const prodId = prod.meta.id;
      const choice = await promptReferenceSave(`Frame ${String(source.number).padStart(4, "0")}`, { title: "Save frame as reference" });
      if (!choice || prodRef.current?.meta.id !== prodId) return;
      const name = uniqueRefName((prodRef.current?.references ?? []).map((r) => r.name), choice.name);
      const saved = await window.cascade.addBoardFrameReference(prodId, source.prodId, source.shotId, name);
      if (!saved?.path) { setErr("Couldn't load the dropped frame."); return; }
      await attachReferenceToPrompt(shotId, name, { imagePath: saved.path, categoryId: choice.categoryId });
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 3: any image/video/audio dropped or pasted into the node graph
   *  automatically becomes a reference: all files are written into the
   *  production's referencesDir on disk. The reference is NOT tagged into
   *  the prompt — connecting it to the prompt node is an explicit socket
   *  action. The file's data is materialized up front and the save popup
   *  commits inside the dialog (busy, inline error + retry on failure,
   *  closing only after the saved production verifiably contains the
   *  reference). Returns the created reference so the graph can place its
   *  node. */
  async function addFileReference(shotId: string, file: File, opts?: { defaultName?: string; title?: string }): Promise<GraphRef | null> {
    if (!prod) return null;
    const kind = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : null;
    if (!kind) { setErr(`${file.name}: not an image, video, or audio file.`); return null; }
    const baseName = opts?.defaultName ?? (file.name.trim().replace(/\.[^.]+$/, "").replace(/\s+/g, " ").slice(0, 60) || "Dropped reference");
    const prodId = prod.meta.id;
    // Materialize the file's data NOW (drop/paste time), before the save
    // popup: the commit must never run against unfinished data. Declining
    // the oversize conversion aborts here, explicitly.
    let dataUrl: string | null = null;
    let inFlightImage: Promise<string> | null = null;
    let mediaBytes: ArrayBuffer | null = null;
    let inFlightBytes: Promise<ArrayBuffer> | null = null;
    if (kind === "image") {
      const pendingImage = await beginImportableImageDataUrl(file);
      inFlightImage = pendingImage?.dataUrl ?? null;
      if (!inFlightImage || prodRef.current?.meta.id !== prodId) return null;
      void inFlightImage.catch(() => {}); // awaited (and surfaced) at commit
    } else {
      inFlightBytes = file.arrayBuffer();
      void inFlightBytes.catch(() => {});
    }
    const ensureDataUrl = async (): Promise<string> => {
      if (dataUrl) return dataUrl;
      try {
        dataUrl = await inFlightImage!;
        return dataUrl;
      } catch (e) {
        inFlightImage = (async () => {
          const again = await beginImportableImageDataUrl(file);
          if (!again) throw new Error("Image conversion was cancelled.");
          return again.dataUrl;
        })();
        void inFlightImage.catch(() => {});
        throw e;
      }
    };
    const ensureBytes = async (): Promise<ArrayBuffer> => {
      if (mediaBytes) return mediaBytes;
      try {
        mediaBytes = await inFlightBytes!;
        return mediaBytes;
      } catch (e) {
        inFlightBytes = file.arrayBuffer();
        void inFlightBytes.catch(() => {});
        throw e;
      }
    };
    // One id per dropped/pasted file, minted up front: retries and
    // double-clicks can only ever produce this one reference. A chosen name
    // that already exists gets a numbered suffix at commit time (below), so
    // a fresh drop is always a distinct reference.
    const id = uid("ref");
    let finalName: string | null = null;
    let imagePath: string | undefined;
    let mediaSaved: { path: string; kind: "video" | "audio" } | undefined;
    let created: GraphRef | null = null;
    const commit = async (choice: ReferenceSaveChoice): Promise<string | null> => {
      try {
        if (prodRef.current?.meta.id !== prodId) throw new Error("the production changed — drop or paste the file again.");
        const chosen = uniqueRefName((prodRef.current?.references ?? []).map((r) => r.name), choice.name);
        if (chosen !== finalName) { finalName = chosen; imagePath = undefined; }
        if (kind === "image") {
          const url = await ensureDataUrl();
          imagePath ??= await persistRefImageOrThrow(url, finalName);
          await commitReferenceRecord({ id, name: finalName, categoryId: choice.categoryId, imagePath });
          created = { id, name: finalName, artwork: cascadeMedia(prodId, imagePath) };
        } else {
          if (!mediaSaved) {
            const saved = await window.cascade.addReferenceMedia(prodId, file.name, file.type, await ensureBytes());
            if (!saved) throw new Error("the media file couldn't be written.");
            mediaSaved = saved;
          }
          await commitReferenceRecord({ id, name: finalName, categoryId: choice.categoryId, media: mediaSaved.kind, mediaPath: mediaSaved.path });
          created = { id, name: finalName, artwork: "", media: mediaSaved.kind, mediaPath: mediaSaved.path };
        }
        return null;
      } catch (e) {
        const reason = String(e).replace(/^Error:\s*/, "");
        console.error(`[reference-import] Couldn't save ${kind} file "${file.name}" as reference "${choice.name}": ${reason}`);
        return `Couldn't save the file: ${reason} Your file is still here — try Save again.`;
      }
    };
    const choice = await promptReferenceSave(baseName, { title: opts?.title ?? "Save dropped file as reference", onConfirm: commit });
    if (!choice) return null;
    return created;
  }

  /** Pasted files prompt one at a time, defaulting to auto-numbered names
   *  (Ref_001, Ref_002, …) so a batch of clipboard images never collides on a
   *  generic file name — the same naming the Design page's paste uses.
   *  Returns the created refs so the node graph can place a node for each. */
  async function addPastedReferences(shotId: string, files: File[]): Promise<GraphRef[]> {
    const refs: GraphRef[] = [];
    for (const file of files) {
      const ref = await addFileReference(shotId, file, { defaultName: nextRefName(), title: "Save pasted file as reference" });
      if (ref) refs.push(ref);
    }
    return refs;
  }

  /** Step 3: persist a shot's editable board-prompt override (empty clears it).
   *  The returned production is merged into renderer state immediately —
   *  otherwise the next saveField would write the stale pre-edit prompt back
   *  and silently revert the manual edit (and its refresh button). */
  /** Shots with an open prompt-edit gesture (Item 2: one undo step per
   *  committed edit — live saves coalesce under the shot's key until the
   *  field blur / frame switch ends the gesture). */
  const promptGestureOpenRef = useRef(new Set<string>());

  async function saveShotPrompt(shotId: string, prompt: string, endGesture = false) {
    if (!endGesture) promptGestureOpenRef.current.add(shotId);
    if (!prod) return;
    latestPromptRef.current[shotId] = prompt;
    promptSaveQueue.current = promptSaveQueue.current.then(async () => {
      const latest = latestPromptRef.current[shotId];
      if (latest !== prompt) return;
      try {
        const next = await window.cascade.updateBoardPrompt(prod.meta.id, shotId, prompt, { coalesceKey: `prompt:${shotId}`, coalesceMs: 600000, ...(endGesture ? { coalesceEnd: true } : {}) });
        if (latestPromptRef.current[shotId] === prompt) applySnapshot(next);
      } catch (e) {
        setErr(String(e).replace(/^Error:\s*/, ""));
      }
    });
    await promptSaveQueue.current;
  }

  /** Close a shot's prompt-edit gesture (field blur / frame switch):
   *  one final coalesceEnd save so the whole edit is exactly one undo
   *  step. No-op when nothing was typed — a bare focus/blur must never
   *  write (it would flip promptManual and mint a spurious step). */
  function endPromptGesture(shotId: string | null) {
    if (!shotId || !promptGestureOpenRef.current.has(shotId)) return;
    promptGestureOpenRef.current.delete(shotId);
    const latest = latestPromptRef.current[shotId] ?? promptCacheRef.current[shotId];
    if (latest !== undefined) void saveShotPrompt(shotId, latest, true);
  }

  // Switching frames ends the previous frame's prompt gesture even when
  // focus never blurred (keyboard navigation between frames).
  const prevPromptShotIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevPromptShotIdRef.current;
    prevPromptShotIdRef.current = promptShotId;
    if (prev && prev !== promptShotId) endPromptGesture(prev);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptShotId]);
  const prevGraphShotIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevGraphShotIdRef.current;
    prevGraphShotIdRef.current = graphShotId;
    if (prev && prev !== graphShotId) endPromptGesture(prev);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphShotId]);

  /** Queue panel: "Shot 0100 \u00B7 node vid1" style description of a job's target. */
  function describeJobTarget(job: JobRecord): string {
    const shot = job.shotId ? prod?.scenes.flatMap((s) => s.shots).find((s) => s.id === job.shotId) : undefined;
    const parts: string[] = [];
    if (shot) parts.push(`Shot ${shot.number}`);
    if (job.nodeId) parts.push(`node ${job.nodeId}`);
    return parts.length ? parts.join(" \u00B7 ") : job.label;
  }
  function jobThumb(job: JobRecord): string | undefined {
    const shot = job.shotId ? prod?.scenes.flatMap((s) => s.shots).find((s) => s.id === job.shotId) : undefined;
    return prod && shot?.artwork ? cascadeMedia(prod.meta.id, shot.artwork) : undefined;
  }
  /** Take the user to a job's shot/node, or its suite (a Mograph job: its video), switching views as needed. */
  function openJob(job: JobRecord) {
    const suite = jobSuite(job.kind);
    if (suite) {
      showPanel(suite);
      const show: MographShow | null = suite === "mograph" && job.itemId ? { videoId: job.itemId, tab: mographTab(job.kind) } : null;
      // Popped out, Mograph Suite shows it in its own window. (That window's context names only the Assistant and
      // Export tabs, so a loop's row opens its video there on the Assistant.)
      if (show && mographAway) popOutMograph({ videoId: show.videoId, tab: show.tab === "export" ? "export" : "chat" });
      else if (show) setMographShow(show);
      setQueueOpen(false);
      return;
    }
    if (!job.shotId || !prod) return;
    const exists = prod.scenes.some((s) => s.shots.some((s2) => s2.id === job.shotId));
    if (!exists) return;
    showPanel(null);
    focusPrompt(job.shotId, "");
    if (jobOpensNodeView(job)) setGraphShotId(job.shotId);
    setQueueOpen(false);
  }

  function focusPrompt(shotId: string, _prompt: string) {
    setPromptShotId(shotId);
    setPromptForShot(shotId, promptCacheRef.current[shotId] ?? "");
    // The node graph and the classic side panel mirror the same shot's prompt:
    // focusing another board while the graph is open moves the graph along so
    // the two editors can never show different shots.
    setGraphShotId((cur) => (cur != null && cur !== shotId ? shotId : cur));
    // Push the selection to the detached canvas window (Spec 03) so its graph
    // follows the storyboard. The detached window itself never emits (it has no
    // frame selector) — that avoids echoing the selection back to itself.
    if (!detached && typeof window.cascade.canvasSelectionChanged === "function") {
      window.cascade.canvasSelectionChanged(shotId);
    }
  }

  /** Pop the node graph out into the detached canvas window (Spec 03). The
   *  integrated modal closes so the graph only ever lives in one window. */
  function detachGraph() {
    if (!prod || !graphShotId) return;
    const frameId = graphShotId;
    void window.cascade
      .openDetachedCanvas({ productionId: prod.meta.id, target: "graph", frameId })
      .then((s) => { setDetachedWindow(s); setGraphShotId(null); })
      .catch((e) => setErr(String(e).replace(/^Error:\s*/, "")));
  }

  /** Pop the reference moodboard out into the detached canvas window. The
   *  integrated panel closes so the moodboard only ever lives in one window. */
  function detachMoodboard() {
    if (!prod) return;
    void window.cascade
      .openDetachedCanvas({ productionId: prod.meta.id, target: "moodboard", frameId: null })
      .then((s) => { setDetachedWindow(s); showPanel(null); })
      .catch((e) => setErr(String(e).replace(/^Error:\s*/, "")));
  }

  /** Pop the shot sequence's canvas out into the detached canvas window. The
   *  integrated modal closes so the sequence only ever lives in one window. */
  function detachSequence() {
    if (!prod || !seqCanvasId) return;
    void window.cascade
      .openDetachedCanvas({ productionId: prod.meta.id, target: "sequence", frameId: null, sequenceId: seqCanvasId })
      .then((s) => { setDetachedWindow(s); setSeqCanvasId(null); })
      .catch((e) => setErr(String(e).replace(/^Error:\s*/, "")));
  }

  /** Pop Mograph Suite out into the detached canvas window, on `show` (null: the video it had open). This window
   *  keeps the panel, saying where the suite went, so only one Mograph editor is ever live. */
  function popOutMograph(show: DetachedMographShow | null) {
    if (!prod) return;
    void window.cascade
      .openDetachedCanvas({ productionId: prod.meta.id, target: "mograph", frameId: null, mograph: show })
      .then((s) => setDetachedWindow(s))
      .catch((e) => setErr(String(e).replace(/^Error:\s*/, "")));
  }

  /** Close the popped-out Mograph Suite: it comes back here (on the detached window's close). */
  function putBackMograph() {
    void window.cascade.closeDetachedCanvas().catch(() => {});
  }

  /** After a Magic Prompt state change, both the classic side panel and the
   *  node graph (which share `focusedPrompt`) must show the same effective
   *  prompt: magic content when enabled, the untouched original when disabled.
   *  Magic edits live in `magicPrompts` so the original `shot.prompt` survives;
   *  disabling only flips the flag — this refresh makes both views show it. */
  async function refreshPromptAfterMagic(next: Production) {
    // Classic + node share `focusedPrompt` for the mirrored shot; refresh the
    // cache for both ids but only push the mirrored shot's text live.
    const ids = new Set<string>();
    if (promptShotId) ids.add(promptShotId);
    if (graphShotId) ids.add(graphShotId);
    // The button click already moved focus off any editor, so the composer /
    // side-panel guards won't clobber this wholesale content switch. Blur
    // defensively anyway (e.g. keyboard-invoked toggles while typing).
    // Duck-typed (no `instanceof HTMLElement`) so a missing DOM global can
    // never throw here and skip the refresh below.
    const ae = document.activeElement as HTMLElement | null;
    if (ae && typeof ae.blur === "function") ae.blur();
    for (const id of ids) {
      try {
        const p = await window.cascade.getBoardPrompt(next.meta.id, id);
        if (p != null) {
          promptCacheRef.current[id] = p;
          if (id === (promptShotIdRef.current ?? graphShotIdRef.current)) setPromptForShot(id, p);
        }
      } catch { /* keep the last good prompt on IPC failure */ }
    }
  }

  /** Shared Magic Prompt toggle for the storyboard head + the node graph head.
   *  Disabling restores the original prompts (magic edits stay stored for
   *  re-enable); enabling shows the stored magic content. */
  function toggleMagic() {
    if (!prod || magicBusy) return;
    // First enable with nothing generated yet: bible first, then Cast & Sets.
    if (!prod.magicEnabled && !(prod.magicPrompts && Object.keys(prod.magicPrompts).length)) {
      startCastReview();
      return;
    }
    setMagicBusy(true); setErr(null);
    const run = prod.magicEnabled
      ? window.cascade.setMagicEnabled(prod.meta.id, false)
      : window.cascade.setMagicEnabled(prod.meta.id, true);
    void run.then((next) => {
      applySnapshot(next); void refreshList();
      void refreshPromptAfterMagic(next);
    }).catch((e) => setErr(String(e).replace(/^Error:\s*/, ""))).finally(() => setMagicBusy(false));
  }

  /** Magic stage 1: build/refresh the Story Bible, then open Cast & Sets.
   *  Writing prompts happens only from the review's Write action. */
  function startCastReview() {
    if (!prod || magicBusy) return;
    setMagicBusy(true); setErr(null);
    void window.cascade.generateMagicBible(prod.meta.id).then((next) => {
      applySnapshot(next); void refreshList();
      setCastReviewOpen(true);
    }).catch((e) => setErr(String(e).replace(/^Error:\s*/, ""))).finally(() => setMagicBusy(false));
  }

  /** One Cast & Sets decision (map / text-only / pending create). Mapping
   *  edits pass confirmed=false: only "Looks right" moves a row to Ready. */
  function decideCast(entityName: string, refIds: string[], textOnly: boolean, pendingCreate: boolean, confirmed = false) {
    if (!prod || castBusy) return;
    setCastBusy(entityName); setErr(null);
    void window.cascade.setMagicRefDecision(prod.meta.id, entityName, refIds, textOnly, pendingCreate, confirmed).then((next) => {
      applySnapshot(next); void refreshList();
    }).catch((e) => setErr(String(e).replace(/^Error:\s*/, ""))).finally(() => setCastBusy(null));
  }

  /** Send a cast need to the Image Suite to create its reference; the need
   *  is marked pending first so the flow survives leaving and returning. */
  function createCastInSuite(need: MagicCastNeed) {
    if (!prod || castBusy) return;
    setCastBusy(need.entityName); setErr(null);
    void window.cascade.setMagicRefDecision(prod.meta.id, need.entityName, [], false, true, false).then((next) => {
      applySnapshot(next); void refreshList();
      setCastReviewOpen(false);
      openImageSuite(prod.meta.id, {
        mode: "generate",
        prompt: `${need.descriptor || need.entityName}${next.magicBible?.worldPremise ? ` — ${next.magicBible.worldPremise}` : ""}`,
        pendingEntity: need.entityName,
      });
    }).catch((e) => setErr(String(e).replace(/^Error:\s*/, ""))).finally(() => setCastBusy(null));
  }

  /** Cast & Sets' Write: regenerate all Magic content prompts (stays enabled),
   *  entries left with no reference saved as text only, as the button says.
   *  Both views refresh. */
  function regenMagic() {
    if (!prod || magicBusy) return;
    setMagicBusy(true); setErr(null);
    void window.cascade.generateMagicPrompts(prod.meta.id, { unmappedTextOnly: true }).then((next) => {
      applySnapshot(next); void refreshList();
      void refreshPromptAfterMagic(next);
    }).catch((e) => setErr(String(e).replace(/^Error:\s*/, ""))).finally(() => setMagicBusy(false));
  }

  /** Regenerate ONE shot's Magic content prompt — the per-frame escape hatch
   *  when a single entry is wrong. Replaces only that entry; every other shot
   *  is untouched. Both views refresh. */
  function regenMagicPrompt(shotId: string) {
    if (!prod || magicBusy) return;
    setMagicBusy(true); setErr(null);
    void window.cascade.regenerateMagicPrompt(prod.meta.id, shotId).then((next) => {
      applySnapshot(next); void refreshList();
      void refreshPromptAfterMagic(next);
    }).catch((e) => setErr(String(e).replace(/^Error:\s*/, ""))).finally(() => setMagicBusy(false));
  }

  /** Step 3: persist a shot's Audio/Visual direction edited on its board card
   *  (Step 1's table edits the same fields). The auto-derived prompt includes
   *  the shot text, so the focused side panel refreshes — unless its editor
   *  holds focus, where a refresh would yank in-flight keystrokes. */
  async function saveShotText(shotId: string, patch: { audio: string; visual: string }) {
    if (!prod) return;
    try {
      const next = await window.cascade.updateShot(prod.meta.id, shotId, patch);
      applySnapshot(next);
      // The text save may resolve after a frame switch: always refresh this
      // shot's cache, but only push live text while it is still focused.
      const updated = await window.cascade.getBoardPrompt(next.meta.id, shotId);
      if (updated != null) {
        promptCacheRef.current[shotId] = updated;
        if (promptShotIdRef.current === shotId && !isPromptTextarea(document.activeElement)) setPromptForShot(shotId, updated);
      }
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 3 node graph: the style link was detached — mirror to None so the
   *  storyboard dropdown shows None. Runs BEFORE the prompt
   *  change so the queued prompt save lands on the cleared disk state. */
  function detachGraphStyle(shotId: string) {
    if (!prod) return;
    saveField({
      scenes: prod.scenes.map((sc) => ({
        ...sc,
        shots: sc.shots.map((s) => s.id === shotId ? { ...s, style: undefined, styleNone: true } : s),
      })),
    });
  }

  /** Step 3 node graph: merge shot-level graph fields (video prompt text,
   *  cycle index, pipes). */
  function saveGraphShotFields(shotId: string, patch: Partial<ProductionShot>, meta?: HistoryCommitMeta) {
    const current = prodRef.current;
    if (!current) return;
    // Narrow command (Step 2): only allow-listed graph fields travel; main
    // applies them onto the freshest document, so a generation that landed
    // after this snapshot survives. The optimistic local update mirrors
    // saveGraphLayout; the authoritative snapshot lands on response.
    const allowed = pickGraphShotPatch(patch as Record<string, unknown>) as Partial<ProductionShot>;
    if (Object.keys(allowed).length === 0) return;
    const next = {
      ...current,
      scenes: current.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((s) => s.id === shotId ? { ...s, ...allowed } : s) })),
    };
    prodRef.current = next;
    setProd(next);
    void window.cascade.updateGraphShotFields(current.meta.id, shotId, allowed, meta)
      .then((merged) => { applySnapshot(merged); })
      .catch(() => {
        void window.cascade.loadProduction(current.meta.id)
          .then((fresh) => { if (fresh) applySnapshot(fresh); })
          .catch(() => {});
      });
  }

  /** Patch one video node's fields on the shot's list (immutably). */
  function patchVideoNodeList(shot: ProductionShot, nodeId: string, patch: Partial<GraphVideoNode>): GraphVideoNode[] {
    return (shot.graphVideoNodes ?? []).map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
  }

  /** The storyboard's Generate video dialog edits vid0's prompt, the one the
   *  node graph shows (`classicVideoPromptText`); an empty one starts from
   *  the motion template. */
  function classicVideoPrompt(shot: ProductionShot): string {
    const text = classicVideoPromptText(shot);
    return text.trim() ? text : getPromptTemplate("videoMotion");
  }

  /** Save the classic dialog's prompt onto vid0 (`classicVideoPromptPatch`),
   *  built from the freshest snapshot so fast typing never patches a stale
   *  node. */
  function saveClassicVideoPrompt(shotId: string, text: string) {
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (shot) saveGraphShotFields(shotId, classicVideoPromptPatch(shot, text));
  }

  /** Step 3 node graph: pipe the image node's output into a video node's
   *  image input. Independent of the output feed — both can be wired at once. */
  function pipeImageToVideo(shotId: string, nodeId: string) {
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphVideoNodes: patchVideoNodeList(shot, nodeId, { source: { kind: "imagegen" } }) });
  }

  /** Step 3 node graph: pipe an edit-image node's output into a video node's
   *  image input (the frame the clip animates from). The source input takes one
   *  image at a time, so this displaces any other feed. */
  function pipeEditToVideo(shotId: string, nodeId: string, sourceNodeId: string) {
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphVideoNodes: patchVideoNodeList(shot, nodeId, { source: { kind: "editgen", nodeId: sourceNodeId } }) });
  }

  /** Step 3 node graph: pipe a reference image into a video node's source
   *  input, displacing any generation-node feed. */
  function pipeRefToVideo(shotId: string, nodeId: string, refId: string) {
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphVideoNodes: patchVideoNodeList(shot, nodeId, { source: { kind: "ref", refId } }) });
  }

  /** Step 3 node graph: unbind whatever image node feeds a video node's image
   *  input (the output feed, if any, is untouched). */
  function unpipeImageToVideo(shotId: string, nodeId: string) {
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphVideoNodes: patchVideoNodeList(shot, nodeId, { source: undefined }) });
  }

  /** Step 3 node graph: pipe the image node's output into the output — binds
   *  it as the feed; the shared display helper shows its currently selected
   *  generation on every surface (no mirror patch — the mirrors are retired). */
  function pipeImageToOutput(shotId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphOutputSource: "imagegen", graphOutputRefId: undefined });
  }

  /** Step 3 node graph: pipe a reference node into the output — binds it as
   *  the feed; the `applyGraphRefOutput` command writes its media (the
   *  ref-output store) and returns the updated production. */
  async function pipeRefToOutput(shotId: string, refId: string) {
    if (!prod) return;
    setErr(null);
    saveGraphShotFields(shotId, {
      graphOutputSource: "ref",
      graphOutputRefId: refId,
    });
    try {
      const next = await window.cascade.applyGraphRefOutput(prod.meta.id, shotId, refId);
      setProd(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
  }

  /** Step 3 node graph: pipe a video node's output into the output — binds it
   *  as the feed; the display resolves its currently selected clip (no mirror
   *  patch — the mirrors are retired). */
  function pipeVideoToOutput(shotId: string, nodeId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, {
      graphOutputSource: "videogen",
      graphOutputVideoNodeId: nodeId,
      graphOutputRefId: undefined,
    });
  }

  /** Step 3 node graph: unbind the image node's output feed (and the output
   *  feed if it was routed there). The display updates from the pipe — no
   *  mirror patch (the mirrors are retired). */
  function unpipeImageGen(shotId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    // The image node's output also feeds any in-betweener keyframe wired to it,
    // any video node sourced from it, and any edit node whose source is it.
    const tweenRefIds = (shot.graphTweenRefIds ?? []).filter((id) => id !== TWEEN_KEY_IMGGEN);
    const editNodes = (shot.graphEditNodes ?? []).map((n) => (n.source?.kind === "imagegen" ? { ...n, source: undefined } : n));
    const videoNodes = (shot.graphVideoNodes ?? []).map((n) => (n.source?.kind === "imagegen" ? { ...n, source: undefined } : n));
    const out = resolveSelectedOutput(shot);
    saveGraphShotFields(shotId, {
      graphImageToVideo: undefined,
      ...(videoNodes.some((n, i) => n !== (shot.graphVideoNodes ?? [])[i]) ? { graphVideoNodes: videoNodes } : {}),
      ...(editNodes.some((n, i) => n !== (shot.graphEditNodes ?? [])[i]) ? { graphEditNodes: editNodes } : {}),
      ...(tweenRefIds.length !== (shot.graphTweenRefIds ?? []).length ? { graphTweenRefIds: tweenRefIds } : {}),
      ...(out.source === "imagegen" ? { graphOutputSource: undefined } : {}),
    });
  }

  /** Step 3 node graph: unbind the video node's output feed (the animatic
   *  clip goes with it — it lives in the node's history). */
  function unpipeVideoGen(shotId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    if (resolveSelectedOutput(shot).source === "videogen") saveGraphShotFields(shotId, { graphOutputSource: undefined, graphOutputVideoNodeId: undefined });
  }

  /** Step 3 in-betweener: replace the ordered keyframe ref ids. Blocks are
   *  re-derived main-side on save (prompts/history survive the pair match). */
  function setTweenRefs(shotId: string, refIds: string[]) {
    if (!prod) return;
    saveGraphShotFields(shotId, { graphTweenRefIds: refIds.slice(0, 5) });
  }

  /** Step 3 in-betweener: pipe the stitched continuous clip into the output —
   *  binds the tween as the feed; the display resolves the stitch (no mirror
   *  patch — the mirrors are retired). */
  function pipeTweenToOutput(shotId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphOutputSource: "tween", graphOutputRefId: undefined });
  }

  /** Step 3 in-betweener: unbind the tween output feed (the stitched clip and
   *  per-block takes live on in the node's history). */
  function unpipeTweenGen(shotId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    if (resolveSelectedOutput(shot).source === "tween") saveGraphShotFields(shotId, { graphOutputSource: undefined });
  }

  /** Step 3 in-betweener: generate one action block's clip (prompt = the
   *  block's; keyframes resolved main-side). `modelOverride` is the tween
   *  dropdown's current selection, passed explicitly from the timeline modal
   *  so the submission is exactly what the user sees selected — the list is
   *  filtered to the global provider's end-frame models, and a legacy "auto"
   *  (or a pick saved under a different provider) resolves to the first
   *  listed one. durationSec is the block's displayed length (it can be newer
   *  than the last save after a keyframe drag); main clamps it to the 1–15s
   *  grid as a backstop. */
  async function runTweenBlock(shotId: string, blockId: string, durationSec?: number, modelOverride?: string, params?: Record<string, string>) {
    if (!prod) return;
    if (tweenBusyByShot[shotId]) return;
    setTweenBusyByShot((prev) => ({ ...prev, [shotId]: blockId }));
    setErr(null);
    try {
      const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      const list = filterTweenModels(mediaModels.filter((m) => m.videoInput), endFrameModelIds);
      const saved = (shot?.graphTweenModel ?? "").trim();
      const model = (modelOverride && modelOverride.trim()) ||
        (saved && list.some((m) => m.id === saved) ? saved : (list[0]?.id ?? ""));
      const tweenParams = params ?? shot?.graphTweenParams;
      const next = await window.cascade.generateTweenBlock(prod.meta.id, shotId, blockId, {
        model: model || undefined,
        resolution: shot?.graphTweenResolution,
        ...(Number(durationSec) > 0 ? { durationSec: Number(durationSec) } : {}),
        ...(tweenParams && Object.keys(tweenParams).length ? { params: tweenParams } : {}),
      });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setTweenBusyByShot((prev) => {
        if (prev[shotId] !== blockId) return prev;
        const next = { ...prev };
        delete next[shotId];
        return next;
      });
    }
  }

  /** Step 3 in-betweener: stitch every block's selected clip into the
   *  continuous shot (and apply it when the tween feeds the output). */
  async function stitchTweenShot(shotId: string) {
    if (!prod || tweenStitchingIds.has(shotId)) return;
    setTweenStitchingIds((prev) => new Set(prev).add(shotId));
    setErr(null);
    try {
      const next = await window.cascade.stitchTween(prod.meta.id, shotId);
      setProd(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setTweenStitchingIds((prev) => {
        const n = new Set(prev);
        n.delete(shotId);
        return n;
      });
    }
  }

  /** Step 3 in-betweener: undo the stitch — back to the individual block
   *  clips so the timeline can be viewed/edited and re-stitched. */
  async function unstitchTweenShot(shotId: string) {
    if (!prod || tweenStitchingIds.has(shotId)) return;
    setTweenStitchingIds((prev) => new Set(prev).add(shotId));
    setErr(null);
    try {
      const next = await window.cascade.unstitchTween(prod.meta.id, shotId);
      setProd(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setTweenStitchingIds((prev) => {
        const n = new Set(prev);
        n.delete(shotId);
        return n;
      });
    }
  }

  /** Step 3 node graph: pipe one edit-image node's output into the output —
   *  binds it as the feed; the display resolves its currently selected edit
   *  (no mirror patch — the mirrors are retired). */
  function pipeEditToOutput(shotId: string, nodeId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, {
      graphOutputSource: "editgen",
      graphOutputEditNodeId: nodeId,
      graphOutputRefId: undefined,
    });
  }

  /** Step 3 node graph: unbind one edit-image node's output feed (the edited
   *  frame lives in the node's history; the storyboard goes blank until a
   *  generation is piped back in). */
  function unpipeEditGen(shotId: string, nodeId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    // The edit node's output also feeds any in-betweener keyframe wired to it.
    const keys = new Set([`${TWEEN_KEY_EDITGEN_PREFIX}${nodeId}`, ...(nodeId === "edit0" ? [TWEEN_KEY_EDITGEN] : [])]);
    const tweenRefIds = (shot.graphTweenRefIds ?? []).filter((id) => !keys.has(id));
    const videoNodes = (shot.graphVideoNodes ?? []).map((n) => (n.source?.kind === "editgen" && n.source.nodeId === nodeId ? { ...n, source: undefined } : n));
    const out = resolveSelectedOutput(shot);
    saveGraphShotFields(shotId, {
      // The edit node's output may also feed the video node's source input.
      ...(shot.graphEditToVideo && shot.graphVideoSourceEditNodeId === nodeId ? { graphEditToVideo: undefined, graphVideoSourceEditNodeId: undefined } : {}),
      ...(videoNodes.some((n, i) => n !== (shot.graphVideoNodes ?? [])[i]) ? { graphVideoNodes: videoNodes } : {}),
      ...(tweenRefIds.length !== (shot.graphTweenRefIds ?? []).length ? { graphTweenRefIds: tweenRefIds } : {}),
      ...(out.source === "editgen" && shot.graphOutputEditNodeId === nodeId ? { graphOutputSource: undefined, graphOutputEditNodeId: undefined } : {}),
    });
  }

  /** Step 3 node graph: unbind whatever currently feeds the output — the
   *  storyboard frame goes blank until a generation is piped back in. Other
   *  pipes (e.g. imagegen → videogen) are untouched. Routes through the
   *  selection command (main owns the output write-through). */
  async function unpipeOutput(shotId: string) {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.selectGraphTake(prod.meta.id, shotId, { kind: "unpipe" });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 3 node graph: run the image generation node (prompt = the
   *  composer's text; result stored on the node, applied when piped). */
  async function runImageGenNode(shotId: string, model: string, resolution: string, params?: Record<string, string>) {
    // No busy guard: the per-node genQueue already serializes submissions, and
    // a guard here read a stale closure that dropped every queued job after
    // the first.
    if (!prod) return;
    setNodeImageBusyIds((prev) => new Set(prev).add(shotId));
    setErr(null);
    try {
      const cur = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      const frameParams = params ?? cur?.graphImageParams;
      // The prompt wired into the image node's prompt input wins; the
      // composer (the paired/live board prompt) is the default wire.
      const imageTarget = cur ? wiredPromptTarget(cur, "imagegen", "composer") : "composer";
      const framePrompt = cur && imageTarget !== "composer" ? renderShotPrompt(prod, cur, imageTarget) : liveFocusedPrompt;
      const next = await window.cascade.generateFrameNode(prod.meta.id, shotId, { prompt: framePrompt, model, resolution, ...(frameParams && Object.keys(frameParams).length ? { params: frameParams } : {}) });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setNodeImageBusyIds((prev) => {
        const n = new Set(prev);
        n.delete(shotId);
        return n;
      });
    }
  }

  /** Step 3 node graph: run one video generation node (prompt = its prompt
   *  node; source = its piped frame or the shot's frame). */
  async function runVideoGenNode(shotId: string, nodeId: string, model: string, resolution: string, durationSec: number, params?: Record<string, string>, refSwaps?: RefSwap[]) {
    const key = `${shotId}:${nodeId}`;
    if (!prod || nodeVideoBusyIds.has(key)) return;
    setNodeVideoBusyIds((prev) => new Set(prev).add(key));
    setErr(null);
    videoAttemptsRef.current.set(videoAttemptKey("videoNode", shotId, nodeId), { surface: "videoNode", shotId, nodeId, model, resolution, durationSec, params });
    try {
      const cur = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      const node = (cur?.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? cur?.graphVideoNodes?.[0];
      // Source frame: the node's source pipe — an edit node's selection, the
      // image node's frame, or a reference image (any may be absent — main then
      // falls back to the shot's own frame).
      const src = node?.source;
      const refSource = src?.kind === "ref"
        ? [...prod.characters, ...prod.products, ...(prod.references ?? [])].find((r) => r.id === src.refId)
        : undefined;
      const feedEdit = src?.kind === "editgen"
        ? (cur?.graphEditNodes ?? []).find((n) => n.id === src.nodeId)
        : undefined;
      const sourcePath = feedEdit
        ? feedEdit.gens?.[feedEdit.genIndex ?? 0]?.path
        : src?.kind === "imagegen"
          ? cur?.graphImageGens?.[cur?.graphImageGenIndex ?? 0]?.path
          : refSource?.imagePath;
      const videoParams = params ?? node?.params;
      // A clip wired straight from a video node travels as a video reference
      // too, so a provider that sends none refuses it here, not at submit.
      const badRefs = unusableRefsMessage(mediaProviderId, [
        ...[...prod.characters, ...prod.products, ...(prod.references ?? [])].filter((r) => (node?.refIds ?? []).includes(r.id)),
        ...(cur ? wiredClips(cur, node?.refIds).map((c) => ({ name: c.name, media: "video" as const })) : []),
      ]);
      if (badRefs) { setErr(badRefs); return; }
      // Render the wired prompt at submit time: whichever prompt node is
      // plugged into this generator's prompt input (paired by default).
      const videoTarget = cur ? wiredPromptTarget(cur, videoGenNodeId(node?.id ?? nodeId), { videoprompt: node?.id ?? nodeId }) : { videoprompt: nodeId };
      const videoContent = cur ? promptContent(cur, videoTarget) : "";
      const videoPrompt = cur
        ? renderPromptText(videoContent.trim() ? videoContent : getPromptTemplate("videoMotion"), promptRefsFor(prod, cur, videoTarget))
        : getPromptTemplate("videoMotion");
      const next = await window.cascade.generateVideoNode(prod.meta.id, shotId, { nodeId, prompt: videoPrompt, model, resolution, durationSec, sourcePath, refIds: node?.refIds ?? [], ...(refSwaps?.length ? { refSwaps } : {}), ...(videoParams && Object.keys(videoParams).length ? { params: videoParams } : {}) });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setNodeVideoBusyIds((prev) => {
        const n = new Set(prev);
        n.delete(key);
        return n;
      });
    }
  }

  /** Step 3 node graph: run one edit-video node (mandatory source clip +
   *  prompt + references). Its source comes from the node's wiring. */
  async function runEditVideoNode(shotId: string, nodeId: string, model: string, resolution: string, durationSec: number, prompt: string, params?: Record<string, string>, refSwaps?: RefSwap[]) {
    const key = `${shotId}:${nodeId}`;
    if (!prod || nodeEditVideoBusyIds.has(key)) return;
    setNodeEditVideoBusyIds((prev) => new Set(prev).add(key));
    setErr(null);
    videoAttemptsRef.current.set(videoAttemptKey("editVideoNode", shotId, nodeId), { surface: "editVideoNode", shotId, nodeId, model, resolution, durationSec, prompt, params });
    try {
      const cur = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      const node = (cur?.graphVideoNodes ?? []).find((n) => n.id === nodeId);
      // Render the wired prompt at submit time (paired prompt by default);
      // the paired path keeps the live view text as its fallback.
      const evTarget = cur ? wiredPromptTarget(cur, editVideoGenNodeId(nodeId), { editvideoprompt: nodeId }) : { editvideoprompt: nodeId };
      const evOwn = typeof evTarget === "object" && "editvideoprompt" in evTarget && evTarget.editvideoprompt === nodeId;
      const editVideoPrompt = cur
        ? renderPromptText(evOwn ? (node?.prompt ?? prompt) : promptContent(cur, evTarget), promptRefsFor(prod, cur, evTarget))
        : prompt;
      // Source: a wired video node's selected clip, a wired video reference, or
      // the shot's own video (the default when the source socket is empty).
      let sourcePath: string | undefined;
      let sourceRefId: string | undefined;
      const src = node?.source;
      if (src?.kind === "ref") {
        const ref = (prod.references ?? []).find((r) => r.id === src.refId);
        sourcePath = ref?.mediaPath ?? ref?.imagePath;
        sourceRefId = src.refId;
      } else if (src?.kind === "video") {
        const other = (cur?.graphVideoNodes ?? []).find((n) => n.id === src.nodeId);
        sourcePath = other?.gens?.[other.genIndex ?? 0]?.path;
      } else if (cur) {
        const display = resolveShotDisplay(cur);
        sourcePath = display.media === "clip" ? display.path : undefined;
      }
      if (!sourcePath) { setErr("The edit-video node needs a source video — wire a clip into its source socket or generate one first."); return; }
      const editParams = params ?? node?.params;
      const next = await window.cascade.generateEditVideoNode(prod.meta.id, shotId, {
        nodeId,
        prompt: editVideoPrompt,
        model,
        resolution: resolution || node?.resolution || "",
        durationSec: durationSec > 0 ? durationSec : (node?.durationSec ?? 0),
        sourcePath,
        ...(sourceRefId ? { sourceRefId } : {}),
        refIds: node?.refIds ?? [],
        ...(refSwaps?.length ? { refSwaps } : {}),
        ...(editParams && Object.keys(editParams).length ? { params: editParams } : {}),
      });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setNodeEditVideoBusyIds((prev) => { const n = new Set(prev); n.delete(key); return n; });
    }
  }

  /** Step 3 node graph: AI-edit an image for one edit node (prompt = that
   *  node's edit-prompt node; source = its pipe or the shot's frame). */
  async function runEditGenNode(shotId: string, nodeId: string, model: string, resolution: string, params?: Record<string, string>) {
    const key = `${shotId}:${nodeId}`;
    if (!prod || nodeEditBusyIds.has(key)) return;
    setNodeEditBusyIds((prev) => new Set(prev).add(key));
    setErr(null);
    try {
      const cur = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      const node = (cur?.graphEditNodes ?? []).find((n) => n.id === nodeId);
      const editParams = params ?? node?.params;
      // Render the edit prompt from the plugged references at submit time —
      // the stored node prompt is content-only, so the live style/brand text
      // is always current (no baked copy from connect time).
      const editPrompt = cur ? renderShotPrompt(prod, cur, wiredPromptTarget(cur, `editgen:${nodeId}`, { editprompt: nodeId })) : (node?.prompt ?? "");
      const next = await window.cascade.generateEditNode(prod.meta.id, shotId, { nodeId, prompt: editPrompt, model, resolution, ...(editParams && Object.keys(editParams).length ? { params: editParams } : {}) });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
    finally {
      setNodeEditBusyIds((prev) => {
        const n = new Set(prev);
        n.delete(key);
        return n;
      });
    }
  }

  /** Step 3 node graph: generate (or regenerate) a shot's 16-panel camera-grid
   *  sheet in place through the active provider (vendor-blind). */
  async function runCameraGridGen(shotId: string, opts: CameraGridGenOptions) {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.generateCameraGrid(prod.meta.id, shotId, opts);
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      throw e;
    }
  }

  /** Step 3 node graph: upscale the upscale node's source image through the
   *  active provider (vendor-blind). The source/wiring come from the node. */
  async function runUpscaleGen(shotId: string, model: string, resolution: string, params?: Record<string, string>) {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.generateUpscaleNode(prod.meta.id, shotId, { model, resolution, ...(params && Object.keys(params).length ? { params } : {}) });
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      throw e;
    }
  }

  /** Step 3 node graph: pipe the upscale node's selected output into the output
   *  — binds it as the feed and applies its currently selected upscale. The
   *  storyboard mirrors the output node: a leftover clip is cleared, and an
   *  empty node leaves the frame blank. */
  function pipeUpscaleToOutput(shotId: string) {
    if (!prod) return;
    const shot = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    const node = shot.graphUpscale;
    const path = node?.gens?.[node.genIndex ?? 0]?.path;
    saveGraphShotFields(shotId, {
      graphOutputSource: "upscale",
      graphOutputRefId: undefined,
      videoPath: undefined,
      artwork: path,
    });
  }

  /** Step 3 node graph: crop marqueed camera-grid panels into references (main
   *  decodes/crops), then hand the created refs back so the graph can place
   *  them as nodes. */
  async function exportCameraGrid(req: CameraGridCutoutRequest): Promise<GraphRef[]> {
    const result = await window.cascade.cutoutCameraGrid(req);
    // Apply through the guarded snapshot so `prodRef` updates synchronously —
    // the graph's layout save right after this must not persist a stale
    // production that lacks the freshly exported references.
    applySnapshot(result.production);
    const prodId = result.production.meta.id;
    return result.refs.map((r) => ({
      id: r.id,
      name: r.name,
      artwork: r.imagePath ? cascadeMedia(prodId, r.imagePath) : (r.artwork ?? ""),
      media: r.media,
      mediaPath: r.mediaPath,
    }));
  }

  /** Step 3 node graph: import a wired image as the camera-grid sheet (the
   *  manual fallback when the auto download fails). Main writes a copy into the
   *  references folder and returns its path; the graph then sets `sheetPath` +
   *  `gridSource` itself, so production state stays renderer-owned. */
  async function importCameraGridImage(shotId: string, source: GraphSource): Promise<CameraGridImportResult | null> {
    if (!prod) return null;
    try {
      return await window.cascade.importCameraGridImage(prod.meta.id, shotId, source);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      return null;
    }
  }

  /** Step 3 node graph: update one edit node's prompt text. */
  function setEditNodePrompt(shotId: string, nodeId: string, text: string) {    const current = prodRef.current;
    if (!current) return;
    const shot = current.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    saveGraphShotFields(shotId, { graphEditNodes: (shot.graphEditNodes ?? []).map((n) => (n.id === nodeId ? { ...n, prompt: text } : n)) });
  }

  /** Step 3 node graph: select a generation node's stored output by index; the
   *  piped node's selection becomes the shot's primary output. Routes through
   *  the ONE selection command (`production:selectGraphTake`) — main validates
   *  the index, re-derives the storyboard mirrors, and returns the updated
   *  production, so the canvas and the storyboard can never disagree. */
  async function selectGraphGen(shotId: string, kind: "image" | "video" | "edit" | "editvideo" | "upscale", index: number, nodeId?: string) {
    if (!prod) return;
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    if (kind === "editvideo") {
      // Legacy flat edit-video history (pre-multi-node documents only) — no
      // stored node exists to select through, so it rides the plain save.
      const items = shot.graphEditVideoGens;
      if (!items || !items[index]) return;
      saveGraphShotFields(shotId, {
        graphEditVideoGenIndex: index,
        ...(shot.graphOutputSource === "editvideo" ? { videoPath: items[index].path } : {}),
      });
      return;
    }
    // Bounds pre-check so a stale index (concurrent delete) fails fast.
    const bounds = kind === "image" ? shot.graphImageGens
      : kind === "video" ? ((shot.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? shot.graphVideoNodes?.[0])?.gens
      : kind === "upscale" ? shot.graphUpscale?.gens
      : (shot.graphEditNodes ?? []).find((n) => n.id === nodeId)?.gens;
    if (!bounds || !bounds[index]) return;
    setErr(null);
    try {
      const req = kind === "image" ? { kind: "imagegen" as const, index }
        : kind === "video" ? { kind: "videogen" as const, nodeId, index }
        : kind === "upscale" ? { kind: "upscale" as const, index }
        : { kind: "editgen" as const, nodeId, index };
      const next = await window.cascade.selectGraphTake(prod.meta.id, shotId, req);
      applySnapshot(next);
      bustOne(shotId);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  /** Step 3 node graph: cycle a generation node's stored outputs; the piped
   *  node's selection becomes the shot's primary output. */
  function cycleGraphGen(shotId: string, kind: "image" | "video" | "edit" | "editvideo" | "upscale", dir: 1 | -1, nodeId?: string) {
    if (!prod) return;
    const shot = prodRef.current?.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    if (kind === "upscale") {
      const items = shot.graphUpscale?.gens;
      if (!items || items.length === 0) return;
      selectGraphGen(shotId, "upscale", ((shot.graphUpscale?.genIndex ?? 0) + dir + items.length) % items.length, nodeId);
      return;
    }
    if (kind === "editvideo") {
      const items = shot.graphEditVideoGens;
      if (!items || items.length === 0) return;
      selectGraphGen(shotId, "editvideo", ((shot.graphEditVideoGenIndex ?? 0) + dir + items.length) % items.length, nodeId);
      return;
    }
    const editNode = kind === "edit" && nodeId ? (shot.graphEditNodes ?? []).find((n) => n.id === nodeId) : undefined;
    const videoNode = kind === "video" ? ((shot.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? shot.graphVideoNodes?.[0]) : undefined;
    const items = kind === "image" ? shot.graphImageGens : kind === "video" ? videoNode?.gens : editNode?.gens;
    if (!items || items.length === 0) return;
    const cur = (kind === "image" ? shot.graphImageGenIndex : kind === "video" ? videoNode?.genIndex : editNode?.genIndex) ?? 0;
    selectGraphGen(shotId, kind, (cur + dir + items.length) % items.length, nodeId);
  }

  /** Step 3: persist the node graph's canvas state for a shot (node positions
   *  and/or viewport, deleted-node ids). Routes through the ONE layout
   *  write-through (`production:updateGraphLayout`): optimistic per-key apply
   *  (the shared merge — the renderer and main compute the same next layout),
   *  then the authoritative snapshot on response. Reads `prodRef.current` (not
   *  the render closure) — a graph mutation (adding an edit node) saves its
   *  shot fields just before the layout save, and a stale `prod` here would
   *  clobber the new node. */
  async function saveGraphLayout(shotId: string, layout: GraphLayoutPatch, meta?: HistoryCommitMeta) {
    const current = prodRef.current;
    if (!current) return;
    const next = {
      ...current,
      scenes: current.scenes.map((sc) => ({
        ...sc,
        shots: sc.shots.map((s) => (s.id === shotId ? { ...s, graphLayout: mergeGraphLayoutPatch(s.graphLayout, layout) } : s)),
      })),
    };
    prodRef.current = next;
    setProd(next);
    try {
      const merged = await window.cascade.updateGraphLayout(current.meta.id, shotId, layout, meta);
      // A viewport-only save whose round-trip brought no news (nothing else
      // moved main-side meanwhile) adopts just the stamped rev: wholesale-
      // applying the snapshot would bust every shot/prod identity and
      // rebuild the open canvas to show a pan/zoom the user already sees.
      // Any other difference falls back to the full snapshot apply.
      const viewportOnly = "viewport" in layout && Object.keys(layout).length === 1;
      if (viewportOnly && sameSnapshotExceptRev(next, merged)) adoptSavedRev(merged);
      else applySnapshot(merged);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }

  async function setBrandForShot(shotId: string, include: boolean) {
    // Read the freshest snapshot (prodRef), not the render closure: this is now
    // also called from a node-graph connect/detach, which saves the graph edge
    // just before it, and a stale `prod` would drop that write.
    const current = prodRef.current;
    if (!current) return;
    const target = current.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!target) return;
    // The plug is the stored graph's brand edge (step 04); the clause renders
    // from the brand set on read, so no paragraph is ever pasted into the
    // prompt. Graph-less shots keep the legacy shot-level flag.
    const patch: Partial<ProductionShot> = { includeBrandIdentity: include };
    if (target.graph) patch.graph = setBrandEdge(target.graph, "composer", include);
    const next: Production = { ...current, scenes: current.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((s) => s.id === shotId ? { ...s, ...patch } : s) })) };
    setProd(next);
    try {
      await persistProduction(next);
      const fresh = await window.cascade.getBoardPrompt(next.meta.id, shotId);
      if (fresh == null) return;
      // The save may resolve after the user switched frames: always refresh
      // this shot's cache, but only push live text while it is still focused —
      // otherwise the toggled shot's prompt overwrites the newly selected frame.
      promptCacheRef.current[shotId] = fresh;
      if (promptShotIdRef.current === shotId) setPromptForShot(shotId, fresh);
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, "")); }
  }


  /** Step 3: AI-edit a shot's current frame (image-input model + prompt).
   *  Runs in the background: the modal closes immediately so more edits can
   *  be queued; failures surface via err + the production log. */
  async function runBoardEdit(shotId: string, model: string, prompt: string, params?: ModelOptionValues, resolution?: string) {
    if (!prod || editBusyIds.includes(shotId)) return;
    setEditBusyIds((ids) => [...ids, shotId]);
    setErr(null);
    try {
      const next = await window.cascade.editBoard(
        prod.meta.id,
        shotId,
        model,
        prompt,
        params && Object.keys(params).length ? params : undefined,
        resolution || undefined
      );
      applySnapshot(next);
      bustOne(shotId);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setEditBusyIds((ids) => ids.filter((x) => x !== shotId));
    }
  }

  /** Step 3: generate a video clip for one shot, using its frame + the given
   *  opts as references. Runs in the background like board edits; the result
   *  plays in the animatic timeline for the shot's duration window. */
  async function runVideoGen(shotId: string, opts: VideoGenOptions) {
    if (!prod || videoBusyIds.includes(shotId)) return;
    setVideoBusyIds((ids) => [...ids, shotId]);
    setErr(null);
    videoAttemptsRef.current.set(videoAttemptKey("classic", shotId), { surface: "classic", shotId, opts });
    try {
      // Render style/brand from the plugged references at submit time (the
      // stored prompt is content-only) — slice 04's single renderer.
      const cur = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
      const prompt = cur
        ? renderPromptText(opts.prompt ?? cur.graphVideoPrompt ?? getPromptTemplate("videoMotion"), promptRefsFor(prod, cur, "videoprompt"))
        : opts.prompt;
      const next = await window.cascade.generateVideo(prod.meta.id, shotId, { ...opts, prompt });
      applySnapshot(next);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setVideoBusyIds((ids) => ids.filter((x) => x !== shotId));
    }
  }

  /** Activity-log 720p retry: create/reuse the _720p duplicate reference
   *  for each oversize ref, then resubmit the remembered attempt with the
   *  duplicates swapped in. When the failed attempt may already have been
   *  charged (a vendor job was created), confirm the second spend first.
   *  With no remembered attempt (e.g. the generation ran in another
   *  window), the duplicates are still created for manual rewiring. */
  async function retryWith720p(action: Retry720pAction) {
    if (!prod) return;
    if (action.mayHaveBilled) {
      const ok = await confirmDestructive({
        title: "Retry with a 720p copy?",
        body: "The failed attempt created a vendor job, so it may already have been charged. Retrying submits a new generation, which may charge again.",
        confirmLabel: "Create 720p copy & retry",
      });
      if (!ok) return;
    }
    setErr(null);
    try {
      const swaps: RefSwap[] = [];
      for (const r of action.refs) {
        const res = await window.cascade.createReference720p(prod.meta.id, r.refId);
        setProd(res.production);
        swaps.push({ fromRefId: r.refId, toRefId: res.ref.id });
      }
      const attempt = videoAttemptsRef.current.get(videoAttemptKey(action.surface, action.shotId, action.nodeId));
      if (!attempt) {
        setErr("Saved the 720p copy in your references — wire it in place of the original and generate again.");
        return;
      }
      if (attempt.surface === "classic") {
        void runVideoGen(attempt.shotId, { ...attempt.opts, refSwaps: swaps });
      } else if (attempt.surface === "videoNode") {
        void runVideoGenNode(attempt.shotId, attempt.nodeId, attempt.model, attempt.resolution, attempt.durationSec, attempt.params, swaps);
      } else {
        void runEditVideoNode(attempt.shotId, attempt.nodeId, attempt.model, attempt.resolution, attempt.durationSec, attempt.prompt, attempt.params, swaps);
      }
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }


  /** Step 3: promote a browsed history frame back to primary for one shot.
   *  The current frame swaps into the history (nothing is deleted). Routes
   *  through the same selection command the canvas uses, so both surfaces
   *  resolve the same output. */
  async function promoteHistory(shotId: string, framePath: string) {
    if (!prod) return;
    setErr(null);
    try {
      const next = await window.cascade.selectGraphTake(prod.meta.id, shotId, { path: framePath });
      applySnapshot(next);
      bustOne(shotId);
      void refreshList();
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    }
  }


  function reorderShot(shotId: string, beforeShotId: string | null) {
    if (!prod || shotId === beforeShotId) return;
    apply(window.cascade.reorderShot(prod.meta.id, shotId, beforeShotId, undefined, revOf(prod)));
    // Bust board thumbnails after reorder (numbers and folders changed)
    bustAll();
    setBoardDragId(null);
    setBoardDropTarget(null);
    boardDragRef.current = null;
  }

  /** Step 3: insert a blank shot between two board cards (or at the very end
   *  after the last one). Uses the same main-side numbering as Step 1. The
   *  caller-supplied id makes creation idempotent (a retry after an uncertain
   *  response returns the existing shot instead of duplicating it). */
  function insertBlankShot(flat: { sc: Production["scenes"][number]; shot: ProductionShot }[], i: number) {
    if (!prod) return;
    const next = flat[i + 1];
    if (next) {
      const idx = next.sc.shots.findIndex((s) => s.id === next.shot.id);
      apply(window.cascade.insertShot(prod.meta.id, next.sc.number, Math.max(0, idx), uid("shot")));
    } else {
      const last = prod.scenes[prod.scenes.length - 1];
      if (!last) return;
      apply(window.cascade.insertShot(prod.meta.id, last.number, last.shots.length, uid("shot")));
    }
  }

  /** Step 3: append a blank shot to the end of the last scene. */
  function appendBlankShot() {
    if (!prod) return;
    const last = prod.scenes[prod.scenes.length - 1];
    if (!last) return;
    apply(window.cascade.insertShot(prod.meta.id, last.number, last.shots.length, uid("shot")));
  }

  /** Step 3: delete a shot from the storyboard (right-click menu). The
   *  BoardCard confirms first when the shot has content. */
  function deleteBoardShot(shotId: string) {
    if (!prod) return;
    apply(window.cascade.deleteShot(prod.meta.id, shotId, revOf(prod)));
  }

  /** Storyboard + script table: exclude a shot from the animatic/export
   *  without deleting it (right-click menu, reversible). The flag rides the
   *  normal whole-document save so `mergeRendererShot` keeps it. */
  function toggleShotDisabled(shotId: string) {
    const current = prodRef.current;
    if (!current) return;
    saveField({
      scenes: current.scenes.map((sc) => ({
        ...sc,
        shots: sc.shots.map((s) => (s.id === shotId ? { ...s, disabled: !s.disabled ? true : undefined } : s)),
      })),
    });
  }

  /** Storyboard: set or clear the frame's border color tag (right-click
   *  menu, reversible). A visual marker only — no pipeline effect. The flag
   *  rides the normal whole-document save, like `toggleShotDisabled`. */
  function setShotColorTag(shotId: string, tag: ShotColorTag | undefined) {
    const current = prodRef.current;
    if (!current) return;
    saveField({
      scenes: current.scenes.map((sc) => ({
        ...sc,
        shots: sc.shots.map((s) => (s.id === shotId ? { ...s, colorTag: tag } : s)),
      })),
    });
  }

  /** Step 3: turn the current shift-click range into a shot sequence. The
   *  overlap guard lives in `sequenceOverlapReason` (a shot belongs to at
   *  most one sequence); the strip shows its verdict inline. */
  function createSequenceFromSelection() {
    const current = prodRef.current;
    if (!current) return;
    const order = current.scenes.flatMap((sc) => sc.shots);
    const ids = order.map((s) => s.id).filter((id) => seqSelection.has(id));
    const reason = sequenceOverlapReason(ids, current.shotSequences ?? []);
    if (reason) { setErr(reason); return; }
    const frames = ids.map((id) => {
      const shot = order.find((s) => s.id === id);
      return { shotId: id, label: `Shot ${shot?.number ?? "?"}`, durationSec: shot?.durationSec };
    });
    saveField({ shotSequences: [...(current.shotSequences ?? []), createShotSequence(uid("seq"), frames, current.shotSequences ?? [])] });
    clearSeqSelection();
  }

  /** Step 3: enable/disable a sequence (disabled plays its frames individually). */
  function toggleSequence(sequenceId: string) {
    const current = prodRef.current;
    if (!current) return;
    saveField({
      shotSequences: (current.shotSequences ?? []).map((s) =>
        s.id === sequenceId ? { ...s, enabled: s.enabled === false } : s
      ),
    });
  }

  /** Step 3: recolor a sequence's storyboard bar (right-click on the bar). */
  function setSequenceAccent(sequenceId: string, accent: string) {
    const current = prodRef.current;
    if (!current) return;
    saveField({
      shotSequences: (current.shotSequences ?? []).map((s) =>
        s.id === sequenceId ? { ...s, accent } : s
      ),
    });
  }

  /** Step 3: open the sequence's own node canvas (single instance). */
  function openSequence(sequenceId: string) {
    setSeqCanvasId(sequenceId);
  }

  /** Step 3: delete a sequence. The confirm warns that a generated video is
   *  preserved as a "Shot Sequences" reference; the copy + drop is one
   *  main-side op so the reference and the list can't drift apart. */
  async function deleteSequence(sequenceId: string) {
    const current = prodRef.current;
    if (!current) return;
    const seq = (current.shotSequences ?? []).find((s) => s.id === sequenceId);
    if (!seq) return;
    const warn = sequenceSelectedTake(seq) ? DELETE_SEQUENCE_VIDEO_WARNING : DELETE_SEQUENCE_WARNING;
    if (!(await confirmDestructive({ title: `Delete sequence "${seq.name}"?`, body: warn, confirmLabel: "Delete" }))) return;
    if (seqCanvasId === sequenceId) setSeqCanvasId(null);
    apply(window.cascade.deleteShotSequence(current.meta.id, sequenceId, revOf(current)));
  }

  /** Step 3: patch a shot sequence's canvas state (`seq.graph`, the same
   *  shot-shaped document a shot's node graph uses). Accepts a value OR an
   *  updater evaluated against the FRESHEST state on disk — so several writes
   *  in one tick (adding a node, then saving its layout) can't clobber each
   *  other with stale copies, exactly like `saveGraphShotFields` for shots. */
  function updateSequenceGraph(
    sequenceId: string,
    patch: Partial<ProductionShot> | ((graph: ProductionShot) => Partial<ProductionShot>),
    meta?: HistoryCommitMeta
  ) {
    const current = prodRef.current;
    if (!current) return;
    saveField({
      shotSequences: (current.shotSequences ?? []).map((s) => {
        if (s.id !== sequenceId) return s;
        const g = s.graph ?? { id: s.id, number: s.name, audio: "", visual: "" };
        pendingSaveMetaRef.current = meta;
        const p = typeof patch === "function" ? patch(g) : patch;
        return { ...s, graph: { ...g, ...p, id: s.id, number: s.name } };
      }),
    });
  }

  /** Step 3: persist renderer-owned sequence fields (accent, enable, name…) —
   *  not the canvas state, which rides `updateSequenceGraph`. */
  function saveSequenceField(sequenceId: string, patch: Partial<ShotSequence>) {
    const current = prodRef.current;
    if (!current) return;
    saveField({
      shotSequences: (current.shotSequences ?? []).map((s) =>
        s.id === sequenceId ? { ...s, ...patch } : s
      ),
    });
  }

  /** Step 3: generate one of the sequence's video nodes (its canvas's
   *  Generate). Main writes the take under `out/sequences/<id>/` and records
   *  it on that node; the returned snapshot is authoritative. */
  function runSequenceVideoGen(sequenceId: string, opts: SequenceVideoGenOpts) {
    const current = prodRef.current;
    const key = `${sequenceId}:${opts.nodeId}`;
    if (!current || seqBusyIds.has(key)) return;
    setSeqBusyIds((prev) => new Set(prev).add(key));
    window.cascade.generateSequenceVideo(current.meta.id, sequenceId, opts)
      .then((next) => { applySnapshot(next); void refreshList(); })
      .catch((e) => setErr(errorWords(e)))
      .finally(() => {
        setSeqBusyIds((prev) => {
          const n = new Set(prev);
          n.delete(key);
          return n;
        });
      });
  }

  /** Shot sequence canvas: edit one video on one of its edit-video nodes. */
  function runSequenceEditVideoGen(sequenceId: string, opts: SequenceEditVideoGenOpts) {
    const current = prodRef.current;
    const key = `${sequenceId}:${opts.nodeId}`;
    if (!current || seqBusyIds.has(key)) return;
    setSeqBusyIds((prev) => new Set(prev).add(key));
    window.cascade.generateSequenceEditVideo(current.meta.id, sequenceId, opts)
      .then((next) => { applySnapshot(next); void refreshList(); })
      .catch((e) => setErr(errorWords(e)))
      .finally(() => {
        setSeqBusyIds((prev) => {
          const n = new Set(prev);
          n.delete(key);
          return n;
        });
      });
  }

  /** Step 3: permanently delete one stored generation (right-click on a board
   *  history frame, a node-graph take, or a tween take). Blocks while the take
   *  still feeds the storyboard/animatic/a pipe, then confirms before unlinking. */
  async function deleteGeneration(shotId: string, rel: string): Promise<string | undefined> {
    const current = prodRef.current;
    if (!current) return;
    const shot = current.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return;
    const gen = findGeneration(shot, rel);
    if (!gen) { const msg = "That frame isn't a stored generation - nothing to delete."; setErr(msg); return msg; }
    const reason = generationInUse(shot, gen) ?? animaticTakeUse(current, shot, [rel]);
    if (reason) { const msg = generationInUseMessage(reason); setErr(msg); return msg; }
    if (!(await confirmDestructive({ title: "Delete generation?", body: DELETE_GENERATION_WARNING, confirmLabel: "Delete" }))) return;
    return apply(window.cascade.deleteGeneration(current.meta.id, shotId, rel));
  }

  /** Step 4: cut a video take into the animatic as a new segment, right after
   *  the shot's last one (right-click → Add to animatic on a node-graph take,
   *  its preview, or its history). Pinned, so it keeps playing this take; one
   *  save, so one undo. An unedited animatic is materialized by this first
   *  edit. Returns the words the node graph shows. */
  function addTakeToAnimaticFromGraph(shotId: string, rel: string): string {
    const current = prodRef.current;
    if (!current) return "";
    const shot = current.scenes.flatMap((sc) => sc.shots).find((s) => s.id === shotId);
    if (!shot) return "";
    const take = shotTakes(shot, current.media).find((x) => x.path === rel);
    if (!take) return "That clip isn't one of this shot's video takes, so it can't be cut into the animatic.";
    const r = addTakeToAnimatic(effectiveTimeline(current), shot, clipTakeOf(take), uid);
    if (!r) return "The animatic has no unlocked video track to add this take to.";
    saveField({ timeline: r.timeline });
    const added = r.timeline.clips.find((c) => c.id === r.clipId)!;
    return `Added to the animatic as ${segmentTakeLabel(shot, added, shotSegmentLetters(r.timeline), take)} — undo with Ctrl+Z.`;
  }

  /** The save popup's suggestion ("Saved Ref", then "Saved Ref.001", …),
   *  mirroring main's `savedRefName` (main re-resolves it authoritatively). */
  function nextSavedRefName(): string {
    return collisionFreeRefName((prodRef.current?.references ?? []).map((r) => r.name), "Saved Ref");
  }

  /** Step 3/4: copy any generated image or clip into the production as a new
   *  reference (right-click → Save as reference on a board frame, node-graph
   *  take, or tween take). The save popup names + categorizes it first; main
   *  does the copy; the updated production comes back through `apply`. */
  async function saveAsReference(shotId: string, rel: string) {
    const current = prodRef.current;
    if (!current || !rel) return;
    const prodId = current.meta.id;
    const choice = await promptReferenceSave(nextSavedRefName(), { title: "Save as reference" });
    if (!choice || prodRef.current?.meta.id !== prodId) return;
    apply(window.cascade.saveGenerationAsReference(prodId, shotId, rel, undefined, choice));
  }

  /** Same copy as `saveAsReference`, but resolves the created reference so the
   *  node graph can place its node and wire it to the socket it was dropped on. */
  async function saveGenerationAsReferenceRef(shotId: string, rel: string, name?: string): Promise<GraphRef | null> {
    const current = prodRef.current;
    if (!current || !rel) return null;
    const prodId = current.meta.id;
    // A wired node output is named after its node (no popup); a manual save asks.
    const choice = name ? { name } : await promptReferenceSave(nextSavedRefName(), { title: "Save as reference" });
    if (!choice || prodRef.current?.meta.id !== prodId) return null;
    try {
      const next = await window.cascade.saveGenerationAsReference(prodId, shotId, rel, undefined, choice);
      applySnapshot(next);
      void refreshList();
      const refs = next.references ?? [];
      const ref = refs[refs.length - 1];
      if (!ref) return null;
      return {
        id: ref.id,
        name: ref.name,
        artwork: ref.imagePath ? cascadeMedia(next.meta.id, ref.imagePath) : ref.artwork ?? "",
        media: ref.media,
        mediaPath: ref.mediaPath,
      };
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      return null;
    }
  }

  /** Sequence canvas: save one of a sequence's stored takes as a reference
   *  (drag-to-socket and right-click Save as reference). Mirrors the shot path
   *  with a `sequenceId` so main validates the sequence instead of a shot. */
  async function saveSequenceGenerationAsReference(sequenceId: string, rel: string): Promise<GraphRef | null> {
    const current = prodRef.current;
    if (!current || !rel) return null;
    const prodId = current.meta.id;
    const choice = await promptReferenceSave(nextSavedRefName(), { title: "Save as reference" });
    if (!choice || prodRef.current?.meta.id !== prodId) return null;
    try {
      const next = await window.cascade.saveGenerationAsReference(prodId, "", rel, sequenceId, choice);
      applySnapshot(next);
      void refreshList();
      const refs = next.references ?? [];
      const ref = refs[refs.length - 1];
      if (!ref) return null;
      return {
        id: ref.id,
        name: ref.name,
        artwork: ref.imagePath ? cascadeMedia(next.meta.id, ref.imagePath) : ref.artwork ?? "",
        media: ref.media,
        mediaPath: ref.mediaPath,
      };
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
      return null;
    }
  }

  /** Sequence canvas: permanently delete one of a sequence's stored takes
   *  (right-click a take → Delete generation). Main unlinks the file and drops
   *  the history entry. */
  function deleteSequenceTake(sequenceId: string, rel: string) {
    const current = prodRef.current;
    if (!current) return;
    apply(window.cascade.deleteSequenceTake(current.meta.id, sequenceId, rel));
  }

  const imageModels = mediaModels.filter(isImageModel);
  const videoModels = mediaModels.filter(isVideoModel);
  // Surface-filtered lists: each picker offers only the models the user
  // assigned to that surface (unassigned = every applicable surface).
  const imageMasterModels = imageModels.filter((m) => modelOnSurface(m, "image:generate"));
  const imageReferenceModels = imageModels.filter((m) => modelOnSurface(m, "image:generate"));
  const imageCharacterModels = imageModels.filter((m) => modelOnSurface(m, "image:generate"));
  const imageEditModels = imageModels.filter((m) => modelOnSurface(m, "image:edit"));
  const videoModalModels = videoModels.filter((m) => modelOnSurface(m, "video:generate"));
  // Storyboard model dropdown: never display a model different from the one
  // that will run. A stored pick missing from the active vendor's list stays
  // selectable as an explicitly-marked stale entry (submitting with it fails
  // loudly with a re-pick message instead of billing another model).
  // (Defined before the !prod early return below — hooks can't live past it.)
  const storedBoardModel = prod?.openArt?.model ?? "";
  const boardModelStale =
    storedBoardModel !== "" &&
    storedBoardModel !== "auto" &&
    !imageMasterModels.some((m) => m.id === storedBoardModel);
  const boardModelOptions: OpenArtModelChoice[] = boardModelStale
    ? [...imageMasterModels, {
      id: storedBoardModel,
      displayName: `${storedBoardModel} (unavailable — re-pick)`,
      description: "This saved pick isn't offered by the active media provider. Pick another model — submitting with this value errors instead of billing a different model.",
      imageInput: true,
      videoInput: false,
      cost: null,
    }]
    : imageMasterModels;
  const boardModelValue =
    (imageMasterModels.some((m) => m.id === storedBoardModel) || boardModelStale) && storedBoardModel
      ? storedBoardModel
      : (imageMasterModels[0]?.id ?? "");
  /** Live per-config quote req for the production-level image config — shared
   *  by the master-model label and the Submit-frame button so both price what
   *  regenBoard submits with. Null for providers without a cost surface. */
  const boardCostReq: GenerationCostRequest | null = (() => {
    const m = prod?.openArt?.model ?? "auto";
    if (!isQuotableCostModel(m)) return null;
    const p = prod?.openArt?.params;
    const aspect = typeof p?.aspect_ratio === "string" && p.aspect_ratio ? p.aspect_ratio : "16:9";
    return {
      model: m, kind: "image" as const,
      ...(prod?.openArt?.resolution ? { resolution: prod.openArt.resolution } : {}),
      ...(prod?.openArt?.quality ? { quality: prod.openArt.quality } : {}),
      aspectRatio: aspect,
      ...(p && Object.keys(p).length ? { params: { ...p } } : {}),
    };
  })();
  // Quality tiers for the model that will run (Higgsfield catalog probe).
  // Null while loading; empty when the model declares none (dropdown hidden,
  // vendor default applies).
  const [boardQualities, setBoardQualities] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    setBoardQualities(null);
    if (!boardModelValue) {
      setBoardQualities([]);
      return () => { live = false; };
    }
    window.cascade.imageModelOptions(boardModelValue)
      .then((o) => { if (live) setBoardQualities(o?.qualities ?? []); })
      .catch(() => { if (live) setBoardQualities([]); });
    return () => { live = false; };
  }, [boardModelValue]);
  // Drop a saved quality the current model doesn't declare (model switch or
  // catalog change) so submits never carry a stale tier.
  useEffect(() => {
    if (boardQualities === null || !prod) return;
    const q = prod.openArt?.quality;
    if (q && !boardQualities.includes(q)) {
      saveField({ openArt: { model: prod.openArt?.model ?? boardModelValue, resolution: prod.openArt?.resolution ?? "1k", ...(prod.openArt?.params ? { params: prod.openArt.params } : {}) } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardQualities]);
  // Full option schema for the model that will run (Higgsfield `model get`
  // detail). Null while loading or when the provider has no schema — the
  // form hides itself and the ladder dropdowns above stay authoritative.
  const [boardSchema, setBoardSchema] = useState<CliModelSchema | null>(null);
  useEffect(() => {
    let live = true;
    setBoardSchema(null);
    if (!boardModelValue) return () => { live = false; };
    window.cascade.modelOptions(boardModelValue)
      .then((s) => { if (live) setBoardSchema(s); })
      .catch(() => { if (live) setBoardSchema(null); });
    return () => { live = false; };
  }, [boardModelValue]);
  // Reconcile the persisted params with the new model's schema: prune keys the
  // model doesn't declare (stale on a model switch) AND seed the configured
  // per-surface defaults for keys the user never set.
  useEffect(() => {
    if (!boardSchema || !prod) return;
    const cur = prod.openArt?.params ?? {};
    const next = seedModelOptionValues(boardSchema, boardModelValue, "image:generate", pruneModelOptionValues(boardSchema, cur));
    const changed = Object.keys(next).length !== Object.keys(cur).length || Object.keys(next).some((k) => next[k] !== cur[k]);
    if (changed) {
      saveField({
        openArt: {
          model: prod.openArt?.model ?? boardModelValue,
          resolution: prod.openArt?.resolution ?? "1k",
          ...(prod.openArt?.quality ? { quality: prod.openArt.quality } : {}),
          ...(Object.keys(next).length ? { params: next } : {}),
        },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardSchema]);
  /** Persist the board model's advanced option values (used by both the
   *  exposed-controls row and the Advanced panel, which share one value). */
  const setBoardParams = (next: ModelOptionValues) => {
    if (!prod) return;
    saveField({
      openArt: {
        model: boardModelValue,
        resolution: prod.openArt?.resolution ?? "1k",
        ...(prod.openArt?.quality ? { quality: prod.openArt.quality } : {}),
        ...(Object.keys(next).length ? { params: next } : {}),
      },
    });
  };

  /** The active provider has no upscale path (OpenArt MCP) — the upscale node
   *  and the Image Suite's Upscale mode are disabled with an explanatory hint. */
  const refWarning = (() => {
    if (!prod) return null;
    const all = [...prod.characters, ...prod.products, ...(prod.references ?? [])];
    const shots = prod.scenes.flatMap((sc) => sc.shots);
    const used = new Set(shots.flatMap((s) => (s.graphVideoNodes ?? []).flatMap((n) => n.refIds ?? [])));
    // Clips wired straight from a video node are video references too (one
    // line per name, whichever frames they are on).
    const wiredNames = new Set(shots.flatMap((s) => (s.graphVideoNodes ?? []).flatMap((n) => wiredClips(s, n.refIds).map((c) => c.name))));
    return unusableRefsMessage(mediaProviderId, [
      ...all.filter((r) => used.has(r.id)),
      ...[...wiredNames].map((name) => ({ name, media: "video" as const })),
    ]);
  })();
  const upscaleUnavailable = !providerSupportsUpscale(mediaProviderId);

  /** The active provider has no video-edit path (OpenArt MCP/CLI) — the
   *  edit-video node is disabled with an explanatory hint. */
  const videoEditUnavailable = !providerSupportsVideoEdit(mediaProviderId);
  const genjutsuUnavailable = !providerSupportsGenjutsu(mediaProviderId);

  if (!prod) {
    // Detached canvas: never show the picker — a missing production reads as a
    // clear "no longer available" state instead of a create form.
    if (detached) {
      return (
        <div className="prod-welcome">
          <div className="prod-welcome-inner">
            <h2>Canvas</h2>
            <p className="prod-sub">Loading the production — or it is no longer available.</p>
            {err && <p className="error-text">{err}</p>}
          </div>
        </div>
      );
    }
    return (
      <div className="prod-welcome">
        <div className="prod-welcome-inner">
          <h2>Production Assistant<HelpTip text="Turn a script into a designed, numbered shot list — then boards, animatic, and render." label="Production Assistant" /></h2>
          <p className="prod-sub prod-welcome-suites">Image Suite, Mograph Suite and 3D Suite are inside each production. Create or open one to use them; what they make is saved in its folder.</p>
          <div className="prod-create">
            <label>New production</label>
            <input
              value={newName}
              placeholder="Production name"
              onChange={(e) => setNewName(e.target.value)}
            />
            <button onClick={() => void pickFolder()}>{newFolder ? "Change folder…" : "Choose folder…"}</button>
            {newFolder && (
              <span
                className="prod-folder-hint"
                title={newName.trim() ? `${newFolder.replace(/[\\/]+$/, "")}/${newName.trim()}` : newFolder}
              >
                {newName.trim() ? `${newFolder.replace(/[\\/]+$/, "")}/${newName.trim()}` : newFolder}
              </span>
            )}
            <button className="primary" disabled={creating || importing || !newFolder || !newName.trim()} onClick={() => void create()}>
              {creating ? "Creating…" : "Create"}
            </button>
            <button disabled={creating || importing} onClick={() => void importExisting()} title="Re-register a production folder that's already on disk (its files are adopted as-is)">
              {importing ? "Importing…" : "Import existing…"}
            </button>
          </div>
          {err && <p className="error-text">{err}</p>}
          <div className="prod-recents">
            <h3>Saved productions</h3>
            {list.length === 0 && <p className="hint">Nothing yet — create one above.</p>}
            {list.slice(0, 10).map((m) => (
              <div key={m.id} className="prod-card">
                <button className="prod-card-open" onClick={() => void open(m.id)}>
                  <span className="prod-card-name">{m.name}</span>
                  <span className="prod-card-path">{m.folder}</span>
                  <span className="prod-card-meta">
                    {m.shotCount} shots{m.stepDone ? ` · ${STEPS.find((s) => s.n === m.stepDone)?.title ?? ""} done` : ""} · {new Date(m.updatedAt).toLocaleDateString()}
                  </span>
                </button>
                <button className="prod-card-remove" title="Remove from Cascade (files on disk are untouched)" onClick={() => void remove(m.id)}><TrashIcon size={14} /></button>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const shotCount = prod.scenes.reduce((n, s) => n + s.shots.length, 0);
  // Worked out in render (the effect only keeps it), so an opened suite shows at once.
  const mountedSuites = keepMounted(kept, prod.meta.id, panel).panels;
  const visibleLog = log.filter((l) => l.id === prod.meta.id);
  const boardsDone = prod.scenes.flatMap((s) => s.shots).filter((s) => resolveShotDisplay(s).path || s.graphImageGens?.length).length;
  /** What Fetch generations would ask for: every generation still rendering
   *  whose own job no longer waits for it, and the style frames with a job
   *  still rendering (those keep their receipt on the style). */
  const fetchableCount = fetchableRows(generations).length + (prod.styles ?? []).filter((s) => s.pendingImageGen).length;
  // Brand swatches actually shown: trailing empty slots (saved by an older
  // version's pad-to-5 bug) are hidden but stay addressable for edits.
  const brandColors = (() => {
    const all = (prod.brand?.colors ?? []).slice(0, 5);
    let last = all.length - 1;
    while (last >= 0 && !String(all[last]).trim()) last--;
    return all.slice(0, last + 1);
  })();

  return (
    // Drafts: which takes are drafts, which upgrades are running, and the
    // Upgrade panel, for every surface below (production/draft-ui.tsx).
    <DraftProvider prod={prod} rows={generations?.rows ?? EMPTY_GENERATION_ROWS} onProduction={applySnapshot}>
    <div className={"prod-workspace" + (detached ? " prod-workspace--detached" : "")}>
      <SnippetsShelfHost />
      <header className="prod-header">
        <input
          className="prod-name"
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={() => { if (nameDraft.trim() && nameDraft !== prod.meta.name) saveField({ meta: { ...prod.meta, name: nameDraft.trim() } }); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          title="Rename production"
        />
        <span className="prod-folder" title={prod.meta.folder}>{prod.meta.folder}</span>
        <span className="prod-shotcount">{shotCount} shots</span>
        {(() => {
          // Undo/Redo act on what is in front: the video in Mograph Suite, nothing
          // in 3D Suite, the production everywhere else (prod-view.ts).
          const owner = undoOwner(panel);
          const canUndo = owner === "panel" ? panelUndo.canUndo : owner === "production" && histState.canUndo;
          const canRedo = owner === "panel" ? panelUndo.canRedo : owner === "production" && histState.canRedo;
          const what = owner === "panel" ? " the last change to this video" : "";
          return (
            <span className="prod-history-btns" data-undo-owner={owner}>
              <button className="prod-btn" onClick={owner === "panel" ? () => panelUndoRef.current?.undo() : doDocUndo} disabled={!canUndo} data-testid="prod-undo" title={owner === "none" ? "3D Suite has nothing to undo" : `Undo${what} (Ctrl+Z)`} aria-label="Undo">Undo</button>
              <button className="prod-btn" onClick={owner === "panel" ? () => panelUndoRef.current?.redo() : doDocRedo} disabled={!canRedo} data-testid="prod-redo" title={owner === "none" ? "3D Suite has nothing to redo" : `Redo${what} (Ctrl+Shift+Z)`} aria-label="Redo">Redo</button>
            </span>
          );
        })()}
        {(() => {
          const busy = queueBtn.active > 0;
          const showBar = busy || queueBtn.justDone;
          const pct = queueBtn.justDone ? 100 : Math.round((queueBtn.fraction ?? 0) * 100);
          return (
            <span className="prod-queue-wrap">
              <button
                ref={queueBtnRef}
                className={"prod-queue-btn" + (busy ? " prod-queue-btn--busy" : "") + (queueBtn.warn ? " prod-queue-btn--attn" : "") + (queueBtn.justDone ? " prod-queue-btn--done" : "")}
                title={busy ? `${queueBtn.active} active generation${queueBtn.active === 1 ? "" : "s"} \u2014 ${pct}% overall` : "Generations"}
                onClick={() => {
                  setQueueOpen((o) => !o);
                  queueBtn.acknowledge();
                }}
              >
                <span>Generations</span>
                {busy && <span className="prod-queue-btn-count">{queueBtn.active}</span>}
                {queueBtn.justDone && <span className="prod-queue-btn-count" aria-label="All done">{"\u2713"}</span>}
                {queueBtn.warn && <span className="prod-queue-btn-warn" title="A generation failed or was interrupted" aria-label="Warning">!</span>}
                {showBar && (
                  <span className={"prod-queue-btn-track" + (busy && queueBtn.shimmer ? " prod-queue-btn-track--shimmer" : "")}>
                    <span className="prod-queue-btn-bar" style={{ width: `${pct}%` }} />
                  </span>
                )}
              </button>
              {queueOpen && (
                <QueuePanel
                  jobs={ledgerJobs}
                  generations={generations}
                  anchorRef={queueBtnRef}
                  projectName={undefined}
                  describeTarget={describeJobTarget}
                  thumbFor={jobThumb}
                  onOpenJob={openJob}
                  onClose={() => setQueueOpen(false)}
                />
              )}
            </span>
          );
        })()}
        <button className="prod-close" onClick={close}>Close</button>
      </header>

      {/* The pages on the left (places, not a sequence: no numbers), the tools on
          the right, Expenses last (prod-view.ts). */}
      <nav className="prod-steps" ref={navRef}>
        {STEPS.map(({ n, title, desc }) => (
          <button
            key={n}
            className={"prod-step" + (prod.currentStep === n && !panel ? " active" : "")}
            onClick={() => setStep(n)}
            title={desc}
          >
            <span className="prod-step-title">{title}</span>
          </button>
        ))}
        {PROD_TOOLS.map((t) => (
          <button
            key={t.panel}
            className={"prod-step prod-tool prod-tool-" + t.panel + (panel === t.panel ? " active" : "")}
            data-panel={t.panel}
            aria-pressed={panel === t.panel}
            onClick={() => showPanel(t.panel)}
            title={t.title}
          >
            <ProdToolIcon panel={t.panel} />
            <span className="prod-step-title">{t.label}</span>
            {t.beta && <span className="prod-beta" aria-label="beta">beta</span>}
            {(t.panel === "image" || t.panel === "mograph" || t.panel === "model3d") && working.has(t.panel) && (
              <span className="prod-tool-dot" data-testid={`prod-working-${t.panel}`} role="status" aria-label="Working" title="Working: see Generations" />
            )}
          </button>
        ))}
      </nav>

      <div className={"prod-body" + (panel === "mograph" || panel === "model3d" ? " prod-body--suite" : "")}>
        {panel === "moodboard" ? (
          <>
            {refImportErr && (
              <div className="prod-ref-import-error prod-moodboard-error" ref={refImportErrRef}>
                <ErrorNotice message={refImportErr} onClear={() => setRefImportErr(null)} />
              </div>
            )}
            {!detached && (
              <button
                className="prod-moodboard-popout"
                onClick={detachMoodboard}
                title="Open the moodboard in a separate window you can move to another monitor"
              >
                Pop out
              </button>
            )}
            <MoodboardCanvas
              prod={prod}
              initialLayout={prod.moodboard}
              onLayoutChange={(moodboard) => saveField({ moodboard }, { coalesceKey: "moodboard", coalesceMs: 1200 })}
              onAddReference={addMoodboardReference}
              onAddFiles={addMoodboardFiles}
              onRename={(id, name) => void updateRef(id, name)}
              onAttach={(id) => void attachRefArtwork(id)}
              onVideoStillSaved={(next) => { applySnapshot(next); void refreshList(); }}
            />
          </>
        ) : panel === "image" ? (
          <ImageSuite
            prod={prod}
            onProdChange={(next) => { applySnapshot(next); void refreshList(); }}
            models={mediaModels}
            providerName={mediaProviderName}
            providerAvailable={mediaOk !== false}
            upscaleUnavailable={upscaleUnavailable}
            modelsLoading={suiteModelsLoading}
            onRefreshModels={() => void loadSuiteMedia(true)}
            seed={suiteSeed}
            onSeedConsumed={() => setSuiteSeed(null)}
            jobs={ledgerJobs}
          />
        ) : panel === "expenses" ? (
          <ExpensesPanel productionId={prod.meta.id} />
        ) : panel ? null : (
          <>
        {prod.currentStep === 1 && (
          <>
          <section ref={scriptZoomPanelRef} className="prod-panel prod-script-panel" style={{ "--script-zoom": `${scriptZoom / 100}` } as React.CSSProperties}>
            <h3>Script ingestion</h3>
            <div className="prod-ingest">
              <button disabled={busy} title="Pick a script file — PDF · DOCX · TXT · MD (legacy .doc must be re-saved as .docx)" onClick={async () => { const f = await window.cascade.pickScriptFile(); if (f) setSource(f); }}>
                Pick script file…
              </button>
              <div className="prod-ingest-url">
                <input
                  value={gdocUrl}
                  placeholder="…or paste a Google Docs link (shared “Anyone with the link”)"
                  onChange={(e) => setGdocUrl(e.target.value)}
                />
              </div>
              <button
                className="primary"
                disabled={busy || (!source && !gdocUrl.trim())}
                onClick={() => void ingest(source ?? gdocUrl)}
              >
                {busy ? "Working…" : prod.scenes.length ? "Re-ingest" : "Ingest script"}
              </button>
              {!prod.scenes.length && (
                <button disabled={busy} title="No script to ingest? Start from one scene with five blank shots." onClick={() => void startBlank()}>
                  Start blank
                </button>
              )}
              {source && <span className="hint">Source: {source.split(/[\\/]/).pop()}</span>}
            </div>
            {err && <ErrorNotice message={err} onClear={() => setErr(null)} />}
            <ShotTable prod={prod} onMutation={apply} onToggleDisabled={toggleShotDisabled} />
            {visibleLog.length > 0 && <ProdLog lines={visibleLog} onRetry720p={(action) => void retryWith720p(action)} />}
          </section>
          <label className="prod-frame-zoom">Script zoom <input type="range" min={80} max={180} step={5} value={scriptZoom} aria-label="Script zoom" onChange={(e) => setScriptZoom(Number(e.target.value))} /></label>
          </>
        )}

        {prod.currentStep === 2 && (
          <section className="prod-panel prod-design-panel" style={{ "--design-panel-width": `${designPanelWidth}px` } as React.CSSProperties}>
            <h3>Design</h3>

            {err && <ErrorNotice message={err} onClear={() => setErr(null)} />}

            <DesignSection title="Visual styles" prodId={prod.meta.id} help={`Add up to ${MAX_STYLES} distinct named styles one at a time, then assign each shot a style in Storyboard. Style 1 is the default look for every frame.`}>
              {(prod.styles ?? []).length > 0 && (
                <div className="prod-styles">
                  {(prod.styles ?? []).map((s, i) => (
                    <div key={s.id} className="prod-style-card">
                      <span className="prod-style-index" title={`Style ${s.index} of up to ${MAX_STYLES}`}>{s.index}</span>
                      {s.imagePath ? (
                        <span className="prod-style-frame-wrap" style={{ position: "relative", flexShrink: 0, alignSelf: "center" }}>
                          <img
                            className="prod-style-frame"
                            src={cascadeMedia(prod.meta.id, s.imagePath)}
                            alt={`Style frame for ${s.name || `Style ${s.index}`}`}
                            title={s.frameSource === "generated" ? "Generated look plate — reused on every shot of this style" : s.frameSource === "anchor" ? "Locked look — from an approved frame" : "Style frame — reused on every shot of this style"}
                          />
                          <button
                            className="prod-style-zoom"
                            style={{ position: "absolute", right: 2, bottom: 2, width: 22, height: 22, borderRadius: "50%", border: "1px solid var(--border)", background: "var(--bg-raised)", color: "var(--text-dim)", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                            title="Enlarge this style frame"
                            onClick={() => setStyleZoom(s.id)}
                          >
                            <MagnifyIcon size={12} />
                          </button>
                        </span>
                      ) : (
                        <span className="prod-style-frame-empty" title={s.pendingImageGen ? "This style frame is still rendering — recheck to download it when ready" : "No style frame — boards generate from text only"}>{s.pendingImageGen ? "pending…" : "no frame"}</span>
                      )}
                      {styleZoom === s.id && s.imagePath && (
                        <MediaLightbox name={s.name || `Style ${s.index}`} src={cascadeMedia(prod.meta.id, s.imagePath)} kind="image" onClose={() => setStyleZoom(null)} />
                      )}
                      <div className="prod-style-fields">
                        <div className="prod-style-head">
                          {i === 0 && <span className="prod-style-master-tag" title="Default style for shots that haven't picked one">default</span>}
                          <input
                            className="prod-style-name"
                            value={s.name}
                            placeholder="Style name (e.g. Heroic 3D)"
                            onChange={(e) => setStyle(i, { name: e.target.value })}
                            title={`Style ${s.index} — shown in the Storyboard dropdown`}
                          />
                        </div>
                        <textarea
                          className="prod-style-prompt"
                          value={s.prompt}
                          placeholder="Full generation prompt for this style"
                          onChange={(e) => setStyle(i, { prompt: e.target.value })}
                        />
                        <div className="prod-style-frame-row">
                          <button
                            className="prod-btn"
                            disabled={!s.prompt.trim()}
                            onClick={() => generateStyleFrame(s.id)}
                            title={genQueue.status(genKeys.styleFrame(s.id)).running
                              ? "Generating… click to queue another"
                              : "Generate a neutral look plate from this style's prompt (16:9) — reused on every shot"}
                          >
                            <GenButtonLabel
                              status={genQueue.status(genKeys.styleFrame(s.id))}
                              idle={s.imagePath && s.frameSource === "generated" ? "Regenerate frame" : "Generate frame"}
                              req={(() => {
                              const liveModel = s.model && s.model !== "auto" && imageMasterModels.some((m) => m.id === s.model)
                                ? s.model
                                : prod.openArt?.model ?? "auto";
                              const res = s.resolution ?? prod.openArt?.resolution;
                              // Style frames bill the production quality tier
                              // (the submit reads it off the production).
                              const quality = prod.openArt?.quality;
                              const sp = s.params;
                              return isQuotableCostModel(liveModel) ? {
                                model: liveModel, kind: "image" as const,
                                ...(res ? { resolution: res } : {}),
                                ...(quality ? { quality } : {}),
                                aspectRatio: "16:9",
                                ...(sp && Object.keys(sp).length ? { params: { ...sp } } : {}),
                              } : null;
                            })()} />
                          </button>
                          {s.pendingImageGen && (
                            <button
                              className="prod-btn"
                              disabled={styleFrameBusy !== null || styleRecheckIds.has(s.id)}
                              onClick={() => void recheckStyleFrame(s.id)}
                              title="This style frame is still rendering — recheck to download it when ready"
                            >
                              {styleRecheckIds.has(s.id) ? "…" : "◷ Recheck"}
                            </button>
                          )}
                          <button
                            className="prod-btn"
                            disabled={styleFrameBusy !== null}
                            onClick={() => void uploadStyleFrame(s.id)}
                            onDragOver={(e) => { if (styleFrameBusy !== null) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
                            onDrop={(e) => { e.preventDefault(); void dropStyleFrame(s.id, e.dataTransfer.files); }}
                            title="Use your own image as this style's frame — kept as the look anchor"
                          >
                            {styleFrameBusy === s.id ? "Uploading…" : "Upload frame"}
                          </button>
                          {s.imagePath && (
                            <button
                              className="prod-style-remove"
                              disabled={styleFrameBusy !== null}
                              title="Remove this style's frame (boards fall back to text only)"
                              onClick={() => { setStyle(i, { imagePath: undefined, frameSource: undefined }); }}
                            >
                              <TrashIcon size={12} />
                            </button>
                          )}
                        </div>
                        <div className="prod-style-frame-row">
                          <label className="prod-openart-label">Model
                            <select
                              className="prod-openart-select"
                              value={s.model && (s.model === "auto" || imageMasterModels.some((m) => m.id === s.model)) ? s.model : "auto"}
                              disabled={styleFrameBusy !== null || imageMasterModels.length === 0}
                              onChange={(e) => setStyle(i, { model: e.target.value === "auto" ? undefined : e.target.value })}
                              title="Model for this style's frame — the same image-generation list as the master picker; Auto inherits the production default"
                            >
                              <option value="auto">
                                {s.model && s.model !== "auto" && !imageMasterModels.some((m) => m.id === s.model)
                                  ? "Auto (previously selected model unavailable)"
                                  : "Auto (production default)"}
                              </option>
                              {imageMasterModels.map((m) => (
                                <option key={m.id} value={m.id} title={m.description}>{m.displayName}</option>
                              ))}
                            </select>
                          </label>
                          <label className="prod-openart-label">Resolution
                            <ModelImageResolutionSelect
                              modelId={s.model && s.model !== "auto" && imageMasterModels.some((m) => m.id === s.model) ? s.model : (prod.openArt?.model ?? "auto")}
                              value={s.resolution}
                              inherit={{ label: `Auto (${prod.openArt?.resolution ?? "1k"})` }}
                              disabled={styleFrameBusy !== null}
                              onChange={(r) => setStyle(i, { resolution: r })}
                              title="Resolution for this style's frame — Auto inherits the production default"
                            />
                          </label>
                        </div>
                        <StyleParamsForm
                          modelId={s.model && s.model !== "auto" && imageMasterModels.some((m) => m.id === s.model) ? s.model : (prod.openArt?.model ?? "auto")}
                          value={(s.params ?? {}) as ModelOptionValues}
                          onChange={(next) => setStyle(i, { params: Object.keys(next).length ? { ...next } : undefined })}
                        />
                        {!s.imagePath && (
                          <p className="hint">No frame — add one so every shot shares the same look (text-only otherwise).</p>
                        )}
                      </div>
                      <button
                        className="prod-style-wand"
                        title="Refine this style's prompt via the model"
                        disabled={refiningStyleId !== null || !s.prompt.trim()}
                        onClick={() => void refineStyle(s.id)}
                      >
                        {refiningStyleId === s.id ? "…" : <MagicIcon size={13} />}
                      </button>
                      <button className="prod-style-remove" title="Remove this style" onClick={() => removeStyle(i)}><TrashIcon size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
              <div className="prod-style-actions">
                <button className="prod-btn" disabled={(prod.styles?.length ?? 0) >= MAX_STYLES} onClick={addStyle}>
                  <PlusIcon size={14} /> Add style
                </button>
                <button
                  className="prod-btn"
                  disabled={styleImgBusy || (prod.styles?.length ?? 0) >= MAX_STYLES}
                  onClick={() => void pickStyleImage()}
                  onDragOver={(e) => { if (styleImgBusy || (prod.styles?.length ?? 0) >= MAX_STYLES) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; e.currentTarget.classList.add("dragover"); }}
                  onDragLeave={(e) => e.currentTarget.classList.remove("dragover")}
                  onDrop={async (e) => {
                    e.preventDefault(); e.currentTarget.classList.remove("dragover");
                    if (styleImgBusy || (prod.styles?.length ?? 0) >= MAX_STYLES) return;
                    const refId = e.dataTransfer.getData("application/x-cascade-reference");
                    if (refId) { void styleFromReferenceId(refId); return; }
                    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
                    if (files.length) {
                      const file = files[0];
                      try {
                        const dataUrl = await importableImageDataUrl(file);
                        if (dataUrl) await styleFromImageDataUrl(dataUrl);
                      } catch { setErr("Couldn't read the dropped image."); }
                    }
                  }}
                  title="Generate a style prompt from an image — or drag a reference image here"
                >
                  {styleImgBusy ? "Reading image…" : <><ImageIcon size={14} /> From image…</>}
                </button>
                {stylePresets.length > 0 && (
                  <select
                    className="prod-openart-select"
                    value=""
                    disabled={(prod.styles?.length ?? 0) >= MAX_STYLES}
                    onChange={(e) => { if (e.target.value) addStyleFromPreset(e.target.value); }}
                    title="Add a style from a markdown preset (userData/style-presets)"
                    aria-label="Add style from preset"
                  >
                    <option value="" disabled>From preset...</option>
                    {stylePresets.map((p) => <option key={p.file} value={p.file}>{p.name}</option>)}
                  </select>
                )}
                <button
                  className="prod-btn ghost"
                  onClick={() => void window.cascade.openStylePresetsFolder?.()}
                  title="Open the style-presets folder - add or edit .md preset files there"
                >
                  Presets folder
                </button>
              </div>
            </DesignSection>

            <DesignSection title="Brand identity" prodId={prod.meta.id} help="A palette (up to 5 swatches) and optional font appended to every style's prompt, so the brand look stays consistent across all frames.">
              <div className="prod-brand-swatches">
                {brandColors.map((c, i) => (
                  <BrandSwatchRow
                    key={i}
                    index={i}
                    value={c}
                    onChange={(hex) => setBrandColor(i, hex)}
                    onRemove={() => removeBrandColor(i)}
                  />
                ))}
                {brandColors.length < 5 && (
                  <button className="prod-brand-add" title="Add a palette swatch" onClick={() => setBrandColor(brandColors.length, "#1A2B3C")}><PlusIcon size={14} /></button>
                )}
              </div>
              <label className="prod-brand-font">
                Font
                <input
                  className="prod-brand-font-input"
                  value={prod.brand?.font ?? ""}
                  placeholder='e.g. "Bebas Neue" or leave blank to skip'
                  onChange={(e) => setBrandFont(e.target.value)}
                />
              </label>
            </DesignSection>

            <DesignSection title="Character builder" prodId={prod.meta.id} help="Build a character reference: a character sheet with a full body shot and a face-closeup inset, in a neutral pose and expression under neutral lighting on a plain gray background. Generated sheets attach to the character and carry its look across the storyboard.">
              <CharacterBuilderSection
                prodId={prod.meta.id}
                characters={prod.characters}
                usage={refUsage}
                models={imageCharacterModels}
                references={allPromptRefs(prod)}
                refNameById={referenceNamesById(prod)}
                productionQuality={prod.openArt?.quality}
                onGenerate={runCharacterGen}
              />
            </DesignSection>

            <DesignSection title="References" prodId={prod.meta.id} help="Create categories for your references, then drag images between them. Paste an image (Ctrl+V) to create a reference — drag a reference onto From image to generate a style. Click to select, Ctrl/Cmd-click to add, Shift-click for a range, then drag the selection to reorder or move it.">
              {refImportErr && (
                <div className="prod-ref-import-error" ref={refImportErrRef}>
                  <ErrorNotice message={refImportErr} onClear={() => setRefImportErr(null)} />
                </div>
              )}
              {(prod.suggestedReferences ?? []).length > 0 && (
                <section className="prod-suggestions">
                  <label className="prod-label">Suggested references<HelpTip text="Characters and props found in the script. Add them manually and place them in any category." label="Suggested references" /></label>
                  <div className="prod-suggestion-list">
                    {(prod.suggestedReferences ?? []).map((s) => (
                      <div key={s.id} className="prod-suggestion">
                        <span><strong>{s.name}</strong><small>{s.kind === "character" ? "Character suggestion" : "Prop suggestion"}</small></span>
                        <div className="prod-suggestion-actions">
                          <button className="prod-btn" onClick={() => approveSuggestion(s)}>Add reference</button>
                          <button className="prod-suggestion-remove" title="Dismiss this suggestion" onClick={() => dismissSuggestion(s)}><XIcon size={12} /></button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              <ReferenceCategorySection
                prodId={prod.meta.id}
                categories={prod.referenceCategories ?? []}
                items={prod.references ?? []}
                usage={refUsage}
                onAddCategory={addCategory}
                onRenameCategory={renameCategory}
                onSetCategoryTileSize={setCategoryTileSize}
                uncategorizedTileSize={prod.uncategorizedTileSize}
                onAddReference={addRef}
                onAddMediaFile={(file, categoryId) => void addDroppedMediaReference(file, categoryId)}
                onAttach={(id) => void attachRefArtwork(id)}
                onRemove={removeRef}
                onRename={(id, name) => updateRef(id, name)}
                onMove={moveReference}
                onSaveToDisk={refBulk.save}
                onRenameMany={refBulk.rename}
                onDeleteMany={refBulk.remove}
                onMoveToNewCategory={(ids) => void moveRefsToNewCategory(ids)}
                onReorder={reorderReference}
                onGenerate={(categoryId) => setRefGen({ categoryId })}
                onEditRef={(ref) => setRefGen({ refId: ref.id })}
                onRescan={rescanRefFolder}
                onSetPurpose={setRefPurpose}
                onDescribe={describeRef}
                describingRefId={describingRefId}
                onVideoStillSaved={(next) => { applySnapshot(next); void refreshList(); }}
                onPurge={() => void openRefPurge()}
                trash={refTrash ? { count: refTrash.items.length, bytes: refTrash.totalBytes } : null}
                onOpenTrash={() => { setRefTrashErr(null); setRefTrashOpen(true); refreshRefTrash(prod.meta.id); }}
              />
              {refBulk.dialogs}
              {refPurge && (
                <PurgePreviewDialog
                  preview={refPurge.preview}
                  busy={refPurge.busy}
                  error={refPurge.error}
                  result={refPurge.result}
                  onConfirm={() => void confirmRefPurge()}
                  onClose={() => setRefPurge(null)}
                />
              )}
              {refTrashOpen && (
                <ReferenceTrashDialog
                  prodId={prod.meta.id}
                  listing={refTrash}
                  busyId={refTrashBusy}
                  error={refTrashErr}
                  onRestore={(itemId) => void restoreRefFromTrash(itemId)}
                  onEmpty={(itemIds) => void emptyRefTrash(itemIds)}
                  onClose={() => setRefTrashOpen(false)}
                />
              )}
            </DesignSection>

            {refGen && (
              <RefGenModal
                prodId={prod.meta.id}
                models={imageReferenceModels}
                editModels={imageEditModels}
                categories={prod.referenceCategories ?? []}
                references={prod.references ?? []}
                promptRefs={allPromptRefs(prod)}
                defaultCategoryId={refGen.categoryId}
                initialRefId={refGen.refId}
                productionQuality={prod.openArt?.quality}
                onClose={() => setRefGen(null)}
                onSubmit={runRefGen}
              />
            )}

            {visibleLog.length > 0 && <ProdLog lines={visibleLog} onRetry720p={(action) => void retryWith720p(action)} />}
            <label className="prod-frame-zoom">Panel width <input type="range" min={720} max={3200} step={20} value={designPanelWidth} aria-label="Panel width" onChange={(e) => setDesignPanelWidth(Number(e.target.value))} /></label>
          </section>
        )}

        {prod.currentStep === 3 && (
          <section className="prod-panel prod-storyboard-panel">
            <div className="prod-storyboard-head">
              <h3>Storyboard<HelpTip text={`One frame per shot — the master style and character keys from Design are baked into every prompt. Frames are saved to ${prod.assets.boardsDir}/ in the production folder.`} label="Storyboard" /></h3>
              <div className="prod-magic-controls">
                <button
                  className={"prod-btn prod-magic-btn" + (prod.magicEnabled ? " active" : "")}
                  disabled={magicBusy || !shotCount}
                  onClick={toggleMagic}
                  title={prod.magicEnabled ? "Disable Magic Prompt — restore original prompts" : "Enable Magic Prompt — AI generates content-only prompts for all shots"}
                >
                  {magicBusy ? "…" : prod.magicEnabled ? <><MagicIcon size={13} /> Magic On</> : <><MagicIcon size={13} /> Magic Prompt</>}
                </button>
                {prod.magicBible && (
                  <button
                    className="prod-btn prod-magic-refresh"
                    disabled={magicBusy}
                    onClick={() => setCastReviewOpen(true)}
                    title="Review who/what depicts each character, environment, and prop before prompts are written"
                  >
                    Cast &amp; sets{magicCastReviewCount(prod) ? ` · ${magicCastReviewCount(prod)} to review` : ""}
                  </button>
                )}
                {prod.magicEnabled && (
                  <button
                    className="prod-btn prod-magic-refresh"
                    disabled={magicBusy}
                    onClick={startCastReview}
                    title="Re-read the script, review Cast & sets, then regenerate all Magic Prompts"
                  >
                    <RegenerateIcon size={13} /> Regenerate all magic prompts
                  </button>
                )}
              </div>
            </div>
            {(mediaOk === true || mediaOk === false) && (
              <p className="hint">
                {mediaOk === true && `In-app generation uses the connected ${mediaProviderName}${mediaProviderId.endsWith("-cli") ? " CLI" : " MCP server"}.`}
                {mediaOk === false && (
                  <>{mediaProviderName}{mediaProviderId.endsWith("-cli") ? " CLI isn't set up" : " MCP isn't connected"}, so use <strong>Export prompts</strong> to generate frames externally.</>
                )}
              </p>
            )}
            {castReviewOpen && prod.magicBible && (
              <MagicCastReview
                prod={prod}
                busy={castBusy}
                onMap={(entityName, refIds) => decideCast(entityName, refIds, false, false, false)}
                onConfirm={(entityName, refIds) => decideCast(entityName, refIds, false, false, true)}
                onTextOnly={(entityName) => decideCast(entityName, [], true, false, false)}
                onCreateInSuite={createCastInSuite}
                onClose={() => setCastReviewOpen(false)}
                onWrite={() => { setCastReviewOpen(false); regenMagic(); }}
              />
            )}
            <div className="prod-boards-controls">
              <div className="prod-boards-config-row">
                  <label className="prod-openart-label">Model
                    <span className="prod-boards-model-cost">
                      <GenerationCostSuffix req={boardCostReq} />
                    </span>
                    <select
                      className="prod-openart-select"
                      value={boardModelValue}
                      onChange={(e) => {
                        saveField({ openArt: { model: e.target.value, resolution: prod.openArt?.resolution ?? "1k", ...(prod.openArt?.quality ? { quality: prod.openArt.quality } : {}), ...(prod.openArt?.params ? { params: prod.openArt.params } : {}) } });
                        rememberMediaDefault("image", { model: e.target.value, resolution: prod.openArt?.resolution ?? "1k" });
                      }}
                      title="Model for in-app generation"
                      disabled={boardModelOptions.length === 0}
                    >
                      {boardModelOptions.map((m) => (
                        <option key={m.id} value={m.id} title={m.description}>{m.displayName}</option>
                      ))}
                    </select>
                  </label>
                  <label className="prod-openart-label">Resolution
                    <ImageResolutionSelect
                      schema={boardSchema}
                      value={prod.openArt?.resolution ?? "1k"}
                      onChange={(r) => {
                        if (!r) return;
                        saveField({ openArt: { model: boardModelValue, resolution: r, ...(prod.openArt?.quality ? { quality: prod.openArt.quality } : {}), ...(prod.openArt?.params ? { params: prod.openArt.params } : {}) } });
                        rememberMediaDefault("image", { resolution: r });
                      }}
                      title="Output resolution for image generation"
                    />
                  </label>
                  {boardQualities !== null && boardQualities.length > 0 && (
                    <label className="prod-openart-label">Quality
                      <select
                        className="prod-openart-select"
                        value={boardQualities.includes(prod.openArt?.quality ?? "") ? (prod.openArt?.quality as string) : ""}
                        onChange={(e) => {
                          const quality = e.target.value || undefined;
                          saveField({ openArt: { model: boardModelValue, resolution: prod.openArt?.resolution ?? "1k", ...(quality ? { quality } : {}), ...(prod.openArt?.params ? { params: prod.openArt.params } : {}) } });
                        }}
                        title="Quality tier for this image model (from its live catalog options)"
                      >
                        <option value="">Default</option>
                        {boardQualities.map((q) => (
                          <option key={q} value={q}>{q}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <ModelOptionsForm
                    schema={boardSchema}
                    value={(prod.openArt?.params ?? {}) as ModelOptionValues}
                    exclude={["resolution", "quality"]}
                    persistKey="cascade.modelOptions.advanced.board"
                    render="exposed"
                    onChange={setBoardParams}
                  />
                  <div className="prod-boards-advanced">
                    <ModelOptionsForm
                      schema={boardSchema}
                      value={(prod.openArt?.params ?? {}) as ModelOptionValues}
                      exclude={["resolution", "quality"]}
                      persistKey="cascade.modelOptions.advanced.board"
                      render="advanced"
                      onChange={setBoardParams}
                    />
                  </div>
                </div>
              <div className="prod-boards-actions">
                <button className="primary" disabled={boardsBusy || importBusy || !shotCount} onClick={() => void genBoards()}>
                  {boardsBusy ? "Generating…" : boardsDone ? "Generate missing frames" : "Generate Storyboard"}
                </button>
                <button disabled={boardsBusy || importBusy || !shotCount} onClick={() => setShowBoardText((v) => !v)} title="Show or hide the Audio/Visual direction boxes under each frame">
                  {showBoardText ? "Hide direction" : "Show direction"}
                </button>
                <span className="prod-boards-sep" />
                <button disabled={boardsBusy || importBusy || !shotCount} onClick={() => void exportPrompts()} title={`Write every shot's prompt to ${prod.assets.boardsDir}/prompts.md`}>
                  Export prompts
                </button>
                <button disabled={boardsBusy || importBusy || !shotCount} onClick={() => setPdfOpen(true)} title="Export the storyboard (frames + Audio/Visual) to a landscape PDF">
                  Export storyboard PDF
                </button>
                <button disabled={boardsBusy || importBusy || styleFramePdfBusy || !seqSelection.size} onClick={() => void exportStyleFrames()} title="Export only the selected panels as a style-frame deck (one frame per page, storyboard order). Select panels with Shift+click (range) or Ctrl+click (add/remove)">
                  {styleFramePdfBusy ? "Exporting…" : `Export style frames${seqSelection.size ? ` (${seqSelection.size})` : ""}`}
                </button>
                <span className="prod-boards-sep" />
                <button disabled={boardsBusy || importBusy || !shotCount} onClick={() => void refreshBoardLinks()} title="Find the files of takes that were moved or renamed and link them again. No take is added and no selection changes; a file that cannot be found is marked missing.">
                  Refresh Storyboard Images
                </button>
                <button disabled={boardsBusy || importBusy || !shotCount} onClick={() => void repairBoardLinks()} title="Scan for shots whose board folders no longer match their numbers and relink them from the node graph (asks first, deletes nothing)">
                  Repair Frame Links
                </button>
                <button disabled={fetchGenerationsBusy || boardsBusy || importBusy || !shotCount} onClick={() => void fetchGenerations()} title="Ask the providers about every generation of this production that is still rendering, pictures and videos, and bring in what is ready. Each result joins the node that asked for it. Also applies clips that finished downloading without landing on their shot.">
                  {fetchGenerationsBusy ? "Fetching generations…" : fetchableCount > 0 ? `Fetch generations (${fetchableCount})` : "Fetch generations"}
                </button>
                <span className="hint">{boardsDone}/{shotCount} shots have frames</span>
              </div>
            </div>
            {err && <ErrorNotice message={err} onClear={() => setErr(null)} overCanvas={!!(graphShotId || seqCanvasId)} />}
            {refWarning && <div className="hint" role="status">⚠ {refWarning}</div>}
            {shotCount > 0 && (
              <div ref={frameZoomPanelRef} className="prod-storyboard-layout" style={{ "--frame-min-width": `${frameZoom}px` } as React.CSSProperties}>
              <div
                className="prod-boards-grid"
                ref={boardsGridRef}
                onDragOver={(e) => {
                  if (boardDragRef.current && e.dataTransfer.types.includes("application/x-cascade-shot-order")) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                  }
                }}
                onDrop={(e) => {
                  if (!boardDragRef.current) return;
                  if (!e.dataTransfer.types.includes("application/x-cascade-shot-order")) return;
                  // Dropped on grid background = move to end
                  const src = boardDragRef.current;
                  const flat = prod.scenes.flatMap((sc) => sc.shots);
                  const last = flat[flat.length - 1];
                  if (src && last && src !== last.id) {
                    e.preventDefault();
                    reorderShot(src, null);
                  }
                  setBoardDropTarget(null);
                  setBoardDragId(null);
                  boardDragRef.current = null;
                }}
              >
                {prod.scenes.flatMap((sc) => sc.shots.map((shot) => ({ sc, shot }))).map(({ shot }) => (
                  <BoardCard
                    key={shot.id}
                    prod={prod}
                    shot={shot}
                    bust={boardBustFor(shot.id)}
                    regenerating={regenIds.has(shot.id) || (regenQueued[shot.id] ?? 0) > 0 || editBusyIds.includes(shot.id) || nodeImageBusyAll.has(shot.id) || nodeEditBusyAll.has(shot.id)}
                    regenQueued={regenQueued[shot.id] ?? 0}
                    videoBusy={videoBusyIds.includes(shot.id) || nodeVideoBusyShots.has(shot.id) || tweenBusyAll[shot.id] !== undefined || tweenStitchingAll.has(shot.id)}
                    pending={generationMarks(shot.id).image}
                    rechecking={recheckIds.has(shot.id)}
                    videoPending={generationMarks(shot.id).video}
                    videoRendering={generationMarks(shot.id).videoWaiting}
                    videoRechecking={videoRecheckIds.has(shot.id)}
                    arrivedTakes={generationMarks(shot.id).arrived.length}
                    onRegenerate={boardActions.onRegenerate}
                    onRecheck={boardActions.onRecheck}
                    onRecheckVideo={boardActions.onRecheckVideo}
                    onClearPending={boardActions.onClearPending}
                    onAcknowledgeArrived={boardActions.onAcknowledgeArrived}
                    onImport={boardActions.onImport}
                    onOpenGraph={boardActions.onOpenGraph}
                    onEdit={boardActions.onEdit}
                    onVideo={boardActions.onVideo}
                    onTextChange={boardActions.onTextChange}
                    showScript={showBoardText}
                    onPromptFocus={boardActions.onPromptFocus}
                    onFrameSelect={boardActions.onFrameSelect}
                    inRange={seqSelection.has(shot.id) && (seqSelection.size >= 2 || promptShotId !== shot.id)}
                    seqSlot={seqMemberIds.has(shot.id) || (showCreateStrip && seqSelection.has(shot.id))}
                    selected={promptShotId === shot.id}
                    onDropFrame={boardActions.onDropFrame}
                    onDropFiles={boardActions.onDropFiles}
                    onPromoteHistory={boardActions.onPromoteHistory}
                    onDeleteGeneration={boardActions.onDeleteGeneration}
                    onSaveAsReference={boardActions.onSaveAsReference}
                    onVideoStillSaved={boardActions.onVideoStillSaved}
                    draggable
                    isDragging={boardDragId === shot.id}
                    isReorderTarget={boardDropTarget === shot.id}
                    onReorderDragStart={boardActions.onReorderDragStart}
                    onReorderDragOver={boardActions.onReorderDragOver}
                    onReorderDragEnd={boardActions.onReorderDragEnd}
                    onReorderDrop={boardActions.onReorderDrop}
                    onInsertAfter={boardActions.onInsertAfter}
                    onDelete={boardActions.onDelete}
                    onToggleDisabled={boardActions.onToggleDisabled}
                    onSetColorTag={boardActions.onSetColorTag}
                    zoomOpen={boardZoomId === shot.id}
                    onZoomChange={boardActions.onZoomChange}
                    onZoomNavigate={boardActions.onZoomNavigate}
                  />
                ))}
                <button
                  className="prod-board-add"
                  title="Add a blank shot at the end"
                  onClick={appendBlankShot}
                ><PlusIcon size={16} /></button>
                {boardDragId && (
                  <div
                    className={"prod-board prod-board-end-zone" + (boardDropTarget === "__end__" ? " drop-target" : "")}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes("application/x-cascade-shot-order")) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (boardDropTarget !== "__end__") setBoardDropTarget("__end__");
                      }
                    }}
                    onDragLeave={(e) => {
                      const rt = e.relatedTarget as HTMLElement | null;
                      if (rt && e.currentTarget.contains(rt)) return;
                      if (boardDropTarget === "__end__") setBoardDropTarget(null);
                    }}
                    onDrop={(e) => {
                      if (!e.dataTransfer.types.includes("application/x-cascade-shot-order")) return;
                      e.preventDefault();
                      const src = boardDragRef.current;
                      setBoardDropTarget(null);
                      setBoardDragId(null);
                      boardDragRef.current = null;
                      if (!src) return;
                      const flat = prod.scenes.flatMap((sc) => sc.shots);
                      const last = flat[flat.length - 1];
                      if (src === last?.id) return;
                      reorderShot(src, null);
                    }}
                  >
                    <span className="prod-board-end-label">Drop at end</span>
                  </div>
                )}
                <SequenceBarLayer gridRef={boardsGridRef} targets={seqBarTargets} />
              </div>
              <PromptSidePanel
                key={promptShotId ?? "none"}
                shotNumber={focusedShot?.number}
                value={liveFocusedPrompt}
                includeBrand={focusedShot?.includeBrandIdentity === true}
                styles={prod.styles ?? []}
                styleValue={focusedShot ? shotStyleSelectValue(focusedShot, prod) : ""}
                references={promptShotId ? promptRefsForShot(prod, promptShotId) : []}
                onChange={(value) => { setPromptForShot(promptShotId, value); if (promptShotId) { promptCacheRef.current[promptShotId] = value; void saveShotPrompt(promptShotId, value); } }}
                onBlur={() => endPromptGesture(promptShotId)}
                onToggleBrand={(include) => { if (promptShotId) void setBrandForShot(promptShotId, include); }}
                onStyleChange={(style) => { if (promptShotId) void updateShotStyle(promptShotId, style); }}
                  onSubmit={() => { if (promptShotId) void regenBoard(promptShotId); }}
                  submitting={!!promptShotId && (regenIds.has(promptShotId) || (regenQueued[promptShotId] ?? 0) > 0)}
                  queued={promptShotId ? regenQueued[promptShotId] ?? 0 : 0}
                  submitSuffix={<GenerationCostSuffix req={boardCostReq} />}
                  onOpenGraph={() => { if (promptShotId) setGraphShotId(promptShotId); }}
                  onOpenSuite={() => {
                    if (!promptShotId) return;
                    const shot = prod.scenes.flatMap((s) => s.shots).find((s) => s.id === promptShotId);
                    openImageSuite(prod.meta.id, { mode: "generate", prompt: liveFocusedPrompt, ...(shot?.refIds?.length ? { refIds: shot.refIds } : {}), ...(shot ? { styleId: shotStyleSelectValue(shot, prod) || undefined } : {}) });
                  }}
                  magicActive={!!prod.magicEnabled}
                  onRegenMagic={promptShotId ? () => regenMagicPrompt(promptShotId) : undefined}
                  magicBusy={magicBusy}
              />
              {visibleLog.length > 0 && (
                <div className="prod-storyboard-log">
                  <ProdLog lines={visibleLog} onRetry720p={(action) => void retryWith720p(action)} />
                </div>
              )}
              </div>
            )}
            {shotCount > 0 && <label className="prod-frame-zoom">Frame size <input type="range" min={180} max={440} step={10} value={frameZoom} onChange={(e) => setFrameZoom(Number(e.target.value))} /></label>}
            {shotCount === 0 && visibleLog.length > 0 && <ProdLog lines={visibleLog} onRetry720p={(action) => void retryWith720p(action)} />}
            {graphShotId && (() => {
              const gs = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === graphShotId);
              return gs ? (
                <NodeGraphModal
                  key={graphShotId}
                  prod={prod}
                  shot={gs}
                  bust={boardBustFor(gs.id)}
                  prompt={liveFocusedPrompt}
                  references={promptRefsForShot(prod, graphShotId)}
                  styles={prod.styles ?? []}
                  styleValue={shotStyleSelectValue(gs, prod)}
                  includeBrand={gs.includeBrandIdentity === true}
                  magicActive={!!prod.magicEnabled}
                  magicBusy={magicBusy}
                  onToggleMagic={toggleMagic}
                  onRegenMagicShot={graphShotId ? () => regenMagicPrompt(graphShotId) : undefined}
                  initialLayout={gs.graphLayout}
                  onPromptChange={(value) => { setPromptForShot(graphShotId, value); if (graphShotId) { promptCacheRef.current[graphShotId] = value; void saveShotPrompt(graphShotId, value); } }}
                  onStyleChange={(style) => setGraphStyle(graphShotId!, style)}
                  onToggleBrand={(include) => { if (graphShotId) void setBrandForShot(graphShotId, include); }}
                  onDropFile={(file) => graphShotId ? addFileReference(graphShotId, file) : Promise.resolve(null)}
                  onPasteFiles={(files) => graphShotId ? addPastedReferences(graphShotId, files) : Promise.resolve([])}
                  onStyleDetached={() => { if (graphShotId) detachGraphStyle(graphShotId); }}
                  imageModels={imageModels}
                  videoModels={videoModels}
                  endFrameModelIds={endFrameModelIds}
                  upscaleUnavailable={upscaleUnavailable}
                  videoEditUnavailable={videoEditUnavailable} genjutsuUnavailable={genjutsuUnavailable}
                  defaultImageModel={prod.openArt?.model ?? imageModels[0]?.id ?? ""}
                  defaultImageResolution={prod.openArt?.resolution ?? "1k"}
                  onRunImageGen={(model, resolution, params) => graphShotId ? runImageGenNode(graphShotId, model, resolution, params) : Promise.resolve()}
                  onRunVideoGen={(nodeId, model, resolution, durationSec, params) => graphShotId ? runVideoGenNode(graphShotId, nodeId, model, resolution, durationSec, params) : Promise.resolve()}
                  onRunEditGen={(nodeId, model, resolution, params) => graphShotId ? runEditGenNode(graphShotId, nodeId, model, resolution, params) : Promise.resolve()}
                  onRunEditVideo={(nodeId, model, resolution, durationSec, editPrompt, params) => graphShotId ? runEditVideoNode(graphShotId, nodeId, model, resolution, durationSec, editPrompt, params) : Promise.resolve()}
                  onRunCameraGrid={(opts) => graphShotId ? runCameraGridGen(graphShotId, opts) : Promise.resolve()}
                  onImportCameraGridImage={(source) => graphShotId ? importCameraGridImage(graphShotId, source) : Promise.resolve(null)}
                  onExportCameraGrid={(req) => exportCameraGrid(req)}
                  onRunUpscale={(model, resolution, params) => graphShotId ? runUpscaleGen(graphShotId, model, resolution, params) : Promise.resolve()}
                  onPipeUpscaleToOutput={() => { if (graphShotId) pipeUpscaleToOutput(graphShotId); }}
                  onRunTweenBlock={(blockId, durationSec, model, params) => graphShotId ? runTweenBlock(graphShotId, blockId, durationSec, model, params) : Promise.resolve()}
                  onStitchTween={() => graphShotId ? stitchTweenShot(graphShotId) : Promise.resolve()}
                  onUnstitchTween={() => graphShotId ? unstitchTweenShot(graphShotId) : Promise.resolve()}
                  generations={generations}
                  onFetchRows={fetchGenerationRows}
                  onStopRow={stopGenerationRow}
                  onAcknowledgeRows={acknowledgeGenerationRows}
                  onAddLostGeneration={graphShotId ? (job, target) => addLostGeneration(graphShotId, job, target) : undefined}
                  imageGenBusy={graphShotId ? nodeImageBusyAll.has(graphShotId) : false}
                  cameraGridBusy={graphShotId ? (remoteBusy?.cameraGrid ?? []).includes(graphShotId) : false}
                  upscaleBusy={graphShotId ? (remoteBusy?.upscale ?? []).includes(graphShotId) : false}
                  videoBusyNodeIds={graphShotId ? (gs.graphVideoNodes ?? []).filter((n) => nodeVideoBusyAll.has(`${graphShotId}:${n.id}`)).map((n) => n.id) : []}
                  editVideoBusyNodeIds={graphShotId ? (gs.graphVideoNodes ?? []).filter((n) => isVideoEditFamilyMode(n.mode) && nodeEditVideoBusyAll.has(`${graphShotId}:${n.id}`)).map((n) => n.id) : []}
                  editBusyNodeIds={graphShotId ? (gs.graphEditNodes ?? []).filter((n) => nodeEditBusyAll.has(`${graphShotId}:${n.id}`)).map((n) => n.id) : []}
                  busyTweenBlock={graphShotId ? tweenBusyAll[graphShotId] ?? null : null}
                  tweenStitching={graphShotId ? tweenStitchingAll.has(graphShotId) : false}
                  onSelectGraphGen={(kind, index, nodeId) => { if (graphShotId) selectGraphGen(graphShotId, kind, index, nodeId); }}
                  onCycleGraphGen={(kind, dir, nodeId) => { if (graphShotId) cycleGraphGen(graphShotId, kind, dir, nodeId); }}
          onDeleteGeneration={(rel) => (graphShotId ? deleteGeneration(graphShotId, rel) : undefined)}
                  onAddToAnimatic={(rel) => (graphShotId ? addTakeToAnimaticFromGraph(graphShotId, rel) : undefined)}
                  onSaveAsReference={(rel) => { if (graphShotId) saveAsReference(graphShotId, rel); }}
                  onSaveGenerationAsReference={(rel, name) => graphShotId ? saveGenerationAsReferenceRef(graphShotId, rel, name) : Promise.resolve(null)}
                  onVideoStillSaved={(next) => { applySnapshot(next); void refreshList(); }}
                  onEditNodePrompt={(nodeId, text) => { if (graphShotId) setEditNodePrompt(graphShotId, nodeId, text); }}
                  onRenameRef={(id, name) => updateRef(id, name)}
                  onWaveformColorRef={(id, colorId) => setRefWaveformColor(id, colorId)}
                  onGraphField={(patch, meta) => { if (graphShotId) saveGraphShotFields(graphShotId, patch, meta); }}
                  onDocUndo={doDocUndo}
                  onDocRedo={doDocRedo}
                  canUndo={histState.canUndo}
                  canRedo={histState.canRedo}
                  historyRestoreTick={historyRestoreTick}
                  onPipeImageToVideo={(nodeId) => { if (graphShotId) pipeImageToVideo(graphShotId, nodeId); }}
                  onPipeEditToVideo={(nodeId, sourceNodeId) => { if (graphShotId) pipeEditToVideo(graphShotId, nodeId, sourceNodeId); }}
                  onPipeRefToVideo={(nodeId, refId) => { if (graphShotId) pipeRefToVideo(graphShotId, nodeId, refId); }}
                  onPipeImageToOutput={() => { if (graphShotId) pipeImageToOutput(graphShotId); }}
                  onPipeVideoToOutput={(nodeId) => { if (graphShotId) pipeVideoToOutput(graphShotId, nodeId); }}
                  onPipeTweenToOutput={() => { if (graphShotId) pipeTweenToOutput(graphShotId); }}
                  onPipeEditToOutput={(nodeId) => { if (graphShotId) pipeEditToOutput(graphShotId, nodeId); }}
                  onPipeRefToOutput={(refId) => { if (graphShotId) void pipeRefToOutput(graphShotId, refId); }}
                  onTweenRefs={(refIds) => { if (graphShotId) setTweenRefs(graphShotId, refIds); }}
                  onUnpipeImageGen={() => { if (graphShotId) unpipeImageGen(graphShotId); }}
                  onUnpipeImageToVideo={(nodeId) => { if (graphShotId) unpipeImageToVideo(graphShotId, nodeId); }}
                  onUnpipeVideoGen={() => { if (graphShotId) unpipeVideoGen(graphShotId); }}
                  onUnpipeTweenGen={() => { if (graphShotId) unpipeTweenGen(graphShotId); }}
                  onUnpipeEditGen={(nodeId) => { if (graphShotId) unpipeEditGen(graphShotId, nodeId); }}
                  onUnpipeOutput={() => { if (graphShotId) unpipeOutput(graphShotId); }}
                   onSaveLayout={(layout, meta) => { if (graphShotId) saveGraphLayout(graphShotId, layout, meta); }}
                   readOnly={!detached && detachedWindow?.open === true && detachedWindow.target === "graph"}
                   onDetach={detached ? undefined : detachGraph}
                   onClose={() => { if (detached) { void window.cascade.closeDetachedCanvas(); } else { setGraphShotId(null); } }}
                 />
              ) : null;
            })()}
            {seqCanvasId && (() => {
              const seq = (prod.shotSequences ?? []).find((s) => s.id === seqCanvasId);
              return seq ? (
                <SequenceGraphModal
                  key={seqCanvasId}
                  prod={prod}
                  seq={seq}
                  imageModels={imageModels}
                  videoModels={videoModels}
                  endFrameModelIds={endFrameModelIds}
                  videoEditUnavailable={videoEditUnavailable}
                  busyNodeIds={(seq.graph?.graphVideoNodes ?? [{ id: "vid0", prompt: "" }]).map((n) => n.id).filter((id) => seqBusyAll.has(`${seq.id}:${id}`))}
                  readOnly={!detached && detachedWindow?.open === true && detachedWindow.target === "sequence"}
                  framePromptFor={(shotId) => window.cascade.getBoardPrompt(prod.meta.id, shotId).then((t) => t ?? "")}
                  onClose={() => { setSeqCanvasId(null); }}
                  onGraphField={(patch, meta) => updateSequenceGraph(seqCanvasId, patch, meta)}
                  onDocUndo={doDocUndo}
                  onDocRedo={doDocRedo}
                  canUndo={histState.canUndo}
                  canRedo={histState.canRedo}
                  historyRestoreTick={historyRestoreTick}
                  onGenerate={(opts) => runSequenceVideoGen(seqCanvasId, opts)}
                  onGenerateEditVideo={(opts) => runSequenceEditVideoGen(seqCanvasId, opts)}
                  onDropFile={(file) => addFileReference(seq.shotIds[0] ?? seq.id, file)}
                  onPasteFiles={(files) => addPastedReferences(seq.shotIds[0] ?? seq.id, files)}
                  onRenameRef={(refId, name) => updateRef(refId, name)}
                  onWaveformColorRef={(refId, colorId) => setRefWaveformColor(refId, colorId)}
                  onSaveGenerationAsReference={(rel) => saveSequenceGenerationAsReference(seqCanvasId, rel)}
                  onVideoStillSaved={(next) => { applySnapshot(next); void refreshList(); }}
                  onDeleteGeneration={(rel) => deleteSequenceTake(seqCanvasId, rel)}
                  generations={generations}
                  onFetchRows={fetchGenerationRows}
                  onStopRow={stopGenerationRow}
                  onAcknowledgeRows={acknowledgeGenerationRows}
                  onDetach={detached ? undefined : detachSequence}
                />
              ) : null;
            })()}
            {editShotId && (() => {
              const es = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === editShotId);
              return es ? (
                <EditBoardModal
                  shotNumber={es.number}
                  models={imageEditModels}
                  savedModel={es.graphEditNodes?.find((n) => n.id === (es.graphOutputSource === "editgen" ? es.graphOutputEditNodeId : undefined))?.model}
                  savedResolution={es.graphEditNodes?.find((n) => n.id === (es.graphOutputSource === "editgen" ? es.graphOutputEditNodeId : undefined))?.resolution}
                  productionQuality={prod.openArt?.quality}
                  onSavedModelChange={(m) => {
                    if (es.graphOutputSource === "editgen" && es.graphOutputEditNodeId) {
                      saveGraphShotFields(es.id, {
                        graphEditNodes: (es.graphEditNodes ?? []).map((n) => (n.id === es.graphOutputEditNodeId ? { ...n, model: m } : n)),
                      });
                    }
                  }}
                  prompt={es.graphEditPrompt ?? ""}
                  onPromptChange={(text) => saveGraphShotFields(es.id, { graphEditPrompt: text })}
                  onSubmit={(model, prompt, params, resolution) => {
                    const id = editShotId;
                    setEditShotId(null); // close immediately; edit runs in background
                    if (id) void runBoardEdit(id, model, prompt, params, resolution);
                  }}
                  onClose={() => setEditShotId(null)}
                />
              ) : null;
            })()}
            {videoShotId && (() => {
              const vs = prod.scenes.flatMap((sc) => sc.shots).find((s) => s.id === videoShotId);
              return vs ? (
                <VideoGenModal
                  shot={vs}
                  prod={prod}
                  models={videoModalModels}
                  prompt={classicVideoPrompt(vs)}
                  onShotField={(patch) => saveGraphShotFields(vs.id, patch)}
                  onPromptChange={(text) => saveClassicVideoPrompt(vs.id, text)}
                  onClose={() => setVideoShotId(null)}
                  onSubmit={(opts) => {
                    const id = videoShotId;
                    setVideoShotId(null); // close immediately; generation runs in background
                    if (id) void runVideoGen(id, opts);
                  }}
                />
              ) : null;
            })()}
            {pdfOpen && (
              <StoryboardPdfModal
                prod={prod}
                onClose={() => setPdfOpen(false)}
                onDone={(next) => setProd(next)}
              />
            )}
            <OutdatedSection prod={prod} onMutate={apply} />
          </section>
        )}

        {prod.currentStep === 4 && (
          <section className="prod-panel prod-storyboard-panel">
            <h3>Animatic<HelpTip text={`Edit the multi-track timeline under the preview. All audio — voiceover, music, sound effects — lives as clips on audio tracks; use Import audio in the editor toolbar to add files. Shot timings from the earlier steps only seed the timeline — preview, render, and exports all read the timeline itself. The plan is written to ${prod.assets.outDir}/animatic.md.`} label="Animatic" /></h3>

            {err && <ErrorNotice message={err} onClear={() => setErr(null)} />}

            {shotCount > 0 && (
              <>
                <section className="prod-animatic">
                  <header className="prod-animatic-head">
                    <label className="prod-label">Timeline<HelpTip text="The preview plays this timeline; the editor below shares its playhead." label="Timeline" /></label>
                    <div className="prod-animatic-controls">
                      {animaticProd && <span className="hint">Total runtime ≈ {formatRuntime(timelineTotalSec(animaticProd.timeline))}</span>}
                    </div>
                  </header>
                  {animaticProd && timelineOverride && (
                    <TimelineSection
                      key={prod.meta.id}
                      prodId={prod.meta.id}
                      production={animaticProd}
                      timelineOverride={timelineOverride}
                      onImportAudio={importTimelineAudioFile}
                      proxyBySrc={proxyBySrc}
                      onTimelineChange={(timeline, meta) => saveField({ timeline }, meta)}
                      onDocUndo={doDocUndo}
                      onDocRedo={doDocRedo}
                      canUndo={histState.canUndo}
                      canRedo={histState.canRedo}
                      onGenerateProxies={async (rels) => {
                        await window.cascade.generateProxies(prod.meta.id, rels);
                        await refreshProxies(prod.meta.id);
                      }}
                      onSaveAsReference={(shotId, rel) => saveAsReference(shotId, rel)}
                    />
                  )}
                </section>

                {visibleLog.length > 0 && <ProdLog lines={visibleLog} onRetry720p={(action) => void retryWith720p(action)} />}
              </>
            )}
          </section>
        )}

        {prod.currentStep === 5 && (
          <AssemblyPanel prod={prod} onApply={apply} log={visibleLog} />
        )}
          </>
        )}
        {/* Mograph Suite and 3D Suite stay mounted (hidden) once opened, so a
            visit to a page keeps their undo, playhead and running request. */}
        {(detached ? detached.target === "mograph" : mountedSuites.includes("mograph")) && (
          <div className="prod-suite-host" hidden={panel !== "mograph"} style={panel !== "mograph" ? { display: "none" } : undefined}>
            {mographAway ? (
              <div className="prod-suite-away" data-testid="mograph-away">
                <p className="prod-suite-away-title">Mograph Suite is open in its own window.</p>
                <p className="hint">Work on your videos there. Everything else in this production stays here.</p>
                <div className="prod-suite-away-actions">
                  <button className="prod-btn primary" onClick={() => popOutMograph(detachedWindow?.mograph ?? null)} data-testid="mograph-away-show">Show its window</button>
                  <button className="prod-btn" onClick={putBackMograph} data-testid="mograph-away-back">Bring it back here</button>
                </div>
              </div>
            ) : (
              <MographWorkspace
                productionId={prod.meta.id}
                active={active && panel === "mograph"}
                model={model}
                references={suiteRefs}
                categories={prod.referenceCategories}
                brand={suiteBrand}
                shots={suiteShots}
                show={detached ? detached.mograph ?? null : mographShow}
                onUndo={onPanelUndo}
                onPopOut={detached ? undefined : (videoId) => popOutMograph(videoId ? { videoId, tab: "chat" } : null)}
                onPutBack={detached ? putBackMograph : undefined}
              />
            )}
          </div>
        )}
        {!detached && mountedSuites.includes("model3d") && (
          <div className="prod-suite-host" hidden={panel !== "model3d"} style={panel !== "model3d" ? { display: "none" } : undefined}>
            <Model3dWorkspace productionId={prod.meta.id} active={active && panel === "model3d"} model={model} canSee={canSee} references={suiteRefs} categories={prod.referenceCategories} shots={suiteShots} onOpenSettings={onOpenSettings ?? (() => {})} />
          </div>
        )}
      </div>

      {visionWarnModel && (
        <div className="prod-edit-overlay" onClick={() => setVisionWarnModel(null)}>
          <div className="prod-edit-panel prod-vision-panel" onClick={(e) => e.stopPropagation()}>
            <div className="prod-edit-head">
              <span className="prod-edit-title">⚠ Vision-capable model needed</span>
              <button className="prod-btn" onClick={() => setVisionWarnModel(null)}><XIcon size={12} /></button>
            </div>
            <p className="prod-vision-text">
              The active model (<strong>{visionWarnModel}</strong>) can't see images. Switch to a
              vision-capable model in Settings, then try generating the style again.
            </p>
            <div className="prod-vision-actions">
              {onOpenSettings && (
                <button
                  className="prod-btn primary"
                  onClick={() => { setVisionWarnModel(null); onOpenSettings(); }}
                >
                  Open Settings
                </button>
              )}
              <button className="prod-btn" onClick={() => setVisionWarnModel(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </DraftProvider>
  );
}

/** Step 4: small thumbnail of a shot's primary frame for the animatic
 *  timeline. Fetched on demand as a data URL, like the Step 3 contact sheet.
 *  The IPC re-reads the file from disk and re-encodes a JPEG per call, so
 *  results are memoized by (prod, shot, artwork) — the strip and the preview
 *  pane both mount the same thumb, and every playhead change remounts these. */
