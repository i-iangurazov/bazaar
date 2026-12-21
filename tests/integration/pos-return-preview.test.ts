import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/prisma";
import { buildReceiptPrintPayload } from "@/server/services/receiptPrintPayload";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

describeDb("POS return preview uses authoritative refund allocation", () => {
  beforeEach(resetDatabase);

  async function fixture(qty = 2, price = 150, discount = 30, fractional = false) {
    const f = await seedBase({ plan: "ENTERPRISE", allowNegativeStock: true });
    if (fractional) {
      await prisma.unit.update({
        where: { id: f.baseUnit.id },
        data: { quantityPrecision: 3 },
      });
    }
    await prisma.product.update({ where: { id: f.product.id }, data: { basePriceKgs: price } });
    const register = await prisma.posRegister.create({
      data: {
        organizationId: f.org.id,
        storeId: f.store.id,
        name: "Preview QA",
        code: "PREVIEW",
      },
    });
    const caller = createTestCaller({ ...f.cashierUser, organizationId: f.org.id });
    const shift = await caller.pos.shifts.open({
      registerId: register.id,
      openingCashKgs: 0,
      idempotencyKey: "preview-open-shift",
    });
    const sale = await caller.pos.sales.createDraft({
      registerId: register.id,
      lines: [{ productId: f.product.id, qty }],
    });
    await caller.pos.sales.updateDiscount({ saleId: sale.id, discountKgs: discount });
    const total = Math.round((qty * price - discount) * 100) / 100;
    await caller.pos.sales.complete({
      saleId: sale.id,
      idempotencyKey: "preview-complete-sale",
      payments: total ? [{ method: "CASH", amountKgs: total }] : [],
    });
    const receipt = await caller.pos.sales.get({ saleId: sale.id });
    return { ...f, caller, shift, register, sale, line: receipt!.lines[0] };
  }

  it("quotes a discounted partial refund without creating drafts, payments or stock movements", async () => {
    const f = await fixture();
    const counts = async () =>
      Promise.all([
        prisma.saleReturn.count(),
        prisma.salePayment.count(),
        prisma.stockMovement.count(),
        prisma.auditLog.count(),
      ]);
    const before = await counts();
    const quote = await f.caller.pos.returns.preview({
      originalSaleId: f.sale.id,
      lines: [{ customerOrderLineId: f.line.id, qty: 1 }],
    });
    expect(quote).toMatchObject({
      originalSaleId: f.sale.id,
      totalKgs: 135,
      lines: [{ customerOrderLineId: f.line.id, qty: 1, lineTotalKgs: 135 }],
    });
    expect(await counts()).toEqual(before);
    await expect(
      f.caller.pos.returns.preview({
        originalSaleId: f.sale.id,
        lines: [{ customerOrderLineId: f.line.id, qty: 3 }],
      }),
    ).rejects.toMatchObject({ message: "posReturnQtyExceeded" });
  });

  it("reads separate posted refund documents and preserves the original receipt", async () => {
    const f = await fixture();
    const input = {
      organizationId: f.org.id,
      saleId: f.sale.id,
      user: { ...f.cashierUser, organizationId: f.org.id },
      locale: "ru-RU",
      paymentMethodLabels: { CASH: "Cash", CARD: "Card", TRANSFER: "Transfer", OTHER: "Other" },
    };
    const first = await f.caller.pos.returns.createDraft({ shiftId: f.shift.id, originalSaleId: f.sale.id });
    await expect(buildReceiptPrintPayload({ ...input, returnId: first.id })).rejects.toMatchObject({ status: 404 });
    await f.caller.pos.returns.addLine({ saleReturnId: first.id, customerOrderLineId: f.line.id, qty: 1 });
    await f.caller.pos.returns.complete({ saleReturnId: first.id, idempotencyKey: "print-first", payments: [{ method: "CASH", amountKgs: 135 }] });
    const partial = await buildReceiptPrintPayload(input);
    expect(partial.returnSummary).toEqual({ status: "PARTIAL", totalKgs: 135 });
    expect(partial.totals.totalKgs).toBe(270);
    const second = await f.caller.pos.returns.createDraft({ shiftId: f.shift.id, originalSaleId: f.sale.id });
    await f.caller.pos.returns.addLine({ saleReturnId: second.id, customerOrderLineId: f.line.id, qty: 1 });
    await f.caller.pos.returns.complete({ saleReturnId: second.id, idempotencyKey: "print-second", payments: [{ method: "CASH", amountKgs: 135 }] });
    const before = await Promise.all([prisma.stockMovement.count(), prisma.salePayment.count(), prisma.saleReturn.count()]);
    const [full, printFirst, printSecond] = await Promise.all([
      buildReceiptPrintPayload(input),
      buildReceiptPrintPayload({ ...input, returnId: first.id }),
      buildReceiptPrintPayload({ ...input, returnId: second.id }),
    ]);
    expect(full.returnSummary).toEqual({ status: "FULL", totalKgs: 270 });
    for (const [receipt, refund] of [[printFirst, first], [printSecond, second]] as const) {
      expect(receipt.number).toBe(refund.number);
      expect(receipt.returnDocument?.id).toBe(refund.id);
      expect(receipt.items).toHaveLength(1);
      expect(receipt.items[0].qty).toBe(1);
      expect(receipt.totals.totalKgs).toBe(135);
    }
    await expect(buildReceiptPrintPayload({ ...input, saleId: "foreign", returnId: first.id })).rejects.toMatchObject({ status: 404 });
    expect(await Promise.all([prisma.stockMovement.count(), prisma.salePayment.count(), prisma.saleReturn.count()])).toEqual(before);
  });

  it("matches posting through cumulative cent rounding and a zero-value return", async () => {
    const f = await fixture(3, 0.01, 0.01);
    for (const [index, expected] of [0.01, 0, 0.01].entries()) {
      const quote = await f.caller.pos.returns.preview({
        originalSaleId: f.sale.id,
        lines: [{ customerOrderLineId: f.line.id, qty: 1 }],
      });
      expect(quote.totalKgs).toBe(expected);
      const draft = await f.caller.pos.returns.createDraft({
        shiftId: f.shift.id,
        originalSaleId: f.sale.id,
      });
      await f.caller.pos.returns.addLine({
        saleReturnId: draft.id,
        customerOrderLineId: f.line.id,
        qty: 1,
      });
      expect((await f.caller.pos.returns.get({ saleReturnId: draft.id }))?.totalKgs).toBe(
        quote.totalKgs,
      );
      await f.caller.pos.returns.complete({
        saleReturnId: draft.id,
        idempotencyKey: `preview-refund-${index}`,
        payments: expected ? [{ method: "CASH", amountKgs: expected }] : [],
      });
    }
    const refunded = await prisma.salePayment.aggregate({
      where: { customerOrderId: f.sale.id, isRefund: true },
      _sum: { amountKgs: true },
    });
    expect(Number(refunded._sum.amountKgs)).toBe(0.02);
    await expect(
      f.caller.pos.returns.preview({
        originalSaleId: f.sale.id,
        lines: [{ customerOrderLineId: f.line.id, qty: 1 }],
      }),
    ).rejects.toMatchObject({ message: "posReturnQtyExceeded" });
  });

  it("quotes and posts only 0.5 of 2.5 sold units at 120.50 for an exact 60.25 refund", async () => {
    const f = await fixture(2.5, 120.5, 0, true);
    const counts = async () => Promise.all([
      prisma.saleReturn.count(),
      prisma.salePayment.count(),
      prisma.stockMovement.count(),
    ]);
    const before = await counts();
    const quote = await f.caller.pos.returns.preview({
      originalSaleId: f.sale.id,
      lines: [{ customerOrderLineId: f.line.id, qty: 0.5 }],
    });
    expect(quote).toMatchObject({
      totalKgs: 60.25,
      lines: [{ customerOrderLineId: f.line.id, qty: 0.5, lineTotalKgs: 60.25 }],
    });
    expect(await counts()).toEqual(before);
    const draft = await f.caller.pos.returns.createDraft({
      shiftId: f.shift.id,
      originalSaleId: f.sale.id,
    });
    await f.caller.pos.returns.addLine({
      saleReturnId: draft.id,
      customerOrderLineId: f.line.id,
      qty: 0.5,
    });
    const savedReturn = await f.caller.pos.returns.get({ saleReturnId: draft.id });
    expect(savedReturn?.totalKgs).toBe(quote.totalKgs);
    await f.caller.pos.returns.complete({
      saleReturnId: draft.id,
      idempotencyKey: "preview-fractional-half-unit-return",
      payments: [{ method: "CASH", amountKgs: savedReturn!.totalKgs }],
    });
    const receipt = await f.caller.pos.sales.get({ saleId: f.sale.id });
    expect(receipt?.saleReturns).toHaveLength(1);
    expect(receipt?.saleReturns[0]).toMatchObject({
      status: "COMPLETED",
      totalKgs: 60.25,
      lines: [{ customerOrderLineId: f.line.id, qty: 0.5 }],
    });
  });

  it("rejects duplicate, foreign-receipt and non-whole selections", async () => {
    const f = await fixture();
    const selection = { customerOrderLineId: f.line.id, qty: 1 };
    await expect(
      f.caller.pos.returns.preview({ originalSaleId: f.sale.id, lines: [selection, selection] }),
    ).rejects.toMatchObject({ message: "invalidInput" });
    await expect(
      f.caller.pos.returns.preview({
        originalSaleId: f.sale.id,
        lines: [{ ...selection, qty: 0.5 }],
      }),
    ).rejects.toMatchObject({ message: "wholeQuantityRequired" });
    const other = await f.caller.pos.sales.createDraft({
      registerId: f.register.id,
      lines: [{ productId: f.product.id, qty: 1 }],
    });
    const otherReceipt = await f.caller.pos.sales.get({ saleId: other.id });
    await expect(
      f.caller.pos.returns.preview({
        originalSaleId: f.sale.id,
        lines: [{ customerOrderLineId: otherReceipt!.lines[0].id, qty: 1 }],
      }),
    ).rejects.toMatchObject({ message: "posSaleLineNotFound" });
    await expect(
      f.caller.pos.returns.preview({
        originalSaleId: other.id,
        lines: [{ customerOrderLineId: otherReceipt!.lines[0].id, qty: 1 }],
      }),
    ).rejects.toMatchObject({ message: "posReturnSourceNotCompleted" });
  });

  it("enforces organization and assigned-store access before exposing a quote", async () => {
    const f = await fixture();
    const selection = {
      originalSaleId: f.sale.id,
      lines: [{ customerOrderLineId: f.line.id, qty: 1 }],
    };
    const unassigned = await prisma.user.create({
      data: {
        organizationId: f.org.id,
        email: "preview-unassigned@example.invalid",
        name: "Unassigned",
        role: "CASHIER",
        passwordHash: "unused",
        emailVerifiedAt: new Date(),
      },
    });
    await expect(createTestCaller({ ...unassigned, organizationId: f.org.id }).pos.returns.preview(selection)).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
    const otherOrg = await prisma.organization.create({
      data: { name: "Preview other org", plan: "ENTERPRISE" },
    });
    const foreign = await prisma.user.create({
      data: {
        organizationId: otherOrg.id,
        email: "preview-foreign@example.invalid",
        name: "Foreign",
        role: "CASHIER",
        passwordHash: "unused",
        emailVerifiedAt: new Date(),
      },
    });
    await expect(createTestCaller({ ...foreign, organizationId: otherOrg.id }).pos.returns.preview(selection)).rejects.toMatchObject({
      message: "posSaleNotFound",
    });
  });
});
