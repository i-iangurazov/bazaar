import { ExportType, Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db/prisma";
import { registerJobForTests, runJob } from "@/server/jobs";
import { resolveExportJobDownload } from "@/server/services/exports";
import { adjustStock } from "@/server/services/inventory";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

const callerFor = (user: {
  id: string;
  email: string;
  role: "ADMIN" | "MANAGER" | "STAFF" | "CASHIER";
  organizationId: string | null;
  isOrgOwner?: boolean;
  isPlatformOwner?: boolean;
}) => {
  if (!user.organizationId) {
    throw new Error("seeded user is missing organizationId");
  }
  return createTestCaller({
    id: user.id,
    email: user.email,
    role: user.role,
    organizationId: user.organizationId,
    isOrgOwner: user.isOrgOwner,
    isPlatformOwner: user.isPlatformOwner,
  });
};

describeDb("B0 Agent 4 P0 runtime verification", () => {
  beforeEach(async () => {
    vi.useRealTimers();
    await resetDatabase();
  });

  it("A4-001: dashboard and analytics enforce the server-side report role", async () => {
    const { store, managerUser, staffUser, cashierUser } = await seedBase({ plan: "BUSINESS" });
    const managerCaller = callerFor(managerUser);
    const staffCaller = callerFor(staffUser);
    const cashierCaller = callerFor(cashierUser);

    await expect(
      managerCaller.dashboard.summary({
        storeId: store.id,
        includeRecentActivity: false,
        includeRecentMovements: false,
      }),
    ).resolves.toMatchObject({ business: expect.any(Object) });
    await expect(
      managerCaller.analytics.salesTrend({ rangeDays: 30, granularity: "day" }),
    ).resolves.toMatchObject({ series: expect.any(Array) });
    await expect(
      cashierCaller.dashboard.summary({
        storeId: store.id,
        includeRecentActivity: false,
        includeRecentMovements: false,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      staffCaller.analytics.salesTrend({ rangeDays: 30, granularity: "day" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("A4-002: only an admin can read billing and private upgrade notes", async () => {
    const { org, adminUser, cashierUser } = await seedBase({ plan: "BUSINESS" });
    await prisma.planUpgradeRequest.create({
      data: {
        organizationId: org.id,
        requestedById: adminUser.id,
        currentPlan: "BUSINESS",
        requestedPlan: "ENTERPRISE",
        status: "REJECTED",
        message: "Private commercial context",
        reviewNote: "Private platform review note",
        reviewedAt: new Date(),
        reviewedById: adminUser.id,
      },
    });

    const result = await callerFor(adminUser).billing.get();

    expect(result?.upgradeRequests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Private commercial context",
          reviewNote: "Private platform review note",
        }),
      ]),
    );
    await expect(callerFor(cashierUser).billing.get()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(callerFor(cashierUser).billing.features()).resolves.toMatchObject({
      plan: "BUSINESS",
      features: expect.any(Array),
      featureFlags: expect.any(Object),
    });
    const limitedSummary = await callerFor(cashierUser).billing.features();
    expect(limitedSummary).not.toHaveProperty("upgradeRequests");
    expect(JSON.stringify(limitedSummary)).not.toContain("Private commercial context");
    expect(JSON.stringify(limitedSummary)).not.toContain("Private platform review note");
  });

  it("A4-003: export metadata and download require report permission", async () => {
    const { org, store, adminUser, managerUser, cashierUser } = await seedBase({
      plan: "BUSINESS",
    });
    const exportJob = await callerFor(adminUser).exports.create({
      storeId: store.id,
      type: ExportType.RECEIPTS_REGISTRY,
      format: "csv",
      periodStart: new Date("2026-07-01T00:00:00.000Z"),
      periodEnd: new Date("2026-07-21T23:59:59.999Z"),
    });
    await runJob("export-job", { jobId: exportJob.id });
    const managerCaller = callerFor(managerUser);
    const cashierCaller = callerFor(cashierUser);

    await expect(managerCaller.exports.list()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: exportJob.id })]),
    );
    await expect(managerCaller.exports.get({ jobId: exportJob.id })).resolves.toMatchObject({
      id: exportJob.id,
      status: "DONE",
      downloadAvailable: true,
    });
    const download = await resolveExportJobDownload({
      organizationId: org.id,
      jobId: exportJob.id,
      user: {
        id: managerUser.id,
        organizationId: org.id,
        role: managerUser.role,
        isOrgOwner: false,
        isPlatformOwner: false,
      },
    });
    const chunks: Buffer[] = [];
    for await (const chunk of download.stream) {
      chunks.push(Buffer.from(chunk));
    }
    const exportedReceipts = Buffer.concat(chunks).toString("utf8");
    expect(download.fileName).toMatch(/^receipts-registry-.*\.csv$/);
    expect(exportedReceipts).toContain("Номер чека");
    await expect(cashierCaller.exports.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(cashierCaller.exports.get({ jobId: exportJob.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      resolveExportJobDownload({
        organizationId: org.id,
        jobId: exportJob.id,
        user: {
          id: cashierUser.id,
          organizationId: org.id,
          role: cashierUser.role,
          isOrgOwner: false,
          isPlatformOwner: false,
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("A4-004: global search filters result types by server-side permission", async () => {
    const { store, managerUser, cashierUser } = await seedBase({ plan: "BUSINESS" });
    await prisma.store.update({
      where: { id: store.id },
      data: { code: "SECRET-STORE-77", name: "Restricted Store Metadata" },
    });

    const managerResult = await callerFor(managerUser).search.global({ q: "SECRET-STORE-77" });
    const cashierResult = await callerFor(cashierUser).search.global({ q: "SECRET-STORE-77" });

    expect(managerResult.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: store.id,
          type: "store",
          label: "Restricted Store Metadata",
        }),
      ]),
    );
    expect(cashierResult.results).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: store.id, type: "store" })]),
    );
  });

  it("A4-006: period close rejects same-org unassigned and cross-org stores without writes", async () => {
    const { org, store, managerUser } = await seedBase({ plan: "BUSINESS" });
    const unassignedStore = await prisma.store.create({
      data: {
        organizationId: org.id,
        name: "Unassigned Store",
        code: "UNASSIGNED",
      },
    });
    const periodStart = new Date("2026-06-01T00:00:00.000Z");
    const periodEnd = new Date("2026-06-30T23:59:59.999Z");

    const caller = callerFor(managerUser);
    const result = await caller.periodClose.close({
      storeId: store.id,
      periodStart,
      periodEnd,
    });
    const unassignedClose = await prisma.periodClose.create({
      data: {
        organizationId: org.id,
        storeId: unassignedStore.id,
        periodStart,
        periodEnd,
        closedById: managerUser.id,
      },
    });

    expect(result.storeId).toBe(store.id);
    await expect(caller.periodClose.list({ storeId: store.id })).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: result.id, storeId: store.id }),
      ]),
      total: 1,
      page: 1,
      pageSize: 25,
    });
    await expect(caller.periodClose.list()).resolves.toMatchObject({
      items: expect.not.arrayContaining([expect.objectContaining({ id: unassignedClose.id })]),
    });
    await expect(caller.periodClose.list({ storeId: unassignedStore.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller.periodClose.close({
        storeId: unassignedStore.id,
        periodStart,
        periodEnd,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const otherOrg = await prisma.organization.create({ data: { name: "Other Org" } });
    const otherStore = await prisma.store.create({
      data: { organizationId: otherOrg.id, name: "Other Store", code: "OTHER" },
    });
    await expect(
      caller.periodClose.close({ storeId: otherStore.id, periodStart, periodEnd }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      prisma.periodClose.count({
        where: { storeId: { in: [unassignedStore.id, otherStore.id] } },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.periodClose.findMany({
        where: { storeId: { in: [unassignedStore.id, otherStore.id] } },
        select: { id: true },
      }),
    ).resolves.toEqual([{ id: unassignedClose.id }]);
  });

  it("A4-007: period-close uses discounted completed-sale revenue and receiving value", async () => {
    const { org, store, product, adminUser, managerUser, cashierUser } = await seedBase({
      plan: "BUSINESS",
    });
    const periodStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const periodEnd = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await prisma.product.update({
      where: { id: product.id },
      data: { basePriceKgs: new Prisma.Decimal(300) },
    });
    await adjustStock({
      organizationId: org.id,
      actorId: adminUser.id,
      storeId: store.id,
      productId: product.id,
      qtyDelta: 2,
      reason: "seed period-close POS stock",
      idempotencyKey: "hard-a4-007-stock",
      requestId: "hard-a4-007-stock",
    });
    await prisma.stockMovement.createMany({
      data: [
        {
          storeId: store.id,
          productId: product.id,
          type: "RECEIVE",
          qtyDelta: 10,
          unitCostKgs: new Prisma.Decimal(5),
          lineTotalKgs: new Prisma.Decimal(50),
        },
        {
          storeId: store.id,
          productId: product.id,
          type: "RECEIVE",
          qtyDelta: -3,
          unitCostKgs: new Prisma.Decimal(6),
          lineTotalKgs: new Prisma.Decimal(-8),
        },
      ],
    });
    const register = await prisma.posRegister.create({
      data: {
        organizationId: org.id,
        storeId: store.id,
        name: "Period close register",
        code: "PERIOD-CLOSE",
      },
    });
    const cashierCaller = callerFor(cashierUser);
    await cashierCaller.pos.shifts.open({
      registerId: register.id,
      openingCashKgs: 0,
      idempotencyKey: "hard-a4-007-shift",
    });
    const sale = await cashierCaller.pos.sales.createDraft({ registerId: register.id });
    await cashierCaller.pos.sales.addLine({ saleId: sale.id, productId: product.id, qty: 2 });
    await cashierCaller.pos.sales.updateDiscount({ saleId: sale.id, discountKgs: 100 });
    await cashierCaller.pos.sales.complete({
      saleId: sale.id,
      idempotencyKey: "hard-a4-007-sale",
      payments: [{ method: "CASH", amountKgs: 500 }],
    });

    const result = await callerFor(managerUser).periodClose.close({
      storeId: store.id,
      periodStart,
      periodEnd,
    });

    expect(result.totals).toMatchObject({
      salesTotalKgs: 500,
      purchasesTotalKgs: 42,
    });
  });

  it("A4-008: dashboard and reports include the current Bishkek day before UTC midnight", async () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = "UTC";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-22T06:00:00.000Z"));

    try {
      const { org, store, product, baseUnit, adminUser } = await seedBase({ plan: "BUSINESS" });
      const secondProduct = await prisma.product.create({
        data: {
          organizationId: org.id,
          sku: "BISHKEK-PRODUCT-2",
          name: "Second Bishkek product",
          unit: baseUnit.code,
          baseUnitId: baseUnit.id,
        },
      });
      const order = await prisma.customerOrder.create({
        data: {
          organizationId: org.id,
          storeId: store.id,
          number: "BISHKEK-DAY-001",
          status: "COMPLETED",
          source: "MANUAL",
          subtotalKgs: new Prisma.Decimal(900),
          totalKgs: new Prisma.Decimal(900),
          completedAt: new Date("2026-07-21T19:30:00.000Z"),
          createdById: adminUser.id,
          lines: {
            create: [
              { productId: product.id, qty: 1, unitPriceKgs: 500, lineTotalKgs: 500, lineCostTotalKgs: 200 },
              { productId: secondProduct.id, qty: 1, unitPriceKgs: 400, lineTotalKgs: 400 },
            ],
          },
        },
      });
      await prisma.customerOrder.create({
        data: {
          organizationId: org.id,
          storeId: store.id,
          number: "BISHKEK-DAY-000",
          status: "COMPLETED",
          source: "MANUAL",
          subtotalKgs: new Prisma.Decimal("125.25"),
          totalKgs: new Prisma.Decimal("125.25"),
          completedAt: new Date("2026-07-21T17:59:59.999Z"),
          createdById: adminUser.id,
          lines: {
            create: [{ productId: product.id, qty: 1, unitPriceKgs: 125.25, lineTotalKgs: 125.25 }],
          },
        },
      });
      const supplier = await prisma.supplier.create({ data: { organizationId: org.id, name: "Test supplier" } });
      const purchase = await prisma.purchaseOrder.create({
        data: {
          organizationId: org.id,
          storeId: store.id,
          supplierId: supplier.id,
          status: "APPROVED",
          createdAt: new Date("2026-07-21T18:15:00.000Z"),
        },
      });
      const purchaseWithoutSupplier = await prisma.purchaseOrder.create({
        data: {
          organizationId: org.id,
          storeId: store.id,
          status: "SUBMITTED",
          createdAt: new Date("2026-07-21T18:00:00.000Z"),
        },
      });
      await prisma.stockMovement.create({
        data: {
          storeId: store.id,
          productId: product.id,
          type: "WRITE_OFF",
          referenceType: "WRITE_OFF",
          referenceId: "bishkek-boundary-writeoff",
          qtyDelta: -1,
          createdById: adminUser.id,
          createdAt: new Date("2026-07-21T19:30:00.000Z"),
        },
      });

      const dashboardInput = {
        storeId: store.id,
        includeRecentActivity: false,
        includeRecentMovements: false,
      };
      const dashboard = callerFor(adminUser).dashboard;
      const result = await dashboard.summary(dashboardInput);

      const shrinkage = await callerFor(adminUser).reports.shrinkage({
        storeId: store.id,
        dateFrom: "2026-07-22",
        dateTo: "2026-07-22",
      });

      expect(result.business).toMatchObject({
        todaySalesKgs: 900,
        receiptsCount: 1,
        averageReceiptKgs: 900,
        hasCompleteCostData: false,
        grossProfitKgs: null,
        grossMarginPercent: null,
        pendingPurchaseOrdersCount: 2,
      });
      expect(result.comparison).toMatchObject({
        yesterdaySalesKgs: 125.25, yesterdayReceiptsCount: 1, yesterdayAverageReceiptKgs: 125.25,
      });
      expect(result.topProducts).toMatchObject([
        { productId: product.id, quantity: 2, revenueKgs: 625.25 },
        { productId: secondProduct.id, quantity: 1, revenueKgs: 400 },
      ]);
      expect(result.pendingPurchaseOrders).toMatchObject([
        { id: purchase.id, status: "APPROVED", createdAt: purchase.createdAt, supplier: { name: supplier.name } },
        { id: purchaseWithoutSupplier.id, status: "SUBMITTED", createdAt: purchaseWithoutSupplier.createdAt, supplier: null },
      ]);
      expect(result.salesSeries.map((row) => row.date)).toEqual([
        "2026-07-16",
        "2026-07-17",
        "2026-07-18",
        "2026-07-19",
        "2026-07-20",
        "2026-07-21",
        "2026-07-22",
      ]);
      expect(result.salesSeries.at(-1)).toMatchObject({
        date: "2026-07-22",
        salesKgs: 900,
        receiptsCount: 1,
      });
      expect(shrinkage.items).toHaveLength(1);
      expect(shrinkage.items[0]).toMatchObject({ storeId: store.id, totalQty: 1 });

      await prisma.customerOrderLine.updateMany({
        where: { customerOrderId: order.id, productId: secondProduct.id },
        data: { lineCostTotalKgs: 100 },
      });
      const complete = await dashboard.summary(dashboardInput);
      expect(complete.business).toMatchObject({
        todaySalesKgs: 900,
        receiptsCount: 1,
        hasCompleteCostData: true,
        grossProfitKgs: 600,
      });
      expect(complete.business.grossMarginPercent).toBeCloseTo(100 * 600 / 900);
    } finally {
      vi.useRealTimers();
      if (previousTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTimeZone;
      }
    }
  });

  it("A4-009: tenant admins cannot list or mutate global/cross-org dead-letter jobs", async () => {
    const { org, adminUser, staffUser } = await seedBase({ plan: "BUSINESS" });
    const tenantJob = await prisma.deadLetterJob.create({
      data: {
        organizationId: org.id,
        jobName: "tenant-job",
        payload: { safeReference: "tenant-7" },
        attempts: 1,
        lastError: "Tenant failure",
      },
    });
    const globalJob = await prisma.deadLetterJob.create({
      data: {
        organizationId: null,
        jobName: "global-provider-job",
        payload: { secretReference: "provider-account-7" },
        attempts: 3,
        lastError: "Provider rejected global credential",
      },
    });
    const globalResolveJob = await prisma.deadLetterJob.create({
      data: {
        organizationId: null,
        jobName: "global-resolve-job",
        payload: { secretReference: "provider-account-8" },
        attempts: 1,
        lastError: "Global operation needs review",
      },
    });
    const otherOrg = await prisma.organization.create({ data: { name: "Other Job Org" } });
    const otherJob = await prisma.deadLetterJob.create({
      data: {
        organizationId: otherOrg.id,
        jobName: "other-job",
        payload: { secretReference: "other-provider" },
        attempts: 2,
        lastError: "Other failure",
      },
    });
    const adminCaller = callerFor(adminUser);
    const platformCaller = callerFor({ ...staffUser, isPlatformOwner: true });
    let providerCalls = 0;
    registerJobForTests("global-provider-job", async () => {
      providerCalls += 1;
      return { job: "global-provider-job", status: "ok" };
    });

    const listed = await adminCaller.adminJobs.list();
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ id: tenantJob.id })]));
    expect(listed[0]).not.toHaveProperty("payload");
    expect(listed).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: globalJob.id }),
        expect.objectContaining({ id: otherJob.id }),
      ]),
    );
    await expect(adminCaller.adminJobs.resolve({ jobId: globalJob.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(adminCaller.adminJobs.retry({ jobId: globalJob.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(adminCaller.adminJobs.resolve({ jobId: otherJob.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(adminCaller.adminJobs.retry({ jobId: otherJob.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(adminCaller.adminJobs.listGlobal()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(providerCalls).toBe(0);
    await expect(
      prisma.auditLog.count({
        where: { action: { in: ["JOB_RETRY", "JOB_RETRY_FAILED", "JOB_RESOLVE"] } },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.deadLetterJob.findMany({ where: { id: { in: [globalJob.id, otherJob.id] } } }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: globalJob.id, resolvedAt: null, resolvedById: null }),
        expect.objectContaining({ id: otherJob.id, resolvedAt: null, resolvedById: null }),
      ]),
    );

    await expect(adminCaller.adminJobs.resolve({ jobId: tenantJob.id })).resolves.toMatchObject({
      id: tenantJob.id,
      resolvedById: adminUser.id,
    });
    const auditCountBeforeGlobalActions = await prisma.auditLog.count();
    const globalJobs = await platformCaller.adminJobs.listGlobal();
    expect(globalJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: globalJob.id }),
        expect.objectContaining({ id: globalResolveJob.id }),
      ]),
    );
    expect(globalJobs.every((job) => !("payload" in job))).toBe(true);
    await expect(
      platformCaller.adminJobs.retryGlobal({ jobId: globalJob.id }),
    ).resolves.toMatchObject({ status: "resolved" });
    await expect(
      platformCaller.adminJobs.resolveGlobal({ jobId: globalResolveJob.id }),
    ).resolves.toMatchObject({ id: globalResolveJob.id, resolvedById: staffUser.id });
    expect(providerCalls).toBe(1);
    await expect(prisma.auditLog.count()).resolves.toBe(auditCountBeforeGlobalActions);
    const tenantAuditJson = JSON.stringify(
      await prisma.auditLog.findMany({ where: { organizationId: org.id } }),
    );
    expect(tenantAuditJson).not.toContain("provider-account-7");
    expect(tenantAuditJson).not.toContain("provider-account-8");
    expect(tenantAuditJson).not.toContain("Provider rejected global credential");
  });
});
