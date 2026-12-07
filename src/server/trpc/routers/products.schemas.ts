import { ProductDescriptionGenerationSource } from "@prisma/client";
import { z } from "zod";

import { locales } from "@/lib/locales";

export const productTypeFilterEnum = z.enum(["all", "product", "bundle"]);
export const productReadinessFilterEnum = z.enum([
  "missingBarcode",
  "missingImage",
  "missingPrice",
  "missingCost",
  "lowStock",
  "outOfStock",
  "negativeStock",
]);
export const productSortKeyEnum = z.enum([
  "updatedAt",
  "sku",
  "image",
  "name",
  "category",
  "unit",
  "onHandQty",
  "salePrice",
  "avgCost",
  "barcodes",
  "stores",
]);
export const productSortDirectionEnum = z.enum(["asc", "desc"]);
export const barcodeGenerationModeEnum = z.enum(["EAN13", "CODE128"]);
export const productLocaleEnum = z.enum(locales);
export const importSourceEnum = z.enum(["cloudshop", "onec", "csv"]);
export const importModeEnum = z.enum(["full", "update_selected"]);
export const productExistingBehaviorEnum = z.enum(["update", "skip"]);
export const productEmptyValueBehaviorEnum = z.enum(["keep", "overwrite"]);
export const productStockBehaviorEnum = z.enum(["ignore", "set", "add"]);
export const productImportRowActionEnum = z.enum(["create", "update", "skip", "connect"]);
export const bulkCategoryModeEnum = z.enum(["add", "setPrimary", "replace"]);
export const productExportColumnKeyEnum = z.enum([
  "sku",
  "name",
  "unit",
  "categories",
  "description",
  "basePriceKgs",
  "wholesalePriceKgs",
  "purchasePriceKgs",
  "avgCostKgs",
  "minStock",
  "onHandQty",
  "stockScope",
  "images",
  "variants",
  "barcodes",
]);
export const productExportColumnKeys = productExportColumnKeyEnum.options;
export type ProductExportColumnKey = z.infer<typeof productExportColumnKeyEnum>;

export const importUpdateFieldEnum = z.enum([
  "name",
  "unit",
  "category",
  "color",
  "description",
  "photoUrl",
  "variants",
  "barcodes",
  "basePriceKgs",
  "wholesalePriceKgs",
  "purchasePriceKgs",
  "avgCostKgs",
  "minStock",
  "stockQty",
]);

export const productBarcodeTransferInputSchema = z.object({
  sourceProductId: z.string().min(1),
  barcode: z.string().min(4),
});

export const productImageInputSchema = z.object({
  id: z.string().optional(),
  url: z.string().min(1),
  position: z.number().int().optional(),
});

export const productBundleComponentInputSchema = z.object({
  componentProductId: z.string().min(1),
  componentVariantId: z.string().optional().nullable(),
  qty: z.number().multipleOf(0.001).positive(),
});

export const productPackInputSchema = z.object({
  id: z.string().optional(),
  packName: z.string().min(1),
  packBarcode: z.string().optional().nullable(),
  multiplierToBase: z.number().int().positive(),
  allowInPurchasing: z.boolean().optional(),
  allowInReceiving: z.boolean().optional(),
});

export const productVariantInputSchema = z.object({
  id: z.string().optional(),
  imageId: z.string().optional().nullable(),
  imageUrl: z.string().optional().nullable(),
  name: z.string().optional(),
  sku: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  initialOnHand: z.number().multipleOf(0.001).min(0).optional(),
  storePriceKgs: z.number().min(0).optional(),
  retailPriceKgs: z.number().min(0).nullable().optional(),
  wholesalePriceKgs: z.number().min(0).nullable().optional(),
});

export const productListInputSchema = z
  .object({
    productId: z.string().trim().min(1).optional(),
    search: z.string().optional(),
    category: z.string().optional(),
    type: productTypeFilterEnum.optional(),
    readiness: productReadinessFilterEnum.optional(),
    includeArchived: z.boolean().optional(),
    storeId: z.string().optional(),
    priceMode: z.enum(["RETAIL", "WHOLESALE"]).optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(200).optional(),
    sortKey: productSortKeyEnum.optional(),
    sortDirection: productSortDirectionEnum.optional(),
  })
  .optional();

export const productBootstrapInputSchema = productListInputSchema
  .unwrap()
  .extend({
    // Existing clients keep the complete bootstrap response by default.
    includeContext: z.boolean().optional(),
    includeContextDetails: z.boolean().optional(),
  })
  .refine((input) => input.includeContext !== false || Boolean(input.storeId?.trim()), {
    path: ["storeId"],
    message: "storeRequired",
  })
  .optional();

export const productListIdsInputSchema = z
  .object({
    productId: z.string().trim().min(1).optional(),
    search: z.string().optional(),
    category: z.string().optional(),
    type: productTypeFilterEnum.optional(),
    readiness: productReadinessFilterEnum.optional(),
    includeArchived: z.boolean().optional(),
    storeId: z.string().optional(),
  })
  .optional();

export const lookupProductScanInputSchema = z.object({
  q: z.string(),
  storeId: z.string().optional(),
});

export const findProductByBarcodeInputSchema = z.object({
  value: z.string(),
});

export const searchQuickProductsInputSchema = z.object({
  q: z.string(),
  storeId: z.string().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export const productsByIdsInputSchema = z.object({
  ids: z.array(z.string()).max(10_000),
});

export const assignProductsToStoreInputSchema = z.object({
  storeId: z.string().min(1),
  productIds: z.array(z.string().min(1)).min(1).max(500),
});

export const productStoreVisibilityInputSchema = z.object({
  storeId: z.string().min(1),
  productIds: z.array(z.string().min(1)).min(1).max(500),
  hidden: z.boolean(),
});

export const exportProductsInputSchema = productListIdsInputSchema
  .unwrap()
  .extend({
    columns: z
      .array(productExportColumnKeyEnum)
      .min(1)
      .max(productExportColumnKeys.length)
      .optional(),
    ids: z.array(z.string().min(1)).max(10000).optional(),
  })
  .optional();

export const productDetailInputSchema = z.object({
  productId: z.string(),
});

export const productPricingInputSchema = z.object({
  productId: z.string(),
  storeId: z.string().optional(),
});

export const productStorePricingInputSchema = z.object({
  productId: z.string(),
});

export const createProductInputSchema = z.object({
  idempotencyKey: z.string().min(8),
  sku: z.preprocess(
    (value) => (typeof value === "string" && value.trim().length === 0 ? undefined : value),
    z.string().min(2).optional(),
  ),
  name: z.string().min(2),
  storeId: z.string().optional(),
  category: z.string().optional(),
  categories: z.array(z.string()).optional(),
  baseUnitId: z.string().min(1),
  basePriceKgs: z.number().min(0).nullable().optional(),
  retailPriceKgs: z.number().min(0).nullable().optional(),
  wholesalePriceKgs: z.number().min(0).nullable().optional(),
  purchasePriceKgs: z.number().min(0).optional(),
  avgCostKgs: z.number().min(0).optional(),
  initialOnHand: z.number().multipleOf(0.001).min(0).optional(),
  minStock: z.number().multipleOf(0.001).min(0).optional(),
  description: z.string().optional(),
  photoUrl: z.string().min(1).optional(),
  images: z.array(productImageInputSchema).optional(),
  supplierId: z.string().optional(),
  barcodes: z.array(z.string()).optional(),
  barcodeTransfers: z.array(productBarcodeTransferInputSchema).max(100).optional(),
  isBundle: z.boolean().optional(),
  bundleComponents: z.array(productBundleComponentInputSchema).optional(),
  packs: z.array(productPackInputSchema).optional(),
  variants: z.array(productVariantInputSchema).optional(),
});

export const updateProductInputSchema = z.object({
  expectedUpdatedAt: z.string().datetime().optional(),
  expectedStorePriceVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  imagesOnly: z.boolean().optional(),
  productId: z.string(),
  storeId: z.string().optional(),
  sku: z.string().min(2),
  name: z.string().min(2),
  category: z.string().optional(),
  categories: z.array(z.string()).optional(),
  baseUnitId: z.string().min(1),
  basePriceKgs: z.number().min(0).nullable().optional(),
  storePriceKgs: z.number().min(0).optional(),
  retailPriceKgs: z.number().min(0).nullable().optional(),
  wholesalePriceKgs: z.number().min(0).nullable().optional(),
  purchasePriceKgs: z.number().min(0).optional(),
  avgCostKgs: z.number().min(0).optional(),
  minStock: z.number().multipleOf(0.001).min(0).optional(),
  description: z.string().optional(),
  photoUrl: z.string().min(1).optional(),
  images: z.array(productImageInputSchema).optional(),
  supplierId: z.string().nullable().optional(),
  barcodes: z.array(z.string()).optional(),
  barcodeTransfers: z.array(productBarcodeTransferInputSchema).max(100).optional(),
  isBundle: z.boolean().optional(),
  bundleComponents: z.array(productBundleComponentInputSchema).optional(),
  packs: z.array(productPackInputSchema).optional(),
  variants: z.array(productVariantInputSchema).optional(),
});

export const inlineUpdatePatchSchema = z
  .object({
    name: z.string().min(2).optional(),
    baseUnitId: z.string().min(1).optional(),
    basePriceKgs: z.number().min(0).nullable().optional(),
    avgCostKgs: z.number().min(0).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (Object.keys(value).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "invalidInput",
      });
    }
  });

export const inlineUpdateProductInputSchema = z.object({
  productId: z.string().min(1),
  patch: inlineUpdatePatchSchema,
});

export const duplicateProductInputSchema = z
  .object({
    idempotencyKey: z.string().min(8),
    productId: z.string().min(1),
    name: z.string().trim().min(2).max(300).optional(),
    sku: z.string().min(2).optional(),
    status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
    copyImages: z.boolean().optional(),
    copyInventory: z.boolean().optional(),
    copyDescription: z.boolean().optional(),
    copyCategory: z.boolean().optional(),
    copyOtherDetails: z.boolean().optional(),
    copyPrice: z.boolean().optional(),
    copyCost: z.boolean().optional(),
    copyVariants: z.boolean().optional(),
    copyCharacteristics: z.boolean().optional(),
    copySku: z.boolean().optional(),
    storeId: z.string().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.copyInventory && input.copyVariants === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["copyVariants"],
        message: "duplicateInventoryRequiresVariants",
      });
    }
  });

export const generateProductBarcodeInputSchema = z.object({
  productId: z.string().min(1),
  mode: barcodeGenerationModeEnum,
  force: z.boolean().optional(),
});

export const generateProductDescriptionInputSchema = z.object({
  name: z.string().max(300).optional(),
  category: z.string().max(200).optional(),
  isBundle: z.boolean().optional(),
  locale: productLocaleEnum.optional(),
  imageUrls: z.array(z.string().min(1)).min(1).max(6),
});

export const bulkGenerateProductBarcodesFilterSchema = z
  .object({
    productIds: z.array(z.string().min(1)).max(5000).optional(),
    search: z.string().optional(),
    category: z.string().optional(),
    type: productTypeFilterEnum.optional(),
    includeArchived: z.boolean().optional(),
    storeId: z.string().optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  })
  .optional();

export const bulkGenerateProductBarcodesInputSchema = z.object({
  mode: barcodeGenerationModeEnum,
  filter: bulkGenerateProductBarcodesFilterSchema,
});

export const bulkGenerateProductDescriptionsInputSchema = z.object({
  productIds: z.array(z.string().min(1)).min(1).max(25),
  locale: productLocaleEnum.optional(),
});

export const startProductDescriptionGenerationJobInputSchema = z.object({
  source: z.nativeEnum(ProductDescriptionGenerationSource),
  storeId: z.string().min(1).optional(),
  productIds: z.array(z.string().min(1)).min(1).max(5000),
  locale: productLocaleEnum.optional(),
  overwriteExisting: z.boolean().optional(),
});

export const productDescriptionGenerationJobInputSchema = z.object({
  jobId: z.string().min(1),
});

export const bulkUpdateProductCategoryInputSchema = z.object({
  productIds: z.array(z.string()).min(1),
  category: z.string().optional().nullable(),
  mode: bulkCategoryModeEnum.optional(),
});

export const arrangeClothingCategoriesInputSchema = z.object({
  productIds: z.array(z.string().min(1)).min(1).max(25),
});

export const importCsvRowSchema = z.object({
  sku: z.string().min(2),
  name: z.string().min(2).optional(),
  category: z.string().optional(),
  categories: z.array(z.string()).optional(),
  color: z.string().optional(),
  unit: z.string().min(1).optional(),
  description: z.string().optional(),
  photoUrl: z.string().optional(),
  images: z.array(productImageInputSchema).optional(),
  variants: z.array(productVariantInputSchema).optional(),
  barcodes: z.array(z.string()).optional(),
  basePriceKgs: z.number().min(0).optional(),
  wholesalePriceKgs: z.number().min(0).optional(),
  purchasePriceKgs: z.number().min(0).optional(),
  avgCostKgs: z.number().min(0).optional(),
  minStock: z.number().multipleOf(0.001).min(0).optional(),
  stockQty: z.number().multipleOf(0.001).min(0).optional(),
  sourceRowNumber: z.number().int().positive().optional(),
});

export const importProductsCsvInputSchema = z.object({
  idempotencyKey: z.string().min(8),
  initialImportChunk: z
    .object({ sessionId: z.string().min(1), chunkIndex: z.number().int().min(0).max(99) })
    .optional(),
  rows: z.array(importCsvRowSchema).min(1),
  source: importSourceEnum.optional(),
  storeId: z.string().min(1),
  mode: importModeEnum.optional(),
  updateMask: z.array(importUpdateFieldEnum).optional(),
  existingBehavior: productExistingBehaviorEnum.optional(),
  emptyValueBehavior: productEmptyValueBehaviorEnum.optional(),
  stockBehavior: productStockBehaviorEnum.optional(),
  rowActions: z
    .array(
      z.object({
        sourceRowNumber: z.number().int().positive(),
        action: productImportRowActionEnum,
        existingProductId: z.string().min(1).optional(),
      }),
    )
    .max(5_000)
    .optional(),
});

export const previewProductsImportCsvInputSchema = importProductsCsvInputSchema
  .omit({ idempotencyKey: true })
  .extend({
    previewLimit: z.number().int().min(0).max(500).optional(),
  });

export const productDuplicateDiagnosticsInputSchema = z.object({
  productId: z.string().optional(),
  sku: z.string().optional(),
  name: z.string().optional(),
  barcodes: z.array(z.string()).max(100).optional(),
});

export const archiveProductInputSchema = z.object({
  productId: z.string(),
});

export const deleteProductInputSchema = z
  .object({
    productId: z.string(),
    reviewToken: z.string().min(1).max(256).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .refine((input) => Boolean(input.reviewToken) === Boolean(input.idempotencyKey), {
    message: "invalidInput",
  });

export type ProductSortKey = z.infer<typeof productSortKeyEnum>;
export type ProductSortDirection = z.infer<typeof productSortDirectionEnum>;
export type ProductListInput = z.infer<typeof productListInputSchema>;
export type ProductBootstrapInput = z.infer<typeof productBootstrapInputSchema>;
export type ProductListIdsInput = z.infer<typeof productListIdsInputSchema>;
export type CreateProductInput = z.infer<typeof createProductInputSchema>;
export type UpdateProductInput = z.infer<typeof updateProductInputSchema>;
export type InlineUpdatePatchInput = z.infer<typeof inlineUpdatePatchSchema>;
export type InlineUpdateProductInput = z.infer<typeof inlineUpdateProductInputSchema>;
export type AssignProductsToStoreInput = z.infer<typeof assignProductsToStoreInputSchema>;
export type BulkGenerateProductBarcodesInput = z.infer<
  typeof bulkGenerateProductBarcodesInputSchema
>;
export type BulkGenerateProductDescriptionsInput = z.infer<
  typeof bulkGenerateProductDescriptionsInputSchema
>;
export type StartProductDescriptionGenerationJobInput = z.infer<
  typeof startProductDescriptionGenerationJobInputSchema
>;
export type BulkUpdateProductCategoryInput = z.infer<typeof bulkUpdateProductCategoryInputSchema>;
export type ArrangeClothingCategoriesInput = z.infer<typeof arrangeClothingCategoriesInputSchema>;
export type ImportProductsCsvInput = z.infer<typeof importProductsCsvInputSchema>;
export type PreviewProductsImportCsvInput = z.infer<typeof previewProductsImportCsvInputSchema>;
export type ImportCsvRowInput = z.infer<typeof importCsvRowSchema>;
export type ImportMode = z.infer<typeof importModeEnum>;
export type ImportUpdateField = z.infer<typeof importUpdateFieldEnum>;
export type ProductExistingBehavior = z.infer<typeof productExistingBehaviorEnum>;
export type ProductEmptyValueBehavior = z.infer<typeof productEmptyValueBehaviorEnum>;
export type ProductStockBehavior = z.infer<typeof productStockBehaviorEnum>;
export type ProductImportRowAction = z.infer<typeof productImportRowActionEnum>;
export type ProductDuplicateDiagnosticsInput = z.infer<
  typeof productDuplicateDiagnosticsInputSchema
>;
