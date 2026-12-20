import { createHash, randomUUID } from "node:crypto";
import { Prisma, type MMarketCatalogLocalJob as Job } from "@prisma/client";
import { z } from "zod";
import { draftBatchLimit } from "@/lib/mMarketDraft";
import { workspaceActionSchema } from "@/lib/mMarketWorkspacePage";
import { prisma } from "@/server/db/prisma";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { runJob, type JobPayload, type JobResult } from "@/server/jobs";
import { getLogger } from "@/server/logging";
import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import {
  catalogProjectionScopeHash,
  catalogUtcTimestamp,
  getProjectionSelection,
  projectionLocalTargets,
} from "./mMarketCatalogProjection";
import { readCatalogProjectionStatus } from "./mMarketCatalogProjectionJobs";
import { resolveCurrentMMarketDraftScope } from "./mMarketDraftJobs";
import { createDrafts, prepareDrafts, matchDraftCategories } from "./mMarketDrafts";

export const MMARKET_CATALOG_LOCAL_JOB = "mmarket-catalog-local";
const actionSchema = z.enum(["prepare", "create", "match"]);
export const localStartSchema = workspaceActionSchema
  .omit({ offset: true, failed: true, resumeAction: true })
  .extend({
    requestId: z.string().uuid(),
    snapshotId: z.string().uuid(),
    action: actionSchema,
    search: workspaceActionSchema.shape.search.default(""),
    filter: workspaceActionSchema.shape.filter.default("all"),
    checkpoint: workspaceActionSchema.shape.checkpoint.default([]),
    failures: workspaceActionSchema.shape.failures.default([]),
  });
type Scope = Parameters<typeof getProjectionSelection>[0];
type Tx = Prisma.TransactionClient;
type Target = { productId: string; revision: number };
const active: Prisma.MMarketCatalogLocalJobWhereInput = {
  status: { in: ["QUEUED", "PROCESSING"] },
};
const owned = (scope: Scope) => ({
  organizationId: scope.organizationId,
  createdById: scope.userId,
  scopeHash: catalogProjectionScopeHash(scope),
});
const conflict = () => new AppError("conflict", "CONFLICT", 409);
const denied = () => new AppError("forbidden", "FORBIDDEN", 403);
const leaseUntil = () => new Date(Date.now() + 90_000);
const pinnedUntil = () => new Date(Date.now() + 60 * 60_000);
const retentionCutoff = (now: Date) => new Date(now.getTime() - 7 * 24 * 60 * 60_000);
const uiStatus = {
  QUEUED: "QUEUED",
  PROCESSING: "PROCESSING",
  COMPLETED: "SUCCEEDED",
  FAILED: "FAILED",
  CANCELLED: "CANCELED",
} as const;

async function failures(job: Job, offset = 0, limit = 150) {
  if (!job.failedCount || !job.cursor) return [];
  // Successful items have been retired. Never scan a large pending tail
  // during status polling merely to return a handful of earlier failures.
  const items = await prisma.mMarketCatalogLocalJobItem.findMany({
    where: { jobId: job.id, productId: { lte: job.cursor }, errorMessage: { not: null } },
    orderBy: { productId: "asc" },
    select: { productId: true, revision: true, errorMessage: true },
    skip: offset,
    take: limit,
  });
  const rows = await prisma.mMarketCatalogReadRow.findMany({
    where: {
      generationId: job.generationId,
      productId: { in: items.map((x) => x.productId) },
      generation: { organizationId: job.organizationId, scopeHash: job.scopeHash },
    },
    select: { productId: true, sku: true, name: true },
  });
  const byId = new Map(rows.map((x) => [x.productId, x]));
  return items.map((item) => ({
    ...item,
    name: byId.get(item.productId)?.name ?? null,
    sku: byId.get(item.productId)?.sku ?? null,
  }));
}

async function dto(job: Job) {
  const {
    id,
    selectionId,
    totalCount,
    processedCount,
    failedCount,
    createdCount,
    updatedCount,
    filledCount,
    errorMessage,
  } = job;
  return {
    id,
    selectionId,
    action: actionSchema.parse(job.action),
    status: uiStatus[job.status],
    totalCount,
    processedCount,
    successCount: processedCount - failedCount,
    failedCount,
    createdCount,
    updatedCount,
    filledCount,
    cancellationRequested: !!job.cancelRequestedAt,
    errorMessage,
    failures: await failures(job, 0, 30),
  };
}

export async function readCatalogLocalJob(scope: Scope, selectionId?: string) {
  await assertMarketplaceFeature(scope.organizationId);
  const job = await prisma.mMarketCatalogLocalJob.findFirst({
    where: {
      ...owned(scope),
      selectionId,
      OR: [{ completedAt: null }, { completedAt: { gt: retentionCutoff(new Date()) } }],
    },
    orderBy: { createdAt: "desc" },
  });
  return job ? dto(job) : null;
}
export async function readCatalogLocalFailures(
  scope: Scope,
  { jobId, offset, limit }: { jobId: string; offset: number; limit: number },
) {
  await assertMarketplaceFeature(scope.organizationId);
  const job = await prisma.mMarketCatalogLocalJob.findFirst({
    where: {
      ...owned(scope),
      id: jobId,
      OR: [{ completedAt: null }, { completedAt: { gt: retentionCutoff(new Date()) } }],
    },
  });
  if (!job) throw denied();
  const rows = await failures(job, offset, limit);
  return {
    failures: rows,
    totalCount: job.failedCount,
    nextOffset: rows.length && offset + rows.length < job.failedCount ? offset + rows.length : null,
  };
}

async function dirty(tx: Tx, organizationId: string) {
  await tx.$executeRaw`
    UPDATE "MMarketCatalogReadGeneration"
    SET "dirtyProductIds"=ARRAY[]::text[],
      "refreshRequestedAt"=GREATEST(clock_timestamp() AT TIME ZONE 'UTC',
        "capturedAt"+interval '1 millisecond',"refreshRequestedAt"+interval '1 millisecond'),
      "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
    WHERE "organizationId"=${organizationId} AND status IN ('BUILDING','MATCHING','READY')
  `;
}

export async function cancelCatalogLocalJob(scope: Scope, id: string) {
  const job = await prisma.$transaction(async (tx) => {
    const where = { id, ...owned(scope) };
    const stopped = await tx.mMarketCatalogLocalJob.updateMany({
      where: { ...where, ...active },
      data: {
        status: "CANCELLED",
        cancelRequestedAt: new Date(),
        completedAt: new Date(),
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    const row = await tx.mMarketCatalogLocalJob.findFirst({ where });
    if (!row) throw denied();
    if (stopped.count && row.processedCount) await dirty(tx, row.organizationId);
    return row;
  });
  return dto(job);
}

async function pin(tx: Tx, job: Job) {
  const expiresAt = pinnedUntil();
  await tx.mMarketCatalogReadSelection.updateMany({
    where: {
      id: job.selectionId,
      organizationId: job.organizationId,
      userId: job.createdById,
      scopeHash: job.scopeHash,
      expiresAt: { lt: expiresAt },
    },
    data: { expiresAt },
  });
  await tx.mMarketCatalogReadGeneration.updateMany({
    where: {
      id: job.generationId,
      organizationId: job.organizationId,
      scopeHash: job.scopeHash,
      status: "READY",
      expiresAt: { lt: expiresAt },
    },
    data: { expiresAt },
  });
}

type Start = z.infer<typeof localStartSchema>;
type Retry = { jobId: string; requestId: string };
async function enqueue(scope: Scope, input: Start | Retry, runImmediately: boolean) {
  await assertMarketplaceFeature(scope.organizationId);
  const { organizationId, createdById, scopeHash } = owned(scope);
  const targetDigest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const actor = { organizationId, createdById };
  const repeated = async (tx: Tx) => {
    const job = await tx.mMarketCatalogLocalJob.findFirst({
      where: { ...actor, requestId: input.requestId },
    });
    if (job && (job.targetDigest !== targetDigest || job.scopeHash !== scopeHash)) throw conflict();
    return job;
  };
  const existing = await repeated(prisma);
  if (existing) return dto(existing);
  let selectionId: string,
    generationId: string,
    action: z.infer<typeof actionSchema>,
    targets: Prisma.Sql;
  if ("jobId" in input) {
    const from = await prisma.mMarketCatalogLocalJob.findFirst({
      where: {
        ...owned(scope),
        id: input.jobId,
        completedAt: { gt: retentionCutoff(new Date()) },
        status: { in: ["CANCELLED", "FAILED", "COMPLETED"] },
      },
    });
    if (!from) throw conflict();
    ({ selectionId, generationId } = from);
    action = actionSchema.parse(from.action);
    targets = Prisma.sql`SELECT "productId",revision FROM "MMarketCatalogLocalJobItem" WHERE "jobId"=${from.id}`;
  } else {
    if (!input.selection.projection) throw conflict();
    selectionId = input.selection.selectionId;
    action = input.action;
    const status = await readCatalogProjectionStatus(scope);
    if (
      status.active ||
      status.failed ||
      status.ready?.id !== input.snapshotId ||
      (status.ready.refreshRequestedAt && status.ready.refreshRequestedAt > status.ready.capturedAt)
    )
      throw conflict();
    generationId = status.ready.generationId;
    targets = await projectionLocalTargets(scope, input.snapshotId, { ...input, offset: 0 });
  }
  const row = await prisma.$transaction(
    async (tx) => {
      const lock = "mmarket-local:" + organizationId + ":" + createdById;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`;
      const previous = await repeated(tx);
      if (previous) return previous;
      if (
        await tx.mMarketCatalogLocalJob.findFirst({
          where: { ...actor, ...active },
          select: { id: true },
        })
      )
        throw conflict();
      if ("jobId" in input) {
        const [retryable] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "MMarketCatalogLocalJob" WHERE id=${input.jobId} AND "organizationId"=${organizationId}
            AND "createdById"=${createdById} AND "scopeHash"=${scopeHash}
            AND "completedAt">${catalogUtcTimestamp(retentionCutoff(new Date()))} FOR UPDATE`;
        if (!retryable) throw conflict();
      } else {
        const guard = "mmarket-catalog-projection:" + scopeHash;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${guard},0))`;
        const [current] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "MMarketCatalogReadGeneration"
          WHERE "organizationId"=${organizationId} AND "scopeHash"=${scopeHash}
            AND id=${generationId} AND coalesce("viewId",id)=${input.snapshotId} AND status='READY' AND "expiresAt">(now() AT TIME ZONE 'UTC')
            AND ("refreshRequestedAt" IS NULL OR "refreshRequestedAt"<="capturedAt")
            AND id=(SELECT g.id FROM "MMarketCatalogReadGeneration" g
              WHERE g."organizationId"=${organizationId} AND g."scopeHash"=${scopeHash}
                AND g.status<>'DELETING' ORDER BY g."createdAt" DESC LIMIT 1)
          FOR UPDATE
        `;
        if (!current) throw conflict();
        const selection = await getProjectionSelection(scope, selectionId, tx);
        if (selection.count !== input.selection.count) throw conflict();
      }
      const job = await tx.mMarketCatalogLocalJob.create({
        data: {
          ...actor,
          createdAt: new Date(),
          action,
          scopeHash,
          generationId,
          selectionId,
          requestId: input.requestId,
          targetDigest,
          allStores: scope.storeIds === null,
          storeIds: scope.storeIds ?? [],
        },
      });
      await pin(tx, job);
      // Freeze exact IDs and draft revisions once. Successful rows disappear in the
      // same transaction as the draft writes, so retry never replays successes.
      const totalCount = await tx.$executeRaw`
      INSERT INTO "MMarketCatalogLocalJobItem" ("jobId","productId",revision)
      SELECT ${job.id}, t."productId", t.revision FROM (${targets}) t
    `;
      if (!totalCount) throw conflict();
      return tx.mMarketCatalogLocalJob.update({ where: { id: job.id }, data: { totalCount } });
    },
    { timeout: 30000 },
  );
  if (runImmediately)
    keepBackgroundTaskAlive(
      runJob(MMARKET_CATALOG_LOCAL_JOB, { jobId: row.id }).catch(() => {
        getLogger().warn({ jobId: row.id }, "MMarket local preparation deferred to recovery");
      }),
    );
  return dto(row);
}
export const startCatalogLocalJob = (scope: Scope, input: Start, runImmediately = true) =>
  enqueue(scope, input, runImmediately);
export const retryCatalogLocalJob = (scope: Scope, input: Retry, runImmediately = true) =>
  enqueue(scope, input, runImmediately);

const claimable = (): Prisma.MMarketCatalogLocalJobWhereInput => ({
  ...active,
  cancelRequestedAt: null,
  OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: new Date() } }],
});
async function claim(id?: string) {
  const job = await prisma.mMarketCatalogLocalJob.findFirst({
    where: { ...claimable(), id },
    orderBy: { updatedAt: "asc" },
    select: { id: true },
  });
  if (!job) return null;
  const leaseToken = randomUUID();
  const claimed = await prisma.mMarketCatalogLocalJob.updateMany({
    where: { id: job.id, ...claimable() },
    data: { leaseToken, leaseExpiresAt: leaseUntil(), status: "PROCESSING" },
  });
  if (!claimed.count) return null;
  return { id: job.id, leaseToken };
}
class LeaseLost extends Error {}
type Claim = NonNullable<Awaited<ReturnType<typeof claim>>>;
const locked = (claim: Claim) => ({
  ...claim,
  status: "PROCESSING" as const,
  cancelRequestedAt: null,
  leaseExpiresAt: { gt: new Date() },
});

async function write(tx: Tx, scope: Scope, action: string, targets: Target[]) {
  if (!targets.length) return { created: 0, updated: 0, filled: 0 };
  switch (action) {
    case "prepare":
      return prepareDrafts(scope, { targets }, tx);
    case "match":
      return { created: 0, filled: 0, ...(await matchDraftCategories(scope, { targets }, tx)) };
    case "create":
      return {
        updated: 0,
        filled: 0,
        ...(await createDrafts(
          scope,
          targets.map((x) => x.productId),
          tx,
        )),
      };
    default:
      throw conflict();
  }
}

// The draft writes, deletion of completed work and cursor advance all commit
// together. A cancellation or expired lease revokes the entire in-flight chunk.
async function commitChunk(claim: Claim, job: Job, scope: Scope, rows: Target[], failure?: string) {
  return prisma.$transaction(
    async (tx) => {
      const ids = rows.map((x) => x.productId);
      const revisions = await tx.mMarketDraft.findMany({
        where: { organizationId: job.organizationId, productId: { in: ids } },
        select: { productId: true, revision: true },
      });
      const live = new Map(revisions.map((x) => [x.productId, x.revision]));
      const selected = failure
        ? []
        : rows.filter((x) => (live.get(x.productId) ?? 0) === x.revision);
      const result = await write(tx, scope, job.action, selected);
      if (selected.length)
        await tx.mMarketCatalogLocalJobItem.deleteMany({
          where: { jobId: job.id, productId: { in: selected.map((x) => x.productId) } },
        });
      const failedCount = rows.length - selected.length;
      if (failedCount)
        await tx.mMarketCatalogLocalJobItem.updateMany({
          where: { jobId: job.id, productId: { in: ids } },
          data: { errorMessage: failure ?? "changed" },
        });
      const done = job.processedCount + rows.length === job.totalCount;
      const committed = await tx.mMarketCatalogLocalJob.updateMany({
        where: { ...locked(claim), cursor: job.cursor },
        data: {
          cursor: ids[ids.length - 1],
          processedCount: { increment: rows.length },
          failedCount: { increment: failedCount },
          createdCount: { increment: result.created },
          filledCount: { increment: result.filled },
          updatedCount: { increment: result.updated },
          errorMessage: null,
          attempts: 0,
          ...(done
            ? {
                status: "COMPLETED",
                completedAt: new Date(),
                leaseToken: null,
                leaseExpiresAt: null,
              }
            : { leaseExpiresAt: leaseUntil() }),
        },
      });
      if (!committed.count) throw new LeaseLost();
      if (done) await dirty(tx, job.organizationId);
      return done;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20000 },
  );
}

function rowFailure(error: unknown) {
  if (error instanceof z.ZodError) return "invalid";
  if (error instanceof AppError) {
    if (error.code === "CONFLICT") return "changed";
    if (error.code === "FORBIDDEN" && error.message === "forbidden") return "access";
    if (error.code === "BAD_REQUEST") return "invalid";
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    ["P2000", "P2002", "P2003", "P2025"].includes(error.code)
  )
    return "changed";
  return null;
}
async function defer(claim: Claim, error: unknown) {
  if (error instanceof LeaseLost) return;
  const access = error instanceof AppError && error.code === "FORBIDDEN";
  await prisma.$transaction(async (tx) => {
    const job = await tx.mMarketCatalogLocalJob.findFirst({ where: locked(claim) });
    if (!job) return;
    const terminal = access || job.attempts >= 2;
    const result = await tx.mMarketCatalogLocalJob.updateMany({
      where: locked(claim),
      data: {
        leaseToken: null,
        leaseExpiresAt: null,
        attempts: { increment: 1 },
        status: terminal ? "FAILED" : "QUEUED",
        errorMessage: access ? "access" : "retry",
        completedAt: terminal ? new Date() : null,
      },
    });
    if (terminal && result.count && job.processedCount) await dirty(tx, job.organizationId);
  });
}

export async function runCatalogLocalJob(payload?: JobPayload): Promise<JobResult> {
  const id =
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    "jobId" in payload &&
    typeof payload.jobId === "string"
      ? payload.jobId
      : undefined;
  const token = await claim(id);
  const jobName = MMARKET_CATALOG_LOCAL_JOB;
  if (!token) return { job: jobName, status: "skipped", details: { reason: "empty" } };
  const deadline = Date.now() + 130000;
  let limit = draftBatchLimit;
  let pinned = false;
  try {
    while (Date.now() < deadline) {
      const job = await prisma.mMarketCatalogLocalJob.findFirst({ where: locked(token) });
      if (!job) break;
      const scope = await resolveCurrentMMarketDraftScope({
        organizationId: job.organizationId,
        userId: job.createdById,
        storeIds: job.allStores ? null : job.storeIds,
      });
      if (catalogProjectionScopeHash(scope) !== job.scopeHash) throw denied();
      await assertMarketplaceFeature(scope.organizationId);
      if (!pinned) {
        await pin(prisma, job);
        pinned = true;
      }
      const rows = await prisma.mMarketCatalogLocalJobItem.findMany({
        where: { jobId: job.id, ...(job.cursor ? { productId: { gt: job.cursor } } : {}) },
        orderBy: { productId: "asc" },
        select: { productId: true, revision: true },
        take: limit,
      });
      if (!rows.length) throw conflict();
      try {
        if (await commitChunk(token, job, scope, rows)) break;
        limit = Math.min(draftBatchLimit, limit * 2);
      } catch (error) {
        const reason = rowFailure(error);
        if (!reason) throw error;
        // Isolate a missing/invalid row instead of failing the other drafts.
        if (rows.length > 1) {
          limit = Math.ceil(rows.length / 2);
          continue;
        }
        if (await commitChunk(token, job, scope, rows, reason)) break;
        limit = draftBatchLimit;
      }
    }
    await prisma.mMarketCatalogLocalJob.updateMany({
      where: locked(token),
      data: { leaseToken: null, leaseExpiresAt: null, status: "QUEUED" },
    });
  } catch (error) {
    await defer(token, error);
  }
  return { job: jobName, status: "ok" };
}

// Cancelled runs can retain a full catalog of pending IDs. Reclaim at most
// 10,000 rows per cron invocation rather than cascading a large deletion.
export async function cleanupCatalogLocalJobs(now = new Date()) {
  const before = retentionCutoff(now);
  return prisma.$transaction(async (tx) => {
    const expired = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "MMarketCatalogLocalJob"
      WHERE "completedAt"<=${catalogUtcTimestamp(before)} AND status IN ('COMPLETED','FAILED','CANCELLED')
      ORDER BY "completedAt" LIMIT 50 FOR UPDATE SKIP LOCKED`;
    if (!expired.length) return 0;
    const ids = Prisma.join(expired.map((row) => row.id));
    await tx.$executeRaw`DELETE FROM "MMarketCatalogLocalJobItem" WHERE ctid IN (
      SELECT ctid FROM "MMarketCatalogLocalJobItem" WHERE "jobId" IN (${ids}) LIMIT 10000
    )`;
    return tx.$executeRaw`DELETE FROM "MMarketCatalogLocalJob" j WHERE j.id IN (${ids})
      AND NOT EXISTS(SELECT 1 FROM "MMarketCatalogLocalJobItem" i WHERE i."jobId"=j.id)`;
  });
}
