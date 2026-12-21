import { describe, expect, it } from "vitest";
import { canDirectlyAddPosBaseProduct, posCartVariantKey } from "@/lib/posProductSelection";

describe("POS base product quick selection", () => {
  const base = { variantId: null, onHand: 10 };
  const variant = { variantId: "variant-1", onHand: 0 };
  const product = { variantCount: 1, effectivePriceKgs: 550 };
  it("adds a stocked and priced base product directly when variants have no distinct stock", () => {
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [base, variant] })).toBe(true);
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [base] })).toBe(true);
  });
  it("keeps legacy cart lines without a stored key separate from the base product", () => {
    expect(posCartVariantKey({ variantId: null })).toBe("BASE");
    expect(posCartVariantKey({ variantId: "variant-1" })).toBe("variant-1");
    expect(posCartVariantKey({ variantId: "variant-1", variantKey: "variant-1" })).toBe("variant-1");
  });
  it("preserves the chooser for stocked variants, unknown or negative balances, and missing price", () => {
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [base, { ...variant, onHand: 1 }] })).toBe(false);
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [base, { ...variant, onHand: -1 }] })).toBe(false);
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [{ variantId: null, onHand: 0 }, variant] })).toBe(false);
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [variant] })).toBe(false);
    expect(canDirectlyAddPosBaseProduct({ ...product, inventorySnapshots: [base, { onHand: 0 }] })).toBe(false);
    expect(canDirectlyAddPosBaseProduct(product)).toBe(false);
    expect(canDirectlyAddPosBaseProduct({ ...product, effectivePriceKgs: null, inventorySnapshots: [base, variant] })).toBe(false);
  });
});
