import type { WorkspaceActionInput, WorkspacePageInput } from "@/lib/mMarketWorkspacePage";
import { AppError } from "./errors";
import {
  readCatalogProjectionStatus,
  startCatalogProjection,
} from "./mMarketCatalogProjectionJobs";
import {
  getProjectionSelection,
  readProjectionWorkspacePage,
  readProjectionWorkspaceAction,
} from "./mMarketCatalogProjection";

type Scope = Parameters<typeof getProjectionSelection>[0];
const conflict = () => new AppError("conflict", "CONFLICT", 409);

export async function readProjectedWorkspacePage(scope: Scope, input: WorkspacePageInput) {
  const selection = await getProjectionSelection(scope, input.selection.selectionId);
  if (selection.count !== input.selection.count) throw conflict();
  let status = await readCatalogProjectionStatus(scope);
  const dirty =
    status.ready?.refreshRequestedAt && status.ready.refreshRequestedAt > status.ready.capturedAt;
  if (input.refresh) status = await startCatalogProjection(scope, { refresh: true });
  else if (dirty && status.ready && !status.active && !status.failed)
    status = await startCatalogProjection(scope, { refresh: true, followupOf: status.ready.id });
  const generationId = status.ready?.id ?? input.snapshotId;
  if (!generationId) throw conflict();
  const result = await readProjectionWorkspacePage(scope, generationId, input);
  return {
    ...result,
    queue: result.queue.map((entry) => ({ ...entry, issue: entry.issue ?? null })),
    snapshotId: generationId,
    projectionStatus: status.active
      ? {
          state: "REFRESHING" as const,
          processed:
            status.active.status === "MATCHING"
              ? status.active.matchProcessedCount
              : status.active.processedCount,
          total:
            status.active.status === "MATCHING"
              ? undefined
              : (status.active.totalCount ?? undefined),
        }
      : status.failed
        ? { state: "FAILED" as const }
        : { state: "READY" as const },
    snapshotAt: status.ready?.capturedAt.toISOString(),
    snapshotCompletedAt: status.ready?.completedAt?.toISOString(),
  };
}

export async function readProjectedWorkspaceAction(scope: Scope, input: WorkspaceActionInput) {
  const selection = await getProjectionSelection(scope, input.selection.selectionId);
  if (selection.count !== input.selection.count || !input.snapshotId) throw conflict();
  const status = await readCatalogProjectionStatus(scope);
  if (status.active || status.failed || status.ready?.id !== input.snapshotId) throw conflict();
  return readProjectionWorkspaceAction(scope, input.snapshotId, input);
}
