/**
 * A model in 3D, in 3D Suite's side panel: drag to turn it, scroll to zoom, right-drag to move it; Reset view puts it
 * back. three.js (viewer.ts) loads when the first model is shown in 3D, not with the page.
 */
import { useEffect, useRef, useState } from "react";
import type { ModelViewer } from "./viewer.js";
import type { Model3dViewable } from "../../../shared/model3d.js";

const clean = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function Viewer3d({ url, kind, name }: { url: string; kind: Model3dViewable; name: string }) {
  const host = useRef<HTMLDivElement | null>(null);
  const viewer = useRef<ModelViewer | null>(null);
  /** "loading", "ready", or why it could not be shown. */
  const [state, setState] = useState<string>("loading");
  const [animation, setAnimation] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState("loading");
    setAnimation(null);
    import("./viewer.js")
      .then(({ createModelViewer }) => createModelViewer(host.current!, url, kind))
      .then((made) => {
        if (!live) return made.dispose();
        viewer.current = made;
        setAnimation(made.animation);
        setState("ready");
      })
      .catch((e: unknown) => {
        if (live) setState(`This model could not be shown in 3D: ${clean(e)}`);
      });
    return () => {
      live = false;
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, [url, kind]);

  return (
    <div className="m3-viewer" data-testid="model3d-viewer">
      <div className="m3-viewer-canvas" ref={host} role="img" aria-label={`${name} in 3D: drag to turn it, scroll to zoom`} />
      {state === "loading" && <span className="m3-viewer-msg">Loading the model…</span>}
      {state !== "loading" && state !== "ready" && <span className="m3-viewer-msg m3-error">{state}</span>}
      <div className="m3-viewer-bar">
        <span className="m3-dim">{animation ? `Playing ${animation === "its animation" ? animation : `“${animation}”`} · ` : ""}Drag to turn · scroll to zoom · right-drag to move</span>
        <button className="m3-link" disabled={state !== "ready"} onClick={() => viewer.current?.reset()}>
          Reset view
        </button>
      </div>
    </div>
  );
}
