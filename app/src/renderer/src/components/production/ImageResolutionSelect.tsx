/**
 * The Resolution box of every image picker (Image Suite and reference popup
 * through `ImageGenForm`, the storyboard's production-wide picker, a style's
 * frame, the frame-edit popup, the character builder).
 *
 * One box so a tier a model adds shows on all of them: it offers the model's
 * own tiers when the model lists them (Nano Banana 3 lists 8k) and the stock
 * 1k/2k/4k otherwise, and shows the tier the pick is sent as (see
 * `imageResChoice`). It never changes the saved pick by itself.
 */
import { useEffect, useState } from "react";
import type { CliModelSchema } from "../../../../shared/ipc.js";
import { imageResChoice } from "../resolution.js";

interface BoxProps {
  /** The saved pick. `undefined` is "no pick of its own": needs `inherit`. */
  value: string | undefined;
  /** The tier picked, or `undefined` when the `inherit` option was picked. */
  onChange: (resolution: string | undefined) => void;
  /** Adds a first option for "no pick of its own" (a style frame's Auto). */
  inherit?: { label: string };
  /** Tiers offered while the model lists none of its own (default 1k/2k/4k). */
  fallback?: readonly string[];
  className?: string;
  disabled?: boolean;
  title?: string;
}

/** The box for a caller that already holds the model's schema (`null` while it loads or when there is none). */
export function ImageResolutionSelect({ schema, value, onChange, inherit, fallback, className = "prod-openart-select", disabled, title }: BoxProps & {
  schema: CliModelSchema | null;
}) {
  const own = value !== undefined || !inherit;
  const { options, shown } = imageResChoice(schema, value ?? "1k", fallback);
  return (
    <select
      className={className}
      value={own ? shown : ""}
      disabled={disabled}
      title={title}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      {inherit && <option value="">{inherit.label}</option>}
      {options.map((r) => <option key={r} value={r}>{r}</option>)}
    </select>
  );
}

/** The same box for a caller that holds only the model's id: it reads that model's options itself. */
export function ModelImageResolutionSelect({ modelId, ...box }: BoxProps & {
  /** The model that will run (already resolved; "auto" or "" has no options to read). */
  modelId: string;
}) {
  const [schema, setSchema] = useState<CliModelSchema | null>(null);
  useEffect(() => {
    let live = true;
    setSchema(null);
    if (!modelId || modelId === "auto") return () => { live = false; };
    window.cascade.modelOptions(modelId)
      .then((s) => { if (live) setSchema(s); })
      .catch(() => { if (live) setSchema(null); });
    return () => { live = false; };
  }, [modelId]);
  return <ImageResolutionSelect schema={schema} {...box} />;
}
