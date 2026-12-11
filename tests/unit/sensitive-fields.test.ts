import { describe, expect, it } from "vitest";

import { redactSensitiveFields } from "@/lib/sensitiveFields";

const payload = {
  product: {
    id: "p1",
    basePriceKgs: 100,
    avgCostKgs: 40,
    nested: { purchasePriceKgs: 35, name: "Item" },
  },
  lines: [
    { unitCostKgs: 40, lineCostTotalKgs: 80, unitPriceKgs: 100 },
    { marginPercent: 60, profitKgs: 60, totalKgs: 100 },
  ],
  summary: { knownCostKgs: 40, knownProfitKgs: 60, grossSalesKgs: 100 },
  date: new Date("2026-12-11T00:00:00.000Z"),
};

describe("sensitive response redaction", () => {
  it("removes cost and derived profit keys without inventing zeroes", () => {
    const redacted = redactSensitiveFields(payload, { hideCost: true, hideProfit: true });
    expect(redacted.product.avgCostKgs).toBeUndefined();
    expect(redacted.product.nested.purchasePriceKgs).toBeUndefined();
    expect(redacted.product.basePriceKgs).toBe(100);
    expect(redacted.lines[0]!.unitCostKgs).toBeUndefined();
    expect(redacted.lines[1]!.marginPercent).toBeUndefined();
    expect(redacted.summary.knownProfitKgs).toBeUndefined();
    expect(redacted.summary.grossSalesKgs).toBe(100);
    expect(redacted.date).toBeInstanceOf(Date);
  });

  it("keeps cost when only profit is hidden", () => {
    const redacted = redactSensitiveFields(payload, { hideCost: false, hideProfit: true });
    expect(redacted.product.avgCostKgs).toBe(40);
    expect(redacted.lines[0]!.unitCostKgs).toBe(40);
    expect(redacted.lines[1]!.marginPercent).toBeUndefined();
  });

  it("returns the same object when nothing is hidden", () => {
    expect(redactSensitiveFields(payload, { hideCost: false, hideProfit: false })).toBe(payload);
  });
});
