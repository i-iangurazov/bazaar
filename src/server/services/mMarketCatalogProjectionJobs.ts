import { randomUUID } from "node:crypto";
import type { Prisma, MMarketCatalogReadGeneration } from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { runJob, type JobPayload, type JobResult } from "@/server/jobs";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { getLogger } from "@/server/logging";
import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { resolveCurrentMMarketDraftScope } from "./mMarketDraftJobs";
import { buildCatalogProjectionChunk } from "./mMarketCatalogProjectionSource";
import { readCatalogProjectionChunk } from "./mMarketDraftPreview";
import {
  appendCatalogProjectionChunk,
  applyCatalogProjectionDelta,
  type CatalogProjectionGeneration,
  catalogProjectionScopeHash,
  cleanupExpiredCatalogProjections,
  createCatalogProjection,
  finalizeCatalogProjection,
  matchProjectionBatch,
  matchSmallProjection,
  prepareProjectionMatching,
} from "./mMarketCatalogProjection";

export const MMARKET_CATALOG_PROJECTION_JOB = "mmarket-catalog-projection";

type Scope = Parameters<typeof buildCatalogProjectionChunk>[0];
const ACTIVE = ["BUILDING", "MATCHING"] as const;
const LEASE_MS = 240_000;
const EXECUTION_MS = 160_000;
const CHUNK_SIZE = 2000;
const MATCH_CHUNK_SIZE = 500;
const MAX_CONSECUTIVE_FAILURES = 3;
const denied = () => new AppError("forbidden", "FORBIDDEN", 403);

function generationScope(generation: MMarketCatalogReadGeneration): Scope {
  return {
    organizationId: generation.organizationId,
    userId: generation.createdById,
    storeIds: generation.allStores ? null : generation.storeIds,
  };
}

async function authorizedScope(scope: Scope) {
  // A refresh may only use the exact store set authorized when requested.
  // Losing a store can never produce a seemingly complete smaller generation.
  const current = await resolveCurrentMMarketDraftScope(scope);
  if (catalogProjectionScopeHash(current) !== catalogProjectionScopeHash(scope)) throw denied();
  await assertMarketplaceFeature(scope.organizationId);
  return current;
}

const generationStatusSelect = {
  id: true,
  status: true,
  processedCount: true,
  totalCount: true,
  matchProcessedCount: true,
  errorMessage: true,
  capturedAt: true,
  refreshRequestedAt: true,
  dirtyProductIds: true,
  viewId: true,
  completedAt: true,
  expiresAt: true,
} satisfies Prisma.MMarketCatalogReadGenerationSelect;

type StatusGeneration = Prisma.MMarketCatalogReadGenerationGetPayload<{
  select: typeof generationStatusSelect;
}>;

const publicGeneration = (generation: StatusGeneration | null) =>
  generation && generation.status !== "DELETING"
    ? {
        id: generation.viewId ?? generation.id,
        generationId: generation.id,
        status: generation.status,
        processedCount: generation.processedCount,
        totalCount: generation.totalCount,
        matchProcessedCount: generation.matchProcessedCount,
        errorMessage: generation.errorMessage,
        capturedAt: generation.capturedAt,
        refreshRequestedAt: generation.refreshRequestedAt,
        dirtyProductIds: generation.dirtyProductIds,
        completedAt: generation.completedAt,
        expiresAt: generation.expiresAt,
      }
    : null;

async function generationStatus(scope: Scope, db: Prisma.TransactionClient = prisma) {
  const where = {
    organizationId: scope.organizationId,
    scopeHash: catalogProjectionScopeHash(scope),
  };
  const [active, ready, latest] = await Promise.all([
    db.mMarketCatalogReadGeneration.findFirst({
      where: { ...where, status: { in: [...ACTIVE] } },
      orderBy: { createdAt: "desc" },
      select: generationStatusSelect,
    }),
    db.mMarketCatalogReadGeneration.findFirst({
      where: { ...where, status: "READY" },
      orderBy: { completedAt: "desc" },
      select: generationStatusSelect,
    }),
    db.mMarketCatalogReadGeneration.findFirst({
      where,
      orderBy: { createdAt: "desc" },
      select: generationStatusSelect,
    }),
  ]);
  return {
    active: publicGeneration(active),
    ready: publicGeneration(ready && (active || ready.expiresAt > new Date()) ? ready : null),
    failed: latest?.status === "FAILED" ? publicGeneration(latest) : null,
  };
}

export async function readCatalogProjectionStatus(scope: Scope) {
  await authorizedScope(scope);
  return generationStatus(scope);
}

function kick(generationId: string) {
  keepBackgroundTaskAlive(
    runJob(MMARKET_CATALOG_PROJECTION_JOB, { jobId: generationId }).catch(() => {
      getLogger().warn({ generationId }, "MMarket catalog generation deferred to recovery");
    }),
  );
}

async function tryDeltaRefresh(scope: Scope, followupOf: string) {
  const status = await generationStatus(scope);
  const ready = status.ready;
  if (
    status.active ||
    status.failed ||
    !ready ||
    ready.id !== followupOf ||
    !ready.dirtyProductIds.length ||
    !ready.refreshRequestedAt ||
    ready.refreshRequestedAt <= ready.capturedAt ||
    !ready.completedAt ||
    Date.now() - ready.completedAt.getTime() > 5 * 60_000
  )
    return false;
  try {
    const chunk = await readCatalogProjectionChunk(scope, ready.dirtyProductIds);
    await authorizedScope(scope);
    return await prisma.$transaction(
      async (tx) => {
        const lock = "mmarket-catalog-projection:" + catalogProjectionScopeHash(scope);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`;
        const current = await generationStatus(scope, tx);
        if (current.active || current.failed || current.ready?.id !== ready.id) return false;
        await tx.$queryRaw`SELECT id FROM "MMarketCatalogReadGeneration" WHERE id=${ready.generationId} FOR UPDATE`;
        const locked = await tx.mMarketCatalogReadGeneration.findUnique({
          where: { id: ready.generationId },
        });
        if (
          !locked ||
          locked.viewId !== (ready.id === ready.generationId ? null : ready.id) ||
          locked.refreshRequestedAt?.getTime() !== ready.refreshRequestedAt?.getTime() ||
          JSON.stringify(locked.dirtyProductIds) !== JSON.stringify(ready.dirtyProductIds)
        )
          return false;
        return applyCatalogProjectionDelta(
          scope,
          locked as unknown as CatalogProjectionGeneration,
          {
            report: chunk.report,
            history: chunk.history,
            matchSources: chunk.matchInputs?.rows ?? [],
            matchTargets: chunk.matchInputs?.targets ?? [],
          },
          tx,
        );
      },
      { timeout: 10_000 },
    );
  } catch (error) {
    getLogger().warn(
      { generationId: ready.generationId, issue: failureCode(error) },
      "MMarket delta deferred to full rebuild",
    );
    return false;
  }
}

export async function startCatalogProjection(
  scope: Scope,
  {
    refresh = false,
    followupOf,
    runImmediately = true,
  }: { refresh?: boolean; followupOf?: string; runImmediately?: boolean } = {},
) {
  scope = await authorizedScope(scope);
  if (refresh && followupOf && (await tryDeltaRefresh(scope, followupOf)))
    return generationStatus(scope);
  const scopeHash = catalogProjectionScopeHash(scope);
  const generation = await prisma.$transaction(async (tx) => {
    const lock = "mmarket-catalog-projection:" + scopeHash;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    let status = await generationStatus(scope, tx);
    // Invalidation may arrive after the source cursor has passed the changed
    // listing. Retain a single follow-up request, even if the current build is
    // still running. An automatic follow-up racing another caller is not a new
    // invalidation of the next generation.
    if (followupOf) {
      if (status.active) return status.active;
      if (status.ready?.id !== followupOf) return status.ready ?? status.failed;
    } else if (status.active) {
      if (!refresh) return status.active;
      const refreshRequestedAt = new Date(
        Math.max(
          Date.now(),
          status.active.capturedAt.getTime() + 1,
          status.active.refreshRequestedAt?.getTime() ?? 0,
        ),
      );
      const changed = await tx.mMarketCatalogReadGeneration.updateMany({
        where: { id: status.active.id, status: { in: [...ACTIVE] } },
        data: { refreshRequestedAt, dirtyProductIds: [] },
      });
      if (changed.count) return { ...status.active, refreshRequestedAt };
      // The worker may have completed between our read and update. In that
      // case a fresh generation can start immediately under this scope lock.
      status = await generationStatus(scope, tx);
      if (status.active) return status.active;
    }
    if (!refresh && status.ready) return status.ready;
    if (!refresh && status.failed) return status.failed;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"mmarket-catalog-org:" + scope.organizationId},0))`;
    return publicGeneration(await createCatalogProjection(scope, {}, tx))!;
  });
  if (runImmediately && (generation?.status === "BUILDING" || generation?.status === "MATCHING"))
    kick(generation.id);
  return generationStatus(scope);
}

const claimable = () => ({
  status: { in: [...ACTIVE] },
  OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: new Date() } }],
});

async function claimGeneration(id?: string) {
  const generation = await prisma.mMarketCatalogReadGeneration.findFirst({
    where: { ...claimable(), ...(id ? { id } : {}) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
  });
  if (!generation) return null;
  const token = randomUUID();
  const claimed = await prisma.mMarketCatalogReadGeneration.updateMany({
    where: { id: generation.id, leaseToken: generation.leaseToken, ...claimable() },
    data: {
      leaseToken: token,
      leaseExpiresAt: new Date(Date.now() + LEASE_MS),
      // Recover an interrupted chunk from its last committed cursor, with a
      // bounded failure budget if a process repeatedly dies before progress.
      ...(generation.leaseToken && generation.consecutiveFailures < MAX_CONSECUTIVE_FAILURES
        ? { consecutiveFailures: { increment: 1 } }
        : {}),
    },
  });
  return claimed.count === 1 ? { id: generation.id, token } : null;
}

async function lockOwnedGeneration(tx: Prisma.TransactionClient, id: string, token: string) {
  await tx.$queryRaw`SELECT id FROM "MMarketCatalogReadGeneration" WHERE id = ${id} FOR UPDATE`;
  const generation = await tx.mMarketCatalogReadGeneration.findUnique({ where: { id } });
  if (
    generation?.leaseToken !== token ||
    !generation.leaseExpiresAt ||
    generation.leaseExpiresAt <= new Date() ||
    (generation.status !== "BUILDING" && generation.status !== "MATCHING")
  )
    return null;
  return generation;
}

async function buildChunk(generation: MMarketCatalogReadGeneration, token: string, scope: Scope) {
  const chunk = await buildCatalogProjectionChunk(scope, {
    afterProductId: generation.cursor,
    limit: CHUNK_SIZE,
  });
  await authorizedScope(scope);
  return prisma.$transaction(
    async (tx) => {
      const current = await lockOwnedGeneration(tx, generation.id, token);
      if (!current || current.status !== "BUILDING" || current.cursor !== generation.cursor)
        return false;
      if (!chunk.done && (!chunk.nextProductId || chunk.nextProductId === current.cursor))
        throw new AppError("conflict", "CONFLICT", 409);
      await appendCatalogProjectionChunk(scope, current.id, chunk, tx);
      if (chunk.done) await prepareProjectionMatching(scope, current.id, tx);
      await tx.mMarketCatalogReadGeneration.update({
        where: { id: current.id },
        data: {
          cursor: chunk.nextProductId,
          processedCount: { increment: chunk.productIds.length },
          ...(chunk.done
            ? { status: "MATCHING", totalCount: current.processedCount + chunk.productIds.length }
            : {}),
          consecutiveFailures: 0,
          errorMessage: null,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS),
        },
      });
      return true;
    },
    { timeout: 60_000 },
  );
}

async function matchChunk(generation: MMarketCatalogReadGeneration, token: string, scope: Scope) {
  return prisma.$transaction(
    async (tx) => {
      const current = await lockOwnedGeneration(tx, generation.id, token);
      if (
        !current ||
        current.status !== "MATCHING" ||
        current.matchCursor !== generation.matchCursor
      )
        return false;
      const result =
        current.matchCursor === null && current.totalCount !== null && current.totalCount <= 6000
          ? await matchSmallProjection(scope, current.id, tx)
          : await matchProjectionBatch(
              scope,
              current.id,
              current.matchCursor,
              MATCH_CHUNK_SIZE,
              tx,
            );
      if (!result.done && (!result.nextCursor || result.nextCursor === current.matchCursor))
        throw new AppError("conflict", "CONFLICT", 409);
      await tx.mMarketCatalogReadGeneration.update({
        where: { id: current.id },
        data: {
          matchCursor: result.nextCursor,
          matchProcessedCount: { increment: result.processed },
          consecutiveFailures: 0,
          errorMessage: null,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS),
        },
      });
      if (result.done) {
        // Only the finalized global projection may become readable; a restart
        // never publishes rows before SKU and manufacturer-match reconciliation.
        await finalizeCatalogProjection(scope, current.id, undefined, tx);
        await tx.mMarketCatalogReadGeneration.update({
          where: { id: current.id },
          data: { leaseToken: null, leaseExpiresAt: null },
        });
        return false;
      }
      return true;
    },
    { timeout: 60_000 },
  );
}

function failureCode(error: unknown): "access" | "changed" | "retry" {
  if (error instanceof AppError) {
    if (error.code === "FORBIDDEN" || error.code === "UNAUTHORIZED") return "access";
    if (error.code === "CONFLICT" || error.code === "BAD_REQUEST") return "changed";
  }
  return "retry";
}

async function failGeneration(id: string, token: string, error: unknown) {
  const issue = failureCode(error);
  await prisma.$transaction(async (tx) => {
    const generation = await lockOwnedGeneration(tx, id, token);
    if (!generation) return;
    const failures = Math.min(MAX_CONSECUTIVE_FAILURES, generation.consecutiveFailures + 1);
    const terminal = issue !== "retry" || failures >= MAX_CONSECUTIVE_FAILURES;
    await tx.mMarketCatalogReadGeneration.update({
      where: { id },
      data: {
        consecutiveFailures: failures,
        errorMessage: issue,
        ...(terminal ? { status: "FAILED", completedAt: new Date() } : {}),
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
  });
}

export async function runMMarketCatalogProjectionJob(payload?: JobPayload): Promise<JobResult> {
  const id =
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    "jobId" in payload &&
    typeof payload.jobId === "string"
      ? payload.jobId
      : undefined;
  const claimed = await claimGeneration(id);
  if (!claimed)
    return { job: MMARKET_CATALOG_PROJECTION_JOB, status: "skipped", details: { reason: "empty" } };
  const { token } = claimed;
  const deadline = Date.now() + EXECUTION_MS;
  try {
    while (Date.now() < deadline) {
      const generation = await prisma.mMarketCatalogReadGeneration.findUnique({
        where: { id: claimed.id },
      });
      if (!generation || generation.leaseToken !== token) break;
      if (generation.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        await failGeneration(claimed.id, token, new Error("retry"));
        break;
      }
      const scope = await authorizedScope(generationScope(generation));
      const keepGoing =
        generation.status === "BUILDING"
          ? await buildChunk(generation, token, scope)
          : generation.status === "MATCHING"
            ? await matchChunk(generation, token, scope)
            : false;
      if (!keepGoing) break;
    }
  } catch (error) {
    await failGeneration(claimed.id, token, error);
    getLogger().warn(
      { generationId: claimed.id, issue: failureCode(error) },
      "MMarket catalog generation interrupted",
    );
  } finally {
    // Unfinished generations remain recoverable on the next scheduled tick.
    await prisma.mMarketCatalogReadGeneration.updateMany({
      where: { id: claimed.id, leaseToken: token, leaseExpiresAt: { gt: new Date() } },
      data: { leaseToken: null, leaseExpiresAt: null },
    });
  }
  return { job: MMARKET_CATALOG_PROJECTION_JOB, status: "ok" };
}

export async function cleanupMMarketCatalogProjectionJob(): Promise<JobResult> {
  await cleanupExpiredCatalogProjections(undefined, 1);
  const { cleanupCatalogLocalJobs } = await import("./mMarketCatalogLocalJobs");
  await cleanupCatalogLocalJobs();
  return { job: "mmarket-catalog-projection-cleanup", status: "ok" };
}
