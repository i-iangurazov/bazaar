import { describe, expect, it } from "vitest";
import { manualSalesCosts } from "@/lib/manualSalesCosts";

const base = {
  productId: "coffee",
  variantKey: "BASE",
  lines: 2,
  revision: "a".repeat(32),
  unitCost: "12,35",
};

describe("manual unit costs", () => {
  it("accepts local decimals without rounding and keeps variant identity", () => {
    expect(
      manualSalesCosts
        .parse([base, { ...base, variantKey: "large", unitCost: "0.01" }])
        .map((row) => row.unitCost),
    ).toEqual([12.35, 0.01]);
  });
  it.each(["", "0", "-3", "1.123", "1e6", "10000000000", "12.00 KGS"])("rejects %s", (unitCost) => {
    expect(manualSalesCosts.safeParse([{ ...base, unitCost }]).success).toBe(false);
  });
  it("rejects duplicate variants, missing revision and unbounded batches", () => {
    expect(manualSalesCosts.safeParse([base, base]).success).toBe(false);
    expect(manualSalesCosts.safeParse([{ ...base, revision: undefined }]).success).toBe(false);
    expect(
      manualSalesCosts.safeParse(
        Array.from({ length: 101 }, (_, i) => ({ ...base, productId: String(i) })),
      ).success,
    ).toBe(false);
  });
});
