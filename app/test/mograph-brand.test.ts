/**
 * Mograph Suite's "Use production brand" (tasks/todo.md, B2): a production's brand as the suites read it (Design's
 * palette and font, and its styles), and what the agent is told of it with each message, on and off.
 */
import { describe, expect, it } from "vitest";
import { productionBrandOf, type ProductionBrand } from "../src/shared/look.js";
import { brandState } from "../src/main/mograph/brand.js";
import { brandWords } from "../src/renderer/src/mograph/MographWorkspace.js";

const style = (name: string, prompt: string) => ({ id: name, index: 1, name, prompt });

describe("productionBrandOf", () => {
  it("takes Design's palette (hex only, at most five, lower case), its font and its styles, the master first", () => {
    expect(productionBrandOf({ brand: { colors: ["#0D1117", "a371f7", "red", "#fff", "#111", "#222", "#333"], font: "  Inter " }, styles: [style("Heroic 3D", " A glossy 3D look. "), style("Noir", "Black and white.")], visualStyle: "" })).toEqual({
      colors: ["#0d1117", "#a371f7", "#fff", "#111", "#222"],
      font: "Inter",
      styles: [
        { name: "Heroic 3D", prompt: "A glossy 3D look." },
        { name: "Noir", prompt: "Black and white." },
      ],
    });
  });

  it("an older production's master style is its visualStyle; a style with no words is left out", () => {
    expect(productionBrandOf({ styles: [], visualStyle: "Watercolor, soft light." })).toEqual({ colors: [], font: null, styles: [{ name: "Master style", prompt: "Watercolor, soft light." }] });
    expect(productionBrandOf({ styles: [style("Empty", "  ")], visualStyle: "" })).toBeNull();
  });

  it("is null when Design has set none of it", () => {
    expect(productionBrandOf({ brand: { colors: [] }, styles: [], visualStyle: "" })).toBeNull();
  });
});

describe("brandState: what the agent is told with each message", () => {
  const brand: ProductionBrand = { colors: ["#0d1117", "#a371f7"], font: "Inter", styles: [{ name: "Heroic 3D", prompt: "A glossy 3D look." }, { name: "Noir", prompt: "Black and white." }] };

  it("on: the palette and font to use, then the styles for the pictures it makes", () => {
    expect(brandState(brand, true)).toEqual([
      'Production brand, on for this video: use its colors #0d1117, #a371f7 (backgrounds, text, accents) and its font "Inter" (fontFamily "Inter, sans-serif" on every text), unless a message asks otherwise.',
      'Production styles (Design), for the look of pictures you make. The master, "Heroic 3D": A glossy 3D look.',
      'Another production style, "Noir": Black and white.',
    ]);
  });

  it("off: the agent is told so, since what it heard before may still speak of the brand", () => {
    expect(brandState(brand, false)).toEqual(["Production brand: off for this video (the user's choice), so choose colors, fonts and the look of pictures freely."]);
  });

  it("no brand, nothing to say; a long style is cut short", () => {
    expect(brandState(null, true)).toEqual([]);
    expect(brandState(null, false)).toEqual([]);
    const long = brandState({ colors: [], font: null, styles: [{ name: "Long", prompt: "x".repeat(900) }] }, true);
    expect(long).toHaveLength(1);
    expect(long[0]).toMatch(/The master, "Long": x{399}…$/);
  });

  it("the switch's tooltip says what it hands the assistant", () => {
    expect(brandWords(brand)).toBe("On: the assistant uses the production's colors (#0d1117, #a371f7), font (Inter) and Design styles (Heroic 3D, Noir), set in Design. Off: it chooses its own.");
    expect(brandWords({ colors: [], font: "Inter", styles: [] })).toBe("On: the assistant uses the production's font (Inter), set in Design. Off: it chooses its own.");
  });
});
