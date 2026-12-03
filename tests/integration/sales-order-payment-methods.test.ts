import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/prisma";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

async function openPaymentShift() {
  const { org, store, cashierUser } = await seedBase({ plan: "ENTERPRISE" });
  const api = createTestCaller({ ...cashierUser, organizationId: org.id });
  const register = await prisma.posRegister.create({
    data: { organizationId: org.id, storeId: store.id, name: "Test register", code: "PAYMENTS" },
  });
  const shift = await api.pos.shifts.open({
    registerId: register.id,
    openingCashKgs: 0,
    idempotencyKey: randomUUID(),
  });
  return { api, org, store, cashierUser, shift };
}

async function mixedPaymentFixture() {
  const { api, org, store, shift } = await openPaymentShift();
  const order = await prisma.customerOrder.create({
    data: {
      organizationId: org.id,
      storeId: store.id,
      number: "ORDER-MIXED",
      status: "COMPLETED",
      subtotalKgs: 34900,
      totalKgs: 34900,
    },
  });
  return {
    api,
    orderId: order.id,
    payment: {
      customerOrderId: order.id,
      shiftId: shift.id,
      idempotencyKey: randomUUID(),
      payments: [
        { method: "CASH" as const, amountKgs: 30000 },
        { method: "TRANSFER" as const, amountKgs: 4000 },
      ],
    },
  };
}

describeDb("payment methods in the customer orders list", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("lists actual receipts by method, including split and partial payments", async () => {
    const { api, org, store, cashierUser, shift } = await openPaymentShift();
    const otherStore = await prisma.store.create({
      data: { organizationId: org.id, name: "Unassigned store", code: "UNASSIGNED" },
    });
    const baseOrder = {
      organizationId: org.id,
      storeId: store.id,
      status: "COMPLETED",
      subtotalKgs: 500,
      totalKgs: 500,
    } as const;
    const paid = await prisma.customerOrder.create({
      data: { ...baseOrder, number: "ORDER-001" },
    });
    const historical = await prisma.customerOrder.create({
      data: { ...baseOrder, number: "ORDER-002", createdAt: new Date("2024-01-01T10:00:00Z") },
    });
    await prisma.customerOrder.create({
      data: { ...baseOrder, number: "ORDER-000", storeId: otherStore.id },
    });

    for (const [method, amountKgs] of [
      ["CASH", 90],
      ["CASH", 15.5],
      ["CARD", 40],
      ["TRANSFER", 12.25],
      ["OTHER", 3],
    ] as const) {
      await api.salesOrders.recordPayment({
        customerOrderId: paid.id,
        shiftId: shift.id,
        method,
        amountKgs,
        idempotencyKey: randomUUID(),
      });
    }
    const ledgerEntry = {
      organizationId: org.id,
      storeId: store.id,
      customerOrderId: paid.id,
      shiftId: shift.id,
      method: "CASH",
    } as const;
    await prisma.salePayment.createMany({
      data: [
        { ...ledgerEntry, amountKgs: 20, settlementStatus: "OFFSET" },
        { ...ledgerEntry, amountKgs: 15, settlementStatus: "PENDING", isRefund: true },
        { ...ledgerEntry, amountKgs: 15, settlementStatus: "VOID", isRefund: true },
        { ...ledgerEntry, amountKgs: 10, settlementStatus: "ACTUAL", isRefund: true },
        { ...ledgerEntry, amountKgs: 0, method: "OTHER", customerOrderId: historical.id },
      ],
    });
    await prisma.registerShift.update({
      where: { id: shift.id },
      data: { status: "CLOSED", closedAt: new Date(), closedById: cashierUser.id },
    });

    const sort = { sortBy: "number", sortDirection: "asc", pageSize: 1 } as const;
    await expect(api.salesOrders.list({ ...sort, page: 1 })).resolves.toMatchObject({
      total: 2,
      items: [
        {
          id: paid.id,
          totalKgs: 500,
          receivedPayments: [
            { method: "CASH", amountKgs: 105.5 },
            { method: "CARD", amountKgs: 40 },
            { method: "TRANSFER", amountKgs: 12.25 },
            { method: "OTHER", amountKgs: 3 },
          ],
        },
      ],
    });
    await expect(api.salesOrders.list({ ...sort, page: 2 })).resolves.toMatchObject({
      total: 2,
      items: [{ id: historical.id, receivedPayments: [] }],
    });
  });

  it("records the mixed receipt once and accepts the remaining balance through the original input", async () => {
    const { api, orderId, payment } = await mixedPaymentFixture();
    const result = await api.salesOrders.recordPayment(payment);
    expect(result).toMatchObject({ paidKgs: 34000, remainingKgs: 900 });
    await expect(api.salesOrders.recordPayment(payment)).resolves.toEqual(result);

    const receipts = await prisma.salePayment.findMany({
      where: { customerOrderId: orderId },
      select: { method: true, amountKgs: true, shiftId: true, settlementStatus: true },
      orderBy: { method: "asc" },
    });
    expect(receipts.map((receipt) => ({ ...receipt, amountKgs: Number(receipt.amountKgs) }))).toEqual([
      { method: "CASH", amountKgs: 30000, shiftId: payment.shiftId, settlementStatus: "ACTUAL" },
      { method: "TRANSFER", amountKgs: 4000, shiftId: payment.shiftId, settlementStatus: "ACTUAL" },
    ]);
    expect(await prisma.auditLog.count({ where: { entityId: orderId, action: "SALES_ORDER_PAYMENT" } })).toBe(1);
    await expect(api.salesOrders.paymentInfo({ customerOrderId: orderId })).resolves.toMatchObject({
      paidKgs: 34000,
      actualPaidKgs: 34000,
      actualPayments: payment.payments,
      remainingKgs: 900,
    });
    await expect(api.salesOrders.list({ page: 1, pageSize: 1 })).resolves.toMatchObject({
      total: 1,
      items: [{ id: orderId, receivedPayments: payment.payments }],
    });

    await expect(api.salesOrders.recordPayment({
      customerOrderId: orderId,
      shiftId: payment.shiftId,
      method: "TRANSFER",
      amountKgs: 900,
      idempotencyKey: randomUUID(),
    })).resolves.toMatchObject({ paidKgs: 34900, remainingKgs: 0 });
    expect(await prisma.salePayment.count({ where: { customerOrderId: orderId } })).toBe(3);
    await expect(api.salesOrders.paymentInfo({ customerOrderId: orderId })).resolves.toMatchObject({
      actualPayments: [
        { method: "CASH", amountKgs: 30000 },
        { method: "TRANSFER", amountKgs: 4900 },
      ],
    });
  });

  it("rejects mixed overpayments and duplicate methods without writing part of either receipt", async () => {
    const { api, orderId, payment } = await mixedPaymentFixture();
    await api.salesOrders.recordPayment(payment);
    const where = { customerOrderId: orderId };
    const originalReceipts = await prisma.salePayment.findMany({ where, orderBy: { id: "asc" } });

    await expect(api.salesOrders.recordPayment({
      ...payment,
      idempotencyKey: randomUUID(),
      payments: [
        { method: "CASH", amountKgs: 700 },
        { method: "TRANSFER", amountKgs: 200.01 },
      ],
    })).rejects.toMatchObject({ code: "CONFLICT", message: "salesOrderPaymentAboveBalance" });
    expect(await prisma.salePayment.findMany({ where, orderBy: { id: "asc" } })).toEqual(originalReceipts);

    await expect(api.salesOrders.recordPayment({
      ...payment,
      idempotencyKey: randomUUID(),
      payments: [
        { method: "CASH", amountKgs: 400 },
        { method: "CASH", amountKgs: 400 },
      ],
    })).rejects.toMatchObject({ code: "CONFLICT", message: "posPaymentDuplicateMethod" });
    expect(await prisma.salePayment.findMany({ where, orderBy: { id: "asc" } })).toEqual(originalReceipts);
    expect(await prisma.auditLog.count({ where: { entityId: orderId, action: "SALES_ORDER_PAYMENT" } })).toBe(1);
    await expect(api.salesOrders.paymentInfo({ customerOrderId: orderId })).resolves.toMatchObject({
      paidKgs: 34000,
      remainingKgs: 900,
    });
  });
});
