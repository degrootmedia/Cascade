/**
 * One editing of a text's words, shared by the field laid over the preview and
 * the Words field in the properties panel. Every change goes into the spec at
 * once (the preview, the timeline and the panel follow), under one undo key:
 * the whole editing is one undo step. Enter keeps the words, Escape puts the
 * old ones back and leaves no step, and words the video cannot take (none at
 * all, or a stagger that would run past the end) are not applied: the field
 * says why, in its own line, and the preview keeps the last words that worked.
 *
 * Only the words change: setText leaves font, size, color, place and motion
 * as they are.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { setText } from "../../../shared/mograph/elements.js";
import { tryEdit } from "../../../shared/mograph/ops.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";

/** What a text may hold, as the spec says. */
export const MAX_TEXT_CHARS = 4000;

export interface TextSessionDeps {
  spec: MographSpec;
  id: string;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  cancelEdit(key: string, restore: (spec: MographSpec) => MographSpec): void;
  /** Said when the field closed on words the video could not take, and the text kept the last ones it took. */
  notice(text: string): void;
}

export interface TextSession {
  /** Why the words in the field are not in the video; null when they are. */
  error: string | null;
  /** The field's value changed. */
  change(value: string): void;
  /** Keep the words. False: they cannot be used, the reason is shown, and the field should stay open. */
  commit(value?: string): boolean;
  /** Put back the words from before this editing. Returns them, to show in the field (null: nothing was typed). */
  cancel(): string | null;
  /** The field closes or goes away: keep the words, or (words the video cannot take) the last ones it took, and say why. Returns the words the text holds now (null: nothing was typed). */
  finish(): string | null;
  /** For an IME: while it composes, nothing is applied, and Enter and Escape are the IME's. */
  compose(on: boolean, value: string): void;
}

/** What goes into the spec: line breaks at the very end are left out (they would only add an empty line). */
export const wordsOf = (value: string): string => value.replace(/\r\n?/g, "\n").replace(/\n+$/, "");

let sessions = 0;

/** Why these words cannot be the text's words, or null. `start`: the spec from before the editing began. */
function problemWith(spec: MographSpec, start: MographSpec, id: string, words: string): string | null {
  if (words.trim().length === 0) return "A text needs at least one letter. Escape puts the old words back.";
  if (words.length > MAX_TEXT_CHARS) return `A text holds at most ${MAX_TEXT_CHARS} characters.`;
  const r = tryEdit(spec, (s) => setText(s, id, words, start));
  return r.error ? `Not in the video yet: ${r.error}` : null;
}

export function useTextSession(deps: TextSessionDeps): TextSession {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  /** Opened by the first change; `original`: the words before it; `start`: the spec then (a typewriter is measured against it). */
  const sessionRef = useRef<{ id: string; key: string; original: string; start: MographSpec } | null>(null);
  /** The field's value, as last seen. */
  const valueRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  const say = (why: string | null): void => {
    errorRef.current = why;
    setError(why);
  };

  const end = (): void => {
    sessionRef.current = null;
    valueRef.current = null;
    composingRef.current = false;
    say(null);
  };

  const change = useCallback((value: string): void => {
    valueRef.current = value;
    const { spec, id, readOnly, edit } = depsRef.current;
    if (composingRef.current || readOnly) return;
    if (!sessionRef.current) sessionRef.current = { id, key: `text:${id}:${++sessions}`, original: spec.elements.find((e) => e.id === id)?.text ?? "", start: spec };
    const { key, start } = sessionRef.current;
    const words = wordsOf(value);
    const why = problemWith(spec, start, id, words);
    say(why);
    if (!why) edit((s) => setText(s, id, words, start), key);
  }, []);

  const cancel = useCallback((): string | null => {
    const s = sessionRef.current;
    end();
    if (!s) return null;
    // Typing back to nothing typed: the open step goes, and nothing is left to undo.
    depsRef.current.cancelEdit(s.key, (spec) => setText(spec, s.id, s.original, s.start));
    return s.original;
  }, []);

  const commit = useCallback(
    (value?: string): boolean => {
      if (value !== undefined) valueRef.current = value;
      const s = sessionRef.current;
      if (!s) return true;
      const words = wordsOf(valueRef.current ?? s.original);
      if (words === s.original) {
        cancel();
        return true;
      }
      const { spec, edit, seal } = depsRef.current;
      const why = problemWith(spec, s.start, s.id, words);
      if (why) {
        say(why);
        return false;
      }
      edit((sp) => setText(sp, s.id, words, s.start), s.key);
      seal();
      end();
      return true;
    },
    [cancel]
  );

  const finish = useCallback((): string | null => {
    const s = sessionRef.current;
    if (!s) return null;
    const typed = wordsOf(valueRef.current ?? s.original);
    if (commit()) return typed;
    // The field closed on words the video cannot take. It keeps the last words it took, as one undo step, as Enter
    // would have. (Dropping the step instead would leave an Undo click, which closes the field first, to take back
    // an edit from before this one too.)
    const why = errorRef.current;
    const kept = depsRef.current.spec.elements.find((e) => e.id === s.id)?.text ?? s.original;
    depsRef.current.seal();
    end();
    depsRef.current.notice(`"${s.id}" keeps "${kept}": ${why ?? "those words could not be used."}`);
    return kept;
  }, [commit]);

  const compose = useCallback(
    (on: boolean, value: string): void => {
      composingRef.current = on;
      if (!on) change(value);
    },
    [change]
  );

  // The assistant starts, or the field goes away (another project, the text removed): what was typed is kept.
  useEffect(() => {
    if (deps.readOnly) finish();
  }, [deps.readOnly, finish]);
  useEffect(
    () => () => {
      finish();
    },
    [finish]
  );

  return { error, change, commit, cancel, finish, compose };
}
