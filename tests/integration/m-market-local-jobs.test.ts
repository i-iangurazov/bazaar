import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import { createDrafts } from "@/server/services/mMarketDrafts";
import { readCatalogProjectionSelection } from "@/server/services/mMarketCatalogProjection";
import {
  readCatalogProjectionStatus,
  runMMarketCatalogProjectionJob,
  startCatalogProjection,
} from "@/server/services/mMarketCatalogProjectionJobs";
import {
  cancelCatalogLocalJob,
  cleanupCatalogLocalJobs,
  localStartSchema,
  readCatalogLocalFailures,
  readCatalogLocalJob,
  retryCatalogLocalJob,
  runCatalogLocalJob,
  startCatalogLocalJob,
} from "@/server/services/mMarketCatalogLocalJobs";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const setup = async (n = 0) => {
  const { org, store, adminUser, managerUser, product } = await seedBase({ plan: "ENTERPRISE" });
  await prisma.mMarketBranchMapping.create({
    data: { orgId: org.id, storeId: store.id, mmarketBranchId: "101" },
  });
  const second = await prisma.product.create({
    data: {
      organizationId: org.id,
      sku: "LOCAL-2",
      name: "Переход сварной 120/80",
      unit: product.unit,
      baseUnitId: product.baseUnitId,
      storeProducts: {
        create: { organizationId: org.id, storeId: store.id, isActive: true },
      },
    },
  });
  if (n) {
    const extra = Array.from({ length: n }, (_, i) => ({
      id: randomUUID(),
      organizationId: org.id,
      sku: "M-" + i,
      name: "Переход сварной 120/80",
      unit: product.unit,
      baseUnitId: product.baseUnitId,
    }));
    await prisma.product.createMany({ data: extra });
    await prisma.storeProduct.createMany({
      data: extra.map((x) => ({ organizationId: org.id, productId: x.id, storeId: store.id })),
    });
  }
  const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
  const projection = await startCatalogProjection(scope, { runImmediately: false });
  const snapshotId = projection.active!.id;
  await runMMarketCatalogProjectionJob({ jobId: snapshotId });
  const { scope: selection } = await readCatalogProjectionSelection(
    scope,
    snapshotId,
    { status: "all" },
    "prepare",
  );
  expect(selection?.count).toBe(2 + n);
  const input = localStartSchema.parse({
    requestId: randomUUID(),
    snapshotId,
    action: "prepare",
    selection: {
      selectionId: selection!.selectionId,
      snapshotId,
      projection: true,
      count: selection!.count,
      filter: selection!.filters,
    },
  });
  return { scope, managerUser, product, second, input };
};

const source = () =>
  Promise.all([
    prisma.product.findMany({ orderBy: { id: "asc" } }),
    prisma.storeProduct.findMany({ orderBy: { id: "asc" } }),
    prisma.storePrice.findMany({ orderBy: { id: "asc" } }),
    prisma.inventorySnapshot.findMany({ orderBy: { id: "asc" } }),
    prisma.mMarketIncludedProduct.findMany(),
    prisma.mMarketExportJob.findMany(),
  ]);

const describeDb = shouldRunDbTests ? describe : describe.skip;
describeDb("MMarket durable local preparation", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw Error("No external calls");
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  it("freezes targets once, rejects overlapping work, isolates stale revisions, preserves source and resumes an expired lease", async () => {
    const { scope, input, product, second, managerUser } = await setup();
    const before = await source();
    const [job, repeated] = await Promise.all([
      startCatalogLocalJob(scope, input, false),
      startCatalogLocalJob(scope, input, false),
    ]);
    expect(job.id).toBe(repeated.id);
    expect(job.totalCount).toBe(2);
    await expect(
      startCatalogLocalJob(scope, { ...input, requestId: randomUUID() }, false),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      startCatalogLocalJob(scope, { ...input, action: "create" }, false),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      cancelCatalogLocalJob({ ...scope, userId: managerUser.id }, job.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await createDrafts(scope, [product.id]);
    const original = await prisma.mMarketDraft.findFirstOrThrow({
      where: { productId: product.id },
    });
    await prisma.mMarketCatalogLocalJob.update({
      where: { id: job.id },
      data: { status: "PROCESSING", leaseToken: randomUUID(), leaseExpiresAt: new Date(0) },
    });
    await Promise.all([
      runCatalogLocalJob({ jobId: job.id }),
      runCatalogLocalJob({ jobId: job.id }),
    ]);
    expect(await readCatalogLocalJob(scope)).toMatchObject({
      status: "SUCCEEDED",
      processedCount: 2,
      successCount: 1,
      failedCount: 1,
      createdCount: 1,
    });
    expect(
      await readCatalogLocalFailures(scope, { jobId: job.id, offset: 0, limit: 1 }),
    ).toMatchObject({
      totalCount: 1,
      nextOffset: null,
      failures: [{ productId: product.id, revision: 0, sku: product.sku, errorMessage: "changed" }],
    });
    expect(await prisma.mMarketDraft.findFirst({ where: { productId: product.id } })).toEqual(
      original,
    );
    expect(await prisma.mMarketDraft.findFirst({ where: { productId: second.id } })).toBeTruthy();
    expect((await readCatalogProjectionStatus(scope)).ready?.refreshRequestedAt).toBeTruthy();
    expect(await startCatalogLocalJob(scope, input, false)).toMatchObject({
      id: job.id,
      status: "SUCCEEDED",
    });
    const retry = await retryCatalogLocalJob(
      scope,
      { jobId: job.id, requestId: randomUUID() },
      false,
    );
    expect(retry.totalCount).toBe(1);
    expect(await source()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("honors the filtered create subset, cancels before work, and retries only pending rows", async () => {
    const { scope, input, second } = await setup();
    const job = await startCatalogLocalJob(
      scope,
      { ...input, action: "create", search: "LOCAL-2" },
      false,
    );
    expect(job.totalCount).toBe(1);
    expect(await cancelCatalogLocalJob(scope, job.id)).toMatchObject({ status: "CANCELED" });
    expect((await runCatalogLocalJob({ jobId: job.id })).status).toBe("skipped");
    expect(await prisma.mMarketDraft.count()).toBe(0);
    const retry = await retryCatalogLocalJob(
      scope,
      { jobId: job.id, requestId: randomUUID() },
      false,
    );
    await runCatalogLocalJob({ jobId: retry.id });
    expect(await prisma.mMarketDraft.findMany({ select: { productId: true } })).toEqual([
      { productId: second.id },
    ]);
    expect(await readCatalogLocalJob(scope)).toMatchObject({
      status: "SUCCEEDED",
      createdCount: 1,
    });
  });
  it("commits pages over the 150-item limit and only retires old terminal jobs", async () => {
    const { scope, input } = await setup(149);
    const job = await startCatalogLocalJob(scope, input, false);
    expect(job.totalCount).toBe(151);
    const later = new Date(Date.now() + 9 * 86400000);
    expect(await cleanupCatalogLocalJobs(later)).toBe(0);
    await runCatalogLocalJob({ jobId: job.id });
    expect(await readCatalogLocalJob(scope)).toMatchObject({
      status: "SUCCEEDED",
      createdCount: 151,
      processedCount: 151,
      failedCount: 0,
    });
    expect(await prisma.mMarketCatalogLocalJobItem.count()).toBe(0);
    expect(await cleanupCatalogLocalJobs()).toBe(0);
    expect(await cleanupCatalogLocalJobs(later)).toBe(1);
    expect(await prisma.mMarketDraft.count()).toBe(151);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("blocks the worker after role revocation", async () => {
    const { scope, input } = await setup();
    const job = await startCatalogLocalJob(scope, input, false);
    await prisma.user.update({ where: { id: scope.userId }, data: { role: "STAFF" } });
    await runCatalogLocalJob({ jobId: job.id });
    expect(await prisma.mMarketCatalogLocalJob.findUnique({ where: { id: job.id } })).toMatchObject(
      { status: "FAILED", errorMessage: "access", processedCount: 0 },
    );
    expect(await prisma.mMarketDraft.count()).toBe(0);
  });
});
