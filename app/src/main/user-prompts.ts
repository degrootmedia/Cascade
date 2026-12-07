/**
 * The cards main waits on the user for: tool approvals, and Chat's verification consent. Each card is answered once,
 * either by the user on the card or by its withdrawal when the request that asked stops. A withdrawn card is denied
 * and taken off the screen, and only that request's cards are withdrawn: another surface's card stays up, waiting.
 */
export interface UserPrompts<Req, D> {
  /**
   * Show a card and wait for its answer. `signal`: the asking request's Stop (it withdraws the card). `owner`: who
   * asked, for withdraw(). A request stopped already gets `denied` without a card.
   */
  ask(req: Req, from?: { signal?: AbortSignal; owner?: string }): Promise<D>;
  /** The user's answer on card `id`. A card answered or withdrawn already ignores it. */
  answer(id: number, decision: D): void;
  /** Withdraw every card `owner` asked (its request stopped): each is denied and taken off the screen. */
  withdraw(owner: string): void;
  /** The cards still waiting for an answer. */
  waiting(): number;
}

export function createUserPrompts<Req extends object, D>(
  io: {
    /** Put the card on the screen. */
    show(card: Req & { id: number }): void;
    /** Take a withdrawn card off the screen (the user's own answer closes it on the page). */
    hide(id: number): void;
    /** A card was answered or withdrawn. */
    settled(): void;
  },
  denied: D
): UserPrompts<Req, D> {
  let seq = 0;
  const open = new Map<number, { owner?: string; settle(d: D): void }>();
  /** Answer card `id` once; false if it is no longer open. */
  const close = (id: number, d: D): boolean => {
    const card = open.get(id);
    if (!card) return false;
    open.delete(id);
    card.settle(d);
    io.settled();
    return true;
  };
  const withdrawCard = (id: number): void => {
    if (close(id, denied)) io.hide(id);
  };
  return {
    ask(req, from = {}) {
      const { signal, owner } = from;
      if (signal?.aborted) return Promise.resolve(denied);
      return new Promise<D>((resolve) => {
        const id = ++seq;
        const stopped = (): void => withdrawCard(id);
        signal?.addEventListener("abort", stopped, { once: true });
        open.set(id, {
          ...(owner !== undefined ? { owner } : {}),
          settle: (d) => {
            signal?.removeEventListener("abort", stopped);
            resolve(d);
          },
        });
        io.show({ ...req, id });
      });
    },
    answer(id, decision) {
      close(id, decision);
    },
    withdraw(owner) {
      for (const [id, card] of [...open]) if (card.owner === owner) withdrawCard(id);
    },
    waiting: () => open.size,
  };
}
