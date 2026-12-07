/**
 * media-menu tests — the pure resolver that decides which images/videos have a
 * real production file behind them (so "Open file folder" / "Edit externally"
 * can be offered). Inline data URLs and remote links resolve to null.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it, expect } from "vitest";
import { classifyCopyImageSource, mediaMenuTargets, resolveProductionFile } from "../src/main/media-menu.js";

describe("resolveProductionFile", () => {
  it("prefers an explicit productionId + relPath", () => {
    expect(resolveProductionFile({ productionId: "p1", relPath: "videos/shot-0100.mp4" })).toEqual({
      productionId: "p1",
      relPath: "videos/shot-0100.mp4",
    });
  });

  it("parses a cascade-media URL back into its production file", () => {
    // graphMediaUrl / cascadeMedia encode the rel path, including separators.
    expect(resolveProductionFile({ src: "cascade-media://p1/references%2Fhero.png" })).toEqual({
      productionId: "p1",
      relPath: "references/hero.png",
    });
  });

  it("returns null for inline data URLs and http links", () => {
    expect(resolveProductionFile({ src: "data:image/png;base64,AAAA" })).toBeNull();
    expect(resolveProductionFile({ src: "https://cdn.example.com/frame.png" })).toBeNull();
    expect(resolveProductionFile({})).toBeNull();
  });

  it("returns null for malformed cascade-media URLs", () => {
    expect(resolveProductionFile({ src: "cascade-media://p1" })).toBeNull();
  });
});

describe("classifyCopyImageSource", () => {
  it("prefers the production file behind an explicit target or cascade-media src", () => {
    expect(classifyCopyImageSource({ productionId: "p1", relPath: "boards/0100/frame.png", x: 5, y: 6 })).toEqual({
      kind: "file",
      file: { productionId: "p1", relPath: "boards/0100/frame.png" },
    });
    expect(classifyCopyImageSource({ src: "cascade-media://p1/references%2Fhero.png", x: 5, y: 6 })).toEqual({
      kind: "file",
      file: { productionId: "p1", relPath: "references/hero.png" },
    });
  });

  it("uses data URLs (explicit or as src) and http(s) URLs next", () => {
    expect(classifyCopyImageSource({ dataUrl: "data:image/png;base64,AAAA", x: 1, y: 2 })).toEqual({
      kind: "dataUrl",
      dataUrl: "data:image/png;base64,AAAA",
    });
    expect(classifyCopyImageSource({ src: "data:image/jpeg;base64,BBBB" })).toEqual({
      kind: "dataUrl",
      dataUrl: "data:image/jpeg;base64,BBBB",
    });
    expect(classifyCopyImageSource({ src: "https://cdn.example.com/frame.png", x: 1, y: 2 })).toEqual({
      kind: "url",
      url: "https://cdn.example.com/frame.png",
    });
  });

  it("falls back to page coords only for sources main cannot decode", () => {
    expect(classifyCopyImageSource({ src: "blob:http://localhost/abc", x: 7, y: 8 })).toEqual({ kind: "coords", x: 7, y: 8 });
    expect(classifyCopyImageSource({ src: "cascade-media://p1", x: 7, y: 8 })).toEqual({ kind: "coords", x: 7, y: 8 });
    expect(classifyCopyImageSource({ src: "blob:http://localhost/abc" })).toEqual({ kind: "none" });
    expect(classifyCopyImageSource({})).toEqual({ kind: "none" });
  });
});

describe("mediaMenuTargets", () => {
  // The Mograph Assets tab serves a project's files under `mograph-<id>`, the 3D tab under `model3d`.
  const asset = "cascade-media://mograph-mxc8unwv-9zihbu/assets%2Fphoto.png";

  it("a picture on disk: edit it and show it in its folder, whichever host serves it", () => {
    expect(mediaMenuTargets({ media: "image", src: asset })).toEqual({
      edit: { src: asset },
      folder: { productionId: "mograph-mxc8unwv-9zihbu", relPath: "assets/photo.png" },
    });
    expect(mediaMenuTargets({ media: "image", src: "cascade-media://model3d/valve.png?v=1796586287335" }).folder).toEqual({ productionId: "model3d", relPath: "valve.png" });
  });

  it("a video: its folder, no editing (a fragment such as #t=0.5 is not part of the file)", () => {
    expect(mediaMenuTargets({ media: "video", src: "cascade-media://mograph-a1-b2/assets%2Fclip.mp4#t=0.5" })).toEqual({
      edit: null,
      folder: { productionId: "mograph-a1-b2", relPath: "assets/clip.mp4" },
    });
  });

  it("a preview of another file: its folder is that file's, and the preview is not offered for editing", () => {
    expect(
      mediaMenuTargets({ media: "image", src: "cascade-media://mograph-a1-b2/thumbs%2Ftri.glb.png", previewOf: "cascade-media://mograph-a1-b2/assets%2Ftri.glb" })
    ).toEqual({ edit: null, folder: { productionId: "mograph-a1-b2", relPath: "assets/tri.glb" } });
  });

  it("a preview whose file cannot be named falls back to the picture's own targets", () => {
    expect(mediaMenuTargets({ media: "image", src: asset, previewOf: "cascade-media://mograph-a1-b2" })).toEqual(mediaMenuTargets({ media: "image", src: asset }));
  });

  it("keeps the production rules: an explicit file wins, a data URL is editable with no folder, a blob is neither", () => {
    const edit = { productionId: "p1", relPath: "boards/0100/frame.png" };
    expect(mediaMenuTargets({ media: "image", src: "cascade-media://p1/thumb.jpg", edit })).toEqual({ edit, folder: edit });
    expect(mediaMenuTargets({ media: "image", src: "data:image/png;base64,AAAA" })).toEqual({ edit: { src: "data:image/png;base64,AAAA" }, folder: null });
    expect(mediaMenuTargets({ media: "image", src: "blob:http://localhost/abc" })).toEqual({ edit: null, folder: null });
  });
});

describe("the media menu finds every file the media protocol serves", () => {
  // The cause of "Open file folder does nothing / Edit externally: Production not found." on the Mograph Assets tab
  // and the 3D gallery (2026-12-06): the protocol learnt the `mograph-<id>` and `model3d` hosts, the menu's file items
  // still looked every host up as a production. Both now go through one lookup; a new host goes there.
  // (Line endings normalised: with core.autocrlf the checkout has CRLF, and a body would then run to the end of the file.)
  const main = fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8").replace(/\r\n/g, "\n");
  const body = (name: string): string => {
    const start = main.search(new RegExp(`\\n(async )?function ${name}\\(`));
    expect(start, `function ${name} in index.ts`).toBeGreaterThan(-1);
    return main.slice(start, main.indexOf("\n}\n", start));
  };

  it("hosts other than productions are named in one place only", () => {
    // Mograph Suite's documents are the only other host; 3D Suite's gallery is served from its production's folder.
    expect(main.match(/mediaFolderForHost\(/g)).toHaveLength(1);
    expect(body("appMediaFolder")).toMatch(/mograph\?\.mediaFolderForHost\(host\) \?\? null/);
  });

  it("the protocol and each of the menu's file items use that lookup", () => {
    expect(body("registerMediaProtocol")).toMatch(/appMediaFolder\(url\.hostname\) \?\? productions\.productionFolder\(url\.hostname\)/);
    for (const name of ["revealProductionFile", "openImageExternally", "copyImageToClipboard"]) expect(body(name), name).toMatch(/appMediaFile\(/);
  });
});
