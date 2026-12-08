// @vitest-environment jsdom
/**
 * Examples that name the production's own references (tasks/todo.md, B1): which references an example uses, the
 * Mograph and 3D examples with none, one or two of them, and how an example's tags read on its button.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { PromptReference } from "../src/renderer/src/components/production/references.js";
import { ExampleText, exampleRefNames, model3dExamples, mographExamples } from "../src/renderer/src/components/production/reference-examples.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const ref = (name: string, media?: "video" | "audio"): PromptReference => ({ id: name, name, artwork: media ? "" : `cascade-media://p/${name}.png`, ...(media ? { media, mediaPath: `references/${name}` } : {}) });
const PLAIN = ["one", "two", "three", "four"];

describe("exampleRefNames", () => {
  it("takes pictures first, videos only where the suite takes them, never audio", () => {
    const refs = [ref("Clip", "video"), ref("Voice", "audio"), ref("Logo"), ref("Lamp"), ref("Mug")];
    expect(exampleRefNames(refs)).toEqual(["Logo", "Lamp"]);
    expect(exampleRefNames([ref("Clip", "video"), ref("Logo")], { videos: true })).toEqual(["Logo", "Clip"]);
    expect(exampleRefNames([ref("Clip", "video"), ref("Voice", "audio")])).toEqual([]);
  });
});

describe("the suites' examples", () => {
  it("Mograph: the plain ones with no reference; with one, a title card; with two, an opener too", () => {
    expect(mographExamples([], PLAIN)).toEqual(PLAIN);
    const one = mographExamples([ref("Logo")], PLAIN.slice(0, 3));
    expect(one[0]).toContain("@[Logo] slides in");
    expect(one.slice(1)).toEqual(["two", "three"]);
    const two = mographExamples([ref("Logo"), ref("City night", "video")], PLAIN.slice(0, 3));
    expect(two[1]).toBe("A 10-second opener: @[City night] fills the frame with a slow push in, then @[Logo] fades up in the middle and the title types on under it.");
    expect(two).toHaveLength(3);
  });

  it("3D: a model from the first picture, first in Tripo mode, third in Forma mode", () => {
    expect(model3dExamples([], PLAIN, "forma")).toEqual(PLAIN);
    expect(model3dExamples([ref("Lamp")], PLAIN.slice(0, 3), "tripo")).toEqual(["A 3D model of @[Lamp], made from its picture: about 40 cm tall, textured like the picture.", "one", "two"]);
    expect(model3dExamples([ref("Lamp")], PLAIN, "forma")).toEqual(["one", "two", "Build @[Lamp] with Forma, after its picture: its main shapes and proportions, about 40 cm tall.", "four"]);
  });

  it("an example's tags read as the names, marked", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(createElement("p", null, createElement(ExampleText, { text: "Animate @[Logo] in over @[City night]." }))));
    expect(host.textContent).toBe("Animate Logo in over City night.");
    expect([...host.querySelectorAll(".example-tag")].map((t) => t.textContent)).toEqual(["Logo", "City night"]);
    await act(async () => root.unmount());
  });
});
