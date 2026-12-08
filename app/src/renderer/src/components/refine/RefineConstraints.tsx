/**
 * What refinement loops learn: the rules a finished loop suggests (save as it is, edit then save, or dismiss; nothing
 * is kept until saved), and the saved rules that apply here (this production's, and the ones used in every production
 * on this computer): edit, switch off, delete, "Use in every production" (Cascade asks on a card) or back to one
 * production. Each says where it came from: the loop, the pass, the candidate, the critique and the date.
 */
import { useState } from "react";
import { confirmDestructive } from "../ConfirmDialog.js";
import type { ConstraintProvenance, LearnedConstraint, RefineBackendKind, RefineLoop } from "../../../../shared/refine/types.js";
import { errorWords, whenWords } from "./refine-format.js";

function Provenance({ p }: { p: ConstraintProvenance }) {
  return (
    <p className="rf-dim rf-prov" data-testid="refine-provenance">
      From loop {p.loopId}, pass {p.pass} ({p.candidateId}), {whenWords(p.at)}. Critique: “{p.critique}”
    </p>
  );
}

/** A rule's words being edited: Save and Cancel. */
function EditText({ initial, label, saveLabel, onSave, onCancel }: { initial: string; label: string; saveLabel: string; onSave(text: string): Promise<void>; onCancel(): void }) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  return (
    <div className="rf-edit">
      <textarea aria-label={label} value={text} rows={3} onChange={(e) => setText(e.target.value)} data-testid="refine-rule-text" />
      <div className="rf-actions">
        <button
          type="button"
          className="rf-btn primary"
          disabled={saving || !text.trim()}
          onClick={() => {
            setSaving(true);
            void onSave(text.trim()).finally(() => setSaving(false));
          }}
          data-testid="refine-rule-save"
        >
          {saveLabel}
        </button>
        <button type="button" className="rf-btn" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function RefineConstraints({
  productionId,
  backend,
  loop,
  constraints,
  onConstraints,
  onLoop,
}: {
  productionId: string;
  backend: RefineBackendKind;
  /** The loop on screen: its suggestions are offered. */
  loop: RefineLoop | null;
  constraints: LearnedConstraint[];
  onConstraints(list: LearnedConstraint[]): void;
  onLoop(loop: RefineLoop): void;
}) {
  /** "s:<id>" a suggestion, "c:<id>" a saved rule: whose words are being edited. */
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorWords(e));
    } finally {
      setBusy(false);
    }
  };

  const suggestions = loop?.suggestions ?? [];
  const saveSuggestion = (id: string, text?: string): Promise<void> =>
    run(async () => {
      onConstraints(await window.cascade.saveRefineSuggestion(loop!.id, id, text));
      // Main drops the suggestion from the loop once it is saved (and says so in a loop event); so does the page.
      onLoop({ ...loop!, suggestions: loop!.suggestions.filter((s) => s.id !== id) });
      setEditing(null);
    });

  // The rules a loop of this kind here would follow (switched off ones too, so they can be switched on again).
  const rules = constraints.filter((c) => c.backends.includes(backend) && (c.scope === "all" || c.productionId === productionId));
  const own = rules.filter((c) => c.scope === "project");
  const everywhere = rules.filter((c) => c.scope === "all");

  const ruleItem = (c: LearnedConstraint) => (
    <li key={`rule:${c.id}`} className={"rf-rule" + (c.active ? "" : " off")} data-testid={`refine-rule-${c.id}`}>
      {editing === `c:${c.id}` ? (
        <EditText
          initial={c.text}
          label="The rule's words"
          saveLabel="Save"
          onCancel={() => setEditing(null)}
          onSave={(text) =>
            run(async () => {
              onConstraints(await window.cascade.updateRefineConstraint(c.id, { text }));
              setEditing(null);
            })
          }
        />
      ) : (
        <p className="rf-rule-text">{c.text}</p>
      )}
      <Provenance p={c.provenance} />
      <div className="rf-rule-actions">
        <label className="rf-check" title="Off: later loops do not follow it">
          <input type="checkbox" checked={c.active} disabled={busy} onChange={(e) => void run(async () => onConstraints(await window.cascade.updateRefineConstraint(c.id, { active: e.target.checked })))} data-testid="refine-rule-active" /> In use
        </label>
        {editing !== `c:${c.id}` && (
          <button type="button" className="rf-link" disabled={busy} onClick={() => setEditing(`c:${c.id}`)} data-testid="refine-rule-edit">
            Edit
          </button>
        )}
        {c.scope === "project" ? (
          <button type="button" className="rf-link" disabled={busy} title="Every refinement loop on this computer will follow it. Cascade asks you on a card first." onClick={() => void run(async () => onConstraints(await window.cascade.setRefineConstraintScope(c.id, "all")))} data-testid="refine-rule-widen">
            Use in every production…
          </button>
        ) : (
          <button type="button" className="rf-link" disabled={busy} title={c.productionId === productionId ? "Only loops of this production will follow it." : "Only loops of the production it came from will follow it."} onClick={() => void run(async () => onConstraints(await window.cascade.setRefineConstraintScope(c.id, "project")))} data-testid="refine-rule-narrow">
            {c.productionId === productionId ? "Only this production" : "Only the production it came from"}
          </button>
        )}
        <button
          type="button"
          className="rf-link danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const ok = await confirmDestructive({ title: "Delete this rule?", body: `Later loops stop following it: “${c.text}”`, confirmLabel: "Delete" });
              if (ok) onConstraints(await window.cascade.deleteRefineConstraint(c.id));
            })
          }
          data-testid="refine-rule-delete"
        >
          Delete
        </button>
      </div>
    </li>
  );

  return (
    <section className="rf-rules" aria-label="Learned rules" data-testid="refine-constraints">
      {suggestions.length > 0 && (
        <>
          <h5 className="rf-sub">Suggested rules from this loop</h5>
          <p className="rf-dim">Saved rules go into later loops' briefs and judges. Nothing is kept unless you save it.</p>
          <ul className="rf-rule-list" data-testid="refine-suggestions">
            {suggestions.map((s) => (
              <li key={`sug:${s.id}`} className="rf-rule" data-testid={`refine-suggestion-${s.id}`}>
                {editing === `s:${s.id}` ? (
                  <EditText initial={s.text} label="The rule's words" saveLabel="Save rule" onCancel={() => setEditing(null)} onSave={(text) => saveSuggestion(s.id, text)} />
                ) : (
                  <p className="rf-rule-text">{s.text}</p>
                )}
                <Provenance p={s.provenance} />
                {editing !== `s:${s.id}` && (
                  <div className="rf-rule-actions">
                    <button type="button" className="rf-btn" disabled={busy} onClick={() => void saveSuggestion(s.id)} data-testid="refine-suggestion-save" title="Save it for this production, as it is">
                      Save
                    </button>
                    <button type="button" className="rf-btn" disabled={busy} onClick={() => setEditing(`s:${s.id}`)} data-testid="refine-suggestion-edit">
                      Edit, then save
                    </button>
                    <button type="button" className="rf-link" disabled={busy} onClick={() => void run(async () => onLoop(await window.cascade.dismissRefineSuggestion(loop!.id, s.id)))} data-testid="refine-suggestion-dismiss">
                      Dismiss
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <h5 className="rf-sub">Learned rules</h5>
      {rules.length === 0 ? (
        <p className="rf-dim">None yet. After a loop, Cascade suggests rules from what it corrected; saved ones go into later loops.</p>
      ) : (
        <>
          {own.length > 0 && (
            <>
              <h6 className="rf-mini">This production</h6>
              <ul className="rf-rule-list" data-testid="refine-rules-own">
                {own.map(ruleItem)}
              </ul>
            </>
          )}
          {everywhere.length > 0 && (
            <>
              <h6 className="rf-mini">Every production</h6>
              <ul className="rf-rule-list" data-testid="refine-rules-all">
                {everywhere.map(ruleItem)}
              </ul>
            </>
          )}
        </>
      )}
      {error && (
        <p className="rf-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
