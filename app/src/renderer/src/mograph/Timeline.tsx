/**
 * The visual timeline: one row per animated property, a marker per keyframe.
 * Dragging a marker retimes that keyframe; the spec changes and the stage
 * redraws from it, so nothing but data is ever edited here.
 *
 * Objects (and folders of objects) close to a single row with all their
 * keyframes combined. Keyframes are selected with a click, Shift- or Ctrl-click,
 * or a box drawn over them, and everything selected is edited together.
 *
 * Every object and folder has a block: when it is on screen. Drag an end of it to trim it.
 *
 * The top row is in front. Drag an object's (or a folder's) name up or down to
 * change what is in front of what.
 *
 * Drag on the ruler to scrub. Shift-drag on the ruler to mark a section to loop.
 *
 * The wheel zooms, around the playhead (`timeline-view.ts`); Shift+wheel and the scrollbars scroll. With the pointer
 * over the timeline, numpad minus closes every row and numpad plus opens every row (the workspace's keys).
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { askName } from "../components/NamePromptDialog.js";
import { clipTiming, isClip, moveClip, trimClip } from "../../../shared/mograph/clip.js";
import { easeLabel } from "../../../shared/mograph/easing.js";
import { folderTag, moveLayers, renameFolder, setColorTag, setFolder, setFolderTag, setHidden, trimBlock } from "../../../shared/mograph/elements.js";
import { gsapSteps } from "../../../shared/mograph/gsap-block.js";
import { addTrack, freeProperties, moveKeyframes, removeTrack, snapToFrame, upsertKeyframe, type KeyframeRef } from "../../../shared/mograph/ops.js";
import { formatTime, normalizeLoop, type LoopRegion } from "../../../shared/mograph/playback.js";
import { dropTarget, folderKey, foldersOf, listedFolder, moments, objectKey, rowKeys, timelineRows, type DropTarget } from "../../../shared/mograph/rows.js";
import { blockOf, liveSpans } from "../../../shared/mograph/span.js";
import { COLOR_TAGS, LIMITS, own, type ColorTag, type MographElement, type MographSpec } from "../../../shared/mograph/spec.js";
import type { MographAsset } from "../../../shared/mograph/types.js";
import { isAssetDrag, useDropTarget } from "./asset-drag.js";
import type { Clock } from "./clock.js";
import { GraphEditor } from "./GraphEditor.js";
import { adds, followPointer, has, pressed, without } from "./pointer.js";
import type { Reparent } from "./reparent.js";
import { TagMenu, type TagTarget } from "./TagMenu.js";
import { wheelZoom, zoomAnchor, zoomsTimeline } from "./timeline-view.js";
import { useClosedRows } from "./useClosedRows.js";

interface Props {
  projectId: string;
  spec: MographSpec;
  /** The project's files: a clip cannot be pulled longer than its file. */
  assets: MographAsset[];
  clock: Clock;
  readOnly: boolean;
  selected: KeyframeRef[];
  onSelect(sel: KeyframeRef[]): void;
  selectedElement: string | null;
  onSelectElement(id: string | null): void;
  loopRegion: LoopRegion | null;
  onLoopRegion(region: LoopRegion | null): void;
  onScrub(ms: number): void;
  /** An asset was dropped here. The playhead is where it was let go. */
  onDropAsset(dt: DataTransfer): void;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  /** Change an object's parent, or remove objects whose children stay: they are kept where they are on screen. */
  onReparent(change: Reparent): void | Promise<void>;
  /** Say something to the artist (why a drop was refused). */
  notice(text: string): void;
  zoom: number;
  /** The wheel zoomed the timeline to this. */
  onZoom(zoom: number): void;
  /** The graph editor is open. */
  graph: boolean;
  /** What the workspace's keys ask of the timeline. */
  control: RefObject<TimelineControl>;
}

export interface TimelineControl {
  /** Bring the selected object's track into view and point it out. */
  find(): void;
  /** Open every row (false: close every row): each object, also those inside others and in folders, and each folder. */
  setAllOpen(open: boolean): void;
  /** Whether the pointer is over the timeline. */
  isPointerOver(): boolean;
}

const TICK_STEPS = [100, 250, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000];
const NEW_FOLDER = "\u0000new";

const tickLabel = (ms: number): string => (ms % 1000 === 0 ? `${ms / 1000}s` : `${(ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2)}s`);
const refName = (r: KeyframeRef): string => `${r.track}:${r.index}`;
/** How far a row is set in, and what it is marked with: the styles read `--depth` and `--tag`. */
const looks = (depth: number, tag: ColorTag | undefined): { "data-tag"?: string; style: CSSProperties } => ({ "data-tag": tag, style: { "--depth": depth, ...(tag ? { "--tag": COLOR_TAGS[tag] } : {}) } as CSSProperties });

function Fold({ open, name, onToggle }: { open: boolean; name: string; onToggle(): void }) {
  return (
    <button className={"mg-tl-icon mg-tl-fold" + (open ? " open" : "")} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${name}`} title={open ? "Collapse to one row" : "Show every row"} onClick={onToggle}>
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4 2.5 8 6l-4 3.5" />
      </svg>
    </button>
  );
}

function Eye({ off, name, disabled, onToggle }: { off: boolean; name: string; disabled: boolean; onToggle(): void }) {
  return (
    <button className={"mg-tl-icon mg-tl-eye" + (off ? " off" : "")} aria-pressed={!off} disabled={disabled} aria-label={`${off ? "Turn on" : "Turn off"} ${name}`} title={off ? "Turned off: not in the video. Click to turn it on." : "Turn off (leaves it out of the video)"} onClick={onToggle}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
        <circle cx="8" cy="8" r="2" />
        {off && <path d="M2.5 13.5 13.5 2.5" />}
      </svg>
    </button>
  );
}

/** A list of choices behind an icon. */
function Choices({ label, title, icon, value, className = "", onChoose, children }: { label: string; title: string; icon: string; value: string; className?: string; onChoose(value: string): void; children: ReactNode }) {
  return (
    <span className={"mg-tl-icon mg-tl-choices " + className} title={title}>
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d={icon} />
      </svg>
      <select value={value} aria-label={label} onChange={(e) => onChoose(e.target.value)}>
        {children}
      </select>
    </span>
  );
}

export function Timeline({ projectId, spec, assets, clock, readOnly, selected, onSelect, selectedElement, onSelectElement, loopRegion, onLoopRegion, onScrub, onDropAsset, edit, seal, onReparent, notice, zoom, onZoom, graph, control }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(600);
  /** The names take less room in a small window, so there is some left to work in. */
  const [labelW, setLabelW] = useState(210);
  const { closed, setClosed } = useClosedRows(projectId);
  /** Objects selected together with `selectedElement` (Ctrl- or Shift-click). Forgotten when that changes elsewhere. */
  const [picked, setPicked] = useState<{ with: string; ids: string[] } | null>(null);
  /**
   * The box being drawn over keyframes, in pixels of the scrolled content, and what it selects. They are only
   * marked until the box is let go.
   */
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number; refs: KeyframeRef[] } | null>(null);
  const marked = box?.refs ?? selected;
  /**
   * The row being dragged, what letting it go would do, where the content's top is on screen and the pointer in it,
   * and how far the list is scrolled sideways (the pill and the landing line are drawn beside the names, which stay).
   */
  const [lifted, setLifted] = useState<{ row: number; target: DropTarget; top: number; y: number; left: number } | null>(null);
  /** The end of a block being dragged: its time is shown beside it. */
  const [trimming, setTrimming] = useState<string | null>(null);
  const [menu, setMenu] = useState<TagTarget | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const duration = spec.meta.durationMs;
  const frame = 1000 / spec.meta.fps;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = (): void => {
      const names = Math.round(Math.max(120, Math.min(210, el.clientWidth * 0.4)));
      setLabelW(names);
      setViewW(Math.max(80, el.clientWidth - names - 16));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const laneW = Math.round(viewW * zoom);
  const xOf = (ms: number): number => (ms / duration) * laneW;
  const msAt = (clientX: number, lane: HTMLElement): number => {
    const r = lane.getBoundingClientRect();
    return Math.max(0, Math.min(duration, ((clientX - r.left) / r.width) * duration));
  };

  // An asset dragged over the timeline takes the playhead along: it goes in there.
  const drop = useDropTarget((dt) => !readOnly && isAssetDrag(dt), onDropAsset, (e) => rulerRef.current && onScrub(snapToFrame(spec, msAt(e.clientX, rulerRef.current))));

  // The playhead follows the clock without re-rendering the rows. (Placed in the same commit as a new lane width and
  // the scroll a wheel zoom sets with it, so no frame shows it anywhere else.)
  useLayoutEffect(() => {
    const place = (ms: number): void => {
      if (playheadRef.current) playheadRef.current.style.transform = `translateX(${labelW + (ms / duration) * laneW}px)`;
    };
    place(clock.get());
    return clock.subscribe(place);
  }, [clock, duration, laneW, labelW]);

  /** A wheel zoom waiting for the lanes to take their new width: the zoom asked for, the playhead's time, and where in the view it stays. */
  const zooming = useRef<{ zoom: number; ms: number; x: number } | null>(null);
  /**
   * Where the last wheel zoom put the playhead, and where it left the view. The next notch keeps that place while
   * nothing else has moved: measured again from a view scrolled to whole pixels, it would creep notch by notch.
   */
  const placed = useRef<{ zoom: number; ms: number; x: number; left: number } | null>(null);
  const looked = useRef({ zoom, laneW, labelW, duration });
  looked.current = { zoom, laneW, labelW, duration };
  // Native and not passive: a React wheel listener cannot keep the list from scrolling.
  useEffect(() => {
    const view = scrollRef.current;
    if (!view) return;
    const onWheel = (e: WheelEvent): void => {
      if (!zoomsTimeline(e)) return;
      // Claimed also at either end of the zoom's range, so the list never scrolls instead; Ctrl+wheel is claimed too,
      // so it zooms the timeline and not the page.
      e.preventDefault();
      const now = looked.current;
      // (Notches that cancelled out before a draw left the zoom as it is: there is nothing to draw, and that place is stale.)
      const pending = zooming.current && zooming.current.zoom !== now.zoom ? zooming.current : null;
      const from = pending?.zoom ?? now.zoom;
      const next = wheelZoom(from, e, window.innerHeight);
      if (next === from) return;
      // A second notch before the lanes are drawn again keeps the place the first one took.
      if (pending) pending.zoom = next;
      else {
        const ms = clock.get();
        const last = placed.current;
        const x = last && last.zoom === now.zoom && last.ms === ms && last.left === view.scrollLeft ? last.x : zoomAnchor(now.labelW + (ms / now.duration) * now.laneW - view.scrollLeft, now.labelW, view.clientWidth);
        zooming.current = { zoom: next, ms, x };
      }
      onZoom(next);
    };
    view.addEventListener("wheel", onWheel, { passive: false });
    return () => view.removeEventListener("wheel", onWheel);
  }, [clock, onZoom]);
  // The lanes have their new width: scroll so that the playhead is where it was on screen.
  useLayoutEffect(() => {
    const view = scrollRef.current;
    const z = zooming.current;
    zooming.current = null;
    placed.current = null;
    if (!view || z?.zoom !== zoom) return;
    const left = labelW + (z.ms / duration) * laneW - z.x;
    view.scrollLeft = left;
    // At an end of the view it could not scroll that far: the playhead is elsewhere, and the next notch starts from there.
    if (Math.abs(view.scrollLeft - left) < 1) placed.current = { zoom, ms: z.ms, x: z.x, left: view.scrollLeft };
  }, [zoom, laneW, labelW, duration]);

  const ticks = useMemo(() => {
    const step = TICK_STEPS.find((s) => (s / duration) * laneW >= 64) ?? TICK_STEPS[TICK_STEPS.length - 1];
    const out: number[] = [];
    for (let t = 0; t <= duration + 0.5; t += step) out.push(t);
    return out;
  }, [duration, laneW]);

  const rows = useMemo(() => timelineRows(spec, closed), [spec, closed]);
  const live = useMemo(() => liveSpans(spec), [spec]);
  /** A keyframe outside the time its object is on screen. */
  const idle = (target: string, t: number): boolean => {
    const on = live.get(target);
    return !!on && (t < on.from - 0.5 || t > on.to + 0.5);
  };
  /** The steps of the spec's gsap block: when each runs, and what it does, in words. */
  const gsapRows = useMemo(() => (spec.gsap ? gsapSteps(spec.gsap, spec.elements) : []), [spec.gsap, spec.elements]);
  const folders = useMemo(() => foldersOf(spec), [spec]);
  const anyOpen = spec.elements.some((e) => !closed.has(objectKey(e.id)));

  // An object selected somewhere else (in the preview, or just added) is brought into view.
  const pickedHere = useRef<string | null>(null);
  const pick = (id: string | null): void => {
    pickedHere.current = id;
    onSelectElement(id);
  };
  useEffect(() => {
    if (selectedElement && pickedHere.current !== selectedElement) scrollRef.current?.querySelector(`[data-object="${selectedElement}"]`)?.scrollIntoView({ block: "nearest" });
    pickedHere.current = selectedElement;
  }, [selectedElement]);

  /** The object just looked for, pointed out for a moment. (A new value each time, so asking again points it out again.) */
  const [found, setFound] = useState<{ id: string } | null>(null);
  useImperativeHandle(control, () => ({
    find() {
      const el = spec.elements.find((e) => e.id === selectedElement);
      if (!el) return;
      const folder = listedFolder(spec, el.id);
      if (folder) setClosed([folderKey(folder)], false);
      setFound({ id: el.id });
    },
    setAllOpen(open) {
      setClosed(rowKeys(spec), !open);
    },
    isPointerOver() {
      return !!scrollRef.current?.matches(":hover");
    },
  }));
  useLayoutEffect(() => {
    const view = scrollRef.current;
    const row = found && view?.querySelector<HTMLElement>(`[data-object="${found.id}"]`);
    if (!found || !view || !row) return;
    // Its track in the middle, or from the top when it is taller than the view. (The ruler covers the first 28 px.)
    const room = view.clientHeight - 28;
    view.scrollTop = row.offsetTop - 28 - Math.max(0, (room - row.offsetHeight) / 2);
    // Its keyframes (without any: its clip) in the middle, or from the first when they do not all fit.
    const times = moments(spec, [found.id]).map((m) => m.t);
    const el = spec.elements.find((e) => e.id === found.id);
    if (!times.length && el && isClip(el)) times.push(clipTiming(el, duration).start, clipTiming(el, duration).start + clipTiming(el, duration).length);
    if (times.length) {
      const [from, to] = [xOf(times[0]), xOf(times[times.length - 1])];
      view.scrollLeft = from - Math.max(24, (view.clientWidth - labelW - (to - from)) / 2);
    }
    const timer = window.setTimeout(() => setFound(null), 2000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);

  const group = picked && picked.with === selectedElement ? picked.ids : selectedElement ? [selectedElement] : [];
  /** What an edit of one object applies to: every selected object, when it is one of them. */
  const groupOf = (id: string): string[] => (group.includes(id) ? group : [id]);
  /** The × of an object says what stays: what is inside it, unless that goes too. */
  const removeTitle = (id: string, name: string): string => {
    const going = groupOf(id);
    const stay = spec.elements.filter((e) => e.parent !== undefined && going.includes(e.parent) && !going.includes(e.id)).map((e) => e.name ?? e.id);
    if (!stay.length) return "Remove from the video (Undo brings it back)";
    const names = stay.length === 1 ? stay[0] : `${stay.slice(0, -1).join(", ")} and ${stay[stay.length - 1]}`;
    return `Remove ${name} (${names} ${stay.length === 1 ? "stays" : "stay"}). Undo brings it back.`;
  };
  const onNameClick = (e: React.MouseEvent, id: string): void => {
    if (!adds(e)) return pick(selectedElement === id && group.length === 1 ? null : id);
    const ids = group.includes(id) ? group.filter((x) => x !== id) : [...group, id];
    const lead = ids[ids.length - 1] ?? null;
    setPicked(lead ? { with: lead, ids } : null);
    pick(lead);
  };
  const apply = (fn: (s: MographSpec) => MographSpec): void => {
    edit(fn);
    seal();
  };

  /** Right-click on a track or folder: choose its color. */
  const askTag = (e: ReactMouseEvent, name: string, tag: ColorTag | undefined, change: (s: MographSpec, tag: ColorTag | null) => MographSpec): void => {
    e.preventDefault();
    if (!readOnly) setMenu({ x: e.clientX, y: e.clientY, name, tag, pick: (next) => apply((s) => change(s, next)) });
  };

  /** Ruler: plain drag scrubs; Shift-drag marks the loop section. */
  const onRulerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const lane = e.currentTarget;
    lane.setPointerCapture(e.pointerId);
    const start = msAt(e.clientX, lane);
    const marking = e.shiftKey;
    if (!marking) onScrub(snapToFrame(spec, start));
    const move = (ev: PointerEvent): void => {
      const now = msAt(ev.clientX, lane);
      if (marking) onLoopRegion(normalizeLoop(snapToFrame(spec, start), snapToFrame(spec, now), duration, frame));
      else onScrub(snapToFrame(spec, now));
    };
    const up = (): void => {
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
      lane.removeEventListener("pointercancel", up);
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
    lane.addEventListener("pointercancel", up);
  };

  const follow = (e: ReactPointerEvent<HTMLElement>, onMove: (ev: PointerEvent) => void, onEnd: (moved: boolean, cancelled: boolean) => void): void => followPointer(e, scrollRef.current, onMove, onEnd);

  /**
   * Drag a row by its name, up or down. Let go between two rows of its list, it moves there; over the middle of
   * another object's name, it goes inside that object; between the rows around the object it is inside, it comes out
   * of it, at that place (rows.ts `dropTarget`). What happens is shown while it is held.
   */
  const onHeaderDown = (e: ReactPointerEvent<HTMLElement>, index: number): void => {
    const row = rows[index];
    if (e.button !== 0 || readOnly || row.list === null || (e.target as HTMLElement).closest(".mg-tl-icon, .mg-tl-x")) return;
    const view = scrollRef.current!;
    let y = e.clientY;
    let target: DropTarget = { kind: "none" };
    const place = (): void => {
      const groups = [...view.querySelectorAll<HTMLElement>("[data-object], [data-folder]")];
      const boxes = groups.map((g) => g.getBoundingClientRect());
      // The name's own strip, not the rows of its properties under it.
      const heads = groups.map((g) => (g.querySelector(".mg-tl-el-row") ?? g).getBoundingClientRect());
      target = dropTarget(spec, rows, boxes, heads, index, y);
      const top = view.firstElementChild!.getBoundingClientRect().top;
      setLifted({ row: index, target, top, y: y - top, left: view.scrollLeft });
    };
    // Held at the top or bottom of the list, it scrolls: only as far as the rows go. The drop hint under the pointer
    // gives the view room to scroll past them; scrolling into it would take the row from under a pointer held still,
    // which takes the hint away and scrolls back, so what letting go does would change from frame to frame.
    let frame = 0;
    const scroll = (): void => {
      const box = view.getBoundingClientRect();
      const by = y < box.top + 46 ? -6 : y > box.bottom - 18 ? 6 : 0;
      const end = (view.firstElementChild as HTMLElement).offsetHeight - view.clientHeight;
      const to = by < 0 ? Math.max(0, view.scrollTop + by) : Math.min(end, view.scrollTop + by);
      if (by && (by < 0 ? to < view.scrollTop : to > view.scrollTop)) {
        view.scrollTop = to;
        place();
      }
      frame = requestAnimationFrame(scroll);
    };
    const move = (ev: PointerEvent): void => {
      y = ev.clientY;
      place();
      if (!frame) frame = requestAnimationFrame(scroll);
    };
    follow(e, move, (moved, cancelled) => {
      cancelAnimationFrame(frame);
      setLifted(null);
      const to = target;
      if (!moved || cancelled) return;
      if (to.kind === "reorder") apply((s) => moveLayers(s, row.layers, to.at));
      else if (to.kind === "into") void onReparent({ id: row.layers[0], parent: to.parent });
      else if (to.kind === "out") void onReparent({ id: row.layers[0], parent: to.parent, slot: { at: to.at, folder: to.folder } });
      else if (to.kind === "refused") notice(to.reason);
    });
  };
  /** An object's name, or its id. */
  const nameOf = (id: string | null): string => (id === null ? "" : (spec.elements.find((x) => x.id === id)?.name ?? id));
  /** Whether an object is itself inside another (going to the top level out of it, the object leaves that one too). */
  const isInside = (id: string): boolean => spec.elements.find((x) => x.id === id)?.parent !== undefined;
  /** What letting the lifted row go would do, in words (nothing for a plain move: the line shows it). */
  const hint = !lifted
    ? null
    : lifted.target.kind === "into"
      ? `Into ${nameOf(lifted.target.parent)}`
      : lifted.target.kind === "out"
        ? `Out of ${nameOf(lifted.target.from)}${lifted.target.parent ? `, into ${nameOf(lifted.target.parent)}` : isInside(lifted.target.from) ? ", to the top level" : ""}`
        : lifted.target.kind === "refused"
          ? lifted.target.reason
          : null;

  /** Drag something along its lane: `change` gets the distance in ms. One undo step per drag. */
  const dragInLane = (e: ReactPointerEvent<HTMLElement>, name: string, change: (s: MographSpec, ms: number) => MographSpec, onEnd: (moved: boolean) => void): void => {
    if (e.button !== 0) return;
    const key = `${name}:${Date.now()}`;
    const move = (ev: PointerEvent): void => {
      const ms = ((ev.clientX - e.clientX) / laneW) * duration;
      if (!readOnly) edit((s) => change(s, ms), key);
    };
    follow(e, move, (moved) => {
      if (moved) seal();
      onEnd(moved);
    });
  };

  /** A marker (one keyframe, or all of a closed row's at one instant): click selects, Shift or Ctrl adds and takes away, drag retimes everything selected. */
  const onMarkerDown = (e: ReactPointerEvent<HTMLButtonElement>, refs: KeyframeRef[], owner: string | null): void => {
    e.stopPropagation();
    const { next, removed } = pressed(e, selected, refs);
    onSelect(next);
    if (owner) pick(owner);
    if (removed) return;
    const startT = spec.tracks[refs[0].track].keyframes[refs[0].index].t;
    // A plain click on one of several selected keyframes leaves only that one selected.
    dragInLane(e, `kf:${refName(refs[0])}`, (s, ms) => moveKeyframes(s, next, refs[0], startT + ms), (moved) => !moved && !adds(e) && onSelect(refs));
  };

  /** Empty space between the keyframes: drag a box over the ones to select. A click clears the selection; under the last track, also the object's. */
  const onLanesDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const on = e.target as HTMLElement;
    if (e.button !== 0 || on.closest("button, select, .mg-clip, .mg-tl-label, .mg-tl-ruler")) return;
    const inner = e.currentTarget;
    const view = scrollRef.current!.getBoundingClientRect();
    const keep = adds(e) ? selected : [];
    const from = inner.getBoundingClientRect();
    const start = { x: e.clientX - from.left, y: e.clientY - from.top };
    let refs = keep;
    const draw = (ev: PointerEvent): void => {
      const now = inner.getBoundingClientRect();
      // Never over the labels or the ruler, which hide what is scrolled under them.
      const x = Math.max(ev.clientX, view.left + labelW) - now.left;
      const y = Math.max(ev.clientY, view.top + 28) - now.top;
      const area = { x: Math.min(start.x, x), y: Math.min(start.y, y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) };
      const inside: KeyframeRef[] = [];
      for (const marker of inner.querySelectorAll<HTMLElement>("[data-kf]")) {
        const r = marker.getBoundingClientRect();
        const cx = r.left + r.width / 2 - now.left;
        const cy = r.top + r.height / 2 - now.top;
        if (cx < area.x - 1 || cx > area.x + area.w + 1 || cy < area.y || cy > area.y + area.h) continue;
        for (const name of marker.dataset.kf!.split(" ")) {
          const [track, index] = name.split(":").map(Number);
          inside.push({ track, index });
        }
      }
      refs = [...keep, ...without(inside, keep)];
      setBox({ ...area, refs });
    };
    follow(e, draw, (moved) => {
      setBox(null);
      onSelect(refs);
      if (!moved && !adds(e) && !on.closest(".mg-tl-row")) pick(null);
    });
  };

  /** The block of an object or a folder: when it is on screen. Drag an end to trim it, and the block of a clip to move the clip. */
  const block = (el: MographElement | null, folder = "") => {
    const key = el?.id ?? folderKey(folder);
    const name = el ? (el.name ?? el.id) : `folder ${folder}`;
    const { from, to } = blockOf(el ?? own(spec.folders ?? {}, folder), duration);
    const on = (el && live.get(el.id)) ?? { from, to };
    const clip = el && isClip(el) ? el : null;
    const grab = (e: ReactPointerEvent<HTMLElement>, part: "move" | "in" | "out"): void => {
      e.stopPropagation();
      if (el) {
        onSelect([]);
        pick(el.id);
      }
      if (part !== "move" && e.button === 0) setTrimming(`${key}:${part}`);
      const end = clip ? from + clipTiming(clip, duration).length : to;
      const start = part === "out" ? end : from;
      // A video ends where its file ends. A Lottie animation holds its last frame or repeats, so its block can be any length.
      const fileMs = clip?.type === "video" ? assets.find((a) => a.rel === clip.src)?.durationMs : undefined;
      const change = (s: MographSpec, ms: number): MographSpec => {
        if (part === "move") return moveClip(s, key, start + ms);
        return clip ? trimClip(s, key, part === "in" ? "start" : "end", start + ms, fileMs) : trimBlock(s, el ? { id: el.id } : { folder }, part, start + ms);
      };
      dragInLane(e, `block:${key}`, change, () => setTrimming(null));
    };
    const at = trimming === `${key}:in` ? from : trimming === `${key}:out` ? to : null;
    return (
      <>
        <div
          className={"mg-clip" + (clip ? "" : " fixed") + (readOnly ? " locked" : "")}
          style={{ left: xOf(from), width: Math.max(4, xOf(to - from)) }}
          data-clip={key}
          title={clip ? "Drag to move it. Drag an end to trim it." : undefined}
          onPointerDown={(e) => grab(e, "move")}
        >
          {/* Not on screen here: what it is in is not. */}
          {[[from, on.from], [on.to, to]].map(([a, b], i) => b > a && <i key={i} className="mg-clip-idle" style={{ left: xOf(a - from), width: xOf(b - a) }} />)}
          <i className="mg-clip-end" style={{ left: -1 }} data-clip-end="start" title={`Drag to change when ${name} appears`} onPointerDown={(e) => grab(e, "in")} />
          <i className="mg-clip-end" style={{ right: -1 }} data-clip-end="end" title={`Drag to change when ${name} disappears`} onPointerDown={(e) => grab(e, "out")} />
        </div>
        {at !== null && (
          // On the side with room for it.
          <output className={"mg-clip-time" + (xOf(at) - (scrollRef.current?.scrollLeft ?? 0) > viewW / 2 ? " before" : "")} style={{ left: xOf(at) }} data-testid="mograph-trim-time">
            {formatTime(at)}
          </output>
        )}
      </>
    );
  };

  /** Every keyframe of a closed row, combined: one marker per instant. */
  const combined = (ids: string[], name: string, owner: string | null) =>
    moments(spec, ids).map(({ t, refs }) => (
      <button
        key={refName(refs[0])}
        className={"mg-kf mg-kf-all" + (refs.every((r) => has(marked, r)) ? " selected" : "") + (refs.every((r) => idle(spec.tracks[r.track].target, t)) ? " idle" : "")}
        style={{ left: xOf(t) }}
        data-kf={refs.map(refName).join(" ")}
        aria-label={`${name}: ${refs.length} keyframe${refs.length === 1 ? "" : "s"} at ${Math.round(t)} ms`}
        title={`${Math.round(t)} ms · ${refs.length} keyframe${refs.length === 1 ? "" : "s"}`}
        onPointerDown={(e) => onMarkerDown(e, refs, owner)}
      />
    ));

  const folderName = (title: string, initial: string, confirmLabel: string): Promise<string | null> =>
    askName({ title, initial, confirmLabel, validate: (v) => (!v.trim() ? "Enter a name." : v.trim().length > LIMITS.maxFolder ? `Use at most ${LIMITS.maxFolder} characters.` : null) });

  const onFolderChoice = async (value: string, ids: string[]): Promise<void> => {
    const name = value === NEW_FOLDER ? await folderName("New folder", "", "Create") : value;
    if (name !== null) apply((s) => setFolder(s, ids, name));
  };

  const list = (
    <div className={"mg-timeline" + (drop.over ? " mg-drop" : "")} ref={scrollRef} data-testid="mograph-timeline" {...drop.on}>
      <div className="mg-tl-inner" style={{ width: labelW + laneW + 16 }} onPointerDown={onLanesDown}>
        <div className="mg-tl-ruler-row">
          <div className="mg-tl-label mg-tl-corner">
            <span>
              {spec.elements.length} object{spec.elements.length === 1 ? "" : "s"} · {spec.tracks.length} track{spec.tracks.length === 1 ? "" : "s"}
            </span>
            <button className="mg-tl-all" data-testid="mograph-fold-all" title={anyOpen ? "Collapse every object to one row" : "Show every row of every object"} onClick={() => setClosed(spec.elements.map((e) => objectKey(e.id)), anyOpen)}>
              {anyOpen ? "Collapse" : "Expand"}
            </button>
          </div>
          <div className="mg-tl-ruler" ref={rulerRef} style={{ width: laneW }} onPointerDown={onRulerDown} title="Drag to scrub. Shift-drag to mark a section to loop." data-testid="mograph-ruler">
            {loopRegion && <div className="mg-tl-loop" style={{ left: xOf(loopRegion.startMs), width: Math.max(2, xOf(loopRegion.endMs) - xOf(loopRegion.startMs)) }} />}
            {ticks.map((t) => (
              <div key={t} className="mg-tl-tick" style={{ left: xOf(t) }}>
                <span>{tickLabel(t)}</span>
              </div>
            ))}
          </div>
        </div>

        {rows.map((row, index) => {
          // The row being dragged, and the one it would go into (or is refused by).
          const aimed = lifted && (lifted.target.kind === "into" || lifted.target.kind === "refused") && lifted.target.row === index ? ` drop-${lifted.target.kind}` : "";
          const moving = (lifted?.row === index ? " lifted" : "") + aimed;
          if (row.kind === "folder") {
            const ids = row.members.map((m) => m.id);
            const filed = row.members.filter((m) => m.folder === row.name);
            const off = filed.every((m) => m.hidden);
            const split = rows.some((r) => r !== row && r.kind === "folder" && r.name === row.name);
            const tag = folderTag(spec, row.name);
            return (
              <div key={`${folderKey(row.name)}:${row.layers[0]}`} className={"mg-tl-group mg-tl-folder" + moving + (off ? " off" : "") + (!row.open && ids.includes(selectedElement ?? "") ? " selected" : "")} data-folder={row.name} {...looks(row.depth, tag)} onContextMenu={(e) => askTag(e, row.name, tag, (s, next) => setFolderTag(s, row.name, next))}>
                <div className="mg-tl-row mg-tl-el-row">
                  <div className="mg-tl-label" onPointerDown={(e) => onHeaderDown(e, index)}>
                    <Fold open={row.open} name={`folder ${row.name}`} onToggle={() => setClosed([folderKey(row.name)], row.open)} />
                    <Eye off={off} name={`folder ${row.name}`} disabled={readOnly} onToggle={() => apply((s) => setHidden(s, filed.map((m) => m.id), !off))} />
                    <button
                      className="mg-tl-el"
                      title={`Drag to move the folder in front or behind. Double-click to rename it, right-click to give it a color.${split ? " It is listed more than once because other objects are between its own: drag them together to join it." : ""}`}
                      onDoubleClick={() => {
                        if (readOnly) return;
                        void folderName("Rename folder", row.name, "Rename").then((name) => {
                          if (name === null) return;
                          apply((s) => renameFolder(s, row.name, name));
                          setClosed([folderKey(name.trim())], !row.open);
                        });
                      }}
                    >
                      <span className="mg-tl-el-name">{row.name}</span>
                      <span className="mg-tl-el-type">{ids.length}</span>
                    </button>
                    {!readOnly && (
                      <button className="mg-tl-x" aria-label={`Remove the folder ${row.name}`} title="Remove the folder (its objects stay in the video)" onClick={() => apply((s) => renameFolder(s, row.name, null))}>
                        ×
                      </button>
                    )}
                  </div>
                  <div className="mg-tl-lane mg-tl-el-lane" style={{ width: laneW }}>
                    {block(null, row.name)}
                    {!row.open && combined(ids, row.name, null)}
                  </div>
                </div>
              </div>
            );
          }
          const { el, tracks, open } = row;
          const name = el.name ?? el.id;
          const free = open && !readOnly ? freeProperties(spec, el.id) : [];
          return (
            <div
              key={el.id}
              data-object={el.id}
              className={"mg-tl-group" + (group.includes(el.id) ? " selected" : "") + (found?.id === el.id ? " found" : "") + moving + (el.hidden ? " off" : "")}
              // What is in a colored folder has its color, unless it has one of its own.
              {...looks(row.depth, el.colorTag ?? folderTag(spec, listedFolder(spec, el.id)))}
              onContextMenu={(e) => askTag(e, name, el.colorTag, (s, next) => setColorTag(s, groupOf(el.id), next))}
            >
              <div className="mg-tl-row mg-tl-el-row">
                <div className="mg-tl-label" onPointerDown={(e) => onHeaderDown(e, index)}>
                  <Fold open={open} name={name} onToggle={() => setClosed([objectKey(el.id)], open)} />
                  <Eye off={!!el.hidden} name={name} disabled={readOnly} onToggle={() => apply((s) => setHidden(s, groupOf(el.id), !el.hidden))} />
                  <button className="mg-tl-el" onClick={(e) => onNameClick(e, el.id)} title={`${el.type} "${el.id}". ${row.list === null ? "3D is behind everything else." : "Drag to move it in front or behind."} Ctrl- or Shift-click to select several. Right-click to give it a color.`}>
                    <span className="mg-tl-el-name">{name}</span>
                    <span className="mg-tl-el-type">{el.type}</span>
                  </button>
                  {free.length > 0 && (
                    <Choices label={`Animate a property of ${el.id}`} title="Animate another property" icon="M6 2v8M2 6h8" value="" onChoose={(property) => property && apply((s) => addTrack(s, el.id, property, clock.get()))}>
                      <option value="">Animate…</option>
                      {free.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </Choices>
                  )}
                  {open && !readOnly && !el.parent && (
                    <Choices label={`Folder of ${el.id}`} title="Put the selected objects in a folder" icon="M1.5 3h3l1 1.5h5V10h-9z" className="mg-tl-file" value={el.folder ?? ""} onChoose={(value) => void onFolderChoice(value, groupOf(el.id))}>
                      <option value="">{el.folder ? "No folder" : "Folder…"}</option>
                      {folders.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                      <option value={NEW_FOLDER}>New folder…</option>
                    </Choices>
                  )}
                  {!readOnly && (
                    <button
                      className="mg-tl-x"
                      aria-label={`Remove ${name} from the video`}
                      title={removeTitle(el.id, name)}
                      onClick={() => {
                        onSelect([]);
                        void onReparent({ remove: groupOf(el.id) });
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="mg-tl-lane mg-tl-el-lane" style={{ width: laneW }}>
                  {el.type !== "camera" && block(el)}
                  {!open && combined([el.id], name, el.id)}
                </div>
              </div>
              {open &&
                tracks.map(({ t, i }) => {
                  const first = t.keyframes[0].t;
                  const last = t.keyframes[t.keyframes.length - 1].t;
                  return (
                    <div key={i} className="mg-tl-row" data-track={i}>
                      <div className="mg-tl-label mg-tl-prop">
                        <button
                          className="mg-tl-prop-name"
                          title="Select every keyframe of this property"
                          onClick={() => {
                            onSelect(t.keyframes.map((_, index) => ({ track: i, index })));
                            pick(el.id);
                          }}
                        >
                          {t.part ? `${t.part} › ` : ""}
                          {t.property}
                          {t.stagger !== undefined ? ` · stagger ${t.stagger} ms` : ""}
                        </button>
                        {!readOnly && (
                          <button
                            className="mg-tl-x"
                            title="Stop animating this property (removes its keyframes)"
                            aria-label={`Remove the ${t.property} track of ${el.id}`}
                            onClick={() => {
                              onSelect([]);
                              apply((s) => removeTrack(s, i));
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                      <div
                        className="mg-tl-lane"
                        style={{ width: laneW }}
                        onDoubleClick={(e) => {
                          if (readOnly || (e.target as HTMLElement).closest(".mg-kf")) return;
                          const ms = msAt(e.clientX, e.currentTarget);
                          apply((s) => upsertKeyframe(s, i, ms));
                        }}
                        title={readOnly ? undefined : "Double-click to add a keyframe. Drag a box to select keyframes."}
                      >
                        <div className="mg-tl-span" style={{ left: xOf(first), width: Math.max(0, xOf(last) - xOf(first)) }} />
                        {t.keyframes.map((k, j) => (
                          <button
                            key={j}
                            className={"mg-kf" + (has(marked, { track: i, index: j }) ? " selected" : "") + (idle(el.id, k.t) ? " idle" : "")}
                            style={{ left: xOf(k.t) }}
                            data-kf={`${i}:${j}`}
                            aria-label={`${el.id} ${t.property} keyframe at ${Math.round(k.t)} ms`}
                            title={`${Math.round(k.t)} ms · ${typeof k.value === "number" ? Math.round(k.value * 1000) / 1000 : k.value}${j > 0 ? ` · ${easeLabel(k.ease)}` : ""}`}
                            onPointerDown={(e) => onMarkerDown(e, [{ track: i, index: j }], el.id)}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
            </div>
          );
        })}
        {gsapRows.length > 0 && (
          <div className="mg-tl-group mg-tl-gsap" data-testid="mograph-gsap-rows">
            <div className="mg-tl-row mg-tl-el-row">
              <div className="mg-tl-label" title="Sequenced motion the assistant wrote for GSAP. Ask the assistant to change it; the rows here show when each step runs.">
                <span className="mg-tl-el">GSAP sequence</span>
                <span className="mg-dim">{gsapRows.length} step{gsapRows.length === 1 ? "" : "s"} · read only</span>
              </div>
              <div className="mg-tl-lane mg-tl-el-lane" style={{ width: laneW }} />
            </div>
            {gsapRows.map((r, i) => (
              <div key={i} className="mg-tl-row" data-gsap={i}>
                <div className="mg-tl-label mg-tl-prop">
                  <span title={r.what}>{r.label}</span>
                </div>
                <div className="mg-tl-lane" style={{ width: laneW }}>
                  <div className="mg-gsap-bar" style={{ left: xOf(r.startMs), width: Math.max(3, xOf(r.endMs) - xOf(r.startMs)) }} title={r.what} />
                </div>
              </div>
            ))}
          </div>
        )}
        {lifted && (lifted.target.kind === "reorder" || lifted.target.kind === "out") && <div className="mg-tl-landing" style={{ top: lifted.target.line - lifted.top - 1, left: lifted.left + 8 + lifted.target.depth * 12 }} />}
        {lifted && hint && (
          <div className={"mg-drop-hint" + (lifted.target.kind === "refused" ? " refused" : "")} data-testid="mograph-drop-hint" role="status" style={{ top: lifted.y + 14, left: lifted.left + 24 + rows[lifted.row].depth * 12 }}>
            {hint}
          </div>
        )}
        {box && <div className="mg-tl-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
        <div className="mg-tl-playhead" ref={playheadRef} aria-hidden="true" />
      </div>
      {menu && <TagMenu target={menu} onClose={closeMenu} />}
    </div>
  );
  return (
    <div className="mg-tracks" style={{ "--label-w": `${labelW}px` } as CSSProperties}>
      {list}
      {graph && <GraphEditor spec={spec} clock={clock} readOnly={readOnly} selected={selected} onSelect={onSelect} selectedElement={selectedElement} onSelectElement={onSelectElement} laneW={laneW} tracks={scrollRef} edit={edit} seal={seal} />}
    </div>
  );
}
