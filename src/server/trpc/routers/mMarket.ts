import { MMarketEnvironment } from "@prisma/client";
import { z } from "zod";
import { mMarketSellerSnapshot } from "@/lib/mMarketSeller";

import {
  createCatalogReview,
  readCatalogReviewPage,
  reviewPageSchema,
} from "@/server/services/mMarketCatalogReview";
import { lookupMMarketCharacteristics } from "@/server/services/mMarketCharacteristics";
import { mMarketDraftRouter } from "./mMarketDrafts";
import {
  getMMarketOverview,
  getMMarketSettings,
  getMMarketExportJob,
  getMMarketImportReceipt,
  previewMMarketPhotos,
  listMMarketProductIds,
  listMMarketProducts,
  listMMarketExportJobs,
  requestMMarketExport,
  runMMarketPreflight,
  updateMMarketProductSelection,
  updateMMarketBranchMappings,
  updateMMarketConnection,
  validateMMarketLocally,
} from "@/server/services/mMarket";
import { toTRPCError } from "@/server/trpc/errors";
import { managerProcedure, rateLimit, router } from "@/server/trpc/trpc";
import {
  assertCommercePermission,
  assertCommerceStoreAccess,
  assertCommerceStoreIdsAccess,
  resolveCommerceAccessibleStoreIds,
  resolveCommerceStoreScope,
} from "@/server/services/commerceAccess";

import { userHasAllStoreAccess } from "@/server/services/storeAccess";
import { AppError } from "@/server/services/errors";
const catalogProcedure = managerProcedure.use(async ({ ctx, next }) => {
  try {
    assertCommercePermission(ctx.user, "manageProducts");
    assertCommercePermission(ctx.user, "manageIntegrations");
    // A full seller statement includes every branch, even when only one is selected in the UI.
    if (ctx.impersonator || !userHasAllStoreAccess(ctx.user))
      throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
    return next();
  } catch (error) {
    throw toTRPCError(error);
  }
});
const confirmation = z
  .object({
    storeId: z.string().min(1),
    fingerprint: z.string().length(64),
    confirmed: z.literal(true),
    retainPreviousCategory: z.literal(true).optional(),
    snapshot: mMarketSellerSnapshot,
  })
  .strict();
export const mMarketRouter = router({
  drafts: mMarketDraftRouter,
  overview: managerProcedure.query(async ({ ctx }) => {
    try {
      const accessibleStoreIds = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
      return await getMMarketOverview(ctx.user.organizationId, accessibleStoreIds);
    } catch (error) {
      throw toTRPCError(error);
    }
  }),

  settings: managerProcedure.query(async ({ ctx }) => {
    try {
      const accessibleStoreIds = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
      const settings = await getMMarketSettings(ctx.user.organizationId, accessibleStoreIds);
      return {
        ...settings,
        canConfigure: settings.canConfigure && !ctx.impersonator && userHasAllStoreAccess(ctx.user),
      };
    } catch (error) {
      throw toTRPCError(error);
    }
  }),

  validateLocal: managerProcedure
    .use(rateLimit({ windowMs: 60_000, max: 10, prefix: "mmarket-validate-local" }))
    .mutation(async ({ ctx }) => {
      try {
        const ids = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
        return await validateMMarketLocally(ctx.user.organizationId, ids);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  saveConnection: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 6, prefix: "mmarket-save-connection" }))
    .input(
      z.object({
        environment: z.nativeEnum(MMarketEnvironment),
        apiToken: z.string().max(4096).optional().nullable(),
        clearToken: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await updateMMarketConnection({
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          environment: input.environment,
          apiToken: input.apiToken,
          clearToken: input.clearToken,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  saveBranchMappings: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 6, prefix: "mmarket-save-mappings" }))
    .input(
      z.object({
        mappings: z.array(
          z.object({
            storeId: z.string().min(1),
            mmarketBranchId: z.string().max(200),
            expectedBranchId: z.string().max(200).optional(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreIdsAccess(
          ctx.prisma,
          ctx.user,
          input.mappings.map((mapping) => mapping.storeId),
        );
        return await updateMMarketBranchMappings({
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          mappings: input.mappings,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  products: managerProcedure
    .input(
      z
        .object({
          storeId: z.string().min(1).optional(),
          search: z.string().max(200).optional(),
          selection: z.enum(["all", "included", "excluded"]).optional(),
          page: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(10).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      try {
        const storeId = await resolveCommerceStoreScope(ctx.prisma, ctx.user, input?.storeId);
        return await listMMarketProducts({
          organizationId: ctx.user.organizationId,
          storeId,
          search: input?.search,
          selection: input?.selection,
          page: input?.page,
          pageSize: input?.pageSize,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  previewPhotos: managerProcedure
    .use(rateLimit({ windowMs: 60_000, max: 30, prefix: "mmarket-photos" }))
    .input(z.object({ storeId: z.string().min(1), productId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, input.storeId);
        return await previewMMarketPhotos({ organizationId: ctx.user.organizationId, ...input });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  listIds: managerProcedure
    .input(
      z
        .object({
          storeId: z.string().min(1).optional(),
          search: z.string().max(200).optional(),
          selection: z.enum(["all", "included", "excluded"]).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      try {
        const storeId = await resolveCommerceStoreScope(ctx.prisma, ctx.user, input?.storeId);
        return await listMMarketProductIds({
          organizationId: ctx.user.organizationId,
          storeId,
          search: input?.search,
          selection: input?.selection,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  updateProducts: managerProcedure
    .use(rateLimit({ windowMs: 60_000, max: 20, prefix: "mmarket-update-products" }))
    .input(
      z.object({
        storeId: z.string().min(1),
        productIds: z.array(z.string().min(1)).min(1).max(5_000),
        included: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, input.storeId);
        assertCommercePermission(ctx.user, "manageProducts");
        return await updateMMarketProductSelection({
          organizationId: ctx.user.organizationId,
          storeId: input.storeId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          productIds: input.productIds,
          included: input.included,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  review: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 15, prefix: "mmarket-review" }))
    .input(z.object({ storeId: z.string().min(1) }).strict())
    .query(async ({ ctx, input }) => {
      try {
        const { storeId } = input;
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, storeId);
        const scope = { organizationId: ctx.user.organizationId, actorId: ctx.user.id, storeId };
        return await createCatalogReview(
          scope,
          await runMMarketPreflight(scope.organizationId, storeId),
        );
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  reviewSeller: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 15, prefix: "mmarket-compare-seller" }))
    .input(z.object({ storeId: z.string().min(1), snapshot: mMarketSellerSnapshot }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        const { storeId } = input;
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, storeId);
        const scope = { organizationId: ctx.user.organizationId, actorId: ctx.user.id, storeId };
        return await createCatalogReview(
          scope,
          await runMMarketPreflight(scope.organizationId, storeId, input.snapshot),
        );
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  // Keep the review token and search terms out of URLs.
  reviewPage: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 120, prefix: "mmarket-review-page" }))
    .input(reviewPageSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, input.storeId);
        return await readCatalogReviewPage(
          {
            organizationId: ctx.user.organizationId,
            actorId: ctx.user.id,
            storeId: input.storeId,
          },
          input,
        );
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  preflight: catalogProcedure
    .input(z.object({ storeId: z.string().min(1).optional() }).optional())
    .query(async ({ ctx, input }) => {
      try {
        const storeId = await resolveCommerceStoreScope(ctx.prisma, ctx.user, input?.storeId);
        return await runMMarketPreflight(ctx.user.organizationId, storeId);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  // Never embed a full supplier statement in query strings or browser history.
  compareSeller: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 15, prefix: "mmarket-compare-seller" }))
    .input(z.object({ storeId: z.string().min(1), snapshot: mMarketSellerSnapshot }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, input.storeId);
        return await runMMarketPreflight(ctx.user.organizationId, input.storeId, input.snapshot);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  exportNow: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 2, prefix: "mmarket-export-now" }))
    .input(confirmation)
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, input.storeId);
        return await requestMMarketExport({
          fingerprint: input.fingerprint,
          retainPreviousCategory: input.retainPreviousCategory,
          snapshot: input.snapshot,
          organizationId: ctx.user.organizationId,
          storeId: input.storeId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  exportReadyNow: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 2, prefix: "mmarket-export-ready" }))
    .input(confirmation)
    .mutation(async ({ ctx, input }) => {
      try {
        await assertCommerceStoreAccess(ctx.prisma, ctx.user, input.storeId);
        return await requestMMarketExport({
          fingerprint: input.fingerprint,
          retainPreviousCategory: input.retainPreviousCategory,
          snapshot: input.snapshot,
          organizationId: ctx.user.organizationId,
          storeId: input.storeId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          mode: "READY_ONLY",
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  jobs: managerProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(200).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      try {
        const accessibleStoreIds = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
        return await listMMarketExportJobs(
          ctx.user.organizationId,
          input?.limit ?? 50,
          accessibleStoreIds,
        );
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  receipt: managerProcedure
    .input(z.object({ jobId: z.string().min(1).max(128) }).strict())
    .query(async ({ ctx, input }) => {
      try {
        const stores = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
        return await getMMarketImportReceipt(ctx.user.organizationId, input.jobId, stores);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  // Opt-in only. Neither history polling nor editor hydration contacts the provider.
  characteristics: catalogProcedure
    .use(rateLimit({ windowMs: 60_000, max: 20, prefix: "mmarket-characteristics" }))
    .input(
      z
        .object({
          jobId: z.string().min(1).max(128),
          categoryV2Id: z.number().int().positive().safe(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await lookupMMarketCharacteristics(ctx.user.organizationId, input);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  getJob: managerProcedure
    .input(
      z.object({
        jobId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      try {
        const accessibleStoreIds = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
        return await getMMarketExportJob(ctx.user.organizationId, input.jobId, accessibleStoreIds);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
});
