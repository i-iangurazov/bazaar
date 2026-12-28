import { MMarketCsvError, readMMarketCsv } from "./mMarketCsv";
import { z } from "zod";

// This is an operator-supplied statement, not a live seller API response.
// Keep identifiers as strings, including leading zeroes, throughout the comparison.
export const MMARKET_SELLER_MAX_BYTES = 1024 * 1024;
export const MMARKET_SELLER_MAX_AGE_MS = 30 * 60 * 1000;
const maxRows = 10000;
const identifier = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}\uFFFD]+$/u);
const sellerRows = z
  .array(
    z
      .object({
        sku: identifier,
        branch_id: identifier,
        quantity: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        price: z
          .number()
          .nonnegative()
          .refine((v) => /^\d{1,12}(?:\.\d{1,2})?$/.test(String(v))),
      })
      .strict(),
  )
  .max(maxRows)
  .refine((rows) => {
    const pairs = new Set(rows.map(({ sku, branch_id }) => JSON.stringify([sku, branch_id])));
    return pairs.size === rows.length;
  });

export const mMarketSellerSnapshot = z
  .object({
    capturedAt: z.string().datetime({ offset: true }),
    complete: z.literal(true),
    rows: sellerRows,
  })
  .strict()
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= MMARKET_SELLER_MAX_BYTES,
  );

export type MMarketSellerSnapshot = z.infer<typeof mMarketSellerSnapshot>;

export function parseMMarketSellerCsv(text: string): MMarketSellerSnapshot["rows"] {
  const { rows, index } = readMMarketCsv(
    text,
    "invalid_snapshot",
    MMARKET_SELLER_MAX_BYTES,
    maxRows,
  );
  const pairs = new Set<string>();
  const parsed = rows.map((cells, i) => {
    const sku = cells[index.get("sku")!].trim();
    const branch_id = cells[index.get("branch_id")!].trim();
    const quantity = cells[index.get("quantity")!].trim();
    const price = cells[index.get("price")!].trim();
    if (
      !identifier.safeParse(sku).success ||
      !identifier.safeParse(branch_id).success ||
      !/^\d+$/.test(quantity) ||
      !Number.isSafeInteger(Number(quantity)) ||
      !/^(?:\d{1,12}|\d{1,3}(?:[ \u00A0\u202F]\d{3}){1,3})(?:[.,]\d{1,2})?$/.test(price)
    )
      throw new MMarketCsvError("invalid_snapshot", "row", i + 1);
    const key = JSON.stringify([sku, branch_id]);
    if (pairs.has(key)) throw new MMarketCsvError("invalid_snapshot", "duplicate", i + 1);
    pairs.add(key);
    return {
      sku,
      branch_id,
      quantity: Number(quantity),
      price: Number(price.replace(/[ \u00A0\u202F]/g, "").replace(",", ".")),
    };
  });
  const result = mMarketSellerSnapshot.safeParse({
    rows: parsed,
    complete: true,
    capturedAt: new Date().toISOString(),
  });
  if (!result.success) throw new MMarketCsvError("invalid_snapshot", "format");
  return result.data.rows;
}
