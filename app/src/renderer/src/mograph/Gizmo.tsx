/**
 * The transform gizmo: click an element in the preview to select it (click the
 * same spot again for the one below it), drag it to move, drag a corner to
 * scale, drag the round handle to turn. It sits over the stage iframe and asks
 * the stage where things are (hits, rects), so what is selected is what is
 * drawn. The arithmetic is in shared/mograph/gizmo.ts.
 *
 * A change lands where the property lives: on a keyframe at the playhead when
 * a track animates it, otherwise on the element's static value. Keyframes
 * selected together with that one change by the same percentage. One drag is
 * one undo step.
 *
 * Double-click a text to type its words where it is drawn (TextEditor).
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { IDENTITY, applyDrag, beginDrag, gizmoModes, type GizmoDrag, type GizmoMode, type Point } from "../../../shared/mograph/gizmo.js";
import { changeSelected, type KeyframeRef } from "../../../shared/mograph/ops.js";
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
  keyframes: KeyframeRef[];
  onSelect(id: string | null): void;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  /** Called when a drag starts (playback stops: the edit is made at one instant). */
  onGrab(): void;
  /** The text whose words are being typed over it: its box is not drawn meanwhile. */
  editing: string | null;
  /** A text was double-clicked: type its words. */
  onEditText(id: string): void;
}

/** A press that may become a click (select) or a drag (move). */
interface Press {
  from: Point;
  hits: Promise<string[]>;
  ready: { target: string | null; box: StageRect | null; toLocal: GizmoDrag["toLocal"] } | null;
}

/** The last click, in screen pixels: what lay under it, topmost first, and which of those it selected. */
interface Pile {
  x: number;
  y: number;
  ids: string[];
  at: number;
  spec: MographSpec;
  ms: number;
}

/** Screen pixels. Beyond it a press is a drag, and a click is on another spot. */
const DRAG_THRESHOLD = 3;
const inside = (p: Point, r: StageRect): boolean => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
let dragSeq = 0;

export function Gizmo({ client, scale, drawn, spec, clock, selected, keyframes, onSelect, readOnly, edit, seal, onGrab, editing, onEditText }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<StageRect | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const boxRef = useRef(box);
  boxRef.current = box;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const pressRef = useRef<Press | null>(null);
  const pileRef = useRef<Pile | null>(null);
  /** Which click of a quick series the last press was (2: the second of a double-click). */
  const clicksRef = useRef(1);
  /** What was selected, and where, when a quick series of clicks began: the first click may have selected something else. */
  const seriesRef = useRef<{ id: string | null; box: StageRect | null }>({ id: null, box: null });
  /** The last release was a click (not the end of a drag): only then does a double-click type. */
  const clickedRef = useRef(false);
  /** Goes up with each click and double-click: the stage's answer for an earlier one comes too late to select anything. */
  const genRef = useRef(0);
  const isText = (id: string | null | undefined): id is string => !!id && specRef.current.elements.find((e) => e.id === id)?.type === "text";
  // Wherever the mouse goes, it has left the spot: the next click starts at the top again.
  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      const pile = pileRef.current;
      if (pile && Math.hypot(e.clientX - pile.x, e.clientY - pile.y) > DRAG_THRESHOLD) pileRef.current = null;
    };
    window.addEventListener("pointermove", onMove, true);
    return () => window.removeEventListener("pointermove", onMove, true);
  }, []);
  /** `select`: what a drag began on, selected when it ends. */
  const dragRef = useRef<{ drag: GizmoDrag; from: MographSpec; key: string; select: string | null } | null>(null);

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
    dragRef.current = { drag, from: specRef.current, key: `gizmo:${drag.id}:${drag.mode}:${++dragSeq}`, select: drag.id === selected ? null : drag.id };
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    rootRef.current?.setPointerCapture(e.pointerId);
    const from = toStage(e);
    const hits = client.hits(from.x, from.y);
    const press: Press = { from, hits, ready: null };
    pressRef.current = press;
    const keep = selected && boxRef.current && inside(from, boxRef.current) ? selected : null;
    void (async () => {
      const [[top = null], rects] = await Promise.all([hits, client.rects()]);
      // A press inside the selection moves the selection, even with something else on top of it.
      const target = keep ?? top;
      let toLocal = IDENTITY;
      if (target) {
        const [ex, ey] = await Promise.all([client.localDelta(target, 1, 0), client.localDelta(target, 0, 1)]);
        toLocal = [ex.dx, ex.dy, ey.dx, ey.dy];
      }
      press.ready = { target, box: target ? (rects[target] ?? null) : null, toLocal };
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
    if (active) edit((s) => changeSelected(active.from, applyDrag(s, active.drag, to, clock.get(), e.shiftKey), keyframes, clock.get()), active.key);
  };

  /**
   * A click selects what is on top at that point (nothing: clears the selection). On the same spot again it selects
   * the next one down, then the top one again.
   */
  const click = async (press: Press, x: number, y: number): Promise<void> => {
    const gen = ++genRef.current;
    // The second click of a double-click on the selected text: it is about to be typed in, not passed over for the one below.
    if (clicksRef.current >= 2 && isText(selectedRef.current) && boxRef.current && inside(press.from, boxRef.current)) return;
    const last = pileRef.current;
    const again = last && Math.hypot(x - last.x, y - last.y) <= DRAG_THRESHOLD && last.spec === specRef.current && last.ms === clock.get() && last.ids[last.at] === selectedRef.current;
    const pile = again ? { ...last, at: (last.at + 1) % last.ids.length } : { x, y, ids: await press.hits, at: 0, spec: specRef.current, ms: clock.get() };
    if (gen !== genRef.current) return;
    pileRef.current = pile;
    onSelect(pile.ids[pile.at] ?? null);
  };

  /**
   * A double-click on a text types its words: the selected text when the double-click is inside it (at once, so
   * nothing typed right after is lost; "selected" as it was before the first click, which may have gone down the
   * pile), otherwise the frontmost text under the pointer (a shape over it, like a vignette, does not stand in the
   * way). A press that dragged (a quick click, then a drag) is not a double-click.
   */
  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (readOnly || !clickedRef.current) return;
    const at = toStage(e);
    const first = seriesRef.current;
    const now = selectedRef.current;
    const sel = isText(first.id) && first.box && inside(at, first.box) ? first.id : isText(now) && boxRef.current && inside(at, boxRef.current) ? now : null;
    if (sel) {
      ++genRef.current;
      onEditText(sel);
      return;
    }
    const gen = genRef.current;
    void client
      .hits(at.x, at.y)
      .then((ids) => {
        const text = ids.find(isText);
        if (!text || gen !== genRef.current) return;
        ++genRef.current;
        onEditText(text);
      })
      .catch(() => undefined);
  };

  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    rootRef.current?.releasePointerCapture(e.pointerId);
    const press = pressRef.current;
    pressRef.current = null;
    const dragged = dragRef.current;
    clickedRef.current = false;
    if (dragged) {
      dragRef.current = null;
      if (dragged.select) onSelect(dragged.select);
      seal();
      return;
    }
    const to = toStage(e);
    // (A quick drag can be over before the stage has answered what was pressed: it is still not a click.)
    if (press && e.type === "pointerup" && Math.hypot(to.x - press.from.x, to.y - press.from.y) * scale <= DRAG_THRESHOLD) {
      clickedRef.current = true;
      void click(press, e.clientX, e.clientY).catch(() => undefined);
    }
  };

  const grabHandle = (mode: GizmoMode) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || !selected || !box || readOnly) return;
    e.stopPropagation();
    rootRef.current?.setPointerCapture(e.pointerId);
    start(beginDrag(specRef.current, selected, mode, toStage(e), box, clock.get()));
  };

  const modes = selected ? gizmoModes(spec, selected) : [];
  return (
    <div
      ref={rootRef}
      className="mg-gizmo"
      data-testid="mograph-gizmo"
      onPointerDown={onDown}
      onMouseDown={(e) => {
        clicksRef.current = e.detail;
        if (e.detail <= 1) seriesRef.current = { id: selectedRef.current, box: boxRef.current };
      }}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={onDoubleClick}
    >
      {selected && selected !== editing && box && box.w > 0 && box.h > 0 && (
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
