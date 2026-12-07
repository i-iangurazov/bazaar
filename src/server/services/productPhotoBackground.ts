import { Prisma } from "@prisma/client";
import { getProductMediaBaseUrl, resolveProductMediaOriginal } from "@/lib/productMedia";
import { productPhotoSearchModel } from "@/lib/productPhotoSearch";
import { prisma } from "@/server/db/prisma";
import { photoSourceKey } from "./productPhotoSearchScope";
import { legacyMediaFailureCodes } from "./productPhotoSearchWorker";

type Source = "gallery" | "cover";
export type BackgroundPhotoCursor = { source: Source; after: string };
type PhotoRow = { id: string; organizationId: string; productId: string; url: string; updatedAt: Date };

const pageSize = 256;
const visibleInOwnStore = Prisma.sql`
  NOT p."isDeleted" AND EXISTS (
    SELECT 1 FROM "StoreProduct" sp
    JOIN "Store" s ON s.id = sp."storeId" AND s."organizationId" = sp."organizationId"
    WHERE sp."productId" = p.id AND sp."organizationId" = p."organizationId"
      AND sp."isActive" AND NOT sp."isHidden"
  )
`;

async function discoverPhotoPage(
  db: Prisma.TransactionClient,
  cursor: BackgroundPhotoCursor,
  recentSince?: Date,
) {
  const { source, after } = cursor;
  const limit = recentSince ? 96 : pageSize;
  if (source === "gallery") {
    const page = recentSince
      ? Prisma.sql`i."updatedAt" >= ${recentSince}`
      : Prisma.sql`i.id > ${after}`;
    const order = recentSince ? Prisma.sql`i."updatedAt" DESC, i.id DESC` : Prisma.sql`i.id`;
    return db.$queryRaw<PhotoRow[]>`
      SELECT i.id, i."organizationId", i."productId", i.url, i."updatedAt"
      FROM "ProductImage" i
      JOIN "Product" p ON p.id = i."productId" AND p."organizationId" = i."organizationId"
      WHERE ${page} AND i.url <> '' AND ${visibleInOwnStore}
        AND NOT EXISTS (
          SELECT 1 FROM "ProductImage" previous
          WHERE previous."productId" = i."productId" AND previous."organizationId" = i."organizationId"
            AND previous.url = i.url AND (previous.position, previous.id) < (i.position, i.id)
        )
      ORDER BY ${order} LIMIT ${limit}
    `;
  }

  const page = recentSince
    ? Prisma.sql`p."updatedAt" >= ${recentSince}`
    : Prisma.sql`p.id > ${after}`;
  const order = recentSince ? Prisma.sql`p."updatedAt" DESC, p.id DESC` : Prisma.sql`p.id`;
  return db.$queryRaw<PhotoRow[]>`
    SELECT p.id, p."organizationId", p.id AS "productId", p."photoUrl" AS url, p."updatedAt"
    FROM "Product" p
    WHERE ${page} AND p."photoUrl" <> '' AND ${visibleInOwnStore}
      AND NOT EXISTS (
        SELECT 1 FROM "ProductImage" i
        WHERE i."productId" = p.id AND i."organizationId" = p."organizationId" AND i.url = p."photoUrl"
      )
    ORDER BY ${order} LIMIT ${limit}
  `;
}

async function enqueueRows(db: Prisma.TransactionClient, rows: PhotoRow[]) {
  if (!rows.length) return;
  await db.productPhotoFeature.createMany({
    data: rows.map(({ organizationId, productId, url, updatedAt }) => ({
      organizationId, productId, sourceKey: photoSourceKey(productId, url, updatedAt),
      sourceUrl: url, modelVersion: productPhotoSearchModel,
    })),
    skipDuplicates: true,
  });
}

export async function enqueueBackgroundPhotoPage(
  cursor: BackgroundPhotoCursor,
  db: Prisma.TransactionClient = prisma,
): Promise<BackgroundPhotoCursor | null> {
  const rows = await discoverPhotoPage(db, cursor);
  await enqueueRows(db, rows);
  if (rows.length === pageSize) return { source: cursor.source, after: rows[rows.length - 1]!.id };
  return cursor.source === "gallery" ? { source: "cover", after: "" } : null;
}

export async function enqueueRecentlyChangedPhotos(since: Date, db: Prisma.TransactionClient = prisma) {
  const gallery = await discoverPhotoPage(db, { source: "gallery", after: "" }, since);
  const covers = await discoverPhotoPage(db, { source: "cover", after: "" }, since);
  await enqueueRows(db, [...gallery, ...covers]);
}

export async function backgroundPhotoQueueIsFull(db: Prisma.TransactionClient = prisma) {
  const [result] = await db.$queryRaw<{ full: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "ProductPhotoFeature"
      WHERE "modelVersion" = ${productPhotoSearchModel} AND status IN ('PENDING', 'PROCESSING')
      LIMIT 1 OFFSET 1023
    ) AS full
  `;
  return result?.full ?? false;
}

/** Give old R2 failures one additional bounded attempt through the media domain. */
export async function recoverLegacyPhotoPage(after: string, db: Prisma.TransactionClient = prisma) {
  const legacy = process.env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (!legacy || !getProductMediaBaseUrl()) return null;
  const failed = { status: "FAILED", modelVersion: productPhotoSearchModel, errorCode: { in: legacyMediaFailureCodes } };
  const rows = await db.productPhotoFeature.findMany({
    where: { ...failed, id: { gt: after }, sourceUrl: { startsWith: legacy + "/" } },
    orderBy: { id: "asc" }, take: 96, select: { id: true, sourceUrl: true },
  });
  const ids = rows.filter(({ sourceUrl }) => resolveProductMediaOriginal(sourceUrl)).map(({ id }) => id);
  if (ids.length) await db.productPhotoFeature.updateMany({
    where: { ...failed, id: { in: ids } },
    data: { status: "PENDING", attempts: 0, errorCode: null, retryAfter: new Date(), leaseToken: null, leaseExpiresAt: null },
  });
  return rows.length === 96 ? rows[rows.length - 1].id : null;
}
