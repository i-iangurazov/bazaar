import type { CatalogPageInput, CatalogSelectionInput } from "@/lib/mMarketCatalogPage";
import {
  readCatalogPage,
  readCatalogSelection,
  getCurrentCatalogSnapshot,
  findPinnedCatalogSnapshot,
  assertPinnedDraftsCurrent,
  MAX_CATALOG_SNAPSHOT_PRODUCTS,
} from "./mMarketCatalogPage";
import { readLiveCatalogPage, catalogProjectionSize } from "./mMarketCatalogProjectionSource";
import {
  readCatalogProjectionStatus,
  startCatalogProjection,
} from "./mMarketCatalogProjectionJobs";
import {
  readCatalogProjectionPage,
  readCatalogProjectionSelection,
} from "./mMarketCatalogProjection";
import { AppError } from "./errors";
import { resolveProductMediaUrls } from "@/lib/productMedia";
import { MMarketSnapshotTooLargeError } from "./mMarketPreparation";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { getLogger } from "@/server/logging";

type Scope = Parameters<typeof readCatalogPage>[0];
type ProjectionStatus = Awaited<ReturnType<typeof readCatalogProjectionStatus>>;
type ProjectionInfo = {
  projectionStatus?: {
    state: "BUILDING" | "REFRESHING" | "FAILED" | "READY";
    processed?: number;
    total?: number;
  };
  snapshotCompletedAt?: string;
  /** The exact bounded snapshot is usable while the durable view is being persisted. */
  projectionPending?: boolean;
};
type SnapshotPage = Awaited<ReturnType<typeof readCatalogPage>>;
type CatalogPage = Omit<SnapshotPage, "rows"> &
  ProjectionInfo & { rows: Array<SnapshotPage["rows"][number] & { thumbnailUrl?: string }> };
const pageThumbnails = (rows: SnapshotPage["rows"]) =>
  rows.map((row) => ({ ...row, thumbnailUrl: resolveProductMediaUrls(row.image).thumbnailUrl }));
const sizeDecisions = new Map<string, { size: number; expiresAt: number }>();
const REFRESH_INTERVAL_MS = 5 * 60_000;
const PROJECTION_THRESHOLD = 1_000;
const readyViewNeedsFullRefresh = (status: ProjectionStatus) =>
  !!status.ready &&
  (status.ready.expiresAt <= new Date() ||
    (!!status.ready.completedAt &&
      Date.now() - status.ready.completedAt.getTime() > REFRESH_INTERVAL_MS));

const catalogSizeKey = (scope: Scope) =>
  JSON.stringify([
    scope.organizationId,
    scope.storeIds === null ? null : [...scope.storeIds].sort(),
  ]);

async function catalogSize(scope: Scope) {
  const key = catalogSizeKey(scope);
  const previous = sizeDecisions.get(key);
  if (previous && previous.expiresAt > Date.now()) return previous.size;
  const size = await catalogProjectionSize(scope, MAX_CATALOG_SNAPSHOT_PRODUCTS);
  for (const [stored, decision] of sizeDecisions)
    if (decision.expiresAt <= Date.now()) sizeDecisions.delete(stored);
  if (sizeDecisions.size >= 128) sizeDecisions.delete(sizeDecisions.keys().next().value!);
  sizeDecisions.set(key, { size, expiresAt: Date.now() + 60_000 });
  return size;
}

function rememberOversizedCatalog(scope: Scope) {
  sizeDecisions.set(catalogSizeKey(scope), {
    size: MAX_CATALOG_SNAPSHOT_PRODUCTS + 1,
    expiresAt: Date.now() + 60_000,
  });
}

function persistCatalogInBackground(scope: Scope, refresh = false, followupOf?: string) {
  keepBackgroundTaskAlive(
    startCatalogProjection(scope, { refresh, followupOf }).catch(() => {
      getLogger().warn({ organizationId: scope.organizationId }, "MMarket durable view deferred");
    }),
  );
}

export async function refreshMMarketCatalog(scope: Scope) {
  const size = await catalogSize(scope);
  if (size <= MAX_CATALOG_SNAPSHOT_PRODUCTS) {
    const status = size > PROJECTION_THRESHOLD ? await readCatalogProjectionStatus(scope) : null;
    if (size <= PROJECTION_THRESHOLD || !status?.ready || readyViewNeedsFullRefresh(status)) {
      try {
        const snapshot = await getCurrentCatalogSnapshot(scope, true);
        if (size > PROJECTION_THRESHOLD) persistCatalogInBackground(scope, true);
        return { snapshotId: snapshot.id };
      } catch (error) {
        if (!(error instanceof MMarketSnapshotTooLargeError)) throw error;
        rememberOversizedCatalog(scope);
      }
    }
  }
  const status = await startCatalogProjection(scope, { refresh: true });
  const generation = status.ready ?? status.active ?? status.failed;
  if (!generation) throw new AppError("conflict", "CONFLICT", 409);
  return { snapshotId: generation.id };
}

export async function readMMarketCatalogPage(
  scope: Scope,
  input: CatalogPageInput,
): Promise<CatalogPage> {
  if (
    input.snapshotId &&
    !input.refresh &&
    (await findPinnedCatalogSnapshot(scope, input.snapshotId))
  ) {
    const pinned = await readCatalogPage(scope, input);
    return { ...pinned, rows: pageThumbnails(pinned.rows) };
  }
  let size = await catalogSize(scope);
  if (size <= PROJECTION_THRESHOLD) {
    try {
      const result = await readCatalogPage(scope, input);
      return { ...result, rows: pageThumbnails(result.rows) };
    } catch (error) {
      if (!(error instanceof MMarketSnapshotTooLargeError)) throw error;
      rememberOversizedCatalog(scope);
      size = MAX_CATALOG_SNAPSHOT_PRODUCTS + 1;
    }
  }
  let status = await readCatalogProjectionStatus(scope);
  // A complete bounded report is already an exact source view. Persisting its
  // indexed representation can finish asynchronously without blocking this view.
  const readyExpired = readyViewNeedsFullRefresh(status);
  if (
    (!status.ready || readyExpired) &&
    size <= MAX_CATALOG_SNAPSHOT_PRODUCTS &&
    !input.snapshotId
  ) {
    try {
      const result = await readCatalogPage(scope, input);
      if (input.refresh) persistCatalogInBackground(scope, true);
      else if (!status.active && !status.failed)
        persistCatalogInBackground(scope, readyExpired, status.ready?.id);
      return {
        ...result,
        rows: pageThumbnails(result.rows),
        projectionPending: !!status.active || !status.failed || !!input.refresh,
      };
    } catch (error) {
      if (!(error instanceof MMarketSnapshotTooLargeError)) throw error;
      rememberOversizedCatalog(scope);
    }
  }
  if (
    input.snapshotId &&
    !input.refresh &&
    status.ready?.id !== input.snapshotId &&
    (!status.active || status.active.id !== input.snapshotId || status.ready)
  ) {
    throw new AppError("conflict", "CONFLICT", 409);
  }
  const refreshNeeded =
    !!status.ready?.completedAt &&
    (Date.now() - status.ready.completedAt.getTime() > REFRESH_INTERVAL_MS ||
      (!!status.ready.refreshRequestedAt &&
        status.ready.refreshRequestedAt > status.ready.capturedAt));
  if (input.refresh) status = await startCatalogProjection(scope, { refresh: true });
  else if (!status.active && !status.failed && (!status.ready || refreshNeeded))
    status = await startCatalogProjection(scope, {
      refresh: refreshNeeded,
      followupOf: status.ready?.id,
    });
  if (
    input.snapshotId &&
    !input.refresh &&
    status.ready?.id !== input.snapshotId &&
    (status.ready || status.active?.id !== input.snapshotId)
  ) {
    throw new AppError("conflict", "CONFLICT", 409);
  }
  const projectionStatus: NonNullable<ProjectionInfo["projectionStatus"]> = {
    state: status.active
      ? status.ready
        ? "REFRESHING"
        : "BUILDING"
      : status.failed
        ? "FAILED"
        : "READY",
    processed:
      status.active?.status === "MATCHING"
        ? status.active.matchProcessedCount
        : status.active?.processedCount,
    total:
      status.active?.status === "MATCHING" ? undefined : (status.active?.totalCount ?? undefined),
  };
  if (status.ready) {
    const generationId = status.ready.id;
    const result = await readCatalogProjectionPage(scope, generationId, input);
    return {
      ...result,
      rows: pageThumbnails(result.rows),
      projectionStatus,
      snapshotCompletedAt: status.ready.completedAt?.toISOString(),
    };
  }
  // Before the first complete read generation, return only actual bounded source
  // rows. The UI hides aggregate readiness and all write/export controls.
  const live = await readLiveCatalogPage(scope, input);
  const generation = status.active ?? status.failed;
  if (!generation) throw new AppError("conflict", "CONFLICT", 409);
  return {
    rows: pageThumbnails(live.rows),
    stores: live.stores,
    total: live.total,
    page: live.page,
    pageSize: input.pageSize,
    limited: scope.storeIds !== null,
    duplicate: false,
    omitted: null,
    passed: 0,
    selectedTotal: 0,
    unavailableSelections: [],
    unavailableCount: 0,
    categories: [],
    issues: [],
    reasonCounts: {},
    searchedCount: live.total,
    readyCount: 0,
    includedCount: 0,
    activeStore: input.storeId,
    activeCategory: undefined,
    activeReason: undefined,
    scope: { products: 0, pairs: 0, available: 0, toAdd: 0, storeCount: 0 },
    supplierCount: 0,
    snapshotId: generation.id,
    snapshotAt: generation.capturedAt.toISOString(),
    projectionStatus,
  };
}

export async function readMMarketCatalogSelection(scope: Scope, input: CatalogSelectionInput) {
  const pinned = await findPinnedCatalogSnapshot(scope, input.snapshotId);
  const status = await readCatalogProjectionStatus(scope);
  if (pinned) {
    const assertFresh = (current: ProjectionStatus) => {
      // Never apply stale readiness after the durable view has superseded the
      // bounded report, or after a concurrent draft write invalidated it.
      const captured = new Date(pinned.capturedAt);
      if (
        (current.ready && current.ready.capturedAt >= captured) ||
        (current.ready?.refreshRequestedAt && current.ready.refreshRequestedAt > captured) ||
        (current.active?.refreshRequestedAt && current.active.refreshRequestedAt > captured)
      )
        throw new AppError("conflict", "CONFLICT", 409);
    };
    if (input.action === "selectReady") assertFresh(status);
    const result = await readCatalogSelection(scope, input);
    if (input.action === "selectReady") {
      await assertPinnedDraftsCurrent(scope, pinned);
      assertFresh(await readCatalogProjectionStatus(scope));
    }
    return result;
  }
  if (!status.ready || status.active || status.failed || status.ready.id !== input.snapshotId)
    throw new AppError("conflict", "CONFLICT", 409);
  return readCatalogProjectionSelection(
    scope,
    input.snapshotId,
    input.filters,
    input.action,
    input.offset ?? 0,
    input.limit ?? 5000,
  );
}
