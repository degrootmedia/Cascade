/**
 * Folding agent events into the transcript's display list. Shared by the Chat
 * view and Mograph Suite (which also folds them in main, so its saved
 * transcript and its live one are built by the same code).
 */
import type { AgentEventIpc, DisplayItem } from "./ipc.js";

/** Fold an agent event into the display list. */
export function applyEvent(prev: DisplayItem[], e: AgentEventIpc): DisplayItem[] {
  switch (e.type) {
    case "text-delta": {
      const last = prev[prev.length - 1];
      if (last?.kind === "assistant" && last.streaming) {
        return [...prev.slice(0, -1), { ...last, text: last.text + e.text }];
      }
      return [...prev, { kind: "assistant", text: e.text, streaming: true }];
    }
    case "text-done": {
      const last = prev[prev.length - 1];
      if (last?.kind === "assistant" && last.streaming) {
        return [...prev.slice(0, -1), { kind: "assistant", text: last.text }];
      }
      return prev;
    }
    case "tool-start":
      return [...prev, { kind: "tool", name: e.call.name, args: JSON.stringify(e.call.args, null, 2) }];
    case "tool-result": {
      // Attach to the most recent unresolved matching tool card.
      for (let i = prev.length - 1; i >= 0; i--) {
        const item = prev[i];
        if (item.kind === "tool" && item.name === e.name && item.result === undefined) {
          const updated = [...prev];
          updated[i] = { ...item, result: e.result, isError: e.isError, images: e.images };
          return updated;
        }
      }
      return prev;
    }
    case "error":
      return [...clearStreaming(prev), { kind: "notice", text: e.message }];
    case "notice":
      return [...prev, { kind: "notice", text: e.text, ...(e.tone ? { tone: e.tone } : {}), ...(e.detail ? { detail: e.detail } : {}) }];
    case "verification-start":
      return [...prev, { kind: "checks", commands: e.commands }];
    case "verification-result": {
      // Attach to the most recent checks block still awaiting its results.
      for (let i = prev.length - 1; i >= 0; i--) {
        const item = prev[i];
        if (item.kind === "checks" && item.results === undefined) {
          const updated = [...prev];
          updated[i] = { ...item, results: e.results };
          return updated;
        }
      }
      return [...prev, { kind: "checks", commands: e.results.map((r) => r.name), results: e.results }];
    }
    case "repair-round":
      return [...prev, { kind: "notice", text: `Checks failed — fixing (round ${e.round}/${e.max})…` }];
    case "verification-exhausted": {
      for (let i = prev.length - 1; i >= 0; i--) {
        const item = prev[i];
        if (item.kind === "checks" && item.exhausted === undefined) {
          const updated = [...prev];
          updated[i] = { ...item, exhausted: e.rounds };
          return updated;
        }
      }
      return prev;
    }
    case "turn-usage":
      return [...prev, { kind: "usage", calls: e.calls, estimateUsd: e.estimateUsd }];
    case "agent-done":
      return clearStreaming(prev);
    default:
      return prev;
  }
}

/** Chat's own picture tool (`main/chat-images.ts`). */
export const CHAT_IMAGES_TOOL = "cascade_generate_images";

/**
 * The pictures of tool calls that a transcript shows without a call being opened. `all`: every tool's (the suites,
 * whose tools return what was made). Otherwise only those of a tool whose pictures are what the person asked for;
 * what the agent merely looked at (a screenshot, a file it viewed) stays inside its call.
 */
export function shownPictures(items: ReadonlyArray<{ name: string; images?: string[] }>, all: boolean): string[] {
  return items.filter((i) => all || i.name === CHAT_IMAGES_TOOL).flatMap((i) => i.images ?? []);
}

/** No message should keep a blinking cursor once the turn is over. */
export function clearStreaming(items: DisplayItem[]): DisplayItem[] {
  return items.map((it) => (it.kind === "assistant" && it.streaming ? { kind: "assistant", text: it.text } : it));
}
