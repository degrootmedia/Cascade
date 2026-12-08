/** Shared types for the Cascade agent core. */
import type { VerificationConfig, VerifyResult, VerifyRunner } from "./verify.js";
import type { SandboxMode } from "./sandbox.js";
import type { PromptCacheOptions } from "./anthropic-cache.js";
import type { RoutableSkill, SkillRoute } from "./skill-router.js";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** OpenAI-style multimodal content part. */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** A file attached to a user message (image, PDF, document, etc.). */
export interface Attachment {
  /** Data URL of the file (any MIME: `data:image/png;base64,…`, `data:application/pdf;base64,…`, …). */
  dataUrl: string;
  /** Original filename. */
  name: string;
  /** MIME type. */
  mime: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

/** Extract the plain-text portion of any message content. */
export function contentText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .map((p) => (p.type === "text" ? p.text : "[image]"))
    .join(" ");
}

/** MIME types whose bytes can be read as plain text by any frontier model. */
const INLINE_TEXT_MIMES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/x-csv",
  "text/tab-separated-values",
  "text/html",
  "text/xml",
  "text/css",
  "text/javascript",
  "text/x-tex",
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/yaml",
  "application/x-yaml",
  "application/sql",
]);

/** Cap for files inlined as text so a huge document can't blow up the context. */
const MAX_INLINE_TEXT_CHARS = 100_000;

/** Decode a `data:` URL into its raw text payload (base64 or percent-encoded). */
function decodeDataUrlText(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) return "";
  const header = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (header.includes(";base64")) {
    try {
      const bin = atob(body);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch {
      return "";
    }
  }
  try {
    return decodeURIComponent(body);
  } catch {
    return body;
  }
}

/**
 * Build the content parts for a user message with attachments. Images and
 * opaque media (PDF, office docs) pass through as OpenAI-style media parts
 * (`image_url` with a data URL — the only media part chat-completions speaks,
 * and how Gemini-style endpoints accept PDFs); plain-text documents are
 * inlined as a labeled text part so every model can read them.
 */
export function attachmentParts(text: string, attachments?: Attachment[]): ChatMessage["content"] {
  if (!attachments?.length) return text;
  const parts: ContentPart[] = [{ type: "text", text }];
  for (const a of attachments) {
    const base = a.mime.split(";")[0].trim().toLowerCase();
    if (base.startsWith("image/")) {
      parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
    } else if (INLINE_TEXT_MIMES.has(base)) {
      let body = decodeDataUrlText(a.dataUrl).trim();
      if (body.length > MAX_INLINE_TEXT_CHARS) {
        body = body.slice(0, MAX_INLINE_TEXT_CHARS) + "\n…(truncated — file too large to inline fully)";
      }
      if (body) parts.push({ type: "text", text: `\n[Attached file: ${a.name}]\n${body}` });
      else parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
    } else {
      // PDFs, office documents, etc. — the OpenAI-compatible endpoint decides
      // whether the model can ingest them.
      parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
    }
  }
  return parts;
}

/** How the app's own user turn with tool images begins (compaction tells it from the user's words by this). */
export const TOOL_IMAGES_TEXT = "Here is the visual output you requested. Review it and continue.";

/**
 * Content parts for a synthetic user turn carrying tool-produced images (the
 * model's on-demand view of a screenshot, a generated frame, or a reference).
 * The text part tells the model these are what it asked to see.
 */
export function toolImageContent(images: string[]): ChatMessage["content"] {
  const parts: ContentPart[] = [{ type: "text", text: TOOL_IMAGES_TEXT }];
  for (const url of images) parts.push({ type: "image_url", image_url: { url } });
  return parts;
}

export interface Usage {
  /** Whole prompt, cached tokens included. */
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  credits_used?: number;
  /** Part of the prompt read from the provider's prompt cache (Anthropic). */
  cache_read_input_tokens?: number;
  /** Part of the prompt written to the provider's prompt cache (Anthropic). */
  cache_creation_input_tokens?: number;
  /** Cost of this response in USD, when the provider's rates are known
   *  (Anthropic: priced from the one table in anthropic-rates.ts). */
  cost_usd?: number;
}

/** JSON-schema tool definition in OpenAI format. */
export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** An action awaiting user approval. */
export interface ApprovalRequest {
  tool: string;
  /** Human-readable description, e.g. "Write 240 chars to notes/summary.md" */
  summary: string;
  /** Full detail for display: file diff, command text, etc. */
  detail: string;
  /**
   * The call spends the user's money (a Tripo Studio job): asked every time. The card offers no "Always", and an
   * "Always" answer counts as once. An agent in autonomous mode asks nothing, so a host never runs paid tools in one.
   */
  paid?: boolean;
}

export type ApprovalDecision =
  | "allow"
  | "allow-session" // this tool, rest of session
  | "allow-group-session" // all tools sharing this tool's server prefix (e.g. openart__*)
  | "deny";

/** Events emitted by the agent loop, consumed by CLI or UI. */
export type AgentEvent =
  | { type: "text-delta"; text: string }
  | { type: "text-done"; text: string }
  | { type: "tool-start"; call: { name: string; args: Record<string, unknown> } }
  | { type: "tool-result"; name: string; result: string; isError: boolean; images?: string[] }
  /** One model call of the agent loop finished; `model` is the one that answered it. */
  | { type: "turn-done"; usage: Usage; model?: string }
  /** A model call whose cost is counted with no turn-done: compaction's notes, or an agent step that failed after
   *  the provider billed it (cut off, refused, empty). */
  | { type: "usage"; purpose: "compaction" | "agent"; model: string; usage: Usage }
  | { type: "agent-done"; finalText: string; totalCredits: number }
  | { type: "group-enabled"; group: string }
  /** `tone`: "caution" is a warning, "info" is neither a warning nor an error (a compaction). `detail`: more,
   *  shown when the notice is opened (a compaction's notes). Without a tone a notice reads as an error. */
  | { type: "notice"; text: string; tone?: "caution" | "info"; detail?: string }
  | { type: "error"; message: string }
  | { type: "verification-start"; commands: string[] }
  | { type: "verification-result"; results: VerifyResult[] }
  | { type: "repair-round"; round: number; max: number }
  | { type: "verification-exhausted"; rounds: number };

/** Rich tool result: text goes to the model; images (data URLs) go to the UI. */
export interface ToolRunResult {
  text: string;
  images?: string[];
  /**
   * Images (data URLs) the MODEL should receive. Distinct from `images`, which
   * is UI-only: this is fed back into the conversation as a synthetic user
   * message so the model can actually see the tool's visual output (a
   * screenshot, a generated frame, a reference). Only honored when
   * `AgentConfig.visionEnabled` — a non-vision model must never receive image
   * parts. Tools that don't set it behave exactly as before.
   */
  modelImages?: string[];
}

/** A tool the agent can call. Built-ins and MCP wrappers share this shape. */
export interface AgentTool {
  definition: ToolDefinition;
  requiresApproval: boolean;
  /** Build the approval request shown to the user (approval-gated tools). */
  describe?: (args: Record<string, unknown>, workspaceRoot: string) => ApprovalRequest;
  /** A reason this call may not run now, checked before the user is asked and in autonomous mode too; the call
   *  then fails with it. Null or absent: it may run. */
  refuse?: (args: Record<string, unknown>, workspaceRoot: string) => string | null;
  run: (args: Record<string, unknown>, workspaceRoot: string) => Promise<string | ToolRunResult>;
}

export interface SkillMeta {
  name: string;
  description: string;
  /** Namespace the skill lives under ("spec", "oracle", "code", …). Flat
   *  skills have none. Grouped into sections in the system prompt so the
   *  model knows how to treat each kind (follow closely vs. adapt vs. use
   *  on demand). */
  namespace?: string;
  /** How the model should treat the skill. Sequential skills produce
   *  artifacts and are followed closely; advisory skills adapt to context;
   *  utility skills are reached for on demand. Defaults to "utility". */
  kind?: "sequential" | "advisory" | "utility";
  /** Trigger phrases — surfaced as routing hints (not enforced) so the
   *  model knows which skill matches a user request. */
  triggers?: string[];
}

/** The mutating tools the agent may not call while plan mode is on. */
export const PLAN_GATED_TOOLS = ["write_file", "edit_file", "run_command"];

export interface AgentConfig {
  apiKey: string;
  model: string;
  baseUrl?: string;
  /**
   * Cheap background model used for compaction (titles come through
   * suggestChatTitle). Resolved per provider by the app from its model list
   * (the cheapest usable model); falls back to `model` when omitted.
   */
  helperModel?: string;
  /** Folder the agent may touch; omitted in pure-chat mode. */
  workspaceRoot?: string;
  maxIterations?: number;
  /**
   * Prompt caching of the agent's requests, on endpoints that speak the Anthropic API (others ignore it):
   * `ttl` is how long the conversation stays cached between requests (default 1 hour). Off when unset.
   */
  promptCache?: PromptCacheOptions | false;
  /**
   * Compact the conversation above this many tokens (estimated at 4 characters a token). Checked when a request
   * starts, on the turns before it; the request's own steps are folded only past twice this. Default 30,000.
   */
  compactAtTokens?: number;
  /**
   * Explicit skill routing (skill-router.ts): the skills a request can load by naming them, or by a trigger
   * phrase of one marked for that; `load` reads a skill's instructions; `onRoute` hears of each one loaded.
   * Without it, skills are only ever loaded by the model through read_skill.
   */
  skillRouting?: { skills: RoutableSkill[]; load(label: string): string | null; onRoute?(route: SkillRoute): void };
  /** Pure chat: no tools, no workspace, minimal prompt — web-chat-like. */
  pureChat?: boolean;
  /**
   * Reviewer mode: READ-ONLY by construction. Only read_file, list_directory,
   * glob and grep exist; write_file, edit_file, run_command, extraTools and
   * lazyTools are never registered, so the model has no way to call them.
   */
  reviewerMode?: boolean;
  /**
   * Plan mode: the agent researches and writes a written plan, but cannot
   * mutate the workspace (write/edit/run_command are gated) until the user
   * reviews and approves the plan. Enforced in the loop, not just prompted.
   */
  planMode?: boolean;
  /**
   * Autonomous mode: the user has granted full permission for this chat, so the
   * approval gate is skipped entirely. Every tool still emits its
   * tool-start/tool-result events and file mutations are still journaled for
   * undo — only the interactive prompt is omitted. Plan mode is a separate,
   * structural gate and is always enforced first.
   */
  autonomousMode?: boolean;
  /**
   * The active model can see images. When true, a tool that returns
   * `ToolRunResult.modelImages` has them attached to the conversation (as a
   * synthetic user turn) so the model can inspect its visual output. Default
   * false — a non-vision model is never sent image parts.
   */
  visionEnabled?: boolean;
  /**
   * Tool names already granted "always allow" for this session (persisted by
   * the host session so a rebuilt agent doesn't lose them).
   */
  initialAllowedTools?: string[];
  /**
   * MCP server prefixes (e.g. "openart") already granted "allow all" for this
   * session. Seeded alongside `initialAllowedTools` on rebuild.
   */
  initialAllowedGroups?: string[];
  /**
   * Called when the user grants "always allow" for a tool or a whole MCP
   * group, so the host can persist the grant on the session.
   */
  onApprovalGrant?: (grant: { kind: "tool" | "group"; value: string }) => void;
  /**
   * Automated verification feedback: after a successful mutating tool call the
   * loop runs these checks once per iteration and, on failure, feeds a compact
   * summary back so the model can self-correct (bounded by `maxRepairRounds`).
   * Omitted ⇒ the loop behaves exactly as before (no verification events).
   */
  verification?: VerificationConfig;
  /**
   * Resolver used when `verification` is not statically configured: called at
   * most once, on the first successful mutation, so the host can detect the
   * workspace's checks and obtain the user's consent before any auto-run.
   * Returning null leaves verification off for this agent.
   */
  resolveVerification?: () => Promise<VerificationConfig | null>;
  /**
   * Auto-format seam: called with the workspace-relative path after a
   * successful write_file/edit_file. Omitted ⇒ no formatting (loop unchanged).
   */
  formatFile?: (relPath: string, workspaceRoot: string) => Promise<boolean>;
  /** Injectable runner for verification (defaults to `runVerification`). */
  verificationRunner?: VerifyRunner;
  /**
   * Names of already-configured checks, surfaced in the system prompt so the
   * model knows they exist and will run after edits (feed-forward). Does not
   * enable anything by itself — `verification`/`resolveVerification` does.
   */
  verificationCommands?: string[];
  /**
   * Optional OS-level sandbox for command execution (`run_command` and
   * verification). Default "none" — approval + shell:false, NOT OS isolation.
   * An unavailable backend is reported to the user and never silently faked.
   */
  sandbox?: SandboxMode;
  /**
   * A host surface with its own instructions and its own tools (the Mograph
   * Assistant). `systemPrompt` replaces the Cascade base prompt, and only the
   * named built-in tools are registered next to `extraTools`: with none named,
   * the agent has no file or command tool at all. Omitted ⇒ nothing changes.
   */
  surface?: { systemPrompt: string; builtinTools?: string[] };
  /** Agent persona prompt injected before the Cascade base prompt. */
  agentPrompt?: string;
  /** Skills advertised in the system prompt; content is fetched via a read_skill tool. */
  skills?: SkillMeta[];
  /** Additional tools (e.g. MCP server tools) merged with the built-ins. */
  extraTools?: Record<string, AgentTool>;
  /**
   * On-demand tools (e.g. large/rarely-used MCP sets like OpenArt).
   * Excluded from the default model payload; attached automatically the
   * moment the user asks for them by name. Keeps requests lean.
   */
  lazyTools?: Record<string, AgentTool>;
  /**
   * One-line advertising for each on-demand group, shown in the system prompt
   * so the model knows the capability exists and requires explicit request.
   * `name` matches the tool prefix (the server prefix, e.g. "openart").
   */
  lazyGroupNotes?: Array<{ name: string; hint: string }>;
  /**
   * The host's log, for diagnosis: before each model request one line on what
   * is sent (message counts and sizes, how many are the user's own and whether
   * they are whole), and one line each time compaction runs or fails. Counts
   * only, never the conversation's text. Omitted ⇒ nothing is logged.
   */
  log?: (line: string) => void;
  /**
   * Called before any mutating action. Return a decision. `signal` is the running request's Stop: aborted by stop(),
   * so the host can withdraw this request's card (denied) and leave other requests' cards alone.
   */
  requestApproval: (req: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>;
  onEvent: (event: AgentEvent) => void;
}
