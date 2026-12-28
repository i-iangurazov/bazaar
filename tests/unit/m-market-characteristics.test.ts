import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lookupMMarketCharacteristics } from "@/server/services/mMarketCharacteristics";

const hooks = vi.hoisted(() => ({
  provider: vi.fn(),
  feature: vi.fn(),
  integration: vi.fn(),
  receipt: vi.fn(),
  decrypt: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/server/config/runtime", () => ({ assertExternalProviderCallAllowed: hooks.provider }));
vi.mock("@/server/db/prisma", () => ({
  prisma: { mMarketIntegration: { findUnique: hooks.integration } },
}));
vi.mock("@/server/services/marketplaceSubscription", () => ({
  assertMarketplaceFeature: hooks.feature,
}));
vi.mock("@/server/services/mMarket", () => ({
  decryptMMarketToken: hooks.decrypt,
  getMMarketImportReceipt: hooks.receipt,
}));

const categoryV2Id = 3946;
const input = { jobId: "job1", categoryV2Id };
const receipt = { environment: "PROD", warnings: [{ categoryId: categoryV2Id }] };
const connection = { environment: "PROD", apiTokenEncrypted: "fixture", status: "READY" };
const token = "fixture-api-key";
const value = { name: "Цвет", values: ["Белый", { value: "Синий" }, "Белый"] };
const run = (org = "demo") => lookupMMarketCharacteristics(org, input);

describe("MMarket category guidance", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", hooks.fetch);
    hooks.integration.mockResolvedValue(connection);
    hooks.receipt.mockResolvedValue(receipt);
    hooks.decrypt.mockReturnValue(token);
    hooks.fetch.mockImplementation(async () => Response.json({ results: [value] }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("uses the receipt category on the pinned origin and never follows pagination links", async () => {
    hooks.fetch.mockResolvedValueOnce(
      Response.json({
        results: [value],
        count: 12,
        next: "https://other.invalid",
      }),
    );
    expect(await run("read")).toEqual({
      categoryV2Id,
      items: [{ name: "Цвет", values: ["Белый", "Синий"] }],
      partial: true,
    });
    expect(hooks.receipt).toHaveBeenCalledWith("read", "job1", null);
    expect(hooks.integration).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: "read" } }),
    );
    expect(hooks.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = hooks.fetch.mock.calls[0];
    expect(String(url)).toEqual(
      "https://market.mbank.kg/api/crm/products/characteristics/?category_v2_id=3946",
    );
    expect(options).toMatchObject({
      method: "GET",
      headers: { Authorization: `Token ${token}` },
      cache: "no-store",
      redirect: "error",
    });
    expect(options).not.toHaveProperty("body");
  });

  it("discloses incomplete keys-only results and keeps the DEV origin separate", async () => {
    hooks.integration.mockResolvedValue({ ...connection, environment: "DEV" });
    hooks.receipt.mockResolvedValue({ ...receipt, environment: "DEV" });
    hooks.fetch.mockResolvedValueOnce(Response.json({ data: { characteristics: ["Модель"] } }));
    expect(await run("keys")).toEqual({
      categoryV2Id,
      items: [{ name: "Модель", values: [] }],
      partial: true,
    });
    expect(hooks.fetch.mock.calls[0][0].origin).toEqual("https://dev.m-market.kg");
  });

  it("requires a matching scoped receipt, category, active connection and environment", async () => {
    hooks.receipt.mockResolvedValueOnce(null);
    await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      lookupMMarketCharacteristics("demo", { ...input, categoryV2Id: 17 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    hooks.integration.mockResolvedValueOnce({ ...connection, status: "DISABLED" });
    await expect(run()).rejects.toThrow("mMarketNotConfigured");
    hooks.integration.mockResolvedValueOnce({ ...connection, environment: "DEV" });
    await expect(run()).rejects.toThrow("mMarketNotConfigured");
    hooks.provider.mockImplementationOnce(() => {
      throw new Error("provider disabled");
    });
    await expect(run()).rejects.toThrow("provider disabled");
    expect(hooks.fetch).not.toHaveBeenCalled();
    expect(hooks.decrypt).not.toHaveBeenCalled();
  });

  it("isolates cache by tenant and connection, expires entries and rechecks access", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await run("one");
    await run("one");
    expect(hooks.fetch).toHaveBeenCalledTimes(1);
    await run("two");
    hooks.integration.mockResolvedValueOnce({ ...connection, apiTokenEncrypted: "rotated" });
    await run("two");
    expect(hooks.fetch).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + 301000);
    await run("one");
    hooks.feature.mockRejectedValueOnce(new Error("featureLockedPlan"));
    await expect(run("one")).rejects.toThrow("featureLockedPlan");
    hooks.receipt.mockResolvedValueOnce(null);
    await expect(run("one")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(hooks.fetch).toHaveBeenCalledTimes(4);
  });

  it("allows a manual retry after a failure without passing through provider diagnostics", async () => {
    hooks.fetch.mockRejectedValueOnce(new Error(token));
    await expect(run("retry")).rejects.toThrow("unexpectedError");
    expect(hooks.fetch).toHaveBeenCalledTimes(1);
    expect((await run("retry")).items).toEqual([{ name: "Цвет", values: ["Белый", "Синий"] }]);
    expect(hooks.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    () => Response.json({ results: [value], category_v2_id: 999 }),
    () => Response.json({ results: [{ name: token }] }),
    () => Response.json({ success: false, results: [] }),
    () => Response.json({ data: { message: token } }),
    () => Response.json([{ name: "Цвет", values: [{ private: true }] }]),
    () => new Response("x".repeat(65537)),
    () => new Response("<html>error</html>"),
    () => new Response("", { status: 302 }),
    () => new Response(token, { status: 401 }),
  ])("rejects unsafe response #%# without disclosure or automatic retry", async (response) => {
    hooks.fetch.mockResolvedValueOnce(response());
    await expect(run("unsafe")).rejects.toMatchObject({ message: "unexpectedError" });
    expect(hooks.fetch).toHaveBeenCalledTimes(1);
  });
});
