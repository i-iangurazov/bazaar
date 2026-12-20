import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { readCatalogProjectionChunk } from "./mMarketDraftPreview";
import type { CatalogPageInput } from "@/lib/mMarketCatalogPage";

type Scope = Parameters<typeof readCatalogProjectionChunk>[0];

async function mappedStores(scope: Scope) {
  await assertMarketplaceFeature(scope.organizationId);
  const mappings = await prisma.mMarketBranchMapping.findMany({
    where: {
      orgId: scope.organizationId,
      store: { organizationId: scope.organizationId },
      ...(scope.storeIds ? { storeId: { in: scope.storeIds } } : {}),
    },
    select: { storeId: true, mmarketBranchId: true, store: { select: { name: true } } },
    orderBy: [{ store: { name: "asc" } }, { storeId: "asc" }],
  });
  return mappings.filter((row) => row.mmarketBranchId.trim());
}

/** Source IDs are ordered and bounded. Include historical selections even if the
 * product was archived or removed from the active assortment. */
export async function buildCatalogProjectionChunk(
  scope: Scope,
  { afterProductId, limit }: { afterProductId: string | null; limit: number },
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2000)
    throw Error("Invalid catalog projection batch size");
  const stores = await mappedStores(scope);
  const storeIds = stores.map((row) => row.storeId);
  // Prisma's uncorrelated IN subplans can materialize the entire membership
  // table for every outer SKU at large scale. Correlate indexed existence
  // probes to the current keyset row and keep the result strictly bounded.
  const activeMembership = storeIds.length
    ? Prisma.sql`NOT p."isDeleted" AND EXISTS (
    SELECT 1 FROM "StoreProduct" m WHERE m."productId"=p.id
      AND m."organizationId"=p."organizationId" AND m."isActive"
      AND m."storeId" IN (${Prisma.join(storeIds)})
  )`
    : Prisma.sql`false`;
  const includedHistory =
    scope.storeIds?.length === 0
      ? Prisma.sql`false`
      : Prisma.sql`EXISTS (
    SELECT 1 FROM "MMarketIncludedProduct" h WHERE h."productId"=p.id AND h."orgId"=p."organizationId"
      ${scope.storeIds ? Prisma.sql`AND h."storeId" IN (${Prisma.join(scope.storeIds)})` : Prisma.empty}
  )`;
  const items = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "Product" p WHERE p."organizationId"=${scope.organizationId}
      ${afterProductId ? Prisma.sql`AND p.id>${afterProductId}` : Prisma.empty}
      AND ((${activeMembership}) OR ${includedHistory})
    ORDER BY p.id LIMIT ${limit + 1}
  `;
  const productIds = items.slice(0, limit).map((item) => item.id);
  const done = items.length <= limit;
  const chunk = await readCatalogProjectionChunk(scope, productIds);
  return {
    productIds,
    report: chunk.report,
    history: chunk.history,
    matchSources: chunk.matchInputs?.rows ?? [],
    matchTargets: chunk.matchInputs?.targets ?? [],
    nextProductId: productIds.at(-1) ?? afterProductId,
    done,
  };
}

/** A cold catalog can display real source rows immediately while exact global
 * readiness is constructed in the background. No local row is asserted ready
 * until a complete generation has reconciled every SKU and branch. */
export async function readLiveCatalogPage(scope: Scope, input: CatalogPageInput) {
  const mapped = await mappedStores(scope);
  const storeIds = mapped.map((row) => row.storeId);
  const store = storeIds.includes(input.storeId ?? "") ? input.storeId : undefined;
  const activeStores = store ? [store] : storeIds;
  const branches = mapped.map((row) => ({
    id: row.storeId,
    name: row.store.name,
    branchId: row.mmarketBranchId.trim(),
    count: 0,
    passed: 0,
  }));
  if (!activeStores.length) return { rows: [], stores: branches, total: 0, page: 1 };
  const search = input.search?.trim().toLocaleLowerCase() ?? "";
  const uppercase = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯӨҮҢ";
  const lowercase = uppercase.toLowerCase();
  const fold = (column: Prisma.Sql) =>
    Prisma.sql`translate(lower(${column}), ${uppercase}, ${lowercase})`;
  // Avoid LIKE wildcard interpretation of literal SKU/name searches.
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  const order =
    input.sort === "sku"
      ? Prisma.sql`lower(p.sku), lower(coalesce(nullif(d."listingTitle", ''), p.name)), p.id`
      : Prisma.sql`lower(coalesce(nullif(d."listingTitle", ''), p.name)), lower(p.sku), p.id`;
  const rows = await prisma.$queryRaw<{ id: string; total: bigint }[]>`
    SELECT p.id, count(*) OVER() AS total
    FROM "Product" p
    LEFT JOIN "MMarketDraft" d ON d."productId" = p.id AND d."organizationId" = p."organizationId"
    ${
      search
        ? Prisma.sql`LEFT JOIN (SELECT DISTINCT b."productId" FROM "ProductBarcode" b
      WHERE b."organizationId" = ${scope.organizationId} AND ${fold(Prisma.sql`b.value`)} LIKE ${pattern}
    ) AS barcode_match ON barcode_match."productId" = p.id`
        : Prisma.empty
    }
    WHERE p."organizationId" = ${scope.organizationId} AND NOT p."isDeleted"
      AND EXISTS (SELECT 1 FROM "StoreProduct" m WHERE m."productId" = p.id
        AND m."organizationId" = p."organizationId" AND m."isActive"
        AND m."storeId" IN (${Prisma.join(activeStores)}))
      ${input.category !== undefined ? Prisma.sql`AND coalesce(nullif(d.category, ''), p.category, '') = ${input.category}` : Prisma.empty}
      ${
        search
          ? Prisma.sql`AND (${fold(Prisma.sql`coalesce(nullif(d."listingTitle", ''), p.name)`)} LIKE ${pattern}
        OR ${fold(Prisma.sql`p.sku`)} LIKE ${pattern} OR barcode_match."productId" IS NOT NULL)`
          : Prisma.empty
      }
    ORDER BY ${order}
    LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}
  `;
  if (!rows.length) return { rows: [], stores: branches, total: 0, page: input.page };
  const chunk = await readCatalogProjectionChunk(
    scope,
    rows.map((row) => row.id),
  );
  const byId = new Map(chunk.report.rows.map((row) => [row.productId, row]));
  const products = rows.flatMap(({ id }) => {
    const item = byId.get(id);
    if (!item) return [];
    // The global duplicate/history check is pending. Do not expose a draft as ready here.
    const row =
      store && !item.storeIds.includes(store)
        ? {
            ...item,
            price: null,
            reasons: [
              "unavailable" as const,
              ...item.reasons.filter((reason) => reason !== "unavailable"),
            ],
          }
        : item;
    return [{ ...row, draftSummary: undefined }];
  });
  return { rows: products, stores: branches, total: Number(rows[0].total), page: input.page };
}

// The interactive request only needs a threshold decision, not a full count.
export async function catalogProjectionSize(scope: Scope, threshold: number) {
  const stores = await mappedStores(scope);
  const storeIds = stores.map((row) => row.storeId);
  const activeMembership = storeIds.length
    ? Prisma.sql`NOT p."isDeleted" AND EXISTS (SELECT 1 FROM "StoreProduct" m WHERE m."productId"=p.id
        AND m."organizationId"=p."organizationId" AND m."isActive"
        AND m."storeId" IN (${Prisma.join(storeIds)}))`
    : Prisma.sql`false`;
  const includedHistory =
    scope.storeIds?.length === 0
      ? Prisma.sql`false`
      : Prisma.sql`EXISTS (SELECT 1 FROM "MMarketIncludedProduct" h
        WHERE h."productId"=p.id AND h."orgId"=p."organizationId"
        ${scope.storeIds ? Prisma.sql`AND h."storeId" IN (${Prisma.join(scope.storeIds)})` : Prisma.empty})`;
  const rows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT count(*) AS count FROM (
      SELECT p.id FROM "Product" p WHERE p."organizationId" = ${scope.organizationId}
        AND ((${activeMembership}) OR ${includedHistory})
      LIMIT ${threshold + 1}
    ) AS scoped
  `;
  return Number(rows[0]?.count ?? 0);
}

export async function shouldUseCatalogProjection(scope: Scope, threshold = 1000) {
  return (await catalogProjectionSize(scope, threshold)) > threshold;
}
