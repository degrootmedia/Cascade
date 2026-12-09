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
    listModel3dModels: async () => view.models,
    model3dTexturing: async () => null,
  };
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

async function render(props: Partial<Parameters<typeof Model3dWorkspace>[0]> = {}): Promise<void> {
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Model3dWorkspace, { productionId: "prod-1", active: true, model: "m", onOpenSettings: () => {}, ...props }));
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
    expect(container.textContent).toContain("builds it with Forma");
    await act(async () => halves()[1].click());
    expect(calls).toEqual([["setModel3dMode", "tripo"]]);
    expect(halves()[1].className).toBe("media-half active");
    expect(container.textContent).toContain("Tripo Studio makes the model from your words or a picture");
    expect(container.textContent).toContain("treasure chest");
    // Clicking the chosen half again changes nothing.
    await act(async () => halves()[1].click());
    expect(calls).toHaveLength(1);
  });

  it("says what each mode means in its tooltip, the same words as the empty chat (2026-12-08: the toggle decides)", async () => {
    await render();
    const [forma, tripo] = halves();
    expect(forma.title).toBe("Forma builds every model, to exact sizes, locally. Texturing with Tripo waits for you (Tripo Studio credits)");
    expect(tripo.title).toBe("Tripo Studio does it all: models from words or pictures, textures, rigs, animation, remeshing (Tripo Studio credits)");
    // Forma mode: Forma builds; texturing is the user's, from the model's panel; Tripo's models are Tripo mode's.
    expect(container.textContent).toContain("When you are happy with the shape, texture it with Tripo from the model’s panel (Tripo Studio credits).");
    expect(container.textContent).toContain("For a character, a creature or a model made from a picture, switch to Tripo.");
    // No example asks Tripo for a model in Forma mode (2026-12-08: the fox example did).
    expect(container.textContent).not.toContain("Use Tripo");
    expect(container.textContent).not.toContain("Name Tripo");
    expect(container.textContent).toContain("Mograph Suite can ask for models too: they land in the same gallery.");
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
    expect(chips("treasure-chest")).toEqual(["Tripo", "Mograph Suite · Cave"]);
    expect(chips("crate")).toEqual(["Forma"]);
    expect(chips("old")).toEqual([]);
    await act(async () => (container.querySelector('[data-stem="treasure-chest"]') as HTMLButtonElement).click());
    expect(container.querySelector('[data-testid="model3d-made"]')!.textContent).toMatch(/^Made by Tripo \(text to model\), asked for by Mograph Suite for “Cave”, /);
  });
});

describe("the setup strip: Tripo's sign-in (B3: one strip across the suite, not a panel in the gallery)", () => {
  const pill = (): HTMLElement => container.querySelector('[data-testid="model3d-tripo"]') as HTMLElement;
  const missing = (): string | null => container.querySelector('[data-testid="model3d-missing"]')?.textContent ?? null;

  it("in Tripo mode while signed out: the strip says so with Sign in, the empty chat says what to do, nothing to install", async () => {
    view = viewOf("tripo", { state: "signed-out" });
    await render();
    expect(pill().textContent).toBe("Tripo: signed outSign in");
    expect(pill().className).toBe("m3-state warn");
    expect(pill().title).toBe("Tripo makes the models and their textures, rigs and animation. Sign in with your Tripo Studio account (jobs spend its credits); there is nothing to install.");
    expect(missing()).toBe("Sign in to Tripo first (in the strip above). Sign in with your Tripo Studio account (jobs spend its credits); there is nothing to install.");
    await act(async () => (container.querySelector('[data-testid="model3d-tripo-signin"]') as HTMLButtonElement).click());
    expect(calls).toEqual([["signInTripo"]]);
    expect(pill().textContent).toBe("Tripo: signed inSign out");
    expect(pill().className).toBe("m3-state ok");
    expect(missing()).toBeNull();
  });

  it("in Forma mode Tripo is optional (texturing only, when asked); while the browser is open, Cancel", async () => {
    await render();
    expect(pill().className).toBe("m3-state dim");
    expect(pill().title).toContain("In Forma mode Tripo only textures models, when you ask.");
    expect(missing()).toBeNull();
    await act(async () => listener!({ type: "tripo", tripo: { state: "signing-in" } }));
    expect(pill().textContent).toBe("Tripo: waiting for the browser…Cancel");
    await act(async () => (pill().querySelector("button") as HTMLButtonElement).click());
    expect(calls).toEqual([["cancelTripoSignIn"]]);
  });

  it("says why the last sign-in failed", async () => {
    view = viewOf("tripo", { state: "error", message: "Tripo's sign-in service is turning requests away for a while (rate limit)." });
    await render();
    expect(pill().textContent).toBe("Tripo: errorSign in");
    expect(pill().title).toBe("Tripo's sign-in service is turning requests away for a while (rate limit).");
  });
});

describe("the setup strip: Forma", () => {
  const pill = (): HTMLElement | null => container.querySelector('[data-testid="model3d-forma"]');

  it("ready: its tools on hover", async () => {
    await render();
    expect(pill()!.textContent).toBe("Forma: ready");
    expect(pill()!.title).toBe("forma · 4 tools");
  });

  it("not set up: one button has Cascade set it up (nothing to do in Settings), and the empty chat says so too", async () => {
    view = { ...viewOf("forma", { state: "signed-out" }), servers: [] };
    let opened = 0;
    let done: (out: { ok: true } | { ok: false; error: string }) => void = () => {};
    (window.cascade as unknown as Record<string, unknown>).setupForma = () => {
      calls.push(["setupForma"]);
      return new Promise((resolve) => (done = resolve));
    };
    const how = "Click “Set up Forma”: Cascade fetches it and adds it for you (once, about a megabyte, over the internet).";
    const missing = (): string => container.querySelector('[data-testid="model3d-missing"]')!.textContent!;
    await render({ onOpenSettings: () => void opened++ });
    expect(pill()!.textContent).toBe("Forma: not set upSet up Forma");
    expect(pill()!.title).toBe(how);
    expect(missing()).toBe(`Forma is not set up yet. ${how}`);

    // While Cascade fetches it there is nothing to click.
    await act(async () => (container.querySelector('[data-testid="model3d-forma-setup"]') as HTMLButtonElement).click());
    expect(calls).toEqual([["setupForma"]]);
    expect(opened).toBe(0);
    expect(pill()!.textContent).toBe("Forma: setting up…");
    expect(pill()!.querySelector("button")).toBeNull();
    expect(missing()).toBe("Cascade is setting Forma up…");

    // It did not work: the reason, and the button again.
    await act(async () => done({ ok: false, error: "Forma could not be fetched from npm (is this computer online?). ENOTFOUND" }));
    expect(pill()!.textContent).toBe("Forma: not set upSet up Forma");
    expect(pill()!.title).toBe("Forma could not be fetched from npm (is this computer online?). ENOTFOUND");
    expect(missing()).toBe("Forma could not be set up. Forma could not be fetched from npm (is this computer online?). ENOTFOUND");

    // It worked: the suite's servers say the rest.
    await act(async () => (container.querySelector('[data-testid="model3d-forma-setup"]') as HTMLButtonElement).click());
    await act(async () => done({ ok: true }));
    await act(async () => listener!({ type: "servers", servers: [{ name: "forma", connected: true, toolCount: 4, kind: "forma" }] }));
    expect(pill()!.textContent).toBe("Forma: ready");
    expect(container.querySelector('[data-testid="model3d-missing"]')).toBeNull();
  });

  it("an error says why and can be set up again; while starting it says so; in Tripo mode it is not shown", async () => {
    view = { ...viewOf("forma", { state: "signed-out" }), servers: [{ name: "forma", connected: false, toolCount: 0, error: "spawn forma ENOENT" }] };
    (window.cascade as unknown as Record<string, unknown>).setupForma = async () => {
      calls.push(["setupForma"]);
      return { ok: true };
    };
    await render();
    // Cascade's own Forma can be set up again (a fetch cut short, a Cascade that moved); a server of the user's own is in Settings.
    expect(pill()!.textContent).toBe("Forma: errorSet up againOpen Settings");
    expect(pill()!.title).toBe("spawn forma ENOENT");
    await act(async () => (container.querySelector('[data-testid="model3d-forma-setup"]') as HTMLButtonElement).click());
    expect(calls).toEqual([["setupForma"]]);
    // Another 3D server failed and Forma is not there at all: the button sets Forma up.
    await act(async () => listener!({ type: "servers", servers: [{ name: "blender", connected: false, toolCount: 0, error: "no Blender" }] }));
    expect(pill()!.textContent).toBe("Forma: errorSet up FormaOpen Settings");
    await act(async () => listener!({ type: "servers", servers: [{ name: "forma", connected: false, toolCount: 0 }] }));
    expect(pill()!.textContent).toBe("Forma: starting…");
    await act(async () => halves()[1].click());
    expect(pill()).toBeNull();
  });
});
