import { describe, expect, it, vi } from "vitest";

import {
  createCatalogReview,
  readCatalogReviewPage,
  reviewPageSchema,
} from "@/server/services/mMarketCatalogReview";

vi.mock("@/server/redis", () => ({ getRedisPublisher: () => null }));
vi.mock("@/server/services/marketplaceSubscription", () => ({ assertMarketplaceFeature: vi.fn() }));

const scope = { organizationId: "org", actorId: "actor", storeId: "branch" };
function plan(): Parameters<typeof createCatalogReview>[1] {
  const listings = Array.from({ length: 21 }, (_, index) => ({
    sku: "SKU-" + index,
    name: "Sample " + index,
    price: index + 1,
    stock: [
      { branch_id: "01", quantity: index + 1 },
      { branch_id: "02", quantity: index + 2 },
    ],
  }));
  return {
    listings,
    fingerprint: "a".repeat(64),
    coverage: {
      status: "omitted",
      allowEmpty: false,
      added: 0,
      changed: 1,
      unchanged: 0,
      legacy: 0,
      pairs: [
        {
          sku: "SKU-0",
          branch_id: "01",
          status: "changed",
          previousQuantity: 123456,
          previousPrice: 654321,
          quantity: 1,
          price: 1,
        },
      ],
      omitted: listings.map(({ sku }) => ({ sku, branch_id: "03" })),
    },
    failedProducts: listings.map(({ sku, name }) => ({
      productId: sku,
      sku,
      name,
      issues: ["MISSING_PRICE"],
      warnings: [],
    })),
    canExport: false,
    canExportReady: false,
    cooldown: { active: false, remainingSeconds: 0, nextAllowedAt: null },
    branches: [],
    omitted: 0,
  };
}
const pages = {
  page: 2,
  pageSize: 10,
  failedPage: 3,
  omittedPage: 2,
  search: "",
  storeId: scope.storeId,
};

describe("isolated MMarket review", () => {
  it("puts price anomalies first and counts them across all pages", async () => {
    const input = plan();
    input.failedProducts[20].issues = ["SUSPICIOUS_PRICE", "MISSING_SPECS"];
    const review = await createCatalogReview(scope, input);
    expect(review.suspiciousPriceCount).toBe(1);
    expect(review.firstPage.failedProducts[0].sku).toBe("SKU-20");
    expect(input.failedProducts[0].sku).toBe("SKU-0");
  });

  it("returns only a bounded projection while preserving the full totals and fingerprint", async () => {
    const input = plan();
    const review = await createCatalogReview(scope, input);
    expect(review).toMatchObject({
      listingCount: 21,
      pairCount: 42,
      fingerprint: input.fingerprint,
      failedCount: 21,
      coverage: { missingCount: 21 },
      canExport: false,
    });
    expect(review.firstPage.listings).toHaveLength(10);
    expect(review.firstPage.listings[0]?.stock[0]).toEqual({
      branch_id: "01",
      quantity: 1,
      status: "changed",
    });
    expect(JSON.stringify(review)).not.toMatch(/123456|654321|previousPrice|previousQuantity/);
    expect(review.firstPage.missing).toHaveLength(10);
    expect(review.firstPage.failedProducts).toHaveLength(10);
    const request = { ...pages, reviewId: review.reviewId, fingerprint: review.fingerprint };
    input.listings[10]!.price = 222;
    const next = await readCatalogReviewPage(scope, request);
    expect(next.listings[0]).toMatchObject({ sku: "SKU-10", price: 11 });
    expect(next.failedProducts.map((row) => row.sku)).toEqual(["SKU-20"]);
    expect(next.missing[0]?.sku).toBe("SKU-10");
    const filtered = await readCatalogReviewPage(scope, {
      ...request,
      page: 1,
      search: " sku-19 ",
    });
    expect(filtered.filteredCount).toBe(1);
    expect(filtered.listings.map((row) => row.sku)).toEqual(["SKU-19"]);
    expect(filtered.missing).toEqual(next.missing);
  });
  it("rejects cross-actor, cross-store, changed fingerprint and expired review pages", async () => {
    const { reviewId, fingerprint, expiresAt } = await createCatalogReview(scope, plan());
    const request = { ...pages, reviewId, fingerprint };
    expect(reviewPageSchema.safeParse({ ...request, pageSize: 500 }).success).toBe(false);
    for (const other of [
      { ...scope, organizationId: "new" },
      { ...scope, actorId: "new" },
      { ...scope, storeId: "new" },
    ]) {
      await expect(
        readCatalogReviewPage(other, { ...request, storeId: other.storeId }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    await expect(
      readCatalogReviewPage(scope, { ...request, fingerprint: "b".repeat(64) }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const now = vi.spyOn(Date, "now").mockReturnValue(expiresAt + 1);
    try {
      await expect(readCatalogReviewPage(scope, request)).rejects.toMatchObject({
        code: "CONFLICT",
      });
    } finally {
      now.mockRestore();
    }
  });
});
