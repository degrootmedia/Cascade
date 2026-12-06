/** Right-click an image → show the app's single native image menu (Save image
 *  as… / Copy image / Edit externally / Open file folder) via the `image:showMenu`
 *  IPC. The menu is built once in main (`popMediaContextMenu`), so every image —
 *  chat, board, reference, node-graph — gets the same options with the same wording.
 *  `productionId`+`relPath` (or `dataUrl`) pin the full-res "Edit in <editor>"
 *  target when the displayed src is a thumbnail that main can't resolve.
 *  `previewOf` names the file a picture stands for when it is not that file (the
 *  app's preview of a 3D model or a Lottie animation): "Open file folder" shows
 *  that file, and the preview is not offered for editing. */
export interface ImageMenuTarget {
  src?: string;
  /** Which menu variant to build (video drops "Copy image" / edit). Defaults
   *  to an image menu. */
  media?: "image" | "video";
  productionId?: string;
  relPath?: string;
  dataUrl?: string;
  previewOf?: string;
}

/** Show the menu for `target` at the pointer. Not a hook: list items call it per item. */
export function showImageMenuAt(e: React.MouseEvent, target: ImageMenuTarget): void {
  if (!target.src) return;
  e.preventDefault();
  e.stopPropagation();
  void window.cascade.showImageMenu({
    src: target.src,
    x: e.clientX,
    y: e.clientY,
    media: target.media,
    productionId: target.productionId,
    relPath: target.relPath,
    dataUrl: target.dataUrl,
    previewOf: target.previewOf,
  });
}

export function useImageContextMenu(opts: ImageMenuTarget): { onContextMenu: ((e: React.MouseEvent) => void) | undefined } {
  if (!opts.src) return { onContextMenu: undefined };
  return { onContextMenu: (e: React.MouseEvent) => showImageMenuAt(e, opts) };
}
