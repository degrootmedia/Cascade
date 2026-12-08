/**
 * The refinement loop panel (tasks/todo.md, Refinement loops, R6), one for both suites: 3D Suite (a Forma model of the
 * gallery, the open Blender scene) and Mograph Suite (the open video). For one subject it shows the newest loop (or the
 * one picked), its setup when a new one is being set up, and the learned rules. Everything comes from main and stays
 * live through `refine:event`: "loop" replaces a loop, "progress" adds a line of what the reviser does, "constraints"
 * replaces the rules, and "open-setup" (a suite's agent asked: "keep improving this") opens the setup pre-filled;
 * starting always stays the user's click.
 *
 * A loop works on a copy: the user's own model, scene or video is written only by Accept, and replacing it asks on a
 * card (main's). The panel never decides anything a loop does; it shows main's loop and sends the user's actions.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_LIMITS, normalizeLimits } from "../../../../shared/refine/limits.js";
import type { LearnedConstraint, RefineBackendKind, RefineGoalPicture, RefineLimits, RefineLoop, RefineSetupPrefill } from "../../../../shared/refine/types.js";
import type { PromptReference } from "../production/references.js";
import { BACKEND_WORDS, STATUS_WORDS } from "../../../../shared/refine/words.js";
import { candidateTitle, errorWords, whenWords } from "./refine-format.js";
import { RefineConstraints } from "./RefineConstraints.js";
import { RefineLoopView, type LoopActions } from "./RefineLoopView.js";
import { RefineSetup, type SetupValues } from "./RefineSetup.js";
import "./refine.css";

export interface RefineSubject {
  id: string;
  label: string;
  detail?: Record<string, string>;
}

/** Progress lines kept per loop (the newest). */
const PROGRESS_KEEP = 6;
/** A loop that holds its subject: no second one may start. */
const open = (l: RefineLoop): boolean => l.status === "running" || l.status === "waiting" || l.status === "interrupted";

interface SetupState {
  /** A new form each time it opens (a pre-fill replaces what was typed). */
  n: number;
  values: SetupValues;
  continuing?: { loopId: string; candidateId: string; fromWords: string; judge: string };
}

const NO_GOAL: RefineGoalPicture[] = [];

/** A loop's own goal pictures, by their paths in the production's folder (the loop's folder is `refine/<id>/`). */
const loopGoal = (l: RefineLoop): RefineGoalPicture[] => (l.goal?.pictures ?? []).map((p) => ({ name: p.name, path: `refine/${l.id}/${p.file}` }));

/** What the user reads about a loop's subject, for the empty panel. */
const OWN_WORDS: Record<RefineBackendKind, string> = { forma: "gallery model", blender: ".blend file", mograph: "video" };

export function RefinePanel({
  productionId,
  backend,
  subject,
  defaultBrief,
  goalPictures = NO_GOAL,
  references,
  prefill = null,
}: {
  productionId: string;
  backend: RefineBackendKind;
  subject: RefineSubject;
  /** The brief a new setup opens with. */
  defaultBrief: string;
  /** The goal pictures a new setup opens with, besides the brief's tags (the pictures attached to what was asked). */
  goalPictures?: RefineGoalPicture[];
  /** The production's references: the brief's @ menu and "Add picture…". */
  references?: PromptReference[];
  /** A suite's agent asked for a loop of this subject: the setup opens with it (each new object opens it again). */
  prefill?: RefineSetupPrefill | null;
}) {
  const [loops, setLoops] = useState<RefineLoop[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [shownId, setShownId] = useState<string | null>(null);
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [progress, setProgress] = useState<Record<string, string[]>>({});
  const [constraints, setConstraints] = useState<LearnedConstraint[]>([]);
  /** The action waiting for main ("stop", "approve"...). */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mine = useCallback((l: { productionId: string; backend: RefineBackendKind; subject: { id: string } }): boolean => l.productionId === productionId && l.backend === backend && l.subject.id === subject.id, [productionId, backend, subject.id]);

  /** A loop from main: newer replaces older (an event and an answer can cross). Newest first. */
  const upsert = useCallback((loop: RefineLoop): void => {
    setLoops((prev) => {
      const i = prev.findIndex((l) => l.id === loop.id);
      if (i >= 0 && prev[i]!.updatedAt > loop.updatedAt) return prev;
      const next = i >= 0 ? prev.map((l, j) => (j === i ? loop : l)) : [loop, ...prev];
      return next.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    });
  }, []);
  const known = useRef(new Set<string>());
  known.current = new Set(loops.map((l) => l.id));

  const openSetup = useCallback(
    (from?: { brief?: string; limits?: Partial<RefineLimits> }) => {
      setSetup((s) => ({ n: (s?.n ?? 0) + 1, values: { brief: from?.brief?.trim() || defaultBrief, limits: normalizeLimits({ ...DEFAULT_LIMITS, ...from?.limits }), judgeModel: "", goal: goalPictures } }));
      setError(null);
    },
    [defaultBrief, goalPictures]
  );

  useEffect(() => {
    let live = true;
    setLoaded(false);
    setLoops([]);
    setShownId(null);
    Promise.all([window.cascade.listRefineLoops(productionId), window.cascade.listRefineConstraints()])
      .then(([list, rules]) => {
        if (!live) return;
        for (const l of list) if (mine(l)) upsert(l);
        setConstraints(rules);
        setLoaded(true);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError(errorWords(e));
        setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [productionId, mine, upsert]);

  useEffect(
    () =>
      window.cascade.onRefineEvent((e) => {
        if (e.type === "loop") {
          if (mine(e.loop)) upsert(e.loop);
        } else if (e.type === "progress") {
          if (known.current.has(e.loopId)) setProgress((p) => ({ ...p, [e.loopId]: [...(p[e.loopId] ?? []), e.line].slice(-PROGRESS_KEEP) }));
        } else if (e.type === "constraints") {
          setConstraints(e.constraints);
        } else if (e.type === "open-setup") {
          if (mine(e.setup)) openSetup(e.setup);
        }
      }),
    [mine, upsert, openSetup]
  );

  // The suite caught an "open-setup" before this panel was on screen: it opens with it, once per pre-fill (a new
  // default brief, after a rename, must not wipe what was typed since).
  const applied = useRef<RefineSetupPrefill | null>(null);
  useEffect(() => {
    if (!prefill || prefill === applied.current || !mine(prefill)) return;
    applied.current = prefill;
    openSetup(prefill);
  }, [prefill, mine, openSetup]);

  const shown = loops.find((l) => l.id === shownId) ?? loops[0] ?? null;
  const holding = loops.find(open) ?? null;

  /** Send an action; its answer (a loop) replaces the one shown. */
  const act = async (what: string, fn: () => Promise<RefineLoop | null>): Promise<void> => {
    setBusy(what);
    setError(null);
    try {
      const l = await fn();
      if (l) upsert(l);
    } catch (e) {
      setError(errorWords(e));
    } finally {
      setBusy(null);
    }
  };

  const actions: LoopActions | null = shown
    ? {
        stop: () => void act("stop", () => window.cascade.stopRefineLoop(shown.id)),
        approve: () => void act("approve", () => window.cascade.approveRefinePass(shown.id)),
        held: (use) => void act("held", () => window.cascade.resolveRefineHeld(shown.id, use)),
        resume: () => void act("resume", () => window.cascade.resumeRefineLoop(shown.id)),
        restore: (cid) => void act("restore", () => window.cascade.restoreRefineCandidate(shown.id, cid)),
        accept: (cid, how) => void act("accept", () => window.cascade.acceptRefineCandidate(shown.id, cid, how)),
        continueFrom: (cid) => {
          const c = shown.candidates.find((x) => x.id === cid);
          setSetup((s) => ({
            n: (s?.n ?? 0) + 1,
            values: { brief: shown.brief, limits: shown.limits, judgeModel: shown.judge.model, goal: loopGoal(shown) },
            continuing: { loopId: shown.id, candidateId: cid, fromWords: c ? `${candidateTitle(c).toLowerCase()} (${cid})` : cid, judge: shown.judge.model },
          }));
          setError(null);
        },
      }
    : null;

  const start = async (v: SetupValues): Promise<void> => {
    const cont = setup?.continuing;
    let made: RefineLoop;
    if (cont) {
      // The new loop starts from the chosen candidate's checkpoint (the old loop's working copy is left as it is).
      made = await window.cascade.continueRefineLoop(cont.loopId, v.limits, v.brief, cont.candidateId);
    } else {
      made = await window.cascade.startRefineLoop({ productionId, backend, subject, brief: v.brief, limits: v.limits, ...(v.judgeModel ? { judgeModel: v.judgeModel } : {}), ...(v.goal.length ? { goal: v.goal } : {}) });
    }
    upsert(made);
    setShownId(made.id);
    setSetup(null);
  };

  return (
    <section className="rf-panel" aria-label={`Refine ${subject.label}`} data-testid="refine-panel">
      <header className="rf-head">
        {loops.length > 1 && !setup ? (
          <label className="rf-field rf-inline">
            <span>Loop</span>
            <select value={shown?.id ?? ""} onChange={(e) => setShownId(e.target.value)} data-testid="refine-pick-loop">
              {loops.map((l) => (
                <option key={l.id} value={l.id}>
                  {whenWords(l.createdAt)} · {STATUS_WORDS[l.status]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="rf-dim">{setup ? (setup.continuing ? "Continue with a new loop" : "A new loop") : loops.length ? `Loop of ${whenWords(loops[0]!.createdAt)}` : ""}</span>
        )}
        <span className="rf-spacer" />
        {!setup && loaded && (
          <button type="button" className="rf-btn" disabled={!!holding} title={holding ? `A loop of ${subject.label} is open: stop it first.` : "Set up a new loop: its brief, its limits, its judge"} onClick={() => openSetup()} data-testid="refine-new">
            New loop…
          </button>
        )}
      </header>
      {error && (
        <p className="rf-error" role="alert" data-testid="refine-error">
          {error}
        </p>
      )}
      {setup ? (
        <RefineSetup
          key={`setup:${setup.n}`}
          productionId={productionId}
          backend={backend}
          subjectLabel={subject.label}
          initial={setup.values}
          {...(references ? { references } : {})}
          continuing={setup.continuing ? { fromWords: setup.continuing.fromWords, judge: setup.continuing.judge } : null}
          onStart={start}
          onCancel={() => setSetup(null)}
        />
      ) : shown && actions ? (
        <RefineLoopView loop={shown} productionId={productionId} progress={progress[shown.id] ?? []} busy={busy} actions={actions} />
      ) : loaded ? (
        <div className="rf-intro" data-testid="refine-intro">
          <p>
            Cascade keeps improving {subject.label} in bounded passes: it revises, renders, checks, has a judge score the result against your brief, and keeps a pass only when it is better.
          </p>
          <p className="rf-dim">
            It works on a copy of the {BACKEND_WORDS[backend].toLowerCase()}: your own {OWN_WORDS[backend]} is written only when you accept a result. You set the limits before it starts.
          </p>
          <button type="button" className="rf-btn primary" onClick={() => openSetup()} data-testid="refine-setup-open">
            Set up a loop…
          </button>
        </div>
      ) : (
        <p className="rf-dim">Loading…</p>
      )}
      {loaded && <RefineConstraints productionId={productionId} backend={backend} loop={setup ? null : shown} constraints={constraints} onConstraints={setConstraints} onLoop={upsert} />}
    </section>
  );
}

/**
 * A suite's hook for "open-setup": a suite's agent asked for a loop of something in this production. The suite shows
 * the panel for it (selects the model, opens the Refine tab) and hands it the pre-fill. (A page without the refine API,
 * such as a test's stand-in, hears nothing.)
 */
export function useRefineOpenSetup(productionId: string, backends: readonly RefineBackendKind[], onOpen: (setup: RefineSetupPrefill) => void): void {
  const latest = useRef(onOpen);
  latest.current = onOpen;
  const key = backends.join(",");
  useEffect(() => {
    if (typeof window.cascade?.onRefineEvent !== "function") return;
    return window.cascade.onRefineEvent((e) => {
      if (e.type === "open-setup" && e.setup.productionId === productionId && key.split(",").includes(e.setup.backend)) latest.current(e.setup);
    });
  }, [productionId, key]);
}
