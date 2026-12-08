/**
 * The Cascade agent loop.
 *
 * Sends the conversation to the configured provider (see shared/providers.ts
 * for the registry; ChatClient picks the wire protocol), executes any tool calls (routing
 * mutating ones through the approval gate), appends results, and repeats
 * until the model produces a plain text answer or maxIterations is hit.
 */
import { ChatClient, friendlyApiError } from "./chat.js";
import { TOOLS, parseArgv, assertLaunchable, runCommandArgv, DEFAULT_CMD_TIMEOUT_MS } from "./tools.js";
import { applySandbox, normalizeSandboxMode, sandboxAvailable, sandboxFallbackNotice, type SandboxMode } from "./sandbox.js";
import { systemPrompt, pureChatSystemPrompt, skillsPrompt } from "./prompts.js";
import { planGate } from "./planmode.js";
import { loadWorkspaceInstructions, resolveSafe, WorkspaceError } from "./workspace.js";
import { FileJournal } from "./journal.js";
import { CHARS_PER_TOKEN, DEFAULT_COMPACT_TOKENS, SUMMARY_MAX_TOKENS, applyCompaction, stopMessages, compactionNotice, describeContext, historySize, planCompaction, summaryPrompt, withoutAppContext } from "./compact.js";
import { formatVerificationFeedback, maxRepairRounds, passed, runVerification, type VerificationConfig, type VerifyResult } from "./verify.js";
import { routeSkill, routedSkillOf, skillMessage } from "./skill-router.js";
import { takeUsages } from "./llm-error.js";
import { contentText, attachmentParts, toolImageContent, type AgentConfig, type AgentTool, type ApprovalRequest, type Attachment, type ChatMessage, type ToolCall, type ToolDefinition } from "./types.js";

/** Fallback turn cap for long agentic tasks; the host may override it. */
const DEFAULT_MAX_ITERATIONS = 250;

/** Synthetic lazy group for first-party helper tools that lack an MCP `__` prefix. */
const FIRST_PARTY_GROUP = "firstparty";
/** Natural-language terms that surface the first-party helpers (e.g. the file picker). */
const FIRST_PARTY_TRIGGERS = ["upload", "reference", "picker", "pick a file", "choose a file"];
/** MCP groups that, when enabled, also activate the first-party helpers. */
const FIRST_PARTY_COMPANIONS = ["openart"];

/** What one tool call contributes: the text that becomes the `tool` message,
 *  plus (optionally) image data-URLs the model should also receive — attached
 *  later as a synthetic user turn, and only when `visionEnabled`. */
interface ToolExecution {
  text: string;
  modelImages?: string[];
  /** The tool run errored (or was blocked/denied) — no workspace mutation. */
  isError?: boolean;
  /** The tool mutated the workspace and succeeded (drives verification). */
  mutated?: boolean;
}

/** The only tools a reviewer agent gets. No edit, write or command tool. */
export const REVIEWER_TOOLS = ["read_file", "list_directory", "glob", "grep"] as const;

export class Agent {
  /** Names of the tools this agent can call (for tests and diagnostics). */
  get toolNames(): string[] {
    return Object.keys(this.tools);
  }

  private messages: ChatMessage[] = [];
  private client: ChatClient;
  private sessionAllowed = new Set<string>(); // tools granted "always allow" this session
  private sessionAllowedGroups = new Set<string>(); // server prefixes (e.g. "openart") granted wholesale
  private abort?: AbortController;
  private tools: Record<string, AgentTool>;
  private toolDefinitions: ToolDefinition[];
  /** On-demand tools not in the default payload (attached only on request). */
  private lazyTools: Record<string, AgentTool>;
  /** Server prefixes activated this session (e.g. "openart"). */
  private enabledLazyGroups = new Set<string>();
  /** Per-turn snapshot of file states so the last response can be undone. */
  private journal = new FileJournal();
  /** Verification config resolved once per agent (static config or host resolver). */
  private verificationResolved = false;
  /** True when the most recent verification run had failures not yet re-checked. */
  private lastVerifyFailed = false;
  private resolvedVerification: VerificationConfig | null = null;
  /** Notices queued during construction (before the host can receive events). */
  private pendingNotices: string[] = [];
  /** A failed compaction was shown once already (it is retried, and logged, every time). */
  private compactionFailed = false;
  totalCredits = 0;
  /** The last request's size by the API's own count, next to the estimate in compaction's log line. */
  private lastPromptTokens: number | null = null;
  /** The routed skill the request in progress follows (loaded by it, or an earlier copy it found), or null. */
  private requestSkill: string | null = null;

  constructor(private config: AgentConfig) {
    this.client = new ChatClient(config.apiKey, config.baseUrl, config.promptCache ? { anthropic: { cache: config.promptCache, log: config.log } } : {});
    const pureChat = config.pureChat === true;
    const reviewer = config.reviewerMode === true && !pureChat;
    const surface = pureChat || reviewer ? undefined : config.surface;
    this.tools = pureChat
      ? {}
      : reviewer
        ? Object.fromEntries(REVIEWER_TOOLS.map((n) => [n, TOOLS[n]]))
        : surface
          ? { ...Object.fromEntries((surface.builtinTools ?? []).filter((n) => TOOLS[n]).map((n) => [n, TOOLS[n]])), ...config.extraTools }
          : { ...TOOLS, ...config.extraTools };
    this.lazyTools = pureChat || reviewer ? {} : (config.lazyTools ?? {});
    this.applySandboxToRunCommand(pureChat);
    // In name order: the definitions open every request (and its cached part), and the order MCP servers
    // happened to connect in must not change them between two builds of the agent.
    this.toolDefinitions = Object.values(this.tools)
      .map((t) => t.definition)
      .sort((a, b) => (a.function.name < b.function.name ? -1 : a.function.name > b.function.name ? 1 : 0));
    // Session grants are persisted by the host, so a rebuilt agent re-seeds the
    // "always allow" decisions instead of asking again.
    for (const t of config.initialAllowedTools ?? []) this.sessionAllowed.add(t);
    for (const g of config.initialAllowedGroups ?? []) this.sessionAllowedGroups.add(g);
    const lazyNote =
      !pureChat && config.lazyGroupNotes?.length && Object.keys(this.lazyTools).length
        ? `\n\nOptional tools — kept out of the normal request to stay lean. You can use them only after the user explicitly asks by name (for example, "use ${config.lazyGroupNotes[0].name}" or "with ${config.lazyGroupNotes[0].name}"). Available on request:\n` +
          config.lazyGroupNotes.map((g) => `- ${g.name}: ${g.hint}`).join("\n")
        : "";
    this.messages.push({
      role: "system",
      content: pureChat
        ? pureChatSystemPrompt()
        : surface
          ? // A surface with on-demand tools says they exist and that the user must ask for them, as Chat does.
            surface.systemPrompt.trim() + skillsPrompt(config.skills) + lazyNote
          : systemPrompt({
            workspaceRoot: config.workspaceRoot ?? "",
            skills: config.skills,
            instructions: config.workspaceRoot ? loadWorkspaceInstructions(config.workspaceRoot) : "",
            lazyToolsNote: lazyNote,
            agentPrompt: config.agentPrompt,
            planMode: config.planMode,
            autonomousMode: config.autonomousMode,
            hasTodoTools: !pureChat && !!this.tools["todo_write"],
            verificationChecks: config.verificationCommands ?? config.verification?.commands.map((c) => c.name),
          }),
    });
  }

  /** Flip autonomous mode on a live agent (even mid-response). The approval
   *  gate reads the config per tool call, so it applies to the next call.
   *  Enabling it also leaves plan mode (the two are mutually exclusive). */
  setAutonomousMode(on: boolean): void {
    this.config.autonomousMode = on;
    if (on) this.config.planMode = false;
  }

  /** Wrap the built-in run_command in the selected OS sandbox (default none).
   *  An unavailable backend is surfaced to the user, never silently faked. */
  private applySandboxToRunCommand(pureChat: boolean): void {
    const mode = normalizeSandboxMode(this.config.sandbox);
    if (pureChat || mode === "none") return;
    const base = this.tools["run_command"];
    if (!base) return;
    if (!sandboxAvailable(mode)) {
      // Defer the notice: the host's onEvent can't route to this agent until
      // after construction, so flush it on the first send().
      this.pendingNotices.push(sandboxFallbackNotice(mode));
      return;
    }
    this.tools["run_command"] = makeSandboxedRunCommand(base, mode, this.config.workspaceRoot ?? "");
  }

  /** Restore a previous conversation (excluding system prompt). */
  loadHistory(history: ChatMessage[]) {
    this.messages = [this.messages[0], ...history];
  }

  getHistory(): ChatMessage[] {
    return this.messages.slice(1);
  }

  /** Whether the most recent turn made any journaled file changes. */
  canUndo(): boolean {
    return this.journal.hasChanges();
  }

  /** Restore files changed by the most recent turn to their pre-turn state. */
  undoLastTurn(): import("./journal.js").UndoOutcome {
    return this.journal.undo();
  }

  stop() {
    this.abort?.abort();
  }

  /** Auto-enable on-demand tool groups the user names in their message. */
  private activateLazyToolsFor(userText: string): void {
    if (!Object.keys(this.lazyTools).length) return;
    const lower = userText.toLowerCase();
    const groups = [
      ...new Set(
        Object.keys(this.lazyTools)
          .map((n) => (n.includes("__") ? n.split("__")[0] : null))
          .filter((g): g is string => Boolean(g))
      ),
    ];
    // First-party helpers (no `__` server prefix) share one synthetic group.
    if (Object.keys(this.lazyTools).some((n) => !n.includes("__"))) groups.push(FIRST_PARTY_GROUP);

    for (const g of groups) {
      if (this.enabledLazyGroups.has(g)) continue;
      let requested: boolean;
      if (g === FIRST_PARTY_GROUP) {
        // Enabled on explicit reference-helpers terms, or automatically once
        // a companion MCP group (e.g. openart) is already active.
        requested =
          FIRST_PARTY_COMPANIONS.some((c) => this.enabledLazyGroups.has(c)) ||
          FIRST_PARTY_TRIGGERS.some((t) => lower.includes(t));
      } else {
        const re = new RegExp(`(^|[^a-zA-Z0-9_-])${escapeRegExp(g)}([^a-zA-Z0-9_-]|$)`, "i");
        requested =
          re.test(userText) ||
          lower.includes(`enable ${g}`) ||
          lower.includes(`use ${g}`) ||
          lower.includes(`with ${g}`) ||
          lower.includes(`via ${g}`) ||
          lower.includes(`activate ${g}`);
      }
      if (requested) this.enableLazyGroup(g);
    }
  }

  /**
   * The skill this request loads (skill-router.ts), as a message of the app's right after the user's: the tool
   * list and the instructions stay as they are, so the cached part of the request does too. Not loaded again
   * while its earlier message is still in the conversation.
   */
  private routeSkillFor(userText: string): void {
    const routing = this.config.skillRouting;
    if (!routing) return;
    const route = routeSkill(userText, routing.skills);
    if (!route) return;
    // The request follows this skill to its end: compaction keeps its newest copy, whichever request loaded it.
    this.requestSkill = route.skill;
    if (this.messages.some((m) => routedSkillOf(m) === route.skill)) {
      this.config.log?.(`skill ${route.skill} asked for again (${route.how}), and still in the conversation: not loaded twice`);
      return;
    }
    const body = routing.load(route.skill);
    if (!body) {
      this.config.log?.(`skill ${route.skill} asked for (${route.how}) but could not be read`);
      return;
    }
    this.messages.push(skillMessage(route, body));
    this.config.onEvent({ type: "notice", tone: "info", text: `Skill: ${route.skill} — ${route.reason}.` });
    this.config.log?.(`skill ${route.skill} loaded (${route.how}), ${body.length.toLocaleString("en-US")} characters`);
    routing.onRoute?.(route);
  }

  /** Move one on-demand group's tools into the active definition set for this session. */
  private enableLazyGroup(group: string): void {
    if (this.enabledLazyGroups.has(group)) return;
    this.enabledLazyGroups.add(group);
    for (const [name, tool] of Object.entries(this.lazyTools)) {
      if (this.tools[name]) continue; // already active
      if (group === FIRST_PARTY_GROUP) {
        if (name.includes("__")) continue; // only first-party helpers
      } else {
        const g = name.includes("__") ? name.split("__")[0] : null;
        if (g !== group) continue;
      }
      this.tools[name] = tool;
      this.toolDefinitions.push(tool.definition);
    }
    this.config.onEvent({ type: "group-enabled", group });
  }

  /** Run one user turn to completion. Attachments are files (images, PDFs,
   *  documents) sent as data URLs; images and PDFs go as media parts, plain
   *  text files are inlined so any model can read them. */
  async send(userText: string, attachments?: Attachment[]): Promise<void> {
    const { onEvent, requestApproval } = this.config;
    const maxIter = this.config.maxIterations ?? DEFAULT_MAX_ITERATIONS;
    // Flush any construction-time notices now that the host can route events.
    if (this.pendingNotices.length) {
      for (const text of this.pendingNotices) onEvent({ type: "notice", text });
      this.pendingNotices = [];
    }
    const content: ChatMessage["content"] = attachmentParts(userText, attachments);
    this.messages.push({ role: "user", content });
    this.abort = new AbortController();
    // Each send() is one undo unit: start capturing this turn's file states.
    this.journal.beginTurn();

    try {
      // Attach any on-demand tool group the user just asked for by name: in their own words, not in the project
      // state an app adds after them (an asset named "blender.png" asks for nothing).
      this.activateLazyToolsFor(withoutAppContext(userText));
      // A new request follows no skill until routing (after its first compaction) says it does.
      this.requestSkill = null;
      // Verification bookkeeping for this turn: `dirty` is set only when a
      // mutating tool actually succeeded; `repairRound` bounds the auto-repair
      // feedback loop. Both are inert unless a verification config resolves.
      let dirty = false;
      let repairRound = 0;
      this.lastVerifyFailed = false;
      for (let iter = 0; iter < maxIter; iter++) {
        // Compaction runs when a request starts, on the turns before it: the request being worked on is never
        // folded. Two exceptions, checked before every later step: more pictures than a request may carry (one
        // tool round can add several), and a request whose own steps pass twice the threshold (a long autonomous
        // run can push large tool results into the history for hundreds of steps).
        const budget = (this.config.compactAtTokens ?? DEFAULT_COMPACT_TOKENS) * CHARS_PER_TOKEN;
        if (iter === 0) {
          await this.maybeCompact(budget);
          // Load the skill the request asks for, if any, saying which and why: after the compaction, which may
          // have folded an earlier copy of it (the request's own copy is never folded).
          this.routeSkillFor(userText);
        } else await this.maybeCompact(budget * 2);
        this.config.log?.(describeContext(this.config.model, this.messages, this.toolDefinitions.length));
        let streamedText = "";
        const { message, usage, failed } = await this.client.complete(
          this.config.model,
          this.messages,
          this.toolDefinitions,
          (delta) => {
            streamedText += delta;
            onEvent({ type: "text-delta", text: delta });
          },
          this.abort.signal
        );
        // Tries the client retried were billed too: each counted as the call it was.
        for (const tried of failed ?? []) {
          this.totalCredits += tried.credits_used ?? 0;
          onEvent({ type: "usage", purpose: "agent", model: this.config.model, usage: tried });
        }
        this.totalCredits += usage.credits_used ?? 0;
        this.lastPromptTokens = usage.prompt_tokens ?? this.lastPromptTokens;
        onEvent({ type: "turn-done", usage, model: this.config.model });
        this.messages.push(message);
        if (streamedText) onEvent({ type: "text-done", text: streamedText });

        if (!message.tool_calls?.length) {
          // Stop gate: the last checks failed and the model is trying to end the
          // turn without fixing them. Re-run the checks; if still failing and
          // repair budget remains, feed the failure back and keep going.
          if (this.lastVerifyFailed && iter < maxIter - 1) {
            const v = await this.verifyAfterMutation(repairRound);
            if (v !== null) {
              const blocked = v > repairRound;
              repairRound = v;
              if (blocked) continue;
            }
          }
          onEvent({ type: "agent-done", finalText: contentText(message.content), totalCredits: this.totalCredits });
          return;
        }

        const turnImages: string[] = [];
        for (const call of message.tool_calls) {
          const { text, modelImages, mutated } = await this.executeToolCall(call, requestApproval);
          this.messages.push({ role: "tool", tool_call_id: call.id, content: text });
          if (modelImages?.length) turnImages.push(...modelImages);
          if (mutated) dirty = true;
        }
        // Tool images the model asked to see: attach them as ONE user turn
        // after all tool messages (keeps the tool messages contiguous, and a
        // user-message image part is the most widely supported shape). Gated on
        // visionEnabled so a non-vision model is never sent image parts.
        if (this.config.visionEnabled && turnImages.length) {
          this.messages.push({ role: "user", content: toolImageContent(turnImages) });
        }

        // Automated verification: after a mutation, run the configured checks
        // and feed failures back. Never runs on the terminal iteration (there
        // must be room to continue), never in pure chat, and never when the
        // plan gate blocked the mutation (those don't mark `dirty`).
        if (dirty && iter < maxIter - 1) {
          dirty = false;
          const verified = await this.verifyAfterMutation(repairRound);
          if (verified !== null) repairRound = verified;
        }
      }
      const msg = `Stopped after ${maxIter} turns without a final answer. This usually means the model kept calling tools instead of answering. Send "continue" to keep going, or raise the turn limit in Settings → Advanced → Agent.`;
      onEvent({ type: "error", message: msg });
    } catch (e: unknown) {
      // A reply that failed after the provider billed it (cut off, refused, empty) is still counted, before the
      // error that ends the reply.
      for (const billed of takeUsages(e)) onEvent({ type: "usage", purpose: "agent", model: this.config.model, usage: billed });
      if (this.abort.signal.aborted) {
        // Without this, the next message would read as part of the stopped request.
        this.messages.push(...stopMessages(this.messages));
        onEvent({ type: "error", message: "Stopped by user." });
      } else {
        // Log the failing model + raw error so repeated failures across models
        // (the "[gab.ai error] The model failed to generate a response" banner)
        // become diagnosable instead of a dead end for the user.
        console.error(`[cascade] model "${this.config.model}" failed:`, e);
        onEvent({ type: "error", message: friendlyApiError(e) });
      }
    }
  }

  /** Fold old steps into notes when the conversation gets large (what the user
   *  wrote is kept: see compact.ts). The notes come from the provider's cheap
   *  background model (config.helperModel), or the agent's own model when that
   *  one fails, so compaction never asks for a model the provider doesn't have.
   *  What happened is shown in the chat and written to the host's log. */
  private async maybeCompact(budget: number): Promise<void> {
    const plan = planCompaction(this.messages, budget, this.requestSkill);
    if (!plan) return;
    const before = historySize(this.messages);
    const prompt = summaryPrompt(plan.toSummarize);
    const failures: string[] = [];
    const signal = this.abort?.signal;
    for (const model of new Set([this.config.helperModel || this.config.model, this.config.model])) {
      // Stopped: no further (paid) try; the caller treats the throw as the stop.
      signal?.throwIfAborted();
      try {
        const reply = await this.client.completeOnce(model, prompt, SUMMARY_MAX_TOKENS, signal);
        // Paid for whether or not it is usable.
        this.config.onEvent({ type: "usage", purpose: "compaction", model, usage: reply.usage });
        const notes = reply.text.trim();
        if (!notes) throw new Error("the model returned no text");
        this.messages = applyCompaction(plan, notes);
        const { folded, foldedChars, userMessages, shortened, filesDropped } = plan.stats;
        this.config.log?.(
          `compacted ${folded} messages (${foldedChars.toLocaleString("en-US")} characters) into ${notes.length.toLocaleString("en-US")} characters of notes by ${model}; ` +
            `${userMessages} messages from the user kept${shortened ? `, ${shortened} of them shortened` : " whole"}${filesDropped ? `, ${filesDropped} attached files no longer sent` : ""}; ` +
            `${before.toLocaleString("en-US")} -> ${historySize(this.messages).toLocaleString("en-US")} characters` +
            ` (threshold ${(budget / CHARS_PER_TOKEN).toLocaleString("en-US")} tokens, at ${CHARS_PER_TOKEN} characters a token${this.lastPromptTokens ? `; the last request was ${this.lastPromptTokens.toLocaleString("en-US")} tokens by the API's count` : ""})` +
            `${plan.stats.ofCurrent ? `; ${plan.stats.ofCurrent} of them steps of the request in progress` : ""}`
        );
        this.config.onEvent({ type: "notice", tone: "info", text: compactionNotice(plan.stats), detail: notes });
        return;
      } catch (e) {
        // A notes call refused after it was billed still counts.
        for (const billed of takeUsages(e)) this.config.onEvent({ type: "usage", purpose: "compaction", model, usage: billed });
        if (signal?.aborted) throw e;
        failures.push(`${model}: ${friendlyApiError(e)}`);
      }
    }
    // Compaction saves space; on failure the whole history is kept and the
    // provider rejects the request only if it truly exceeds the window.
    this.config.log?.(`compaction failed, the whole history is kept (${failures.join("; ")})`);
    if (!this.compactionFailed) this.config.onEvent({ type: "notice", tone: "caution", text: "Older steps could not be summarized, so the whole conversation is still sent with each request.", detail: failures.join("\n") });
    this.compactionFailed = true;
  }

  /**
   * Resolve the verification config once per agent: a statically configured
   * `verification` wins, otherwise the host's `resolveVerification` is asked
   * (at most once) so it can detect checks and obtain consent. Returns null
   * when there's nothing to run.
   */
  private async resolveVerificationConfig(): Promise<VerificationConfig | null> {
    if (this.verificationResolved) return this.resolvedVerification;
    let v: VerificationConfig | null = this.config.verification ?? null;
    if (!v && this.config.resolveVerification) {
      try {
        v = await this.config.resolveVerification();
      } catch {
        v = null;
      }
    }
    this.resolvedVerification = v && Array.isArray(v.commands) && v.commands.length ? v : null;
    this.verificationResolved = true;
    return this.resolvedVerification;
  }

  /**
   * Run configured checks after a successful mutation and feed failures back
   * for a bounded number of repair rounds. Returns the (possibly incremented)
   * repair round, or null when no verification is configured.
   */
  private async verifyAfterMutation(repairRound: number): Promise<number | null> {
    const config = await this.resolveVerificationConfig();
    if (!config) return null;
    const ws = this.config.workspaceRoot ?? "";
    const { onEvent } = this.config;
    onEvent({ type: "verification-start", commands: config.commands.map((c) => c.name) });
    let results: VerifyResult[];
    try {
      const runner = this.config.verificationRunner ?? runVerification;
      results = await runner(config, ws);
    } catch (e) {
      results = [
        {
          name: "verification",
          argv: [],
          exitCode: null,
          timedOut: false,
          output: `ERROR: ${e instanceof Error ? e.message : String(e)}`,
        },
      ];
    }
    onEvent({ type: "verification-result", results });

    const failures = results.filter((r) => !passed(r));
    // Remembered so a final answer can't end the turn over an unfixed failure.
    this.lastVerifyFailed = failures.length > 0;
    if (!failures.length) return repairRound;

    const max = maxRepairRounds(config);
    const feedback = formatVerificationFeedback(results);
    if (repairRound < max) {
      const round = repairRound + 1;
      onEvent({ type: "repair-round", round, max });
      this.messages.push({ role: "user", content: feedback });
      return round;
    }
    this.lastVerifyFailed = false; // budget spent: do not re-gate the stop
    onEvent({ type: "verification-exhausted", rounds: repairRound });
    this.messages.push({
      role: "user",
      content:
        feedback +
        `\n\nAutomatic repair attempts are exhausted (${repairRound}/${max}). Summarize the remaining failures for the user and stop.`,
    });
    return repairRound;
  }

  private async executeToolCall(
    call: ToolCall,
    requestApproval: AgentConfig["requestApproval"]
  ): Promise<ToolExecution> {
    const { onEvent, workspaceRoot } = this.config;
    const ws = workspaceRoot ?? ""; // pure-chat agents never reach here (no tools)
    const spec = this.tools[call.function.name];
    if (!spec) return { text: `ERROR: unknown tool ${call.function.name}`, isError: true };

    let args: Record<string, unknown>;
    try {
      args = JSON.parse(call.function.arguments || "{}");
    } catch {
      return { text: `ERROR: tool arguments were not valid JSON`, isError: true };
    }

    onEvent({ type: "tool-start", call: { name: call.function.name, args } });

    // Plan mode gates the mutating tools regardless of approval: the user must
    // review and approve the written plan before the agent may change source
    // files. Plan artifacts under .cascade/specs/ are still writable.
    if (this.config.planMode) {
      const gate = planGate(call.function.name, args, ws);
      if (!gate.allowed) {
        onEvent({ type: "tool-result", name: call.function.name, result: gate.message, isError: true });
        return { text: gate.message, isError: true };
      }
    }

    // A tool's own check of whether it may run now (not something the user can approve past).
    const refusal = spec.refuse?.(args, ws);
    if (refusal) {
      const text = `ERROR: ${refusal}`;
      onEvent({ type: "tool-result", name: call.function.name, result: text, isError: true });
      return { text, isError: true };
    }

    const group = call.function.name.includes("__") ? call.function.name.split("__")[0] : null;
    const preApproved =
      this.sessionAllowed.has(call.function.name) || (group !== null && this.sessionAllowedGroups.has(group));

    if (spec.requiresApproval && !this.config.autonomousMode) {
      let req: ApprovalRequest;
      try {
        req = spec.describe
          ? spec.describe(args, ws)
          : {
              tool: call.function.name,
              summary: `Call ${call.function.name}`,
              detail: JSON.stringify(args, null, 2).slice(0, 2000),
            };
      } catch (e) {
        return { text: `ERROR: ${e instanceof Error ? e.message : e}`, isError: true };
      }
      // A call that spends the user's money (`paid`) is asked every time: no standing grant covers it, and it makes none.
      // Autonomous mode asks nothing, this included (the branch above): the 3D Suite, the only host of paid tools, never
      // runs its agents autonomous.
      if (!preApproved || req.paid) {
        // With this request's Stop: a host can withdraw the card when the request stops, and only this request's card.
        const decision = await requestApproval(req, this.abort?.signal);
        if (decision === "deny") {
          const result = "DENIED: the user rejected this action.";
          onEvent({ type: "tool-result", name: call.function.name, result, isError: true });
          return { text: result, isError: true };
        }
        if (decision === "allow-session" && !req.paid) {
          this.sessionAllowed.add(call.function.name);
          this.config.onApprovalGrant?.({ kind: "tool", value: call.function.name });
        }
        if (decision === "allow-group-session" && !req.paid) {
          if (group) {
            this.sessionAllowedGroups.add(group);
            this.config.onApprovalGrant?.({ kind: "group", value: group });
          } else {
            this.sessionAllowed.add(call.function.name); // no group → same as allow-session
            this.config.onApprovalGrant?.({ kind: "tool", value: call.function.name });
          }
        }
      }
    }

    // Snapshot the target file(s) before a mutating file tool runs, so the
    // turn can be undone. Reads (resolveSafe with mustExist) aren't journaled.
    if (call.function.name === "write_file" || call.function.name === "edit_file") {
      const rel = args.path;
      if (typeof rel === "string") {
        try {
          this.journal.snapshotFile(resolveSafe(ws, rel));
        } catch {
          // Path escapes/errors will surface from the tool run itself.
        }
      }
    }

    let result: string;
    let images: string[] | undefined;
    let modelImages: string[] | undefined;
    let isError = false;
    try {
      const out = await spec.run(args, ws);
      result = typeof out === "string" ? out : out.text;
      images = typeof out === "string" ? undefined : out.images;
      modelImages = typeof out === "string" ? undefined : out.modelImages;
      isError = result.startsWith("ERROR");
    } catch (e: unknown) {
      isError = true;
      result = e instanceof WorkspaceError ? `ERROR: ${e.message}` : `ERROR: ${String(e)}`;
    }
    // Auto-format the file the agent just wrote (best-effort, never fails the call).
    if (
      !isError &&
      this.config.formatFile &&
      (call.function.name === "write_file" || call.function.name === "edit_file") &&
      typeof args.path === "string"
    ) {
      try {
        await this.config.formatFile(args.path, ws);
      } catch {
        /* formatting is best-effort */
      }
    }
    onEvent({ type: "tool-result", name: call.function.name, result, isError, images });
    // A mutating tool that succeeded marks the workspace dirty so the loop can
    // verify; a failed/blocked/denied mutation never does.
    const mutated = spec.requiresApproval === true && !isError;
    return { text: result, modelImages, isError, mutated };
  }
}

/**
 * A `run_command` that transparently routes its argv through the selected
 * sandbox. `describe`/approval come from the base tool; only the spawn gains the
 * backend wrapper (parse + launchability checks are identical to the base).
 */
function makeSandboxedRunCommand(base: AgentTool, mode: SandboxMode, root: string): AgentTool {
  return {
    ...base,
    async run(args, ws) {
      const cmd = typeof args.command === "string" ? args.command : "";
      let argv: string[];
      try {
        argv = parseArgv(cmd);
        assertLaunchable(argv[0]);
      } catch {
        return base.run(args, ws); // base reports the parse/launch error
      }
      const wrapped = applySandbox(argv, mode, ws || root);
      const timeoutMs = Math.min(Number(args.timeout_seconds) || 0, 300) * 1000 || DEFAULT_CMD_TIMEOUT_MS;
      return runCommandArgv(wrapped.argv, ws || root, timeoutMs);
    },
  };
}

/** Escape a string for literal use inside a RegExp (for group-name matching). */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, (c) => "\\" + c);
}