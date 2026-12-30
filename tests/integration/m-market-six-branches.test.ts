import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MMarketSellerSnapshot } from "@/lib/mMarketSeller";
import { prisma } from "@/server/db/prisma";
import {
  __resetMMarketCooldownForTests,
  requestMMarketExport,
  runMMarketExportJob,
  runMMarketPreflight,
  updateMMarketBranchMappings,
  updateMMarketConnection,
  updateMMarketProductSelection,
} from "@/server/services/mMarket";
import { previewDraftCatalog } from "@/server/services/mMarketDraftPreview";
import { createDrafts, editDraft, readDraft } from "@/server/services/mMarketDrafts";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

// Keep the catalog, queue and worker real. No media storage or marketplace I/O.
vi.mock("@/server/services/mMarketPhotos", () => ({
  prepareMMarketPhotos: async (_org: string, products: unknown[]) => products,
}));
const receiver = vi.fn(async (_url: unknown, init?: RequestInit) => {
  if (init?.method !== "POST") throw new Error("Unexpected outbound request");
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});

const branches = ["0061", "0008", "0035", "0019", "0004", "0024"];
const quantities = [9, 11, 27, 1, 56, 4];
const stock = branches
  .map((branch_id, i) => ({ branch_id, quantity: quantities[i] }))
  .sort((a, b) => a.branch_id.localeCompare(b.branch_id));
const price = 125.45;
const listingTitle = "Тестовый фонарь ABC для витрины";
const seller = (rows: MMarketSellerSnapshot["rows"] = []): MMarketSellerSnapshot => ({
  capturedAt: new Date().toISOString(),
  complete: true,
  rows,
});

async function fixture() {
  const { org, product, store, adminUser } = await seedBase({ plan: "ENTERPRISE" });
  const organizationId = org.id;
  const productId = product.id;
  const scope = { organizationId, userId: adminUser.id, storeIds: null };
  const action = { organizationId, actorId: adminUser.id, requestId: "six-branch-test" };
  const stores = [store];
  for (let i = 1; i < branches.length; i++) {
    stores.push(
      await prisma.store.create({ data: { organizationId, name: "Branch " + i, code: "B" + i } }),
    );
  }
  await prisma.product.update({
    where: { id: productId },
    data: {
      basePriceKgs: price,
      photoUrl: "https://cdn.example.com/images/test-1.jpg",
    },
  });
  await prisma.storeProduct.createMany({
    data: stores.slice(1).map(({ id }) => ({ organizationId, productId, storeId: id })),
  });
  await prisma.inventorySnapshot.createMany({
    data: stores.map(({ id }, i) => ({ storeId: id, productId, onHand: quantities[i] })),
  });
  const source = () =>
    prisma.$transaction([
      prisma.product.findUniqueOrThrow({ where: { id: productId } }),
      prisma.inventorySnapshot.findMany({ where: { productId }, orderBy: { storeId: "asc" } }),
      prisma.storePrice.findMany({ where: { productId }, orderBy: { storeId: "asc" } }),
      prisma.storeProduct.findMany({ where: { productId }, orderBy: { storeId: "asc" } }),
    ]);
  const before = await source();
  await updateMMarketConnection({ ...action, environment: "DEV", apiToken: "local-only-test" });
  await updateMMarketBranchMappings({
    ...action,
    mappings: stores.map(({ id }, i) => ({ storeId: id, mmarketBranchId: branches[i] })),
  });
  for (const { id: storeId } of stores) {
    await updateMMarketProductSelection({
      ...action,
      storeId,
      productIds: [productId],
      included: true,
    });
  }

  await createDrafts(scope, [productId]);
  const draft = await readDraft(scope, productId);
  await editDraft(scope, {
    productId,
    hash: draft.hash,
    revision: draft.revision,
    categoryId: 4273,
    content: {
      category: "Фонари",
      description: "Этот тестовый карманный фонарь имеет очень прочный металлический корпус.",
      type: "фонарь",
      color: "серый",
      model: "ABC",
      manufacturer: "Test Factory",
    },
    listing: { listingTitle, photoUrls: [] },
  });
  const remote = stock.map((entry) => ({ ...entry, sku: product.sku, price }));
  return {
    scope,
    stores,
    productId,
    sku: product.sku,
    source,
    before,
    remote,
    action: { ...action, storeId: stores[2].id },
  };
}

const describeDb = shouldRunDbTests ? describe : describe.skip;
describeDb("MMarket shared listing and six independent offers", () => {
  beforeEach(async () => {
    await resetDatabase();
    __resetMMarketCooldownForTests();
    receiver.mockClear();
    vi.stubGlobal("fetch", receiver);
    vi.stubEnv("MMARKET_SPECS_KEYS_ENDPOINT_DEV", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("preserves six exact branch IDs and quantities through filtered preview, queue and worker", async () => {
    const { scope, stores, productId, sku, source, before, action } = await fixture();
    const { organizationId, storeId } = action;
    expect(await createDrafts(scope, [productId])).toEqual({ created: 0 });
    const { report } = await previewDraftCatalog(scope, false, true);
    expect(report.rows).toHaveLength(1);
    expect(report.stores.map((store) => store.count)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(report.rows[0].branchOffers).toHaveLength(6);
    for (const [i, store] of stores.entries()) {
      expect(report.rows[0].branchOffers).toContainEqual(
        expect.objectContaining({ storeId: store.id, quantity: quantities[i], price }),
      );
    }

    const restricted = await previewDraftCatalog({ ...scope, storeIds: [storeId] }, false, true);
    expect(restricted.report.limited).toBe(true);
    expect(restricted.report.rows[0].branchOffers).toHaveLength(1);
    expect(restricted.candidate).toBeNull();

    const snapshot = seller();
    const check = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(check).toMatchObject({
      canExport: true,
      coverage: { status: "matched", added: 6 },
      listings: [{ sku, name: listingTitle, price, stock }],
    });
    const other = await runMMarketPreflight(organizationId, stores[5].id, snapshot);
    expect(other.listings).toEqual(check.listings);
    expect(receiver).not.toHaveBeenCalled();

    const { job } = await requestMMarketExport({
      ...action,
      snapshot,
      fingerprint: check.fingerprint,
    });
    await runMMarketExportJob({ jobId: job.id });
    await runMMarketExportJob({ jobId: job.id });
    expect(receiver).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(receiver.mock.calls[0][1]?.body));
    expect(payload.products).toMatchObject([{ sku, name: listingTitle, price, stock }]);
    expect(payload.products[0].images).toHaveLength(1);
    const history = await prisma.mMarketIncludedProduct.findMany({
      where: { orgId: organizationId, productId, lastExportedAt: { not: null } },
      select: { storeId: true, sentSku: true, sentBranchId: true },
    });
    expect(history).toHaveLength(6);
    for (const [i, store] of stores.entries()) {
      expect(history).toContainEqual({
        storeId: store.id,
        sentSku: sku,
        sentBranchId: branches[i],
      });
    }
    expect(await source()).toEqual(before);
  });

  it("excludes placeholder prices without changing six source offers or omitting history", async () => {
    const { scope, action, source, productId, sku, remote } = await fixture();
    const { organizationId, storeId } = action;
    await prisma.product.update({ where: { id: productId }, data: { basePriceKgs: 1 } });
    const before = await source();
    const { report } = await previewDraftCatalog(scope, false, true);
    expect(report.rows[0]).toMatchObject({ price: 1, reasons: ["suspiciousPrice"] });
    expect(report.stores.map((s) => s.passed)).toEqual([0, 0, 0, 0, 0, 0]);
    const snapshot = seller(remote);
    const check = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(check).toMatchObject({
      canExport: false,
      canExportReady: false,
      listings: [],
      failedProducts: [{ sku, issues: ["SUSPICIOUS_PRICE"] }],
    });
    expect(check.coverage.omitted).toHaveLength(6);
    await expect(
      requestMMarketExport({
        ...action,
        snapshot,
        mode: "READY_ONLY",
        fingerprint: check.fingerprint,
      }),
    ).rejects.toThrow("mMarketPreflightFailed");
    expect(await source()).toEqual(before);
    expect(receiver).not.toHaveBeenCalled();
  });

  it("rejects a queued export if a normal price became a placeholder", async () => {
    const { action, productId, source } = await fixture();
    const snapshot = seller();
    const check = await runMMarketPreflight(action.organizationId, action.storeId, snapshot);
    const { job } = await requestMMarketExport({
      ...action,
      snapshot,
      fingerprint: check.fingerprint,
    });
    await prisma.product.update({ where: { id: productId }, data: { basePriceKgs: 0.99 } });
    const before = await source();
    await expect(runMMarketExportJob({ jobId: job.id })).rejects.toThrow("mMarketPreflightFailed");
    expect(receiver).not.toHaveBeenCalled();
    expect(await source()).toEqual(before);
  });

  it("invalidates stale prices and reports a conflict or missing price outside the selected store", async () => {
    const { action, scope, stores, productId, remote } = await fixture();
    const { organizationId, storeId } = action;
    const snapshot = seller(remote);
    const check = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(check.coverage.unchanged).toBe(6);
    await prisma.product.update({ where: { id: productId }, data: { basePriceKgs: 145.75 } });
    await expect(
      requestMMarketExport({ ...action, snapshot, fingerprint: check.fingerprint }),
    ).rejects.toThrow("mMarketPreflightFailed");
    const fresh = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(fresh.coverage.changed).toBe(6);
    expect(fresh.listings).toMatchObject([{ price: 145.75, stock }]);

    await prisma.storePrice.create({
      data: { organizationId, storeId: stores[5].id, productId, priceKgs: 155 },
    });
    const conflict = await previewDraftCatalog(scope, false, true);
    expect(conflict.report.rows[0].reasons).toContain("priceConflict");
    expect(conflict.report.rows[0].price).toBeNull();
    expect(conflict.report.rows[0].branchOffers).toContainEqual(
      expect.objectContaining({ storeId: stores[5].id, price: 155 }),
    );
    expect(await runMMarketPreflight(organizationId, storeId, snapshot)).toMatchObject({
      canExport: false,
      canExportReady: false,
    });
    await prisma.product.update({ where: { id: productId }, data: { basePriceKgs: null } });
    const missing = await previewDraftCatalog(scope, false, true);
    expect(missing.report.rows[0].reasons).toContain("missingPrice");
    expect(missing.candidate).toBeNull();
    expect(receiver).not.toHaveBeenCalled();
  });

  it("exports a previously published branch with its own price while other branches lack prices", async () => {
    const { action, scope, stores, productId, sku, source } = await fixture();
    const { organizationId, storeId } = action;
    const published = stores[2];
    for (const store of stores.filter(({ id }) => id !== published.id)) {
      await updateMMarketProductSelection({
        ...action,
        storeId: store.id,
        productIds: [productId],
        included: false,
      });
    }
    await prisma.mMarketIncludedProduct.updateMany({
      where: { orgId: organizationId, storeId: published.id, productId },
      data: {
        lastExportedAt: new Date(Date.now() - 10000),
        sentSku: sku,
        sentBranchId: branches[2],
      },
    });
    await prisma.product.update({ where: { id: productId }, data: { basePriceKgs: null } });
    await prisma.storePrice.create({
      data: { organizationId, storeId: published.id, productId, priceKgs: price },
    });
    const before = await source();
    const full = await previewDraftCatalog(scope, false, true);
    expect(full.report.rows[0].reasons).toContain("missingPrice");
    const snapshot = seller([{ sku, branch_id: branches[2], quantity: quantities[2], price: 150 }]);
    const review = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(review).toMatchObject({
      omitted: 0,
      canExport: true,
      coverage: { status: "matched", changed: 1 },
      listings: [{ sku, price, stock: [{ branch_id: branches[2], quantity: quantities[2] }] }],
    });
    await updateMMarketProductSelection({
      ...action,
      storeId: stores[0].id,
      productIds: [productId],
      included: true,
    });
    const blocked = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(blocked).toMatchObject({ canExport: false, canExportReady: false, omitted: 1 });
    expect(blocked.failedProducts[0].issues).toContain("MISSING_PRICE");
    expect(await source()).toEqual(before);
    expect(receiver).not.toHaveBeenCalled();
  });

  it("keeps unexported selections visible and requires an explicit decision when a branch loses stock", async () => {
    const { scope, action, stores, productId, sku, source } = await fixture();
    const { organizationId, storeId } = action;
    const snapshot = seller();
    const prior = await runMMarketPreflight(organizationId, storeId, snapshot);
    const zero = { storeId: stores[0].id, productId };
    const missing = { storeId: stores[1].id, productId };
    await prisma.inventorySnapshot.updateMany({ where: zero, data: { onHand: 0 } });
    await prisma.inventorySnapshot.deleteMany({ where: missing });
    const before = await source();

    const { report, candidate } = await previewDraftCatalog(scope, false, true);
    expect(candidate).toBeNull();
    expect(report.rows[0].selectedStores).toHaveLength(6);
    expect(report.rows[0].exportedStores).toEqual([]);
    expect(report.rows[0].storeIds).toHaveLength(4);
    expect(report.unavailableSelections).toHaveLength(2);
    expect(report.unavailableSelections).toEqual(
      expect.arrayContaining([
        { ...zero, sku, wasExported: false, quantity: 0, outsideAssortment: false },
        { ...missing, sku, wasExported: false, quantity: null, outsideAssortment: false },
      ]),
    );
    const local = await previewDraftCatalog({ ...scope, storeIds: [storeId] }, false, true);
    expect(local.report.unavailableSelections).toEqual([]);
    expect(local.report.rows[0].selectedStores).toEqual([storeId]);

    const blocked = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(blocked.fingerprint).not.toBe(prior.fingerprint);
    expect(blocked.unavailableSelections).toEqual(report.unavailableSelections);
    expect(blocked).toMatchObject({
      canExport: false,
      canExportReady: false,
      omitted: 0,
      listings: [],
    });
    for (const mode of ["ALL_INCLUDED", "READY_ONLY"] as const) {
      await expect(
        requestMMarketExport({ ...action, mode, snapshot, fingerprint: blocked.fingerprint }),
      ).rejects.toThrow("mMarketPreflightFailed");
    }
    expect(await prisma.mMarketExportJob.count()).toBe(0);
    await updateMMarketProductSelection({
      ...action,
      storeId: zero.storeId,
      productIds: [productId],
      included: false,
    });
    const one = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(one.fingerprint).not.toBe(blocked.fingerprint);
    expect(one.unavailableSelections).toMatchObject([{ ...missing, quantity: null }]);
    await updateMMarketProductSelection({
      ...action,
      storeId: missing.storeId,
      productIds: [productId],
      included: false,
    });
    const accepted = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(accepted).toMatchObject({ canExport: true, unavailableSelections: [] });
    const retained = stock.filter((entry) => !branches.slice(0, 2).includes(entry.branch_id));
    expect(accepted.listings[0].stock).toEqual(retained);
    expect(await source()).toEqual(before);

    // Restoring stock later must not revive withdrawn selections.
    await prisma.inventorySnapshot.updateMany({ where: zero, data: { onHand: 2 } });
    await prisma.inventorySnapshot.create({ data: { ...missing, onHand: 1 } });
    expect(
      (await runMMarketPreflight(organizationId, storeId, snapshot)).listings[0].stock,
    ).toEqual(retained);
    expect(receiver).not.toHaveBeenCalled();
  });

  it("allows removing a disconnected assortment selection only from the owning store", async () => {
    const { scope, action, stores, productId, sku } = await fixture();
    const storeId = stores[0].id;
    await prisma.storeProduct.updateMany({
      where: { storeId, productId },
      data: { isActive: false },
    });
    const { report, candidate } = await previewDraftCatalog(scope, false, true);
    expect(candidate).toBeNull();
    expect(report.unavailableSelections).toEqual([
      { sku, storeId, productId, quantity: null, wasExported: false, outsideAssortment: true },
    ]);
    const input = { ...action, storeId, productIds: [productId] };
    await updateMMarketProductSelection({ ...input, included: false });
    await expect(updateMMarketProductSelection({ ...input, included: true })).rejects.toThrow(
      "productNotFound",
    );
    expect(await prisma.mMarketIncludedProduct.count({ where: { productId } })).toBe(5);
    expect((await previewDraftCatalog(scope, true)).candidate?.products[0].stock).toHaveLength(5);
    await prisma.storeProduct.updateMany({ where: { productId }, data: { isActive: false } });
    const detached = await previewDraftCatalog(scope, true);
    expect(detached.report.rows).toEqual([]);
    expect(detached.report.unavailableSelections).toHaveLength(5);
    expect(
      detached.report.unavailableSelections.every(
        (row) => row.sku === sku && row.outsideAssortment,
      ),
    ).toBe(true);
    const blocked = await runMMarketPreflight(action.organizationId, action.storeId, seller());
    expect(blocked.summary.productsConsidered).toBe(1);
    expect(blocked.blockers.byCode.NO_PRODUCTS_SELECTED).toBeUndefined();
    expect(blocked.canExportReady).toBe(false);
    expect(receiver).not.toHaveBeenCalled();
  });

  it("keeps unknown separate from zero and protects a previously published branch", async () => {
    const { scope, action, sku, stores, productId, remote } = await fixture();
    const { organizationId, storeId } = action;
    const previous = { storeId: stores[0].id, productId };
    await prisma.mMarketIncludedProduct.updateMany({
      where: { ...previous, orgId: organizationId },
      data: {
        sentSku: sku,
        sentBranchId: branches[0],
        lastExportedAt: new Date(Date.now() - 10000),
      },
    });
    await prisma.inventorySnapshot.updateMany({ where: previous, data: { onHand: 0 } });
    await prisma.inventorySnapshot.deleteMany({ where: { storeId: stores[1].id, productId } });
    const { report, candidate } = await previewDraftCatalog(scope, false, true);
    expect(report.rows[0].branchOffers).toHaveLength(6);
    expect(report.rows[0].branchOffers).toContainEqual(
      expect.objectContaining({ storeId: stores[0].id, quantity: 0 }),
    );
    expect(report.rows[0].branchOffers).toContainEqual(
      expect.objectContaining({ storeId: stores[1].id, quantity: null }),
    );
    expect(report.rows[0].stock).toEqual(
      stock.filter((offer) => !branches.slice(0, 2).includes(offer.branch_id)),
    );
    expect(report.omitted).toBe(0);
    expect(report.rows[0].exportedStores).toEqual([previous.storeId]);
    expect(report.unavailableSelections).toEqual([
      expect.objectContaining({ storeId: stores[1].id, quantity: null, wasExported: false }),
    ]);
    await expect(
      updateMMarketProductSelection({
        ...action,
        storeId: previous.storeId,
        productIds: [productId],
        included: false,
      }),
    ).rejects.toThrow("mMarketPreflightFailed");
    expect(candidate).toBeNull();

    const snapshot = seller(remote);
    const check = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(check).toMatchObject({
      omitted: 0,
      unavailableSelections: [{ storeId: stores[1].id, quantity: null }],
      canExport: false,
      canExportReady: false,
    });
    await expect(
      requestMMarketExport({
        ...action,
        snapshot,
        mode: "READY_ONLY",
        fingerprint: check.fingerprint,
      }),
    ).rejects.toThrow("mMarketPreflightFailed");
    expect(receiver).not.toHaveBeenCalled();
  });

  it("retains an exact published zero and rejects missing, negative and mismatched branch records", async () => {
    const { scope, action, sku, stores, productId, remote, source } = await fixture();
    const where = { productId, storeId: stores[0].id };
    const { organizationId, storeId } = action;
    await prisma.mMarketIncludedProduct.updateMany({
      where,
      data: {
        sentSku: sku,
        sentBranchId: branches[0],
        lastExportedAt: new Date(Date.now() - 1000),
      },
    });
    await prisma.inventorySnapshot.updateMany({ where, data: { onHand: 0 } });
    const before = await source();
    const plan = await runMMarketPreflight(organizationId, storeId, seller(remote));
    expect(plan).toMatchObject({
      canExport: true,
      omitted: 0,
      coverage: { changed: 1, unchanged: 5 },
      unavailableSelections: [],
    });
    expect(plan.listings[0].stock).toEqual(
      stock.map((p) => (p.branch_id === branches[0] ? { ...p, quantity: 0 } : p)),
    );
    expect(
      (await previewDraftCatalog(scope, false, true)).report.stores.find(
        (s) => s.id === where.storeId,
      )?.count,
    ).toBe(0);
    expect(await source()).toEqual(before);
    expect(
      (
        await runMMarketPreflight(
          organizationId,
          storeId,
          seller(remote.filter((r) => r.branch_id !== branches[0])),
        )
      ).canExport,
    ).toBe(false);
    await prisma.mMarketIncludedProduct.updateMany({ where, data: { sentBranchId: "other" } });
    expect((await runMMarketPreflight(organizationId, storeId, seller(remote))).canExport).toBe(
      false,
    );
    await prisma.mMarketIncludedProduct.updateMany({ where, data: { sentBranchId: branches[0] } });
    await prisma.inventorySnapshot.updateMany({
      where,
      data: { allowNegativeStock: true, onHand: -2 },
    });
    expect((await runMMarketPreflight(organizationId, storeId, seller(remote))).canExport).toBe(
      false,
    );
    await prisma.inventorySnapshot.deleteMany({ where });
    expect((await runMMarketPreflight(organizationId, storeId, seller(remote))).canExport).toBe(
      false,
    );
    expect(receiver).not.toHaveBeenCalled();
  });
  it.each([
    [3928, "Детекторы проводки, труб и конструкций", "Счётчик воды", "Счётчик воды 15 мм"],
    [3949, "Комплектующие для смесителей", "Сварной кран", "Сварной кран 80"],
    [3949, "Комплектующие для смесителей", "Тройник", "Тройник сварной 20"],
  ] as const)(
    "requires a separate decision for unchanged legacy %s / %s / %s and never expands to new branches",
    async (categoryId, category, type, listingTitle) => {
      const { action, sku, stores, productId, remote } = await fixture();
      const { organizationId, storeId } = action;
      await prisma.mMarketDraft.updateMany({
        where: { organizationId, productId },
        data: {
          category,
          categoryId,
          type,
          listingTitle,
          updatedAt: new Date(Date.now() - 60000),
        },
      });
      const check = () => runMMarketPreflight(organizationId, storeId, seller(remote));
      expect((await check()).canExport).toBe(false);
      for (const [i, store] of stores.entries()) {
        await prisma.mMarketIncludedProduct.updateMany({
          where: { productId, storeId: store.id },
          data: {
            sentSku: sku,
            sentBranchId: branches[i],
            lastExportedAt: new Date(Date.now() - 10000),
          },
        });
        if (i === 4) expect((await check()).canExport).toBe(false);
      }
      const snapshot = seller(remote);
      const plan = await runMMarketPreflight(organizationId, storeId, snapshot);
      expect(plan).toMatchObject({
        canExport: true,
        omitted: 0,
        listings: [{ sku, retainedCategory: category }],
      });
      await expect(
        requestMMarketExport({ ...action, snapshot, fingerprint: plan.fingerprint }),
      ).rejects.toThrow("mMarketPreflightFailed");
      expect(await prisma.mMarketExportJob.count()).toBe(0);
      await prisma.mMarketDraft.updateMany({
        where: { organizationId, productId },
        data: { updatedAt: new Date() },
      });
      expect((await check()).canExport).toBe(false);
      expect(receiver).not.toHaveBeenCalled();
    },
  );
  it("blocks a missing seller statement and a seller-only branch of the same SKU", async () => {
    const { action, remote, sku } = await fixture();
    const { organizationId, storeId } = action;
    expect(await runMMarketPreflight(organizationId, storeId)).toMatchObject({
      canExport: false,
      canExportReady: false,
      coverage: { status: "required" },
    });
    const unknown = { sku, branch_id: "0099" };
    const snapshot = seller([...remote, { ...unknown, price, quantity: 12 }]);
    const check = await runMMarketPreflight(organizationId, storeId, snapshot);
    expect(check).toMatchObject({
      canExport: false,
      canExportReady: false,
      coverage: { status: "omitted", omitted: [unknown], unchanged: 6 },
    });
    await expect(
      requestMMarketExport({
        ...action,
        snapshot,
        mode: "READY_ONLY",
        fingerprint: check.fingerprint,
      }),
    ).rejects.toThrow("mMarketPreflightFailed");
    expect(await prisma.mMarketExportJob.count()).toBe(0);
    expect(receiver).not.toHaveBeenCalled();
  });
});
