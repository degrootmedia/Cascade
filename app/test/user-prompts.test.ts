/**
 * The cards main waits on the user for (tool approvals, verification consent), 2026-12-06. A card is answered once:
 * by the user, or withdrawn because the request that asked stopped. A withdrawn card is denied and taken off the screen
 * (it used to stay up, and a click on it did nothing), and only the stopped request's cards are withdrawn (a Stop used
 * to deny every surface's).
 */
import { describe, expect, it } from "vitest";
import { createUserPrompts } from "../src/main/user-prompts.js";

type Card = { summary: string };

function prompts() {
  const shown: Array<Card & { id: number }> = [];
  const hidden: number[] = [];
  let settled = 0;
  const p = createUserPrompts<Card, string>({ show: (c) => shown.push(c), hide: (id) => hidden.push(id), settled: () => (settled += 1) }, "deny");
  return { p, shown, hidden, settled: () => settled };
}

describe("the cards main waits on the user for", () => {
  it("shows each card with an id; the user's answer resolves it, once", async () => {
    const { p, shown, hidden, settled } = prompts();
    const a = p.ask({ summary: "A" });
    const b = p.ask({ summary: "B" });
    expect(shown).toEqual([{ id: 1, summary: "A" }, { id: 2, summary: "B" }]);
    expect(p.waiting()).toBe(2);
    p.answer(2, "allow");
    p.answer(2, "deny");
    expect(await b).toBe("allow");
    expect(p.waiting()).toBe(1);
    p.answer(1, "deny");
    expect(await a).toBe("deny");
    // The user answered on the card: the window closes it itself.
    expect(hidden).toEqual([]);
    expect(settled()).toBe(2);
  });

  it("the asking request's Stop denies its card and takes it off the screen; the other card still waits", async () => {
    const { p, hidden } = prompts();
    const stop = new AbortController();
    const mine = p.ask({ summary: "mine" }, { signal: stop.signal });
    const other = p.ask({ summary: "other" }, { signal: new AbortController().signal });
    stop.abort();
    expect(await mine).toBe("deny");
    expect(hidden).toEqual([1]);
    expect(p.waiting()).toBe(1);
    // A late click on the withdrawn card changes nothing.
    p.answer(1, "allow");
    p.answer(2, "allow");
    expect(await other).toBe("allow");
  });

  it("a request stopped already is denied without a card", async () => {
    const { p, shown } = prompts();
    const stop = new AbortController();
    stop.abort();
    expect(await p.ask({ summary: "late" }, { signal: stop.signal })).toBe("deny");
    expect(shown).toEqual([]);
    expect(p.waiting()).toBe(0);
  });

  it("a card the user answered is not touched by a later Stop", async () => {
    const { p, hidden } = prompts();
    const stop = new AbortController();
    const asked = p.ask({ summary: "x" }, { signal: stop.signal });
    p.answer(1, "allow");
    stop.abort();
    expect(await asked).toBe("allow");
    expect(hidden).toEqual([]);
  });

  it("withdraw(owner) denies and hides that owner's cards only (a chat's Stop and its verification consent)", async () => {
    const { p, hidden } = prompts();
    const one = p.ask({ summary: "chat 1" }, { owner: "chat-1" });
    const two = p.ask({ summary: "chat 2" }, { owner: "chat-2" });
    p.withdraw("chat-1");
    expect(await one).toBe("deny");
    expect(hidden).toEqual([1]);
    expect(p.waiting()).toBe(1);
    p.withdraw("chat-1");
    p.answer(2, "allow");
    expect(await two).toBe("allow");
  });
});
