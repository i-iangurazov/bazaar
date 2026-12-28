import type { MMarketEnvironment } from "@prisma/client";

export type MMarketImportWarning = {
  code: "NO_CATEGORY_V2" | "CHARACTERISTIC_NOT_FOUND" | "VALUE_NOT_FOUND" | "OTHER";
  products: number;
  merchantCategory: string | null;
  categoryId: number | null;
  categoryName: string | null;
  characteristic: string | null;
  value: string | null;
};

export type MMarketImportReceipt = {
  environment: MMarketEnvironment;
  importLogId: number;
  warningCount: number | null;
  productsWithWarnings: number | null;
  warnings: MMarketImportWarning[];
  truncated: boolean;
};

export const receiptCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// Historic receipts are external input. Project only category/attribute labels,
// never hint text, links, raw provider codes, embedded credentials or markup.
export function mMarketProviderLabel(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string" || value.length > 250) return null;
  const text = value.trim();
  if (
    !text ||
    /[<>\p{Cc}\p{Cf}]|:\/\/|\[redacted\]|\b(?:bearer|token|authorization|api[_ -]?key|password|secret)\b|[a-z0-9_-]{32,}/iu.test(
      text,
    )
  )
    return null;
  return text;
}

function projectWarning(value: unknown): MMarketImportWarning | null {
  const row = record(value);
  const products = receiptCount(row?.products);
  if (!row || typeof row.code !== "string" || products === null) return null;
  const category = record(row.category_v2);
  const code = row.code;
  return {
    code:
      code === "NO_CATEGORY_V2" || code === "VALUE_NOT_FOUND" || code === "CHARACTERISTIC_NOT_FOUND"
        ? code
        : "OTHER",
    products,
    merchantCategory: mMarketProviderLabel(row.merchant_category),
    categoryId: receiptCount(category?.id) || null,
    categoryName: mMarketProviderLabel(category?.name),
    characteristic: mMarketProviderLabel(row.characteristic),
    value: mMarketProviderLabel(row.value),
  };
}

// An accepted import is evidence of submission only. Totals are independent:
// one product can trigger several warnings in the same or different groups.
export function projectMMarketReceipt(
  value: unknown,
  environment: MMarketEnvironment,
): MMarketImportReceipt | null {
  const body = record(value);
  const id = receiptCount(body?.import_log_id);
  if (
    !body ||
    !id ||
    body.success !== true ||
    body.import_status_url !== `/api/crm/products/import-logs/${id}/`
  )
    return null;
  const diagnostics = record(body.characteristics);
  const warningCount = receiptCount(diagnostics?.warnings_count);
  const productsWithWarnings = receiptCount(diagnostics?.products_with_warnings);
  const summary = diagnostics?.summary;
  const warnings: MMarketImportWarning[] = [];
  if (body.characteristics !== undefined) {
    if (warningCount === null || productsWithWarnings === null || !Array.isArray(summary))
      return null;
    for (const group of summary) {
      const warning = projectWarning(group);
      if (!warning) return null;
      warnings.push(warning);
    }
  }
  return {
    environment,
    importLogId: id,
    warningCount,
    productsWithWarnings,
    warnings,
    truncated:
      warningCount !== null &&
      warnings.reduce((total, warning) => total + warning.products, 0) < warningCount,
  };
}
