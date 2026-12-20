import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketReport, MarketRow } from "@/lib/mMarketBranches";

const preview = vi.hoisted(() => vi.fn());
vi.mock("@/server/services/mMarketDraftPreview", () => ({ previewDraftCatalog: preview }));
vi.mock("@/server/services/marketplaceSubscription", () => ({
  assertMarketplaceFeature: vi.fn(async () => true),
}));
vi.mock("@/server/redis", () => ({ getRedisPublisher: () => null }));

import {
  filterCatalogRows,
  getCurrentCatalogSnapshot,
  readCatalogPage,
  readCatalogSelection,
  readCatalogSelectionIds,
  readCatalogSnapshot,
  type CatalogSnapshot,
} from "@/server/services/mMarketCatalogPage";

const product = (id: string, name: string, rest: Partial<MarketRow> = {}): MarketRow => ({
  productId: id,
  sku: id,
  name,
  category: "Tools",
  lastExportedAt: null,
  barcodes: [],
  unavailable: [],
  missingPhotos: 0,
  selectedStores: [],
  exportedStores: [],
  storeIds: ["a"],
  image: "",
  reasons: [],
  revision: 1,
  draftSummary: undefined,
  branchOffers: [],
  price: 100,
  stock: [],
  ...rest,
});
const report = (
  rows: MarketRow[] = [
    product("one", "Tool One", { storeIds: ["a", "b"], selectedStores: ["a"], barcodes: ["7999"] }),
    product("two", "Tool Two", {
      storeIds: ["b"],
      unavailable: [{ storeId: "a", quantity: null }],
      missingPhotos: 1,
      reasons: ["missingPhotos"],
    }),
    product("three", "Other", { category: "", storeIds: ["a"] }),
  ],
): MarketReport => ({
  requiredPhotos: 1,
  rows,
  stores: [
    { id: "a", name: "A", branchId: "1", count: 2, passed: 2 },
    { id: "b", name: "B", branchId: "2", count: 2, passed: 1 },
  ],
  unavailableSelections: [],
  limited: false,
  duplicate: false,
  omitted: 0,
  passed: 2,
  workspaceMatches: undefined,
});
const scope = () => ({
  organizationId: crypto.randomUUID(),
  userId: "operator",
  storeIds: null,
});
const fixture = (): CatalogSnapshot => ({
  id: crypto.randomUUID(),
  capturedAt: new Date().toISOString(),
  generatedAt: new Date().toISOString(),
  report: report(),
});

describe("MMarket paged catalog", () => {
  beforeEach(() => {
    preview.mockReset();
    preview.mockResolvedValue({ report: report() });
  });

  it("preserves catalog-wide facets and the chosen branch's unavailable listings", () => {
    const data = fixture();
    const filtered = filterCatalogRows(data, { storeId: "a", status: "all" });
    expect(filtered.rows.map((row) => row.productId)).toEqual(["one", "two", "three"]);
    expect(filtered.rows[1]).toMatchObject({
      price: null,
      reasons: ["unavailable", "missingPhotos"],
    });
    expect(filtered).toMatchObject({
      searchedCount: 3,
      readyCount: 2,
      includedCount: 1,
      categories: ["", "Tools"],
      reasonCounts: { unavailable: 1, missingPhotos: 1 },
    });
    expect(
      filterCatalogRows(data, {
        storeId: "a",
        status: "all",
        availableOnly: true,
      }).rows.map((row) => row.productId),
    ).toEqual(["one", "three"]);
    expect(
      filterCatalogRows(data, {
        status: "all",
        search: "7999",
      }).rows.map((row) => row.productId),
    ).toEqual(["one"]);
    expect(
      filterCatalogRows(data, {
        status: "all",
        category: "",
      }).rows.map((row) => row.productId),
    ).toEqual(["three"]);
  });

  it("reuses the catalog generation and returns only the requested rows", async () => {
    const current = scope();
    const [first, second] = await Promise.all([
      readCatalogPage(current, { page: 1, pageSize: 1, status: "all" }),
      readCatalogPage(current, { page: 2, pageSize: 1, status: "all" }),
    ]);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith(current, false, true, true, true, undefined, 6000);
    expect(first.snapshotId).toBe(second.snapshotId);
    expect(first.rows.map((row) => row.productId)).toEqual(["one"]);
    expect(second.rows.map((row) => row.productId)).toEqual(["two"]);
    expect(first.total).toBe(3);
    expect(first.scope).toEqual({ products: 3, pairs: 5, available: 4, toAdd: 2, storeCount: 2 });
    expect(first.rows[0].draftSummary).toBeUndefined();
  });

  it("coalesces forced refreshes while allowing a newer generation after a mutation", async () => {
    const current = scope();
    let finish!: (result: { report: MarketReport }) => void;
    preview.mockImplementationOnce(
      () =>
        new Promise<{ report: MarketReport }>((resolve) => {
          finish = resolve;
        }),
    );
    const old = getCurrentCatalogSnapshot(current, true);
    await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    const a = getCurrentCatalogSnapshot(current, true);
    const b = getCurrentCatalogSnapshot(current, true);
    await Promise.resolve();
    expect(preview).toHaveBeenCalledTimes(1);
    finish({ report: report() });
    const [before, after, same] = await Promise.all([old, a, b]);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(after.id).not.toBe(before.id);
    expect(same.id).toBe(after.id);
  });

  it("paginates explicitly requested ready pairs and supplier photo rows", async () => {
    const current = scope();
    const snapshot = await getCurrentCatalogSnapshot(current);
    const input = { filters: { status: "all" as const }, snapshotId: snapshot.id, limit: 1 };
    const first = await readCatalogSelection(current, { ...input, action: "selectReady" });
    const second = await readCatalogSelection(current, {
      ...input,
      action: "selectReady",
      offset: first.nextOffset!,
    });
    expect(first).toMatchObject({
      count: 2,
      nextOffset: 1,
      additions: [{ storeId: "b", productIds: ["one"] }],
    });
    expect(second).toMatchObject({
      count: 2,
      nextOffset: null,
      additions: [{ storeId: "a", productIds: ["three"] }],
    });
    expect(await readCatalogSelection(current, { ...input, action: "photos" })).toMatchObject({
      count: 1,
      nextOffset: null,
      photos: [{ sku: "two", name: "Tool Two", barcodes: [], missingPhotos: 1 }],
    });
    await expect(
      readCatalogSelection(current, {
        ...input,
        action: "prepare",
        filters: { status: "all", storeId: "removed" },
      }),
    ).rejects.toThrow();
    await expect(
      readCatalogSnapshot({ ...current, storeIds: ["a"] }, snapshot.id),
    ).rejects.toThrow();
  });

  it("pins exact prepared IDs independently of changing or evicted catalog generations", async () => {
    const current = scope();
    const original = await getCurrentCatalogSnapshot(current);
    const { scope: selection } = await readCatalogSelection(current, {
      snapshotId: original.id,
      filters: { status: "all" },
      action: "prepare",
    });
    expect(selection).toMatchObject({ count: 3, filters: { status: "all" } });
    expect(await readCatalogSelectionIds(current, selection!.selectionId)).toEqual([
      "one",
      "two",
      "three",
    ]);
    preview.mockResolvedValue({ report: report([product("new", "New listing")]) });
    for (let refresh = 0; refresh < 34; refresh++) await getCurrentCatalogSnapshot(current, true);
    await expect(readCatalogSnapshot(current, original.id)).rejects.toThrow();
    expect(await readCatalogSelectionIds(current, selection!.selectionId)).toEqual([
      "one",
      "two",
      "three",
    ]);
    await expect(
      readCatalogSelectionIds({ ...current, userId: "another" }, selection!.selectionId),
    ).rejects.toThrow();
    await expect(
      readCatalogSelectionIds({ ...current, storeIds: ["a"] }, selection!.selectionId),
    ).rejects.toThrow();
  });
});
