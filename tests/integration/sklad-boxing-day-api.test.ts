import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import { createBazaarApiOrder, listBazaarApiProducts } from "@/server/services/bazaarApi";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;
const targetStore = "synthetic-sklad-boxing-day-store";

describeDb("Sklad Boxing Day catalogue to persisted API order", () => {
  beforeEach(async () => { await resetDatabase(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  it("reads and records the campaign without rewriting any product or StorePrice row", async () => {
    const { org, store: other, product } = await seedBase({ plan: "BUSINESS", allowNegativeStock: true });
    const target = await prisma.store.create({ data: { id: targetStore, organizationId: org.id, name: "Synthetic Sklad fixture", code: "SKLAD-FIXTURE", allowNegativeStock: true } });
    await prisma.storeProduct.create({ data: { organizationId: org.id, storeId: target.id, productId: product.id, isActive: true } });
    const variant = await prisma.productVariant.create({ data: { productId: product.id, name: "Test", attributes: {} } });
    await prisma.product.update({ where: { id: product.id }, data: { basePriceKgs: 22500 } });
    await prisma.storePrice.create({ data: { organizationId: org.id, storeId: target.id, productId: product.id, variantKey: "BASE", priceKgs: 22500 } });
    const before = await prisma.storePrice.findMany({ where: { productId: product.id }, orderBy: { id: "asc" } });
    const productBefore = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    vi.stubEnv("SKLAD_BOXING_DAY_ENABLED", "1");
    vi.stubEnv("SKLAD_BOXING_DAY_STORE_ID", targetStore);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T08:59:59.999Z"));
    const fetch = () => listBazaarApiProducts({ organizationId: org.id, storeId: target.id });
    expect((await fetch()).items[0].pricing.effectivePrice).toBe(22500);
    vi.setSystemTime(new Date("2026-12-26T09:00:00.000Z"));
    const sale = (await fetch()).items.find((p) => p.id === product.id)!;
    expect(sale.pricing).toMatchObject({ basePrice: 22500, effectivePrice: 19125, compareAtPrice: 22500, hasDiscount: true, discount: { value: 15, startsAt: "2026-12-26T09:00:00.000Z", endsAt: "2027-01-02T00:00:00.000Z" } });
    expect(sale.variants[0].pricing.effectivePrice).toBe(19125);
    expect((await listBazaarApiProducts({ organizationId: org.id, storeId: other.id })).items[0].pricing.effectivePrice).toBe(22500);
    const order = await createBazaarApiOrder({ organizationId: org.id, storeId: target.id, externalId: "synthetic-boxing-day", lines: [{ productId: product.id, variantId: variant.id, qty: 3 }] });
    expect(order.totalKgs).toBe(57375);
    const line = await prisma.customerOrderLine.findFirstOrThrow({ where: { customerOrderId: order.id } });
    expect(line).toMatchObject({ baseUnitPriceKgs: new Prisma.Decimal(22500), unitPriceKgs: new Prisma.Decimal(19125), appliedDiscountPercentage: new Prisma.Decimal(15), appliedDiscountAmountKgs: new Prisma.Decimal(3375), lineTotalKgs: new Prisma.Decimal(57375) });
    vi.setSystemTime(new Date("2027-01-02T00:00:00.000Z"));
    expect((await fetch()).items[0].pricing.effectivePrice).toBe(22500);
    expect(await prisma.storePrice.findMany({ where: { productId: product.id }, orderBy: { id: "asc" } })).toEqual(before);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toEqual(productBefore);
  });
});
