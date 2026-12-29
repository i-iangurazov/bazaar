import { z } from "zod";

export const catalogReasonSchema = z.enum([
  "missingSku",
  "duplicateSku",
  "invalidName",
  "missingPrice",
  "suspiciousPrice",
  "priceConflict",
  "variantStock",
  "shortDescription",
  "missingPhotos",
  "invalidPhotoLinks",
  "absent",
  "unavailable",
  "stale",
  "photoCheck",
  "templateCheck",
  "manufacturer",
  "incomplete",
  "quantity",
  "busy",
  "categoryCheck",
]);

export const catalogFilterSchema = z
  .object({
    storeId: z.string().min(1).max(200).optional(),
    category: z.string().max(500).optional(),
    search: z.string().max(200).optional(),
    status: z.enum(["all", "ready", "needsData", "selected"]),
    reason: catalogReasonSchema.optional(),
    sort: z.enum(["name", "sku"]).optional(),
    availableOnly: z.boolean().optional(),
  })
  .strict();
export type CatalogFilter = z.infer<typeof catalogFilterSchema>;

export const catalogSnapshotIdSchema = z.string().uuid();

export const catalogPageSchema = catalogFilterSchema
  .extend({
    page: z.number().int().positive(),
    pageSize: z.number().int().min(1).max(100),
    snapshotId: catalogSnapshotIdSchema.optional(),
    refresh: z.boolean().optional(),
  })
  .strict();
export type CatalogPageInput = z.infer<typeof catalogPageSchema>;

export const MMARKET_INITIAL_CATALOG_PAGE = {
  status: "all",
  page: 1,
  pageSize: 10,
} as const satisfies CatalogPageInput;

export const catalogScopeSchema = z
  .object({
    snapshotId: catalogSnapshotIdSchema,
    selectionId: catalogSnapshotIdSchema,
    projection: z.literal(true).optional(),
    filters: catalogFilterSchema,
    count: z.number().int().nonnegative(),
  })
  .strict();
export type CatalogScope = z.infer<typeof catalogScopeSchema>;

export const catalogSelectionSchema = z
  .object({
    snapshotId: catalogSnapshotIdSchema,
    filters: catalogFilterSchema,
    action: z.enum(["prepare", "selectReady", "photos", "unavailable"]),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(5_000).optional(),
  })
  .strict();
export type CatalogSelectionInput = z.infer<typeof catalogSelectionSchema>;
