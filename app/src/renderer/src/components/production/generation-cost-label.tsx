/**
 * Presentational wrappers around `useGenerationCost`:
 *
 * - `CostValue` — self-contained quote pill (token icon + number) for
 *   sentences ("This clip costs about …") and standalone labels.
 * - `GenerationCostSuffix` — the same pill for Generate-button labels and
 *   toolbar spots (hooks can't run inside `.map` rows). Null when the quote
 *   is unknown, so the parent stays readable.
 *
 * - `GenButtonLabel` — a queueing generate button's whole label: idle, or
 *   running with the queue count, and the price either way.
 *
 * Buttons that already hold the hook's state can use `CostValue` directly
 * instead of suffixing. Styling is pure CSS (`.cost-pill`): zero JS cost.
 */
import type { ReactNode } from "react";
import type { GenerationCostRequest } from "../../../../shared/ipc.js";
import { TokenIcon } from "../icons.js";
import { formatGenerationCost, useGenerationCost } from "./generation-cost.js";
import { genButtonLabel, type GenStatus } from "./gen-queue.js";

export function CostValue({ cost, title }: { cost: number; title?: string }) {
  return (
    <span className="cost-pill" title={title ?? `About ${formatGenerationCost(cost)} credits`}>
      <TokenIcon size={12} />
      {formatGenerationCost(cost)}
    </span>
  );
}

export function GenerationCostSuffix({ req }: { req: GenerationCostRequest | null }) {
  const { cost } = useGenerationCost(req);
  if (cost == null) return null;
  return <CostValue cost={cost} />;
}

/**
 * The words on a generate button that queues: `idle` and the price while nothing runs; while a job runs, that it
 * does, how many wait behind it, and the price of queueing another ("Generating… (2 queued) · Queue another ⛁4").
 *
 * A click while a job runs queues one more, and it is paid for like any other, so the price stays on the button.
 * (Before 2026-12-17 a running button read "Generating…" alone, and what a click on it cost was not shown.) The
 * price is the same pill, from the same request, as when idle: it follows the model and the settings while the job
 * runs. `req`: the quote to ask for. `cost`: a price the surface has worked out itself, shown in place of `req`'s.
 */
export function GenButtonLabel({
  status,
  idle,
  req = null,
  cost,
}: {
  status: GenStatus;
  idle: ReactNode;
  req?: GenerationCostRequest | null;
  cost?: ReactNode;
}) {
  // One shape for both states, so the price stays the same element when a job starts or ends: built anew it would
  // go blank until its quote was asked for again.
  return (
    <>
      {status.running ? genButtonLabel(status, "") : idle}
      {status.running && <span className="gen-queue-another"> · Queue another</span>}
      {cost !== undefined ? cost : <GenerationCostSuffix req={req} />}
    </>
  );
}
