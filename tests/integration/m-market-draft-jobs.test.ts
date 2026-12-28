import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as AiProvider from "@/server/services/aiProvider";
import type * as ProductAiImages from "@/server/services/productAiImages";
import { AI_PRIVACY_CONSENT_VERSION } from "@/lib/aiPrivacy";
import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { createDrafts, readDraft } from "@/server/services/mMarketDrafts";
import {
  cancelDraftJob,
  readDraftJob,
  runMMarketDraftJob,
  startDraftJob,
} from "@/server/services/mMarketDraftJobs";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const provider = vi.hoisted(() => vi.fn());
const config = vi.hoisted(() => vi.fn());
vi.mock("@/server/services/aiProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof AiProvider>()),
  resolveTextAiConfig: config,
  fetchAiResponse: provider,
}));
vi.mock("@/server/services/productAiImages", async (importOriginal) => ({
  ...(await importOriginal<typeof ProductAiImages>()),
  prepareProductLabelViews: async (url: string) => [
    "data:image/jpeg;base64," + Buffer.from(url).toString("base64"),
  ],
}));

const modelResponse = () =>
  Response.json({
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: JSON.stringify({
              category: "Отвёртки",
              type: "Отвёртка",
              description:
                "Ручной инструмент с пластиковой рукояткой для установки крепёжных элементов.",
              model: "A-16",
              color: "Синий",
              manufacturer: "",
              label: "A-16",
              brand: "",
              makerSource: "",
              overlay: "none",
              rating: "",
            }),
          },
        ],
      },
    ],
  });

async function setup(count = 1) {
  const { org, adminUser, managerUser, store, product } = await seedBase({ plan: "ENTERPRISE" });
  const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
  await prisma.user.update({
    where: { id: adminUser.id },
    data: {
      aiConsentVersion: AI_PRIVACY_CONSENT_VERSION,
      aiConsentGrantedAt: new Date(),
      aiConsentRevokedAt: null,
    },
  });
  await prisma.mMarketBranchMapping.create({
    data: { orgId: org.id, storeId: store.id, mmarketBranchId: "101" },
  });
  await prisma.product.update({
    where: { id: product.id },
    data: {
      name: "Отвёртка A-16",
      photoUrl: "https://example.invalid/identity.jpg",
      category: null,
      description: null,
    },
  });
  const additional = Array.from({ length: count - 1 }, (_, i) => ({
    id: randomUUID(),
    organizationId: org.id,
    sku: "TEST-BATCH-" + i,
    unit: product.unit,
    baseUnitId: product.baseUnitId,
    name: "Отвёртка A-16",
    photoUrl: "https://example.invalid/identity-" + i + ".jpg",
  }));
  await prisma.product.createMany({ data: additional });
  await prisma.storeProduct.createMany({
    data: additional.map((row) => ({
      organizationId: org.id,
      storeId: store.id,
      productId: row.id,
      isActive: true,
    })),
  });
  const targets = [product, ...additional].map((row) => ({ productId: row.id, revision: 1 }));
  for (let i = 0; i < targets.length; i += 150) {
    await createDrafts(
      scope,
      targets.slice(i, i + 150).map((target) => target.productId),
    );
  }
  const request = {
    targets,
    allowProvider: true as const,
    requestId: randomUUID(),
    runImmediately: false,
  };
  return { org, scope, managerUser, store, targets, request };
}

const sourceSnapshot = () =>
  Promise.all([
    prisma.product.findMany({ orderBy: { id: "asc" } }),
    prisma.storeProduct.findMany({ orderBy: { productId: "asc" } }),
    prisma.inventorySnapshot.findMany(),
    prisma.storePrice.findMany(),
    prisma.mMarketIncludedProduct.findMany(),
    prisma.mMarketExportJob.findMany(),
  ]);

const describeDb = shouldRunDbTests ? describe : describe.skip;
describeDb("MMarket durable draft AI batch", () => {
  beforeEach(async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    await resetDatabase();
    provider.mockReset().mockImplementation(async () => modelResponse());
    config.mockReset().mockReturnValue({ provider: "openai", model: "offline-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("No network in draft job tests");
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does not queue a batch when the AI provider is unconfigured", async () => {
    const { scope, request } = await setup();
    config.mockReturnValue(null);
    await expect(startDraftJob(scope, request)).rejects.toThrow("aiDescriptionNotConfigured");
    expect(await readDraftJob(scope)).toBeNull();
    expect(provider).not.toHaveBeenCalled();
  });

  it("persists 1378 selected revisions, deduplicates the request and cancels without provider calls", async () => {
    const { scope, request } = await setup(1378);
    const before = await sourceSnapshot();
    const started = await startDraftJob(scope, request);
    expect(started).toMatchObject({ status: "QUEUED", totalCount: 1378, processedCount: 0 });
    expect((await startDraftJob(scope, request))?.id).toBe(started?.id);
    await expect(startDraftJob(scope, { ...request, requestId: randomUUID() })).rejects.toThrow(
      "conflict",
    );
    await expect(
      startDraftJob(scope, { ...request, targets: request.targets.slice(1) }),
    ).rejects.toThrow("conflict");
    const cancelled = await cancelDraftJob(scope, started!.id);
    expect(cancelled).toMatchObject({
      status: "CANCELLED",
      processedCount: 1378,
      skippedCount: 1378,
    });
    await runMMarketDraftJob({ jobId: started!.id });
    expect(provider).not.toHaveBeenCalled();
    expect(await sourceSnapshot()).toEqual(before);
  }, 30000);

  it("processes the selected revision once, isolates changes, and skips a changed listing", async () => {
    const { scope, request, targets } = await setup(2);
    await prisma.mMarketDraft.updateMany({
      where: { organizationId: scope.organizationId, productId: targets[1].productId },
      data: { revision: { increment: 1 }, color: "Зелёный" },
    });
    const before = await sourceSnapshot();
    const started = await startDraftJob(scope, request);
    await Promise.all([
      runMMarketDraftJob({ jobId: started!.id }),
      runMMarketDraftJob({ jobId: started!.id }),
    ]);
    expect(await readDraftJob(scope)).toMatchObject({
      status: "COMPLETED",
      successCount: 1,
      skippedCount: 1,
      failedCount: 0,
      failures: [{ productId: targets[1].productId, errorMessage: "changed", status: "SKIPPED" }],
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await readDraft(scope, targets[0].productId)).revision).toBe(2);
    expect((await readDraft(scope, targets[1].productId)).content.color).toBe("Зелёный");
    expect(await sourceSnapshot()).toEqual(before);
  });

  it("does not charge or overwrite the same selected revision twice across two operators", async () => {
    const { scope, managerUser, store, request, targets } = await setup();
    await prisma.user.update({
      where: { id: managerUser.id },
      data: {
        aiConsentVersion: AI_PRIVACY_CONSENT_VERSION,
        aiConsentGrantedAt: new Date(),
        aiConsentRevokedAt: null,
      },
    });
    const managerScope = { ...scope, userId: managerUser.id, storeIds: [store.id] };
    const before = await sourceSnapshot();
    const [ownerJob, managerJob] = await Promise.all([
      startDraftJob(scope, request),
      startDraftJob(managerScope, { ...request, requestId: randomUUID() }),
    ]);
    await Promise.all([
      runMMarketDraftJob({ jobId: ownerJob.id }),
      runMMarketDraftJob({ jobId: managerJob.id }),
    ]);
    const jobs = await Promise.all([readDraftJob(scope), readDraftJob(managerScope)]);
    expect(jobs.every((job) => job?.status === "COMPLETED")).toBe(true);
    expect(jobs.reduce((sum, job) => sum + job!.successCount, 0)).toBe(1);
    expect(jobs.reduce((sum, job) => sum + job!.skippedCount, 0)).toBe(1);
    expect(provider).toHaveBeenCalledOnce();
    expect((await readDraft(scope, targets[0].productId)).revision).toBe(2);
    expect(await sourceSnapshot()).toEqual(before);
  });

  it("keeps batch status private and refuses provider calls after consent is revoked", async () => {
    const { scope, managerUser, store, request } = await setup(2);
    const started = await startDraftJob(scope, request);
    const manager = { ...scope, userId: managerUser.id, storeIds: [store.id] };
    expect(await readDraftJob(manager)).toBeNull();
    await expect(cancelDraftJob(manager, started!.id)).rejects.toThrow("forbidden");
    await prisma.user.update({
      where: { id: scope.userId },
      data: { aiConsentRevokedAt: new Date(Date.now() + 1) },
    });
    await runMMarketDraftJob({ jobId: started!.id });
    expect(await readDraftJob(scope)).toMatchObject({
      status: "FAILED",
      processedCount: 2,
      errorMessage: "consent",
    });
    expect(provider).not.toHaveBeenCalled();
  });

  it("honors a newly revoked manager product permission in the queued job", async () => {
    const {scope,managerUser,store,request}=await setup(2);
    await prisma.user.update({where:{id:managerUser.id},data:{
      aiConsentVersion:AI_PRIVACY_CONSENT_VERSION,aiConsentGrantedAt:new Date(),
    }});
    const manager={...scope,userId:managerUser.id,storeIds:[store.id]};
    const job=await startDraftJob(manager,request);
    await prisma.organizationRolePermission.create({data:{
      organizationId:scope.organizationId,role:"MANAGER",permission:"manageProducts",allowed:false,
    }});
    await runMMarketDraftJob({jobId:job.id});
    expect(await readDraftJob(manager)).toMatchObject({status:"FAILED",errorMessage:"access",processedCount:2});
    expect(provider).not.toHaveBeenCalled();
  });

  it("stops the batch when the provider budget has been exhausted", async () => {
    const { scope, request } = await setup(8);
    provider.mockRejectedValue(new AppError("billingAiProviderBudgetReached", "CONFLICT", 409));
    const started = await startDraftJob(scope, request);
    await runMMarketDraftJob({ jobId: started.id });
    expect(await readDraftJob(scope)).toMatchObject({
      status: "FAILED",
      processedCount: 8,
      errorMessage: "quota",
    });
    expect(provider.mock.calls.length).toBeGreaterThan(0);
    expect(provider.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("continues after scattered recognition failures", async () => {
    const { scope, request } = await setup(13);
    const missing = ["identity.jpg", "identity-3.jpg", "identity-7.jpg"].map((file) =>
      Buffer.from("https://example.invalid/" + file).toString("base64"),
    );
    provider.mockImplementation(async (_config, body) =>
      missing.some((base64) => JSON.stringify(body).includes(base64))
        ? Response.json({}, { status: 503 })
        : modelResponse(),
    );
    const job = await startDraftJob(scope, request);
    await runMMarketDraftJob({ jobId: job.id });
    expect(await readDraftJob(scope)).toMatchObject({
      status: "COMPLETED",
      processedCount: 13,
      failedCount: 3,
      successCount: 10,
    });
    expect(provider).toHaveBeenCalledTimes(13);
  });

  it("leaves unstarted items available for retry after consecutive recognition failures", async () => {
    const { scope, request } = await setup(8);
    provider.mockImplementation(async () => Response.json({}, { status: 503 }));
    const job = await startDraftJob(scope, request);
    await runMMarketDraftJob({ jobId: job.id });
    expect(await readDraftJob(scope)).toMatchObject({
      status: "FAILED",
      errorMessage: "recognition",
      failedCount: 4,
      skippedCount: 4,
    });
    expect(provider).toHaveBeenCalledTimes(4);
  });

  it("cancels pending items while preserving the outcome of in-flight requests", async () => {
    const { scope, request } = await setup(5);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.mockImplementation(async () => {
      await gate;
      return modelResponse();
    });
    const started = await startDraftJob(scope, request);
    const running = runMMarketDraftJob({ jobId: started!.id });
    try {
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(4), { timeout: 8000 });
      expect(await cancelDraftJob(scope, started!.id)).toMatchObject({
        status: "PROCESSING",
        cancellationRequested: true,
        skippedCount: 1,
      });
    } finally {
      release();
      await running;
    }
    expect(await readDraftJob(scope)).toMatchObject({
      status: "CANCELLED",
      successCount: 4,
      skippedCount: 1,
      processedCount: 5,
    });
    expect(provider).toHaveBeenCalledTimes(4);
  }, 15000);

  it("recovers an interrupted job without repeating a possibly paid request", async () => {
    const { scope, request, targets } = await setup(2);
    const started = await startDraftJob(scope, request);
    await prisma.mMarketDraftJob.update({
      where: { id: started!.id },
      data: { status: "PROCESSING", leaseToken: randomUUID(), leaseExpiresAt: new Date(0) },
    });
    await prisma.mMarketDraftJobItem.update({
      where: { jobId_productId: { jobId: started!.id, productId: targets[0].productId } },
      data: { status: "RUNNING" },
    });
    await runMMarketDraftJob({ jobId: started!.id });
    expect(await readDraftJob(scope)).toMatchObject({
      status: "FAILED",
      errorMessage: "uncertain",
      processedCount: 2,
      failedCount: 1,
      skippedCount: 1,
    });
    expect(provider).not.toHaveBeenCalled();
  });

  it("recovers an interrupted selection already completed by another operator without claiming that success", async () => {
    const { scope, managerUser, request, targets } = await setup(2);
    const job = await startDraftJob(scope, request);
    await prisma.mMarketDraftJob.update({
      where: { id: job.id },
      data: {
        status: "PROCESSING",
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(0),
        startedAt: new Date(0),
      },
    });
    await prisma.mMarketDraftJobItem.update({
      where: { jobId_productId: { jobId: job.id, productId: targets[0].productId } },
      data: { status: "RUNNING" },
    });
    await prisma.mMarketDraft.updateMany({
      where: { organizationId: scope.organizationId, productId: targets[0].productId },
      data: { revision: 2, aiAt: new Date(), updatedById: managerUser.id, color: "Зелёный" },
    });
    await runMMarketDraftJob({ jobId: job.id });
    expect(await readDraftJob(scope)).toMatchObject({
      status: "COMPLETED",
      processedCount: 2,
      successCount: 1,
      skippedCount: 1,
      failedCount: 0,
      failures: [{ productId: targets[0].productId, errorMessage: "changed" }],
    });
    expect(provider).toHaveBeenCalledOnce();
    expect((await readDraft(scope, targets[0].productId)).content.color).toBe("Зелёный");
  });
});
