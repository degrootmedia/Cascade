/**
 * Prompt caching for agent turns on the Anthropic Messages API (`cache_control` breakpoints).
 *
 * The API reads a request in a fixed order, tools, then system, then messages, and a breakpoint caches
 * everything up to and including the block it is on. At most four are allowed. Cascade puts them on:
 *  1. the last tool (1 hour): the tool definitions stay the same for the agent's life;
 *  2. the system block (1 hour): tools and instructions together (the Mograph skill is part of them);
 *  3. the previous request's last block, when nothing up to it has changed: a read point however many blocks
 *     this request adds (from a breakpoint the API looks back at most 20 blocks for an earlier entry);
 *  4. the last block of the request: what the next request reads.
 * 3 and 4 use the conversation's TTL: 1 hour by default, so a person's pause between requests does not throw
 * the cache away, or 5 minutes. The 1-hour ones come first, as the API requires.
 *
 * Only agent turns are marked, never one-off calls (compaction's notes, titles): writing to the cache costs
 * more than plain input, and a one-off call is never read back. Marked blocks are copies: the client keeps the
 * API's own blocks of earlier replies and sends them again, and a marker left on one would go out with every
 * later request (more than four is refused).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import type { AnthropicRequest } from "./anthropic.js";

export type CacheTtl = "5m" | "1h";

export interface PromptCacheOptions {
  /** How long the conversation stays cached between requests. Default 1 hour. */
  ttl?: CacheTtl;
}

/** A block of the messages: which turn, and which block in it. */
export interface BlockAt {
  turn: number;
  block: number;
}

type Marked = { cache_control?: Anthropic.CacheControlEphemeral | null };

export function cacheControl(ttl: CacheTtl): Anthropic.CacheControlEphemeral {
  return ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
}

/** Whether a breakpoint may go on this block (not on thinking, not on empty text). */
function markable(block: Anthropic.ContentBlockParam): boolean {
  if (block.type === "thinking" || block.type === "redacted_thinking") return false;
  return block.type !== "text" || block.text.trim().length > 0;
}

/** The last block of the request that can carry a breakpoint (the request always ends on a user turn). */
export function lastBlock(messages: Anthropic.MessageParam[]): BlockAt | null {
  for (let turn = messages.length - 1; turn >= 0; turn--) {
    const content = messages[turn].content;
    if (!Array.isArray(content)) continue;
    for (let block = content.length - 1; block >= 0; block--) if (markable(content[block])) return { turn, block };
  }
  return null;
}

const blockAt = (messages: Anthropic.MessageParam[], at: BlockAt): Anthropic.ContentBlockParam | undefined => {
  const content = messages[at.turn]?.content;
  return Array.isArray(content) ? content[at.block] : undefined;
};

/** Without its breakpoint, so a digest is the same whether a block was marked or not. */
function bare<T extends object>(value: T): T {
  if (!("cache_control" in value)) return value;
  const copy = { ...value } as T & Marked;
  delete copy.cache_control;
  return copy;
}

/** A digest of everything a request sends up to and including `at`: tools, system and messages. */
export function prefixDigest(request: AnthropicRequest, at: BlockAt): string | null {
  const block = blockAt(request.messages, at);
  if (!block) return null;
  const hash = createHash("sha256");
  hash.update(JSON.stringify(request.tools.map(bare)));
  hash.update(JSON.stringify(request.system.map(bare)));
  for (let turn = 0; turn < at.turn; turn++) {
    const m = request.messages[turn];
    hash.update(JSON.stringify([m.role, Array.isArray(m.content) ? m.content.map(bare) : m.content]));
  }
  const last = request.messages[at.turn];
  hash.update(JSON.stringify([last.role, (last.content as Anthropic.ContentBlockParam[]).slice(0, at.block + 1).map(bare)]));
  return hash.digest("hex");
}

const same = (a: BlockAt | null | undefined, b: BlockAt | null | undefined): boolean => !!a && !!b && a.turn === b.turn && a.block === b.block;

/**
 * The request with its breakpoints (see the top of this file). `previousTail` is where the previous request
 * ended, given only when nothing up to it has changed since. Arrays and blocks that get a marker are copies;
 * nothing of `request` is changed.
 */
export function withCacheBreakpoints(request: AnthropicRequest, ttl: CacheTtl = "1h", previousTail?: BlockAt | null): AnthropicRequest {
  const hour = cacheControl("1h");
  const tools = request.tools.length ? [...request.tools.slice(0, -1), { ...request.tools[request.tools.length - 1], cache_control: hour }] : request.tools;
  const system = request.system.length ? [...request.system.slice(0, -1), { ...request.system[request.system.length - 1], cache_control: hour }] : request.system;
  const tail = lastBlock(request.messages);
  const marks = [tail, same(previousTail, tail) ? null : previousTail].filter((at): at is BlockAt => !!at && !!blockAt(request.messages, at) && markable(blockAt(request.messages, at)!));
  const messages = [...request.messages];
  for (const at of marks) {
    const turn = messages[at.turn];
    const content = [...(turn.content as Anthropic.ContentBlockParam[])];
    content[at.block] = { ...content[at.block], cache_control: cacheControl(ttl) } as Anthropic.ContentBlockParam;
    messages[at.turn] = { ...turn, content } as Anthropic.MessageParam;
  }
  return { tools, system, messages };
}

/** Breakpoints in a request, in order: for tests and the log. */
export function breakpoints(request: { tools?: unknown[]; system?: unknown; messages?: Anthropic.MessageParam[] }): string[] {
  const out: string[] = [];
  const ttlOf = (b: Marked) => (b.cache_control ? (b.cache_control.ttl ?? "5m") : null);
  (request.tools ?? []).forEach((t, i) => ttlOf(t as Marked) && out.push(`tools[${i}] ${ttlOf(t as Marked)}`));
  if (Array.isArray(request.system)) request.system.forEach((b, i) => ttlOf(b as Marked) && out.push(`system[${i}] ${ttlOf(b as Marked)}`));
  (request.messages ?? []).forEach((m, t) => {
    if (Array.isArray(m.content)) m.content.forEach((b, i) => ttlOf(b as Marked) && out.push(`messages[${t}][${i}] ${ttlOf(b as Marked)}`));
  });
  return out;
}
