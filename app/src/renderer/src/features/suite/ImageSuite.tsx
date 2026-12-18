/**
 * Image Generation & Editing Suite — the Production Assistant's dedicated
 * generate/edit workspace, rendered in place of the step content (like the
 * Expenses panel).
 *
 * It shows one production's suite session (persisted per project under
 * userData/suites/<prodId>.json) and wires the three panes:
 * history rail | canvas (+compare) | prompt panel. Every submit rides the
 * vendor-blind `suite:generate` IPC.
 *
 * Who keeps what: the page keeps what is being composed (the draft) and which entry is open, and saves only those.
 * History (the entries) is main's: the page reads it when it opens and is told of every change (`suite:changed`),
 * so a job sent before the page was closed and opened again, or before Cascade was, still shows up here when it
 * ends. (The page used to save its own copy of the entries, which wiped every one it had not been told of.)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CliModelSchema,
  JobRecord,
  OpenArtModelChoice,
  Production,
  SuiteSeed,
} from "../../../../shared/ipc.js";
import {
  draftFromSuiteEntry,
  emptySuiteSession,
  newSuiteEntryId,
  normalizeSuiteSession,
  type SuiteGenerateRequest,
  type SuiteSession,
} from "../../../../shared/ipc.js";
import { allPromptRefs } from "../../components/production/references.js";
import { cascadeMedia } from "../../components/production/animatic.js";
import { primeModelParamDefaults, seedModelOptionValues } from "../../components/production/model-param-defaults.js";
import { pruneModelOptionValues } from "../../components/ModelOptionsForm.js";
import { useGenerationCost } from "../../components/production/generation-cost.js";
import { SuiteHistoryRail } from "./SuiteHistoryRail.js";
import { confirmDestructive } from "../../components/ConfirmDialog.js";
import { askReferenceSave } from "../../components/NamePromptDialog.js";
import { referenceCategoryCreator } from "../../components/reference-category-create.js";
import { collisionFreeRefName } from "../../../../shared/ref-names.js";
import { SuiteCanvas } from "./SuiteCanvas.js";
import { SuitePromptPanel } from "./SuitePromptPanel.js";
import { resolveSuiteCompare, seedSourceFrame } from "./suite-compare.js";
import { resolveSuiteModel, resolveSuiteSurfacePool, suiteCostRequest, suiteModeRow } from "./suite-models.js";
import { imageSuiteJobs, suiteEntryStates, suiteRetryRequest } from "./suite-queue.js";
import { getMediaDefault } from "../../components/production/media-defaults.js";
import { applySuiteSeed, openImageSuite } from "./suite-handoff.js";
import { reconcileSuiteDraftStyle, stripSuiteStyle, suiteDraftForMode } from "./suite-style.js";
import { genQueue, genKeys, useGenStatus } from "../../components/production/gen-queue.js";
import { ShotPicker, pickableShots } from "../../components/production/ShotPicker.js";
import { MographVideoPicker } from "../../components/production/MographVideoPicker.js";
import { exampleRefNames } from "../../components/production/reference-examples.js";
import type { ResultActionSpec } from "../../components/production/ResultActions.js";
import type { SuiteEntry } from "./suite-types.js";
import type { MographMeta } from "../../../../shared/mograph/types.js";

/** Debounce before persisting the session document to disk. */
const SAVE_DEBOUNCE_MS = 400;

/** Why no image can be a shot's frame yet, or null. */
const NO_SHOTS = "This production has no shots yet: they come from the script.";

/** An error's words alone: Electron puts "Error invoking remote method '…':" and the error's class name in front of
 *  what main said (as `errorWords` in sequence-graph.tsx). */
const errorWords = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "");

/** An image's prompt, short enough for a status line. */
function shortPrompt(prompt: string): string {
  const t = prompt.trim().replace(/\s+/g, " ");
  return t.length > 48 ? `${t.slice(0, 47).trimEnd()}…` : t;
}

export function ImageSuite({
  prod,
  onProdChange,
  models,
  providerName,
  providerAvailable,
  upscaleUnavailable = false,
  modelsLoading = false,
  onRefreshModels,
  seed,
  onSeedConsumed,
  jobs,
}: {
  /** The queue's jobs (main's job ledger): which of History's entries are being made or waiting, and the jobs that
   *  have no entry yet. Without it History shows the entries alone. */
  jobs?: JobRecord[];
  prod: Production;
  /** Adopt a production changed by an export (a new reference). */
  onProdChange: (p: Production) => void;
  models: OpenArtModelChoice[];
  providerName: string;
  providerAvailable: boolean;
  /** The provider's models are being loaded again (the suite reloads them each time it opens). */
  modelsLoading?: boolean;
  /** Run the provider's model discovery again, then reload (the empty state's Refresh). */
  onRefreshModels?: () => void;
  /** The active provider has no upscale path (OpenArt MCP) — Upscale mode is
   *  disabled with an explanatory hint. */
  upscaleUnavailable?: boolean;
  /** A one-shot "Open in Suite" handoff; consumed via onSeedConsumed. */
  seed: SuiteSeed | null;
  onSeedConsumed: () => void;
}) {
  const prodId = prod.meta.id;
  const [session, setSession] = useState<SuiteSession>(() => emptySuiteSession());
  const [schema, setSchema] = useState<CliModelSchema | null>(null);
  /** Upscale-capable model ids (provider probe ∪ `image:upscale` assignments). */
  const [upscaleModelIds, setUpscaleModelIds] = useState<string[]>([]);
  const gen = useGenStatus(genKeys.suite(prodId));
  const busy = gen.running;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  /** The image whose "Use as frame for shot…" picker is open. */
  const [framing, setFraming] = useState<SuiteEntry | null>(null);
  /** The image whose "Add to Mograph video…" picker is open. */
  const [toVideo, setToVideo] = useState<SuiteEntry | null>(null);
  /** What the canvas's last action did, shown under its toolbar until another image is shown. */
  const [canvasStatus, setCanvasStatus] = useState<string | null>(null);
  /** True once the on-disk session for the current production has loaded —
   *  persistence stays off until then so a handoff can't clobber stored
   *  entries with the pre-load draft. */
  const [loaded, setLoaded] = useState(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  /** A handoff seed waiting to be merged into the freshly-loaded session. */
  const seedRef = useRef<SuiteSeed | null>(null);
  const lastSeedRef = useRef<SuiteSeed | null>(null);
  const prodIdRef = useRef(prodId);
  prodIdRef.current = prodId;
  const loadedRef = useRef(false);
  loadedRef.current = loaded;
  /** The user changed the draft since it was last sent or taken from an entry: a job that ends must not replace
   *  what they are composing (the next prompt, or the settings the button's price is for). */
  const dirtyRef = useRef(false);
  /** Entry ids of the requests this page has sent and not heard back about. */
  const sendingRef = useRef(new Set<string>());

  // Flush the pending debounced save when the suite closes, so switching away
  // right after an edit never loses it. Only the draft and the selection go: History is main's.
  useEffect(() => () => {
    if (prodIdRef.current && loadedRef.current) {
      const { draft, selectedId } = sessionRef.current;
      void window.cascade.saveSuiteSession(prodIdRef.current, { draft, selectedId }).catch(() => {});
    }
  }, []);

  // Prime the per-model param-default cache once.
  useEffect(() => { void primeModelParamDefaults(); }, []);

  // The upscale capability list (probe ∪ `image:upscale` surface assignments):
  // loaded each time the suite opens (it mounts then), and again when the Model
  // Customizer changes provider/surfaces or main finishes a model discovery.
  useEffect(() => {
    let live = true;
    const api = window.cascade as { imageUpscaleModels?: () => Promise<string[]>; onModelsChanged?: (cb: () => void) => () => void };
    if (typeof api.imageUpscaleModels !== "function") return () => { live = false; };
    const load = () => {
      void api.imageUpscaleModels!()
        .then((ids) => { if (live) setUpscaleModelIds(ids ?? []); })
        .catch(() => { if (live) setUpscaleModelIds([]); });
    };
    load();
    window.addEventListener("cascade:media-provider-changed", load);
    const offModels = typeof api.onModelsChanged === "function" ? api.onModelsChanged(load) : undefined;
    return () => {
      live = false;
      window.removeEventListener("cascade:media-provider-changed", load);
      offModels?.();
    };
  }, [prodId]);

  // Load the production's session whenever the project changes.
  useEffect(() => {
    let live = true;
    setError(null);
    setSchema(null);
    setLoaded(false);
    dirtyRef.current = false;
    /** History as main last told it, when that came before the load below answered (the load is then the older). */
    let told: SuiteEntry[] | null = null;
    // Every change to History, whoever made it: this page's jobs, the jobs of a page that was closed, a picture
    // fetched after its wait ran out, another window. The open entry stays open unless it is gone.
    const off = window.cascade.onSuiteChanged?.((change) => {
      if (!live || change.productionId !== prodId) return;
      told = change.entries;
      setSession((s) => ({
        ...s,
        entries: change.entries,
        selectedId: s.selectedId && change.entries.some((e) => e.id === s.selectedId) ? s.selectedId : null,
      }));
    });
    void window.cascade.loadSuiteSession(prodId).then((s) => {
      if (!live) return;
      const normalized = normalizeSuiteSession(told ? { ...s, entries: told } : s);
      // A pending handoff seed overlays the persisted draft once.
      const pending = seedRef.current;
      seedRef.current = null;
      setSession({ ...normalized, draft: suiteDraftForMode(pending ? applySuiteSeed(normalized.draft, pending) : normalized.draft) });
      setLoaded(true);
    });
    return () => {
      live = false;
      off?.();
    };
  }, [prodId]);

  // Apply a handoff seed (a popup's "Open in Suite"). Identity changes per
  // handoff, so re-opening with a different setup re-seeds the draft. An edit
  // handoff also clears the selection so the canvas reveals the source image as
  // the "Before edit" frame until the first edit lands.
  useEffect(() => {
    if (!seed || seed === lastSeedRef.current) return;
    lastSeedRef.current = seed;
    seedRef.current = seed;
    // What a handoff sets up ("Edit this image", "Open in Suite") is the user's draft: a job that ends meanwhile
    // must not put its own prompt and settings in its place.
    dirtyRef.current = true;
    const isSourceHandoff = seed.mode !== "generate" && !!(seed.sourceRefId || seed.sourcePath);
    setSession((s) => ({
      ...s,
      ...(isSourceHandoff ? { selectedId: null } : {}),
      draft: suiteDraftForMode(applySuiteSeed(s.draft, seed)),
    }));
    if (isSourceHandoff) {
      setNotice(seed.sourcePath
        ? `Editing from ${seed.sourcePath.split(/[\\/]/).pop() ?? "the handed-off frame"}.`
        : "Editing from the selected reference.");
    }
    onSeedConsumed();
  }, [seed, onSeedConsumed]);

  // Schema for the picked model (advanced options).
  const draft = session.draft;
  useEffect(() => {
    let live = true;
    setSchema(null);
    if (!draft.model) return () => { live = false; };
    void window.cascade.modelOptions(draft.model).then((s) => {
      if (!live) return;
      setSchema(s);
      setSession((prev) => ({
        ...prev,
        draft: {
          ...prev.draft,
          params: seedModelOptionValues(
            s,
            prev.draft.model,
            prev.draft.mode === "edit" ? "image:edit" : prev.draft.mode === "upscale" ? "image:upscale" : "image:generate",
            pruneModelOptionValues(s, prev.draft.params ?? {})
          ) as SuiteSession["draft"]["params"],
        },
      }));
    }).catch(() => { if (live) setSchema(null); });
    return () => { live = false; };
  }, [draft.model, draft.mode]);

  // Debounced persistence of the draft and the selection (only after the initial load). History is not sent:
  // main keeps it, and a change to it is no reason to save.
  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => {
      const { draft: d, selectedId } = sessionRef.current;
      void window.cascade.saveSuiteSession(prodId, { draft: d, selectedId }).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [session.draft, session.selectedId, prodId, loaded]);

  const entries = session.entries;
  const suiteJobs = useMemo(() => imageSuiteJobs(jobs, prodId), [jobs, prodId]);
  const entryStates = useMemo(() => suiteEntryStates(entries, suiteJobs), [entries, suiteJobs]);
  const selected = useMemo(() => entries.find((e) => e.id === session.selectedId) ?? null, [entries, session.selectedId]);
  useEffect(() => setCanvasStatus(null), [session.selectedId]);
  const shots = useMemo(() => pickableShots(prod), [prod]);
  const promptRefs = useMemo(() => allPromptRefs(prod), [prod]);
  const media = useCallback((rel: string) => cascadeMedia(prodId, rel), [prodId]);
  // The canvas wipe pair: a selected edit's resolved source vs its result.
  const compare = useMemo(
    () => resolveSuiteCompare({ entries, selectedId: session.selectedId, prod, media }),
    [entries, session.selectedId, prod, media]
  );
  // With nothing selected, an edit draft reveals its resolved source as the
  // "Before edit" frame (the reveal a handoff produces).
  const before = useMemo(
    () => (!compare && !selected && draft.mode !== "generate" ? seedSourceFrame(draft, prod, media) : null),
    [compare, selected, draft, prod, media]
  );
  // Right-click a suite result → start a new edit seeded with that result.
  const editInSuite = useCallback(
    (rel: string) => openImageSuite(prodId, { mode: "edit", sourcePath: rel }),
    [prodId]
  );

  // The models the current mode offers (the same pool the panel's dropdown
  // shows). The suite resolves its effective model through it so submit always
  // sends the model that's displayed.
  const surfacePool = useMemo(
    () => resolveSuiteSurfacePool(models, draft.mode, upscaleModelIds),
    [models, draft.mode, upscaleModelIds]
  );

  // Live quote captured at submit time.
  const effectiveModel = resolveSuiteModel(draft.model, surfacePool, getMediaDefault(suiteModeRow(draft.mode))?.model);
  // The same request the button's price is asked with (suiteCostRequest), so what a job records as its quote is
  // the number that was on the button when it was clicked.
  const costReq = useMemo(() => suiteCostRequest(draft, effectiveModel), [draft, effectiveModel]);
  const { cost: quotedCredits } = useGenerationCost(costReq);

  const patchDraft = useCallback((patch: Partial<SuiteSession["draft"]>) => {
    setSession((s) => ({ ...s, draft: { ...s.draft, ...patch } }));
  }, []);
  /** A change the user made in the panel (the page's own corrections of the draft go through `patchDraft`). */
  const editDraft = useCallback((patch: Partial<SuiteSession["draft"]>) => {
    const d = sessionRef.current.draft as unknown as Record<string, unknown>;
    if (Object.entries(patch).some(([k, v]) => JSON.stringify(d[k]) !== JSON.stringify(v))) dirtyRef.current = true;
    patchDraft(patch);
  }, [patchDraft]);

  // Keep the generate draft's style pick and its Style paragraph in agreement
  // (a handoff, replay, restore, or Design-side style edit can desync them):
  // the applied text wins, so the dropdown, the preview, and the next submit
  // all describe the same style. Runs until consistent, then no-ops.
  useEffect(() => {
    if (!loaded || draft.mode !== "generate") return;
    const next = reconcileSuiteDraftStyle(draft, prod.styles ?? []);
    if (next !== draft) patchDraft({ prompt: next.prompt, styleId: next.styleId });
  }, [draft, loaded, prod.styles, patchDraft]);

  // Keep the draft's model a real pick from the active provider's current pool.
  // When the draft is empty or holds a stale cross-vendor pick (a session or
  // handoff from before a provider switch), the form displays the mode's
  // default model (Settings → Default Models, else the last one used, else the
  // pool's first) — reconcile the draft to it so submit sends that same model
  // instead of an empty value that falls through to the production's
  // storyboard model.
  useEffect(() => {
    if (!surfacePool.length) return;
    const resolved = resolveSuiteModel(draft.model, surfacePool, getMediaDefault(suiteModeRow(draft.mode))?.model);
    if (resolved && resolved !== draft.model) {
      if (draft.model) setNotice(`Model changed to ${resolved} for this provider.`);
      patchDraft({ model: resolved });
    } else if (resolved) {
      setNotice((n) => (n && n.startsWith("Model changed to") ? null : n));
    }
  }, [surfacePool, draft.model, patchDraft]);

  // If the provider switches to one without an upscale path while Upscale mode
  // is active, fall back to Generate so the panel never sits on a dead mode.
  useEffect(() => {
    if (upscaleUnavailable && session.draft.mode === "upscale") patchDraft({ mode: "generate" });
  }, [upscaleUnavailable, session.draft.mode, patchDraft]);

  /** A job of this page ended with an entry (its picture, or still rendering at the provider): History takes it
   *  (main has told it already; this is the same entry) and it becomes the open one. The panel then shows the
   *  prompt and settings that image was made with (whichever entry was picked while it ran), unless the user has
   *  been changing the draft since: what they are composing is theirs. */
  const adopt = useCallback((entry: SuiteEntry) => {
    setSession((s) => ({
      ...s,
      entries: s.entries.some((e) => e.id === entry.id) ? s.entries.map((e) => (e.id === entry.id ? entry : e)) : [...s.entries, entry],
      selectedId: entry.id,
      ...(dirtyRef.current ? {} : { draft: { ...draftFromSuiteEntry(entry), pendingEntity: s.draft.pendingEntity } }),
    }));
  }, []);

  /** Send one request. Main's queue runs a production's suite jobs one at a time, so this never holds one back:
   *  the button counts what is waiting, and History shows each job from this click on. */
  const send = useCallback((req: SuiteGenerateRequest) => {
    const forProd = prodId;
    if (req.id) sendingRef.current.add(req.id);
    genQueue.enqueue(genKeys.suite(forProd), async () => {
      try {
        const entry = await window.cascade.generateSuiteImage(forProd, req);
        if (prodIdRef.current === forProd) adopt(entry);
      } catch (e) {
        // The job is in History as failed, with this reason and Try again; here it is said beside the button too.
        if (prodIdRef.current === forProd) setError(errorWords(e));
      } finally {
        if (req.id) sendingRef.current.delete(req.id);
      }
    });
  }, [prodId, adopt]);

  /** Try a failed entry again: the same prompt and settings, under the same id, so its result takes its place.
   *  Once per failure: a second click before the first is shown as queued would be a second job. */
  const retryEntry = useCallback((entry: SuiteEntry) => {
    if (sendingRef.current.has(entry.id)) return;
    setError(null);
    send(suiteRetryRequest(entry));
  }, [send]);

  const submit = useCallback(() => {
    const d = sessionRef.current.draft;
    // Edit prompts never carry a style — stripped here as the last gate so
    // no draft path (restored, seeded, replayed) can submit one.
    const submitPrompt = d.mode === "edit" ? stripSuiteStyle(d.prompt.trim()) : d.prompt.trim();
    if (d.mode !== "upscale" && !submitPrompt) { setError("Describe what to generate or edit first."); return; }
    if (d.mode !== "generate" && !d.sourceRefId && !d.sourcePath) { setError(`Pick a reference or frame to ${d.mode}.`); return; }
    setError(null);
    // Submit the model the dropdown shows, never a stale/empty draft: an
    // empty value would let the provider fall back to the production's
    // Step-3 model (a different surface, possibly a foreign vendor id).
    const model = resolveSuiteModel(d.model, resolveSuiteSurfacePool(models, d.mode, upscaleModelIds), getMediaDefault(suiteModeRow(d.mode))?.model);
    // No parent is sent: main files an Edit or Upscale under the suite image it was made from, and a Generate at
    // the top of History, whatever is selected (suiteSourceParentId).
    const req: SuiteGenerateRequest = {
      // The page names the job's entry, so History's row, the queue's job and this page's own result are one thing.
      id: newSuiteEntryId(),
      kind: d.mode,
      model,
      resolution: d.resolution,
      prompt: d.mode === "upscale" ? "" : submitPrompt,
      ...(d.aspectRatio ? { aspectRatio: d.aspectRatio } : {}),
      ...(d.mode !== "generate" && d.sourceRefId ? { sourceRefId: d.sourceRefId } : {}),
      ...(d.mode !== "generate" && !d.sourceRefId && d.sourcePath ? { sourcePath: d.sourcePath } : {}),
      ...(d.mode !== "upscale" && d.refIds.length ? { refIds: d.refIds } : {}),
      ...(d.mode === "generate" && d.styleId ? { styleId: d.styleId } : {}),
      ...(d.params && Object.keys(d.params).length ? { params: d.params } : {}),
      ...(quotedCredits != null ? { quotedCredits } : {}),
    };
    // What is in the panel now is what was sent: until the user changes it, the job's result may take its place.
    dirtyRef.current = false;
    send(req);
  }, [quotedCredits, models, upscaleModelIds, send]);

  const selectEntry = useCallback((id: string) => {
    const entry = sessionRef.current.entries.find((e) => e.id === id);
    if (entry) dirtyRef.current = false; // the draft is that entry's now
    // Replay is exact: the whole draft comes from the entry, so nothing from
    // the previously shown draft (aspect, source, params, style pick) leaks
    // into the selected image's prompt or its next submit. Only the Cast &
    // Sets pendingEntity marker survives — it is not part of the entry.
    setSession((s) => entry
      ? { ...s, selectedId: id, draft: { ...draftFromSuiteEntry(entry), pendingEntity: s.draft.pendingEntity } }
      : { ...s, selectedId: id });
  }, []);

  /** Fetch a pending entry's finished result. Still-rendering keeps the
   *  entry pending (notice says so); a dead job lands as failed history. */
  const recheckEntry = useCallback(async (entryId: string) => {
    if (rechecking) return;
    setRechecking(true);
    setError(null);
    try {
      const updated = await window.cascade.recheckSuiteEntry(prodId, entryId);
      // A finished reclaim becomes the selection: re-sync the draft from it
      // (like a fresh generation) so the panel shows its actual prompt. A
      // still-pending entry changes nothing but the selection.
      setSession((s) => ({
        ...s,
        entries: s.entries.map((e) => (e.id === updated.id ? updated : e)),
        selectedId: updated.id,
        ...(updated.pending || dirtyRef.current ? {} : { draft: { ...draftFromSuiteEntry(updated), pendingEntity: s.draft.pendingEntity } }),
      }));
      if (updated.pending) setNotice("Still rendering. It comes into History by itself when it is ready.");
      else if (updated.error && !updated.outputPath) setError(updated.error);
      else setNotice(null);
    } catch (e) {
      setError(errorWords(e));
    } finally {
      setRechecking(false);
    }
  }, [prodId, rechecking]);

  const deleteEntry = useCallback(async (id: string) => {
    const entry = sessionRef.current.entries.find((e) => e.id === id);
    const what = entry?.prompt?.trim()
      ? `"${entry.prompt.trim().slice(0, 80)}"`
      : "This image";
    if (!(await confirmDestructive({ title: "Delete this image?", body: `${what} and its saved prompt/model will be removed from the suite. It can't be undone.`, confirmLabel: "Delete" }))) return;
    try {
      const next = await window.cascade.deleteSuiteEntry(prodId, id);
      // History is main's answer; the draft stays the page's (main's copy of it can be a moment old).
      setSession((s) => ({ ...s, entries: next.entries, selectedId: s.selectedId === id ? next.selectedId : s.selectedId }));
    } catch (e) {
      setError(errorWords(e));
    }
  }, [prodId]);

  // Cast & Sets round-trip: a pending entity from the handoff seed, the
  // persisted draft, or a production decision awaiting creation.
  const pendingEntity = draft.pendingEntity
    ?? Object.values(prod.magicRefDecisions ?? {}).find((d) => d?.pendingCreate && !(d.refIds?.length))?.entityName;

  /** An image in a status line: "this image" when it is the one shown, else its prompt (a History right-click). */
  const imageName = useCallback(
    (entry: SuiteEntry) => (entry.id === sessionRef.current.selectedId ? "this image" : entry.prompt.trim() ? `“${shortPrompt(entry.prompt)}”` : "that image"),
    []
  );

  const saveAsReference = useCallback(async (entry: SuiteEntry) => {
    // Saving into references creates a named, taggable reference: ask for the
    // name + category up front (defaulting to "Image Suite Gen", numbered
    // ".001" when taken, and Uncategorized).
    const choice = await askReferenceSave({
      title: pendingEntity ? `Save as reference for ${pendingEntity}` : "Save as reference",
      label: pendingEntity
        ? `This will depict “${pendingEntity}” in Magic Prompts. The name is how prompts cite it (@[name]).`
        : "This name is how prompts cite the reference (@[name]).",
      initialName: pendingEntity ?? collisionFreeRefName((prod.references ?? []).map((r) => r.name), "Image Suite Gen"),
      confirmLabel: "Save reference",
      categories: prod.referenceCategories ?? [],
      existingNames: (prod.references ?? []).map((r) => r.name),
      onCreateCategory: referenceCategoryCreator(prodId, onProdChange),
    });
    if (choice === null) return;
    const { name, categoryId } = choice;
    try {
      const beforeIds = new Set((prod.references ?? []).map((r) => r.id));
      const res = await window.cascade.exportSuiteEntry(prodId, entry.id, "references", name, categoryId);
      if (res.production) {
        let next = res.production;
        if (pendingEntity) {
          const created = (next.references ?? []).find((r) => !beforeIds.has(r.id))
            ?? (next.references ?? []).find((r) => r.name === name);
          if (created) {
            try {
              next = await window.cascade.setMagicRefDecision(prodId, pendingEntity, [created.id], false, false, false);
              setSession((s) => ({ ...s, draft: { ...s.draft, pendingEntity: undefined } }));
              setNotice(`Mapped: ${pendingEntity} → @[${created.name}]. Confirm it with “Looks right” in Cast & Sets.`);
            } catch { /* mapping can still be done manually in Cast & Sets */ }
          }
        }
        onProdChange(next);
        setCanvasStatus(`Saved as the reference @[${res.ref?.name ?? name}]: prompts can tag it.`);
      }
    } catch (e) {
      setError(errorWords(e));
    }
  }, [prodId, prod, onProdChange, pendingEntity]);

  /** "Use as frame for shot…", the shot picked: the picker stays open (showing any error) until the shot has it. */
  const frameShot = useCallback(async (entry: SuiteEntry, shotId: string) => {
    const res = await window.cascade.useSuiteEntryAsFrame(prodId, entry.id, shotId);
    onProdChange(res.production);
    setFraming(null);
    setCanvasStatus(`Shot ${res.shotNumber} shows ${imageName(entry)} now, on the storyboard and in the animatic.`);
  }, [prodId, onProdChange, imageName]);

  /** "Add to Mograph video…", the video picked: the image goes into its assets (once: a copy made before is kept). */
  const addToVideo = useCallback(async (entry: SuiteEntry, video: MographMeta) => {
    await window.cascade.addMographFromProduction(video.id, `image:${entry.id}`);
    setToVideo(null);
    const name = imageName(entry);
    setCanvasStatus(`${name[0] === "“" ? name : name[0].toUpperCase() + name.slice(1)} is in the assets of the Mograph video “${video.title}” now.`);
  }, [imageName]);

  /** What can be done with an image, the same as in the other suites (ResultActions). A failed or still-rendering one
   *  can only go; one being made right now cannot even go (its job would put it back when it ends). */
  const actionsFor = useCallback((entry: SuiteEntry): ResultActionSpec => {
    if (entryStates.get(entry.id) === "generating") return {};
    const remove = { onClick: () => void deleteEntry(entry.id), title: "Delete this image and its saved prompt", testId: "suite-delete" };
    if (entry.pending || entry.error || !entry.outputPath) return { remove };
    const blocked = shots.length ? null : NO_SHOTS;
    return {
      use: [
        { label: "Use as frame for shot…", onClick: () => setFraming(entry), disabled: !!blocked, title: blocked ?? "Make this image a shot's frame on the storyboard", testId: "suite-use-as-frame" },
        { label: "Add to Mograph video…", onClick: () => setToVideo(entry), title: "Put this image in a Mograph video's assets", testId: "suite-to-mograph" },
      ],
      reference: { onClick: () => void saveAsReference(entry), title: "Copy this image into the production's references", testId: "suite-save-reference" },
      edit: { label: "Edit this image", onClick: () => editInSuite(entry.outputPath), title: "Start an edit from this image", testId: "suite-edit" },
      folder: { onClick: () => void window.cascade.showInFolder({ productionId: prodId, relPath: entry.outputPath }), title: "Show this image's file in the production folder" },
      remove,
    };
  }, [prodId, shots.length, deleteEntry, saveAsReference, editInSuite, entryStates]);

  /** A queue job's own buttons in History (a job with no entry yet): what main answers is said beside the button. */
  const jobAction = useCallback((act: Promise<unknown>) => {
    setError(null);
    void act.catch((e) => setError(errorWords(e)));
  }, []);
  const selectedState = selected ? entryStates.get(selected.id) : undefined;

  return (
    <div className="suite">
      <SuiteHistoryRail
        prodId={prodId}
        entries={entries}
        selectedId={session.selectedId}
        busy={busy}
        jobs={suiteJobs}
        onJobCancel={(jobId) => jobAction(window.cascade.jobsCancel(jobId))}
        onJobRetry={(jobId) => jobAction(window.cascade.jobsRetry(jobId))}
        onJobDismiss={(jobId) => jobAction(window.cascade.jobsDismiss(jobId))}
        onSelect={selectEntry}
        onDelete={(id) => void deleteEntry(id)}
        actionsFor={actionsFor}
        exampleRef={exampleRefNames(promptRefs, {}, 1)[0]}
      />
      <SuiteCanvas
        prodId={prodId}
        entry={selected}
        compare={compare}
        before={before}
        busy={busy}
        actions={selected ? actionsFor(selected) : null}
        status={canvasStatus}
        onRecheck={() => selected && void recheckEntry(selected.id)}
        rechecking={rechecking}
        {...(selectedState ? { shownState: selectedState } : {})}
        onRetry={() => selected && retryEntry(selected)}
      />
      <SuitePromptPanel
        prod={prod}
        draft={draft}
        onDraftChange={editDraft}
        models={models}
        upscaleModelIds={upscaleModelIds}
        promptRefs={promptRefs}
        schema={schema}
        submitting={busy}
        queued={gen.pending}
        error={error}
        notice={notice}
        providerName={providerName}
        providerAvailable={providerAvailable}
        upscaleUnavailable={upscaleUnavailable}
        modelsLoading={modelsLoading}
        {...(onRefreshModels ? { onRefreshModels } : {})}
        entries={entries}
        shown={selected}
        onSubmit={() => void submit()}
      />
      {framing && (
        <ShotPicker
          title="Use as frame for shot"
          note="The image becomes the shot's frame. What the shot showed before stays in its node graph."
          shots={shots}
          onPick={(shot) => frameShot(framing, shot.id)}
          onCancel={() => setFraming(null)}
        />
      )}
      {toVideo && (
        <MographVideoPicker
          productionId={prodId}
          what={imageName(toVideo)}
          onPick={(video) => addToVideo(toVideo, video)}
          onCancel={() => setToVideo(null)}
        />
      )}
    </div>
  );
}
