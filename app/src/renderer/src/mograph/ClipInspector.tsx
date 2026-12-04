/** The selected video clip's settings: speed, sound, and taking it out of the video. Its time is set on the timeline bar. */
import { CLIP_SPEEDS, clipTiming, removeClip, setClipSpeed, setClipVolume } from "../../../shared/mograph/clip.js";
import type { MographElement, MographSpec } from "../../../shared/mograph/spec.js";

interface Props {
  clip: MographElement;
  /** The file has sound. */
  hasAudio: boolean;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
}

const seconds = (ms: number): string => (ms / 1000).toFixed(2);

export function ClipInspector({ clip, hasAudio, readOnly, edit, seal }: Props) {
  const { id } = clip;
  const { start, length, trim, speed, volume } = clipTiming(clip);
  return (
    <div className="mg-inspector" data-testid="mograph-clip">
      <div className="mg-inspector-title">
        <strong>{clip.name ?? id}</strong>
        <span>
          {seconds(start)} to {seconds(start + length)} s{trim > 0 ? ` · begins ${seconds(trim)} s into the file` : ""}
        </span>
      </div>
      <div className="mg-inspector-row">
        <label className="mg-field mg-inline">
          <span>Speed</span>
          <select
            value={speed}
            disabled={readOnly}
            data-testid="mograph-clip-speed"
            onChange={(e) => {
              const v = Number(e.target.value);
              edit((s) => setClipSpeed(s, id, v));
              seal();
              e.currentTarget.blur(); // Space plays again instead of reopening the list
            }}
          >
            {[...new Set([...CLIP_SPEEDS, speed])]
              .sort((a, b) => a - b)
              .map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
          </select>
        </label>
        {hasAudio ? (
          <label className="mg-field mg-inline">
            <span>Sound {Math.round(volume * 100)}%</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              disabled={readOnly}
              data-testid="mograph-clip-volume"
              onChange={(e) => {
                const v = Number(e.target.value);
                edit((s) => setClipVolume(s, id, v), `clip:${id}:volume`);
              }}
              onPointerUp={(e) => e.currentTarget.blur()}
              onBlur={seal}
            />
          </label>
        ) : (
          <span className="mg-dim">No sound in this file</span>
        )}
        <button
          className="mg-btn"
          disabled={readOnly}
          data-testid="mograph-clip-remove"
          onClick={() => {
            edit((s) => removeClip(s, id));
            seal();
          }}
        >
          Remove from video
        </button>
      </div>
    </div>
  );
}
