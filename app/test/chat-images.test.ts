/**
 * Pictures a chat makes with the art generator selected in Cascade (`cascade_generate_images`): what may be ordered,
 * where a picture is saved, that one that was paid for always arrives and is never ordered twice, and whose expenses
 * it is in. The generator is a fake: nothing is sent or charged.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-chat-images-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir }, nativeImage: {}, dialog: {} }));

import type { ToolRunResult } from "@core";
import type { LedgerGenMeta, OpenArtModelChoice, PendingImageGen, Production } from "../src/shared/ipc.js";
import type { MediaProvider } from "../src/main/providers/types.js";
import { GenerationFailedError } from "../src/main/providers/job-outcome.js";
import { CHAT_IMAGES_TOOL, createChatImages } from "../src/main/chat-images.js";
import type { ImageJob } from "../src/main/image-maker.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const receipt = (over: Partial<PendingImageGen> = {}): PendingImageGen => ({ historyId: "job-1", prompt: "a red kite over a beach", model: "seedream", resolution: "1k", aspectRatio: "16:9", at: new Date().toISOString(), ...over });
const model = (id: string): OpenArtModelChoice => ({ id, displayName: id.toUpperCase(), description: "", imageInput: true, videoInput: false, cost: null });
const kite = (over: Record<string, unknown> = {}) => ({ prompt: "a red kite over a beach", name: "kite", ...over });
const text = (r: string | ToolRunResult): string => (typeof r === "string" ? r : r.text);

type Submitted = { prompt: string; refs: string[]; model?: string; resolution?: string; shape?: string; productionId: string };

let n = 0;
/** A chat's folder, and (with `inProduction`) the production it is inside. */
function folders(inProduction = false): { folder: string; production: { id: string; name: string; folder: string } | null } {
  const root = path.join(dataDir, `case-${++n}`);
  const production = inProduction ? { id: "prod-1", name: "Santa Tests", folder: root } : null;
  const folder = inProduction ? path.join(root, "notes") : root;
  fs.mkdirSync(folder, { recursive: true });
  return { folder, production };
}

/** The tool over a generator that answers each submission with `answer`, and each later question with `recheck`. */
function chat(
  answer: (onPending: (r: PendingImageGen | null) => void) => Promise<Buffer>,
  over: { production?: { id: string; name: string; folder: string } | null; available?: boolean; recheck?: () => Promise<Buffer | null>; price?: MediaProvider["imagePrice"]; generator?: { id: string; displayName: string } } = {}
) {
  const submitted: Submitted[] = [];
  const billed: LedgerGenMeta[] = [];
  const arrived: string[] = [];
  const receiptsFile = path.join(dataDir, `receipts-${++n}.json`);
  const provider = {
    id: "higgsfield-cli",
    displayName: "Higgsfield CLI",
    ...over.generator,
    isAvailable: () => over.available !== false,
    imageGenFn: (p: Production, modelId?: string, resolution?: string, _log?: unknown, shape?: string) => async (prompt: string, refs: { name: string }[], _shot: unknown, _params: unknown, onPending: (r: PendingImageGen | null) => void) => {
      submitted.push({ prompt, refs: refs.map((r) => r.name), model: modelId, resolution, shape, productionId: p.meta.id });
      return answer(onPending);
    },
    modelOptions: async () => ({ fields: [] }),
    recheckPendingImage: over.recheck ?? (async () => null),
    getGenerationCost: async () => 12,
    imagePrice: over.price,
  } as unknown as MediaProvider;
  const images = createChatImages(
    {
      art: { active: () => provider, byId: () => provider, models: async () => [model("seedream"), model("nano")], lastUsed: () => [], bill: (m) => billed.push(m) },
      receiptsFile,
      productionOf: () => over.production ?? null,
      preview: (abs) => `preview:${path.basename(abs)}`,
      arrived: (folder, rel) => arrived.push(`${folder}|${rel}`),
      log: () => undefined,
    },
    5
  );
  const tool = images.tools[CHAT_IMAGES_TOOL];
  const receipts = (): Record<string, ImageJob[]> => (fs.existsSync(receiptsFile) ? JSON.parse(fs.readFileSync(receiptsFile, "utf8")) : {});
  return { images, tool, submitted, billed, arrived, receiptsFile, receipts };
}

beforeEach(() => fs.mkdirSync(dataDir, { recursive: true }));

describe("cascade_generate_images: a chat's pictures go through the selected art generator", () => {
  it("saves the picture in the folder's cascade-images under its name, and shows it in the chat", async () => {
    const { folder } = folders();
    const { tool, submitted, billed, arrived, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        // The receipt is on disk before the wait: closing Cascade now would not lose the picture.
        expect(receipts()[folder]).toMatchObject([{ name: "kite", provider: "higgsfield-cli", receipt: { historyId: "job-1" } }]);
        onPending(null);
        return PNG;
      },
      { price: async () => 3 }
    );
    expect(tool.refuse?.({ images: [kite()] }, folder)).toBeNull();
    const out = (await tool.run({ images: [kite({ shape: "9:16", resolution: "2k", style: "photo" })] }, folder)) as ToolRunResult;
    expect(out.text).toContain("Saved cascade-images/kite.png (3 credits).");
    expect(out.images).toEqual(["preview:kite.png"]);
    expect(fs.readFileSync(path.join(folder, "cascade-images", "kite.png"))).toEqual(PNG);
    expect(submitted).toEqual([{ prompt: "Style: photo\n\na red kite over a beach", refs: [], model: "seedream", resolution: "2k", shape: "9:16", productionId: "" }]);
    expect(receipts()).toEqual({});
    expect(billed).toEqual([]); // nothing was collected later
    expect(arrived).toEqual([]); // the request itself reported it
  });

  it("never saves over a file that is there", async () => {
    const { folder } = folders();
    fs.mkdirSync(path.join(folder, "cascade-images"));
    fs.writeFileSync(path.join(folder, "cascade-images", "kite.png"), "the user's own");
    const { tool } = chat(async () => PNG);
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain("Saved cascade-images/kite (2).png");
    expect(fs.readFileSync(path.join(folder, "cascade-images", "kite.png"), "utf8")).toBe("the user's own");
  });

  it("a picture whose wait ran out is fetched later, once, without being ordered again", async () => {
    const { folder } = folders();
    let asked = 0;
    const { tool, submitted, arrived, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        throw new Error("still rendering after 150 s");
      },
      { recheck: async () => (++asked < 3 ? null : PNG) }
    );
    const out = text(await tool.run({ images: [kite()] }, folder));
    expect(out).toContain('"kite" is still being made. It is paid for');
    expect(out).toContain("Do not order it again");
    await vi.waitFor(() => expect(receipts()).toEqual({}));
    expect(fs.existsSync(path.join(folder, "cascade-images", "kite.png"))).toBe(true);
    expect(submitted).toHaveLength(1);
    // No request was waiting for it any more: the chat is told.
    expect(arrived).toEqual([`${folder}|cascade-images/kite.png`]);
  });

  it("is in the expenses of the production its folder is inside, also when it is fetched by its receipt", async () => {
    const { folder, production } = folders(true);
    const { tool, submitted, billed, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        throw new Error("still rendering after 150 s");
      },
      { production, recheck: async () => PNG }
    );
    // (The wait's own second look already finds it: the picture is saved within the request.)
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain('Expenses: production "Santa Tests".');
    await vi.waitFor(() => expect(receipts()).toEqual({}));
    // Made directly, the provider records it itself, under the production's id.
    expect(submitted[0].productionId).toBe("prod-1");
    // Fetched by its receipt, it is recorded here: once.
    expect(billed).toMatchObject([{ kind: "image", model: "seedream", credits: 12, productionId: "prod-1" }]);
  });

  it("outside every production it is in no Expenses, and the result says so", async () => {
    const { folder } = folders();
    const { tool, billed, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        throw new Error("still rendering after 150 s");
      },
      { recheck: async () => PNG }
    );
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain("Expenses: in no production's Expenses");
    await vi.waitFor(() => expect(receipts()).toEqual({}));
    expect(fs.existsSync(path.join(folder, "cascade-images", "kite.png"))).toBe(true); // saved all the same
    expect(billed).toEqual([]);
  });

  it("a job the generator says failed is over: its receipt is dropped and the result says why", async () => {
    const { folder } = folders();
    const { tool, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        throw new Error("connection lost");
      },
      {
        recheck: async () => {
          throw new GenerationFailedError("the generator refused the prompt.");
        },
      }
    );
    const out = text(await tool.run({ images: [kite()] }, folder));
    expect(out).toContain('"kite" was not made: the generator refused the prompt.');
    expect(receipts()).toEqual({});
  });

  // Review, 2026-12-09. The receipts are in app data, so they can be kept while the folder is away: a picture that was
  // made and paid for must not be reported as not made, nor be counted a second time when it is saved later.
  it("a folder that goes away while its picture is made: the picture is saved when the folder is back, and counted once", async () => {
    const { folder, production } = folders(true);
    const away = `${folder}-unplugged`;
    const { images, tool, billed, receipts, submitted } = chat(
      async (onPending) => {
        onPending(receipt());
        fs.renameSync(folder, away);
        onPending(null);
        return PNG; // made: the provider has recorded it in the production's expenses
      },
      { production, recheck: async () => PNG }
    );
    const out = text(await tool.run({ images: [kite()] }, folder));
    expect(out).not.toContain("Nothing was made");
    expect(out).toContain('"kite" is still being made. It is paid for');
    expect(receipts()[folder]).toMatchObject([{ name: "kite", billed: true }]);
    expect(fs.existsSync(folder)).toBe(false); // a folder that is away is not made again
    fs.renameSync(away, folder);
    images.resume();
    await vi.waitFor(() => expect(receipts()).toEqual({}));
    expect(fs.readFileSync(path.join(folder, "cascade-images", "kite.png"))).toEqual(PNG);
    expect(billed).toEqual([]);
    expect(submitted).toHaveLength(1);
  });

  it("a finished picture that could neither be saved nor fetched at once is not counted a second time later", async () => {
    const { folder, production } = folders(true);
    const away = `${folder}-unplugged`;
    let reachable = false;
    const { images, tool, billed, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        fs.renameSync(folder, away);
        return PNG;
      },
      { production, recheck: async () => (reachable ? PNG : null) }
    );
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain('"kite" is still being made');
    expect(receipts()[folder]).toMatchObject([{ name: "kite", billed: true }]);
    fs.renameSync(away, folder);
    reachable = true;
    images.resume();
    await vi.waitFor(() => expect(receipts()).toEqual({}));
    expect(fs.existsSync(path.join(folder, "cascade-images", "kite.png"))).toBe(true);
    expect(billed).toEqual([]);
  });
});

describe("cascade_generate_images: what it refuses before the user is asked", () => {
  it("a reference outside the chat's folder, or one that is not a picture", async () => {
    const { folder } = folders();
    fs.writeFileSync(path.join(folder, "look.png"), PNG);
    fs.writeFileSync(path.join(folder, "notes.txt"), "x");
    fs.writeFileSync(path.join(dataDir, "secret.png"), PNG);
    const { tool, submitted } = chat(async () => PNG);
    for (const rel of ["../secret.png", path.join(dataDir, "secret.png"), "notes.txt", "gone.png"]) {
      expect(tool.refuse?.({ images: [kite({ references: [rel] })] }, folder), rel).toContain("cannot be a reference");
    }
    // Run without the gate (an agent in autonomous mode still passes `refuse`, but a second line of defence costs nothing).
    expect(text(await tool.run({ images: [kite({ references: ["../secret.png"] })] }, folder))).toContain("Nothing was made");
    expect(submitted).toEqual([]);
    // One in the folder is sent, by its path there.
    expect(tool.refuse?.({ images: [kite({ references: ["look.png"] })] }, folder)).toBeNull();
    await tool.run({ images: [kite({ references: ["look.png"] })] }, folder);
    expect(submitted).toMatchObject([{ refs: ["look.png"] }]);
  });

  it("a generator that is not connected, with where to sign in", async () => {
    const { folder } = folders();
    const { tool, submitted } = chat(async () => PNG, { available: false });
    const why = tool.refuse?.({ images: [kite()] }, folder);
    expect(why).toContain("Higgsfield CLI is not connected");
    expect(why).toContain("Settings → Models & Providers → Accounts");
    expect(submitted).toEqual([]);
  });

  it("no images, an image without a prompt, more than four, or a chat without a folder", async () => {
    const { folder } = folders();
    const { tool } = chat(async () => PNG);
    expect(tool.refuse?.({ images: [] }, folder)).toContain("give at least one image");
    expect(tool.refuse?.({ images: [{ name: "x" }] }, folder)).toContain("each with a prompt");
    expect(tool.refuse?.({ images: [kite(), kite(), kite(), kite(), kite()] }, folder)).toContain("at most 4 images");
    expect(tool.refuse?.({ images: [kite()] }, "")).toContain("no folder");
    // Arguments that arrive as JSON text are read as what they say.
    expect(tool.refuse?.({ images: JSON.stringify([kite()]) }, folder)).toBeNull();
    // No arguments at all (a model can send `null`) is refused like any other empty order, not thrown.
    expect(tool.refuse?.(null as unknown as Record<string, unknown>, folder)).toContain("give at least one image");
    expect(text(await tool.run(null as unknown as Record<string, unknown>, folder))).toContain("give at least one image");
  });

  it("a reference given as one path, not a list, is still a reference: sent when it is a picture of the folder, refused when not", async () => {
    const { folder } = folders();
    fs.writeFileSync(path.join(folder, "look.png"), PNG);
    const { tool, submitted } = chat(async () => PNG);
    expect(tool.refuse?.({ images: [kite({ references: "../secret.png" })] }, folder)).toContain("cannot be a reference");
    await tool.run({ images: [kite({ references: "look.png" })] }, folder);
    expect(submitted).toMatchObject([{ refs: ["look.png"] }]);
  });

  it("an image model the generator does not have: nothing is ordered, and its models are named", async () => {
    const { folder } = folders();
    const { tool, submitted } = chat(async () => PNG);
    const out = text(await tool.run({ images: [kite()], model: "flux" }, folder));
    expect(out).toContain('Nothing was made: Higgsfield CLI has no image model "flux". It has: SEEDREAM, NANO.');
    expect(submitted).toEqual([]);
  });
});

describe("cascade_generate_images: what the user is asked", () => {
  it("the card says how many, with which generator, which of their files are sent, and whose expenses", async () => {
    const { folder, production } = folders(true);
    fs.writeFileSync(path.join(folder, "look.png"), PNG);
    const { tool } = chat(async () => PNG, { production });
    expect(tool.requiresApproval).toBe(true);
    const card = tool.describe!({ images: [kite({ references: ["look.png"] }), kite({ name: "boat", shape: "1:1" })], model: "nano" }, folder);
    expect(card.summary).toBe("Make 2 images with Higgsfield CLI");
    expect(card.detail).toContain("1. kite (16:9, 1k)");
    expect(card.detail).toContain("Sent to Higgsfield CLI: look.png");
    expect(card.detail).toContain("2. boat (1:1, 1k)");
    expect(card.detail).toContain("Model: nano");
    expect(card.detail).toContain('Expenses: production "Santa Tests".');
    expect(card.paid).toBeUndefined(); // asked as the other cascade_* tools are
    const lone = chat(async () => PNG).tool.describe!({ images: [kite()] }, folders().folder);
    expect(lone.summary).toBe("Make 1 image with Higgsfield CLI");
    expect(lone.detail).toContain("Model: your image model in Cascade");
    expect(lone.detail).toContain("in no production's Expenses");
  });

  // Review, 2026-12-09: the OpenArt CLI takes no shape or size (`providers/openart-cli.ts`), so the card must not
  // promise the ones asked for, and the agent is told, so it does not order the picture again to get them.
  it("with a generator that takes no shape or size, the card and the result say so instead of promising them", async () => {
    const { folder } = folders();
    const { tool } = chat(async () => PNG, { generator: { id: "openart-cli", displayName: "OpenArt CLI" } });
    const card = tool.describe!({ images: [kite({ shape: "9:16", resolution: "2k" })] }, folder);
    expect(card.detail).toContain("1. kite\n");
    expect(card.detail).not.toContain("9:16");
    expect(card.detail).not.toContain("2k");
    expect(card.detail).toContain("OpenArt CLI makes every picture in the model's own shape and size");
    const out = text(await tool.run({ images: [kite({ shape: "9:16", resolution: "2k" })] }, folder));
    expect(out).toContain("Saved cascade-images/kite.png");
    expect(out).toContain("OpenArt CLI makes every picture in the model's own shape and size");
  });

  it("the tool tells the agent what it does not do: no video, and not a production's own pictures", () => {
    const { tool } = chat(async () => PNG);
    const says = tool.definition.function.description;
    expect(says).toContain("Still images only: it cannot make video");
    expect(says).toContain("Production Assistant");
    expect(says).toContain("storyboard frames, style frames, character sheets or references");
  });
});

describe("the receipts of a chat's pictures", () => {
  const owed = (at: string): ImageJob => ({ id: `job-${at}`, provider: "higgsfield-cli", name: "kite", receipt: receipt({ at }) });
  const days = (d: number): string => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();

  it("are fetched at the next start, into the folder they were ordered for", async () => {
    const { folder } = folders();
    const { images, receiptsFile, receipts, arrived, submitted } = chat(async () => PNG, { recheck: async () => PNG });
    fs.writeFileSync(receiptsFile, JSON.stringify({ [folder]: [owed(days(1))] }));
    images.resume();
    await vi.waitFor(() => expect(receipts()).toEqual({}));
    expect(fs.existsSync(path.join(folder, "cascade-images", "kite.png"))).toBe(true);
    expect(arrived).toEqual([`${folder}|cascade-images/kite.png`]);
    expect(submitted).toEqual([]); // fetched, not ordered
  });

  it("of a folder that is away are kept while they can still be exchanged, and the folder is not made again", async () => {
    const gone = path.join(dataDir, "unplugged-drive", "project");
    let asked = 0;
    const { images, receiptsFile, receipts } = chat(async () => PNG, { recheck: async () => (asked++, PNG) });
    const [recent, old] = [owed(days(1)), owed(days(8))];
    fs.writeFileSync(receiptsFile, JSON.stringify({ [gone]: [recent, old] }));
    images.resume();
    expect(receipts()[gone].map((j) => j.id)).toEqual([recent.id]); // the one from 8 days ago can no longer be exchanged
    expect(fs.existsSync(gone)).toBe(false);
    expect(asked).toBe(0);
  });

  it("a receipts file that cannot be read is set aside, not written over", async () => {
    const { folder } = folders();
    const { tool, receiptsFile } = chat(async (onPending) => {
      onPending(receipt());
      onPending(null);
      return PNG;
    });
    fs.writeFileSync(receiptsFile, "{ this is not JSON");
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain("Saved cascade-images/kite.png");
    const aside = fs.readdirSync(path.dirname(receiptsFile)).filter((f) => f.startsWith(`${path.basename(receiptsFile)}.unreadable-`));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(receiptsFile), aside[0]), "utf8")).toBe("{ this is not JSON");
  });

  // Review, 2026-12-09: a read that fails for another reason than "no file" is not "no receipts". Taken for none, the
  // next change would write the file again with one folder's receipts, and every other folder's paid pictures are lost.
  it("that cannot be read right now are not taken for none: nothing is ordered", async () => {
    const { folder } = folders();
    const { tool, receiptsFile, submitted } = chat(async () => PNG);
    fs.mkdirSync(receiptsFile); // reading it fails, and not because it is not there
    const why = tool.refuse?.({ images: [kite()] }, folder);
    expect(why).toContain("Nothing was made");
    expect(why).toContain("pictures on order");
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain("Nothing was made");
    expect(submitted).toEqual([]);
    expect(fs.statSync(receiptsFile).isDirectory()).toBe(true);
  });

  it("that cannot be written for a moment lose nothing: the order goes on, and the next change writes every folder's receipts", async () => {
    const { folder } = folders();
    const other = path.join(dataDir, "unplugged-drive", "other project");
    const theirs = owed(days(1));
    let ready = false;
    const { images, tool, receiptsFile, receipts } = chat(
      async (onPending) => {
        onPending(receipt());
        throw new Error("still rendering after 150 s");
      },
      { recheck: async () => (ready ? PNG : null) }
    );
    fs.writeFileSync(receiptsFile, JSON.stringify({ [other]: [theirs] }));
    images.resume();
    // The file is in the way of its own replacement (as a virus scanner or a sync tool holding it would be).
    fs.rmSync(receiptsFile);
    fs.mkdirSync(receiptsFile);
    expect(text(await tool.run({ images: [kite()] }, folder))).toContain('"kite" is still being made');
    fs.rmdirSync(receiptsFile);
    ready = true;
    await vi.waitFor(() => expect(fs.existsSync(path.join(folder, "cascade-images", "kite.png"))).toBe(true));
    await vi.waitFor(() => expect(receipts()).toEqual({ [other]: [theirs] }));
  });
});
