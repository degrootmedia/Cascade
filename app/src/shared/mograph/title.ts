/** A short name from a person's words: a new video's from its first message, an Image Suite picture's from its prompt. */

/** The first sentence (tags as their names), cut at a word near 40 characters. */
export function titleFrom(text: string): string {
  const first = text.replace(/@\[([^\]]+)\]/g, "$1").split(/[.!?:;](?:\s|$)|\n/)[0].replace(/\s+/g, " ").trim();
  if (first.length <= 40) return first;
  const cut = first.slice(0, 41);
  const space = cut.lastIndexOf(" ");
  return (space > 12 ? cut.slice(0, space) : cut.slice(0, 40)).trim();
}
