import { z } from "zod";
import { catalogFilterSchema, catalogSnapshotIdSchema } from "./mMarketCatalogPage";
import { draftSlotSchema, draftActions } from "./mMarketDraftBatch";
import { draftFields } from "./mMarketDraft";

export const workspaceFilterKeys = [
  "makerOnly",
  "exceptions",
  "suggestions",
  "photoMissing",
  "absent",
  "stale",
  "photoCheck",
  "categoryCheck",
  "templateCheck",
  "full",
  ...draftFields,
] as const;

export const workspaceSelectionSchema = z
  .object({
    snapshotId: catalogSnapshotIdSchema,
    selectionId: catalogSnapshotIdSchema,
    projection: z.literal(true).optional(),
    filter: catalogFilterSchema,
    count: z.number().int().nonnegative(),
  })
  .strict();
export type WorkspaceSelection = z.infer<typeof workspaceSelectionSchema>;

const workspaceFilters = z
  .object({
    selection: workspaceSelectionSchema,
    snapshotId: catalogSnapshotIdSchema.optional(),
    search: z.string().max(250),
    filter: z.enum(["all", "batchFailed", ...workspaceFilterKeys]),
    checkpoint: z.array(draftSlotSchema).max(200_000),
    supplier: z
      .array(z.array(z.string().max(2000)).max(6))
      .max(10001)
      .optional(),
    failures: z
      .array(
        z
          .object({
            productId: z.string().min(1).max(200),
            revision: z.number().int().positive(),
            errorMessage: z.string().max(200).nullable(),
          })
          .strict(),
      )
      .max(2000),
  })
  .strict();

export const workspacePageSchema = workspaceFilters
  .extend({
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    refresh: z.boolean().optional(),
  })
  .strict();
export type WorkspacePageInput = z.infer<typeof workspacePageSchema>;
export const workspaceActionSchema = workspaceFilters
  .extend({
    action: z.enum([
      "prepare",
      "create",
      "match",
      "fill",
      "brands",
      "categories",
      "supplier",
      "resume",
    ]),
    resumeAction: z.enum(draftActions).optional(),
    failed: z.boolean().optional(),
    offset: z.number().int().nonnegative().default(0),
  })
  .strict();
export type WorkspaceActionInput = z.infer<typeof workspaceActionSchema>;

export const blockedDraftOffer = (reasons: readonly string[] = []) =>
  reasons.some((reason) =>
    [
      "missingSku",
      "duplicateSku",
      "invalidName",
      "missingPrice",
      "suspiciousPrice",
      "priceConflict",
      "variantStock",
      "unavailable",
      "quantity",
      "busy",
    ].includes(reason),
  );
