import { AppError } from "./errors";
import {
  filterCatalogRows,
  getCurrentCatalogSnapshot,
  readCatalogSnapshot,
  readCatalogSelectionIds,
} from "./mMarketCatalogPage";
import { draftActions, canFillDraft, resumeDrafts, type DraftSlot } from "@/lib/mMarketDraftBatch";
import { fromSupplier, reviewKeys, type MatchRecord } from "@/lib/mMarketMatches";
import { type DraftSummary } from "@/lib/mMarketDraft";
import type { WorkspacePageInput, WorkspaceActionInput } from "@/lib/mMarketWorkspacePage";
import type { MarketRow } from "@/lib/mMarketBranches";
import {
  readProjectedWorkspacePage,
  readProjectedWorkspaceAction,
} from "./mMarketProjectionWorkspace";

type Scope = Parameters<typeof readCatalogSnapshot>[0];
type Filters = Omit<WorkspacePageInput, "page" | "pageSize" | "refresh">;
type WorkspaceProduct = Pick<MarketRow, "productId" | "name" | "sku" | "reasons">;
type Member = { row: DraftSummary; product: WorkspaceProduct };
const productOf = ({ productId, name, sku, reasons }: MarketRow): WorkspaceProduct => ({
  productId,
  name,
  sku,
  reasons,
});
const targetOf = ({ productId, revision }: DraftSummary) => ({ productId, revision });
const resolvedByReference = (row: DraftSummary) =>
  !!row.reference &&
  !row.categoryCheck &&
  !row.templateCheck &&
  !row.photoMissing &&
  row.missing.every((key) => key === "manufacturer" || (key === "color" && !!row.reference?.color));

async function workspace(scope: Scope, input: Filters, refresh = false) {
  // Resolve the user's original filtered selection, then read fresh data for those
  // same product identities. Changing a draft must never silently include new SKUs.
  const selectedIds = await readCatalogSelectionIds(scope, input.selection.selectionId);
  if (selectedIds.length !== input.selection.count) throw new AppError("conflict", "CONFLICT", 409);
  const snapshot =
    refresh || !input.snapshotId
      ? await getCurrentCatalogSnapshot(scope, refresh)
      : await readCatalogSnapshot(scope, input.snapshotId);
  const originalIds = new Set(selectedIds);
  const products = filterCatalogRows(snapshot, {
    status: "all",
    storeId: input.selection.filter.storeId,
  }).rows.filter((row) => originalIds.has(row.productId));
  const summaries = new Map<string, DraftSummary>();
  for (const product of products)
    if (product.draftSummary) summaries.set(product.productId, product.draftSummary);
  const normalized = input.search.trim().toLowerCase();
  const searched = products.filter(
    (product) =>
      !normalized || (product.name + " " + product.sku).toLowerCase().includes(normalized),
  );
  const matches = (snapshot.report.workspaceMatches ?? []).filter(
    (row) => summaries.get(row.productId)?.revision === row.revision,
  );
  const imported = input.supplier ? fromSupplier(matches, input.supplier) : undefined;
  const found = new Map((imported?.records ?? matches).map((row) => [row.productId, row]));
  const recoverable = resumeDrafts(
    input.checkpoint,
    new Set(searched.map((row) => row.productId)),
    summaries,
  );
  const failures = new Map<string, string>();
  for (const failure of input.failures)
    if (failure.errorMessage && summaries.get(failure.productId)?.revision === failure.revision)
      failures.set(failure.productId, failure.errorMessage);
  for (const row of recoverable) if (row.issue) failures.set(row.productId, row.issue);
  const counts: Record<string, number> = {};
  const visible = searched.filter((product) => {
    const keys = reviewKeys(summaries.get(product.productId), found.get(product.productId));
    for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
    return (
      input.filter === "all" ||
      (input.filter === "batchFailed"
        ? failures.has(product.productId)
        : keys.includes(input.filter))
    );
  });
  const visibleIds = new Set(visible.map((product) => product.productId));
  const queued = recoverable.filter((slot) => visibleIds.has(slot.productId));
  const queuedByAction = new Map(
    draftActions.map((action) => [
      action,
      new Set(queued.filter((row) => row.action === action).map((row) => row.productId)),
    ]),
  );
  const members: Member[] = [];
  const categoryMembers: Member[] = [];
  const eligible: Member[] = [];
  const toMatch: ReturnType<typeof targetOf>[] = [];
  const pending: ReturnType<typeof targetOf>[] = [];
  for (const item of visible) {
    const row = summaries.get(item.productId);
    if (!row) {
      if (
        !queuedByAction.get("prepare")?.has(item.productId) &&
        !queuedByAction.get("create")?.has(item.productId)
      )
        pending.push({ productId: item.productId, revision: 0 });
      continue;
    }
    const product = productOf(item);
    if (row.canConfirmMaker) members.push({ row, product });
    if (row.categoryGroup) categoryMembers.push({ row, product });
    if (row.canMatchCategory && !queuedByAction.get("match")?.has(item.productId))
      toMatch.push(targetOf(row));
    if (
      canFillDraft(row) &&
      !queuedByAction.get("fill")?.has(item.productId) &&
      !resolvedByReference(row)
    )
      eligible.push({ row, product });
  }
  return {
    snapshot,
    products,
    summaries,
    searched,
    found,
    matches,
    imported,
    failures,
    counts,
    visible,
    queued,
    members,
    categoryMembers,
    eligible,
    toMatch,
    pending,
  };
}

async function readSnapshotWorkspacePage(scope: Scope, input: WorkspacePageInput) {
  const result = await workspace(scope, { ...input, snapshotId: undefined }, input.refresh);
  const {
    products,
    summaries,
    searched,
    counts,
    visible,
    found,
    failures,
    matches,
    imported,
    queued,
    members,
    categoryMembers,
    eligible,
    toMatch,
    pending,
  } = result;
  if (input.filter === "photoCheck") {
    const key = (p: (typeof visible)[number]) =>
      summaries.get(p.productId)?.coverKey ?? "sku:" + p.productId;
    const sizes = new Map<string, number>();
    for (const p of visible) sizes.set(key(p), (sizes.get(key(p)) ?? 0) + 1);
    for (const p of visible) {
      const row = summaries.get(p.productId);
      const coverCount = sizes.get(key(p)) ?? 1;
      if (row && coverCount > 1) summaries.set(p.productId, { ...row, coverCount });
    }
    visible.sort(
      (a, b) =>
        sizes.get(key(b))! - sizes.get(key(a))! ||
        (sizes.get(key(a))! > 1 ? key(a).localeCompare(key(b)) : 0),
    );
  }
  const page = Math.min(input.page, Math.max(1, Math.ceil(visible.length / input.pageSize)));
  const rows = visible.slice((page - 1) * input.pageSize, page * input.pageSize).map((product) => ({
    product: productOf(product),
    row: summaries.get(product.productId) ?? null,
    hint: found.get(product.productId) ?? null,
    issue: failures.get(product.productId) ?? null,
  }));
  const queue = draftActions.map((action) => ({
    action,
    pending: queued.filter((slot) => slot.action === action && !slot.issue).length,
    failed: queued.filter((slot) => slot.action === action && !!slot.issue).length,
    issue: queued.find((slot) => slot.action === action && slot.issue)?.issue ?? null,
  }));
  const saved = new Set(
    resumeDrafts(input.checkpoint, new Set(products.map((row) => row.productId)), summaries).map(
      (slot) => slot.productId,
    ),
  );
  const prepareCount = products.reduce(
    (total, product) =>
      total +
      Number(
        !saved.has(product.productId) &&
          (!summaries.get(product.productId) || !!summaries.get(product.productId)?.canPrepare),
      ),
    0,
  );
  return {
    snapshotId: result.snapshot.id,
    page,
    rows,
    total: visible.length,
    catalogCount: products.length,
    draftCount: summaries.size,
    searchedCount: searched.length,
    counts,
    failureCount: failures.size,
    queue,
    prepareCount,
    actions: {
      match: toMatch.length,
      create: pending.length,
      fill: eligible.length,
      brands: members.length,
      references: members.filter((member) => member.row.reference).length,
      categories: categoryMembers.length,
      supplier: visible.filter((product) => found.get(product.productId)?.eligible).length,
    },
    supplierAvailable: matches.some((row) => row.eligible),
    supplierMatched: imported?.matched ?? 0,
  };
}

// The listing request contains no bulk draft records. Larger selections are read
// explicitly, in bounded pages, with the same frozen snapshot and filter.
async function readSnapshotWorkspaceAction(scope: Scope, input: WorkspaceActionInput) {
  if (!input.snapshotId) throw new AppError("conflict", "CONFLICT", 409);
  const result = await workspace(scope, input);
  let targets: ReturnType<typeof targetOf>[] = [];
  let members: Member[] = [];
  let suppliers: MatchRecord[] = [];
  let slots: DraftSlot[] = [];
  switch (input.action) {
    case "prepare": {
      const queued = new Set(
        resumeDrafts(
          input.checkpoint,
          new Set(result.products.map((p) => p.productId)),
          result.summaries,
        ).map((slot) => slot.productId),
      );
      targets = result.products.flatMap(({ productId }) => {
        const row = result.summaries.get(productId);
        return queued.has(productId) || (row && !row.canPrepare)
          ? []
          : [{ productId, revision: row?.revision ?? 0 }];
      });
      break;
    }
    case "create":
      targets = result.pending;
      break;
    case "match":
      targets = result.toMatch;
      break;
    case "fill":
      members = result.eligible;
      break;
    case "brands":
      members = result.members;
      break;
    case "categories":
      members = result.categoryMembers;
      break;
    case "supplier":
      suppliers = result.visible.flatMap(({ productId }) => {
        const row = result.found.get(productId);
        return row?.eligible ? [row] : [];
      });
      break;
    case "resume": {
      slots = result.queued.filter(
        (slot) => slot.action === input.resumeAction && !!slot.issue === input.failed,
      );
      if (input.resumeAction === "fill")
        members = slots.flatMap(({ productId }) => {
          const row = result.summaries.get(productId);
          const product = result.products.find((p) => p.productId === productId);
          return row && product && canFillDraft(row) ? [{ row, product: productOf(product) }] : [];
        });
      break;
    }
  }
  const limit = 500;
  const total = Math.max(targets.length, members.length, suppliers.length, slots.length);
  const end = input.offset + limit;
  return {
    targets: targets.slice(input.offset, end),
    members: members.slice(input.offset, end),
    suppliers: suppliers.slice(input.offset, end),
    slots: slots.slice(input.offset, end),
    nextOffset: end < total ? end : null,
  };
}

export async function readWorkspacePage(
  scope: Scope,
  input: WorkspacePageInput,
): Promise<
  Awaited<ReturnType<typeof readSnapshotWorkspacePage>> & {
    projectionStatus?: {
      state: "REFRESHING" | "FAILED" | "READY";
      processed?: number;
      total?: number;
    };
    snapshotAt?: string;
    snapshotCompletedAt?: string;
  }
> {
  return input.selection.projection
    ? readProjectedWorkspacePage(scope, input)
    : readSnapshotWorkspacePage(scope, input);
}

export async function readWorkspaceAction(
  scope: Scope,
  input: WorkspaceActionInput,
): Promise<Awaited<ReturnType<typeof readSnapshotWorkspaceAction>>> {
  return input.selection.projection
    ? readProjectedWorkspaceAction(scope, input)
    : readSnapshotWorkspaceAction(scope, input);
}
