import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as AiProvider from "@/server/services/aiProvider";
import { AppError } from "@/server/services/errors";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  prepare: vi.fn(),
  consent: vi.fn(),
  usage: vi.fn(),
}));
vi.mock("@/server/services/aiProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof AiProvider>()),
  fetchAiResponse: mocks.fetch,
}));
vi.mock("@/server/services/productAiImages", () => ({
  prepareProductLabelViews: mocks.prepare,
}));
vi.mock("@/server/services/aiPrivacy", () => ({
  assertAiConsent: mocks.consent,
}));
vi.mock("@/server/billing/subscriptionUsage", () => ({
  withSubscriptionUsage: mocks.usage,
}));

import { suggestDraftContent } from "@/server/services/mMarketDraftAi";

const observation = {
  category: "Клапаны",
  type: "Клапан",
  description: "Клапан для установки на распределительном участке трубопровода.",
  color: "Синий",
  manufacturer: "",
  model: "VX-42",
  label: "ACME VX-42",
  brand: "ACME",
  makerSource: "",
  overlay: "none",
  rating: "",
};

const response = (value = observation) =>
  Response.json({
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }],
  });

let organizationId: string;
const identity = () => ({ organizationId, userId: "synthetic-actor" });
const input = (partial: Partial<Parameters<typeof suggestDraftContent>[0]> = {}) => ({
  organizationId,
  operationKey: randomUUID(),
  name: "Клапан VX-42",
  titleCategory: "Клапаны",
  imageUrl: "https://example.invalid/one.jpg",
  categories: ["Клапаны"],
  ...partial,
});

describe("MMarket independent photo observations", () => {
  beforeEach(() => {
    organizationId = randomUUID();
    vi.resetAllMocks();
    vi.stubEnv("AI_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
    vi.stubEnv("NEXT_PUBLIC_AI_FEATURES_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_AI_DESCRIPTION_GENERATION_ENABLED", "1");
    mocks.consent.mockImplementation(async () => identity());
    mocks.prepare.mockResolvedValue(["data:image/jpeg;base64,abc"]);
    mocks.fetch.mockImplementation(async () => response());
    mocks.usage.mockImplementation(async (_input, run) => run());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each(["watermark", "overlayLogo", "overlayUnclear"])(
    "flags %s while preserving independent photo checks and using one approved request",
    async (overlay) => {
      mocks.fetch.mockResolvedValueOnce(response({ ...observation, overlay }));
      const result = await suggestDraftContent(input({ name: "Клапан VX-27" }));
      expect(result.review.photoObservation?.overlay).toBe(overlay);
      expect(result.review.checks.map((item) => item.kind)).toEqual([overlay, "model"]);
      expect(result.content.manufacturer).toBe("");
      expect(mocks.fetch).toHaveBeenCalledOnce();
      const request = mocks.fetch.mock.calls[0][1];
      expect(request.text.format.schema.required).toContain("overlay");
      expect(request.text.format.schema.properties.overlay.enum).toContain(overlay);
      expect(request.input[0].content[0].text).toContain("Физическая маркировка");
      expect(JSON.stringify(request)).not.toContain("VX-27");
    },
  );

  it("rejects unsupported or absent screening output on new photos but accepts physical marks", async () => {
    mocks.fetch.mockResolvedValueOnce(response({ ...observation, overlay: "unknown" }));
    await expect(suggestDraftContent(input())).rejects.toThrow("aiDescriptionGenerationFailed");
    const missing = { ...observation };
    Reflect.deleteProperty(missing, "overlay");
    mocks.fetch.mockResolvedValueOnce(response(missing));
    await expect(suggestDraftContent(input())).rejects.toThrow("aiDescriptionGenerationFailed");
    const result = await suggestDraftContent(input());
    expect(result.review.checks).toEqual([]);
    expect(result.review.photoObservation?.overlay).toBe("none");
    expect(result.content.manufacturer).toBe("ACME");
  });

  it("single-flights the same prepared bytes and reconciles titles separately for each billed unit", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.fetch.mockImplementation(async () => {
      await gate;
      return response();
    });

    const correct = input();
    const wrong = input({ name: "Клапан VX-27", imageUrl: "https://example.invalid/other.jpg" });
    const first = suggestDraftContent(correct);
    const second = suggestDraftContent(wrong);
    try {
      await vi.waitFor(() => {
        expect(mocks.prepare).toHaveBeenCalledTimes(2);
        expect(mocks.fetch).toHaveBeenCalledTimes(1);
      });
    } finally {
      release();
    }
    const [matched, mismatched] = await Promise.all([first, second]);
    expect(matched.content.model).toBe("VX-42");
    expect(mismatched.review.checks).toContainEqual({
      kind: "model",
      title: "VX-27",
      photo: "VX-42",
    });
    expect(mismatched.content.model).toBe("");
    const cached = await suggestDraftContent(input());
    expect(cached.content.model).toBe("VX-42");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.usage).toHaveBeenCalledTimes(3);
    expect(mocks.usage.mock.calls[0][0]).toMatchObject({
      organizationId,
      resource: "ai",
      operationKey: correct.operationKey,
    });
    expect(mocks.usage.mock.calls[1][0]).toMatchObject({
      organizationId,
      resource: "ai",
      operationKey: wrong.operationKey,
    });
  });

  it("keeps organizations, different bytes and provider credentials separate", async () => {
    await suggestDraftContent(input());
    await suggestDraftContent(input());
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    organizationId = randomUUID();
    await suggestDraftContent(input());
    expect(mocks.fetch).toHaveBeenCalledTimes(2);

    mocks.prepare.mockResolvedValue(["data:image/jpeg;base64,different"]);
    await suggestDraftContent(input());
    expect(mocks.fetch).toHaveBeenCalledTimes(3);

    vi.stubEnv("OPENAI_API_KEY", "different-synthetic-key");
    await suggestDraftContent(input());
    expect(mocks.fetch).toHaveBeenCalledTimes(4);
  });

  it("does not reuse text-only, incomplete or failed observations", async () => {
    await suggestDraftContent(input({ imageUrl: undefined }));
    await suggestDraftContent(input({ imageUrl: undefined }));
    expect(mocks.fetch).toHaveBeenCalledTimes(2);

    mocks.fetch.mockResolvedValueOnce(Response.json({ status: "incomplete" }));
    await expect(suggestDraftContent(input())).rejects.toThrow("aiDescriptionGenerationFailed");
    mocks.fetch.mockRejectedValueOnce(new Error("synthetic transport failure"));
    await expect(suggestDraftContent(input())).rejects.toThrow("synthetic transport failure");
    mocks.fetch.mockResolvedValueOnce(Response.json({ status: "completed", output: [] }));
    await expect(suggestDraftContent(input())).rejects.toThrow("aiDescriptionGenerationFailed");
    await suggestDraftContent(input());
    await suggestDraftContent(input());
    expect(mocks.fetch).toHaveBeenCalledTimes(6);
  });

  it("rechecks consent before cached reconciliation and expires observations", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await suggestDraftContent(input());
    mocks.consent
      .mockResolvedValueOnce(identity())
      .mockResolvedValueOnce(identity())
      .mockRejectedValueOnce(new AppError("aiConsentRequired", "FORBIDDEN", 403));
    await expect(suggestDraftContent(input())).rejects.toThrow("aiConsentRequired");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(Date.now() + 31 * 60_000));
    await suggestDraftContent(input());
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
});
