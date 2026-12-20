import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  fingerprintMMarketPlan,
  mMarketPayloadBytes,
} from "@/server/services/mMarketExportFootprint";
import type { MMarketPayload } from "@/server/services/mMarket";

const payload: MMarketPayload = {
  products: [
    {
      sku: "0001",
      name: "Насос «Суу» 25 мм",
      price: 2300.25,
      category: "Насосы",
      description: 'Чыныгы маалымат.\nОписание с кавычками и "символами".',
      images: ["https://example.invalid/photo.jpg"],
      stock: [
        { branch_id: "001", quantity: 7 },
        { branch_id: "002", quantity: 0 },
      ],
      specs: { Тип: "Насос", Цвет: "Ак", Производители: "QA", Модель: "1" },
    },
  ],
};

describe("MMarket streamed import footprint", () => {
  it("measures the exact UTF-8 bytes of the unchanged whole payload", () => {
    for (const body of [
      { products: [] },
      payload,
      { products: [...payload.products, ...payload.products] },
    ]) {
      expect(mMarketPayloadBytes(body)).toBe(Buffer.byteLength(JSON.stringify(body), "utf8"));
    }
  });

  it("preserves the previous approval fingerprint byte for byte", () => {
    const input = {
      organizationId: "org",
      environment: "DEV",
      token: null,
      storeId: "store",
      report: {
        rows: [{ sku: "0001", updatedAt: new Date("2026-12-20T09:00:00Z") }],
        unavailableSelections: [],
        optional: undefined,
        duplicate: false,
      },
      proof: ["2026-12-20T09:01:00Z", "file-hash", 2],
      receiptId: null,
      history: ['["sku","01",null]'],
      identities: [{ productId: "p", sku: "0001", branchId: "001" }],
      payload,
    };
    const previous = createHash("sha256")
      .update(
        JSON.stringify([
          input.organizationId,
          input.environment,
          input.token,
          input.storeId,
          input.report,
          input.proof,
          input.receiptId,
          input.history,
          input.identities,
          input.payload,
        ]),
      )
      .digest("hex");
    expect(fingerprintMMarketPlan(input)).toBe(previous);
    expect(fingerprintMMarketPlan({ ...input, payload: { products: [] } })).not.toBe(previous);
  });
});
