import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { CatalogFilter } from "@/lib/mMarketCatalogPage";
import type { WorkspacePageInput } from "@/lib/mMarketWorkspacePage";
import { createDrafts } from "@/server/services/mMarketDrafts";
import { readCatalogPage, readCatalogSelection } from "@/server/services/mMarketCatalogPage";
import {
  readCatalogProjectionPage,
  readCatalogProjectionSelection,
  readProjectionWorkspaceAction,
  readProjectionWorkspacePage,
} from "@/server/services/mMarketCatalogProjection";
import {
  runMMarketCatalogProjectionJob,
  startCatalogProjection,
} from "@/server/services/mMarketCatalogProjectionJobs";
import { readWorkspaceAction, readWorkspacePage } from "@/server/services/mMarketWorkspacePage";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;
describeDb("MMarket projected catalog reads", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw Error("No external requests");
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("preserves filtered counts and exact workspace membership across indexed and snapshot readers", async () => {
    const { org, store, product, adminUser, managerUser } = await seedBase({ plan: "ENTERPRISE" });
    const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
    await prisma.mMarketBranchMapping.create({
      data: { orgId: org.id, storeId: store.id, mmarketBranchId: "101" },
    });
    const second = await prisma.product.create({
      data: {
        organizationId: org.id,
        sku: "WOR%K-2",
        name: "Second catalog item — Насос Өрүк \\_ 💧 c3J",
        unit: product.unit,
        baseUnitId: product.baseUnitId,
        storeProducts: { create: { organizationId: org.id, storeId: store.id, isActive: true } },
      },
    });
    await createDrafts(scope, [product.id]);
    const started = await startCatalogProjection(scope, { runImmediately: false });
    const projectionId = started.active!.id;
    await runMMarketCatalogProjectionJob({ jobId: projectionId });
    const filters: CatalogFilter[] = [
      { status: "all" },
      { status: "all", search: "catalog" },
      { status: "all", search: "%" },
      { status: "all", search: "\\_" },
      { status: "all", search: "НАСОС" },
      { status: "all", search: "ӨРҮК" },
      { status: "all", search: "Ө" },
      { status: "all", search: "💧" },
      { status: "all", search: "34" }, // hex substring of c3J across nibble boundaries
      { status: "all", search: "c3j", sort: "sku" },
      { status: "all", search: "НАСОС", storeId: store.id },
      { status: "all", search: "НАСОС", storeId: store.id, availableOnly: true },
      { status: "needsData", storeId: store.id },
      { status: "all", reason: "absent" },
      { status: "ready" },
    ];
    for (const filter of filters) {
      const input = { ...filter, page: 1, pageSize: 25 };
      const [snapshot, projection] = await Promise.all([
        readCatalogPage(scope, input),
        readCatalogProjectionPage(scope, projectionId, input),
      ]);
      expect(projection.rows.map((row) => row.productId).sort()).toEqual(
        snapshot.rows.map((row) => row.productId).sort(),
      );
      for (const field of [
        "total",
        "searchedCount",
        "readyCount",
        "includedCount",
        "scope",
        "supplierCount",
        "reasonCounts",
      ] as const)
        expect(projection[field]).toEqual(snapshot[field]);
      if (!filter.availableOnly && ["НАСОС", "ӨРҮК", "Ө", "💧", "\\_", "c3j"].includes(filter.search ?? ""))
        expect(projection.rows.map((row) => row.productId)).toEqual([second.id]);
      if (filter.search === "34")
        expect(projection.rows.map((row) => row.productId)).not.toContain(second.id);
    }
    const clamped = await readCatalogProjectionPage(scope, projectionId, {
      status: "all", search: "насос", sort: "sku", page: 99, pageSize: 1,
    });
    expect(clamped.page).toBe(1);
    expect(clamped.rows.map((row) => row.productId)).toEqual([second.id]);
    const snapshot = await readCatalogPage(scope, { status: "all", page: 1, pageSize: 25 });
    const snapshotSelection = (
      await readCatalogSelection(scope, {
        action: "prepare",
        snapshotId: snapshot.snapshotId,
        filters: { status: "all" },
      })
    ).scope!;
    const projectedSelection = (
      await readCatalogProjectionSelection(scope, projectionId, { status: "all" }, "prepare")
    ).scope!;
    const input: WorkspacePageInput = {
      selection: {
        snapshotId: snapshotSelection.snapshotId,
        selectionId: snapshotSelection.selectionId,
        count: snapshotSelection.count,
        filter: snapshotSelection.filters,
      },
      page: 1,
      pageSize: 25,
      search: "",
      filter: "all",
      checkpoint: [{ productId: second.id, action: "create", revision: 0, issue: "busy" }],
      failures: [],
    };
    const projected = {
      ...input,
      selection: {
        snapshotId: projectionId,
        selectionId: projectedSelection.selectionId,
        count: projectedSelection.count,
        projection: true as const,
        filter: projectedSelection.filters,
      },
    };
    for (const query of [
      {},
      { search: "Second" },
      { search: "НАСОС", checkpoint: [] },
      { search: "ӨРҮК" },
      { search: "\\_", checkpoint: [] },
      { search: "34", checkpoint: [] },
      { filter: "batchFailed" as const },
      { checkpoint: [] },
    ]) {
      const [expected, actual] = await Promise.all([
        readWorkspacePage(scope, { ...input, ...query }),
        readProjectionWorkspacePage(scope, projectionId, { ...projected, ...query }),
      ]);
      expect(actual.rows.map((row) => row.product.productId).sort()).toEqual(
        expected.rows.map((row) => row.product.productId).sort(),
      );
      for (const field of [
        "total",
        "catalogCount",
        "draftCount",
        "searchedCount",
        "failureCount",
        "counts",
        "actions",
        "prepareCount",
        "queue",
      ] as const)
        expect(actual[field]).toEqual(expected[field]);
    }
    const [snapshotAction, projectedAction] = await Promise.all([
      readWorkspaceAction(scope, {
        ...input,
        action: "resume",
        resumeAction: "create",
        failed: true,
        offset: 0,
        snapshotId: snapshot.snapshotId,
      }),
      readProjectionWorkspaceAction(scope, projectionId, {
        ...projected,
        action: "resume",
        resumeAction: "create",
        failed: true,
        offset: 0,
      }),
    ]);
    expect(projectedAction.slots).toEqual(snapshotAction.slots);
    await expect(
      readProjectionWorkspacePage({ ...scope, userId: managerUser.id }, projectionId, projected),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
