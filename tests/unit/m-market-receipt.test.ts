import { describe, expect, it } from "vitest";
import { projectMMarketReceipt } from "@/lib/mMarketReceipt";

const id = 42;
const receipt = {
  success: true,
  import_log_id: id,
  import_status_url: `/api/crm/products/import-logs/${id}/`,
};

describe("MMarket receipt projection", () => {
  it("separates warnings, affected products and category groups without exposing provider hints", () => {
    const category_v2 = { id: 100, name: "Краны", internal: "private" };
    const groups = [
      { code: "NO_CATEGORY_V2", products: 78, merchant_category: "Биты", hint: "private" },
      { code: "CHARACTERISTIC_NOT_FOUND", products: 8, category_v2, characteristic: "Модель" },
      { code: "VALUE_NOT_FOUND", products: 3, category_v2, characteristic: "Цвет", value: "Белый" },
    ];
    const result = projectMMarketReceipt(
      {
        ...receipt,
        characteristics: { summary: groups, warnings_count: 89, products_with_warnings: 81 },
      },
      "PROD",
    );
    expect(result).toMatchObject({
      environment: "PROD",
      importLogId: id,
      warningCount: 89,
      productsWithWarnings: 81,
      truncated: false,
      warnings: [
        { code: "NO_CATEGORY_V2", products: 78, merchantCategory: "Биты", categoryId: null },
        {
          code: "CHARACTERISTIC_NOT_FOUND",
          products: 8,
          categoryId: 100,
          categoryName: "Краны",
          characteristic: "Модель",
        },
        {
          code: "VALUE_NOT_FOUND",
          products: 3,
          categoryId: 100,
          characteristic: "Цвет",
          value: "Белый",
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/private|hint|moderation|import_status_url/);
  });

  it("does not mistake missing diagnostics for a clean report", () => {
    expect(projectMMarketReceipt(receipt, "DEV")).toMatchObject({
      warningCount: null,
      productsWithWarnings: null,
      warnings: [],
    });
    expect(
      projectMMarketReceipt(
        {
          ...receipt,
          characteristics: { warnings_count: 0, products_with_warnings: 0, summary: [] },
        },
        "DEV",
      ),
    ).toMatchObject({ warningCount: 0, productsWithWarnings: 0, warnings: [] });
  });

  it("drops untrusted metadata, preserves unknown codes as a generic advisory, flags incomplete groups", () => {
    const summary = [
      {
        code: "private",
        products: 1,
        category_v2: { id: -1, name: "<private>" },
        characteristic: "Token: private",
        value: "https://private",
        merchant_category: "X\u202Eprivate",
      },
    ];
    const result = projectMMarketReceipt(
      {
        ...receipt,
        characteristics: { warnings_count: 5, products_with_warnings: 2, summary },
      },
      "PROD",
    );
    expect(result).toMatchObject({
      truncated: true,
      warnings: [{ code: "OTHER", categoryId: null }],
    });
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("keeps full counts and marks the summary as truncated without adding a fictitious warning", () => {
    const summary = [{ code: "NO_CATEGORY_V2", products: 3 }, { truncated_groups: 2 }];
    const result = projectMMarketReceipt(
      {
        ...receipt,
        characteristics: { warnings_count: 9, products_with_warnings: 6, summary },
      },
      "PROD",
    );
    expect(result).toMatchObject({ warningCount: 9, productsWithWarnings: 6, truncated: true });
    expect(result?.warnings).toHaveLength(1);
  });

  it.each([
    null,
    { success: true },
    { ...receipt, success: false },
    { ...receipt, import_log_id: 0 },
    { ...receipt, import_status_url: "https://untrusted.invalid" },
    {
      ...receipt,
      characteristics: {
        warnings_count: 1,
        products_with_warnings: 1,
        summary: [{ products: -1, code: "OTHER" }],
      },
    },
  ])("rejects invalid or absent receipts", (body) => {
    expect(projectMMarketReceipt(body, "PROD")).toBeNull();
  });
});
