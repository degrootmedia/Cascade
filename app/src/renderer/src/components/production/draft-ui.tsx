/**
 * Drafts on screen: the mark on a preview ("480p Draft · 6d left", Upgrade),
 * the Upgrade panel it opens, and the line a take's history shows for the
 * draft kept under a final.
 *
 * One provider (`DraftProvider`, in the workspace) holds what every surface
 * needs: which files are drafts now (`draftTakeIndex`), which upgrades are
 * running (the generation log's rows, plus the ones this window just asked
 * for), and one clock all the countdowns share. A surface only places
 * `<DraftMark rel={…} />` inside its preview; a file that is not a draft
 * renders nothing.
 *
 * Everything here is page chrome. Nothing is drawn into a clip, a frame or
 * an export.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DraftUpgradeChoice, DraftUpgradeOptions, DraftUpgradeRequest, GenerationRow, Production } from "../../../../shared/ipc.js";
import { draftCountdown, draftTakeIndex, finalOfDraft, resolutionName, sizeName, upgradedTakeIndex, type DraftTakeHit, type UpgradedTakeHit } from "../../../../shared/draft.js";
import { useClampedMenuStyle } from "../menu-position.js";
import { formatGenerationCost } from "./generation-cost.js";

/** An upgrade (or a new take from a draft) that is running. */
export interface DraftJobState {
  resolution: string;
  mode: "finalize" | "regenerate";
}

export interface DraftUi {
  productionId: string;
  /** Every take that is a draft now, by its file. */
  index: Map<string, DraftTakeHit>;
  /** Every final that still has its original draft, by the final's file. */
  upgraded: Map<string, UpgradedTakeHit>;
  /** What is running for a draft, by the draft's file. */
  running: Map<string, DraftJobState>;
  /** Why the last try for a draft did not go through, by the draft's file. */
  errors: Map<string, string>;
  /** The clock the countdowns read (it moves by itself). */
  now: number;
  /** Open the Upgrade panel for a draft, beside what was clicked. */
  openPanel(rel: string, anchor: DOMRect): void;
  /** Send one upgrade or new take. A draft that already has one running is
   *  left alone: a second click sends nothing. */
  run(req: DraftUpgradeRequest): Promise<boolean>;
  /** Put a version of a take in its place (free, nothing is deleted). */
  restore(rel: string, versionRel: string): Promise<void>;
}

const DraftUiContext = createContext<DraftUi | null>(null);

/** The drafts of the open production, or null outside a workspace. */
export function useDraftUi(): DraftUi | null {
  return useContext(DraftUiContext);
}

/** An error's words alone: Electron's "Error invoking remote method …" and
 *  any error names in front ("Error:", "SomeError:") are not for the user. */
const errorText = (e: unknown): string => String(e instanceof Error ? e.message : e).replace(/^Error:\s*/, "").replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "");

/** How often the countdowns are read again. A minute is the smallest step a
 *  countdown shows; half of it keeps "7h left" from running late. */
const TICK_MS = 30_000;

export function DraftProvider({ prod, rows, onProduction, children }: {
  prod: Production;
  /** The generation log's rows for this production (rendering and recent). */
  rows: GenerationRow[];
  /** A finished upgrade or restore hands back the saved production. */
  onProduction: (next: Production) => void;
  children: ReactNode;
}) {
  const productionId = prod.meta.id;
  const index = useMemo(() => draftTakeIndex(prod), [prod]);
  const upgraded = useMemo(() => upgradedTakeIndex(prod), [prod]);

  // The clock. It runs only while there is a draft to count down, and it is
  // read again the moment the next draft's window ends, so "Upgrade expired"
  // shows on time with the app left open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!index.size) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(tick);
  }, [index.size]);
  const nextEnd = useMemo(() => {
    let next = Infinity;
    for (const hit of index.values()) {
      const end = Date.parse(hit.draft.expiresAt);
      if (end > now && end < next) next = end;
    }
    return next;
  }, [index, now]);
  useEffect(() => {
    if (!Number.isFinite(nextEnd)) return;
    // setTimeout holds at most about 24.8 days; a window is seven.
    const wait = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextEnd - Date.now()) + 50);
    return () => window.clearTimeout(wait);
  }, [nextEnd]);

  // What this window asked for and has not heard back about. The ref is the
  // lock: it is set in the same tick as the click, before anything is drawn.
  const asked = useRef(new Map<string, DraftJobState>());
  const [local, setLocal] = useState<Map<string, DraftJobState>>(new Map());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    asked.current = new Map();
    setLocal(new Map());
    setErrors(new Map());
  }, [productionId]);

  // An upgrade that is rendering at the provider is in the generation log
  // whoever sent it and whenever: it survives a closed panel and a restart.
  const running = useMemo(() => {
    const out = new Map(local);
    const byJob = new Map([...index.values()].map((hit) => [hit.draft.jobId, hit.item.path]));
    for (const row of rows) {
      if (row.media !== "video" || row.state !== "rendering" || !row.receipt.finalizesDraft) continue;
      const rel = byJob.get(row.receipt.finalizesDraft);
      if (rel && !out.has(rel)) out.set(rel, { resolution: row.receipt.resolution || "", mode: "finalize" });
    }
    return out;
  }, [local, rows, index]);
  const runningRef = useRef(running);
  runningRef.current = running;

  const applyRef = useRef(onProduction);
  applyRef.current = onProduction;

  const run = useCallback(async (req: DraftUpgradeRequest): Promise<boolean> => {
    if (asked.current.has(req.rel) || runningRef.current.has(req.rel)) return false;
    const state: DraftJobState = { resolution: req.resolution, mode: req.mode };
    asked.current.set(req.rel, state);
    setLocal(new Map(asked.current));
    setErrors((prev) => {
      if (!prev.has(req.rel)) return prev;
      const next = new Map(prev);
      next.delete(req.rel);
      return next;
    });
    try {
      applyRef.current(await window.cascade.upgradeDraft(productionId, req));
      return true;
    } catch (e) {
      setErrors((prev) => new Map(prev).set(req.rel, errorText(e)));
      return false;
    } finally {
      asked.current.delete(req.rel);
      setLocal(new Map(asked.current));
    }
  }, [productionId]);

  const restore = useCallback(async (rel: string, versionRel: string): Promise<void> => {
    try {
      applyRef.current(await window.cascade.restoreTakeVersion(productionId, rel, versionRel));
    } catch (e) {
      setErrors((prev) => new Map(prev).set(rel, errorText(e)));
    }
  }, [productionId]);

  const [panel, setPanel] = useState<{ rel: string; x: number; y: number } | null>(null);
  const openPanel = useCallback((rel: string, anchor: DOMRect) => {
    setPanel({ rel, x: anchor.left, y: anchor.bottom + 6 });
  }, []);
  const closePanel = useCallback(() => setPanel(null), []);

  const ui = useMemo<DraftUi>(
    () => ({ productionId, index, upgraded, running, errors, now, openPanel, run, restore }),
    [productionId, index, upgraded, running, errors, now, openPanel, run, restore]
  );

  return (
    <DraftUiContext.Provider value={ui}>
      {children}
      {panel && <UpgradePanel ui={ui} at={panel} onClose={closePanel} />}
    </DraftUiContext.Provider>
  );
}

// ---- the mark on a preview -----------------------------------------------------

const stop = (e: { stopPropagation(): void }): void => e.stopPropagation();

function UpgradeGlyph() {
  return (
    <svg className="draft-mark-glyph" width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 10V2.5M2.5 5.5 6 2l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** What a draft is called by its size: "480p". */
const draftSize = (hit: DraftTakeHit): string => sizeName(hit.item.size) ?? "480p";

/** The narrowest preview (CSS px) the bar's words and button fit in. */
const BAR_MIN_WIDTH = 210;

/** The production's name for the file a `cascade-media://` address shows. */
export function relOfMediaUrl(src: string | null | undefined): string | undefined {
  if (!src || !src.startsWith("cascade-media://")) return undefined;
  try {
    return decodeURIComponent(new URL(src).pathname).replace(/^\/+/, "") || undefined;
  } catch {
    return undefined;
  }
}

/** For a tile too small for words (a take in a node's strip): a letter that
 *  says "draft", with the countdown on hover. It opens nothing. */
export function DraftDot({ rel }: { rel: string | undefined | null }) {
  const ui = useDraftUi();
  const hit = rel ? ui?.index.get(rel) : undefined;
  if (!ui || !hit) return null;
  const left = draftCountdown(hit.draft.expiresAt, ui.now);
  return <span className={`draft-dot${left.expired ? " is-expired" : ""}`} title={left.tooltip} data-draft-rel={rel}>D</span>;
}

/**
 * The mark of a draft, over its preview. Place it inside the preview's own
 * box (which must be positioned). `bar` is the slim strip along the top of a
 * normal preview; `compact` is the chip for a small one. Renders nothing for
 * a file that is not a draft.
 */
export function DraftMark({ rel: named, src, variant: asked = "bar" }: {
  /** The file shown, as the production names it. */
  rel?: string | null;
  /** Or its `cascade-media://` address, for a surface that only has that. */
  src?: string | null;
  /** `auto` is the bar where the preview is wide enough for its words, and
   *  the chip where it is not (a storyboard card at a small zoom). */
  variant?: "bar" | "compact" | "auto";
}) {
  const ui = useDraftUi();
  const rel = named || relOfMediaUrl(src);
  const hit = rel ? ui?.index.get(rel) : undefined;
  // The width of the preview the mark sits in, for `auto`.
  const sizer = useRef<HTMLSpanElement>(null);
  const [narrow, setNarrow] = useState(false);
  const measured = asked === "auto" && !!hit;
  useEffect(() => {
    const el = sizer.current;
    if (!measured || !el || typeof ResizeObserver === "undefined") return;
    const read = (): void => setNarrow(el.getBoundingClientRect().width < BAR_MIN_WIDTH);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measured]);
  if (!ui || !hit || !rel) return null;
  if (asked === "auto") {
    return (
      <>
        <span ref={sizer} className="draft-sizer" aria-hidden="true" />
        <DraftMark rel={rel} variant={narrow ? "compact" : "bar"} />
      </>
    );
  }
  const variant = asked;
  const left = draftCountdown(hit.draft.expiresAt, ui.now);
  const job = ui.running.get(rel);
  const failed = ui.errors.get(rel);
  const hasFinal = !!finalOfDraft(hit.item);
  const size = draftSize(hit);
  const open = (e: React.MouseEvent<HTMLElement>): void => {
    e.stopPropagation();
    e.preventDefault();
    ui.openPanel(rel, e.currentTarget.getBoundingClientRect());
  };
  const busyText = job
    ? job.mode === "finalize" ? `Upgrading to ${resolutionName(job.resolution)}…` : `Generating a ${resolutionName(job.resolution)} take…`
    : "";
  const state = job ? "busy" : failed ? "failed" : left.expired ? "expired" : "open";

  if (variant === "compact") {
    const title = job ? `${size} draft. ${busyText}` : failed ? `${left.tooltip} The last upgrade did not go through: ${failed}` : left.tooltip;
    return (
      <button
        type="button"
        className={`draft-mark draft-chip nodrag nopan is-${state}`}
        title={title}
        aria-label={title}
        data-draft-rel={rel}
        onClick={open}
        onPointerDown={stop}
        onMouseDown={stop}
        onDoubleClick={stop}
      >
        <span className="draft-chip-text">{job ? "DRAFT · upgrading" : `DRAFT · ${left.short}`}</span>
        {!job && <UpgradeGlyph />}
      </button>
    );
  }
  return (
    <div
      className={`draft-mark draft-bar nodrag nopan is-${state}`}
      title={job ? busyText : failed ? `The last upgrade did not go through: ${failed}` : left.tooltip}
      data-draft-rel={rel}
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
    >
      <span className="draft-bar-text">
        {job ? busyText : `${size} Draft · ${left.label}`}
      </span>
      {job ? (
        <span className="draft-bar-spin" aria-hidden="true" />
      ) : (
        <button type="button" className="draft-bar-btn" onClick={open}>
          {failed ? "Retry" : hasFinal ? "Use upgrade" : left.expired ? "New take" : "Upgrade"}
        </button>
      )}
    </div>
  );
}

/**
 * Under a final in a take's history: the draft it was made from, to look at
 * or to put back. Putting it back is a click on "Restore" and nothing else;
 * the final is kept under the draft and can be put back the same way.
 */
export function OriginalDraftLine({ rel, onView }: { rel: string; onView?: (rel: string, url: string) => void }) {
  const ui = useDraftUi();
  const hit = ui?.upgraded.get(rel);
  const [busy, setBusy] = useState(false);
  if (!ui || !hit) return null;
  const size = sizeName(hit.original.size) ?? "480p";
  const final = hit.item.fromDraft?.resolution ? resolutionName(hit.item.fromDraft.resolution) : "upgraded";
  return (
    <div className="draft-original nodrag nopan" data-original-of={rel} onClick={stop} onPointerDown={stop} onDoubleClick={stop}>
      <span className="draft-original-name">Original {size} draft</span>
      {onView && (
        <button type="button" className="draft-original-btn" onClick={() => onView(hit.original.path, `cascade-media://${ui.productionId}/${encodeURIComponent(hit.original.path)}`)}>View</button>
      )}
      <button
        type="button"
        className="draft-original-btn"
        disabled={busy}
        title={`Put the ${size} draft back in this take's place. The ${final} take is kept and can be put back.`}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          void ui.restore(rel, hit.original.path).finally(() => setBusy(false));
        }}
      >
        Restore
      </button>
    </div>
  );
}

// ---- the Upgrade panel ---------------------------------------------------------

type Pick = { mode: "finalize" | "regenerate"; resolution: string };
const samePick = (a: Pick | null, b: Pick): boolean => !!a && a.mode === b.mode && a.resolution === b.resolution;

const creditsText = (n: number): string => `${formatGenerationCost(n)} credit${n === 1 ? "" : "s"}`;

function UpgradePanel({ ui, at, onClose }: { ui: DraftUi; at: { rel: string; x: number; y: number }; onClose: () => void }) {
  const { rel } = at;
  const hit = ui.index.get(rel);
  const ref = useRef<HTMLDivElement>(null);
  const style = useClampedMenuStyle(at, ref);
  const left = hit ? draftCountdown(hit.draft.expiresAt, ui.now) : null;
  const expired = left?.expired ?? true;
  const job = ui.running.get(rel);
  const failed = ui.errors.get(rel);
  const final = hit ? finalOfDraft(hit.item) : undefined;

  // The prices are asked each time the panel opens, and again the moment the
  // window ends while it is open (what was an upgrade is then a new take, at
  // a new take's price).
  const [options, setOptions] = useState<DraftUpgradeOptions | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(0);
  useEffect(() => {
    let live = true;
    setOptions(null);
    setProblem(null);
    window.cascade.draftUpgradeOptions(ui.productionId, rel)
      .then((o) => { if (live) setOptions(o); })
      .catch((e) => { if (live) setProblem(errorText(e)); });
    return () => { live = false; };
  }, [ui.productionId, rel, expired, asking]);

  // The draft is gone (upgraded, deleted): nothing left to show.
  useEffect(() => {
    if (!hit) onClose();
  }, [hit, onClose]);

  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  // What the panel offers, with the clock's word on expiry over the reply's
  // (a reply from before the window ended is not acted on).
  const stale = !!options && options.expired !== expired;
  const finalize: DraftUpgradeChoice[] = options && !stale && !expired && !final ? options.finalize : [];
  const regenerate: DraftUpgradeChoice[] = options && !stale ? options.regenerate : [];
  const checking = !problem && (!options || stale);

  const [pick, setPick] = useState<Pick | null>(null);
  const usable = (c: DraftUpgradeChoice): boolean => c.credits !== null && !c.unavailable;
  const picked = pick
    ? (pick.mode === "finalize" ? finalize : regenerate).find((c) => c.resolution === pick.resolution && usable(c))
    : undefined;
  // Nothing chosen yet (or the choice went away): the first upgrade that has
  // a price. A new take is never chosen for the user.
  useEffect(() => {
    if (picked) return;
    const first = finalize.find(usable);
    setPick(first ? { mode: "finalize", resolution: first.resolution } : null);
  }, [picked, finalize]); // eslint-disable-line react-hooks/exhaustive-deps

  const sent = useRef(false);
  const confirm = (): void => {
    if (!pick || !picked || sent.current || job || checking) return;
    // Read again at the click: a window that ended a second ago sends nothing.
    if (pick.mode === "finalize" && hit && draftCountdown(hit.draft.expiresAt, Date.now()).expired) return;
    sent.current = true;
    void ui.run({ rel, resolution: pick.resolution, mode: pick.mode });
    onClose();
  };
  const useFinal = (): void => {
    if (!final || sent.current) return;
    sent.current = true;
    void ui.restore(rel, final.path);
    onClose();
  };

  if (!hit || !left) return null;
  const size = draftSize(hit);
  const confirmLabel = job
    ? job.mode === "finalize" ? `Upgrading to ${resolutionName(job.resolution)}…` : `Generating a ${resolutionName(job.resolution)} take…`
    : checking ? "Checking cost…"
    : !pick || !picked ? "Pick a resolution"
    : pick.mode === "finalize"
      ? `Upgrade to ${resolutionName(pick.resolution)} · ${creditsText(picked.credits!)}`
      : `Generate new ${resolutionName(pick.resolution)} take · ${creditsText(picked.credits!)}`;

  const row = (c: DraftUpgradeChoice, mode: Pick["mode"]): ReactNode => {
    const me: Pick = { mode, resolution: c.resolution };
    const ok = usable(c) && !job;
    return (
      <label key={`${mode}:${c.resolution}`} className={`draft-panel-row${samePick(pick, me) ? " is-picked" : ""}${ok ? "" : " is-off"}`} data-choice={`${mode}:${c.resolution}`}>
        <input type="radio" name="draft-upgrade-choice" checked={samePick(pick, me)} disabled={!ok} onChange={() => setPick(me)} />
        <span className="draft-panel-row-what">
          <strong>{resolutionName(c.resolution)}</strong>
          {mode === "finalize" ? " — Finalize same take" : " — Generate a new take"}
        </span>
        <span className="draft-panel-row-cost">
          {c.credits !== null && !c.unavailable ? creditsText(c.credits) : (c.unavailable ?? "No price just now")}
        </span>
      </label>
    );
  };

  return createPortal(
    <div ref={ref} className="draft-panel" style={style} role="dialog" aria-label="Upgrade this draft" data-draft-panel={rel} onPointerDown={stop} onClick={stop} onWheel={stop}>
      <div className="draft-panel-head">
        <video className="draft-panel-thumb" src={`cascade-media://${ui.productionId}/${encodeURIComponent(rel)}#t=0.1`} muted preload="metadata" />
        <div className="draft-panel-id">
          <div className="draft-panel-title">Upgrade this draft</div>
          <div className="draft-panel-sub">
            {expired ? "The upgrade window has ended. A new take can still be generated from the same request." : "Same take, finalized at higher resolution."}
          </div>
          <div className="draft-panel-where" title={hit.item.prompt}>{hit.where} · {size} draft</div>
        </div>
      </div>
      <div className={`draft-panel-expiry${expired ? " is-expired" : ""}`}>{expired ? "Upgrade expired." : `${left.detail}.`}</div>

      {failed && !job && <div className="draft-panel-error" role="alert">The last try did not go through. The draft is unchanged. {failed}</div>}
      {options?.blocked && !expired && !final && <div className="draft-panel-error" role="alert">{options.blocked}</div>}
      {problem && (
        <div className="draft-panel-error" role="alert">
          The costs could not be checked, so nothing can be sent yet. {problem}{" "}
          <button type="button" className="draft-panel-link" onClick={() => setAsking((n) => n + 1)}>Check again</button>
        </div>
      )}

      {final && (
        <div className="draft-panel-final">
          <span>This draft was already upgraded{hit.draft.replacedBy?.resolution ? ` to ${resolutionName(hit.draft.replacedBy.resolution)}` : ""}. The upgraded take is kept.</span>
          <button type="button" className="draft-panel-primary" onClick={useFinal}>
            Use the {hit.draft.replacedBy?.resolution ? resolutionName(hit.draft.replacedBy.resolution) : "upgraded"} take · free
          </button>
        </div>
      )}

      {checking && <div className="draft-panel-checking">Checking live costs with Higgsfield…</div>}
      {finalize.length > 0 && <div className="draft-panel-rows">{finalize.map((c) => row(c, "finalize"))}</div>}
      {regenerate.length > 0 && (
        <>
          <div className="draft-panel-section">{expired || final ? "Generate a new take" : "Other resolutions"}</div>
          <div className="draft-panel-rows">{regenerate.map((c) => row(c, "regenerate"))}</div>
          <div className="draft-panel-warn">A new generation is not this take at a higher resolution. It may look different.</div>
        </>
      )}

      <div className="draft-panel-actions">
        <button type="button" className="draft-panel-cancel" onClick={onClose}>Cancel</button>
        <button type="button" className="draft-panel-primary" data-draft-confirm disabled={!!job || checking || !pick || !picked} onClick={confirm}>
          {confirmLabel}
        </button>
      </div>
    </div>,
    document.body
  );
}

// ---- several drafts at once (the export warning) --------------------------------

export interface UpgradeAllQuote {
  /** Checking with the provider. */
  checking: boolean;
  /** The drafts that can be upgraded to `resolution`, with each one's price. */
  ready: { rel: string; credits: number }[];
  /** The drafts that cannot (no price, or blocked), with why. */
  cannot: { rel: string; why: string }[];
  total: number;
}

/** The live cost of upgrading several drafts to one resolution: each draft's
 *  own quote, added up. Nothing is assumed about any price. */
export function useUpgradeAllQuote(rels: string[], resolution: string): UpgradeAllQuote {
  const ui = useDraftUi();
  const key = rels.join("|");
  const [quote, setQuote] = useState<UpgradeAllQuote>({ checking: rels.length > 0, ready: [], cannot: [], total: 0 });
  const productionId = ui?.productionId;
  useEffect(() => {
    const list = key ? key.split("|") : [];
    if (!productionId || !list.length) {
      setQuote({ checking: false, ready: [], cannot: [], total: 0 });
      return;
    }
    let live = true;
    setQuote({ checking: true, ready: [], cannot: [], total: 0 });
    void Promise.all(list.map(async (rel) => {
      try {
        const o = await window.cascade.draftUpgradeOptions(productionId, rel);
        const c = o.finalize.find((f) => f.resolution.toLowerCase() === resolution.toLowerCase());
        if (o.expired) return { rel, why: "The upgrade window has ended." };
        if (!c || c.credits === null || c.unavailable) return { rel, why: o.blocked ?? c?.unavailable ?? `No ${resolutionName(resolution)} upgrade is offered for this draft.` };
        return { rel, credits: c.credits };
      } catch (e) {
        return { rel, why: errorText(e) };
      }
    })).then((all) => {
      if (!live) return;
      const ready = all.flatMap((a) => ("credits" in a && typeof a.credits === "number" ? [{ rel: a.rel, credits: a.credits }] : []));
      const cannot = all.flatMap((a) => ("why" in a && a.why ? [{ rel: a.rel, why: a.why }] : []));
      setQuote({ checking: false, ready, cannot, total: ready.reduce((sum, r) => sum + r.credits, 0) });
    });
    return () => { live = false; };
  }, [productionId, key, resolution]);
  return quote;
}
