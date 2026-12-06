/**
 * The preview: the stage page in an iframe, scaled to fit. The iframe is
 * always the video's real pixel size (so layout is identical to the recording)
 * and is shrunk with a CSS transform.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { RenderQuality } from "../../../shared/mograph/post.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { Clock } from "./clock.js";
import { createStageClient, type StageClient } from "./stage-client.js";

interface Props {
  spec: MographSpec;
  assetBase: string;
  clock: Clock;
  /** Reloads the stage even when the spec is the same (an asset file changed). */
  assetsKey: string;
  onWarnings(warnings: string[]): void;
  /** Drawn over the stage in stage pixels (selection handles). */
  overlay?: (client: StageClient, scale: number, drawn: number) => ReactNode;
  /** A line above the preview (used when two versions are shown side by side). */
  caption?: string;
  /** Video clips run with their sound while this is set (leave it out where a second preview would double the sound). */
  playing?: boolean;
  /** "draft": a quicker preview with no bloom and half the particles. Exports do not use this. */
  quality?: RenderQuality;
  /** A click beside the frame. (What happens on the frame is the overlay's business.) */
  onBlank?: () => void;
  /** The stage has drawn this spec (null, null: the stage is gone). For asking it where things are. */
  onDrawn?: (client: StageClient | null, spec: MographSpec | null) => void;
  testId?: string;
}

/** The stage page sits beside index.html in both the dev server and the built app. */
const STAGE_URL = new URL("mograph-stage.html", window.location.href).toString();

export function StageView({ spec, assetBase, clock, assetsKey, onWarnings, overlay, caption, playing = false, quality = "final", onBlank, onDrawn, testId = "mograph-stage" }: Props) {
  const drawnTo = useRef(onDrawn);
  drawnTo.current = onDrawn;
  /** Goes up each time the stage has drawn a spec, so an overlay can re-measure. */
  const [drawn, setDrawn] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  /** Where the mouse was pressed beside the frame: let go elsewhere, it was a drag. */
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [client, setClient] = useState<StageClient | null>(null);
  const [box, setBox] = useState({ w: 640, h: 360 });
  const drawnAssets = useRef(assetsKey);
  const { width, height } = spec.meta;

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = (): void => setBox({ w: Math.max(80, el.clientWidth), h: Math.max(60, el.clientHeight) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!frameRef.current) return;
    const c = createStageClient(frameRef.current);
    setClient(c);
    return () => {
      c.dispose();
      setClient(null);
      drawnTo.current?.(null, null);
    };
  }, []);

  // Draw the spec whenever it changes; keep the stage on the playhead.
  useEffect(() => {
    if (!client) return;
    let alive = true;
    const rebuild = drawnAssets.current !== assetsKey;
    drawnAssets.current = assetsKey;
    void client
      // (The stage rebuilds by itself when the quality is not the one it was built with.)
      .setQuality(quality)
      .then(() => client.load(spec, assetBase, rebuild))
      .then((r) => {
        if (!alive) return;
        client.seek(clock.get());
        setDrawn((n) => n + 1);
        if (r.ok) drawnTo.current?.(client, spec);
        if (r.ok) onWarnings(r.warnings);
        else if (r.errors[0] !== "Superseded by a newer load.") onWarnings(r.errors);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, spec, assetBase, assetsKey, quality]);

  useEffect(() => {
    if (!client) return;
    return clock.subscribe((ms) => client.seek(ms));
  }, [client, clock]);

  useEffect(() => {
    void client?.setPlaying(playing).catch(() => undefined);
  }, [client, playing]);

  const scale = Math.min(box.w / width, box.h / height);
  return (
    <div className="mg-stage-col">
      {caption && <div className="mg-stage-caption">{caption}</div>}
      <div
        className="mg-stage-wrap"
        ref={wrapRef}
        onPointerDown={(e) => (pressed.current = e.target === e.currentTarget ? { x: e.clientX, y: e.clientY } : null)}
        onClick={(e) => pressed.current && Math.hypot(e.clientX - pressed.current.x, e.clientY - pressed.current.y) <= 3 && onBlank?.()}
      >
        <div className="mg-stage-fit" style={{ width: width * scale, height: height * scale }}>
          <iframe ref={frameRef} className="mg-stage-frame" title={caption ?? "Video preview"} src={STAGE_URL} width={width} height={height} style={{ width, height, transform: `scale(${scale})` }} data-testid={testId} tabIndex={-1} />
          {client && overlay?.(client, scale, drawn)}
        </div>
      </div>
    </div>
  );
}
