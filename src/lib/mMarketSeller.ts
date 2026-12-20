import Papa from "papaparse";
import { z } from "zod";

// This is an operator-supplied statement, not a live seller API response.
// Keep identifiers as strings, including leading zeroes, throughout the comparison.
export const MMARKET_SELLER_MAX_BYTES = 1024 * 1024;
export const MMARKET_SELLER_MAX_AGE_MS = 30 * 60 * 1000;
const columns = ["sku", "branch_id", "quantity", "price"] as const;
const identifier = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\uFFFD]+$/u);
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
  .max(10000)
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
  if (!text.length || new TextEncoder().encode(text).length > MMARKET_SELLER_MAX_BYTES)
    throw Error("invalid_snapshot");
  // Reject malformed quoting: a missing quote must never swallow the next branch.
  const { data, errors } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), {
    delimiter: text.split(/\r?\n/, 1)[0]?.includes(";") ? ";" : ",",
    skipEmptyLines: true,
  });
  const [first, ...body] = data;
  const header = first?.map((cell) => cell.trim().toLowerCase());
  if (
    errors.length ||
    !header ||
    header.length !== columns.length ||
    !columns.every((c) => header.includes(c)) ||
    !body.length ||
    body.length > 10000
  )
    throw Error("invalid_snapshot");
  const order = columns.map((c) => header.indexOf(c));
  const rows = body.map((cells) => {
    if (cells.length !== columns.length) throw Error("invalid_snapshot");
    const [sku, branch_id, quantity, price] = order.map((index) => cells[index]!.trim());
    if (!/^\d+$/.test(quantity!) || !/^\d{1,12}(?:[.,]\d{1,2})?$/.test(price!))
      throw Error("invalid_snapshot");
    return { sku, branch_id, quantity: Number(quantity), price: Number(price!.replace(",", ".")) };
  });
  return mMarketSellerSnapshot.parse({
    rows,
    complete: true,
    capturedAt: new Date().toISOString(),
  }).rows;
}
