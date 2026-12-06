/**
 * Context compaction: when the conversation grows past a budget, older steps
 * are folded into notes written by a cheap model, so long sessions fit the
 * context window and do not resend everything forever.
 *
 * What the user wrote is never folded. Their messages stay in the
 * conversation, word for word and in order, for the whole session: only what
 * the agent did (its replies, tool calls and their results) becomes notes. An
 * exceptionally long paste may be shortened, with a mark where text is left
 * out, and pictures or files attached to older messages are not sent again.
 *
 * Why: until 2026-12-04 every old message was cut to 1,000 characters,
 * summarized and removed. A 1,547 character brief for five shots lost
 * everything after 0:06, while the chat still showed it whole.
 */
import { ChatClient } from "./chat.js";
import { GOAL_CONTINUATION_OPENING } from "./goal.js";
import { takeUsages } from "./llm-error.js";
import { SKILL_HEADER, routedSkillOf } from "./skill-router.js";
import { VERIFY_FEEDBACK_OPENING } from "./verify.js";
import { TOOL_IMAGES_TEXT, contentText, type ChatMessage, type ContentPart, type Usage } from "./types.js";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Characters to a token, for the estimates here (the API's own count is in each reply's usage). */
export const CHARS_PER_TOKEN = 4;
/** Compact above this many tokens unless the host sets its own threshold (AgentConfig.compactAtTokens). */
export const DEFAULT_COMPACT_TOKENS = 30_000;
/** Budget for what can be folded: everything since the last compaction (the user's new messages too, since a
 *  long paste fills the window like anything else), at ~4 characters a token. */
export const DEFAULT_CHAR_BUDGET = DEFAULT_COMPACT_TOKENS * CHARS_PER_TOKEN;

/** Never fold the most recent messages. */
const KEEP_RECENT = 8;

/** Compact once more pictures than this are in the history, whatever they weigh: above 20 in a request the
 *  Anthropic API refuses any picture larger than 2000 px a side (a photo the user attaches can be), and each is sent
 *  again with every request until it is folded. Checked before every request. */
const MAX_PICTURES = 20;

/** The user's earlier messages together are kept up to this many characters. The first one, usually the brief,
 *  has the first 100,000 of them to itself; past that, only the longest messages are shortened. */
const KEPT_TEXT_BUDGET = 160_000;
const FIRST_MESSAGE_BUDGET = 100_000;

/** The most the summarizer reads; past it, the longest lines are shortened. */
const SUMMARY_INPUT_BUDGET = 60_000;

/** Output budget for the notes (about 500 words, with room for a model that thinks first). */
export const SUMMARY_MAX_TOKENS = 4000;

/** How the notes that stand in for folded steps begin. */
export const NOTES_HEADER = "[Notes from Cascade: earlier steps of this conversation were compacted to save space]";
/** Where the model-written part of the notes begins. */
const NOTES_START = "\n\nNotes:\n";
/** Where the app's own record of the folded steps begins, after the model's notes (see CompactionRecord). */
export const RECORD_HEADER = "[Kept by Cascade from the folded steps themselves, not from the notes above, so nothing in it was left out]";
/** How compaction's notes began before 2026-12-04, when it also removed the user's messages. */
export const OLD_SUMMARY_HEADER = "[Conversation summary — earlier turns were compacted to save context]";

/** Put in front of an earlier message of the user's that compaction has kept. */
export const EARLIER_MARK = "[Earlier message from the user]";
/** Where a very long message was shortened. Carries no count, so shortening twice never makes it wrong. */
export const SHORTENED_MARK = "[... part of this message was left out here to save space; the whole message is in the chat ...]";

/** What the app attaches below a user's message about the thing being worked on (the Mograph project state).
 *  Only the newest copy is current, so compaction drops it from older messages. */
export const APP_CONTEXT_MARK = "[Project state, added by the app]";

/** Put in the history when the user stops a request, so the next one is not taken as a continuation of it. Hosts
 *  also save it at the start of a request, so a request the app was closed during reads the same way. */
export const STOPPED_NOTE = "(This request was not finished: the user stopped it, or the app was closed while it ran.)";

/**
 * What to add to a history when the user stops the request it ends with: a result for each tool call still
 * running (a call without one is refused by the API) and STOPPED_NOTE. Nothing when it is already marked.
 */
export function stopMessages(history: ChatMessage[]): ChatMessage[] {
  const last = history[history.length - 1];
  if (last?.role === "assistant" && last.content === STOPPED_NOTE) return [];
  const out: ChatMessage[] = [];
  let at = history.length - 1;
  while (at >= 0 && history[at].role === "tool") at--;
  const calls = at >= 0 ? (history[at].tool_calls ?? []) : [];
  const answered = new Set(history.slice(at + 1).map((m) => m.tool_call_id));
  for (const c of calls) if (!answered.has(c.id)) out.push({ role: "tool", tool_call_id: c.id, content: "Not finished: the user stopped the request. What this tool did is unknown." });
  out.push({ role: "assistant", content: STOPPED_NOTE });
  return out;
}

/** User-role messages the app writes itself, by how they begin. Everything else in a user turn is the user's. */
const APP_WRITTEN = [NOTES_HEADER, OLD_SUMMARY_HEADER, TOOL_IMAGES_TEXT, VERIFY_FEEDBACK_OPENING, GOAL_CONTINUATION_OPENING, SKILL_HEADER];

function firstText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content?.find((p): p is Extract<ContentPart, { type: "text" }> => p.type === "text")?.text ?? "";
}

/** Whether this is a message the user wrote (rather than one the app added for the model). */
export function isFromUser(m: ChatMessage): boolean {
  if (m.role !== "user") return false;
  const text = firstText(m.content).trimStart();
  return !APP_WRITTEN.some((opening) => text.startsWith(opening));
}

/** A message that starts a turn: the user's, or the app's own to continue an active goal, which stands in for one. */
function startsTurn(m: ChatMessage): boolean {
  return isFromUser(m) || (m.role === "user" && firstText(m.content).trimStart().startsWith(GOAL_CONTINUATION_OPENING));
}

/** Notes written by a compaction, either kind. */
function isNotes(m: ChatMessage): boolean {
  const text = m.role === "user" ? firstText(m.content) : "";
  return text.startsWith(NOTES_HEADER) || text.startsWith(OLD_SUMMARY_HEADER);
}

/** Already in the form compaction leaves it in: an earlier message of the user's, or notes. */
function isCompacted(m: ChatMessage): boolean {
  return isNotes(m) || (m.role === "user" && typeof m.content === "string" && m.content.startsWith(EARLIER_MARK));
}

/** What the user typed in a message (and the text of files they attached), without what the app put around it. */
function userText(m: ChatMessage): string {
  const texts = typeof m.content === "string" ? [m.content] : (m.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : []));
  let text = texts.join("\n\n");
  if (text.startsWith(EARLIER_MARK)) text = text.slice(EARLIER_MARK.length).replace(/^\n/, "");
  return withoutAppContext(text);
}

/** A message's text without the block the app adds after the user's words (APP_CONTEXT_MARK and what follows). */
export function withoutAppContext(text: string): string {
  const context = text.lastIndexOf(`\n\n${APP_CONTEXT_MARK}`);
  return context >= 0 ? text.slice(0, context) : text;
}

/** Pictures and other files attached to a message. */
const attachedFiles = (m: ChatMessage): number => (Array.isArray(m.content) ? m.content.filter((p) => p.type !== "text").length : 0);

/** Whether the conversation holds more pictures than a request should carry (the agent then compacts first). */
export function tooManyPictures(messages: ChatMessage[]): boolean {
  return messages.reduce((n, m) => n + attachedFiles(m), 0) > MAX_PICTURES;
}

/**
 * What a part weighs. A picture or file counts about what a small one costs in tokens, and by its size once it
 * is big, so that a few large files still trigger compaction before a request is too big to send. (Counting
 * every picture at its base64 length made one screenshot exceed the whole budget.)
 */
function partSize(p: ContentPart): number {
  return p.type === "text" ? p.text.length : Math.max(1_800, Math.round(p.image_url.url.length / 100));
}

export function historySize(messages: ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    n += typeof m.content === "string" ? m.content.length : (m.content ?? []).reduce((sum, p) => sum + partSize(p), 0);
    if (m.tool_calls) n += JSON.stringify(m.tool_calls).length;
  }
  return n;
}

/** The longest length that lets all of `lengths` fit in `total`: only the longest are cut, all to that length. */
export function fairLimit(lengths: number[], total: number): number {
  const sorted = [...lengths].sort((a, b) => a - b);
  let left = total;
  for (let i = 0; i < sorted.length; i++) {
    const share = left / (sorted.length - i);
    if (sorted[i] > share) return Math.max(0, Math.floor(share));
    left -= sorted[i];
  }
  return Infinity;
}

/** `at`, moved so a cut there does not split a character made of two code units (an emoji): back by one, or
 *  forward by one when the cut starts a tail. Half a character makes the request invalid JSON for the API. */
function boundary(text: string, at: number, forward = false): number {
  const code = text.charCodeAt(at - 1);
  if (at <= 0 || at >= text.length || code < 0xd800 || code > 0xdbff) return at;
  return forward ? at + 1 : at - 1;
}

/** `text` cut to at most `limit` characters: its beginning and its end, with a mark where the middle was (only
 *  its beginning when the limit leaves no room for the mark). */
export function shorten(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = limit - SHORTENED_MARK.length - 2;
  if (room <= 0) return text.slice(0, boundary(text, Math.max(0, limit)));
  const head = Math.ceil(room * 0.7);
  return `${text.slice(0, boundary(text, head))}\n${SHORTENED_MARK}\n${text.slice(boundary(text, text.length - (room - head), true))}`;
}

/** The user's earlier messages as they are kept: the first one of the conversation (usually the brief) up to
 *  FIRST_MESSAGE_BUDGET, the others shortened, longest first, to fit what is left of KEPT_TEXT_BUDGET. */
function keptTexts(texts: string[], startsConversation: boolean): string[] {
  const first = texts.length && startsConversation ? Math.min(texts[0].length, FIRST_MESSAGE_BUDGET) : 0;
  const limit = fairLimit((first ? texts.slice(1) : texts).map((t) => t.length), KEPT_TEXT_BUDGET - first);
  return texts.map((t, i) => shorten(t, i === 0 && first ? FIRST_MESSAGE_BUDGET : limit));
}

export interface CompactionStats {
  /** Messages replaced by the notes (the user's messages are not among them). */
  folded: number;
  foldedChars: number;
  /** All of the user's messages in the conversation, every one of them kept. */
  userMessages: number;
  /** How many of them are above the notes (the rest are among the recent steps below them). */
  above: number;
  /** How many of them were too long to keep whole. */
  shortened: number;
  /** Pictures and files on those messages that are no longer sent. */
  filesDropped: number;
  /** Of the folded messages, how many were steps of the request in progress (only past twice the threshold). */
  ofCurrent?: number;
}

/**
 * What the app keeps from the folded steps next to the notes, so that it does not depend on how good they are.
 * Carried forward: each compaction adds to the one before.
 */
export interface CompactionRecord {
  /** Paths, addresses and ids in the folded tool calls' arguments, each with the tools that used it; oldest first. */
  used: Array<{ value: string; tools: string[] }>;
  /** Skills the model read. */
  skills: string[];
  goal: { text: string; status: string } | null;
  /** The unfinished items of the newest to-do list, as "[status] text". */
  todos: string[];
}

const RECORD_LIST_MAX = 100;
const RECORD_ITEM_MAX = 160;
/** Argument names that hold a path, an address or an id. */
const PATH_KEY = /^(path|paths|file|files|filepath|file_path|filename|dir|directory|folder|cwd|src|source|dest|destination|target|output|url|uri|href)$/i;
const ID_KEY = /(^id|_id|[a-z]Id|_ids|[a-z]Ids|^ids)$/;
const FINISHED = new Set(["done", "completed", "complete", "cancelled", "canceled"]);
const USED_HEADING = "Paths, addresses and ids the folded steps used (with the tools that used them):";
const SKILLS_HEADING = "Skills read:";
const TODOS_HEADING = "Unfinished items of the to-do list:";

const emptyRecord = (): CompactionRecord => ({ used: [], skills: [], goal: null, todos: [] });
const oneLine = (s: string): string => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > RECORD_ITEM_MAX ? `${line.slice(0, boundary(line, RECORD_ITEM_MAX - 1))}…` : line;
};
const parseArgs = (json: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(json || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** A file path under any argument name ("value": "assets/logo-dark.png"): a folder and a file extension, no spaces. */
const looksLikeFile = (v: unknown): boolean => typeof v === "string" && v.length <= 260 && /[/\\]/.test(v) && /^[^\s"'<>|]+\.[A-Za-z0-9]{1,5}$/.test(v);

/** Every key and value in a tool call's arguments, nested ones too (Mograph's spec: elements[].id, ops[].path),
 *  down to a few levels. A list's items are visited under the list's own key (references: ["a.png"]). */
function walkArgs(value: unknown, visit: (key: string, value: unknown) => void, depth = 0, key?: string): void {
  if (depth > 6 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (key !== undefined && (typeof item !== "object" || item === null)) visit(key, item);
      walkArgs(item, visit, depth + 1, key);
    }
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    visit(k, v);
    walkArgs(v, visit, depth + 1, k);
  }
}

/** The record a compaction keeps: `previous` (the one in the notes being folded again), plus what `folded` used;
 *  the to-do list and the goal as they stand in `history` (the newest wins, the record's if none is in it). */
function buildRecord(previous: CompactionRecord, folded: ChatMessage[], history: ChatMessage[]): CompactionRecord {
  const used = new Map(previous.used.map((u) => [u.value, new Set(u.tools)]));
  const skills = new Set(previous.skills);
  const use = (value: unknown, tool: string) => {
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v !== "string" || !v.trim() || v.length > 1_000 || /\n/.test(v.trim())) continue;
      const key = oneLine(v);
      const tools = used.get(key) ?? new Set<string>();
      used.delete(key); // to the end: the newest are kept when the list is full
      used.set(key, tools.add(tool));
    }
  };
  for (const m of folded) {
    const routed = routedSkillOf(m);
    if (routed) skills.add(oneLine(routed));
    for (const c of m.tool_calls ?? []) {
      const name = c.function.name;
      const args = parseArgs(c.function.arguments);
      if (name === "read_skill" && typeof args.name === "string") skills.add(oneLine(args.name));
      // The to-do list is kept on its own (its items' ids are list numbers, not anything's address).
      if (name === "todo_write") continue;
      walkArgs(args, (key, value) => {
        if (PATH_KEY.test(key) || ID_KEY.test(key) || looksLikeFile(value)) use(value, name);
      });
    }
  }
  let todos = previous.todos;
  let goal = previous.goal;
  for (const m of history) {
    for (const c of m.tool_calls ?? []) {
      const args = parseArgs(c.function.arguments);
      if (c.function.name === "todo_write" && Array.isArray(args.items)) {
        todos = args.items
          .filter((i): i is { text: string; status?: string } => !!i && typeof (i as { text?: unknown }).text === "string")
          .filter((i) => !FINISHED.has(String(i.status ?? "").toLowerCase()))
          .map((i) => `[${oneLine(String(i.status ?? "todo"))}] ${oneLine(i.text)}`)
          .slice(0, 50);
      } else if (c.function.name === "goal_set" && typeof args.goal === "string") {
        goal = { text: oneLine(args.goal), status: "active" };
      } else if (c.function.name === "goal_update_status" && goal && typeof args.status === "string") {
        goal = { ...goal, status: oneLine(args.status) };
      }
    }
  }
  return {
    used: [...used].slice(-RECORD_LIST_MAX).map(([value, tools]) => ({ value, tools: [...tools] })),
    skills: [...skills].slice(-RECORD_LIST_MAX),
    goal,
    todos,
  };
}

/** The records of several notes, oldest first, as one. */
function mergeRecords(records: CompactionRecord[]): CompactionRecord {
  const out = emptyRecord();
  const used = new Map<string, Set<string>>();
  for (const r of records) {
    for (const u of r.used) {
      const tools = used.get(u.value) ?? new Set<string>();
      used.delete(u.value);
      used.set(u.value, new Set([...tools, ...u.tools]));
    }
    out.skills = [...new Set([...out.skills, ...r.skills])];
    if (r.goal) out.goal = r.goal;
    if (r.todos.length) out.todos = r.todos;
  }
  out.used = [...used].map(([value, tools]) => ({ value, tools: [...tools] }));
  return out;
}

/** The record as the notes carry it (nothing when it is empty). */
function formatRecord(r: CompactionRecord): string {
  const goal = r.goal && !FINISHED.has(r.goal.status.toLowerCase()) ? `Goal: ${r.goal.text} (status: ${r.goal.status})` : "";
  const sections = [
    r.used.length ? `${USED_HEADING}\n${r.used.map((u) => `- ${u.value} (${u.tools.join(", ")})`).join("\n")}` : "",
    r.skills.length ? `${SKILLS_HEADING}\n${r.skills.map((s) => `- ${s}`).join("\n")}` : "",
    goal,
    r.todos.length ? `${TODOS_HEADING}\n${r.todos.map((t) => `- ${t}`).join("\n")}` : "",
  ].filter(Boolean);
  return sections.length ? `${RECORD_HEADER}\n${sections.join("\n")}` : "";
}

/** The record in a notes message, read back (empty for notes without one). */
export function recordOf(m: ChatMessage): CompactionRecord {
  const text = firstText(m.content);
  const at = text.indexOf(RECORD_HEADER);
  const r = emptyRecord();
  if (at < 0) return r;
  let section = "";
  for (const line of text.slice(at + RECORD_HEADER.length).split("\n")) {
    if (line === USED_HEADING || line === SKILLS_HEADING || line === TODOS_HEADING) section = line;
    else if (line.startsWith("Goal: ")) {
      const g = /^Goal: (.*) \(status: ([^()]*)\)$/.exec(line);
      r.goal = g ? { text: g[1], status: g[2] } : { text: line.slice(6), status: "active" };
      section = "";
    } else if (line.startsWith("- ")) {
      const item = line.slice(2);
      if (section === USED_HEADING) {
        const u = /^(.*) \(([^()]*)\)$/.exec(item);
        r.used.push(u ? { value: u[1], tools: u[2].split(", ").filter(Boolean) } : { value: item, tools: [] });
      } else if (section === SKILLS_HEADING) r.skills.push(item);
      else if (section === TODOS_HEADING) r.todos.push(item);
    }
  }
  return r;
}

export interface CompactionPlan {
  system: ChatMessage;
  /** Everything older than the recent steps, in order: what the notes must cover. */
  toSummarize: ChatMessage[];
  /** The user's messages from that older part, in order, as they are kept. */
  kept: ChatMessage[];
  /** The recent steps, untouched. */
  recent: ChatMessage[];
  /** What the app keeps next to the notes (see CompactionRecord). */
  record: CompactionRecord;
  stats: CompactionStats;
}

/**
 * Decide what to compact. Null when what was added since the last compaction is within budget, or when there is
 * too little old enough to fold to be worth a model call. Never splits a tool call from its results: the cut
 * point moves earlier until it lands after a completed exchange. `requestSkill` is the routed skill the request
 * in progress follows: its newest copy is kept even when an earlier request loaded it.
 */
export function planCompaction(messages: ChatMessage[], budget = DEFAULT_CHAR_BUDGET, requestSkill: string | null = null): CompactionPlan | null {
  const [system, ...rest] = messages;
  const fromUser = rest.filter(isFromUser);
  // The request being worked on (the newest that started a turn) stays exactly as it is, so compaction can't make
  // it smaller and it does not count toward the budget: counting it would compact again every few steps.
  const turns = rest.filter(startsTurn);
  const current = turns[turns.length - 1];
  // Steps of the request in progress come after it (folded only when they pass twice the threshold).
  const currentAt = current ? rest.indexOf(current) : rest.length;
  // A skill the request in progress follows stays with it, as the request does: the one loaded after it, or the
  // newest copy of the one it asked for again. Neither can be folded, so neither counts.
  const followed = requestSkill ? [...rest].reverse().find((m) => routedSkillOf(m) === requestSkill) : undefined;
  const ownSkill = (m: ChatMessage) => m === followed || (rest.indexOf(m) > currentAt && routedSkillOf(m) !== null);
  const counts = (m: ChatMessage) => !isCompacted(m) && m !== current && !ownSkill(m);
  const pictures = tooManyPictures(rest);
  if (historySize(rest.filter(counts)) <= budget && !pictures) return null;
  if (rest.length <= KEEP_RECENT) return null;

  let cut = rest.length - KEEP_RECENT;
  // Don't cut between an assistant tool_calls message and its tool results.
  while (cut > 0 && rest[cut].role === "tool") cut--;
  if (cut <= 0) return null;
  const old = rest.slice(0, cut);
  // Not worth a model call when little is left to fold, unless there are pictures to stop sending.
  const picturesToDrop = old.some((m) => m !== current && attachedFiles(m) > 0);
  if (historySize(old.filter(counts)) < budget / 10 && !(pictures && picturesToDrop)) return null;

  const earlier = old.filter((m) => isFromUser(m) && m !== current);
  const texts = earlier.map(userText);
  const keptText = keptTexts(texts, earlier[0] === fromUser[0]);
  let shortened = 0;
  let filesDropped = 0;
  const keptForm = new Map<ChatMessage, ChatMessage>();
  earlier.forEach((m, i) => {
    const text = texts[i];
    const kept = keptText[i];
    if (kept.length < text.length || text.includes(SHORTENED_MARK)) shortened++;
    const files = attachedFiles(m);
    filesDropped += files;
    const note = files ? `\n[${files === 1 ? "A picture or file" : `${files} pictures or files`} attached to this message ${files === 1 ? "is" : "are"} no longer included.]` : "";
    keptForm.set(m, { role: "user", content: `${EARLIER_MARK}\n${kept}${note}` });
  });
  const kept = old.filter((m) => keptForm.has(m) || m === current || ownSkill(m)).map((m) => keptForm.get(m) ?? m);
  const folded = old.filter((m) => !isFromUser(m) && !isNotes(m) && m !== current && !ownSkill(m));
  const ofCurrent = folded.filter((m) => rest.indexOf(m) > currentAt).length;
  const record = buildRecord(mergeRecords(old.filter(isNotes).map(recordOf)), folded, rest);
  return {
    system,
    toSummarize: old,
    kept,
    recent: rest.slice(cut),
    record,
    stats: { folded: folded.length, foldedChars: historySize(folded), userMessages: fromUser.length, above: kept.length, shortened, filesDropped, ofCurrent },
  };
}

const SUMMARY_INSTRUCTIONS =
  "Write notes that let an AI agent continue the conversation below, which is being shortened to save space. " +
  "The user's own messages are kept word for word next to your notes: do not repeat them. " +
  "Use exactly these five headings, in this order, each on its own line, and write 'none' under one with nothing to say:\n" +
  "Done: what has been done for each of the user's requests.\n" +
  "Decisions: decisions and their reasons, including what the user chose with short replies such as 'option 1' or 'no'.\n" +
  "Files and ids: every file, address and object created, changed or relied on, with its path or id.\n" +
  "Problems and fixes: problems found and how they were fixed.\n" +
  "Unfinished: what is unfinished or was promised, and the next step.\n" +
  "Under 600 words. " +
  `Where a line shows ${SHORTENED_MARK}, these notes' input was shortened there: it is not something the user did, never mention it.`;

/** The text of earlier notes, without the app's header. (Old-style notes were written by a model alone, so a
 *  "Notes:" line in them is theirs.) */
function notesBody(m: ChatMessage): string {
  const full = firstText(m.content);
  // The app's record is not the model's: it is carried forward on its own (recordOf).
  const record = full.indexOf(`\n\n${RECORD_HEADER}`);
  const text = record >= 0 ? full.slice(0, record) : full;
  const start = text.startsWith(NOTES_HEADER) ? text.indexOf(NOTES_START) : -1;
  return start >= 0 ? text.slice(start + NOTES_START.length) : text.slice(text.startsWith(OLD_SUMMARY_HEADER) ? OLD_SUMMARY_HEADER.length : 0).trim();
}

/**
 * The request that asks the cheap model for notes on `toSummarize`. Earlier notes go in whole: they are the only
 * record of the steps they replaced, and are at most SUMMARY_MAX_TOKENS long. The user's messages an earlier
 * compaction kept are left out: they stay next to the new notes, and the earlier notes cover them. Everything
 * else shares what is left of SUMMARY_INPUT_BUDGET.
 */
export function summaryPrompt(toSummarize: ChatMessage[]): ChatMessage[] {
  const keptBefore = toSummarize.filter((m) => !isNotes(m) && isCompacted(m)).length;
  const items = toSummarize.flatMap((m): { line: string; whole: boolean }[] => {
    if (isNotes(m)) return [{ line: `[notes from an earlier compaction] ${notesBody(m)}`, whole: true }];
    if (isCompacted(m)) return [];
    // A routed skill's instructions are the skill's, not something that happened: they leave with the fold.
    const skill = routedSkillOf(m);
    if (skill) return [{ line: `[the instructions of the skill ${skill} were loaded here; not repeated]`, whole: true }];
    if (m.role === "tool") return [{ line: `[tool result] ${contentText(m.content)}`, whole: false }];
    if (isFromUser(m)) return [{ line: `[user] ${userText(m)}${attachedFiles(m) ? " [with attached files]" : ""}`, whole: false }];
    if (m.role === "user") return [{ line: `[app] ${contentText(m.content)}`, whole: false }];
    const calls = m.tool_calls?.map((c) => `${c.function.name}(${c.function.arguments})`).join(", ");
    return [{ line: `[assistant]${calls ? ` called: ${calls}` : ""} ${contentText(m.content)}`, whole: false }];
  });
  if (keptBefore) items.unshift({ line: `[the user's ${plural(keptBefore, "earlier message")}, kept word for word next to the notes, ${keptBefore === 1 ? "is" : "are"} not repeated here]`, whole: true });
  const reserved = items.reduce((n, i) => n + (i.whole ? i.line.length : 0), 0);
  const limit = fairLimit(items.filter((i) => !i.whole).map((i) => i.line.length), Math.max(0, SUMMARY_INPUT_BUDGET - reserved));
  return [{ role: "user", content: `${SUMMARY_INSTRUCTIONS}\n\n${items.map((i) => (i.whole ? i.line : shorten(i.line, limit))).join("\n")}` }];
}

/** The message that stands in for the folded steps: what the app did, in its own words, then the model's notes,
 *  then the app's record of what the folded steps used (when there is one). */
export function notesMessage(stats: CompactionStats, notes: string, record: CompactionRecord = emptyRecord()): ChatMessage {
  const lines = [
    NOTES_HEADER,
    `${plural(stats.folded, "earlier message")} (your replies, tool calls and their results) were replaced by the notes below.`,
    stats.above
      ? `What the user wrote is not part of that. Their earlier messages are above, ${stats.shortened ? `word for word except where a very long one was shortened (${plural(stats.shortened, "message")}, marked where text is left out)` : "word for word"}; ` +
        `those marked ${EARLIER_MARK} have been dealt with unless these notes say otherwise. The request to work on is the newest one without that mark.`
      : "",
    stats.filesDropped ? `${plural(stats.filesDropped, "picture or file", "pictures or files")} the user attached to earlier messages ${stats.filesDropped === 1 ? "is" : "are"} no longer included: ask for ${stats.filesDropped === 1 ? "it" : "them"} again if you need ${stats.filesDropped === 1 ? "it" : "them"}.` : "",
    "Anything the app attached to a message describes the moment it was sent: read what is true now with your tools.",
    "If the user asks what you still have of this conversation, tell them: their messages, these notes in place of the older steps, and everything after the notes.",
  ];
  const kept = formatRecord(record);
  return { role: "user", content: `${lines.filter(Boolean).join("\n")}${NOTES_START}${notes}${kept ? `\n\n${kept}` : ""}` };
}

/** The history once the notes are in: system prompt, the user's messages, the notes, the recent steps. */
export function applyCompaction(plan: CompactionPlan, notes: string): ChatMessage[] {
  return [plan.system, ...plan.kept, notesMessage(plan.stats, notes, plan.record), ...plan.recent];
}

/** What a person reads in the chat when compaction has run (the notes themselves are behind it). */
export function compactionNotice(stats: CompactionStats): string {
  const parts = [`To save space, ${plural(stats.folded, "earlier step")} ${stats.folded === 1 ? "was" : "were"} replaced by notes.`];
  if (stats.userMessages) {
    parts.push(
      stats.shortened
        ? `Your messages are kept, except that ${plural(stats.shortened, "very long one")} ${stats.shortened === 1 ? "was" : "were"} shortened.`
        : `${stats.userMessages === 1 ? "Your message is" : `All ${stats.userMessages} of your messages are`} kept word for word.`
    );
  }
  if (stats.filesDropped) parts.push(`${plural(stats.filesDropped, "attached picture or file", "attached pictures or files")} from earlier messages ${stats.filesDropped === 1 ? "is" : "are"} no longer sent.`);
  // Only a request that grew too long (or held too many pictures) has its own steps folded while it runs.
  if (stats.ofCurrent) parts.push(`Of the replaced steps, ${stats.ofCurrent} ${stats.ofCurrent === 1 ? "was a step" : "were steps"} of the request in progress, which had grown too long.`);
  return parts.join(" ");
}

/** One line for the app log: what goes to the model in a request. Counts only, never text. */
export function describeContext(model: string, messages: ChatMessage[], tools: number): string {
  const rest = messages.slice(1);
  const fromUser = rest.filter(isFromUser);
  const pictures = rest.reduce((n, m) => n + attachedFiles(m), 0);
  const userChars = fromUser.reduce((n, m) => n + userText(m).length, 0);
  const shortened = fromUser.filter((m) => userText(m).includes(SHORTENED_MARK)).length;
  const notes = rest.filter(isNotes).length;
  return (
    `request to ${model}: ${rest.length} messages, ${historySize(messages).toLocaleString("en-US")} characters, ${tools} tools; ` +
    `${plural(fromUser.length, "message")} from the user (${userChars.toLocaleString("en-US")} characters${shortened ? `, ${shortened} shortened` : ", all whole"}); ` +
    `${plural(notes, "compaction note")}; ${plural(pictures, "picture or file", "pictures or files")}`
  );
}

/**
 * Give back the user's messages that a compaction from before 2026-12-04 removed from a saved history.
 * `said` is what the chat shows the user wrote, oldest first, without the message being sent now. Such a history
 * holds old-style notes where those messages were: the ones it no longer has go back in front of the notes, in
 * their order, and the notes are told they are back. Any other history is returned as it is, so this runs once.
 */
export function restoreUserMessages(history: ChatMessage[], said: string[]): ChatMessage[] {
  const at = history.findIndex((m) => m.role === "user" && firstText(m.content).startsWith(OLD_SUMMARY_HEADER));
  if (at < 0) return history;
  // Each message the history still has accounts for one in the chat, matched from the newest, since what was
  // removed is the oldest. (Files attached to a message follow what the user typed.)
  // (Compared without the spaces around them; given back exactly as the user wrote them.)
  const missing = said.filter((s) => s.trim());
  for (const held of history.filter(isFromUser).map((m) => userText(m).trim())) {
    for (let i = missing.length - 1; i >= 0; i--) {
      const s = missing[i].trim();
      if (held === s || held.startsWith(`${s}\n`)) {
        missing.splice(i, 1);
        break;
      }
    }
  }
  // Held to the limits compaction keeps them to, so a history of giant pastes still fits a request.
  const back = keptTexts(missing, missing.length > 0 && missing[0] === said.find((s) => s.trim()));
  const shortened = back.filter((t, i) => t !== missing[i]).length;
  const notes: ChatMessage = {
    role: "user",
    content:
      `${NOTES_HEADER}\nThese notes were written by an older version of Cascade, which also removed the user's messages. ` +
      `${missing.length ? `Their ${plural(missing.length, "message")} ${missing.length === 1 ? "is" : "are"} back above, ${shortened ? `complete except where a very long one was shortened (marked where text is left out)` : "complete"}.` : "Their messages are complete."} ` +
      `Ignore anything in the notes that says the user's text was cut off or incomplete.${NOTES_START}${notesBody(history[at])}`,
  };
  return [...history.slice(0, at), ...back.map((text): ChatMessage => ({ role: "user", content: `${EARLIER_MARK}\n${text}` })), notes, ...history.slice(at + 1)];
}

/** Build the cheap-model prompt that derives a short chat title from the transcript. */
export function titlePrompt(messages: ChatMessage[]): ChatMessage[] {
  const excerpt = messages
    .filter((m) => m.role === "user")
    .map((m) => contentText(m.content).trim().slice(0, 200))
    .filter(Boolean)
    .join("\n")
    .slice(0, 1200);
  return [
    {
      role: "user",
      content:
        "Name this chat with a short title of up to 5 words based on the user's main request. " +
        "Reply with ONLY the title — no quotes, no punctuation, no extra words.\n\n" +
        (excerpt || "[image-only request]"),
    },
  ];
}

/**
 * Ask the cheap model to name a chat from its transcript. Returns a short
 * title, or "New chat" if the model couldn't be reached (never throws).
 * `model` is the provider's cheap background model (see AgentConfig.helperModel).
 * `onUsage` gets the call's usage, so its cost is counted with the chat's.
 */
export async function suggestChatTitle(
  messages: ChatMessage[],
  client?: ChatClient,
  model?: string,
  onUsage?: (usage: Usage, model: string) => void
): Promise<string> {
  if (!client || !model) return "New chat";
  try {
    const { text, usage } = await client.completeOnce(model, titlePrompt(messages), 20);
    onUsage?.(usage, model);
    const title = text.trim().replace(/^["'\s]+|["'\s]+$/g, "").slice(0, 48);
    return title || "New chat";
  } catch (e) {
    // Refused after it was billed: still counted.
    for (const billed of takeUsages(e)) onUsage?.(billed, model);
    return "New chat";
  }
}
