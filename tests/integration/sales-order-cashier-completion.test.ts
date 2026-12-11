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

const asCashier = (f: Seed) =>
  createTestCaller({
    id: f.cashierUser.id,
    email: f.cashierUser.email,
    role: f.cashierUser.role,
    organizationId: f.org.id,
  });

const asManager = (f: Seed) =>
  createTestCaller({
    id: f.managerUser.id,
    email: f.managerUser.email,
    role: f.managerUser.role,
    organizationId: f.org.id,
  });

async function seedStock(f: Seed, productId: string, onHand = 10) {
  await prisma.inventorySnapshot.create({
    data: {
      storeId: f.store.id,
      productId,
      variantKey: "BASE",
      onHand,
    },
  });
}

async function readyOrder(f: Seed, price = 100) {
  await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: price } });
  await seedStock(f, f.product.id);
  const cashier = asCashier(f);
  const draft = await cashier.salesOrders.createDraft({
    storeId: f.store.id,
    idempotencyKey: randomUUID(),
    lines: [{ productId: f.product.id, qty: 1 }],
  });
  await cashier.salesOrders.confirm({ customerOrderId: draft.id });
  const ready = await cashier.salesOrders.markReady({ customerOrderId: draft.id });
  expect(ready.status).toBe("READY");
  return { draft, ready };
}

async function openShift(f: Seed) {
  const cashier = asCashier(f);
  const register = await prisma.posRegister.create({
    data: {
      organizationId: f.org.id,
      storeId: f.store.id,
      name: "Cashier completion register",
      code: "CASHIER-COMPLETE",
    },
  });
  return cashier.pos.shifts.open({
    registerId: register.id,
    openingCashKgs: 0,
    idempotencyKey: randomUUID(),
  });
}

describeDb("cashier completion of a ready customer order", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("keeps CASHIER and rejects completion until the narrow grant exists", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const { ready } = await readyOrder(f);
    const cashier = asCashier(f);
    const movementsBefore = await prisma.stockMovement.count();

    const before = await cashier.permissions.mine();
    expect(before.role).toBe("CASHIER");
    expect(before.permissions).not.toContain("completeCustomerOrder");
    expect(before.permissions).not.toContain("manageSalesOrderLifecycle");
    expect(before.permissions).not.toContain("manageProducts");
    expect(before.permissions).not.toContain("adjustStock");

    await expect(
      cashier.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "forbidden" });
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: ready.id } })).status).toBe(
      "READY",
    );
    expect(await prisma.stockMovement.count()).toBe(movementsBefore);
  });

  it("completes READY, records partial cash and the balance without duplicates", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const { ready } = await readyOrder(f, 100);
    const shift = await openShift(f);
    const admin = asAdmin(f);
    const cashier = asCashier(f);

    await admin.permissions.updateRolePermissions({
      role: "CASHIER",
      changes: [
        { permission: "completeCustomerOrder", allowed: true },
        { permission: "viewProductCost", allowed: false },
        { permission: "refundPaidSale", allowed: false },
      ],
      expectedRevision: 0,
    });
    const granted = await cashier.permissions.mine();
    expect(granted.role).toBe("CASHIER");
    expect(granted.permissions).toContain("completeCustomerOrder");
    expect(granted.permissions).not.toContain("manageSalesOrderLifecycle");
    expect(granted.permissions).not.toContain("viewProductCost");
    expect(granted.permissions).not.toContain("manageProducts");
    expect(granted.permissions).not.toContain("adjustStock");
    expect(granted.permissions).not.toContain("refundPaidSale");
    const product = await cashier.products.getById({ productId: f.product.id });
    expect(product).not.toBeNull();
    expect(product && "avgCostKgs" in product).toBe(false);
    expect(product && "purchasePriceKgs" in product).toBe(false);

    const completionKey = randomUUID();
    await expect(
      cashier.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: completionKey,
      }),
    ).resolves.toMatchObject({ id: ready.id, status: "COMPLETED" });
    await expect(
      cashier.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: completionKey,
      }),
    ).resolves.toMatchObject({ id: ready.id, status: "COMPLETED" });
    const saleMovements = await prisma.stockMovement.count({
      where: { referenceType: "CustomerOrder", referenceId: ready.id, type: "SALE" },
    });
    expect(saleMovements).toBe(1);

    const paymentInfo = await cashier.salesOrders.paymentInfo({ customerOrderId: ready.id });
    expect(paymentInfo).toMatchObject({
      canPay: true,
      remainingKgs: 100,
      actualPaidKgs: 0,
    });
    expect(paymentInfo.shifts).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: shift.id })]),
    );

    await expect(
      cashier.salesOrders.recordPayment({
        customerOrderId: ready.id,
        shiftId: shift.id,
        method: "CASH",
        amountKgs: 150,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "posPaymentTotalMismatch" });
    expect(await prisma.salePayment.count()).toBe(0);

    const partialKey = randomUUID();
    const partial = await cashier.salesOrders.recordPayment({
      customerOrderId: ready.id,
      shiftId: shift.id,
      method: "CASH",
      amountKgs: 40,
      idempotencyKey: partialKey,
    });
    await expect(
      cashier.salesOrders.recordPayment({
        customerOrderId: ready.id,
        shiftId: shift.id,
        method: "CASH",
        amountKgs: 40,
        idempotencyKey: partialKey,
      }),
    ).resolves.toMatchObject({ id: partial.id });
    expect(await prisma.salePayment.count()).toBe(1);

    await expect(
      cashier.salesOrders.recordPayment({
        customerOrderId: ready.id,
        shiftId: shift.id,
        method: "CASH",
        amountKgs: 60,
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ paidKgs: 100, remainingKgs: 0 });
    expect(await prisma.salePayment.count()).toBe(2);
    await expect(
      cashier.salesOrders.paymentInfo({ customerOrderId: ready.id }),
    ).resolves.toMatchObject({
      canPay: true,
      actualPaidKgs: 100,
      remainingKgs: 0,
    });
  });

  it("does not open cancellation, immediate posting, archive or corrections", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const { ready } = await readyOrder(f);
    const shift = await openShift(f);
    const admin = asAdmin(f);
    const cashier = asCashier(f);
    await admin.permissions.updateRolePermissions({
      role: "CASHIER",
      changes: [{ permission: "completeCustomerOrder", allowed: true }],
      expectedRevision: 0,
    });

    await expect(
      cashier.salesOrders.postSale({
        customerOrderId: ready.id,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "forbidden" });
    await expect(cashier.salesOrders.cancel({ customerOrderId: ready.id })).rejects.toMatchObject({
      message: "forbidden",
    });
    await expect(
      cashier.salesOrders.setArchived({ customerOrderId: ready.id, archived: true }),
    ).rejects.toMatchObject({ message: "forbidden" });
    await expect(
      cashier.salesOrders.correct({
        originalOrderId: ready.id,
        expectedFingerprint: "0".repeat(64),
        reason: "not allowed",
        returns: [],
        additions: [],
        shiftId: shift.id,
        paymentMethod: "CASH",
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "forbidden" });
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: ready.id } })).status).toBe(
      "READY",
    );
  });

  it("rejects completion after revocation on the next request", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const { ready } = await readyOrder(f);
    const admin = asAdmin(f);
    const cashier = asCashier(f);
    await admin.permissions.updateRolePermissions({
      role: "CASHIER",
      changes: [{ permission: "completeCustomerOrder", allowed: true }],
      expectedRevision: 0,
    });
    const completionKey = randomUUID();
    await expect(
      cashier.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: completionKey,
      }),
    ).resolves.toMatchObject({ id: ready.id, status: "COMPLETED" });
    await admin.permissions.updateRolePermissions({
      role: "CASHIER",
      changes: [{ permission: "completeCustomerOrder", allowed: false }],
      expectedRevision: 1,
    });

    await expect(
      cashier.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: completionKey,
      }),
    ).rejects.toMatchObject({ message: "forbidden" });
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: ready.id } })).status).toBe(
      "COMPLETED",
    );
    expect(
      await prisma.stockMovement.count({
        where: { referenceType: "CustomerOrder", referenceId: ready.id, type: "SALE" },
      }),
    ).toBe(1);
  });

  it("rejects completion in a store the cashier cannot access without partial writes", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: 100 } });
    const otherStore = await prisma.store.create({
      data: { organizationId: f.org.id, name: "Unassigned cashier store", code: "NO-CASHIER" },
    });
    await prisma.storeProduct.create({
      data: {
        organizationId: f.org.id,
        storeId: otherStore.id,
        productId: f.product.id,
        isActive: true,
      },
    });
    await prisma.inventorySnapshot.create({
      data: { storeId: otherStore.id, productId: f.product.id, variantKey: "BASE", onHand: 10 },
    });
    const admin = asAdmin(f);
    await admin.permissions.updateRolePermissions({
      role: "CASHIER",
      changes: [{ permission: "completeCustomerOrder", allowed: true }],
      expectedRevision: 0,
    });
    const draft = await admin.salesOrders.createDraft({
      storeId: otherStore.id,
      idempotencyKey: randomUUID(),
      lines: [{ productId: f.product.id, qty: 1 }],
    });
    await admin.salesOrders.confirm({ customerOrderId: draft.id });
    await admin.salesOrders.markReady({ customerOrderId: draft.id });

    await expect(
      asCashier(f).salesOrders.complete({
        customerOrderId: draft.id,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "storeAccessDenied" });
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe(
      "READY",
    );
    expect(
      await prisma.stockMovement.count({
        where: { referenceType: "CustomerOrder", referenceId: draft.id, type: "SALE" },
      }),
    ).toBe(0);
  });

  it("keeps a manager's lifecycle denial effective until completion is explicitly granted", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const { ready } = await readyOrder(f);
    const admin = asAdmin(f);
    const manager = asManager(f);
    await admin.permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "manageSalesOrderLifecycle", allowed: false }],
      expectedRevision: 0,
    });
    const denied = await manager.permissions.mine();
    expect(denied.permissions).not.toContain("manageSalesOrderLifecycle");
    expect(denied.permissions).not.toContain("completeCustomerOrder");
    const deniedPolicy = await admin.permissions.policy();
    expect(deniedPolicy.roles.MANAGER.effective.completeCustomerOrder).toBe(false);
    await expect(
      manager.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ message: "forbidden" });

    await admin.permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "completeCustomerOrder", allowed: true }],
      expectedRevision: 1,
    });
    const allowed = await manager.permissions.mine();
    expect(allowed.permissions).toContain("completeCustomerOrder");
    expect(allowed.permissions).not.toContain("manageSalesOrderLifecycle");
    const allowedPolicy = await admin.permissions.policy();
    expect(allowedPolicy.roles.MANAGER.effective.completeCustomerOrder).toBe(true);
    await expect(
      manager.salesOrders.complete({
        customerOrderId: ready.id,
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ id: ready.id, status: "COMPLETED" });
  });
});
