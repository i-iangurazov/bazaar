import {
  getTransferAssortmentOptions,
  previewTransferAssortmentPreparation,
  applyTransferAssortmentPreparation,
  reconcileTransferAssortmentPreparation,
} from "@/server/services/transferAssortmentPreparation";
import {
  transferAssortmentPreparationSchema,
  transferAssortmentPreparationApplySchema,
} from "@/lib/transferAssortmentPreparation";
import { TRPCError } from "@trpc/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import {
  adminOrOrgOwnerProcedure,
  type AuthUser,
  adminProcedure,
  managerProcedure,
  managerReadProcedure,
  protectedProcedure,
  rateLimit,
  requirePermission,
  router,
} from "@/server/trpc/trpc";
import { logProfileSection } from "@/server/profiling/perf";
import { toTRPCError } from "@/server/trpc/errors";
import {
  adjustStock,
  setStockOnHand,
  archiveStockMovementDocument,
  bulkSetOnHand,
  editStockMovementDocument,
  getTransferDocumentRevision,
  postStockReceiving,
  postStockWriteOff,
  receiveStock,
  recomputeInventorySnapshots,
  transferStock,
} from "@/server/services/inventory";
import { previewStoreStockReset, resetStoreStock } from "@/server/services/inventoryStockReset";
import {
  editCompletedPosSale,
  editCompletedSaleReturn,
  getPosSale,
  getSaleReturn,
} from "@/server/services/pos";
import {
  decodeProductMovementDocumentKey,
  getProductMovementDocument,
  listProductMovementJournal,
  listProductMovementRecipientOptions,
  productMovementArchiveModes,
  productMovementDocumentTypes,
  productMovementPaymentStatuses,
  productMovementSortKeys,
} from "@/server/services/productMovements";
import { buildReorderSuggestion } from "@/server/services/reorderSuggestions";
import { getOrganizationPlan } from "@/server/services/planLimits";
import { setDefaultMinStock, setMinStock } from "@/server/services/reorderPolicies";
import {
  assertUserCanAccessStore,
  inventoryProductAccessWhere,
  resolveAccessibleStoreIds,
} from "@/server/services/storeAccess";
import { findRankedProductIds } from "@/server/services/products/searchSql";
import { normalizeProductSearchText } from "@/server/services/products/searchRelevance";
import { WRITE_OFF_REASONS } from "@/lib/inventory/writeOff";
import { inventoryAssortmentRowKey } from "@/lib/inventoryAssortmentRowKey";
import { resolveInventoryAssortmentProductIds } from "@/server/services/catalogSources";
import { getFeatureLockedErrorKey } from "@/server/billing/planCatalog";
import { getTransferLineContext } from "@/server/services/transferLineContext";
import { AppError } from "@/server/services/errors";
import { getProductStockCandidates } from "@/server/services/productStockIdentity";
import { reconcileTransferAttempt } from "@/server/services/transferRecovery";
import { getInventoryProductPresentation } from "@/server/services/inventoryProductPresentation";
import { listStockHistory, stockHistoryInput } from "@/server/services/stockHistory";
import { stockReceivingCommerceSchema, reviewedStockReceivingSchema } from "@/lib/stockReceivingCommerce";
import {
  previewStockReceiving,
  postReviewedStockReceiving,
  reconcileStockReceivingAttempt,
} from "@/server/services/stockReceivingCommerce";

const inventoryStockFilterSchema = z.enum([
  "all",
  "lowStock",
  "outOfStock",
  "negativeStock",
  "notInAssortment",
]);
const inventorySortKeySchema = z.enum([
  "sku",
  "image",
  "product",
  "onHand",
  "minStock",
  "lowStock",
  "onOrder",
  "suggestedOrder",
]);
const inventorySortDirectionSchema = z.enum(["asc", "desc"]);
const productMovementDocumentTypeSchema = z.enum(productMovementDocumentTypes);
const productMovementPaymentStatusSchema = z.enum(productMovementPaymentStatuses);
const productMovementArchiveModeSchema = z.enum(productMovementArchiveModes);
const productMovementSortKeySchema = z.enum(productMovementSortKeys);
const writeOffReasonSchema = z.enum(WRITE_OFF_REASONS);
type InventorySortKey = z.infer<typeof inventorySortKeySchema>;
type InventorySortDirection = z.infer<typeof inventorySortDirectionSchema>;

const inventoryListBaseInputSchema = z.object({
  storeId: z.string(),
  search: z.string().optional(),
  stockFilter: inventoryStockFilterSchema.optional().default("all"),
  includeAssortment: z.boolean().optional(),
  assortmentSourceKey: z.string().trim().min(1).max(200).optional(),
});

const inventoryListInputSchema = inventoryListBaseInputSchema.extend({
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(10).max(200).optional(),
  sortKey: inventorySortKeySchema.optional().default("product"),
  sortDirection: inventorySortDirectionSchema.optional().default("asc"),
});

const inventoryListIdsInputSchema = inventoryListBaseInputSchema;
const inventoryProductSearchFieldSchema = z.enum(["name", "sku", "barcode", "packBarcode"]);
type InventoryProductSearchField = z.infer<typeof inventoryProductSearchFieldSchema>;
const defaultInventoryProductSearchFields: InventoryProductSearchField[] = [
  "name",
  "sku",
  "barcode",
  "packBarcode",
];

const inventoryProductSearchInputSchema = z.object({
  storeId: z.string(),
  search: z.string().optional(),
  productId: z.string().trim().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  searchFields: z.array(inventoryProductSearchFieldSchema).optional(),
});

const productMovementEditLineSchema = z.object({
  lineId: z.string().min(1).optional().nullable(),
  customerOrderLineId: z.string().min(1).optional().nullable(),
  productId: z.string().min(1),
  variantId: z.string().optional().nullable(),
  quantity: z.number().multipleOf(0.001).positive(),
  unitPriceKgs: z.number().min(0).optional().nullable(),
  unitCostKgs: z.number().min(0).optional().nullable(),
});

const normalizeInventorySearchTokens = (search?: string | null) =>
  Array.from(
    new Set(
      normalizeProductSearchText(search)
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  ).slice(0, 8);

const buildInventoryProductSearchWhere = (
  searchTokens: string[],
  searchFields: InventoryProductSearchField[] = defaultInventoryProductSearchFields,
): Prisma.ProductWhereInput => {
  if (!searchTokens.length) {
    return {};
  }

  const enabledFields = new Set(searchFields);
  return {
    AND: searchTokens.map((token) => {
      const or: Prisma.ProductWhereInput[] = [];
      if (enabledFields.has("name")) {
        or.push({ name: { contains: token, mode: "insensitive" as const } });
      }
      if (enabledFields.has("sku")) {
        or.push({ sku: { contains: token, mode: "insensitive" as const } });
      }
      if (enabledFields.has("barcode")) {
        or.push({
          barcodes: {
            some: { value: { contains: token, mode: "insensitive" as const } },
          },
        });
      }
      if (enabledFields.has("packBarcode")) {
        or.push({
          packs: {
            some: { packBarcode: { contains: token, mode: "insensitive" as const } },
          },
        });
      }
      return or.length ? { OR: or } : { id: { in: [] } };
    }),
  };
};

const buildInventorySnapshotWhere = (
  input: z.infer<typeof inventoryListIdsInputSchema>,
): Prisma.InventorySnapshotWhereInput => {
  const searchTokens = normalizeInventorySearchTokens(input.search);
  return {
    storeId: input.storeId,
    ...(input.stockFilter === "negativeStock" ? { onHand: { lt: 0 } } : {}),
    ...(input.stockFilter === "outOfStock" ? { onHand: { equals: 0 } } : {}),
    product: {
      isDeleted: false,
      ...inventoryProductAccessWhere(input.storeId),
      ...(input.stockFilter === "notInAssortment"
        ? { storeProducts: { none: { storeId: input.storeId, isActive: true } } }
        : {}),
      ...buildInventoryProductSearchWhere(searchTokens),
    },
  };
};

const resolveInventorySourceProductIds = async (
  input: z.infer<typeof inventoryListIdsInputSchema>,
  user: AuthUser,
  canUseAssortments?: boolean,
) => {
  if (!input.assortmentSourceKey) return undefined;
  if (user.role !== "ADMIN" && !user.isOrgOwner) {
    throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
  }
  const enabled = canUseAssortments ??
    (await getOrganizationPlan(user.organizationId)).entitlements.features.assortments;
  if (!enabled) {
    throw new TRPCError({ code: "FORBIDDEN", message: getFeatureLockedErrorKey("assortments") });
  }
  return resolveInventoryAssortmentProductIds(user.organizationId, input.storeId, input.assortmentSourceKey);
};

const buildInventoryRowsSource = (
  input: z.infer<typeof inventoryListIdsInputSchema>,
  organizationId: string,
) => {
  if (!input.includeAssortment || input.stockFilter === "negativeStock" || input.stockFilter === "notInAssortment") {
    return Prisma.sql`"InventorySnapshot"`;
  }

  // A missing stock balance is a read-only zero for the selected store.
  return Prisma.sql`
    (
      SELECT id, "storeId", "productId", "variantId", "variantKey", "onHand", "onOrder", "updatedAt"
      FROM "InventorySnapshot"
      WHERE "storeId" = ${input.storeId}
      UNION ALL
      SELECT NULL::text, assigned."storeId", assigned."productId", variant."id",
        COALESCE(variant."id", 'BASE'), 0::double precision, 0::double precision, assigned."updatedAt"
      FROM "StoreProduct" assigned
      LEFT JOIN "ProductVariant" variant
        ON variant."productId" = assigned."productId" AND variant."isActive"
      LEFT JOIN LATERAL (
        SELECT TRUE AS present
        FROM "InventorySnapshot" existing
        WHERE existing."storeId" = assigned."storeId"
          AND existing."productId" = assigned."productId"
          AND existing."variantKey" = COALESCE(variant."id", 'BASE')
        LIMIT 1
      ) stocked ON true
      WHERE assigned."organizationId" = ${organizationId}
        AND assigned."storeId" = ${input.storeId}
        AND assigned."isActive"
        AND stocked.present IS NULL
    )
  `;
};

const buildInventorySnapshotSql = (
  input: z.infer<typeof inventoryListIdsInputSchema>,
  organizationId: string,
  includeForecast = false,
  sourceProductIds?: string[],
) => {
  const searchTokens = normalizeInventorySearchTokens(input.search);
  const searchSql = searchTokens.reduce<Prisma.Sql>((sql, token) => {
    const searchPattern = `%${token}%`;
    return Prisma.sql`${sql}
      AND (
        p."name" ILIKE ${searchPattern}
        OR p."sku" ILIKE ${searchPattern}
        OR EXISTS (
          SELECT 1 FROM "ProductBarcode" b
          WHERE b."productId" = p."id" AND b."value" ILIKE ${searchPattern}
        )
        OR EXISTS (
          SELECT 1 FROM "ProductPack" pack
          WHERE pack."productId" = p."id" AND pack."packBarcode" ILIKE ${searchPattern}
        )
      )
    `;
  }, Prisma.empty);

  // Use unique-key lookups so a large newly attached assortment does not
  // rescan the combined stock rows once per product with stale table statistics.
  const productJoins = input.includeAssortment || sourceProductIds !== undefined
    ? Prisma.sql`
      JOIN LATERAL (
        SELECT id, name, sku, "photoUrl", "organizationId", "isDeleted"
        FROM "Product" WHERE id = s."productId" LIMIT 1
      ) p ON true
      LEFT JOIN LATERAL (
        SELECT id, "organizationId", "isActive", "isHidden"
        FROM "StoreProduct"
        WHERE "storeId" = s."storeId" AND "productId" = s."productId"
        LIMIT 1
      ) sp ON true
    `
    : Prisma.sql`
      JOIN "Product" p ON p."id" = s."productId"
      LEFT JOIN "StoreProduct" sp
        ON sp."storeId" = s."storeId"
       AND sp."productId" = s."productId"
    `;

  return Prisma.sql`
    FROM ${buildInventoryRowsSource(input, organizationId)} s
    JOIN "Store" store ON store."id" = s."storeId" AND store."organizationId" = ${organizationId}
    ${productJoins}
    LEFT JOIN "ReorderPolicy" rp
      ON rp."storeId" = s."storeId"
     AND rp."productId" = s."productId"
    ${
      includeForecast
        ? Prisma.sql`
          LEFT JOIN LATERAL (
            SELECT forecast_row.*
            FROM "ForecastSnapshot" forecast_row
            WHERE forecast_row."storeId" = s."storeId"
              AND forecast_row."productId" = s."productId"
            ORDER BY forecast_row."generatedAt" DESC, forecast_row.id DESC
            LIMIT 1
          ) forecast ON true
        `
        : Prisma.empty
    }
    WHERE s."storeId" = ${input.storeId}
      AND p."organizationId" = ${organizationId}
      AND (sp."organizationId" = ${organizationId} OR sp.id IS NULL)
      AND (sp."isActive" = true OR sp."isHidden" = true OR store."catalogSourcesConfigured")
      ${sourceProductIds === undefined ? Prisma.empty : Prisma.sql`
        AND p."id" = ANY(${sourceProductIds}::text[])
        AND sp."isActive" = true
      `}
      ${input.stockFilter === "notInAssortment" ? Prisma.sql`AND sp."isActive" IS DISTINCT FROM true` : Prisma.empty}
      AND p."isDeleted" = false
      ${input.stockFilter === "negativeStock" ? Prisma.sql`AND s."onHand" < 0` : Prisma.empty}
      ${input.stockFilter === "outOfStock" ? Prisma.sql`AND s."onHand" = 0` : Prisma.empty}
      ${
        input.stockFilter === "lowStock"
          ? Prisma.sql`
            AND rp."minStock" > 0
            AND s."onHand" <= rp."minStock"
            AND s."onHand" >= 0
          `
          : Prisma.empty
      }
      ${searchSql}
  `;
};

const buildLowStockSnapshotSql = (
  input: z.infer<typeof inventoryListIdsInputSchema>,
  organizationId: string,
) => buildInventorySnapshotSql({ ...input, stockFilter: "lowStock" }, organizationId);

const fullSortInventoryKeys = new Set<InventorySortKey>(["minStock", "lowStock", "suggestedOrder"]);

const getInventorySnapshotOrderBy = (
  sortKey: InventorySortKey,
  sortDirection: InventorySortDirection,
): Prisma.InventorySnapshotOrderByWithRelationInput[] => {
  const nameFallback: Prisma.InventorySnapshotOrderByWithRelationInput[] = [
    { product: { name: "asc" } },
    { variantKey: "asc" },
    { id: "asc" },
  ];

  switch (sortKey) {
    case "sku":
      return [{ product: { sku: sortDirection } }, ...nameFallback];
    case "image":
      return [
        { product: { images: { _count: sortDirection } } },
        { product: { photoUrl: sortDirection } },
        { product: { name: sortDirection } },
        { product: { sku: sortDirection } },
        { variantKey: sortDirection },
        { id: sortDirection },
      ];
    case "onHand":
      return [{ onHand: sortDirection }, ...nameFallback];
    case "onOrder":
      return [{ onOrder: sortDirection }, ...nameFallback];
    case "product":
    default:
      return [
        { product: { name: sortDirection } },
        { variantKey: sortDirection },
        { product: { sku: "asc" } },
        { id: "asc" },
      ];
  }
};

const getLowStockOrderSql = (sortKey: InventorySortKey, sortDirection: InventorySortDirection) => {
  const direction = sortDirection === "desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  switch (sortKey) {
    case "sku":
      return Prisma.sql`ORDER BY p."sku" ${direction}, p."name" ASC, s."variantKey" ASC, s."id" ASC`;
    case "image":
      return Prisma.sql`
        ORDER BY CASE WHEN (
          (NULLIF(TRIM(COALESCE(p."photoUrl", '')), '') IS NOT NULL AND p."photoUrl" NOT LIKE 'data:image/%')
          OR EXISTS (
            SELECT 1 FROM "ProductImage" pi
            WHERE pi."productId" = p."id" AND pi."url" NOT LIKE 'data:image/%'
          )
        ) THEN 1 ELSE 0 END ${direction},
        p."name" ${direction},
        p."sku" ${direction},
        s."variantKey" ${direction},
        s."id" ${direction}
      `;
    case "onHand":
      return Prisma.sql`ORDER BY s."onHand" ${direction}, p."name" ASC, s."variantKey" ASC, s."id" ASC`;
    case "onOrder":
      return Prisma.sql`ORDER BY s."onOrder" ${direction}, p."name" ASC, s."variantKey" ASC, s."id" ASC`;
    case "product":
    default:
      return Prisma.sql`ORDER BY p."name" ${direction}, s."variantKey" ${direction}, p."sku" ASC, s."id" ASC`;
  }
};

const getAdvancedInventoryOrderSql = (
  sortKey: Extract<InventorySortKey, "minStock" | "lowStock" | "suggestedOrder">,
  sortDirection: InventorySortDirection,
) => {
  const direction = sortDirection === "desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const sortExpression =
    sortKey === "minStock"
      ? Prisma.sql`COALESCE(rp."minStock", 0)`
      : sortKey === "lowStock"
        ? Prisma.sql`CASE
            WHEN COALESCE(rp."minStock", 0) > 0 AND s."onHand" <= rp."minStock"
            THEN 1 ELSE 0
          END`
        : Prisma.sql`CASE
            WHEN rp.id IS NULL OR forecast.id IS NULL THEN 0
            ELSE GREATEST(
              0,
              CEIL(
                forecast."p90Daily" * rp."leadTimeDays"
                + (rp."safetyStockDays" + rp."reviewPeriodDays") * forecast."p50Daily"
                - (s."onHand" + s."onOrder")
              )
            )
          END`;

  return Prisma.sql`
    ORDER BY ${sortExpression} ${direction},
      p."name" ${direction},
      p."sku" ${direction},
      s."variantKey" ${direction},
      s.id ${direction}
  `;
};

const getAssortmentInventoryOrderSql = (
  stockFilter: z.infer<typeof inventoryStockFilterSchema>,
  sortKey: InventorySortKey,
  sortDirection: InventorySortDirection,
) => {
  if (sortKey === "minStock" || sortKey === "lowStock" || sortKey === "suggestedOrder") {
    return getAdvancedInventoryOrderSql(sortKey, sortDirection);
  }

  if (sortKey === "image" && stockFilter !== "lowStock") {
    const direction = sortDirection === "desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    return Prisma.sql`
      ORDER BY (SELECT COUNT(*) FROM "ProductImage" pi WHERE pi."productId" = p."id") ${direction},
        p."photoUrl" ${direction}, p."name" ${direction}, p."sku" ${direction},
        s."variantKey" ${direction}, s."id" ${direction}
    `;
  }

  return getLowStockOrderSql(sortKey, sortDirection);
};

const inventoryProductSelect = (storeId: string, organizationId: string) =>
  ({
    id: true,
    supplierId: true,
    sku: true,
    name: true,
    basePriceKgs: true,
    baseUnitId: true,
    photoUrl: true,
    baseUnit: true,
    packs: {
      select: {
        id: true,
        packName: true,
        packBarcode: true,
        multiplierToBase: true,
        allowInPurchasing: true,
        allowInReceiving: true,
      },
    },
    images: {
      where: {
        url: {
          not: { startsWith: "data:image/" },
        },
      },
      select: { id: true, url: true, position: true },
      orderBy: { position: "asc" as const },
      take: 1,
    },
    barcodes: {
      select: { value: true },
      take: 5,
    },
    productCosts: {
      where: { organizationId },
      select: { variantKey: true, avgCostKgs: true },
    },
    storePrices: {
      where: { organizationId, storeId },
      select: { variantKey: true, priceKgs: true },
    },
  }) as const;

const inventoryListSnapshotSelect = (storeId: string, organizationId: string) => ({
  id: true,
  storeId: true,
  productId: true,
  variantId: true,
  variantKey: true,
  onHand: true,
  version: true,
  onOrder: true,
  allowNegativeStock: true,
  updatedAt: true,
  product: {
    select: {
      id: true,
      supplierId: true,
      sku: true,
      name: true,
      basePriceKgs: true,
      baseUnitId: true,
      photoUrl: true,
      baseUnit: true,
      _count: {
        select: {
          storeProducts: { where: { storeId, organizationId, isActive: true } },
          variants: { where: { isActive: true } },
        },
      },
      packs: {
        select: {
          id: true,
          packName: true,
          multiplierToBase: true,
          allowInPurchasing: true,
          allowInReceiving: true,
        },
      },
      images: {
        where: {
          url: {
            not: { startsWith: "data:image/" },
          },
        },
        select: { id: true, url: true, position: true },
        orderBy: { position: "asc" as const },
        take: 1,
      },
      barcodes: {
        select: { value: true },
        take: 5,
      },
    },
  },
  variant: {
    select: {
      id: true,
      name: true,
    },
  },
}) satisfies Prisma.InventorySnapshotSelect;

type InventoryListSnapshot = Prisma.InventorySnapshotGetPayload<{
  select: ReturnType<typeof inventoryListSnapshotSelect>;
}>;

type InventoryRowIdentity = {
  id: string | null;
  productId: string;
  variantId: string | null;
};

type AssortmentInventoryRow = InventoryRowIdentity & {
  variantKey: string;
  updatedAt: Date;
  allowNegativeStock: boolean;
};

const getInventoryRowKey = (row: InventoryRowIdentity) =>
  row.id ?? inventoryAssortmentRowKey(row.productId, row.variantId);

const readAssortmentInventoryPage = async (
  db: Prisma.TransactionClient,
  input: z.infer<typeof inventoryListInputSchema>,
  organizationId: string,
  sourceProductIds: string[] | undefined,
  page: number,
  pageSize: number,
) => {
  const { storeId, sortKey, sortDirection, stockFilter } = input;
  const scopedRows = buildInventorySnapshotSql(input, organizationId, false, sourceProductIds);
  const sortedRows = sortKey === "suggestedOrder"
    ? buildInventorySnapshotSql(input, organizationId, true, sourceProductIds)
    : scopedRows;
  const [countRows, rows] = await Promise.all([
    db.$queryRaw<Array<{ count: number }>>(Prisma.sql`SELECT COUNT(*)::int AS count ${scopedRows}`),
    db.$queryRaw<AssortmentInventoryRow[]>(Prisma.sql`
      SELECT s."id", s."productId", s."variantId", s."variantKey", s."updatedAt", store."allowNegativeStock"
      ${sortedRows}
      ${getAssortmentInventoryOrderSql(stockFilter, sortKey, sortDirection)}, s."productId" ASC
      LIMIT ${pageSize}
      OFFSET ${(page - 1) * pageSize}
    `),
  ]);
  const select = inventoryListSnapshotSelect(storeId, organizationId);
  const actualIds = rows.flatMap((row) => row.id === null ? [] : [row.id]);
  const placeholders = rows.filter((row) => row.id === null);
  const productIds = [...new Set(placeholders.map((row) => row.productId))];
  const variantIds = placeholders.flatMap((row) => row.variantId === null ? [] : [row.variantId]);
  const [actual, products] = await Promise.all([
    actualIds.length
      ? db.inventorySnapshot.findMany({ where: { storeId, id: { in: actualIds } }, select })
      : [],
    productIds.length
      ? db.product.findMany({
        where: { organizationId, isDeleted: false, id: { in: productIds } },
        select: {
          ...select.product.select,
          variants: { where: { id: { in: variantIds } }, select: select.variant.select },
        },
      })
      : [],
  ]);
  const actualById = new Map(actual.map((snapshot) => [snapshot.id, snapshot]));
  const productsById = new Map(products.map(({ variants, ...product }) => [
    product.id, { product, variants: new Map(variants.map((variant) => [variant.id, variant])) },
  ]));
  const placeholderKeys = new Set<string>();
  const snapshots = rows.flatMap((row): InventoryListSnapshot[] => {
    if (row.id !== null) {
      const snapshot = actualById.get(row.id);
      return snapshot ? [snapshot] : [];
    }
    const product = productsById.get(row.productId);
    if (!product) return [];
    const id = getInventoryRowKey(row);
    placeholderKeys.add(id);
    return [{
      id,
      storeId,
      productId: row.productId,
      variantId: row.variantId,
      variantKey: row.variantKey,
      onHand: 0,
      onOrder: 0,
      version: 0,
      allowNegativeStock: row.allowNegativeStock,
      updatedAt: row.updatedAt,
      product: product.product,
      variant: row.variantId === null ? null : product.variants.get(row.variantId) ?? null,
    }];
  });

  return { total: Number(countRows[0]?.count ?? 0), snapshots, placeholderKeys };
};

export const inventoryRouter = router({
  transferAssortmentOptions: adminOrOrgOwnerProcedure
    .input(
      z
        .object({
          fromStoreId: z.string().min(1),
          toStoreId: z.string().min(1),
          productIds: z.array(z.string().min(1)).min(1).max(500),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await getTransferAssortmentOptions({
          ...input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
  previewTransferAssortment: adminOrOrgOwnerProcedure
    .input(transferAssortmentPreparationSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await previewTransferAssortmentPreparation({
          change: input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
  applyTransferAssortment: adminOrOrgOwnerProcedure
    .input(transferAssortmentPreparationApplySchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await applyTransferAssortmentPreparation({
          ...input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
  reconcileTransferAssortment: adminOrOrgOwnerProcedure
    .input(transferAssortmentPreparationApplySchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await reconcileTransferAssortmentPreparation({
          ...input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  list: protectedProcedure.input(inventoryListInputSchema).query(async ({ ctx, input }) => {
    const features = (await getOrganizationPlan(ctx.user.organizationId)).entitlements.features;
    const canPlan = features.replenishment;
    if (input.sortKey === "suggestedOrder" && !canPlan)
      throw new TRPCError({ code: "FORBIDDEN", message: "featureLockedPlan" });
    const page = input.page ?? 1;
    const pageSize = input.pageSize ?? 25;
    const sortKey = input.sortKey;
    const sortDirection = input.sortDirection;
    const useFullSort = fullSortInventoryKeys.has(sortKey);
    const storeAccessStartedAt = Date.now();
    await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId).catch((error) => {
      throw toTRPCError(error);
    });
    const sourceProductIds = await resolveInventorySourceProductIds(input, ctx.user, features.assortments);
    logProfileSection({
      logger: ctx.logger,
      scope: "inventory.list",
      section: "storeAccess",
      startedAt: storeAccessStartedAt,
      details: {
        hasStoreId: true,
      },
    });

    const where = buildInventorySnapshotWhere(input);
    const snapshotSelect = inventoryListSnapshotSelect(input.storeId, ctx.user.organizationId);
    const primaryReadsStartedAt = Date.now();
    let total = 0;
    let snapshots: InventoryListSnapshot[] = [];
    let placeholderKeys: Set<string> | undefined;
    if (input.includeAssortment || sourceProductIds !== undefined) {
      ({ total, snapshots, placeholderKeys } = await ctx.prisma.$transaction(
        (tx) => readAssortmentInventoryPage(tx, input, ctx.user.organizationId, sourceProductIds, page, pageSize),
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      ));
    } else if (useFullSort) {
      const advancedCountSql = buildInventorySnapshotSql(input, ctx.user.organizationId);
      const advancedSortSql = buildInventorySnapshotSql(
        input,
        ctx.user.organizationId,
        sortKey === "suggestedOrder",
      );
      const [countRows, idRows] = await Promise.all([
        ctx.prisma.$queryRaw<Array<{ count: number | bigint }>>(
          Prisma.sql`SELECT COUNT(*)::int AS count ${advancedCountSql}`,
        ),
        ctx.prisma.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`
            SELECT s.id
            ${advancedSortSql}
            ${getAdvancedInventoryOrderSql(
              sortKey as Extract<InventorySortKey, "minStock" | "lowStock" | "suggestedOrder">,
              sortDirection,
            )}
            LIMIT ${pageSize}
            OFFSET ${(page - 1) * pageSize}
          `,
        ),
      ]);
      total = Number(countRows[0]?.count ?? 0);
      const snapshotIds = idRows.map((row) => row.id);
      if (snapshotIds.length) {
        const unorderedSnapshots = await ctx.prisma.inventorySnapshot.findMany({
          where: { id: { in: snapshotIds } },
          select: snapshotSelect,
        });
        const snapshotMap = new Map(unorderedSnapshots.map((snapshot) => [snapshot.id, snapshot]));
        snapshots = snapshotIds
          .map((snapshotId) => snapshotMap.get(snapshotId))
          .filter(
            (
              snapshot,
            ): snapshot is Prisma.InventorySnapshotGetPayload<{
              select: typeof snapshotSelect;
            }> => Boolean(snapshot),
          );
      }
    } else if (input.stockFilter === "lowStock") {
      const lowStockSql = buildLowStockSnapshotSql(input, ctx.user.organizationId);
      const [countRows, idRows] = await Promise.all([
        ctx.prisma.$queryRaw<Array<{ count: number | bigint }>>(
          Prisma.sql`SELECT COUNT(*)::int AS count ${lowStockSql}`,
        ),
        ctx.prisma.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`
            SELECT s."id"
            ${lowStockSql}
            ${getLowStockOrderSql(sortKey, sortDirection)}
            LIMIT ${pageSize}
            OFFSET ${(page - 1) * pageSize}
          `,
        ),
      ]);
      total = Number(countRows[0]?.count ?? 0);
      const snapshotIds = idRows.map((row) => row.id);
      if (snapshotIds.length) {
        const unorderedSnapshots = await ctx.prisma.inventorySnapshot.findMany({
          where: { id: { in: snapshotIds } },
          select: snapshotSelect,
        });
        const snapshotMap = new Map(unorderedSnapshots.map((snapshot) => [snapshot.id, snapshot]));
        snapshots = snapshotIds
          .map((snapshotId) => snapshotMap.get(snapshotId))
          .filter(
            (
              snapshot,
            ): snapshot is Prisma.InventorySnapshotGetPayload<{
              select: typeof snapshotSelect;
            }> => Boolean(snapshot),
          );
      }
    } else {
      [total, snapshots] = await Promise.all([
        ctx.prisma.inventorySnapshot.count({ where }),
        ctx.prisma.inventorySnapshot.findMany({
          where,
          select: snapshotSelect,
          orderBy: getInventorySnapshotOrderBy(sortKey, sortDirection),
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
      ]);
    }
    logProfileSection({
      logger: ctx.logger,
      scope: "inventory.list",
      section: "primaryReads",
      startedAt: primaryReadsStartedAt,
      details: {
        total,
        page,
        pageSize,
        snapshots: snapshots.length,
        hasSearch: Boolean(input.search?.trim()),
        stockFilter: input.stockFilter,
        sortKey,
        sortDirection,
        useFullSort,
      },
    });

    const productIds = snapshots.map((snapshot) => snapshot.productId);
    const enrichmentReadsStartedAt = Date.now();
    const [policies, forecasts] =
      productIds.length > 0
        ? await Promise.all([
            ctx.prisma.reorderPolicy.findMany({
              where: { storeId: input.storeId, productId: { in: productIds } },
            }),
            canPlan
              ? ctx.prisma.forecastSnapshot.findMany({
                  where: { storeId: input.storeId, productId: { in: productIds } },
                  orderBy: { generatedAt: "desc" },
                  distinct: ["productId"],
                })
              : Promise.resolve([]),
          ])
        : [[], []];
    logProfileSection({
      logger: ctx.logger,
      scope: "inventory.list",
      section: "enrichmentReads",
      startedAt: enrichmentReadsStartedAt,
      details: {
        productIds: productIds.length,
        policies: policies.length,
        forecasts: forecasts.length,
      },
    });

    const policyMap = new Map(policies.map((policy) => [policy.productId, policy]));
    const forecastMap = new Map(forecasts.map((forecast) => [forecast.productId, forecast]));

    const items = snapshots.map((snapshot) => {
      const policy = policyMap.get(snapshot.productId) ?? null;
      const minStock = policy?.minStock ?? 0;
      const { _count, ...product } = snapshot.product;
      return {
        snapshot: { ...snapshot, product },
        product,
        variant: snapshot.variant,
        inAssortment: _count.storeProducts > 0,
        isBaseVariantRow: snapshot.variantId === null && _count.variants > 0,
        isAssortmentPlaceholder: placeholderKeys?.has(snapshot.id) ?? false,
        minStock,
        lowStock: minStock > 0 && snapshot.onHand <= minStock,
        reorder: canPlan
          ? buildReorderSuggestion(snapshot, policy, forecastMap.get(snapshot.productId) ?? null)
          : null,
      };
    });

    return { storeId: input.storeId, items, total, page, pageSize };
  }),

  cardsWithoutStockRows: protectedProcedure
    .input(
      z.object({
        storeId: z.string().min(1),
        search: z.string().optional(),
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(10).max(200).default(25),
        includeItems: z.boolean().default(false),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { storeId, page, pageSize, includeItems, search } = input;
      await assertUserCanAccessStore(ctx.prisma, ctx.user, storeId);
      const organizationId = ctx.user.organizationId;
      const where: Prisma.ProductWhereInput = {
        organizationId,
        isDeleted: false,
        storeProducts: { some: { organizationId, storeId, isActive: true } },
        inventorySnapshots: { none: { storeId } },
        ...buildInventoryProductSearchWhere(normalizeInventorySearchTokens(search)),
      };
      const count = ctx.prisma.product.count({ where });
      if (!includeItems) {
        return { storeId, total: await count, items: [], page, pageSize };
      }
      const [total, items] = await ctx.prisma.$transaction(
        [
          count,
          ctx.prisma.product.findMany({
            where,
            select: { id: true, name: true, sku: true },
            orderBy: [{ name: "asc" }, { sku: "asc" }, { id: "asc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
        ],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
      return { storeId, total, items, page, pageSize };
    }),

  listIds: protectedProcedure.input(inventoryListIdsInputSchema).query(async ({ ctx, input }) => {
    await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId).catch((error) => {
      throw toTRPCError(error);
    });
    const sourceProductIds = await resolveInventorySourceProductIds(input, ctx.user);

    if (input.includeAssortment || sourceProductIds !== undefined) {
      const rows = await ctx.prisma.$queryRaw<InventoryRowIdentity[]>(Prisma.sql`
        SELECT s."id", s."productId", s."variantId"
        ${buildInventorySnapshotSql(input, ctx.user.organizationId, false, sourceProductIds)}
        ORDER BY p."name" ASC, s."variantKey" ASC, p."sku" ASC, s."id" ASC, s."productId" ASC
      `);
      return rows.map(getInventoryRowKey);
    }

    if (input.stockFilter === "lowStock") {
      const rows = await ctx.prisma.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`
          SELECT s."id"
          ${buildLowStockSnapshotSql(input, ctx.user.organizationId)}
          ORDER BY p."name" ASC, s."variantKey" ASC
        `,
      );
      return rows.map((row) => row.id);
    }

    const where = buildInventorySnapshotWhere(input);

    const rows = await ctx.prisma.inventorySnapshot.findMany({
      where,
      select: { id: true },
      orderBy: { product: { name: "asc" } },
    });
    return rows.map((row) => row.id);
  }),

  searchProducts: protectedProcedure
    .input(inventoryProductSearchInputSchema)
    .query(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
      } catch (error) {
        throw toTRPCError(error);
      }

      const searchTokens = normalizeInventorySearchTokens(input.search);
      const limit = input.limit ?? 25;
      const where = {
        organizationId: ctx.user.organizationId,
        isDeleted: false,
        ...inventoryProductAccessWhere(input.storeId),
        ...(input.productId
          ? { id: input.productId }
          : buildInventoryProductSearchWhere(searchTokens, input.searchFields)),
      };

      const rankedIds =
        input.search?.trim() && !input.productId
          ? await findRankedProductIds({
              prisma: ctx.prisma,
              organizationId: ctx.user.organizationId,
              query: input.search,
              limit,
              fields: input.searchFields,
              storeIds: [input.storeId],
              inventoryStoreId: input.storeId,
              matchTokensAcrossFields: true,
            })
          : null;
      const products = await ctx.prisma.product.findMany({
        where: rankedIds ? { ...where, id: { in: rankedIds } } : where,
        select: {
          ...inventoryProductSelect(input.storeId, ctx.user.organizationId),
          inventorySnapshots: {
            where: { storeId: input.storeId },
            select: {
              id: true,
              storeId: true,
              productId: true,
              variantId: true,
              variantKey: true,
              onHand: true,
              version: true,
              onOrder: true,
              allowNegativeStock: true,
              updatedAt: true,
            },
            orderBy: [{ variantKey: "asc" }, { id: "asc" }],
          },
          variants: {
            where: { isActive: true },
            select: { id: true, name: true },
          },
        },
        orderBy: [{ name: "asc" }, { sku: "asc" }, { id: "asc" }],
        take: limit,
      });

      const positions = new Map(rankedIds?.map((id, index) => [id, index]));
      if (rankedIds)
        products.sort((a, b) => (positions.get(a.id) ?? 0) - (positions.get(b.id) ?? 0));
      return products.flatMap((product) => {
        // Inactive variants cannot be posted by any stock writer. Do not render
        // their historical snapshots as indistinguishable base-product choices.
        const activeVariantIds = new Set(product.variants.map((variant) => variant.id));
        const eligibleSnapshots = product.inventorySnapshots.filter(
          (snapshot) => snapshot.variantId === null || activeVariantIds.has(snapshot.variantId),
        );
        if (product.inventorySnapshots.length && !eligibleSnapshots.length) return [];
        const snapshots = product.inventorySnapshots.length
          ? eligibleSnapshots
          : [
              {
                id: `synthetic:${input.storeId}:${product.id}:BASE`,
                storeId: input.storeId,
                productId: product.id,
                variantId: null,
                variantKey: "BASE",
                onHand: 0,
                version: 0,
                onOrder: 0,
                allowNegativeStock: false,
                updatedAt: new Date(0),
              },
            ];
        return snapshots.map((snapshot) => {
          const variantKey = snapshot.variantKey;
          const cost =
            product.productCosts.find((item) => item.variantKey === variantKey) ??
            product.productCosts.find((item) => item.variantKey === "BASE") ??
            null;
          const price =
            product.storePrices.find((item) => item.variantKey === variantKey) ??
            product.storePrices.find((item) => item.variantKey === "BASE") ??
            null;
          const resultProduct = {
            id: product.id,
            supplierId: product.supplierId,
            sku: product.sku,
            name: product.name,
            basePriceKgs: product.basePriceKgs,
            baseUnitId: product.baseUnitId,
            photoUrl: product.photoUrl,
            baseUnit: product.baseUnit,
            packs: product.packs,
            images: product.images,
            barcodes: product.barcodes,
          };
          const variant =
            snapshot.variantId === null
              ? null
              : (product.variants.find((item) => item.id === snapshot.variantId) ?? null);
          return {
            snapshot,
            product: resultProduct,
            variant,
            primaryBarcode: resultProduct.barcodes[0]?.value ?? null,
            unitCostKgs: cost ? Number(cost.avgCostKgs) : null,
            priceKgs:
              price?.priceKgs != null
                ? Number(price.priceKgs)
                : resultProduct.basePriceKgs
                  ? Number(resultProduct.basePriceKgs)
                  : null,
          };
        });
      });
    }),

  productIdsBySnapshotIds: protectedProcedure
    .input(z.object({ snapshotIds: z.array(z.string()).min(1).max(10_000) }))
    .query(async ({ ctx, input }) => {
      const snapshotIds = Array.from(new Set(input.snapshotIds.filter(Boolean)));
      if (!snapshotIds.length) {
        return [];
      }
      const accessibleStoreIds = await resolveAccessibleStoreIds(ctx.prisma, ctx.user);
      const rows = await ctx.prisma.inventorySnapshot.findMany({
        where: {
          id: { in: snapshotIds },
          storeId: { in: accessibleStoreIds },
          store: { organizationId: ctx.user.organizationId },
          product: { isDeleted: false },
        },
        select: { productId: true },
      });
      return Array.from(new Set(rows.map((row) => row.productId)));
    }),

  stockHistory: protectedProcedure.input(stockHistoryInput).query(async ({ ctx, input }) => {
    try {
      return await listStockHistory(ctx.prisma, ctx.user, input);
    } catch (error) {
      throw toTRPCError(error);
    }
  }),

  movements: protectedProcedure
    .input(
      z.object({
        storeId: z.string(),
        productId: z.string(),
        variantId: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);

      const product = await ctx.prisma.product.findUnique({ where: { id: input.productId } });
      if (!product || product.organizationId !== ctx.user.organizationId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "productAccessDenied" });
      }

      return ctx.prisma.stockMovement.findMany({
        where: {
          storeId: input.storeId,
          productId: input.productId,
          ...(input.variantId ? { variantId: input.variantId } : {}),
        },
        include: {
          createdBy: { select: { name: true, email: true } },
          variant: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
    }),

  productMovements: protectedProcedure
    .input(
      z
        .object({
          search: z.string().trim().max(200).optional(),
          dateFrom: z.string().trim().max(40).optional(),
          dateTo: z.string().trim().max(40).optional(),
          type: productMovementDocumentTypeSchema.optional(),
          status: z.string().trim().max(40).optional(),
          paymentStatus: productMovementPaymentStatusSchema.optional(),
          orderStatus: z.string().trim().max(40).optional(),
          storeId: z.string().trim().optional(),
          authorId: z.string().trim().optional(),
          authorSearch: z.string().trim().max(120).optional(),
          senderSearch: z.string().trim().max(160).optional(),
          recipientSearch: z.string().trim().max(160).optional(),
          includePendingSales: z.boolean().optional(),
          archiveMode: productMovementArchiveModeSchema.optional(),
          page: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(10).max(100).optional(),
          sortBy: productMovementSortKeySchema.optional(),
          sortDirection: inventorySortDirectionSchema.optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => listProductMovementJournal(ctx.prisma, ctx.user, input ?? {})),

  productMovementRecipientOptions: protectedProcedure
    .input(z.object({
      storeId: z.string().trim().min(1).optional(),
      search: z.string().trim().min(2).max(160),
    }))
    .query(({ ctx, input }) => listProductMovementRecipientOptions(ctx.prisma, ctx.user, input)),

  productMovementDocument: protectedProcedure
    .input(z.object({ documentKey: z.string().min(1).max(300) }))
    .query(async ({ ctx, input }) =>
      getProductMovementDocument(ctx.prisma, ctx.user, input.documentKey),
    ),

  editableProductMovementDocument: protectedProcedure
    .input(z.object({ documentKey: z.string().min(1).max(300) }))
    .query(async ({ ctx, input }) => {
      const decoded = decodeProductMovementDocumentKey(input.documentKey);
      if (!decoded) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "productMovementDocumentInvalid" });
      }

      if (decoded.documentType === "SALE" && decoded.documentReferenceType === "CustomerOrder") {
        const sale = await getPosSale({
          organizationId: ctx.user.organizationId,
          saleId: decoded.documentReferenceId,
          user: ctx.user,
        });
        if (!sale) {
          throw new TRPCError({ code: "NOT_FOUND", message: "productMovementDocumentNotFound" });
        }
        return {
          documentType: decoded.documentType,
          referenceType: decoded.documentReferenceType,
          referenceId: decoded.documentReferenceId,
          documentNumber: sale.number,
          storeId: sale.storeId,
          customerName: sale.customerName,
          customerEmail: sale.customerEmail,
          customerPhone: sale.customerPhone,
          customerAddress: sale.customerAddress,
          notes: sale.notes,
          lines: sale.lines.map((line) => ({
            lineId: line.id,
            customerOrderLineId: null as string | null,
            productId: line.productId,
            variantId: line.variantId ?? null,
            productName: line.product.name,
            variantName: line.variant?.name ?? null,
            quantity: line.qty,
            unitPriceKgs: line.unitPriceKgs,
            unitCostKgs: line.unitCostKgs,
          })),
        };
      }

      if (decoded.documentType === "RETURN" && decoded.documentReferenceType === "SaleReturn") {
        const saleReturn = await getSaleReturn({
          organizationId: ctx.user.organizationId,
          saleReturnId: decoded.documentReferenceId,
        });
        if (!saleReturn) {
          throw new TRPCError({ code: "NOT_FOUND", message: "productMovementDocumentNotFound" });
        }
        await assertUserCanAccessStore(ctx.prisma, ctx.user, saleReturn.storeId);
        return {
          documentType: decoded.documentType,
          referenceType: decoded.documentReferenceType,
          referenceId: decoded.documentReferenceId,
          documentNumber: saleReturn.number,
          storeId: saleReturn.storeId,
          customerName: saleReturn.originalSale.customerName,
          customerEmail: null as string | null,
          customerPhone: saleReturn.originalSale.customerPhone,
          customerAddress: null as string | null,
          notes: saleReturn.notes,
          returnableLines: saleReturn.originalSale.lines.map((line) => ({
            customerOrderLineId: line.id,
            productId: line.productId,
            variantId: line.variantId ?? null,
            productName: line.product.name,
            variantName: null as string | null,
            quantity: line.qty,
            unitPriceKgs: Number(line.unitPriceKgs),
            unitCostKgs: line.unitCostKgs === null ? null : Number(line.unitCostKgs),
          })),
          lines: saleReturn.lines.map((line) => ({
            lineId: line.id,
            customerOrderLineId: line.customerOrderLineId,
            productId: line.productId,
            variantId: line.variantId ?? null,
            productName: line.product.name,
            variantName: null as string | null,
            quantity: line.qty,
            unitPriceKgs: line.unitPriceKgs,
            unitCostKgs: line.unitCostKgs,
          })),
        };
      }

      if (
        decoded.documentType !== "STOCK_RECEIVING" &&
        decoded.documentType !== "TRANSFER" &&
        decoded.documentType !== "WRITE_OFF"
      ) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "productMovementDocumentUnsupported" });
      }

      const { document, revision } = decoded.documentType === "TRANSFER"
        ? await ctx.prisma.$transaction(async (tx) => {
            const document = await getProductMovementDocument(tx, ctx.user, input.documentKey);
            const revision = document && document.status !== "CANCELED"
              ? await getTransferDocumentRevision(tx, ctx.user.organizationId, decoded.documentReferenceId)
              : null;
            return { document, revision };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
        : {
            document: await getProductMovementDocument(ctx.prisma, ctx.user, input.documentKey),
            revision: null,
          };
      if (!document) {
        throw new TRPCError({ code: "NOT_FOUND", message: "productMovementDocumentNotFound" });
      }
      if (decoded.documentType === "TRANSFER" && document.status === "CANCELED") {
        throw new TRPCError({ code: "CONFLICT", message: "productMovementDocumentAlreadyCanceled" });
      }

      const aggregates = new Map<
        string,
        {
          productId: string;
          variantId: string | null;
          productName: string;
          variantName: string | null;
          quantityDelta: number;
          lineTotalKgs: number;
          hasLineTotal: boolean;
          unitCostKgs: number | null;
          storeId: string;
        }
      >();
      document.lines.forEach((line) => {
        if (decoded.documentType === "TRANSFER" && line.movementType !== "TRANSFER_OUT") {
          return;
        }
        const variantKey = line.variantId ?? "BASE";
        const key = `${line.productId}:${variantKey}`;
        const existing = aggregates.get(key);
        if (existing) {
          existing.quantityDelta += line.qtyDelta;
          if (line.lineTotalKgs !== null) {
            existing.lineTotalKgs += line.lineTotalKgs;
            existing.hasLineTotal = true;
          }
          if (line.unitCostKgs !== null) {
            existing.unitCostKgs = line.unitCostKgs;
          }
          return;
        }
        aggregates.set(key, {
          productId: line.productId,
          variantId: line.variantId,
          productName: line.productName,
          variantName: line.variantName,
          quantityDelta: line.qtyDelta,
          lineTotalKgs: line.lineTotalKgs ?? 0,
          hasLineTotal: line.lineTotalKgs !== null,
          unitCostKgs: line.unitCostKgs,
          storeId: line.storeId,
        });
      });
      const sourceStoreId =
        decoded.documentType === "TRANSFER"
          ? (document.sourceStoreId ??
            document.lines.find((line) => line.movementType === "TRANSFER_OUT")?.storeId ??
            "")
          : (aggregates.values().next().value?.storeId ?? "");
      const destinationStoreId =
        decoded.documentType === "TRANSFER" ? (document.destinationStoreId ?? null) : null;

      return {
        documentType: decoded.documentType,
        referenceType: decoded.documentReferenceType,
        referenceId: decoded.documentReferenceId,
        documentNumber: document.documentNumber,
        storeId: sourceStoreId,
        sourceStoreId,
        destinationStoreId,
        revision,
        customerName: null as string | null,
        customerEmail: null as string | null,
        customerPhone: null as string | null,
        customerAddress: null as string | null,
        notes: document.comment,
        reason: document.reason,
        lines: Array.from(aggregates.values())
          .map((line) => {
            const quantity =
              decoded.documentType === "STOCK_RECEIVING"
                ? line.quantityDelta
                : Math.abs(line.quantityDelta);
            const lineTotalKgs = line.hasLineTotal ? line.lineTotalKgs : null;
            return {
              lineId: null as string | null,
              customerOrderLineId: null as string | null,
              productId: line.productId,
              variantId: line.variantId,
              productName: line.productName,
              variantName: line.variantName,
              quantity,
              unitPriceKgs: null as number | null,
              unitCostKgs:
                lineTotalKgs !== null && quantity > 0
                  ? Math.round((lineTotalKgs / quantity) * 100) / 100
                  : line.unitCostKgs,
            };
          })
          .filter((line) => line.quantity > 0),
      };
    }),

  editProductMovementDocument: managerProcedure.use(requirePermission("adjustStock"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-product-movement-edit" }))
    .input(
      z.object({
        documentKey: z.string().min(1).max(300),
        lines: z.array(productMovementEditLineSchema).max(500),
        cancelTransfer: z.boolean().optional(),
        expectedRevision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        customerName: z.string().max(160).optional().nullable(),
        customerEmail: z.string().max(254).optional().nullable(),
        customerPhone: z.string().max(64).optional().nullable(),
        customerAddress: z.string().max(512).optional().nullable(),
        notes: z.string().max(2_000).optional().nullable(),
        reason: z.string().max(500).optional().nullable(),
        sourceStoreId: z.string().optional().nullable(),
        destinationStoreId: z.string().optional().nullable(),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const decoded = decodeProductMovementDocumentKey(input.documentKey);
        if (!decoded) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "productMovementDocumentInvalid" });
        }
        if (input.cancelTransfer) {
          if (
            decoded.documentType !== "TRANSFER" ||
            decoded.documentReferenceType !== "TRANSFER" ||
            input.lines.length !== 0 ||
            !input.expectedRevision
          ) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "productMovementDocumentInvalid" });
          }
        } else if (input.lines.length === 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "documentLinesRequired" });
        }

        if (decoded.documentType === "SALE" && decoded.documentReferenceType === "CustomerOrder") {
          return await editCompletedPosSale({
            organizationId: ctx.user.organizationId,
            saleId: decoded.documentReferenceId,
            customerName: input.customerName,
            customerEmail: input.customerEmail,
            customerPhone: input.customerPhone,
            customerAddress: input.customerAddress,
            notes: input.notes,
            reason: input.reason,
            lines: input.lines.map((line) => ({
              lineId: line.lineId,
              productId: line.productId,
              variantId: line.variantId,
              qty: line.quantity,
              unitPriceKgs: line.unitPriceKgs ?? 0,
            })),
            actorId: ctx.user.id,
            user: ctx.user,
            requestId: ctx.requestId,
            idempotencyKey: input.idempotencyKey,
          });
        }

        if (decoded.documentType === "RETURN" && decoded.documentReferenceType === "SaleReturn") {
          return await editCompletedSaleReturn({
            organizationId: ctx.user.organizationId,
            saleReturnId: decoded.documentReferenceId,
            notes: input.notes,
            reason: input.reason,
            lines: input.lines.map((line) => ({
              lineId: line.lineId,
              customerOrderLineId: line.customerOrderLineId,
              productId: line.productId,
              variantId: line.variantId,
              qty: line.quantity,
              unitPriceKgs: line.unitPriceKgs ?? 0,
            })),
            actorId: ctx.user.id,
            user: ctx.user,
            requestId: ctx.requestId,
            idempotencyKey: input.idempotencyKey,
          });
        }

        if (
          decoded.documentType === "STOCK_RECEIVING" ||
          decoded.documentType === "TRANSFER" ||
          decoded.documentType === "WRITE_OFF"
        ) {
          return await editStockMovementDocument({
            documentType: decoded.documentType,
            referenceType: decoded.documentReferenceType,
            referenceId: decoded.documentReferenceId,
            sourceStoreId: input.sourceStoreId,
            destinationStoreId: input.destinationStoreId,
            cancelTransfer: input.cancelTransfer,
            expectedRevision: input.expectedRevision,
            reason: input.reason,
            lines: input.lines.map((line) => ({
              productId: line.productId,
              variantId: line.variantId,
              quantity: line.quantity,
              unitCostKgs: line.unitCostKgs,
            })),
            actorId: ctx.user.id,
            organizationId: ctx.user.organizationId,
            user: ctx.user,
            requestId: ctx.requestId,
            idempotencyKey: input.idempotencyKey,
          });
        }

        throw new TRPCError({ code: "BAD_REQUEST", message: "productMovementDocumentUnsupported" });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  archiveProductMovementDocument: managerProcedure.use(requirePermission("adjustStock"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-receiving-archive" }))
    .input(
      z.object({
        documentKey: z.string().min(1).max(300),
        reason: z.string().trim().max(500).optional().nullable(),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const decoded = decodeProductMovementDocumentKey(input.documentKey);
        if (!decoded) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "productMovementDocumentInvalid" });
        }
        if (
          (decoded.documentType !== "STOCK_RECEIVING" ||
            decoded.documentReferenceType !== "STOCK_RECEIVING") &&
          (decoded.documentType !== "TRANSFER" || decoded.documentReferenceType !== "TRANSFER") &&
          (decoded.documentType !== "WRITE_OFF" || decoded.documentReferenceType !== "WRITE_OFF")
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "productMovementDocumentUnsupported",
          });
        }

        return await archiveStockMovementDocument({
          documentType: decoded.documentType as "STOCK_RECEIVING" | "TRANSFER" | "WRITE_OFF",
          referenceType: decoded.documentReferenceType,
          referenceId: decoded.documentReferenceId,
          reason: input.reason,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          user: ctx.user,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  setOnHand: managerProcedure.use(requirePermission("adjustStock"))
    .use(rateLimit({ windowMs: 10_000, max: 30, prefix: "inventory-set-on-hand" }))
    .input(
      z.object({
        storeId: z.string().min(1),
        productId: z.string().min(1),
        variantId: z.string().nullable().optional(),
        targetOnHand: z.number().multipleOf(0.001).min(-2147483648).max(2147483647),
        expectedOnHand: z.number().multipleOf(0.001),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().min(3),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await setStockOnHand({
          ...input,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  adjust: managerProcedure.use(requirePermission("adjustStock"))
    .use(rateLimit({ windowMs: 10_000, max: 30, prefix: "inventory-adjust" }))
    .input(
      z.object({
        storeId: z.string(),
        productId: z.string(),
        variantId: z.string().optional(),
        qtyDelta: z
          .number()
          .multipleOf(0.001)
          .refine((value) => value !== 0, "nonZeroAdjustment"),
        unitId: z.string().optional(),
        packId: z.string().optional(),
        reason: z.string().min(3),
        expiryDate: z.string().optional(),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await adjustStock({
          storeId: input.storeId,
          productId: input.productId,
          variantId: input.variantId,
          qtyDelta: input.qtyDelta,
          unitId: input.unitId,
          packId: input.packId,
          reason: input.reason,
          expiryDate: input.expiryDate ? new Date(input.expiryDate) : undefined,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  bulkSetOnHand: adminProcedure.use(requirePermission("adjustStock"))
    .use(rateLimit({ windowMs: 600_000, max: 250, prefix: "inventory-bulk-on-hand" }))
    .input(
      z.object({
        storeId: z.string(),
        snapshotIds: z.array(z.string()).max(5_000, "inventoryBulkSelectionLimit"),
        assortmentRows: z.array(z.object({
          productId: z.string().min(1),
          variantId: z.string().min(1).nullable(),
        })).max(5_000, "inventoryBulkSelectionLimit").optional(),
        targetOnHand: z.number().multipleOf(0.001),
        reason: z.string().min(3),
        idempotencyKey: z.string().min(8),
      }).refine((input) => input.snapshotIds.length + (input.assortmentRows?.length ?? 0) > 0,
        "inventorySelectionRequired",
      ).refine((input) => input.snapshotIds.length + (input.assortmentRows?.length ?? 0) <= 5_000,
        "inventoryBulkSelectionLimit",
      ),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await bulkSetOnHand({
          storeId: input.storeId,
          snapshotIds: input.snapshotIds,
          assortmentRows: input.assortmentRows,
          targetOnHand: input.targetOnHand,
          reason: input.reason,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  previewStoreStockReset: adminProcedure
    .use(rateLimit({ windowMs: 60_000, max: 30, prefix: "inventory-store-reset-preview" }))
    .input(z.object({ storeId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await previewStoreStockReset({
          storeId: input.storeId,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  resetStoreStock: adminProcedure.use(requirePermission("adjustStock"))
    .use(rateLimit({ windowMs: 60_000, max: 10, prefix: "inventory-store-reset" }))
    .input(z.object({
      storeId: z.string().min(1),
      reason: z.string().trim().min(3).max(500),
      previewToken: z.string().min(1).max(200),
      idempotencyKey: z.string().min(8).max(191),
    }))
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await resetStoreStock({
          ...input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  receive: managerProcedure.use(requirePermission("receiveStock"))
    .use(rateLimit({ windowMs: 10_000, max: 30, prefix: "inventory-receive" }))
    .input(
      z.object({
        storeId: z.string(),
        productId: z.string(),
        variantId: z.string().optional(),
        qtyReceived: z.number().multipleOf(0.001).positive(),
        unitId: z.string().optional(),
        packId: z.string().optional(),
        unitCost: z.number().min(0).optional().nullable(),
        expiryDate: z.string().optional(),
        note: z.string().optional(),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await receiveStock({
          storeId: input.storeId,
          productId: input.productId,
          variantId: input.variantId,
          qtyReceived: input.qtyReceived,
          unitId: input.unitId,
          packId: input.packId,
          unitCost: input.unitCost ?? undefined,
          expiryDate: input.expiryDate ? new Date(input.expiryDate) : undefined,
          note: input.note,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  previewStockReceiving: managerReadProcedure
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-receiving-review" }))
    .input(stockReceivingCommerceSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await previewStockReceiving({ organizationId: ctx.user.organizationId,
          actorId: ctx.user.id, receiving: input });
      } catch (error) { throw toTRPCError(error); }
    }),

  postReviewedStockReceiving: managerProcedure.use(requirePermission("receiveStock"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-receiving-reviewed-post" }))
    .input(reviewedStockReceivingSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await postReviewedStockReceiving({ ...input, organizationId: ctx.user.organizationId,
          actorId: ctx.user.id, requestId: ctx.requestId });
      } catch (error) { throw toTRPCError(error); }
    }),

  // Recovery may only read a committed receipt or close its operation key;
  // it cannot post inventory/prices and remains usable after subscription expiry.
  reconcileStockReceivingAttempt: managerReadProcedure
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-receiving-recovery" }))
    .input(reviewedStockReceivingSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        if (ctx.impersonator) throw new AppError("forbidden", "FORBIDDEN", 403);
        return await reconcileStockReceivingAttempt({ ...input, organizationId: ctx.user.organizationId,
          actorId: ctx.user.id, requestId: ctx.requestId });
      } catch (error) { throw toTRPCError(error); }
    }),

  postStockReceiving: managerProcedure.use(requirePermission("receiveStock"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-stock-receiving" }))
    .input(
      z.object({
        storeId: z.string().min(1),
        date: z.string().datetime().optional(),
        supplierName: z.string().trim().max(160).optional(),
        note: z.string().trim().max(1_000).optional(),
        referenceNumber: z.string().trim().max(80).optional(),
        lines: z
          .array(
            z.object({
              productId: z.string().min(1),
              variantId: z.string().optional().nullable(),
              quantity: z.number().multipleOf(0.001).positive("invalidReceivingQuantity"),
              unitCost: z.number().min(0, "unitCostInvalid"),
            }),
          )
          .min(1, "receivingLinesRequired")
          .max(500),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await postStockReceiving({
          storeId: input.storeId,
          date: input.date ? new Date(input.date) : undefined,
          supplierName: input.supplierName,
          note: input.note,
          referenceNumber: input.referenceNumber,
          lines: input.lines,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  postStockWriteOff: managerProcedure.use(requirePermission("writeOffStock"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-stock-write-off" }))
    .input(
      z.object({
        storeId: z.string().min(1),
        date: z.string().datetime().optional(),
        reason: writeOffReasonSchema,
        comment: z.string().trim().max(1_000).optional(),
        lines: z
          .array(
            z.object({
              productId: z.string().min(1),
              variantId: z.string().optional().nullable(),
              qty: z.number().multipleOf(0.001).positive("invalidWriteOffQty"),
              unitId: z.string().optional().nullable(),
              packId: z.string().optional().nullable(),
            }),
          )
          .min(1, "writeOffLinesRequired")
          .max(500),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await postStockWriteOff({
          storeId: input.storeId,
          date: input.date ? new Date(input.date) : undefined,
          reason: input.reason,
          comment: input.comment,
          lines: input.lines.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            qty: line.qty,
            unitId: line.unitId,
            packId: line.packId,
          })),
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  reconcileTransferAttempt: managerProcedure
    .input(
      z.object({
        fromStoreId: z.string().min(1),
        toStoreId: z.string().min(1),
        idempotencyKey: z.string().min(8).max(191),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await Promise.all([
          assertUserCanAccessStore(ctx.prisma, ctx.user, input.fromStoreId),
          assertUserCanAccessStore(ctx.prisma, ctx.user, input.toStoreId),
        ]);
        return await reconcileTransferAttempt({
          ...input,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  productStockIdentity: managerProcedure
    .input(z.object({ storeId: z.string().min(1), productId: z.string().min(1) }).strict())
    .query(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        const product = await ctx.prisma.product.findFirst({
          where: {
            id: input.productId,
            organizationId: ctx.user.organizationId,
            isDeleted: false,
            ...inventoryProductAccessWhere(input.storeId),
          },
          select: { id: true, name: true },
        });
        if (!product) throw new AppError("productAccessDenied", "FORBIDDEN", 403);
        return (
          (
            await getProductStockCandidates(ctx.prisma, {
              organizationId: ctx.user.organizationId,
              storeId: input.storeId,
              products: [product],
            })
          ).get(product.id) ?? []
        );
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  productPresentation: managerReadProcedure
    .input(
      z.object({
        storeId: z.string().min(1).max(191),
        productIds: z.array(z.string().min(1).max(191)).min(1).max(500),
        documentKey: z.string().min(1).max(300).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await getInventoryProductPresentation(ctx.prisma, ctx.user, input);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  transferLineContext: managerProcedure
    .input(
      z.object({
        fromStoreId: z.string().min(1),
        toStoreId: z.string().min(1),
        lines: z
          .array(
            z.object({ productId: z.string().min(1), variantId: z.string().nullable().optional() }),
          )
          .min(1)
          .max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await Promise.all([
          assertUserCanAccessStore(ctx.prisma, ctx.user, input.fromStoreId),
          assertUserCanAccessStore(ctx.prisma, ctx.user, input.toStoreId),
        ]);
        return await getTransferLineContext(ctx.prisma, {
          ...input,
          organizationId: ctx.user.organizationId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  transfer: managerProcedure.use(requirePermission("transferStock"))
    .use(rateLimit({ windowMs: 10_000, max: 20, prefix: "inventory-transfer" }))
    .input(
      z.object({
        fromStoreId: z.string(),
        toStoreId: z.string(),
        destinationAssortment: z.enum(["REQUIRE_SALE", "INVENTORY_ONLY"]).optional(),
        lines: z
          .array(
            z.object({
              productId: z.string().min(1),
              variantId: z.string().optional().nullable(),
              qty: z.number().multipleOf(0.001).positive(),
              unitId: z.string().optional().nullable(),
              packId: z.string().optional().nullable(),
              expiryDate: z.string().optional().nullable(),
            }),
          )
          .min(1)
          .max(500)
          .optional(),
        productId: z.string().optional(),
        variantId: z.string().optional().nullable(),
        qty: z.number().multipleOf(0.001).positive().optional(),
        unitId: z.string().optional(),
        packId: z.string().optional(),
        note: z.string().optional(),
        expiryDate: z.string().optional(),
        idempotencyKey: z.string().min(8),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await Promise.all([
          assertUserCanAccessStore(ctx.prisma, ctx.user, input.fromStoreId),
          assertUserCanAccessStore(ctx.prisma, ctx.user, input.toStoreId),
        ]);
        return await transferStock({
          fromStoreId: input.fromStoreId,
          toStoreId: input.toStoreId,
          destinationAssortment: input.destinationAssortment,
          lines: input.lines?.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            qty: line.qty,
            unitId: line.unitId,
            packId: line.packId,
            expiryDate: line.expiryDate ? new Date(line.expiryDate) : undefined,
          })),
          productId: input.productId,
          variantId: input.variantId,
          qty: input.qty,
          unitId: input.unitId,
          packId: input.packId,
          note: input.note,
          expiryDate: input.expiryDate ? new Date(input.expiryDate) : undefined,
          actorId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          requestId: ctx.requestId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  recompute: adminProcedure
    .input(z.object({ storeId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await recomputeInventorySnapshots({
          storeId: input.storeId,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  setMinStock: managerProcedure
    .input(
      z.object({
        storeId: z.string(),
        productId: z.string(),
        minStock: z.number().multipleOf(0.001).min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await setMinStock({
          storeId: input.storeId,
          productId: input.productId,
          minStock: input.minStock,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  setDefaultMinStock: managerProcedure
    .input(
      z.object({
        storeId: z.string(),
        minStock: z.number().multipleOf(0.001).min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        await assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId);
        return await setDefaultMinStock({
          storeId: input.storeId,
          minStock: input.minStock,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
});
