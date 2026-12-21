import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetServerAuthToken, mockAssertUserCanAccessStore, prisma } = vi.hoisted(() => ({
  mockGetServerAuthToken: vi.fn(),
  mockAssertUserCanAccessStore: vi.fn(),
  prisma: {
    customerOrder: {
      findFirst: vi.fn(),
    },
    saleReturn: { findFirst: vi.fn() },
    storePrinterSettings: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/server/auth/token", () => ({
  getServerAuthToken: () => mockGetServerAuthToken(),
}));
vi.mock("@/server/db/prisma", () => ({ prisma }));
vi.mock("@/server/services/storeAccess", () => ({
  assertUserCanAccessStore: mockAssertUserCanAccessStore,
}));
vi.mock("next/headers", () => ({
  cookies: () => ({
    get: () => ({ value: "ru" }),
  }),
}));

import { GET as posReceiptPdfGet } from "../../src/app/api/pos/receipts/[id]/pdf/route";

const saleFixture = {
  id: "sale-1",
  storeId: "store-1",
  number: "S-000001",
  kkmStatus: "SENT",
  kkmReceiptId: "provider-1",
  kkmRawJson: {
    qr: "https://example.test/qr",
  },
  createdAt: new Date("2026-02-20T10:00:00.000Z"),
  completedAt: new Date("2026-02-20T10:05:00.000Z"),
  subtotalKgs: 24,
  totalKgs: 24,
  store: {
    id: "store-1",
    name: "Тестовый магазин",
    currencyCode: "KGS",
    currencyRateKgsPerUnit: "1",
    legalName: "Тестовый магазин ОсОО",
    inn: "12345678901234",
    address: "Бишкек",
    phone: "+996700000000",
  },
  register: {
    id: "reg-1",
    name: "Основная",
    code: "R1",
  },
  shift: {
    id: "shift-1",
  },
  createdBy: {
    id: "user-1",
    name: "Кассир",
  },
  lines: [
    {
      id: "line-1",
      productId: "prod-1",
      qty: 2,
      unitPriceKgs: 12,
      lineTotalKgs: 24,
      product: {
        id: "prod-1",
        name: "Молоко 3.2%",
        sku: "SKU-1",
        barcodes: [],
      },
    },
  ],
  payments: [
    {
      id: "payment-1",
      method: "CASH",
      amountKgs: 24,
    },
  ],
  fiscalReceipts: [
    {
      providerReceiptId: "provider-1",
      fiscalNumber: "100500",
      kkmFactoryNumber: "KKM-1",
      kkmRegistrationNumber: "REG-1",
      fiscalModeStatus: "SENT",
      upfdOrFiscalMemory: "UPFD-1",
      qrPayload: "https://example.test/qr",
      qr: null,
      fiscalizedAt: new Date("2026-02-20T10:06:00.000Z"),
      sentAt: new Date("2026-02-20T10:06:00.000Z"),
      lastError: null,
    },
  ],
};

describe("pos receipt pdf route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerAuthToken.mockResolvedValue({
      sub: "user-1",
      organizationId: "org-1",
      role: "ADMIN",
      isOrgOwner: true,
    });
    prisma.customerOrder.findFirst.mockResolvedValue(saleFixture);
    prisma.storePrinterSettings.findUnique.mockResolvedValue(null);
  });

  it("returns application/pdf", async () => {
    const response = await posReceiptPdfGet(new Request("http://localhost"), {
      params: Promise.resolve({ id: "sale-1" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    const pdf = Buffer.from(await response.arrayBuffer());
    expect(pdf.length).toBeGreaterThan(500);
  });

  it("uses 58mm width and content-based page height", async () => {
    const response = await posReceiptPdfGet(new Request("http://localhost"), {
      params: Promise.resolve({ id: "sale-1" }),
    });

    const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
    const mediaBoxMatch = pdf.match(/\/MediaBox\s*\[\s*0\s+0\s+([0-9.]+)\s+([0-9.]+)\s*\]/);
    expect(mediaBoxMatch).toBeTruthy();

    const widthPoints = Number(mediaBoxMatch?.[1] ?? "0");
    const heightPoints = Number(mediaBoxMatch?.[2] ?? "0");

    expect(widthPoints).toBeGreaterThan(160);
    expect(widthPoints).toBeLessThan(170);
    expect(heightPoints).toBeGreaterThan(120);
    expect(heightPoints).toBeLessThan(900);
  });

  it("serves an exact return document as PDF and rejects fiscal return URLs", async () => {
    prisma.saleReturn.findFirst.mockResolvedValue({
      ...saleFixture,
      id: "return-1",
      originalSaleId: "sale-1",
      originalSale: { number: "S-000001" },
      number: "R-000001",
      completedBy: { name: "Cashier" },
      shiftId: "shift-1",
      refundRequests: [],
      lines: [{ ...saleFixture.lines[0], qty: 1, lineTotalKgs: 12 }],
      subtotalKgs: 12,
      totalKgs: 12,
      payments: [{ method: "CASH", amountKgs: 12, settlementStatus: "ACTUAL" }],
    });
    const response = await posReceiptPdfGet(new Request("http://localhost?returnId=return-1"), {
      params: Promise.resolve({ id: "sale-1" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("pos-return-R-000001.pdf");
    expect(prisma.customerOrder.findFirst).not.toHaveBeenCalled();
    const fiscal = await posReceiptPdfGet(
      new Request("http://localhost?returnId=return-1&kind=fiscal"),
      { params: Promise.resolve({ id: "sale-1" }) },
    );
    expect(fiscal.status).toBe(400);
  });

  it("returns conflict when fiscal receipt is requested but unavailable", async () => {
    prisma.customerOrder.findFirst.mockResolvedValue({
      ...saleFixture,
      kkmStatus: "FAILED",
      fiscalReceipts: [],
    });

    const response = await posReceiptPdfGet(new Request("http://localhost?kind=fiscal"), {
      params: Promise.resolve({ id: "sale-1" }),
    });

    expect(response.status).toBe(409);
  });
});
