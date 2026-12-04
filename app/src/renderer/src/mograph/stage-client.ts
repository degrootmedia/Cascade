/**
 * The editor's side of the stage iframe: a small request/response channel over
 * postMessage. The page in the iframe is the same one the recorder loads, so
 * what the editor shows is what gets recorded.
 */
import type { MeasureSample } from "../../../shared/mograph/check.js";
import type { RenderQuality } from "../../../shared/mograph/post.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { StageLoadResult, StageRect, StageReply, StageRequest } from "../mograph-stage/stage.js";

export interface StageClient {
  /** Resolves once the page in the iframe has started. */
  ready: Promise<void>;
  load(spec: MographSpec, assetBase: string, rebuild?: boolean): Promise<StageLoadResult>;
  /** Fire-and-forget: used on every animation frame. */
  seek(ms: number): void;
  setPlaying(on: boolean): Promise<void>;
  /** "draft": no bloom and half the particles, from the next load on. */
  setQuality(quality: RenderQuality): Promise<void>;
  rects(): Promise<Record<string, StageRect>>;
  hit(x: number, y: number): Promise<string | null>;
  localDelta(id: string, dx: number, dy: number): Promise<{ dx: number; dy: number }>;
  measure(times: number[]): Promise<MeasureSample[]>;
  dispose(): void;
}

export function createStageClient(iframe: HTMLIFrameElement): StageClient {
  let seq = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });

  const onMessage = (ev: MessageEvent): void => {
    if (ev.source !== iframe.contentWindow) return;
    const msg = ev.data as StageReply;
    if (!msg || msg.mograph !== true) return;
    if ("event" in msg) {
      if (msg.event === "ready") markReady();
      return;
    }
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error !== undefined) w.reject(new Error(msg.error));
    else w.resolve(msg.result);
  };
  window.addEventListener("message", onMessage);

  const post = (cmd: StageRequest["cmd"], args: unknown[], id: number): void => {
    iframe.contentWindow?.postMessage({ mograph: true, id, cmd, args } satisfies StageRequest, "*");
  };
  const call = <T,>(cmd: StageRequest["cmd"], ...args: unknown[]): Promise<T> =>
    ready.then(
      () =>
        new Promise<T>((resolve, reject) => {
          const id = ++seq;
          waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
          post(cmd, args, id);
        })
    );

  return {
    ready,
    load: (spec, assetBase, rebuild = false) => call<StageLoadResult>("load", spec, assetBase, rebuild),
    seek: (ms) => post("seek", [ms], 0),
    setPlaying: (on) => call("setPlaying", on),
    setQuality: (quality) => call("setQuality", quality),
    rects: () => call("rects"),
    hit: (x, y) => call("hit", x, y),
    localDelta: (id, dx, dy) => call("localDelta", id, dx, dy),
    measure: (times) => call("measure", times),
    dispose() {
      window.removeEventListener("message", onMessage);
      for (const w of waiting.values()) w.reject(new Error("The stage was closed."));
      waiting.clear();
    },
  };
}
