/**
 * TimelinePreview component tests — old-animatic replacement.
 *
 * The preview above the editor is timeline-only and playhead-controlled:
 * the Step 4 section owns {playheadSec, playing}; the preview renders the
 * frame at that position, reports scrub/stop through callbacks, and has
 * no shot strip of its own (the TimelineEditor below is the only strip).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TimelinePreview } from "../src/renderer/src/components/production/animatic.js";
import { buildTimelineOverride } from "../src/renderer/src/components/production/timeline-preview.js";
import type { ProductionTimeline } from "../src/shared/ipc.js";

const timeline: ProductionTimeline = {
  version: 1,
  tracks: [{ id: "v1", kind: "video", name: "V1" }],
  clips: [
    { id: "c1", trackId: "v1", sourceKind: "video", srcRel: "clips/one.mp4", sourceInSec: 0, sourceOutSec: 8, timelineStartSec: 0 },
  ],
};

describe("TimelinePreview", () => {
  let root: Root;
  let host: HTMLDivElement;
  let restoreCascade: () => void;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    if (typeof (globalThis as Record<string, unknown>).PointerEvent === "undefined") {
      class FakePointerEvent extends MouseEvent {
        readonly pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 1;
        }
      }
      vi.stubGlobal("PointerEvent", FakePointerEvent as unknown as typeof PointerEvent);
    }
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    window.HTMLElement.prototype.setPointerCapture = vi.fn() as unknown as typeof window.HTMLElement.prototype.setPointerCapture;
    window.HTMLElement.prototype.releasePointerCapture = vi.fn() as unknown as typeof window.HTMLElement.prototype.releasePointerCapture;
    const previous = Object.getOwnPropertyDescriptor(window, "cascade");
    Object.defineProperty(window, "cascade", {
      configurable: true,
      value: { boardThumbnail: async () => null, onZoomChanged: () => () => {} },
    });
    restoreCascade = () => {
      if (previous) Object.defineProperty(window, "cascade", previous);
      else Reflect.deleteProperty(window, "cascade");
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    restoreCascade();
    vi.unstubAllGlobals();
  });

  async function renderPreview(over: Record<string, unknown> = {}) {
    const override = buildTimelineOverride(timeline, undefined, {}, new Map());
    await act(async () => {
      root.render(createElement(TimelinePreview, {
        prodId: "prod1",
        timelineOverride: override,
        playheadSec: 5,
        onPlayheadChange: () => {},
        playing: false,
        onPlayingChange: () => {},
        ...over,
      }));
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  it("shows the controlled playhead against the timeline total", async () => {
    await renderPreview();
    expect(host.querySelector(".prod-animatic-time")?.textContent).toContain("0:05 / 0:08");
    const fill = host.querySelector(".prod-animatic-scrub-fill") as HTMLElement;
    expect(fill.style.width).toBe("62.5%");
  });

  it("has no shot strip and no strip-era controls", async () => {
    await renderPreview();
    expect(host.querySelector(".prod-animatic-strip")).toBeNull();
    expect(host.querySelector(".prod-animatic-block")).toBeNull();
    expect(host.querySelector(".prod-animatic-edittools")).toBeNull();
    const texts = [...host.querySelectorAll("button")].map((b) => b.textContent);
    expect(texts).not.toContain("Fit to VO");
    expect(host.querySelector(".prod-animatic-total-input")).toBeNull();
  });

  it("plays audio-track clips from hidden per-clip players (no VO/music beds)", async () => {
    const playStub = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const tl2: ProductionTimeline = {
      ...timeline,
      tracks: [...timeline.tracks, { id: "a1", kind: "audio", name: "A1" }],
      clips: [
        ...timeline.clips,
        { id: "au", trackId: "a1", sourceKind: "audio", srcRel: "audio/tone.mp3", sourceInSec: 0, sourceOutSec: 6, timelineStartSec: 1, volume: 0.5 },
      ],
    };
    const override = buildTimelineOverride(tl2, undefined, {}, new Map());
    await renderPreview({ timelineOverride: override, playing: true, playheadSec: 2 });
    const els = [...host.querySelectorAll("audio")] as HTMLAudioElement[];
    expect(els).toHaveLength(1);
    expect(els[0].getAttribute("src")).toContain("audio%2Ftone.mp3");
    expect(els[0].volume).toBeCloseTo(0.5, 6);
    expect(playStub).toHaveBeenCalled();
    // The legacy under-preview VO waveform strip and bed meter are gone.
    expect(host.querySelector(".prod-animatic-wave-row")).toBeNull();
    expect(host.querySelector(".prod-animatic-meter")).toBeNull();
    playStub.mockRestore();
  });

  it("scrubbing the transport reports seek + pause through the callbacks", async () => {
    const heads: number[] = [];
    const plays: boolean[] = [];
    await renderPreview({
      onPlayheadChange: (s: number) => heads.push(s),
      onPlayingChange: (p: boolean) => plays.push(p),
    });
    const scrub = host.querySelector(".prod-animatic-scrub") as HTMLElement;
    scrub.getBoundingClientRect = () =>
      ({ left: 0, right: 200, top: 0, bottom: 10, width: 200, height: 10, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => {
      scrub.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 100 }));
    });
    expect(heads[heads.length - 1]).toBeCloseTo(4, 6);
    expect(plays).toContain(false);
  });

  it("playback advances the playhead at wall-clock rate (1x)", async () => {
    // Stateful harness mirroring TimelineSection: the preview reports the
    // head up, the parent feeds it straight back down as a prop.
    const heads: number[] = [];
    const override = buildTimelineOverride(timeline, undefined, {}, new Map());
    function Harness() {
      const [head, setHead] = useState(0);
      const [playing, setPlaying] = useState(false);
      return createElement(TimelinePreview, {
        prodId: "prod1",
        timelineOverride: override,
        playheadSec: head,
        onPlayheadChange: (s: number) => { heads.push(s); setHead(s); },
        playing,
        onPlayingChange: setPlaying,
      });
    }
    // Media elements report themselves ready so play() doesn't wait, and
    // jsdom's play() (returns undefined) becomes a resolved promise.
    const playStub = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pauseStub = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const prevReady = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "readyState");
    Object.defineProperty(window.HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
    // Manual RAF + clock.
    let rafCb: FrameRequestCallback | null = null;
    vi.stubGlobal("requestAnimationFrame", ((cb: FrameRequestCallback) => { rafCb = cb; return 1; }) as typeof window.requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", (() => { rafCb = null; }) as typeof window.cancelAnimationFrame);
    let nowMs = 100000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    try {
      await act(async () => {
        root.render(createElement(Harness));
        await new Promise((r) => setTimeout(r, 20));
      });
      const playBtn = [...host.querySelectorAll("button")].find((b) => b.title === "Play from playhead") as HTMLButtonElement;
      await act(async () => { playBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
      expect(rafCb).not.toBeNull();
      // Simulate 2.0s of playback in 100ms frames.
      for (let i = 0; i < 20; i++) {
        nowMs += 100;
        const cb = rafCb as FrameRequestCallback | null;
        rafCb = null;
        await act(async () => { cb?.(nowMs); });
      }
      const last = heads[heads.length - 1];
      expect(last).toBeGreaterThan(1.8);
      expect(last).toBeLessThan(2.2);
    } finally {
      nowSpy.mockRestore();
      playStub.mockRestore();
      pauseStub.mockRestore();
      if (prevReady) Object.defineProperty(window.HTMLMediaElement.prototype, "readyState", prevReady);
    }
  });

  it("loop region wraps playback from Out back to In and keeps playing", async () => {
    const heads: number[] = [];
    const override = buildTimelineOverride(timeline, undefined, {}, new Map());
    function Harness() {
      const [head, setHead] = useState(0);
      const [playing, setPlaying] = useState(false);
      return createElement(TimelinePreview, {
        prodId: "prod1",
        timelineOverride: override,
        playheadSec: head,
        onPlayheadChange: (s: number) => { heads.push(s); setHead(s); },
        playing,
        onPlayingChange: setPlaying,
        loopRegion: { inSec: 2, outSec: 4, enabled: true },
      });
    }
    const playStub = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pauseStub = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const prevReady = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "readyState");
    Object.defineProperty(window.HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
    const raf: { cb: FrameRequestCallback | null } = { cb: null };
    vi.stubGlobal("requestAnimationFrame", ((cb: FrameRequestCallback) => { raf.cb = cb; return 1; }) as typeof window.requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", (() => { raf.cb = null; }) as typeof window.cancelAnimationFrame);
    let nowMs = 100000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    try {
      await act(async () => {
        root.render(createElement(Harness));
        await new Promise((r) => setTimeout(r, 20));
      });
      const playBtn = [...host.querySelectorAll("button")].find((b) => b.title === "Play from playhead") as HTMLButtonElement;
      await act(async () => { playBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
      // 10s of playback in 250ms frames, starting before the region.
      for (let i = 0; i < 40; i++) {
        nowMs += 250;
        const cb = raf.cb;
        raf.cb = null;
        await act(async () => { cb?.(nowMs); });
      }
      // Entered the region, wrapped at Out (a head near In follows a
      // head near Out), never ran past Out, still playing at the end.
      const nearOut = heads.findIndex((h) => h > 3.7);
      expect(nearOut).toBeGreaterThanOrEqual(0);
      expect(heads.slice(nearOut + 1).some((h) => h >= 2 && h < 2.3)).toBe(true);
      expect(Math.max(...heads)).toBeLessThanOrEqual(4.001);
      expect(raf.cb).not.toBeNull();
    } finally {
      nowSpy.mockRestore();
      playStub.mockRestore();
      pauseStub.mockRestore();
      if (prevReady) Object.defineProperty(window.HTMLMediaElement.prototype, "readyState", prevReady);
    }
  });

  it("still-to-still dissolve stacks the outgoing still and fades the incoming in", async () => {
    const stills: ProductionTimeline = {
      version: 1,
      tracks: [{ id: "v1", kind: "video", name: "V1" }],
      clips: [
        { id: "a", trackId: "v1", sourceKind: "still", srcRel: "stills/a.jpg", holdSec: 4, timelineStartSec: 0 },
        { id: "b", trackId: "v1", sourceKind: "still", srcRel: "stills/b.jpg", holdSec: 4, timelineStartSec: 4 },
      ],
      transitions: [{ id: "t1", type: "dissolve", outgoingClipId: "a", incomingClipId: "b", durationSec: 2 }],
    };
    const override = buildTimelineOverride(stills, undefined, {}, new Map());
    // Park mid-dissolve (window 3..5): outgoing still underneath,
    // incoming at half opacity — a blend, not a cut or a dip.
    await renderPreview({ timelineOverride: override, playheadSec: 4 });
    const under = host.querySelector("img.blend-under") as HTMLImageElement;
    expect(under).toBeTruthy();
    expect(under.getAttribute("src")).toContain("a.jpg");
    const top = host.querySelector(".prod-timeline-thumb") as HTMLElement;
    expect(top).toBeTruthy();
    expect(Number(top.style.opacity)).toBeCloseTo(0.5, 5);
  });

  it("stop rewinds the shared playhead to 0", async () => {
    const heads: number[] = [];
    await renderPreview({ onPlayheadChange: (s: number) => heads.push(s) });
    const stopBtn = [...host.querySelectorAll("button")].find((b) => b.title === "Stop and rewind") as HTMLButtonElement;
    await act(async () => { stopBtn.click(); });
    expect(heads).toContain(0);
  });

  it("Space toggles playback after a button or select was used, without re-triggering it; text fields keep Space", async () => {
    const override = buildTimelineOverride(timeline, undefined, {}, new Map());
    function Harness() {
      const [head, setHead] = useState(0);
      const [playing, setPlaying] = useState(false);
      return createElement(TimelinePreview, {
        prodId: "prod1",
        timelineOverride: override,
        playheadSec: head,
        onPlayheadChange: setHead,
        playing,
        onPlayingChange: setPlaying,
      });
    }
    const playStub = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pauseStub = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const prevReady = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "readyState");
    Object.defineProperty(window.HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
    vi.stubGlobal("requestAnimationFrame", ((cb: FrameRequestCallback) => 1) as unknown as typeof window.requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", (() => {}) as unknown as typeof window.cancelAnimationFrame);
    const space = (type: string) => new KeyboardEvent(type, { code: "Space", key: " ", bubbles: true, cancelable: true });
    const playBtnTitle = () => ([...host.querySelectorAll("button")].find((b) => b.title === "Pause playback" || b.title === "Play from playhead") as HTMLButtonElement).title;
    try {
      await act(async () => {
        root.render(createElement(Harness));
        await new Promise((r) => setTimeout(r, 20));
      });
      const muteBtn = [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.includes("Mute")) as HTMLButtonElement;
      expect(muteBtn).toBeTruthy();
      muteBtn.focus();
      const kd = space("keydown");
      await act(async () => { muteBtn.dispatchEvent(kd); await new Promise((r) => setTimeout(r, 20)); });
      expect(kd.defaultPrevented).toBe(true);
      expect(playBtnTitle()).toBe("Pause playback");
      const ku = space("keyup");
      await act(async () => { muteBtn.dispatchEvent(ku); });
      // A prevented keyup is the browser contract that keeps the focused
      // button from firing its click on Space release.
      expect(ku.defaultPrevented).toBe(true);
      expect(muteBtn.getAttribute("aria-label")).toContain("Mute animatic");
      // Typing exception: Space in a text field is text, not transport.
      const input = document.createElement("input");
      input.type = "text";
      document.body.appendChild(input);
      const kdText = space("keydown");
      await act(async () => { input.dispatchEvent(kdText); await new Promise((r) => setTimeout(r, 20)); });
      expect(kdText.defaultPrevented).toBe(false);
      expect(playBtnTitle()).toBe("Pause playback");
      input.remove();
      // A select is a clicked control, not a text field: Space toggles back.
      const select = document.createElement("select");
      document.body.appendChild(select);
      const kdSelect = space("keydown");
      await act(async () => { select.dispatchEvent(kdSelect); await new Promise((r) => setTimeout(r, 20)); });
      expect(kdSelect.defaultPrevented).toBe(true);
      expect(playBtnTitle()).toBe("Play from playhead");
      select.remove();
    } finally {
      playStub.mockRestore();
      pauseStub.mockRestore();
      if (prevReady) Object.defineProperty(window.HTMLMediaElement.prototype, "readyState", prevReady);
    }
  });

  it("Space never falls through to a focused control when the timeline has no picture items", async () => {
    const audioOnly: ProductionTimeline = {
      version: 1,
      tracks: [{ id: "a1", kind: "audio", name: "A1" }],
      clips: [
        { id: "au", trackId: "a1", sourceKind: "audio", srcRel: "audio/vo.mp3", sourceInSec: 0, sourceOutSec: 9, timelineStartSec: 0 },
      ],
    };
    const override = buildTimelineOverride(audioOnly, undefined, {}, new Map());
    expect(override.items).toHaveLength(0);
    let playingChanges = 0;
    function Harness() {
      const [head, setHead] = useState(0);
      const [playing, setPlaying] = useState(false);
      return createElement(TimelinePreview, {
        prodId: "prod1",
        timelineOverride: override,
        playheadSec: head,
        onPlayheadChange: setHead,
        playing,
        onPlayingChange: (p: boolean) => { playingChanges++; setPlaying(p); },
      });
    }
    await act(async () => {
      root.render(createElement(Harness));
      await new Promise((r) => setTimeout(r, 20));
    });
    // The preview shows its empty state, but the editor below (and any
    // other focused control) is still live: Space must be claimed here,
    // not fall through and re-trigger the focused control on release.
    expect(host.querySelector(".hint")?.textContent).toContain("Nothing on the timeline yet");
    const btn = document.createElement("button");
    btn.textContent = "Control";
    host.appendChild(btn);
    btn.focus();
    const space = (type: string) => new KeyboardEvent(type, { code: "Space", key: " ", bubbles: true, cancelable: true });
    const kd = space("keydown");
    await act(async () => { btn.dispatchEvent(kd); });
    expect(kd.defaultPrevented).toBe(true);
    const ku = space("keyup");
    await act(async () => { btn.dispatchEvent(ku); });
    // A prevented keyup is the browser contract that keeps the focused
    // button from firing its click on Space release.
    expect(ku.defaultPrevented).toBe(true);
    expect(playingChanges).toBe(0);
    btn.remove();
  });

  describe("stepped picture: parked, scrubbed, and reversed clips", () => {
    // jsdom's media elements never load, seek, or play, so stand in for the
    // parts the monitor drives. Setting currentTime starts a seek that stays
    // in flight until the test lands it, as a real decode does.
    interface MediaState { at: number; seeking: boolean; paused: boolean; seeks: number[] }
    const states = new WeakMap<HTMLMediaElement, MediaState>();
    const st = (el: HTMLMediaElement): MediaState => {
      let s = states.get(el);
      if (!s) { s = { at: 0, seeking: false, paused: true, seeks: [] }; states.set(el, s); }
      return s;
    };
    let restoreMedia: () => void;

    beforeEach(() => {
      const proto = window.HTMLMediaElement.prototype;
      const names = ["readyState", "duration", "seeking", "paused", "currentTime"] as const;
      const saved = names.map((n) => [n, Object.getOwnPropertyDescriptor(proto, n)] as const);
      Object.defineProperty(proto, "readyState", { configurable: true, get: () => 4 });
      Object.defineProperty(proto, "duration", { configurable: true, get: () => 8 });
      Object.defineProperty(proto, "seeking", { configurable: true, get(this: HTMLMediaElement) { return st(this).seeking; } });
      Object.defineProperty(proto, "paused", { configurable: true, get(this: HTMLMediaElement) { return st(this).paused; } });
      Object.defineProperty(proto, "currentTime", {
        configurable: true,
        get(this: HTMLMediaElement) { return st(this).at; },
        set(this: HTMLMediaElement, sec: number) { const s = st(this); s.at = sec; s.seeking = true; s.seeks.push(sec); },
      });
      const play = vi.spyOn(proto, "play").mockImplementation(function (this: HTMLMediaElement) { st(this).paused = false; return Promise.resolve(); });
      const pause = vi.spyOn(proto, "pause").mockImplementation(function (this: HTMLMediaElement) { st(this).paused = true; });
      // The transport's own clock stands still: the test moves the playhead.
      vi.stubGlobal("requestAnimationFrame", (() => 1) as typeof window.requestAnimationFrame);
      vi.stubGlobal("cancelAnimationFrame", (() => {}) as typeof window.cancelAnimationFrame);
      restoreMedia = () => {
        play.mockRestore();
        pause.mockRestore();
        for (const [n, d] of saved) { if (d) Object.defineProperty(proto, n, d); else Reflect.deleteProperty(proto, n); }
      };
    });
    afterEach(() => restoreMedia());

    const FPS = 24;
    const frameOf = (sec: number) => Math.floor(sec * FPS + 1e-9);
    const videoOf = (file: string) =>
      [...host.querySelectorAll(".prod-animatic-preview video")].find((v) => (v.getAttribute("src") ?? "").includes(file)) as HTMLVideoElement;
    const loaded = (v: HTMLVideoElement) => act(async () => { v.dispatchEvent(new Event("loadedmetadata")); });
    /** The seek in flight lands: its frame is up. */
    const land = (v: HTMLVideoElement) => act(async () => { st(v).seeking = false; v.dispatchEvent(new Event("seeked")); });

    const video = (id: string, file: string, inSec: number, outSec: number, startSec: number, reversed = false) =>
      ({ id, trackId: "v1", sourceKind: "video" as const, srcRel: `clips/${file}`, sourceInSec: inSec, sourceOutSec: outSec, timelineStartSec: startSec, ...(reversed ? { reversed: true } : {}) });
    const overrideOf = (...clips: ProductionTimeline["clips"]) =>
      buildTimelineOverride({ version: 1, tracks: [{ id: "v1", kind: "video", name: "V1" }], clips }, undefined, {}, new Map());

    it("a reversed clip playing steps one frame at a time: no seek while the last one is still decoding", async () => {
      const override = overrideOf(video("r", "rev.mp4", 1, 5, 0, true));
      const at = (playheadSec: number) => renderPreview({ timelineOverride: override, playing: true, playheadSec });
      await at(1);
      const v = videoOf("rev.mp4");
      await loaded(v);
      // Timeline frame 24 of a clip reversed over source 1..5 s: the render
      // has source frame 119 - 24 there.
      expect(st(v).seeks.map(frameOf)).toEqual([95]);
      // The playhead runs on through three more frames before that one is up.
      // A seek for each of them is what froze the picture: every new seek
      // threw away the decode before it, so no frame ever arrived.
      for (const sec of [1.01, 1.03, 1.05, 1.09, 1.13]) await at(sec);
      expect(st(v).seeks).toHaveLength(1);
      await land(v);
      // Then the frame under the playhead now, skipping the ones in between.
      expect(st(v).seeks.map(frameOf)).toEqual([95, 92]);
      await land(v);
      expect(st(v).seeks).toHaveLength(2);
      // Stepped, never played: a browser cannot play backwards.
      expect(st(v).paused).toBe(true);
    });

    it("within one timeline frame the picture is asked for once", async () => {
      const override = overrideOf(video("r", "rev.mp4", 1, 5, 0, true));
      await renderPreview({ timelineOverride: override, playing: true, playheadSec: 1 });
      const v = videoOf("rev.mp4");
      await loaded(v);
      await land(v);
      // Three screen refreshes inside timeline frame 24.
      for (const sec of [1.004, 1.02, 1.04]) await renderPreview({ timelineOverride: override, playing: true, playheadSec: sec });
      expect(st(v).seeks.map(frameOf)).toEqual([95]);
    });

    it("parked on a frame, a forward clip shows that frame of its source", async () => {
      const override = overrideOf(video("f", "one.mp4", 0, 8, 0));
      await renderPreview({ timelineOverride: override, playheadSec: 0 });
      const v = videoOf("one.mp4");
      await loaded(v);
      // k / 24 * 24 falls a hair under k for some k: the frame must not slip back.
      for (const k of [0, 1, 7, 13, 29, 48, 107, 191]) {
        await renderPreview({ timelineOverride: override, playheadSec: k / FPS });
        await land(v);
        expect(frameOf(st(v).at), `timeline frame ${k}`).toBe(k);
      }
      expect(st(v).paused).toBe(true);
    });

    it("parked on a frame, a reversed clip shows the frame the render has there, inside its range", async () => {
      const override = overrideOf(video("r", "rev.mp4", 1, 5, 0, true));
      await renderPreview({ timelineOverride: override, playheadSec: 0 });
      const v = videoOf("rev.mp4");
      await loaded(v);
      // Source frames 24..119, last first. At the clip's start that is 119,
      // not 120 (the first frame past its Out point).
      for (const [k, frame] of [[0, 119], [1, 118], [47, 72], [95, 24]]) {
        await renderPreview({ timelineOverride: override, playheadSec: k / FPS });
        await land(v);
        expect(frameOf(st(v).at), `timeline frame ${k}`).toBe(frame);
      }
    });

    it("the clip after a cut waits on the frame it opens with, and the cut does not seek it again", async () => {
      const override = overrideOf(video("a", "one.mp4", 0, 2, 0), video("b", "rev.mp4", 1, 5, 2, true));
      await renderPreview({ timelineOverride: override, playheadSec: 0.5 });
      const next = videoOf("rev.mp4");
      await loaded(next);
      // Reversed over 1..5 s: it opens on the last frame of its range, not
      // on the file's first frame.
      expect(st(next).seeks.map(frameOf)).toEqual([119]);
      await land(next);
      expect(next.classList.contains("live")).toBe(false);
      await renderPreview({ timelineOverride: override, playing: true, playheadSec: 2 });
      expect(next.classList.contains("live")).toBe(true);
      expect(st(next).seeks).toHaveLength(1);
    });

    it("a forward clip parked for its cut starts playing from there, without a seek to hold the cut up", async () => {
      const override = overrideOf(video("a", "one.mp4", 0, 2, 0), video("c", "two.mp4", 3, 6, 2));
      await renderPreview({ timelineOverride: override, playheadSec: 0.5 });
      const next = videoOf("two.mp4");
      await loaded(next);
      expect(st(next).seeks.map(frameOf)).toEqual([72]);
      await land(next);
      await renderPreview({ timelineOverride: override, playing: true, playheadSec: 2 });
      expect(st(next).seeks).toHaveLength(1);
      expect(st(next).paused).toBe(false);
      // And it is left to play: stepping does not take hold of it.
      // (The stand-in's clock does not run, so stay inside the drift the
      // transport allows a playing clip before it re-syncs it.)
      await renderPreview({ timelineOverride: override, playing: true, playheadSec: 2.2 });
      await renderPreview({ timelineOverride: override, playing: true, playheadSec: 2.3 });
      expect(st(next).seeks).toHaveLength(1);
    });
  });
});
