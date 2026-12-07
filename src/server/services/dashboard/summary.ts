import type {
  AuditLog,
  ForecastSnapshot,
  InventorySnapshot,
  Prisma,
  PrismaClient,
  PurchaseOrder,
  ReorderPolicy,
} from "@prisma/client";
import type { Logger } from "pino";

import { logProfileSection } from "@/server/profiling/perf";
import type { enrichRecentActivity } from "@/server/services/activity";
import { buildReorderSuggestion } from "@/server/services/reorderSuggestions";
import {
  addBusinessDays,
  defaultTimeZone,
  resolveBusinessDayBounds,
} from "@/lib/timezone";
import {
  canAccessStore,
  listAccessibleStores,
  type StoreAccessUser,
} from "@/server/services/storeAccess";

type ProductSummary = {
  id: string;
  name: string;
  sku: string;
};

type VariantSummary = {
  id: string;
  name: string | null;
};

type LowStockSnapshot = Pick<
  InventorySnapshot,
  "id" | "storeId" | "productId" | "variantId" | "variantKey" | "onHand" | "version" | "onOrder" | "allowNegativeStock" | "updatedAt"
> & {
  product: ProductSummary;
  variant: VariantSummary | null;
};

type PendingPurchaseOrder = Pick<PurchaseOrder, "id" | "status" | "createdAt"> & {
  supplier: { name: string | null } | null;
};

type RecentMovement = {
  id: string;
  type: string;
  qtyDelta: number;
  note: string | null;
  createdAt: Date;
  product: ProductSummary;
  variant: VariantSummary | null;
  createdBy: { name: string | null; email: string } | null;
};

type DashboardOverviewRow = {
  todaySalesKgs: Prisma.Decimal | number | string | null;
  receiptsCount: bigint | number | string | null;
  todayCostKgs: Prisma.Decimal | number | string | null;
  todayLineCount: bigint | number | string | null;
  todayCostedLineCount: bigint | number | string | null;
  openShiftsCount: bigint | number | string | null;
  negativeStockCount: bigint | number | string | null;
  missingBarcodeCount: bigint | number | string | null;
  missingPriceCount: bigint | number | string | null;
  pendingPurchaseOrdersCount: bigint | number | string | null;
  failedReceiptsCount: bigint | number | string | null;
  salesSeries: DashboardSalesSeriesRow[];
  topProducts: DashboardTopProductRow[];
  pendingPurchaseOrders: Array<Omit<PendingPurchaseOrder, "createdAt"> & { createdAt: string }>;
};

type DashboardSalesSeriesRow = {
  date: string;
  salesKgs: string;
  receiptsCount: string;
};

type DashboardTopProductRow = {
  productId: string;
  sku: string | null;
  name: string;
  quantity: string;
  revenueKgs: string;
};

export type DashboardSummaryResult = {
  business: {
    todaySalesKgs: number;
    receiptsCount: number;
    averageReceiptKgs: number;
    grossProfitKgs: number | null;
    grossMarginPercent: number | null;
    hasCompleteCostData: boolean;
    openShiftsCount: number;
    lowStockCount: number;
    negativeStockCount: number;
    missingBarcodeCount: number;
    missingPriceCount: number;
    pendingPurchaseOrdersCount: number;
    failedReceiptsCount: number;
  };
  comparison: {
    yesterdaySalesKgs: number;
    yesterdayReceiptsCount: number;
    yesterdayAverageReceiptKgs: number;
    salesDeltaPercent: number | null;
    receiptsDeltaPercent: number | null;
    averageReceiptDeltaPercent: number | null;
  };
  salesSeries: Array<{
    date: string;
    salesKgs: number;
    receiptsCount: number;
  }>;
  topProducts: Array<{
    productId: string;
    sku: string | null;
    name: string;
    quantity: number;
    revenueKgs: number;
  }>;
  lowStock: Array<{
    snapshot: LowStockSnapshot;
    product: ProductSummary;
    variant: VariantSummary | null;
    minStock: number;
    lowStock: boolean;
    reorder: ReturnType<typeof buildReorderSuggestion>;
  }>;
  pendingPurchaseOrders: PendingPurchaseOrder[];
  recentActivity: Awaited<ReturnType<typeof enrichRecentActivity>>;
  recentMovements: RecentMovement[];
};

export type DashboardActivityResult = {
  recentActivity: Awaited<ReturnType<typeof enrichRecentActivity>>;
};

type DashboardSummaryOptions = {
  includeRecentActivity?: boolean;
  includeRecentMovements?: boolean;
};

export const emptyDashboardSummary = (): DashboardSummaryResult => ({
  business: {
    todaySalesKgs: 0,
    receiptsCount: 0,
    averageReceiptKgs: 0,
    grossProfitKgs: null,
    grossMarginPercent: null,
    hasCompleteCostData: false,
    openShiftsCount: 0,
    lowStockCount: 0,
    negativeStockCount: 0,
    missingBarcodeCount: 0,
    missingPriceCount: 0,
    pendingPurchaseOrdersCount: 0,
    failedReceiptsCount: 0,
  },
  comparison: {
    yesterdaySalesKgs: 0,
    yesterdayReceiptsCount: 0,
    yesterdayAverageReceiptKgs: 0,
    salesDeltaPercent: null,
    receiptsDeltaPercent: null,
    averageReceiptDeltaPercent: null,
  },
  salesSeries: [],
  topProducts: [],
  lowStock: [],
  pendingPurchaseOrders: [],
  recentActivity: [],
  recentMovements: [],
});

export const emptyDashboardActivity = (): DashboardActivityResult => ({
  recentActivity: [],
});

const asRecord = (value: Prisma.JsonValue | null): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const getStoreIdFromLog = (
  log: Pick<AuditLog, "entity" | "entityId" | "before" | "after">,
  purchaseOrderStoreMap: Map<string, string>,
) => {
  if (log.entity === "PurchaseOrder") {
    return purchaseOrderStoreMap.get(log.entityId) ?? null;
  }
  const source = asRecord(log.after) ?? asRecord(log.before);
  if (!source) {
    return null;
  }
  const storeId = source.storeId;
  return typeof storeId === "string" ? storeId : null;
};

const resolveDashboardSummaryOptions = (
  options?: DashboardSummaryOptions,
): Required<DashboardSummaryOptions> => ({
  includeRecentActivity: options?.includeRecentActivity ?? true,
  includeRecentMovements: options?.includeRecentMovements ?? true,
});

const toNumber = (value: Prisma.Decimal | bigint | number | string | null | undefined) =>
  Number(value ?? 0);

const percentDelta = (current: number, previous: number) => {
  if (previous === 0) {
    return current === 0 ? 0 : null;
  }
  return ((current - previous) / previous) * 100;
};

const assertDashboardStoreAccess = async ({
  prisma,
  logger,
  user,
  organizationId,
  storeId,
  scope,
}: {
  prisma: PrismaClient | Prisma.TransactionClient;
  logger: Logger;
  user: StoreAccessUser;
  organizationId: string;
  storeId: string;
  scope: "dashboard.summary" | "dashboard.activity";
}) => {
  const storeLookupStartedAt = Date.now();
  const allowed = await canAccessStore(prisma, user, storeId);
  logProfileSection({
    logger,
    scope,
    section: "storeLookup",
    startedAt: storeLookupStartedAt,
    details: { storeId },
  });

  if (!allowed || user.organizationId !== organizationId) {
    const { TRPCError } = await import("@trpc/server");
    throw new TRPCError({ code: "FORBIDDEN", message: "storeAccessDenied" });
  }
};

const loadDashboardRecentActivity = async ({
  prisma,
  logger,
  organizationId,
  storeId,
  scope,
}: {
  prisma: PrismaClient | Prisma.TransactionClient;
  logger: Logger;
  organizationId: string;
  storeId: string;
  scope: "dashboard.summary" | "dashboard.activity";
}) => {
  const activityReadsStartedAt = Date.now();
  const recentActivityLogsRaw = await prisma.auditLog.findMany({
    where: { organizationId },
    select: {
      id: true,
      action: true,
      entity: true,
      entityId: true,
      before: true,
      after: true,
      createdAt: true,
      actor: {
        select: {
          name: true,
          email: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 40,
  });
  logProfileSection({
    logger,
    scope,
    section: "activityReads",
    startedAt: activityReadsStartedAt,
    details: {
      storeId,
      recentActivityLogs: recentActivityLogsRaw.length,
    },
  });

  const activityPurchaseOrderIds = Array.from(
    new Set(
      recentActivityLogsRaw
        .filter((log) => log.entity === "PurchaseOrder")
        .map((log) => log.entityId),
    ),
  );

  const activityPurchaseOrderLookupStartedAt = Date.now();
  const activityPurchaseOrders = activityPurchaseOrderIds.length
    ? await prisma.purchaseOrder.findMany({
        where: { id: { in: activityPurchaseOrderIds } },
        select: { id: true, storeId: true },
      })
    : [];
  logProfileSection({
    logger,
    scope,
    section: "activityPurchaseOrderLookup",
    startedAt: activityPurchaseOrderLookupStartedAt,
    details: {
      storeId,
      purchaseOrders: activityPurchaseOrders.length,
    },
  });

  const activityPurchaseOrderStoreMap = new Map(
    activityPurchaseOrders.map((order) => [order.id, order.storeId]),
  );

  const recentActivityLogs = recentActivityLogsRaw
    .filter((log) => getStoreIdFromLog(log, activityPurchaseOrderStoreMap) === storeId)
    .slice(0, 8);

  const recentActivityStartedAt = Date.now();
  const { enrichRecentActivity } = await import("@/server/services/activity");
  const recentActivity = await enrichRecentActivity(
    prisma,
    recentActivityLogs as Parameters<typeof enrichRecentActivity>[1],
  );
  logProfileSection({
    logger,
    scope,
    section: "recentActivityEnrichment",
    startedAt: recentActivityStartedAt,
    details: {
      storeId,
      activityItems: recentActivity.length,
    },
  });

  return recentActivity;
};

const loadDashboardLowStock = async ({
  prisma,
  logger,
  storeId,
}: {
  prisma: PrismaClient | Prisma.TransactionClient;
  logger: Logger;
  storeId: string;
}): Promise<{ count: number; items: DashboardSummaryResult["lowStock"] }> => {
  const lowStockCandidatesStartedAt = Date.now();
  const lowStockCandidates = await prisma.$queryRaw<
    { snapshotId: string; productId: string; minStock: number; totalCount: bigint }[]
  >`
    SELECT
      s.id AS "snapshotId",
      s."productId" AS "productId",
      p."minStock" AS "minStock",
      COUNT(*) OVER() AS "totalCount"
    FROM "InventorySnapshot" s
    INNER JOIN "ReorderPolicy" p
      ON p."storeId" = s."storeId"
     AND p."productId" = s."productId"
    INNER JOIN "Product" pr
      ON pr.id = s."productId"
    WHERE s."storeId" = ${storeId}
      AND pr."isDeleted" = false
      AND p."minStock" > 0
      AND s."onHand" <= p."minStock"
    ORDER BY s."updatedAt" DESC
    LIMIT 5
  `;
  logProfileSection({
    logger,
    scope: "dashboard.summary",
    section: "lowStockCandidates",
    startedAt: lowStockCandidatesStartedAt,
    details: {
      storeId,
      candidateCount: lowStockCandidates.length,
    },
  });

  const lowStockSnapshotIds = lowStockCandidates.map((item) => item.snapshotId);
  const lowStockProductIds = Array.from(new Set(lowStockCandidates.map((item) => item.productId)));

  const enrichmentStartedAt = Date.now();
  const [lowStockSnapshots, policies, forecasts] = await Promise.all([
    lowStockSnapshotIds.length
      ? prisma.inventorySnapshot.findMany({
          where: { id: { in: lowStockSnapshotIds } },
          select: {
            id: true,
            storeId: true,
            productId: true,
            variantId: true,
            variantKey: true,
            onHand: true,
            onOrder: true,
            version: true,
            allowNegativeStock: true,
            updatedAt: true,
            product: {
              select: {
                id: true,
                name: true,
                sku: true,
              },
            },
            variant: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        })
      : Promise.resolve([] as LowStockSnapshot[]),
    lowStockProductIds.length
      ? prisma.reorderPolicy.findMany({
          where: { storeId, productId: { in: lowStockProductIds } },
        })
      : Promise.resolve([] as ReorderPolicy[]),
    lowStockProductIds.length
      ? prisma.forecastSnapshot.findMany({
          where: { storeId, productId: { in: lowStockProductIds } },
          orderBy: { generatedAt: "desc" },
          distinct: ["productId"],
        })
      : Promise.resolve([] as ForecastSnapshot[]),
  ]);
  logProfileSection({
    logger,
    scope: "dashboard.summary",
    section: "lowStockEnrichment",
    startedAt: enrichmentStartedAt,
    details: {
      storeId,
      lowStockSnapshots: lowStockSnapshots.length,
      policies: policies.length,
      forecasts: forecasts.length,
    },
  });

  const snapshotMap = new Map(lowStockSnapshots.map((snapshot) => [snapshot.id, snapshot]));
  const policyMap = new Map(policies.map((policy) => [policy.productId, policy]));
  const forecastMap = new Map(forecasts.map((forecast) => [forecast.productId, forecast]));

  return {
    count: toNumber(lowStockCandidates[0]?.totalCount),
    items: lowStockCandidates.flatMap((candidate) => {
      const snapshot = snapshotMap.get(candidate.snapshotId);
      if (!snapshot) return [];
      const policy = policyMap.get(candidate.productId) ?? null;
      const minStock = Number(candidate.minStock);
      return [
        {
          snapshot,
          product: snapshot.product,
          variant: snapshot.variant,
          minStock,
          lowStock: minStock > 0 && snapshot.onHand <= minStock,
          reorder: buildReorderSuggestion(
            snapshot,
            policy,
            forecastMap.get(snapshot.productId) ?? null,
          ),
        },
      ];
    }),
  };
};

export const getDashboardSummary = async ({
  prisma,
  logger,
  user,
  organizationId,
  storeId,
  includeRecentActivity,
  includeRecentMovements,
  skipStoreAccessCheck,
}: {
  prisma: PrismaClient | Prisma.TransactionClient;
  logger: Logger;
  user: StoreAccessUser;
  organizationId: string;
  storeId: string;
  includeRecentActivity?: boolean;
  includeRecentMovements?: boolean;
  skipStoreAccessCheck?: boolean;
}): Promise<DashboardSummaryResult> => {
  const options = resolveDashboardSummaryOptions({
    includeRecentActivity,
    includeRecentMovements,
  });
  if (!skipStoreAccessCheck) {
    await assertDashboardStoreAccess({
      prisma,
      logger,
      user,
      organizationId,
      storeId,
      scope: "dashboard.summary",
    });
  }
  const { today, todayStart, tomorrowStart, sevenDaysStart } = resolveBusinessDayBounds();

  const secondaryReadsStartedAt = Date.now();
  // The order metrics share one bounded scan. Returning the small detail lists
  // in the same read avoids queueing separate queries on a cold connection pool.
  const [dashboardRows, lowStock, recentMovements, recentActivity] = await Promise.all([
    prisma.$queryRaw<DashboardOverviewRow[]>`
      WITH week_orders AS (
        SELECT o.id, o."completedAt", o."totalKgs"
        FROM "CustomerOrder" o
        WHERE o."organizationId" = ${organizationId}
          AND o."storeId" = ${storeId}
          AND o.status = 'COMPLETED'
          AND o."completedAt" >= (${sevenDaysStart} AT TIME ZONE 'UTC')
          AND o."completedAt" < (${tomorrowStart} AT TIME ZONE 'UTC')
      ), today_orders AS (
        SELECT id, "totalKgs"
        FROM week_orders
        WHERE "completedAt" >= (${todayStart} AT TIME ZONE 'UTC')
      ), order_totals AS (
        SELECT COALESCE(SUM("totalKgs"), 0) AS "todaySalesKgs", COUNT(*) AS "receiptsCount"
        FROM today_orders
      ), line_totals AS (
        SELECT
          COALESCE(SUM(l."lineCostTotalKgs"), 0) AS "todayCostKgs",
          COUNT(*) AS "todayLineCount",
          COUNT(l."lineCostTotalKgs") AS "todayCostedLineCount"
        FROM "CustomerOrderLine" l
        INNER JOIN today_orders o ON o.id = l."customerOrderId"
      ), sales_series AS (
        SELECT
          to_char(
            (o."completedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${defaultTimeZone})::date,
            'YYYY-MM-DD'
          ) AS "date",
          COALESCE(SUM(o."totalKgs"), 0) AS "salesKgs",
          COUNT(*) AS "receiptsCount"
        FROM week_orders o
        GROUP BY 1
      ), top_products AS (
        SELECT
          l."productId" AS "productId",
          p.sku AS "sku",
          p.name AS "name",
          COALESCE(SUM(l.qty), 0) AS "quantity",
          COALESCE(SUM(l."lineTotalKgs"), 0) AS "revenueKgs"
        FROM "CustomerOrderLine" l
        INNER JOIN week_orders o ON o.id = l."customerOrderId"
        INNER JOIN "Product" p ON p.id = l."productId"
        WHERE p."isDeleted" = false
        GROUP BY l."productId", p.sku, p.name
        ORDER BY "revenueKgs" DESC, l."productId"
        LIMIT 5
      ), pending_orders AS (
        SELECT po.id, po.status, po."createdAt", supplier.name AS "supplierName",
          supplier.id IS NOT NULL AS "hasSupplier"
        FROM "PurchaseOrder" po
        LEFT JOIN "Supplier" supplier ON supplier.id = po."supplierId"
          AND supplier."organizationId" = po."organizationId"
        WHERE po."organizationId" = ${organizationId}
          AND po."storeId" = ${storeId}
          AND po.status IN ('SUBMITTED', 'APPROVED')
        ORDER BY po."createdAt" DESC, po.id
        LIMIT 5
      )
      SELECT
        order_totals.*,
        line_totals.*,
        (
          SELECT COUNT(*)
          FROM "RegisterShift" shift
          WHERE shift."organizationId" = ${organizationId}
            AND shift."storeId" = ${storeId}
            AND shift.status = 'OPEN'
        ) AS "openShiftsCount",
        (
          SELECT COUNT(*)
          FROM "InventorySnapshot" s
          INNER JOIN "Product" pr
            ON pr.id = s."productId"
          WHERE s."storeId" = ${storeId}
            AND s."onHand" < 0
            AND pr."organizationId" = ${organizationId}
            AND pr."isDeleted" = false
        ) AS "negativeStockCount",
        (
          SELECT COUNT(*)
          FROM "Product" pr
          WHERE pr."organizationId" = ${organizationId}
            AND pr."isDeleted" = false
            AND EXISTS (
              SELECT 1
              FROM "StoreProduct" sp
              WHERE sp."productId" = pr.id
                AND sp."storeId" = ${storeId}
                AND sp."isActive" = true
            )
            AND NOT EXISTS (
              SELECT 1
              FROM "ProductBarcode" barcode
              WHERE barcode."productId" = pr.id
            )
        ) AS "missingBarcodeCount",
        (
          SELECT COUNT(*)
          FROM "Product" pr
          WHERE pr."organizationId" = ${organizationId}
            AND pr."isDeleted" = false
            AND pr."basePriceKgs" IS NULL
            AND EXISTS (
              SELECT 1
              FROM "StoreProduct" sp
              WHERE sp."productId" = pr.id
                AND sp."storeId" = ${storeId}
                AND sp."isActive" = true
            )
            AND NOT EXISTS (
              SELECT 1
              FROM "StorePrice" price
              WHERE price."productId" = pr.id
                AND price."storeId" = ${storeId}
                AND price."variantKey" = 'BASE'
            )
        ) AS "missingPriceCount",
        (
          SELECT COUNT(*)
          FROM "PurchaseOrder" po
          WHERE po."organizationId" = ${organizationId}
            AND po."storeId" = ${storeId}
            AND po.status IN ('SUBMITTED', 'APPROVED')
        ) AS "pendingPurchaseOrdersCount",
        (
          SELECT COUNT(*)
          FROM "FiscalReceipt" receipt
          WHERE receipt."organizationId" = ${organizationId}
            AND receipt."storeId" = ${storeId}
            AND receipt.status = 'FAILED'
        ) AS "failedReceiptsCount",
        (
          SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'date', s."date",
            'salesKgs', s."salesKgs"::text,
            'receiptsCount', s."receiptsCount"::text
          ) ORDER BY s."date"), '[]'::jsonb)
          FROM sales_series s
        ) AS "salesSeries",
        (
          SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'productId', p."productId",
            'sku', p."sku",
            'name', p."name",
            'quantity', p."quantity"::text,
            'revenueKgs', p."revenueKgs"::text
          ) ORDER BY p."revenueKgs" DESC, p."productId"), '[]'::jsonb)
          FROM top_products p
        ) AS "topProducts",
        (
          SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', po.id,
            'status', po.status,
            'createdAt', po."createdAt" AT TIME ZONE 'UTC',
            'supplier', CASE WHEN po."hasSupplier" THEN jsonb_build_object('name', po."supplierName") END
          ) ORDER BY po."createdAt" DESC, po.id), '[]'::jsonb)
          FROM pending_orders po
        ) AS "pendingPurchaseOrders"
      FROM order_totals CROSS JOIN line_totals
    `,
    loadDashboardLowStock({ prisma, logger, storeId }),
    options.includeRecentMovements
      ? prisma.stockMovement.findMany({
          where: { storeId },
          select: {
            id: true,
            type: true,
            qtyDelta: true,
            note: true,
            createdAt: true,
            product: {
              select: {
                id: true,
                name: true,
                sku: true,
              },
            },
            variant: {
              select: {
                id: true,
                name: true,
              },
            },
            createdBy: {
              select: {
                name: true,
                email: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
          take: 8,
        })
      : Promise.resolve([] as RecentMovement[]),
    options.includeRecentActivity
      ? loadDashboardRecentActivity({
          prisma,
          logger,
          organizationId,
          storeId,
          scope: "dashboard.summary",
        })
      : Promise.resolve([]),
  ]);
  const dashboardMetrics = dashboardRows[0];
  const pendingPurchaseOrders = (dashboardMetrics?.pendingPurchaseOrders ?? []).map((order) => ({
    ...order,
    createdAt: new Date(order.createdAt),
  }));
  const salesSeriesRows = dashboardMetrics?.salesSeries ?? [];
  const topProductRows = dashboardMetrics?.topProducts ?? [];

  logProfileSection({
    logger,
    scope: "dashboard.summary",
    section: "secondaryReads",
    startedAt: secondaryReadsStartedAt,
    details: {
      storeId,
      lowStockItems: lowStock.items.length,
      recentMovements: recentMovements.length,
      pendingPurchaseOrders: pendingPurchaseOrders.length,
      receiptsCount: toNumber(dashboardMetrics?.receiptsCount),
      salesSeriesDays: salesSeriesRows.length,
      topProducts: topProductRows.length,
      includeRecentActivity: options.includeRecentActivity,
      includeRecentMovements: options.includeRecentMovements,
    },
  });

  const todaySalesKgs = toNumber(dashboardMetrics?.todaySalesKgs);
  const receiptsCount = toNumber(dashboardMetrics?.receiptsCount);
  const todayCostKgs = toNumber(dashboardMetrics?.todayCostKgs);
  const todayLineCount = toNumber(dashboardMetrics?.todayLineCount);
  const todayCostedLineCount = toNumber(dashboardMetrics?.todayCostedLineCount);
  const hasCompleteCostData = todayLineCount > 0 && todayCostedLineCount === todayLineCount;
  const grossProfitKgs = hasCompleteCostData ? todaySalesKgs - todayCostKgs : null;
  const salesSeriesMap = new Map(
    salesSeriesRows.map((row) => [
      row.date,
      {
        salesKgs: toNumber(row.salesKgs),
        receiptsCount: toNumber(row.receiptsCount),
      },
    ]),
  );
  const previousDay = salesSeriesMap.get(addBusinessDays(today, -1));
  const yesterdaySalesKgs = previousDay?.salesKgs ?? 0;
  const yesterdayReceiptsCount = previousDay?.receiptsCount ?? 0;
  const yesterdayAverageReceiptKgs =
    yesterdayReceiptsCount > 0 ? yesterdaySalesKgs / yesterdayReceiptsCount : 0;
  const salesSeries = Array.from({ length: 7 }, (_, index) => {
    const key = addBusinessDays(today, index - 6);
    const row = salesSeriesMap.get(key);
    return {
      date: key,
      salesKgs: row?.salesKgs ?? 0,
      receiptsCount: row?.receiptsCount ?? 0,
    };
  });

  return {
    business: {
      todaySalesKgs,
      receiptsCount,
      averageReceiptKgs: receiptsCount > 0 ? todaySalesKgs / receiptsCount : 0,
      grossProfitKgs,
      grossMarginPercent:
        hasCompleteCostData && todaySalesKgs > 0
          ? ((todaySalesKgs - todayCostKgs) / todaySalesKgs) * 100
          : null,
      hasCompleteCostData,
      openShiftsCount: toNumber(dashboardMetrics?.openShiftsCount),
      lowStockCount: lowStock.count,
      negativeStockCount: toNumber(dashboardMetrics?.negativeStockCount),
      missingBarcodeCount: toNumber(dashboardMetrics?.missingBarcodeCount),
      missingPriceCount: toNumber(dashboardMetrics?.missingPriceCount),
      pendingPurchaseOrdersCount: toNumber(dashboardMetrics?.pendingPurchaseOrdersCount),
      failedReceiptsCount: toNumber(dashboardMetrics?.failedReceiptsCount),
    },
    comparison: {
      yesterdaySalesKgs,
      yesterdayReceiptsCount,
      yesterdayAverageReceiptKgs,
      salesDeltaPercent: percentDelta(todaySalesKgs, yesterdaySalesKgs),
      receiptsDeltaPercent: percentDelta(receiptsCount, yesterdayReceiptsCount),
      averageReceiptDeltaPercent: percentDelta(
        receiptsCount > 0 ? todaySalesKgs / receiptsCount : 0,
        yesterdayAverageReceiptKgs,
      ),
    },
    salesSeries,
    topProducts: topProductRows.map((row) => ({
      productId: row.productId,
      sku: row.sku,
      name: row.name,
      quantity: toNumber(row.quantity),
      revenueKgs: toNumber(row.revenueKgs),
    })),
    lowStock: lowStock.items,
    pendingPurchaseOrders,
    recentActivity,
    recentMovements,
  };
};

export const getDashboardActivity = async ({
  prisma,
  logger,
  user,
  organizationId,
  storeId,
}: {
  prisma: PrismaClient | Prisma.TransactionClient;
  logger: Logger;
  user: StoreAccessUser;
  organizationId: string;
  storeId: string;
}): Promise<DashboardActivityResult> => {
  await assertDashboardStoreAccess({
    prisma,
    logger,
    user,
    organizationId,
    storeId,
    scope: "dashboard.activity",
  });

  return {
    recentActivity: await loadDashboardRecentActivity({
      prisma,
      logger,
      organizationId,
      storeId,
      scope: "dashboard.activity",
    }),
  };
};

export const getDashboardBootstrap = async ({
  prisma,
  logger,
  user,
  organizationId,
  preferredStoreId,
  includeRecentActivity,
  includeRecentMovements,
}: {
  prisma: PrismaClient | Prisma.TransactionClient;
  logger: Logger;
  user: StoreAccessUser;
  organizationId: string;
  preferredStoreId?: string;
  includeRecentActivity?: boolean;
  includeRecentMovements?: boolean;
}) => {
  const storesLookupStartedAt = Date.now();
  const stores = (await listAccessibleStores(prisma, user)).map((store) => ({
    id: store.id,
    name: store.name,
    currencyCode: store.currencyCode,
    currencyRateKgsPerUnit: store.currencyRateKgsPerUnit,
  }));
  logProfileSection({
    logger,
    scope: "dashboard.bootstrap",
    section: "storesLookup",
    startedAt: storesLookupStartedAt,
    details: {
      storeCount: stores.length,
      hasPreferredStoreId: Boolean(preferredStoreId),
    },
  });

  const selectedStoreId =
    (preferredStoreId && stores.some((store) => store.id === preferredStoreId)
      ? preferredStoreId
      : stores[0]?.id) ?? null;

  const summary = selectedStoreId
    ? await getDashboardSummary({
        prisma,
        logger,
        user,
        organizationId,
        storeId: selectedStoreId,
        includeRecentActivity,
        includeRecentMovements,
        skipStoreAccessCheck: true,
      })
    : emptyDashboardSummary();

  return {
    stores: stores.map((store) => ({
      ...store,
      currencyRateKgsPerUnit: Number(store.currencyRateKgsPerUnit),
    })),
    selectedStoreId,
    summary,
  };
};
