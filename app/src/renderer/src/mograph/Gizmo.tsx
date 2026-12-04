/**
 * The transform gizmo: click an element in the preview to select it, drag it
 * to move, drag a corner to scale, drag the round handle to turn. It sits over
 * the stage iframe and asks the stage where things are (hit, rects), so what
 * is selected is what is drawn. The arithmetic is in shared/mograph/gizmo.ts.
 *
 * A change lands where the property lives: on a keyframe at the playhead when
 * a track animates it, otherwise on the element's static value. One drag is
 * one undo step.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { IDENTITY, applyDrag, beginDrag, gizmoModes, type GizmoDrag, type GizmoMode, type Point } from "../../../shared/mograph/gizmo.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { StageRect } from "../mograph-stage/stage.js";
import type { Clock } from "./clock.js";
import type { StageClient } from "./stage-client.js";

interface Props {
  client: StageClient;
  /** Screen pixels per stage pixel. */
  scale: number;
  /** Goes up each time the stage has drawn a new spec. */
  drawn: number;
  spec: MographSpec;
  clock: Clock;
  selected: string | null;
  onSelect(id: string | null): void;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  /** Called when a drag starts (playback stops: the edit is made at one instant). */
  onGrab(): void;
}

/** A press that may become a click (select) or a drag (move). */
interface Press {
  from: Point;
  ready: { hit: string | null; target: string | null; box: StageRect | null; toLocal: GizmoDrag["toLocal"] } | null;
}

const DRAG_THRESHOLD = 3;
const inside = (p: Point, r: StageRect): boolean => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
let dragSeq = 0;

export function Gizmo({ client, scale, drawn, spec, clock, selected, onSelect, readOnly, edit, seal, onGrab }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<StageRect | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const boxRef = useRef(box);
  boxRef.current = box;
  const pressRef = useRef<Press | null>(null);
  /** `select`: what a drag began on, selected when it ends. Selecting opens or closes an inspector, which resizes the preview under the pointer. */
  const dragRef = useRef<{ drag: GizmoDrag; key: string; select: string | null } | null>(null);

  // Where the selected element is drawn right now. One request in flight at a time.
  const busy = useRef(false);
  const again = useRef(false);
  const refresh = useCallback(() => {
    if (!selected) return void setBox(null);
    if (busy.current) return void (again.current = true);
    busy.current = true;
    client
      .rects()
      .then((r) => setBox(r[selected] ?? null))
      .catch(() => undefined)
      .finally(() => {
        busy.current = false;
        if (again.current) {
          again.current = false;
          refresh();
        }
      });
  }, [client, selected]);
  useEffect(refresh, [refresh, drawn]);
  // After the stage has been told the new time (it is, in the same tick).
  useEffect(() => {
    let raf = 0;
    const off = clock.subscribe(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(refresh);
    });
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }, [clock, refresh]);

  const toStage = (e: { clientX: number; clientY: number }): Point => {
    const r = rootRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };

  const start = (drag: GizmoDrag): void => {
    onGrab();
    dragRef.current = { drag, key: `gizmo:${drag.id}:${drag.mode}:${++dragSeq}`, select: drag.id === selected ? null : drag.id };
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    rootRef.current?.setPointerCapture(e.pointerId);
    const from = toStage(e);
    const press: Press = { from, ready: null };
    pressRef.current = press;
    const keep = selected && boxRef.current && inside(from, boxRef.current) ? selected : null;
    void (async () => {
      const [hit, rects] = await Promise.all([client.hit(from.x, from.y), client.rects()]);
      // A press inside the selection moves the selection, even with something else on top of it.
      const target = keep ?? hit;
      let toLocal = IDENTITY;
      if (target) {
        const [ex, ey] = await Promise.all([client.localDelta(target, 1, 0), client.localDelta(target, 0, 1)]);
        toLocal = [ex.dx, ex.dy, ey.dx, ey.dy];
      }
      press.ready = { hit, target, box: target ? (rects[target] ?? null) : null, toLocal };
    })().catch(() => undefined);
  };

  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const to = toStage(e);
    const press = pressRef.current;
    if (press && !dragRef.current && press.ready && Math.hypot(to.x - press.from.x, to.y - press.from.y) * scale > DRAG_THRESHOLD) {
      const { target, box: b, toLocal } = press.ready;
      pressRef.current = null;
      if (!target || !b || readOnly || !gizmoModes(specRef.current, target).includes("move")) return;
      start(beginDrag(specRef.current, target, "move", press.from, b, clock.get(), toLocal));
    }
    const active = dragRef.current;
    if (active) edit((s) => applyDrag(s, active.drag, to, clock.get(), e.shiftKey), active.key);
  };

  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    rootRef.current?.releasePointerCapture(e.pointerId);
    const press = pressRef.current;
    pressRef.current = null;
    const dragged = dragRef.current;
    if (dragged) {
      dragRef.current = null;
      if (dragged.select) onSelect(dragged.select);
      seal();
      return;
    }
    // A click: select what is on top at that point (nothing: clear the selection).
    if (!press) return;
    if (press.ready) onSelect(press.ready.hit);
    else void client.hit(press.from.x, press.from.y).then(onSelect).catch(() => undefined);
  };

  const grabHandle = (mode: GizmoMode) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || !selected || !box || readOnly) return;
    e.stopPropagation();
    rootRef.current?.setPointerCapture(e.pointerId);
    start(beginDrag(specRef.current, selected, mode, toStage(e), box, clock.get()));
  };

  const modes = selected ? gizmoModes(spec, selected) : [];
  return (
    <div ref={rootRef} className="mg-gizmo" data-testid="mograph-gizmo" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      {selected && box && box.w > 0 && box.h > 0 && (
        <div className={"mg-gizmo-box" + (box.y * scale < 30 ? " top" : "")} data-testid="mograph-gizmo-box" data-el={selected} style={{ left: box.x * scale, top: box.y * scale, width: box.w * scale, height: box.h * scale }}>
          <span className="mg-gizmo-tag">{selected}</span>
          {!readOnly && modes.includes("scale") && (["nw", "ne", "se", "sw"] as const).map((c) => <span key={c} className={`mg-gizmo-handle ${c}`} data-testid={`mograph-gizmo-scale-${c}`} title="Drag to scale" onPointerDown={grabHandle("scale")} />)}
          {!readOnly && modes.includes("rotate") && (
            <>
              <span className="mg-gizmo-stem" />
              <span className="mg-gizmo-handle rot" data-testid="mograph-gizmo-rotate" title="Drag to turn (hold Shift for 15° steps)" onPointerDown={grabHandle("rotate")} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
