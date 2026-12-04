/**
 * Mograph Assistant: the third assistant surface. Prompt on the right, the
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
import { createClock } from "./clock.js";
import { is3dElement, type MographSpec } from "../../../shared/mograph/spec.js";
import type { MographAsset, MographVersion } from "../../../shared/mograph/types.js";
import { ClipInspector } from "./ClipInspector.js";
import { Gizmo } from "./Gizmo.js";
import { KeyframeInspector } from "./KeyframeInspector.js";
import { LayerInspector } from "./LayerInspector.js";
import { Object3dInspector } from "./Object3dInspector.js";
import { AssetsPanel, ChatPanel, ExportPanel } from "./panels.js";
import { StageView } from "./StageView.js";
import { Timeline } from "./Timeline.js";
import { forgetClosedRows } from "./useClosedRows.js";
import { useMographProject } from "./useMographProject.js";
import { VersionsPanel } from "./VersionsPanel.js";

type SideTab = "chat" | "assets" | "versions" | "export";
const noWarnings = (): void => undefined;

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/** A dialog on screen owns the keyboard (one left open in a hidden view does not count). */
const dialogIsOpen = (): boolean => Array.from(document.querySelectorAll('.modal-backdrop, [aria-modal="true"]')).some((el) => el.getClientRects().length > 0);

/** The keys the editor uses when focus is not in a text field. */
export function isEditorKey(e: { key: string; ctrlKey: boolean; metaKey: boolean }): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod) return key === "z" || key === "y";
  return [" ", "delete", "backspace", "arrowleft", "arrowright", "home", "end", "escape"].includes(key);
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

export function MographWorkspace({ active, model }: { active: boolean; model: string }) {
  const ctl = useMographProject();
  const { spec } = ctl;
  const clock = useMemo(() => createClock(), []);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [loopRegion, setLoopRegion] = useState<LoopRegion | null>(null);
  const [selected, setSelected] = useState<KeyframeRef[]>([]);
  const [selectedElement, setSelectedElement] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [side, setSide] = useState<SideTab>("chat");
  const [warnings, setWarnings] = useState<string[]>([]);
  /** A quicker preview: no bloom, half the particles. Only the preview; an export chooses for itself. */
  const [draft, setDraft] = useState(false);
  /** A saved version shown beside the current video. */
  const [compare, setCompare] = useState<MographVersion | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  /** The video as it was when the Length field was entered (see the field). */
  const lengthBase = useRef<MographSpec | null>(null);
  const projectId = ctl.meta?.id ?? null;
  const readOnly = ctl.busy;
  const durationMs = spec?.meta.durationMs ?? 0;

  // A different project, or a spec that no longer has the selected keyframe: clear what was selected.
  useEffect(() => {
    setSelected([]);
    setSelectedElement(null);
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
    if (spec && clock.get() > spec.meta.durationMs) clock.set(spec.meta.durationMs);
    if (spec && loopRegion && loopRegion.endMs > spec.meta.durationMs) setLoopRegion(null);
  }, [spec, selectedElement, loopRegion, clock]);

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

  const { edit, seal, undo, redo } = ctl;
  /** Keys whose press this editor kept to itself, until they are released. */
  const keptKeys = useRef(new Set<string>());
  useEffect(() => {
    if (!active || !spec) return;
    const frame = 1000 / spec.meta.fps;
    const onKey = (e: KeyboardEvent): void => {
      if (isTyping(e.target) || dialogIsOpen()) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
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
        setSelected([]);
        setSelectedElement(null);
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
  }, [active, spec, readOnly, selected, edit, seal, undo, redo, togglePlay, scrub, clock]);

  const assetsKey = useMemo(() => ctl.assets.map((a) => `${a.rel}:${a.bytes}`).join("|"), [ctl.assets]);

  const rename = async (id: string, current: string): Promise<void> => {
    const title = await askName({ title: "Rename video", initial: current, confirmLabel: "Rename", validate: (v) => (v.trim() ? null : "Enter a name.") });
    if (!title) return;
    ctl.setList(await window.cascade.renameMograph(id, title.trim()));
    if (id === projectId) ctl.setMeta((m) => (m ? { ...m, title: title.trim() } : m));
  };
  const remove = async (id: string, title: string): Promise<void> => {
    const ok = await confirmDestructive({ title: `Delete "${title}"?`, body: "The video, its images and its exports are moved out of Cascade's project list.", confirmLabel: "Delete" });
    if (!ok) return;
    try {
      const metas = await window.cascade.deleteMograph(id);
      forgetClosedRows(id);
      ctl.setList(metas);
      if (id === projectId) {
        if (metas[0]) await ctl.open(metas[0].id);
        else await ctl.create("Untitled");
      }
    } catch (e) {
      ctl.setNotice(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
    }
  };

  if (ctl.loading || !spec || !ctl.meta) return <div className="mg-root mg-loading">Loading…</div>;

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
  const file = ctl.assets.find((a) => object && a.rel === object.src);

  return (
    <div className="mg-root" data-testid="mograph-root">
      <aside className="mg-projects" aria-label="Mograph videos">
        <button className="mg-btn primary mg-new" onClick={() => void ctl.create("Untitled")}>
          New video
        </button>
        <ul>
          {ctl.list.map((m) => (
            <li key={m.id} className={m.id === projectId ? "active" : ""}>
              <button className="mg-project" onClick={() => void ctl.open(m.id)} onDoubleClick={() => void rename(m.id, m.title)} title="Double-click to rename">
                {m.title}
              </button>
              <button className="mg-tl-x" aria-label={`Delete ${m.title}`} title="Delete this video" onClick={() => void remove(m.id, m.title)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="mg-center">
        <header className="mg-head">
          <h2 title={spec.approach.reason}>{ctl.meta.title}</h2>
          <span className="mg-dim">
            {outputSize(spec).width} × {outputSize(spec).height} · {spec.meta.fps} fps · approach: {spec.approach.id}
          </span>
        </header>
        <div className={"mg-stages" + (compare ? " compare" : "")}>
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
            overlay={(client, scale, drawn) => (
              <Gizmo client={client} scale={scale} drawn={drawn} spec={spec} clock={clock} selected={selectedElement} onSelect={setSelectedElement} readOnly={readOnly} edit={edit} seal={seal} onGrab={() => setPlaying(false)} />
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
            <span className="mg-dim">Shift-drag on the ruler to loop a section</span>
          )}
          {hasHeavy && (
            <label className="mg-check-inline" title="A quicker preview: no glow (bloom) and half the particles. Exports are not affected: choose their quality in the Export tab.">
              <input type="checkbox" checked={draft} data-testid="mograph-draft" onChange={(e) => setDraft(e.target.checked)} /> Draft preview
            </label>
          )}
          <span className="mg-spacer" />
          <button className="mg-btn" onClick={undo} disabled={!ctl.canUndo || readOnly} title="Undo (Ctrl+Z)" data-testid="mograph-undo">
            Undo
          </button>
          <button className="mg-btn" onClick={redo} disabled={!ctl.canRedo || readOnly} title="Redo (Ctrl+Shift+Z)">
            Redo
          </button>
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
            <input type="range" min={1} max={8} step={0.25} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Timeline zoom" />
          </label>
        </div>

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
          edit={edit}
          seal={seal}
          zoom={zoom}
        />
        {selected.length > 0 && <KeyframeInspector spec={spec} selected={selected} readOnly={readOnly} edit={edit} seal={seal} onSelect={setSelected} />}
        {object?.type === "video" && <ClipInspector clip={object} hasAudio={!!file?.hasAudio} readOnly={readOnly} edit={edit} seal={seal} />}
        {(object?.type === "lottie" || object?.type === "particles") && <LayerInspector el={object} durationMs={durationMs} readOnly={readOnly} edit={edit} seal={seal} />}
        {object && is3dElement(object) && <Object3dInspector el={object} spec={spec} animations={file?.animations ?? []} clock={clock} readOnly={readOnly} edit={edit} seal={seal} />}
        {voiceFile && <audio ref={audioRef} src={`${ctl.meta.assetBase}${encodeURIComponent(voiceFile)}?v=${voiceStamp}`} preload="auto" />}
      </section>

      <aside className="mg-side">
        <nav className="mg-side-tabs" role="tablist" aria-label="Mograph panels">
          {(["chat", "assets", "versions", "export"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={side === t} className={"mg-side-tab" + (side === t ? " active" : "")} onClick={() => setSide(t)}>
              {t === "chat" ? "Assistant" : t === "assets" ? `Assets (${ctl.assets.filter((a) => a.kind !== "audio").length})` : t === "versions" ? `Versions (${ctl.versions.length})` : "Export"}
            </button>
          ))}
        </nav>
        <div className="mg-side-body" hidden={side !== "chat"}>
          <ChatPanel ctl={ctl} model={model} />
        </div>
        {side === "assets" && (
          <div className="mg-side-body">
            <AssetsPanel ctl={ctl} onInsert={insert} onInsertBuiltIn={insertBuiltIn} />
          </div>
        )}
        {side === "versions" && (
          <div className="mg-side-body">
            <VersionsPanel ctl={ctl} spec={spec} compare={compare} onCompare={setCompare} />
          </div>
        )}
        {side === "export" && (
          <div className="mg-side-body">
            <ExportPanel ctl={ctl} spec={spec} clock={clock} />
          </div>
        )}
      </aside>
    </div>
  );
}
