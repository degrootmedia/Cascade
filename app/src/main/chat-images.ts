/**
 * Pictures a chat makes with the art generator selected in Cascade (OpenArt or Higgsfield, MCP or CLI): the
 * `cascade_generate_images` tool, and where its pictures and receipts are kept.
 *
 * Before this a chat outside a production could only generate through a vendor's raw MCP tools, which bypass the
 * selected provider, the user's model order, the receipts and the expenses. The tool goes the way Mograph Suite's
 * pictures go (`image-maker.ts`), with a chat's own drawer:
 *   - a finished picture is saved in the chat's folder, in `cascade-images/` (where MCP pictures land too), never
 *     over another file;
 *   - the receipt of a picture still being made is kept in one file in userData, by folder, so a picture that was
 *     paid for is fetched later (also after a restart) and never ordered twice;
 *   - a picture is in the expenses of the production its folder is (inside), and in none when it is in no
 *     production's: expenses are kept per production.
 *
 * Still images only. A clip needs a production, a shot and a frame (`MediaProvider.generateVideoClip`), so video
 * stays with the Production Assistant's tools.
 *
 * Everything outside is injected (`ChatImagesHost`); that seam is the test surface (`test/chat-images.test.ts`).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { resolveSafe, type AgentTool, type ApprovalRequest, type ToolRunResult } from "@core";
import { createImageMaker, IMAGES_AT_ONCE, IMAGE_SHAPES, KEPT_MS, readImageRequests, type ArtHost, type ImageDrawer, type ImageJob, type ImageRequest, type MadeImage } from "./image-maker.js";
import { CHAT_IMAGES_TOOL } from "../shared/chat-events.js";
import { replaceFile } from "./replace-file.js";
import { imageExtFor } from "./suite.js";

/** The folder inside a chat's working folder that its pictures are saved in. */
export const CHAT_IMAGES_DIR = "cascade-images";
// (The tool's name is shared with the window, which shows this tool's pictures in the chat without the call being opened.)
export { CHAT_IMAGES_TOOL };

export interface ChatImagesHost {
  art: ArtHost;
  /** The file that keeps the receipts of pictures still being made. */
  receiptsFile: string;
  /** The production a folder is, or is inside, or null. */
  productionOf(folder: string): { id: string; name: string; folder: string } | null;
  /** A small copy of a saved picture for the chat to show (a data URL), or null when there is none. */
  preview?(abs: string): string | null;
  /** A picture no request was waiting for any more has been saved in `folder` as `rel`. */
  arrived?(folder: string, rel: string): void;
  log(line: string): void;
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** A tool argument given as JSON text is read as what it says. */
function parsed(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** A free file name for a picture in `dir`: its own, or "name (2)", "name (3)". */
function freeName(dir: string, name: string, ext: string): string {
  const stem = name.replace(/[^A-Za-z0-9 _()-]+/g, " ").trim().slice(0, 60) || "image";
  let file = `${stem}.${ext}`;
  for (let n = 2; fs.existsSync(path.join(dir, file)); n++) file = `${stem} (${n}).${ext}`;
  return file;
}

export function createChatImages(host: ChatImagesHost, retryMs?: number) {
  /**
   * Every folder's receipts: read from the file once, then kept here and written on every change. So a read that
   * fails later (a file held by a virus scanner or a sync tool) can never pass for "no receipts" and be written back
   * over every other folder's paid pictures.
   */
  let kept: Record<string, ImageJob[]> | null = null;

  /** Throws when the file is there and cannot be read right now: nothing is ordered, and nothing written, until it can. */
  function receipts(): Record<string, ImageJob[]> {
    if (kept) return kept;
    let text: string;
    try {
      text = fs.readFileSync(host.receiptsFile, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return (kept = {}); // no receipts yet
      throw new Error(`Cascade cannot read its list of pictures on order right now (${reason(e)}).`);
    }
    try {
      const all = JSON.parse(text) as unknown;
      if (!all || typeof all !== "object" || Array.isArray(all)) throw new Error("not a list of folders");
      kept = Object.fromEntries(Object.entries(all as Record<string, unknown>).flatMap(([folder, jobs]) => (Array.isArray(jobs) && jobs.length ? [[folder, jobs as ImageJob[]]] : [])));
    } catch (e) {
      // A file that says nothing readable is set aside, never overwritten: it may hold paid pictures.
      const aside = `${host.receiptsFile}.unreadable-${Date.now()}`;
      host.log(`chat images: the receipts file could not be read (${reason(e)}); kept as ${path.basename(aside)}`);
      try {
        fs.renameSync(host.receiptsFile, aside);
      } catch {
        /* it stays where it is; the next write replaces it */
      }
      kept = {};
    }
    return kept;
  }

  /**
   * Write the receipts. A write that fails must not end an order that is under way (its picture is paid for): the
   * receipts stay here, and the next change writes them all.
   */
  function store(): void {
    try {
      fs.mkdirSync(path.dirname(host.receiptsFile), { recursive: true });
      const tmp = `${host.receiptsFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(receipts(), null, 2), "utf8");
      replaceFile(tmp, host.receiptsFile);
    } catch (e) {
      host.log(`chat images: the receipts could not be written (${reason(e)}); they are written with the next change`);
    }
  }

  /** A chat's pictures: `cascade-images/` in its folder (`key`), and the receipts by folder. */
  const drawer: ImageDrawer = {
    label: "chat",
    place: "the chat's folder",
    production: host.productionOf,
    // The receipts are in app data: they are read and kept whether the folder is there or not.
    jobs: (folder) => receipts()[folder] ?? [],
    setJobs: (folder, jobs) => {
      const all = receipts();
      if (jobs.length) all[folder] = jobs;
      else delete all[folder];
      store();
    },
    // A folder that is gone (deleted, or on a drive that is away) is not made again, and its pictures wait.
    away: (folder) => !fs.existsSync(folder),
    save: (folder, name, image) => {
      if (!fs.existsSync(folder)) throw new Error("the chat's folder is gone.");
      const dir = path.join(folder, CHAT_IMAGES_DIR);
      fs.mkdirSync(dir, { recursive: true });
      const file = freeName(dir, name, imageExtFor(image));
      fs.writeFileSync(path.join(dir, file), image);
      return `${CHAT_IMAGES_DIR}/${file}`;
    },
    referenceFile: (folder, rel) => {
      try {
        const abs = resolveSafe(folder, rel, { mustExist: true });
        return fs.statSync(abs).isFile() ? abs : null;
      } catch {
        return null; // outside the folder, or not there
      }
    },
  };

  const maker = createImageMaker(
    drawer,
    host.art,
    {
      landed: (folder, rel, late) => {
        if (late) host.arrived?.(folder, rel);
      },
      log: host.log,
    },
    retryMs
  );

  /**
   * A generator that takes no shape or size (the OpenArt CLI, `providers/openart-cli.ts`): said on the card instead
   * of the shape and size asked for, and to the agent, so it does not order the picture again to get them.
   */
  function ownShape(): string | null {
    const provider = host.art.active();
    return provider.id === "openart-cli" ? `${provider.displayName} makes every picture in the model's own shape and size: the shape and size asked for are not used.` : null;
  }

  /** What a call asks for, or why it cannot be ordered (before the user is asked, and before anything is paid). */
  function read(given: Record<string, unknown> | null | undefined, folder: string): { requests: ImageRequest[]; model?: string } | { problem: string } {
    const args = given && typeof given === "object" ? given : {};
    if (!folder) return { problem: "this chat has no folder to save pictures in. The user can choose one for the chat." };
    const requests = readImageRequests(parsed(args.images));
    if (!requests.length || requests.some((r) => !r.prompt)) return { problem: "give at least one image, each with a prompt." };
    if (requests.length > IMAGES_AT_ONCE) return { problem: `ask for at most ${IMAGES_AT_ONCE} images at once.` };
    for (const rel of new Set(requests.flatMap((r) => r.references))) {
      if (!/\.(png|jpe?g|webp)$/i.test(rel) || !drawer.referenceFile(folder, rel)) return { problem: `"${rel}" cannot be a reference: use a PNG, JPEG or WebP image from ${drawer.place}, by its path in that folder.` };
    }
    const provider = host.art.active();
    if (!provider.isAvailable()) {
      return { problem: `${provider.displayName} is not connected. The user can sign in under Settings → Models & Providers → Accounts, or choose another generator under Settings → General → Media & Storage.` };
    }
    try {
      receipts();
    } catch (e) {
      return { problem: `${reason(e)} Nothing was ordered; try again in a moment.` };
    }
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
    return { requests, ...(model ? { model } : {}) };
  }

  /** Where the pictures of a folder are counted, as the approval card and the result say it. */
  function expenses(folder: string): string {
    const production = host.productionOf(folder);
    return production ? `Expenses: production "${production.name}".` : "Expenses: in no production's Expenses (this folder is in no production); the credits here are the record.";
  }

  const tool: AgentTool = {
    requiresApproval: true,
    definition: {
      type: "function",
      function: {
        name: CHAT_IMAGES_TOOL,
        description:
          `Make pictures with the art generator the user has selected in Cascade (OpenArt or Higgsfield), and save them in the working folder's ${CHAT_IMAGES_DIR}/: photos, illustrations, concept art, textures, characters, objects. ` +
          `Up to ${IMAGES_AT_ONCE} per call, made side by side in up to a few minutes. Every image costs the user credits. ` +
          "Still images only: it cannot make video (a film's clips are made in the Production Assistant, from its storyboard frames). " +
          "Not for a Cascade production's storyboard frames, style frames, character sheets or references: those have their own cascade_* tools, which file them in the production.",
        parameters: {
          type: "object",
          properties: {
            images: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  prompt: { type: "string", description: "What the picture shows, in full: subject, composition, colors, light. The generator knows nothing about the conversation." },
                  style: { type: "string", description: 'How it looks, e.g. "documentary photo, 35mm, soft morning light". Give pictures that belong together the same style.' },
                  name: { type: "string", description: 'Short file name, e.g. "city-at-night".' },
                  shape: { type: "string", enum: [...IMAGE_SHAPES], description: "Aspect ratio, width to height (default 16:9)." },
                  resolution: { type: "string", enum: ["1k", "2k"], description: "1k (default) or 2k; 2k can cost more." },
                  transparent: { type: "boolean", description: "Cut out on a transparent background." },
                  references: { type: "array", items: { type: "string" }, description: "Images in the working folder (paths in it) the generator should look at, to keep a style or a subject the same. They are sent to the generator." },
                },
                required: ["prompt", "name"],
              },
            },
            model: { type: "string", description: "Only when the user names an image model (see cascade_list_models). Otherwise leave it out: Cascade uses the one they chose." },
          },
          required: ["images"],
        },
      },
    },
    refuse: (args, folder) => {
      const asked = read(args, folder);
      return "problem" in asked ? `Nothing was made: ${asked.problem}` : null;
    },
    describe: (args, folder): ApprovalRequest => {
      const asked = read(args, folder);
      const requests = "problem" in asked ? [] : asked.requests;
      const generator = host.art.active().displayName;
      const fixed = ownShape();
      const lines = requests.flatMap((r, i) => [
        `${i + 1}. ${r.name}${fixed ? "" : ` (${r.shape}, ${r.resolution}${r.transparent ? ", transparent" : ""})`}`,
        ...r.prompt.split("\n").map((l) => `   ${l}`),
        ...(r.references.length ? [`   Sent to ${generator}: ${r.references.join(", ")}`] : []),
      ]);
      return {
        tool: CHAT_IMAGES_TOOL,
        summary: `Make ${requests.length === 1 ? "1 image" : `${requests.length} images`} with ${generator}`,
        detail: [
          ...lines,
          "",
          ...(fixed ? [fixed] : []),
          `Model: ${"model" in asked && asked.model ? asked.model : "your image model in Cascade"}`,
          `Saved in ${CHAT_IMAGES_DIR}/ in this chat's folder. Each image costs credits.`,
          expenses(folder),
        ].join("\n"),
      };
    },
    run: async (args, folder): Promise<string | ToolRunResult> => {
      const asked = read(args, folder);
      if ("problem" in asked) return `Nothing was made: ${asked.problem}`;
      // Pictures of this folder that an earlier request left on their way (a folder that was away at start).
      void maker.collect(folder);
      let made: MadeImage[];
      try {
        // (A chat's Stop ends its request after the tool returns: core gives a tool no signal.)
        made = await maker.make(folder, asked.requests, asked.model, new AbortController().signal);
      } catch (e) {
        return `Nothing was made: ${reason(e)}`;
      }
      const lines = made.map((m, i) => {
        const name = asked.requests[i].name;
        if ("rel" in m) return `Saved ${m.rel}${m.credits === undefined ? "" : ` (${m.credits} credits)`}.`;
        if ("later" in m) return `"${name}" is still being made. It is paid for: Cascade saves it in ${CHAT_IMAGES_DIR}/ by itself when it is ready. Do not order it again; tell the user it is on its way.`;
        return `"${name}" was not made: ${m.error} Order it again only if you can change what was wrong; it may have cost credits.`;
      });
      const images = made.flatMap((m) => ("rel" in m ? (host.preview?.(path.join(folder, m.rel)) ?? []) : []));
      const fixed = ownShape();
      return { text: [...lines, ...(fixed ? [fixed] : []), expenses(folder)].join("\n"), ...(images.length ? { images } : {}) };
    },
  };

  return {
    tools: { [CHAT_IMAGES_TOOL]: tool } as Record<string, AgentTool>,
    /** Pictures are being made for this folder right now. */
    isMaking: maker.isMaking,
    /**
     * At start: fetch what was still being made when Cascade was closed. A folder that is not there (deleted, or on
     * a drive that is away) is not asked for; its receipts are kept while they can still be exchanged.
     */
    resume(): void {
      let all: Record<string, ImageJob[]>;
      try {
        all = receipts();
      } catch (e) {
        host.log(`chat images: ${reason(e)} Pictures still on order are fetched at the next order, or the next start.`);
        return;
      }
      let dropped = false;
      for (const [folder, jobs] of Object.entries(all)) {
        if (fs.existsSync(folder)) {
          void maker.collect(folder);
          continue;
        }
        const current = jobs.filter((j) => Date.now() - Date.parse(j.receipt.at) <= KEPT_MS);
        if (current.length === jobs.length) continue;
        dropped = true;
        if (current.length) all[folder] = current;
        else delete all[folder];
      }
      if (dropped) store();
    },
  };
}

export type ChatImages = ReturnType<typeof createChatImages>;
