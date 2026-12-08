/**
 * Mograph Suite: a suite inside the Production Assistant. Prompt on the right, the
 * live video in the middle, the timeline under it. Everything shown is drawn
 * from one timeline spec; the assistant writes it and the artist edits it here.
 *
 * It uses its own IPC (window.cascade.*Mograph*) and its own event stream, and
 * shares nothing with Chat or the Production Assistant but the model picker.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./mograph.css";
import { askName } from "../components/NamePromptDialog.js";
import { confirmDestructive } from "../components/ConfirmDialog.js";
import { addAsset, addBuiltIn, newElementId } from "../../../shared/mograph/elements.js";
import { followKeyframes, removeKeyframes, setDuration, type KeyframeRef } from "../../../shared/mograph/ops.js";
import { FRAME_RATES, outputSize, resolutionChoices, setFps, setResolution } from "../../../shared/mograph/output.js";
import { advance, formatTime, type LoopRegion } from "../../../shared/mograph/playback.js";
import { ASSET_DRAG, CHAT_DRAG, PRODUCTION_DRAG, isChatDrag, isFileDrag, isProductionDrag, isVideoDrag, useDropTarget } from "./asset-drag.js";
import { createClock } from "./clock.js";
import { APPROACH_WORDS, is3dElement, type MographSpec } from "../../../shared/mograph/spec.js";
import { currentRevision, needsStoryboard, storyboardState } from "../../../shared/mograph/storyboard.js";
import type { MographAsset, MographVersion } from "../../../shared/mograph/types.js";
import type { Keep } from "../../../shared/mograph/parenting.js";
import { ClipInspector } from "./ClipInspector.js";
import { Gizmo } from "./Gizmo.js";
import { KeyframeInspector } from "./KeyframeInspector.js";
import { LayerInspector } from "./LayerInspector.js";
import { Object3dInspector } from "./Object3dInspector.js";
import { AssetsPanel, ChatPanel, ExportPanel, StartCard } from "./panels.js";
import { titleFrom } from "../../../shared/mograph/title.js";
import { ParentPicker } from "./ParentPicker.js";
import { movesOf, reparentEdit, type Reparent } from "./reparent.js";
import type { StageClient } from "./stage-client.js";
import { StageView } from "./StageView.js";
import { StoryboardPanel } from "./StoryboardPanel.js";
import { TextEditor } from "./TextEditor.js";
import { TextInspector } from "./TextInspector.js";
import { Timeline, type TimelineControl } from "./Timeline.js";
import { foldKey, takesText, ZOOM_MAX, ZOOM_MIN } from "./timeline-view.js";
import { useAssetImport } from "./useAssetImport.js";
import { forgetClosedRows } from "./useClosedRows.js";
import { useMographProject } from "./useMographProject.js";
import { VersionsPanel } from "./VersionsPanel.js";
import { VideoMenu } from "./VideoMenu.js";
import type { PromptReference } from "../components/production/references.js";
import type { ProductionBrand } from "../../../shared/look.js";
import type { PickableShot } from "../components/production/ShotPicker.js";
import { RefinePanel, useRefineOpenSetup } from "../components/refine/RefinePanel.js";
import { defaultBrief } from "../components/refine/refine-format.js";
import type { RefineSetupPrefill } from "../../../shared/refine/types.js";

type SideTab = "chat" | "storyboard" | "assets" | "versions" | "export" | "refine";
/** A video to open, on the tab that shows what was asked for (a Generations row's job: a request, an export, a loop). */
export interface MographShow {
  videoId: string;
  tab: "chat" | "export" | "refine";
}
const noWarnings = (): void => undefined;
const NO_REFERENCES: PromptReference[] = [];
const NO_SHOTS: PickableShot[] = [];
const NO_CATEGORIES: Array<{ id: string; name: string }> = [];

/** What main said went wrong, without Electron's wrapping. */
const ipcError = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/** A dialog or menu on screen owns the keyboard (one left open in a hidden view does not count). */
const dialogIsOpen = (): boolean => Array.from(document.querySelectorAll('.modal-backdrop, [aria-modal="true"], [role="menu"]')).some((el) => el.getClientRects().length > 0);

/** "Where is it on the timeline?": the numpad's period, or the one beside the letters. (With NumLock off the numpad key is Delete.) */
const isFindKey = (e: { key: string; code?: string }): boolean => e.key === "." || (e.code === "NumpadDecimal" && e.key !== "Delete");

/** The keys the editor uses when focus is not in a text field. */
export function isEditorKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean }): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod) return key === "z" || key === "y";
  return isFindKey(e) || [" ", "delete", "backspace", "arrowleft", "arrowright", "home", "end", "escape"].includes(key);
}

function TimeReadout({ clock, durationMs, fps }: { clock: ReturnType<typeof createClock>; durationMs: number; fps: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const show = (ms: number): void => {
      if (ref.current) ref.current.textContent = `${formatTime(ms)} / ${formatTime(durationMs)} · frame ${Math.round((ms / 1000) * fps)}`;
    };
    show(clock.get());
    return clock.subscribe(show);
  }, [clock, durationMs, fps]);
  return <span className="mg-time" ref={ref} data-testid="mograph-time" />;
}

/** What "Use production brand" hands the assistant, in a sentence (the switch's tooltip). */
export function brandWords(brand: ProductionBrand): string {
  const parts = [brand.colors.length ? `colors (${brand.colors.join(", ")})` : "", brand.font ? `font (${brand.font})` : "", brand.styles.length ? `Design styles (${brand.styles.map((s) => s.name).join(", ")})` : ""].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `On: the assistant uses the production's ${list}, set in Design. Off: it chooses its own.`;
}

/** Undo/Redo of the video, for the host's header buttons (the Production Assistant's Undo/Redo act on the video while
 *  Mograph Suite is in front). */
export interface PanelUndo {
  canUndo: boolean;
  canRedo: boolean;
  undo(): void;
  redo(): void;
}

export function MographWorkspace({ productionId, active, model, references = NO_REFERENCES, categories = NO_CATEGORIES, brand = null, shots = NO_SHOTS, show = null, onUndo, onPopOut, onPutBack }: { /** Open the suite in a window of its own, on this video (its edits written first). */ onPopOut?: (videoId: string | null) => void; /** In that window: close it, and the suite is back in the main window. */ onPutBack?: () => void; /** A Generations row's video, and the tab that shows its job (each click a new object). */ show?: MographShow | null; /** The production whose videos these are. */ productionId: string; active: boolean; model: string; /** The production's references, for the chat's @ tags. */ references?: PromptReference[]; /** The production's reference categories, for "Save as reference…". */ categories?: Array<{ id: string; name: string }>; /** The production's brand (Design), for "Use production brand"; null: it has none, and the switch is not shown. */ brand?: ProductionBrand | null; /** The production's shots, for the Export tab's "Use in storyboard". */ shots?: PickableShot[]; /** Told the video's Undo/Redo as they change, and null on unmount. */ onUndo?: (u: PanelUndo | null) => void }) {
  const ctl = useMographProject(productionId);
  const { spec } = ctl;
  const clock = useMemo(() => createClock(), []);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [loopRegion, setLoopRegion] = useState<LoopRegion | null>(null);
  const [selected, setSelected] = useState<KeyframeRef[]>([]);
  const [selectedElement, setSelectedElement] = useState<string | null>(null);
  /** The text whose words are being typed over it in the preview. */
  const [editingText, setEditingText] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [graph, setGraph] = useState(false);
  const [side, setSide] = useState<SideTab>("chat");
  /** The last `show` acted on. */
  const shownRef = useRef<typeof show>(null);
  // A Generations row: its video (when it is still in the list), on the tab that shows the job. Once the first load
  // is over, so the last video opened does not replace it.
  useEffect(() => {
    if (!show || show === shownRef.current || ctl.loading) return;
    shownRef.current = show;
    if (ctl.meta?.id !== show.videoId && ctl.list.some((m) => m.id === show.videoId)) void ctl.open(show.videoId);
    setSide(show.tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, ctl.loading]);
  /** The Refine tab was opened: its panel stays mounted (hidden) from then on, so its live lines survive a look at another tab. */
  const [refineSeen, setRefineSeen] = useState(false);
  useEffect(() => {
    if (side === "refine") setRefineSeen(true);
  }, [side]);
  /** Mograph Suite's agent asked for a loop of a video ("keep improving this"): the Refine tab opens on it, pre-filled. */
  const [refinePrefill, setRefinePrefill] = useState<RefineSetupPrefill | null>(null);
  useRefineOpenSetup(productionId, ["mograph"], (setup) => {
    if (ctl.meta?.id !== setup.subject.id && ctl.list.some((m) => m.id === setup.subject.id)) void ctl.open(setup.subject.id);
    setRefinePrefill(setup);
    setSide("refine");
  });
  const [warnings, setWarnings] = useState<string[]>([]);
  /** A quicker preview: no bloom, half the particles. Only the preview; an export chooses for itself. */
  const [draft, setDraft] = useState(false);
  /** A saved version shown beside the current video. */
  const [compare, setCompare] = useState<MographVersion | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const timeline = useRef<TimelineControl>(null);
  /** The video as it was when the Length field was entered (see the field). */
  const lengthBase = useRef<MographSpec | null>(null);
  const projectId = ctl.meta?.id ?? null;
  const readOnly = ctl.busy;
  const durationMs = spec?.meta.durationMs ?? 0;

  // A different project, or a spec that no longer has the selected keyframe: clear what was selected.
  useEffect(() => {
    setSelected([]);
    setSelectedElement(null);
    setEditingText(null);
    setLoopRegion(null);
    setPlaying(false);
    setCompare(null);
    clock.set(0);
  }, [projectId, clock]);
  // The selection is by place in the spec: when keyframes come or go, follow the selected ones to their new place.
  const selectedIn = useRef(spec);
  useEffect(() => {
    const before = selectedIn.current;
    selectedIn.current = spec;
    if (!spec || !before || before === spec) return;
    setSelected((now) => {
      const next = followKeyframes(before, spec, now);
      return JSON.stringify(next) === JSON.stringify(now) ? now : next;
    });
  }, [spec]);
  useEffect(() => {
    if (selectedElement && spec && !spec.elements.some((e) => e.id === selectedElement)) setSelectedElement(null);
    // The text typed over is gone (undone, taken out by the assistant), or the assistant has started: the field closes, keeping what was typed.
    if (editingText && (readOnly || spec?.elements.find((e) => e.id === editingText)?.type !== "text")) setEditingText(null);
    if (spec && clock.get() > spec.meta.durationMs) clock.set(spec.meta.durationMs);
    if (spec && loopRegion && loopRegion.endMs > spec.meta.durationMs) setLoopRegion(null);
  }, [spec, selectedElement, editingText, readOnly, loopRegion, clock]);

  // Playback: one animation-frame loop moves the clock; the stage and the playhead follow it.
  const loopRef = useRef({ loop, loopRegion, durationMs });
  loopRef.current = { loop, loopRegion, durationMs };
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      const { loop: l, loopRegion: r, durationMs: d } = loopRef.current;
      const next = advance({ timeMs: clock.get(), playing: true }, now - last, d, l, r);
      last = now;
      clock.set(next.timeMs);
      if (!next.playing) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, clock]);
  // Hidden tab: nothing should keep playing behind another view.
  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

  // A request that ends with a new storyboard revision waiting for approval opens the Storyboard tab.
  // (A video opened with one waiting does not: its tab has the dot.)
  const boardRev = ctl.storyboard ? currentRevision(ctl.storyboard).rev : 0;
  const boardWaits = !!ctl.storyboard && ctl.storyboard.status !== "approved";
  const seenBoard = useRef<{ project: string | null; rev: number }>({ project: null, rev: 0 });
  useEffect(() => {
    const seen = seenBoard.current;
    if (seen.project !== projectId) seenBoard.current = { project: projectId, rev: boardRev };
    else if (!ctl.busy) {
      if (boardWaits && boardRev > seen.rev) setSide("storyboard");
      seen.rev = Math.max(seen.rev, boardRev);
    }
  }, [projectId, boardRev, boardWaits, ctl.busy]);

  // The voiceover follows the playhead.
  const voiceFile = spec?.voiceover?.file ?? null;
  // A new take is written under the same name: the address must change with the file, or the preview plays the old one.
  const voiceAsset = voiceFile ? ctl.assets.find((a) => a.rel === voiceFile) : undefined;
  const voiceStamp = `${voiceAsset?.mtimeMs ?? 0}-${voiceAsset?.bytes ?? 0}`;
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!playing || !voiceFile) {
      audio.pause();
      return;
    }
    audio.currentTime = clock.get() / 1000;
    void audio.play().catch(() => undefined);
    return clock.subscribe((ms) => {
      if (Math.abs(audio.currentTime * 1000 - ms) > 150) audio.currentTime = ms / 1000;
    });
  }, [playing, voiceFile, clock]);

  const scrub = useCallback(
    (ms: number) => {
      setPlaying(false);
      clock.set(ms);
    },
    [clock]
  );
  const togglePlay = useCallback(() => {
    setPlaying((p) => {
      if (!p && !loopRef.current.loop && clock.get() >= loopRef.current.durationMs) clock.set(0);
      return !p;
    });
  }, [clock]);

  const deselect = useCallback(() => {
    setSelected([]);
    setSelectedElement(null);
  }, []);
  /** Type a text's words over it: the playhead stops (the field is laid over the text as it is now) and the text is selected. */
  const editText = useCallback((id: string) => {
    setPlaying(false);
    setSelected([]);
    setSelectedElement(id);
    setEditingText(id);
  }, []);

  const { edit, seal, undo, redo } = ctl;

  // The host's Undo/Redo (the Production Assistant's header) act on the video: one pair, in one place.
  const canUndo = ctl.canUndo && !readOnly;
  const canRedo = ctl.canRedo && !readOnly;
  useEffect(() => {
    onUndo?.({ canUndo, canRedo, undo, redo });
  }, [onUndo, canUndo, canRedo, undo, redo]);
  useEffect(() => () => onUndo?.(null), [onUndo]);

  // The current preview's stage and the spec it last drew: a change of parent asks it where things are on screen.
  const shown = useRef<{ client: StageClient | null; spec: MographSpec | null }>({ client: null, spec: null });
  const onShown = useRef(new Set<() => void>());
  const onDrawn = useCallback((client: StageClient | null, drawnSpec: MographSpec | null) => {
    shown.current = { client, spec: drawnSpec };
    for (const f of [...onShown.current]) f();
  }, []);
  /** The stage once it shows `target` (null when it does not within a moment: the change is then made without it). */
  const stageShowing = useCallback(
    (target: MographSpec): Promise<StageClient | null> =>
      new Promise((resolve) => {
        const check = (): void => {
          const { client, spec: drawnSpec } = shown.current;
          if (client && drawnSpec === target) finish(client);
        };
        const timer = window.setTimeout(() => finish(null), 1500);
        const finish = (client: StageClient | null): void => {
          window.clearTimeout(timer);
          onShown.current.delete(check);
          resolve(client);
        };
        onShown.current.add(check);
        check();
      }),
    []
  );
  const latest = useRef({ spec, readOnly, projectId });
  latest.current = { spec, readOnly, projectId };
  /**
   * How many changes of parent have been made. One made while another waited for the stage is not in `latest` until
   * the next render: the waiting one, made on the video as it was, would undo it.
   */
  const reparents = useRef(0);
  /**
   * Change an object's parent, or remove objects (their children stay, with the removed one's parent), as one step
   * of undo, keeping what changes parent where it is on screen at the playhead: when something moves to another
   * parent, playback stops and the stage, once it shows this video, says where the spaces are. If another video is
   * opened meanwhile, nothing is done; if this one changes meanwhile, nothing is done and the artist is told.
   */
  const reparent = useCallback(
    async (change: Reparent): Promise<void> => {
      const base = latest.current.spec;
      const project = latest.current.projectId;
      if (!base || latest.current.readOnly) return;
      const made = reparents.current;
      const moves = movesOf(base, change);
      let frames: Record<string, Keep | null> | null = {};
      if (moves.length) {
        setPlaying(false);
        const at = clock.get();
        const client = await stageShowing(base);
        if (latest.current.projectId !== project) return;
        frames = client ? await client.parentFrames(moves, at).catch(() => null) : null;
        if (latest.current.projectId !== project) return;
      }
      if (latest.current.readOnly) return;
      if (latest.current.spec !== base || reparents.current !== made) {
        ctl.setNotice("The video changed before that could be done. Try again.");
        return;
      }
      const r = reparentEdit(base, change, frames);
      if (r.error) {
        ctl.setNotice(r.error);
        return;
      }
      if (r.spec === base) return;
      reparents.current++;
      edit(() => r.spec);
      seal();
      if (r.notice) ctl.setNotice(r.notice);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clock, edit, seal, stageShowing, ctl.setNotice]
  );
  /** Keys whose press this editor kept to itself, until they are released. */
  const keptKeys = useRef(new Set<string>());
  useEffect(() => {
    if (!active || !spec) return;
    const frame = 1000 / spec.meta.fps;
    const onKey = (e: KeyboardEvent): void => {
      if (dialogIsOpen()) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      // Numpad minus and plus close and open every row of the timeline, only with the pointer over it. Typing in a
      // field they type; a slider, checkbox or list that kept the focus takes no minus or plus, so it does not stop them.
      const fold = foldKey(e);
      if (fold && !takesText(e.target as Element | null) && timeline.current?.isPointerOver()) {
        e.preventDefault();
        e.stopPropagation();
        keptKeys.current.add(key);
        timeline.current.setAllOpen(fold === "open");
        return;
      }
      if (isTyping(e.target)) return;
      // The other views stay mounted behind this one and listen for the same
      // keys on the window (Production's undo, the animatic's Space, the node
      // graph's Delete). While Mograph is showing, its keys are its alone.
      if (isEditorKey(e)) {
        e.stopPropagation();
        keptKeys.current.add(key);
      }
      if (mod && key === "z") {
        e.preventDefault();
        if (readOnly) return;
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        if (!readOnly) redo();
      } else if (!mod && e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (!mod && (e.key === "Delete" || e.key === "Backspace") && selected.length && !readOnly) {
        e.preventDefault();
        const sel = selected;
        setSelected([]);
        edit((s) => removeKeyframes(s, sel));
        seal();
      } else if (!mod && e.key === "ArrowLeft") {
        e.preventDefault();
        scrub(Math.max(0, clock.get() - frame));
      } else if (!mod && e.key === "ArrowRight") {
        e.preventDefault();
        scrub(Math.min(spec.meta.durationMs, clock.get() + frame));
      } else if (!mod && e.key === "Escape") {
        deselect();
      } else if (!mod && isFindKey(e)) {
        e.preventDefault();
        timeline.current?.find();
      } else if (!mod && e.key === "Home") {
        scrub(0);
      } else if (!mod && e.key === "End") {
        scrub(spec.meta.durationMs);
      }
    };
    // The release of a key this editor kept is kept too (the animatic listens for Space being released).
    const onKeyUp = (e: KeyboardEvent): void => {
      if (keptKeys.current.delete(e.key.toLowerCase())) e.stopPropagation();
    };
    // Capture phase: before any window listener of a hidden view.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [active, spec, readOnly, selected, edit, seal, undo, redo, togglePlay, scrub, deselect, clock]);

  const assetsKey = useMemo(() => ctl.assets.map((a) => `${a.rel}:${a.bytes}`).join("|"), [ctl.assets]);

  const named = (v: string): string | null => (v.trim() ? null : "Enter a name.");
  /** A new video, named first; `message` (from the start card) goes to the assistant once it is made. False: no name was given. */
  const newVideo = async (message: string | null = null): Promise<boolean> => {
    const title = await askName({ title: "Name the new video", initial: message ? titleFrom(message) : "", confirmLabel: "Create", validate: named });
    if (!title) return false;
    try {
      await ctl.create(title.trim());
    } catch (e) {
      ctl.setNotice(ipcError(e));
      return false;
    }
    setSide("chat");
    if (message) await ctl.send(message);
    return true;
  };
  const rename = async (id: string, current: string): Promise<void> => {
    const title = await askName({ title: "Rename video", initial: current, confirmLabel: "Rename", validate: named });
    if (!title) return;
    ctl.setList(await window.cascade.renameMograph(id, title.trim()));
    if (id === projectId) ctl.setMeta((m) => (m ? { ...m, title: title.trim() } : m));
  };
  const remove = async (id: string, title: string): Promise<void> => {
    const ok = await confirmDestructive({ title: `Delete "${title}"?`, body: "The video leaves this production's list. Its files stay in the production's folder (mograph and out/mograph).", confirmLabel: "Delete" });
    if (!ok) return;
    try {
      const metas = await window.cascade.deleteMograph(id);
      forgetClosedRows(id);
      ctl.setList(metas);
      if (id === projectId) {
        // The last one gone: the start card, not a video nobody named.
        if (metas[0]) await ctl.open(metas[0].id);
        else ctl.close();
      }
    } catch (e) {
      ctl.setNotice(ipcError(e));
    }
  };

  const files = useAssetImport(ctl);
  /** A file of the production in the video's assets (a copy made before, of the same file, is used again); null: it failed, and the notice says why. */
  const fromProduction = async (key: string): Promise<MographAsset | null> => {
    if (!projectId) return null;
    try {
      return await window.cascade.addMographFromProduction(projectId, key);
    } catch (e) {
      ctl.setNotice(ipcError(e));
      return null;
    }
  };
  /** A file of the production into the video at the playhead, as an asset goes in (unless another video was opened, or the assistant started, meanwhile). */
  const insertFromProduction = async (key: string): Promise<void> => {
    const project = projectId;
    const asset = await fromProduction(key);
    if (asset && latest.current.projectId === project && !latest.current.readOnly) insert(asset);
  };
  // The whole side panel takes files, whichever tab is open: the Assets tab opens to show where they go. (A file of
  // the production dropped there joins the assets.)
  const sideDrop = useDropTarget(
    (dt) => isFileDrag(dt) || (side === "assets" && (isChatDrag(dt) || isProductionDrag(dt))),
    (dt) => {
      if (isProductionDrag(dt)) void fromProduction(dt.getData(PRODUCTION_DRAG)).then((a) => a && files.setFound(a.rel));
      else if (isChatDrag(dt)) files.setFound(dt.getData(CHAT_DRAG));
      else files.addFiles(dt.files);
    },
    () => setSide("assets")
  );
  const insertDropped = (dt: DataTransfer): void => {
    if (isProductionDrag(dt)) {
      void insertFromProduction(dt.getData(PRODUCTION_DRAG));
      return;
    }
    const asset = ctl.assets.find((a) => a.rel === dt.getData(ASSET_DRAG));
    if (asset) insert(asset);
  };
  const stageDrop = useDropTarget((dt) => !readOnly && isVideoDrag(dt), insertDropped);

  if (ctl.loading) return <div className="mg-root mg-loading">Loading…</div>;
  if (!spec || !ctl.meta) return <StartCard model={model} references={references} notice={ctl.notice} onStart={newVideo} />;
  const meta = ctl.meta;

  /** Put something new in the video at the playhead and select it. */
  const place = (name: string, add: (s: MographSpec, id: string, atMs: number) => MographSpec): void => {
    const id = newElementId(spec, name);
    const at = clock.get();
    setPlaying(false);
    edit((s) => add(s, id, at));
    seal();
    setSelected([]);
    setSelectedElement(id);
  };
  const insert = (asset: MographAsset): void => place(asset.name, (s, id, at) => addAsset(s, id, asset, at));
  const insertBuiltIn = (kind: "lottie" | "particles", name: string): void => place(name, (s, id, at) => addBuiltIn(s, id, kind, name, at));
  /** What "draft" leaves out is only there with post-processing or particles. */
  const hasHeavy = !!spec.post || spec.elements.some((e) => e.type === "particles");
  const quality = draft && hasHeavy ? "draft" : "final";
  const object = selected.length ? undefined : spec.elements.find((e) => e.id === selectedElement);
  /** A video the storyboard's shots can be found in (not the starter title card of a new project). */
  const hasVideo = !needsStoryboard({ versions: ctl.versions, spec });
  const file = ctl.assets.find((a) => object && a.rel === object.src);

  return (
    <div className="mg-root" data-testid="mograph-root" data-storyboard={storyboardState(ctl.storyboard, ctl.storyboardNeeded)} data-project-id={ctl.meta.id}>
      <section className="mg-center">
        <header className="mg-head">
          <VideoMenu list={ctl.list} currentId={meta.id} title={meta.title} onOpen={(id) => void ctl.open(id)} onRename={() => void rename(meta.id, meta.title)} onDelete={() => void remove(meta.id, meta.title)} />
          {/* The approach, once the assistant has written the video (the starter card has none worth naming). */}
          <span className="mg-dim mg-head-facts" title={hasVideo ? spec.approach.reason : undefined} data-testid="mograph-facts">
            {outputSize(spec).width} × {outputSize(spec).height} · {spec.meta.fps} fps{hasVideo ? ` · ${APPROACH_WORDS[spec.approach.id]}` : ""}
          </span>
          <span className="mg-spacer" />
          {brand && (
            <label className="mg-check-inline mg-brand" title={brandWords(brand)} data-testid="mograph-brand">
              <input type="checkbox" checked={ctl.useBrand} onChange={(e) => void ctl.setUseBrand(e.target.checked)} />
              Use production brand
              {brand.colors.length > 0 && (
                <span className="mg-swatches" aria-hidden="true">
                  {brand.colors.map((c) => (
                    <span key={c} style={{ background: c }} />
                  ))}
                </span>
              )}
            </label>
          )}
          <button className="mg-btn" onClick={() => void newVideo()} data-testid="mograph-new-video" title="Start another video in this production">
            New video
          </button>
          {onPopOut && (
            <button className="mg-btn" onClick={() => void ctl.flush().then(() => onPopOut(meta.id))} data-testid="mograph-pop-out" title="Open Mograph Suite in a separate window you can move to another monitor">
              Pop out
            </button>
          )}
          {onPutBack && (
            <button className="mg-btn" onClick={onPutBack} data-testid="mograph-put-back" title="Close this window: Mograph Suite goes back to the main window">
              Put back
            </button>
          )}
        </header>
        <div className={"mg-stages" + (compare ? " compare" : "") + (stageDrop.over ? " mg-drop" : "")} {...stageDrop.on}>
          {compare && <StageView key="compare" spec={compare.spec} assetBase={ctl.meta.assetBase} clock={clock} assetsKey={assetsKey} onWarnings={noWarnings} caption={`Version: ${compare.label}`} quality={quality} testId="mograph-stage-compare" />}
          <StageView
            key="current"
            spec={spec}
            assetBase={ctl.meta.assetBase}
            clock={clock}
            assetsKey={assetsKey}
            onWarnings={setWarnings}
            caption={compare ? "Current" : undefined}
            playing={playing}
            quality={quality}
            onBlank={deselect}
            onDrawn={onDrawn}
            overlay={(client, scale, drawn) => (
              <>
                <Gizmo
                  client={client}
                  scale={scale}
                  drawn={drawn}
                  spec={spec}
                  clock={clock}
                  selected={selectedElement}
                  keyframes={selected}
                  onSelect={(id) => (id ? setSelectedElement(id) : deselect())}
                  readOnly={readOnly}
                  edit={edit}
                  seal={seal}
                  onGrab={() => setPlaying(false)}
                  editing={editingText}
                  onEditText={editText}
                />
                {editingText && (
                  <TextEditor key={editingText} client={client} scale={scale} drawn={drawn} spec={spec} id={editingText} readOnly={readOnly} edit={edit} seal={seal} cancelEdit={ctl.cancelEdit} notice={ctl.setNotice} onClose={() => setEditingText(null)} />
                )}
              </>
            )}
          />
        </div>
        {(ctl.notice || warnings.length > 0 || readOnly) && (
          <div className="mg-notices">
            {readOnly && <span className="mg-dim">The assistant is changing this video. Editing is paused until it finishes.</span>}
            {ctl.notice && <span className="mg-warn">{ctl.notice}</span>}
            {warnings.map((w) => (
              <span key={w} className="mg-warn">
                {w}
              </span>
            ))}
          </div>
        )}

        <div className="mg-transport" role="toolbar" aria-label="Playback">
          <button className="mg-btn primary" onClick={togglePlay} aria-pressed={playing} data-testid="mograph-play" title="Play or pause (Space)">
            {playing ? "Pause" : "Play"}
          </button>
          <TimeReadout clock={clock} durationMs={durationMs} fps={spec.meta.fps} />
          <label className="mg-check-inline" title="Repeat playback. With a marked section, only that section repeats.">
            <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop
          </label>
          {loopRegion ? (
            <button className="mg-btn" onClick={() => setLoopRegion(null)} title="Loop the whole video again" data-testid="mograph-loop-clear">
              Section {formatTime(loopRegion.startMs)} to {formatTime(loopRegion.endMs)} ×
            </button>
          ) : (
            <span className="mg-dim mg-loop-hint">Shift-drag on the ruler to loop a section</span>
          )}
          {hasHeavy && (
            <label className="mg-check-inline" title="A quicker preview: no glow (bloom) and half the particles. Exports are not affected: choose their quality in the Export tab.">
              <input type="checkbox" checked={draft} data-testid="mograph-draft" onChange={(e) => setDraft(e.target.checked)} /> Draft preview
            </label>
          )}
          <span className="mg-spacer" />
          <label className="mg-field mg-inline">
            <span>Length (s)</span>
            <input
              type="number"
              min={0.1}
              max={600}
              step={0.5}
              disabled={readOnly}
              value={Math.round(durationMs / 10) / 100}
              data-testid="mograph-length"
              onFocus={() => {
                lengthBase.current = spec;
              }}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v) || v < 0.1 || v > 600) return;
                // Typing "15" passes through "1". Each value is applied to the video as it was
                // when the field was entered, so a passing short length cannot cut keyframes for good.
                const base = lengthBase.current ?? spec;
                lengthBase.current = base;
                edit(() => setDuration(base, v * 1000), "duration");
              }}
              onBlur={() => {
                lengthBase.current = null;
                seal();
              }}
            />
          </label>
          <label className="mg-field mg-inline" title="The size of the recorded video. The layout stays the same; a higher resolution is sharper and takes longer to export.">
            <span>Resolution</span>
            <select
              disabled={readOnly}
              value={spec.meta.resolution ?? Math.min(spec.meta.width, spec.meta.height)}
              data-testid="mograph-resolution"
              onChange={(e) => {
                const v = Number(e.target.value);
                edit((s) => setResolution(s, v));
                seal();
                e.currentTarget.blur(); // Space plays again instead of reopening the list
              }}
            >
              {resolutionChoices(spec).map((c) => (
                <option key={c.value} value={c.value}>
                  {c.width} × {c.height}
                </option>
              ))}
            </select>
          </label>
          <label className="mg-field mg-inline" title="Frames per second of the recorded video">
            <span>Frame rate</span>
            <select
              disabled={readOnly}
              value={spec.meta.fps}
              data-testid="mograph-fps"
              onChange={(e) => {
                const v = Number(e.target.value);
                edit((s) => setFps(s, v));
                seal();
                e.currentTarget.blur();
              }}
            >
              {[...new Set([...FRAME_RATES, spec.meta.fps])]
                .sort((a, b) => a - b)
                .map((v) => (
                  <option key={v} value={v}>
                    {v} fps
                  </option>
                ))}
            </select>
          </label>
          <label className="mg-field mg-inline">
            <span>Zoom</span>
            <input type="range" min={ZOOM_MIN} max={ZOOM_MAX} step={0.25} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Timeline zoom" title="The wheel over the timeline zooms too, around the playhead" />
          </label>
          <button className={"mg-btn" + (graph ? " on" : "")} aria-pressed={graph} onClick={() => setGraph(!graph)} title="Show the selected property as a curve over time: its value or its speed" data-testid="mograph-graph-toggle">
            Graph
          </button>
        </div>

        <div className={"mg-lower" + (graph ? " graph" : "")}>
          <Timeline
            projectId={ctl.meta.id}
            spec={spec}
            assets={ctl.assets}
            clock={clock}
            readOnly={readOnly}
            selected={selected}
            onSelect={setSelected}
            selectedElement={selectedElement}
            onSelectElement={setSelectedElement}
            loopRegion={loopRegion}
            onLoopRegion={(r) => {
              setLoopRegion(r);
              if (r) setLoop(true);
            }}
            onScrub={scrub}
            onDropAsset={insertDropped}
            edit={edit}
            seal={seal}
            onReparent={reparent}
            notice={ctl.setNotice}
            zoom={zoom}
            onZoom={setZoom}
            graph={graph}
            control={timeline}
          />
          {/* Always here, whatever is selected: the tracks beside it never move. */}
          <aside className="mg-props" aria-label="Properties" data-testid="mograph-properties">
            {/* (No key: it keeps no state, and a text's inspector beside it is keyed by the same id.) */}
            {selectedElement && <ParentPicker spec={spec} id={selectedElement} readOnly={readOnly} onReparent={reparent} />}
            {selected.length > 0 && <KeyframeInspector spec={spec} clock={clock} selected={selected} readOnly={readOnly} edit={edit} seal={seal} onSelect={setSelected} />}
            {object?.type === "text" && <TextInspector key={object.id} el={object} spec={spec} readOnly={readOnly} edit={edit} seal={seal} cancelEdit={ctl.cancelEdit} notice={ctl.setNotice} />}
            {object?.type === "video" && <ClipInspector clip={object} hasAudio={!!file?.hasAudio} readOnly={readOnly} edit={edit} seal={seal} />}
            {(object?.type === "lottie" || object?.type === "particles") && <LayerInspector el={object} durationMs={durationMs} readOnly={readOnly} edit={edit} seal={seal} />}
            {object && is3dElement(object) && <Object3dInspector el={object} spec={spec} animations={file?.animations ?? []} clock={clock} readOnly={readOnly} edit={edit} seal={seal} />}
            {/* (Hidden by the styles after one of these.) */}
            <p className="mg-props-empty">Select a keyframe to see its properties.</p>
          </aside>
        </div>
        {voiceFile && <audio ref={audioRef} src={`${ctl.meta.assetBase}${encodeURIComponent(voiceFile)}?v=${voiceStamp}`} preload="auto" />}
      </section>

      <aside className={"mg-side" + (sideDrop.over ? " mg-drop" : "")} {...sideDrop.on}>
        <nav className="mg-side-tabs" role="tablist" aria-label="Mograph panels">
          {(["chat", "storyboard", "assets", "versions", "export", "refine"] as const).map((t) => {
            const name = t === "chat" ? "Assistant" : t === "storyboard" ? "Storyboard" : t === "assets" ? "Assets" : t === "versions" ? "Versions" : t === "export" ? "Export" : "Refine";
            // The dot and the count are never cut: in a narrow panel the name gives way first.
            const badge = t === "storyboard" ? (boardWaits ? " •" : "") : t === "assets" ? ` (${ctl.assets.filter((a) => a.kind !== "audio").length})` : t === "versions" ? ` (${ctl.versions.length})` : "";
            // (The title is the whole label.)
            const title = t === "storyboard" && boardWaits ? "Storyboard: waiting for your approval" : name + badge;
            return (
              <button key={t} role="tab" aria-selected={side === t} className={"mg-side-tab" + (side === t ? " active" : "")} title={title} onClick={() => setSide(t)} onDragEnter={(e) => t === "assets" && isChatDrag(e.dataTransfer) && setSide(t)}>
                <span className="mg-side-tab-name">{name}</span>
                {badge && <span className="mg-side-tab-badge">{badge}</span>}
              </button>
            );
          })}
        </nav>
        <div className="mg-side-body" hidden={side !== "chat"}>
          <ChatPanel
            ctl={ctl}
            model={model}
            references={references}
            onAttach={() => {
              if (projectId) files.run(files.show(window.cascade.addMographAssets(projectId)));
            }}
            onReviewStoryboard={() => setSide("storyboard")}
          />
        </div>
        {/* Always here, like the chat, so moves not saved yet and words being typed survive a look at another tab; made anew for each project. */}
        <div className="mg-side-body" hidden={side !== "storyboard"}>
          <StoryboardPanel key={ctl.meta?.id ?? ""} ctl={ctl} spec={spec} onSeek={hasVideo ? (ms) => scrub(Math.min(ms, durationMs)) : undefined} onOpenChat={() => setSide("chat")} references={references} model={model} />
        </div>
        {side === "assets" && (
          <div className="mg-side-body">
            <AssetsPanel ctl={ctl} files={files} onInsert={insert} onInsertBuiltIn={insertBuiltIn} onInsertFromProduction={(key) => void insertFromProduction(key)} />
          </div>
        )}
        {side === "versions" && (
          <div className="mg-side-body">
            <VersionsPanel ctl={ctl} spec={spec} compare={compare} onCompare={setCompare} />
          </div>
        )}
        {side === "export" && (
          <div className="mg-side-body">
            <ExportPanel ctl={ctl} spec={spec} clock={clock} shots={shots} productionId={productionId} references={references} categories={categories} />
          </div>
        )}
        {(refineSeen || side === "refine") && (
          <div className="mg-side-body" hidden={side !== "refine"} data-testid="mograph-refine">
            <div className="mg-refine">
              <RefinePanel key={`refine:${meta.id}`} productionId={productionId} backend="mograph" subject={{ id: meta.id, label: meta.title }} defaultBrief={defaultBrief("mograph", meta.title)} references={references} prefill={refinePrefill?.subject.id === meta.id ? refinePrefill : null} />
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
