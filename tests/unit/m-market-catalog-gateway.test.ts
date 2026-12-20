import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  size: vi.fn(),
  live: vi.fn(),
  page: vi.fn(),
  pinned: vi.fn(),
  assertPinnedCurrent: vi.fn(),
  selection: vi.fn(),
  snapshot: vi.fn(),
  status: vi.fn(),
  start: vi.fn(),
  projectedPage: vi.fn(),
  projectedSelection: vi.fn(),
  TooLarge: class extends Error {},
}));
vi.mock("@/server/services/mMarketCatalogProjectionSource", () => ({
  catalogProjectionSize: mocks.size,
  readLiveCatalogPage: mocks.live,
}));
vi.mock("@/server/services/mMarketCatalogPage", () => ({
  MAX_CATALOG_SNAPSHOT_PRODUCTS: 6000,
  readCatalogPage: mocks.page,
  findPinnedCatalogSnapshot: mocks.pinned,
  assertPinnedDraftsCurrent: mocks.assertPinnedCurrent,
  readCatalogSelection: mocks.selection,
  getCurrentCatalogSnapshot: mocks.snapshot,
}));
vi.mock("@/server/services/mMarketCatalogProjectionJobs", () => ({
  readCatalogProjectionStatus: mocks.status,
  startCatalogProjection: mocks.start,
}));
vi.mock("@/server/services/mMarketCatalogProjection", () => ({
  readCatalogProjectionPage: mocks.projectedPage,
  readCatalogProjectionSelection: mocks.projectedSelection,
}));
vi.mock("@/server/services/mMarketPreparation", () => ({
  MMarketSnapshotTooLargeError: mocks.TooLarge,
}));
vi.mock("@/server/jobs/background", () => ({ keepBackgroundTaskAlive: () => undefined }));
vi.mock("@/lib/productMedia", () => ({ resolveProductMediaUrls: () => ({ thumbnailUrl: null }) }));

import {
  readMMarketCatalogPage,
  readMMarketCatalogSelection,
} from "@/server/services/mMarketCatalogGateway";

const pageInput = { status: "all" as const, page: 1, pageSize: 25 };
const exact = { rows: [], total: 4_952, readyCount: 29, snapshotId: "bridge" };
const date = new Date();
const ready = {
  id: "durable",
  completedAt: date,
  expiresAt: new Date(date.getTime() + 60_000),
  capturedAt: date,
  refreshRequestedAt: null,
};
const active = { id: "building", status: "BUILDING", capturedAt: date };
let n = 0;
const scope = () => ({ organizationId: `org_${++n}`, storeIds: null, userId: "owner" });
const status = (r: unknown = null, a: unknown = null) => ({ ready: r, active: a, failed: null });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.size.mockResolvedValue(4952);
  mocks.page.mockResolvedValue(exact);
  mocks.status.mockResolvedValue(status());
  mocks.start.mockResolvedValue(status(null, active));
  mocks.pinned.mockResolvedValue(null);
  mocks.assertPinnedCurrent.mockResolvedValue(undefined);
  mocks.projectedPage.mockResolvedValue({ ...exact, snapshotId: "durable" });
  mocks.live.mockResolvedValue({ rows: [], stores: [], total: 6001, page: 1 });
});

describe("MMarket bounded cold catalog", () => {
  it("returns exact counts and actionable snapshot before queuing projection", async () => {
    const s = scope();
    const first = await readMMarketCatalogPage(s, pageInput);
    expect(first).toMatchObject({ ...exact, projectionPending: true });
    expect(first.projectionStatus).toBeUndefined();
    expect(mocks.page.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.start.mock.invocationCallOrder[0]!,
    );
    expect(mocks.start).toHaveBeenCalledTimes(1);
    mocks.status.mockResolvedValue(status(null, active));
    expect(await readMMarketCatalogPage(s, pageInput)).toMatchObject({ projectionPending: true });
    expect(mocks.start).toHaveBeenCalledTimes(1);
    mocks.status.mockResolvedValue(status(ready));
    expect(await readMMarketCatalogPage(s, pageInput)).toMatchObject({
      snapshotId: "durable",
      projectionStatus: { state: "READY" },
    });
  });

  it("uses a fresh exact snapshot until a stale durable view is refreshed", async () => {
    const s = scope();
    const old = { ...ready, completedAt: new Date(date.getTime() - 6 * 60_000) };
    mocks.status.mockResolvedValue(status(old));
    const view = await readMMarketCatalogPage(s, pageInput);
    expect(view.snapshotId).toBe("bridge");
    expect(mocks.start).toHaveBeenCalledWith(s, { refresh: true, followupOf: "durable" });
    mocks.status.mockResolvedValue(status(old, active));
    expect((await readMMarketCatalogPage(s, pageInput)).snapshotId).toBe("bridge");
  });

  it("keeps frozen snapshot selections on their own path across transition", async () => {
    const s = scope();
    mocks.pinned.mockResolvedValue({ capturedAt: date.toISOString() });
    mocks.status.mockResolvedValue(status(ready));
    mocks.selection.mockResolvedValue({ count: 4952 });
    const input = {
      snapshotId: "bridge",
      filters: { status: "all" as const },
      action: "prepare" as const,
    };
    expect(await readMMarketCatalogSelection(s, input)).toEqual({ count: 4952 });
    expect(mocks.projectedSelection).not.toHaveBeenCalled();
    await expect(
      readMMarketCatalogSelection(s, { ...input, action: "selectReady" }),
    ).rejects.toThrow();
    expect(
      (await readMMarketCatalogPage(s, { ...pageInput, snapshotId: "bridge" })).snapshotId,
    ).toBe("bridge");
  });

  it("rejects a pinned projected view superseded by an incremental refresh", async () => {
    const old = { ...ready, completedAt: new Date(date.getTime() - 6 * 60_000) };
    mocks.status.mockResolvedValue(status(old));
    mocks.start.mockResolvedValue(status({ ...ready, id: "new-view" }));
    await expect(
      readMMarketCatalogPage(scope(), { ...pageInput, snapshotId: old.id }),
    ).rejects.toThrow();
    expect(mocks.projectedPage).not.toHaveBeenCalled();
  });

  it("rejects ready selection when an edit races the selection read", async () => {
    const s = scope();
    mocks.pinned.mockResolvedValue({ capturedAt: date.toISOString() });
    mocks.status.mockResolvedValueOnce(status(null, active)).mockResolvedValueOnce(
      status(null, {
        ...active,
        refreshRequestedAt: new Date(date.getTime() + 10),
      }),
    );
    mocks.selection.mockResolvedValue({ count: 29 });
    await expect(
      readMMarketCatalogSelection(s, {
        snapshotId: "bridge",
        filters: { status: "ready" },
        action: "selectReady",
      }),
    ).rejects.toThrow();
  });

  it("rejects a draft edited before the persistent generation is inserted", async () => {
    const s = scope();
    mocks.pinned.mockResolvedValue({ capturedAt: date.toISOString() });
    mocks.selection.mockResolvedValue({ count: 29 });
    mocks.assertPinnedCurrent.mockRejectedValue(new Error("conflict"));
    await expect(
      readMMarketCatalogSelection(s, {
        snapshotId: "bridge",
        filters: { status: "ready" },
        action: "selectReady",
      }),
    ).rejects.toThrow("conflict");
  });

  it("does not claim exact readiness for an oversized source or conceal failed authorization", async () => {
    mocks.size.mockResolvedValue(6001);
    expect(await readMMarketCatalogPage(scope(), pageInput)).toMatchObject({
      snapshotId: "building",
      projectionStatus: { state: "BUILDING" },
      readyCount: 0,
    });
    expect(mocks.page).not.toHaveBeenCalled();
    mocks.size.mockResolvedValue(4952);
    mocks.page.mockRejectedValueOnce(new mocks.TooLarge());
    expect(await readMMarketCatalogPage(scope(), pageInput)).toMatchObject({
      projectionStatus: { state: "BUILDING" },
    });
    mocks.page.mockRejectedValueOnce(new Error("permission denied"));
    const calls = mocks.start.mock.calls.length;
    await expect(readMMarketCatalogPage(scope(), pageInput)).rejects.toThrow("permission denied");
    expect(mocks.start).toHaveBeenCalledTimes(calls);
  });
});
