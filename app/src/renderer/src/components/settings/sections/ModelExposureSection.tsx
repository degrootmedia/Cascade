import { useEffect, useState } from "react";
import { useTeam } from "../../useTeam.js";
import { useSettings } from "../context.js";
import { SettingField } from "../SettingField.js";

/** Entry point to the dev Model Customizer: which models are hidden, how
 *  parameters are placed, and which surfaces each model appears on. */
export function ModelExposureSection() {
  const { onOpenModelCustomizer, setError } = useSettings();
  const team = useTeam();
  const [hidden, setHidden] = useState<string[] | null>(null);

  // Read once the team's settings are known, and again when they change: the hidden list is then another one.
  const teamKey = team ? `${team.published ?? ""}|${team.locked}` : null;
  useEffect(() => {
    if (teamKey === null) return;
    void window.cascade
      .getHiddenMediaModels()
      .then(setHidden)
      .catch(() => setHidden([]));
  }, [teamKey]);

  return (
    <SettingField
      label="Model exposure"
      help="Controls which options show in the generation forms: hidden models, core vs. advanced parameters, and per-surface availability."
    >
      <p className="hint">
        {hidden === null
          ? "Loading…"
          : hidden.length === 0
            ? "No models are hidden."
            : `${hidden.length} model${hidden.length === 1 ? "" : "s"} hidden from the generation dropdowns.`}
      </p>
      {!team ? null : team.locked ? (
        <p className="hint team-set">
          Set by your team. Which models and options show is the same for everyone on the team, and updates by itself.
        </p>
      ) : (
        <div className="row">
          <button
            onClick={() => {
              if (!onOpenModelCustomizer) {
                setError("The Model Customizer is available in Dev Mode.");
                return;
              }
              onOpenModelCustomizer();
            }}
          >
            Open Model Customizer…
          </button>
        </div>
      )}
      {team?.makesHere && (
        <p className="hint team-set">
          This computer sets the team's settings. What you choose here reaches the team when you publish it from
          Publisher (Cascade, Team settings).
        </p>
      )}
    </SettingField>
  );
}
