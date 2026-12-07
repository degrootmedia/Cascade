/**
 * Images for a Mograph video, made by whichever art generator is active in
 * Cascade (OpenArt or Higgsfield). Images only: nothing here reaches a vendor's
 * video generation.
 *
 * Every image is paid for, so none may be lost. The vendor's receipt is saved in
 * the project the moment the job is submitted. If the wait runs out, or Cascade
 * is closed meanwhile, `collect` exchanges it for the finished image later,
 * without paying again.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { isImageModel, modelOnSurface, type LedgerGenMeta, type MediaProviderId, type OpenArtModelChoice, type PendingImageGen, type Production } from "../../shared/ipc.js";
import type { MediaProvider } from "../providers/types.js";
import { GenerationFailedError } from "../providers/job-outcome.js";
import { imageExtFor } from "../suite.js";
import * as store from "./store.js";
import type { ImageRequest, MadeImage } from "./tools.js";

export interface ArtHost {
  /** The generator the user has selected, right now. */
  active(): MediaProvider;
  byId(id: MediaProviderId): MediaProvider;
  /** The active generator's models, as Cascade's own menus list them (the user's order, hidden ones left out). */
  models(): Promise<OpenArtModelChoice[]>;
  /** The models the user last chose for images, the most relevant first. */
  lastUsed(): string[];
  /** Write an image collected later into the expenses ledger (one made directly is recorded by its provider). */
  bill(meta: LedgerGenMeta): void;
}

/** An image that was submitted and is not in the assets yet. */
export interface ImageJob {
  id: string;
  provider: MediaProviderId;
  name: string;
  receipt: PendingImageGen;
  /** Already in the expenses ledger. */
  billed?: boolean;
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
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a finished image waits for its price. */
const PRICE_MS = 5000;

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The providers generate for a production: the video's own. Its id puts the images in that production's expenses and
 * its name in the vendor's project of that name, as the production's other images (the rest of the document is empty).
 */
function asProduction(projectId: string): Production {
  const prod = store.productionFor(projectId);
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

export function createImageMaker(art: ArtHost, on: { landed(projectId: string): void; log(line: string): void }, retryMs = RETRY_MS) {
  /** Jobs a request is still waiting for, with their project; `collect` leaves those alone. */
  const waiting = new Map<string, string>();
  const collecting = new Set<string>();

  function setJob(projectId: string, id: string, job: ImageJob | null): void {
    const p = store.loadProject(projectId);
    p.imageJobs = [...p.imageJobs.filter((j) => j.id !== id), ...(job ? [job] : [])];
    store.saveProject(p);
  }

  /** The finished image becomes an asset, and its receipt is spent. */
  function land(projectId: string, jobId: string, name: string, prompt: string, image: Buffer): string {
    store.loadProject(projectId); // deleted meanwhile: fail here, instead of making its folder again
    const rel = store.writeAsset(projectId, `${name}.${imageExtFor(image)}`, image, { prompt });
    setJob(projectId, jobId, null);
    on.landed(projectId);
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

  function reference(projectId: string, rel: string): { name: string; dataUrl: string } {
    const abs = store.assetAbs(projectId, rel);
    const type = /\.(png|jpe?g|webp)$/i.exec(rel)?.[1].toLowerCase().replace("jpg", "jpeg");
    if (!abs || !type) throw new Error(`"${rel}" cannot be a reference: use a PNG, JPEG or WebP image from the assets.`);
    return { name: rel, dataUrl: `data:image/${type};base64,${fs.readFileSync(abs).toString("base64")}` };
  }

  /** Submit one image and wait for it. */
  async function makeOne(projectId: string, provider: MediaProvider, r: ImageRequest, submit: Submit): Promise<MadeImage> {
    const id = randomUUID();
    const sent = { job: null as ImageJob | null, finished: false };
    waiting.set(id, projectId);
    try {
      const image = await submit((receipt) => {
        // The provider takes a receipt back when the job has ended, or seems to have. It is kept until the picture is saved, or really lost.
        if (!receipt) return;
        sent.job = { id, provider: provider.id, name: r.name, receipt };
        setJob(projectId, id, sent.job);
      });
      sent.finished = true;
      return { rel: land(projectId, id, r.name, r.prompt, image) };
    } catch (e) {
      on.log(`mograph image "${r.name}": ${reason(e)}`);
      // A lost connection looks like a failed job from here, so the generator is asked which it was.
      return sent.job ? await fetchJob(projectId, { ...sent.job, billed: sent.finished }) : { error: reason(e) };
    } finally {
      waiting.delete(id);
    }
  }

  /** Exchange a receipt for its picture. */
  async function fetchJob(projectId: string, job: ImageJob): Promise<MadeImage> {
    const provider = art.byId(job.provider);
    let image: Buffer | null;
    try {
      image = await provider.recheckPendingImage(job.receipt);
    } catch (e) {
      // Only the generator's own "failed" ends the job. A lost connection or a download that did not finish leaves a
      // picture that may be made and paid for: keep the receipt and ask again (`collect` gives up after KEPT_MS).
      if (!(e instanceof GenerationFailedError)) {
        on.log(`mograph image "${job.name}": ${reason(e)}; asking again later`);
        return { later: true };
      }
      on.log(`mograph image "${job.name}" was not made: ${reason(e)}`);
      setJob(projectId, job.id, null);
      return { error: reason(e) };
    }
    if (!image) return { later: true };
    let rel: string;
    try {
      rel = land(projectId, job.id, job.name, job.receipt.prompt, image);
    } catch (e) {
      on.log(`mograph image "${job.name}" could not be saved: ${reason(e)}`);
      setJob(projectId, job.id, job);
      return { later: true };
    }
    if (!job.billed) await bill(projectId, provider, job.receipt).catch((e) => on.log(`mograph image "${job.name}" is not in the expenses: ${reason(e)}`));
    return { rel };
  }

  /** Into the expenses of the video's production (one that is gone has none). */
  async function bill(projectId: string, provider: MediaProvider, { model, resolution = "", aspectRatio, quality, params }: PendingImageGen): Promise<void> {
    const productionId = store.productionFor(projectId)?.id;
    if (!productionId) throw new Error("its production is gone");
    const credits = await provider.getGenerationCost?.({ model, kind: "image", resolution, aspectRatio, quality, params }).catch(() => null);
    art.bill({ kind: "image", model, resolution, aspectRatio, params, credits: credits ?? undefined, at: Date.now(), productionId });
  }

  /** Fetch what was still being made when its request ended. Keeps asking, ever less often, until nothing is owed. */
  async function collect(projectId: string): Promise<void> {
    if (collecting.has(projectId)) return;
    collecting.add(projectId);
    try {
      for (let round = 1; ; round++) {
        const jobs = store.loadProject(projectId).imageJobs;
        if (!jobs.length) return;
        for (const job of jobs.filter((j) => !waiting.has(j.id))) {
          const got = await fetchJob(projectId, job);
          if ("later" in got && Date.now() - Date.parse(job.receipt.at) > KEPT_MS) setJob(projectId, job.id, null);
        }
        await new Promise((r) => setTimeout(r, retryMs * Math.min(round, 10)));
      }
    } catch (e) {
      on.log(`mograph images are no longer collected: ${reason(e)}`); // the project was deleted
    } finally {
      collecting.delete(projectId);
    }
  }

  /** Order one image and ask for its price meanwhile: the price never holds up the order. */
  async function order(projectId: string, provider: MediaProvider, r: ImageRequest, { submit, price }: Order): Promise<MadeImage> {
    const asked = price();
    const made = await makeOne(projectId, provider, r, submit);
    if ("error" in made) return made;
    const credits = await Promise.race([asked, new Promise<null>((done) => setTimeout(done, PRICE_MS, null))]);
    return credits === null ? made : { ...made, credits };
  }

  /** Everything that can fail before an image is ordered, and paid for. */
  async function prepare(projectId: string, provider: MediaProvider, requests: ImageRequest[], wanted?: string): Promise<Order[]> {
    const models = provider.isAvailable() ? (await art.models()).filter((m) => isImageModel(m) && modelOnSurface(m, "image:generate")) : [];
    if (!models.length) throw new Error(`${provider.displayName} is not connected, or it listed no image models.`);
    return Promise.all(
      requests.map(async (r): Promise<Order> => {
        const model = await choose(provider, models, wanted, r.transparent);
        const references = r.references.map((rel) => reference(projectId, rel));
        const generate = provider.imageGenFn(asProduction(projectId), model.id, r.resolution, on.log, r.shape);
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
    /** Images are being made for this project right now. */
    isMaking: (projectId: string): boolean => [...waiting.values()].includes(projectId),
    /**
     * Make the images side by side, one outcome each. Throws when none was
     * ordered. `stop` ends the wait, and orders nothing more; what was ordered
     * still arrives.
     */
    async make(projectId: string, requests: ImageRequest[], wanted: string | undefined, stop: AbortSignal): Promise<MadeImage[]> {
      const provider = art.active();
      const stopped = new Promise<null>((resolve) => {
        if (stop.aborted) resolve(null);
        else stop.addEventListener("abort", () => resolve(null), { once: true });
      });
      const orders = await Promise.race([stopped, prepare(projectId, provider, requests, wanted)]);
      if (!orders || stop.aborted) throw new Error("the user pressed Stop.");
      const all = Promise.all(orders.map((o, i) => order(projectId, provider, requests[i], o))).then((made) => {
        if (made.some((m) => "later" in m)) void collect(projectId);
        return made;
      });
      return (await Promise.race([stopped, all])) ?? requests.map(() => ({ later: true }));
    },
  };
}
