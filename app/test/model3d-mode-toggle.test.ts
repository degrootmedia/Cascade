/**
 * The 3D Assistant's Forma/Tripo toggle and Tripo sign-in (2026-12-06): the toggle is the same component as the top
 * bar's OpenArt/Higgsfield toggle (SegmentedToggle: `.media-toggle` with `.media-half` halves, the chosen one
 * `.active`), it switches the saved mode, it is locked while a request runs, and the Tripo sign-in shows where it is
 * needed. Rendered with React against a stand-in `window.cascade`.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Model3dWorkspace } from "../src/renderer/src/model3d/Model3dWorkspace.js";
import { MediaProviderToggle } from "../src/renderer/src/components/MediaProviderToggle.js";
import type { Model3dEvent, Model3dMode, Model3dTripo, Model3dView } from "../src/shared/model3d.js";

const g = globalThis as Record<string, any>;
let container: HTMLElement;
let root: Root | null = null;
let calls: Array<[string, ...unknown[]]>;
let view: Model3dView;
let listener: ((e: Model3dEvent) => void) | null;

function viewOf(mode: Model3dMode, tripo: Model3dTripo, busy = false): Model3dView {
  return { display: [], costs: [], busy, work: "C:\\w", mediaBase: "cascade-media://model3d/", models: [], servers: [{ name: "forma", connected: true, toolCount: 4 }], mode, tripo, external: null, owner: null };
}

beforeEach(() => {
  calls = [];
  listener = null;
  view = viewOf("forma", { state: "signed-out" });
  g.window.cascade = {
    openModel3d: async () => view,
    setModel3dMode: async (_productionId: string, mode: Model3dMode) => {
      calls.push(["setModel3dMode", mode]);
      view = { ...view, mode };
      return view;
    },
    signInTripo: async () => {
      calls.push(["signInTripo"]);
      return { state: "connected", tools: ["x"] } satisfies Model3dTripo;
    },
    cancelTripoSignIn: () => calls.push(["cancelTripoSignIn"]),
    signOutTripo: async () => ({ state: "signed-out" }),
    onModel3dEvent: (cb: (e: Model3dEvent) => void) => {
      listener = cb;
      return () => (listener = null);
    },
    listMographs: async () => [],
  };
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

async function render(): Promise<void> {
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Model3dWorkspace, { productionId: "prod-1", active: true, model: "m", onOpenSettings: () => {} }));
  });
  await act(async () => {});
}
const toggle = (): HTMLElement => container.querySelector('[data-testid="model3d-mode"]') as HTMLElement;
const halves = (): HTMLButtonElement[] => [...toggle().querySelectorAll("button")] as HTMLButtonElement[];

describe("the Forma/Tripo toggle", () => {
  it("is the top bar's switch: the same component, classes and roles as the OpenArt/Higgsfield toggle", async () => {
    await render();
    expect(toggle().className).toContain("media-toggle");
    expect(toggle().getAttribute("role")).toBe("radiogroup");
    expect(halves().map((b) => [b.className, b.getAttribute("role"), b.getAttribute("aria-checked"), b.textContent])).toEqual([
      ["media-half active", "radio", "true", "Forma"],
      ["media-half", "radio", "false", "Tripo"],
    ]);
    // The top bar's toggle renders through the same component: same pill, same halves.
    const top = document.createElement("div");
    const r = createRoot(top);
    act(() =>
      r.render(
        createElement(MediaProviderToggle, {
          active: "openart",
          credits: { openart: 120, "higgsfield-cli": 3.5, "openart-cli": null },
          available: { openart: true, "higgsfield-cli": true, "openart-cli": true },
          providers: [
            { id: "openart", displayName: "OpenArt", available: true },
            { id: "higgsfield-cli", displayName: "Higgsfield", available: true },
          ],
          onSelect: () => {},
        } as never)
      )
    );
    const pill = top.querySelector(".media-toggle")!;
    expect(pill.getAttribute("role")).toBe("radiogroup");
    expect([...pill.querySelectorAll("button")].map((b) => [b.className, b.querySelector("img.media-logo") !== null, b.querySelector(".media-balance")?.textContent])).toEqual([
      ["media-half active", true, "120"],
      ["media-half", true, "3.5"],
    ]);
    act(() => r.unmount());
  });

  it("switches the saved mode, and the empty chat and examples follow it", async () => {
    await render();
    expect(container.textContent).toContain("models it with Forma");
    await act(async () => halves()[1].click());
    expect(calls).toEqual([["setModel3dMode", "tripo"]]);
    expect(halves()[1].className).toBe("media-half active");
    expect(container.textContent).toContain("Tripo Studio makes the model from your words or a picture");
    expect(container.textContent).toContain("treasure chest");
    // Clicking the chosen half again changes nothing.
    await act(async () => halves()[1].click());
    expect(calls).toHaveLength(1);
  });

  it("says what each mode means in its tooltip, the same words as the empty chat (2026-12-06)", async () => {
    await render();
    const [forma, tripo] = halves();
    expect(forma.title).toBe("Forma builds new shapes to exact sizes, locally; Tripo paints them and does anything you ask Tripo for (Tripo Studio credits)");
    expect(tripo.title).toBe("Tripo Studio does it all: models from words or pictures, textures, rigs, animation, remeshing (Tripo Studio credits)");
    // Forma mode: Tripo by name for anything else, and an example that does so.
    expect(container.textContent).toContain("Name Tripo for anything else: a model from a picture, a character, rigging or animation.");
    expect(container.textContent).toContain("Use Tripo to make a cartoon fox sitting upright, then rig it and make it wave.");
    expect(container.textContent).toContain("The Mograph Assistant can ask for models too: they land in the same gallery.");
  });

  it("is locked while a request runs", async () => {
    view = viewOf("forma", { state: "connected", tools: [] }, true);
    await render();
    expect(halves().every((b) => b.disabled)).toBe(true);
    await act(async () => halves()[1].click());
    expect(calls).toEqual([]);
  });
});

describe("requests of the Mograph Assistant on the 3D tab (2026-12-06)", () => {
  const glb = (name: string) => ({ name, ext: "glb", bytes: 1000, mtimeMs: 1 });
  const cave = { projectId: "p1", projectName: "Cave" };

  it("a bar says who asked and what it does, with Stop; the toggle and composer are locked; it goes when the request ends", async () => {
    g.window.cascade.stopModel3d = () => calls.push(["stopModel3d"]);
    view = { ...viewOf("forma", { state: "connected", tools: [] }, true), external: { from: "Mograph · Cave", mode: "tripo", line: "Starting", started: 1 } };
    await render();
    const bar = (): HTMLElement | null => container.querySelector('[data-testid="model3d-external"]');
    expect(bar()!.textContent).toBe("Working for Mograph · CaveStartingStop");
    expect(halves().every((b) => b.disabled)).toBe(true);
    expect((container.querySelector('[role="textbox"][aria-label="Message to 3D Suite"]') as HTMLElement).dataset.placeholder).toBe("The assistant is working for Mograph · Cave…");
    await act(async () => listener!({ type: "external", external: { from: "Mograph · Cave", mode: "tripo", line: "Tripo: text to model job running", started: 1 } }));
    expect(bar()!.textContent).toContain("Tripo: text to model job running");
    await act(async () => (bar()!.querySelector("button") as HTMLButtonElement).click());
    expect(calls).toContainEqual(["stopModel3d"]);
    await act(async () => listener!({ type: "external", external: null }));
    expect(bar()).toBeNull();
  });

  it("each gallery card says who made it and which Mograph project asked; the detail says it in words", async () => {
    view = {
      ...viewOf("forma", { state: "connected", tools: [] }),
      models: [
        { stem: "treasure-chest", files: [glb("treasure-chest.glb")], preview: null, mtimeMs: 3, made: { by: "tripo", op: "text_to_model", for: cave, at: "2026-12-06T21:00:00.000Z" } },
        { stem: "crate", files: [glb("crate.glb"), { name: "crate.forma", ext: "forma", bytes: 10, mtimeMs: 2 }], preview: null, mtimeMs: 2, made: { by: "forma" } },
        { stem: "old", files: [glb("old.glb")], preview: null, mtimeMs: 1 },
      ],
    };
    await render();
    const chips = (stem: string): string[] => [...container.querySelectorAll(`[data-stem="${stem}"] .m3-chip`)].map((c) => c.textContent ?? "");
    expect(chips("treasure-chest")).toEqual(["Tripo", "Mograph · Cave"]);
    expect(chips("crate")).toEqual(["Forma"]);
    expect(chips("old")).toEqual([]);
    await act(async () => (container.querySelector('[data-stem="treasure-chest"]') as HTMLButtonElement).click());
    expect(container.querySelector('[data-testid="model3d-made"]')!.textContent).toMatch(/^Made by Tripo \(text to model\), asked for by the Mograph Assistant for “Cave”, /);
  });
});

describe("Sign in to Tripo", () => {
  it("in Tripo mode while signed out: one button, and nothing to install", async () => {
    view = viewOf("tripo", { state: "signed-out" });
    await render();
    const panel = container.querySelector('[data-testid="model3d-tripo-setup"]')!;
    expect(panel.textContent).toContain("Tripo makes the models and their textures, rigs and animation.");
    expect(panel.textContent).toContain("nothing to install");
    await act(async () => (panel.querySelector('[data-testid="model3d-tripo-signin"]') as HTMLButtonElement).click());
    expect(calls).toEqual([["signInTripo"]]);
    expect(container.querySelector('[data-testid="model3d-tripo-setup"]')).toBeNull();
    expect(container.querySelector('[data-testid="model3d-tripo"]')!.textContent).toBe("tripo · signed in");
  });

  it("in Forma mode it offers the sign-in for texturing and for what Tripo is asked for; while the browser is open, Cancel", async () => {
    await render();
    expect(container.querySelector('[data-testid="model3d-tripo-setup"]')!.textContent).toContain("Tripo textures Forma's models, and makes, rigs or animates a model when you ask for Tripo.");
    await act(async () => listener!({ type: "tripo", tripo: { state: "signing-in" } }));
    const panel = container.querySelector('[data-testid="model3d-tripo-setup"]')!;
    expect(panel.textContent).toContain("Waiting for the browser");
    await act(async () => (panel.querySelector("button") as HTMLButtonElement).click());
    expect(calls).toEqual([["cancelTripoSignIn"]]);
  });

  it("says why the last sign-in failed", async () => {
    view = viewOf("tripo", { state: "error", message: "Tripo's sign-in service is turning requests away for a while (rate limit)." });
    await render();
    expect(container.querySelector('[data-testid="model3d-tripo-setup"]')!.textContent).toContain("(rate limit)");
    expect(container.querySelector('[data-testid="model3d-tripo"]')!.textContent).toBe("tripo · error");
  });
});
