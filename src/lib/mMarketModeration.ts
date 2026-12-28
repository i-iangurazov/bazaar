import Papa from "papaparse";
import { mMarketProviderLabel } from "./mMarketReceipt";

// A local comparison of a seller-provided moderation report only. Never a
// publication entitlement, source of stock or proof of catalog completeness.
export const MMARKET_MODERATION_MAX_BYTES = 1024 * 1024;
export const MMARKET_MODERATION_MAX_ROWS = 10000;
export type MMarketModerationStatus =
  "accepted" | "rejected" | "pending" | "unknown" | "conflict" | "missing" | "extra";
type Row = { sku: string; status: MMarketModerationStatus; reason: string | null };
const accepted = new Set([
  "approved",
  "published",
  "одобрено",
  "одобрен",
  "одобрена",
  "опубликован",
  "опубликовано",
  "прошёл модерацию",
  "прошел модерацию",
  "жактырылды",
  "бекитилди",
  "жарыяланды",
  "модерациядан өттү",
]);
const rejected = new Set([
  "rejected",
  "declined",
  "отклонён",
  "отклонен",
  "отклонено",
  "отклонена",
  "не прошёл модерацию",
  "не прошел модерацию",
  "четке кагылды",
  "кабыл алынган жок",
  "модерациядан өткөн жок",
]);
const pending = new Set([
  "pending",
  "under review",
  "in review",
  "in moderation",
  "на модерации",
  "на проверке",
  "ожидает модерации",
  "текшерүүдө",
  "модерацияда",
  "кароодо",
  "күтүүдө",
]);

export function validMMarketReceiptSku(sku: unknown): sku is string {
  return (
    typeof sku === "string" &&
    !!sku &&
    sku.length <= 200 &&
    sku === sku.trim() &&
    !/[\p{Cc}\p{Cf}\uFFFD]/u.test(sku)
  );
}

function statusOf(raw: string): MMarketModerationStatus {
  const status = raw.trim().toLowerCase().replace(/\s+/gu, " ");
  if (accepted.has(status)) return "accepted";
  if (rejected.has(status)) return "rejected";
  if (pending.has(status)) return "pending";
  return "unknown";
}

export function compareMMarketModerationCsv(text: string, exportedSkus: readonly string[]) {
  const expected = new Set(exportedSkus);
  if (
    !text.length ||
    new TextEncoder().encode(text).length > MMARKET_MODERATION_MAX_BYTES ||
    !expected.size ||
    expected.size > MMARKET_MODERATION_MAX_ROWS ||
    expected.size !== exportedSkus.length ||
    !exportedSkus.every(validMMarketReceiptSku) ||
    text.includes("\uFFFD")
  )
    throw Error("invalid_moderation");

  const { data, errors } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), {
    delimiter: text.split(/\r?\n/, 1)[0]?.includes(";") ? ";" : ",",
    skipEmptyLines: true,
  });
  const [first, ...body] = data;
  const header = first?.map((cell) => cell.trim().toLowerCase());
  if (
    errors.length ||
    !header ||
    !header.includes("sku") ||
    !header.includes("status") ||
    !(header.length === 2 || (header.length === 3 && header.includes("reason"))) ||
    !body.length ||
    body.length > MMARKET_MODERATION_MAX_ROWS
  )
    throw Error("invalid_moderation");
  const skuAt = header.indexOf("sku");
  const statusAt = header.indexOf("status");
  const reasonAt = header.indexOf("reason");
  const bySku = new Map<string, Row>();
  for (const cells of body) {
    const sku = cells[skuAt]?.trim();
    if (cells.length !== header.length || !validMMarketReceiptSku(sku))
      throw Error("invalid_moderation");
    const status = statusOf(cells[statusAt]!);
    const reason = mMarketProviderLabel(cells[reasonAt]);
    const prior = bySku.get(sku);
    if (!prior) bySku.set(sku, { sku, status, reason });
    else if (prior.status !== status || prior.reason !== reason)
      bySku.set(sku, { sku, status: "conflict", reason: null });
  }

  const rows: Row[] = exportedSkus.map(
    (sku) => bySku.get(sku) ?? { sku, status: "missing", reason: null },
  );
  for (const sku of bySku.keys())
    if (!expected.has(sku)) rows.push({ sku, status: "extra", reason: null });
  const counts: Record<MMarketModerationStatus, number> = {
    accepted: 0,
    rejected: 0,
    pending: 0,
    unknown: 0,
    conflict: 0,
    missing: 0,
    extra: 0,
  };
  for (const { status } of rows) counts[status]++;
  return { counts, rows };
}
