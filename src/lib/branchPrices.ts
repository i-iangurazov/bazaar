import { z } from "zod";

const id = z.string().min(1).max(128);
const price = z.number().min(0).max(9_999_999_999.99).multipleOf(0.01);
const operation = z.strictObject({
  sourceStoreId: id,
  targetStoreIds: z.array(id).min(1).max(100),
  productIds: z.array(id).min(1).max(5_000),
  change: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("SET"),
      retailPriceKgs: price.optional(),
      wholesalePriceKgs: price.optional(),
    }),
    z.strictObject({ kind: z.literal("COPY"), retail: z.boolean(), wholesale: z.boolean() }),
  ]),
});

export type BranchPriceInput = z.infer<typeof operation>;

function validate(input: BranchPriceInput, ctx: z.RefinementCtx) {
  const { sourceStoreId, targetStoreIds, productIds, change } = input;
  const invalidSelection =
    new Set(targetStoreIds).size !== targetStoreIds.length ||
    new Set(productIds).size !== productIds.length ||
    targetStoreIds.length * productIds.length > 100_000;
  const invalidChange =
    change.kind === "SET"
      ? productIds.length !== 1 ||
        (change.retailPriceKgs === undefined && change.wholesalePriceKgs === undefined)
      : targetStoreIds.includes(sourceStoreId) || (!change.retail && !change.wholesale);
  if (invalidSelection || invalidChange) ctx.addIssue({ code: "custom", message: "invalidInput" });
}

export const branchPricePreviewInputSchema = operation.superRefine(validate);
export const branchPriceApplyInputSchema = operation
  .extend({
    reviewKey: z.string().min(1).max(200),
    idempotencyKey: z.string().min(8).max(128),
  })
  .superRefine(validate);

export type BranchPriceApplyInput = z.infer<typeof branchPriceApplyInputSchema>;
