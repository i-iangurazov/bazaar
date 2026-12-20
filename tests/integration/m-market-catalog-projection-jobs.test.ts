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
  readCatalogProjectionPage,
  readCatalogProjectionSelection,
  readProjectionWorkspacePage,
} from "@/server/services/mMarketCatalogProjection";
import { createDrafts, editDraft, readDraft } from "@/server/services/mMarketDrafts";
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

  it("patches concurrent single edits in one generation, rotates stale action tokens and preserves the exact selection", async () => {
    const { scope, ids } = await setup();
    await createDrafts(scope, ids);
    const before = await source(scope.organizationId);
    const started = await startCatalogProjection(scope, { runImmediately: false });
    const physicalId = started.active!.id;
    await runMMarketCatalogProjectionJob({ jobId: physicalId });
    const chosen = (
      await readCatalogProjectionSelection(scope, physicalId, { status: "all" }, "prepare")
    ).scope!;
    const drafts = await Promise.all(ids.map((id) => readDraft(scope, id)));
    await Promise.all(
      drafts.map((draft, index) =>
        editDraft(scope, {
          productId: draft.productId,
          revision: draft.revision,
          hash: draft.hash,
          content: {
            ...draft.content,
            description: "Описание проверенной позиции " + index + " для каталога М-маркета.",
          },
          listing: { ...draft.listing, listingTitle: "Проверенная карточка " + index },
          categoryId: draft.categoryOption?.id ?? null,
        }),
      ),
    );
    const dirty = (await readCatalogProjectionStatus(scope)).ready!;
    expect([...dirty.dirtyProductIds].sort()).toEqual([...ids].sort());
    await expect(
      readCatalogProjectionSelection(scope, physicalId, { status: "all" }, "prepare"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const [first, second] = await Promise.all(
      [0, 1].map(() =>
        startCatalogProjection(scope, {
          refresh: true,
          followupOf: physicalId,
          runImmediately: false,
        }),
      ),
    );
    expect(first.active).toBeNull();
    expect(second.active).toBeNull();
    expect(first.ready?.id).toBe(second.ready?.id);
    expect(first.ready?.generationId).toBe(physicalId);
    expect(first.ready?.id).not.toBe(physicalId);
    const token = first.ready!.id;
    expect(first.ready?.dirtyProductIds).toEqual([]);
    const pageInput = { status: "all" as const, page: 1, pageSize: 25 };
    const actual = await readCatalogProjectionPage(scope, token, pageInput);
    expect(actual.rows.map((row) => row.name).sort()).toEqual([
      "Проверенная карточка 0",
      "Проверенная карточка 1",
    ]);
    const workspace = await readProjectionWorkspacePage(scope, token, {
      selection: {
        snapshotId: physicalId,
        selectionId: chosen.selectionId,
        count: chosen.count,
        projection: true,
        filter: chosen.filters,
      },
      page: 1,
      pageSize: 25,
      search: "",
      filter: "all",
      checkpoint: [],
      failures: [],
    });
    expect(workspace.rows.map((row) => row.product.productId).sort()).toEqual([...ids].sort());
    await expect(readCatalogProjectionPage(scope, physicalId, pageInput)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    // Compare every aggregate with a fresh full, all-branch projection.
    const complete = await startCatalogProjection(scope, { refresh: true, runImmediately: false });
    await runMMarketCatalogProjectionJob({ jobId: complete.active!.id });
    const expected = await readCatalogProjectionPage(scope, complete.active!.id, pageInput);
    for (const field of [
      "total",
      "passed",
      "stores",
      "omitted",
      "scope",
      "readyCount",
      "includedCount",
      "supplierCount",
      "reasonCounts",
      "categories",
      "issues",
    ] as const)
      expect(actual[field]).toEqual(expected[field]);
    expect(await source(scope.organizationId)).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("invalidates a generation inserted concurrently with an edit", async () => {
    const { scope, ids } = await setup();
    await createDrafts(scope, [ids[0]]);
    const draft = await readDraft(scope, ids[0]);
    let signal!: () => void;
    let release!: () => void;
    const inserted = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const commit = new Promise<void>((resolve) => {
      release = resolve;
    });
    const creation = prisma.$transaction(async (tx) => {
      const lock = "mmarket-catalog-org:" + scope.organizationId;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`;
      const generation = await createCatalogProjection(scope, {}, tx);
      signal();
      await commit;
      return generation;
    });
    await inserted;
    const editing = editDraft(scope, {
      productId: draft.productId,
      revision: draft.revision,
      hash: draft.hash,
      content: { ...draft.content, description: "Описание после параллельного создания проекции" },
      categoryId: draft.categoryOption?.id ?? null,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      release();
    }
    const [generation] = await Promise.all([creation, editing]);
    const stored = await prisma.mMarketCatalogReadGeneration.findUniqueOrThrow({
      where: { id: generation.id },
    });
    expect(stored.refreshRequestedAt!.getTime()).toBeGreaterThan(stored.capturedAt.getTime());
    expect(stored.dirtyProductIds).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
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
