/**
 * The Production Assistant's view state. Its pages (Script, Design, Storyboard, Animatic, Assembly) are
 * `prod.currentStep`, saved in the production. Its tools are panels that take the page's place: Moodboard, the
 * three suites and Expenses. One value says which tool is in front (null: the page), so opening one closes the
 * others by construction. Pages are places, not a sequence: nothing here numbers them.
 */

export type ProdPanel = "moodboard" | "image" | "mograph" | "model3d" | "expenses";

export interface ProdTool {
  panel: ProdPanel;
  label: string;
  /** Shown as a small "beta" pill beside the label. */
  beta?: boolean;
  /** The button's tooltip. */
  title: string;
}

/** The tools, in the order the nav shows them (right of the pages). */
export const PROD_TOOLS: readonly ProdTool[] = [
  { panel: "moodboard", label: "Moodboard", title: "Every reference of this production on a PureRef-style canvas" },
  { panel: "image", label: "Image Suite", title: "Generate, edit and upscale images for this production, with history and A/B compare" },
  { panel: "mograph", label: "Mograph Suite", beta: true, title: "Motion graphics and software demo videos for this production" },
  { panel: "model3d", label: "3D Suite", beta: true, title: "3D props, set pieces and product mock-ups for this production" },
  { panel: "expenses", label: "Expenses", title: "Running tally of every AI generation and purchased asset" },
];

const PANELS: ReadonlySet<string> = new Set(PROD_TOOLS.map((t) => t.panel));

export const isProdPanel = (v: unknown): v is ProdPanel => typeof v === "string" && PANELS.has(v);

/**
 * Tools that stay mounted, hidden, once opened while their production is open. They hold live editors (undo, the
 * playhead, a running request's progress) that a visit to another page must not throw away.
 */
export const KEPT_MOUNTED: ReadonlySet<ProdPanel> = new Set<ProdPanel>(["mograph", "model3d"]);

export interface KeptState {
  prodId: string | null;
  panels: readonly ProdPanel[];
}

/**
 * The kept-mounted tools after `panel` is shown in production `prodId`: they collect as they are opened and are let
 * go when another production opens. Returns `prev` itself when nothing changed, so it can feed a state setter.
 */
export function keepMounted(prev: KeptState, prodId: string | null, panel: ProdPanel | null): KeptState {
  const base = prev.prodId === prodId ? prev.panels : [];
  const panels = panel && KEPT_MOUNTED.has(panel) && !base.includes(panel) ? [...base, panel] : base;
  return prodId === prev.prodId && panels === prev.panels ? prev : { prodId, panels };
}

/**
 * Who answers Undo/Redo (the header's buttons and Ctrl+Z) while `panel` is in front: the video in Mograph Suite
 * ("panel"), nothing in 3D Suite, and the production everywhere else. Ctrl+Z then never undoes a production change
 * the user can't see.
 */
export type UndoOwner = "production" | "panel" | "none";

export function undoOwner(panel: ProdPanel | null): UndoOwner {
  if (panel === "mograph") return "panel";
  if (panel === "model3d") return "none";
  return "production";
}

const storageKey = (prodId: string): string => `cascade.prod.panel.${prodId}`;

/** The tool production `prodId` was last left on in this window, or null (its page). Never throws. */
export function readStoredPanel(storage: Pick<Storage, "getItem"> | null, prodId: string): ProdPanel | null {
  try {
    const v = storage?.getItem(storageKey(prodId));
    return isProdPanel(v) ? v : null;
  } catch {
    return null;
  }
}

/** Remember the tool production `prodId` is on (null: its page). Never throws. */
export function storePanel(storage: Pick<Storage, "setItem" | "removeItem"> | null, prodId: string, panel: ProdPanel | null): void {
  try {
    if (panel) storage?.setItem(storageKey(prodId), panel);
    else storage?.removeItem(storageKey(prodId));
  } catch {
    /* storage unavailable: the view just isn't remembered */
  }
}
