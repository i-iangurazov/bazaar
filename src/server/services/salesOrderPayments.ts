import { Prisma, type PosPaymentMethod, SalePaymentSettlement } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { AppError } from "./errors";
import { assertUserCanAccessStore, type StoreAccessUser } from "./storeAccess";
import { withIdempotency } from "./idempotency";
import { lockLoyaltyOrder, confirmLoyaltyForOrder, reverseLoyaltyForReturn } from "./loyalty/apply";
import { writeAuditLog } from "./audit";
import { eventBus } from "@/server/events/eventBus";
import { toJson } from "./json";
import { getAppendUnpaidSaleBlocker, unpaidSaleAmendmentSelect } from "./salesOrders";

export async function getOrderPaymentInfo(user: StoreAccessUser, customerOrderId: string) {
  const order = await prisma.customerOrder.findFirst({
    where: { id: customerOrderId, organizationId: user.organizationId, isPosSale: false },
    select: {
      ...unpaidSaleAmendmentSelect,
      lines: { select: {
        id: true,
        productId: true,
        variantKey: true,
        qty: true,
        lineTotalKgs: true,
        product: { select: { name: true } },
        variant: { select: { name: true } },
        saleReturnLines: {
          where: { saleReturn: { status: "COMPLETED" } },
          select: { qty: true, lineTotalKgs: true },
        },
      } },
    },
  });
  if (!order) throw new AppError("salesOrderNotFound", "NOT_FOUND", 404);
  await assertUserCanAccessStore(prisma, user, order.storeId);
  const [payments, shifts, canAppendUnpaidLine] = await Promise.all([
    prisma.salePayment.groupBy({
      by: ["settlementStatus", "method"],
      where: {
        customerOrderId,
        isRefund: false,
        settlementStatus: { in: [SalePaymentSettlement.ACTUAL, SalePaymentSettlement.OFFSET] },
      },
      _sum: { amountKgs: true },
      _count: { _all: true },
      orderBy: { method: "asc" },
    }),
    prisma.registerShift.findMany({ where: { organizationId: user.organizationId, storeId: order.storeId, status: "OPEN", register: { isActive: true } }, select: { id: true, register: { select: { name: true } } }, orderBy: { openedAt: "desc" } }),
    user.role === "ADMIN" || user.role === "MANAGER"
      ? getAppendUnpaidSaleBlocker(prisma, order, new Date()).then((blocker) => blocker === null)
      : false,
  ]);
  const paid = payments.reduce(
    (sum, row) => sum.plus(row._sum.amountKgs ?? new Prisma.Decimal(0)),
    new Prisma.Decimal(0),
  );
  const actualPaymentGroups = payments.filter((row) => row.settlementStatus === SalePaymentSettlement.ACTUAL);
  const actualPaid = actualPaymentGroups
    .reduce((sum, row) => sum.plus(row._sum.amountKgs ?? new Prisma.Decimal(0)), new Prisma.Decimal(0));
  const actualPayments = actualPaymentGroups.flatMap(({ method, _sum }) =>
    _sum.amountKgs?.gt(0) ? [{ method, amountKgs: _sum.amountKgs.toNumber() }] : [],
  );
  const offset = payments
    .filter((row) => row.settlementStatus === SalePaymentSettlement.OFFSET)
    .reduce((sum, row) => sum.plus(row._sum.amountKgs ?? new Prisma.Decimal(0)), new Prisma.Decimal(0));
  const evidenceCount = payments.reduce((sum, row) => sum + row._count._all, 0);
  return {
    canAppendUnpaidLine,
    canReturn: order.status === "COMPLETED" && paid.gte(order.totalKgs),
    returnLines: order.lines.map((line) => ({
      id: line.id,
      name: [line.product.name, line.variant?.name].filter(Boolean).join(" · "),
      qty: line.qty,
      lineTotalKgs: Number(line.lineTotalKgs),
      returnedQty: line.saleReturnLines.reduce((sum, row) => sum + row.qty, 0),
      refundedKgs: line.saleReturnLines.reduce((sum, row) => sum + Number(row.lineTotalKgs), 0),
    })),
    paidKgs: paid.toNumber(),
    actualPaidKgs: actualPaid.toNumber(),
    actualPayments,
    offsetKgs: offset.toNumber(),
    hasEvidence: evidenceCount > 0,
    remainingKgs: Prisma.Decimal.max(0, order.totalKgs.minus(paid)).toNumber(),
    canPay: order.status === "COMPLETED",
    shifts: shifts.map((shift) => ({ id: shift.id, name: shift.register.name })),
  };
}

type OrderPaymentPart = { method: PosPaymentMethod; amountKgs: number };
type RecordOrderPaymentInput = {
  user: StoreAccessUser;
  customerOrderId: string;
  shiftId: string;
  idempotencyKey: string;
  requestId: string;
} & (
  | (OrderPaymentPart & { payments?: never })
  | { payments: OrderPaymentPart[]; method?: never; amountKgs?: never }
);

/** Staff records money actually received into an existing open shift. No stock rewrite. */
export async function recordOrderPayment(input: RecordOrderPaymentInput) {
  const scope = { customerOrderId: input.customerOrderId, shiftId: input.shiftId };
  const paymentDrafts = input.payments === undefined
    ? [{ method: input.method, amountKgs: input.amountKgs }]
    : input.payments
      .map(({ method, amountKgs }) => ({ method, amountKgs }))
      .sort((left, right) => left.method.localeCompare(right.method));

  // Keep the existing fingerprint for retries of previously recorded single payments.
  const request = input.payments === undefined
    ? { ...scope, amountKgs: input.amountKgs, method: input.method }
    : { ...scope, payments: paymentDrafts };

  const result = await prisma.$transaction(async (tx) => {
    const { result } = await withIdempotency(tx, {
      key: input.idempotencyKey,
      route: "salesOrders.recordPayment",
      userId: input.user.id,
      request,
    }, async () => {
      await tx.$queryRaw`SELECT id FROM "RegisterShift" WHERE id = ${input.shiftId} FOR UPDATE`;
      await lockLoyaltyOrder(tx, input.customerOrderId);
      const order = await tx.customerOrder.findFirst({ where: { id: input.customerOrderId, organizationId: input.user.organizationId, isPosSale: false, status: "COMPLETED" } });
      if (!order) throw new AppError("salesOrderNotFound", "NOT_FOUND", 404);
      await assertUserCanAccessStore(tx, input.user, order.storeId);
      const shift = await tx.registerShift.findFirst({ where: { id: input.shiftId, organizationId: input.user.organizationId, storeId: order.storeId, status: "OPEN", register: { isActive: true } }, include: { store: true } });
      if (!shift) throw new AppError("posShiftNotOpen", "CONFLICT", 409);
      const paid = await tx.salePayment.aggregate({ where: { customerOrderId: order.id, isRefund: false, settlementStatus: { in: [SalePaymentSettlement.ACTUAL, SalePaymentSettlement.OFFSET] } }, _sum: { amountKgs: true } });
      if (input.payments !== undefined && paymentDrafts.length !== 2) {
        throw new AppError("invalidInput", "BAD_REQUEST", 400);
      }
      if (new Set(paymentDrafts.map(({ method }) => method)).size !== paymentDrafts.length) {
        throw new AppError("posPaymentDuplicateMethod", "CONFLICT", 409);
      }
      const payments = paymentDrafts.map(({ method, amountKgs }) => ({
        method,
        amountKgs: new Prisma.Decimal(amountKgs),
      }));
      if (payments.some(({ amountKgs }) => !amountKgs.isFinite() || !amountKgs.gt(0) || amountKgs.decimalPlaces() > 2)) {
        throw new AppError("posPaymentTotalMismatch", "CONFLICT", 409);
      }
      const amount = payments.reduce((total, payment) => total.plus(payment.amountKgs), new Prisma.Decimal(0));
      const paidTotal = (paid._sum.amountKgs ?? new Prisma.Decimal(0)).plus(amount);
      if (paidTotal.gt(order.totalKgs)) {
        const error = input.payments === undefined ? "posPaymentTotalMismatch" : "salesOrderPaymentAboveBalance";
        throw new AppError(error, "CONFLICT", 409);
      }

      await tx.salePayment.createMany({
        data: payments.map((payment) => ({
          ...payment,
          organizationId: input.user.organizationId,
          storeId: order.storeId,
          shiftId: shift.id,
          customerOrderId: order.id,
          createdById: input.user.id,
          currencyCode: order.currencyCode ?? shift.currencyCode ?? shift.store.currencyCode,
          currencyRateKgsPerUnit:
            order.currencyRateKgsPerUnit ?? shift.currencyRateKgsPerUnit ?? shift.store.currencyRateKgsPerUnit,
        })),
      });
      await confirmLoyaltyForOrder(tx, { organizationId: input.user.organizationId, customerOrderId: order.id, paidInFull: paidTotal.gte(order.totalKgs), actorId: input.user.id });
      if (paidTotal.gte(order.totalKgs)) {
        const latestReturn = await tx.saleReturn.findFirst({ where: { originalSaleId: order.id, status: "COMPLETED" }, orderBy: { completedAt: "desc" }, select: { id: true } });
        if (latestReturn) await reverseLoyaltyForReturn(tx, { organizationId: input.user.organizationId, customerOrderId: order.id, saleReturnId: latestReturn.id });
      }
      await writeAuditLog(tx, {
        organizationId: input.user.organizationId,
        actorId: input.user.id,
        action: "SALES_ORDER_PAYMENT",
        entity: "CustomerOrder",
        entityId: order.id,
        before: toJson({ paidKgs: paid._sum.amountKgs ?? 0 }),
        after: toJson({
          paidKgs: paidTotal,
          amountKgs: amount,
          ...(input.payments === undefined ? { method: input.method } : { payments }),
          shiftId: shift.id,
        }),
        requestId: input.requestId,
      });
      return { storeId: order.storeId, registerId: shift.registerId, shiftId: shift.id, id: order.id, paidKgs: paidTotal.toNumber(), remainingKgs: order.totalKgs.minus(paidTotal).toNumber() };
    });
    return result;
  });
  eventBus.publish({ type: "shift.updated", payload: { storeId: result.storeId, registerId: result.registerId, shiftId: result.shiftId } });
  return result;
}
