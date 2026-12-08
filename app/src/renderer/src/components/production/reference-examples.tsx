/**
 * Examples that name the production's own references (tasks/todo.md, B1 "Empty states use this production's real
 * references"): a suite's empty state shows what to ask for with what this production has ("Animate [Logo] in over
 * [City night]"). An example is the text a click puts in the composer, its tags as `@[Name]` (the composer shows them
 * as chips); on its button the tags read as the names, marked. A production with no reference keeps the plain ones.
 */
import type { ReactNode } from "react";
import type { PromptReference } from "./references.js";

/** A reference's tag, as prompts write it. */
export const tagOf = (name: string): string => `@[${name}]`;

/** The names an example can use: picture references first, then videos where the suite takes them; at most `n`. */
export function exampleRefNames(references: readonly PromptReference[], opts: { videos?: boolean } = {}, n = 2): string[] {
  const pictures = references.filter((r) => !r.media && !!r.artwork);
  const videos = opts.videos ? references.filter((r) => r.media === "video") : [];
  return [...pictures, ...videos].slice(0, n).map((r) => r.name);
}

/** An example's words with its tags shown as the names, marked (`.example-tag`). */
export function ExampleText({ text }: { text: string }): ReactNode {
  return text.split(/(@\[[^\]]+\])/g).map((part, i) => {
    const m = /^@\[([^\]]+)\]$/.exec(part);
    return m ? (
      <span key={i} className="example-tag">
        {m[1]}
      </span>
    ) : (
      part
    );
  });
}

/** Mograph Suite's start card: a title card with the first reference, an opener over the second, a plain explainer. */
export function mographExamples(references: readonly PromptReference[], plain: readonly string[]): string[] {
  const [a, b] = exampleRefNames(references, { videos: true });
  if (!a) return [...plain];
  return [
    `A 6-second title card: ${tagOf(a)} slides in from the left on a dark background, then the title types on beside it and a thin accent line draws under it.`,
    b ? `A 10-second opener: ${tagOf(b)} fills the frame with a slow push in, then ${tagOf(a)} fades up in the middle and the title types on under it.` : plain[1],
    plain[2],
  ];
}

/** 3D Suite's empty chat: a model made from the first picture reference, among the plain examples. */
export function model3dExamples(references: readonly PromptReference[], plain: readonly string[], mode: "forma" | "tripo"): string[] {
  const [a] = exampleRefNames(references, {}, 1);
  if (!a) return [...plain];
  const fromPicture =
    mode === "tripo"
      ? `A 3D model of ${tagOf(a)}, made from its picture: about 40 cm tall, textured like the picture.`
      : `Build ${tagOf(a)} with Forma, after its picture: its main shapes and proportions, about 40 cm tall.`;
  // Tripo: first, as it is what Tripo does with a picture. Forma: after the shapes Forma builds, before the rest.
  return mode === "tripo" ? [fromPicture, ...plain.slice(0, 2)] : [...plain.slice(0, 2), fromPicture, ...plain.slice(3)];
}
