/**
 * 3D Suite's gallery actions (tasks/todo.md, B3): Rename and Delete for a model, and "Save as reference" for its
 * picture. A model is every file of its name in `<production>/3d` (its .glb, picture, views, exports, Forma script):
 * Rename renames them all and moves the model's record; Delete sends them to the Recycle Bin. The picture becomes a
 * reference through the production (a dep here).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { registerModel3d } from "../src/main/model3d/register.js";
import { modelNameError, type Model3dEvent, type Model3dModel } from "../src/shared/model3d.js";
import { P } from "./model3d-test-gallery.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-m3-actions-"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

let n = 0;
let root: string;
let work: string;
let handlers: Map<string, (...a: unknown[]) => unknown>;
let events: Model3dEvent[];
let trashed: string[];
let saved: Array<[string, string, unknown]>;
let failTrash: (abs: string) => boolean;

beforeEach(() => {
  root = path.join(base, `t${++n}`);
  work = path.join(root, "film", "3d");
  fs.mkdirSync(work, { recursive: true });
  handlers = new Map();
  events = [];
  trashed = [];
  saved = [];
  failTrash = () => false;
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
    trash: async (abs: string) => {
      if (failTrash(abs)) throw new Error("locked");
      trashed.push(path.basename(abs));
      fs.rmSync(abs);
    },
    saveAsReference: (productionId: string, rel: string, opts: unknown) => {
      saved.push([productionId, rel, opts]);
      return { name: "Chest" };
    },
  });
});

const call = async (channel: string, ...args: unknown[]): Promise<unknown> => handlers.get(channel)!({}, ...args);
const put = (...names: string[]): void => {
  for (const name of names) fs.writeFileSync(path.join(work, name), name);
};
const files = (): string[] => fs.readdirSync(work).sort();
const stems = (models: unknown): string[] => (models as Model3dModel[]).map((m) => m.stem).sort();
/** The gallery's record of who made each model (in the chat document, app data). */
const records = (): Record<string, unknown> => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(root, `${P}.json`), "utf8")) as { gallery: Record<string, unknown> }).gallery;
  } catch {
    return {};
  }
};
const writeRecord = (stem: string): void => fs.writeFileSync(path.join(root, `${P}.json`), JSON.stringify({ display: [], history: [], costs: [], gallery: { [stem]: { by: "tripo", op: "text_to_model", at: "2026-12-07T10:00:00.000Z" } } }));

describe("a model's name", () => {
  it("is a file name Windows takes, and does not end as another model's pictures do", () => {
    for (const ok of ["treasure-chest", "Treasure chest 2", "crate_v3", "é-model"]) expect(modelNameError(ok), ok).toBeNull();
    expect(modelNameError("  ")).toBe("A name is required.");
    expect(modelNameError("a/b")).toMatch(/can't contain/);
    expect(modelNameError("what?")).toMatch(/can't contain/);
    expect(modelNameError(".hidden")).toBe("A name can't start or end with a dot.");
    expect(modelNameError("CON")).toBe("Windows keeps that name for itself.");
    expect(modelNameError("x".repeat(81))).toBe("Keep the name to 80 characters.");
    for (const tail of ["chest-views", "fox-front", "Fox-Back"]) expect(modelNameError(tail), tail).toMatch(/reads those as another model's pictures/);
  });
});

describe("Rename", () => {
  it("renames every file of the model (its views and script too), moves its record, and tells the page", async () => {
    put("chest.glb", "chest.png", "chest-views.png", "chest.forma", "chest-front.png", "crate.glb");
    writeRecord("chest");
    const models = await call("model3d:rename", P, "chest", "treasure-chest");
    expect(files()).toEqual(["crate.glb", "treasure-chest-front.png", "treasure-chest-views.png", "treasure-chest.forma", "treasure-chest.glb", "treasure-chest.png"]);
    expect(stems(models)).toEqual(["crate", "treasure-chest"]);
    expect(Object.keys(records())).toEqual(["treasure-chest"]);
    expect(events.at(-1)).toMatchObject({ type: "models", productionId: P });
    expect(stems((events.at(-1) as { models: Model3dModel[] }).models)).toEqual(["crate", "treasure-chest"]);
  });

  it("a change of case only is a rename too", async () => {
    put("chest.glb", "chest.png");
    await call("model3d:rename", P, "chest", "Chest");
    expect(files()).toEqual(["Chest.glb", "Chest.png"]);
  });

  it("refuses a name another model has (in any case), a name that cannot be one, and a model that is gone", async () => {
    put("chest.glb", "crate.glb");
    await expect(call("model3d:rename", P, "chest", "Crate")).rejects.toThrow("The gallery already has a model named “Crate”.");
    await expect(call("model3d:rename", P, "chest", "a/b")).rejects.toThrow(/can't contain/);
    await expect(call("model3d:rename", P, "gone", "new")).rejects.toThrow("That model is no longer in the gallery.");
    expect(files()).toEqual(["chest.glb", "crate.glb"]);
  });

  it("refuses when something else in the folder has a new file's name", async () => {
    put("chest.glb");
    fs.mkdirSync(path.join(work, "lid.glb"));
    await expect(call("model3d:rename", P, "chest", "lid")).rejects.toThrow("The gallery's folder already has a file named lid.glb.");
    expect(fs.existsSync(path.join(work, "chest.glb"))).toBe(true);
  });
});

describe("Delete", () => {
  it("sends every file of the model to the Recycle Bin, forgets its record, and tells the page", async () => {
    put("chest.glb", "chest.png", "chest-views.png", "crate.glb");
    writeRecord("chest");
    const models = await call("model3d:delete", P, "chest");
    expect(trashed.sort()).toEqual(["chest-views.png", "chest.glb", "chest.png"]);
    expect(files()).toEqual(["crate.glb"]);
    expect(stems(models)).toEqual(["crate"]);
    expect(records()).toEqual({});
    expect(events.at(-1)).toMatchObject({ type: "models", productionId: P });
  });

  it("a file the Recycle Bin did not take is named; the rest went, the record stays, and the page hears what is left", async () => {
    put("chest.glb", "chest.png");
    writeRecord("chest");
    failTrash = (abs) => abs.endsWith(".glb");
    await expect(call("model3d:delete", P, "chest")).rejects.toThrow("Could not move chest.glb to the Recycle Bin.");
    expect(files()).toEqual(["chest.glb"]);
    expect(Object.keys(records())).toEqual(["chest"]);
    expect(stems((events.at(-1) as { models: Model3dModel[] }).models)).toEqual(["chest"]);
  });
});

describe("Save as reference", () => {
  it("hands the model's picture, as a file of the production, to be saved as a reference with the name and category asked", async () => {
    put("chest.glb", "chest.webp");
    expect(await call("model3d:saveAsReference", P, "chest", "Chest", "cat-props")).toEqual({ name: "Chest" });
    expect(saved).toEqual([[P, "3d/chest.webp", { name: "Chest", categoryId: "cat-props" }]]);
  });

  it("a model with no picture, or gone, says so", async () => {
    put("crate.glb");
    await expect(call("model3d:saveAsReference", P, "crate", "Crate")).rejects.toThrow("This model has no picture yet, so it can't be a reference.");
    await expect(call("model3d:saveAsReference", P, "gone", "Gone")).rejects.toThrow("That model is no longer in the gallery.");
    expect(saved).toEqual([]);
  });
});
