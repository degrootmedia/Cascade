/**
 * Bug #43 — a picture imported into an EXISTING reference card (Design →
 * References; the populated card's replace too). `setReferenceImage` is the
 * one main-side op behind both: the card keeps its id, place and fields, the
 * file is byte for byte the picked one under a name Windows accepts, and any
 * failure changes nothing. Persistence runs through the real productions
 * store (save, then a fresh load).
 *
 * Found in the built app (scripts/ref-import-verify.mjs): a card named with
 * `?` or `"` could never take a picture (the write failed, logged to the
 * console only); a ".png" that was not a picture was saved onto the card as a
 * broken image, after which the card had no import button left.
 */
import { afterAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { CustomRef, Production } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/opencode/cascade-ref-image-import-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { loadProduction, saveProduction } from "../src/main/productions.js";
import { referenceFileBase, referenceImageKind, setReferenceImage, type ReferenceImageDecode } from "../src/main/pipeline.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BLUE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");
const NOTES = Buffer.from("these are meeting notes, not a picture\n".repeat(20));

/** Stand-in for nativeImage: decodes what the test says is whole. */
const decodes: ReferenceImageDecode = () => ({ isEmpty: () => false });
const damaged: ReferenceImageDecode = () => ({ isEmpty: () => true });

let n = 0;
function production(): Production {
  n++;
  const folder = path.join(dataDir, `work-${n}`);
  fs.mkdirSync(path.join(folder, "references"), { recursive: true });
  fs.writeFileSync(path.join(folder, "references", "full.png"), RED);
  fs.writeFileSync(path.join(folder, "references", "lead.png"), RED);
  return {
    meta: { id: `prefimg-${n}`, name: "Ref import", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    currentStep: 2,
    visualStyle: "",
    styles: [],
    scenes: [],
    characters: [],
    products: [],
    referenceCategories: [{ id: "cat-sets", name: "Sets" }],
    references: [
      { id: "ref-lead", name: "Leading Card", imagePath: "references/lead.png", shotIds: [] },
      { id: "ref-empty", name: "Empty Card", categoryId: "cat-sets", purpose: "environment", visualSummary: "A narrow alley of matchboxes", aliases: ["Matchbox Alley"], shotIds: ["s1"] },
      { id: "ref-full", name: "Full Card", categoryId: "cat-sets", imagePath: "references/full.png", purpose: "subject", visualSummary: "A brass key", aliases: ["The Key"], shotIds: [] },
      { id: "ref-odd", name: 'Night? "Kitchen"', categoryId: "cat-sets", shotIds: [] },
      { id: "ref-clip", name: "Clip Card", media: "video", mediaPath: "references/clip.mp4", shotIds: [] },
    ],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  } as unknown as Production;
}

const refOf = (p: Production, id: string): CustomRef => (p.references ?? []).find((r) => r.id === id)!;
/** Every field of a card except its picture. */
const meta = (r: CustomRef | undefined): string => {
  if (!r) return "missing";
  const { imagePath: _i, artwork: _a, ...rest } = r;
  return JSON.stringify(Object.keys(rest).sort().map((k) => [k, (rest as Record<string, unknown>)[k]]));
};
const files = (p: Production): string[] => fs.readdirSync(path.join(p.meta.folder, "references")).sort();
const bytesAt = (p: Production, rel: string): Buffer => fs.readFileSync(path.join(p.meta.folder, rel));

describe("setReferenceImage — a picture onto an existing reference card", () => {
  it("puts the picture on THAT empty card, byte for byte, keeping its id, place and fields — and it survives a save and a fresh load", () => {
    const p = production();
    saveProduction(p);
    const before = meta(refOf(p, "ref-empty"));
    const order = (p.references ?? []).map((r) => r.id).join(",");
    const { rel, replaced } = setReferenceImage(p, "ref-empty", RED, decodes);
    expect(rel).toBe("references/Empty Card.png");
    expect(replaced).toBeUndefined();
    expect(bytesAt(p, rel).equals(RED)).toBe(true);
    saveProduction(p);

    const loaded = loadProduction(p.meta.id)!;
    expect(refOf(loaded, "ref-empty").imagePath).toBe(rel);
    expect(meta(refOf(loaded, "ref-empty"))).toBe(before);
    expect((loaded.references ?? []).map((r) => r.id).join(",")).toBe(order);
    // Nothing else moved.
    expect(refOf(loaded, "ref-full").imagePath).toBe("references/full.png");
    expect(refOf(loaded, "ref-lead").imagePath).toBe("references/lead.png");
  });

  it("names the file after a card whose name Windows refuses as a file name", () => {
    const p = production();
    const { rel } = setReferenceImage(p, "ref-odd", BLUE, decodes);
    expect(rel).toBe("references/Night Kitchen.png");
    expect(bytesAt(p, rel).equals(BLUE)).toBe(true);
    expect(refOf(p, "ref-odd").name).toBe('Night? "Kitchen"');
  });

  it("replaces the populated card's picture, keeps its metadata, and hands back the old file to trash", () => {
    const p = production();
    const before = meta(refOf(p, "ref-full"));
    const { rel, replaced } = setReferenceImage(p, "ref-full", BLUE, decodes);
    expect(rel).toBe("references/Full Card.png");
    expect(refOf(p, "ref-full").imagePath).toBe(rel);
    expect(meta(refOf(p, "ref-full"))).toBe(before);
    expect(replaced).toBe("references/full.png");
    saveProduction(p);
    expect(refOf(loadProduction(p.meta.id)!, "ref-full").imagePath).toBe(rel);
  });

  it("never hands back a replaced file another card still shows", () => {
    const p = production();
    refOf(p, "ref-lead").imagePath = "references/full.png";
    const { replaced } = setReferenceImage(p, "ref-full", BLUE, decodes);
    expect(replaced).toBeUndefined();
  });

  it("drops a legacy inline picture when the card takes a file", () => {
    const p = production();
    const legacy = refOf(p, "ref-empty");
    legacy.artwork = "data:image/png;base64,AAAA";
    setReferenceImage(p, "ref-empty", RED, decodes);
    expect(refOf(p, "ref-empty").artwork).toBeUndefined();
    expect(refOf(p, "ref-empty").imagePath).toBe("references/Empty Card.png");
  });

  it("the same picture again keeps one whole card (a new file, no duplicate card)", () => {
    const p = production();
    const first = setReferenceImage(p, "ref-empty", RED, decodes);
    const again = setReferenceImage(p, "ref-empty", RED, decodes);
    expect((p.references ?? []).filter((r) => r.id === "ref-empty")).toHaveLength(1);
    expect(p.references).toHaveLength(5);
    expect(again.rel).not.toBe(first.rel);
    expect(again.replaced).toBe(first.rel);
    expect(bytesAt(p, again.rel).equals(RED)).toBe(true);
  });

  it.each([
    ["a text file named .png", NOTES, decodes, /isn't a picture Cascade can use/],
    ["an empty file", Buffer.alloc(0), decodes, /empty/],
    ["a damaged PNG", RED, damaged, /PNG file is damaged/],
    ["a JPEG the decoder can't read", JPEG, (() => { throw new Error("boom"); }) as ReferenceImageDecode, /JPEG file is damaged/],
  ])("refuses %s with a message, writing nothing and changing no card", (_label, bytes, decode, message) => {
    const p = production();
    const snapshot = JSON.stringify(p.references);
    const before = files(p);
    expect(() => setReferenceImage(p, "ref-empty", bytes as Buffer, decode as ReferenceImageDecode)).toThrow(message as RegExp);
    expect(JSON.stringify(p.references)).toBe(snapshot);
    expect(files(p)).toEqual(before);
  });

  it("refuses a video card and a card that no longer exists", () => {
    const p = production();
    const snapshot = JSON.stringify(p.references);
    expect(() => setReferenceImage(p, "ref-clip", RED, decodes)).toThrow(/holds a video file/);
    expect(() => setReferenceImage(p, "ref-gone", RED, decodes)).toThrow(/no longer exists/);
    expect(JSON.stringify(p.references)).toBe(snapshot);
  });

  it("names the file by the picture's own format, not its claimed one", () => {
    const p = production();
    expect(setReferenceImage(p, "ref-empty", JPEG, decodes).rel).toBe("references/Empty Card.jpg");
    expect(setReferenceImage(p, "ref-odd", WEBP, damaged).rel).toBe("references/Night Kitchen.webp");
    expect(setReferenceImage(p, "ref-lead", GIF, damaged).rel).toBe("references/Leading Card.gif");
  });
});

describe("referenceImageKind / referenceFileBase", () => {
  it("reads the format from the signature", () => {
    expect(referenceImageKind(RED)).toBe("png");
    expect(referenceImageKind(JPEG)).toBe("jpg");
    expect(referenceImageKind(WEBP)).toBe("webp");
    expect(referenceImageKind(GIF)).toBe("gif");
    expect(referenceImageKind(NOTES)).toBeNull();
    expect(referenceImageKind(Buffer.from("BM6\x00\x00\x00", "latin1"))).toBeNull();
  });

  it("gives a name every Windows folder accepts", () => {
    expect(referenceFileBase('Night? "Kitchen"')).toBe("Night Kitchen");
    expect(referenceFileBase("a/b\\c:d*e<f>g|h")).toBe("a b c d e f g h");
    expect(referenceFileBase("Hero.")).toBe("Hero");
    expect(referenceFileBase("CON")).toBe("CON_");
    expect(referenceFileBase("com1")).toBe("com1_");
    expect(referenceFileBase("???")).toBe("reference");
    expect(referenceFileBase("")).toBe("reference");
  });
});
