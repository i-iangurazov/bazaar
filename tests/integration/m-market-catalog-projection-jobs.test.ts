import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db/prisma";
import {
  readCatalogProjectionStatus,
  runMMarketCatalogProjectionJob,
  startCatalogProjection,
} from "@/server/services/mMarketCatalogProjectionJobs";
import {
  appendCatalogProjectionChunk,
  createCatalogProjection,
  getProjectionSelection,
} from "@/server/services/mMarketCatalogProjection";
import { buildCatalogProjectionChunk } from "@/server/services/mMarketCatalogProjectionSource";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const setup = async () => {
  const { org, store, adminUser, managerUser, product } = await seedBase({ plan: "ENTERPRISE" });
  await prisma.mMarketBranchMapping.create({
    data: { orgId: org.id, storeId: store.id, mmarketBranchId: "101" },
  });
  const second = await prisma.product.create({
    data: {
      organizationId: org.id,
      sku: "PROJECTION-2",
      name: "Second catalog item",
      unit: product.unit,
      baseUnitId: product.baseUnitId,
      storeProducts: {
        create: { organizationId: org.id, storeId: store.id, isActive: true },
      },
    },
  });
  return {
    scope: { organizationId: org.id, userId: adminUser.id, storeIds: null },
    store,
    managerUser,
    ids: [product.id, second.id],
  };
};

const source = (organizationId: string) =>
  Promise.all([
    prisma.product.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
    prisma.storeProduct.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
    prisma.storePrice.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
    prisma.inventorySnapshot.findMany({ orderBy: { id: "asc" } }),
    prisma.mMarketIncludedProduct.findMany({ where: { orgId: organizationId } }),
    prisma.mMarketExportJob.findMany({ where: { orgId: organizationId } }),
  ]);

const describeDb = shouldRunDbTests ? describe : describe.skip;
describeDb("MMarket durable catalog projection", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw Error("No external requests in projection tests");
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("stores and compares UTC timestamps independently of the database session timezone", async () => {
    const { scope } = await setup();
    const capturedAt = new Date("2025-01-02T03:04:05.123Z");
    const expiresAt = new Date(Date.now() + 60_000);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Bishkek'`;
      const generation = await createCatalogProjection(scope, { capturedAt, expiresAt }, tx);
      expect(generation.capturedAt).toEqual(capturedAt);
      expect(generation.expiresAt).toEqual(expiresAt);
      expect(Math.abs(Date.now() - generation.createdAt.getTime())).toBeLessThan(60_000);
      const fresh = await tx.mMarketCatalogReadGeneration.update({
        where: { id: generation.id },
        data: {
          refreshRequestedAt: new Date(capturedAt.getTime() + 1),
          leaseExpiresAt: expiresAt,
        },
      });
      expect(fresh.refreshRequestedAt!.getTime()).toBeGreaterThan(fresh.capturedAt.getTime());
      expect(fresh.leaseExpiresAt).toEqual(expiresAt);
      const selection = await tx.mMarketCatalogReadSelection.create({
        data: {
          organizationId: scope.organizationId,
          userId: scope.userId,
          scopeHash: generation.scopeHash,
          generationId: generation.id,
          filter: { status: "all" },
          count: 0,
          expiresAt,
          createdAt: new Date(),
        },
      });
      const renewed = await getProjectionSelection(scope, selection.id, tx);
      expect(renewed.expiresAt.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
      expect(renewed.expiresAt.getTime()).toBeLessThan(Date.now() + 61 * 60_000);
      const stored = await tx.mMarketCatalogReadSelection.findUniqueOrThrow({
        where: { id: selection.id },
      });
      expect(stored.expiresAt).toEqual(renewed.expiresAt);
    });
  });

  it("deduplicates concurrent starts and retains the prior ready generation through refresh", async () => {
    const { scope } = await setup();
    const before = await source(scope.organizationId);
    const [first, repeated] = await Promise.all([
      startCatalogProjection(scope, { runImmediately: false }),
      startCatalogProjection(scope, { runImmediately: false }),
    ]);
    expect(first.active).toMatchObject({ status: "BUILDING", processedCount: 0 });
    expect(repeated.active?.id).toBe(first.active?.id);
    const firstId = first.active!.id;
    await Promise.all([
      runMMarketCatalogProjectionJob({ jobId: firstId }),
      runMMarketCatalogProjectionJob({ jobId: firstId }),
    ]);
    expect(await readCatalogProjectionStatus(scope)).toMatchObject({
      active: null,
      ready: { id: firstId, status: "READY", processedCount: 2, totalCount: 2 },
    });
    const identical = await startCatalogProjection(scope, { runImmediately: false });
    expect(identical.active).toBeNull();
    expect(identical.ready?.id).toBe(firstId);
    const refresh = await startCatalogProjection(scope, { refresh: true, runImmediately: false });
    expect(refresh.ready?.id).toBe(firstId);
    expect(refresh.active?.id).not.toBe(firstId);
    const secondId = refresh.active!.id;
    await runMMarketCatalogProjectionJob({ jobId: secondId });
    expect(await readCatalogProjectionStatus(scope)).toMatchObject({
      active: null,
      ready: { id: secondId, status: "READY", processedCount: 2 },
    });
    expect(
      await prisma.mMarketCatalogReadGeneration.count({
        where: { organizationId: scope.organizationId, status: "READY" },
      }),
    ).toBe(2);
    expect(await source(scope.organizationId)).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("resumes from a committed source cursor after lease expiry without duplicating rows", async () => {
    const { scope, ids } = await setup();
    const before = await source(scope.organizationId);
    const started = await startCatalogProjection(scope, { runImmediately: false });
    const id = started.active!.id;
    const chunk = await buildCatalogProjectionChunk(scope, { afterProductId: null, limit: 1 });
    expect(chunk.productIds).toHaveLength(1);
    expect(chunk.done).toBe(false);
    await prisma.$transaction(async (tx) => {
      await appendCatalogProjectionChunk(scope, id, chunk, tx);
      await tx.mMarketCatalogReadGeneration.update({
        where: { id },
        data: {
          cursor: chunk.nextProductId,
          processedCount: 1,
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(0),
        },
      });
    });
    await runMMarketCatalogProjectionJob({ jobId: id });
    expect(await readCatalogProjectionStatus(scope)).toMatchObject({
      ready: { id, status: "READY", processedCount: 2, totalCount: 2 },
      active: null,
    });
    const rows = await prisma.mMarketCatalogReadRow.findMany({
      where: { generationId: id },
      select: { productId: true },
    });
    expect(rows.map((row) => row.productId).sort()).toEqual([...ids].sort());
    expect(await source(scope.organizationId)).toEqual(before);
  });

  it("coalesces invalidations during a build and never dirties a concurrent automatic follow-up", async () => {
    const { scope } = await setup();
    const initial = await startCatalogProjection(scope, { runImmediately: false });
    const id = initial.active!.id;
    const invalidated = await Promise.all([
      startCatalogProjection(scope, { refresh: true, runImmediately: false }),
      startCatalogProjection(scope, { refresh: true, runImmediately: false }),
    ]);
    expect(invalidated.every((status) => status.active?.id === id)).toBe(true);
    expect(invalidated[0].active!.refreshRequestedAt!.getTime()).toBeGreaterThan(
      initial.active!.capturedAt.getTime(),
    );
    await runMMarketCatalogProjectionJob({ jobId: id });
    const ready = (await readCatalogProjectionStatus(scope)).ready!;
    expect(ready.id).toBe(id);
    expect(ready.refreshRequestedAt!.getTime()).toBeGreaterThan(ready.capturedAt.getTime());
    const followups = await Promise.all([
      startCatalogProjection(scope, { refresh: true, followupOf: id, runImmediately: false }),
      startCatalogProjection(scope, { refresh: true, followupOf: id, runImmediately: false }),
    ]);
    const replacement = followups[0].active!;
    expect(followups.every((status) => status.active?.id === replacement.id)).toBe(true);
    expect(replacement.id).not.toBe(id);
    expect(replacement.refreshRequestedAt).toBeNull();
    await runMMarketCatalogProjectionJob({ jobId: replacement.id });
    const staleFollowup = await startCatalogProjection(scope, {
      refresh: true,
      followupOf: id,
      runImmediately: false,
    });
    expect(staleFollowup.active).toBeNull();
    expect(staleFollowup.ready).toMatchObject({ id: replacement.id, refreshRequestedAt: null });
  });

  it("bounds repeated expired-worker recovery and retries a failed generation only explicitly", async () => {
    const { scope } = await setup();
    const started = await startCatalogProjection(scope, { runImmediately: false });
    const id = started.active!.id;
    await prisma.mMarketCatalogReadGeneration.update({
      where: { id },
      data: {
        consecutiveFailures: 2,
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(0),
      },
    });
    await runMMarketCatalogProjectionJob({ jobId: id });
    expect(await readCatalogProjectionStatus(scope)).toMatchObject({
      active: null,
      ready: null,
      failed: { id, status: "FAILED", errorMessage: "retry", processedCount: 0 },
    });
    expect((await startCatalogProjection(scope, { runImmediately: false })).failed?.id).toBe(id);
    const retried = await startCatalogProjection(scope, { refresh: true, runImmediately: false });
    expect(retried.active?.id).not.toBe(id);
    await runMMarketCatalogProjectionJob({ jobId: retried.active!.id });
    expect((await readCatalogProjectionStatus(scope)).ready?.id).toBe(retried.active?.id);
  });

  it("does not publish a mixed generation when branch mappings change between chunks", async () => {
    const { scope, store } = await setup();
    const started = await startCatalogProjection(scope, { runImmediately: false });
    const id = started.active!.id;
    const chunk = await buildCatalogProjectionChunk(scope, { afterProductId: null, limit: 1 });
    await prisma.$transaction(async (tx) => {
      await appendCatalogProjectionChunk(scope, id, chunk, tx);
      await tx.mMarketCatalogReadGeneration.update({
        where: { id },
        data: { cursor: chunk.nextProductId, processedCount: 1 },
      });
    });
    await prisma.mMarketBranchMapping.updateMany({
      where: { orgId: scope.organizationId, storeId: store.id },
      data: { mmarketBranchId: "102" },
    });
    await runMMarketCatalogProjectionJob({ jobId: id });
    expect(await readCatalogProjectionStatus(scope)).toMatchObject({
      ready: null,
      failed: { id, status: "FAILED", errorMessage: "changed", processedCount: 1 },
    });
  });

  it("retains prior generations and refuses a worker after the requesting operator loses access", async () => {
    const { scope, store, managerUser } = await setup();
    const manager = { ...scope, userId: managerUser.id, storeIds: [store.id] };
    const first = await startCatalogProjection(manager, { runImmediately: false });
    await runMMarketCatalogProjectionJob({ jobId: first.active!.id });
    const refresh = await startCatalogProjection(manager, { refresh: true, runImmediately: false });
    const id = refresh.active!.id;
    await prisma.user.update({ where: { id: manager.userId }, data: { role: "STAFF" } });
    await runMMarketCatalogProjectionJob({ jobId: id });
    const failed = await prisma.mMarketCatalogReadGeneration.findUniqueOrThrow({ where: { id } });
    expect(failed).toMatchObject({ status: "FAILED", errorMessage: "access", processedCount: 0 });
    expect(
      await prisma.mMarketCatalogReadGeneration.findUniqueOrThrow({
        where: { id: first.active!.id },
      }),
    ).toMatchObject({ status: "READY" });
    await expect(readCatalogProjectionStatus(manager)).rejects.toThrow("forbidden");
    expect(fetch).not.toHaveBeenCalled();
  });
});
