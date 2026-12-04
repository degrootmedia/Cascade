/**
 * The visual timeline: one row per animated property, a marker per keyframe.
 * Dragging a marker retimes that keyframe; the spec changes and the stage
 * redraws from it, so nothing but data is ever edited here.
 *
 * Drag on the ruler to scrub. Shift-drag on the ruler to mark a section to loop.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { easeLabel } from "../../../shared/mograph/easing.js";
import { addTrack, freeProperties, moveKeyframe, removeTrack, snapToFrame, upsertKeyframe } from "../../../shared/mograph/ops.js";
import { normalizeLoop, type LoopRegion } from "../../../shared/mograph/playback.js";
import { clipTiming, moveClip, trimClip } from "../../../shared/mograph/clip.js";
import type { MographElement, MographSpec } from "../../../shared/mograph/spec.js";
import type { MographAsset } from "../../../shared/mograph/types.js";
import type { Clock } from "./clock.js";

export interface KeyframeRef {
  track: number;
  index: number;
}

interface Props {
  spec: MographSpec;
  /** The project's files: a clip cannot be pulled longer than its file. */
  assets: MographAsset[];
  clock: Clock;
  readOnly: boolean;
  selected: KeyframeRef | null;
  onSelect(sel: KeyframeRef | null): void;
  selectedElement: string | null;
  onSelectElement(id: string | null): void;
  loopRegion: LoopRegion | null;
  onLoopRegion(region: LoopRegion | null): void;
  onScrub(ms: number): void;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  zoom: number;
}

const LABEL_W = 170;
const TICK_STEPS = [100, 250, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000];

const tickLabel = (ms: number): string => (ms % 1000 === 0 ? `${ms / 1000}s` : `${(ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2)}s`);

export function Timeline({ spec, assets, clock, readOnly, selected, onSelect, selectedElement, onSelectElement, loopRegion, onLoopRegion, onScrub, edit, seal, zoom }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(600);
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

  const rows = useMemo(
    () =>
      spec.elements.map((el) => ({
        el,
        tracks: spec.tracks.map((t, i) => ({ t, i })).filter(({ t }) => t.target === el.id),
        free: freeProperties(spec, el.id),
      })),
    [spec]
  );

  /** Ruler: plain drag scrubs; Shift-drag marks the loop section. */
  const onRulerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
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

  /** Drag something along its lane: `change` gets the distance in ms. One undo step per drag. */
  const dragInLane = (e: React.PointerEvent<HTMLElement>, name: string, change: (s: MographSpec, ms: number) => MographSpec): void => {
    if (readOnly || e.button !== 0) return;
    const handle = e.currentTarget;
    const lane = handle.closest(".mg-tl-lane") as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const key = `${name}:${Date.now()}`;
    let moved = false;
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      const ms = (dx / lane.getBoundingClientRect().width) * duration;
      edit((s) => change(s, ms), key);
    };
    const up = (): void => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      if (moved) seal();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  /** A keyframe marker: click selects, drag retimes. */
  const onMarkerDown = (e: React.PointerEvent<HTMLButtonElement>, track: number, index: number): void => {
    e.stopPropagation();
    onSelect({ track, index });
    onSelectElement(spec.tracks[track].target);
    const startT = spec.tracks[track].keyframes[index].t;
    dragInLane(e, `kf:${track}:${index}`, (s, ms) => moveKeyframe(s, track, index, startT + ms));
  };

  /** A video clip's bar: drag it to move the clip, or one of its ends to trim it. */
  const onClipDown = (e: React.PointerEvent<HTMLElement>, el: MographElement, part: "move" | "start" | "end"): void => {
    e.stopPropagation();
    onSelect(null);
    onSelectElement(el.id);
    const { start, length } = clipTiming(el);
    const fileMs = assets.find((a) => a.rel === el.src)?.durationMs;
    dragInLane(e, `clip:${el.id}`, (s, ms) => (part === "move" ? moveClip(s, el.id, start + ms) : trimClip(s, el.id, part, (part === "start" ? start : start + length) + ms, fileMs)));
  };

  return (
    <div className="mg-timeline" ref={scrollRef} data-testid="mograph-timeline">
      <div className="mg-tl-inner" style={{ width: LABEL_W + laneW + 16 }}>
        <div className="mg-tl-ruler-row">
          <div className="mg-tl-label mg-tl-corner">
            {spec.elements.length} element{spec.elements.length === 1 ? "" : "s"} · {spec.tracks.length} track{spec.tracks.length === 1 ? "" : "s"}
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

        {rows.map(({ el, tracks, free }) => (
          <div key={el.id} className={"mg-tl-group" + (selectedElement === el.id ? " selected" : "")}>
            <div className="mg-tl-row mg-tl-el-row">
              <button className="mg-tl-label mg-tl-el" onClick={() => onSelectElement(selectedElement === el.id ? null : el.id)} title={`${el.type} element "${el.id}"`}>
                <span className="mg-tl-el-name">{el.name ?? el.id}</span>
                <span className="mg-tl-el-type">{el.type}</span>
              </button>
              <div className="mg-tl-lane mg-tl-el-lane" style={{ width: laneW }}>
                {!readOnly && free.length > 0 && (
                  <select
                    className="mg-tl-add"
                    value=""
                    aria-label={`Animate a property of ${el.id}`}
                    onChange={(e) => {
                      const property = e.target.value;
                      if (!property) return;
                      edit((s) => addTrack(s, el.id, property, clock.get()));
                      seal();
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
              </div>
            </div>
            {el.type === "video" && (
              <div className="mg-tl-row">
                <div className="mg-tl-label mg-tl-prop">
                  <span>clip</span>
                </div>
                <div className="mg-tl-lane" style={{ width: laneW }}>
                  <div
                    className={"mg-clip" + (readOnly ? " locked" : "")}
                    style={{ left: xOf(clipTiming(el).start), width: Math.max(4, xOf(Math.min(clipTiming(el).length, duration - clipTiming(el).start))) }}
                    data-clip={el.id}
                    title="Drag to move the clip. Drag an end to trim it."
                    onPointerDown={(e) => onClipDown(e, el, "move")}
                  >
                    <i className="mg-clip-end" style={{ left: 0 }} data-clip-end="start" onPointerDown={(e) => onClipDown(e, el, "start")} />
                    <i className="mg-clip-end" style={{ right: 0 }} data-clip-end="end" onPointerDown={(e) => onClipDown(e, el, "end")} />
                  </div>
                </div>
              </div>
            )}
            {tracks.map(({ t, i }) => {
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
                          onSelect(null);
                          edit((s) => removeTrack(s, i));
                          seal();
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
                      edit((s) => upsertKeyframe(s, i, ms));
                      seal();
                    }}
                    title={readOnly ? undefined : "Double-click to add a keyframe"}
                  >
                    <div className="mg-tl-span" style={{ left: xOf(first), width: Math.max(0, xOf(last) - xOf(first)) }} />
                    {t.keyframes.map((k, j) => (
                      <button
                        key={j}
                        className={"mg-kf" + (selected?.track === i && selected.index === j ? " selected" : "")}
                        style={{ left: xOf(k.t) }}
                        data-kf={`${i}:${j}`}
                        aria-label={`${el.id} ${t.property} keyframe at ${Math.round(k.t)} ms`}
                        title={`${Math.round(k.t)} ms · ${typeof k.value === "number" ? Math.round(k.value * 1000) / 1000 : k.value}${j > 0 ? ` · ${easeLabel(k.ease)}` : ""}`}
                        onPointerDown={(e) => onMarkerDown(e, i, j)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        <div className="mg-tl-playhead" ref={playheadRef} aria-hidden="true" />
      </div>
    </div>
  );
}
