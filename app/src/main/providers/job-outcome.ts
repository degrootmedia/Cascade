/**
 * The one error that ends a submitted generation job: the vendor reported it
 * FAILED or CANCELLED, so nothing can be reclaimed and its pending receipt
 * (`pendingImageGen` / `pendingVideoGen`) may be dropped.
 *
 * Every other error after a submit leaves the job possibly alive: the wait
 * cap, the wait process or a status probe erroring (network, CLI crash, an
 * expired login), a result that would not download. Those keep the receipt,
 * so a later Fetch can collect a finished, paid result; the user can still
 * discard a receipt by hand (`production:clearPending`).
 *
 * Providers throw this (or a subclass) only on the vendor's own word; callers
 * test `instanceof`, never the message, because the CLIs' process errors also
 * read "... failed: ...".
 */
export class GenerationFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationFailedError";
  }
}
