/**
 * Media context-menu target resolution.
 *
 * The right-click menus (the native `context-menu` event, the renderer's
 * `image:showMenu`, and the storyboard panel's custom menu) all need to turn
 * whatever identifies an image/video — an explicit production file, or the
 * `cascade-media://<prodId>/<encodedRel>` URL a real disk asset is served from
 * — into a production id + workspace-relative path. Inline data URLs and
 * remote links have no file on disk, so the file-only items ("Edit
 * externally", "Open file folder") stay hidden for them. Kept pure so main and
 * the unit tests share one parser.
 */

/** A real asset on disk: the `cascade-media` host it is served under (a production's id, or `mograph-<id>` /
 *  `model3d` for a Mograph project's and the 3D tab's files) + its path in that host's folder. */
export interface ProductionFileRef {
  productionId: string;
  relPath: string;
}

/** Everything a "Copy image" action can be handed about its target. The
 *  source fields identify the actual image; `x`/`y` are page coords kept
 *  only as a last-resort hit-test fallback. */
export interface CopyImageTarget {
  productionId?: string;
  relPath?: string;
  dataUrl?: string;
  src?: string;
  x?: number;
  y?: number;
}

/** Where "Copy image" should get its pixels from, in preference order.
 *  Copying must use the target's own source — hit-testing the page at the
 *  click point (`copyImageAt`) breaks whenever anything (e.g. the open
 *  context menu itself) still covers that point, so coords are only the
 *  fallback for sources main cannot decode (blob:, file:, …). */
export type CopyImageSource =
  | { kind: "file"; file: ProductionFileRef }
  | { kind: "dataUrl"; dataUrl: string }
  | { kind: "url"; url: string }
  | { kind: "coords"; x: number; y: number }
  | { kind: "none" };

export function classifyCopyImageSource(target: CopyImageTarget): CopyImageSource {
  const file = resolveProductionFile(target);
  if (file) return { kind: "file", file };
  const dataUrl = target.dataUrl ?? (typeof target.src === "string" && target.src.startsWith("data:image/") ? target.src : undefined);
  if (dataUrl) return { kind: "dataUrl", dataUrl };
  if (typeof target.src === "string" && /^https?:\/\//.test(target.src)) return { kind: "url", url: target.src };
  if (typeof target.x === "number" && typeof target.y === "number") return { kind: "coords", x: target.x, y: target.y };
  return { kind: "none" };
}

/** What the file items of the media menu act on. */
export interface MediaMenuTargets {
  /** "Edit externally": what to open, or null when the item is not offered. */
  edit: ProductionFileRef | { dataUrl: string } | { src: string } | null;
  /** "Open file folder": the file to show, or null when there is no file on disk behind the picture. */
  folder: ProductionFileRef | null;
}

/**
 * The targets of the menu's file items. `edit` pins the full-res file (or data URL) when the renderer knows it.
 * `previewOf` is the `cascade-media://` URL of the file a picture stands for, when the picture is not that file (the
 * app's own preview of a 3D model or a Lottie animation): its folder is the file's, and the picture is not offered for
 * editing (it is the app's, made again from the file). Save and Copy always act on the picture itself (`src`).
 */
export function mediaMenuTargets(opts: { media: "image" | "video"; src: string; edit?: ProductionFileRef | { dataUrl: string }; previewOf?: string }): MediaMenuTargets {
  const preview = opts.previewOf ? resolveProductionFile({ src: opts.previewOf }) : null;
  if (preview) return { edit: null, folder: preview };
  const src = opts.src;
  const editable = opts.media === "image" && (!!opts.edit || src.startsWith("cascade-media://") || src.startsWith("data:image/") || /^https?:\/\//.test(src));
  return {
    edit: editable ? (opts.edit ?? { src }) : null,
    folder: opts.edit && "relPath" in opts.edit ? { productionId: opts.edit.productionId, relPath: opts.edit.relPath } : resolveProductionFile({ src }),
  };
}

/** Resolve a media target to its production file, or null when it isn't one
 *  (inline data URL, remote link, or malformed cascade-media URL). */
export function resolveProductionFile(target: { productionId?: string; relPath?: string; src?: string }): ProductionFileRef | null {
  if (target.productionId && target.relPath) return { productionId: target.productionId, relPath: target.relPath };
  const src = target.src ?? "";
  if (src.startsWith("cascade-media://")) {
    try {
      const url = new URL(src);
      const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if (url.hostname && relPath) return { productionId: url.hostname, relPath };
    } catch { /* not a usable URL — fall through */ }
  }
  return null;
}
