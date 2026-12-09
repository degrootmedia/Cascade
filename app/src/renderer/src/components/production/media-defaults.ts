/**
 * What a generation dropdown starts on when its node, shot or production has
 * no pick of its own:
 *
 *  1. the default set in Settings → Default Models for the provider in use
 *     (per row; see shared/default-models.ts), when that provider lists it;
 *  2. else the dropdown's remembered last choice (Settings-backed, global per
 *     context — see MediaDefaultCtx in shared/ipc.ts).
 *
 * Some contexts persist per shot or per node instead (`graphVideo*` on the
 * shot, `model`/`resolution` on each `GraphEditNode`) — there this module only
 * supplies the *fallback* seed for shots/nodes that never picked, and their
 * controls never write back here, so a change in one shot cannot propagate
 * globally.
 *
 * Every other model dropdown seeds from here (validated against the current
 * list) and writes its last choice back on change.
 */
import type { CascadeApi, MediaDefaultChoice, MediaDefaultCtx } from "../../../../shared/ipc.js";
import type { DefaultModelPicks, DefaultModelRow } from "../../../../shared/default-models.js";

let cache: Partial<Record<MediaDefaultCtx, MediaDefaultChoice>> = {};
/** Settings → Default Models for the provider in use: row → the model its
 *  pickers start on. Main has already checked each against the provider's list. */
let defaults: DefaultModelPicks = {};
let primed = false;
let listening = false;
let defaultsRun = 0;

type Api = Pick<CascadeApi, "getMediaDefaults" | "setMediaDefault"> & Partial<Pick<CascadeApi, "getDefaultMediaModels" | "onModelsChanged">>;

/** The IPC surface, when it exists (test harnesses stub a subset — the
 *  helpers degrade to cache-only instead of throwing). */
function cascade(): Api | null {
  const c = (globalThis as { cascade?: unknown }).cascade as Api | undefined;
  return c && typeof c.getMediaDefaults === "function" ? c : null;
}

/** Read the defaults for the provider in use. A read that a later one has
 *  overtaken is dropped. */
function readDefaults(c: Api): Promise<void> {
  if (typeof c.getDefaultMediaModels !== "function") return Promise.resolve();
  const run = ++defaultsRun;
  return c
    .getDefaultMediaModels()
    .then((view) => {
      if (run === defaultsRun) defaults = view?.effective ?? {};
    })
    .catch(() => {});
}

/** Read the defaults again when they, the provider in use or its model list
 *  change. On a provider switch the old provider's defaults go at once: its
 *  model ids are not the new provider's. */
function listen(c: Api): void {
  if (listening) return;
  listening = true;
  const w = (globalThis as { window?: { addEventListener?: (type: string, cb: () => void) => void } }).window;
  if (w && typeof w.addEventListener === "function") {
    w.addEventListener("cascade:media-provider-changed", () => {
      defaults = {};
      void readDefaults(c);
    });
  }
  // Main's broadcast: a default was changed in Settings, the team's settings
  // changed, or the model list did. The only signal a detached canvas gets.
  if (typeof c.onModelsChanged === "function") c.onModelsChanged(() => void readDefaults(c));
}

/** Warm the cache from settings. Idempotent; safe to call on every mount and
 *  provider switch. Resolves once the cache is populated. */
export function primeMediaDefaults(): Promise<void> {
  const c = cascade();
  if (!c) {
    primed = true;
    return Promise.resolve();
  }
  listen(c);
  const lastUsed = c
    .getMediaDefaults()
    .then((d) => {
      cache = d ?? {};
    })
    .catch(() => {});
  return Promise.all([lastUsed, readDefaults(c)]).then(() => {
    primed = true;
  });
}

/** What a dropdown starts on (sync cache read; the workspace primes on mount,
 *  so this is populated by the time any dropdown the user can open renders):
 *  the remembered last choice, with the model of Settings → Default Models in
 *  its place when the row has one. */
export function getMediaDefault(ctx: DefaultModelRow): MediaDefaultChoice | undefined {
  if (!primed) void primeMediaDefaults();
  const last = ctx === "editvideo" ? undefined : cache[ctx];
  const model = defaults[ctx];
  return model ? { ...last, model } : last;
}

/** Record a dropdown's new choice: optimistic cache update (so the next
 *  dropdown instance seeds from it immediately) + fire-and-forget persist. */
export function rememberMediaDefault(ctx: MediaDefaultCtx, patch: MediaDefaultChoice): void {
  cache = { ...cache, [ctx]: { ...cache[ctx], ...patch } };
  const c = cascade();
  if (c) void c.setMediaDefault(ctx, patch).catch(() => {});
}

/** The model a dropdown starts on, checked against its list: the default of
 *  Settings → Default Models, else the last model used, else the caller's
 *  fallback (the dropdown's own validity handling takes it from there). */
export function rememberedModel(ctx: DefaultModelRow, ids: string[], fallback = ""): string {
  if (!primed) void primeMediaDefaults();
  const wanted = [defaults[ctx], ctx === "editvideo" ? undefined : cache[ctx]?.model];
  return wanted.find((m): m is string => !!m && ids.includes(m)) ?? fallback;
}
