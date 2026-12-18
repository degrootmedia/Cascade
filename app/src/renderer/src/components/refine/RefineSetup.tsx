/**
 * A refinement loop's setup: what it refines, the brief (pre-filled, editable), the limits it may use (each with its
 * range), the judge, what happens after each pass and after a worse one, and the estimate: what the loop would cost if
 * every pass ran, which limit is likely to stop it, and how each kind of cost is known. Start says what it approves
 * ("Start: 3 passes, up to $2.00"); it is refused with its reason while the brief is empty, a limit is out of range,
 * or the judge cannot see pictures. Also the form of "Continue with a new loop" (its own budget; the judge stays).
 *
 * The brief is a prompt box with the @ menu (2026-12-08): a tagged reference is a goal picture. "Goal pictures" shows
 * them with the pictures attached to what was asked (removable), and "Add picture…" adds a reference. A continued loop
 * keeps the goal pictures of the loop it continues.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { RefineEstimate } from "../../../../shared/ipc.js";
import { refTagNames } from "../../../../shared/prompt-grammar.js";
import { resolveRefByTagName } from "../../../../shared/ref-names.js";
import { LIMIT_RANGES } from "../../../../shared/refine/limits.js";
import { REFINE_GOAL_MAX, type RefineBackendKind, type RefineGoalPicture, type RefineLimits } from "../../../../shared/refine/types.js";
import { PromptContentEditor, type PromptContentHandle } from "../PromptContentEditor.js";
import { cascadeMedia } from "../production/animatic.js";
import { REF_TAG_SURFACES, useRefTagMenu } from "../production/ref-tag-menu.js";
import type { PromptReference } from "../production/references.js";
import { BACKEND_WORDS, COST_HOW_WORDS, COST_KINDS } from "../../../../shared/refine/words.js";
import { formatTokens } from "../../../../shared/usage.js";
import { bindingWords, errorWords, goalKey, goalReference, LIMIT_FIELDS, limitText, readLimits, startDetail, startLabel, usd, type NumberLimit } from "./refine-format.js";

const NO_REFERENCES: PromptReference[] = [];

export interface SetupValues {
  brief: string;
  limits: RefineLimits;
  /** Empty: the builder's own model. */
  judgeModel: string;
  /**
   * Goal pictures the setup opens with (besides the brief's tags): the pictures attached to what was asked, or, when
   * continuing, the loop's own (kept as they are).
   */
  goal: RefineGoalPicture[];
}

export function RefineSetup({
  productionId,
  backend,
  subjectLabel,
  initial,
  continuing,
  references = NO_REFERENCES,
  onStart,
  onCancel,
}: {
  productionId: string;
  backend: RefineBackendKind;
  subjectLabel: string;
  initial: SetupValues;
  /** The production's references: the brief's @ menu, and "Add picture…". */
  references?: PromptReference[];
  /** "Continue with a new loop": from which candidate, and the judge it keeps (not editable). */
  continuing?: { fromWords: string; judge: string } | null;
  /** Throws with words for the user when the loop could not start. */
  onStart(v: SetupValues): Promise<void>;
  onCancel(): void;
}) {
  const [brief, setBrief] = useState(initial.brief);
  const [fields, setFields] = useState<Record<NumberLimit, string>>(() => limitText(initial.limits));
  const [approval, setApproval] = useState(initial.limits.approval);
  const [onWorse, setOnWorse] = useState(initial.limits.onWorse);
  const [allowDestructive, setAllowDestructive] = useState(initial.limits.allowDestructive);
  const [judge, setJudge] = useState(initial.judgeModel);
  const [estimate, setEstimate] = useState<RefineEstimate | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Models that see pictures, for the judge's list. */
  const [seeing, setSeeing] = useState<string[]>([]);
  /** Names of this form's radio groups and list: two setups on screen never share one. */
  const uid = useId();
  const briefRef = useRef<PromptContentHandle>(null);
  const tagMenu = useRefTagMenu(references, briefRef, REF_TAG_SURFACES.refineBrief);
  const briefNow = useRef(brief);
  briefNow.current = brief;
  /** Goal pictures taken out, and references added with "Add picture…". */
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [added, setAdded] = useState<RefineGoalPicture[]>([]);
  /** The brief's tagged references with a picture, the pictures it opened with, the ones added; each once. */
  const goal = useMemo((): RefineGoalPicture[] => {
    if (continuing) return initial.goal;
    const tagged = refTagNames(brief).flatMap((t) => {
      const ref = resolveRefByTagName(references, t);
      return ref && goalReference(ref) ? [{ name: ref.name }] : [];
    });
    const seen = new Set<string>();
    return [...tagged, ...initial.goal, ...added].filter((p) => {
      const k = goalKey(p);
      if (seen.has(k) || removed.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [continuing, brief, references, initial.goal, added, removed]);

  const { limits, problems } = useMemo(() => readLimits(fields, { approval, onWorse, allowDestructive }), [fields, approval, onWorse, allowDestructive]);
  const judgeModel = continuing ? continuing.judge : judge.trim();

  // The estimate follows every change; an answer to an older form is dropped.
  const asked = useRef(0);
  const limitsKey = JSON.stringify(limits);
  useEffect(() => {
    const n = ++asked.current;
    window.cascade
      .estimateRefineLoop({ productionId, backend, limits, ...(judgeModel ? { judgeModel } : {}), ...(goal.length ? { goalPictures: Math.min(goal.length, REFINE_GOAL_MAX) } : {}) })
      .then((e) => {
        if (n !== asked.current) return;
        setEstimate(e);
        setEstimateError(null);
      })
      .catch((e: unknown) => {
        if (n === asked.current) setEstimateError(errorWords(e));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productionId, backend, limitsKey, judgeModel, goal.length]);

  useEffect(() => {
    if (continuing || typeof window.cascade.listModels !== "function") return;
    let live = true;
    window.cascade
      .listModels()
      .then((r) => {
        if (live && r.ok) setSeeing(r.models.filter((m) => m.vision).map((m) => m.id));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [continuing]);

  const problemList = Object.values(problems);
  const blocked = !brief.trim()
    ? "Write what the result should be first (the brief)."
    : problemList.length
      ? problemList[0]!
      : goal.length > REFINE_GOAL_MAX
        ? `At most ${REFINE_GOAL_MAX} goal pictures: remove ${goal.length - REFINE_GOAL_MAX}.`
        : !estimate
        ? (estimateError ?? "Working out the estimate…")
        : !estimate.judge
          ? "No model is set up for this production."
          : !estimate.judgeSees
            ? `The judge's model (${estimate.judge}) cannot see pictures: pick one that can.`
            : null;

  const start = async (): Promise<void> => {
    if (blocked || starting) return;
    setStarting(true);
    setError(null);
    try {
      await onStart({ brief: brief.trim(), limits, judgeModel, goal });
    } catch (e) {
      setError(errorWords(e));
      setStarting(false);
    }
  };

  const listId = `${uid}-judges`;
  return (
    <form
      className="rf-setup"
      data-testid="refine-setup"
      aria-label={continuing ? "Continue with a new loop" : `Set up a refinement loop of ${subjectLabel}`}
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <p className="rf-subject" data-testid="refine-setup-subject">
        <span className="rf-dim">{BACKEND_WORDS[backend]}:</span> <strong>{subjectLabel}</strong>
        {continuing && <span className="rf-dim"> · continuing from {continuing.fromWords}, with a budget of its own</span>}
      </p>
      <div className="rf-field rf-wide">
        <span id={`${uid}-brief`}>Brief: what the result should be</span>
        <div className="rf-brief" data-testid="refine-brief">
          <PromptContentEditor
            ref={briefRef}
            text={brief}
            ariaLabel="Brief: what the result should be"
            placeholder="What the result should be. Type @ to tag a reference: its picture becomes a goal picture."
            className="rf-brief-box"
            onChange={(next) => {
              setBrief(next);
              tagMenu.update(next);
            }}
            onKeyDown={(e) => {
              tagMenu.keyDown(e);
            }}
            onBlur={() => {
              // An @query left unfinished is taken out when the box loses focus (not when the menu is clicked).
              window.setTimeout(() => {
                if (briefRef.current?.isActive() || !tagMenu.isOpen()) return;
                const cut = tagMenu.withoutQuery(briefNow.current);
                if (cut !== null) setBrief(cut);
                tagMenu.close();
              }, 120);
            }}
          />
        </div>
        {tagMenu.menu}
      </div>
      <GoalPictures
        productionId={productionId}
        pictures={goal}
        references={references}
        locked={!!continuing}
        builder={estimate?.builder ?? null}
        builderSees={estimate?.builderSees ?? true}
        onRemove={(p) => setRemoved((prev) => new Set([...prev, goalKey(p)]))}
        onAdd={(p) => {
          setRemoved((prev) => {
            const next = new Set(prev);
            next.delete(goalKey(p));
            return next;
          });
          setAdded((prev) => [...prev, p]);
        }}
      />

      <fieldset className="rf-limits">
        <legend>Limits</legend>
        <div className="rf-limit-grid">
          {LIMIT_FIELDS.map((f) => {
            const r = LIMIT_RANGES[f.key];
            const bad = problems[f.key];
            return (
              <label key={f.key} className={"rf-field" + (bad ? " rf-bad" : "")} title={`${f.hint} (${r.min.toLocaleString("en-US")} to ${r.max.toLocaleString("en-US")})`}>
                <span>{f.label}</span>
                <input
                  type="number"
                  min={r.min}
                  max={r.max}
                  step={r.step}
                  value={fields[f.key]}
                  aria-invalid={!!bad}
                  data-testid={`refine-limit-${f.key}`}
                  onChange={(e) => setFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                />
              </label>
            );
          })}
        </div>
        {problemList.length > 0 && (
          <p className="rf-error" role="alert">
            {problemList.join(" ")}
          </p>
        )}
      </fieldset>

      <fieldset className="rf-choice">
        <legend>After each pass</legend>
        <label>
          <input type="radio" name={`${uid}-approval`} checked={approval === "auto"} onChange={() => setApproval("auto")} data-testid="refine-approval-auto" /> Apply it automatically when it is better
        </label>
        <label>
          <input type="radio" name={`${uid}-approval`} checked={approval === "each"} onChange={() => setApproval("each")} data-testid="refine-approval-each" /> Pause before each pass, for my approval
        </label>
      </fieldset>
      <fieldset className="rf-choice">
        <legend>When a pass is worse</legend>
        <label>
          <input type="radio" name={`${uid}-worse`} checked={onWorse === "stop"} onChange={() => setOnWorse("stop")} data-testid="refine-worse-stop" /> Put the best back and stop
        </label>
        <label>
          <input type="radio" name={`${uid}-worse`} checked={onWorse === "continue"} onChange={() => setOnWorse("continue")} data-testid="refine-worse-continue" /> Put the best back and keep trying
        </label>
      </fieldset>
      {backend === "blender" && (
        <label className="rf-check" title="Off: every call that deletes objects or applies a modifier asks you first, on a card.">
          <input type="checkbox" checked={allowDestructive} onChange={(e) => setAllowDestructive(e.target.checked)} data-testid="refine-destructive" /> Allow deleting objects and applying modifiers without asking
        </label>
      )}

      {continuing ? (
        <p className="rf-dim" data-testid="refine-judge-kept">
          Judge: {continuing.judge} (as in the loop it continues)
        </p>
      ) : (
        <label className="rf-field rf-wide">
          <span>Judge with</span>
          <input
            type="text"
            list={listId}
            value={judge}
            placeholder={estimate?.builder ? `The builder's model (${estimate.builder})` : "The builder's model"}
            data-testid="refine-judge"
            onChange={(e) => setJudge(e.target.value)}
          />
          <datalist id={listId}>
            {seeing.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
      )}

      <section className="rf-estimate" aria-label="Estimate" data-testid="refine-estimate">
        {estimate ? (
          <>
            <p>
              If every pass runs: about <strong>{formatTokens(estimate.estimate.tokens)} tokens</strong>,{" "}
              {estimate.estimate.usd !== null ? (
                <strong>about {usd(estimate.estimate.usd)}</strong>
              ) : (
                <strong>money unknown</strong>
              )}
              {estimate.estimate.usd === null && ` (no list price for ${estimate.builder ?? "the builder's model"}: the token limit applies)`}. An estimate only: the limits are what stop it.
            </p>
            <p data-testid="refine-binding">{bindingWords(estimate.estimate.binding, limits)}</p>
            <p className="rf-dim">
              Builder: {estimate.builder ?? "none set up"} · Judge: {estimate.judge ?? "none"}
            </p>
            {estimate.sameAsBuilder && (
              <p className="rf-note" data-testid="refine-same-judge">
                The judge is the builder's own model, so it grades its own work.
              </p>
            )}
          </>
        ) : (
          <p className="rf-dim">{estimateError ?? "Working out the estimate…"}</p>
        )}
        <ul className="rf-costs" aria-label="How each cost is known">
          {COST_KINDS.map((k) => (
            <li key={k.what}>
              <span>{k.what}</span>
              <span className={`rf-how ${k.how}`}>{COST_HOW_WORDS[k.how]}</span>
            </li>
          ))}
        </ul>
      </section>

      {error && (
        <p className="rf-error" role="alert" data-testid="refine-setup-error">
          {error}
        </p>
      )}
      <div className="rf-actions">
        <button type="submit" className="rf-btn primary" disabled={!!blocked || starting} title={blocked ?? startDetail(limits)} data-testid="refine-start">
          {starting ? "Starting…" : startLabel(limits)}
        </button>
        <button type="button" className="rf-btn" onClick={onCancel} disabled={starting}>
          Cancel
        </button>
      </div>
      {blocked && (
        <p className="rf-dim" role="status" data-testid="refine-blocked">
          {blocked}
        </p>
      )}
    </form>
  );
}

/**
 * The goal pictures: each with its name and a remove button (none while continuing: the loop keeps its own), "Add
 * picture…" for a production reference, and what they are for. A picture that cannot be shown here (a reference since
 * deleted) says so; Start then names it.
 */
function GoalPictures({
  productionId,
  pictures,
  references,
  locked,
  builder,
  builderSees,
  onRemove,
  onAdd,
}: {
  productionId: string;
  pictures: RefineGoalPicture[];
  references: PromptReference[];
  locked: boolean;
  builder: string | null;
  builderSees: boolean;
  onRemove(p: RefineGoalPicture): void;
  onAdd(p: RefineGoalPicture): void;
}) {
  const [adding, setAdding] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!adding) return;
    wrap.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const outside = (e: MouseEvent): void => {
      if (!wrap.current?.contains(e.target as Node)) setAdding(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [adding]);
  const shown = new Set(pictures.map(goalKey));
  const addable = references.filter((r) => goalReference(r) && !shown.has(goalKey({ name: r.name })));
  const src = (p: RefineGoalPicture): string | undefined => (p.path ? cascadeMedia(productionId, p.path) : resolveRefByTagName(references, p.name)?.artwork || undefined);
  return (
    <section className="rf-goal" aria-label="Goal pictures" data-testid="refine-goal">
      <div className="rf-goal-head">
        <span>Goal pictures</span>
        {!locked && (
          <div className="rf-goal-add" ref={wrap}>
            <button
              type="button"
              className="rf-btn"
              aria-haspopup="menu"
              aria-expanded={adding}
              disabled={!addable.length}
              title={addable.length ? "Add a production reference as a goal picture" : references.length ? "Every reference with a picture is already a goal picture." : "This production has no references with a picture yet."}
              onClick={() => setAdding((a) => !a)}
              data-testid="refine-goal-add"
            >
              Add picture…
            </button>
            {adding && (
              <div
                className="rf-goal-menu"
                role="menu"
                aria-label="Add a goal picture"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setAdding(false);
                  }
                }}
              >
                {addable.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onAdd({ name: r.name });
                      setAdding(false);
                    }}
                    data-testid="refine-goal-option"
                  >
                    <img src={r.artwork} alt="" /> {r.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {pictures.length ? (
        <ul className="rf-goal-list">
          {pictures.map((p) => {
            const url = src(p);
            return (
              <li key={goalKey(p)} className={url ? undefined : "rf-goal-gone"} title={url ? p.name : `${p.name}: not found in this production`} data-testid="refine-goal-picture">
                {url ? <img src={url} alt={p.name} /> : <span className="rf-goal-missing" aria-hidden="true">?</span>}
                <span className="rf-goal-name">{p.name}</span>
                {!locked && (
                  <button type="button" className="rf-goal-remove" aria-label={`Remove ${p.name} from the goal pictures`} title="Remove from the goal pictures" onClick={() => onRemove(p)} data-testid="refine-goal-remove">
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rf-dim" data-testid="refine-goal-none">
          None: the loop goes by the brief's words. Tag a reference with @ in the brief, or add one.
        </p>
      )}
      {(pictures.length > 0 || locked) && (
        <p className="rf-dim" data-testid="refine-goal-note">
          {locked ? "As in the loop it continues. " : ""}Sent to the builder and the judge with every pass.
          {!builderSees && builder ? ` The builder's model (${builder}) cannot see pictures: it is given their names, and the judge sees them.` : ""}
        </p>
      )}
    </section>
  );
}
