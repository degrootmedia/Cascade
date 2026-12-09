import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { MediaProviderId } from "../../../../../shared/ipc.js";
import {
  DEFAULT_MODEL_ROWS,
  type DefaultMediaModelsView,
  type DefaultModelChoices,
  type DefaultModelPicks,
  type DefaultModelRow,
} from "../../../../../shared/default-models.js";
import { useTeam } from "../../useTeam.js";
import { useSettings } from "../context.js";
import { SettingField } from "../SettingField.js";

type Api = {
  getDefaultMediaModels?: () => Promise<DefaultMediaModelsView>;
  setDefaultMediaModel?: (provider: MediaProviderId, row: DefaultModelRow, model: string | null) => Promise<void>;
  defaultModelChoices?: () => Promise<DefaultModelChoices[]>;
  onModelsChanged?: (cb: () => void) => () => void;
};
const api = (): Api => (window as { cascade?: Api }).cascade ?? {};

const KINDS = [
  { kind: "image", title: "Images" },
  { kind: "video", title: "Video" },
] as const;

/** One provider's rows: a dropdown per row, "No default" first. */
function ProviderRows({ info, picks, teamRows, onChange }: {
  info: DefaultModelChoices;
  picks: DefaultModelPicks;
  teamRows: readonly DefaultModelRow[];
  onChange: (row: DefaultModelRow, model: string) => void;
}) {
  return (
    <div className="default-models-grid">
      {KINDS.map(({ kind, title }) => (
        <Fragment key={kind}>
          <div className="default-models-kind">{title}</div>
          {DEFAULT_MODEL_ROWS.filter((r) => r.kind === kind).map((r) => {
            const options = info.rows[r.id] ?? [];
            const saved = picks[r.id] ?? "";
            // A default the provider no longer offers for this row (or hides) stays shown, marked.
            const unlisted = !!saved && info.connected && !options.some((o) => o.id === saved);
            const none = info.connected && !options.length;
            return (
              <Fragment key={r.id}>
                <div className="default-models-label">
                  <span>{r.label}</span>
                  {teamRows.includes(r.id) && (
                    <span className="default-models-team" title="Your team's default. You can choose another.">team</span>
                  )}
                  <p className="hint">{r.where}</p>
                </div>
                <div>
                  <select
                    aria-label={`${info.displayName}: ${r.label}`}
                    data-default-model={`${info.provider}:${r.id}`}
                    value={saved}
                    disabled={!info.connected || (none && !saved)}
                    onChange={(e) => onChange(r.id, e.target.value)}
                  >
                    <option value="">{none ? "No model for this" : "No default"}</option>
                    {saved && !options.some((o) => o.id === saved) && (
                      <option value={saved}>{unlisted ? `${saved} (not listed)` : saved}</option>
                    )}
                    {options.map((o) => (
                      <option key={o.id} value={o.id}>{o.displayName}</option>
                    ))}
                  </select>
                  {unlisted && (
                    <p className="hint">{info.displayName} does not list this model here now, so it is passed over.</p>
                  )}
                </div>
              </Fragment>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

/** Settings → Default Models: the image and video model each generator starts
 *  on, per media provider (shared/default-models.ts). */
export function DefaultMediaModelsField() {
  const { setError } = useSettings();
  const team = useTeam();
  const [view, setView] = useState<DefaultMediaModelsView | null>(null);
  const [choices, setChoices] = useState<DefaultModelChoices[] | null>(null);
  const run = useRef(0);
  const usable = typeof api().getDefaultMediaModels === "function" && typeof api().defaultModelChoices === "function";

  // Both are read again when a default, the provider in use, a model list or
  // the team's settings change. An answer a later read has overtaken is dropped.
  const read = useCallback(() => {
    const c = api();
    if (typeof c.getDefaultMediaModels !== "function" || typeof c.defaultModelChoices !== "function") return;
    const mine = ++run.current;
    void c.getDefaultMediaModels().then((v) => { if (mine === run.current) setView(v); }).catch(() => {});
    void c.defaultModelChoices()
      .then((list) => { if (mine === run.current) setChoices(list); })
      .catch(() => { if (mine === run.current) setChoices([]); });
  }, []);

  useEffect(() => {
    read();
    window.addEventListener("cascade:media-provider-changed", read);
    const c = api();
    const off = typeof c.onModelsChanged === "function" ? c.onModelsChanged(read) : undefined;
    return () => {
      run.current++;
      window.removeEventListener("cascade:media-provider-changed", read);
      off?.();
    };
  }, [read]);

  if (!usable) return null;

  const change = async (provider: MediaProviderId, row: DefaultModelRow, model: string) => {
    setError(null);
    setView((v) => {
      if (!v) return v;
      const { [row]: _old, ...rest } = v.models[provider] ?? {};
      return { ...v, models: { ...v.models, [provider]: model ? { ...rest, [row]: model } : rest } };
    });
    try {
      await api().setDefaultMediaModel?.(provider, row, model || null);
    } catch (e) {
      setError(String(e));
      read();
    }
  };

  const ready = view && choices;
  // The provider in use first, then the others in their usual order.
  const ordered = ready ? [...choices.filter((c) => c.provider === view.active), ...choices.filter((c) => c.provider !== view.active)] : [];
  const anyTeam = !!view && Object.values(view.team).some((rows) => rows && rows.length > 0);

  return (
    <SettingField label="Image and video">
      <p className="hint">
        The model each generator starts on, for each image and video provider. A model already chosen on a node, a shot or a
        production stays as it is. With no default, a generator starts on the model last used there.
      </p>
      {!ready && <p className="hint">Reading each provider&apos;s models…</p>}
      {ordered.map((info) => {
        const picks = view!.models[info.provider] ?? {};
        const inUse = info.provider === view!.active;
        const count = Object.keys(picks).length;
        const rows = (
          <>
            {!info.connected && (
              <p className="hint">
                {info.displayName} is not connected, so its models cannot be listed. Its defaults can be changed once it is.
              </p>
            )}
            <ProviderRows
              info={info}
              picks={picks}
              teamRows={view!.team[info.provider] ?? []}
              onChange={(row, model) => void change(info.provider, row, model)}
            />
          </>
        );
        return inUse ? (
          <div className="default-models-provider" key={info.provider} data-default-models-provider={info.provider}>
            <div className="default-models-name">
              {info.displayName} <span className="hint">in use</span>
            </div>
            {rows}
          </div>
        ) : (
          <details className="default-models-provider" key={info.provider} data-default-models-provider={info.provider}>
            <summary className="default-models-name">
              {info.displayName}{" "}
              <span className="hint">
                {info.connected ? "" : "not connected · "}
                {count === 0 ? "no defaults" : count === 1 ? "1 default" : `${count} defaults`}
              </span>
            </summary>
            {rows}
          </details>
        );
      })}
      {anyTeam && (
        <p className="hint team-set">
          Marked &quot;team&quot;: your team&apos;s default. You can choose another. When your team changes it, the new one replaces yours.
        </p>
      )}
      {team?.makesHere && (
        <p className="hint team-set">
          This computer makes your team&apos;s settings. What is set here goes to everyone the next time the team&apos;s settings are published.
        </p>
      )}
    </SettingField>
  );
}
