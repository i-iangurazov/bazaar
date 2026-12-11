import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { serializeSalesOrderUpdateLines } from "@/lib/salesOrderUpdateLines";
import { prisma } from "@/server/db/prisma";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

type Seed = Awaited<ReturnType<typeof seedBase>>;

const asAdmin = (f: Seed) =>
  createTestCaller({
    id: f.adminUser.id,
    email: f.adminUser.email,
    role: f.adminUser.role,
    organizationId: f.org.id,
    isOrgOwner: true,
  });

async function createProduct(f: Seed, sku: string, name: string, basePriceKgs: number) {
  const product = await prisma.product.create({
    data: {
      organizationId: f.org.id,
      supplierId: f.supplier.id,
      sku,
      name,
      unit: f.baseUnit.code,
      baseUnitId: f.baseUnit.id,
      basePriceKgs,
    },
  });
  await prisma.storeProduct.create({
    data: {
      organizationId: f.org.id,
      storeId: f.store.id,
      productId: product.id,
      isActive: true,
    },
  });
  return product;
}

const updateLinesFor = (
  lines: Array<{
    id: string;
    productId: string;
    variantId: string | null;
    qty: number;
    unitPriceKgs: unknown;
  }>,
) =>
  serializeSalesOrderUpdateLines(
    lines.map((line) => ({
      lineId: line.id,
      productId: line.productId,
      variantId: line.variantId,
      qty: line.qty,
      unitPriceKgs: Number(line.unitPriceKgs),
      initialPriceKgs: Number(line.unitPriceKgs),
      priceEdited: false,
      priceTouched: false,
      priceSource: null,
      repriced: false,
    })),
  );

describeDb("video reproduction: deleting one draft line", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("saves the exact 84 720 → 81 570 removal while preserving the remaining snapshots", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const removedProduct = await createProduct(f, "VIDEO-MUFT-32", "Муфта чугун 32", 63);
    const keptProductA = await createProduct(f, "VIDEO-KEEP-A", "Оставшаяся позиция A", 40000);
    const keptProductB = await createProduct(f, "VIDEO-KEEP-B", "Оставшаяся позиция B", 41570);
    const order = await asAdmin(f).salesOrders.createDraft({
      storeId: f.store.id,
      idempotencyKey: randomUUID(),
      lines: [
        { productId: removedProduct.id, qty: 50, unitPriceKgs: 63 },
        { productId: keptProductA.id, qty: 1, unitPriceKgs: 40000 },
        { productId: keptProductB.id, qty: 1, unitPriceKgs: 41570 },
      ],
    });
    expect(
      Number((await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).totalKgs),
    ).toBe(84720);

    const lines = await prisma.customerOrderLine.findMany({
      where: { customerOrderId: order.id },
      orderBy: { id: "asc" },
    });
    const removed = lines.find((line) => line.productId === removedProduct.id)!;
    const kept = lines.filter((line) => line.productId !== removedProduct.id);
    expect(Number(removed.lineTotalKgs)).toBe(3150);
    await prisma.customerOrderLine.updateMany({
      where: { id: { in: kept.map((line) => line.id) } },
      data: { unitCostKgs: 10, lineCostTotalKgs: 10 },
    });
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });
    const stockBefore = await prisma.stockMovement.count();
    const paymentsBefore = await prisma.salePayment.count();

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: updateLinesFor(kept),
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, status: "DRAFT", totalKgs: 81570 });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: { orderBy: { id: "asc" } } },
    });
    expect(saved.status).toBe("DRAFT");
    expect(Number(saved.totalKgs)).toBe(81570);
    expect(saved.currencyCode).toBe(before.currencyCode);
    expect(Number(saved.currencyRateKgsPerUnit)).toBe(Number(before.currencyRateKgsPerUnit));
    expect(saved.lines.map((line) => line.id).sort()).toEqual(kept.map((line) => line.id).sort());
    for (const line of saved.lines) {
      const original = kept.find((row) => row.id === line.id)!;
      expect(line.productId).toBe(original.productId);
      expect(line.qty).toBe(original.qty);
      expect(line.unitPriceKgs.toString()).toBe(original.unitPriceKgs.toString());
      expect(line.baseUnitPriceKgs?.toString()).toBe(original.baseUnitPriceKgs?.toString());
      expect(line.priceSource).toBe(original.priceSource);
      expect(line.unitCostKgs?.toString()).toBe("10");
      expect(line.lineCostTotalKgs?.toString()).toBe("10");
    }
    expect(await prisma.stockMovement.count()).toBe(stockBefore);
    expect(await prisma.salePayment.count()).toBe(paymentsBefore);
  });

  it("keeps another unavailable historical line while the deleted line is removed", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const removedProduct = await createProduct(f, "VIDEO-REMOVE", "Удаляемая позиция", 63);
    const unavailableProduct = await createProduct(
      f,
      "VIDEO-UNAVAILABLE",
      "Недоступная историческая позиция",
      1000,
    );
    const order = await asAdmin(f).salesOrders.createDraft({
      storeId: f.store.id,
      idempotencyKey: randomUUID(),
      lines: [
        { productId: removedProduct.id, qty: 50, unitPriceKgs: 63 },
        { productId: unavailableProduct.id, qty: 2, unitPriceKgs: 1000 },
      ],
    });
    const lines = await prisma.customerOrderLine.findMany({ where: { customerOrderId: order.id } });
    const removed = lines.find((line) => line.productId === removedProduct.id)!;
    const unavailable = lines.find((line) => line.productId === unavailableProduct.id)!;
    await prisma.storeProduct.deleteMany({
      where: { organizationId: f.org.id, storeId: f.store.id, productId: unavailableProduct.id },
    });
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: updateLinesFor([unavailable]),
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, status: "DRAFT", totalKgs: 2000 });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    expect(saved.lines).toHaveLength(1);
    expect(saved.lines[0]!.id).toBe(unavailable.id);
    expect(Number(saved.lines[0]!.unitPriceKgs)).toBe(1000);
    expect(await prisma.customerOrderLine.count({ where: { id: removed.id } })).toBe(0);
  });

  it("deletes the unavailable historical line itself without a live price lookup", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const keptProduct = await createProduct(f, "VIDEO-KEPT", "Оставшаяся доступная позиция", 500);
    const unavailableProduct = await createProduct(
      f,
      "VIDEO-DELETE-UNAVAILABLE",
      "Удаляемая недоступная позиция",
      1000,
    );
    const order = await asAdmin(f).salesOrders.createDraft({
      storeId: f.store.id,
      idempotencyKey: randomUUID(),
      lines: [
        { productId: keptProduct.id, qty: 1, unitPriceKgs: 500 },
        { productId: unavailableProduct.id, qty: 2, unitPriceKgs: 1000 },
      ],
    });
    const lines = await prisma.customerOrderLine.findMany({ where: { customerOrderId: order.id } });
    const kept = lines.find((line) => line.productId === keptProduct.id)!;
    const unavailable = lines.find((line) => line.productId === unavailableProduct.id)!;
    await prisma.storeProduct.deleteMany({
      where: { organizationId: f.org.id, storeId: f.store.id, productId: unavailableProduct.id },
    });
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: updateLinesFor([kept]),
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, status: "DRAFT", totalKgs: 500 });

    expect(await prisma.customerOrderLine.count({ where: { id: unavailable.id } })).toBe(0);
    const saved = await prisma.customerOrderLine.findUniqueOrThrow({ where: { id: kept.id } });
    expect(Number(saved.lineTotalKgs)).toBe(500);
  });
});
