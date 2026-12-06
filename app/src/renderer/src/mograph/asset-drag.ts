/**
 * Drag and drop in the Mograph editor. Files from outside Cascade go to the
 * project's assets; an asset goes into the video, dragged from the Assets tab
 * or as a generated picture in the chat.
 */
import { useState, type DragEvent } from "react";
import { hasDraggedFiles } from "../drag-files.js";

/** A dragged asset. The value is its path ("assets/logo.png"). */
export const ASSET_DRAG = "application/x-cascade-mograph-asset";
/** Set too when the asset is dragged from the chat: only then can it be dropped on the Assets tab. */
export const CHAT_DRAG = "application/x-cascade-mograph-chat";

type Types = Pick<DataTransfer, "types">;
const carries = (dt: Types, type: string): boolean => Array.from(dt.types).includes(type);

export function dragAsset(dt: DataTransfer, rel: string, from: "assets" | "chat"): void {
  dt.setData(ASSET_DRAG, rel);
  if (from === "chat") dt.setData(CHAT_DRAG, rel);
  dt.effectAllowed = "copy";
}

export const isAssetDrag = (dt: Types): boolean => carries(dt, ASSET_DRAG);
export const isChatDrag = (dt: Types): boolean => carries(dt, CHAT_DRAG);
/** Files from outside. (The browser also offers a picture dragged inside the app as a file: that one is an asset already.) */
export const isFileDrag = (dt: Types): boolean => hasDraggedFiles(dt) && !isAssetDrag(dt);

/**
 * A place things can be dropped on. Spread `on` onto its element; `over` is true
 * while something it takes is held over it, to show that it can be let go there.
 */
export function useDropTarget(takes: (dt: DataTransfer) => boolean, onDrop: (dt: DataTransfer) => void, onOver?: (e: DragEvent<HTMLElement>) => void) {
  const [over, setOver] = useState(false);
  const hold = (e: DragEvent<HTMLElement>): void => {
    if (!takes(e.dataTransfer)) return;
    e.preventDefault(); // "it can be dropped here"
    e.dataTransfer.dropEffect = "copy";
    setOver(true);
    onOver?.(e);
  };
  return {
    over,
    on: {
      onDragEnter: hold,
      onDragOver: hold,
      onDragLeave: (e: DragEvent<HTMLElement>): void => {
        // Moving from one thing inside it to another is not leaving it.
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(false);
      },
      onDrop: (e: DragEvent<HTMLElement>): void => {
        setOver(false);
        if (!takes(e.dataTransfer)) return;
        e.preventDefault();
        onDrop(e.dataTransfer);
      },
    },
  };
}
