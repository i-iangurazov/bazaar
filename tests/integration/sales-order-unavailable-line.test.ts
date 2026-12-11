import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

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

async function createOrder(f: Seed, productIds: string[]) {
  return asAdmin(f).salesOrders.createDraft({
    storeId: f.store.id,
    idempotencyKey: randomUUID(),
    lines: productIds.map((productId) => ({ productId, qty: 1 })),
  });
}

async function removeFromStore(f: Seed, productId: string, storeId = f.store.id) {
  await prisma.storeProduct.deleteMany({
    where: { organizationId: f.org.id, storeId, productId },
  });
}

describeDb("sales order edits with an unavailable historical line", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("saves metadata and preserves the historical snapshot after the product leaves the store assortment", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const caller = asAdmin(f);
    const order = await createOrder(f, [f.product.id]);
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    // Simulate an old document with a cost snapshot that must not be replaced
    // by current cost lookup or zeroed during a metadata-only save.
    await prisma.customerOrderLine.update({
      where: { id: line.id },
      data: { unitCostKgs: 40, lineCostTotalKgs: 40 },
    });
    await removeFromStore(f, f.product.id);
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });
    const stockBefore = await prisma.stockMovement.count();

    await expect(
      caller.salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        notes: "Metadata only after assortment change",
        lines: [{ lineId: line.id, productId: f.product.id, qty: 1 }],
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, totalKgs: 100 });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    expect(saved.notes).toBe("Metadata only after assortment change");
    expect(saved.currencyCode).toBe(before.currencyCode);
    expect(Number(saved.currencyRateKgsPerUnit)).toBe(Number(before.currencyRateKgsPerUnit));
    expect(saved.lines).toHaveLength(1);
    expect(saved.lines[0]!.id).toBe(line.id);
    expect(Number(saved.lines[0]!.unitPriceKgs)).toBe(100);
    expect(Number(saved.lines[0]!.lineTotalKgs)).toBe(100);
    expect(Number(saved.lines[0]!.unitCostKgs)).toBe(40);
    expect(Number(saved.lines[0]!.lineCostTotalKgs)).toBe(40);
    expect(Number(saved.totalKgs)).toBe(100);
    expect(await prisma.stockMovement.count()).toBe(stockBefore);
  });

  it("preserves an unchanged unavailable line while a different existing line is edited", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const unavailable = await prisma.product.create({
      data: {
        organizationId: f.org.id,
        supplierId: f.supplier.id,
        sku: "ORDER-UNAVAILABLE",
        name: "Unavailable historical product",
        unit: f.baseUnit.code,
        baseUnitId: f.baseUnit.id,
        basePriceKgs: 50,
      },
    });
    await prisma.storeProduct.create({
      data: {
        organizationId: f.org.id,
        storeId: f.store.id,
        productId: unavailable.id,
        isActive: true,
      },
    });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const order = await createOrder(f, [f.product.id, unavailable.id]);
    const lines = await prisma.customerOrderLine.findMany({
      where: { customerOrderId: order.id },
      orderBy: { id: "asc" },
    });
    const availableLine = lines.find((line) => line.productId === f.product.id)!;
    const unavailableLine = lines.find((line) => line.productId === unavailable.id)!;
    await removeFromStore(f, unavailable.id);
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        notes: "Mixed edit",
        lines: [
          { lineId: availableLine.id, productId: f.product.id, qty: 2 },
          { lineId: unavailableLine.id, productId: unavailable.id, qty: 1 },
        ],
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, totalKgs: 250 });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: { orderBy: { id: "asc" } } },
    });
    expect(saved.notes).toBe("Mixed edit");
    expect(saved.lines).toHaveLength(2);
    expect(Number(saved.lines.find((line) => line.productId === f.product.id)!.qty)).toBe(2);
    expect(Number(saved.lines.find((line) => line.productId === f.product.id)!.unitPriceKgs)).toBe(
      100,
    );
    expect(Number(saved.lines.find((line) => line.productId === unavailable.id)!.qty)).toBe(1);
    expect(
      Number(saved.lines.find((line) => line.productId === unavailable.id)!.unitPriceKgs),
    ).toBe(50);
    expect(Number(saved.totalKgs)).toBe(250);
  });

  it("treats a submitted line without lineId as the saved line, not a replacement sale", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const order = await createOrder(f, [f.product.id]);
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    await removeFromStore(f, f.product.id);
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        notes: "No line ids",
        lines: [{ productId: f.product.id, variantId: null, qty: 1 }],
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, totalKgs: 100 });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    expect(saved.lines).toHaveLength(1);
    expect(saved.lines[0]!.id).toBe(line.id);
    expect(Number(saved.lines[0]!.unitPriceKgs)).toBe(100);
  });

  it("allows reducing the quantity of a historical line and validates its unit precision", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const order = await asAdmin(f).salesOrders.createDraft({
      storeId: f.store.id,
      idempotencyKey: randomUUID(),
      lines: [{ productId: f.product.id, qty: 2 }],
    });
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    await prisma.customerOrderLine.update({
      where: { id: line.id },
      data: { unitCostKgs: 40, lineCostTotalKgs: 80 },
    });
    await removeFromStore(f, f.product.id);
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [{ lineId: line.id, productId: f.product.id, qty: 1 }],
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, totalKgs: 100 });

    const saved = await prisma.customerOrderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(Number(saved.qty)).toBe(1);
    expect(Number(saved.lineTotalKgs)).toBe(100);
    expect(Number(saved.unitCostKgs)).toBe(40);
    expect(Number(saved.lineCostTotalKgs)).toBe(40);

    await prisma.unit.update({ where: { id: f.baseUnit.id }, data: { quantityPrecision: 0 } });
    const current = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });
    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: current.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [{ lineId: line.id, productId: f.product.id, qty: 0.5 }],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "wholeQuantityRequired" });
  });

  it("rejects increasing the quantity of a line whose product left the assortment", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const order = await createOrder(f, [f.product.id]);
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    await removeFromStore(f, f.product.id);
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        notes: "Must not apply",
        lines: [{ lineId: line.id, productId: f.product.id, qty: 2 }],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "productNotFound" });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    expect(saved.notes).toBe(before.notes);
    expect(Number(saved.lines[0]!.qty)).toBe(1);
    expect(Number(saved.totalKgs)).toBe(100);
  });

  it("applies an explicit manual price to a historical line without replacing its cost", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const order = await createOrder(f, [f.product.id]);
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    await prisma.customerOrderLine.update({
      where: { id: line.id },
      data: { unitCostKgs: 40, lineCostTotalKgs: 40 },
    });
    await removeFromStore(f, f.product.id);
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [{ lineId: line.id, productId: f.product.id, qty: 1, unitPriceKgs: 75 }],
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, totalKgs: 75 });

    const saved = await prisma.customerOrderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(Number(saved.unitPriceKgs)).toBe(75);
    expect(saved.manualPrice).toBe(true);
    expect(saved.priceSource).toBe("MANUAL");
    expect(Number(saved.unitCostKgs)).toBe(40);
    expect(Number(saved.lineCostTotalKgs)).toBe(40);
    expect(Number(saved.lineTotalKgs)).toBe(75);
  });

  it("still rejects a new line whose product is unavailable", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const unavailable = await prisma.product.create({
      data: {
        organizationId: f.org.id,
        supplierId: f.supplier.id,
        sku: "ORDER-NEW-UNAVAILABLE",
        name: "New unavailable product",
        unit: f.baseUnit.code,
        baseUnitId: f.baseUnit.id,
        basePriceKgs: 50,
      },
    });
    const order = await createOrder(f, [f.product.id]);
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [
          { lineId: line.id, productId: f.product.id, qty: 1 },
          { productId: unavailable.id, qty: 1 },
        ],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "productNotFound" });
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).notes).toBe(
      before.notes,
    );
    expect(await prisma.customerOrderLine.count({ where: { customerOrderId: order.id } })).toBe(1);
  });

  it("keeps the historical line editable when another store still carries the product", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const otherStore = await prisma.store.create({
      data: { organizationId: f.org.id, name: "Second Store", code: "TST-2" },
    });
    const order = await createOrder(f, [f.product.id]);
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    await removeFromStore(f, f.product.id);
    await prisma.storeProduct.create({
      data: {
        organizationId: f.org.id,
        storeId: otherStore.id,
        productId: f.product.id,
        isActive: true,
      },
    });
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        notes: "Other store only",
        lines: [{ lineId: line.id, productId: f.product.id, qty: 1 }],
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: order.id, totalKgs: 100 });

    const current = await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } });
    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: order.id,
        expectedUpdatedAt: current.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [{ lineId: line.id, productId: f.product.id, qty: 2 }],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "productNotFound" });
  });

  it("applies the same historical rules to the inline line editor", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const order = await asAdmin(f).salesOrders.createDraft({
      storeId: f.store.id,
      idempotencyKey: randomUUID(),
      lines: [{ productId: f.product.id, qty: 2 }],
    });
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: order.id },
    });
    await prisma.customerOrderLine.update({
      where: { id: line.id },
      data: { unitCostKgs: 40, lineCostTotalKgs: 80 },
    });
    await removeFromStore(f, f.product.id);

    await expect(
      asAdmin(f).salesOrders.updateLine({
        lineId: line.id,
        qty: 1,
      }),
    ).resolves.toMatchObject({ id: line.id, qty: 1, lineTotalKgs: 100 });

    await expect(
      asAdmin(f).salesOrders.updateLine({
        lineId: line.id,
        qty: 2,
      }),
    ).rejects.toMatchObject({ message: "productNotFound" });

    await expect(
      asAdmin(f).salesOrders.updateLine({
        lineId: line.id,
        unitPriceKgs: 75,
      }),
    ).resolves.toMatchObject({ id: line.id, unitPriceKgs: 75, lineTotalKgs: 75 });

    const saved = await prisma.customerOrderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(Number(saved.qty)).toBe(1);
    expect(Number(saved.unitPriceKgs)).toBe(75);
    expect(Number(saved.unitCostKgs)).toBe(40);
    expect(Number(saved.lineCostTotalKgs)).toBe(40);
  });

  it("rejects a forged line, a variant swap and duplicate lines without touching the order", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const first = await createOrder(f, [f.product.id]);
    const firstLine = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: first.id },
    });
    await removeFromStore(f, f.product.id);
    const variant = await prisma.productVariant.create({
      data: { productId: f.product.id, attributes: {}, isActive: false },
    });
    const before = await prisma.customerOrder.findUniqueOrThrow({ where: { id: first.id } });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: first.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [{ lineId: "not-a-line", productId: f.product.id, qty: 1 }],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "salesOrderLineNotFound" });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: first.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [{ lineId: firstLine.id, productId: f.product.id, variantId: variant.id, qty: 1 }],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "salesOrderLineProductChangeUnsupported" });

    await expect(
      asAdmin(f).salesOrders.update({
        customerOrderId: first.id,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        storeId: f.store.id,
        lines: [
          { lineId: firstLine.id, productId: f.product.id, qty: 1 },
          { lineId: firstLine.id, productId: f.product.id, qty: 1 },
        ],
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "duplicateLineItem" });

    const saved = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: first.id },
      include: { lines: true },
    });
    expect(saved.notes).toBe(before.notes);
    expect(saved.lines).toHaveLength(1);
    expect(Number(saved.totalKgs)).toBe(100);
  });
});
