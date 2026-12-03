import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db/prisma";
import * as audit from "@/server/services/audit";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

(shouldRunDbTests ? describe : describe.skip)("automatic warehouse prices", () => {
  beforeEach(resetDatabase);

  async function fixture() {
    const base = await seedBase({ plan: "ENTERPRISE" });
    const organizationId = base.org.id;
    const source = base.store.id;
    await prisma.organization.update({
      where: { id: organizationId },
      data: { retailWholesaleEnabled: true },
    });
    await prisma.product.update({ where: { id: base.product.id }, data: { basePriceKgs: 100 } });
    const branch = await prisma.store.create({
      data: { organizationId, name: "Branch", code: "BR", allowNegativeStock: true },
    });
    const other = await prisma.store.create({
      data: { organizationId, name: "Other", code: "OT" },
    });
    const admin = createTestCaller({ ...base.adminUser, organizationId });
    const manager = createTestCaller({ ...base.managerUser, organizationId });
    const assign = (storeId: string, productId = base.product.id) => ({
      organizationId,
      storeId,
      productId,
    });
    const key = (storeId: string, productId = base.product.id, variantKey = "BASE") => ({
      organizationId_storeId_productId_variantKey: { ...assign(storeId, productId), variantKey },
    });
    const connect = (targetStoreIds: string[], expectedTargetIds: string[] = []) =>
      admin.storePrices.configureWarehousePriceLinks({
        sourceStoreId: source,
        targetStoreIds,
        expectedTargetIds,
      });
    const price = async (storeId: string, productId = base.product.id, variantKey = "BASE") => {
      const where = key(storeId, productId, variantKey);
      const [standard, typed] = await Promise.all([
        prisma.storePrice.findUnique({ where }),
        prisma.storePriceTypes.findUnique({ where }),
      ]);
      const retail = typed?.retailPriceKgs ?? standard?.priceKgs;
      return [retail?.toNumber() ?? null, typed?.wholesalePriceKgs?.toNumber() ?? null];
    };
    return { ...base, organizationId, source, branch, other, admin, manager, assign, key, connect, price };
  }

  it("applies ordinary warehouse edits only to the same visible cards in a selected branch", async () => {
    const f = await fixture();
    const [first, ...rest] = [f.product.id, ...Array.from({ length: 9 }, (_, i) => `warehouse-item-${i}`)];
    const ids = [first, ...rest];
    const duplicate = "same-name-different-card";
    await prisma.product.createMany({
      data: [...rest, duplicate].map((id) => ({
        id,
        organizationId: f.organizationId,
        name: f.product.name,
        sku: id,
        baseUnitId: f.baseUnit.id,
        unit: f.baseUnit.code,
        basePriceKgs: 100,
      })),
    });
    await prisma.storeProduct.createMany({
      data: [
        ...rest.map((id) => f.assign(f.source, id)),
        ...ids.slice(0, 8).map((id) => f.assign(f.branch.id, id)),
        { ...f.assign(f.branch.id, ids[8]), isHidden: true },
        f.assign(f.branch.id, duplicate),
        f.assign(f.other.id, first),
      ],
    });
    await prisma.storePrice.createMany({
      data: [
        ...ids.slice(0, 9).map((id) => ({ ...f.assign(f.branch.id, id), priceKgs: 42 })),
        { ...f.assign(f.branch.id, duplicate), priceKgs: 777 },
        { ...f.assign(f.other.id, first), priceKgs: 99 },
      ],
    });
    await prisma.storePrice.update({
      where: f.key(f.branch.id),
      data: { discountType: "PERCENTAGE", discountPercentage: 10 },
    });
    await prisma.inventorySnapshot.create({ data: { storeId: f.branch.id, productId: first, onHand: 0 } });
    const storeProducts = await prisma.storeProduct.count();
    const register = await f.admin.pos.registers.create({ storeId: f.branch.id, name: "Till", code: "TILL" });
    await f.admin.pos.shifts.open({ registerId: register.id, openingCashKgs: 0, idempotencyKey: randomUUID() });
    const openSale = () => f.admin.pos.sales.createDraft({
      registerId: register.id, priceMode: "RETAIL", lines: [{ productId: first, qty: 2 }],
    });
    const old = await openSale();
    await f.connect([f.branch.id]);
    expect(await f.price(f.branch.id)).toEqual([42, null]);

    // This is the same call used when entering an ordinary price in the catalog.
    await f.manager.storePrices.upsert({
      storeId: f.source, productId: first, priceKgs: 160, wholesalePriceKgs: 129.5,
    });
    expect(await f.price(f.branch.id)).toEqual([160, 129.5]);
    expect(await f.price(f.branch.id, rest[0])).toEqual([42, null]);
    expect(await f.price(f.other.id)).toEqual([99, null]);
    const total = async (id: string) =>
      Number((await prisma.customerOrder.findUniqueOrThrow({ where: { id } })).totalKgs);
    expect(await total(old.id)).toBe(75.6);
    await f.admin.pos.sales.cancelDraft({ saleId: old.id });
    expect(await total((await openSale()).id)).toBe(288);

    for (const [i, productId] of rest.entries()) {
      await f.manager.storePrices.upsert({ storeId: f.source, productId, priceKgs: 120 + i });
    }
    expect(await Promise.all(ids.map((id) => f.price(f.branch.id, id)))).toEqual([
      [160, 129.5],
      ...Array.from({ length: 7 }, (_, i) => [120 + i, null]),
      [42, null],
      [null, null],
    ]);
    expect(await f.price(f.branch.id, duplicate)).toEqual([777, null]);
    expect(await prisma.storeProduct.count()).toBe(storeProducts);
    expect((await prisma.inventorySnapshot.findFirstOrThrow()).onHand).toBe(0);
  });

  it("keeps each local exception, protects a shared retail price and relays an explicit wholesale clear", async () => {
    const f = await fixture();
    await prisma.storeProduct.createMany({ data: [f.assign(f.branch.id), f.assign(f.other.id)] });
    await f.connect([f.branch.id, f.other.id]);
    await f.admin.storePrices.upsert({ storeId: f.branch.id, productId: f.product.id, wholesalePriceKgs: 65 });
    const book = await f.admin.priceBooks.create({ name: "Shared retail" });
    const publish = async (change: Parameters<typeof f.admin.priceBooks.preview>[0]["change"]) => {
      const request = { bookId: book.id, change };
      const review = await f.admin.priceBooks.preview(request);
      return f.admin.priceBooks.publish({ ...request, token: review.token, idempotencyKey: randomUUID() });
    };
    await publish({
      kind: "PRICES",
      entries: [{ productId: f.product.id, retailPriceKgs: 301, wholesalePriceKgs: null }],
    });
    await publish({ kind: "CONNECT", storeIds: [f.other.id], preserveLocal: false });

    const edit = { storeId: f.source, productId: f.product.id };
    await f.admin.storePrices.upsert({ ...edit, priceKgs: 175, wholesalePriceKgs: 0 });
    expect(await f.price(f.branch.id)).toEqual([175, 65]);
    expect(await f.price(f.other.id)).toEqual([301, 0]);
    await f.admin.storePrices.upsert({ ...edit, wholesalePriceKgs: null });
    expect(await f.price(f.other.id)).toEqual([301, null]);
    expect(await f.price(f.branch.id)).toEqual([175, 65]);
    expect(await prisma.priceBookStoreItem.findFirst()).toMatchObject({ retailShared: true });

    // Whichever edit acquires the product lock first, the deliberate local amount wins.
    await Promise.all([
      f.admin.storePrices.upsert({ ...edit, priceKgs: 190 }),
      f.admin.storePrices.upsert({ ...edit, storeId: f.branch.id, priceKgs: 120 }),
    ]);
    expect(await f.price(f.source)).toEqual([190, null]);
    expect(await f.price(f.branch.id)).toEqual([120, 65]);
    await f.admin.storePrices.upsert({ ...edit, priceKgs: 200 });
    expect(await f.price(f.branch.id)).toEqual([120, 65]);
  });

  it("propagates full product saves and guarded autosaves atomically", async () => {
    const f = await fixture();
    await prisma.storeProduct.create({ data: f.assign(f.branch.id) });
    await f.connect([f.branch.id]);
    const product = {
      storeId: f.source,
      productId: f.product.id,
      baseUnitId: f.baseUnit.id,
      name: f.product.name,
      sku: f.product.sku,
    };
    await f.admin.products.update({ ...product, retailPriceKgs: 150, wholesalePriceKgs: 90 });
    expect(await f.price(f.branch.id)).toEqual([150, 90]);
    await f.admin.products.update({ ...product, name: "Renamed card", basePriceKgs: 111 });
    expect(await f.price(f.branch.id)).toEqual([150, 90]);
    const variant = await prisma.productVariant.create({
      data: { productId: f.product.id, name: "50 cm", attributes: {} },
    });
    const version = (await f.admin.products.storePricing({ productId: product.productId }))
      .stores.find((store) => store.storeId === f.source)!.priceVersion;
    const request = {
      storeId: f.source,
      productId: f.product.id,
      unitId: f.baseUnit.id,
      currencyCode: "KGS" as const,
      currencyRateKgsPerUnit: 1,
      expectedVersion: version,
      idempotencyKey: randomUUID(),
      prices: [
        { retailPriceKgs: 170, wholesalePriceKgs: 110 },
        { variantId: variant.id, retailPriceKgs: 180, wholesalePriceKgs: 120 },
      ],
    };
    const log = audit.writeAuditLog;
    const forceRollback = vi.spyOn(audit, "writeAuditLog").mockImplementation(async (tx, entry) => {
      if (entry.action === "WAREHOUSE_PRICES_SYNC") throw new Error("audit unavailable");
      return log(tx, entry);
    });
    try {
      await expect(f.admin.storePrices.autosave(request)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally {
      forceRollback.mockRestore();
    }
    expect(await f.price(f.source)).toEqual([150, 90]);
    expect(await f.price(f.branch.id)).toEqual([150, 90]);
    expect(await f.price(f.branch.id, f.product.id, variant.id)).toEqual([null, null]);
    const receipt = await f.admin.storePrices.autosave(request);
    expect(await f.admin.storePrices.autosave(request)).toEqual(receipt);
    expect(await f.admin.storePrices.reconcileAutosave(request)).toEqual(receipt);
    expect(await f.price(f.branch.id)).toEqual([170, 110]);
    expect(await f.price(f.branch.id, f.product.id, variant.id)).toEqual([180, 120]);
    expect(await prisma.auditLog.count({ where: { action: "WAREHOUSE_PRICES_SYNC" } })).toBe(2);
  });

  it("requires an administrator to connect stores and stops applying new edits after disconnection", async () => {
    const f = await fixture();
    await prisma.storeProduct.create({ data: f.assign(f.branch.id) });
    const input = { sourceStoreId: f.source, targetStoreIds: [f.branch.id], expectedTargetIds: [] };
    await expect(f.manager.storePrices.configureWarehousePriceLinks(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const outsider = await prisma.organization.create({ data: { name: "Separate organization" } });
    const inaccessible = await prisma.store.create({
      data: { organizationId: outsider.id, name: "Foreign store", code: "X" },
    });
    await expect(f.connect([inaccessible.id])).rejects.toThrow("storeAccessDenied");
    await f.connect([f.branch.id]);
    await expect(f.connect([f.other.id])).rejects.toThrow("warehousePriceLinksStale");
    await expect(f.admin.storePrices.configureWarehousePriceLinks({
      sourceStoreId: f.branch.id,
      targetStoreIds: [f.other.id],
      expectedTargetIds: [],
    })).rejects.toThrow("warehousePriceLinkConflict");
    expect(await f.manager.storePrices.warehousePriceLinks({ storeId: f.source })).toMatchObject({
      outgoingTargetIds: [],
      outgoingTargetCount: 1,
      unavailableTargetIds: [],
    });
    const edit = { storeId: f.source, productId: f.product.id };
    await f.manager.storePrices.upsert({ ...edit, priceKgs: 151 });
    await f.connect([], [f.branch.id]);
    await f.manager.storePrices.upsert({ ...edit, priceKgs: 152 });
    expect(await f.price(f.branch.id)).toEqual([151, null]);
    expect(await f.price(f.source)).toEqual([152, null]);
  });
});
