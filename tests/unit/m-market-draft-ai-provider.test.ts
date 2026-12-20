import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveMMarketDraftAiConfig } from "@/server/services/mMarketDraftAi";

describe("MMarket photo provider selection", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the available priced vision model instead of an outdated catalog model", () => {
    vi.stubEnv("AI_PROVIDER", "auto");
    vi.stubEnv("OPENAI_API_KEY", "fixture-openai");
    vi.stubEnv("DEEPSEEK_API_KEY", "fixture-deepseek");
    vi.stubEnv("PRODUCT_DESCRIPTION_AI_MODEL", "gpt-5-mini");
    expect(resolveMMarketDraftAiConfig()).toEqual({
      provider: "openai",
      apiKey: "fixture-openai",
      model: "gpt-5.4-mini-2026-03-17",
      url: "https://api.openai.com/v1/responses",
    });
  });

  it("preserves an explicit DeepSeek choice and can use DeepSeek alone", () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-openai");
    vi.stubEnv("DEEPSEEK_API_KEY", "fixture-deepseek");
    vi.stubEnv("DEEPSEEK_VISION_MODEL", "deepseek-flash");
    vi.stubEnv("AI_PROVIDER", "deepseek");
    expect(resolveMMarketDraftAiConfig()?.provider).toBe("deepseek");
    vi.stubEnv("AI_PROVIDER", "auto");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(resolveMMarketDraftAiConfig()?.provider).toBe("deepseek");
  });

  it("never changes an explicit provider when its key is absent", () => {
    vi.stubEnv("AI_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("DEEPSEEK_API_KEY", "fixture-deepseek");
    expect(resolveMMarketDraftAiConfig()).toBeNull();
  });
});
