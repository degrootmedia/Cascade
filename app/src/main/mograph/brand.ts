/**
 * Mograph Suite's "Use production brand" (tasks/todo.md, B2): what the agent is told of the production's brand with
 * each message. On (the default), the video matches Design's palette and font, and the pictures it makes follow the
 * production's styles; off, the agent is told so, since its history may still speak of the brand.
 */
import type { ProductionBrand } from "../../shared/look.js";

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** A style's words as one sentence, cut short when long. */
const said = (text: string, max: number): string => {
  const c = clip(text.replace(/[\s.;,]+$/, ""), max);
  return c.endsWith("…") ? c : `${c}.`;
};

export function brandState(brand: ProductionBrand | null, on: boolean): string[] {
  if (!brand) return [];
  if (!on) return ["Production brand: off for this video (the user's choice), so choose colors, fonts and the look of pictures freely."];
  const lines: string[] = [];
  const parts = [
    brand.colors.length ? `colors ${brand.colors.join(", ")} (backgrounds, text, accents)` : "",
    brand.font ? `font "${brand.font}" (fontFamily "${brand.font}, sans-serif" on every text)` : "",
  ].filter(Boolean);
  if (parts.length) lines.push(`Production brand, on for this video: use its ${parts.join(" and its ")}, unless a message asks otherwise.`);
  if (brand.styles.length) {
    const [master, ...others] = brand.styles;
    lines.push(`Production styles (Design), for the look of pictures you make. The master, "${master.name}": ${said(master.prompt, 400)}`);
    for (const s of others) lines.push(`Another production style, "${s.name}": ${said(s.prompt, 200)}`);
  }
  return lines;
}
