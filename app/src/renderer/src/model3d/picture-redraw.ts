/**
 * A gallery model's picture, drawn again from its model file when it shows the model from before an edit (a .glb
 * exported over it from Blender, say: shared/model3d.ts `pictureStale`), or when the user asks ("Refresh picture").
 * The page draws it with three.js (viewer.ts, the 3D view's own scene) and main writes it over the model's picture.
 *
 * One at a time. The suite tries each stale model once for its model file as it is: a new export of the file tries
 * again; a picture that could not be drawn says why on the model's card and in its panel. Nothing is drawn while a
 * request of this production may be writing the gallery's files: the queue waits for it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MODEL3D_WORKING_HERE, pictureStale, pictureTarget, viewableFileOf, type Model3dModel } from "../../../shared/model3d.js";

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** Draw `model`'s picture from its model file and save it over its picture: the gallery after. Throws in words. */
export async function redrawPicture(productionId: string, mediaBase: string, model: Model3dModel): Promise<Model3dModel[]> {
  const file = viewableFileOf(model);
  if (!file) throw new Error(`${model.stem} has no model file to draw a picture from.`);
  const { format } = pictureTarget(model);
  const { renderModelPicture } = await import("./viewer.js");
  const blob = await renderModelPicture(`${mediaBase}${encodeURIComponent(file.name)}?v=${Math.round(file.mtimeMs)}`, file.ext, format);
  return window.cascade.saveModel3dPreview(productionId, model.stem, await blob.arrayBuffer(), format, file.mtimeMs);
}

/** A model's model file as it is now, by name and time: each is tried once. */
export const redrawKey = (m: Model3dModel): string => `${m.stem}:${viewableFileOf(m)?.mtimeMs ?? 0}`;

/** The models whose picture is stale and that were not tried yet for their model file as it is now. */
export function picturesToRedraw(models: readonly Model3dModel[], tried: ReadonlySet<string>): Model3dModel[] {
  return models.filter((m) => pictureStale(m) && !tried.has(redrawKey(m)));
}

export interface PictureRedraw {
  /** The model whose picture is being drawn now, or null. */
  drawing: string | null;
  /** Why a model's picture could not be drawn again, by name. */
  failed: Readonly<Record<string, string>>;
  /** "Refresh picture": draw it now, whatever the times. */
  refresh(stem: string): void;
}

export function usePictureRedraw(o: {
  productionId: string;
  mediaBase: string;
  models: readonly Model3dModel[];
  /** False while a request of this production holds the suite (it may be writing the files), or the suite is hidden. */
  enabled: boolean;
  onModels(models: Model3dModel[]): void;
}): PictureRedraw {
  const { productionId, mediaBase, models, enabled } = o;
  const [drawing, setDrawing] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const tried = useRef(new Set<string>());
  /** Waiting, by name: `manual` draws even a picture that is not stale. */
  const queue = useRef<Array<{ stem: string; manual: boolean }>>([]);
  const running = useRef(false);
  const live = useRef({ productionId, mediaBase, models, enabled, onModels: o.onModels });
  live.current = { productionId, mediaBase, models, enabled, onModels: o.onModels };

  const pump = useCallback((): void => {
    if (running.current || !live.current.enabled || !live.current.mediaBase) return;
    const job = queue.current.shift();
    if (!job) return;
    const { productionId: pid, mediaBase: base } = live.current;
    // The model as it is now: it may have changed, or gone, since it was queued.
    const model = live.current.models.find((m) => m.stem === job.stem);
    if (!model || (!job.manual && !pictureStale(model))) {
      pump();
      return;
    }
    running.current = true;
    setDrawing(model.stem);
    let waiting = false;
    redrawPicture(pid, base, model)
      .then(
        (next) => {
          setFailed(({ [model.stem]: _gone, ...rest }) => rest);
          // Another production's suite opened meanwhile: its gallery is not this one.
          if (live.current.productionId === pid) live.current.onModels(next);
        },
        (e: unknown) => {
          const why = said(e);
          // A request of this production started while it was drawn (main writes nothing then): first in line again,
          // drawn when the suite is free (the queue goes on when it is enabled again, or the gallery changes).
          if (why === MODEL3D_WORKING_HERE) {
            waiting = true;
            queue.current.unshift(job);
            return;
          }
          console.warn(`[model3d] could not draw the picture of ${model.stem} again: ${why}`);
          setFailed((f) => ({ ...f, [model.stem]: why }));
        }
      )
      .finally(() => {
        running.current = false;
        setDrawing(null);
        if (!waiting) pump();
      });
  }, []);

  // Another production: its own gallery, its own tries. (Before the effect below, which fills them for it.)
  useEffect(() => {
    tried.current = new Set();
    queue.current = [];
    setFailed({});
  }, [productionId]);

  // Each stale model, once for its model file as it is; drawn when the suite is free.
  useEffect(() => {
    if (!enabled || !mediaBase) return;
    for (const m of picturesToRedraw(models, tried.current)) {
      tried.current.add(redrawKey(m));
      if (!queue.current.some((j) => j.stem === m.stem)) queue.current.push({ stem: m.stem, manual: false });
    }
    pump();
  }, [models, enabled, mediaBase, pump]);

  const refresh = useCallback(
    (stem: string): void => {
      setFailed(({ [stem]: _gone, ...rest }) => rest);
      queue.current = [{ stem, manual: true }, ...queue.current.filter((j) => j.stem !== stem)];
      pump();
    },
    [pump]
  );

  return { drawing, failed, refresh };
}
