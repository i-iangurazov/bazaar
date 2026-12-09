import { Prisma, type PrismaClient, type StockMovementType } from "@prisma/client";
import { z } from "zod";

import { roundQuantity } from "@/lib/quantity";
import { businessDateOnlyToUtc, isValidCalendarDay } from "@/lib/timezone";
import { AppError } from "@/server/services/errors";
import {
  buildMovementDocumentTypeSql,
  buildShortProductMovementDocumentReference,
  encodeProductMovementDocumentKey,
} from "@/server/services/productMovements";
import { assertUserCanAccessStore, type StoreAccessUser } from "@/server/services/storeAccess";

const calendarDay = z.string().length(10).refine(isValidCalendarDay);

export const stockHistoryInput = z.object({
  storeId: z.string().min(1),
  productId: z.string().min(1),
  variantId: z.string().min(1).nullable().optional(),
  dateFrom: calendarDay.optional(),
  dateTo: calendarDay.optional(),
  operation: z.enum(["transfer", "sale", "return", "receiving", "count", "adjustment", "writeOff"]).optional(),
  cursor: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(100).default(25),
}).refine((input) => !input.dateFrom || !input.dateTo || input.dateFrom <= input.dateTo);

type StockHistoryInput = z.output<typeof stockHistoryInput>;

type StockHistoryRow = {
  id: string;
  variantName: string | null;
  movementType: StockMovementType;
  qtyDelta: number;
  eventAt: Date;
  createdAt: Date;
  recorded: boolean;
  onHandBefore: number | null;
  onHandAfter: number | null;
  authorName: string | null;
  note: string | null;
  documentType: string;
  documentReferenceType: string;
  documentReferenceId: string;
  documentNumber: string | null;
};

const operationConditions: Record<NonNullable<StockHistoryInput["operation"]>, Prisma.Sql> = {
  transfer: Prisma.sql`AND m.type IN ('TRANSFER_IN', 'TRANSFER_OUT')`,
  sale: Prisma.sql`AND m.type = 'SALE'`,
  return: Prisma.sql`AND m.type = 'RETURN'`,
  receiving: Prisma.sql`AND m.type = 'RECEIVE'`,
  count: Prisma.sql`AND m."referenceType" = 'STOCK_COUNT'`,
  adjustment: Prisma.sql`AND m.type = 'ADJUSTMENT' AND m."referenceType" IS DISTINCT FROM 'STOCK_COUNT'`,
  writeOff: Prisma.sql`AND m.type = 'WRITE_OFF'`,
};

export const listStockHistory = async (
  prisma: PrismaClient,
  user: StoreAccessUser,
  input: StockHistoryInput,
) => prisma.$transaction(async (tx) => {
  await assertUserCanAccessStore(tx, user, input.storeId);
  const product = await tx.product.findFirst({
    where: { id: input.productId, organizationId: user.organizationId },
    select: { unit: true },
  });
  if (!product) throw new AppError("productAccessDenied", "FORBIDDEN", 403);
  const selection = { storeId: input.storeId, productId: input.productId, variantId: input.variantId };
  const snapshots = await tx.inventorySnapshot.aggregate({
    where: selection,
    _sum: { onHand: true },
  });
  const dateFrom = input.dateFrom ? businessDateOnlyToUtc(input.dateFrom) : null;
  const dateTo = input.dateTo ? businessDateOnlyToUtc(input.dateTo, 1) : null;
  const variantFilter = input.variantId === undefined ? Prisma.empty
    : Prisma.sql`AND m."variantId" IS NOT DISTINCT FROM ${input.variantId}::text`;
  // Older entries carry the document date and the signed quantity. Only show
  // their computed balances when the legacy journal agrees with a known balance.
  const rows = await tx.$queryRaw<StockHistoryRow[]>`
    WITH movements AS MATERIALIZED (
      SELECT m.id, m."storeId", m."productId", m."variantId", m."qtyDelta", m.type,
        m."referenceType", m."referenceId", m.note, m."createdAt", m."createdById",
        m."postedAt", m."onHandBefore", m."onHandAfter", m."stockVersion",
        COALESCE(m."variantId", 'BASE') AS "variantKey",
        COALESCE(m."postedAt", m."createdAt") AS "eventAt",
        ROW_NUMBER() OVER (ORDER BY COALESCE(m."postedAt", m."createdAt") DESC,
          m."stockVersion" DESC NULLS LAST, m.id DESC) AS position
      FROM "StockMovement" m
      WHERE m."storeId" = ${input.storeId} AND m."productId" = ${input.productId}
        AND m."qtyDelta" <> 0 ${variantFilter}
    ), legacy AS (
      SELECT id,
        SUM("qtyDelta"::numeric) OVER (PARTITION BY "variantKey") AS total,
        SUM("qtyDelta"::numeric) OVER (PARTITION BY "variantKey" ORDER BY "createdAt", id
          ROWS UNBOUNDED PRECEDING) AS balance
      FROM movements WHERE "onHandBefore" IS NULL
    ), anchors AS (
      SELECT DISTINCT ON ("variantKey") "variantKey", "onHandBefore"
      FROM movements WHERE "onHandBefore" IS NOT NULL
      ORDER BY "variantKey", "postedAt", "stockVersion", id
    ), page AS (
      SELECT m.* FROM movements m
      WHERE m.position > COALESCE((SELECT position FROM movements WHERE id = ${input.cursor ?? null}), 0)
        ${dateFrom ? Prisma.sql`AND m."eventAt" >= ${dateFrom.toISOString()}::timestamp` : Prisma.empty}
        ${dateTo ? Prisma.sql`AND m."eventAt" < ${dateTo.toISOString()}::timestamp` : Prisma.empty}
        ${input.operation ? operationConditions[input.operation] : Prisma.empty}
      ORDER BY m.position
      LIMIT ${input.limit + 1}
    )
    SELECT m.id, m.type::text AS "movementType", m."qtyDelta", m."eventAt", m."createdAt",
      (m."onHandBefore" IS NOT NULL) AS recorded,
      COALESCE(m."onHandBefore", (
        CASE WHEN ROUND(l.total, 3) = ROUND(COALESCE(a."onHandBefore", s."onHand", 0)::numeric, 3)
        THEN ROUND(l.balance - m."qtyDelta"::numeric, 3)::double precision END
      )) AS "onHandBefore",
      COALESCE(m."onHandAfter", (
        CASE WHEN ROUND(l.total, 3) = ROUND(COALESCE(a."onHandBefore", s."onHand", 0)::numeric, 3)
        THEN ROUND(l.balance, 3)::double precision END
      )) AS "onHandAfter",
      COALESCE(NULLIF(u.name, ''), u.email) AS "authorName", v.name AS "variantName", m.note,
      ${buildMovementDocumentTypeSql(Prisma.sql`m."referenceType"`, Prisma.sql`m.type::text`)} AS "documentType",
      COALESCE(m."referenceType", 'StockMovement') AS "documentReferenceType",
      COALESCE(m."referenceId", m.id) AS "documentReferenceId",
      COALESCE(o.number, r.number, c.code) AS "documentNumber"
    FROM page m
    LEFT JOIN legacy l ON l.id = m.id
    LEFT JOIN anchors a ON a."variantKey" = m."variantKey"
    LEFT JOIN "InventorySnapshot" s ON s."storeId" = m."storeId" AND s."productId" = m."productId"
      AND s."variantKey" = m."variantKey"
    LEFT JOIN "User" u ON u.id = m."createdById"
    LEFT JOIN "ProductVariant" v ON v.id = m."variantId"
    LEFT JOIN "CustomerOrder" o ON m."referenceType" = 'CustomerOrder' AND o.id = m."referenceId"
      AND o."organizationId" = ${user.organizationId}
    LEFT JOIN "SaleReturn" r ON m."referenceType" = 'SaleReturn' AND r.id = m."referenceId"
      AND r."organizationId" = ${user.organizationId}
    LEFT JOIN "StockCount" c ON m."referenceType" = 'STOCK_COUNT' AND c.id = m."referenceId"
      AND c."organizationId" = ${user.organizationId}
    ORDER BY m.position
  `;
  const items = rows.slice(0, input.limit).map(({
    documentReferenceId, documentReferenceType, documentType, documentNumber, ...movement
  }) => {
    // Some historical rows have only one half of the document reference.
    const documentKey = encodeProductMovementDocumentKey({
      documentType, documentReferenceId, documentReferenceType,
    });
    return {
      ...movement,
      documentType,
      documentNumber: documentNumber ?? buildShortProductMovementDocumentReference(documentReferenceId),
      documentHref: `/inventory/movements/${encodeURIComponent(documentKey)}`,
    };
  });
  return {
    items,
    nextCursor: rows.length > input.limit ? items.at(-1)?.id : undefined,
    onHand: roundQuantity(snapshots._sum.onHand ?? 0),
    unit: product.unit,
  };
}, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
