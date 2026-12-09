import { StockMovementType } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/prisma";
import { applyStockMovement, editStockMovementDocument, getTransferDocumentRevision, transferStock } from "@/server/services/inventory";
import { businessDateKey } from "@/lib/timezone";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

const setup = async () => {
  const base = await seedBase();
  const branch = await prisma.store.create({
    data: { organizationId: base.org.id, name: "Test Branch", code: "BRANCH" },
  });
  return {
    ...base,
    branch,
    actor: { organizationId: base.org.id, actorId: base.adminUser.id, requestId: "stock-history-test" },
    caller: createTestCaller({ ...base.adminUser, organizationId: base.org.id }),
  };
};

type Fixture = Awaited<ReturnType<typeof setup>>;

const receive = (f: Fixture, qtyDelta: number, variantId?: string) => prisma.$transaction((tx) =>
  applyStockMovement(tx, {
    ...f.actor, storeId: f.store.id, productId: f.product.id, variantId, qtyDelta,
    type: StockMovementType.RECEIVE, referenceType: "STOCK_RECEIVING",
    referenceId: `receipt-${qtyDelta}`, movementDate: new Date("2025-01-01T00:00:00Z"),
  }),
);

const onHand = async (f: Fixture, storeId: string) => (await prisma.inventorySnapshot.findUnique({
  where: { storeId_productId_variantKey: { storeId, productId: f.product.id, variantKey: "BASE" } },
}))?.onHand ?? 0;

const send = (f: Fixture, qty: number, idempotencyKey: string) => transferStock({
  ...f.actor, fromStoreId: f.store.id, toStoreId: f.branch.id, productId: f.product.id, qty, idempotencyKey,
});

describeDb("stock history and transfer limits", () => {
  beforeEach(resetDatabase);

  it("pages movements with their recorded balances, authors and scoped document links", async () => {
    const fixture = await setup();
    const { caller, product, store, branch, adminUser } = fixture;
    await prisma.inventorySnapshot.create({ data: { storeId: store.id, productId: product.id, onHand: 40 } });
    await prisma.stockMovement.create({
      data: {
        storeId: store.id, productId: product.id, type: "RECEIVE", qtyDelta: 40,
        createdAt: new Date("2025-01-02T00:00:00Z"),
      },
    });
    const receipt = await receive(fixture, 610);
    const variant = await prisma.productVariant.create({ data: { productId: product.id, name: "Variant", attributes: {} } });
    await receive(fixture, 10, variant.id);
    const transfer = await send(fixture, 150, "history-transfer");

    const base = { storeId: store.id, productId: product.id, variantId: null, limit: 1 };
    const first = await caller.inventory.stockHistory(base);
    expect(first).toMatchObject({
      onHand: 500, nextCursor: expect.any(String),
      items: [{ movementType: "TRANSFER_OUT", onHandBefore: 650, qtyDelta: -150, onHandAfter: 500, authorName: adminUser.name, recorded: true }],
    });
    const path = first.items[0]!.documentHref;
    const key = decodeURIComponent(path.slice("/inventory/movements/".length));
    expect(await caller.inventory.productMovementDocument({ documentKey: key })).toMatchObject({
      documentId: transfer.transferId,
      sourceStoreId: store.id,
      destinationStoreId: branch.id,
    });
    const next = await caller.inventory.stockHistory({ ...base, cursor: first.nextCursor });
    expect(next.items).toMatchObject([{
      id: receipt.movementId, onHandBefore: 40, qtyDelta: 610, onHandAfter: 650, recorded: true,
    }]);
    expect(next.items[0]!.eventAt.getTime()).toBeGreaterThan(next.items[0]!.createdAt.getTime());
    const last = await caller.inventory.stockHistory({ ...base, cursor: next.nextCursor });
    expect(last.items).toMatchObject([{ onHandBefore: 0, qtyDelta: 40, onHandAfter: 40, recorded: false }]);
    expect(last.nextCursor).toBeUndefined();

    const sameDay = businessDateKey(new Date());
    expect(await caller.inventory.stockHistory({ ...base, dateFrom: sameDay, dateTo: sameDay, operation: "transfer" }))
      .toMatchObject({ items: [{ movementType: "TRANSFER_OUT", onHandBefore: 650, onHandAfter: 500 }] });
    expect(await caller.inventory.stockHistory({ ...base, variantId: variant.id }))
      .toMatchObject({ onHand: 10, items: [{ variantName: "Variant", onHandBefore: 0, onHandAfter: 10 }] });
    expect(await caller.inventory.stockHistory({ ...base, storeId: branch.id }))
      .toMatchObject({ onHand: 150, items: [{ movementType: "TRANSFER_IN", onHandBefore: 0, onHandAfter: 150 }] });
    const manager = createTestCaller({ ...fixture.managerUser, organizationId: fixture.org.id });
    await expect(manager.inventory.stockHistory({ ...base, storeId: branch.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("leaves legacy balances blank when the journal lacks an opening operation", async () => {
    const { caller, product, store } = await setup();
    await prisma.inventorySnapshot.create({ data: { storeId: store.id, productId: product.id, onHand: 95 } });
    await prisma.stockMovement.create({
      data: { storeId: store.id, productId: product.id, type: "SALE", qtyDelta: -5 },
    });
    expect(await caller.inventory.stockHistory({ storeId: store.id, productId: product.id }))
      .toMatchObject({ onHand: 95, items: [{ qtyDelta: -5, onHandBefore: null, onHandAfter: null, recorded: false }] });
  });

  it("rejects concurrent overdrafts and honors the source store's opt-in", async () => {
    const fixture = await setup();
    const { product, store, branch } = fixture;
    await receive(fixture, 650);

    await expect(send(fixture, 800, "too-many-meters")).rejects.toMatchObject({
      message: "insufficientTransferStock", code: "CONFLICT",
      details: { storeId: store.id, productId: product.id, onHand: 650, quantity: 800 },
    });
    expect(await onHand(fixture, store.id)).toBe(650);
    expect(await onHand(fixture, branch.id)).toBe(0);
    const attempts = await Promise.allSettled([send(fixture, 400, "concurrent-1"), send(fixture, 400, "concurrent-2")]);
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find((attempt) => attempt.status === "rejected")).toMatchObject({
      reason: { message: "insufficientTransferStock", details: { onHand: 250, quantity: 400 } },
    });
    expect(await onHand(fixture, store.id)).toBe(250);
    expect(await onHand(fixture, branch.id)).toBe(400);
    await prisma.store.update({ where: { id: store.id }, data: { allowNegativeStock: true } });
    await send(fixture, 400, "transfer-with-opt-in");
    expect(await onHand(fixture, store.id)).toBe(-150);
    expect(await onHand(fixture, branch.id)).toBe(800);
  });

  it("checks the net effect of editing and canceling a posted transfer", async () => {
    const fixture = await setup();
    const { product, store, branch, actor } = fixture;
    await receive(fixture, 650);
    const transfer = await send(fixture, 500, "before-edit");
    await prisma.$transaction((tx) => applyStockMovement(tx, {
      ...actor, storeId: branch.id, productId: product.id, type: StockMovementType.SALE, qtyDelta: -450,
    }));
    const request = { ...actor, documentType: "TRANSFER" as const, referenceType: "TRANSFER", referenceId: transfer.transferId };
    await expect(editStockMovementDocument({
      ...request, idempotencyKey: "rejected-edit", lines: [{ productId: product.id, quantity: 200 }],
    })).rejects.toMatchObject({
      message: "insufficientTransferStock", details: { storeId: branch.id, onHand: 50, quantity: 300 },
    });
    const expectedRevision = await getTransferDocumentRevision(prisma, fixture.org.id, transfer.transferId);
    const cancellation = { ...request, cancelTransfer: true, expectedRevision, lines: [], idempotencyKey: "check-cancellation" };
    await expect(editStockMovementDocument(cancellation)).rejects.toMatchObject({
      message: "insufficientTransferStock", details: { storeId: branch.id, onHand: 50, quantity: 500 },
    });
    expect(await onHand(fixture, store.id)).toBe(150);
    expect(await onHand(fixture, branch.id)).toBe(50);
    await editStockMovementDocument({
      ...request, idempotencyKey: "accepted-edit", lines: [{ productId: product.id, quantity: 450 }],
    });
    expect(await onHand(fixture, store.id)).toBe(200);
    expect(await onHand(fixture, branch.id)).toBe(0);
  });
});
