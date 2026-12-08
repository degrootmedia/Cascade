/**
 * A gallery model's picture, drawn again from its model file (the page draws it with three.js, as its 3D view does)
 * and written here over its own picture, in that picture's format (shared/model3d.ts `pictureTarget`). The model file
 * must still be the one that was drawn: one exported over it meanwhile (from Blender, say) refuses the picture.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { modelNameError, pictureTarget, viewableFileOf, type Model3dModel, type Model3dPictureFormat } from "../../shared/model3d.js";
import { replaceFile } from "../replace-file.js";
import { MODEL_GONE } from "./store.js";

/** Larger than any picture the page draws (1024² at most). */
const MAX_PICTURE_BYTES = 20_000_000;

/** The first bytes of each format: what the page sent is the picture it says it is. */
function isFormat(b: Buffer, format: Model3dPictureFormat): boolean {
  if (format === "png") return b.length > 8 && b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG";
  if (format === "jpg") return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  return b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
}

const bytesOf = (v: unknown): Buffer | null => {
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  return null;
};

/**
 * Write a picture drawn from `stem`'s model file over its picture. `modelMtimeMs`: the model file's time when it was
 * drawn. Throws in words; nothing is written then. The name of the file written.
 */
export function savePreview(work: string, models: readonly Model3dModel[], stem: string, bytes: unknown, format: unknown, modelMtimeMs: unknown): string {
  const bad = modelNameError(stem);
  if (bad) throw new Error(bad);
  const model = models.find((m) => m.stem === stem);
  if (!model) throw new Error(MODEL_GONE);
  const file = viewableFileOf(model);
  if (!file) throw new Error(`${stem} has no model file to draw its picture from (.glb, .gltf, .obj or .stl).`);
  if (typeof modelMtimeMs !== "number" || Math.abs(file.mtimeMs - modelMtimeMs) > 1) throw new Error(`${file.name} changed while its picture was drawn. Try again.`);
  const target = pictureTarget(model);
  if (format !== target.format) throw new Error(`${stem}'s picture is a .${target.format}.`);
  const b = bytesOf(bytes);
  if (!b || b.length === 0) throw new Error("The picture is empty.");
  if (b.length > MAX_PICTURE_BYTES) throw new Error("The picture is too large.");
  if (!isFormat(b, target.format)) throw new Error(`The picture is not a .${target.format}.`);
  const abs = path.join(work, target.name);
  const part = `${abs}.part`;
  try {
    fs.writeFileSync(part, b);
    replaceFile(part, abs);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw new Error(`Could not write ${target.name}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return target.name;
}
