import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelInfo, ModelListResult } from "../../../../../shared/ipc.js";
import { visibleLlmModels } from "../../../../../shared/llm-visibility.js";
import { useHiddenLlmModels } from "../../useHiddenLlmModels.js";
import { useTeam } from "../../useTeam.js";
import { useSettings } from "../context.js";
import { SettingField } from "../SettingField.js";
import { DefaultMediaModelsField } from "./DefaultMediaModelsField.js";

/** Default Models: the chat/pipeline model of the active LLM provider, then
 *  the image and video model each generator starts on (per media provider). */
export function ModelsSection() {
  const { view, onOpenModelCustomizer, setError } = useSettings();
  const team = useTeam();
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [model, setModel] = useState(view.model);
  const [modelError, setModelError] = useState<string | null>(null);
  // The provider's own default, when it names one (Anthropic: the newest Sonnet).
  const [recommended, setRecommended] = useState<string | null>(null);

  const hiddenLlm = useHiddenLlmModels();
  const sortedModels = useMemo(
    () => [...models].sort((a, b) => a.baseCost - b.baseCost || a.id.localeCompare(b.id)),
    [models]
  );
  // The dropdown offers only models not hidden in the Model Customizer. The
  // fallback below still checks the full list, so hiding the active model
  // never silently switches it; it stays selected, marked hidden.
  const pickable = useMemo(() => visibleLlmModels(sortedModels, hiddenLlm), [sortedModels, hiddenLlm]);
  const currentHidden = !!model && hiddenLlm.has(model) && sortedModels.some((m) => m.id === model);

  async function changeModel(id: string) {
    setModel(id);
    await window.cascade.setModel(id);
  }

  /** Take a list result. `shown` is the model that was selected when the list
   *  was requested. */
  function applyList(res: ModelListResult, shown: string) {
    setModelError(res.ok ? null : res.error);
    setRecommended(res.ok ? (res.recommended ?? null) : null);
    // Listing can change the model in effect (a newer recommended one): show
    // the model chats will use — unless the user picked another one while the
    // list was loading.
    const selected = res.ok ? res.selected : undefined;
    if (selected) setModel((current) => (current === shown ? selected : current));
    setModels(res.ok ? res.models : []);
  }

  async function refreshModels() {
    setError(null);
    const run = ++fetchRun.current;
    const res = await window.cascade.listModels();
    if (run === fetchRun.current) applyList(res, model);
  }

  // Fetch whenever the provider's key becomes available, is replaced by another
  // key (a rejected key's error must not outlive it), the provider changes, or
  // the team's settings do (the list is then another one).
  // A list or error that arrives after a later change is dropped.
  const fetchRun = useRef(0);
  // Null until the team's settings have been read: the list waits for that, so it is fetched once.
  const teamKey = team ? `${team.published}|${team.lockedLlm.join(",")}` : null;
  useEffect(() => {
    const run = ++fetchRun.current;
    setModelError(null);
    // The old list goes at once: left in place, the fallback below would see
    // the new provider's saved model missing from the previous provider's
    // list and overwrite it.
    setModels([]);
    if (!view.hasApiKey || teamKey === null) return;
    void window.cascade.listModels().then((res) => {
      if (run === fetchRun.current) applyList(res, view.model);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.hasApiKey, view.apiKeyHint, view.provider, teamKey]);

  useEffect(() => setModel(view.model), [view.model]);

  // A provider may have no stored model yet (or its saved model is gone) —
  // fall back to the provider's recommended model when it names one, else its
  // cheapest listed model, so we never send an empty model.
  useEffect(() => {
    if (sortedModels.length === 0) return;
    if (sortedModels.some((m) => m.id === model)) return;
    const fallback = sortedModels.find((m) => m.id === recommended) ?? sortedModels[0];
    void changeModel(fallback.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedModels, model, recommended]);

  return (
    <>
    <SettingField
      label="Chat and pipeline"
      help="Models are listed cheapest first. Hover a cost badge in the header picker for details."
    >
      <div className="row">
        <select value={model} onChange={(e) => void changeModel(e.target.value)} disabled={!view.hasApiKey} style={{ flex: 1 }}>
          {sortedModels.length === 0 && <option value={model}>{model}</option>}
          {currentHidden && <option value={model}>{`${model} (hidden)`}</option>}
          {pickable.map((m) => (
            <option key={m.id} value={m.id} title={m.costTitle}>
              {m.costLabel.startsWith("$") ? `${m.id} (${m.costLabel})` : m.id}
            </option>
          ))}
        </select>
        <button onClick={() => void refreshModels()} disabled={!view.hasApiKey} title="Re-fetch the model list from this provider">
          Refresh models
        </button>
      </div>
      {view.hasApiKey && models.length === 0 && modelError && <p className="error-text">{modelError}</p>}
      {team?.lockedLlm.includes(view.provider) && <p className="hint team-set">Set by your team: the models listed are the ones your team has chosen.</p>}
      {onOpenModelCustomizer && !team?.locked && (
        <p className="hint">
          Hide models, fix image/video kind, reorder dropdowns, and place parameters in the{" "}
          <button className="link" onClick={onOpenModelCustomizer}>
            Model Customizer
          </button>
          .
        </p>
      )}
    </SettingField>
    <DefaultMediaModelsField />
    </>
  );
}
