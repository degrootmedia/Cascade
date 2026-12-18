/**
 * Saving references to disk (src/main/reference-export.ts): "Save image as…",
 * "Save video as…" and "Save N references…" on the Design page.
 *
 * Reported by Chuck (2026-12-17): the name he had given a reference was not
 * the name its saved copy got. The copy was named after the stored file, which
 * keeps the name the reference was first written under; here every copy is
 * named after the reference. A folder save also never overwrites, never makes
 * a second copy of the same file, and one reference that fails does not stop
 * the rest.
 */
import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CustomRef, Production } from "../src/shared/ipc.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { referenceSaveDialogDefaults, referenceSource, saveReferenceToFile, saveReferencesToFolder } from "../src/main/reference-export.js";

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function project(run: (o: { p: Production; root: string; out: string }) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-ref-export-"));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-ref-export-out-"));
  try {
    fs.mkdirSync(path.join(root, "references"), { recursive: true });
    fs.writeFileSync(path.join(root, "references/Saved Ref_001.png"), "picture one");
    fs.writeFileSync(path.join(root, "references/clip-0042.mp4"), "a video, imported under its own file name");
    fs.writeFileSync(path.join(root, "references/hero.jpg"), "hero picture");
    const references: CustomRef[] = [
      { id: "look", name: "Renamed look", imagePath: "references/Saved Ref_001.png", shotIds: [] },
      { id: "car", name: "Car pass", media: "video", mediaPath: "references/clip-0042.mp4", shotIds: [] },
      { id: "hero", name: "Hero.001", imagePath: "references/hero.jpg", shotIds: [] },
      { id: "lost", name: "Lost file", imagePath: "references/not-there.png", shotIds: [] },
      { id: "card", name: "Just a card", shotIds: [] },
      { id: "inline", name: "Old inline", artwork: `data:image/png;base64,${PNG_1PX}`, shotIds: [] },
    ];
    const p = {
      meta: { id: "prod-1", name: "Test", folder: root, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      scenes: [],
      references,
      assets: { referencesDir: "references" },
    } as unknown as Production;
    run({ p, root, out });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
}

describe("what the save dialog offers for one reference", () => {
  it("the reference's name, not the stored file's", () => {
    project(({ p }) => {
      expect(referenceSaveDialogDefaults(p, "look")).toEqual({ fileName: "Renamed look.png", ext: "png", video: false });
      expect(referenceSaveDialogDefaults(p, "car")).toEqual({ fileName: "Car pass.mp4", ext: "mp4", video: true });
      expect(referenceSaveDialogDefaults(p, "hero").fileName).toBe("Hero.001.jpg");
      expect(referenceSaveDialogDefaults(p, "inline").fileName).toBe("Old inline.png");
    });
  });

  it("says why when there is nothing to save", () => {
    project(({ p }) => {
      expect(() => referenceSaveDialogDefaults(p, "card")).toThrow(/no picture or video to save/);
      expect(() => referenceSaveDialogDefaults(p, "lost")).toThrow(/missing from the project folder \(references\/not-there\.png\)/);
      expect(() => referenceSaveDialogDefaults(p, "nobody")).toThrow(/Reference not found/);
    });
  });

  it("refuses a stored path that leaves the project folder", () => {
    project(({ p }) => {
      const outside = { id: "x", name: "Outside", imagePath: "../elsewhere.png", shotIds: [] } as CustomRef;
      expect(() => referenceSource(p, outside)).toThrow(/outside the production folder/);
    });
  });
});

describe("saving one reference to the file chosen", () => {
  it("writes the reference's file there, replacing what the dialog was told to replace", () => {
    project(({ p, out }) => {
      const dest = path.join(out, "Renamed look.png");
      fs.writeFileSync(dest, "an older export");
      expect(saveReferenceToFile(p, "look", dest)).toEqual({ id: "look", name: "Renamed look", status: "saved", file: "Renamed look.png" });
      expect(fs.readFileSync(dest, "utf8")).toBe("picture one");
    });
  });

  it("writes an older inline picture from its bytes", () => {
    project(({ p, out }) => {
      const dest = path.join(out, "Old inline.png");
      expect(saveReferenceToFile(p, "inline", dest).status).toBe("saved");
      expect(fs.readFileSync(dest).equals(Buffer.from(PNG_1PX, "base64"))).toBe(true);
    });
  });

  it("an inline picture becomes a file only as a known picture type: the document does not choose the file's extension", () => {
    project(({ p, out }) => {
      const jpeg = { id: "j", name: "Old jpeg", artwork: `data:image/jpeg;base64,${PNG_1PX}`, shotIds: [] } as CustomRef;
      expect(referenceSource(p, jpeg).fileName).toBe("Old jpeg.jpg");
      const odd = { id: "o", name: "Run me", artwork: `data:image/bat;base64,${PNG_1PX}`, shotIds: [] } as CustomRef;
      expect(() => referenceSource(p, odd)).toThrow(/a kind Cascade can't save \(image\/bat\)/);
      const proto = { id: "c", name: "Proto", artwork: `data:image/constructor;base64,${PNG_1PX}`, shotIds: [] } as CustomRef;
      expect(() => referenceSource(p, proto)).toThrow(/can't save/);
      p.references = [...(p.references ?? []), odd];
      expect(saveReferencesToFolder(p, ["o", "look"], out).map((i) => i.status)).toEqual(["failed", "saved"]);
      expect(fs.readdirSync(out)).toEqual(["Renamed look.png"]);
    });
  });

  it("saved over itself changes nothing, and the file is not emptied", () => {
    project(({ p, root }) => {
      const own = path.join(root, "references", "hero.jpg");
      expect(saveReferenceToFile(p, "hero", own).status).toBe("already");
      expect(fs.readFileSync(own, "utf8")).toBe("hero picture");
    });
  });

  it("reports a failure by reason, without throwing", () => {
    project(({ p, out }) => {
      expect(saveReferenceToFile(p, "card", path.join(out, "x.png"))).toMatchObject({ status: "failed", reason: "it has no picture or video to save" });
      expect(saveReferenceToFile(p, "look", path.join(out, "no-such-folder", "x.png"))).toMatchObject({ status: "failed", reason: "the folder is no longer there" });
    });
  });
});

describe("saving several references to a folder", () => {
  it("one file each, named after the reference, pictures and videos alike", () => {
    project(({ p, out }) => {
      const items = saveReferencesToFolder(p, ["look", "car", "hero", "inline"], out);
      expect(items).toEqual([
        { id: "look", name: "Renamed look", status: "saved", file: "Renamed look.png" },
        { id: "car", name: "Car pass", status: "saved", file: "Car pass.mp4" },
        { id: "hero", name: "Hero.001", status: "saved", file: "Hero.001.jpg" },
        { id: "inline", name: "Old inline", status: "saved", file: "Old inline.png" },
      ]);
      expect(fs.readdirSync(out).sort()).toEqual(["Car pass.mp4", "Hero.001.jpg", "Old inline.png", "Renamed look.png"]);
      expect(fs.readFileSync(path.join(out, "Car pass.mp4"), "utf8")).toBe("a video, imported under its own file name");
    });
  });

  it("a second save of the same references makes no duplicates", () => {
    project(({ p, out }) => {
      saveReferencesToFolder(p, ["look", "car", "hero"], out);
      const again = saveReferencesToFolder(p, ["look", "car", "hero"], out);
      expect(again.map((i) => i.status)).toEqual(["already", "already", "already"]);
      expect(again.map((i) => i.file)).toEqual(["Renamed look.png", "Car pass.mp4", "Hero.001.jpg"]);
      expect(fs.readdirSync(out)).toHaveLength(3);
    });
  });

  it("never overwrites a different file: the copy gets a numbered name, and that one is found again next time", () => {
    project(({ p, out }) => {
      fs.writeFileSync(path.join(out, "Renamed look.png"), "somebody else's file");
      expect(saveReferencesToFolder(p, ["look"], out)).toEqual([{ id: "look", name: "Renamed look", status: "saved", file: "Renamed look.001.png" }]);
      expect(fs.readFileSync(path.join(out, "Renamed look.png"), "utf8")).toBe("somebody else's file");
      expect(saveReferencesToFolder(p, ["look"], out)).toEqual([{ id: "look", name: "Renamed look", status: "already", file: "Renamed look.001.png" }]);
      expect(fs.readdirSync(out)).toHaveLength(2);
    });
  });

  it("a file of the same size but other contents is not taken for the same file", () => {
    project(({ p, out }) => {
      fs.writeFileSync(path.join(out, "Renamed look.png"), "PICTURE ONE");
      expect(saveReferencesToFolder(p, ["look"], out)[0]).toMatchObject({ status: "saved", file: "Renamed look.001.png" });
    });
  });

  it("one that can't be saved does not stop the others, and each failure says which and why", () => {
    project(({ p, out }) => {
      const items = saveReferencesToFolder(p, ["look", "lost", "car", "card", "gone", "hero"], out);
      expect(items.map((i) => `${i.id}:${i.status}`)).toEqual(["look:saved", "lost:failed", "car:saved", "card:failed", "gone:failed", "hero:saved"]);
      expect(items[1]).toMatchObject({ name: "Lost file", reason: "its file is missing from the project folder (references/not-there.png)" });
      expect(items[3]).toMatchObject({ name: "Just a card", reason: "it has no picture or video to save" });
      expect(items[4]).toMatchObject({ name: "", reason: "it is no longer in this project" });
      expect(fs.readdirSync(out).sort()).toEqual(["Car pass.mp4", "Hero.001.jpg", "Renamed look.png"]);
      // The retry of just the failed ones, once the file is back: only that one is written.
      fs.writeFileSync(path.join(p.meta.folder, "references/not-there.png"), "found again");
      const retry = saveReferencesToFolder(p, items.filter((i) => i.status === "failed").map((i) => i.id), out);
      expect(retry.map((i) => `${i.id}:${i.status}`)).toEqual(["lost:saved", "card:failed", "gone:failed"]);
      expect(fs.readdirSync(out)).toHaveLength(4);
    });
  });

  it("an id asked twice is saved once", () => {
    project(({ p, out }) => {
      expect(saveReferencesToFolder(p, ["look", "look"], out)).toHaveLength(1);
    });
  });

  it("changes nothing in the project", () => {
    project(({ p, root, out }) => {
      const before = JSON.stringify(p);
      const files = fs.readdirSync(path.join(root, "references")).sort();
      saveReferencesToFolder(p, ["look", "car", "lost"], out);
      expect(JSON.stringify(p)).toBe(before);
      expect(fs.readdirSync(path.join(root, "references")).sort()).toEqual(files);
    });
  });
});
