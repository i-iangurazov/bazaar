import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { MarketReport, MarketRow } from "@/lib/mMarketBranches";
import { draftBrandKey, type DraftSummary } from "@/lib/mMarketDraft";
import { canFillDraft, draftActions, type DraftSlot } from "@/lib/mMarketDraftBatch";
import {
  fromSupplier,
  localMatches,
  referenceColumns,
  reviewKeys,
  type MakerLead,
  type MatchRecord,
  type MatchSource,
} from "@/lib/mMarketMatches";
import type {
  CatalogFilter,
  CatalogPageInput,
  CatalogSelectionInput,
} from "@/lib/mMarketCatalogPage";
import type { WorkspacePageInput, WorkspaceActionInput } from "@/lib/mMarketWorkspacePage";
import { prisma } from "@/server/db/prisma";
import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import {
  hasCompleteCatalogSearchFacts,
  readBroadCatalogComplement,
} from "./mMarketCatalogBroadSearch";

type Scope = { organizationId: string; userId: string; storeIds: string[] | null };
type Tx = Prisma.TransactionClient;
type MatchTarget = { revision: number; hash: string; eligible: boolean; needsPhoto: boolean };
type History = {
  productId: string;
  storeId: string | null;
  sentSku: string | null;
  sentBranchId: string | null;
};
type Chunk = {
  report: MarketReport;
  history: History[];
  matchSources: MatchSource[];
  matchTargets: Array<[string, MatchTarget]>;
};
type Store = MarketReport["stores"][number];
type Metadata = {
  stores: Store[];
  limited: boolean;
  duplicate: boolean;
  requiredPhotos: number;
  passed?: number;
  omitted?: number | null;
  selectedTotal?: number;
  unavailableCount?: number;
  total?: number;
  globalFacets?: {
    categories: string[];
    categoryCounts?: Record<string, number>;
    toAddStoreCounts?: Record<string, number>;
    issues: MarketRow["reasons"][number][];
    reasonCounts: Record<string, number>;
    includedCount: number;
    supplierCount: number;
    scope: {
      products: number;
      pairs: number;
      available: number;
      toAdd: number;
      storeCount: number;
    };
  };
};
export type CatalogProjectionGeneration = {
  id: string;
  organizationId: string;
  createdById: string;
  scopeHash: string;
  allStores: boolean;
  storeIds: string[];
  status: "BUILDING" | "MATCHING" | "READY" | "FAILED" | "DELETING";
  cursor: string | null;
  matchCursor: string | null;
  processedCount: number;
  matchProcessedCount: number;
  consecutiveFailures: number;
  totalCount: number | null;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  errorMessage: string | null;
  capturedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  refreshRequestedAt: Date | null;
  dirtyProductIds: string[];
  viewId: string | null;
  expiresAt: Date;
  metadata: Metadata | null;
};
const GENERATION_MS = 15 * 60_000;
const SELECTION_MS = 60 * 60_000;
const conflict = () => new AppError("conflict", "CONFLICT", 409);
// Prisma DateTime maps to a timestamp without time zone storing UTC.
export const catalogUtcTimestamp = (value: Date) =>
  Prisma.sql`(${value.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
const sortedStores = (scope: Scope) => [...new Set(scope.storeIds ?? [])].sort();
export const catalogProjectionScopeHash = (scope: Scope) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "repeat-v6",
        scope.organizationId,
        scope.storeIds === null ? null : sortedStores(scope),
      ]),
    )
    .digest("hex");
export const catalogProjectionScopeKey = catalogProjectionScopeHash;

async function getGeneration(scope: Scope, id: string, tx: Tx = prisma) {
  const [generation] = await tx.$queryRaw<CatalogProjectionGeneration[]>`
    SELECT * FROM "MMarketCatalogReadGeneration"
    WHERE id = ${id} AND "organizationId" = ${scope.organizationId}
      AND "scopeHash" = ${catalogProjectionScopeHash(scope)}
  `;
  if (!generation) throw conflict();
  return generation;
}

export async function createCatalogProjection(
  scope: Scope,
  options: { id?: string; capturedAt?: Date; expiresAt?: Date } = {},
  tx: Tx = prisma,
) {
  const capturedAt = options.capturedAt ?? new Date();
  const [generation] = await tx.$queryRaw<CatalogProjectionGeneration[]>`
    INSERT INTO "MMarketCatalogReadGeneration"
      (id,"organizationId","createdById","scopeHash","allStores","storeIds","capturedAt","expiresAt","createdAt","updatedAt")
    VALUES (${options.id ?? randomUUID()},${scope.organizationId},${scope.userId},
      ${catalogProjectionScopeHash(scope)},${scope.storeIds === null},${sortedStores(scope)}::text[],
      ${catalogUtcTimestamp(capturedAt)},${catalogUtcTimestamp(options.expiresAt ?? new Date(capturedAt.getTime() + GENERATION_MS))},(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC'))
    RETURNING *
  `;
  return generation;
}

const sortKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/\d+/g, (part) => part.replace(/^0+(?=\d)/, "").padStart(32, "0"));

const resolvedByReference = (row: DraftSummary) =>
  !!row.reference &&
  !row.categoryCheck &&
  !row.templateCheck &&
  !row.photoMissing &&
  row.missing.every((key) => key === "manufacturer" || (key === "color" && !!row.reference?.color));
const aiEligible = (row?: DraftSummary | null) =>
  !!row && canFillDraft(row) && !resolvedByReference(row);
const rowMetadata = (report: MarketReport): Metadata => ({
  stores: report.stores.map((store) => ({ ...store, count: 0, passed: 0 })),
  limited: report.limited,
  duplicate: report.duplicate,
  requiredPhotos: report.requiredPhotos,
});
const mappingIdentity = (metadata: Metadata) =>
  JSON.stringify([
    metadata.limited,
    metadata.duplicate,
    metadata.requiredPhotos,
    metadata.stores.map(({ id, name, branchId }) => [id, name, branchId]),
  ]);
function collectRows(chunk: Chunk) {
  const sources = new Map(chunk.matchSources.map((item) => [item.productId, item]));
  const targets = new Map(chunk.matchTargets);
  return chunk.report.rows.map((row) => {
    const source = sources.get(row.productId);
    const target = targets.get(row.productId);
    const summary = row.draftSummary;
    return {
      productId: row.productId,
      sku: row.sku,
      name: row.name,
      category: row.category,
      sortName: sortKey(row.name),
      sortSku: sortKey(row.sku),
      normalizedSku: row.sku.trim().toUpperCase(),
      searchText: [row.name, row.sku, ...row.barcodes]
        .map((value) => value.toLocaleLowerCase())
        .join("\u001f"),
      workspaceSearchText: (row.name + " " + row.sku).toLowerCase(),
      barcodes: row.barcodes,
      reasons: row.reasons,
      reviewKeys: reviewKeys(summary ?? undefined),
      ready: row.reasons.length === 0,
      missingPhotos: row.missingPhotos,
      selectedCount: row.selectedStores.length,
      availableCount: row.storeIds.length,
      pairCount: new Set([...row.storeIds, ...row.unavailable.map((item) => item.storeId)]).size,
      toAddStores: row.storeIds.filter((storeId) => !row.selectedStores.includes(storeId)),
      draftRevision: row.revision,
      draftStale: !!summary?.stale,
      canPrepare: !summary || summary.canPrepare === true,
      canMatch: !!summary?.canMatchCategory,
      canConfirmMaker: !!summary?.canConfirmMaker,
      hasReference: !!summary?.reference,
      hasCategoryGroup: !!summary?.categoryGroup,
      canFill: !!summary && canFillDraft(summary),
      aiEligible: aiEligible(summary),
      supplierEligible: false,
      matchTitleKey: source ? draftBrandKey(source.title) : null,
      matchModelKey: source ? draftBrandKey(source.model) : null,
      matchBrandKey: source ? draftBrandKey(source.brand) : null,
      matchTypeKey: source ? draftBrandKey(source.type) : null,
      matchColorKey: source ? draftBrandKey(source.color) : null,
      matchListingKey: source ? draftBrandKey(source.listingTitle ?? "") : null,
      matchManufacturerKey: source?.proof ? draftBrandKey(source.proof.manufacturer) : null,
      hasMatchTarget: !!target,
      matchSource: source ?? null,
      matchTarget: target ?? null,
      payload: row,
    };
  });
}

function collectPairs(report: MarketReport) {
  const branches = new Map(report.stores.map(({ id, branchId }) => [id, branchId]));
  return report.rows.flatMap((row) => {
    const offers = new Map(row.branchOffers.map((offer) => [offer.storeId, offer]));
    const available = new Set(row.storeIds);
    const ids = new Set([...row.storeIds, ...row.unavailable.map((item) => item.storeId)]);
    const selected = new Set(row.selectedStores);
    const exported = new Set(row.exportedStores);
    return [...ids].map((storeId) => {
      const branchId = branches.get(storeId);
      if (!branchId) throw conflict();
      const offer = offers.get(storeId);
      return {
        productId: row.productId,
        storeId,
        branchId,
        quantity: offer?.quantity ?? null,
        price: offer?.price ?? null,
        available: available.has(storeId),
        selected: selected.has(storeId),
        exported: exported.has(storeId),
      };
    });
  });
}

export async function appendCatalogProjectionChunk(
  scope: Scope,
  id: string,
  chunk: Chunk,
  tx: Tx = prisma,
) {
  const generation = await getGeneration(scope, id, tx);
  if (generation.status !== "BUILDING") throw conflict();
  const metadata = rowMetadata(chunk.report);
  if (generation.metadata && mappingIdentity(generation.metadata) !== mappingIdentity(metadata))
    throw conflict();
  if (!generation.metadata) {
    await tx.$executeRaw`
      UPDATE "MMarketCatalogReadGeneration" SET metadata=${JSON.stringify(metadata)}::jsonb, "updatedAt"=(now() AT TIME ZONE 'UTC')
      WHERE id=${id} AND status='BUILDING'
    `;
  }
  const rows = collectRows(chunk);
  if (rows.length)
    await tx.$executeRaw`
    INSERT INTO "MMarketCatalogReadRow"
      ("generationId","productId",sku,name,category,"sortName","sortSku","normalizedSku","searchText","workspaceSearchText",
       barcodes,reasons,"reviewKeys",ready,"missingPhotos","selectedCount","availableCount","pairCount","toAddStores","draftRevision","draftStale",
       "canPrepare","canMatch","canConfirmMaker","hasReference","hasCategoryGroup","canFill","aiEligible","supplierEligible","matchTitleKey","matchModelKey","matchBrandKey",
       "matchTypeKey","matchColorKey","matchListingKey","matchManufacturerKey","hasMatchTarget",
       "matchSource","matchTarget",payload)
    SELECT ${id}, r.* FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r(
      "productId" text,sku text,name text,category text,"sortName" text,"sortSku" text,
      "normalizedSku" text,"searchText" text,"workspaceSearchText" text,barcodes text[],reasons text[],"reviewKeys" text[],
      ready boolean,"missingPhotos" integer,"selectedCount" integer,"availableCount" integer,"pairCount" integer,"toAddStores" text[],
      "draftRevision" integer,"draftStale" boolean,"canPrepare" boolean,"canMatch" boolean,"canConfirmMaker" boolean,
      "hasReference" boolean,"hasCategoryGroup" boolean,"canFill" boolean,"aiEligible" boolean,"supplierEligible" boolean,
      "matchTitleKey" text,"matchModelKey" text,"matchBrandKey" text,
      "matchTypeKey" text,"matchColorKey" text,"matchListingKey" text,"matchManufacturerKey" text,
      "hasMatchTarget" boolean,"matchSource" jsonb,"matchTarget" jsonb,payload jsonb)
  `;
  const pairs = collectPairs(chunk.report);
  if (pairs.length)
    await tx.$executeRaw`
    INSERT INTO "MMarketCatalogReadPair"
      ("generationId","productId","storeId","branchId",quantity,price,available,selected,exported)
    SELECT ${id},p.* FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS p(
      "productId" text,"storeId" text,"branchId" text,quantity float8,price float8,
      available boolean,selected boolean,exported boolean)
  `;
  const history = chunk.history.map((item) => ({ ...item, storeKey: item.storeId ?? "" }));
  if (history.length)
    await tx.$executeRaw`
    INSERT INTO "MMarketCatalogReadHistory"("generationId","productId","storeKey","storeId","sentSku","sentBranchId")
    SELECT ${id},h."productId",h."storeKey",h."storeId",h."sentSku",h."sentBranchId"
    FROM jsonb_to_recordset(${JSON.stringify(history)}::jsonb) AS h(
      "productId" text,"storeKey" text,"storeId" text,"sentSku" text,"sentBranchId" text)
  `;
  const unavailable = chunk.report.unavailableSelections;
  if (unavailable.length)
    await tx.$executeRaw`
    INSERT INTO "MMarketCatalogReadUnavailable"("generationId","productId","storeId",payload)
    SELECT ${id},u.value->>'productId',u.value->>'storeId',u.value
    FROM jsonb_array_elements(${JSON.stringify(unavailable)}::jsonb) AS u
  `;
  return { inserted: rows.length };
}

export async function prepareProjectionMatching(scope: Scope, id: string, tx: Tx = prisma) {
  const generation = await getGeneration(scope, id, tx);
  if (generation.status !== "BUILDING") throw conflict();
  // A chunk-local duplicate check is insufficient; apply the exact same
  // normalized SKU rule over every product in this authorized generation.
  await tx.$executeRaw`
    WITH duplicates AS MATERIALIZED (
      SELECT "normalizedSku" FROM "MMarketCatalogReadRow"
      WHERE "generationId"=${id} AND "normalizedSku" <> ''
      GROUP BY "normalizedSku" HAVING count(*) > 1
    )
    UPDATE "MMarketCatalogReadRow" r
      SET reasons=array_append(r.reasons,'duplicateSku'), ready=false,
          payload=jsonb_set(r.payload,'{reasons}',to_jsonb(array_append(r.reasons,'duplicateSku')))
    FROM duplicates d
    WHERE r."generationId"=${id} AND r."normalizedSku"=d."normalizedSku"
      AND NOT 'duplicateSku'=ANY(r.reasons)
  `;
}

async function computeCatalogProjectionMetadata(generation: CatalogProjectionGeneration, tx: Tx) {
  const id = generation.id;
  if (!generation.metadata) throw conflict();
  const [counts] = await tx.$queryRaw<
    Array<{
      total: bigint;
      passed: bigint;
      selectedTotal: bigint;
      includedCount: bigint;
      supplierCount: bigint;
    }>
  >`
    SELECT count(*) AS total, count(*) FILTER (WHERE ready) AS passed,
      coalesce(sum("selectedCount"),0) AS "selectedTotal",
      count(*) FILTER (WHERE "selectedCount">0) AS "includedCount",
      count(*) FILTER (WHERE "missingPhotos">0) AS "supplierCount"
    FROM "MMarketCatalogReadRow" WHERE "generationId"=${id}
  `;
  const storeCounts = await tx.$queryRaw<Array<{ storeId: string; count: bigint; passed: bigint }>>`
    WITH available AS MATERIALIZED (
      SELECT "storeId","productId" FROM "MMarketCatalogReadPair" WHERE "generationId"=${id} AND available
    ), ready_rows AS MATERIALIZED (
      SELECT "productId" FROM "MMarketCatalogReadRow" WHERE "generationId"=${id} AND ready
    )
    SELECT a."storeId",count(*) AS count,count(r."productId") AS passed
    FROM available a LEFT JOIN ready_rows r USING ("productId") GROUP BY a."storeId"
  `;
  const byStore = new Map(storeCounts.map((row) => [row.storeId, row]));
  const [omitted] = await tx.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*) AS count FROM "MMarketCatalogReadHistory" h
    LEFT JOIN "MMarketCatalogReadRow" r USING ("generationId","productId")
    LEFT JOIN "MMarketCatalogReadPair" p
      ON p."generationId"=h."generationId" AND p."productId"=h."productId" AND p."storeId"=h."storeId"
    WHERE h."generationId"=${id}
      AND (p."productId" IS NULL OR NOT coalesce((r.payload->'coveredHistory') ? h."storeId", p.available AND r.ready, false) OR
        (h."sentSku" IS NOT NULL AND h."sentSku" IS DISTINCT FROM r.sku) OR
        (h."sentBranchId" IS NOT NULL AND h."sentBranchId" IS DISTINCT FROM p."branchId"))
  `;
  const [unavailable] = await tx.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*) AS count FROM "MMarketCatalogReadUnavailable" WHERE "generationId"=${id}
  `;
  const categoryCounts = Object.fromEntries(
    (
      await tx.$queryRaw<{ category: string; count: bigint }[]>`
    SELECT category,count(*) AS count FROM "MMarketCatalogReadRow" WHERE "generationId"=${id}
    GROUP BY category
  `
    ).map((row) => [row.category, Number(row.count)]),
  );
  const categories = Object.keys(categoryCounts).sort();
  const toAddStoreCounts = Object.fromEntries(
    (
      await tx.$queryRaw<{ store: string; count: bigint }[]>`
    SELECT store,count(*) AS count FROM "MMarketCatalogReadRow"
      CROSS JOIN LATERAL unnest("toAddStores") AS store WHERE "generationId"=${id} AND ready GROUP BY store
  `
    ).map((row) => [row.store, Number(row.count)]),
  );
  const reasonStats = await tx.$queryRaw<
    Array<{ reason: MarketRow["reasons"][number]; count: bigint }>
  >`
    SELECT reason,count(*) AS count FROM "MMarketCatalogReadRow"
    CROSS JOIN LATERAL unnest(reasons) AS reason
    WHERE "generationId"=${id} GROUP BY reason ORDER BY reason
  `;
  const [globalPairs] = await tx.$queryRaw<
    { products: bigint; pairs: bigint; available: bigint; toAdd: bigint }[]
  >`
    SELECT count(*) FILTER (WHERE "pairCount">0) AS products,
      coalesce(sum("pairCount"),0) AS pairs,coalesce(sum("availableCount"),0) AS available,
      coalesce(sum(cardinality("toAddStores")) FILTER (WHERE ready),0) AS "toAdd"
    FROM "MMarketCatalogReadRow" WHERE "generationId"=${id}
  `;
  const metadata: Metadata = {
    ...generation.metadata,
    stores: generation.metadata.stores.map((store) => ({
      ...store,
      count: Number(byStore.get(store.id)?.count ?? 0),
      passed: Number(byStore.get(store.id)?.passed ?? 0),
    })),
    total: Number(counts.total),
    passed: Number(counts.passed),
    selectedTotal: Number(counts.selectedTotal),
    unavailableCount: Number(unavailable.count),
    omitted:
      generation.metadata.limited || generation.metadata.duplicate ? null : Number(omitted.count),
    globalFacets: {
      categories,
      categoryCounts,
      toAddStoreCounts,
      issues: reasonStats.map((row) => row.reason),
      reasonCounts: Object.fromEntries(
        reasonStats.map(({ reason, count }) => [reason, Number(count)]),
      ),
      includedCount: Number(counts.includedCount),
      supplierCount: Number(counts.supplierCount),
      scope: {
        products: Number(globalPairs.products),
        pairs: Number(globalPairs.pairs),
        available: Number(globalPairs.available),
        toAdd: Number(globalPairs.toAdd),
        storeCount: Object.keys(toAddStoreCounts).length,
      },
    },
  };
  return metadata;
}

export async function finalizeCatalogProjection(
  scope: Scope,
  id: string,
  _metadata?: unknown,
  tx: Tx = prisma,
) {
  const generation = await getGeneration(scope, id, tx);
  if (generation.status !== "MATCHING" || !generation.metadata) throw conflict();
  const metadata = await computeCatalogProjectionMetadata(generation, tx);
  const finishedAt = new Date();
  const saved = await tx.$executeRaw`
    UPDATE "MMarketCatalogReadGeneration"
    SET status='READY',metadata=${JSON.stringify(metadata)}::jsonb,
      "completedAt"=${catalogUtcTimestamp(finishedAt)},"updatedAt"=${catalogUtcTimestamp(finishedAt)},
      "expiresAt"=${catalogUtcTimestamp(new Date(finishedAt.getTime() + GENERATION_MS))}
    WHERE id=${id} AND status='MATCHING'
  `;
  if (saved !== 1) throw conflict();
  await tx.$executeRaw`
    UPDATE "MMarketCatalogReadGeneration" g SET "expiresAt"=LEAST(g."expiresAt",${catalogUtcTimestamp(finishedAt)})
    WHERE g."organizationId"=${scope.organizationId} AND g."scopeHash"=${catalogProjectionScopeHash(scope)}
      AND g.status='READY' AND g.id NOT IN (
        SELECT newer.id FROM "MMarketCatalogReadGeneration" newer
        WHERE newer."organizationId"=g."organizationId" AND newer."scopeHash"=g."scopeHash"
          AND newer.status='READY' ORDER BY newer."completedAt" DESC,newer.id DESC LIMIT 2
      ) AND NOT EXISTS (
        SELECT 1 FROM "MMarketCatalogLocalJob" j WHERE j."generationId"=g.id AND j.status IN ('QUEUED','PROCESSING')
      )
  `;
  return metadata;
}

const compatibleDonor = Prisma.sql`
  d."productId" <> t."productId" AND d."matchSource" IS NOT NULL
  AND (cardinality(t.barcodes)=0 OR cardinality(d.barcodes)=0 OR t.barcodes && d.barcodes)
  AND (t."matchBrandKey"='' OR d."matchBrandKey"='' OR t."matchBrandKey"=d."matchBrandKey")
  AND (t."matchModelKey"='' OR d."matchModelKey"='' OR t."matchModelKey"=d."matchModelKey")
  AND coalesce(d."matchSource"->>'blocked','false')<>'true'
  AND (t."matchListingKey"='' OR d."matchListingKey"='' OR t."matchListingKey"=d."matchListingKey")
  AND (t."matchColorKey"='' OR d."matchColorKey"='' OR t."matchColorKey"=d."matchColorKey")
  AND (t."matchSource"->>'categoryId' IS NULL OR d."matchSource"->>'categoryId' IS NULL OR
       t."matchSource"->>'categoryId'=d."matchSource"->>'categoryId')
`;

type ProjectionMatchUpdate = {
  productId: string;
  matchRecord: MatchRecord | null;
  supplierEligible: boolean;
  matchRecordMakerKey: string | null;
  reviewKeys: string[];
};
async function persistProjectionMatches(id: string, updates: ProjectionMatchUpdate[], tx: Tx) {
  if (updates.length)
    await tx.$executeRaw`
    UPDATE "MMarketCatalogReadRow" r SET "matchRecord"=u."matchRecord","reviewKeys"=u."reviewKeys",
      "matchRecordMakerKey"=u."matchRecordMakerKey","supplierEligible"=u."supplierEligible"
    FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS u("productId" text,"matchRecord" jsonb,"matchRecordMakerKey" text,"supplierEligible" boolean,"reviewKeys" text[])
    WHERE r."generationId"=${id} AND r."productId"=u."productId"
  `;
}

// For a bounded small generation use the existing exact in-memory matcher once.
// This avoids thousands of SQL donor probes while preserving all cross-product
// matches and never loading the large-catalog path into application memory.
export async function matchSmallProjection(scope: Scope, id: string, tx: Tx) {
  const generation = await getGeneration(scope, id, tx);
  if (
    generation.status !== "MATCHING" ||
    generation.totalCount == null ||
    generation.totalCount > 6_000
  )
    throw conflict();
  const rows = await tx.$queryRaw<
    {
      productId: string;
      matchSource: MatchSource;
      matchTarget: MatchTarget | null;
      summary: DraftSummary | null;
    }[]
  >`
    SELECT "productId","matchSource","matchTarget",payload->'draftSummary' AS summary
    FROM "MMarketCatalogReadRow" WHERE "generationId"=${id} AND "matchSource" IS NOT NULL
    ORDER BY "productId" LIMIT 6001
  `;
  if (rows.length > 6000) throw conflict();
  const targets = new Map(
    rows.flatMap((row) => (row.matchTarget ? [[row.productId, row.matchTarget] as const] : [])),
  );
  const matches = new Map(
    localMatches(
      rows.map((row) => row.matchSource),
      targets,
    ).map((match) => [match.productId, match]),
  );
  const updates: ProjectionMatchUpdate[] = rows.flatMap((row) => {
    if (!row.matchTarget) return [];
    const matchRecord = matches.get(row.productId) ?? null;
    return [
      {
        productId: row.productId,
        matchRecord,
        supplierEligible: !!matchRecord?.eligible,
        matchRecordMakerKey: matchRecord?.maker
          ? draftBrandKey(matchRecord.maker.manufacturer)
          : null,
        reviewKeys: reviewKeys(row.summary ?? undefined, matchRecord ?? undefined),
      },
    ];
  });
  await persistProjectionMatches(id, updates, tx);
  return { processed: targets.size, done: true, nextCursor: rows.at(-1)?.productId ?? null };
}

type MatchBatchRow = {
  productId: string;
  payload: MarketRow;
  matchSource: MatchSource;
  matchTarget: MatchTarget;
  photo: MatchRecord["photo"] | null;
  makers: MakerLead[] | null;
  related: MatchRecord["related"] | null;
};
export async function matchProjectionBatch(
  scope: Scope,
  id: string,
  afterProductId: string | null,
  limit: number,
  tx: Tx = prisma,
  onlyTargets?: string[],
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2_000) throw conflict();
  const generation = await getGeneration(scope, id, tx);
  if (generation.status !== "MATCHING" && !(onlyTargets && generation.status === "READY"))
    throw conflict();
  // Indexed probes return at most one exact photo, two distinct maker names
  // and five related models for each target. No donor family is loaded into
  // JavaScript, even if thousands of products share a title or model.
  const candidates = await tx.$queryRaw<MatchBatchRow[]>`
    WITH targets AS (
      SELECT * FROM "MMarketCatalogReadRow"
      WHERE "generationId"=${id} AND "hasMatchTarget"
      ${onlyTargets ? Prisma.sql`AND "productId" IN (${Prisma.join(onlyTargets)})` : Prisma.empty}
      ${afterProductId ? Prisma.sql`AND "productId">${afterProductId}` : Prisma.empty}
      ORDER BY "productId" LIMIT ${limit + 1}
    )
    SELECT t."productId",t.payload,t."matchSource",t."matchTarget",
      (
        SELECT jsonb_build_object('sku',d.sku,'url',photo.value)
        FROM "MMarketCatalogReadRow" d
        CROSS JOIN LATERAL jsonb_array_elements_text(d."matchSource"->'photos') WITH ORDINALITY photo(value,ord)
        WHERE d."generationId"=t."generationId" AND d."matchTitleKey"=t."matchTitleKey"
          AND t."matchTarget"->>'needsPhoto'='true'
          AND (t."matchModelKey"<>'' OR cardinality(t.barcodes)>0)
          AND ${compatibleDonor}
          AND ((t."matchSource"->>'model'<>'' AND t."matchModelKey"=d."matchModelKey") OR
               (cardinality(t.barcodes)>0 AND cardinality(d.barcodes)>0))
          AND NOT (t."matchSource"->'photos' ? photo.value)
        ORDER BY d."productId",photo.ord LIMIT 1
      ) AS photo,
      (
        SELECT jsonb_agg(proof) FROM (
          SELECT DISTINCT ON (d."matchManufacturerKey")
            d."matchSource"->'proof' AS proof
          FROM "MMarketCatalogReadRow" d
          WHERE d."generationId"=t."generationId" AND d."matchTitleKey"=t."matchTitleKey"
            AND t."matchTarget"->>'eligible'='true' AND d."matchManufacturerKey" IS NOT NULL
            AND ${compatibleDonor}
            AND t."matchSource"->>'brand'<>'' AND t."matchSource"->>'model'<>''
            AND t."matchSource"->>'categoryId'=d."matchSource"->>'categoryId'
            AND t."matchBrandKey"=d."matchBrandKey" AND t."matchModelKey"=d."matchModelKey"
            AND t."matchSource"->>'type'<>'' AND t."matchSource"->>'color'<>''
            AND d."matchSource"->>'type'<>'' AND d."matchSource"->>'color'<>''
            AND t."matchListingKey"=d."matchListingKey" AND t."matchTypeKey"=d."matchTypeKey"
          ORDER BY d."matchManufacturerKey",d."productId" LIMIT 2
        ) makers
      ) AS makers,
      (
        SELECT jsonb_agg(related.item ORDER BY related.id) FROM (
          SELECT jsonb_build_object('sku',d.sku,'title',d."matchSource"->>'title') AS item,
            d."productId" AS id
          FROM "MMarketCatalogReadRow" d
          WHERE d."generationId"=t."generationId" AND d."matchModelKey"=t."matchModelKey"
            AND d."matchSource" IS NOT NULL AND d."productId"<>t."productId"
            AND t."matchModelKey"<>''
            AND length(d."matchSource"->>'model')>=3 AND d."matchSource"->>'model'~'[0-9]'
            AND d."matchTitleKey"<>t."matchTitleKey"
            AND (d."matchBrandKey"='' OR t."matchBrandKey"='' OR d."matchBrandKey"=t."matchBrandKey")
          ORDER BY d."productId" LIMIT 5
        ) related
      ) AS related
    FROM targets t ORDER BY t."productId"
  `;
  const rows = candidates.slice(0, limit);
  const updates = rows.map((row) => {
    const source = row.matchSource;
    const { revision, hash, eligible } = row.matchTarget;
    const match: MatchRecord = {
      productId: row.productId,
      title: source.title,
      brand: source.brand,
      model: source.model,
      barcodes: source.barcodes,
      revision,
      hash,
      eligible,
      ...(row.photo ? { photo: row.photo } : {}),
      ...(row.related?.length ? { related: row.related } : {}),
      ...(row.makers?.length === 1 ? { maker: row.makers[0] } : {}),
      ...((row.makers?.length ?? 0) > 1 ? { ambiguous: true } : {}),
    };
    const matchRecord = match.photo || match.related || match.eligible ? match : null;
    return {
      productId: row.productId,
      matchRecord,
      supplierEligible: !!matchRecord?.eligible,
      matchRecordMakerKey: matchRecord?.maker
        ? draftBrandKey(matchRecord.maker.manufacturer)
        : null,
      reviewKeys: reviewKeys(row.payload.draftSummary ?? undefined, matchRecord ?? undefined),
    };
  });
  await persistProjectionMatches(id, updates, tx);
  return {
    processed: rows.length,
    nextCursor: rows.at(-1)?.productId ?? afterProductId,
    done: candidates.length <= limit,
  };
}

// A delta may only update listing facts. A changed assortment, stock, price,
// SKU, branch mapping or history needs the existing global source rebuild.
function sameOfferFacts(before: MarketRow, after: MarketRow) {
  const ordered = (row: MarketRow) => ({
    sku: row.sku,
    barcodes: [...row.barcodes].sort(),
    price: row.price,
    storeIds: [...row.storeIds].sort(),
    selectedStores: [...row.selectedStores].sort(),
    exportedStores: [...row.exportedStores].sort(),
    lastExportedAt: row.lastExportedAt,
    unavailable: [...row.unavailable]
      .sort((a, b) => a.storeId.localeCompare(b.storeId))
      .map((r) => [r.storeId, r.quantity]),
    branchOffers: [...row.branchOffers]
      .sort((a, b) => a.storeId.localeCompare(b.storeId))
      .map((r) => [r.storeId, r.quantity, r.price, r.hasVariantStock]),
    stock: [...row.stock]
      .sort((a, b) => a.branch_id.localeCompare(b.branch_id))
      .map((r) => [r.branch_id, r.quantity]),
  });
  return JSON.stringify(ordered(before)) === JSON.stringify(ordered(after));
}

/** The worker updates a bounded subset in-place under the generation lock. The
 * logical snapshot token rotates at commit, so readers cannot mix metadata with
 * a new listing version, and previously reviewed action tokens are invalidated. */
export async function applyCatalogProjectionDelta(
  scope: Scope,
  generation: CatalogProjectionGeneration,
  chunk: Chunk,
  tx: Tx,
) {
  const id = generation.id;
  if (
    !generation.metadata ||
    generation.status !== "READY" ||
    !generation.dirtyProductIds.length ||
    mappingIdentity(generation.metadata) !== mappingIdentity(rowMetadata(chunk.report))
  )
    return false;
  const changed = collectRows(chunk);
  if (changed.length !== generation.dirtyProductIds.length) return false;
  const previous = await tx.mMarketCatalogReadRow.findMany({
    where: { generationId: id, productId: { in: generation.dirtyProductIds } },
    select: {
      productId: true,
      ready: true,
      category: true,
      reasons: true,
      missingPhotos: true,
      toAddStores: true,
      matchTitleKey: true,
      matchModelKey: true,
      payload: true,
      matchSource: true,
      matchTarget: true,
    },
  });
  const oldRows = new Map(previous.map((row) => [row.productId, row]));
  if (previous.length !== changed.length) return false;
  const identities = changed.map((row) => row.productId);
  const history = await tx.mMarketCatalogReadHistory.findMany({
    where: { generationId: id, productId: { in: identities } },
    select: { productId: true, storeId: true, sentSku: true, sentBranchId: true },
  });
  const sortedHistory = (rows: History[]) =>
    rows
      .map((row) => JSON.stringify([row.productId, row.storeId, row.sentSku, row.sentBranchId]))
      .sort();
  if (JSON.stringify(sortedHistory(history)) !== JSON.stringify(sortedHistory(chunk.history)))
    return false;
  const unavailable = await tx.mMarketCatalogReadUnavailable.findMany({
    where: { generationId: id, productId: { in: identities } },
    select: { payload: true },
  });
  const unavailableKey = (rows: unknown[]) =>
    rows
      .map((row) => {
        const r = row as MarketReport["unavailableSelections"][number];
        return JSON.stringify([
          r.productId,
          r.storeId,
          r.sku,
          r.quantity,
          r.wasExported,
          r.outsideAssortment,
        ]);
      })
      .sort();
  if (
    JSON.stringify(unavailableKey(unavailable.map((row) => row.payload))) !==
    JSON.stringify(unavailableKey(chunk.report.unavailableSelections))
  )
    return false;
  for (const row of changed) {
    const old = oldRows.get(row.productId);
    if (!old || !sameOfferFacts(old.payload as unknown as MarketRow, row.payload)) return false;
    if (old.reasons.includes("duplicateSku") && !row.reasons.includes("duplicateSku")) {
      row.reasons.push("duplicateSku");
      row.ready = false;
    }
  }
  // Only peers sharing a donor title/model can have their photo, manufacturer
  // or related-product hint invalidated by the edited listing.
  const titles = new Set<string>();
  const models = new Set<string>();
  const differing: string[] = [];
  const matchIdentity = (source: unknown) => {
    const r = source as MatchSource | null;
    return r
      ? JSON.stringify([
          r.title,
          r.sku,
          r.brand,
          r.model,
          r.type,
          r.color,
          r.listingTitle,
          r.categoryId,
          r.barcodes,
          r.blocked,
          r.photos,
          r.proof?.manufacturer,
          r.proof?.sourceUrl,
          r.proof?.variant,
        ])
      : null;
  };
  for (const row of changed) {
    const old = oldRows.get(row.productId)!;
    differing.push(row.productId);
    // A description-only save changes the target revision but not donor identity.
    if (matchIdentity(old.matchSource) !== matchIdentity(row.matchSource)) {
      for (const key of [old.matchTitleKey, row.matchTitleKey]) if (key) titles.add(key);
      for (const key of [old.matchModelKey, row.matchModelKey]) if (key) models.add(key);
    }
  }
  const affected = await tx.mMarketCatalogReadRow.findMany({
    where: {
      generationId: id,
      hasMatchTarget: true,
      OR: [
        { productId: { in: differing } },
        { matchTitleKey: { in: [...titles] } },
        { matchModelKey: { in: [...models] } },
      ],
    },
    select: { productId: true },
    take: 501,
  });
  if (affected.length > 500) return false;
  const targetIds = [...new Set([...affected.map((r) => r.productId), ...differing])];
  // Older generations created before the aggregate counters were added receive
  // the exact counters once; subsequent single edits only change their deltas.
  const metadata =
    generation.metadata.globalFacets?.categoryCounts &&
    generation.metadata.globalFacets.toAddStoreCounts
      ? (JSON.parse(JSON.stringify(generation.metadata)) as Metadata)
      : await computeCatalogProjectionMetadata(generation, tx);
  const facets = metadata.globalFacets!;
  const categories = new Map(Object.entries(facets.categoryCounts!));
  const addStores = new Map(Object.entries(facets.toAddStoreCounts!));
  const reasons = new Map(Object.entries(facets.reasonCounts));
  const change = (map: Map<string, number>, key: string, delta: number) => {
    const count = (map.get(key) ?? 0) + delta;
    if (count < 0) throw conflict();
    if (count === 0) map.delete(key);
    else map.set(key, count);
  };
  const branches = new Map(metadata.stores.map((store) => [store.id, store.branchId]));
  for (const row of changed) {
    const old = oldRows.get(row.productId)!;
    const readyDelta = Number(row.ready) - Number(old.ready);
    metadata.passed = (metadata.passed ?? 0) + readyDelta;
    for (const store of metadata.stores)
      if (row.payload.storeIds.includes(store.id)) store.passed += readyDelta;
    if (metadata.omitted != null && history.length) {
      const coveredHistory = (data: MarketRow) =>
        history.filter(
          (h) =>
            h.productId === row.productId &&
            h.storeId &&
            (data.coveredHistory ?? (data.reasons.length ? [] : data.storeIds)).includes(
              h.storeId,
            ) &&
            (h.sentSku === null || h.sentSku === row.sku) &&
            (h.sentBranchId === null || h.sentBranchId === branches.get(h.storeId)),
        ).length;
      metadata.omitted +=
        coveredHistory(old.payload as unknown as MarketRow) - coveredHistory(row.payload);
    }
    change(categories, old.category, -1);
    change(categories, row.category, 1);
    for (const reason of old.reasons) change(reasons, reason, -1);
    for (const reason of row.reasons) change(reasons, reason, 1);
    facets.supplierCount += Number(row.missingPhotos > 0) - Number(old.missingPhotos > 0);
    if (old.ready) for (const store of old.toAddStores) change(addStores, store, -1);
    if (row.ready) for (const store of row.toAddStores) change(addStores, store, 1);
    facets.scope.toAdd +=
      Number(row.ready) * row.toAddStores.length - Number(old.ready) * old.toAddStores.length;
    const { productId, payload, matchSource, matchTarget, ...data } = row;
    await tx.mMarketCatalogReadRow.update({
      where: { generationId_productId: { generationId: id, productId } },
      data: {
        ...data,
        payload: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue,
        matchSource: matchSource
          ? (JSON.parse(JSON.stringify(matchSource)) as Prisma.InputJsonValue)
          : Prisma.DbNull,
        matchTarget: matchTarget
          ? (JSON.parse(JSON.stringify(matchTarget)) as Prisma.InputJsonValue)
          : Prisma.DbNull,
        matchRecord: Prisma.DbNull,
        matchRecordMakerKey: null,
      },
    });
  }
  facets.categoryCounts = Object.fromEntries(categories);
  facets.categories = [...categories.keys()].sort();
  facets.reasonCounts = Object.fromEntries(reasons);
  facets.issues = [...reasons.keys()].sort() as MarketRow["reasons"][number][];
  facets.toAddStoreCounts = Object.fromEntries(addStores);
  facets.scope.storeCount = addStores.size;
  const refreshed = await matchProjectionBatch(scope, id, null, targetIds.length, tx, targetIds);
  if (!refreshed.done) throw conflict();
  await tx.mMarketCatalogReadGeneration.update({
    where: { id },
    data: {
      metadata: JSON.parse(JSON.stringify(metadata)) as Prisma.InputJsonValue,
      dirtyProductIds: [],
      refreshRequestedAt: null,
      viewId: randomUUID(),
    },
  });
  return true;
}

const snapshotIdOf = (generation: CatalogProjectionGeneration) =>
  generation.viewId ?? generation.id;

async function assertCurrentView(
  scope: Scope,
  generation: CatalogProjectionGeneration,
  strict = false,
) {
  const [current] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM "MMarketCatalogReadGeneration" WHERE id=${generation.id} AND "organizationId"=${scope.organizationId}
      AND "scopeHash"=${catalogProjectionScopeHash(scope)} AND status='READY'
      AND coalesce("viewId",id)=${snapshotIdOf(generation)}
      ${strict ? Prisma.sql`AND ("refreshRequestedAt" IS NULL OR "refreshRequestedAt"<="capturedAt")` : Prisma.empty}
  `;
  if (!current) throw conflict();
}

async function getReadyGeneration(
  scope: Scope,
  id: string,
  tx: Tx = prisma,
  allowExpiredRefreshing = true,
) {
  await assertMarketplaceFeature(scope.organizationId, "LIVE", tx);
  const [generation] = await tx.$queryRaw<CatalogProjectionGeneration[]>`
    SELECT * FROM "MMarketCatalogReadGeneration" WHERE "organizationId"=${scope.organizationId}
      AND "scopeHash"=${catalogProjectionScopeHash(scope)} AND
      ("viewId"=${id} OR (id=${id} AND "viewId" IS NULL))
  `;
  if (!generation || generation.status !== "READY" || !generation.metadata) throw conflict();
  if (
    !allowExpiredRefreshing &&
    generation.refreshRequestedAt &&
    generation.refreshRequestedAt > generation.capturedAt
  )
    throw conflict();
  if (generation.expiresAt <= new Date()) {
    if (!allowExpiredRefreshing) throw conflict();
    const [refreshing] = await tx.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM "MMarketCatalogReadGeneration"
        WHERE "organizationId"=${scope.organizationId} AND "scopeHash"=${generation.scopeHash}
          AND status IN ('BUILDING','MATCHING')) AS exists
    `;
    if (!refreshing.exists) throw conflict();
  }
  return { generation, metadata: generation.metadata };
}

const ordering = (sort?: CatalogFilter["sort"]) =>
  sort === "sku"
    ? Prisma.sql`r."sortSku",r."sortName",r."productId"`
    : Prisma.sql`r."sortName",r."sortSku",r."productId"`;

// pg_trgm follows the database's character classification. In a C-locale
// database Cyrillic is not tokenized, causing a full generation scan.
// A reversible UTF-8 hex expression gives the GIN index ASCII trigrams for
// every language. Keep the literal text predicate to reject cross-byte matches.
function literalSearch(column: Prisma.Sql, term: string) {
  const pattern = "%" + term.replace(/[\\%_]/g, (character) => "\\" + character) + "%";
  const hex = Buffer.from(term, "utf8").toString("hex");
  return Prisma.sql`${column} LIKE ${pattern} ESCAPE ${"\\"}
    ${hex.length >= 3 ? Prisma.sql`AND "mmarket_search_hex"(${column}) LIKE ${"%" + hex + "%"}` : Prisma.empty}`;
}

type CatalogCounts = {
  searchedCount: number;
  readyCount: number;
  includedCount: number;
  reasonCounts: Record<string, number>;
  total: number;
  supplierCount: number;
  scope: { products: number; pairs: number; available: number; toAdd: number; storeCount: number };
  pageCandidates?: { productId: string; unavailable: boolean }[];
};
async function projectionFilter(
  tx: Tx,
  generationId: string,
  metadata: Metadata,
  input: CatalogFilter,
  pageRequest?: Pick<CatalogPageInput, "page" | "pageSize">,
) {
  const activeStore = metadata.stores.some((store) => store.id === input.storeId)
    ? input.storeId
    : undefined;
  let from = activeStore
    ? Prisma.sql`FROM "MMarketCatalogReadRow" r JOIN "MMarketCatalogReadPair" p
        ON p."generationId"=r."generationId" AND p."productId"=r."productId" AND p."storeId"=${activeStore}`
    : Prisma.sql`FROM "MMarketCatalogReadRow" r`;
  let base = Prisma.sql`r."generationId"=${generationId}
    ${
      input.availableOnly
        ? activeStore
          ? Prisma.sql`AND p.available`
          : Prisma.sql`AND r."availableCount">0`
        : Prisma.empty
    }`;
  const term = (input.search ?? "").trim().toLocaleLowerCase();
  const searchedPage = term && pageRequest ? pageRequest : undefined;
  if (
    metadata.globalFacets &&
    !activeStore &&
    input.category === undefined &&
    !term &&
    !input.availableOnly &&
    input.status === "all" &&
    !input.reason
  ) {
    const facets = metadata.globalFacets;
    return {
      from,
      filtered: base,
      reasons: Prisma.sql`r.reasons`,
      ready: Prisma.sql`r.ready`,
      selected: Prisma.sql`r."selectedCount">0`,
      order: ordering(input.sort),
      activeStore,
      activeCategory: undefined,
      activeReason: undefined,
      categories: facets.categories,
      issues: facets.issues,
      reasonCounts: facets.reasonCounts,
      searchedCount: metadata.total ?? 0,
      readyCount: metadata.passed ?? 0,
      includedCount: facets.includedCount,
      total: metadata.total ?? 0,
      supplierCount: facets.supplierCount,
      scope: facets.scope,
      pageCandidates: undefined,
    };
  }
  // Exact complement subtraction for an unfiltered global search. The
  // compact companion is useful when almost every listing matches; ordinary
  // positive index scans remain cheaper for selective terms.
  if (
    term &&
    searchedPage &&
    metadata.globalFacets &&
    metadata.total !== undefined &&
    metadata.passed !== undefined &&
    !activeStore &&
    input.category === undefined &&
    !input.availableOnly &&
    input.status === "all" &&
    !input.reason
  ) {
    const facets = metadata.globalFacets;
    // For small catalogs the ordinary positive query is already bounded.
    const complement =
      metadata.total >= 10_000
        ? await readBroadCatalogComplement(
            tx,
            generationId,
            {
              total: metadata.total,
              readyCount: metadata.passed,
              includedCount: facets.includedCount,
              supplierCount: facets.supplierCount,
              reasonCounts: facets.reasonCounts,
              toAddStoreCounts: facets.toAddStoreCounts,
              scope: facets.scope,
            },
            Prisma.sql`f."searchText" LIKE ${"%" + term.replace(/[\\%_]/g, (character) => "\\" + character) + "%"} ESCAPE ${"\\"}
      ${
        term.includes("\u001f")
          ? Prisma.sql`AND EXISTS (
        SELECT 1 FROM unnest(string_to_array(f."searchText",chr(31))) AS value WHERE strpos(value,${term})>0
      )`
          : Prisma.empty
      }`,
          )
        : undefined;
    if (complement) {
      const { excludedProductIds, ...counts } = complement;
      const filtered = Prisma.sql`${base} AND NOT r."productId"=ANY(${excludedProductIds}::text[])`;
      return {
        from,
        filtered,
        reasons: Prisma.sql`r.reasons`,
        ready: Prisma.sql`r.ready`,
        selected: Prisma.sql`r."selectedCount">0`,
        order: ordering(input.sort),
        activeStore,
        activeCategory: undefined,
        activeReason: undefined,
        categories: facets.categories,
        issues: Object.keys(counts.reasonCounts).sort() as MarketRow["reasons"],
        ...counts,
        pageCandidates: undefined,
      };
    }
  }
  const useFacts =
    !!searchedPage &&
    metadata.total !== undefined &&
    (await hasCompleteCatalogSearchFacts(tx, generationId, metadata.total));
  const available =
    activeStore && useFacts
      ? Prisma.sql`${activeStore}=ANY(r."availableStoreIds")`
      : Prisma.sql`p.available`;
  const branchSelected =
    activeStore && useFacts
      ? Prisma.sql`${activeStore}=ANY(r."selectedStoreIds")`
      : Prisma.sql`p.selected`;
  if (useFacts) {
    from = Prisma.sql`FROM "MMarketCatalogSearchFact" r`;
    base = Prisma.sql`r."generationId"=${generationId}
      ${activeStore ? Prisma.sql`AND ${activeStore}=ANY(r."pairStoreIds")` : Prisma.empty}
      ${input.availableOnly ? (activeStore ? Prisma.sql`AND (${available})` : Prisma.sql`AND r."availableCount">0`) : Prisma.empty}`;
  }
  let categories = metadata.globalFacets?.categories;
  if (!categories || activeStore || input.availableOnly) {
    // Global categories are already exact for this generation. Probe one
    // matching product per category instead of joining the whole branch.
    const rows = categories
      ? await tx.$queryRaw<{ category: string }[]>`
    SELECT c.category FROM unnest(${categories}::text[]) c(category)
    JOIN LATERAL (SELECT 1 ${from} WHERE ${base} AND r.category=c.category LIMIT 1) present ON true
    ORDER BY c.category
  `
      : await tx.$queryRaw<{ category: string }[]>`
    SELECT DISTINCT r.category ${from} WHERE ${base} ORDER BY r.category
  `;
    categories = rows.map(({ category }) => category).sort();
  }
  const activeCategory =
    input.category !== undefined && categories.includes(input.category)
      ? input.category
      : undefined;
  const broadTerm =
    useFacts && metadata.total !== undefined && metadata.total >= 10_000
      ? (
          await tx.$queryRaw<{ matches: bigint }[]>`
      SELECT count(*) FILTER(WHERE strpos("searchText",${term})>0) AS matches FROM (
        SELECT "searchText" FROM "MMarketCatalogSearchFact" r WHERE r."generationId"=${generationId}
        ORDER BY r."sortName",r."sortSku",r."productId" LIMIT 64
      ) sample
    `
        )[0].matches >= 48n
      : false;
  const searched = Prisma.sql`${base}
    ${activeCategory !== undefined ? Prisma.sql`AND r.category=${activeCategory}` : Prisma.empty}
    ${
      term
        ? Prisma.sql`AND ${broadTerm ? Prisma.sql`strpos(r."searchText",${term})>0` : literalSearch(Prisma.sql`r."searchText"`, term)}
          ${
            term.includes("\u001f")
              ? Prisma.sql`AND EXISTS (
      SELECT 1 FROM unnest(string_to_array(r."searchText",chr(31))) AS value WHERE strpos(value,${term})>0
    )`
              : Prisma.empty
          }`
        : Prisma.empty
    }`;
  const reasons = activeStore
    ? Prisma.sql`CASE WHEN (${available}) THEN r.reasons
        ELSE ARRAY['unavailable']::text[] || array_remove(r.reasons,'unavailable') END`
    : Prisma.sql`r.reasons`;
  const selected = activeStore ? branchSelected : Prisma.sql`r."selectedCount">0`;
  const ready = activeStore ? Prisma.sql`r.ready AND (${available})` : Prisma.sql`r.ready`;
  const [compactResult] = useFacts
    ? await tx.$queryRaw<{ counts: CatalogCounts }[]>`
    WITH facts AS NOT MATERIALIZED (
      SELECT ${reasons} AS reasons,${ready} AS ready,${selected} AS selected,r."missingPhotos">0 AS supplier,
        ${activeStore ? Prisma.sql`1 AS pairs,(${available})::int AS available,CASE WHEN (${available}) AND NOT (${branchSelected}) THEN ARRAY[${activeStore}]::text[] ELSE ARRAY[]::text[] END AS "toAddStores"` : Prisma.sql`r."pairCount" AS pairs,r."availableCount" AS available,r."toAddStores"`}
      ${from} WHERE ${searched}
    ), searched AS MATERIALIZED (
      SELECT reasons,ready,selected,supplier,pairs>0 AS "hasPairs","toAddStores",count(*) n,
        sum(pairs) AS pairs,sum(available) AS available
      FROM facts GROUP BY reasons,ready,selected,supplier,pairs>0,"toAddStores"
    ), reason_facets AS MATERIALIZED (
      SELECT reason,sum(n) AS count FROM searched CROSS JOIN LATERAL unnest(reasons) AS reason GROUP BY reason
    ), filtered AS MATERIALIZED (
      SELECT * FROM searched WHERE true
      ${input.reason ? Prisma.sql`AND (NOT EXISTS(SELECT 1 FROM reason_facets WHERE reason=${input.reason}) OR ${input.reason}=ANY(reasons))` : Prisma.empty}
      ${input.status === "ready" ? Prisma.sql`AND ready` : Prisma.empty}
      ${input.status === "needsData" ? Prisma.sql`AND NOT ready` : Prisma.empty}
      ${input.status === "selected" ? Prisma.sql`AND selected` : Prisma.empty}
    ), search_stats AS (
      SELECT coalesce(sum(n),0) AS "searchedCount",coalesce(sum(n) FILTER(WHERE ready),0) AS "readyCount",
        coalesce(sum(n) FILTER(WHERE selected),0) AS "includedCount" FROM searched
    ), filtered_stats AS (
      SELECT coalesce(sum(n),0) AS total,coalesce(sum(n) FILTER(WHERE supplier),0) AS "supplierCount",
        coalesce(sum(n) FILTER(WHERE "hasPairs"),0) AS products,coalesce(sum(pairs),0) AS pairs,
        coalesce(sum(available),0) AS available,
        coalesce(sum(cardinality("toAddStores")*n) FILTER(WHERE ready),0) AS "toAdd"
      FROM filtered
    ) SELECT to_jsonb(s) || jsonb_build_object('reasonCounts',coalesce((SELECT jsonb_object_agg(reason,count) FROM reason_facets),'{}'::jsonb),
      'total',f.total,'supplierCount',f."supplierCount",
      'scope',jsonb_build_object('products',f.products,'pairs',f.pairs,'available',f.available,'toAdd',f."toAdd",
      'storeCount',(SELECT count(DISTINCT store) FROM filtered CROSS JOIN LATERAL unnest("toAddStores") AS store WHERE ready))) AS counts
    FROM search_stats s CROSS JOIN filtered_stats f
  `
    : [];
  const [result] = compactResult
    ? [compactResult]
    : await tx.$queryRaw<{ counts: CatalogCounts }[]>`
    WITH searched AS MATERIALIZED (
      SELECT ${reasons} AS reasons,${ready} AS ready,${selected} AS selected,
        r."missingPhotos",
        ${
          searchedPage
            ? Prisma.sql`r."productId",r."sortName",r."sortSku",
            ${activeStore ? Prisma.sql`NOT (${available})` : Prisma.sql`false`} AS unavailable,`
            : Prisma.empty
        }
        ${
          activeStore
            ? Prisma.sql`1 AS pairs,(${available})::int AS available,
            CASE WHEN (${available}) AND NOT (${branchSelected}) THEN ARRAY[${activeStore}]::text[] ELSE ARRAY[]::text[] END AS "toAddStores"`
            : Prisma.sql`r."pairCount" AS pairs,r."availableCount" AS available,r."toAddStores"`
        }
      ${from} WHERE ${searched}
    ), reason_facets AS MATERIALIZED (
      SELECT reason,count(*) AS count FROM searched
      CROSS JOIN LATERAL unnest(reasons) AS reason GROUP BY reason
    ), filtered AS MATERIALIZED (
      SELECT * FROM searched
      WHERE true
      ${input.reason ? Prisma.sql`AND (NOT EXISTS(SELECT 1 FROM reason_facets WHERE reason=${input.reason}) OR ${input.reason}=ANY(reasons))` : Prisma.empty}
      ${input.status === "ready" ? Prisma.sql`AND ready` : Prisma.empty}
      ${input.status === "needsData" ? Prisma.sql`AND NOT ready` : Prisma.empty}
      ${input.status === "selected" ? Prisma.sql`AND selected` : Prisma.empty}
    ), search_stats AS (
      SELECT count(*) AS "searchedCount",count(*) FILTER(WHERE ready) AS "readyCount",
        count(*) FILTER(WHERE selected) AS "includedCount" FROM searched
    ), filtered_stats AS (
      SELECT count(*) AS total,count(*) FILTER(WHERE "missingPhotos">0) AS "supplierCount",
        count(*) FILTER(WHERE pairs>0) AS products,coalesce(sum(pairs),0) AS pairs,coalesce(sum(available),0) AS available,
        coalesce(sum(cardinality("toAddStores")) FILTER (WHERE ready),0) AS "toAdd"
      FROM filtered
    )
    SELECT to_jsonb(s) || jsonb_build_object('reasonCounts',coalesce((SELECT jsonb_object_agg(reason,count) FROM reason_facets),'{}'::jsonb),
      'total',f.total,'supplierCount',f."supplierCount",
      'scope',jsonb_build_object('products',f.products,'pairs',f.pairs,'available',f.available,'toAdd',f."toAdd",
        'storeCount',(SELECT count(DISTINCT store) FROM filtered CROSS JOIN LATERAL unnest("toAddStores") AS store WHERE ready))
    )
    ${
      searchedPage
        ? Prisma.sql`|| jsonb_build_object('pageCandidates',coalesce((
        SELECT jsonb_agg(jsonb_build_object('productId',r."productId",'unavailable',r.unavailable)
          ORDER BY ${ordering(input.sort)})
        FROM (
          SELECT r."productId",r."sortName",r."sortSku",r.unavailable FROM filtered r
          ORDER BY ${ordering(input.sort)}
          LIMIT ${searchedPage.pageSize}
          OFFSET (least(${searchedPage.page},greatest(1,(f.total+${searchedPage.pageSize}-1)/${searchedPage.pageSize}))-1)*${searchedPage.pageSize}
        ) r
      ),'[]'::jsonb))`
        : Prisma.empty
    }
    AS counts FROM search_stats s CROSS JOIN filtered_stats f
  `;
  const counts = result.counts;
  const issues = Object.keys(counts.reasonCounts).sort() as MarketRow["reasons"];
  const activeReason = issues.find((reason) => input.reason === reason);
  const filtered = Prisma.sql`${searched}
    ${activeReason ? Prisma.sql`AND ${activeReason}=ANY(${reasons})` : Prisma.empty}
    ${input.status === "ready" ? Prisma.sql`AND (${ready})` : Prisma.empty}
    ${input.status === "needsData" ? Prisma.sql`AND NOT (${ready})` : Prisma.empty}
    ${input.status === "selected" ? Prisma.sql`AND (${selected})` : Prisma.empty}`;
  if (useFacts && pageRequest) {
    const page = Math.min(
      pageRequest.page,
      Math.max(1, Math.ceil(counts.total / pageRequest.pageSize)),
    );
    const broadPage = counts.total >= (metadata.total ?? 1) / 8 && page <= 20;
    const candidates = await tx.$queryRaw<{ productId: string; unavailable: boolean }[]>`
      SELECT r."productId",${activeStore ? Prisma.sql`NOT (${available})` : Prisma.sql`false`} AS unavailable
      ${broadPage ? Prisma.sql`FROM (SELECT * FROM "MMarketCatalogSearchFact" r WHERE r."generationId"=${generationId} ORDER BY ${ordering(input.sort)} OFFSET 0) r` : from}
      WHERE ${filtered} ORDER BY ${ordering(input.sort)} LIMIT ${pageRequest.pageSize} OFFSET ${(page - 1) * pageRequest.pageSize}
    `;
    counts.pageCandidates = candidates;
  }
  return {
    from,
    filtered,
    reasons,
    ready,
    selected,
    order: ordering(input.sort),
    activeStore,
    activeCategory,
    activeReason,
    categories,
    issues,
    reasonCounts: counts.reasonCounts,
    searchedCount: counts.searchedCount,
    readyCount: counts.readyCount,
    includedCount: counts.includedCount,
    total: counts.total,
    supplierCount: counts.supplierCount,
    scope: counts.scope,
    pageCandidates: counts.pageCandidates,
  };
}
type ProjectionFilters = Awaited<ReturnType<typeof projectionFilter>>;
function exactFilter(input: CatalogFilter, filter: ProjectionFilters) {
  if (
    input.storeId !== filter.activeStore ||
    input.category !== filter.activeCategory ||
    input.reason !== filter.activeReason
  )
    throw conflict();
}
const joinFilteredPairs = (filter: ProjectionFilters) => Prisma.sql`
  JOIN "MMarketCatalogReadPair" b ON b."generationId"=r."generationId" AND b."productId"=r."productId"
  ${filter.activeStore ? Prisma.sql`AND b."storeId"=${filter.activeStore}` : Prisma.empty}
`;

function rowOf(payload: MarketRow, unavailable = false) {
  const row = {
    ...payload,
    lastExportedAt: payload.lastExportedAt ? new Date(payload.lastExportedAt) : null,
  };
  return unavailable
    ? {
        ...row,
        price: null,
        reasons: [
          "unavailable" as const,
          ...row.reasons.filter((reason) => reason !== "unavailable"),
        ],
      }
    : row;
}

export async function readCatalogProjectionPage(
  scope: Scope,
  generationId: string,
  input: CatalogPageInput,
) {
  const { generation, metadata } = await getReadyGeneration(scope, generationId);
  const f = await projectionFilter(prisma, generation.id, metadata, input, input);
  const total = f.total;
  const page = Math.min(input.page, Math.max(1, Math.ceil(total / input.pageSize)));
  const pageRowsQuery = f.pageCandidates
    ? Prisma.sql`
    SELECT d.payload,(c.value->>'unavailable')::boolean AS unavailable
    FROM jsonb_array_elements(${JSON.stringify(f.pageCandidates)}::jsonb) WITH ORDINALITY c(value,position)
    JOIN "MMarketCatalogReadRow" d
      ON d."generationId"=${generation.id} AND d."productId"=c.value->>'productId'
    ORDER BY c.position`
    : Prisma.sql`
    SELECT r.payload, ${f.activeStore ? Prisma.sql`NOT p.available` : Prisma.sql`false`} AS unavailable
    ${f.from} WHERE ${f.filtered} ORDER BY ${f.order}
    LIMIT ${input.pageSize} OFFSET ${(page - 1) * input.pageSize}
  `;
  const pageRows =
    await prisma.$queryRaw<{ payload: MarketRow; unavailable: boolean }[]>(pageRowsQuery);
  const unavailable = await prisma.$queryRaw<
    { payload: MarketReport["unavailableSelections"][number] }[]
  >`
    SELECT payload FROM "MMarketCatalogReadUnavailable" WHERE "generationId"=${generation.id}
    ORDER BY "productId","storeId" LIMIT 50
  `;
  await assertCurrentView(scope, generation);
  return {
    rows: pageRows.map(({ payload, unavailable }) => ({
      ...rowOf(payload, unavailable),
      draftSummary: undefined,
    })),
    stores: metadata.stores,
    limited: metadata.limited,
    duplicate: metadata.duplicate,
    omitted: metadata.omitted ?? null,
    passed: metadata.passed ?? 0,
    total,
    selectedTotal: metadata.selectedTotal ?? 0,
    unavailableSelections: unavailable.map((row) => row.payload),
    unavailableCount: metadata.unavailableCount ?? 0,
    categories: f.categories,
    issues: f.issues,
    reasonCounts: f.reasonCounts,
    searchedCount: f.searchedCount,
    readyCount: f.readyCount,
    includedCount: f.includedCount,
    activeStore: f.activeStore,
    activeCategory: f.activeCategory,
    activeReason: f.activeReason,
    scope: f.scope,
    supplierCount: f.supplierCount,
    snapshotId: snapshotIdOf(generation),
    snapshotAt: generation.capturedAt.toISOString(),
    snapshotCompletedAt: generation.completedAt?.toISOString(),
    page,
    pageSize: input.pageSize,
    projection: true as const,
  };
}

type ProjectionSelection = {
  id: string;
  organizationId: string;
  userId: string;
  scopeHash: string;
  generationId: string;
  filter: CatalogFilter;
  count: number;
  expiresAt: Date;
  statsGenerationId: string | null;
  stats: WorkspaceStats | null;
};
export async function getProjectionSelection(scope: Scope, id: string, tx: Tx = prisma) {
  await assertMarketplaceFeature(scope.organizationId, "LIVE", tx);
  const [selection] = await tx.$queryRaw<ProjectionSelection[]>`
    UPDATE "MMarketCatalogReadSelection" SET "expiresAt"=${catalogUtcTimestamp(new Date(Date.now() + SELECTION_MS))}
    WHERE id=${id} AND "organizationId"=${scope.organizationId} AND "userId"=${scope.userId}
      AND "scopeHash"=${catalogProjectionScopeHash(scope)} AND "expiresAt">(now() AT TIME ZONE 'UTC')
    RETURNING *
  `;
  if (!selection) throw conflict();
  return selection;
}
async function createProjectionSelection(
  scope: Scope,
  generation: CatalogProjectionGeneration,
  input: CatalogFilter,
  f: ProjectionFilters,
) {
  const generationId = generation.id;
  const id = randomUUID();
  const count = await prisma.$transaction(
    async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "MMarketCatalogReadGeneration" WHERE id=${generationId}
          AND "organizationId"=${scope.organizationId} AND "scopeHash"=${catalogProjectionScopeHash(scope)}
          AND status='READY' AND "expiresAt">(now() AT TIME ZONE 'UTC')
          AND coalesce("viewId",id)=${snapshotIdOf(generation)}
          AND ("refreshRequestedAt" IS NULL OR "refreshRequestedAt"<="capturedAt") FOR SHARE
      `;
      if (!locked) throw conflict();
      await tx.$executeRaw`
      INSERT INTO "MMarketCatalogReadSelection"
      (id,"organizationId","userId","scopeHash","generationId",filter,count,"expiresAt","createdAt")
      VALUES (${id},${scope.organizationId},${scope.userId},${catalogProjectionScopeHash(scope)},
        ${generationId},${JSON.stringify(input)}::jsonb,0,${catalogUtcTimestamp(new Date(Date.now() + SELECTION_MS))},(now() AT TIME ZONE 'UTC'))
    `;
      const inserted = await tx.$executeRaw`
      INSERT INTO "MMarketCatalogReadSelectionRow"("selectionId","productId")
        SELECT ${id},r."productId" ${f.from} WHERE ${f.filtered}
    `;
      await tx.$executeRaw`UPDATE "MMarketCatalogReadSelection" SET count=${inserted} WHERE id=${id}`;
      return inserted;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
  );
  return {
    selectionId: id,
    snapshotId: snapshotIdOf(generation),
    filters: input,
    count,
    projection: true as const,
  };
}
export async function readCatalogProjectionSelection(
  scope: Scope,
  id: string,
  filters: CatalogFilter,
  action: CatalogSelectionInput["action"],
  offset = 0,
  limit = 5000,
) {
  const { generation, metadata } = await getReadyGeneration(scope, id, prisma, false);
  const result = {
    count: 0,
    nextOffset: null as number | null,
    scope: undefined as Awaited<ReturnType<typeof createProjectionSelection>> | undefined,
    additions: [] as { storeId: string; productIds: string[] }[],
    photos: [] as Pick<MarketRow, "sku" | "name" | "barcodes" | "missingPhotos">[],
    unavailableSelections: [] as MarketReport["unavailableSelections"],
  };
  if (action === "unavailable") {
    result.count = metadata.unavailableCount ?? 0;
    result.unavailableSelections = (
      await prisma.$queryRaw<{ payload: MarketReport["unavailableSelections"][number] }[]>`
      SELECT payload FROM "MMarketCatalogReadUnavailable" WHERE "generationId"=${generation.id}
      ORDER BY "productId","storeId" LIMIT ${limit} OFFSET ${offset}
    `
    ).map(({ payload }) => payload);
  } else {
    const f = await projectionFilter(prisma, generation.id, metadata, filters);
    exactFilter(filters, f);
    if (action === "prepare") {
      result.scope = await createProjectionSelection(scope, generation, filters, f);
      result.count = result.scope.count;
      return result;
    }
    if (action === "photos") {
      result.count = f.supplierCount;
      result.photos = await prisma.$queryRaw<typeof result.photos>`
        SELECT r.sku,r.name,r.barcodes,r."missingPhotos" ${f.from}
        WHERE ${f.filtered} AND r."missingPhotos">0 ORDER BY ${f.order} LIMIT ${limit} OFFSET ${offset}
      `;
    }
    if (action === "selectReady") {
      if (metadata.duplicate) throw conflict();
      const where = Prisma.sql`${f.filtered} AND b.available AND NOT b.selected AND (${f.ready})`;
      result.count = f.scope.toAdd;
      const pairs = await prisma.$queryRaw<{ storeId: string; productId: string }[]>`
        SELECT b."storeId",r."productId" ${f.from} ${joinFilteredPairs(f)}
        WHERE ${where} ORDER BY ${f.order},b."storeId" LIMIT ${limit} OFFSET ${offset}
      `;
      const additions = new Map<string, string[]>();
      for (const pair of pairs) {
        const ids = additions.get(pair.storeId) ?? [];
        ids.push(pair.productId);
        additions.set(pair.storeId, ids);
      }
      result.additions = [...additions].map(([storeId, productIds]) => ({ storeId, productIds }));
    }
  }
  result.nextOffset = offset + limit < result.count ? offset + limit : null;
  await assertCurrentView(scope, generation, true);
  return result;
}

export async function projectionLocalTargets(
  scope: Scope,
  generationId: string,
  input: WorkspaceActionInput,
) {
  const { cte } = await workspaceCte(scope, generationId, input);
  if (input.action !== "prepare" && input.action !== "create" && input.action !== "match")
    throw conflict();
  const source = input.action === "prepare" ? Prisma.sql`effective v` : Prisma.sql`visible v`;
  const condition =
    input.action === "prepare" ? isPreparable : input.action === "create" ? isPending : isMatchable;
  return Prisma.sql`
    ${cte}
    SELECT v."productId",coalesce(v."draftRevision",0) AS revision
    FROM ${source} WHERE ${condition}
  `;
}

/** Retire derived generations in bounded batches. A previous usable generation
 * remains readable while its replacement is being built. */
export async function cleanupExpiredCatalogProjections(now = new Date(), limit = 1) {
  const count = Math.min(4, Math.max(1, Math.trunc(limit)));
  return prisma.$transaction(
    async (tx) => {
      const generations = await tx.$queryRaw<{ id: string }[]>`
      SELECT g.id FROM "MMarketCatalogReadGeneration" g
      WHERE (g.status='DELETING' OR
        (g."expiresAt"<=${catalogUtcTimestamp(now)} AND g.status IN ('READY','FAILED') AND NOT (
          g.status='READY' AND EXISTS(
            SELECT 1 FROM "MMarketCatalogReadGeneration" active
            WHERE active."organizationId"=g."organizationId" AND active."scopeHash"=g."scopeHash"
              AND active.status IN ('BUILDING','MATCHING')
          ) AND NOT EXISTS(
            SELECT 1 FROM "MMarketCatalogReadGeneration" newer
            WHERE newer."organizationId"=g."organizationId" AND newer."scopeHash"=g."scopeHash"
              AND newer.status='READY' AND (newer."completedAt",newer.id)>(g."completedAt",g.id)
          )
        ))) AND NOT EXISTS(
          SELECT 1 FROM "MMarketCatalogLocalJob" j WHERE j."generationId"=g.id AND j.status IN ('QUEUED','PROCESSING')
        )
      ORDER BY g."expiresAt",g.id LIMIT ${count} FOR UPDATE SKIP LOCKED
    `;
      let completed = 0;
      for (const { id } of generations) {
        await tx.$executeRaw`UPDATE "MMarketCatalogReadGeneration" SET status='DELETING',"updatedAt"=(now() AT TIME ZONE 'UTC') WHERE id=${id}`;
        const tables = [
          "MMarketCatalogReadRow",
          "MMarketCatalogReadPair",
          "MMarketCatalogReadHistory",
          "MMarketCatalogReadUnavailable",
        ];
        let remaining = false;
        for (const table of tables) {
          // Table names are from this fixed internal list, never user input.
          const relation = Prisma.raw('"' + table + '"');
          await tx.$executeRaw`DELETE FROM ${relation} WHERE ctid IN (
          SELECT ctid FROM ${relation} WHERE "generationId"=${id} LIMIT 10000
        )`;
          const [row] = await tx.$queryRaw<{ exists: boolean }[]>`
          SELECT EXISTS(SELECT 1 FROM ${relation} WHERE "generationId"=${id}) AS exists
        `;
          remaining ||= row.exists;
        }
        if (!remaining)
          completed +=
            await tx.$executeRaw`DELETE FROM "MMarketCatalogReadGeneration" WHERE id=${id}`;
      }
      const selections = await tx.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM "MMarketCatalogReadSelection" s WHERE s."expiresAt"<=${catalogUtcTimestamp(now)}
        AND NOT EXISTS(
          SELECT 1 FROM "MMarketCatalogLocalJob" j WHERE j."selectionId"=s.id AND j.status IN ('QUEUED','PROCESSING')
        )
      ORDER BY s."expiresAt",s.id LIMIT ${count} FOR UPDATE SKIP LOCKED
    `;
      for (const { id } of selections) {
        await tx.$executeRaw`DELETE FROM "MMarketCatalogReadSelectionRow" WHERE ctid IN (
        SELECT ctid FROM "MMarketCatalogReadSelectionRow" WHERE "selectionId"=${id} LIMIT 20000
      )`;
        await tx.$executeRaw`DELETE FROM "MMarketCatalogReadSelection" s WHERE s.id=${id}
        AND NOT EXISTS(SELECT 1 FROM "MMarketCatalogReadSelectionRow" r WHERE r."selectionId"=s.id)
      `;
      }
      return {
        generations: completed,
        processed: generations.length,
        selections: selections.length,
      };
    },
    { timeout: 30_000 },
  );
}

const workspaceOrder = Prisma.sql`"sortName","sortSku","productId"`;
type WorkspaceInput = WorkspacePageInput | WorkspaceActionInput;
type WorkspaceRender = {
  coverCount?: number;
  payload: MarketRow;
  effectiveMatch: MatchRecord | null;
  unavailable: boolean;
  issue: string | null;
};
function supplierEntries(supplier: WorkspaceInput["supplier"]) {
  if (!supplier) return [];
  fromSupplier([], supplier);
  const [header, ...rows] = supplier;
  const order = referenceColumns.map((column) => header.indexOf(column));
  return rows.flatMap((row, position) => {
    const [brand, model, variant, barcode, manufacturer, sourceUrl] = order.map(
      (index) => row[index]?.trim() ?? "",
    );
    return !manufacturer && !sourceUrl
      ? []
      : [
          {
            position,
            brandKey: draftBrandKey(brand),
            modelKey: draftBrandKey(model),
            titleKey: draftBrandKey(variant),
            barcode,
            manufacturerKey: draftBrandKey(manufacturer),
            proof: { manufacturer, sourceUrl, variant },
          },
        ];
  });
}
async function workspaceCte(scope: Scope, id: string, input: WorkspaceInput) {
  const { generation, metadata } = await getReadyGeneration(
    scope,
    id,
    prisma,
    !("action" in input),
  );
  const selection = await getProjectionSelection(scope, input.selection.selectionId);
  const selectedStore = selection.filter.storeId;
  const missingStore = selectedStore && !metadata.stores.some((s) => s.id === selectedStore);
  let branchJoin = selectedStore
    ? Prisma.sql`JOIN "MMarketCatalogReadPair" p
    ON p."generationId"=r."generationId" AND p."productId"=r."productId" AND p."storeId"=${selectedStore}`
    : Prisma.empty;
  const entries = supplierEntries(input.supplier);
  const term = input.search.trim().toLowerCase();
  const useFacts =
    !("action" in input) &&
    !entries.length &&
    !input.checkpoint.length &&
    !input.failures.length &&
    !!term &&
    metadata.total !== undefined &&
    (await hasCompleteCatalogSearchFacts(prisma, generation.id, metadata.total));
  const relation = useFacts
    ? Prisma.sql`"MMarketCatalogSearchFact"`
    : Prisma.sql`"MMarketCatalogReadRow"`;
  const available =
    useFacts && selectedStore
      ? Prisma.sql`${selectedStore}=ANY(r."availableStoreIds")`
      : Prisma.sql`p.available`;
  if (useFacts) branchJoin = Prisma.empty;

  const chosenRows = (indexedMembership = false) => Prisma.sql`
    SELECT r."productId",r."sortName",r."sortSku",r."workspaceSearchText",r."draftRevision",r."draftStale",
      r."canPrepare",r."canMatch",r."canConfirmMaker",r."hasReference",r."hasCategoryGroup",r."canFill",
      r."aiEligible",r."supplierEligible",r."reviewKeys",
      ${entries.length ? Prisma.sql`r."matchRecord",r."matchRecordMakerKey",r."matchTitleKey",r."matchModelKey",r."matchBrandKey",r.barcodes,` : Prisma.empty}
      ${selectedStore ? Prisma.sql`NOT (${available})` : Prisma.sql`false`} AS unavailable
    FROM ${relation} r
      ${
        indexedMembership
          ? Prisma.sql`JOIN LATERAL (
        SELECT 1 FROM "MMarketCatalogReadSelectionRow" s
        WHERE s."selectionId"=${selection.id} AND s."productId"=r."productId" LIMIT 1
      ) s ON true`
          : Prisma.sql`JOIN "MMarketCatalogReadSelectionRow" s
        ON s."selectionId"=${selection.id} AND s."productId"=r."productId"`
      }
    ${branchJoin} WHERE r."generationId"=${generation.id} ${missingStore ? Prisma.sql`AND false` : Prisma.empty}
      ${useFacts && selectedStore ? Prisma.sql`AND ${selectedStore}=ANY(r."pairStoreIds")` : Prisma.empty}
  `;
  const chosen = chosenRows(selection.count <= 10_000 || (!useFacts && !!term));
  const overlay = entries.length
    ? Prisma.sql`
    supplier_rows AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) AS s(
        position int,"brandKey" text,"modelKey" text,"titleKey" text,barcode text,"manufacturerKey" text,proof jsonb)
    ), supplied AS (
      SELECT c."productId",count(DISTINCT s."manufacturerKey") AS "makerCount",
        (array_agg(s."manufacturerKey" ORDER BY s.position))[1] AS "makerKey",
        (array_agg(s.proof ORDER BY s.position))[1] AS proof
      FROM chosen c JOIN supplier_rows s
        ON c."matchBrandKey"=s."brandKey" AND c."matchModelKey"=s."modelKey" AND c."matchTitleKey"=s."titleKey"
          AND (s.barcode='' OR s.barcode=ANY(c.barcodes))
      WHERE c."supplierEligible" GROUP BY c."productId"
    ), overlaid AS (
      SELECT c.*,s."productId" IS NOT NULL AS "supplierMatched",
        CASE WHEN s."productId" IS NULL OR c."matchRecord"->>'ambiguous'='true' THEN c."matchRecord"
          WHEN s."makerCount">1 OR (c."matchRecord" ? 'maker' AND c."matchRecordMakerKey"<>s."makerKey")
            THEN jsonb_set(c."matchRecord"-'maker','{ambiguous}','true'::jsonb)
          WHEN c."matchRecord" ? 'maker' THEN c."matchRecord"
          ELSE jsonb_set(c."matchRecord",'{maker}',s.proof) END AS "effectiveMatch"
      FROM chosen c LEFT JOIN supplied s USING ("productId")
    ), flags AS (
      SELECT o.*,CASE WHEN o."effectiveMatch"->>'ambiguous'='true' AND 'makerOnly'=ANY(o."reviewKeys")
        THEN array_append(array_remove(o."reviewKeys",'makerOnly'),'exceptions') ELSE o."reviewKeys" END AS keys
      FROM overlaid o
    ), effective AS (
      SELECT f.*, CASE WHEN NOT ('absent'=ANY(f.keys) OR 'full'=ANY(f.keys) OR 'stale'=ANY(f.keys))
        AND (f."hasReference" OR f."effectiveMatch" ? 'maker' OR f."effectiveMatch" ? 'photo')
        THEN array_append(array_remove(f.keys,'suggestions'),'suggestions')
        ELSE array_remove(f.keys,'suggestions') END AS "effectiveKeys" FROM flags f
    )
  `
    : Prisma.sql`effective AS (
    SELECT c.*,null::jsonb AS "effectiveMatch",c."reviewKeys" AS "effectiveKeys",false AS "supplierMatched" FROM chosen c
  )`;
  const checkpoint = input.checkpoint.map((slot, position) => ({ ...slot, position }));
  const failures = input.failures
    .map((failure, position) => ({ ...failure, position }))
    .filter(({ errorMessage }) => !!errorMessage);
  const cte = Prisma.sql`
    WITH chosen AS NOT MATERIALIZED (${chosen}),${overlay},
      searched AS (SELECT * FROM effective e
        ${term ? Prisma.sql`WHERE ${literalSearch(Prisma.sql`e."workspaceSearchText"`, term)}` : Prisma.empty}),
      valid_queue AS (
        ${
          checkpoint.length
            ? Prisma.sql`
        SELECT q.* FROM jsonb_to_recordset(${JSON.stringify(checkpoint)}::jsonb) AS q("productId" text,action text,revision int,issue text,position int)
        JOIN effective e USING ("productId") WHERE CASE
          WHEN q.action='prepare' THEN (e."draftRevision" IS NULL AND q.revision=0) OR
            (e."draftRevision"=q.revision AND NOT e."draftStale")
          WHEN q.action='create' THEN e."draftRevision" IS NULL
          ELSE e."draftRevision"=q.revision AND NOT e."draftStale" AND
            CASE WHEN q.action='match' THEN e."canMatch" ELSE e."canFill" END END`
            : Prisma.sql`SELECT null::text AS "productId",null::text AS action,null::int AS revision,null::text AS issue,null::int AS position WHERE false`
        }
      ), failures AS (
        ${
          checkpoint.length || failures.length
            ? Prisma.sql`
        SELECT DISTINCT ON (entries."productId") entries."productId",entries.issue FROM (
          SELECT f."productId",f."errorMessage" AS issue,0 AS priority,f.position
          FROM jsonb_to_recordset(${JSON.stringify(failures)}::jsonb) AS f("productId" text,revision int,"errorMessage" text,position int)
          JOIN effective e ON e."productId"=f."productId" AND e."draftRevision"=f.revision
          UNION ALL SELECT q."productId",q.issue,1 AS priority,q.position FROM valid_queue q
          JOIN searched s USING ("productId") WHERE q.issue IS NOT NULL
        ) entries ORDER BY entries."productId",entries.priority DESC,entries.position DESC`
            : Prisma.sql`SELECT null::text AS "productId",null::text AS issue WHERE false`
        }
      ), visible AS (
        SELECT s.*,f.issue FROM searched s LEFT JOIN failures f USING ("productId")
        ${
          input.filter === "all"
            ? Prisma.empty
            : input.filter === "batchFailed"
              ? Prisma.sql`WHERE f.issue IS NOT NULL`
              : Prisma.sql`WHERE ${input.filter}=ANY(s."effectiveKeys")`
        }
      ), visible_queue AS (SELECT q.* FROM valid_queue q JOIN visible v USING ("productId"))
  `;
  const directPage =
    entries.length || checkpoint.length || failures.length
      ? null
      : Prisma.sql`SELECT c."productId",c."sortName",c."sortSku",null::jsonb AS "effectiveMatch",c.unavailable,null::text AS issue
      FROM (${chosenRows(true)}) c WHERE
      ${input.filter === "batchFailed" ? Prisma.sql`false` : input.filter === "all" ? Prisma.sql`true` : Prisma.sql`c."reviewKeys" @> ARRAY[${input.filter}]::text[]`}
      ${term ? Prisma.sql`AND ${literalSearch(Prisma.sql`c."workspaceSearchText"`, term)}` : Prisma.empty}`;
  const directStats = !directPage
    ? null
    : async (unfiltered = false) => {
        const visible =
          unfiltered || input.filter === "all"
            ? Prisma.sql`true`
            : input.filter === "batchFailed"
              ? Prisma.sql`false`
              : Prisma.sql`c."reviewKeys" @> ARRAY[${input.filter}]::text[]`;
        const [result] = await prisma.$queryRaw<{ stats: WorkspaceStats }[]>`
      WITH searched AS MATERIALIZED (
        SELECT c."draftRevision",c."canPrepare",c."canMatch",c."canConfirmMaker",c."hasReference",c."hasCategoryGroup",
          c."aiEligible",c."supplierEligible",c."reviewKeys",${visible} AS visible
        FROM (${chosenRows(selection.count <= 10_000 || (!!term && !unfiltered))}) c
        ${term && !unfiltered ? Prisma.sql`WHERE ${literalSearch(Prisma.sql`c."workspaceSearchText"`, term)}` : Prisma.empty}
      ), metrics AS (
        SELECT count(*) AS "catalogCount",count(*) AS "searchedCount",
          count(*) FILTER(WHERE "draftRevision" IS NOT NULL) AS "draftCount",
          count(*) FILTER(WHERE "canPrepare") AS "prepareCount",
          coalesce(bool_or("supplierEligible"),false) AS "supplierAvailable",
          count(*) FILTER(WHERE visible) AS total,jsonb_build_object(
            'match',count(*) FILTER(WHERE visible AND "canMatch"),
            'create',count(*) FILTER(WHERE visible AND "draftRevision" IS NULL),
            'fill',count(*) FILTER(WHERE visible AND "aiEligible"),
            'brands',count(*) FILTER(WHERE visible AND "canConfirmMaker"),
            'references',count(*) FILTER(WHERE visible AND "canConfirmMaker" AND "hasReference"),
            'categories',count(*) FILTER(WHERE visible AND "hasCategoryGroup"),
            'supplier',count(*) FILTER(WHERE visible AND "supplierEligible")
          ) AS actions FROM searched
      ) SELECT to_jsonb(m) || jsonb_build_object('counts',coalesce((
        SELECT jsonb_object_agg(key,n) FROM (SELECT key,count(*) n FROM searched
          CROSS JOIN LATERAL unnest("reviewKeys") AS key GROUP BY key) facets
        ),'{}'::jsonb),'failureCount',0,'queue','[]'::jsonb,'supplierMatched',0) AS stats FROM metrics m
    `;
        return result.stats;
      };
  const complementStats =
    useFacts && directPage && input.filter === "all" && selection.count >= 10_000
      ? async (all: WorkspaceStats) => {
          // Estimate only which exact query to run. Selective searches should
          // use the positive index rather than enumerate excluded rows.
          const [sample] = await prisma.$queryRaw<{ matches: bigint }[]>`
            SELECT count(*) FILTER (WHERE strpos("workspaceSearchText",${term})>0) AS matches
            FROM (
              SELECT "workspaceSearchText" FROM "MMarketCatalogSearchFact" f
              WHERE f."generationId"=${generation.id}
              ORDER BY f."sortName",f."sortSku",f."productId" LIMIT 64
            ) sample
          `;
          if (sample.matches < 48n) return undefined;
          const [record] = await prisma.$queryRaw<
            { removed: WorkspaceStats & { productIds: string[] } }[]
          >`
          WITH excluded AS MATERIALIZED (
            SELECT c.* FROM (${chosenRows(true)}) c
            WHERE NOT (${Prisma.sql`c."workspaceSearchText" LIKE ${"%" + term.replace(/[\\%_]/g, (character) => "\\" + character) + "%"} ESCAPE ${"\\"}`})
            LIMIT 4097
          ), metrics AS (
            SELECT count(*) AS total,jsonb_build_object(
              'match',count(*) FILTER(WHERE "canMatch"),'create',count(*) FILTER(WHERE "draftRevision" IS NULL),
              'fill',count(*) FILTER(WHERE "aiEligible"),'brands',count(*) FILTER(WHERE "canConfirmMaker"),
              'references',count(*) FILTER(WHERE "canConfirmMaker" AND "hasReference"),
              'categories',count(*) FILTER(WHERE "hasCategoryGroup"),'supplier',count(*) FILTER(WHERE "supplierEligible")
            ) AS actions FROM excluded
          ) SELECT to_jsonb(m) || jsonb_build_object('counts',CASE WHEN m.total<=4096 THEN coalesce((
            SELECT jsonb_object_agg(key,n) FROM (SELECT key,count(*) n FROM excluded
            CROSS JOIN LATERAL unnest("reviewKeys") AS key GROUP BY key) facets),'{}'::jsonb) END,
            'productIds',CASE WHEN m.total<=4096 THEN coalesce((SELECT jsonb_agg("productId") FROM excluded),'[]'::jsonb) END) AS removed FROM metrics m
        `;
          const removed = record.removed;
          if (removed.total > 4096 || removed.total > all.total) return undefined;
          const difference = (values: Record<string, number>, deductions: Record<string, number>) =>
            Object.fromEntries(
              Object.entries(values).map(([key, value]) => [key, value - (deductions[key] ?? 0)]),
            );
          const counts = Object.fromEntries(
            Object.entries(difference(all.counts, removed.counts)).filter(([, n]) => n > 0),
          );
          const actions = difference(all.actions, removed.actions) as WorkspaceStats["actions"];
          if (Object.values(actions).some((n) => n < 0)) return undefined;
          const stats = {
            ...all,
            total: all.total - removed.total,
            searchedCount: all.searchedCount - removed.total,
            counts,
            actions,
          };
          const pageQuery = Prisma.sql`
          SELECT r."productId",r."sortName",r."sortSku",null::jsonb AS "effectiveMatch",${selectedStore ? Prisma.sql`NOT (${available})` : Prisma.sql`false`} AS unavailable,null::text AS issue
          FROM (SELECT * FROM "MMarketCatalogSearchFact" r WHERE r."generationId"=${generation.id} ORDER BY ${ordering()} OFFSET 0) r
          JOIN LATERAL (SELECT 1 FROM "MMarketCatalogReadSelectionRow" s WHERE s."selectionId"=${selection.id} AND s."productId"=r."productId" LIMIT 1) s ON true
          WHERE NOT r."productId"=ANY(${removed.productIds}::text[]) ${missingStore ? Prisma.sql`AND false` : Prisma.empty}
          ${selectedStore ? Prisma.sql`AND ${selectedStore}=ANY(r."pairStoreIds")` : Prisma.empty}
        `;
          return { stats, pageQuery };
        }
      : undefined;
  return { generation, selection, cte, directPage, directStats, complementStats };
}
const viewProduct = (payload: MarketRow, unavailable: boolean) => ({
  productId: payload.productId,
  name: payload.name,
  sku: payload.sku,
  reasons: rowOf(payload, unavailable).reasons,
});
const viewRow = (r: WorkspaceRender) => ({
  product: viewProduct(r.payload, r.unavailable),
  row:
    r.coverCount && r.coverCount > 1 && r.payload.draftSummary
      ? { ...r.payload.draftSummary, coverCount: r.coverCount }
      : (r.payload.draftSummary ?? null),
  hint: r.effectiveMatch ?? null,
  issue: r.issue ?? null,
});
const isPending = Prisma.sql`v."draftRevision" IS NULL AND NOT EXISTS(
  SELECT 1 FROM visible_queue q WHERE q."productId"=v."productId" AND q.action IN ('prepare','create'))`;
const isMatchable = Prisma.sql`v."canMatch" AND NOT EXISTS(
  SELECT 1 FROM visible_queue q WHERE q."productId"=v."productId" AND q.action='match')`;
const isFillable = Prisma.sql`v."aiEligible" AND NOT EXISTS(
  SELECT 1 FROM visible_queue q WHERE q."productId"=v."productId" AND q.action='fill')`;
const isPreparable = Prisma.sql`v."canPrepare" AND NOT EXISTS(
  SELECT 1 FROM valid_queue q WHERE q."productId"=v."productId")`;

type WorkspaceStats = {
  total: number;
  catalogCount: number;
  draftCount: number;
  searchedCount: number;
  failureCount: number;
  counts: Record<string, number>;
  queue: Array<{
    action: DraftSlot["action"];
    pending: number;
    failed: number;
    issue: NonNullable<DraftSlot["issue"]> | null;
  }>;
  prepareCount: number;
  actions: {
    match: number;
    create: number;
    fill: number;
    brands: number;
    references: number;
    categories: number;
    supplier: number;
  };
  supplierAvailable: boolean;
  supplierMatched: number;
};
export async function readProjectionWorkspacePage(
  scope: Scope,
  generationId: string,
  input: WorkspacePageInput,
) {
  const { generation, selection, cte, directPage, directStats, complementStats } =
    await workspaceCte(scope, generationId, input);
  let stats: WorkspaceStats;
  let complementPage: Prisma.Sql | undefined;
  if (directStats) {
    let allStats =
      selection.statsGenerationId === snapshotIdOf(generation) ? selection.stats : null;
    if (!allStats) {
      allStats = await directStats(true);
      await prisma.$executeRaw`
        UPDATE "MMarketCatalogReadSelection"
        SET "statsGenerationId"=${snapshotIdOf(generation)},stats=${JSON.stringify(allStats)}::jsonb
        WHERE id=${selection.id} AND "organizationId"=${scope.organizationId} AND "userId"=${scope.userId}
          AND "scopeHash"=${catalogProjectionScopeHash(scope)}
      `;
    }
    if (!input.search.trim() && input.filter === "all") stats = allStats;
    else {
      const complement = await complementStats?.(allStats);
      complementPage = complement?.pageQuery;
      stats = {
        ...(complement?.stats ?? (await directStats())),
        catalogCount: allStats.catalogCount,
        draftCount: allStats.draftCount,
        prepareCount: allStats.prepareCount,
        supplierAvailable: allStats.supplierAvailable,
      };
    }
  } else {
    const [result] = await prisma.$queryRaw<{ stats: WorkspaceStats }[]>`
      ${cte}, effective_stats AS (
        SELECT count(*) AS "catalogCount",
          count(*) FILTER (WHERE "draftRevision" IS NOT NULL) AS "draftCount",
          count(*) FILTER (WHERE ${isPreparable}) AS "prepareCount",
          coalesce(bool_or("supplierEligible"),false) AS "supplierAvailable",
          count(*) FILTER (WHERE "supplierMatched") AS "supplierMatched" FROM effective v
      ), visible_stats AS (
        SELECT count(*) AS total,jsonb_build_object(
          'match',count(*) FILTER(WHERE ${isMatchable}),
          'create',count(*) FILTER(WHERE ${isPending}),
          'fill',count(*) FILTER(WHERE ${isFillable}),
          'brands',count(*) FILTER(WHERE "canConfirmMaker"),
          'references',count(*) FILTER(WHERE "canConfirmMaker" AND "hasReference"),
          'categories',count(*) FILTER(WHERE "hasCategoryGroup"),
          'supplier',count(*) FILTER(WHERE "supplierEligible")
        ) AS actions FROM visible v
      ) SELECT to_jsonb(e) || to_jsonb(v) || jsonb_build_object(
        'searchedCount',(SELECT count(*) FROM searched),
        'failureCount',(SELECT count(*) FROM failures),
        'counts',coalesce((SELECT jsonb_object_agg(key,n) FROM (SELECT key,count(*) n FROM searched
          CROSS JOIN LATERAL unnest("effectiveKeys") AS key GROUP BY key) facets),'{}'::jsonb),
        'queue',coalesce((SELECT jsonb_agg(to_jsonb(q)) FROM (
          SELECT action,count(*) FILTER(WHERE issue IS NULL) AS pending,count(*) FILTER(WHERE issue IS NOT NULL) AS failed,
            (array_agg(issue ORDER BY position) FILTER(WHERE issue IS NOT NULL))[1] AS issue FROM visible_queue GROUP BY action
        ) q),'[]'::jsonb)
      ) AS stats FROM effective_stats e CROSS JOIN visible_stats v
    `;
    stats = result.stats;
  }
  const total = Number(stats.total);
  const page = Math.min(input.page, Math.max(1, Math.ceil(total / input.pageSize)));
  const boundedSearch = directPage && !complementPage && input.search.trim();
  // Rank within the actual filtered scope before slicing. Never use shared images
  // as product identity, and never include a hidden SKU in the displayed count.
  const groupCovers = input.filter === "photoCheck";
  const order = groupCovers
    ? Prisma.sql`"coverCount" DESC, CASE WHEN "coverCount" > 1 THEN "coverKey" END,`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<WorkspaceRender[]>`
    ${
      boundedSearch
        ? Prisma.sql`WITH candidates AS MATERIALIZED (${directPage}),`
        : directPage
          ? Prisma.sql`WITH`
          : Prisma.sql`${cte},`
    } candidates_page AS (
      ${boundedSearch ? Prisma.sql`SELECT * FROM candidates` : (complementPage ?? directPage ?? Prisma.sql`SELECT "productId","sortName","sortSku","effectiveMatch",unavailable,issue FROM visible`)}
    ), page_rows AS MATERIALIZED (
      ${
        groupCovers
          ? Prisma.sql`SELECT g.* FROM (SELECT b.*,count(*) OVER (PARTITION BY b."coverKey")::int AS "coverCount"
        FROM (SELECT c.*, coalesce(d.payload->'draftSummary'->>'coverKey', 'sku:'||c."productId") AS "coverKey"
        FROM candidates_page c JOIN "MMarketCatalogReadRow" d
        ON d."generationId"=${generation.id} AND d."productId"=c."productId") b) g`
          : Prisma.sql`SELECT * FROM candidates_page`
      }
      ORDER BY ${order} ${workspaceOrder} LIMIT ${input.pageSize} OFFSET ${(page - 1) * input.pageSize}
    )
    SELECT d.payload,coalesce(v."effectiveMatch",d."matchRecord") AS "effectiveMatch",v.unavailable,v.issue
      ${groupCovers ? Prisma.sql`,v."coverCount"` : Prisma.empty}
    FROM page_rows v JOIN "MMarketCatalogReadRow" d
      ON d."generationId"=${generation.id} AND d."productId"=v."productId"
    ORDER BY ${order} v."sortName",v."sortSku",v."productId"
  `;
  await assertCurrentView(scope, generation);
  return {
    snapshotId: snapshotIdOf(generation),
    page,
    total,
    rows: rows.map(viewRow),
    catalogCount: Number(stats.catalogCount),
    draftCount: Number(stats.draftCount),
    searchedCount: Number(stats.searchedCount),
    counts: stats.counts,
    failureCount: Number(stats.failureCount),
    queue: draftActions.map(
      (action) =>
        stats.queue.find((entry) => entry.action === action) ?? {
          action,
          pending: 0,
          failed: 0,
          issue: null,
        },
    ),
    prepareCount: Number(stats.prepareCount),
    actions: stats.actions,
    supplierAvailable: stats.supplierAvailable,
    supplierMatched: Number(stats.supplierMatched),
  };
}
export async function readProjectionWorkspaceAction(
  scope: Scope,
  generationId: string,
  input: WorkspaceActionInput,
) {
  const { cte, generation } = await workspaceCte(scope, generationId, input);
  const limit = 500;
  type Target = { productId: string; revision: number };
  type Member = { product: ReturnType<typeof viewProduct>; row: DraftSummary };
  const result = {
    targets: [] as Target[],
    members: [] as Member[],
    suppliers: [] as MatchRecord[],
    slots: [] as DraftSlot[],
    nextOffset: null as number | null,
  };
  if (input.action === "resume") {
    const rows = await prisma.$queryRaw<
      Array<WorkspaceRender & { slot: DraftSlot; total: bigint }>
    >`
      ${cte}, page_rows AS MATERIALIZED (
      SELECT v."productId",v."effectiveMatch",v.unavailable,v.issue,q.position,
        jsonb_strip_nulls(jsonb_build_object('productId',q."productId",'action',q.action,'revision',q.revision,'issue',q.issue)) AS slot,
        count(*) OVER() AS total FROM visible_queue q JOIN visible v USING ("productId")
      WHERE q.action=${input.resumeAction ?? ""} AND (q.issue IS NOT NULL)=${!!input.failed}
      ORDER BY q.position LIMIT ${limit} OFFSET ${input.offset}
      )
      SELECT d.payload,coalesce(v."effectiveMatch",d."matchRecord") AS "effectiveMatch",v.unavailable,v.issue,v.slot,v.total
      FROM page_rows v JOIN "MMarketCatalogReadRow" d
        ON d."generationId"=${generation.id} AND d."productId"=v."productId"
      ORDER BY v.position
    `;
    result.slots = rows.map(({ slot }) => slot);
    if (input.resumeAction === "fill")
      result.members = rows.flatMap((r) =>
        r.payload.draftSummary
          ? [
              {
                product: viewProduct(r.payload, r.unavailable),
                row: r.payload.draftSummary,
              },
            ]
          : [],
      );
    result.nextOffset =
      input.offset + limit < Number(rows[0]?.total ?? 0) ? input.offset + limit : null;
    await assertCurrentView(scope, generation, true);
    return result;
  }
  const conditions = {
    prepare: isPreparable,
    create: isPending,
    match: isMatchable,
    fill: isFillable,
    brands: Prisma.sql`v."canConfirmMaker"`,
    categories: Prisma.sql`v."hasCategoryGroup"`,
    supplier: Prisma.sql`v."supplierEligible"`,
  };
  const source = input.action === "prepare" ? Prisma.sql`effective v` : Prisma.sql`visible v`;
  if (["prepare", "create", "match"].includes(input.action)) {
    const rows = await prisma.$queryRaw<Array<Target & { total: bigint }>>`
      ${cte} SELECT v."productId",coalesce(v."draftRevision",0) AS revision,count(*) OVER() AS total
      FROM ${source} WHERE ${conditions[input.action]} ORDER BY ${workspaceOrder} LIMIT ${limit} OFFSET ${input.offset}
    `;
    result.targets = rows.map(({ productId, revision }) => ({ productId, revision }));
    result.nextOffset =
      input.offset + limit < Number(rows[0]?.total ?? 0) ? input.offset + limit : null;
  } else {
    const rows = await prisma.$queryRaw<Array<WorkspaceRender & { total: bigint }>>`
      ${cte}, page_rows AS MATERIALIZED (
        SELECT v."productId",v."sortName",v."sortSku",v."effectiveMatch",v.unavailable,count(*) OVER() AS total
        FROM ${source} WHERE ${conditions[input.action]} ORDER BY ${workspaceOrder} LIMIT ${limit} OFFSET ${input.offset}
      )
      SELECT d.payload,coalesce(v."effectiveMatch",d."matchRecord") AS "effectiveMatch",v.unavailable,null::text AS issue,v.total
      FROM page_rows v JOIN "MMarketCatalogReadRow" d
        ON d."generationId"=${generation.id} AND d."productId"=v."productId"
      ORDER BY v."sortName",v."sortSku",v."productId"
    `;
    if (input.action === "supplier")
      result.suppliers = rows.flatMap((r) => (r.effectiveMatch ? [r.effectiveMatch] : []));
    else
      result.members = rows.flatMap((r) =>
        r.payload.draftSummary
          ? [{ product: viewProduct(r.payload, r.unavailable), row: r.payload.draftSummary }]
          : [],
      );
    result.nextOffset =
      input.offset + limit < Number(rows[0]?.total ?? 0) ? input.offset + limit : null;
  }
  await assertCurrentView(scope, generation, true);
  return result;
}
