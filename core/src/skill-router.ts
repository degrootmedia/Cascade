/**
 * Explicit skill routing: which skill a request loads, and why, decided by plain rules before the model sees it.
 *
 * A skill is loaded for a request only when
 *  1. the message names it ("use the production:film skill", "load the film skill"), which is also what a slash
 *     command such as /film expands to; or
 *  2. the skill is marked for automatic routing and the message has one of its trigger phrases, as whole words,
 *     and none of its "not for" phrases ("make a short film" loads production:film; "make a 10-second motion
 *     graphic" loads nothing). The phrase must be asked for: not said no to in its clause ("I don't want to make a
 *     short film"), not inside a question about it ("How do I make a short film?"), and not the start of a longer
 *     name ("a film festival flyer"). A miss costs a sentence (the user names the skill or types /film); a wrong
 *     load turns the film pipeline on for the chat, so the rules lean towards a miss.
 * The loaded skill goes into the conversation as a message of the app's own, right after the user's, and the chat
 * and the log say which skill and why. Everything else is loaded by the model through read_skill, as before. A
 * skill's message leaves at the next compaction that reaches it: removed, not summarized.
 */
import type { ChatMessage, ContentPart } from "./types.js";

export interface RoutableSkill {
  /** As the skill list shows it: "production:film". */
  label: string;
  /** Phrases that load it on their own; only for a skill marked for automatic routing. */
  autoTriggers?: string[];
  /** Phrases that keep an automatic route from happening ("motion graphic"). */
  notFor?: string[];
}

export interface SkillRoute {
  skill: string;
  how: "named" | "trigger";
  /** Why, as the chat shows it: `your message says "make a short film"`. */
  reason: string;
}

/** How the app's message with a routed skill begins. */
export const SKILL_HEADER = "[Skill loaded by Cascade: ";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A phrase as a pattern: whole words, any spacing. Punctuation after it ("make a short film:") is not part of it. */
const phrase = (p: string) => new RegExp(`(?<![\\w-])${p.trim().split(/\s+/).map(escape).join("\\s+")}(?![\\w-])`, "i");
/** The few words before a phrase, in its own clause, say no to it: "I don't want to make a short film", "do not
 *  create a film yet", "I can't use the production assistant". */
const SAID_NO =
  /\b(?:don['’]?t|do not|doesn['’]?t|does not|didn['’]?t|did not|can['’]?t|cannot|can not|won['’]?t|will not|couldn['’]?t|shouldn['’]?t|wouldn['’]?t|not|never|no|without|instead of|rather than)\b[\w\s'’]{0,24}$/i;
/** Where a clause begins: a no before it ("No rush but make a short film") is about something else. */
const CLAUSE_BREAK = /[,;:()]|\b(?:but|so|then|yet|though|although|however)\b/i;
/** A sentence that asks about the thing rather than for it: "How do I make a short film?", "Tell me how to…",
 *  "Is there a way to animate a script?". A request phrased as a question ("Can you make a short film?") is not one. */
const ASKS_ABOUT =
  /^\s*(?:(?:so|and|but|ok(?:ay)?|hey|hi|also|well)\b[,\s]*)*(?:(?:please\s+)?(?:tell|show|teach|remind)\s+(?:me|us)\s+|explain\s+|i\s+(?:wonder|was wondering)\s+)?(?:how|why|what|where|which|who|whose|is\s+there|are\s+there|is\s+it|does|do\s+i|do\s+we|did|can\s+i|could\s+i|should\s+i|can\s+we|should\s+we)\b/i;
/** Where the sentence holding position `at` begins (a colon or semicolon starts a new one: "How about this: make…"). */
const sentenceStart = (text: string, at: number) => Math.max(...[".", "!", "?", ";", ":", "\n"].map((c) => text.lastIndexOf(c, at - 1))) + 1;
/**
 * What may follow a trigger phrase for it to mean what it says: nothing, punctuation, a number, or a word that goes
 * on to say what the thing is about, for or like ("make a short film about…", "for my sister", "starring my dog",
 * "a script I wrote").
 * Any other word makes the phrase the start of a longer name ("a film festival flyer", "a short film review").
 */
const ENDS_PHRASE =
  /^(?:\s*$|\s*[.,;:!?()[\]"'’“”—–]|\s+\d|\s+(?:about|of|for|from|based|that|which|who|where|when|while|with|without|in|on|at|by|to|into|and|or|but|so|then|set|starring|featuring|using|called|titled|named|like|inspired|showing|telling|following|around|roughly|approximately|under|over|lasting|out|now|today|tonight|please|i|you|we|they|he|she|it|me|us|my|our|their|his|her|this|these|here|again|instead|first|next|too|as)\b)/i;
const VERBS = "(?:use|using|with|load|apply|run)";

/** The skill a message names, as "use the ns:name skill" or "load the name skill", or null. */
function named(text: string, skills: RoutableSkill[]): { skill: string; at: number; said: string } | null {
  let best: { skill: string; at: number; said: string } | null = null;
  for (const s of skills) {
    const name = s.label.includes(":") ? s.label.slice(s.label.indexOf(":") + 1) : s.label;
    const patterns = [
      new RegExp(`(?<![\\w-])${VERBS}\\s+(?:the\\s+)?(?:skill\\s+)?[\`"']?${escape(s.label)}[\`"']?(?![\\w:-])`, "i"),
      new RegExp(`(?<![\\w-])${VERBS}\\s+(?:the\\s+)?(?:${escape(name)}\\s+skill|skill\\s+${escape(name)})(?![\\w:-])`, "i"),
    ];
    for (const p of patterns) {
      const m = p.exec(text);
      if (m && (!best || m.index < best.at)) best = { skill: s.label, at: m.index, said: m[0] };
    }
  }
  return best;
}

/** Which skill `text` loads, and why; null when it loads none. */
export function routeSkill(text: string, skills: RoutableSkill[]): SkillRoute | null {
  const byName = named(text, skills);
  if (byName) return { skill: byName.skill, how: "named", reason: `your message names it ("${byName.said.trim()}")` };
  for (const s of skills) {
    if (!s.autoTriggers?.length) continue;
    if (s.notFor?.some((p) => phrase(p).test(text))) continue;
    for (const t of s.autoTriggers) {
      // Every place the phrase occurs: the first may be said no to or be part of a name, a later one not.
      const all = new RegExp(phrase(t).source, "gi");
      for (const m of text.matchAll(all)) {
        const clause = text.slice(Math.max(0, m.index - 60), m.index).split(CLAUSE_BREAK).pop() ?? "";
        const sentence = text.slice(sentenceStart(text, m.index), m.index);
        const after = text.slice(m.index + m[0].length);
        if (SAID_NO.test(clause) || ASKS_ABOUT.test(sentence) || !ENDS_PHRASE.test(after)) continue;
        return { skill: s.label, how: "trigger", reason: `your message says "${m[0].replace(/\s+/g, " ")}"` };
      }
    }
  }
  return null;
}

/** The app's message that brings a routed skill into the conversation. */
export function skillMessage(route: SkillRoute, body: string): ChatMessage {
  return {
    role: "user",
    content: `${SKILL_HEADER}${route.skill}, because ${route.reason}. These are its instructions for this request; it is not a message from the user.]\n\n${body}`,
  };
}

/** The skill a message of the app's brought in, or null for any other message. */
export function routedSkillOf(m: ChatMessage): string | null {
  if (m.role !== "user") return null;
  const text = typeof m.content === "string" ? m.content : (m.content?.find((p): p is Extract<ContentPart, { type: "text" }> => p.type === "text")?.text ?? "");
  if (!text.startsWith(SKILL_HEADER)) return null;
  const end = text.indexOf(", because ", SKILL_HEADER.length);
  return end > SKILL_HEADER.length ? text.slice(SKILL_HEADER.length, end) : null;
}
