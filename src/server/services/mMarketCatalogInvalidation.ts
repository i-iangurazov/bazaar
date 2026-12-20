import type { Prisma } from "@prisma/client";

/** Persist exact changed listing IDs in the same transaction as the draft write.
 * The empty list plus a newer refresh marker represents a full invalidation.
 * An in-progress build is always reconciled globally, since its source cursor
 * may already have passed a changed product. Keep the dirty set bounded. */
export async function recordCatalogDraftEdit(
  tx: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
) {
  // Share this lock with generation creation. A worker that starts while the
  // draft transaction is uncommitted must either see the new draft or see its
  // invalidation after the generation has been inserted.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"mmarket-catalog-org:" + organizationId},0))`;
  await tx.$executeRaw`
    UPDATE "MMarketCatalogReadGeneration" g
    SET "dirtyProductIds"=CASE
          WHEN g.status<>'READY' THEN ARRAY[]::text[]
          WHEN g."refreshRequestedAt">g."capturedAt" AND cardinality(g."dirtyProductIds")=0
            THEN ARRAY[]::text[]
          WHEN ${productId}=ANY(g."dirtyProductIds") THEN g."dirtyProductIds"
          WHEN cardinality(g."dirtyProductIds")>=32 THEN ARRAY[]::text[]
          ELSE array_append(g."dirtyProductIds",${productId}) END,
        "refreshRequestedAt"=GREATEST(clock_timestamp() AT TIME ZONE 'UTC',g."capturedAt"+interval '1 millisecond',g."refreshRequestedAt"+interval '1 millisecond'),
        "updatedAt"=now() AT TIME ZONE 'UTC'
    WHERE g."organizationId"=${organizationId} AND (
      g.status IN ('BUILDING','MATCHING') OR
      (g.status='READY' AND g."expiresAt">(now() AT TIME ZONE 'UTC') AND EXISTS (
        SELECT 1 FROM "MMarketCatalogReadRow" r WHERE r."generationId"=g.id AND r."productId"=${productId}
      )))
  `;
}
