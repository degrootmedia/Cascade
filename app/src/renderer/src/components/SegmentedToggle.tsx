/**
 * The app's provider switch: a pill with one half per choice, the chosen half ringed in the accent colour. The top
 * bar's OpenArt/Higgsfield toggle (MediaProviderToggle) and the 3D Assistant's Forma/Tripo toggle are both this
 * component, so they look and behave the same (styles: `.media-toggle`, `.media-half` in styles.css).
 */
export interface ToggleChoice<T extends string> {
  id: T;
  /** The vendor's mark, 18 px. */
  logo?: string;
  /** Words in the half ("Forma"). */
  label?: string;
  /** A figure after the mark or words (a credit balance), in tabular numbers. */
  detail?: string;
  title?: string;
  ariaLabel?: string;
}

export function SegmentedToggle<T extends string>({
  choices,
  active,
  onSelect,
  ariaLabel,
  className,
  testId,
  disabled,
}: {
  choices: ReadonlyArray<ToggleChoice<T>>;
  active: T;
  onSelect: (id: T) => void;
  ariaLabel: string;
  className?: string;
  testId?: string;
  /** Shown but not switchable (a request is running). */
  disabled?: boolean;
}) {
  // Every click is passed on, the chosen half's too (the top bar's toggle has always done so).
  return (
    <div className={"media-toggle" + (className ? ` ${className}` : "")} role="radiogroup" aria-label={ariaLabel} data-testid={testId}>
      {choices.map((c) => {
        const isActive = active === c.id;
        return (
          <button
            key={c.id}
            role="radio"
            aria-checked={isActive}
            aria-label={c.ariaLabel ?? c.label ?? c.id}
            title={c.title}
            className={"media-half" + (isActive ? " active" : "")}
            disabled={disabled}
            onClick={() => onSelect(c.id)}
          >
            {c.logo && <img src={c.logo} alt="" width={18} height={18} className="media-logo" draggable={false} />}
            {c.label}
            {c.detail !== undefined && <span className="media-balance">{c.detail}</span>}
          </button>
        );
      })}
    </div>
  );
}
