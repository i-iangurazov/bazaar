import { createHash, randomUUID } from "node:crypto";
import { Prisma, type MMarketDraftJob, type MMarketDraftJobItem } from "@prisma/client";

import { isAiDescriptionGenerationEnabled, isAiFeaturesEnabled } from "@/lib/featureFlags";
import { canFillDraft } from "@/lib/mMarketDraftBatch";
import { prisma } from "@/server/db/prisma";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { runJob, type JobPayload, type JobResult } from "@/server/jobs";
import { getLogger } from "@/server/logging";
import { assertAiConsent, withAiPrivacyIdentity } from "./aiPrivacy";
import { resolveCommerceAccessibleStoreIds } from "./commerceAccess";
import { assertEffectivePermission } from "./permissions";
import { AppError } from "./errors";
import { fillDraft, listDrafts } from "./mMarketDrafts";
import { resolveMMarketDraftAiConfig } from "./mMarketDraftAi";

export const MMARKET_DRAFT_JOB_NAME = "mmarket-draft-ai";
export const MMARKET_DRAFT_JOB_LIMIT = 2000;

type Scope = Parameters<typeof fillDraft>[0];
type Target = Parameters<typeof fillDraft>[1];
type Start = {
  targets: Target[];
  allowProvider: true;
  requestId: string;
  runImmediately?: boolean;
};
type Issue =
  | "changed"
  | "invalid"
  | "recognition"
  | "limit"
  | "unavailable"
  | "consent"
  | "access"
  | "quota"
  | "uncertain"
  | "busy";
const active = ["QUEUED", "PROCESSING"] as const;
const isActive = (job: MMarketDraftJob) => job.status === "QUEUED" || job.status === "PROCESSING";
const conflict = () => new AppError("conflict", "CONFLICT", 409);
const denied = () => new AppError("forbidden", "FORBIDDEN", 403);
const LEASE_MS = 240_000;
const EXECUTION_MS = 160_000;
const CONCURRENCY = 4;

const scopeWhere = (scope: Scope) => ({
  organizationId: scope.organizationId,
  createdById: scope.userId,
});

export async function resolveCurrentMMarketDraftScope(scope: Scope): Promise<Scope> {
  const user = await prisma.user.findFirst({
    where: {
      id: scope.userId,
      organizationId: scope.organizationId,
      isActive: true,
      deletedAt: null,
    },
  });
  if (!user?.organizationId || !["ADMIN", "MANAGER"].includes(user.role)) throw denied();
  const actor = { ...user, organizationId: user.organizationId };
  await assertEffectivePermission(prisma, actor, "manageProducts");
  const current = await resolveCommerceAccessibleStoreIds(prisma, actor);
  if (current === null) return scope;
  const intersection =
    scope.storeIds === null ? current : current.filter((id) => scope.storeIds?.includes(id));
  if (!intersection.length) throw denied();
  return { ...scope, storeIds: intersection };
}

async function summary(tx: Prisma.TransactionClient, job: MMarketDraftJob) {
  const counts = await tx.mMarketDraftJobItem.groupBy({
    by: ["status"],
    where: { jobId: job.id },
    _count: { _all: true },
  });
  const count = (status: MMarketDraftJobItem["status"]) =>
    counts.find((item) => item.status === status)?._count._all ?? 0;
  const successCount = count("SUCCEEDED");
  const failedCount = count("FAILED");
  const skippedCount = count("SKIPPED");
  const firstError = failedCount
    ? await tx.mMarketDraftJobItem.findFirst({
        where: { jobId: job.id, status: "FAILED" },
        select: { errorMessage: true },
        orderBy: { position: "asc" },
      })
    : null;

  return {
    id: job.id,
    status: job.status,
    totalCount: counts.reduce((total, row) => total + row._count._all, 0),
    processedCount: successCount + failedCount + skippedCount,
    successCount,
    failedCount,
    skippedCount,
    errorMessage: job.stopReason ?? firstError?.errorMessage ?? null,
    cancellationRequested: job.cancelRequestedAt !== null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    failures: isActive(job)
      ? []
      : await tx.mMarketDraftJobItem.findMany({
          where: {
            jobId: job.id,
            status: { in: ["FAILED", "SKIPPED"] },
            errorMessage: { not: null },
          },
          select: { productId: true, revision: true, errorMessage: true, status: true },
          orderBy: { position: "asc" },
        }),
  };
}

async function getJob(scope: Scope, id?: string) {
  return prisma.$transaction(
    async (tx) => {
      const job = await tx.mMarketDraftJob.findFirst({
        where: { ...scopeWhere(scope), ...(id ? { id } : {}) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      return job && summary(tx, job);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function readDraftJob(scope: Scope) {
  return getJob(scope);
}

async function requireJob(scope: Scope, id: string) {
  const result = await getJob(scope, id);
  if (!result) throw denied();
  return result;
}

function kick(jobId: string) {
  keepBackgroundTaskAlive(
    runJob(MMARKET_DRAFT_JOB_NAME, { jobId }).catch(() => {
      getLogger().warn({ jobId }, "MMarket draft AI dispatch deferred to recovery");
    }),
  );
}

export async function startDraftJob(scope: Scope, input: Start) {
  if (
    input.allowProvider !== true ||
    !input.requestId ||
    input.requestId.length > 100 ||
    !input.targets.length ||
    input.targets.length > MMARKET_DRAFT_JOB_LIMIT ||
    new Set(input.targets.map((target) => target.productId)).size !== input.targets.length ||
    input.targets.some(
      (target) =>
        !target.productId ||
        target.productId.length > 200 ||
        !Number.isSafeInteger(target.revision) ||
        target.revision < 1,
    )
  ) {
    throw new AppError("invalidInput");
  }
  await assertAiConsent({ userId: scope.userId, organizationId: scope.organizationId });
  if (!isAiFeaturesEnabled() || !isAiDescriptionGenerationEnabled()) throw denied();
  const authorized = await resolveCurrentMMarketDraftScope(scope);
  const digest = createHash("sha256").update(JSON.stringify(input.targets)).digest("hex");
  const existing = await prisma.mMarketDraftJob.findFirst({
    where: { ...scopeWhere(scope), requestId: input.requestId },
  });
  if (existing) {
    if (digest !== existing.targetDigest) throw conflict();
    if (input.runImmediately !== false && isActive(existing)) kick(existing.id);
    return requireJob(scope, existing.id);
  }
  if (!resolveMMarketDraftAiConfig()) throw new AppError("aiDescriptionNotConfigured");

  // Check current product/store membership and the existence of marketplace drafts
  // before persisting any private selection. Each revision is checked again at execution.
  for (let offset = 0; offset < input.targets.length; offset += 250) {
    const targets = input.targets.slice(offset, offset + 250);
    const rows = await listDrafts(
      authorized,
      targets.map(({ productId }) => productId),
    );
    if (rows.length !== targets.length) throw conflict();
  }

  const job = await prisma.$transaction(async (tx) => {
    const lockKey = "mmarket-draft-job:" + JSON.stringify([scope.organizationId, scope.userId]);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    const previous = await tx.mMarketDraftJob.findFirst({
      where: { ...scopeWhere(scope), requestId: input.requestId },
    });
    if (previous) {
      if (digest !== previous.targetDigest) throw conflict();
      return previous;
    }
    if (
      await tx.mMarketDraftJob.findFirst({
        where: { ...scopeWhere(scope), status: { in: [...active] } },
        select: { id: true },
      })
    )
      throw conflict();
    return tx.mMarketDraftJob.create({
      data: {
        ...scopeWhere(scope),
        requestId: input.requestId,
        targetDigest: digest,
        items: {
          createMany: { data: input.targets.map((target, position) => ({ ...target, position })) },
        },
      },
    });
  });
  if (input.runImmediately !== false && isActive(job)) kick(job.id);
  return requireJob(scope, job.id);
}

async function lockJob(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "MMarketDraftJob" WHERE id = ${id} FOR UPDATE`;
  return tx.mMarketDraftJob.findUnique({ where: { id } });
}

export async function cancelDraftJob(scope: Scope, id: string) {
  // Keep cancellation available even if plan or AI consent changes.
  await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, id);
    if (!job || job.organizationId !== scope.organizationId || job.createdById !== scope.userId)
      throw denied();
    if (!isActive(job) || job.cancelRequestedAt) return;
    const now = new Date();
    await tx.mMarketDraftJobItem.updateMany({
      where: { jobId: id, status: "PENDING" },
      data: { status: "SKIPPED", completedAt: now },
    });
    const running = await tx.mMarketDraftJobItem.count({ where: { jobId: id, status: "RUNNING" } });
    await tx.mMarketDraftJob.update({
      where: { id },
      data: {
        cancelRequestedAt: now,
        ...(!running
          ? {
              status: "CANCELLED",
              completedAt: now,
              leaseToken: null,
              leaseExpiresAt: null,
            }
          : {}),
      },
    });
  });
  return requireJob(scope, id);
}

function classify(error: unknown): Issue {
  if (!(error instanceof AppError)) return "uncertain";
  switch (error.message) {
    case "aiConsentRequired":
      return "consent";
    case "billingUsageLimitReached":
    case "billingAiProviderBudgetReached":
      return "quota";
    case "billingAiProviderUnavailable":
    case "aiDescriptionNotConfigured":
    case "serviceUnavailable":
      return "unavailable";
    case "aiDescriptionGenerationFailed":
      return "recognition";
    case "billingUsageInProgress":
      return "busy";
    case "billingUsageAlreadyCompleted":
      return "uncertain";
  }
  switch (error.code) {
    case "FORBIDDEN":
    case "UNAUTHORIZED":
      return "access";
    case "TOO_MANY_REQUESTS":
      return "limit";
    case "CONFLICT":
    case "NOT_FOUND":
      return "changed";
    case "BAD_REQUEST":
      return "invalid";
    default:
      return "uncertain";
  }
}

const waitForUser = new Set<Issue>([
  "access",
  "consent",
  "quota",
  "unavailable",
  "limit",
  "uncertain",
]);

const claimable = () => ({
  OR: [
    { status: "QUEUED" as const },
    { status: "PROCESSING" as const, leaseExpiresAt: { lt: new Date() } },
  ],
});

async function claimJob(id?: string) {
  const job = await prisma.mMarketDraftJob.findFirst({
    where: { ...claimable(), ...(id ? { id } : {}) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
  });
  if (!job) return null;
  const token = randomUUID();
  const claimed = await prisma.mMarketDraftJob.updateMany({
    where: { id: job.id, ...claimable() },
    data: {
      status: "PROCESSING",
      leaseToken: token,
      leaseExpiresAt: new Date(Date.now() + LEASE_MS),
      startedAt: job.startedAt ?? new Date(),
    },
  });
  return claimed.count === 1 ? { job, token } : null;
}

async function recoverInterrupted(id: string, token: string) {
  await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, id);
    if (job?.leaseToken !== token) return;
    const interrupted = await tx.mMarketDraftJobItem.findMany({
      where: { jobId: id, status: "RUNNING" },
    });
    for (const item of interrupted) {
      const draft = await tx.mMarketDraft.findUnique({
        where: {
          productId_organizationId: {
            productId: item.productId,
            organizationId: job.organizationId,
          },
        },
        select: { revision: true, aiAt: true, updatedById: true },
      });
      const applied =
        !!draft?.aiAt &&
        !!job.startedAt &&
        draft.aiAt >= job.startedAt &&
        draft.revision === item.revision + 1 &&
        draft.updatedById === job.createdById;
      // A different actor may finish or manually replace the selected revision
      // while this worker is interrupted. Do not attribute that save to this job.
      const advanced = !!draft && draft.revision > item.revision;
      // A request may have been billed just before the process stopped. Never
      // automatically call the provider again for that revision.
      await tx.mMarketDraftJobItem.update({
        where: { jobId_productId: { jobId: id, productId: item.productId } },
        data: {
          status: applied ? "SUCCEEDED" : advanced ? "SKIPPED" : "FAILED",
          errorMessage: applied ? null : advanced ? "changed" : "uncertain",
          completedAt: new Date(),
        },
      });
      if (!applied && !advanced && !job.stopReason) {
        await tx.mMarketDraftJob.update({ where: { id }, data: { stopReason: "uncertain" } });
      }
    }
  });
}

async function takeItems(id: string, token: string) {
  return prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, id);
    if (job?.leaseToken !== token || job.cancelRequestedAt || job.stopReason) return [];
    const pending = await tx.mMarketDraftJobItem.findMany({
      where: { jobId: id, status: "PENDING" },
      orderBy: { position: "asc" },
      take: CONCURRENCY,
    });
    await tx.mMarketDraftJobItem.updateMany({
      where: {
        jobId: id,
        productId: { in: pending.map((item) => item.productId) },
        status: "PENDING",
      },
      data: { status: "RUNNING" },
    });
    await tx.mMarketDraftJob.update({
      where: { id },
      data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
    });
    return pending;
  });
}

async function settle(
  item: MMarketDraftJobItem,
  token: string,
  status: MMarketDraftJobItem["status"],
  errorMessage: Issue | null,
  stop = false,
) {
  await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, item.jobId);
    if (job?.leaseToken !== token) return;
    const result = await tx.mMarketDraftJobItem.updateMany({
      where: { jobId: item.jobId, productId: item.productId, status: "RUNNING" },
      data: { status, errorMessage, completedAt: new Date() },
    });
    if (result.count && stop && !job.stopReason) {
      await tx.mMarketDraftJob.update({
        where: { id: item.jobId },
        data: { stopReason: errorMessage },
      });
    }
  });
}

async function processItem(job: MMarketDraftJob, token: string, item: MMarketDraftJobItem) {
  const id = item.jobId;
  const current = await prisma.mMarketDraftJob.findUnique({ where: { id } });
  if (current?.leaseToken !== token) return;
  if (current.cancelRequestedAt || current.stopReason) {
    await settle(item, token, "SKIPPED", (current.stopReason as Issue | null) ?? null);
    return;
  }
  const identity = { organizationId: job.organizationId, userId: job.createdById };
  try {
    await withAiPrivacyIdentity(identity, async () => {
      await assertAiConsent();
      const authorized = await resolveCurrentMMarketDraftScope({ ...identity, storeIds: null });
      const rows = await listDrafts(authorized, [item.productId]).catch((error: unknown) => {
        if (error instanceof AppError && error.message === "forbidden") throw conflict();
        throw error;
      });
      const [row] = rows;
      if (!row || row.revision !== item.revision) throw conflict();
      if (
        !canFillDraft(row) &&
        !(
          row.canInspectPhoto &&
          item.position === 0 &&
          (await prisma.mMarketDraftJobItem.count({ where: { jobId: id } })) === 1
        )
      )
        throw conflict();
      // fillDraft repeats scope and revision checks, obtains its own AI lease,
      // reserves allowance, and commits only to the isolated marketplace listing.
      await fillDraft(authorized, { productId: item.productId, revision: item.revision });
    });
  } catch (error) {
    const issue = classify(error);
    await settle(
      item,
      token,
      issue === "changed" || issue === "busy" ? "SKIPPED" : "FAILED",
      issue,
      waitForUser.has(issue),
    );
    return;
  }
  await settle(item, token, "SUCCEEDED", null);
}

async function releaseJob(id: string, token: string) {
  await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, id);
    if (job?.leaseToken !== token) return;
    const now = new Date();
    if (job.cancelRequestedAt || job.stopReason) {
      await tx.mMarketDraftJobItem.updateMany({
        where: { jobId: id, status: "PENDING" },
        data: {
          status: "SKIPPED",
          completedAt: now,
          errorMessage: job.cancelRequestedAt ? null : job.stopReason,
        },
      });
    }
    const remaining = await tx.mMarketDraftJobItem.count({
      where: { jobId: id, status: { in: ["RUNNING", "PENDING"] } },
    });
    const running = await tx.mMarketDraftJobItem.count({ where: { jobId: id, status: "RUNNING" } });
    // If an unexpected database failure prevented settlement, leave the lease
    // intact for recovery instead of making the batch immediately claimable.
    if (running) return;
    const status = remaining
      ? "QUEUED"
      : job.cancelRequestedAt
        ? "CANCELLED"
        : job.stopReason
          ? "FAILED"
          : "COMPLETED";
    await tx.mMarketDraftJob.update({
      where: { id },
      data: { status, leaseToken: null, leaseExpiresAt: null, completedAt: remaining ? null : now },
    });
  });
}

export async function runMMarketDraftJob(payload?: JobPayload): Promise<JobResult> {
  const id =
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    "jobId" in payload &&
    typeof payload.jobId === "string"
      ? payload.jobId
      : undefined;
  const claimed = await claimJob(id);
  if (!claimed)
    return { job: MMARKET_DRAFT_JOB_NAME, status: "skipped", details: { reason: "empty" } };
  const { job, token } = claimed;
  const deadline = Date.now() + EXECUTION_MS;
  try {
    await recoverInterrupted(job.id, token);
    while (Date.now() < deadline) {
      const items = await takeItems(job.id, token);
      if (!items.length) break;
      // Wait for every in-flight item before releasing the batch lease.
      const settled = await Promise.allSettled(items.map((item) => processItem(job, token, item)));
      if (settled.some((result) => result.status === "rejected")) break;
      // Isolated unreadable photos must not halt unrelated items later in a
      // large catalogue. Stop only after consecutive recognition failures,
      // using persisted order so the same rule holds through worker recovery.
      const recentRecognitions = await prisma.mMarketDraftJobItem.findMany({
        where: {
          jobId: job.id,
          OR: [{ status: "SUCCEEDED" }, { status: "FAILED", errorMessage: "recognition" }],
        },
        orderBy: { position: "desc" },
        select: { status: true },
        take: 3,
      });
      if (
        recentRecognitions.length === 3 &&
        recentRecognitions.every((result) => result.status === "FAILED")
      ) {
        await prisma.mMarketDraftJob.updateMany({
          where: { id: job.id, leaseToken: token, stopReason: null },
          data: { stopReason: "recognition" },
        });
      }
    }
  } finally {
    await releaseJob(job.id, token);
  }
  return { job: MMARKET_DRAFT_JOB_NAME, status: "ok" };
}
