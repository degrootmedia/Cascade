/**
 * The visual timeline: one row per animated property, a marker per keyframe.
 * Dragging a marker retimes that keyframe; the spec changes and the stage
 * redraws from it, so nothing but data is ever edited here.
 *
 * Objects (and folders of objects) close to a single row with all their
 * keyframes combined. Keyframes are selected with a click, Shift- or Ctrl-click,
 * or a box drawn over them, and everything selected is edited together.
 *
 * Drag on the ruler to scrub. Shift-drag on the ruler to mark a section to loop.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { askName } from "../components/NamePromptDialog.js";
import { clipTiming, moveClip, trimClip } from "../../../shared/mograph/clip.js";
import { easeLabel } from "../../../shared/mograph/easing.js";
import { removeElements, setFolder, setHidden } from "../../../shared/mograph/elements.js";
import { gsapSteps } from "../../../shared/mograph/gsap-block.js";
import { addTrack, freeProperties, moveKeyframes, removeTrack, sameKeyframe, snapToFrame, upsertKeyframe, type KeyframeRef } from "../../../shared/mograph/ops.js";
import { normalizeLoop, type LoopRegion } from "../../../shared/mograph/playback.js";
import { folderKey, foldersOf, moments, objectKey, timelineRows } from "../../../shared/mograph/rows.js";
import { LIMITS, type MographElement, type MographSpec } from "../../../shared/mograph/spec.js";
import type { MographAsset } from "../../../shared/mograph/types.js";
import type { Clock } from "./clock.js";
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
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  zoom: number;
}

const LABEL_W = 210;
const TICK_STEPS = [100, 250, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000];
const NEW_FOLDER = "\u0000new";

/** What has a bar of its own on the timeline: it is on screen for a stretch of the video. */
const isClip = (el: MographElement): boolean => el.type === "video" || el.type === "lottie";
const tickLabel = (ms: number): string => (ms % 1000 === 0 ? `${ms / 1000}s` : `${(ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2)}s`);
const adds = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean => e.shiftKey || e.ctrlKey || e.metaKey;
const refName = (r: KeyframeRef): string => `${r.track}:${r.index}`;
const has = (list: KeyframeRef[], ref: KeyframeRef): boolean => list.some((r) => sameKeyframe(r, ref));
const without = (list: KeyframeRef[], gone: KeyframeRef[]): KeyframeRef[] => list.filter((r) => !has(gone, r));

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

export function Timeline({ projectId, spec, assets, clock, readOnly, selected, onSelect, selectedElement, onSelectElement, loopRegion, onLoopRegion, onScrub, edit, seal, zoom }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(600);
  const { closed, setClosed } = useClosedRows(projectId);
  /** Objects selected together with `selectedElement` (Ctrl- or Shift-click). Forgotten when that changes elsewhere. */
  const [picked, setPicked] = useState<{ with: string; ids: string[] } | null>(null);
  /**
   * The box being drawn over keyframes, in pixels of the scrolled content, and what it selects. They are only
   * marked until the box is let go: selecting opens the inspector, which would move the rows under the pointer.
   */
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number; refs: KeyframeRef[] } | null>(null);
  const marked = box?.refs ?? selected;
  const duration = spec.meta.durationMs;
  const frame = 1000 / spec.meta.fps;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = (): void => setViewW(Math.max(200, el.clientWidth - LABEL_W - 16));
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

  // The playhead follows the clock without re-rendering the rows.
  useEffect(() => {
    const place = (ms: number): void => {
      if (playheadRef.current) playheadRef.current.style.transform = `translateX(${LABEL_W + (ms / duration) * laneW}px)`;
    };
    place(clock.get());
    return clock.subscribe(place);
  }, [clock, duration, laneW]);

  const ticks = useMemo(() => {
    const step = TICK_STEPS.find((s) => (s / duration) * laneW >= 64) ?? TICK_STEPS[TICK_STEPS.length - 1];
    const out: number[] = [];
    for (let t = 0; t <= duration + 0.5; t += step) out.push(t);
    return out;
  }, [duration, laneW]);

  const rows = useMemo(() => timelineRows(spec, closed), [spec, closed]);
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

  const group = picked && picked.with === selectedElement ? picked.ids : selectedElement ? [selectedElement] : [];
  /** What an edit of one object applies to: every selected object, when it is one of them. */
  const groupOf = (id: string): string[] => (group.includes(id) ? group : [id]);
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

  /**
   * Follow a pressed pointer until it is let go. `onMove` is called once it has gone 3 px.
   * Nothing hangs on what was pressed: an edit may redraw that under the pointer.
   */
  const follow = (e: ReactPointerEvent<HTMLElement>, onMove: (ev: PointerEvent) => void, onEnd: (moved: boolean) => void): void => {
    let moved = false;
    const move = (ev: PointerEvent): void => {
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      // Captured only now: a captured pointer would take the double-click that adds a keyframe.
      if (!moved) scrollRef.current?.setPointerCapture(ev.pointerId);
      moved = true;
      onMove(ev);
    };
    const end = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      onEnd(moved);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  /** Drag something along its lane: `change` gets the distance in ms. One undo step per drag. `onClick`: it was not moved. */
  const dragInLane = (e: ReactPointerEvent<HTMLElement>, name: string, change: (s: MographSpec, ms: number) => MographSpec, onClick?: () => void): void => {
    if (e.button !== 0) return;
    const key = `${name}:${Date.now()}`;
    const move = (ev: PointerEvent): void => {
      const ms = ((ev.clientX - e.clientX) / laneW) * duration;
      if (!readOnly) edit((s) => change(s, ms), key);
    };
    follow(e, move, (moved) => (moved ? seal() : onClick?.()));
  };

  /** A marker (one keyframe, or all of a closed row's at one instant): click selects, Shift or Ctrl adds and takes away, drag retimes everything selected. */
  const onMarkerDown = (e: ReactPointerEvent<HTMLButtonElement>, refs: KeyframeRef[], owner: string | null): void => {
    e.stopPropagation();
    const was = refs.every((r) => has(selected, r));
    const next = adds(e) ? (was ? without(selected, refs) : [...without(selected, refs), ...refs]) : was ? selected : refs;
    onSelect(next);
    if (owner) pick(owner);
    if (adds(e) && was) return;
    const startT = spec.tracks[refs[0].track].keyframes[refs[0].index].t;
    // A plain click on one of several selected keyframes leaves only that one selected.
    dragInLane(e, `kf:${refName(refs[0])}`, (s, ms) => moveKeyframes(s, next, refs[0], startT + ms), () => !adds(e) && onSelect(refs));
  };

  /** Empty space between the keyframes: drag a box over the ones to select. A click clears the selection. */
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
      const x = Math.max(ev.clientX, view.left + LABEL_W) - now.left;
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
    follow(e, draw, () => {
      setBox(null);
      onSelect(refs);
    });
  };

  /** A video clip's bar: drag it to move the clip, or one of its ends to trim it. */
  const onClipDown = (e: ReactPointerEvent<HTMLElement>, el: MographElement, part: "move" | "start" | "end"): void => {
    e.stopPropagation();
    onSelect([]);
    pick(el.id);
    const { start, length } = clipTiming(el, duration);
    // A video ends where its file ends. A Lottie animation holds its last frame or repeats, so its bar can be any length.
    const fileMs = el.type === "video" ? assets.find((a) => a.rel === el.src)?.durationMs : undefined;
    dragInLane(e, `clip:${el.id}`, (s, ms) => (part === "move" ? moveClip(s, el.id, start + ms) : trimClip(s, el.id, part, (part === "start" ? start : start + length) + ms, fileMs)));
  };

  const clipBar = (el: MographElement) => {
    const { start, length } = clipTiming(el, duration);
    return (
      <div
        className={"mg-clip" + (readOnly ? " locked" : "")}
        style={{ left: xOf(start), width: Math.max(4, xOf(Math.min(length, duration - start))) }}
        data-clip={el.id}
        title={el.type === "lottie" ? "Drag to move the animation. Drag an end to change when it shows." : "Drag to move the clip. Drag an end to trim it."}
        onPointerDown={(e) => onClipDown(e, el, "move")}
      >
        <i className="mg-clip-end" style={{ left: 0 }} data-clip-end="start" onPointerDown={(e) => onClipDown(e, el, "start")} />
        <i className="mg-clip-end" style={{ right: 0 }} data-clip-end="end" onPointerDown={(e) => onClipDown(e, el, "end")} />
      </div>
    );
  };

  /** Every keyframe of a closed row, combined: one marker per instant. */
  const combined = (ids: string[], name: string, owner: string | null) =>
    moments(spec, ids).map(({ t, refs }) => (
      <button
        key={refName(refs[0])}
        className={"mg-kf mg-kf-all" + (refs.every((r) => has(marked, r)) ? " selected" : "")}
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

  return (
    <div className="mg-timeline" ref={scrollRef} data-testid="mograph-timeline">
      <div className="mg-tl-inner" style={{ width: LABEL_W + laneW + 16 }} onPointerDown={onLanesDown}>
        <div className="mg-tl-ruler-row">
          <div className="mg-tl-label mg-tl-corner">
            <span>
              {spec.elements.length} object{spec.elements.length === 1 ? "" : "s"} · {spec.tracks.length} track{spec.tracks.length === 1 ? "" : "s"}
            </span>
            <button className="mg-tl-all" data-testid="mograph-fold-all" title={anyOpen ? "Collapse every object to one row" : "Show every row of every object"} onClick={() => setClosed(spec.elements.map((e) => objectKey(e.id)), anyOpen)}>
              {anyOpen ? "Collapse" : "Expand"}
            </button>
          </div>
          <div className="mg-tl-ruler" style={{ width: laneW }} onPointerDown={onRulerDown} title="Drag to scrub. Shift-drag to mark a section to loop." data-testid="mograph-ruler">
            {loopRegion && <div className="mg-tl-loop" style={{ left: xOf(loopRegion.startMs), width: Math.max(2, xOf(loopRegion.endMs) - xOf(loopRegion.startMs)) }} />}
            {ticks.map((t) => (
              <div key={t} className="mg-tl-tick" style={{ left: xOf(t) }}>
                <span>{tickLabel(t)}</span>
              </div>
            ))}
          </div>
        </div>

        {rows.map((row) => {
          if (row.kind === "folder") {
            const ids = row.members.map((m) => m.id);
            const off = row.members.every((m) => m.hidden);
            return (
              <div key={folderKey(row.name)} className={"mg-tl-group mg-tl-folder" + (off ? " off" : "")} data-folder={row.name}>
                <div className="mg-tl-row mg-tl-el-row">
                  <div className="mg-tl-label">
                    <Fold open={row.open} name={`folder ${row.name}`} onToggle={() => setClosed([folderKey(row.name)], row.open)} />
                    <Eye off={off} name={`folder ${row.name}`} disabled={readOnly} onToggle={() => apply((s) => setHidden(s, ids, !off))} />
                    <button
                      className="mg-tl-el"
                      title="Double-click to rename the folder"
                      onDoubleClick={() => {
                        if (readOnly) return;
                        void folderName("Rename folder", row.name, "Rename").then((name) => {
                          if (name === null) return;
                          apply((s) => setFolder(s, ids, name));
                          setClosed([folderKey(name.trim())], !row.open);
                        });
                      }}
                    >
                      <span className="mg-tl-el-name">{row.name}</span>
                      <span className="mg-tl-el-type">{ids.length}</span>
                    </button>
                    {!readOnly && (
                      <button className="mg-tl-x" aria-label={`Remove the folder ${row.name}`} title="Remove the folder (its objects stay in the video)" onClick={() => apply((s) => setFolder(s, ids, null))}>
                        ×
                      </button>
                    )}
                  </div>
                  <div className="mg-tl-lane mg-tl-el-lane" style={{ width: laneW }}>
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
            <div key={el.id} data-object={el.id} className={"mg-tl-group" + (group.includes(el.id) ? " selected" : "") + (el.folder ? " in-folder" : "") + (el.hidden ? " off" : "")}>
              <div className="mg-tl-row mg-tl-el-row">
                <div className="mg-tl-label">
                  <Fold open={open} name={name} onToggle={() => setClosed([objectKey(el.id)], open)} />
                  <Eye off={!!el.hidden} name={name} disabled={readOnly} onToggle={() => apply((s) => setHidden(s, groupOf(el.id), !el.hidden))} />
                  <button className="mg-tl-el" onClick={(e) => onNameClick(e, el.id)} title={`${el.type} "${el.id}". Ctrl- or Shift-click to select several.`}>
                    <span className="mg-tl-el-name">{name}</span>
                    <span className="mg-tl-el-type">{el.type}</span>
                  </button>
                  {!readOnly && (
                    <button
                      className="mg-tl-x"
                      aria-label={`Remove ${name} from the video`}
                      title="Remove from the video (Undo brings it back)"
                      onClick={() => {
                        onSelect([]);
                        apply((s) => removeElements(s, groupOf(el.id)));
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="mg-tl-lane mg-tl-el-lane" style={{ width: laneW }}>
                  {!open && isClip(el) && clipBar(el)}
                  {!open && combined([el.id], name, el.id)}
                  {open && !readOnly && (
                    <div className="mg-tl-tools">
                      {free.length > 0 && (
                        <select
                          className="mg-tl-add"
                          value=""
                          aria-label={`Animate a property of ${el.id}`}
                          onChange={(e) => {
                            const property = e.target.value;
                            if (property) apply((s) => addTrack(s, el.id, property, clock.get()));
                          }}
                        >
                          <option value="">+ animate…</option>
                          {free.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                      )}
                      <select className="mg-tl-add mg-tl-file" value={el.folder ?? ""} aria-label={`Folder of ${el.id}`} title="Put the selected objects in a folder" onChange={(e) => void onFolderChoice(e.target.value, groupOf(el.id))}>
                        <option value="">{el.folder ? "No folder" : "folder…"}</option>
                        {folders.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                        <option value={NEW_FOLDER}>New folder…</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
              {open && isClip(el) && (
                <div className="mg-tl-row">
                  <div className="mg-tl-label mg-tl-prop">
                    <span>{el.type === "lottie" ? "shown" : "clip"}</span>
                  </div>
                  <div className="mg-tl-lane" style={{ width: laneW }}>
                    {clipBar(el)}
                  </div>
                </div>
              )}
              {open &&
                tracks.map(({ t, i }) => {
                  const first = t.keyframes[0].t;
                  const last = t.keyframes[t.keyframes.length - 1].t;
                  return (
                    <div key={i} className="mg-tl-row" data-track={i}>
                      <div className="mg-tl-label mg-tl-prop">
                        <span>
                          {t.part ? `${t.part} › ` : ""}
                          {t.property}
                          {t.stagger !== undefined ? ` · stagger ${t.stagger} ms` : ""}
                        </span>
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
                            className={"mg-kf" + (has(marked, { track: i, index: j }) ? " selected" : "")}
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
        {box && <div className="mg-tl-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
        <div className="mg-tl-playhead" ref={playheadRef} aria-hidden="true" />
      </div>
    </div>
  );
}
