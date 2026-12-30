import { MMarketCsvError, readMMarketCsv } from "./mMarketCsv";
import { mMarketProviderLabel } from "./mMarketReceipt";

// A local comparison of a seller-provided moderation report only. Never a
// publication entitlement, source of stock or proof of catalog completeness.
export const MMARKET_MODERATION_MAX_BYTES = 1024 * 1024;
export const MMARKET_MODERATION_MAX_ROWS = 10000;
export type MMarketModerationStatus =
  "accepted" | "rejected" | "pending" | "unknown" | "conflict" | "missing" | "extra" | "inactive";
type Row = {
  category?: string;
  sku: string;
  status: MMarketModerationStatus;
  reason: string | null;
};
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
  "отклонено модератором",
  "не прошел",
  "не прошёл",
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
  if (
    [
      "деактивирован модератором",
      "деактивирован",
      "деактивирована",
      "деактивирован вами",
      "deactivated",
      "deactivated_by_moderator",
      "inactive",
      "активдүү эмес",
    ].includes(status)
  )
    return "inactive";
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
  const categoryAt = index.get("category");
  const reasonAt = index.get("reason");
  const bySku = new Map<string, Row>();
  for (const [i, cells] of body.entries()) {
    const sku = cells[skuAt].trim();
    if (!validMMarketReceiptSku(sku)) throw new MMarketCsvError("invalid_moderation", "row", i + 1);
    const status = statusOf(cells[statusAt]);
    const reason = reasonAt === undefined ? null : mMarketProviderLabel(cells[reasonAt]);
    const category = categoryAt === undefined ? null : mMarketProviderLabel(cells[categoryAt]);
    const prior = bySku.get(sku);
    if (!prior) bySku.set(sku, { sku, status, reason, ...(category ? { category } : {}) });
    else if (
      prior.status !== status ||
      prior.reason !== reason ||
      (prior.category ?? null) !== category
    )
      bySku.set(sku, { sku, status: "conflict", reason: null });
  }

  const rows: Row[] = exportedSkus.map(
    (sku) => bySku.get(sku) ?? { sku, status: "missing", reason: null },
  );
  for (const sku of bySku.keys())
    if (!expected.has(sku)) rows.push({ sku, status: "extra", reason: null });
  const counts: Record<MMarketModerationStatus, number> = {
    inactive: 0,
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

// Unedited clipboard table or a single seller row. Never search inside titles for
// a SKU or infer rejection from a bare moderator comment or a numeric article.
export function compareModerationPaste(text: string, skus: string[]) {
  const raw = text.replace(/^[\r\n]+|[\r\n]+$/gu, "");
  if (!raw || new TextEncoder().encode(text).length > MMARKET_MODERATION_MAX_BYTES)
    throw new MMarketCsvError("invalid_moderation", "format");
  const lines = raw.split(/\r?\n/);
  if (
    /(?:^|[;,\t])\s*"?(?:sku|seller sku|артикул продавца|sku продавца|статус|status)"?\s*(?:[;,\t]|$)/iu.test(
      lines[0],
    )
  )
    return compareMMarketModerationCsv(raw, skus);
  const known = new Set(skus);
  const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
  const rows = lines.map((line, i) => {
    const cells = line.split("\t").map((c) => c.trim());
    const ids = cells.filter((c) => known.has(c));
    const statuses = cells.filter((c) => statusOf(c) !== "unknown");
    if (statuses.length !== 1 || ids.length !== 1 || ids[0] === statuses[0])
      throw new MMarketCsvError("invalid_moderation", "row", i + 1);
    // Only the documented four-column order is positional. Never guess from a wider row.
    if (cells.length === 4 && cells[0] === ids[0] && cells[1] === statuses[0]) {
      const category = /\p{L}/u.test(cells[3]) ? cells[3] : "";
      return [ids[0], statuses[0], cells[2], category].map(quote).join("\t");
    }
    const rest = cells.filter((c) => c !== ids[0] && c !== statuses[0] && c);
    const reason =
      rest.length === 1
        ? rest[0]
        : (rest.find((c) =>
            /водян\p{L}* знак|наложенный логотип|текст карточки относится|watermark/iu.test(c),
          ) ?? "");
    return [ids[0], statuses[0], reason, ""].map(quote).join("\t");
  });
  return compareMMarketModerationCsv(["sku\tstatus\treason\tcategory", ...rows].join("\n"), skus);
}

// Explicit manual fallback for a seller who can only copy SKUs from a filtered view.
export function compareSellerSelection(
  text: string,
  skus: string[],
  decision: "inactive" | "rejected",
  reason: string,
) {
  const ids = text
    .split(/\r?\n/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = new Set(skus);
  const note = mMarketProviderLabel(reason);
  if (!ids.length || ids.length > MMARKET_MODERATION_MAX_ROWS || (reason.trim() && !note))
    throw new MMarketCsvError("invalid_moderation", "format");
  const lines = ids.map((id, i) => {
    if (!allowed.has(id)) throw new MMarketCsvError("invalid_moderation", "row", i + 1);
    return [id, decision, note ?? ""].map((v) => '"' + v.replaceAll('"', '""') + '"').join("\t");
  });
  return compareMMarketModerationCsv(["sku\tstatus\treason", ...lines].join("\n"), skus);
}
