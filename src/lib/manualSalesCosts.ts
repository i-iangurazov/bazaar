import { z } from "zod";
import { parsePriceInput } from "@/lib/priceInput";

export const manualUnitCost = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .transform(parsePriceInput)
  .pipe(z.number().positive().max(9_999_999_999.99));

export const manualSalesCosts = z
  .array(
    z
      .object({
        productId: z.string().min(1).max(128),
        variantKey: z.string().min(1).max(128),
        revision: z.string().regex(/^[0-9a-f]{32}$/),
        lines: z.number().int().positive(),
        unitCost: manualUnitCost,
      })
      .strict(),
  )
  .min(1)
  .max(100)
  .refine(
    (rows) =>
      new Set(rows.map((row) => JSON.stringify([row.productId, row.variantKey]))).size ===
      rows.length,
  );
