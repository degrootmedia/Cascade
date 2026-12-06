/**
 * Pictures the user attaches to a 3D Assistant message, as references for the model: photos of the real object,
 * sketches, a mood frame. Each is shrunk to MODEL3D_PICTURE_EDGE pixels on its long side before it is sent (larger
 * gains a vision model nothing, and costs tokens on every later request of the conversation).
 */
import type { ChatAttachment } from "../../../shared/ipc.js";
import { MODEL3D_PICTURE_EDGE, MODEL3D_PICTURE_TYPES } from "../../../shared/model3d.js";

/** The size a picture is sent at: within `edge` on its long side, never larger than it is. */
export function fitWithin(width: number, height: number, edge: number): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const isPictureType = (mime: string): boolean => (MODEL3D_PICTURE_TYPES as readonly string[]).includes(mime);

/** Kept as it is when already small enough: under this many bytes and within the edge (and not a GIF). */
const KEEP_BYTES = 3_500_000;
/** A data URL over this is re-encoded as JPEG: the API takes pictures up to 5 MB. */
const MAX_DATA_URL = 4_700_000;

const readDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error ?? new Error("could not read the picture"));
    r.readAsDataURL(blob);
  });

const load = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("not a picture this app can open"));
    img.src = src;
  });

/** A picture ready to send, or null for a file that is not one of the picture types models take. */
export async function toPicture(file: File): Promise<ChatAttachment | null> {
  if (!isPictureType(file.type)) return null;
  const original = await readDataUrl(file);
  const img = await load(original);
  const size = fitWithin(img.naturalWidth, img.naturalHeight, MODEL3D_PICTURE_EDGE);
  const fits = size.width === img.naturalWidth && size.height === img.naturalHeight;
  if (fits && file.size <= KEEP_BYTES && file.type !== "image/gif") return { dataUrl: original, name: file.name, mime: file.type };
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("could not shrink the picture");
  ctx.drawImage(img, 0, 0, size.width, size.height);
  // PNG keeps sharp edges and transparency (sketches, renders); photos go as JPEG. A GIF is sent as its first frame.
  let mime = file.type === "image/png" || file.type === "image/gif" ? "image/png" : "image/jpeg";
  let dataUrl = canvas.toDataURL(mime, 0.9);
  if (dataUrl.length > MAX_DATA_URL) {
    mime = "image/jpeg";
    dataUrl = canvas.toDataURL(mime, 0.85);
  }
  return { dataUrl, name: file.name, mime };
}
