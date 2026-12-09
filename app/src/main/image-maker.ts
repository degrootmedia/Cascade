/**
 * Pictures made by whichever art generator is active in Cascade (OpenArt or Higgsfield), for a host that has
 * somewhere to keep them: a Mograph video's assets (mograph/image-maker.ts), a chat's folder (chat-images.ts).
 * Images only: nothing here reaches a vendor's video generation.
 *
 * Every image is paid for, so none may be lost. The vendor's receipt is saved by the host the moment the job is
 * submitted. If the wait runs out, or Cascade is closed meanwhile, `collect` exchanges it for the finished image
 * later, without paying again.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { isImageModel, modelOnSurface, type ImageGenAspectRatio, type LedgerGenMeta, type MediaProviderId, type OpenArtModelChoice, type PendingImageGen, type Production } from "../shared/ipc.js";
import type { MediaProvider } from "./providers/types.js";
import { GenerationFailedError } from "./providers/job-outcome.js";

export interface ImageRequest {
  /** What to show, with the style it should have. */
  prompt: string;
  /** File name for the picture, without an extension. */
  name: string;
  shape: ImageGenAspectRatio;
  resolution: string;
  transparent: boolean;
  /** Pictures of the host's the generator should look at. */
  references: string[];
}

/** What became of one request: a saved picture, an image that arrives later, or the reason there is none. `credits` is its price, when that is known. */
export type MadeImage = { rel: string; credits?: number } | { later: true; credits?: number } | { error: string };

/** How many images one tool call may order: they are made side by side, and each costs the user credits. */
export const IMAGES_AT_ONCE = 4;
export const IMAGE_SHAPES = ["16:9", "4:3", "1:1", "3:4", "9:16"] as const satisfies readonly ImageGenAspectRatio[];

/** The requests in a tool call's `images` argument (an array of `{ prompt, style, name, shape, resolution, transparent, references }`), as the maker takes them. */
export function readImageRequests(asked: unknown): ImageRequest[] {
  return (Array.isArray(asked) ? asked : []).map((raw, i): ImageRequest => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const name = String(r.name ?? "").replace(/\.(png|jpe?g|webp)$/i, "").replace(/[^A-Za-z0-9 _()-]+/g, " ").trim();
    const prompt = String(r.prompt ?? "").trim();
    const style = String(r.style ?? "").trim();
    return {
      prompt: prompt && style ? `Style: ${style}\n\n${prompt}` : prompt,
      name: name.slice(0, 60) || `image ${i + 1}`,
      shape: IMAGE_SHAPES.find((s) => s === r.shape) ?? "16:9",
      resolution: r.resolution === "2k" ? "2k" : "1k",
      transparent: r.transparent === true,
      // One path where a list was asked for is still a reference: dropped, the picture would be made, and paid for, without it.
      references: Array.isArray(r.references) ? r.references.map(String) : typeof r.references === "string" && r.references.trim() ? [r.references.trim()] : [],
    };
  });
}

export interface ArtHost {
  /** The generator the user has selected, right now. */
  active(): MediaProvider;
  byId(id: MediaProviderId): MediaProvider;
  /** The active generator's models, as Cascade's own menus list them (the user's order, hidden ones left out). */
  models(): Promise<OpenArtModelChoice[]>;
  /** The models the user chose for images, the most relevant first: the
   *  defaults set in Settings → Default Models, then the ones last used. */
  lastUsed(): string[];
  /** Write an image collected later into the expenses ledger (one made directly is recorded by its provider). */
  bill(meta: LedgerGenMeta): void;
}

/** An image that was submitted and is not saved yet. */
export interface ImageJob {
  id: string;
  provider: MediaProviderId;
  name: string;
  receipt: PendingImageGen;
  /** Already in the expenses ledger. */
  billed?: boolean;
}

/**
 * Where one host keeps the pictures and the receipts. `key` names whose they are: a Mograph video's id, a chat's
 * folder.
 */
export interface ImageDrawer {
  /** What its pictures are called in the log ("mograph", "chat"). */
  label: string;
  /** Where a reference has to be, as a refusal says it ("the assets"). */
  place: string;
  /**
   * The production the pictures belong to, or null when they belong to none. Its id puts them in that production's
   * expenses, and its name in the vendor's project of that name, as the production's other images.
   */
  production(key: string): { id: string; name: string; folder: string } | null;
  /** The receipts of images that are paid for and not saved yet. Throws when what `key` names is gone. */
  jobs(key: string): ImageJob[];
  setJobs(key: string, jobs: ImageJob[]): void;
  /** Save a finished image under `name` (no extension), never over another file; returns its path as the host's tools name it. Throws when what `key` names is gone. */
  save(key: string, name: string, image: Buffer, prompt: string): string;
  /** The file of a picture the host's tools name `rel`, or null when there is none. */
  referenceFile(key: string, rel: string): string | null;
  /**
   * For a host whose receipts outlive what `key` names (a chat's folder on a drive that is unplugged): nothing can be
   * saved there right now, so nothing is fetched until the host asks again. The receipts stay.
   */
  away?(key: string): boolean;
}

/** Order one image. The vendor's receipt comes as soon as there is one. */
type Submit = (onReceipt: (receipt: PendingImageGen | null) => void) => Promise<Buffer>;
/** An image that can be ordered, and how to ask what it costs. */
interface Order {
  submit: Submit;
  price(): Promise<number | null>;
}

/** How soon an image that was not ready is asked for again, and how old it may get. */
const RETRY_MS = 30_000;
export const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a finished image waits for its price. */
const PRICE_MS = 5000;

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * `landed`: an image was saved as `rel`. `late`: no request is waiting to report it (it was collected afterwards, or
 * its request was stopped), so the host says so itself where that matters.
 */
export function createImageMaker(drawer: ImageDrawer, art: ArtHost, on: { landed(key: string, rel: string, late: boolean): void; log(line: string): void }, retryMs = RETRY_MS) {
  /** Jobs a request is still waiting for, with whose they are; `collect` leaves those alone. */
  const waiting = new Map<string, string>();
  const collecting = new Set<string>();

  /** The providers generate for a production: the pictures' own, when they have one (the rest of the document is empty). */
  function asProduction(key: string): Production {
    const prod = drawer.production(key);
    return {
      meta: { id: prod?.id ?? "", name: prod?.name ?? "", folder: prod?.folder ?? "", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      currentStep: 1,
      visualStyle: "",
      styles: [],
      scenes: [],
      characters: [],
      products: [],
      openArt: { model: "auto", resolution: "1k" },
      status: {},
      assets: { scriptMd: "", boardsDir: "", voiceoverDir: "", musicDir: "", videosDir: "", outDir: "", referencesDir: "", assemblyDir: "", modelsDir: "" },
    };
  }

  function setJob(key: string, id: string, job: ImageJob | null): void {
    drawer.setJobs(key, [...drawer.jobs(key).filter((j) => j.id !== id), ...(job ? [job] : [])]);
  }

  /** The finished image is saved, and its receipt is spent. */
  function land(key: string, jobId: string, name: string, prompt: string, image: Buffer, late: boolean): string {
    const rel = drawer.save(key, name, image, prompt);
    setJob(key, jobId, null);
    on.landed(key, rel, late);
    return rel;
  }

  /** The model for a request: the one asked for, or else the user's own choice for images. A transparent background takes one that can make it. */
  async function choose(provider: MediaProvider, models: OpenArtModelChoice[], wanted: string | undefined, transparent: boolean): Promise<{ id: string; params?: Record<string, string> }> {
    const named = models.filter((m) => [m.id, m.displayName].some((v) => v.toLowerCase() === wanted?.toLowerCase()));
    if (wanted && !named.length) throw new Error(`${provider.displayName} has no image model "${wanted}". It has: ${models.map((m) => m.displayName).join(", ")}.`);
    const mine = art.lastUsed().flatMap((id) => models.filter((m) => m.id === id));
    const pool = wanted ? named : [...mine, ...models];
    if (!transparent) return { id: pool[0].id };
    // (The OpenArt CLI lists this option but cannot be given it.)
    for (const m of provider.id === "openart-cli" ? [] : pool) {
      const schema = await provider.modelOptions?.(m.id).catch(() => null);
      if (schema?.fields.some((f) => f.name === "background" && f.values?.includes("transparent"))) return { id: m.id, params: { background: "transparent" } };
    }
    throw new Error(`${wanted ? `"${wanted}" cannot` : `No image model of ${provider.displayName} can`} make a transparent background. Ask for a plain background in the color of the scene behind it instead.`);
  }

  function reference(key: string, rel: string): { name: string; dataUrl: string } {
    const abs = drawer.referenceFile(key, rel);
    const type = /\.(png|jpe?g|webp)$/i.exec(rel)?.[1].toLowerCase().replace("jpg", "jpeg");
    if (!abs || !type) throw new Error(`"${rel}" cannot be a reference: use a PNG, JPEG or WebP image from ${drawer.place}.`);
    return { name: rel, dataUrl: `data:image/${type};base64,${fs.readFileSync(abs).toString("base64")}` };
  }

  /** Submit one image and wait for it. `stop`: the request's Stop, after which nothing waits to report the image. */
  async function makeOne(key: string, provider: MediaProvider, r: ImageRequest, submit: Submit, stop: AbortSignal): Promise<MadeImage> {
    const id = randomUUID();
    const sent = { job: null as ImageJob | null, finished: false };
    waiting.set(id, key);
    try {
      const image = await submit((receipt) => {
        // The provider takes a receipt back when the job has ended, or seems to have. It is kept until the picture is saved, or really lost.
        if (!receipt) return;
        sent.job = { id, provider: provider.id, name: r.name, receipt };
        setJob(key, id, sent.job);
      });
      sent.finished = true;
      return { rel: land(key, id, r.name, r.prompt, image, stop.aborted) };
    } catch (e) {
      on.log(`${drawer.label} image "${r.name}": ${reason(e)}`);
      if (!sent.job) return { error: reason(e) };
      const job: ImageJob = { ...sent.job, billed: sent.finished };
      // The picture came and could not be saved: its provider has recorded it. Said on the receipt now, so whoever
      // exchanges it later (also after a restart) does not record it a second time.
      if (sent.finished) {
        try {
          setJob(key, id, job);
        } catch {
          // What the picture belongs to is gone, and its receipts with it: nothing is left to record twice.
        }
      }
      // A lost connection looks like a failed job from here, so the generator is asked which it was.
      return await fetchJob(key, job, stop.aborted);
    } finally {
      waiting.delete(id);
    }
  }

  /** Exchange a receipt for its picture. */
  async function fetchJob(key: string, job: ImageJob, late: boolean): Promise<MadeImage> {
    const provider = art.byId(job.provider);
    let image: Buffer | null;
    try {
      image = await provider.recheckPendingImage(job.receipt);
    } catch (e) {
      // Only the generator's own "failed" ends the job. A lost connection or a download that did not finish leaves a
      // picture that may be made and paid for: keep the receipt and ask again (`collect` gives up after KEPT_MS).
      if (!(e instanceof GenerationFailedError)) {
        on.log(`${drawer.label} image "${job.name}": ${reason(e)}; asking again later`);
        return { later: true };
      }
      on.log(`${drawer.label} image "${job.name}" was not made: ${reason(e)}`);
      setJob(key, job.id, null);
      return { error: reason(e) };
    }
    if (!image) return { later: true };
    let rel: string;
    try {
      rel = land(key, job.id, job.name, job.receipt.prompt, image, late);
    } catch (e) {
      on.log(`${drawer.label} image "${job.name}" could not be saved: ${reason(e)}`);
      setJob(key, job.id, job);
      return { later: true };
    }
    if (!job.billed) await bill(key, provider, job.receipt).catch((e) => on.log(`${drawer.label} image "${job.name}" is not in the expenses: ${reason(e)}`));
    return { rel };
  }

  /** Into the expenses of the pictures' production (one that is gone has none, and neither have pictures that belong to none). */
  async function bill(key: string, provider: MediaProvider, { model, resolution = "", aspectRatio, quality, params }: PendingImageGen): Promise<void> {
    const productionId = drawer.production(key)?.id;
    if (!productionId) throw new Error("it belongs to no production, or its production is gone");
    const credits = await provider.getGenerationCost?.({ model, kind: "image", resolution, aspectRatio, quality, params }).catch(() => null);
    art.bill({ kind: "image", model, resolution, aspectRatio, params, credits: credits ?? undefined, at: Date.now(), productionId });
  }

  /** Fetch what was still being made when its request ended. Keeps asking, ever less often, until nothing is owed. */
  async function collect(key: string): Promise<void> {
    if (collecting.has(key)) return;
    collecting.add(key);
    try {
      for (let round = 1; ; round++) {
        if (drawer.away?.(key)) return;
        const jobs = drawer.jobs(key);
        if (!jobs.length) return;
        for (const job of jobs.filter((j) => !waiting.has(j.id))) {
          const got = await fetchJob(key, job, true);
          if ("later" in got && Date.now() - Date.parse(job.receipt.at) > KEPT_MS) setJob(key, job.id, null);
        }
        await new Promise((r) => setTimeout(r, retryMs * Math.min(round, 10)));
      }
    } catch (e) {
      on.log(`${drawer.label} images are no longer collected: ${reason(e)}`); // what they belong to was deleted
    } finally {
      collecting.delete(key);
    }
  }

  /** Order one image and ask for its price meanwhile: the price never holds up the order. */
  async function order(key: string, provider: MediaProvider, r: ImageRequest, { submit, price }: Order, stop: AbortSignal): Promise<MadeImage> {
    const asked = price();
    const made = await makeOne(key, provider, r, submit, stop);
    if ("error" in made) return made;
    const credits = await Promise.race([asked, new Promise<null>((done) => setTimeout(done, PRICE_MS, null))]);
    return credits === null ? made : { ...made, credits };
  }

  /** Everything that can fail before an image is ordered, and paid for. */
  async function prepare(key: string, provider: MediaProvider, requests: ImageRequest[], wanted?: string): Promise<Order[]> {
    const models = provider.isAvailable() ? (await art.models()).filter((m) => isImageModel(m) && modelOnSurface(m, "image:generate")) : [];
    if (!models.length) throw new Error(`${provider.displayName} is not connected, or it listed no image models.`);
    return Promise.all(
      requests.map(async (r): Promise<Order> => {
        const model = await choose(provider, models, wanted, r.transparent);
        const references = r.references.map((rel) => reference(key, rel));
        const generate = provider.imageGenFn(asProduction(key), model.id, r.resolution, on.log, r.shape);
        if (!generate) throw new Error(`${provider.displayName} is not connected.`);
        return {
          submit: (onReceipt) => generate(r.prompt, references, undefined, model.params, onReceipt),
          price: async () => (await provider.imagePrice?.({ model: model.id, kind: "image", resolution: r.resolution, aspectRatio: r.shape, params: model.params }, references.length > 0)) ?? null,
        };
      })
    );
  }

  return {
    collect,
    /** Images are being made for this key right now. */
    isMaking: (key: string): boolean => [...waiting.values()].includes(key),
    /**
     * Make the images side by side, one outcome each. Throws when none was
     * ordered. `stop` ends the wait, and orders nothing more; what was ordered
     * still arrives.
     */
    async make(key: string, requests: ImageRequest[], wanted: string | undefined, stop: AbortSignal): Promise<MadeImage[]> {
      const provider = art.active();
      const stopped = new Promise<null>((resolve) => {
        if (stop.aborted) resolve(null);
        else stop.addEventListener("abort", () => resolve(null), { once: true });
      });
      const orders = await Promise.race([stopped, prepare(key, provider, requests, wanted)]);
      if (!orders || stop.aborted) throw new Error("the user pressed Stop.");
      const all = Promise.all(orders.map((o, i) => order(key, provider, requests[i], o, stop))).then((made) => {
        if (made.some((m) => "later" in m)) void collect(key);
        return made;
      });
      return (await Promise.race([stopped, all])) ?? requests.map(() => ({ later: true }));
    },
  };
}

export type ImageMaker = ReturnType<typeof createImageMaker>;
