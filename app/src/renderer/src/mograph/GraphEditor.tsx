/**
 * The graph editor: the selected property as a curve over time, its value or
 * its speed. It sits under the tracks and shares their time axis, so a keyframe
 * is straight below its marker. It draws the spec and edits the spec: keyframes
 * are dragged to another time and value, their handles change the ease.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { bezierOf, easeLabel } from "../../../shared/mograph/easing.js";
import { dragHandle, graphCurve, graphHandle, hasCurve, niceStep, speedAt, type GraphKind, type HandleSide } from "../../../shared/mograph/graph.js";
import { changeValues, moveKeyframes, trackLabel, type KeyframeRef } from "../../../shared/mograph/ops.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { Clock } from "./clock.js";
import { adds, followPointer, has, pressed } from "./pointer.js";

interface Props {
  spec: MographSpec;
  clock: Clock;
  readOnly: boolean;
  selected: KeyframeRef[];
  onSelect(sel: KeyframeRef[]): void;
  selectedElement: string | null;
  onSelectElement(id: string | null): void;
  /** How wide the whole video is on the time axis, in pixels. */
  laneW: number;
  /** The scrolled list of tracks: the graph stays level with it. */
  tracks: RefObject<HTMLDivElement>;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
}

/** The values at the top and the bottom of the graph. */
interface Range {
  lo: number;
  hi: number;
}

/** Pixels within which a drag keeps the time or the value it began with, and a handle lies flat. */
const STICKY = 4;
/** Pixels between the lines of the grid, at least. */
const GRID = 34;
const short = (v: number): string => String(Number(v.toPrecision(4)));

export function GraphEditor({ spec, clock, readOnly, selected, onSelect, selectedElement, onSelectElement, laneW, tracks, edit, seal }: Props) {
  const viewRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<GraphKind>("value");
  const [height, setHeight] = useState(150);
  /** The range a drag began with. It is kept until the drag ends, or the curve would slip away under the pointer. */
  const [held, setHeld] = useState<Range | null>(null);
  const duration = spec.meta.durationMs;

  // Which property: that of the selected keyframes, else the one shown last, else the first of the selected object.
  const shown = useRef<string | null>(null);
  const picked = selected.find((r) => spec.tracks[r.track] && hasCurve(spec.tracks[r.track])) ?? selected[0];
  let at = picked ? picked.track : spec.tracks.findIndex((t) => trackLabel(t) === shown.current);
  if (!picked && selectedElement && spec.tracks[at]?.target !== selectedElement) at = spec.tracks.findIndex((t) => t.target === selectedElement && hasCurve(t));
  const track = spec.tracks[at];
  const curved = track && hasCurve(track) ? track : null;
  if (track) shown.current = trackLabel(track);

  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(Math.max(60, el.clientHeight)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const from = tracks.current;
    if (!from) return;
    const follow = (): void => {
      if (viewRef.current) viewRef.current.scrollLeft = from.scrollLeft;
    };
    follow();
    from.addEventListener("scroll", follow, { passive: true });
    return () => from.removeEventListener("scroll", follow);
  }, [tracks, laneW]);
  useEffect(() => {
    const place = (ms: number): void => {
      if (playheadRef.current) playheadRef.current.style.transform = `translateX(${(ms / duration) * laneW}px)`;
    };
    place(clock.get());
    return clock.subscribe(place);
  }, [clock, duration, laneW]);

  const points = useMemo(() => (curved ? graphCurve(curved, kind, duration, (2 * duration) / laneW) : []), [curved, kind, duration, laneW]);
  const handles = useMemo(
    () =>
      (curved?.keyframes ?? []).flatMap((k, index) =>
        (["in", "out"] as const).flatMap((side) => {
          const to = graphHandle(curved!, index, side, kind);
          return to ? [{ index, side, to, from: kind === "value" ? Number(k.value) : to.y }] : [];
        })
      ),
    [curved, kind]
  );
  const fit = useMemo((): Range => {
    const ys = [...points.map((p) => p.y), ...(kind === "value" ? handles.map((h) => h.to.y) : [0])];
    const [lo, hi] = [ys.reduce((a, b) => Math.min(a, b), Infinity), ys.reduce((a, b) => Math.max(a, b), -Infinity)];
    const room = hi - lo > 1e-6 ? (hi - lo) * 0.12 : Math.abs(hi) / 2 || 1;
    return { lo: lo - room, hi: hi + room };
  }, [points, handles, kind]);
  const { lo, hi } = held ?? fit;
  const perPx = (hi - lo) / height;
  const xOf = (ms: number): number => (ms / duration) * laneW;
  const yOf = (v: number): number => (hi - v) / perPx;
  /** Never out of reach: the speed of a very steep ease can be far above the rest. */
  const inView = (y: number): number => Math.max(6, Math.min(height - 6, y));

  const grid: number[] = [];
  const step = niceStep(perPx * Math.min(GRID, height / 5)); // at least two lines, however low it is
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) grid.push(Number(v.toPrecision(10)));

  /** A drag in the graph, as milliseconds and value moved. One undo step. `onClick`: it was not moved. */
  const drag = (e: ReactPointerEvent<Element>, name: string, change: (s: MographSpec, ms: number, value: number) => MographSpec, onClick?: () => void): void => {
    const key = `graph:${name}:${Date.now()}`;
    setHeld({ lo, hi });
    const move = (ev: PointerEvent): void => {
      let [dx, dy] = [ev.clientX - e.clientX, ev.clientY - e.clientY];
      if (ev.shiftKey) [dx, dy] = Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
      if (!readOnly) edit((s) => change(s, (dx / laneW) * duration, -dy * perPx), key);
    };
    followPointer(e, viewRef.current, move, (moved) => {
      setHeld(null);
      if (moved) seal();
      else onClick?.();
    });
  };

  const onKeyframeDown = (e: ReactPointerEvent<SVGElement>, index: number): void => {
    if (e.button !== 0 || !curved) return;
    const ref = { track: at, index };
    const { next, removed } = pressed(e, selected, [ref]);
    onSelect(next);
    onSelectElement(curved.target);
    if (removed) return;
    const { t, value } = curved.keyframes[index];
    const from = spec;
    const snap = niceStep(perPx);
    drag(
      e,
      `kf:${at}:${index}`,
      (s, ms, by) => {
        const moved = moveKeyframes(s, next, ref, Math.abs(xOf(ms)) < STICKY ? t : t + ms);
        // The speed graph has no value to drag: there a keyframe only moves in time.
        if (kind === "speed") return moved;
        const to = Math.abs(by) < STICKY * perPx ? Number(value) : Number((Math.round((Number(value) + by) / snap) * snap).toPrecision(12));
        return changeValues(moved, next, ref, to, from);
      },
      () => !adds(e) && onSelect([ref])
    );
  };

  const onHandleDown = (e: ReactPointerEvent<SVGElement>, index: number, side: HandleSide, from: { t: number; y: number }): void => {
    if (e.button !== 0 || !curved) return;
    const level = kind === "value" ? Number(curved.keyframes[index].value) : 0;
    const start = hi - inView(yOf(from.y)) * perPx;
    drag(e, `handle:${at}:${index}:${side}`, (s, ms, by) => {
      const y = start + by;
      return dragHandle(s, at, index, side, kind, { t: from.t + ms, y: Math.abs(y - level) < STICKY * perPx ? level : y });
    });
  };

  const fixed = curved ? [...new Set(curved.keyframes.slice(1).filter((k) => !bezierOf(k.ease)).map((k) => easeLabel(k.ease)))] : [];
  return (
    <div className="mg-graph" data-testid="mograph-graph">
      <div className="mg-graph-side">
        <strong title={track ? trackLabel(track) : undefined}>{track ? trackLabel(track) : "Graph"}</strong>
        <div className="mg-graph-kinds" role="group" aria-label="What the graph shows">
          {(["value", "speed"] as const).map((k) => (
            <button key={k} className={"mg-btn" + (kind === k ? " on" : "")} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "value" ? "Value" : "Speed"}
            </button>
          ))}
        </div>
        {fixed.length > 0 && <span className="mg-graph-note">No handles for {fixed.join(", ")}. Choose another ease to shape it here.</span>}
        {curved && grid.map((v) => <i key={v} style={{ top: yOf(v) }}>{short(v)}</i>)}
      </div>
      <div className="mg-graph-view" ref={viewRef} onWheel={(e) => tracks.current?.scrollBy(e.shiftKey ? e.deltaY + e.deltaX : e.deltaX, 0)}>
        <div className="mg-graph-inner" style={{ width: laneW + 64 }}>
          {curved && (
            <svg width={laneW + 16} height={height} data-testid="mograph-graph-curve" data-kind={kind}>
              {grid.map((v) => (
                <line key={v} className="mg-graph-grid" x1={0} x2={laneW} y1={yOf(v)} y2={yOf(v)} />
              ))}
              <polyline className="mg-graph-line" points={points.map((p) => `${xOf(p.t).toFixed(1)},${yOf(p.y).toFixed(1)}`).join(" ")} />
              {handles.map((h) => (
                <line key={`${h.index}${h.side}`} className="mg-graph-stem" x1={xOf(curved.keyframes[h.index].t)} y1={inView(yOf(h.from))} x2={xOf(h.to.t)} y2={inView(yOf(h.to.y))} />
              ))}
              {curved.keyframes.map((k, index) => (
                <rect
                  key={index}
                  className={"mg-graph-kf" + (has(selected, { track: at, index }) ? " selected" : "")}
                  x={-5}
                  y={-5}
                  width={10}
                  height={10}
                  transform={`translate(${xOf(k.t)} ${inView(yOf(kind === "value" ? Number(k.value) : speedAt(curved, index)))}) rotate(45)`}
                  data-graph-kf={index}
                  onPointerDown={(e) => onKeyframeDown(e, index)}
                >
                  <title>{`${Math.round(k.t)} ms · ${short(Number(k.value))}`}</title>
                </rect>
              ))}
              {handles.map((h) => (
                <circle key={`${h.index}${h.side}`} className="mg-graph-handle" cx={xOf(h.to.t)} cy={inView(yOf(h.to.y))} r={5} data-graph-handle={`${h.index}:${h.side}`} onPointerDown={(e) => onHandleDown(e, h.index, h.side, h.to)}>
                  <title>{h.side === "in" ? "Drag to change how the move arrives at this keyframe" : "Drag to change how the move leaves this keyframe"}</title>
                </circle>
              ))}
            </svg>
          )}
          {!curved && <p className="mg-graph-empty">{track ? "A color has no curve. Its ease is in the keyframe's properties." : "Select a keyframe, or click a property's name, to see its curve."}</p>}
          <div className="mg-tl-playhead" ref={playheadRef} aria-hidden="true" data-testid="mograph-graph-playhead" />
        </div>
      </div>
    </div>
  );
}
