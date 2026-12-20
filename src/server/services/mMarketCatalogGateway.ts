import type { CatalogPageInput, CatalogSelectionInput } from "@/lib/mMarketCatalogPage";
import {
  readCatalogPage,
  readCatalogSelection,
  getCurrentCatalogSnapshot,
} from "./mMarketCatalogPage";
import { readLiveCatalogPage, shouldUseCatalogProjection } from "./mMarketCatalogProjectionSource";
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

type Scope = Parameters<typeof readCatalogPage>[0];
type ProjectionInfo = {
  projectionStatus?: {
    state: "BUILDING" | "REFRESHING" | "FAILED" | "READY";
    processed?: number;
    total?: number;
  };
  snapshotCompletedAt?: string;
};
type SnapshotPage = Awaited<ReturnType<typeof readCatalogPage>>;
type CatalogPage = Omit<SnapshotPage, "rows"> &
  ProjectionInfo & { rows: Array<SnapshotPage["rows"][number] & { thumbnailUrl?: string }> };
const pageThumbnails = (rows: SnapshotPage["rows"]) =>
  rows.map((row) => ({ ...row, thumbnailUrl: resolveProductMediaUrls(row.image).thumbnailUrl }));
const sizeDecisions = new Map<string, { large: boolean; expiresAt: number }>();
const REFRESH_INTERVAL_MS = 5 * 60_000;

async function largeCatalog(scope: Scope) {
  const key = JSON.stringify([
    scope.organizationId,
    scope.storeIds === null ? null : [...scope.storeIds].sort(),
  ]);
  const previous = sizeDecisions.get(key);
  if (previous && previous.expiresAt > Date.now()) return previous.large;
  const large = await shouldUseCatalogProjection(scope);
  for (const [stored, decision] of sizeDecisions)
    if (decision.expiresAt <= Date.now()) sizeDecisions.delete(stored);
  if (sizeDecisions.size >= 128) sizeDecisions.delete(sizeDecisions.keys().next().value!);
  sizeDecisions.set(key, { large, expiresAt: Date.now() + 60_000 });
  return large;
}

export async function refreshMMarketCatalog(scope: Scope) {
  if (!(await largeCatalog(scope))) {
    const snapshot = await getCurrentCatalogSnapshot(scope, true);
    return { snapshotId: snapshot.id };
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
  if (!(await largeCatalog(scope))) {
    const result = await readCatalogPage(scope, input);
    return { ...result, rows: pageThumbnails(result.rows) };
  }
  let status = await readCatalogProjectionStatus(scope);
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
    const generationId = input.snapshotId && !input.refresh ? input.snapshotId : status.ready.id;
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
  if (!(await largeCatalog(scope))) return readCatalogSelection(scope, input);
  const status = await readCatalogProjectionStatus(scope);
  if (!status.ready || status.active || status.failed)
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
