import { userHasAllStoreAccess } from "@/server/services/storeAccess";
import { AppError } from "@/server/services/errors";
import { moderationSelection, moderationRepair } from "@/lib/baamModeration";
import { readMMarketImportIdentity } from "@/server/services/mMarket";
import { MMARKET_DRAFT_JOB_LIMIT } from "@/lib/mMarketDraftBatch";
import { startDraftJob, readDraftJob, cancelDraftJob } from "@/server/services/mMarketDraftJobs";
import { assertAiConsent } from "@/server/services/aiPrivacy";
import { previewDraftCatalog } from "@/server/services/mMarketDraftPreview";
import {
  readMMarketCatalogPage,
  readMMarketCatalogSelection,
  refreshMMarketCatalog,
} from "@/server/services/mMarketCatalogGateway";
import { catalogPageSchema, catalogSelectionSchema } from "@/lib/mMarketCatalogPage";
import { workspacePageSchema, workspaceActionSchema } from "@/lib/mMarketWorkspacePage";
import { mMarketCatalogLocalRouter } from "./mMarketCatalogLocal";
import { readWorkspacePage, readWorkspaceAction } from "@/server/services/mMarketWorkspacePage";
import { z } from "zod";
import { draftCategories } from "@/server/services/mMarketDraftCatalog";
import { assertMarketplaceFeature } from "@/server/services/marketplaceSubscription";
import {
  listingFields,
  evidenceInput,
  draftContent,
  draftBatchLimit,
  draftReadLimit,
  manufacturerInput,
} from "@/lib/mMarketDraft";
import {
  assertCommercePermission,
  resolveCommerceAccessibleStoreIds,
} from "@/server/services/commerceAccess";
import {
  createDrafts,
  prepareDrafts,
  draftMatches,
  confirmDraftCategory,
  confirmDraftManufacturer,
  matchDraftCategories,
  editDraft,
  fillDraft,
  listDrafts,
  readDraft,
  reviewModerationDrafts,
} from "@/server/services/mMarketDrafts";
import { toTRPCError } from "@/server/trpc/errors";
import { managerProcedure, rateLimit, router } from "@/server/trpc/trpc";

const scoped = managerProcedure.use(async ({ ctx, next }) => {
  try {
    assertCommercePermission(ctx.user, "manageProducts");
    const storeIds = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
    return next({
      ctx: {
        draftScope: { organizationId: ctx.user.organizationId, userId: ctx.user.id, storeIds },
      },
    });
  } catch (error) {
    throw toTRPCError(error);
  }
});
const moderationProcedure = scoped.use(async ({ ctx, next }) => {
  try {
    assertCommercePermission(ctx.user, "manageIntegrations");
    if (ctx.impersonator || !userHasAllStoreAccess(ctx.user))
      throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
    return next();
  } catch (error) {
    throw toTRPCError(error);
  }
});
const handle = async <T>(promise: Promise<T>) => {
  try {
    return await promise;
  } catch (error) {
    throw toTRPCError(error);
  }
};
const productId = z.string().min(1).max(200);
const target = z.object({ productId, revision: z.number().int().positive() }).strict();
const batch = z
  .object({
    productIds: z
      .array(productId)
      .min(1)
      .max(150)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
const targets = z
  .array(target)
  .min(1)
  .max(draftBatchLimit)
  .refine((items) => new Set(items.map((t) => t.productId)).size === items.length);
export const mMarketDraftRouter = router({
  local: mMarketCatalogLocalRouter,
  reviewModeration: moderationProcedure
    .use(rateLimit({ windowMs: 60000, max: 60, prefix: "mmarket-moderation-preview" }))
    .input(moderationSelection)
    .mutation(async ({ ctx, input }) => {
      const scope = ctx.draftScope;
      const receipt = await handle(
        readMMarketImportIdentity(scope.organizationId, input.jobId, scope.storeIds, input.skus),
      );
      return handle(
        reviewModerationDrafts(
          scope,
          receipt?.pairs ?? null,
          input.skus,
          undefined,
          receipt?.sentCategories,
        ),
      );
    }),
  repairModeration: moderationProcedure
    .use(rateLimit({ windowMs: 60000, max: 20, prefix: "mmarket-moderation-repair" }))
    .input(moderationRepair)
    .mutation(async ({ ctx, input }) => {
      const scope = ctx.draftScope;
      const receipt = await handle(
        readMMarketImportIdentity(scope.organizationId, input.jobId, scope.storeIds),
      );
      await handle(
        reviewModerationDrafts(
          scope,
          receipt?.pairs ?? null,
          input.targets.map((t) => t.sku),
          input,
        ),
      );
      return { saved: input.targets.map((t) => t.sku) };
    }),
  preview: scoped
    .use(rateLimit({ windowMs: 60000, max: 15, prefix: "mmarket-draft-preview" }))
    .input(z.object({ includeUnavailable: z.boolean() }).strict().optional())
    .query(async ({ ctx, input }) => {
      const { report } = await handle(
        previewDraftCatalog(ctx.draftScope, false, input?.includeUnavailable, false, true),
      );
      const { workspaceMatches, ...publicReport } = report;
      void workspaceMatches;
      return publicReport;
    }),
  catalogPage: scoped
    .use(rateLimit({ windowMs: 60000, max: 120, prefix: "mmarket-catalog-page" }))
    .input(catalogPageSchema)
    .query(({ ctx, input }) => handle(readMMarketCatalogPage(ctx.draftScope, input))),
  // Read-only POST, so a selection does not put its scope or product IDs in a URL.
  catalogSelection: scoped
    .use(rateLimit({ windowMs: 60000, max: 120, prefix: "mmarket-catalog-selection" }))
    .input(catalogSelectionSchema)
    .mutation(({ ctx, input }) => handle(readMMarketCatalogSelection(ctx.draftScope, input))),
  catalogRefresh: scoped
    .use(rateLimit({ windowMs: 60000, max: 60, prefix: "mmarket-catalog-refresh" }))
    .mutation(({ ctx }) => handle(refreshMMarketCatalog(ctx.draftScope))),
  workspacePage: scoped
    .use(rateLimit({ windowMs: 60000, max: 180, prefix: "mmarket-workspace-page" }))
    .input(workspacePageSchema)
    .mutation(({ ctx, input }) => handle(readWorkspacePage(ctx.draftScope, input))),
  workspaceAction: scoped
    .use(rateLimit({ windowMs: 60000, max: 100, prefix: "mmarket-workspace-action" }))
    .input(workspaceActionSchema)
    .mutation(({ ctx, input }) => handle(readWorkspaceAction(ctx.draftScope, input))),
  categories: scoped.query(async ({ ctx }) => {
    await handle(assertMarketplaceFeature(ctx.draftScope.organizationId));
    return draftCategories;
  }),
  prepare: scoped
    .use(rateLimit({ windowMs: 60000, max: 90, prefix: "mmarket-draft-prepare" }))
    .input(
      z
        .object({
          targets: z
            .array(target.extend({ revision: z.number().int().nonnegative() }))
            .min(1)
            .max(draftBatchLimit)
            .refine((items) => new Set(items.map((t) => t.productId)).size === items.length),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => handle(prepareDrafts(ctx.draftScope, input))),
  matchCategories: scoped
    .use(rateLimit({ windowMs: 60000, max: 90, prefix: "mmarket-draft-match" }))
    .input(z.object({ targets }).strict())
    .mutation(({ ctx, input }) => handle(matchDraftCategories(ctx.draftScope, input))),
  confirmCategory: scoped
    .use(rateLimit({ windowMs: 60000, max: 90, prefix: "mmarket-draft-confirm-category" }))
    .input(
      z
        .object({
          targets,
          groupKey: z.string().regex(/^[0-9a-f]{64}$/),
          categoryId: z.number().int().positive(),
          confirmed: z.literal(true),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => handle(confirmDraftCategory(ctx.draftScope, input))),
  confirmManufacturer: scoped
    .use(rateLimit({ windowMs: 60000, max: 45, prefix: "mmarket-draft-maker" }))
    .input(
      z
        .object({
          targets,
          brand: z.string().trim().min(1).max(250),
          manufacturer: manufacturerInput,
          useBrand: z.literal(true).optional(),
          confirmed: z.literal(true),
          references: z
            .array(
              z
                .object({
                  productId,
                  sourceUrl: z.string().max(500),
                  variant: z.string().max(250),
                  color: z.string().max(250),
                })
                .strict(),
            )
            .min(1)
            .max(draftBatchLimit)
            .optional(),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => handle(confirmDraftManufacturer(ctx.draftScope, input))),
  matches: scoped
    .use(rateLimit({ windowMs: 60000, max: 20, prefix: "mmarket-draft-sources" }))
    .query(({ ctx }) => handle(draftMatches(ctx.draftScope))),
  // Read-only POST keeps the selection out of query strings. Even a single
  // batch of 100 normal product IDs can exceed the client's 2048-byte limit.
  summaries: scoped
    .input(
      z
        .object({
          productIds: z
            .array(productId)
            .min(1)
            .max(draftReadLimit)
            .refine((ids) => new Set(ids).size === ids.length),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => handle(listDrafts(ctx.draftScope, input.productIds))),
  list: scoped
    .input(batch)
    .query(({ ctx, input }) => handle(listDrafts(ctx.draftScope, input.productIds))),
  get: scoped
    .input(z.object({ productId }).strict())
    .query(({ ctx, input }) => handle(readDraft(ctx.draftScope, input.productId))),
  create: scoped
    .use(rateLimit({ windowMs: 60000, max: 90, prefix: "mmarket-draft-create" }))
    .input(batch)
    .mutation(({ ctx, input }) => handle(createDrafts(ctx.draftScope, input.productIds))),
  edit: scoped
    .input(
      target.extend({
        hash: z.string().length(64),
        content: draftContent,
        listing: listingFields.optional(),
        categoryId: z.number().int().positive().nullable().optional(),
        reference: evidenceInput.optional(),
        photoVerified: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => handle(editDraft(ctx.draftScope, input))),
  photoJob: scoped.query(({ ctx }) => handle(readDraftJob(ctx.draftScope))),
  startPhotoJob: scoped
    .use(rateLimit({ windowMs: 60000, max: 10, prefix: "mmarket-draft-photo-job" }))
    .input(
      z
        .object({
          requestId: z.string().uuid(),
          targets: z
            .array(target)
            .min(1)
            .max(MMARKET_DRAFT_JOB_LIMIT)
            .refine((items) => new Set(items.map((item) => item.productId)).size === items.length),
          allowProvider: z.literal(true),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      await handle(assertAiConsent());
      return handle(startDraftJob(ctx.draftScope, input));
    }),
  cancelPhotoJob: scoped
    .input(z.object({ jobId: z.string().min(1).max(200) }).strict())
    .mutation(({ ctx, input }) => handle(cancelDraftJob(ctx.draftScope, input.jobId))),
  fill: scoped
    .use(rateLimit({ windowMs: 60000, max: 30, prefix: "mmarket-draft-ai" }))
    .input(target.extend({ allowProvider: z.literal(true) }))
    .mutation(({ ctx, input }) => handle(fillDraft(ctx.draftScope, input))),
});
