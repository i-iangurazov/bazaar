import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { isProductionRuntime } from "@/server/config/runtime";
import { prisma } from "@/server/db/prisma";
import { getLogger } from "@/server/logging";
import { getRedisPublisher } from "@/server/redis";
import {
  jobDurationMs,
  jobsCompletedTotal,
  incrementCounter,
  incrementGauge,
  decrementGauge,
  jobsFailedTotal,
  jobsInflight,
  jobsSkippedTotal,
  jobsRetriedTotal,
  observeHistogram,
  redisOperationDurationMs,
  redisOperationsTotal,
} from "@/server/metrics/metrics";
import {
  EMAIL_CAMPAIGN_RECONCILE_JOB_NAME,
  EMAIL_CAMPAIGN_SEND_JOB_NAME,
  runEmailCampaignReconcileJob,
  runEmailCampaignSendJob,
} from "@/server/jobs/emailMarketing";
import {
  CUSTOMER_ORDER_FOLLOW_UP_JOB_NAME,
  runCustomerOrderFollowUpJob,
} from "@/server/jobs/customerOrderFollowUps";
import {
  ORDER_CONFIRMATION_EMAIL_JOB_NAME,
  runOrderConfirmationEmailJob,
} from "@/server/jobs/orderConfirmationEmails";

type InMemoryLock = {
  ownerToken: string;
  expiresAt: number;
};

type LockHandle = {
  name: string;
  ownerToken: string;
  ttlMs: number;
};

const lockStore = new Map<string, InMemoryLock>();

const buildLockKey = (name: string) => `job-lock:${name}`;

const compareAndDeleteScript = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

const compareAndPexpireScript = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
return 0
`;

const recordRedisOperationMetric = (
  operation: "lock_set" | "lock_renew" | "lock_release",
  status: "ok" | "error",
  startedAt: number,
) => {
  incrementCounter(redisOperationsTotal, { operation, status });
  observeHistogram(redisOperationDurationMs, { operation }, Date.now() - startedAt);
};

const acquireLock = async (name: string, ttlMs: number): Promise<LockHandle | null> => {
  const logger = getLogger();
  const now = Date.now();
  const redis = getRedisPublisher();
  const ownerToken = randomUUID();

  if (redis) {
    const lockKey = buildLockKey(name);
    const startedAt = Date.now();
    try {
      const result = await redis.set(lockKey, ownerToken, "PX", ttlMs, "NX");
      recordRedisOperationMetric("lock_set", "ok", startedAt);
      if (result === "OK") {
        return { name, ownerToken, ttlMs };
      }
      return null;
    } catch (error) {
      recordRedisOperationMetric("lock_set", "error", startedAt);
      if (isProductionRuntime()) {
        throw error;
      }
      logger.warn({ job: name, error }, "redis lock unavailable; falling back to in-memory lock");
    }
  }

  if (isProductionRuntime()) {
    throw new Error("redisLockUnavailable");
  }

  const existing = lockStore.get(name);
  if (existing && existing.expiresAt > now) {
    return null;
  }
  lockStore.set(name, { ownerToken, expiresAt: now + ttlMs });
  return { name, ownerToken, ttlMs };
};

const renewLock = async (lock: LockHandle) => {
  const redis = getRedisPublisher();
  const logger = getLogger();
  if (redis) {
    const startedAt = Date.now();
    try {
      const result = await redis.eval(
        compareAndPexpireScript,
        1,
        buildLockKey(lock.name),
        lock.ownerToken,
        String(lock.ttlMs),
      );
      recordRedisOperationMetric("lock_renew", "ok", startedAt);
      return result === 1;
    } catch (error) {
      recordRedisOperationMetric("lock_renew", "error", startedAt);
      if (isProductionRuntime()) {
        throw error;
      }
      logger.warn(
        { job: lock.name, error },
        "redis lock renew unavailable; renewing in-memory lock only",
      );
    }
  }
  if (isProductionRuntime() && !redis) {
    throw new Error("redisLockUnavailable");
  }
  const current = lockStore.get(lock.name);
  if (!current || current.ownerToken !== lock.ownerToken || current.expiresAt <= Date.now()) {
    return false;
  }
  lockStore.set(lock.name, {
    ownerToken: lock.ownerToken,
    expiresAt: Date.now() + lock.ttlMs,
  });
  return true;
};

const releaseLock = async (lock: LockHandle) => {
  const redis = getRedisPublisher();
  const logger = getLogger();
  if (redis) {
    const startedAt = Date.now();
    try {
      await redis.eval(compareAndDeleteScript, 1, buildLockKey(lock.name), lock.ownerToken);
      recordRedisOperationMetric("lock_release", "ok", startedAt);
    } catch (error) {
      recordRedisOperationMetric("lock_release", "error", startedAt);
      if (isProductionRuntime()) {
        throw error;
      }
      logger.warn(
        { job: lock.name, error },
        "redis unlock unavailable; releasing in-memory lock only",
      );
    }
  }
  if (isProductionRuntime() && !redis) {
    throw new Error("redisLockUnavailable");
  }
  const current = lockStore.get(lock.name);
  if (current?.ownerToken === lock.ownerToken) {
    lockStore.delete(lock.name);
  }
};

export type JobResult = {
  job: string;
  status: "ok" | "skipped";
  details?: Record<string, unknown>;
};

export type JobPayload = Prisma.InputJsonValue | null | undefined;

export type JobDefinition = {
  handler: (payload?: JobPayload) => Promise<JobResult>;
  maxAttempts?: number;
  baseDelayMs?: number;
  lockScope?: (payload: JobPayload) => string | undefined;
};

const cleanupIdempotencyKeys = async (): Promise<JobResult> => {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const result = await prisma.idempotencyKey.deleteMany({
    where: {
      createdAt: { lt: cutoff },
      // These are durable receiving decisions, not an expiring response cache.
      // Losing POSTED or CANCELED would let a pending browser retry become a new attempt.
      route: { not: "inventory.stockReceivingReviewed" },
    },
  });
  return {
    job: "cleanup-idempotency-keys",
    status: "ok",
    details: { deleted: result.count },
  };
};

const imageTaskScope = (payload: JobPayload) =>
  payload &&
  typeof payload === "object" &&
  !Array.isArray(payload) &&
  "jobId" in payload &&
  typeof payload.jobId === "string" &&
  /^[a-zA-Z0-9_-]{1,80}$/.test(payload.jobId)
    ? payload.jobId
    : undefined;
const jobs: Record<string, JobDefinition> = {
  "account-asset-erasure": {
    handler: async () => (await import("@/server/services/accountErasureAssets")).eraseAccountAssets(),
    maxAttempts: 1,
  },
  "subscription-payment-notifications": {
    handler: async () => {
      const { processSubscriptionPaymentNotifications } =
        await import("@/server/billing/paymentNotifications");
      return processSubscriptionPaymentNotifications();
    },
    maxAttempts: 1,
  },
  "subscription-reminders": {
    handler: async () => {
      const { processSubscriptionReminders } = await import("@/server/billing/reminders");
      return processSubscriptionReminders();
    },
    maxAttempts: 1,
  },
  "subscription-payment-reconcile": {
    handler: async () => {
      const { reconcileSubscriptionPayments } =
        await import("@/server/billing/subscriptionPayments");
      return reconcileSubscriptionPayments();
    },
  },
  "apple-billing-reconcile": {
    handler: async () => {
      const { reconcileAppleBilling } = await import("@/server/billing/appleLifecycle");
      const details = await reconcileAppleBilling();
      const failed = details.apiUnavailable || details.retryCount > 0;
      return {
        job: "apple-billing-reconcile",
        status: failed ? "skipped" : "ok",
        details: failed ? { ...details, reason: "failed" } : details,
      };
    },
    maxAttempts: 1,
  },
  "whatsapp-payment-reconcile": {
    handler: async () => {
      const { reconcileWhatsAppPayments } = await import("@/server/whatsapp/payments");
      return reconcileWhatsAppPayments();
    },
    maxAttempts: 1,
  },
  "cleanup-idempotency-keys": {
    handler: cleanupIdempotencyKeys,
    maxAttempts: 3,
    baseDelayMs: 1000,
  },
  [EMAIL_CAMPAIGN_SEND_JOB_NAME]: {
    handler: runEmailCampaignSendJob,
    maxAttempts: 3,
    baseDelayMs: 1000,
  },
  [EMAIL_CAMPAIGN_RECONCILE_JOB_NAME]: {
    handler: runEmailCampaignReconcileJob,
    maxAttempts: 3,
    baseDelayMs: 5_000,
  },
  [CUSTOMER_ORDER_FOLLOW_UP_JOB_NAME]: {
    handler: runCustomerOrderFollowUpJob,
    maxAttempts: 3,
    baseDelayMs: 1000,
  },
  [ORDER_CONFIRMATION_EMAIL_JOB_NAME]: {
    handler: runOrderConfirmationEmailJob,
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "mmarket-draft-ai": {
    lockScope: imageTaskScope,
    handler: async (payload) => {
      const { runMMarketDraftJob } = await import("@/server/services/mMarketDraftJobs");
      return runMMarketDraftJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "mmarket-catalog-projection": {
    handler: async (payload) => {
      const { runMMarketCatalogProjectionJob } =
        await import("@/server/services/mMarketCatalogProjectionJobs");
      return runMMarketCatalogProjectionJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "mmarket-catalog-local": {
    handler: async (payload) => {
      const { runCatalogLocalJob } = await import("@/server/services/mMarketCatalogLocalJobs");
      return runCatalogLocalJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "mmarket-catalog-projection-cleanup": {
    handler: async () => {
      const { cleanupMMarketCatalogProjectionJob } =
        await import("@/server/services/mMarketCatalogProjectionJobs");
      return cleanupMMarketCatalogProjectionJob();
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "mmarket-export": {
    handler: async (payload) => {
      const { runMMarketExportJob } = await import("@/server/services/mMarket");
      return runMMarketExportJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "bakai-store-export": {
    handler: async (payload) => {
      const { runBakaiStoreExportJob } = await import("@/server/services/bakaiStore");
      return runBakaiStoreExportJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "bakai-store-api-sync": {
    handler: async (payload) => {
      const { runBakaiStoreApiSyncJob } = await import("@/server/services/bakaiStore");
      return runBakaiStoreApiSyncJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "o-market-export": {
    handler: async (payload) => {
      const { runOMarketExportJob } = await import("@/server/services/oMarket");
      return runOMarketExportJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
  "product-description-generation": {
    lockScope: imageTaskScope,
    handler: async (payload) => {
      const { runProductDescriptionGenerationJob } =
        await import("@/server/services/productDescriptionGenerationJobs");
      return runProductDescriptionGenerationJob(payload);
    },
  },
  "product-image-studio-process": {
    // Each image has its own durable lease. A global lock previously skipped
    // dispatch of a second image until a later recovery/cron run.
    lockScope: imageTaskScope,
    handler: async (payload) => {
      const { runProductImageStudioJob } = await import("@/server/services/productImageStudio");
      return runProductImageStudioJob(payload);
    },
    maxAttempts: 1,
    baseDelayMs: 1,
  },
};

export const registerJob = (name: string, definition: JobDefinition) => {
  jobs[name] = definition;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const executeJob = async (
  name: string,
  payload?: JobPayload,
): Promise<{ result: JobResult | null; attempts: number; error?: unknown }> => {
  const logger = getLogger();
  const definition = jobs[name];
  if (!definition) {
    return {
      result: { job: name, status: "skipped", details: { reason: "unknown" } },
      attempts: 0,
    };
  }

  const maxAttempts = definition.maxAttempts ?? 3;
  const baseDelayMs = definition.baseDelayMs ?? 1000;

  let attempts = 0;
  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      if (attempts > 1) {
        incrementCounter(jobsRetriedTotal, { job: name });
      }
      const result = await definition.handler(payload);
      logger.info({ job: name, attempts }, "job completed");
      return { result, attempts };
    } catch (error) {
      logger.warn({ job: name, attempts, error }, "job attempt failed");
      if (attempts >= maxAttempts) {
        return { result: null, attempts, error };
      }
      const delay = baseDelayMs * Math.pow(2, attempts - 1);
      await sleep(delay);
    }
  }

  return { result: null, attempts, error: new Error("jobFailed") };
};

const startLockRenewal = (name: string, lock: LockHandle) => {
  const logger = getLogger();
  const renewEveryMs = Math.max(5_000, Math.floor(lock.ttlMs / 3));
  const timer = setInterval(() => {
    void renewLock(lock)
      .then((renewed) => {
        if (!renewed)
          logger.warn({ job: name }, "job lock ownership lost; outcome may require reconciliation");
      })
      .catch((error) => {
        logger.warn({ job: name, error }, "job lock renew failed");
      });
  }, renewEveryMs);
  timer.unref?.();
  return timer;
};

/** Shares the normal runner's owner-checked lock with recovery control actions. */
const jobLockName = (name: string, payload?: JobPayload) => {
  const scope = jobs[name]?.lockScope?.(payload);
  return scope ? `${name}:${scope}` : name;
};
export const withJobLock = async <T>(
  name: string,
  action: () => Promise<T>,
  payload?: JobPayload,
) => {
  const lock = await acquireLock(jobLockName(name, payload), 5 * 60 * 1000);
  if (!lock) return { acquired: false as const };
  const timer = startLockRenewal(name, lock);
  try {
    return { acquired: true as const, value: await action() };
  } finally {
    clearInterval(timer);
    await releaseLock(lock);
  }
};

export const runJob = async (name: string, payload?: JobPayload): Promise<JobResult> => {
  const logger = getLogger();
  const job = jobs[name];
  if (!job) {
    incrementCounter(jobsSkippedTotal, { job: name, reason: "unknown" });
    return { job: name, status: "skipped", details: { reason: "unknown" } };
  }

  const lock = await acquireLock(jobLockName(name, payload), 5 * 60 * 1000);
  if (!lock) {
    incrementCounter(jobsSkippedTotal, { job: name, reason: "locked" });
    return { job: name, status: "skipped", details: { reason: "locked" } };
  }
  const startedAt = Date.now();
  const lockRenewTimer = startLockRenewal(name, lock);

  try {
    incrementGauge(jobsInflight, undefined, 1);
    const { result, attempts, error } = await executeJob(name, payload);
    if (result) {
      incrementCounter(jobsCompletedTotal, { job: name, status: result.status });
      return result;
    }

    incrementCounter(jobsFailedTotal, { job: name });
    incrementCounter(jobsSkippedTotal, { job: name, reason: "failed" });
    const errorMessage = error instanceof Error ? error.message : "jobFailed";
    const organizationId =
      payload && typeof payload === "object" && "organizationId" in payload
        ? String((payload as Record<string, unknown>).organizationId ?? "")
        : null;

    await prisma.deadLetterJob.create({
      data: {
        organizationId: organizationId || undefined,
        jobName: name,
        payload: payload ?? undefined,
        attempts,
        lastError: errorMessage,
        lastErrorAt: new Date(),
      },
    });
    logger.error({ job: name, attempts, error }, "job failed; dead letter created");
    return { job: name, status: "skipped", details: { reason: "failed" } };
  } finally {
    clearInterval(lockRenewTimer);
    decrementGauge(jobsInflight, undefined, 1);
    observeHistogram(jobDurationMs, { job: name }, Date.now() - startedAt);
    await releaseLock(lock);
  }
};

export const listJobs = () => Object.keys(jobs);

export const retryJob = async (
  jobName: string,
  payload?: JobPayload,
  beforeExecute?: () => Promise<void>,
) => {
  if (!jobs[jobName]) {
    return {
      result: { job: jobName, status: "skipped" as const, details: { reason: "unknown" } },
      attempts: 0,
      error: null,
    };
  }
  const locked = await withJobLock(
    jobName,
    async () => {
      // Durable ownership may change between a database claim and lock acquisition.
      // Validate it only after owning the same lock used by manual resolution.
      await beforeExecute?.();
      const { result, attempts, error } = await executeJob(jobName, payload);
      return { result, attempts, error: result ? null : error };
    },
    payload,
  );
  if (!locked.acquired) {
    return {
      result: { job: jobName, status: "skipped" as const, details: { reason: "locked" } },
      attempts: 0,
      error: null,
    };
  }
  return locked.value;
};

export const registerJobForTests = (name: string, handler: JobDefinition["handler"]) => {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  jobs[name] = {
    lockScope: jobs[name]?.lockScope,
    handler,
    maxAttempts: 2,
    baseDelayMs: 1,
  };
};
