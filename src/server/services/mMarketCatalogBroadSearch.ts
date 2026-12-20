import type { Prisma } from "@prisma/client";

// A negative scan of the narrow fact heap is useful only for very broad
// searches. Bound the list to avoid transferring most of the generation when
// the normal indexed positive search is cheaper.
const MAX_EXCLUDED = 4096;

type ScopeCounts = {
  products: number;
  pairs: number;
  available: number;
  toAdd: number;
  storeCount: number;
};

type GlobalCounts = {
  total: number;
  readyCount: number;
  includedCount: number;
  supplierCount: number;
  reasonCounts: Record<string, number>;
  toAddStoreCounts?: Record<string, number>;
  scope: ScopeCounts;
};

type Exclusions = {
  covered: number;
  total: number;
  readyCount: number;
  includedCount: number;
  supplierCount: number;
  reasonCounts: Record<string, number>;
  toAddStoreCounts: Record<string, number>;
  products: number;
  pairs: number;
  available: number;
  toAdd: number;
  productIds: string[];
};

/** Exact subtraction is available only for the unfiltered global catalog.
 * Completeness is checked against the immutable projection metadata. A partial
 * companion from a legacy generation cannot return an underestimated count.
 */
export async function readBroadCatalogComplement(
  tx: Prisma.TransactionClient,
  generationId: string,
  global: GlobalCounts,
  literalPredicate: Prisma.Sql,
) {
  const [result] = await tx.$queryRaw<{ counts: Exclusions }[]>`
    WITH excluded AS MATERIALIZED (
      SELECT "productId",reasons,ready,"selectedCount","missingPhotos","pairCount","availableCount","toAddStores"
      FROM "MMarketCatalogSearchFact" f WHERE f."generationId"=${generationId}
        AND NOT (${literalPredicate}) LIMIT ${MAX_EXCLUDED + 1}
    ), counts AS (
      SELECT count(*) AS total,count(*) FILTER(WHERE ready) AS "readyCount",
        count(*) FILTER(WHERE "selectedCount">0) AS "includedCount",
        count(*) FILTER(WHERE "missingPhotos">0) AS "supplierCount",
        count(*) FILTER(WHERE "pairCount">0) AS products,
        coalesce(sum("pairCount"),0) AS pairs,coalesce(sum("availableCount"),0) AS available,
        coalesce(sum(cardinality("toAddStores")) FILTER(WHERE ready),0) AS "toAdd"
      FROM excluded
    ) SELECT to_jsonb(c) || jsonb_build_object('covered',CASE WHEN c.total<=${MAX_EXCLUDED} THEN (SELECT count(*) FROM "MMarketCatalogSearchFact" WHERE "generationId"=${generationId}) END,
      'reasonCounts',CASE WHEN c.total<=${MAX_EXCLUDED} THEN coalesce((
        SELECT jsonb_object_agg(reason,n) FROM (
          SELECT reason,count(*) n FROM excluded CROSS JOIN LATERAL unnest(reasons) AS reason GROUP BY reason
        ) x),'{}'::jsonb) END,
      'toAddStoreCounts',CASE WHEN c.total<=${MAX_EXCLUDED} THEN coalesce((
        SELECT jsonb_object_agg(store,n) FROM (
          SELECT store,count(*) n FROM excluded CROSS JOIN LATERAL unnest("toAddStores") AS store WHERE ready GROUP BY store
        ) x),'{}'::jsonb) END,
      'productIds',CASE WHEN c.total<=${MAX_EXCLUDED} THEN coalesce((SELECT jsonb_agg("productId") FROM excluded),'[]'::jsonb) END
    ) AS counts FROM counts c
  `;
  const excluded = result.counts;
  if (excluded.covered !== global.total || excluded.total > MAX_EXCLUDED) return undefined;
  const subtract = (counts: Record<string, number>, removed: Record<string, number>) => {
    const difference: Record<string, number> = {};
    for (const [key, total] of Object.entries(counts)) {
      const rest = total - (removed[key] ?? 0);
      if (rest > 0) difference[key] = rest;
    }
    return difference;
  };
  // Generations built before per-store statistics were introduced cannot
  // subtract a vanished branch from a distinct count. An empty exclusion set
  // remains safe, since no branch can disappear.
  if (!global.toAddStoreCounts && Object.keys(excluded.toAddStoreCounts).length) return undefined;
  const invalidCounts = (base: Record<string, number>, removed: Record<string, number>) =>
    Object.entries(removed).some(([key, value]) => value < 0 || value > (base[key] ?? 0));
  if (
    excluded.readyCount > global.readyCount ||
    excluded.includedCount > global.includedCount ||
    excluded.supplierCount > global.supplierCount ||
    excluded.products > global.scope.products ||
    excluded.pairs > global.scope.pairs ||
    excluded.available > global.scope.available ||
    excluded.toAdd > global.scope.toAdd ||
    invalidCounts(global.reasonCounts, excluded.reasonCounts) ||
    (global.toAddStoreCounts && invalidCounts(global.toAddStoreCounts, excluded.toAddStoreCounts))
  )
    return undefined;
  const total = global.total - excluded.total;
  return {
    searchedCount: total,
    readyCount: global.readyCount - excluded.readyCount,
    includedCount: global.includedCount - excluded.includedCount,
    reasonCounts: subtract(global.reasonCounts, excluded.reasonCounts),
    total,
    supplierCount: global.supplierCount - excluded.supplierCount,
    scope: {
      products: global.scope.products - excluded.products,
      pairs: global.scope.pairs - excluded.pairs,
      available: global.scope.available - excluded.available,
      toAdd: global.scope.toAdd - excluded.toAdd,
      storeCount: global.toAddStoreCounts
        ? Object.keys(subtract(global.toAddStoreCounts, excluded.toAddStoreCounts)).length
        : global.scope.storeCount,
    },
    excludedProductIds: excluded.productIds,
  };
}

// A ready generation never adds or removes product membership in place. Facts
// remain synchronized by SQL triggers on all delta writes. Cache only positive
// coverage for a bounded number of physical generations; partial companions
// are rechecked and always use the existing exact positive query meanwhile.
const completeGenerations = new Map<string, Promise<boolean>>();
export function hasCompleteCatalogSearchFacts(
  tx: Prisma.TransactionClient,
  generationId: string,
  total: number,
) {
  const key = `${generationId}:${total}`;
  const cached = completeGenerations.get(key);
  if (cached) return cached;
  const pending = tx.$queryRaw<{ covered: bigint }[]>`
    SELECT count(*) AS covered FROM "MMarketCatalogSearchFact" WHERE "generationId"=${generationId}
  `.then(([row]) => Number(row.covered) === total);
  completeGenerations.set(key, pending);
  if (completeGenerations.size > 32)
    completeGenerations.delete(completeGenerations.keys().next().value!);
  void pending.then(
    (complete) => {
      if (!complete) completeGenerations.delete(key);
    },
    () => completeGenerations.delete(key),
  );
  return pending;
}
