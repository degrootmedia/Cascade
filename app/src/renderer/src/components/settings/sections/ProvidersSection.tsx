import { useRef, useState } from "react";
import { API_PROVIDERS, cleanApiKey } from "../../../../../shared/providers.js";
import { useSettings } from "../context.js";
import { SettingField } from "../SettingField.js";

export async function resetProviders(): Promise<void> {
  await window.cascade.setProvider("gab");
  await window.cascade.setModel("");
}

type TestState = { state: "running" } | { state: "done"; ok: boolean; text: string };

/** LLM provider selection, its encrypted API key, and a live connection test. */
export function ProvidersSection() {
  const { view, refresh, setError } = useSettings();
  const [apiKey, setApiKey] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState<TestState | null>(null);
  // A test answers for the provider and key it was started with: a result that
  // arrives after either changed is dropped instead of shown against the wrong one.
  const testRun = useRef(0);

  const provider = API_PROVIDERS.find((p) => p.id === view.provider);
  const providerLabel = provider?.label ?? view.provider;
  const hasKey = view.hasApiKey && !editingKey;

  function resetKeyUi() {
    testRun.current++;
    setTest(null);
    setApiKey("");
    setEditingKey(false);
    setConfirmingClear(false);
  }

  async function changeProvider(id: string) {
    setError(null);
    try {
      await window.cascade.setProvider(id);
      await refresh();
      resetKeyUi();
    } catch (e) {
      setError(String(e));
    }
  }

  async function testConnection() {
    const run = ++testRun.current;
    setTest({ state: "running" });
    let result: TestState;
    try {
      const res = await window.cascade.testConnection();
      result = res.ok
        ? {
            state: "done",
            ok: true,
            text: `Connected — ${res.models.length} model${res.models.length === 1 ? "" : "s"} available, and ${res.tested ?? (view.model || "the selected model")} answered a test request.`,
          }
        : { state: "done", ok: false, text: res.error };
    } catch (e) {
      result = { state: "done", ok: false, text: String(e) };
    }
    if (run === testRun.current) setTest(result);
  }

  async function saveKey() {
    const key = cleanApiKey(apiKey);
    if (!key) return;
    setSaving(true);
    setError(null);
    try {
      await window.cascade.setApiKey(key);
      // The typed key is dropped from the page as soon as it is stored; from
      // here on only the masked hint from the main process is shown.
      resetKeyUi();
      await refresh();
    } catch (e) {
      setError(String(e));
      return;
    } finally {
      setSaving(false);
    }
    // Check the key right away, so a mistyped or unfunded one is reported here
    // rather than at the first chat message.
    if (provider?.validateOnSave) await testConnection();
  }

  async function clearKey() {
    setError(null);
    try {
      await window.cascade.clearApiKey();
      resetKeyUi();
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <>
      <SettingField
        label="API provider"
        help="Which API powers chat, auto-titles, and the production pipeline's LLM steps. Each provider keeps its own key and model."
      >
        <select value={view.provider} onChange={(e) => void changeProvider(e.target.value)}>
          {API_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </SettingField>

      <SettingField label={`${providerLabel} API key`}>
        {hasKey ? (
          <div className="row api-key-saved">
            <code className="api-key-mask" title="Saved key (hidden)">
              {view.apiKeyHint ?? "••••••••"}
            </code>
            {confirmingClear ? (
              <>
                <span className="hint">Remove this key from Cascade?</span>
                <button className="danger" onClick={() => void clearKey()}>
                  Remove
                </button>
                <button onClick={() => setConfirmingClear(false)}>Cancel</button>
              </>
            ) : (
              <>
                <button onClick={() => setEditingKey(true)}>Replace</button>
                <button onClick={() => setConfirmingClear(true)}>Clear</button>
              </>
            )}
          </div>
        ) : (
          <div className="row">
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveKey();
              }}
              placeholder={`Paste your ${providerLabel} API key`}
              autoComplete="off"
              spellCheck={false}
              aria-label={`${providerLabel} API key`}
            />
            <button onClick={() => void saveKey()} disabled={saving || !cleanApiKey(apiKey)}>
              Save
            </button>
            {editingKey && (
              <button onClick={() => { setEditingKey(false); setApiKey(""); }} disabled={saving}>
                Cancel
              </button>
            )}
          </div>
        )}
        <p className="hint">
          {hasKey ? "Saved on this computer, encrypted with your operating system's keychain." : "The key is stored encrypted with your operating system's keychain and is never shown in full again."}
        </p>
        {provider?.keyNote && <p className="hint api-key-note">{provider.keyNote}</p>}
      </SettingField>

      <SettingField label="Test connection" help="Fetches the model list and sends a minimal test request to the selected model, so a key that can list models but not run them fails here instead of mid-pipeline.">
        <div className="row">
          <button onClick={() => void testConnection()} disabled={!view.hasApiKey || test?.state === "running"}>
            Test connection
          </button>
          {test?.state === "running" && <span className="hint" style={{ flex: 1 }}>Checking the key…</span>}
          {test?.state === "done" && (
            <span className={test.ok ? "hint test-result ok" : "error-text test-result"} role="status" style={{ flex: 1 }}>
              {test.text}
            </span>
          )}
        </div>
      </SettingField>
    </>
  );
}
