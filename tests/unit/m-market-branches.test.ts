import { describe, it, expect } from "vitest";
import { branchSummary } from "@/lib/mMarketBranches";
describe("MMarket listing and branch counters", () => {
  it("counts every membership of a shared product independently", () => {
    const rows = Array.from({ length: 1060 }, (_, i) => ({
      productId: String(i),
      reasons: [],
      storeIds: i < 107 ? ["a", "b"] : i < 707 ? ["a"] : ["b"],
      selectedStores: i === 0 ? ["a"] : [],
      unavailable: [],
    }));
    expect(branchSummary(rows)).toMatchObject({
      products: 1060,
      pairs: 1167,
      toAdd: 1166,
      available: 1167,
    });
    expect(branchSummary(rows, "a")).toMatchObject({ products: 707, pairs: 707, toAdd: 706 });
    expect(branchSummary(rows, "b")).toMatchObject({ products: 460, pairs: 460, toAdd: 460 });
    expect(branchSummary(rows, "a").additions.has("b")).toBe(false);
  });
});
