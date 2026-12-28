import { MMarketCsvError, readMMarketCsv } from "./mMarketCsv";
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
  "опубликована",
  "опубликованы",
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
  "отклонены",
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
    !expected.size ||
    expected.size > MMARKET_MODERATION_MAX_ROWS ||
    expected.size !== exportedSkus.length ||
    !exportedSkus.every(validMMarketReceiptSku)
  )
    throw Error("invalid_moderation");

  const { rows: body, index } = readMMarketCsv(
    text,
    "invalid_moderation",
    MMARKET_MODERATION_MAX_BYTES,
    MMARKET_MODERATION_MAX_ROWS,
  );
  const skuAt = index.get("sku")!;
  const statusAt = index.get("status")!;
  const reasonAt = index.get("reason");
  const bySku = new Map<string, Row>();
  for (const [i, cells] of body.entries()) {
    const sku = cells[skuAt].trim();
    if (!validMMarketReceiptSku(sku)) throw new MMarketCsvError("invalid_moderation", "row", i + 1);
    const status = statusOf(cells[statusAt]);
    const reason = reasonAt === undefined ? null : mMarketProviderLabel(cells[reasonAt]);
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
