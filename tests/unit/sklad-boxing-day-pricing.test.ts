import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBazaarApiEffectivePrice } from "@/server/services/skladBoxingDayPricing";

const storeId = "synthetic-sklad-boxing-day-store";
const start = new Date("2026-12-26T09:00:00.000Z");
const end = new Date("2027-01-02T00:00:00.000Z");
const during = new Date("2026-12-28T12:00:00.000Z");
const price = (now: Date, options: Partial<Parameters<typeof getBazaarApiEffectivePrice>[0]> = {}) =>
  getBazaarApiEffectivePrice({ storeId, now, basePrice: 22500, currency: "KGS", ...options });

beforeEach(() => vi.stubEnv("SKLAD_BOXING_DAY_STORE_ID", storeId));
afterEach(() => vi.unstubAllEnvs());

describe("Sklad Boxing Day API pricing", () => {
  it("is disabled by default and has no effect on other stores", () => {
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "0");
    expect(price(during).effectivePrice.toString()).toBe("22500");
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "1");
    expect(price(during, { storeId: "other-store" }).effectivePrice.toString()).toBe("22500");
    vi.stubEnv("SKLAD_BOXING_DAY_STORE_ID", "");
    expect(price(during).effectivePrice.toString()).toBe("22500");
  });
  it("begins and ends on exact UK instants", () => {
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "1");
    expect(price(new Date(start.getTime()-1)).hasActiveDiscount).toBe(false);
    expect(price(start).effectivePrice.toString()).toBe("19125");
    expect(price(new Date(end.getTime()-1)).effectivePrice.toString()).toBe("19125");
    expect(price(end).effectivePrice.toString()).toBe("22500");
  });
  it("preserves the stronger existing offer and its dates, without mutation", () => {
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "1");
    const discount = {type:"PERCENTAGE" as const,percentage:25,startsAt:null,endsAt:null};
    const active = price(during,{discount});
    expect(active.effectivePrice.toString()).toBe("16875");
    expect(active.discountPercentage?.toString()).toBe("25");
    expect(price(end,{discount}).effectivePrice.toString()).toBe("16875");
    expect(discount).toEqual({type:"PERCENTAGE",percentage:25,startsAt:null,endsAt:null});
  });
  it("does not overwrite future discounts and leaves missing prices alone", () => {
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "1");
    const discount = {type:"PERCENTAGE" as const,percentage:20,startsAt:end,endsAt:null};
    expect(price(during,{discount}).effectivePrice.toString()).toBe("19125");
    expect(price(end,{discount}).effectivePrice.toString()).toBe("18000");
    expect(price(during,{basePrice:0}).hasActiveDiscount).toBe(false);
  });
  it("uses the established half-up rounding rule and reports consistent metadata", () => {
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "1");
    const result=price(during,{basePrice:"19.95"});
    expect(result.effectivePrice.toString()).toBe("16.96");
    expect(result.effectivePrice.mul(3).toString()).toBe("50.88");
    expect(result.compareAtPrice?.toString()).toBe("19.95");
    expect(result.startsAt?.toISOString()).toBe(start.toISOString());
    expect(result.endsAt?.toISOString()).toBe(end.toISOString());
  });
});
