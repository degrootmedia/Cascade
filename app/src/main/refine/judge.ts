/**
 * The judge call: one request with a fresh context (no generation history), the pictures of the best so far and the
 * candidate side by side, strict JSON back. An answer that cannot be read is repaired once; every call's usage is
 * counted, failed ones included (a provider bills a call that errored after it ran).
 */
import { takeUsages, type ChatMessage, type ContentPart, type Usage } from "@core";
import { judgePrompt, parseVerdict, repairPrompt, type JudgeInput, type ParsedVerdict } from "../../shared/refine/brief.js";
import type { KnownRefs } from "../../shared/refine/findings.js";

export type CompleteOnce = (model: string, messages: ChatMessage[], maxTokens: number, signal?: AbortSignal) => Promise<{ text: string; usage: Usage }>;

export interface JudgePicture {
  label: string;
  /** A data URL. */
  url: string;
}

export interface JudgeCall {
  complete: CompleteOnce;
  model: string;
  input: JudgeInput;
  /** The pictures of each side, made the same way (same views, same timestamps); the goal's first, not scored. */
  pictures: { candidate: JudgePicture[]; incumbent?: JudgePicture[]; goal?: JudgePicture[] };
  refs: KnownRefs;
  unitIds: ReadonlySet<string>;
  signal: AbortSignal;
  /** Each call's usage, as it is billed (the meter's). */
  onUsage(u: Usage): void;
  /** Whether a further call still fits the loop's caps (the repair asks before it runs). */
  mayCall(): boolean;
}

/** The judge's answer size: scores and a handful of defects. */
export const JUDGE_MAX_TOKENS = 2500;

export async function callJudge(o: JudgeCall): Promise<ParsedVerdict> {
  const goal = o.pictures.goal ?? [];
  const { system, text, order } = judgePrompt({ ...o.input, goal: goal.length });
  const parts: ContentPart[] = [{ type: "text", text }];
  if (goal.length) {
    parts.push({ type: "text", text: "Goal (not scored):" });
    for (const p of goal) {
      parts.push({ type: "text", text: `Goal · ${p.label}` });
      parts.push({ type: "image_url", image_url: { url: p.url } });
    }
  }
  order.forEach((side, i) => {
    const letter = String.fromCharCode(65 + i);
    const pics = o.pictures[side] ?? [];
    parts.push({ type: "text", text: `Set ${letter}:` });
    for (const p of pics) {
      parts.push({ type: "text", text: `${letter} · ${p.label}` });
      parts.push({ type: "image_url", image_url: { url: p.url } });
    }
  });
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: parts },
  ];
  const ask = async (msgs: ChatMessage[]): Promise<string> => {
    try {
      const r = await o.complete(o.model, msgs, JUDGE_MAX_TOKENS, o.signal);
      o.onUsage(r.usage);
      return r.text;
    } catch (e) {
      for (const billed of takeUsages(e)) o.onUsage(billed);
      throw e;
    }
  };
  const opts = { rubric: o.input.rubric, order, refs: o.refs, unitIds: o.unitIds };
  const first = await ask(messages);
  const parsed = parseVerdict(first, opts);
  if (parsed.ok || o.signal.aborted || !o.mayCall()) return parsed;
  const second = await ask([...messages, { role: "assistant", content: first }, { role: "user", content: repairPrompt(parsed.error) }]);
  return parseVerdict(second, opts);
}
