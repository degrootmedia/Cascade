/**
 * A gallery model's picture drawn again from its model file (tasks/todo.md, M4): a picture older than its .glb by more
 * than a minute shows the model from before an edit (a .glb exported over it from Blender), so the page draws it again
 * with three.js and main writes it over the model's picture, in that picture's own format.
 *   - `pictureStale` and `pictureTarget` (pure);
 *   - `model3d:savePreview`: only over the model file that was drawn, only a real picture of the right format, written
 *     whole (a .part renamed over it), and the page told.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { registerModel3d } from "../src/main/model3d/register.js";
import { savePreview } from "../src/main/model3d/preview.js";
import { PICTURE_STALE_MS, groupModels, pictureStale, pictureTarget, type Model3dEvent, type Model3dFile, type Model3dModel } from "../src/shared/model3d.js";
import { P } from "./model3d-test-gallery.js";

const f = (name: string, mtimeMs: number): Model3dFile => ({ name, ext: name.split(".").pop()!.toLowerCase(), bytes: 100, mtimeMs });
const model = (...files: Model3dFile[]): Model3dModel => groupModels(files)[0]!;

describe("pictureStale", () => {
  it("is true when the model file is newer than its picture by more than a minute", () => {
    expect(pictureStale(model(f("dummy.glb", 10 * 60_000), f("dummy.webp", 60_000)))).toBe(true);
    expect(pictureStale(model(f("dummy.glb", 60_000 + PICTURE_STALE_MS + 1), f("dummy.png", 60_000)))).toBe(true);
  });

  it("is false for Tripo's few seconds between the .glb and its picture, either way round, and at exactly a minute", () => {
    expect(pictureStale(model(f("chest.glb", 1_000_000 + 4_000), f("chest.webp", 1_000_000)))).toBe(false);
    expect(pictureStale(model(f("chest.glb", 1_000_000), f("chest.webp", 1_000_000 + 4_000)))).toBe(false);
    expect(pictureStale(model(f("chest.glb", 60_000 + PICTURE_STALE_MS), f("chest.png", 60_000)))).toBe(false);
  });

  it("is false with no picture, or no file three.js draws", () => {
    expect(pictureStale(model(f("crate.glb", 10 * 60_000)))).toBe(false);
    expect(pictureStale(model(f("crate.step", 10 * 60_000), f("crate.png", 1)))).toBe(false);
  });

  it("goes by the model file the viewer shows (a .glb first), not by the newest file", () => {
    // A .forma saved long after the picture is no reason to draw it again.
    expect(pictureStale(model(f("valve.glb", 100_000), f("valve.png", 100_000), f("valve.forma", 900_000)))).toBe(false);
    expect(pictureStale(model(f("valve.obj", 900_000), f("valve.png", 100_000)))).toBe(true);
  });
});

describe("pictureTarget", () => {
  it("is the model's own picture, in its format", () => {
    expect(pictureTarget(model(f("chest.glb", 2), f("chest.webp", 1)))).toEqual({ name: "chest.webp", format: "webp" });
    expect(pictureTarget(model(f("valve.glb", 2), f("valve.png", 1)))).toEqual({ name: "valve.png", format: "png" });
    expect(pictureTarget(model(f("prop.glb", 2), f("prop.jpg", 1)))).toEqual({ name: "prop.jpg", format: "jpg" });
  });

  it("is a new <name>.png when its picture is a views sheet, a front view or none", () => {
    expect(pictureTarget(model(f("valve.glb", 2), f("valve-views.png", 1)))).toEqual({ name: "valve.png", format: "png" });
    expect(pictureTarget(model(f("fox.glb", 2), f("fox-front.png", 1)))).toEqual({ name: "fox.png", format: "png" });
    expect(pictureTarget(model(f("crate.glb", 2)))).toEqual({ name: "crate.png", format: "png" });
  });

  it("is its own picture whatever the extension's case, not a second one beside it", () => {
    expect(pictureTarget(model(f("prop.glb", 2), f("prop.JPG", 1)))).toEqual({ name: "prop.JPG", format: "jpg" });
    expect(pictureTarget(model(f("chest.glb", 2), f("chest.WebP", 1)))).toEqual({ name: "chest.WebP", format: "webp" });
  });
});

describe("the gallery's order", () => {
  it("newest model first by its own files: a picture drawn again does not move its model up", () => {
    const files = [f("old.glb", 1 * 60_000), f("old.png", 30 * 60_000), f("new.glb", 20 * 60_000), f("new.png", 20 * 60_000)];
    const gallery = groupModels(files);
    expect(gallery.map((m) => m.stem)).toEqual(["new", "old"]);
    // The picture's time still loads the new picture (the gallery's cache key).
    expect(gallery.find((m) => m.stem === "old")!.mtimeMs).toBe(30 * 60_000);
    // A model of pictures only goes by them.
    expect(groupModels([f("sketch.png", 40 * 60_000), ...files]).map((m) => m.stem)).toEqual(["sketch", "new", "old"]);
  });
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("new picture")]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 new")]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("new picture")]);
const raw = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const base = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-m3-redraw-"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
let work: string;
const put = (name: string, body = name): void => fs.writeFileSync(path.join(work, name), body);
/** The gallery as main reads it (names and times from disk). */
const gallery = (): Model3dModel[] =>
  groupModels(
    fs.readdirSync(work).map((name) => {
      const st = fs.statSync(path.join(work, name));
      return f(name, st.mtimeMs);
    })
  );
const mtime = (name: string): number => fs.statSync(path.join(work, name)).mtimeMs;

describe("savePreview", () => {
  beforeEach(() => {
    work = path.join(base, `s${++n}`);
    fs.mkdirSync(work, { recursive: true });
  });

  it("writes over the model's own picture, in its format, and leaves nothing beside it", () => {
    put("chest.glb");
    put("chest.webp", "old picture");
    expect(savePreview(work, gallery(), "chest", raw(WEBP), "webp", mtime("chest.glb"))).toBe("chest.webp");
    expect(fs.readFileSync(path.join(work, "chest.webp"))).toEqual(WEBP);
    expect(fs.readdirSync(work).sort()).toEqual(["chest.glb", "chest.webp"]);
  });

  it("takes the bytes as an ArrayBuffer or a typed array", () => {
    put("prop.glb");
    put("prop.jpg", "old");
    savePreview(work, gallery(), "prop", new Uint8Array(JPG), "jpg", mtime("prop.glb"));
    expect(fs.readFileSync(path.join(work, "prop.jpg"))).toEqual(JPG);
  });

  it("writes a new <name>.png beside a views sheet or for a model with no picture", () => {
    put("valve.glb");
    put("valve-views.png", "sheet");
    expect(savePreview(work, gallery(), "valve", raw(PNG), "png", mtime("valve.glb"))).toBe("valve.png");
    expect(fs.readFileSync(path.join(work, "valve-views.png"), "utf8")).toBe("sheet");
    expect(gallery().find((m) => m.stem === "valve")!.preview).toBe("valve.png");
    put("crate.glb");
    expect(savePreview(work, gallery(), "crate", raw(PNG), "png", mtime("crate.glb"))).toBe("crate.png");
  });

  it("refuses when the model file changed after it was drawn, and writes nothing", () => {
    put("dummy.glb");
    put("dummy.png", "old");
    const drawn = mtime("dummy.glb");
    fs.utimesSync(path.join(work, "dummy.glb"), new Date(), new Date(drawn + 5_000));
    expect(() => savePreview(work, gallery(), "dummy", raw(PNG), "png", drawn)).toThrow("dummy.glb changed while its picture was drawn. Try again.");
    expect(fs.readFileSync(path.join(work, "dummy.png"), "utf8")).toBe("old");
  });

  it("refuses a bad name, a model that is gone, a model with nothing to draw, another format, and bytes that are not that format", () => {
    put("chest.glb");
    put("chest.webp", "old");
    put("plan.step");
    put("plan.png", "plan");
    const t = mtime("chest.glb");
    expect(() => savePreview(work, gallery(), "../chest", raw(WEBP), "webp", t)).toThrow(/can't contain/);
    expect(() => savePreview(work, gallery(), "box", raw(WEBP), "webp", t)).toThrow("That model is no longer in the gallery.");
    expect(() => savePreview(work, gallery(), "plan", raw(PNG), "png", mtime("plan.step"))).toThrow(/has no model file to draw its picture from/);
    expect(() => savePreview(work, gallery(), "chest", raw(PNG), "png", t)).toThrow("chest's picture is a .webp.");
    expect(() => savePreview(work, gallery(), "chest", raw(PNG), "webp", t)).toThrow("The picture is not a .webp.");
    expect(() => savePreview(work, gallery(), "chest", new ArrayBuffer(0), "webp", t)).toThrow("The picture is empty.");
    expect(() => savePreview(work, gallery(), "chest", "not bytes", "webp", t)).toThrow("The picture is empty.");
    expect(fs.readFileSync(path.join(work, "chest.webp"), "utf8")).toBe("old");
  });

  it("a write that fails leaves the old picture and no .part", () => {
    put("chest.glb");
    // A folder where the picture goes: the rename over it fails.
    fs.mkdirSync(path.join(work, "chest.png"));
    const models: Model3dModel[] = [{ stem: "chest", files: [f("chest.glb", mtime("chest.glb")), f("chest.png", 1)], preview: "chest.png", mtimeMs: mtime("chest.glb") }];
    expect(() => savePreview(work, models, "chest", raw(PNG), "png", mtime("chest.glb"))).toThrow(/^Could not write chest\.png/);
    expect(fs.readdirSync(work).sort()).toEqual(["chest.glb", "chest.png"]);
  });
});

describe("model3d:savePreview", () => {
  let root: string;
  let handlers: Map<string, (...a: unknown[]) => unknown>;
  let events: Model3dEvent[];
  beforeEach(() => {
    root = path.join(base, `r${++n}`);
    work = path.join(root, "film", "3d");
    fs.mkdirSync(work, { recursive: true });
    handlers = new Map();
    events = [];
    registerModel3d({
      handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn),
      on: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn),
      send: (_ch: string, payload: unknown) => events.push(payload as Model3dEvent),
      root,
      productions: (id: string) => (id === P ? { name: "Test film", folder: path.join(root, "film") } : null),
      provider: () => ({ id: "openrouter", apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9", helperModel: "m", maxIterations: 5 }),
      modelHasVision: () => false,
      modelRates: () => null,
      requestApproval: async () => "allow",
      mcpConfigPath: path.join(root, "mcp.json"),
      selectedServers: () => [],
      skill: () => "SKILL",
      mode: () => "forma",
      setMode: () => {},
      tripo: { authDir: path.join(root, "tripo-auth"), url: "http://127.0.0.1:9/mcp" },
      addToMograph: async () => "assets/none.glb",
      missingKeyMessage: () => "No key.",
      log: () => {},
    });
  });
  const call = async (channel: string, ...args: unknown[]): Promise<unknown> => handlers.get(channel)!({}, ...args);

  it("writes the picture, tells the page, and gives back the gallery", async () => {
    put("crash-test-dummy.glb");
    put("crash-test-dummy.webp", "Tripo's picture of the model before Blender");
    const models = (await call("model3d:savePreview", P, "crash-test-dummy", raw(WEBP), "webp", mtime("crash-test-dummy.glb"))) as Model3dModel[];
    expect(fs.readFileSync(path.join(work, "crash-test-dummy.webp"))).toEqual(WEBP);
    expect(models.map((m) => m.stem)).toEqual(["crash-test-dummy"]);
    expect(pictureStale(models[0]!)).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "models", productionId: P });
  });

  it("checks the model's name", async () => {
    put("chest.glb");
    await expect(call("model3d:savePreview", P, "a/b", raw(PNG), "png", mtime("chest.glb"))).rejects.toThrow(/can't contain/);
  });
});
