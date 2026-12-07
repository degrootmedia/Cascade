import { useEffect, useState } from "react";
import { ApprovalModal } from "./ApprovalModal.js";
import { VerifyApprovalModal } from "./VerifyApprovalModal.js";

/**
 * The cards main asks the user (main's user-prompts.ts), in the order they came. One shows at a time; a new one waits
 * behind it rather than replacing it. A card main withdraws (the request that asked stopped) leaves the queue at once,
 * shown or waiting. Returns the card to show and `done`, which takes a card off once it is answered.
 */
export function useCardQueue<T extends { id: number }>(
  onShow: (cb: (card: T) => void) => () => void,
  onHide: (cb: (id: number) => void) => () => void
): [T | null, (id: number) => void] {
  const [cards, setCards] = useState<T[]>([]);
  const done = (id: number): void => setCards((list) => list.filter((c) => c.id !== id));
  useEffect(() => {
    const offShow = onShow((card) => setCards((list) => [...list, card]));
    const offHide = onHide(done);
    return () => {
      offShow();
      offHide();
    };
  }, [onShow, onHide]);
  return [cards[0] ?? null, done];
}

/** Tool approvals ("Cascade wants to: ..."), from every surface. */
export function ApprovalCards(): JSX.Element | null {
  const [card, done] = useCardQueue(window.cascade.onApprovalRequest, window.cascade.onApprovalCancel);
  if (!card) return null;
  return (
    <ApprovalModal
      key={card.id}
      request={card}
      onDecision={(d) => {
        window.cascade.respondApproval(card.id, d);
        done(card.id);
      }}
    />
  );
}

/** Chat's one-time "run these checks automatically?" consent. */
export function VerificationCards(): JSX.Element | null {
  const [card, done] = useCardQueue(window.cascade.onVerificationRequest, window.cascade.onVerificationCancel);
  if (!card) return null;
  return (
    <VerifyApprovalModal
      key={card.id}
      request={card}
      onDecision={(d) => {
        window.cascade.respondVerification(card.id, d);
        done(card.id);
      }}
    />
  );
}
