/**
 * What can be done with a suite's result (an Image Suite image, a 3D Suite model, a Mograph Suite export or frame),
 * the same in every suite and in the same order, as buttons and on right-click:
 *
 *   Use in… (a shot's frame or clip, a Mograph video) · Save as reference… · Edit in Image Suite · Show in folder ·
 *   Rename… · Delete…
 *
 * A suite fills in the ones its result has (`ResultActionSpec`); the order comes from here. "Use in…" is one button
 * when there is one place to use it, else a menu of them. On right-click the same actions come first (the "Use in…"
 * places one by one), then the picture's own items (Save image as…, Copy image…) from GenerationMenu.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

export interface ResultAct {
  onClick(): void;
  /** The words on it, when not the usual ones ("Edit this image" inside Image Suite). */
  label?: string;
  disabled?: boolean;
  /** Its tooltip; when it is off, why. */
  title?: string;
  testId?: string;
}

/** A place a result can be used: its words say the whole action ("Use as frame for shot…"). */
export interface ResultUse extends ResultAct {
  label: string;
}

export interface ResultActionSpec {
  use?: ResultUse[];
  reference?: ResultAct;
  edit?: ResultAct;
  folder?: ResultAct;
  rename?: ResultAct;
  remove?: ResultAct;
}

const WORDS = { reference: "Save as reference…", edit: "Edit in Image Suite", folder: "Show in folder", rename: "Rename…", remove: "Delete…" } as const;
type Single = keyof typeof WORDS;
const ORDER: readonly Single[] = ["reference", "edit", "folder", "rename", "remove"];

/** The actions in their order, "Use in…" places one by one (for a menu). */
function flat(spec: ResultActionSpec): Array<ResultAct & { label: string; key: string; danger?: boolean }> {
  return [
    ...(spec.use ?? []).map((u, i) => ({ ...u, key: `use${i}` })),
    ...ORDER.flatMap((k) => {
      const a = spec[k];
      return a ? [{ ...a, label: a.label ?? WORDS[k], key: k, danger: k === "remove" }] : [];
    }),
  ];
}

/** The actions as a row of buttons. `buttonClass`: the suite's own button look. */
export function ResultActionBar({ spec, buttonClass = "", className = "" }: { spec: ResultActionSpec; buttonClass?: string; className?: string }) {
  const use = spec.use ?? [];
  const singles = ORDER.flatMap((k) => (spec[k] ? [[k, spec[k]!] as const] : []));
  const button = (key: string, a: ResultAct, label: string, danger = false) => (
    <button
      key={key}
      type="button"
      className={`${buttonClass}${danger ? " danger" : ""}`.trim()}
      disabled={a.disabled}
      title={a.title}
      data-testid={a.testId}
      onClick={a.onClick}
    >
      {label}
    </button>
  );
  return (
    <div className={`result-actions ${className}`.trim()} data-testid="result-actions">
      {use.length === 1 && button("use", use[0], use[0].label)}
      {use.length > 1 && <UseMenu uses={use} buttonClass={buttonClass} />}
      {singles.map(([k, a]) => button(k, a, a.label ?? WORDS[k], k === "remove"))}
    </div>
  );
}

/** "Use in…": a button that opens the places a result can be used. */
function UseMenu({ uses, buttonClass }: { uses: ResultUse[]; buttonClass: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const all = uses.every((u) => u.disabled);
  return (
    <div
      className="result-use"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className={buttonClass}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={all}
        title={all ? uses.find((u) => u.title)?.title : undefined}
        data-testid="result-use"
        onClick={() => setOpen((o) => !o)}
      >
        Use in… ▾
      </button>
      {open && (
        <div className="result-use-menu" role="menu">
          {uses.map((u) => (
            <button
              key={u.label}
              type="button"
              role="menuitem"
              disabled={u.disabled}
              title={u.title}
              data-testid={u.testId}
              onClick={() => {
                setOpen(false);
                u.onClick();
              }}
            >
              {u.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The actions as right-click menu items (GenerationMenu's `extra`), then a line. `close`: the menu's. */
export function resultMenuItems(spec: ResultActionSpec, close: () => void): ReactNode {
  const items = flat(spec).filter((a) => !a.disabled);
  if (!items.length) return null;
  return (
    <>
      {items.map((a) => (
        <button
          key={a.key}
          className={`ctx-item${a.danger ? " danger" : ""}`}
          title={a.title}
          onClick={() => {
            close();
            a.onClick();
          }}
        >
          {a.label}
        </button>
      ))}
      <div className="ctx-sep" />
    </>
  );
}
