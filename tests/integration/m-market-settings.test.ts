import { MMarketEnvironment, MMarketExportJobStatus, MMarketLastSyncStatus } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";

import { mMarketRouter } from "@/server/trpc/routers/mMarket";
import { prisma } from "@/server/db/prisma";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

const prepareSettings = async () => {
  const { org, store, product, baseUnit, adminUser, managerUser } = await seedBase();
  const otherStore = await prisma.store.create({
    data: { organizationId: org.id, name: "Other Store", code: "OTHER" },
  });
  const admin = createTestCaller({ ...adminUser, organizationId: org.id }).mMarket;
  const manager = createTestCaller({ ...managerUser, organizationId: org.id }).mMarket;
  return { org, store, otherStore, product, baseUnit, adminUser, admin, manager };
};

describeDb("MMarket connection settings", () => {
  beforeEach(resetDatabase);

  it("rejects stale multi-branch forms without changing either mapping", async () => {
    const { admin, store, otherStore } = await prepareSettings();
    await admin.saveBranchMappings({
      mappings: [{ storeId: store.id, mmarketBranchId: "100", expectedBranchId: "" }],
    });
    await expect(
      admin.saveBranchMappings({
        mappings: [
          { storeId: otherStore.id, mmarketBranchId: "200", expectedBranchId: "" },
          { storeId: store.id, mmarketBranchId: "300", expectedBranchId: "" },
        ],
      }),
    ).rejects.toThrow("conflict");
    expect((await admin.settings()).stores.map((s) => s.mmarketBranchId).sort()).toEqual([
      "",
      "100",
    ]);
  });

  it("defaults new sellers to production and stays unconfigured until a token is saved", async () => {
    const { admin, store } = await prepareSettings();
    expect((await admin.settings()).integration).toMatchObject({
      environment: MMarketEnvironment.PROD,
      configured: false,
    });
    await admin.saveBranchMappings({ mappings: [{ storeId: store.id, mmarketBranchId: "10001" }] });
    expect((await admin.settings()).integration).toMatchObject({
      environment: MMarketEnvironment.PROD,
      hasToken: false,
      configured: false,
    });
    await admin.saveConnection({ environment: MMarketEnvironment.PROD, apiToken: "fixture-only" });
    expect((await admin.settings()).integration).toMatchObject({
      environment: MMarketEnvironment.PROD,
      configured: true,
    });
  });

  it("returns only connection metadata and keeps an organization credential with its environment", async () => {
    const { org, admin } = await prepareSettings();
    const token = "fixture-dev-token";
    const saved = await admin.saveConnection({
      environment: MMarketEnvironment.DEV,
      apiToken: token,
    });
    expect(saved).toMatchObject({ environment: MMarketEnvironment.DEV, hasToken: true });
    expect(saved).not.toHaveProperty("apiTokenEncrypted");
    expect(saved).not.toHaveProperty("apiToken");
    const stored = await prisma.mMarketIntegration.findUniqueOrThrow({ where: { orgId: org.id } });
    expect(stored.apiTokenEncrypted).not.toBe(token);
    expect(mMarketRouter._def.procedures).not.toHaveProperty("revealToken");

    const lastSyncAt = new Date("2026-10-14T04:00:00Z");
    await prisma.mMarketIntegration.update({
      where: { orgId: org.id },
      data: { lastSyncAt, lastSyncStatus: MMarketLastSyncStatus.SUCCESS },
    });
    await expect(
      admin.saveConnection({ environment: MMarketEnvironment.PROD }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "mMarketEnvironmentTokenRequired",
    });
    expect((await admin.settings()).integration).toMatchObject({
      environment: MMarketEnvironment.DEV,
      hasToken: true,
      lastSyncAt,
    });
    const switched = await admin.saveConnection({
      environment: MMarketEnvironment.PROD,
      apiToken: "fixture-prod-token",
    });
    expect(switched).toMatchObject({
      environment: MMarketEnvironment.PROD,
      hasToken: true,
      lastSyncAt: null,
      lastSyncStatus: null,
    });
  });

  it("lets a scoped manager validate their store without disclosing credentials or authorizing a remap", async () => {
    const { org, store, otherStore, admin, manager } = await prepareSettings();
    await admin.saveConnection({
      environment: MMarketEnvironment.DEV,
      apiToken: "fixture-shop-token",
    });
    await admin.saveBranchMappings({
      mappings: [
        { storeId: store.id, mmarketBranchId: "branch-first" },
        { storeId: otherStore.id, mmarketBranchId: "branch-second" },
      ],
    });

    const scoped = await manager.settings();
    expect(scoped.canConfigure).toBe(false);
    expect(scoped.integration).toMatchObject({ hasToken: true });
    expect(scoped.stores.map(({ storeId }) => storeId)).toEqual([store.id]);
    await expect(manager.preflight({ storeId: store.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      manager.saveConnection({
        environment: MMarketEnvironment.DEV,
        clearToken: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      manager.saveBranchMappings({
        mappings: [{ storeId: otherStore.id, mmarketBranchId: "branch-forbidden" }],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    for (const mmarketBranchId of ["branch-updated", ""]) {
      await expect(
        manager.saveBranchMappings({
          mappings: [{ storeId: store.id, mmarketBranchId }],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(manager.validateLocal()).resolves.toMatchObject({
      mappedStores: 1,
      totalStores: 1,
    });
    expect((await admin.settings()).stores).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ storeId: store.id, mmarketBranchId: "branch-first" }),
        expect.objectContaining({ storeId: otherStore.id, mmarketBranchId: "branch-second" }),
      ]),
    );
    const patched = await admin.saveBranchMappings({
      mappings: [{ storeId: store.id, mmarketBranchId: "  branch-updated  " }],
    });
    expect(patched).toMatchObject({ mappedStores: 2, totalStores: 2 });
    expect((await admin.settings()).stores).toContainEqual(
      expect.objectContaining({ storeId: store.id, mmarketBranchId: "branch-updated" }),
    );
    await admin.saveBranchMappings({ mappings: [{ storeId: store.id, mmarketBranchId: "" }] });
    expect(
      await prisma.mMarketBranchMapping.findMany({
        where: { orgId: org.id },
        select: { storeId: true, mmarketBranchId: true },
      }),
    ).toEqual([{ storeId: otherStore.id, mmarketBranchId: "branch-second" }]);
  });

  it("rejects a remap or detachment of a previously sent identity, including legacy history", async () => {
    const { org, store, otherStore, admin, product } = await prepareSettings();
    const mappings = [{ storeId: store.id, mmarketBranchId: "before" }];
    await admin.saveBranchMappings({ mappings });
    await prisma.mMarketIncludedProduct.create({
      data: { orgId: org.id, storeId: store.id, productId: product.id, lastExportedAt: new Date() },
    });
    for (const mmarketBranchId of ["after", ""]) {
      await expect(
        admin.saveBranchMappings({
          mappings: [{ storeId: store.id, mmarketBranchId }],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", message: "mMarketPreflightFailed" });
    }
    await prisma.mMarketIncludedProduct.updateMany({
      where: { orgId: org.id, storeId: store.id, productId: product.id },
      data: { sentBranchId: "historical-branch", sentSku: "TEST-SKU" },
    });
    await expect(
      admin.saveBranchMappings({
        mappings: [{ storeId: otherStore.id, mmarketBranchId: "historical-branch" }],
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "mMarketPreflightFailed" });
    expect(
      await prisma.mMarketBranchMapping.findMany({
        where: { orgId: org.id },
        select: { storeId: true, mmarketBranchId: true },
      }),
    ).toEqual(mappings);
  });

  it("serializes conflicting concurrent branch assignments for the same organization", async () => {
    const { org, store, otherStore, admin } = await prepareSettings();
    const results = await Promise.allSettled(
      [store.id, otherStore.id].map((storeId) =>
        admin.saveBranchMappings({ mappings: [{ storeId, mmarketBranchId: "branch-shared" }] }),
      ),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const failure = results.find((result) => result.status === "rejected");
    expect(failure).toMatchObject({
      status: "rejected",
      reason: { code: "CONFLICT", message: "mMarketDuplicateBranchMapping" },
    });
    expect(await prisma.mMarketBranchMapping.count({ where: { orgId: org.id } })).toBe(1);
  });

  it("guards live export configuration without blocking unchanged settings or recovery of an expired lease", async () => {
    const { org, store, adminUser, admin } = await prepareSettings();
    const connection = { environment: MMarketEnvironment.DEV, apiToken: "fixture-active-token" };
    const initialMapping = { mappings: [{ storeId: store.id, mmarketBranchId: "first-branch" }] };
    const changedMapping = { mappings: [{ storeId: store.id, mmarketBranchId: "second-branch" }] };
    await admin.saveConnection(connection);
    await admin.saveBranchMappings(initialMapping);
    expect(await admin.overview()).toMatchObject({ configured: true });
    expect(await admin.validateLocal()).toMatchObject({
      ready: true,
      mappedStores: 1,
      totalStores: 2,
    });

    const job = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        requestedById: adminUser.id,
        environment: MMarketEnvironment.DEV,
        requestIdempotencyKey: "fixture-active-export",
      },
    });
    expect(await admin.saveConnection(connection)).toMatchObject({ hasToken: true });
    expect(await admin.saveBranchMappings(initialMapping)).toMatchObject({ mappedStores: 1 });
    await expect(
      admin.saveConnection({ ...connection, apiToken: "replacement-token" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "mMarketExportInProgress",
    });
    await expect(admin.saveBranchMappings(changedMapping)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "mMarketExportInProgress",
    });

    await prisma.mMarketExportJob.update({
      where: { id: job.id },
      data: {
        status: MMarketExportJobStatus.RUNNING,
        startedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    await expect(
      admin.saveConnection({ ...connection, apiToken: "replacement-token" }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "mMarketExportInProgress" });
    expect(
      await admin.saveConnection({ environment: MMarketEnvironment.DEV, clearToken: true }),
    ).toMatchObject({ hasToken: false });
    expect(
      (await admin.settings()).stores.find(({ storeId }) => storeId === store.id),
    ).toMatchObject({ mmarketBranchId: "first-branch" });

    await prisma.mMarketExportJob.update({
      where: { id: job.id },
      data: { leaseExpiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await admin.saveBranchMappings(changedMapping)).toMatchObject({ mappedStores: 1 });
    expect(
      await admin.saveConnection({ environment: MMarketEnvironment.DEV, clearToken: true }),
    ).toMatchObject({ hasToken: false });
  });

  it("keeps text search inside the photo-ready catalog scope for visible rows and bulk selection", async () => {
    const { org, store, product, baseUnit, admin } = await prepareSettings();
    await prisma.product.update({
      where: { id: product.id },
      data: { name: "Search no photo" },
    });
    const shown = await prisma.product.create({
      data: {
        organizationId: org.id,
        sku: "SEARCH-SHOWN",
        name: "Search with photo",
        unit: baseUnit.code,
        baseUnitId: baseUnit.id,
        photoUrl: "https://catalog.example.test/photo.jpg",
      },
    });
    await prisma.storeProduct.create({
      data: { organizationId: org.id, storeId: store.id, productId: shown.id, isActive: true },
    });

    const input = { storeId: store.id, search: "Search" };
    expect((await admin.products(input)).items.map(({ id }) => id)).toEqual([shown.id]);
    expect(await admin.listIds(input)).toEqual([shown.id]);
  });

  it("returns compact scoped history while leaving per-job diagnostic data available", async () => {
    const { org, store, otherStore, adminUser, admin, manager } = await prepareSettings();
    const report = {
      reason: "billingUsageLimitReached",
      payload: { products: [{ sku: "FIXTURE-SKU" }] },
    };
    const job = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        requestedById: adminUser.id,
        environment: MMarketEnvironment.PROD,
        status: MMarketExportJobStatus.FAILED,
        requestIdempotencyKey: "fixture-history",
        payloadStatsJson: {
          storeName: store.name,
          productCount: 1,
          catalogStoreIds: [store.id],
          verboseData: ["fixture"],
        },
        errorReportJson: report,
        responseJson: { diagnosticBody: "fixture-provider-response" },
      },
    });
    await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: otherStore.id,
        requestedById: adminUser.id,
        environment: MMarketEnvironment.DEV,
        requestIdempotencyKey: "fixture-history-other",
      },
    });

    const [row] = await manager.jobs({ limit: 10 });
    expect(row).toMatchObject({
      id: job.id,
      storeId: store.id,
      environment: MMarketEnvironment.PROD,
      status: MMarketExportJobStatus.FAILED,
    });
    expect(row.payloadStatsJson).toEqual({
      storeName: store.name,
      productCount: 1,
      catalogStoreIds: [store.id],
    });
    expect(row.errorReportJson).toEqual({ reason: "billingUsageLimitReached" });
    expect(row).not.toHaveProperty("responseJson");
    expect(await manager.jobs({ limit: 10 })).toHaveLength(1);
    expect(await admin.jobs({ limit: 10 })).toHaveLength(2);
    expect(await manager.getJob({ jobId: job.id })).toMatchObject({ errorReportJson: report });
  });
});
