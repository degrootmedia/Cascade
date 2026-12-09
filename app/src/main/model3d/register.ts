/**
 * 3D Suite (beta): main-process wiring. What the surface needs from the rest of the app comes in through
 * `Model3dHostDeps`; what it gives back is its IPC handlers and its hooks (reset the agent, busy, a production gone,
 * follow the MCP servers, stop).
 *
 * Each production has its own gallery (`<production>/3d/`, served by the production's own media host) and its own
 * chat (store.ts); one request runs at a time, for whichever production asked (session.ts). Tripo's sign-in and its
 * record of which file is which Tripo model (`tripo-models.json`) belong to the user's Tripo account: one for all.
 *
 * The 3D servers are the suite's own processes (servers.ts): the servers ticked "3D Suite" in Settings, started when it is
 * first used, apart from Chat's. "New chat" empties their scenes.
 *
 * It never reads or writes chats, production documents, Mograph videos or the node graph.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { shell } from "electron";
import type { ApprovalDecision, ApprovalRequest, Attachment } from "@core";
import { refTagMatches } from "../../shared/prompt-grammar.js";
import { MODEL3D_DIR, MODEL3D_MODES, MODEL3D_PICTURES, MODEL3D_WORKING_HERE, modelNameError, validPictures, type Model3dEvent, type Model3dMode, type Model3dModel, type Model3dTripo, type Model3dView } from "../../shared/model3d.js";
import type { ListRates } from "../../shared/usage.js";
import { referencePictureNamed, tagsIn, type TaggableRef } from "../reference-tags.js";
import { createModel3dServers } from "./servers.js";
import type { RefineSetupPrefill } from "../../shared/refine/types.js";
import { BUSY, createModel3dSession, type Model3dGallery, type Model3dRefineHold, type Model3dRefineHoldRequest, type Model3dRunRequest, type Model3dRunResult } from "./session.js";
import { MODEL_GONE, createModel3dStore, type Model3dStore } from "./store.js";
import { createTripoConnection } from "./tripo-connection.js";
import { texturingOf } from "./texturing.js";
import { savePreview } from "./preview.js";
import { createTripoTools } from "./tripo-tools.js";
import { requestWords, type TrackSuiteJob } from "../suite-jobs.js";

/** A tagged picture larger than this is named to the model (the Tripo tools still take it), not shown to it. */
const MAX_SHOWN_BYTES = 3_500_000;

type Handle = (channel: string, listener: (event: unknown, ...args: any[]) => unknown) => void;

export interface Model3dHostDeps {
  handle: Handle;
  on: Handle;
  /** Send to the app window (never throws). */
  send(channel: string, payload: unknown): void;
  /** `<userData>/model3d`: the chats, Tripo's sign-in and model record. */
  root: string;
  /** A production's name and folder, or null when it is gone: its gallery is `<folder>/3d`. */
  productions(productionId: string): { name: string; folder: string } | null;
  /** A Tripo job was started for a production: a row in its expenses. */
  tripoJob?(productionId: string, label: string): void;
  /** Enter a request in the production's Generations, until it ends (suite-jobs.ts). */
  track?: TrackSuiteJob;
  provider: Parameters<typeof createModel3dSession>[0]["provider"];
  modelHasVision(model: string): boolean;
  modelRates(model: string): ListRates | null;
  /**
   * `signal`: the asking request's Stop. Once it stops, this approval is denied and its card withdrawn (this one, no
   * other surface's), so a stopped request cannot act on it.
   */
  requestApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
  /** `<userData>/mcp.json`: the suite starts its own processes of the servers ticked "3D Suite" in it. */
  mcpConfigPath: string;
  /** The servers ticked "3D Suite" (Settings > MCP servers). */
  selectedServers(): readonly string[];
  /** Waited for before those servers start (never rejects): Cascade fetching the Forma it names (see servers.ts). */
  beforeServers?(): Promise<void>;
  /** The 3D skill's body for a mode (forma: the Forma skill; tripo: the Tripo skill), or null when the file is missing. */
  skill(mode?: Model3dMode): string | null;
  /** Forma or Tripo, as saved in the settings. */
  mode(): Model3dMode;
  setMode(mode: Model3dMode): void;
  /** Tripo Studio's MCP server and where its sign-in is kept; `url` and `openUrl` are for a stand-in. */
  tripo: { authDir: string; url?: string; openUrl?: (url: string) => void; callbackPort?: number };
  /** Add a file to a Mograph video's assets (Mograph Suite's own import: checked, packed, drawn with three.js). */
  addToMograph(projectId: string, abs: string): Promise<string>;
  /** The production a Mograph video belongs to, or null. */
  mographProduction?(projectId: string): string | null;
  /** A production's references, for the `@[Name]` tags of a message (none when the production is gone). */
  references?(productionId: string): TaggableRef[];
  /**
   * "Save as reference": a file of the production (`rel`, its model's picture) is copied in as a new reference, named
   * as asked (made unique), in the category asked. The production is saved and every window told. The name it got.
   */
  saveAsReference?(productionId: string, rel: string, opts: { name?: string; categoryId?: string }): { name: string };
  /** Move a file to the Recycle Bin (a model's Delete). */
  trash?(abs: string): Promise<void>;
  /** The suite's agent asks the page to open a refinement loop's setup, filled in (the loop's panel; never started here). */
  openRefineSetup?(setup: RefineSetupPrefill): void;
  missingKeyMessage(): string;
  log(line: string): void;
  /** Tripo signed in or out, connected, or failed: Settings → Accounts reads its line again. */
  tripoChanged?(): void;
}

/** Where a production's gallery is, inside its folder (shared with the page, which names the files to the production). */
export { MODEL3D_DIR };

const friendly = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return /abort/i.test(m) ? "Stopped." : `3D Suite ran into a problem: ${m}`;
};

/** What the 3D Suite gives the rest of the app. */
export interface Model3dHost {
  resetAgent(): void;
  assistantBusy(): boolean;
  serversChanged(): void;
  dispose(): void;
  /** A production was archived or deleted: its request stops, and its chat goes the same way (its folder is never touched). */
  productionRemoved(productionId: string, mode: "archive" | "delete"): void;
  /** Another surface asks 3D Suite for a model (a Mograph video's model3d_make). Never throws. */
  runFor(req: Model3dRunRequest): Promise<Model3dRunResult>;
  /**
   * A refinement loop takes the suite until it lets it go (main/refine/backends/forma.ts, blender.ts). Throws in words
   * when the suite is busy.
   */
  refineHold(req: Model3dRefineHoldRequest): Promise<Model3dRefineHold>;
  /** A production's gallery, newest first (empty when the production is gone). */
  models(productionId: string): Model3dModel[];
  /** A file of a production's gallery by its bare name, as an absolute path, or null. */
  fileInWork(productionId: string, name: string): string | null;
  /** The suite's toggle, and whether Tripo Studio is signed in (connected or about to be). */
  status(): { mode: Model3dMode; tripo: boolean };
  /**
   * Tripo's sign-in for Settings → Accounts: the same connection 3D Suite's button drives, so both show one state.
   * Sign-out is refused while the suite is working, as from the suite.
   */
  tripoAccount: {
    state(): Model3dTripo;
    signIn(opts?: { promptLogin?: boolean }): Promise<void>;
    cancelSignIn(): void;
    signOut(): Promise<void>;
  };
}

export function registerModel3d(deps: Model3dHostDeps): Model3dHost {
  const emit = (event: Model3dEvent): void => deps.send("model3d:event", event);
  /** Each production's gallery, made when first used (again if its folder moved). */
  const galleries = new Map<string, { folder: string; store: Model3dStore }>();
  const isId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9]{1,24}-[a-z0-9]{1,24}$/.test(id);
  function gallery(productionId: string): Model3dGallery {
    const prod = isId(productionId) ? deps.productions(productionId) : null;
    if (!prod) throw new Error("This production is gone, so its 3D Suite cannot be used.");
    let g = galleries.get(productionId);
    if (!g || g.folder !== prod.folder) {
      g = {
        folder: prod.folder,
        store: createModel3dStore({ doc: path.join(deps.root, `${productionId}.json`), work: path.join(prod.folder, MODEL3D_DIR), scratch: path.join(deps.root, productionId) }),
      };
      galleries.set(productionId, g);
    }
    return { productionId, name: prod.name, store: g.store };
  }
  const tripo = createTripoConnection({
    authDir: deps.tripo.authDir,
    ...(deps.tripo.url ? { url: deps.tripo.url } : {}),
    ...(deps.tripo.openUrl ? { openUrl: deps.tripo.openUrl } : {}),
    ...(deps.tripo.callbackPort ? { callbackPort: deps.tripo.callbackPort } : {}),
    // Connected, signed in or out: the agent's tools change with it (a running request ends on the tools it has).
    changed: () => {
      session.reset();
      emit({ type: "tripo", tripo: tripo.state() });
      deps.tripoChanged?.();
    },
    log: deps.log,
  });
  const servers = createModel3dServers({
    configPath: deps.mcpConfigPath,
    selected: deps.selectedServers,
    // Started again or stopped: empty scenes, and the agent's tools of before are gone (a running request ends on them).
    reset: () => {
      session.reset();
      session.forgetScenes();
    },
    changed: () => emit({ type: "servers", servers: servers.servers() }),
    before: deps.beforeServers,
    log: deps.log,
  });
  /**
   * The production references a message tags, for the agent: a picture (a video reference's still) is shown to a
   * seeing model and named for the Tripo tools, which read it where it is (nothing is copied). A style reference, an
   * audio reference and one without a picture stay names. In Forma mode a picture is what Forma builds after: its name
   * is for a texture later (2026-12-08: "A Tripo tool takes it" sent a Forma-mode request to Tripo).
   */
  function tagged(productionId: string, text: string, vision: boolean, mode: Model3dMode): { note: string; pictures: Attachment[] } {
    if (!refTagMatches(text).length) return { note: "", pictures: [] };
    const lines: string[] = [];
    const pictures: Attachment[] = [];
    for (const { tag, ref } of tagsIn(text, deps.references?.(productionId) ?? [])) {
      if (!ref) {
        lines.push(`${tag} is not one of this production's references.`);
        continue;
      }
      const named = ref.name.toLowerCase() === tag.slice(2, -1).toLowerCase() ? "" : ` (the production's "${ref.name}")`;
      if (ref.styleTagged) {
        lines.push(`${tag}${named} is a style reference: follow its look.`);
        continue;
      }
      if (ref.kind === "audio") {
        lines.push(`${tag}${named} is an audio reference. 3D Suite can't use audio, so it is only a name here.`);
        continue;
      }
      const file = ref.picture;
      const mime = file ? MODEL3D_PICTURES[path.extname(file).slice(1).toLowerCase()] : undefined;
      if (!file || !mime) {
        lines.push(`${tag}${named} has no picture the 3D tools can use (PNG, JPEG or WebP), so it is only a name here.`);
        continue;
      }
      let shown = false;
      if (vision) {
        try {
          const bytes = fs.readFileSync(file);
          if (bytes.length <= MAX_SHOWN_BYTES) {
            pictures.push({ dataUrl: `data:${mime};base64,${bytes.toString("base64")}`, name: path.basename(file), mime });
            shown = true;
          }
        } catch (e) {
          deps.log(`[model3d] could not read a tagged picture: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const what = ref.kind === "video" ? "the still picture of a video reference" : "a picture";
      const use =
        mode === "tripo"
          ? `A Tripo tool takes it by the name "${path.basename(file)}".`
          : `Build the shape with Forma after it${shown ? "" : " (you cannot see it, so go by its name and the message)"}; when the user asks for a texture, Tripo's texturing can take it by the name "${path.basename(file)}".`;
      lines.push(`${tag}${named} is ${what} of the production's references${shown ? ", attached to this message" : ""}. ${use}`);
    }
    return { note: `The production references this message tags:\n${lines.map((l) => `- ${l}`).join("\n")}`, pictures };
  }

  const session = createModel3dSession({
    gallery,
    tagged,
    referencePicture: (productionId, name) => referencePictureNamed(deps.references?.(productionId) ?? [], name),
    ...(deps.tripoJob ? { tripoJob: deps.tripoJob } : {}),
    provider: deps.provider,
    modelHasVision: deps.modelHasVision,
    modelRates: deps.modelRates,
    requestApproval: deps.requestApproval,
    // Inside 3D Suite "On demand" does not apply: the suite exists for these tools.
    mcpTools: () => ({ tools: servers.tools(), lazy: {} }),
    // A run for Mograph Suite builds on an empty scene of its own, as "New chat" empties the suite's.
    resetScenes: () => servers.resetScenes(),
    // Tripo mode never starts the Forma servers; Tripo connects only when signed in (never a browser).
    ready: async (mode) => {
      if (mode === "tripo") await tripo.ensure();
      else await Promise.all([servers.ready(), tripo.ensure()]);
    },
    mode: deps.mode,
    // Which file is which Tripo model is the account's, kept once for every production.
    tripoTools: (ctx) => (tripo.state().state === "connected" ? createTripoTools({ conn: tripo, ...ctx, modelRecord: path.join(deps.root, "tripo-models.json"), log: deps.log }) : {}),
    skill: deps.skill,
    emit,
    ...(deps.openRefineSetup ? { openRefineSetup: deps.openRefineSetup } : {}),
    missingKeyMessage: deps.missingKeyMessage,
    friendlyError: friendly,
    log: deps.log,
  });

  /** A production's suite as its page shows it. The gallery is served by the production's own media host. */
  const view = (productionId: string): Model3dView => {
    const g = gallery(productionId);
    const s = g.store.load();
    return {
      display: s.display,
      costs: s.costs,
      busy: session.isBusy(),
      work: g.store.workDir(),
      mediaBase: `cascade-media://${productionId}/${MODEL3D_DIR}/`,
      models: g.store.models(),
      servers: servers.servers(),
      mode: deps.mode(),
      tripo: tripo.state(),
      external: session.external(),
      owner: session.owner(),
    };
  };
  const productionArg = (v: unknown): string => {
    if (!isId(v)) throw new Error("Which production's 3D Suite?");
    return v;
  };

  deps.handle("model3d:open", (_e, productionId: unknown) => {
    // The suite is in use: start its servers and connect Tripo if signed in (in the background; the page hears when
    // they are up). Neither opens a browser.
    void servers.ready();
    void tripo.ensure();
    return view(productionArg(productionId));
  });
  deps.handle("model3d:setMode", (_e, productionId: unknown, mode: unknown) => {
    const id = productionArg(productionId);
    if (!(MODEL3D_MODES as readonly unknown[]).includes(mode)) return view(id);
    if (mode !== deps.mode()) {
      deps.setMode(mode as Model3dMode);
      // The next message is built for the new mode (its instructions and tools); a running request finishes as it is.
      session.reset();
    }
    return view(id);
  });
  deps.handle("model3d:tripoSignIn", async () => {
    try {
      await tripo.signIn();
    } catch {
      /* the state says why */
    }
    return tripo.state();
  });
  deps.on("model3d:tripoCancelSignIn", () => tripo.cancelSignIn());
  deps.handle("model3d:tripoSignOut", async () => {
    if (session.isBusy()) throw new Error(BUSY);
    await tripo.signOut();
    return tripo.state();
  });
  deps.handle("model3d:toMograph", async (_e, productionId: unknown, projectId: unknown, name: unknown) => {
    const id = productionArg(productionId);
    const abs = gallery(id).store.fileInWork(typeof name === "string" ? name : "");
    if (typeof projectId !== "string" || !projectId) return { ok: false, error: "Pick a Mograph video." };
    // Only a video of the same production: its files stay in one production's folder.
    if (deps.mographProduction && deps.mographProduction(projectId) !== id) return { ok: false, error: "That video belongs to another production." };
    if (!abs || !/\.(glb|gltf)$/i.test(abs)) return { ok: false, error: "Only a .glb or .gltf model of the gallery can be added to a Mograph video." };
    try {
      return { ok: true, rel: await deps.addToMograph(projectId, abs) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  deps.handle("model3d:send", (_e, productionId: unknown, text: unknown, attachments?: unknown) => {
    const id = productionArg(productionId);
    const pictures = validPictures(attachments);
    if (typeof text !== "string" || !pictures || (!text.trim() && !pictures.length)) return false;
    if (session.isBusy()) return false;
    gallery(id); // a production that is gone fails here, before anything starts
    // The request runs on; its progress and result arrive as events.
    const words = text.trim() || "Use the attached pictures as reference.";
    const job = deps.track?.({ productionId: id, kind: "model3d", label: requestWords(words), model: deps.provider().model, stop: () => session.stop() });
    void session.send(id, words, pictures).then(
      (end) => job?.end(end),
      (err) => {
        const message = err instanceof Error ? err.message : String(err);
        job?.end({ error: message });
        deps.log(`[model3d] send failed: ${message}`);
      }
    );
    return true;
  });
  // The running request's Stop (any production's suite may stop it: one request runs at a time, for every production).
  // Its approval card goes with it: each request asks with its own Stop signal.
  const stop = (): void => session.stop();
  deps.on("model3d:stop", stop);
  deps.handle("model3d:clear", async (_e, productionId: unknown) => {
    const id = productionArg(productionId);
    session.clear(id);
    // A new chat starts on an empty scene, when the scene is this production's (or nobody's). The scenes are the
    // suite's own, so nothing of Chat's is touched; a scene that could not be emptied keeps its script.
    const sceneOf = session.sceneOf();
    if (sceneOf === null || sceneOf === id) session.forgetScenes(await servers.resetScenes());
    return view(id);
  });
  deps.handle("model3d:reveal", (_e, productionId: unknown, name: unknown) => {
    const abs = gallery(productionArg(productionId)).store.fileInWork(typeof name === "string" ? name : "");
    if (!abs) return false;
    shell.showItemInFolder(abs);
    return true;
  });
  /** Rename and Delete wait for a request of this production (it may be writing the model's files). */
  const notWorkingIn = (id: string): void => {
    if (session.isBusy() && session.owner()?.productionId === id) throw new Error(MODEL3D_WORKING_HERE);
  };
  deps.handle("model3d:rename", (_e, productionId: unknown, stem: unknown, name: unknown) => {
    const id = productionArg(productionId);
    notWorkingIn(id);
    const models = gallery(id).store.rename(String(stem), String(name));
    emit({ type: "models", productionId: id, models });
    return models;
  });
  deps.handle("model3d:delete", async (_e, productionId: unknown, stem: unknown) => {
    const id = productionArg(productionId);
    notWorkingIn(id);
    const trash = deps.trash ?? (async (abs: string) => shell.trashItem(abs));
    try {
      const models = await gallery(id).store.remove(String(stem), trash);
      emit({ type: "models", productionId: id, models });
      return models;
    } catch (e) {
      // Some files may have gone: the gallery shows what is left.
      emit({ type: "models", productionId: id, models: gallery(id).store.models() });
      throw e;
    }
  });
  deps.handle("model3d:saveAsReference", (_e, productionId: unknown, stem: unknown, name: unknown, categoryId: unknown) => {
    const id = productionArg(productionId);
    const model = gallery(id).store.models().find((m) => m.stem === stem);
    if (!model) throw new Error(MODEL_GONE);
    if (!model.preview) throw new Error("This model has no picture yet, so it can't be a reference.");
    if (!deps.saveAsReference) throw new Error("References can't be saved from here.");
    return deps.saveAsReference(id, `${MODEL3D_DIR}/${model.preview}`, {
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof categoryId === "string" && categoryId ? { categoryId } : {}),
    });
  });
  deps.handle("model3d:openFolder", async (_e, productionId: unknown) => !(await shell.openPath(gallery(productionArg(productionId)).store.workDir())));
  deps.handle("model3d:models", (_e, productionId: unknown) => gallery(productionArg(productionId)).store.models());
  const stemArg = (v: unknown): string => {
    const stem = typeof v === "string" ? v : "";
    const bad = modelNameError(stem);
    if (bad) throw new Error(bad);
    return stem;
  };
  deps.handle("model3d:texturing", (_e, productionId: unknown, stem: unknown) => texturingOf(gallery(productionArg(productionId)).store.workDir(), stemArg(stem)));
  deps.handle("model3d:asked", (_e, productionId: unknown, stem: unknown) => session.asked(productionArg(productionId), stemArg(stem)));
  // Local and free, a few seconds: the suite's bar shows it (with Stop), not Generations.
  deps.handle("model3d:addUvs", (_e, productionId: unknown, stem: unknown) => session.addUvs(productionArg(productionId), stemArg(stem)));
  // A picture the page drew again from the model's file (it showed the model from before an edit). Not while a request
  // of this production may be writing the model's files.
  deps.handle("model3d:savePreview", (_e, productionId: unknown, stem: unknown, bytes: unknown, format: unknown, modelMtimeMs: unknown) => {
    const id = productionArg(productionId);
    notWorkingIn(id);
    const g = gallery(id);
    savePreview(g.store.workDir(), g.store.models(), stemArg(stem), bytes, format, modelMtimeMs);
    const models = g.store.models();
    emit({ type: "models", productionId: id, models });
    return models;
  });

  return {
    resetAgent: () => session.reset(),
    // The window is closing: a running request stops instead of spending on without anyone to approve or see it, and
    // the suite's servers stop (they start again when the suite is next used).
    dispose: () => {
      if (session.isBusy()) stop();
      void servers.shutdown();
      void tripo.close();
    },
    assistantBusy: () => session.isBusy(),
    runFor: (req) => session.runFor(req),
    refineHold: (req) => session.refineHold(req),
    models: (productionId) => {
      try {
        return gallery(productionId).store.models();
      } catch {
        return [];
      }
    },
    fileInWork: (productionId, name) => {
      try {
        return gallery(productionId).store.fileInWork(name);
      } catch {
        return null;
      }
    },
    productionRemoved: (productionId, mode) => {
      if (session.owner()?.productionId === productionId) stop();
      galleries.delete(productionId);
      // The chat goes the way of the production (app data only; core's pictures for it go too on a delete).
      const doc = path.join(deps.root, `${productionId}.json`);
      try {
        if (mode === "archive") {
          if (fs.existsSync(doc)) {
            fs.mkdirSync(path.join(deps.root, "archive"), { recursive: true });
            fs.renameSync(doc, path.join(deps.root, "archive", `${productionId}.json`));
          }
        } else {
          fs.rmSync(doc, { force: true });
          fs.rmSync(path.join(deps.root, productionId), { recursive: true, force: true });
        }
      } catch (e) {
        deps.log(`[model3d] could not ${mode} the 3D chat of ${productionId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    status: () => ({ mode: deps.mode(), tripo: ["signed-in", "connecting", "connected"].includes(tripo.state().state) }),
    tripoAccount: {
      state: () => tripo.state(),
      signIn: (opts) => tripo.signIn(opts),
      cancelSignIn: () => tripo.cancelSignIn(),
      signOut: async () => {
        if (session.isBusy()) throw new Error(BUSY);
        await tripo.signOut();
      },
    },
    // The MCP servers file was saved or reloaded, or a "3D Suite" switch changed. The suite's servers start again only if a
    // ticked server's entry or the ticks changed (then `reset` above runs); Chat's reloads never restart them.
    serversChanged: () => {
      void servers.sync();
      emit({ type: "servers", servers: servers.servers() });
    },
  };
}
