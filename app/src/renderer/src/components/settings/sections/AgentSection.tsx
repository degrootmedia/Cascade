import { useEffect, useState } from "react";
import { useSettings } from "../context.js";
import { SettingField } from "../SettingField.js";
import type { ContextSettingsIpc, SandboxModeIpc } from "../../../../../shared/ipc.js";

/** Restore the agent defaults (autonomous off, 250 turns, screen capture on). */
export async function resetAgent(): Promise<void> {
  await window.cascade.setAutonomousByDefault(false);
  await window.cascade.setMaxIterations(250);
  await window.cascade.setScreenCaptureEnabled(true);
  await window.cascade.setSandboxMode("none");
  await window.cascade.setContextSettings({ promptCache: true, cacheTtl: "1h", compactAtK: null });
}

/** Agent behavior defaults: autonomous mode + the per-message turn cap. */
export function AgentSection() {
  const { setError } = useSettings();
  const [autonomousByDefault, setAutonomousByDefault] = useState(false);
  const [maxIterations, setMaxIterations] = useState(250);
  const [screenCapture, setScreenCapture] = useState(true);
  const [sandbox, setSandbox] = useState<SandboxModeIpc>("none");
  const [context, setContext] = useState<ContextSettingsIpc>({ promptCache: true, cacheTtl: "1h", compactAtK: null });
  const [compactText, setCompactText] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void Promise.all([
      window.cascade.getAutonomousByDefault(),
      window.cascade.getMaxIterations(),
      window.cascade.getScreenCaptureEnabled(),
      window.cascade.getSandboxMode(),
      window.cascade.getContextSettings(),
    ])
      .then(([auto, max, capture, sandboxMode, ctx]) => {
        setAutonomousByDefault(auto);
        setMaxIterations(max);
        setScreenCapture(capture);
        setSandbox(sandboxMode);
        setContext(ctx);
        setCompactText(ctx.compactAtK === null ? "" : String(ctx.compactAtK));
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const saveContext = (patch: Partial<ContextSettingsIpc>): void => {
    void window.cascade
      .setContextSettings(patch)
      .then((next) => {
        setContext(next);
        setCompactText(next.compactAtK === null ? "" : String(next.compactAtK));
      })
      .catch((err) => setError(String(err)));
  };

  return (
    <>
      <SettingField
        label="Autonomous mode for new chats"
        help={
          <>
            When on, new chats start with autonomous mode: Cascade runs tools (including OpenArt) without asking for
            approval each time. Toggle it per chat from the composer footer, or with <code>/autonomous on|off</code>.
            Autonomous mode and plan mode are mutually exclusive.
          </>
        }
      >
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            checked={autonomousByDefault}
            onChange={(e) => {
              const v = e.target.checked;
              setAutonomousByDefault(v);
              void window.cascade.setAutonomousByDefault(v).catch((err) => setError(String(err)));
            }}
          />
          Start new chats without approval prompts
        </label>
      </SettingField>

      <SettingField
        label="Max turns per message"
        help="How many model turns Cascade may take in one message before it stops for you to continue. A full video production can need hundreds. Lower it to bound cost; raise it for very long runs."
      >
        <input
          type="number"
          min={10}
          max={2000}
          step={10}
          value={maxIterations}
          disabled={!loaded}
          onChange={(e) => setMaxIterations(Number(e.target.value))}
          onBlur={(e) => {
            const v = Number(e.target.value);
            void window.cascade.setMaxIterations(v).then(setMaxIterations).catch((err) => setError(String(err)));
          }}
        />
      </SettingField>

      <SettingField
        label="Prompt caching"
        help="With an Anthropic API key, the tool list, the instructions and the conversation so far are kept in Anthropic's prompt cache between requests. A request then pays a tenth of the input price for what it has already sent, and the full price only for what is new. Writing to the cache costs more than plain input once (1.25 times for 5 minutes, 2 times for an hour). Other providers are not affected."
      >
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            checked={context.promptCache}
            disabled={!loaded}
            onChange={(e) => saveContext({ promptCache: e.target.checked })}
          />
          Cache prompts (Anthropic API key)
        </label>
      </SettingField>

      <SettingField
        label="Keep the conversation cached for"
        help="An hour suits work with pauses between requests (looking at a render, editing): a pause shorter than this keeps the cache. Five minutes writes for less, but each longer pause writes the whole conversation to the cache again. The tool list and instructions are always kept for an hour."
      >
        <select
          value={context.cacheTtl}
          disabled={!loaded || !context.promptCache}
          onChange={(e) => saveContext({ cacheTtl: e.target.value === "5m" ? "5m" : "1h" })}
        >
          <option value="1h">1 hour</option>
          <option value="5m">5 minutes</option>
        </select>
      </SettingField>

      <SettingField
        label="Compact conversations above"
        help="When a conversation gets longer than this, older steps are folded into notes before the next request. Your own messages and the request being worked on are always kept as they are. Leave empty for automatic: 100 thousand tokens with prompt caching, 30 thousand without."
      >
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <input
            type="number"
            min={20}
            max={500}
            step={10}
            placeholder={context.promptCache ? "Auto (100)" : "Auto (30)"}
            value={compactText}
            disabled={!loaded}
            aria-label="Compact conversations above, in thousands of tokens"
            onChange={(e) => setCompactText(e.target.value)}
            onBlur={(e) => {
              const text = e.target.value.trim();
              saveContext({ compactAtK: text === "" ? null : Number(text) });
            }}
          />
          thousand tokens
        </label>
      </SettingField>

      <SettingField
        label="Screen capture"
        help="Lets the agent take a screenshot of your primary display (the capture_screen tool) to check on-screen progress. It always asks for approval first unless the chat is in autonomous mode; turning this off removes the tool entirely. The separate view_image tool (looking at generated frames and references) is unaffected."
      >
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            checked={screenCapture}
            disabled={!loaded}
            onChange={(e) => {
              const v = e.target.checked;
              setScreenCapture(v);
              void window.cascade.setScreenCaptureEnabled(v).catch((err) => setError(String(err)));
            }}
          />
          Allow the agent to capture the screen
        </label>
      </SettingField>

      <SettingField
        label="Command sandbox"
        help="Optional OS-level isolation for commands the agent runs. 'None' relies on approval + shell:false (not OS isolation). 'srt' uses Anthropic's sandbox-runtime (network denied, writes confined to the workspace); 'docker' runs commands in a network-off container mounted at the workspace. If the selected tool isn't on PATH, Cascade tells you and runs without isolation — it never fakes it."
      >
        <select
          value={sandbox}
          disabled={!loaded}
          onChange={(e) => {
            const v = e.target.value as SandboxModeIpc;
            setSandbox(v);
            void window.cascade.setSandboxMode(v).catch((err) => setError(String(err)));
          }}
        >
          <option value="none">None (approval-gated, not OS-isolated)</option>
          <option value="srt">sandbox-runtime (srt)</option>
          <option value="docker">Docker container</option>
        </select>
      </SettingField>
    </>
  );
}
