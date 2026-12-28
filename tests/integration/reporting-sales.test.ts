import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/prisma";
import { getSalesReport, reportViews } from "@/server/services/reporting/sales";
import { resetDatabase, shouldRunDbTests } from "../helpers/db";
import { seedReportingFixture } from "../helpers/reportingFixture";
import { fillMissingSalesCosts } from "@/server/services/reporting/fillMissingSalesCosts";

const describeDb = shouldRunDbTests ? describe : describe.skip;
describeDb("canonical business reporting", () => {
  beforeEach(resetDatabase);
  it("explicitly fills only missing costs in the authorized report scope and preserves snapshots", async () => {
    const f = await seedReportingFixture(prisma);
    const actor = { id: f.adminUser.id, organizationId: f.org.id };
    const input = { dateFrom: f.input.dateFrom, dateTo: f.input.dateTo };
    await expect(
      fillMissingSalesCosts(
        { id: f.cashierUser.id, organizationId: f.org.id },
        input,
        "cost-fill-cashier",
      ),
    ).rejects.toMatchObject({ message: "forbidden" });
    expect(
      await fillMissingSalesCosts(
        actor,
        { ...input, storeId: f.store.id },
        "cost-fill-other-store",
      ),
    ).toEqual({ updatedLines: 0 });
    await expect(
      fillMissingSalesCosts(actor, { ...input, storeId: f.foreignStore.id }, "cost-fill-forbidden"),
    ).rejects.toMatchObject({ message: "storeAccessDenied" });
    expect(
      await fillMissingSalesCosts(actor, { ...input, productId: f.tea.id }, "cost-fill-known"),
    ).toEqual({ updatedLines: 0 });
    expect(await fillMissingSalesCosts(actor, input, "cost-fill-selected-period")).toEqual({
      updatedLines: 1,
    });
    const report = await getSalesReport(prisma, f.input, { now: f.now });
    expect(report.totals).toMatchObject({
      unknownCostLines: 0,
      zeroCostLines: 1,
      costKgs: 121,
      grossProfitKgs: 419,
      coveragePercent: 100,
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { organizationId: f.org.id, action: "SALES_MISSING_COST_FILLED" },
    });
    expect(audit.after).toMatchObject({ source: "current_product_cost", count: 1 });
    await prisma.productCost.updateMany({
      where: { organizationId: f.org.id },
      data: { avgCostKgs: 9999 },
    });
    expect(await fillMissingSalesCosts(actor, input, "cost-fill-repeat")).toEqual({
      updatedLines: 0,
    });
    expect((await getSalesReport(prisma, f.input, { now: f.now })).totals).toEqual(report.totals);
  });
  it("uses the exact variant cost and leaves conflicting historical costs for manual review", async () => {
    const f = await seedReportingFixture(prisma);
    const actor = { id: f.adminUser.id, organizationId: f.org.id };
    const input = { dateFrom: f.input.dateFrom, dateTo: f.input.dateTo };
    const variant = await prisma.productVariant.create({
      data: { productId: f.unknown.id, name: "Variant with its own cost", attributes: {} },
    });
    const line = await prisma.customerOrderLine.findFirstOrThrow({
      where: { customerOrderId: f.uncostedSale.id },
    });
    await prisma.customerOrderLine.update({
      where: { id: line.id },
      data: { variantId: variant.id, variantKey: variant.id },
    });
    expect(await fillMissingSalesCosts(actor, input, "cost-fill-no-base-fallback")).toEqual({
      updatedLines: 0,
    });
    await prisma.productCost.create({
      data: {
        organizationId: f.org.id,
        productId: f.unknown.id,
        variantId: variant.id,
        variantKey: variant.id,
        avgCostKgs: 15,
      },
    });
    expect(await fillMissingSalesCosts(actor, input, "cost-fill-variant")).toEqual({
      updatedLines: 1,
    });
    const filled = await prisma.customerOrderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(Number(filled.unitCostKgs)).toBe(15);
    expect(Number(filled.lineCostTotalKgs)).toBe(15);
    await prisma.customerOrderLine.update({
      where: { id: line.id },
      data: { unitCostKgs: 11, lineCostTotalKgs: 10 },
    });
    expect(await fillMissingSalesCosts(actor, input, "cost-fill-conflict")).toEqual({
      updatedLines: 0,
    });
    const preserved = await prisma.customerOrderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(Number(preserved.unitCostKgs)).toBe(11);
    expect(Number(preserved.lineCostTotalKgs)).toBe(10);
  });
  it("reconciles discounted documents, return dates and historical costs without multiplying split payments", async () => {
    const f = await seedReportingFixture(prisma);
    const report = await getSalesReport(prisma, f.input, { now: f.now });
    expect(report.totals).toMatchObject({
      grossSalesKgs: 640,
      returnsKgs: 100,
      netSalesKgs: 540,
      knownCostKgs: 44,
      costKgs: null,
      grossProfitKgs: null,
      knownProfitKgs: 416,
      receiptCount: 3,
      returnCount: 1,
      lineCount: 5,
      unknownCostLines: 1,
      zeroCostLines: 1,
      coveragePercent: 80,
      discountKgs: 100,
      averageReceiptKgs: 213.33,
    });
    expect(report.items.find((row) => row.productId === f.tea.id)).toMatchObject({
      grossSalesKgs: 470,
      returnsKgs: 100,
      netSalesKgs: 370,
      costKgs: 44,
      grossProfitKgs: 326,
      quantitySold: 5,
      quantityReturned: 1,
    });
    expect(report.items.find((row) => row.productId === f.gift.id)).toMatchObject({
      costKgs: 0,
      grossProfitKgs: 90,
      marginPercent: 100,
      markupPercent: null,
    });
    expect(report.series.reduce((total, day) => total + day.netSalesKgs, 0)).toBe(540);
    expect(report.items.reduce((total, row) => total + row.netSalesKgs, 0)).toBe(540);
    await prisma.productCost.updateMany({
      where: { organizationId: f.org.id },
      data: { avgCostKgs: 12345 },
    });
    expect((await getSalesReport(prisma, f.input, { now: f.now })).totals).toEqual(report.totals);
  });
  it("uses one filtered population for every dimension and a complete export beyond the visible page", async () => {
    const f = await seedReportingFixture(prisma);
    for (const view of reportViews.filter((view) => view !== "costGaps")) {
      const report = await getSalesReport(prisma, { ...f.input, view }, { now: f.now });
      expect(report.totals.netSalesKgs, view).toBe(540);
      expect(
        report.items.reduce((sum, row) => sum + row.netSalesKgs, 0),
        view,
      ).toBe(540);
    }
    const page = await getSalesReport(prisma, { ...f.input, pageSize: 1 }, { now: f.now });
    const exported = await getSalesReport(
      prisma,
      { ...f.input, pageSize: 1, page: 2 },
      { now: f.now, exportAll: true },
    );
    expect(page.items).toHaveLength(1);
    expect(exported.items).toHaveLength(3);
    expect(exported.totals).toEqual(page.totals);
    const filtered = await getSalesReport(
      prisma,
      { ...f.input, category: "Чай", search: "историческая" },
      { now: f.now },
    );
    expect(filtered.totals).toMatchObject({
      netSalesKgs: 370,
      costKgs: 44,
      grossProfitKgs: 326,
      unknownCostLines: 0,
      discountKgs: 90,
    });
    const gaps = await getSalesReport(prisma, { ...f.input, view: "costGaps" }, { now: f.now });
    expect(gaps.items).toHaveLength(1);
    expect(gaps.items[0].documentId).toBe(f.uncostedSale.id);
  });
  it("keeps separate POS/order populations, preserves return-only periods, and scopes organizations and stores", async () => {
    const f = await seedReportingFixture(prisma);
    const pos = await getSalesReport(prisma, { ...f.input, channel: "pos" }, { now: f.now });
    expect(pos.totals).toMatchObject({ grossSalesKgs: 440, netSalesKgs: 340, receiptCount: 2 });
    const orders = await getSalesReport(prisma, { ...f.input, channel: "orders" }, { now: f.now });
    expect(orders.totals).toMatchObject({
      netSalesKgs: 200,
      costKgs: 24,
      grossProfitKgs: 176,
      returnCount: 0,
    });
    const returns = await getSalesReport(
      prisma,
      { ...f.input, dateFrom: "2026-09-03" },
      { now: f.now },
    );
    expect(returns.totals).toMatchObject({
      netSalesKgs: -100,
      costKgs: -10,
      grossProfitKgs: -90,
      marginPercent: null,
      averageReceiptKgs: null,
    });
    const scoped = await getSalesReport(
      prisma,
      { ...f.input, storeIds: [f.store.id, f.foreignStore.id] },
      { now: f.now },
    );
    expect(scoped.totals).toMatchObject({ netSalesKgs: 460, costKgs: 44, grossProfitKgs: 416 });
    expect(
      (await getSalesReport(prisma, { ...f.input, storeIds: [] }, { now: f.now })).totals
        .netSalesKgs,
    ).toBe(0);
  });
});

describeDb("manual costs from the sales report", () => {
  beforeEach(resetDatabase);
  it("groups repeated sales, preserves other stores, current costs, returns and recorded zeros", async () => {
    const f = await seedReportingFixture(prisma);
    const actor = { id: f.adminUser.id, organizationId: f.org.id };
    const scope = { dateFrom: f.input.dateFrom, dateTo: f.input.dateTo, storeId: f.otherStore.id };
    const extra = async (storeId: string, number: string) =>
      prisma.customerOrder.create({
        data: {
          organizationId: f.org.id,
          storeId,
          number,
          status: "COMPLETED",
          completedAt: f.order.completedAt,
          subtotalKgs: 120,
          totalKgs: 120,
          lines: {
            create: { productId: f.unknown.id, qty: 1.5, unitPriceKgs: 80, lineTotalKgs: 120 },
          },
        },
      });
    await extra(f.otherStore.id, "MORE");
    const untouched = await extra(f.store.id, "ELSEWHERE");
    const report = () =>
      getSalesReport(prisma, {
        ...f.input,
        storeIds: [f.otherStore.id],
        view: "costGaps",
        groupCostGaps: true,
      });
    const before = await report();
    expect(before.total).toBe(1);
    expect(before.items[0]).toMatchObject({ lineCount: 2, quantitySold: 2.5 });
    const edits = [
      {
        productId: f.unknown.id,
        variantKey: "BASE",
        revision: before.items[0]!.costRevision!,
        lines: 2,
        unitCost: 12.35,
      },
    ];
    await expect(
      fillMissingSalesCosts(actor, scope, "foreign", [
        ...edits,
        { ...edits[0]!, productId: f.gift.id },
      ]),
    ).rejects.toThrow("salesCostScopeChanged");
    expect((await report()).totals.unknownCostLines).toBe(2);
    await expect(fillMissingSalesCosts(actor, scope, "write", edits)).resolves.toEqual({
      updatedLines: 2,
    });
    expect((await report()).totals).toMatchObject({
      costKgs: 30.88,
      unknownCostLines: 0,
      grossProfitKgs: 169.12,
    });
    await expect(fillMissingSalesCosts(actor, scope, "repeat", edits)).rejects.toThrow(
      "salesCostScopeChanged",
    );
    expect(
      (
        await prisma.customerOrderLine.findFirstOrThrow({
          where: { customerOrderId: untouched.id },
        })
      ).unitCostKgs,
    ).toBeNull();
    expect(
      Number(
        (await prisma.productCost.findFirstOrThrow({ where: { productId: f.unknown.id } }))
          .avgCostKgs,
      ),
    ).toBe(77);
    expect((await getSalesReport(prisma, f.input)).totals).toMatchObject({
      zeroCostLines: 1,
      unknownCostLines: 1,
    });
  });

  it("keeps variants separate, refuses stale scope and unauthorized writes", async () => {
    const f = await seedReportingFixture(prisma);
    const actor = { id: f.adminUser.id, organizationId: f.org.id };
    const scope = { dateFrom: f.input.dateFrom, dateTo: f.input.dateTo };
    const v = await prisma.productVariant.create({
      data: { productId: f.unknown.id, name: "Dark", attributes: {} },
    });
    await prisma.customerOrderLine.create({
      data: {
        customerOrderId: f.uncostedSale.id,
        productId: f.unknown.id,
        qty: 1,
        unitPriceKgs: 10,
        lineTotalKgs: 10,
        variantId: v.id,
        variantKey: v.id,
      },
    });
    const report = () =>
      getSalesReport(prisma, { ...f.input, view: "costGaps", groupCostGaps: true });
    const rows = (await report()).items;
    expect(rows).toHaveLength(2);
    const edits = rows.map((row) => ({
      productId: f.unknown.id,
      variantKey: row.variantKey!,
      revision: row.costRevision!,
      lines: 1,
      unitCost: row.variantKey === "BASE" ? 20 : 30,
    }));
    await expect(
      fillMissingSalesCosts({ ...actor, organizationId: "other" }, scope, "bad", edits),
    ).rejects.toThrow("forbidden");
    await expect(
      fillMissingSalesCosts(actor, { ...scope, storeId: f.store.id }, "wrong-store", edits),
    ).rejects.toThrow("salesCostScopeChanged");
    await prisma.customerOrderLine.updateMany({ where: { variantKey: v.id }, data: { qty: 2 } });
    await expect(fillMissingSalesCosts(actor, scope, "stale", edits)).rejects.toThrow(
      "salesCostScopeChanged",
    );
    expect((await report()).total).toBe(2);
    await expect(
      fillMissingSalesCosts(
        actor,
        scope,
        "single",
        edits.filter((e) => e.variantKey === "BASE"),
      ),
    ).resolves.toEqual({ updatedLines: 1 });
    expect((await report()).items[0]?.variantKey).toBe(v.id);
  });

  it("allows only one concurrent correction and records the winning manual edit", async () => {
    const f = await seedReportingFixture(prisma);
    const actor = { id: f.adminUser.id, organizationId: f.org.id };
    const scope = { dateFrom: f.input.dateFrom, dateTo: f.input.dateTo };
    const [row] = (
      await getSalesReport(prisma, { ...f.input, view: "costGaps", groupCostGaps: true })
    ).items;
    const edit = {
      productId: f.unknown.id,
      variantKey: "BASE",
      revision: row!.costRevision!,
      lines: 1,
      unitCost: 21,
    };
    await expect(
      fillMissingSalesCosts({ ...actor, id: f.cashierUser.id }, scope, "cashier", [edit]),
    ).rejects.toThrow("forbidden");
    await expect(
      fillMissingSalesCosts(
        { ...actor, id: f.managerUser.id },
        { ...scope, storeId: f.otherStore.id },
        "manager",
        [edit],
      ),
    ).rejects.toThrow("storeAccessDenied");
    const outcomes = await Promise.allSettled(
      [21, 22].map((unitCost) =>
        fillMissingSalesCosts(actor, scope, "race-" + unitCost, [{ ...edit, unitCost }]),
      ),
    );
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const log = await prisma.auditLog.findMany({
      where: { organizationId: f.org.id, action: "SALES_MISSING_COST_FILLED" },
    });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actorId: f.adminUser.id,
      after: { source: "manual_unit_cost", count: 1 },
    });
  });

  it("leaves inconsistent costs and return lines read-only and exports the original documents", async () => {
    const f = await seedReportingFixture(prisma);
    await prisma.customerOrderLine.updateMany({
      where: { customerOrderId: f.sale.id, productId: f.tea.id },
      data: { unitCostKgs: 25 },
    });
    const scope = { ...f.input, view: "costGaps" as const, groupCostGaps: true };
    const report = await getSalesReport(prisma, scope);
    const blocked = report.items.filter((r) => r.productId === f.tea.id);
    expect(blocked).toHaveLength(2);
    expect(blocked.every((r) => r.costRevision === null)).toBe(true);
    const docs = await getSalesReport(prisma, scope, { exportAll: true });
    expect(docs.items.every((r) => !r.costRevision && !!r.documentId)).toBe(true);
  });
});
