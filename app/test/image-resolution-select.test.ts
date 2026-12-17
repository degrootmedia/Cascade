/**
 * The Resolution box every image picker shares (ImageResolutionSelect):
 *  - it offers the tiers the model lists (Nano Banana 3 lists 8k), the stock 1k/2k/4k otherwise;
 *  - it shows the tier a pick is sent as, and never changes the saved pick by itself;
 *  - a style frame's box has an Auto option for "no pick of its own", and reads its own model's options;
 *  - no image picker keeps a list of its own (source guard).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { CliModelSchema } from "../src/shared/ipc.js";
import { closestResolution } from "../src/shared/resolution.js";
import { imageResChoice } from "../src/renderer/src/components/resolution.js";
import { ImageResolutionSelect, ModelImageResolutionSelect } from "../src/renderer/src/components/production/ImageResolutionSelect.js";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** A schema as `model get` gives it: `resolution` lists the model's own tiers, or is absent. */
const schemaWith = (values?: string[]) => ({
  jobType: "image", cliVersion: null, fetchedAt: 0, aspectRatios: ["16:9"], durations: [], roles: [], raw: null,
  fields: values ? [{ name: "resolution", flag: "resolution", aliases: [], kind: "enum", group: "basic", values, default: values[0] }] : [],
}) as unknown as CliModelSchema;
const NB3 = schemaWith(["1k", "2k", "4k", "8k"]);
const UP_TO_4K = schemaWith(["1k", "2k", "4k"]);

let root: Root | null = null;
beforeEach(() => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  document.body.innerHTML = "";
});
const box = () => document.querySelector<HTMLSelectElement>("select")!;
const tiers = () => Array.from(box().options).map((o) => o.value);
const pick = async (value: string) => {
  await act(async () => {
    box().value = value;
    box().dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("what the box offers and shows (imageResChoice)", () => {
  it("offers the model's own tiers, the stock ones for a model that lists none", () => {
    expect(imageResChoice(NB3, "4k")).toEqual({ options: ["1k", "2k", "4k", "8k"], shown: "4k" });
    expect(imageResChoice(schemaWith(), "2k")).toEqual({ options: ["1k", "2k", "4k"], shown: "2k" });
    expect(imageResChoice(schemaWith(), "2k", ["1k", "2k"])).toEqual({ options: ["1k", "2k"], shown: "2k" });
  });

  it("shows a pick the model does not list as the tier main sends it as", () => {
    const shown = imageResChoice(UP_TO_4K, "8k").shown;
    expect(shown).toBe("4k");
    expect(shown).toBe(closestResolution("8k", ["1k", "2k", "4k"]));
    // A provider that names its tiers in capitals (OpenArt forms list "2K", "4K").
    expect(imageResChoice(schemaWith(["2K", "4K"]), "1k").shown).toBe("2K");
  });

  it("before the model's options are known, shows the pick as saved, added to the list when the list lacks it", () => {
    expect(imageResChoice(null, "8k")).toEqual({ options: ["1k", "2k", "4k", "8k"], shown: "8k" });
    expect(imageResChoice(null, "2k")).toEqual({ options: ["1k", "2k", "4k"], shown: "2k" });
  });
});

describe("ImageResolutionSelect", () => {
  it("offers 8k for a model that lists it, and reports the tier picked", async () => {
    const change = vi.fn();
    await act(async () => { root!.render(createElement(ImageResolutionSelect, { schema: NB3, value: "1k", onChange: change })); });
    expect(tiers()).toEqual(["1k", "2k", "4k", "8k"]);
    expect(box().value).toBe("1k");
    await pick("8k");
    expect(change).toHaveBeenCalledWith("8k");
  });

  it("never changes the pick by itself: a model without 8k shows 4k, a model with 8k shows the pick again", async () => {
    const change = vi.fn();
    await act(async () => { root!.render(createElement(ImageResolutionSelect, { schema: UP_TO_4K, value: "8k", onChange: change })); });
    expect(box().value).toBe("4k");
    await act(async () => { root!.render(createElement(ImageResolutionSelect, { schema: NB3, value: "8k", onChange: change })); });
    expect(box().value).toBe("8k");
    expect(change).not.toHaveBeenCalled();
  });

  it("with an Auto option: no pick shows Auto, picking Auto reports no pick, picking a tier reports it", async () => {
    const change = vi.fn();
    const props = { schema: NB3, inherit: { label: "Auto (2k)" }, onChange: change };
    await act(async () => { root!.render(createElement(ImageResolutionSelect, { ...props, value: undefined })); });
    expect(Array.from(box().options).map((o) => o.textContent)).toEqual(["Auto (2k)", "1k", "2k", "4k", "8k"]);
    expect(box().selectedOptions[0].textContent).toBe("Auto (2k)");
    await pick("8k");
    expect(change).toHaveBeenLastCalledWith("8k");
    await act(async () => { root!.render(createElement(ImageResolutionSelect, { ...props, value: "8k" })); });
    expect(box().value).toBe("8k");
    await pick("");
    expect(change).toHaveBeenLastCalledWith(undefined);
  });
});

describe("ModelImageResolutionSelect (a style frame's box)", () => {
  it("reads the options of the model it is given, and of the next one when the model changes", async () => {
    const modelOptions = vi.fn(async (id: string) => (id === "higgsfield-cli:nano_banana_3" ? NB3 : UP_TO_4K));
    (globalThis as any).window.cascade = { modelOptions };
    const render = (modelId: string) =>
      act(async () => { root!.render(createElement(ModelImageResolutionSelect, { modelId, value: "8k", onChange: () => {} })); });
    await render("higgsfield-cli:nano_banana_3");
    expect(modelOptions).toHaveBeenLastCalledWith("higgsfield-cli:nano_banana_3");
    expect(tiers()).toEqual(["1k", "2k", "4k", "8k"]);
    expect(box().value).toBe("8k");
    await render("higgsfield-cli:seedream");
    expect(modelOptions).toHaveBeenLastCalledWith("higgsfield-cli:seedream");
    expect(tiers()).toEqual(["1k", "2k", "4k"]);
    expect(box().value).toBe("4k");
  });

  it("asks nothing for Auto, and offers the stock tiers with the saved pick", async () => {
    const modelOptions = vi.fn(async () => NB3);
    (globalThis as any).window.cascade = { modelOptions };
    await act(async () => { root!.render(createElement(ModelImageResolutionSelect, { modelId: "auto", value: "8k", onChange: () => {} })); });
    expect(modelOptions).not.toHaveBeenCalled();
    expect(tiers()).toEqual(["1k", "2k", "4k", "8k"]);
    expect(box().value).toBe("8k");
  });
});

describe("every image picker uses the shared box", () => {
  const renderer = path.resolve(__dirname, "../src/renderer/src");
  const read = (rel: string) => fs.readFileSync(path.join(renderer, rel), "utf8").replace(/\r\n/g, "\n");
  function listTsx(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? listTsx(path.join(dir, e.name)) : e.name.endsWith(".tsx") ? [path.join(dir, e.name)] : []);
  }

  it("no picker lists image tiers of its own", () => {
    const own = listTsx(renderer)
      .filter((f) => /<option value="[124]k"/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(renderer, f).replace(/\\/g, "/"));
    expect(own).toEqual([]);
  });

  it("the storyboard picker, a style's frame, the frame-edit popup, the character builder and the image form have it", () => {
    const workspace = read("components/ProductionWorkspace.tsx");
    expect(workspace).toContain("<ImageResolutionSelect\n                      schema={boardSchema}");
    expect(workspace).toContain("<ModelImageResolutionSelect");
    expect(read("components/production/boards.tsx")).toContain("<ImageResolutionSelect schema={editSchema}");
    expect(read("components/production/references.tsx")).toContain("<ImageResolutionSelect schema={charSchema}");
    expect(read("components/production/ImageGenForm.tsx")).toContain("<ImageResolutionSelect");
  });
});
