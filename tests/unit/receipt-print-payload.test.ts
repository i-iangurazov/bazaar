import { beforeEach, describe, expect, it, vi } from "vitest";

const { prisma, mockAssertUserCanAccessStore } = vi.hoisted(() => ({
  prisma: {
    customerOrder: {
      findFirst: vi.fn(),
    },
    saleReturn: { findFirst: vi.fn() },
  },
  mockAssertUserCanAccessStore: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({ prisma }));
vi.mock("@/server/services/storeAccess", () => ({
  assertUserCanAccessStore: mockAssertUserCanAccessStore,
}));

import { AppError } from "@/server/services/errors";
import { buildReceiptPrintPayload } from "@/server/services/receiptPrintPayload";

const receiptUser = {
  id: "user-1",
  organizationId: "org-1",
  role: "ADMIN",
  isOrgOwner: true,
};

describe("receipt print payload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const input = {
    organizationId: "org-1",
    saleId: "sale-1",
    user: receiptUser,
    locale: "en-US",
    paymentMethodLabels: { CASH: "Cash", CARD: "Card", TRANSFER: "Transfer", OTHER: "Other" },
  };
  const saleFixture = {
    id: "sale-1",
    storeId: "store-1",
    number: "S-1",
    kkmStatus: "SENT",
    kkmReceiptId: "fiscal-1",
    kkmRawJson: null,
    createdAt: new Date(),
    subtotalKgs: 300,
    totalKgs: 270,
    store: { id: "store-1", name: "Store", currencyCode: "KGS" },
    lines: [
      {
        id: "a",
        productId: "p1",
        qty: 2,
        unitPriceKgs: 100,
        lineTotalKgs: 180,
        product: { name: "Product 1", sku: "SKU-1" },
      },
      {
        id: "b",
        productId: "p2",
        qty: 1,
        unitPriceKgs: 100,
        lineTotalKgs: 90,
        product: { name: "Product 2", sku: "SKU-2" },
      },
    ],
    payments: [{ method: "CASH", amountKgs: 270 }],
    fiscalReceipts: [],
    saleReturns: [],
  };
  const returnFixture = {
    id: "r1",
    originalSaleId: "sale-1",
    storeId: "store-1",
    number: "R-1",
    originalSale: { number: "S-1", currencyCode: "KGS" },
    completedAt: new Date(),
    subtotalKgs: 180,
    totalKgs: 180,
    store: { id: "store-1", name: "Store" },
    register: { name: "Front", code: "F1" },
    shiftId: "shift-1",
    completedBy: { name: "Cashier" },
    createdBy: { name: "Other cashier" },
    lines: [
      {
        productId: "p1",
        qty: 2,
        unitPriceKgs: 90,
        lineTotalKgs: 180,
        product: { name: "Product 1", sku: "SKU-1" },
      },
    ],
    payments: [{ method: "CASH", amountKgs: 180, settlementStatus: "ACTUAL" }],
    refundRequests: [],
  };

  it("marks current partial and full returns without replacing original sale totals and payments", async () => {
    const firstReturn = { totalKgs: 180, lines: [{ customerOrderLineId: "a", qty: 2 }] };
    prisma.customerOrder.findFirst.mockResolvedValue({
      ...saleFixture,
      saleReturns: [firstReturn],
    });
    const partial = await buildReceiptPrintPayload(input);
    expect(partial.returnSummary).toEqual({ status: "PARTIAL", totalKgs: 180 });
    expect(partial.totals.totalKgs).toBe(270);
    expect(partial.items).toHaveLength(2);
    expect(partial.totals.payments[0].amountKgs).toBe(270);
    prisma.customerOrder.findFirst.mockResolvedValue({
      ...saleFixture,
      saleReturns: [firstReturn, { totalKgs: 90, lines: [{ customerOrderLineId: "b", qty: 1 }] }],
    });
    expect((await buildReceiptPrintPayload(input)).returnSummary).toEqual({
      status: "FULL",
      totalKgs: 270,
    });
    expect(
      (await buildReceiptPrintPayload({ ...input, variant: "FISCAL" })).returnSummary,
    ).toBeUndefined();
  });

  it("prints only the exact completed return, with no original fiscal identity or other sale lines", async () => {
    prisma.saleReturn.findFirst.mockResolvedValue(returnFixture);
    const first = await buildReceiptPrintPayload({ ...input, returnId: "r1" });
    expect(prisma.customerOrder.findFirst).not.toHaveBeenCalled();
    expect(prisma.saleReturn.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "r1",
          originalSaleId: "sale-1",
          organizationId: "org-1",
          status: "COMPLETED",
          originalSale: { organizationId: "org-1" },
        },
      }),
    );
    expect(mockAssertUserCanAccessStore).toHaveBeenCalledWith(prisma, input.user, "store-1");
    expect(first.returnDocument).toEqual({
      id: "r1",
      originalSaleNumber: "S-1",
      manualRefundRequired: false,
    });
    expect(first.items).toEqual([
      {
        productId: "p1",
        name: "Product 1",
        sku: "SKU-1",
        barcode: null,
        qty: 2,
        unitPriceKgs: 90,
        lineTotalKgs: 180,
      },
    ]);
    expect(first.totals.totalKgs).toBe(180);
    expect(first.fiscal.providerReceiptId).toBeNull();
    expect(first.fiscal.modeStatus).toBe("NOT_SENT");
    prisma.saleReturn.findFirst.mockResolvedValue({
      ...returnFixture,
      id: "r2",
      number: "R-2",
      subtotalKgs: 90,
      totalKgs: 90,
      lines: [
        {
          productId: "p2",
          qty: 1,
          unitPriceKgs: 90,
          lineTotalKgs: 90,
          product: { name: "Product 2", sku: "SKU-2" },
        },
      ],
      payments: [{ method: "TRANSFER", amountKgs: 90, settlementStatus: "PENDING" }],
      refundRequests: [{ status: "OPEN" }],
    });
    const second = await buildReceiptPrintPayload({ ...input, returnId: "r2" });
    expect(second.number).toBe("R-2");
    expect(second.items.map((line) => line.productId)).toEqual(["p2"]);
    expect(second.totals.payments[0].settlementStatus).toBe("PENDING");
    expect(second.returnDocument?.manualRefundRequired).toBe(true);
  });

  it("rejects missing, unrelated, draft and fiscal return documents", async () => {
    prisma.saleReturn.findFirst.mockResolvedValue(null);
    await expect(buildReceiptPrintPayload({ ...input, returnId: "r1" })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      buildReceiptPrintPayload({ ...input, returnId: "r1", variant: "FISCAL" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("includes legal name, INN and address from store data", async () => {
    prisma.customerOrder.findFirst.mockResolvedValue({
      id: "sale-1",
      storeId: "store-1",
      number: "S-000001",
      kkmStatus: "NOT_SENT",
      kkmReceiptId: null,
      kkmRawJson: null,
      createdAt: new Date("2026-02-28T10:00:00.000Z"),
      completedAt: new Date("2026-02-28T10:01:00.000Z"),
      subtotalKgs: 240,
      totalKgs: 240,
      store: {
        id: "store-1",
        name: "Airport Store",
        legalName: "Airport Store LLC",
        inn: "12345678901234",
        address: "Bishkek, Chuy 1",
        phone: "+996700000000",
      },
      register: {
        id: "reg-1",
        name: "Front",
        code: "F1",
      },
      shift: { id: "shift-1" },
      createdBy: { id: "user-1", name: "Cashier" },
      lines: [
        {
          id: "line-1",
          productId: "prod-1",
          qty: 1,
          unitPriceKgs: 240,
          lineTotalKgs: 240,
          product: { id: "prod-1", name: "Сүт", sku: "SKU-1" },
        },
      ],
      payments: [{ id: "p1", method: "CASH", amountKgs: 240 }],
      fiscalReceipts: [],
    });

    const payload = await buildReceiptPrintPayload({
      organizationId: "org-1",
      saleId: "sale-1",
      user: receiptUser,
      locale: "ru-RU",
      variant: "PRECHECK",
      paymentMethodLabels: {
        CASH: "Наличные",
        CARD: "Карта",
        TRANSFER: "Перевод",
        OTHER: "Другое",
      },
    });

    expect(payload.legalName).toBe("Airport Store LLC");
    expect(payload.inn).toBe("12345678901234");
    expect(payload.address).toBe("Bishkek, Chuy 1");
    expect(payload.variant).toBe("PRECHECK");
    expect(payload.storeName).toBe("Airport Store");
    expect(payload.cashierName).toBe("Cashier");
    expect(payload.number).toBe("S-000001");
    expect(payload.items).toEqual([
      {
        productId: "prod-1",
        name: "Сүт",
        sku: "SKU-1",
        barcode: null,
        qty: 1,
        unitPriceKgs: 240,
        lineTotalKgs: 240,
      },
    ]);
    expect(payload.totals.payments).toEqual([
      {
        method: "CASH",
        methodLabel: "Наличные",
        amountKgs: 240,
      },
    ]);
  });

  it("blocks fiscal print when sale is not fiscalized", async () => {
    prisma.customerOrder.findFirst.mockResolvedValue({
      id: "sale-1",
      storeId: "store-1",
      number: "S-000001",
      kkmStatus: "FAILED",
      kkmReceiptId: null,
      kkmRawJson: null,
      createdAt: new Date("2026-02-28T10:00:00.000Z"),
      completedAt: new Date("2026-02-28T10:01:00.000Z"),
      subtotalKgs: 100,
      totalKgs: 100,
      store: {
        id: "store-1",
        name: "Store",
        legalName: null,
        inn: null,
        address: null,
        phone: null,
      },
      register: null,
      shift: null,
      createdBy: null,
      lines: [],
      payments: [],
      fiscalReceipts: [],
    });

    await expect(
      buildReceiptPrintPayload({
        organizationId: "org-1",
        saleId: "sale-1",
        user: receiptUser,
        locale: "ru-RU",
        variant: "FISCAL",
        paymentMethodLabels: {
          CASH: "Cash",
          CARD: "Card",
          TRANSFER: "Transfer",
          OTHER: "Other",
        },
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("uses the saved sale currency snapshot instead of the current store currency", async () => {
    prisma.customerOrder.findFirst.mockResolvedValue({
      id: "sale-usd",
      storeId: "store-1",
      number: "S-USD",
      kkmStatus: "NOT_SENT",
      kkmReceiptId: null,
      kkmRawJson: null,
      currencyCode: "USD",
      currencyRateKgsPerUnit: "89.5",
      createdAt: new Date("2026-02-28T10:00:00.000Z"),
      completedAt: new Date("2026-02-28T10:01:00.000Z"),
      subtotalKgs: 895,
      totalKgs: 895,
      store: {
        id: "store-1",
        name: "Store",
        currencyCode: "KGS",
        currencyRateKgsPerUnit: "1",
        legalName: null,
        inn: null,
        address: null,
        phone: null,
      },
      register: null,
      shift: null,
      createdBy: null,
      lines: [],
      payments: [{ id: "p1", method: "CARD", amountKgs: 895 }],
      fiscalReceipts: [],
    });

    const payload = await buildReceiptPrintPayload({
      organizationId: "org-1",
      saleId: "sale-usd",
      user: receiptUser,
      locale: "en-US",
      variant: "PRECHECK",
      paymentMethodLabels: {
        CASH: "Cash",
        CARD: "Card",
        TRANSFER: "Transfer",
        OTHER: "Other",
      },
    });

    expect(payload.currencyCode).toBe("USD");
    expect(payload.currencyRateKgsPerUnit).toBe(89.5);
  });

  it("falls back to the fiscal receipt snapshot before current store currency", async () => {
    prisma.customerOrder.findFirst.mockResolvedValue({
      id: "sale-legacy",
      storeId: "store-1",
      number: "S-FISCAL-USD",
      kkmStatus: "SENT",
      kkmReceiptId: "provider-1",
      kkmRawJson: null,
      currencyCode: null,
      currencyRateKgsPerUnit: null,
      createdAt: new Date("2026-02-28T10:00:00.000Z"),
      completedAt: new Date("2026-02-28T10:01:00.000Z"),
      subtotalKgs: 895,
      totalKgs: 895,
      store: {
        id: "store-1",
        name: "Store",
        currencyCode: "KGS",
        currencyRateKgsPerUnit: "1",
        legalName: null,
        inn: null,
        address: null,
        phone: null,
      },
      register: null,
      shift: null,
      createdBy: null,
      lines: [],
      payments: [{ id: "p1", method: "CARD", amountKgs: 895 }],
      fiscalReceipts: [
        {
          currencyCode: "USD",
          currencyRateKgsPerUnit: "89.5",
          providerReceiptId: "provider-1",
          fiscalNumber: "100500",
          kkmFactoryNumber: null,
          kkmRegistrationNumber: null,
          fiscalModeStatus: "SENT",
          upfdOrFiscalMemory: null,
          qrPayload: null,
          qr: null,
          fiscalizedAt: new Date("2026-02-28T10:02:00.000Z"),
          sentAt: new Date("2026-02-28T10:02:00.000Z"),
          lastError: null,
        },
      ],
    });

    const payload = await buildReceiptPrintPayload({
      organizationId: "org-1",
      saleId: "sale-legacy",
      user: receiptUser,
      locale: "en-US",
      variant: "PRECHECK",
      paymentMethodLabels: {
        CASH: "Cash",
        CARD: "Card",
        TRANSFER: "Transfer",
        OTHER: "Other",
      },
    });

    expect(payload.currencyCode).toBe("USD");
    expect(payload.currencyRateKgsPerUnit).toBe(89.5);
  });
});
