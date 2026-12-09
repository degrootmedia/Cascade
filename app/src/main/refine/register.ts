/**
 * Refinement loops: main-process wiring. The controller (controller.ts) with its store, the backends the suites give
 * it (Forma and Blender from 3D Suite, Mograph from Mograph Suite), the judge's model calls, the approval cards and
 * Generations; and the `refine:*` IPC handlers. At start, a loop that was running when the app closed is marked
 * interrupted (its budget kept); Resume carries on.
 */
import { estimateLoop, normalizeLimits } from "../../shared/refine/limits.js";
import type { RefineBackendKind, RefineEvent } from "../../shared/refine/types.js";
import type { RefineEstimate, RefineEstimateRequest, RefineStartRequest } from "../../shared/ipc.js";
import type { ListRates } from "../../shared/usage.js";
import type { TrackSuiteJob } from "../suite-jobs.js";
import type { RefineBackend } from "./backend.js";
import { createRefineController, type RefineController } from "./controller.js";
import type { CompleteOnce } from "./judge.js";
import { createRefineStore, type RefineStore } from "./store.js";
import { goalFiles, type ShrinkPicture } from "./goal.js";
import type { TaggableRef } from "../reference-tags.js";

type Handle = (channel: string, listener: (event: unknown, ...args: any[]) => unknown) => void;

export interface RefineHostDeps {
  handle: Handle;
  /** Send to the app window (never throws). */
  send(channel: string, payload: unknown): void;
  /** The backends, asked when a loop needs one (a suite registers after this module). */
  backends(): Partial<Record<RefineBackendKind, RefineBackend>>;
  complete: CompleteOnce;
  /** Why the judge may not run on a model, in words, or null (the team's list of models). */
  refusesModel?(model: string): string | null;
  rates(model: string): ListRates | null;
  /** Whether a model is known to see pictures (a judge must). */
  sees(model: string): boolean;
  productionDir(productionId: string): string | null;
  /** A production's references (a goal picture named by a reference is its picture). */
  references?(productionId: string): TaggableRef[];
  /** Shrinks a goal picture too large to send (Electron's nativeImage). */
  shrinkPicture?: ShrinkPicture;
  /** The approval cards every surface shares; any "allow" answer counts for this one call only. */
  requestApproval(req: { tool: string; summary: string; detail: string }, signal?: AbortSignal): Promise<string>;
  track: TrackSuiteJob;
  store?: RefineStore;
  log?(line: string): void;
}

export function registerRefine(deps: RefineHostDeps): RefineController {
  const store = deps.store ?? createRefineStore();
  // The backends are read when a loop needs them, so a suite registered later is found.
  const backends = new Proxy({} as Partial<Record<RefineBackendKind, RefineBackend>>, { get: (_t, k) => deps.backends()[k as RefineBackendKind] });
  const controller = createRefineController({
    store,
    backends,
    complete: deps.complete,
    ...(deps.refusesModel ? { refusesModel: deps.refusesModel } : {}),
    rates: deps.rates,
    productionDir: deps.productionDir,
    ask: async (card, signal) => {
      // An irreversible call, a replace, a widening: each asks on its own card; "always" is not remembered.
      const decision = await deps.requestApproval({ tool: card.title, summary: card.why, detail: card.detail ?? "" }, signal);
      return decision !== "deny";
    },
    track: (start) => deps.track(start),
    emit: (e: RefineEvent) => deps.send("refine:event", e),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.shrinkPicture ? { shrinkPicture: deps.shrinkPicture } : {}),
  });
  controller.markInterrupted();

  const estimate = (req: RefineEstimateRequest): RefineEstimate => {
    const limits = normalizeLimits({ ...req.limits });
    const backend = deps.backends()[req.backend];
    const builder = backend?.builderModel(req.productionId) ?? null;
    const judge = req.judgeModel?.trim() || builder;
    return {
      estimate: estimateLoop(req.backend, limits, builder ? deps.rates(builder) : null, req.goalPictures ?? 0),
      limits,
      builder,
      judge,
      sameAsBuilder: !!judge && judge === builder,
      judgeSees: !!judge && deps.sees(judge),
      builderSees: !!builder && deps.sees(builder),
    };
  };

  deps.handle("refine:list", (_e, productionId: string) => controller.list(productionId));
  deps.handle("refine:get", (_e, id: string) => controller.get(id));
  deps.handle("refine:estimate", (_e, req: RefineEstimateRequest) => estimate(req));
  deps.handle("refine:start", (_e, req: RefineStartRequest) => {
    const e = estimate(req);
    if (e.judge && !e.judgeSees) throw new Error(`The judge's model (${e.judge}) cannot see pictures; pick one that can.`);
    if (!req.goal?.length) return controller.start({ ...req, goal: [] });
    const dir = deps.productionDir(req.productionId);
    if (!dir) throw new Error("The production's folder was not found.");
    const { found, missing } = goalFiles(req.goal, dir, deps.references?.(req.productionId) ?? []);
    // A picture that cannot be used is said before anything starts: the user goes on without it, or puts it back.
    if (missing.length) {
      const one = missing.length === 1;
      throw new Error(`${one ? "This goal picture cannot be used" : "These goal pictures cannot be used"}: ${missing.join(", ")}. ${one ? "It is" : "They are"} no longer in the production, or not a PNG, JPEG or WebP picture. Remove ${one ? "it" : "them"} from the goal pictures, or put ${one ? "it" : "them"} back.`);
    }
    return controller.start({ ...req, goal: found });
  });
  deps.handle("refine:stop", (_e, id: string) => controller.stop(id));
  deps.handle("refine:approvePass", (_e, id: string) => controller.approvePass(id));
  deps.handle("refine:resolveHeld", (_e, id: string, use: boolean) => controller.resolveHeld(id, use));
  deps.handle("refine:resume", (_e, id: string) => controller.resume(id));
  deps.handle("refine:restore", (_e, id: string, candidateId: string) => controller.restore(id, candidateId));
  deps.handle("refine:accept", (_e, id: string, candidateId: string, how: "replace" | "new") => controller.accept(id, candidateId, how));
  deps.handle("refine:continue", (_e, id: string, limits?: Record<string, unknown>, brief?: string, candidateId?: string) => controller.continueLoop(id, limits, brief, candidateId));
  deps.handle("refine:constraints", () => controller.constraints());
  deps.handle("refine:saveSuggestion", (_e, loopId: string, suggestionId: string, text?: string) => {
    controller.saveSuggestion(loopId, suggestionId, text);
    return controller.constraints();
  });
  deps.handle("refine:dismissSuggestion", (_e, loopId: string, suggestionId: string) => controller.dismissSuggestion(loopId, suggestionId));
  deps.handle("refine:updateConstraint", (_e, id: string, patch: { text?: string; active?: boolean; backends?: RefineBackendKind[] }) => controller.updateConstraint(id, patch));
  deps.handle("refine:deleteConstraint", (_e, id: string) => controller.deleteConstraint(id));
  deps.handle("refine:setConstraintScope", (_e, id: string, scope: "project" | "all") => controller.setConstraintScope(id, scope));
  return controller;
}
