/**
 * OpenRouter in the provider registry: the Mograph Assistant reaches GPT and
 * other non-Claude models through Cascade's own provider layer, so the model
 * picker must read OpenRouter's model list (its own field names for price,
 * image input and tool support) and the existing providers must not change.
 */
import { describe, expect, it } from "vitest";
import { API_PROVIDERS, getProvider, normalizeModelList, tokenRates, type RawModel } from "../src/shared/providers.js";

/** Shaped like GET https://openrouter.ai/api/v1/models (prices are US dollars per token, as strings). */
const openRouterList: RawModel[] = [
  { id: "openai/gpt-x", pricing: { prompt: "0.0000025", completion: "0.00001" }, architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools", "tool_choice", "reasoning", "max_tokens"] },
  { id: "meta/llama-small", pricing: { prompt: "0.0000001", completion: "0.0000003" }, architecture: { input_modalities: ["text"] }, supported_parameters: ["tools", "max_tokens"] },
  { id: "some/no-tools-model", pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { input_modalities: ["text"] }, supported_parameters: ["max_tokens", "temperature"] },
] as RawModel[];

describe("OpenRouter provider", () => {
  it("is registered as an OpenAI-compatible provider with no balance endpoint or key note", () => {
    const p = getProvider("openrouter");
    expect(p).toMatchObject({ label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "" });
    expect(p?.protocol ?? "openai").toBe("openai");
    expect(p?.balance).toBeUndefined();
    expect(p?.keyNote).toBeUndefined();
  });

  it("leaves the existing providers exactly as they were", () => {
    expect(getProvider("gab")).toMatchObject({ baseUrl: "https://gab.ai/v1", defaultModel: "arya" });
    expect(getProvider("openai")).toMatchObject({ baseUrl: "https://api.openai.com/v1", defaultModel: "" });
    expect(getProvider("anthropic")).toMatchObject({ baseUrl: "https://api.anthropic.com", protocol: "anthropic" });
    expect(API_PROVIDERS).toHaveLength(5);
  });

  it("lists only models that can call tools: the agent cannot work without them", () => {
    expect(normalizeModelList(openRouterList, "openrouter").map((m) => m.id)).toEqual(["openai/gpt-x", "meta/llama-small"]);
  });

  it("reads image input, reasoning and per-token prices from OpenRouter's fields", () => {
    const [gpt, llama] = normalizeModelList(openRouterList, "openrouter");
    expect(gpt).toMatchObject({ vision: true, thinking: true, costKind: "per-token", costLabel: "$10.00/1M" });
    expect(gpt.costTitle).toBe("in $2.50 / out $10.00 per 1M tokens");
    expect(llama).toMatchObject({ vision: false, thinking: false, costKind: "per-token" });
    expect(gpt.baseCost).toBeGreaterThan(llama.baseCost);
  });

  it("turns per-token prices into dollars per million tokens for the cost estimate", () => {
    const rates = tokenRates(openRouterList[0], "openrouter");
    expect(rates?.input).toBeCloseTo(2.5, 9);
    expect(rates?.output).toBeCloseTo(10, 9);
    expect(tokenRates({ id: "x", pricing: { input_per_million: "3", output_per_million: "15" } } as RawModel)).toEqual({ input: 3, output: 15 });
    expect(tokenRates({ id: "x" } as RawModel)).toBeNull();
    expect(tokenRates({ id: "x", pricing: { completion: "-1" } } as RawModel, "openrouter")).toBeNull();
  });

  it("reads OpenRouter's field names only for OpenRouter: another provider's list is treated exactly as before", () => {
    // The same field names from some other OpenAI-compatible provider must not hide its models,
    // switch on image input, or be read as prices.
    const other: RawModel[] = [{ id: "house-model", supported_parameters: ["temperature"], architecture: { input_modalities: ["text", "image"] }, pricing: { prompt: "0.000003", completion: "0.000015" } } as RawModel];
    for (const provider of ["cheaperinference", "openai", "gab", undefined]) {
      const listed = normalizeModelList(other, provider);
      expect([provider, listed.map((m) => m.id)]).toEqual([provider, ["house-model"]]);
      expect([provider, listed[0].vision, listed[0].thinking, listed[0].costKind]).toEqual([provider, false, false, normalizeModelList([{ id: "house-model" } as RawModel])[0].costKind]);
      expect(tokenRates(other[0], provider)).toBeNull();
    }
    expect(normalizeModelList(other, "openrouter")).toEqual([]); // on OpenRouter, no "tools" means the agent cannot use it
    expect(tokenRates(other[0], "openrouter")?.output).toBeCloseTo(15, 9);
  });

  it("still lists a model from a provider that does not say what it supports", () => {
    expect(normalizeModelList([{ id: "plain-model" } as RawModel]).map((m) => m.id)).toEqual(["plain-model"]);
  });
});
