/** Adding files to the open project: from the file dialog, pasted, or dropped anywhere on the side panel. */
import { useState } from "react";
import type { MographAsset } from "../../../shared/mograph/types.js";
import type { MographController } from "./useMographProject.js";

/** Files that go to the app by their place on disk: too big to send through the page, or with other files beside them. */
const BY_PATH = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|mpe?g|svg|glb|gltf|json)$/i;
const PICTURE = /^image\/(png|jpeg|webp|gif)$/;

export function useAssetImport(ctl: MographController) {
  const [error, setError] = useState<string | null>(null);
  /** An asset to bring into view in the Assets tab. */
  const [found, setFound] = useState<string | null>(null);
  const id = ctl.meta?.id;

  const report = (p: Promise<unknown>): void => void p.catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e)));
  const run = (p: Promise<unknown>): void => {
    setError(null);
    report(p);
  };
  /** Show what an import added: in a long list it may be out of sight. */
  const show = (p: Promise<MographAsset[]>): Promise<void> => {
    const before = new Set(ctl.assets.map((a) => a.rel));
    return p.then((now) => setFound((was) => now.find((a) => a.kind !== "audio" && !before.has(a.rel))?.rel ?? was));
  };
  const addFiles = (list: FileList | File[]): void => {
    if (!id) return;
    const files = Array.from(list);
    const byPath = files.filter((f) => BY_PATH.test(f.name));
    const pictures = files.filter((f) => !BY_PATH.test(f.name) && PICTURE.test(f.type));
    const other = files.filter((f) => !byPath.includes(f) && !pictures.includes(f));
    setError(other.length ? `${other.map((f) => f.name).join(", ")} cannot be added. Use PNG, JPEG, WebP, GIF or SVG images, videos, GLB or GLTF models, or Lottie animations (JSON).` : null);
    if (byPath.length) report(show(window.cascade.addMographAssetFiles(id, byPath)));
    for (const file of pictures) {
      const reader = new FileReader();
      reader.onload = () => report(show(window.cascade.addMographAssetData(id, file.name || "pasted.png", String(reader.result))));
      reader.readAsDataURL(file);
    }
  };
  return { error, run, show, addFiles, found, setFound };
}

export type AssetImport = ReturnType<typeof useAssetImport>;
