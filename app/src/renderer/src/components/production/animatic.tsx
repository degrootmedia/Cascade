import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Retry720pAction, type SequenceTimelineItem } from "../../../../shared/ipc.js";
import { PlayButtonIcon, StopButtonIcon } from "../icons.js";
import { GenerationMenu, useGenerationMenu } from "../generation-menu.js";
import { usePersistedCollapsed } from "./persisted-state.js";
import { mediaRev } from "./media-rev.js";
import { DraftMark } from "./draft-ui.js";
import { blendUnderShouldSeek, createFramePinner, loopWrapAt, type TimelineLoopRegion, type TimelineOverride } from "./timeline-preview.js";

/** Timeline preview: max simultaneously-mounted pooled preview <video>s. */
export const VIDEO_POOL_MAX = 12;

/** How far into a timeline frame a stepped picture samples its source, as
 *  a part of that frame: far enough from the frame's edge that a rounding
 *  error cannot tip it into the neighbouring frame, near enough that a
 *  clip sped up several times still lands in the frame the render shows. */
const STEP_FRAME_INSET = 1 / 8;

export const STEPS: { n: 1 | 2 | 3 | 4 | 5; title: string; desc: string }[] = [
  { n: 1, title: "Script", desc: "PDF / DOCX / Google Doc → two-column shot breakdown" },
  { n: 2, title: "Design", desc: "Master style + character consistency keys" },
  { n: 3, title: "Storyboard", desc: "Board frames per shot" },
  { n: 4, title: "Animatic", desc: "Timed pre-viz timeline" },
  { n: 5, title: "Assembly", desc: "Audio + final render + manifest" },
];

export interface LogLine {
  id: string;
  at: string;
  message: string;
  level: "info" | "error" | "done";
  /** Optional 720p-retry offer rendered as a button on this line. */
  action?: Retry720pAction;
}


/** Real-time playback preview (monitor + transport). Plays the
 *  resolved timeline: picture items from the video pool, audio from
 *  one hidden <audio> per audio-track clip, all synced to the shared
 *  playhead owned by the Step 4 section. */

export function TimelinePreview({
  prodId, timelineOverride, fps: fpsProp = 24,
  playheadSec: playhead, onPlayheadChange: setPlayhead, playing, onPlayingChange: setPlaying, onSaveAsReference, loopRegion,
}: {
  prodId: string;
  /** The timeline's frame rate (the production's render rate). A parked
   *  or stepped monitor shows whole timeline frames at this rate. */
  fps?: number;
  /** Preview items resolved from Production.timeline (proxy-preferred) —
   *  the ONLY timeline this preview plays. Editing lives in the
   *  TimelineEditor below; this component is the monitor + transport. */
  timelineOverride: TimelineOverride;
  /** Shared playhead in seconds, owned by the Step 4 section so the
   *  editor below follows playback and its scrubs seek this preview. */
  playheadSec: number;
  onPlayheadChange: (sec: number) => void;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  /** Copy the previewed shot's generated clip/frame into the production
   *  as a new reference (right-click the preview). */
  onSaveAsReference?: (shotId: string, rel: string) => void;
  /** Loop In/Out region from the editor below: with Loop on, the
   *  transport wraps from Out back to In instead of playing past. */
  loopRegion?: TimelineLoopRegion;
}) {
  // Preview items resolved from the production timeline: one block per
  // resolved span, topmost visible video winning (the render's rule).
  const shots: SequenceTimelineItem[] = timelineOverride.items;
  const fps = Number.isFinite(fpsProp) && fpsProp >= 1 ? fpsProp : 24;
  const sumDur = shots.reduce((n, s) => n + s.durationSec, 0) || 0.1;
  const total = sumDur;
  const [animaticMuted, setAnimaticMuted] = useState(false);

  const scrubRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const [previewHeight, setPreviewHeight] = useState(440);
  const genMenu = useGenerationMenu();

  // ---- Per-shot video pool (state) ------------------------------------
  // The preview pane keeps one <video> element MOUNTED PER SHOT
  // (LRU-capped): cutting between clips toggles visibility instead of
  // swapping src, which is what removes the black reload flash.
  const playheadRef = useRef(0);
  // Pooled video elements + LRU bookkeeping, keyed by shot id.
  const videoElsRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const poolLruRef = useRef<Map<string, number>>(new Map());
  const poolTickRef = useRef(0);
  const [mountedVideos, setMountedVideos] = useState<string[]>([]);



  /** Cumulative start time of each shot in seconds. */
  const starts = useMemo(() => {
    const acc: number[] = [];
    let t = 0;
    for (const s of shots) { acc.push(t); t += s.durationSec ?? 3; }
    return acc;
  }, [shots]);

  /** Index of the shot the playhead is currently inside. */
  const activeIdx = useMemo(() => {
    if (playhead < 0 || !shots.length) return -1;
    for (let i = 0; i < shots.length; i++) {
      const end = starts[i] + (shots[i].durationSec ?? 3);
      if (playhead < end) return i;
    }
    return shots.length - 1;
  }, [playhead, shots, starts]);

  // Audio-track playback: one hidden <audio> per audio clip in the
  // override, synced to the shared playhead like the video pool.
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const stopFlagRef = useRef(0);
  // The rAF tick reads the loop region through a ref so toggling
  // Loop or moving I/O mid-playback takes effect immediately.
  const loopRegionRef = useRef(loopRegion);
  loopRegionRef.current = loopRegion;
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const startedHeadRef = useRef(0);
  const audioItems = timelineOverride.audioItems;
  const pauseAllAudio = useCallback(() => {
    for (const el of audioElsRef.current.values()) { try { el.pause(); } catch {} }
  }, []);

  const stop = useCallback(() => {
    stopFlagRef.current++;
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    pauseAllAudio();
    setPlaying(false);
  }, [pauseAllAudio]);

  // Playhead/playing are owned by the parent section: when it pauses us
  // from outside (an editor scrub, a production switch), halt the local
  // transport too. Idempotent with stop() above.
  useEffect(() => {
    if (playing) return;
    stopFlagRef.current++;
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    pauseAllAudio();
  }, [playing, pauseAllAudio]);

  const play = useCallback(async () => {
    if (playing) { stop(); return; }
    const flag = ++stopFlagRef.current;
    const head = playhead;
    startedHeadRef.current = head;
    startedAtRef.current = performance.now() / 1000;
    // Start every audio clip active at the playhead (the per-frame
    // sync effect keeps them aligned and starts later ones).
    const toPlay: Promise<void>[] = [];
    for (const item of audioItems) {
      const el = audioElsRef.current.get(item.id);
      if (!el) continue;
      const local = head - item.startSec;
      if (local < 0 || local >= item.durationSec) continue;
      const rate = item.rateAt(local);
      if (rate < 0) continue; // reversed audio previews silent (render is exact)
      try { el.currentTime = item.sourceAt(local); } catch {}
      try { el.playbackRate = Math.max(0.1, Math.min(4, rate || 1)); } catch {}
      el.volume = animaticMuted || item.muted ? 0 : Math.max(0, Math.min(1, item.gainAt(local)));
      toPlay.push(el.play().catch(() => {}));
    }
    await Promise.all(toPlay);
    // Re-anchor the wall clock after play() settles (it may be async).
    startedAtRef.current = performance.now() / 1000;
    setPlaying(true);
    const tick = () => {
      if (flag !== stopFlagRef.current) return;
      const h = startedHeadRef.current + (performance.now() / 1000 - startedAtRef.current);
      // Loop region: wrap Out -> In and keep playing (re-anchoring
      // the wall clock so the drift-corrected media re-syncs).
      const wrap = loopRegionRef.current ? loopWrapAt(loopRegionRef.current, h) : null;
      if (wrap != null) {
        startedHeadRef.current = wrap;
        startedAtRef.current = performance.now() / 1000;
        setPlayhead(wrap);
        rafRef.current = requestAnimationFrame(tick);
        return;
      }
      if (h >= total) { stop(); setPlayhead(0); return; }
      setPlayhead(h);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [playing, playhead, audioItems, animaticMuted, total, stop]);

  useEffect(() => () => stop(), [stop]);

  // Spacebar toggles playback wherever focus sits in the animatic room
  // (a clicked button, select, slider, ...). Only a text field keeps
  // Space as typing. The keyup half is guarded too: a focused button
  // fires its click on Space *release*, so an unguarded keyup would
  // re-trigger that control right after the keydown toggle.
  const playRef = useRef(play);
  useEffect(() => { playRef.current = play; }, [play]);
  const shotsLenRef = useRef(shots.length);
  useEffect(() => { shotsLenRef.current = shots.length; }, [shots.length]);
  useEffect(() => {
    const NON_TEXT_INPUT = new Set(["button", "submit", "reset", "checkbox", "radio", "range", "file", "color", "image", "hidden"]);
    const isTextField = (el: Element | null) => {
      if (!el) return false;
      if ((el as HTMLElement).isContentEditable) return true;
      const tag = el.tagName;
      if (tag === "TEXTAREA") return true;
      if (tag === "INPUT") return !NON_TEXT_INPUT.has(((el as HTMLInputElement).type || "text").toLowerCase());
      return false;
    };
    const isSpace = (e: KeyboardEvent) => e.code === "Space" || e.key === " " || e.key === "Spacebar";
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isSpace(e)) return;
      if (e.repeat) { e.preventDefault(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as Element | null;
      if (isTextField(target)) return;
      // Claim Space for every non-text target before any other gate:
      // even with nothing to play (empty or audio-only timeline, so
      // the preview shows its empty state while the editor below is
      // live), Space must not fall through and re-trigger the
      // focused control on release.
      e.preventDefault();
      if (!shotsLenRef.current) return;
      e.preventDefault();
      void playRef.current();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!isSpace(e)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTextField(e.target as Element | null)) return;
      e.preventDefault();
      if (!shotsLenRef.current) return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // ---- Zoomable strip + per-shot video pool (behavior) -------------------

  const activeId = activeIdx >= 0 && shots[activeIdx] ? shots[activeIdx].id : null;
  /** Playhead's local time within the shot it sits in. */
  const offsetInShot = activeIdx >= 0 ? Math.max(0, playhead - (starts[activeIdx] ?? 0)) : 0;

  /** Source timestamp for the playhead inside the active block's window. */
  const activeItem = activeIdx >= 0 ? shots[activeIdx] : null;
  const overrideSourceAt = activeItem ? timelineOverride?.sourceAt.get(activeItem.id) : undefined;
  /** Outgoing side of a dissolve covering the active item (Item 8). */
  const activeBlend = activeItem ? timelineOverride?.blendFrom.get(activeItem.id) : undefined;
  /** The NEXT item's dissolve, preloaded (hidden, seeked to its first
   *  frame) so the under-layer is already decoded when the blend
   *  starts — mounting it at the blend's first frame left it black
   *  while loading, which read as a dip to black. */
  const nextItem = activeIdx >= 0 ? shots[activeIdx + 1] : undefined;
  const nextBlend = !activeBlend && nextItem ? timelineOverride?.blendFrom.get(nextItem.id) : undefined;
  const underBlend = activeBlend ?? nextBlend;
  const blendRate = activeBlend
    ? (activeBlend.sourceAt(offsetInShot + 0.05) - activeBlend.sourceAt(offsetInShot)) / 0.05
    : 1;
  const blendVideoRef = useRef<HTMLVideoElement | null>(null);
  const activeVideoTime = overrideSourceAt ? overrideSourceAt(offsetInShot) : offsetInShot;
  /** Instantaneous preview rate from the override mapping (negative when
   *  the clip plays in reverse — browsers can't play backwards, so the
   *  frame-pin effect steps it instead of free-running). */
  const overrideRate = overrideSourceAt
    ? (overrideSourceAt(offsetInShot + 0.05) - overrideSourceAt(offsetInShot)) / 0.05
    : 1;
  /** The active clip's picture is STEPPED (its paused <video> seeked to
   *  the frame under the playhead) rather than played: whenever the
   *  transport is parked, and all through a reversed clip. */
  const stepped = !playing || overrideRate < 0;
  /** Where a stepped picture samples the active block: a little way into
   *  the TIMELINE FRAME the playhead is in, like the render, which shows
   *  whole timeline frames. Sampling at the playhead itself put a parked
   *  monitor one frame off the render whenever the playhead sat on a
   *  frame boundary (where the editor parks it): a reversed clip showed
   *  the frame past its range, a forward one could slip a frame back on
   *  a rounding error. It also means one seek per timeline frame, not one
   *  per screen refresh. */
  const stepInset = STEP_FRAME_INSET / fps;
  const steppedOffset = activeItem
    ? Math.min(
        Math.max((Math.floor(playhead * fps + 1e-6) + STEP_FRAME_INSET) / fps - (starts[activeIdx] ?? 0), stepInset),
        Math.max(stepInset, activeItem.durationSec)
      )
    : 0;
  const steppedVideoTime = overrideSourceAt ? overrideSourceAt(steppedOffset) : steppedOffset;
  /** Serializes those seeks, one in flight per element: a seek asked
   *  for on every animation frame never lands (see createFramePinner). */
  const pinner = useMemo(() => createFramePinner(), []);

  playheadRef.current = playhead;





  // Mount <video> elements for the active shot and its neighbours ahead of
  // time so approaching cuts never reload; evict least-recently-active ones
  // beyond VIDEO_POOL_MAX so long timelines don't hold every clip open.
  useEffect(() => {
    if (activeIdx < 0) return;
    const tick = ++poolTickRef.current;
    for (let i = Math.max(0, activeIdx - 2); i <= Math.min(shots.length - 1, activeIdx + 2); i++) {
      if (shots[i]?.videoPath) poolLruRef.current.set(shots[i].id, tick);
    }
    const valid = new Set<string>();
    shots.forEach((s) => { if (s.videoPath) valid.add(s.id); });
    const next = [...poolLruRef.current.entries()]
      .filter(([id]) => valid.has(id))
      .sort((a, b) => b[1] - a[1])
      .slice(0, VIDEO_POOL_MAX)
      .map(([id]) => id);
    setMountedVideos((prev) => (
      prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next
    ));
  }, [activeIdx, shots]);

  // Pool transport: pause everything except the active shot. The active one
  // snaps to the playhead's local time, then plays or pauses with the clock.
  useEffect(() => {
    videoElsRef.current.forEach((v, id) => {
      if (id === activeId) return;
      try { if (!v.paused) v.pause(); } catch {}
    });
    if (!activeId) return;
    const v = videoElsRef.current.get(activeId);
    if (!v) return;
    if (stepped) {
      try { if (!v.paused) v.pause(); } catch {}
      pinner.pin(v, steppedVideoTime);
      return;
    }
    pinner.release(v);
    try {
      if (v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0) {
        // A clip parked on its first frame ahead of the cut is already
        // there (within a frame): seeking again would only hold the cut up.
        const at = Math.min(activeVideoTime, v.duration);
        if (Math.abs(v.currentTime - at) > 0.05) v.currentTime = at;
      }
    } catch {}
    try { v.playbackRate = Math.max(0.1, Math.min(4, Math.abs(overrideRate) || 1)); } catch {}
    void v.play().catch(() => {});
    // activeVideoTime intentionally omitted: mid-playback offsets advance
    // every frame while the video free-runs against the wall clock between
    // cuts (it only re-pins here on cuts and play/pause toggles). `stepped`
    // only changes with playing or with the active clip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, activeIdx, activeId]);

  // Park the next clip's pooled <video> on its first frame while it waits,
  // hidden. A cut then starts on that frame: before, it started on whatever
  // the element last showed (the file's first frame, which a reversed or a
  // trimmed clip never shows) until its first seek had landed.
  useEffect(() => {
    const next = activeIdx >= 0 ? shots[activeIdx + 1] : undefined;
    if (!next?.videoPath) return;
    const v = videoElsRef.current.get(next.id);
    const firstFrameAt = timelineOverride.sourceAt.get(next.id);
    if (v && firstFrameAt && v.paused) pinner.pin(v, firstFrameAt(stepInset));
  }, [activeIdx, shots, mountedVideos, timelineOverride, pinner, stepInset]);

  // Embedded clip audio follows the override gain curve (volume ×
  // fades × track, Item 7) as the playhead moves — preview plays the
  // same gain math the render encodes.
  useEffect(() => {
    if (!timelineOverride || !activeId) return;
    const v = videoElsRef.current.get(activeId);
    if (!v) return;
    const g = timelineOverride.gainAt.get(activeId);
    try { v.volume = animaticMuted ? 0 : Math.max(0, Math.min(1, g ? g(offsetInShot) : 1)); } catch {}
  }, [playhead, activeId, timelineOverride, animaticMuted, offsetInShot]);

  // Ramp-following preview rate: the pool-transport effect sets the rate
  // once at cut-in (enough for constant speeds), but a speed RAMP's rate
  // changes continuously — follow the override derivative as the
  // playhead advances and re-pin on drift, so preview motion actually
  // accelerates/decelerates through the curve (approximate; the render
  // is exact). Forward playback only; reverse is frame-pinned below.
  useEffect(() => {
    if (stepped || !activeId) return;
    const v = videoElsRef.current.get(activeId);
    if (!v) return;
    try { v.playbackRate = Math.max(0.1, Math.min(4, Math.abs(overrideRate) || 1)); } catch {}
    try {
      if (v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0
        && Math.abs(v.currentTime - activeVideoTime) > 0.4) {
        v.currentTime = Math.min(Math.max(0, activeVideoTime), v.duration);
      }
    } catch {}
  }, [playhead, playing, activeId, timelineOverride, overrideRate, activeVideoTime]);

  // Audio-track sync: each mounted <audio> follows the shared
  // playhead - playing inside its window at the clip's rate and gain,
  // paused outside it; drift beyond 0.4s re-pins (ramps included).
  useEffect(() => {
    for (const item of audioItems) {
      const el = audioElsRef.current.get(item.id);
      if (!el) continue;
      const local = playhead - item.startSec;
      const inWindow = local >= 0 && local < item.durationSec;
      const rate = inWindow ? item.rateAt(local) : 1;
      if (!inWindow || !playing || rate < 0) {
        if (!el.paused) { try { el.pause(); } catch {} }
        continue;
      }
      el.volume = animaticMuted || item.muted ? 0 : Math.max(0, Math.min(1, item.gainAt(local)));
      try { el.playbackRate = Math.max(0.1, Math.min(4, rate || 1)); } catch {}
      try {
        const want = item.sourceAt(local);
        if (el.readyState >= 1 && Number.isFinite(el.duration) && el.duration > 0 && Math.abs(el.currentTime - want) > 0.4) {
          el.currentTime = Math.min(Math.max(0, want), el.duration);
        }
      } catch {}
      if (el.paused) void el.play().catch(() => {});
    }
  }, [playhead, playing, audioItems, animaticMuted]);

  // Dissolve preview (Item 8): the outgoing clip plays on a dedicated
  // under-layer while the incoming (active) video fades in over it —
  // opacity follows blend progress; both sides use the same loose
  // source mapping and gain curves as the render.
  useEffect(() => {
    const blendOpacity = activeBlend ? String(Math.min(1, Math.max(0, offsetInShot / Math.max(0.0001, activeItem?.durationSec ?? 1)))) : "";
    videoElsRef.current.forEach((el, id) => {
      try { el.style.opacity = activeBlend && id === activeId ? blendOpacity : ""; } catch {}
    });
    // Incoming STILL: fade the monitor thumb the same way.
    try {
      const thumb = previewRef.current?.querySelector(".prod-timeline-thumb") as HTMLElement | null;
      if (thumb) thumb.style.opacity = blendOpacity;
    } catch {}
    const bv = blendVideoRef.current;
    if (!bv) return;
    if (!activeBlend) {
      // Preload the upcoming blend's under-layer: park it on the
      // blend's first frame (paused) so activation starts decoded.
      if (nextBlend?.videoPath) {
        try { if (!bv.paused) bv.pause(); } catch {}
        pinner.pin(bv, nextBlend.sourceAt(stepInset));
      }
      return;
    }
    if (!activeBlend.videoPath) return; // still under-layer: no transport
    try { bv.volume = animaticMuted || activeBlend.muted ? 0 : Math.max(0, Math.min(1, activeBlend.gainAt(offsetInShot))); } catch {}
    if (!playing || blendRate < 0) {
      // Parked, or a reversed outgoing clip: stepped to the frame under
      // the playhead, one seek at a time, like the active clip.
      try { if (!bv.paused) bv.pause(); } catch {}
      pinner.pin(bv, activeBlend.sourceAt(steppedOffset));
      return;
    }
    pinner.release(bv);
    try {
      if (bv.readyState >= 1 && Number.isFinite(bv.duration) && bv.duration > 0) {
        // While it plays, seek only on real drift. Seeking every frame
        // starved the decoder (readyState stuck at HAVE_METADATA) so
        // the under-layer painted BLACK and the dissolve dipped to
        // black instead of crossfading.
        const want = Math.min(Math.max(0, activeBlend.sourceAt(offsetInShot)), bv.duration);
        if (blendUnderShouldSeek(playing, bv.currentTime, want)) bv.currentTime = want;
      }
    } catch {}
    try { bv.playbackRate = Math.max(0.1, Math.min(4, Math.abs(blendRate) || 1)); } catch {}
    void bv.play().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playhead, activeId, playing, activeBlend, nextBlend, animaticMuted, offsetInShot]);

  // Parked, scrubbing, or a reversed clip playing: pin the active clip to
  // the frame under the playhead.
  useEffect(() => {
    if (!stepped || !activeId) return;
    const v = videoElsRef.current.get(activeId);
    if (v) pinner.pin(v, steppedVideoTime);
  }, [stepped, activeIdx, activeId, steppedVideoTime, pinner]);

  // ---- Interactions -----------------------------------------------------



  /** Drag the preview's bottom border to resize. */
  const resizeRef = useRef<{ startY: number; startH: number } | null>(null);
  const onResizeDown = (e: React.PointerEvent) => {
    resizeRef.current = { startY: e.clientY, startH: previewHeight };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    const dy = e.clientY - r.startY;
    setPreviewHeight(Math.max(80, Math.min(640, r.startH + dy)));
  };
  const onResizeUp = (e: React.PointerEvent) => {
    if (!resizeRef.current) return;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    resizeRef.current = null;
  };

  /** Seek by pointer position on the transport scrubber (full-range). */
  const seekFromEvent = (ref: React.RefObject<HTMLElement>, clientX: number) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0)) return;
    const x = clientX - r.left;
    setPlayhead(Math.max(0, Math.min(total, (x / r.width) * total)));
  };
  const headDragRef = useRef<{ ref: React.RefObject<HTMLElement> } | null>(null);
  const onSeekDown = (ref: React.RefObject<HTMLElement>) => (e: React.PointerEvent) => {
    // Left button only.
    if (e.button !== 0) return;
    headDragRef.current = { ref };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    stop();
    seekFromEvent(ref, e.clientX);
    e.preventDefault();
  };
  const onSeekMove = (e: React.PointerEvent) => {
    const d = headDragRef.current;
    if (!d) return;
    seekFromEvent(d.ref, e.clientX);
  };
  const onSeekUp = (e: React.PointerEvent) => {
    if (!headDragRef.current) return;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    headDragRef.current = null;
  };

  if (!shots.length) {
    return <p className="hint">Nothing on the timeline yet - add clips in the timeline editor below.</p>;
  }

  const activeShot = activeIdx >= 0 ? shots[activeIdx] : null;
  const activeThumb = activeShot?.artwork;
  const headX = total > 0 ? (playhead / total) * 100 : 0;

  return (
    <div className="prod-animatic-body">
      <div
        className="prod-animatic-preview"
        ref={previewRef}
        style={{ height: `${previewHeight}px` }}
        title={activeShot?.videoPath || activeShot?.artwork ? "Right-click for save, copy, edit, or reference options" : undefined}
        onContextMenu={(e) => {
          // The shared take menu is shot-addressed (delete/save name a shot);
          // a sequence's takes are managed on its own canvas instead.
          if (activeShot?.kind === "sequence") return;
          const rel = activeShot?.videoPath ?? activeShot?.artwork;
          if (activeShot && rel) genMenu.open(e, rel, { src: cascadeMedia(prodId, rel), media: activeShot.videoPath ? "video" : "image" });
        }}
      >
        {/* One mounted <video> per recently-active shot (LRU-capped); only the
            active clip is visible, so cuts swap pixels instead of reloading
            media — no black flash between clips. The wall clock drives which
            clip shows; a video longer than its shot is cut at the boundary and
            a shorter one loops. */}
        {underBlend?.videoPath && (
          <video
            key={`blend:${underBlend.videoPath}`}
            ref={blendVideoRef}
            className={"prod-animatic-video" + (activeBlend ? " blend-under" : "")}
            src={`cascade-media://${prodId}/${encodeURIComponent(underBlend.videoPath)}`}
            muted={!!underBlend.muted}
            preload="auto"
            playsInline
            onLoadedMetadata={(e) => pinner.landed(e.currentTarget)}
            onSeeked={(e) => pinner.landed(e.currentTarget)}
          />
        )}
        {underBlend?.stillPath && (
          <img
            key={`blend:${underBlend.stillPath}`}
            className={"prod-animatic-video" + (activeBlend ? " blend-under" : "")}
            src={`cascade-media://${prodId}/${encodeURIComponent(underBlend.stillPath)}`}
            alt=""
          />
        )}
        {mountedVideos.map((vidId) => {
          const s = shots.find((q) => q.id === vidId);
          if (!s?.videoPath) return null;
          const isActive = vidId === activeShot?.id;
          return (
            <video
              key={vidId}
              ref={(el) => {
                if (el) videoElsRef.current.set(vidId, el);
                else videoElsRef.current.delete(vidId);
              }}
              className={"prod-animatic-video" + (isActive ? " live" : "")}
              src={`cascade-media://${prodId}/${encodeURIComponent(s.videoPath)}`}
              muted={!!s.muted}
              loop
              preload="auto"
              playsInline
              onLoadedMetadata={() => {
                const v = videoElsRef.current.get(vidId);
                if (!v) return;
                // Waiting its turn: the frame it was parked on, if any.
                if (!isActive) { pinner.landed(v); return; }
                if (stepped) { pinner.pin(v, steppedVideoTime); return; }
                if (!Number.isFinite(v.duration) || v.duration <= 0) return;
                try { v.currentTime = Math.min(activeVideoTime, v.duration); } catch {}
                try { v.playbackRate = Math.max(0.1, Math.min(4, Math.abs(overrideRate) || 1)); } catch {}
                void v.play().catch(() => {});
              }}
              onSeeked={(e) => pinner.landed(e.currentTarget)}
            />
          );
        })}
        {activeShot && !activeShot.videoPath && activeThumb ? (
          // The clip's own file, as on the timeline below — not the shot's thumbnail.
          <img className="prod-timeline-thumb" src={cascadeMedia(prodId, activeThumb)} alt="Held still" />
        ) : null}
        {activeShot && !activeThumb ? (
          <div className="prod-animatic-preview-slate">
            <span>SLATE</span>
            <strong>{activeShot.number}</strong>
          </div>
        ) : null}
        {!activeShot && <div className="prod-animatic-preview-slate"><span>No shots yet</span></div>}
        {/* The clip under the playhead is a 480p draft: said over the monitor, never in the picture. */}
        {activeShot?.videoPath && <DraftMark rel={activeShot.videoPath} />}
        <div
          className="prod-animatic-preview-resize"
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeUp}
          onPointerCancel={onResizeUp}
          title="Drag to resize the preview"
        />
      </div>

<div className="prod-animatic-transport">
        <button
          onClick={() => void play()}
          disabled={!shots.length}
          title={playing ? "Pause playback" : "Play from playhead"}
        >
          {playing ? "❚❚" : <PlayButtonIcon size={15} />}
        </button>
        <button onClick={() => { stop(); setPlayhead(0); }} title="Stop and rewind"><StopButtonIcon size={15} /></button>
        <button onClick={() => setAnimaticMuted((m) => !m)} title={animaticMuted ? "Unmute animatic audio" : "Mute animatic audio"} aria-label={animaticMuted ? "Unmute animatic audio" : "Mute animatic audio"}>{animaticMuted ? "Unmute" : "Mute"}</button>
        <div
          className="prod-animatic-scrub"
          ref={scrubRef}
          onPointerDown={onSeekDown(scrubRef)}
          onPointerMove={onSeekMove}
          onPointerUp={onSeekUp}
          onPointerCancel={onSeekUp}
          title="Drag the playhead, or click to seek"
        >
          <div className="prod-animatic-scrub-fill" style={{ width: `${headX}%` }} />
          <div className="prod-animatic-scrub-head" style={{ left: `${headX}%` }} />
        </div>

        <span className="prod-animatic-time">
          {formatRuntime(playhead)} / {formatRuntime(total)}
        </span>
      </div>


      {/* Hidden audio-track players - one per audio clip, synced to
          the shared playhead by the transport. */}
      {audioItems.map((item) => (
        <audio
          key={item.id}
          ref={(el) => {
            if (el) audioElsRef.current.set(item.id, el);
            else audioElsRef.current.delete(item.id);
          }}
          src={cascadeMedia(prodId, item.rel)}
          preload="auto"
          hidden
        />
      ))}
      <GenerationMenu
        menu={genMenu.menu}
        onClose={genMenu.close}
        onSaveAsReference={onSaveAsReference && activeShot ? (rel) => onSaveAsReference(activeShot.shotIds[0] ?? activeShot.id, rel) : undefined}
      />
    </div>
  );
}

export function ProdLog({ lines, onRetry720p }: { lines: LogLine[]; onRetry720p?: (action: Retry720pAction) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = usePersistedCollapsed("cascade.prodLog.collapsed");
  const [usedActions, setUsedActions] = useState<ReadonlySet<number>>(() => new Set());

  useEffect(() => {
    if (!collapsed) ref.current?.scrollTo?.({ top: ref.current.scrollHeight });
  }, [lines.length, collapsed]);
  return (
    <div className="prod-log">
      <div className="prod-log-head">
        <button
          type="button"
          className="prod-log-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? "Show activity log" : "Hide activity log"}
        >
          <span className={"prod-log-caret" + (collapsed ? " collapsed" : "")} aria-hidden="true" />
          Activity
          <span className="prod-log-count">{lines.length}</span>
        </button>
      </div>
      {!collapsed && (
        <div className="prod-log-lines" ref={ref}>
          {lines.map((l, i) => (
            <div key={i} className={"prod-log-line " + l.level}>
              <span className="prod-log-time">{l.at}</span> {l.message}{" "}
              {l.action && onRetry720p && (
                <button
                  type="button"
                  className="prod-log-action-btn"
                  disabled={usedActions.has(i)}
                  onClick={() => {
                    setUsedActions((prev) => new Set(prev).add(i));
                    onRetry720p(l.action!);
                  }}
                >
                  {usedActions.has(i) ? "Retrying…" : "Create 720p copy & retry"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


export function cascadeMedia(prodId: string, rel: string): string {
  const base = `cascade-media://${prodId}/${encodeURIComponent(rel)}`;
  const rev = mediaRev(prodId, rel);
  return rev ? `${base}?v=${rev}` : base;
}


export function formatRuntime(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = Math.round(totalSec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** One storyboard frame in the Step 3 contact sheet. The PNG lives in the
 *  production folder; the thumbnail is fetched on demand as a data URL. */


