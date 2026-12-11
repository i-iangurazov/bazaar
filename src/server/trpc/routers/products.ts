import { TRPCError } from "@trpc/server";

import { adminProcedure, adminOrOrgOwnerProcedure, managerProcedure, protectedProcedure, rateLimit, requirePermission, router } from "@/server/trpc/trpc";
import { z } from "zod";
import { reviewDuplicateProducts } from "@/server/services/products/duplicateReview";
import { toTRPCError } from "@/server/trpc/errors";
import { setProductStoreVisibility } from "@/server/services/productStoreVisibility";
import { previewProductDeletion } from "@/server/services/productDeletion";
import {
  archiveProductMutation,
  arrangeClothingCategoriesMutation,
  assignProductsToStoreMutation,
  bulkGenerateProductBarcodesMutation,
  bulkGenerateProductDescriptionsMutation,
  bulkUpdateProductCategoryMutation,
  createProductMutation,
  deleteProductMutation,
  duplicateProductMutation,
  generateProductBarcodeMutation,
  generateProductDescriptionMutation,
  importProductsCsvMutation,
  inlineUpdateProductMutation,
  previewProductsCsvImportMutation,
  restoreProductMutation,
  updateProductMutation,
} from "@/server/services/products/mutations";
import {
  exportProductsCsv,
  findProductByBarcode,
  getProductDuplicateDiagnosticsQuery,
  getProductById,
  getProductsListContext,
  getProductPricing,
  getProductsByIds,
  getProductStorePricing,
  getSuggestedProductSku,
  listProductIds,
  listProducts,
  lookupProductScan,
  searchQuickProducts,
} from "@/server/services/products/read";
import {
  archiveProductInputSchema,
  arrangeClothingCategoriesInputSchema,
  assignProductsToStoreInputSchema,
  bulkGenerateProductBarcodesInputSchema,
  bulkGenerateProductDescriptionsInputSchema,
  bulkUpdateProductCategoryInputSchema,
  createProductInputSchema,
  deleteProductInputSchema,
  duplicateProductInputSchema,
  exportProductsInputSchema,
  findProductByBarcodeInputSchema,
  generateProductBarcodeInputSchema,
  generateProductDescriptionInputSchema,
  importProductsCsvInputSchema,
  inlineUpdateProductInputSchema,
  lookupProductScanInputSchema,
  previewProductsImportCsvInputSchema,
  productDescriptionGenerationJobInputSchema,
  productDetailInputSchema,
  productDuplicateDiagnosticsInputSchema,
  productListIdsInputSchema,
  productListInputSchema,
  productPricingInputSchema,
  productStorePricingInputSchema,
  productStoreVisibilityInputSchema,
  productsByIdsInputSchema,
  searchQuickProductsInputSchema,
  startProductDescriptionGenerationJobInputSchema,
  updateProductInputSchema,
} from "@/server/trpc/routers/products.schemas";
import {
  assertUserCanAccessStore,
  resolveAccessibleStoreIds,
  userHasAllStoreAccess,
} from "@/server/services/storeAccess";
import {
  assertUserCanAccessProduct,
  assertUserCanAccessProducts,
} from "@/server/services/productAccess";
import {
  getProductDescriptionGenerationJob,
  retryFailedProductDescriptionGenerationItems,
  startProductDescriptionGenerationJob,
} from "@/server/services/productDescriptionGenerationJobs";
import { isProductDescriptionGenerationConfigured } from "@/server/services/productDescriptions";
import { isAiDescriptionGenerationEnabled } from "@/lib/featureFlags";
import { hasPermission } from "@/lib/roleAccess";
import { withSubscriptionUsage } from "@/server/billing/subscriptionUsage";
import { updateProductImages } from "@/server/services/products";
import { productStorePreparationSchema, productStorePreparationApplySchema } from "@/lib/productStorePreparation";
import { previewProductStorePreparation, applyProductStorePreparation, reconcileProductStorePreparation } from "@/server/services/productStorePreparation";
import { productsBootstrapProcedure } from "@/server/trpc/routers/productsBootstrap";

const assertProductAccess = async (
  ...args: Parameters<typeof assertUserCanAccessProducts>
) => {
  try {
    await assertUserCanAccessProducts(...args);
  } catch (error) {
    throw toTRPCError(error);
  }
};

const assertSingleProductAccess = async (
  ...args: Parameters<typeof assertUserCanAccessProduct>
) => {
  try {
    await assertUserCanAccessProduct(...args);
  } catch (error) {
    throw toTRPCError(error);
  }
};

const assertProductStoreAccess = async (...args: Parameters<typeof assertUserCanAccessStore>) => {
  try {
    await assertUserCanAccessStore(...args);
  } catch (error) {
    throw toTRPCError(error);
  }
};

export const productsRouter = router({
  deletionPreview: adminProcedure
    .input(z.object({ productId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      try {
        return await previewProductDeletion({
          ...input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
  reconcileStorePreparation: protectedProcedure.use(requirePermission("changeStoreAssortment"))
    .input(productStorePreparationApplySchema)
    .mutation(async ({ ctx, input }) => {
      try { return await reconcileProductStorePreparation({ ...input, user: ctx.user }); }
      catch (error) { throw toTRPCError(error); }
    }),
  duplicateReview: adminOrOrgOwnerProcedure
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "product-duplicate-review" }))
    .input(z.object({ page: z.number().int().min(1).max(10000).default(1), search: z.string().max(120).optional() }))
    .query(async ({ ctx, input }) => {
      try { return await reviewDuplicateProducts(ctx.prisma, { ...input, organizationId: ctx.user.organizationId }); }
      catch (error) { throw toTRPCError(error); }
    }),
  previewStorePreparation: protectedProcedure.use(requirePermission("changeStoreAssortment"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "product-store-preview" }))
    .input(productStorePreparationSchema)
    .mutation(async ({ ctx, input }) => {
      try { return await previewProductStorePreparation({ user: ctx.user, change: input }); }
      catch (error) { throw toTRPCError(error); }
    }),
  applyStorePreparation: protectedProcedure.use(requirePermission("changeStoreAssortment"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "product-store-apply" }))
    .input(productStorePreparationApplySchema)
    .mutation(async ({ ctx, input }) => {
      try { return await applyProductStorePreparation({ ...input, user: ctx.user, requestId: ctx.requestId }); }
      catch (error) { throw toTRPCError(error); }
    }),
  descriptionGenerationAvailability: protectedProcedure.query(() => ({
    enabled: isAiDescriptionGenerationEnabled(),
    configured: isProductDescriptionGenerationConfigured(),
  })),

  suggestSku: managerProcedure.query(({ ctx }) =>
    getSuggestedProductSku(ctx.user.organizationId),
  ),

  lookupScan: protectedProcedure
    .input(lookupProductScanInputSchema)
    .query(({ ctx, input }) =>
      lookupProductScan({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        query: input.q,
        storeId: input.storeId,
      }),
    ),

  findByBarcode: protectedProcedure
    .input(findProductByBarcodeInputSchema)
    .mutation(({ ctx, input }) =>
      findProductByBarcode({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        value: input.value,
      }),
    ),

  searchQuick: protectedProcedure
    .input(searchQuickProductsInputSchema)
    .query(({ ctx, input }) =>
      searchQuickProducts({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        query: input.q,
        storeId: input.storeId,
        limit: input.limit,
      }),
    ),

  listContext: protectedProcedure
    .input(z.object({ storeId: z.string().optional() }).optional())
    .query(({ ctx, input }) =>
      getProductsListContext({
        prisma: ctx.prisma,
        logger: ctx.logger,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        input,
      }),
    ),

  bootstrap: productsBootstrapProcedure,

  list: protectedProcedure
    .input(productListInputSchema)
    .query(({ ctx, input }) =>
      listProducts({
        prisma: ctx.prisma,
        logger: ctx.logger,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        input,
      }),
    ),

  listIds: protectedProcedure
    .input(productListIdsInputSchema)
    .query(({ ctx, input }) =>
      listProductIds({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        input,
      }),
    ),

  duplicateDiagnostics: managerProcedure
    .input(productDuplicateDiagnosticsInputSchema)
    .query(async ({ ctx, input }) => {
      if (input.productId) {
        await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId, {
          includeArchived: true,
        });
      }
      return getProductDuplicateDiagnosticsQuery({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        input,
      });
    }),

  byIds: protectedProcedure
    .input(productsByIdsInputSchema)
    .query(({ ctx, input }) =>
      getProductsByIds({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        ids: input.ids,
      }),
    ),

  getById: protectedProcedure
    .input(productDetailInputSchema)
    .query(({ ctx, input }) =>
      getProductById({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        productId: input.productId,
      }),
    ),

  pricing: protectedProcedure
    .input(productPricingInputSchema)
    .query(({ ctx, input }) =>
      getProductPricing({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        productId: input.productId,
        storeId: input.storeId,
      }),
    ),

  storePricing: protectedProcedure
    .input(productStorePricingInputSchema)
    .query(({ ctx, input }) =>
      getProductStorePricing({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        user: ctx.user,
        productId: input.productId,
      }),
    ),

  create: protectedProcedure.use(requirePermission("manageProducts"))
    .input(createProductInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (!hasPermission(ctx.user, "viewProductCost") &&
        (input.purchasePriceKgs !== undefined || input.avgCostKgs !== undefined)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
      }
      const requestsInitialInventory =
        (input.initialOnHand ?? 0) > 0 ||
        (input.variants ?? []).some((variant) => (variant.initialOnHand ?? 0) > 0);
      if (requestsInitialInventory && ctx.user.role !== "ADMIN") {
        throw new TRPCError({ code: "FORBIDDEN", message: "inventoryAdminRequired" });
      }
      if (input.storeId) {
        await assertProductStoreAccess(ctx.prisma, ctx.user, input.storeId);
      }
      return createProductMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
      });
    }),

  update: protectedProcedure.use(requirePermission("manageProducts"))
    .input(updateProductInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (!hasPermission(ctx.user, "viewProductCost") &&
        (input.purchasePriceKgs !== undefined || input.avgCostKgs !== undefined)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
      }
      if (input.imagesOnly && input.barcodeTransfers?.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "invalidInput" });
      }
      if (input.imagesOnly) {
        await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId);
        try {
          return await updateProductImages({
            expectedUpdatedAt: input.expectedUpdatedAt,
            organizationId: ctx.user.organizationId,
            actorId: ctx.user.id,
            requestId: ctx.requestId,
            productId: input.productId,
            images: input.images ?? [],
            variants: input.variants,
          });
        } catch (error) {
          throw toTRPCError(error);
        }
      }
      await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId, {
        writable: true, allowShared: true,
      });
      if (input.storeId) {
        await assertProductStoreAccess(ctx.prisma, ctx.user, input.storeId);
      }
      return updateProductMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
      });
    }),

  inlineUpdate: protectedProcedure.use(requirePermission("manageProducts"))
    .input(inlineUpdateProductInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (!hasPermission(ctx.user, "viewProductCost") && input.patch.avgCostKgs !== undefined) {
        throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
      }
      await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId, {
        writable: true, allowShared: true,
      });
      return inlineUpdateProductMutation({
        prisma: ctx.prisma,
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        productId: input.productId,
        patch: input.patch,
      });
    }),

  duplicate: protectedProcedure.use(requirePermission("manageProducts"))
    .input(duplicateProductInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.copyCost && !hasPermission(ctx.user, "viewProductCost")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
      }
      await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId);
      if (input.storeId) {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
      }
      let storeId = input.storeId;
      if (!storeId) {
        const accessibleStoreIds = userHasAllStoreAccess(ctx.user)
          ? null
          : await resolveAccessibleStoreIds(ctx.prisma, ctx.user);
        const assignment = await ctx.prisma.storeProduct.findFirst({
          where: {
            organizationId: ctx.user.organizationId,
            productId: input.productId,
            isActive: true,
            ...(accessibleStoreIds === null ? {} : { storeId: { in: accessibleStoreIds } }),
            store: { directedAssortment: true },
          },
          orderBy: [{ isDirect: "desc" }, { isHistorical: "desc" }, { storeId: "asc" }],
          select: { storeId: true },
        });
        storeId = assignment?.storeId;
      }
      return duplicateProductMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input: { ...input, storeId },
      });
    }),

  assignToStore: protectedProcedure.use(requirePermission("changeStoreAssortment"))
    .input(assignProductsToStoreInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
      await assertProductAccess(ctx.prisma, ctx.user, input.productIds, { writable: true });
      return assignProductsToStoreMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
      });
    }),

  generateBarcode: protectedProcedure.use(requirePermission("manageProducts"))
    .input(generateProductBarcodeInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId, {
        writable: true, allowShared: true,
      });
      return generateProductBarcodeMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
      });
    }),

  generateDescription: protectedProcedure.use(requirePermission("manageProducts"))
    .use(rateLimit({ windowMs: 60_000, max: 6, prefix: "products-description-generate" }))
    .input(generateProductDescriptionInputSchema)
    .mutation(({ ctx, input }) =>
      withSubscriptionUsage({ organizationId: ctx.user.organizationId, resource: "ai",
        operationKey: `product-description:${ctx.user.id}:${ctx.requestId}` }, () => generateProductDescriptionMutation({
        input,
        logger: ctx.logger,
      })),
    ),

  bulkGenerateBarcodes: protectedProcedure.use(requirePermission("manageProducts"))
    .use(rateLimit({ windowMs: 60_000, max: 3, prefix: "products-barcodes-bulk" }))
    .input(bulkGenerateProductBarcodesInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.filter?.storeId) {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.filter.storeId);
      }
      if (input.filter?.productIds?.length) {
        await assertProductAccess(ctx.prisma, ctx.user, input.filter.productIds, {
          includeArchived: input.filter.includeArchived,
          writable: true,
        });
      }
      const accessibleStoreIds = userHasAllStoreAccess(ctx.user)
        ? undefined
        : await resolveAccessibleStoreIds(ctx.prisma, ctx.user);
      return bulkGenerateProductBarcodesMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
        accessibleStoreIds,
      });
    }),

  bulkGenerateDescriptions: protectedProcedure.use(requirePermission("manageProducts"))
    .use(rateLimit({ windowMs: 60_000, max: 30, prefix: "products-descriptions-bulk" }))
    .input(bulkGenerateProductDescriptionsInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertProductAccess(ctx.prisma, ctx.user, input.productIds, { writable: true });
      return bulkGenerateProductDescriptionsMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
        logger: ctx.logger,
      });
    }),

  startDescriptionGenerationJob: protectedProcedure.use(requirePermission("manageProducts"))
    .use(rateLimit({ windowMs: 60_000, max: 10, prefix: "products-descriptions-job-start" }))
    .input(startProductDescriptionGenerationJobInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertProductAccess(ctx.prisma, ctx.user, input.productIds, { writable: true });
      if (input.storeId) {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
      }
      return startProductDescriptionGenerationJob({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        source: input.source,
        storeId: input.storeId,
        productIds: input.productIds,
        locale: input.locale,
        overwriteExisting: input.overwriteExisting,
        logger: ctx.logger,
      });
    }),

  descriptionGenerationJob: protectedProcedure
    .input(productDescriptionGenerationJobInputSchema)
    .query(async ({ ctx, input }) => {
      const job = await getProductDescriptionGenerationJob(ctx.user.organizationId, input.jobId);
      if (job.storeId) await assertUserCanAccessStore(ctx.prisma, ctx.user, job.storeId);
      return job;
    }),

  retryDescriptionGenerationJobFailed: protectedProcedure.use(requirePermission("manageProducts"))
    .use(rateLimit({ windowMs: 60_000, max: 10, prefix: "products-descriptions-job-retry" }))
    .input(productDescriptionGenerationJobInputSchema)
    .mutation(async ({ ctx, input }) => {
      const job = await ctx.prisma.productDescriptionGenerationJob.findFirst({
        where: { id: input.jobId, organizationId: ctx.user.organizationId },
        select: { storeId: true },
      });
      if (job?.storeId) await assertUserCanAccessStore(ctx.prisma, ctx.user, job.storeId);
      return retryFailedProductDescriptionGenerationItems({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        jobId: input.jobId,
        logger: ctx.logger,
      });
    }),

  bulkUpdateCategory: protectedProcedure.use(requirePermission("manageProducts"))
    .input(bulkUpdateProductCategoryInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertProductAccess(ctx.prisma, ctx.user, input.productIds, { writable: true });
      return bulkUpdateProductCategoryMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
      });
    }),

  arrangeClothingCategories: protectedProcedure.use(requirePermission("manageProducts"))
    .use(rateLimit({ windowMs: 60_000, max: 30, prefix: "products-category-arrange" }))
    .input(arrangeClothingCategoriesInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertProductAccess(ctx.prisma, ctx.user, input.productIds, { writable: true });
      return arrangeClothingCategoriesMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        input,
      });
    }),

  importCsv: adminProcedure
    .use(rateLimit({ windowMs: 60_000, max: 120, prefix: "products-import" }))
    .input(importProductsCsvInputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await importProductsCsvMutation({
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          input,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  previewImportCsv: adminProcedure
    .use(rateLimit({ windowMs: 60_000, max: 120, prefix: "products-import-preview" }))
    .input(previewProductsImportCsvInputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await previewProductsCsvImportMutation({
          prisma: ctx.prisma,
          organizationId: ctx.user.organizationId,
          input,
          logger: ctx.logger,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  exportCsv: protectedProcedure.input(exportProductsInputSchema).query(({ ctx, input }) =>
    exportProductsCsv({
      prisma: ctx.prisma,
      organizationId: ctx.user.organizationId,
      user: ctx.user,
      storeId: input?.storeId,
      columns: input?.columns,
      input,
      ids: input?.ids,
    }),
  ),

  setStoreVisibility: protectedProcedure.use(requirePermission("manageProducts"))
    .input(productStoreVisibilityInputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await setProductStoreVisibility({ ...input, user: ctx.user, requestId: ctx.requestId });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  archive: protectedProcedure.use(requirePermission("archiveProducts"))
    .input(archiveProductInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId, {
        writable: true,
        allowShared: true,
      });
      return archiveProductMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        productId: input.productId,
      });
    }),

  restore: protectedProcedure.use(requirePermission("archiveProducts"))
    .input(archiveProductInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertSingleProductAccess(ctx.prisma, ctx.user, input.productId, {
        includeArchived: true,
        writable: true,
        allowShared: true,
      });
      return restoreProductMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        productId: input.productId,
      });
    }),

  deletePermanent: adminProcedure
    .input(deleteProductInputSchema)
    .mutation(({ ctx, input }) =>
      deleteProductMutation({
        organizationId: ctx.user.organizationId,
        actorId: ctx.user.id,
        requestId: ctx.requestId,
        productId: input.productId,
        reviewToken: input.reviewToken,
        idempotencyKey: input.idempotencyKey,
      }),
    ),
});
