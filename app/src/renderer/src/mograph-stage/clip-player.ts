/**
 * One video clip on the stage. The file plays in a <video> that is never shown;
 * what shows is a canvas holding the frame that was asked for.
 *
 * Two ways of following the timeline:
 *   - stopped (scrubbing, recording): seek to exactly the wanted moment, draw
 *     the frame, and `settle()` says when it is on the canvas;
 *   - playing (the editor's preview): the video runs by itself, with its sound,
 *     and is only corrected when it drifts from the playhead.
 */
export interface ClipFrame {
  shown: boolean;
  /** The moment of the file, in ms. */
  timeMs: number;
  speed: number;
  volume: number;
}

export interface ClipPlayer {
  node: HTMLCanvasElement;
  /** Resolves with null, or with what went wrong in plain words. */
  ready: Promise<string | null>;
  show(frame: ClipFrame): void;
  setPlaying(on: boolean): void;
  settle(): Promise<void>;
  dispose(): void;
}

/** A moment exactly on a frame boundary can land on the frame before it: aim just inside the frame. */
const INSIDE_S = 0.001;
const MAX_DRIFT_S = 0.15;

export function createClipPlayer(doc: Document, url: string, failure: string): ClipPlayer {
  const node = doc.createElement("canvas");
  const video = doc.createElement("video");
  let want: ClipFrame = { shown: false, timeMs: 0, speed: 1, volume: 0 };
  let loaded = false;
  let failed = false;
  let playing = false;
  let seeking = false;
  /** The moment on the canvas, in seconds. NaN: unknown (it was playing). */
  let drawn = NaN;
  let waiting: Array<() => void> = [];

  const draw = (): void => {
    node.getContext("2d")?.drawImage(video, 0, 0, node.width, node.height);
  };
  const target = (): number => Math.max(0, Math.min(want.timeMs / 1000 + INSIDE_S, video.duration - INSIDE_S));
  const release = (): void => {
    for (const done of waiting.splice(0)) done();
  };
  /** One seek at a time; when it lands, go on to whatever is wanted by then. */
  const follow = (): void => {
    if (failed) return release();
    if (!loaded || seeking) return;
    const t = target();
    if (Math.abs(drawn - t) < 1e-4) return release();
    seeking = true;
    drawn = t;
    video.currentTime = t;
  };
  const run = (): void => {
    if (!loaded || failed) return;
    const t = target();
    if (!want.shown || t >= video.duration - 2 * INSIDE_S) {
      video.pause();
      return follow(); // ready on its first frame, or holding its last
    }
    drawn = NaN;
    video.playbackRate = want.speed;
    video.volume = want.volume;
    video.muted = want.volume <= 0;
    if (!seeking && Math.abs(video.currentTime - t) > (video.paused ? INSIDE_S * 2 : MAX_DRIFT_S)) {
      seeking = true;
      video.currentTime = t;
    }
    if (video.paused) void video.play().catch(() => undefined);
    if (video.readyState >= 2 && !seeking) draw();
  };

  const ready = new Promise<string | null>((resolve) => {
    video.addEventListener("loadeddata", () => {
      loaded = true;
      node.width = video.videoWidth;
      node.height = video.videoHeight;
      resolve(null);
      if (playing) run();
      else follow();
    });
    video.addEventListener("error", () => {
      failed = true;
      resolve(failure);
      release();
    });
  });
  video.addEventListener("seeked", () => {
    seeking = false;
    draw();
    if (!playing || video.paused) follow();
  });

  video.preload = "auto";
  video.muted = true;
  video.src = url;

  return {
    node,
    ready,
    show(frame) {
      want = frame;
      if (playing) run();
      else follow();
    },
    setPlaying(on) {
      if (playing === on) return;
      playing = on;
      if (on) return run();
      video.pause();
      drawn = NaN;
      follow();
    },
    settle: () =>
      new Promise((resolve) => {
        waiting.push(resolve);
        follow();
      }),
    dispose() {
      failed = true;
      release();
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
  };
}
