/**
 * The Mograph Assistant's agent: one `Agent` per open project, with its own
 * instructions (the mograph skill), its own tools and its own event stream. It
 * shares nothing with the Chat agents except the provider layer: the model,
 * key and endpoint come from the same Settings the model picker writes.
 *
 * After every request it reports what the request cost (tokens, and dollars
 * when the provider prices them) together with the fix passes used.
 */
import { Agent, type AgentEvent, type AgentTool, type ApprovalDecision, type ApprovalRequest, type ChatMessage, type SkillMeta, type Usage } from "@core";
import type { AgentEventIpc, DisplayItem } from "../../shared/ipc.js";
import { applyEvent, clearStreaming } from "../../shared/chat-events.js";
import type { RenderReport } from "../../shared/mograph/check.js";
import { describeSpec, type MographSpec } from "../../shared/mograph/spec.js";
import { MAX_FIX_PASSES, type GenerationCost, type MographAsset, type MographEvent } from "../../shared/mograph/types.js";
import * as store from "./store.js";
import { fixPassesUsed, makeMographTools, newGenerationState, type GenerationState, type ImageRequest, type MadeImage, type MographToolHost } from "./tools.js";

export interface MographSessionDeps {
  provider(): { id: string; apiKey: string | null; model: string; baseUrl: string; helperModel: string; maxIterations: number };
  modelHasVision(model: string): boolean;
  modelRates?(model: string): { input: number | null; output: number } | null;
  requestApproval(req: ApprovalRequest): Promise<ApprovalDecision>;
  emit(projectId: string, event: MographEvent): void;
  /** The mograph skill: its instructions, how it is listed, and the tool that loads its reference files. */
  skill(): { instructions: string; metas: SkillMeta[]; readTool: AgentTool | null };
  listAssets(projectId: string): MographAsset[];
  renderCheck(projectId: string, spec: MographSpec, wantImages: boolean): Promise<{ report: RenderReport; images: string[] }>;
  captureUrl?: (projectId: string, args: Parameters<NonNullable<MographToolHost["captureUrl"]>>[0]) => Promise<MographAsset>;
  captureScreen?: (projectId: string, name: string) => Promise<MographAsset>;
  viewAsset?: (projectId: string, rel: string, atMs: number, longEdge?: number) => Promise<{ dataUrl: string; scale: number } | null>;
  /** The user's art generator: what it is called, whether it can be used right now, and making images with it. */
  art?: { status(): { name: string; ready: boolean }; generate(projectId: string, requests: ImageRequest[], model: string | undefined, stop: AbortSignal): Promise<MadeImage[]> };
  missingKeyMessage(): string;
  /** Called with a failure to make a friendly sentence of it. */
  friendlyError(e: unknown): string;
}

const ASK_EVERY_TIME = new Set(["mograph_capture_url", "mograph_capture_screen"]);

interface Live {
  agent: Agent | null;
  gen: GenerationState;
  busy: boolean;
  /** Settings changed while a request was running: build a new agent once it has finished. */
  stale?: boolean;
  /** The Stop button, for the request that is running: the core agent does not interrupt a tool. */
  stop: AbortController;
  usage: { calls: number; input: number; output: number; cached: number; costUsd: number; hasCost: boolean; credits: number };
}

const SURFACE_INTRO = `You are the Mograph Assistant inside Cascade, a desktop app. You make motion-graphics and software demo videos by writing a timeline spec: a JSON document that the app renders to HTML, lets an artist fine-tune in a visual timeline editor, and records to video.

You work only through the mograph_* tools. You cannot write files or run code, and you never output JavaScript: all motion is keyframes in the spec. Always call a tool to change the video; do not paste a spec into the chat instead.`;

const zeroUsage = (): Live["usage"] => ({ calls: 0, input: 0, output: 0, cached: 0, costUsd: 0, hasCost: false, credits: 0 });

/** Images must not pile up in the saved history: keep the words, drop the pixels. */
export function stripImages(history: ChatMessage[]): ChatMessage[] {
  return history.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const parts = m.content.filter((p) => (p as { type?: string }).type !== "image_url");
    const dropped = m.content.length - parts.length;
    return dropped ? { ...m, content: [...parts, { type: "text" as const, text: `[${dropped} render screenshot${dropped === 1 ? "" : "s"} shown earlier, not kept]` }] } : m;
  }) as ChatMessage[];
}

/** Add one model call's usage to the running total for a request. */
export function addUsage(total: Live["usage"], usage: Usage): void {
  const u = usage as Usage & { cost?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
  total.calls += 1;
  total.input += u.prompt_tokens ?? 0;
  total.output += u.completion_tokens ?? 0;
  const cachedOpenAi = typeof u.prompt_tokens_details?.cached_tokens === "number" ? u.prompt_tokens_details.cached_tokens : 0;
  total.cached += u.cache_read_input_tokens ?? cachedOpenAi;
  total.credits += u.credits_used ?? 0;
  // Anthropic is priced from Cascade's rate table (cost_usd); OpenRouter reports
  // the charge itself as `usage.cost`, in US dollars.
  const cost = typeof u.cost_usd === "number" ? u.cost_usd : typeof u.cost === "number" ? u.cost : null;
  if (cost !== null) {
    total.costUsd += cost;
    total.hasCost = true;
  }
}

export function costOf(total: Live["usage"], gen: GenerationState, provider: string, model: string, rates?: { input: number | null; output: number } | null, artGenerator = "the art generator"): GenerationCost {
  // No charge reported: price the tokens from the model's listed rates and say it is an estimate.
  const estimate = !total.hasCost && rates && rates.input !== null ? (total.input * rates.input + total.output * rates.output) / 1e6 : null;
  return {
    at: new Date().toISOString(),
    provider,
    model,
    modelCalls: total.calls,
    inputTokens: total.input,
    outputTokens: total.output,
    cachedTokens: total.cached,
    ...(total.hasCost ? { costUsd: Math.round(total.costUsd * 1e6) / 1e6 } : estimate !== null ? { costUsd: Math.round(estimate * 1e6) / 1e6, estimated: true } : {}),
    ...(total.credits > 0 ? { credits: total.credits } : {}),
    ...(gen.imagesMade > 0 ? { images: { count: gen.imagesMade, by: artGenerator } } : {}),
    fixPasses: fixPassesUsed(gen),
    issuesLeft: gen.lastIssues.length,
  };
}

/** One line a person can read: what the request cost. */
export function formatCost(c: GenerationCost): string {
  const n = (v: number) => v.toLocaleString("en-US");
  const usd = c.costUsd !== undefined ? `$${c.costUsd < 0.01 ? c.costUsd.toFixed(4) : c.costUsd.toFixed(2)}` : null;
  const money = usd ? (c.estimated ? `about ${usd} (estimated from list prices)` : usd) : c.credits ? `${n(c.credits)} credits` : "price not reported by this provider";
  const cached = c.cachedTokens ? ` (${n(c.cachedTokens)} from cache)` : "";
  const images = c.images ? ` · ${c.images.count} image${c.images.count === 1 ? "" : "s"} billed by ${c.images.by}` : "";
  return `${money}${images} · ${n(c.inputTokens)} tokens in${cached}, ${n(c.outputTokens)} out · ${c.modelCalls} model call${c.modelCalls === 1 ? "" : "s"} · ${c.fixPasses} of ${MAX_FIX_PASSES} fix passes · ${c.model}`;
}

export function createMographSessions(deps: MographSessionDeps) {
  const live = new Map<string, Live>();
  const entry = (id: string): Live => live.get(id) ?? live.set(id, { agent: null, gen: newGenerationState(), busy: false, stop: new AbortController(), usage: zeroUsage() }).get(id)!;

  function toolHost(projectId: string): MographToolHost {
    return {
      getSpec: () => store.loadProject(projectId).spec,
      commitSpec: (spec, label) => {
        const p = store.commitSpec(store.loadProject(projectId), spec, "agent", label);
        deps.emit(projectId, { type: "spec", rev: p.rev, spec: p.spec, source: "agent", versions: store.versionMetas(p) });
      },
      listAssets: () => deps.listAssets(projectId),
      renderCheck: (spec, wantImages) => deps.renderCheck(projectId, spec, wantImages),
      onCheck: (pass, issues) => deps.emit(projectId, { type: "check", pass, maxFixPasses: MAX_FIX_PASSES, issues }),
      ...(deps.viewAsset ? { viewAsset: (rel: string, atMs: number, longEdge?: number) => deps.viewAsset!(projectId, rel, atMs, longEdge) } : {}),
      ...(deps.art
        ? {
            generateImages: (requests: ImageRequest[], model?: string) => deps.art!.generate(projectId, requests, model, entry(projectId).stop.signal),
            mayShare: async (files: string[]) => {
              const { name } = deps.art!.status();
              const what = files.length === 1 ? "this file" : `these ${files.length} files`;
              return (await deps.requestApproval({ tool: "mograph_generate_images", summary: `Send ${what} of yours to ${name}, as an example for new images`, detail: files.join("\n") })) !== "deny";
            },
          }
        : {}),
      ...(deps.captureUrl ? { captureUrl: (args) => deps.captureUrl!(projectId, args).then((a) => (deps.emit(projectId, { type: "assets", assets: deps.listAssets(projectId) }), a)) } : {}),
      ...(deps.captureScreen ? { captureScreen: (name) => deps.captureScreen!(projectId, name).then((a) => (deps.emit(projectId, { type: "assets", assets: deps.listAssets(projectId) }), a)) } : {}),
    };
  }

  function ensureAgent(projectId: string, e: Live): Agent {
    if (e.agent) return e.agent;
    const prov = deps.provider();
    if (!prov.apiKey) throw new Error("NO_API_KEY");
    const skill = deps.skill();
    const vision = deps.modelHasVision(prov.model);
    const extraTools: Record<string, AgentTool> = makeMographTools(toolHost(projectId), () => e.gen, { vision });
    if (skill.readTool) extraTools.read_skill = skill.readTool;
    const agent: Agent = new Agent({
      apiKey: prov.apiKey,
      model: prov.model,
      baseUrl: prov.baseUrl,
      helperModel: prov.helperModel,
      maxIterations: Math.min(prov.maxIterations, 60),
      visionEnabled: vision,
      surface: { systemPrompt: `${SURFACE_INTRO}\n\n${skill.instructions}` },
      skills: skill.metas,
      extraTools,
      // A capture is approved one at a time. A grant "for the session" is by tool
      // name, so it would let the model open any further address (or take any
      // further screenshot) without the user seeing which.
      requestApproval: async (req) => {
        const decision = await deps.requestApproval(req);
        return ASK_EVERY_TIME.has(req.tool) && decision !== "deny" ? "allow" : decision;
      },
      onEvent: (ev: AgentEvent) => {
        if (e.agent !== agent) return;
        if (ev.type === "turn-done") addUsage(e.usage, ev.usage);
        const project = store.loadProject(projectId);
        project.display = applyEvent(project.display, ev as AgentEventIpc);
        // Streaming text arrives in many small pieces: keep those in memory
        // (the store's cache) and write the file at the events that end a step.
        if (ev.type !== "text-delta") store.saveProject(project);
        deps.emit(projectId, { type: "agent", event: ev as AgentEventIpc });
      },
    });
    const history = store.loadProject(projectId).history as ChatMessage[];
    if (history.length) agent.loadHistory(history);
    e.agent = agent;
    return agent;
  }

  /** What the model is told about the project with each message (it changes between messages). */
  function projectState(projectId: string): string {
    const p = store.loadProject(projectId);
    const last = p.versions[p.versions.length - 1];
    const edited = !!last && JSON.stringify(last.spec) !== JSON.stringify(p.spec);
    const all = deps.listAssets(projectId);
    const assets = all.filter((a) => a.kind === "image");
    const clips = all.filter((a) => a.kind === "video");
    const models = all.filter((a) => a.kind === "model");
    const lotties = all.filter((a) => a.kind === "lottie");
    const art = deps.art?.status();
    return [
      "[Project state, added by the app]",
      `Current spec: ${describeSpec(p.spec).replace(/\n/g, "; ")}`,
      p.versions.length === 0 ? "No video has been generated in this project yet (the spec is a starter title card)." : edited ? "The artist has edited the spec since your last version: call mograph_get_spec before changing it, and keep their edits." : "The spec is your last version, unchanged.",
      assets.length ? `Image assets: ${assets.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}`).join(", ")}` : "Image assets: none.",
      ...(clips.length ? [`Video assets: ${clips.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}${a.durationMs ? ` ${a.durationMs} ms` : ""}`).join(", ")}`] : []),
      ...(models.length ? [`3D model assets: ${models.map((a) => a.rel).join(", ")}`] : []),
      ...(lotties.length ? [`Lottie animation assets: ${lotties.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}${a.durationMs ? ` ${a.durationMs} ms` : ""}`).join(", ")}`] : []),
      ...(art ? [art.ready ? `Art generator: ${art.name}, ready to make images.` : `Art generator: ${art.name} is not connected, so no images can be generated.`] : []),
      ...(p.imageJobs.length ? [`Images still being made (they will appear in the assets by themselves): ${p.imageJobs.map((j) => j.name).join(", ")}`] : []),
    ].join("\n");
  }

  return {
    isBusy: (projectId: string): boolean => live.get(projectId)?.busy === true,
    anyBusy: (): boolean => [...live.values()].some((e) => e.busy),

    async send(projectId: string, text: string): Promise<void> {
      const e = entry(projectId);
      if (e.busy) throw new Error("The Mograph Assistant is still working on the last request.");
      const project = store.loadProject(projectId);
      const userItem: DisplayItem = { kind: "user", text };
      project.display = [...clearStreaming(project.display), userItem];
      store.saveProject(project);
      e.busy = true;
      e.gen = newGenerationState();
      e.stop = new AbortController();
      e.usage = zeroUsage();
      deps.emit(projectId, { type: "busy", busy: true });
      const prov = deps.provider();
      let agent: Agent | null = null;
      try {
        agent = ensureAgent(projectId, e);
        await agent.send(`${text}\n\n${projectState(projectId)}`);
      } catch (err) {
        const message = err instanceof Error && err.message === "NO_API_KEY" ? deps.missingKeyMessage() : deps.friendlyError(err);
        const p = store.loadProject(projectId);
        p.display = [...clearStreaming(p.display), { kind: "notice", text: message }];
        store.saveProject(p);
        deps.emit(projectId, { type: "agent", event: { type: "error", message } });
      } finally {
        try {
          const p = store.loadProject(projectId);
          if (agent) p.history = stripImages(agent.getHistory());
          p.display = clearStreaming(p.display);
          if (e.usage.calls > 0) {
            const cost = costOf(e.usage, e.gen, prov.id, prov.model, deps.modelRates?.(prov.model), deps.art?.status().name);
            store.addCost(p, cost);
            // An ordinary message, not a notice: notices are styled as errors.
            p.display = [...p.display, { kind: "assistant", text: `Generation cost: ${formatCost(cost)}` }];
            store.saveProject(p);
            deps.emit(projectId, { type: "cost", cost });
          } else {
            store.saveProject(p);
          }
        } finally {
          // Whatever happened above (a file that could not be written), the
          // project must not stay locked as "busy" until the app restarts.
          if (e.stale) {
            e.agent = null;
            e.stale = false;
          }
          e.busy = false;
          deps.emit(projectId, { type: "busy", busy: false });
        }
      }
    },

    stop(projectId: string): void {
      live.get(projectId)?.agent?.stop();
      live.get(projectId)?.stop.abort();
    },

    /** Forget every live agent (model, provider, key or skills changed). Histories are on disk. */
    resetAll(): void {
      for (const e of live.values()) {
        // A running request finishes on the agent it started with; the next one gets a new agent.
        if (e.busy) e.stale = true;
        else e.agent = null;
      }
    },

    forget(projectId: string): void {
      live.get(projectId)?.agent?.stop();
      live.delete(projectId);
    },
  };
}
