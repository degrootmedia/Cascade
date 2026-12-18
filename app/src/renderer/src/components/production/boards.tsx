import { memo, useEffect, useRef, useState } from "react";
import type { CliModelSchema, OpenArtModelChoice, Production, ProductionShot, ShotColorTag, VideoGenOptions, VideoModelOptions } from "../../../../shared/ipc.js";
import { ModelOptionsForm, pruneModelOptionValues, type ModelOptionValues } from "../ModelOptionsForm.js";
import { isImageModel, isVideoModel, shotHasContent, wiredGenChipNames } from "../../../../shared/ipc.js";
import { getMediaDefault } from "./media-defaults.js";
import { DurationField, snapDurationSec } from "./duration-field.js";
import { getPromptTemplate } from "./prompt-templates.js";
import { costAspect, isQuotableCostModel, useGenerationCost } from "./generation-cost.js";
import { CostValue, GenerationCostSuffix } from "./generation-cost-label.js";
import { seedModelOptionValues } from "./model-param-defaults.js";
import { afterFirstPaint, batchedBoardThumb } from "./board-thumbs.js";
import { useMediaRev } from "./media-rev.js";
import { boardFrameHistory } from "../../../../shared/board-frames.js";
import { findGeneration, frameOrigin } from "../../../../shared/generations.js";
import { confirmDestructive } from "../ConfirmDialog.js";
import { mediaEntryForId, mediaEntryForPath } from "../../../../shared/media-registry.js";
import { useExternalEditorLabel } from "../../use-external-editor-label.js";
import { MEDIA_MENU_LABELS } from "../../../../shared/menu-labels.js";
import { resolveShotDisplay } from "../../../../shared/selected-output.js";
import type { BoardSelectMode } from "../../../../shared/board-selection.js";
import { closestResolution, resolutionsForSchema } from "../resolution.js";
import { ImageResolutionSelect } from "./ImageResolutionSelect.js";
import { promptRefsForShot } from "./references.js";
import { ReferencePromptEditor } from "./prompt-panel.js";
import { REF_TAG_SURFACES } from "./ref-tag-menu.js";
import { cascadeMedia } from "./animatic.js";
import { AutoTextarea } from "../AutoTextarea.js";
import { DragHandleIcon, EditIcon, FilmStripIcon, ImportIcon, MagnifyIcon, NodesIcon, PlusIcon, RegenerateIcon } from "../icons.js";
import { openImageSuite } from "../../features/suite/suite-handoff.js";
import { MediaLightbox } from "../common/MediaLightbox.js";
import { useClampedMenuStyle } from "../menu-position.js";
import { ARRIVED_TITLE } from "./generation-rows.js";
import { DraftMark } from "./draft-ui.js";
import { resolutionLabel } from "../../../../shared/draft.js";
import { planVideoInputs } from "../../../../shared/video-inputs.js";
import { resolveRefByTagName } from "../../../../shared/ref-names.js";

function BoardCardInner({ prod, shot, bust, regenerating, regenQueued, videoBusy, pending, rechecking, videoPending, videoRendering = false, videoRechecking, arrivedTakes = 0, onAcknowledgeArrived, onRegenerate, onRecheck, onRecheckVideo, onClearPending, onImport, onOpenGraph, onEdit, onVideo, onTextChange, showScript, onPromptFocus, onFrameSelect, inRange, seqSlot, selected, onDropFrame, onDropFiles, onPromoteHistory, onDeleteGeneration, onSaveAsReference, onVideoStillSaved, draggable, onReorderDragStart, onReorderDrop, onReorderDragOver, onReorderDragEnd, isReorderTarget, isDragging, onInsertAfter, onDelete, onToggleDisabled, onSetColorTag, zoomOpen, onZoomChange, onZoomNavigate }: {
  prod: Production;
  shot: ProductionShot;
  bust: number;
  regenerating: boolean;
  /** Extra regen clicks queued behind the running one for this shot. */
  regenQueued?: number;
  videoBusy: boolean;
  /** A picture of this shot is still rendering at the provider and can be
   *  fetched (a row of the generation log whose wait ran out): show a
   *  pending badge + recheck. */
  pending?: boolean;
  /** A recheck is currently asking about the shot's pictures. */
  rechecking?: boolean;
  /** A video of this shot is still rendering at the provider and can be
   *  fetched: show a pending badge + fetch. */
  videoPending?: boolean;
  /** A video of this shot is rendering and its own job still waits for it:
   *  the card says so (there is nothing to fetch; the job lands it). */
  videoRendering?: boolean;
  /** A fetch is currently asking about the shot's videos. */
  videoRechecking?: boolean;
  /** How many results came in by a fetch and joined a node's takes without
   *  being selected (something newer was asked of that node since): the card
   *  shows a "new take" mark until it is clicked. */
  arrivedTakes?: number;
  /** The "new take" mark was clicked: the user has seen it. */
  onAcknowledgeArrived?: (shotId: string) => void;
  onRegenerate: (shotId: string) => void;
  /** Fetch every picture of the shot still rendering, each onto the node that asked. */
  onRecheck?: (shotId: string) => void;
  /** Fetch every video of the shot still rendering, each onto the node that asked. */
  onRecheckVideo?: (shotId: string) => void;
  /** Stop tracking the shot's pictures or videos still rendering (right-click
   *  escape hatch for a job stuck past recovery). The rows stay in the log
   *  as stopped; they cannot be fetched afterwards. */
  onClearPending?: (shotId: string, kind: "image" | "video") => void;
  onImport: (shotId: string) => void;
  /** Open the per-shot node graph for this frame (the Nodes button right of
   *  Import; the prompt side panel keeps its own Nodes button). Optional so
   *  embedders without a graph host simply don't render the button. */
  onOpenGraph?: (shotId: string) => void;
  /** Open the AI edit dialog for this frame. */
  onEdit: (shotId: string) => void;
  /** Open the video-generation modal for this frame. */
  onVideo: (shotId: string) => void;
  /** Persist the shot's Audio/Visual direction edited in the card's boxes. */
  onTextChange: (shotId: string, patch: { audio: string; visual: string }) => void;
  /** Whether the Audio/Visual direction boxes render under the frame. */
  showScript: boolean;
  onPromptFocus: (shotId: string, prompt: string) => void;
  /** Frame-click selection: "single" anchors (and clears) the storyboard
   *  selection, "range" extends it from the anchor (Shift-click), "toggle"
   *  adds/removes one panel (Ctrl/Cmd-click). Plain clicks still focus the
   *  prompt afterwards; modified clicks only select. */
  onFrameSelect?: (shotId: string, mode: BoardSelectMode) => void;
  /** This card is part of the current multi-selection (highlight). */
  inRange?: boolean;
  /** Room for the sequence bar under this card (animated bottom slot). */
  seqSlot?: boolean;
  selected: boolean;
  /** Attach a frame dragged from another card as a reference on this shot. */
  onDropFrame: (shotId: string, source: { prodId: string; shotId: string; number: number }) => void;
  /** Import an OS file dropped onto this panel as the shot's frame. */
  onDropFiles?: (shotId: string, files: FileList | File[]) => void;
  /** Select the browsed frame on its owning node and wire it to the output. */
  onPromoteHistory: (shotId: string, framePath: string) => void;
  /** Permanently delete the browsed history frame (only when it's a stored
   *  generation); confirmation + in-use blocking live in the workspace. */
  onDeleteGeneration?: (shotId: string, rel: string) => void;
  /** Copy the displayed frame/clip into the production as a new reference. */
  onSaveAsReference?: (shotId: string, rel: string) => void;
  /** A video lightbox's saved still comes back here (the workspace applies it). */
  onVideoStillSaved?: (next: Production) => void;
  draggable?: boolean;
  onReorderDragStart?: (shotId: string, e: React.DragEvent) => void;
  onReorderDrop?: (targetShotId: string, e: React.DragEvent) => void;
  onReorderDragOver?: (shotId: string) => void;
  onReorderDragEnd?: () => void;
  isReorderTarget?: boolean;
  isDragging?: boolean;
  /** Insert a blank shot in the gutter after this card (Step 3 hover "+"). */
  onInsertAfter?: (shotId: string) => void;
  /** Delete this shot (right-click menu). Confirmation is handled here when
   *  the shot has content; blank shots delete immediately. */
  onDelete?: (shotId: string) => void;
  /** Toggle whether this shot is excluded from the animatic (right-click menu). */
  onToggleDisabled?: (shotId: string) => void;
  /** Set or clear the frame's color tag (right-click menu). */
  onSetColorTag?: (shotId: string, tag: ShotColorTag | undefined) => void;
  /** The workspace owns the enlarged-frame lightbox: true when THIS card's
   *  frame is the one on screen, so left/right arrows can step the lightbox
   *  between shots (a card cannot know its neighbours). */
  zoomOpen?: boolean;
  /** Open this card's enlarged frame, or close it (`null`). */
  onZoomChange?: (shotId: string | null) => void;
  /** Step the enlarged frame to the neighbouring shot (dir -1 = previous). */
  onZoomNavigate?: (shotId: string, dir: -1 | 1) => void;
}) {
  const [img, setImg] = useState<string | null>(null);
  const [expandedImg, setExpandedImg] = useState<string | null>(null);
  const [expandedVideo, setExpandedVideo] = useState<string | null>(null);

  // The lightbox is workspace-owned (see the prop docs): this card only renders
  // it while `zoomOpen`, which lets the arrows hand it to a neighbouring card.
  const expanded = !!zoomOpen;
  // The prompt lives in the parent (focused-shot) fetch — every card firing
  // its own getBoardPrompt IPC at mount was N wasted round-trips per page
  // open, and the value was never even read (focusPrompt ignores it).
  // Shot direction edited on the card (Step 1's table edits the same fields).
  // Local drafts commit on blur (the script box's onBlur also fires when focus
  // moves straight from one field to the other, so the field being left
  // commits first). Incoming saves resync per field: a field adopts the new
  // value only while its draft still mirrors the previous saved value. A
  // diverged draft is a local edit and is never reset — gating resync on
  // focus instead would wipe the leaving field's draft in the focus gap of a
  // direct field-to-field switch, and the next commit would write that stale
  // draft over the save (same pattern as the Step 1 shot table).
  const [audio, setAudio] = useState(shot.audio);
  const [visual, setVisual] = useState(shot.visual);
  const lastSaved = useRef({ audio: shot.audio, visual: shot.visual });
  useEffect(() => {
    const prev = lastSaved.current;
    if (shot.audio !== prev.audio) setAudio((cur) => (cur === prev.audio ? shot.audio : cur));
    if (shot.visual !== prev.visual) setVisual((cur) => (cur === prev.visual ? shot.visual : cur));
    lastSaved.current = { audio: shot.audio, visual: shot.visual };
  }, [shot.audio, shot.visual]);
  function commitText() {
    if (audio !== shot.audio || visual !== shot.visual) onTextChange(shot.id, { audio, visual });
  }
  // Hover-preview video for the shot's generated clip (muted, looping). Falls
  // back to the still image if the clip can't be loaded.
  const boardVideoRef = useRef<HTMLVideoElement | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  // Browse the nodes' combined history by path, not a shifting array index.
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [histCache, setHistCache] = useState<Record<string, string>>({});
  const history = boardFrameHistory(shot);
  const histLen = history.length;
  const histIdx = historyPath && history.includes(historyPath) ? history.indexOf(historyPath) : null;
  const histPath = histIdx === null ? null : history[histIdx];
  // Thumbnails load icons-first through a narrow queue: each card waits for
  // first paint (so the icon <img>s committed in the same render win the
  // race to the screen) AND for the card to near the viewport, then takes
  // one of 4 queue slots — N cards no longer slam N parallel IPC resizes at
  // mount while icons are still decoding.
  // What this shot is showing — the shared display helper reads the pipe when
  // bound, the legacy mirrors otherwise. Every frame/clip read below goes
  // through it; no surface hand-reads the mirrors.
  const editorLabel = useExternalEditorLabel();
  const display = resolveShotDisplay(shot);
  const clipRel = display.media === "clip" ? display.path : undefined;
  const stillRel = display.media === "still" ? display.path : display.stillPath;
  // The still on screen: a browsed history frame, else the shot's own.
  const shownStillRel = histPath ?? stillRel;
  // The frame file can change on disk in place (external edit re-encoded, a
  // node Refresh): its media revision bumps, and the thumbnail fetch below
  // keys on it so the card refetches instead of holding the stale bitmap.
  const frameRev = useMediaRev(prod.meta.id, stillRel);
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    let live = true;
    setImg(null);
    setHistoryPath(null);
    setHistCache({});
    setVideoFailed(false);
    if (!display.path) return () => { live = false; };
    const load = () => {
      if (!live) return;
      void afterFirstPaint().then(() => {
        if (!live) return;
        // Perf 1.4: coalesced batch — N mounting cards collapse into one
        // boardThumbnails IPC per production instead of N round-trips.
        void batchedBoardThumb(prod.meta.id, shot.id)
          .then((d) => { if (live) setImg(d); })
          .catch(() => {});
      });
    };
    const el = cardRef.current;
    if (typeof IntersectionObserver === "function" && el) {
      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) { io.disconnect(); load(); }
        },
        // Start early so scrolling never shows a blank frame.
        { rootMargin: "600px" },
      );
      io.observe(el);
      return () => { live = false; io.disconnect(); };
    }
    load();
    return () => { live = false; };
  }, [prod.meta.id, shot.id, display.path, display.stillPath, bust, frameRev]);

  // Lazily load the history frame being viewed.
  useEffect(() => {
    if (histPath === null) return;
    let live = true;
    if (!histCache[histPath]) {
      window.cascade.boardThumbnail(prod.meta.id, shot.id, histPath)
        .then((d) => { if (live && d) setHistCache((c) => ({ ...c, [histPath]: d })); })
        .catch(() => {});
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [histPath, prod.meta.id, shot.id]);

  const shownImg = histPath === null ? img : histCache[histPath] ?? null;

  // Resolve the enlarged media whenever this card's lightbox opens — or the
  // lightbox's shot changes under it when the arrows move to a neighbour. The
  // history branch mirrors the card: a browsed history frame zooms as a still,
  // and only the current frame of a shot with a clip zooms as the video.
  useEffect(() => {
    if (!expanded) return;
    setExpandedImg(null);
    setExpandedVideo(null);
    if (histPath === null && clipRel && !videoFailed) {
      setExpandedVideo(cascadeMedia(prod.meta.id, clipRel));
      return;
    }
    let live = true;
    void window.cascade.boardImageFull(prod.meta.id, shot.id, histPath ?? undefined)
      .then((full) => { if (live && full) setExpandedImg(full); });
    return () => { live = false; };
  }, [expanded, histPath, prod.meta.id, shot.id, clipRel, videoFailed]);



  // Right-click → native image menu, with the full-res file pinned for "Edit in <editor>".
  const relForExternal = histPath ?? stillRel;
  const nativeSrc = relForExternal ? cascadeMedia(prod.meta.id, relForExternal) : (shownImg ?? undefined);
  // The card can show the shot's video instead of a frame — "Open file folder"
  // reveals whichever file is actually on screen.
  const relForFolder = histIdx === null && clipRel && !videoFailed ? clipRel : relForExternal;
  /** The card is currently showing the shot's clip rather than a frame — the
   *  suite (image editing) must not be offered for a video. */
  const showingVideo = histIdx === null && !!clipRel && !videoFailed;
  // The generation actually on screen — a browsed history frame, the shot's
  // video, or the current frame — is what "Save as reference" copies.
  const saveableRel = relForFolder ?? stillRel;
  // Origin of what's on screen (browsed history frame, clip, or current
  // still) for the tiny corner badge — where this frame came from.
  const origin = showingVideo
    ? frameOrigin(shot, clipRel)
    : frameOrigin(shot, histPath ?? stillRel) ?? (display.source === "ref" ? { code: "REF", label: "Reference node" } : display.source === "tween" ? { code: "TWEEN", label: "Tween node" } : null);

  // Right-click anywhere on the panel → custom menu with Delete shot (red).
  // Text inputs keep their native edit menu, so clicks inside them are ignored.
  const hasPanelMenu = !!onDelete || !!onToggleDisabled || !!onSetColorTag;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuStyle = useClampedMenuStyle(menu, menuRef);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);
  function openPanelMenu(e: React.MouseEvent) {
    if (!onDelete && !onToggleDisabled && !onSetColorTag) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest("input, textarea")) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY });
  }
  async function confirmDeleteShot() {
    setMenu(null);
    // Include uncommitted card drafts: typed-but-unblurred direction counts.
    const effective = { ...shot, audio, visual };
    if (shotHasContent(effective)) {
      if (!(await confirmDestructive({ title: `Delete Shot ${shot.number}?`, body: "This shot has content. You can undo the delete with Ctrl+Z.", confirmLabel: "Delete" }))) return;
    }
    onDelete?.(shot.id);
  }
  function toggleDisabledShot() {
    setMenu(null);
    onToggleDisabled?.(shot.id);
  }
  function setShotColorTag(tag: ShotColorTag | undefined) {
    setMenu(null);
    onSetColorTag?.(shot.id, tag);
  }
  function deleteMenuGeneration() {
    setMenu(null);
    if (histPath && onDeleteGeneration) onDeleteGeneration(shot.id, histPath);
  }
  async function clearMenuPending(kind: "image" | "video") {
    setMenu(null);
    const label = kind === "video" ? "video" : "frame";
    if (!(await confirmDestructive({
      title: `Stop tracking the ${label} still rendering for Shot ${shot.number}?`,
      body: `Every ${label} job of this shot that is still rendering is kept in the log as stopped and can no longer be fetched. The provider may still finish it. Generate again to try again.`,
      confirmLabel: "Stop tracking",
    }))) return;
    onClearPending?.(shot.id, kind);
  }
  function saveMenuImage() {
    if (!nativeSrc) return;
    const src = nativeSrc;
    setMenu(null);
    void window.cascade.saveImage(src);
  }
  function copyMenuImage() {
    const pos = menu;
    setMenu(null);
    void window.cascade.copyImage({
      src: nativeSrc,
      productionId: relForExternal ? prod.meta.id : undefined,
      relPath: relForExternal ?? undefined,
      x: pos?.x ?? 0,
      y: pos?.y ?? 0,
    });
  }
  function editMenuImageExternally() {
    setMenu(null);
    void window.cascade.editImageExternally({
      src: nativeSrc,
      productionId: relForExternal ? prod.meta.id : undefined,
      relPath: relForExternal ?? undefined,
    });
  }
  function openMenuFolder() {
    setMenu(null);
    if (relForFolder) void window.cascade.showInFolder({ productionId: prod.meta.id, relPath: relForFolder });
  }
  function sendMenuToAssembly() {
    setMenu(null);
    if (relForFolder) void window.cascade.assemblySend(prod.meta.id, relForFolder);
  }
  function saveMenuReference() {
    setMenu(null);
    if (saveableRel && onSaveAsReference) onSaveAsReference(shot.id, saveableRel);
  }
  function editMenuInSuite() {
    setMenu(null);
    if (saveableRel) openImageSuite(prod.meta.id, { mode: "edit", sourcePath: saveableRel });
  }

  // The focused shot's prompt is fetched by the parent (ProductionWorkspace's
  // focused-shot effect) only when a card is clicked — see onPromptFocus.

  // Frame clicks drive BOTH focus (the prompt panel follows) and the
  // storyboard multi-selection. Shift-click extends the range from the
  // anchor, Ctrl/Cmd-click toggles this one panel in or out; both leave
  // the prompt panel where it is. A plain click re-anchors and focuses.
  function frameClick(e: React.MouseEvent) {
    const mode: BoardSelectMode = e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single";
    if (onFrameSelect) onFrameSelect(shot.id, mode);
    if (mode === "single") onPromptFocus(shot.id, "");
  }

  return (
    <figure
      ref={cardRef}
      data-shot-id={shot.id}
      className={"prod-board" + (selected ? " selected" : "") + (inRange ? " in-range" : "") + (seqSlot ? " seq-slot" : "") + (isDragging ? " dragging" : "") + (isReorderTarget ? " drop-target" : "") + (shot.disabled ? " disabled" : "") + (shot.colorTag ? ` tag-${shot.colorTag}` : "")}
      onContextMenu={hasPanelMenu ? openPanelMenu : undefined}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-cascade-shot-order")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (onReorderDragOver) onReorderDragOver(shot.id);
        }
      }}
      onDragLeave={(e) => {
        const rt = e.relatedTarget as HTMLElement | null;
        if (rt && e.currentTarget.contains(rt)) return;
        // clearing is handled by parent's global handler; no-op here
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes("application/x-cascade-shot-order")) {
          e.preventDefault();
          if (onReorderDrop) onReorderDrop(shot.id, e);
        }
      }}
      onDragEnd={() => { if (onReorderDragEnd) onReorderDragEnd(); }}
    >
      {isReorderTarget && <div className="prod-board-insert-indicator" aria-hidden />}
      {onInsertAfter && (
        /* Anchored to the frame region (top of the card, same 16:9 box) so the
           "+" is always vertically centered on the frame, not the whole card. */
        <div className="prod-board-insert-anchor">
          <button
            className="prod-board-insert-after"
            title="Insert a blank shot here"
            onClick={(e) => { e.stopPropagation(); onInsertAfter(shot.id); }}
          ><PlusIcon size={12} /></button>
        </div>
      )}
      {draggable && onReorderDragStart && (
        <button
          className="prod-board-drag-handle"
          draggable
          title="Drag to reorder — drop before another card"
          aria-label="Drag to reorder shot"
          onDragStart={(e) => { e.stopPropagation(); onReorderDragStart(shot.id, e); }}
          onDragEnd={(e) => { e.stopPropagation(); e.currentTarget.blur(); if (onReorderDragEnd) onReorderDragEnd(); }}
        >
          <DragHandleIcon size={14} />
        </button>
      )}
      <div
        className={"prod-board-frame" + (regenerating ? " regenerating" : "")}
        onClick={frameClick}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("application/x-cascade-frame")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; e.currentTarget.classList.add("dragover"); }
          else if (onDropFiles && Array.from(e.dataTransfer.types).includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; e.currentTarget.classList.add("dragover"); }
        }}
        onDragLeave={(e) => e.currentTarget.classList.remove("dragover")}
        onDrop={(e) => {
          e.preventDefault();
          e.currentTarget.classList.remove("dragover");
          if (onDropFiles && e.dataTransfer.files?.length) { onDropFiles(shot.id, e.dataTransfer.files); return; }
          const raw = e.dataTransfer.getData("application/x-cascade-frame");
          if (!raw) return;
          try { const src = JSON.parse(raw) as { prodId: string; shotId: string; number: number }; if (src.shotId !== shot.id) void onDropFrame(shot.id, src); } catch { /* ignore malformed drag payload */ }
        }}
      >
        {histLen > 0 && histIdx === null && (
          <button
            className="prod-board-hist prev"
            title={`Previous frame (${histLen} in history)`}
            onClick={(e) => { e.stopPropagation(); setHistoryPath(history[0]); }}
          >
            ‹
          </button>
        )}
        {histIdx !== null && (
          <>
            <button
              className="prod-board-hist prev"
              title={histIdx + 1 < histLen ? "Older frame" : "Start of history"}
              disabled={histIdx + 1 >= histLen}
              onClick={(e) => { e.stopPropagation(); setHistoryPath(history[Math.min(histIdx + 1, histLen - 1)]); }}
            >
              ‹
            </button>
            <button
              className={"prod-board-hist next" + (histIdx === 0 ? " to-current" : "")}
              title={histIdx === 0 ? "Back to current frame" : "Newer frame"}
              onClick={(e) => { e.stopPropagation(); setHistoryPath(histIdx === 0 ? null : history[histIdx - 1]); }}
            >
              ›
            </button>
          </>
        )}
        {histPath !== null && shownImg && (
          <button
            className="prod-board-promote"
            title="Set this history frame as the primary frame for this shot (the current frame moves into history)"
            onClick={(e) => { e.stopPropagation(); onPromoteHistory(shot.id, histPath); }}
          >
            Make Primary
          </button>
        )}
        {histIdx === null && clipRel && !videoFailed ? (
          <video
            ref={boardVideoRef}
            className="prod-board-frame-video"
            src={`cascade-media://${prod.meta.id}/${encodeURIComponent(clipRel)}`}
            muted
            loop
            playsInline
            // Eager metadata: fetch only the container header (duration, first
            // frame) at mount so hover preview starts instantly. "metadata"
            // never buffers media, so many boards on screen stay cheap; the
            // first hover play() pulls the stream.
            preload="metadata"
            onLoadedMetadata={(e) => {
              // Nudge past 0 so the first frame renders while paused.
              try { if (e.currentTarget.currentTime < 0.05) e.currentTarget.currentTime = 0.05; } catch {}
            }}
            onMouseEnter={() => { void boardVideoRef.current?.play().catch(() => {}); }}
            onMouseLeave={() => { try { boardVideoRef.current?.pause(); } catch {} }}
            onError={() => setVideoFailed(true)}
            onClick={(e) => { e.stopPropagation(); frameClick(e); }}
            onContextMenu={hasPanelMenu ? openPanelMenu : undefined}
            onDragStart={(e) => {
              // Carry this frame's identity so another frame can accept it as a reference.
              e.dataTransfer.setData(
                "application/x-cascade-frame",
                JSON.stringify({ prodId: prod.meta.id, shotId: shot.id, number: shot.number }),
              );
              e.dataTransfer.effectAllowed = "copy";
            }}
            title="Hover to preview this shot's video — click to edit its prompt, or drag onto another frame as a reference"
          />
        ) : shownImg ? (
          <>
            <img
              src={shownImg}
              alt={`Shot ${shot.number}`}
              className="prod-board-frame-img"
              // Yield to icons and anything more critical: this image's IPC
              // already waited for first paint + viewport + queue slot.
              loading="lazy"
              decoding="async"
              onClick={(e) => { e.stopPropagation(); frameClick(e); }}
              onContextMenu={hasPanelMenu ? openPanelMenu : undefined}
              onDragStart={(e) => {
                // Carry this frame's identity so another frame can accept it as a reference.
                e.dataTransfer.setData(
                  "application/x-cascade-frame",
                  JSON.stringify({ prodId: prod.meta.id, shotId: shot.id, number: shot.number }),
                );
                e.dataTransfer.effectAllowed = "copy";
              }}
              title="Click to edit this shot's prompt — right-click for shot options — or drag onto another frame as a reference"
            />
          </>
        ) : (
          <span className="prod-board-empty">{display.path ? "…" : pending ? "pending…" : "no frame"}</span>
        )}
        {origin && (
          <span className="prod-board-origin" title={origin.label}>{origin.code}</span>
        )}
        {/* The shot's clip is a 480p draft: say so, with the way to upgrade it. */}
        {histIdx === null && clipRel && !videoFailed && <DraftMark rel={clipRel} variant="auto" />}
        {histIdx === null && clipRel && !videoFailed && (
          <span
            className="prod-board-video-badge"
            title="This shot has a video clip — hover the frame to preview it"
          >
            <FilmStripIcon size={40} />
          </span>
        )}
        {pending && (
          <span
            className="prod-board-pending"
            title="This frame is still rendering — recheck to download it when ready"
          >
            pending
          </span>
        )}
        {shot.disabled && (
          <span
            className="prod-board-disabled"
            title="This shot is disabled — right-click and choose Enable shot to include it in the animatic again"
          >
            disabled
          </span>
        )}
        {videoPending && (
          <span
            className="prod-board-pending prod-board-pending-video"
            title="This shot's video is still rendering (or its download failed) — fetch to download the clip when ready"
          >
            video pending
          </span>
        )}
        {!videoPending && videoRendering && (
          <span
            className="prod-board-pending prod-board-pending-video prod-board-rendering-video"
            title="A video for this shot is rendering at the provider. It appears here when it is done."
          >
            video rendering
          </span>
        )}
        {!pending && !videoPending && shownStillRel && ((shot.graphImageGens?.find((g) => g.path === shownStillRel)?.mediaId ? mediaEntryForId(prod.media, shot.graphImageGens.find((g) => g.path === shownStillRel)?.mediaId) : undefined) ?? mediaEntryForPath(prod.media, shownStillRel))?.state === "missing" && (
          <span
            className="prod-board-pending prod-board-missing"
            title="The file for this frame is not on disk. Refresh Storyboard Images links it again if it was moved or renamed; otherwise generate the frame again."
          >
            missing file
          </span>
        )}
        {arrivedTakes > 0 && (
          <button
            className="prod-board-arrived"
            title={`${ARRIVED_TITLE} Open the node graph to find it. Click to dismiss this mark.`}
            onClick={(e) => { e.stopPropagation(); onAcknowledgeArrived?.(shot.id); }}
          >
            {arrivedTakes === 1 ? "new take" : `${arrivedTakes} new takes`}
          </button>
        )}
        <button
          className="prod-board-zoom"
          title={histPath === null && clipRel ? "Play this shot's video" : "Enlarge this frame"}
          disabled={!shownImg && !(histPath === null && clipRel)}
          onClick={(e) => { e.stopPropagation(); onZoomChange?.(shot.id); }}
        ><MagnifyIcon size={12} /></button>
        <div className="prod-board-actions">
          <button
            className="prod-board-regen"
            title={regenerating
              ? `Generating…${regenQueued ? ` (${regenQueued} queued)` : ""} — click to queue another`
              : "Regenerate this frame"}
            onClick={() => onRegenerate(shot.id)}
          >
            {regenerating ? (regenQueued ? `Generating (${regenQueued})` : "Generating") : <RegenerateIcon size={12} />}
          </button>
          <button
            className="prod-board-edit"
            title="Edit this frame with AI (image-input model + prompt)"
            disabled={regenerating || !img}
            onClick={() => onEdit(shot.id)}
          >
            <EditIcon size={12} />
          </button>
          <button
            className="prod-board-video"
            title={clipRel ? "Replace this shot's video" : stillRel ? "Generate a video from this frame" : "Generate a video from the prompt's references (this shot has no frame yet)"}
            disabled={regenerating}
            onClick={(e) => { e.stopPropagation(); onVideo(shot.id); }}
          >
            {videoBusy ? "…" : <FilmStripIcon size={12} />}
          </button>
          <button className="prod-board-import" title="Import a frame for this shot" disabled={regenerating} onClick={(e) => { e.stopPropagation(); onImport(shot.id); }}><ImportIcon size={12} /></button>
          {onOpenGraph && (
            <button className="prod-board-nodes" title="Open the node graph for this shot" onClick={(e) => { e.stopPropagation(); onOpenGraph(shot.id); }}><NodesIcon size={12} /></button>
          )}
        </div>
        {pending && (
          <button
            className="prod-board-recheck"
            title="Recheck the pending generation job and download the frame when ready"
            disabled={rechecking}
            onClick={(e) => { e.stopPropagation(); onRecheck?.(shot.id); }}
          >
            {rechecking ? "…" : "◷"}
          </button>
        )}
        {videoPending && (
          <button
            className="prod-board-recheck prod-board-recheck-video"
            title="Fetch the pending video job and download the clip when ready"
            disabled={videoRechecking}
            onClick={(e) => { e.stopPropagation(); onRecheckVideo?.(shot.id); }}
          >
            {videoRechecking ? "…" : "⤓"}
          </button>
        )}
      </div>
      <div className="prod-board-number" title={`Shot ${shot.number}`}>{shot.number}</div>
      {showScript && (
        <div className="prod-board-script" onBlur={commitText}>
          <label className="prod-board-script-field">
            <span className="prod-board-script-title">Audio</span>
            <AutoTextarea
              className="prod-board-script-input audio"
              value={audio}
              maxHeight={120}
              placeholder="Dialogue / VO / SFX"
              onChange={(e) => setAudio(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); commitText(); e.currentTarget.blur(); } }}
            />
          </label>
          <label className="prod-board-script-field">
            <span className="prod-board-script-title">Visual</span>
            <AutoTextarea
              className="prod-board-script-input visual"
              value={visual}
              maxHeight={120}
              placeholder="What we see"
              onChange={(e) => setVisual(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); commitText(); e.currentTarget.blur(); } }}
            />
          </label>
        </div>
      )}
      {expanded && (expandedImg || expandedVideo) && (
        <MediaLightbox
          name={`Shot ${shot.number}`}
          src={expandedVideo ?? expandedImg ?? ""}
          kind={expandedVideo ? "video" : "image"}
          rel={expandedVideo ? clipRel : undefined}
          productionId={prod.meta.id}
          hint="use ← → to move between shots"
          onClose={() => onZoomChange?.(null)}
          onNavigate={(dir) => onZoomNavigate?.(shot.id, dir)}
          onContextMenu={openPanelMenu}
          onVideoStillSaved={onVideoStillSaved}
        />
      )}
      {menu && hasPanelMenu && (
        <div
          ref={menuRef}
          className="session-context-menu"
          style={{ ...menuStyle, zIndex: 130 }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          {(nativeSrc || relForFolder) && (
            <>
              {nativeSrc && (
                <>
                  <button
                    className="ctx-item"
                    onClick={saveMenuImage}
                  >
                    {MEDIA_MENU_LABELS.saveImageAs}
                  </button>
                  <button
                    className="ctx-item"
                    onClick={copyMenuImage}
                  >
                    {MEDIA_MENU_LABELS.copyImage}
                  </button>
                  <button
                    className="ctx-item"
                    onClick={editMenuImageExternally}
                  >
                    {editorLabel}
                  </button>
                </>
              )}
              {relForFolder && (
                <button
                  className="ctx-item"
                  onClick={openMenuFolder}
                >
                  {MEDIA_MENU_LABELS.openFolder}
                </button>
              )}
              {relForFolder && (
                <button className="ctx-item" onClick={sendMenuToAssembly}>Send to assembly folder</button>
              )}
              <div className="ctx-sep" />
            </>
          )}
          {onSaveAsReference && saveableRel && (
            <button
              className="ctx-item"
              onClick={saveMenuReference}
            >
              {MEDIA_MENU_LABELS.saveAsReference}
            </button>
          )}
          {saveableRel && !showingVideo && (
            <button
              className="ctx-item"
              onClick={editMenuInSuite}
            >
              {MEDIA_MENU_LABELS.editInSuite}
            </button>
          )}
          {histPath && onDeleteGeneration && findGeneration(shot, histPath) && (
            <button
              className="ctx-item danger"
              onClick={deleteMenuGeneration}
            >
              {MEDIA_MENU_LABELS.deleteGeneration}
            </button>
          )}
          {pending && onClearPending && (
            <button
              className="ctx-item"
              onClick={() => clearMenuPending("image")}
            >
              Stop tracking the frame…
            </button>
          )}
          {videoPending && onClearPending && (
            <button
              className="ctx-item"
              onClick={() => clearMenuPending("video")}
            >
              Stop tracking the video…
            </button>
          )}
          {onToggleDisabled && (
            <button
              className="ctx-item"
              onClick={toggleDisabledShot}
            >
              {shot.disabled ? "Enable shot" : "Disable shot"}
            </button>
          )}
          {onSetColorTag && (
            <>
              {(["green", "yellow", "red"] as const).map((tag) => (
                <button
                  key={tag}
                  className="ctx-item"
                  onClick={() => setShotColorTag(tag)}
                >
                  <span className={`prod-board-tag-dot tag-${tag}`} aria-hidden />
                  {shot.colorTag === tag ? "✓ " : ""}{tag[0].toUpperCase() + tag.slice(1)} tag
                </button>
              ))}
              {shot.colorTag && (
                <button
                  className="ctx-item"
                  onClick={() => setShotColorTag(undefined)}
                >
                  Remove color tag
                </button>
              )}
            </>
          )}
          {onDelete && (
            <button
              className="ctx-item danger"
              onClick={confirmDeleteShot}
            >
              Delete shot…
            </button>
          )}
        </div>
      )}
    </figure>
  );
}

/** Memoized: the workspace re-renders on every storyboard/node-graph state
 *  change, and re-rendering every card (each builds history arrays + JSX) is
 *  the bulk of that cost on large productions. Cards receive stable, shot-id-
 *  keyed callbacks (see ProductionWorkspace's boardActions) so unrelated state
 *  changes skip them entirely. */
export const BoardCard = memo(BoardCardInner);

/** Step 3: video-generation dialog for one frame. The shot's current frame is
 *  the source when it has one; with no frame, the prompt's references are the
 *  whole input (the rule the video node shares, `planVideoInputs`), and
 *  Generate waits for at least one. Pick a video model, resolution and
 *  length, and write a motion prompt (with @[name] references, like the side
 *  panel). Shows the estimated credit cost before submitting. */

export function VideoGenModal({ shot, prod, models, prompt: externalPrompt, onShotField, onPromptChange, onClose, onSubmit }: {
  shot: ProductionShot;
  prod: Production;
  models: OpenArtModelChoice[];
  /** Synced prompt — when provided, this IS the `graphVideoPrompt` source of truth shared with the node graph's video-prompt node. */
  prompt?: string;
  onPromptChange?: (text: string) => void;
  /** Persists per-shot selections (model / resolution / length) onto the shot. */
  onShotField: (patch: Partial<ProductionShot>) => void;
  onClose: () => void;
  onSubmit: (opts: VideoGenOptions) => void;
}) {
  const videoModels = models.filter(isVideoModel);
  // Start where THIS shot last left the dropdowns — the saved per-shot choice
  // wins; the global media-default only seeds shots that never picked, so a
  // change in one shot never propagates to the others.
  const remembered = getMediaDefault("video");
  const [model, setModel] = useState(() => shot.graphVideoModel ?? remembered?.model ?? videoModels[0]?.id ?? "");
  const [resolution, setResolution] = useState(() => shot.graphVideoResolution ?? remembered?.resolution ?? "1080p");
  const [durationSec, setDurationSec] = useState(() => shot.graphVideoDurationSec ?? remembered?.durationSec ?? 5);
  const fallback = getPromptTemplate("videoMotion");
  const external = externalPrompt ?? shot.graphVideoPrompt ?? fallback;
  const [prompt, setPrompt] = useState(external);
  const [focused, setFocused] = useState(false);
  const emitted = useRef<Set<string>>(new Set([external]));
  useEffect(() => {
    if (focused) return;
    if (emitted.current.has(external)) return;
    emitted.current.clear();
    emitted.current.add(external);
    setPrompt(external);
  }, [external, focused]);
  const handlePromptChange = (text: string) => {
    setPrompt(text);
    const s = emitted.current;
    if (s.size > 100) s.clear();
    s.add(text);
    onPromptChange?.(text);
  };
  const [credits, setCredits] = useState<number | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  // Resolution / length options are model-specific — fetch them from the
  // model's live form schema whenever the model changes. The shot's frame is
  // always the source, so the image-to-video form is the one that matters.
  const [modelOpts, setModelOpts] = useState<VideoModelOptions | null>(null);
  useEffect(() => {
    let live = true;
    setModelOpts(null);
    if (model && model !== "auto") {
      window.cascade.videoModelOptions(model, true)
        .then((o) => { if (live) setModelOpts(o); })
        .catch(() => {});
    }
    return () => { live = false; };
  }, [model]);
  // Full option schema for the picked model — extra flags (genre,
  // speedramp, …) render below the Length row and ride `opts.params`.
  const [modelSchema, setModelSchema] = useState<CliModelSchema | null>(null);
  const [extraParams, setExtraParams] = useState<ModelOptionValues>({});
  useEffect(() => {
    let live = true;
    setModelSchema(null);
    if (model && model !== "auto") {
      window.cascade.modelOptions(model)
        .then((s) => {
          if (!live) return;
          setModelSchema(s);
          setExtraParams((prev) => seedModelOptionValues(s, model, "video:generate", pruneModelOptionValues(s, prev)));
        })
        .catch(() => { if (live) setModelSchema(null); });
    } else {
      setExtraParams({});
    }
    return () => { live = false; };
  }, [model]);
  const resolutions = resolutionsForSchema(modelSchema, extraParams as Record<string, unknown>, modelOpts?.resolutions?.length ? modelOpts.resolutions : ["480p", "720p", "1080p"]);
  // Keep the current selection valid when the model's options arrive — or
  // when the provider switches under the modal (new model list, new options).
  // The dep is the joined id list (not the array) because the parent passes a
  // fresh filtered array every render.
  const videoModelIds = videoModels.map((m) => m.id).join(",");
  useEffect(() => {
    if (videoModels.length && !videoModels.some((m) => m.id === model)) setModel(videoModels[0].id);
    // Snap the selection only once the model's REAL options arrive — the
    // fallback list would prematurely clobber e.g. a saved "2k".
    if (!modelOpts) return;
    if (resolutions.length && !resolutions.includes(resolution)) setResolution(closestResolution(resolution, resolutions));
    const snapped = snapDurationSec(durationSec, modelOpts);
    if (snapped !== durationSec) setDurationSec(snapped);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelOpts, videoModelIds, resolutions.join("|")]);
  useEffect(() => {
    void window.cascade.getOpenArtCredits().then((c) => setCredits(c)).catch(() => {});
    window.cascade.boardThumbnail(prod.meta.id, shot.id).then((d) => setFrame(d)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prod.meta.id, shot.id]);
  const selected = videoModels.find((m) => m.id === model);
  const staticCost = selected && typeof selected.cost === "number" ? selected.cost : null;
  // Live per-config quote (Higgsfield CLI only — mirrors the submit args
  // minus prompt/media). Stale-while-revalidate: the previous quote stays up
  // while the next one resolves; falls back to the static overlay.
  const quotable = isQuotableCostModel(model);
  const videoCostReq = quotable ? {
    model, kind: "video" as const, resolution, durationSec, aspectRatio: costAspect(extraParams),
    ...(Object.keys(extraParams).length ? { params: { ...extraParams } } : {}),
  } : null;
  const liveQuote = useGenerationCost(videoCostReq);
  const cost = liveQuote.cost ?? staticCost;
  const references = promptRefsForShot(prod, shot.id);
  // What this video is made from: the shot's frame, else the prompt's
  // references alone (main decides the same way before anything is sent).
  const shotDisplay = resolveShotDisplay(shot);
  const hasFrame = !!(shotDisplay.media === "still" ? shotDisplay.path : shotDisplay.stillPath);
  // A generator wired straight into the prompt (`@[Image node frame]`)
  // sends its selected take, as in the node view.
  const wiredGens = new Set(wiredGenChipNames(shot.graphVideoNodes?.find((n) => n.id === "vid0")?.refIds).map((n) => n.toLowerCase()));
  const inputPlan = planVideoInputs({ surface: "classic", hasSource: hasFrame, prompt, isReference: (name) => !!resolveRefByTagName(references, name) || wiredGens.has(name.trim().toLowerCase()) });
  const refusal = inputPlan.mode === "refused" && prompt.trim() ? inputPlan.message.replace(/\s*Nothing was submitted\.$/, "") : null;
  const canSubmit = !!prompt.trim() && inputPlan.mode !== "refused";
  const submit = () => {
    if (canSubmit) onSubmit({ model, resolution, durationSec, prompt: prompt.trim(), ...(Object.keys(extraParams).length ? { params: extraParams } : {}) });
  };
  return (
    <div className="prod-edit-overlay prod-video-overlay" onClick={onClose}>
      <div className="prod-edit-panel prod-video-panel" onClick={(e) => e.stopPropagation()}>
        <div className="prod-edit-head">
          <span className="prod-edit-title">Shot {shot.number} — generate video</span>
          <button className="prod-btn" onClick={onClose}>Cancel</button>
        </div>
        <div className="prod-video-frame-row">
          <div className="prod-video-frame">
            {frame ? <img src={frame} alt={`Shot ${shot.number}`} /> : <span>no frame</span>}
          </div>
          <span className="prod-video-frame-label">
            {hasFrame
              ? "Source frame — the full-resolution version is sent as the video's primary reference."
              : "No source frame — this shot has no frame yet, so the video is made from the prompt's references alone (type @ to add one)."}
            {shotDisplay.media === "clip" ? " This shot already has a video; generating replaces it." : ""}
          </span>
        </div>
        <label className="prod-label">Model</label>
        <select
          className="prod-openart-select"
          value={videoModels.some((m) => m.id === model) ? model : (videoModels[0]?.id ?? "")}
          onChange={(e) => { setModel(e.target.value); onShotField({ graphVideoModel: e.target.value }); }}
          title="Video model"
          disabled={videoModels.length === 0}
        >
          {videoModels.map((m) => (
            <option key={m.id} value={m.id} title={m.description}>
              {m.displayName}{typeof m.cost === "number" ? ` ◎${m.cost}` : ""}
            </option>
          ))}
        </select>
        {videoModels.length === 0 && <p className="hint">No video models reported — connect the media MCP server.</p>}
        <div className="prod-video-row">
          <label className="prod-label">Resolution
            <select className="prod-openart-select" value={resolution} onChange={(e) => { setResolution(e.target.value); onShotField({ graphVideoResolution: e.target.value }); }}>
              {resolutions.map((r) => <option key={r} value={r}>{resolutionLabel(model, r)}</option>)}
            </select>
          </label>
          <label className="prod-label">Length
            <DurationField opts={modelOpts} value={durationSec} onChange={(n) => { setDurationSec(n); onShotField({ graphVideoDurationSec: n }); }} />
          </label>
        </div>
        <ModelOptionsForm
          schema={modelSchema}
          value={extraParams}
          onChange={setExtraParams}
          exclude={["resolution", "duration", "length", "seconds"]}
          compact
          persistKey="cascade.modelOptions.advanced.video"
        />
        <label className="prod-label">Prompt</label>
        <ReferencePromptEditor
          className="prod-video-prompt"
          rows={4}
          value={prompt}
          includeBrand={false}
          references={references}
          tagSurface={REF_TAG_SURFACES.videoDialog}
          placeholder="Motion prompt — type @ to add a reference"
          onChange={handlePromptChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
            if (e.key === "Escape") onClose();
          }}
        />
        {refusal && <p className="prod-video-refusal" role="status">{refusal}</p>}
        {(cost != null || credits != null) && (
          <p className="prod-video-cost">
            {cost != null && <>This clip costs about <strong><CostValue cost={cost} /> credits</strong>.{quotable && liveQuote.pending ? " Updating…" : ""}</>}
            {credits != null ? ` You have ~${credits.toLocaleString()} credits available.` : ""}
          </p>
        )}
        <button className="prod-btn prod-edit-go" disabled={!canSubmit} onClick={submit}>
          Generate video<GenerationCostSuffix req={videoCostReq} />{liveQuote.cost == null && staticCost != null ? <CostValue cost={staticCost} /> : null}
        </button>
      </div>
    </div>
  );
}

/** Step 3: AI edit dialog for one board frame - pick an image-input model and
 *  describe the change; the current frame is sent as the visual reference and
 *  the result becomes the new frame (previous one kept in history). */

export function EditBoardModal({ shotNumber, models, savedModel, savedResolution, productionQuality, onSavedModelChange, prompt: externalPrompt, onPromptChange, onSubmit, onClose }: {
  shotNumber: string;
  models: OpenArtModelChoice[];
  /** This shot's edit chain's last-used model (the output-bound edit node's
   *  pick) — per-shot/per-node persistence wins over the global default. */
  savedModel?: string;
  /** Persists a model change onto the same edit node. */
  onSavedModelChange?: (model: string) => void;
  /** This shot's edit chain's last-used resolution (the output-bound edit
   *  node's pick) — seeds the dialog so re-edits keep the chain's tier. */
  savedResolution?: string;
  /** Production quality tier — classic edits bill it (the provider reads it
   *  off the production), so the quote must price it too. */
  productionQuality?: string;
  /** Synced prompt — when provided, this IS the `graphEditPrompt` source of truth shared with the node graph's edit-prompt node. */
  prompt?: string;
  onPromptChange?: (text: string) => void;
  onSubmit: (model: string, prompt: string, params?: ModelOptionValues, resolution?: string) => void;
  onClose: () => void;
}) {
  const imageModels = models.filter(isImageModel);
  const [model, setModel] = useState(() => savedModel ?? getMediaDefault("edit")?.model ?? imageModels[0]?.id ?? "");
  const external = externalPrompt ?? "";
  const [prompt, setPrompt] = useState(external);
  const [focused, setFocused] = useState(false);
  const effEditModel = imageModels.some((m) => m.id === model) ? model : (imageModels[0]?.id ?? "");
  // Resolution rides the created edit node (per-node persistence, like the
  // node-graph edit view) — seeded from the output-bound node's pick so
  // re-editing a chain keeps its resolution.
  const [resolution, setResolution] = useState(() => savedResolution ?? getMediaDefault("edit")?.resolution ?? "1k");
  // Schema-driven model options (variant, seed, … — same surface as the
  // node-graph edit node, so the dialog and the node agree). No resolution
  // or quality controls: the edit runs through the shot's edit-node chain
  // (node resolution, production quality default).
  const [editParams, setEditParams] = useState<ModelOptionValues>({});
  const [editSchema, setEditSchema] = useState<CliModelSchema | null>(null);
  useEffect(() => {
    let live = true;
    setEditSchema(null);
    if (!effEditModel) return () => { live = false; };
    window.cascade.modelOptions(effEditModel)
      .then((s) => {
        if (!live) return;
        setEditSchema(s);
        setEditParams((prev) => seedModelOptionValues(s, effEditModel, "image:edit", pruneModelOptionValues(s, prev)));
      })
      .catch(() => { if (live) setEditSchema(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effEditModel]);
  const emitted = useRef<Set<string>>(new Set([external]));
  useEffect(() => {
    if (focused) return;
    if (emitted.current.has(external)) return;
    emitted.current.clear();
    emitted.current.add(external);
    setPrompt(external);
  }, [external, focused]);
  const handlePromptChange = (text: string) => {
    setPrompt(text);
    const s = emitted.current;
    if (s.size > 100) s.clear();
    s.add(text);
    onPromptChange?.(text);
  };
  // Live per-config quote (Higgsfield CLI only). No resolution control here —
  // the edit runs through the shot's edit-node chain — so the quote prices
  // the model + its advanced options (advisory).
  const editCostReq = isQuotableCostModel(effEditModel) ? {
    model: effEditModel, kind: "image" as const, resolution, aspectRatio: costAspect(editParams),
    ...(productionQuality ? { quality: productionQuality } : {}),
    ...(Object.keys(editParams).length ? { params: { ...editParams } } : {}),
  } : null;
  const submitEdit = () => {
    if (!prompt.trim()) return;
    onSubmit(model, prompt, Object.keys(editParams).length ? editParams : undefined, resolution);
  };
  return (
    <div className="prod-edit-overlay" onClick={onClose}>
      <div className="prod-edit-panel" onClick={(e) => e.stopPropagation()}>
        <div className="prod-edit-head">
          <span className="prod-edit-title">Shot {shotNumber} - edit frame with AI</span>
          <button className="prod-btn" onClick={onClose}>Cancel</button>
        </div>
        <label className="prod-label">Model</label>
        <select
          className="prod-openart-select"
          value={imageModels.some((m) => m.id === model) ? model : (imageModels[0]?.id ?? "")}
          onChange={(e) => { setModel(e.target.value); onSavedModelChange?.(e.target.value); }}
          title="Image model that accepts a reference image"
          disabled={imageModels.length === 0}
        >
          {imageModels.map((m) => (
            <option key={m.id} value={m.id} title={m.description}>{m.displayName}</option>
          ))}
        </select>
        {imageModels.length === 0 && (
          <p className="hint">No image-input models reported — connect the media MCP server.</p>
        )}
        <div className="prod-video-row">
          <label className="prod-label">Resolution
            <ImageResolutionSelect schema={editSchema} value={resolution} onChange={(r) => { if (r) setResolution(r); }} title="Resolution for the edited frame (stored on the edit node)" />
          </label>
        </div>
        <ModelOptionsForm
          schema={editSchema}
          value={editParams}
          onChange={setEditParams}
          exclude={["resolution"]}
          compact
          persistKey="cascade.modelOptions.advanced.boardEdit"
        />
        <label className="prod-label">Edit prompt</label>
        <textarea
          className="prod-edit-prompt"
          autoFocus
          rows={4}
          value={prompt}
          placeholder='Describe the edit, e.g. "make it night time, add warm window light, light rain"'
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => handlePromptChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && prompt.trim()) submitEdit();
            if (e.key === "Escape") onClose();
          }}
        />
        <p className="hint">
          The current frame is sent as the reference image — this wires the image&rarr;edit nodes
          and pipes the result to the output, same as the node view. Ctrl+Enter to submit.
          The edit runs in the background &mdash; you can close this and queue more.
          The previous version stays in this frame's history (use the arrows on the card).
        </p>
        <button
          className="prod-btn prod-edit-go"
          disabled={!prompt.trim()}
          title="Edit frame (Ctrl+Enter)"
          onClick={() => submitEdit()}
        >
          Edit frame<GenerationCostSuffix req={editCostReq} />
        </button>
      </div>
    </div>
  );
}

/**
 * Step 3 storyboard-PDF export dialog: landscape pages with 1 or 3 panels
 * per page (still frame or placeholder over Audio:/Visual: boxes), production
 * name + version lower-left, optional attached logo lower-right. The version
 * label, layout, and logo are remembered on the production.
 */
export function StoryboardPdfModal({ prod, onClose, onDone }: {
  prod: Production;
  onClose: () => void;
  /** Updated production after pick/clear/export; filePath is null when the
   *  Save dialog was cancelled or no file was written yet. */
  onDone: (next: Production, filePath: string | null) => void;
}) {
  const [panelsPerPage, setPanelsPerPage] = useState<1 | 3>(prod.storyboardPdf?.panelsPerPage === 3 ? 3 : 1);
  const [version, setVersion] = useState(prod.storyboardPdf?.version ?? "v1");
  const [logo, setLogo] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const logoRel = prod.storyboardPdf?.logoRel ?? null;

  useEffect(() => {
    if (!logoRel) {
      setLogo(null);
      return;
    }
    let live = true;
    void window.cascade.storyboardLogoImage(prod.meta.id).then((d) => {
      if (live) setLogo(d);
    }).catch(() => {});
    return () => {
      live = false;
    };
  }, [prod.meta.id, logoRel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function pickLogo() {
    if (logoBusy || busy) return;
    setLogoBusy(true);
    setErr(null);
    try {
      const next = await window.cascade.pickStoryboardLogo(prod.meta.id);
      if (next) onDone(next, null);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setLogoBusy(false);
    }
  }

  async function removeLogo() {
    if (logoBusy || busy) return;
    setLogoBusy(true);
    setErr(null);
    try {
      const next = await window.cascade.clearStoryboardLogo(prod.meta.id);
      onDone(next, null);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setLogoBusy(false);
    }
  }

  async function runExport() {
    if (busy || logoBusy) return;
    setBusy(true);
    setErr(null);
    setSavedPath(null);
    try {
      const res = await window.cascade.exportStoryboardPdf(prod.meta.id, { panelsPerPage, version });
      onDone(res.production, res.filePath);
      setVersion(res.production.storyboardPdf?.version ?? version);
      if (res.filePath) setSavedPath(res.filePath);
      // Cancelled Save dialog: stay open silently so settings aren't lost.
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="prod-edit-overlay" onClick={onClose}>
      <div className="prod-edit-panel" onClick={(e) => e.stopPropagation()}>
        <div className="prod-edit-head">
          <span className="prod-edit-title">Export storyboard PDF</span>
          <button className="prod-btn" onClick={onClose}>Cancel</button>
        </div>
        <p className="hint">
          Landscape A4 pages — one still frame (or placeholder) per panel with
          Audio: and Visual: boxes underneath. The footer shows the production
          name and version on the left and the logo on the right.
        </p>
        <label className="prod-label">Panels per page</label>
        <div style={{ display: "flex", gap: 16, marginBottom: 12 }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type="radio"
              name="storyboard-pdf-layout"
              checked={panelsPerPage === 1}
              onChange={() => setPanelsPerPage(1)}
            />
            1 panel
          </label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type="radio"
              name="storyboard-pdf-layout"
              checked={panelsPerPage === 3}
              onChange={() => setPanelsPerPage(3)}
            />
            3 panels
          </label>
        </div>
        <label className="prod-label">Storyboard version</label>
        <input
          className="prod-openart-select"
          style={{ width: "100%", marginBottom: 12 }}
          value={version}
          maxLength={24}
          placeholder="v1"
          onChange={(e) => setVersion(e.target.value)}
          title="Printed in the footer and used in the file name"
        />
        <label className="prod-label">Logo (lower-right corner)</label>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
          {logo ? (
            <img src={logo} alt="Storyboard logo" style={{ maxHeight: 40, maxWidth: 130, objectFit: "contain" }} />
          ) : (
            <span className="hint" style={{ margin: 0 }}>{logoRel ? "Loading…" : "No logo attached"}</span>
          )}
          <button className="prod-btn" disabled={logoBusy || busy} onClick={() => void pickLogo()}>
            {logoBusy ? "…" : logoRel ? "Change…" : "Attach…"}
          </button>
          {logoRel && (
            <button className="prod-btn" disabled={logoBusy || busy} onClick={() => void removeLogo()}>
              Remove
            </button>
          )}
        </div>
        {err && <p className="error-text">{err}</p>}
        {savedPath && <p className="hint">Saved to <code>{savedPath}</code></p>}
        <button className="prod-btn prod-edit-go" disabled={busy || logoBusy} onClick={() => void runExport()}>
          {busy ? "Exporting…" : "Export PDF"}
        </button>
      </div>
    </div>
  );
}

/**
 * One brand-palette swatch row: color chip (opens the in-app picker) + a hex
 * text field that accepts pastes with or without the leading "#" and commits
 * live once the text is a complete color.
 */


