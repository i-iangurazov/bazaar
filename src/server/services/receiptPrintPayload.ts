import type { PosPaymentMethod } from "@prisma/client";

import type { ReceiptPrintJob, ReceiptPrintVariant } from "@/server/printing/types";
import { currencySourceWithFallback, resolveCurrency } from "@/lib/currencyDisplay";
import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { extractFiscalMetadata } from "@/server/services/fiscalReceiptMetadata";
import { assertUserCanAccessStore, type StoreAccessUser } from "@/server/services/storeAccess";

const toMoney = (value: { toNumber?: () => number } | number | null | undefined) => {
  if (typeof value === "number") {
    return value;
  }
  if (
    value &&
    typeof value === "object" &&
    "toNumber" in value &&
    typeof value.toNumber === "function"
  ) {
    return value.toNumber();
  }
  return 0;
};

export const buildReceiptPrintPayload = async (input: {
  organizationId: string;
  saleId: string;
  user: StoreAccessUser;
  locale: string;
  paymentMethodLabels: Record<PosPaymentMethod, string>;
  variant?: ReceiptPrintVariant;
  returnId?: string;
}): Promise<ReceiptPrintJob> => {
  if (input.returnId) {
    return buildReturnReceiptPrintPayload({ ...input, returnId: input.returnId });
  }
  const sale = await prisma.customerOrder.findFirst({
    where: {
      id: input.saleId,
      organizationId: input.organizationId,
      isPosSale: true,
    },
    include: {
      store: {
        select: {
          id: true,
          name: true,
          currencyCode: true,
          currencyRateKgsPerUnit: true,
          legalName: true,
          inn: true,
          address: true,
          phone: true,
        },
      },
      register: {
        select: {
          id: true,
          name: true,
          code: true,
        },
      },
      shift: {
        select: {
          id: true,
        },
      },
      createdBy: {
        select: {
          id: true,
          name: true,
        },
      },
      lines: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
              sku: true,
              barcodes: {
                select: { value: true },
                take: 1,
              },
            },
          },
        },
        orderBy: { id: "asc" },
      },
      saleReturns: {
        where: { status: "COMPLETED" },
        select: {
          totalKgs: true,
          lines: { select: { customerOrderLineId: true, qty: true } },
        },
      },
      payments: {
        where: { isRefund: false },
        orderBy: { createdAt: "asc" },
      },
      fiscalReceipts: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          currencyCode: true,
          currencyRateKgsPerUnit: true,
          providerReceiptId: true,
          fiscalNumber: true,
          kkmFactoryNumber: true,
          kkmRegistrationNumber: true,
          fiscalModeStatus: true,
          upfdOrFiscalMemory: true,
          qrPayload: true,
          qr: true,
          fiscalizedAt: true,
          sentAt: true,
          lastError: true,
        },
      },
    },
  });

  if (!sale) {
    throw new AppError("posSaleNotFound", "NOT_FOUND", 404);
  }
  await assertUserCanAccessStore(prisma, input.user, sale.storeId);

  const fiscalReceipt = sale.fiscalReceipts[0] ?? null;
  const rawFiscal = extractFiscalMetadata(sale.kkmRawJson);
  const modeStatus = fiscalReceipt?.fiscalModeStatus ?? sale.kkmStatus;
  const variant: ReceiptPrintVariant = input.variant ?? "PRECHECK";

  if (variant === "FISCAL" && modeStatus !== "SENT") {
    throw new AppError("posFiscalReceiptUnavailable", "CONFLICT", 409);
  }

  const fiscalizedAt = fiscalReceipt?.fiscalizedAt ?? fiscalReceipt?.sentAt ?? null;
  const qrPayload = fiscalReceipt?.qrPayload ?? fiscalReceipt?.qr ?? rawFiscal.qrPayload ?? null;
  const receiptCurrency = resolveCurrency(
    currencySourceWithFallback(sale, currencySourceWithFallback(fiscalReceipt, sale.store)),
  );

  // Reprints keep the original sale amount and tender. The separate return
  // summary describes completed stock returns without changing the sale.
  const completedReturns = sale.saleReturns ?? [];
  const returnedByLine = new Map<string, number>();
  for (const returned of completedReturns) {
    for (const line of returned.lines) {
      returnedByLine.set(
        line.customerOrderLineId,
        (returnedByLine.get(line.customerOrderLineId) ?? 0) + line.qty,
      );
    }
  }
  const fullReturn =
    sale.lines.length > 0 &&
    sale.lines.every((line) => (returnedByLine.get(line.id) ?? 0) >= line.qty - 0.000001);

  return {
    saleId: sale.id,
    storeId: sale.storeId,
    locale: input.locale,
    variant,
    number: sale.number,
    ...(variant === "PRECHECK" && completedReturns.length
      ? {
          returnSummary: {
            status: fullReturn ? "FULL" : "PARTIAL",
            totalKgs: completedReturns.reduce(
              (sum, returned) => sum + toMoney(returned.totalKgs),
              0,
            ),
          },
        }
      : {}),
    createdAt: sale.completedAt ?? sale.createdAt,
    storeName: sale.store.name,
    currencyCode: receiptCurrency.currencyCode,
    currencyRateKgsPerUnit: receiptCurrency.currencyRateKgsPerUnit,
    legalName: sale.store.legalName ?? null,
    inn: sale.store.inn ?? null,
    address: sale.store.address ?? null,
    phone: sale.store.phone ?? null,
    registerName: sale.register ? `${sale.register.name} (${sale.register.code})` : null,
    cashierName: sale.createdBy?.name ?? null,
    shiftLabel: sale.shift?.id ?? null,
    items: sale.lines.map((line) => ({
      productId: line.productId,
      name: line.product.name,
      sku: line.product.sku,
      barcode: line.product.barcodes?.[0]?.value ?? null,
      qty: line.qty,
      unitPriceKgs: toMoney(line.unitPriceKgs),
      lineTotalKgs: toMoney(line.lineTotalKgs),
    })),
    totals: {
      subtotalKgs: toMoney(sale.subtotalKgs),
      totalKgs: toMoney(sale.totalKgs),
      payments: sale.payments.map((payment) => ({
        method: payment.method,
        methodLabel: input.paymentMethodLabels[payment.method],
        amountKgs: toMoney(payment.amountKgs),
      })),
    },
    fiscal: {
      modeStatus,
      providerReceiptId: fiscalReceipt?.providerReceiptId ?? sale.kkmReceiptId ?? null,
      fiscalNumber: fiscalReceipt?.fiscalNumber ?? null,
      kkmFactoryNumber: fiscalReceipt?.kkmFactoryNumber ?? rawFiscal.kkmFactoryNumber ?? null,
      kkmRegistrationNumber:
        fiscalReceipt?.kkmRegistrationNumber ?? rawFiscal.kkmRegistrationNumber ?? null,
      upfdOrFiscalMemory: fiscalReceipt?.upfdOrFiscalMemory ?? rawFiscal.upfdOrFiscalMemory ?? null,
      qrPayload,
      fiscalizedAt,
      lastError: fiscalReceipt?.lastError ?? null,
    },
  };
};

async function buildReturnReceiptPrintPayload(input: {
  organizationId: string;
  saleId: string;
  returnId: string;
  user: StoreAccessUser;
  locale: string;
  paymentMethodLabels: Record<PosPaymentMethod, string>;
  variant?: ReceiptPrintVariant;
}): Promise<ReceiptPrintJob> {
  // A return document is an internal, non-fiscal receipt. It must never
  // inherit fiscal identifiers from the original sale.
  if (input.variant === "FISCAL") {
    throw new AppError("posFiscalReceiptUnavailable", "CONFLICT", 409);
  }
  const returned = await prisma.saleReturn.findFirst({
    where: {
      id: input.returnId,
      originalSaleId: input.saleId,
      organizationId: input.organizationId,
      status: "COMPLETED",
      originalSale: { organizationId: input.organizationId },
    },
    include: {
      originalSale: {
        select: { number: true, currencyCode: true, currencyRateKgsPerUnit: true },
      },
      store: {
        select: {
          id: true,
          name: true,
          currencyCode: true,
          currencyRateKgsPerUnit: true,
          legalName: true,
          inn: true,
          address: true,
          phone: true,
        },
      },
      register: { select: { name: true, code: true } },
      completedBy: { select: { name: true } },
      createdBy: { select: { name: true } },
      lines: {
        include: {
          product: {
            select: { name: true, sku: true, barcodes: { select: { value: true }, take: 1 } },
          },
          variant: { select: { name: true, sku: true } },
        },
        orderBy: { id: "asc" },
      },
      payments: {
        where: { isRefund: true, settlementStatus: { not: "VOID" } },
        orderBy: { createdAt: "asc" },
      },
      refundRequests: { select: { status: true } },
    },
  });
  if (!returned) {
    throw new AppError("posReturnNotFound", "NOT_FOUND", 404);
  }
  await assertUserCanAccessStore(prisma, input.user, returned.storeId);

  const currency = resolveCurrency(
    currencySourceWithFallback(
      returned,
      currencySourceWithFallback(returned.originalSale, returned.store),
    ),
  );
  return {
    saleId: returned.originalSaleId,
    storeId: returned.storeId,
    locale: input.locale,
    variant: "PRECHECK",
    number: returned.number,
    returnDocument: {
      id: returned.id,
      originalSaleNumber: returned.originalSale.number,
      manualRefundRequired: returned.refundRequests.some(({ status }) => status !== "RESOLVED"),
    },
    createdAt: returned.completedAt ?? returned.createdAt,
    storeName: returned.store.name,
    currencyCode: currency.currencyCode,
    currencyRateKgsPerUnit: currency.currencyRateKgsPerUnit,
    legalName: returned.store.legalName ?? null,
    inn: returned.store.inn ?? null,
    address: returned.store.address ?? null,
    phone: returned.store.phone ?? null,
    registerName: `${returned.register.name} (${returned.register.code})`,
    cashierName: returned.completedBy?.name ?? returned.createdBy?.name ?? null,
    shiftLabel: returned.shiftId,
    items: returned.lines.map((line) => ({
      productId: line.productId,
      name: [line.product.name, line.variant?.name].filter(Boolean).join(" · "),
      sku: line.variant?.sku ?? line.product.sku,
      barcode: line.product.barcodes?.[0]?.value ?? null,
      qty: line.qty,
      unitPriceKgs: toMoney(line.unitPriceKgs),
      lineTotalKgs: toMoney(line.lineTotalKgs),
    })),
    totals: {
      subtotalKgs: toMoney(returned.subtotalKgs),
      totalKgs: toMoney(returned.totalKgs),
      payments: returned.payments.flatMap((payment) => {
        const settlementStatus = payment.settlementStatus;
        if (settlementStatus === "VOID") return [];
        return [
          {
            method: payment.method,
            methodLabel: input.paymentMethodLabels[payment.method],
            amountKgs: toMoney(payment.amountKgs),
            settlementStatus,
          },
        ];
      }),
    },
    fiscal: {
      modeStatus: "NOT_SENT",
      providerReceiptId: null,
      fiscalNumber: null,
      kkmFactoryNumber: null,
      kkmRegistrationNumber: null,
      upfdOrFiscalMemory: null,
      qrPayload: null,
      fiscalizedAt: null,
      lastError: null,
    },
  };
}
