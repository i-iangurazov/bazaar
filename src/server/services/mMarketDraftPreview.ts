import { isSuspiciousMMarketPrice } from "@/lib/mMarketPrice";
import type { MMarketPayloadProduct } from "./mMarket";
import { readDraftSnapshot } from "./mMarketDrafts";
import { withPreparationSnapshot, type MMarketPreparation } from "./mMarketPreparation";
import { manufacturerInput } from "@/lib/mMarketDraft";

type SourceIssue = MMarketPreparation["rows"][number]["issues"][number];
export type CatalogReason =
  | SourceIssue
  | "absent"
  | "unavailable"
  | "stale"
  | "photoCheck"
  | "templateCheck"
  | "manufacturer"
  | "incomplete"
  | "quantity"
  | "busy"
  | "categoryCheck";
type Scope = Parameters<typeof readDraftSnapshot>[0];
export type UnavailableSelection = {
  productId: string;
  sku: string;
  storeId: string;
  quantity: number | null;
  wasExported: boolean;
  outsideAssortment: boolean;
};

// No selection from the browser, no POST and no media I/O. This is one consistent
// view of the connected catalog, including rows outside the current editor filter.
export function previewDraftCatalog(
  scope: Scope,
  selectedOnly = false,
  includeUnavailable = false,
  includeWorkspaceSummaries = false,
  reportOnly = false,
  scopedProductIds?: string[],
  maxProducts?: number,
) {
  if (scopedProductIds && !reportOnly)
    throw new Error("A partial catalog cannot be used for export");
  const { organizationId, storeIds } = scope;
  return withPreparationSnapshot(
    organizationId,
    storeIds,
    async (tx, source, branches, offers) => {
      const limited =
        storeIds !== null &&
        !!(await tx.mMarketBranchMapping.findFirst({
          where: {
            orgId: organizationId,
            storeId: { notIn: storeIds },
            mmarketBranchId: { not: "" },
          },
          select: { id: true },
        }));
      const selection = await tx.mMarketIncludedProduct.findMany({
        where: {
          orgId: organizationId,
          ...(storeIds ? { storeId: { in: storeIds } } : {}),
          ...(scopedProductIds ? { productId: { in: scopedProductIds } } : {}),
        },
        orderBy: [{ productId: "asc" }, { storeId: "asc" }],
        select: {
          productId: true,
          storeId: true,
          lastExportedAt: true,
          sentSku: true,
          sentBranchId: true,
        },
      });
      const history = selection.filter((x) => x.lastExportedAt);
      const lastExport = new Map<string, Date>();
      for (const { productId, lastExportedAt } of history) {
        const previous = lastExport.get(productId);
        if (lastExportedAt && (!previous || lastExportedAt > previous))
          lastExport.set(productId, lastExportedAt);
      }
      const byProduct = new Map(source.rows.map((row) => [row.productId, row]));
      const included = new Map<string, Map<string, boolean>>();
      const unavailableSelections: UnavailableSelection[] = [];
      const previous = new Map<string, Map<string, Date>>();
      const retainedZeros = new Map<string, Set<string>>();
      // A selection survives a zero balance, a missing snapshot and a removed membership.
      // Reconcile it before filtering the stock, without ever sending an invented quantity.
      for (const { productId, storeId, lastExportedAt, sentSku, sentBranchId } of selection) {
        if (!storeId || !branches.has(storeId)) continue;
        const row = byProduct.get(productId);
        const wasExported = !!lastExportedAt;
        const available = row?.storeIds.includes(storeId);
        const inactive = row?.unavailable.find((entry) => entry.storeId === storeId);
        const exact =
          lastExportedAt &&
          sentSku &&
          sentSku === row?.sku &&
          sentBranchId &&
          sentBranchId === branches.get(storeId);
        if (exact && lastExportedAt) {
          const seen = previous.get(productId) ?? new Map<string, Date>();
          seen.set(storeId, lastExportedAt);
          previous.set(productId, seen);
          if (inactive?.quantity === 0) {
            const zeros = retainedZeros.get(productId) ?? new Set<string>();
            zeros.add(storeId);
            retainedZeros.set(productId, zeros);
          }
        }
        if (!available && !(exact && inactive?.quantity === 0)) {
          unavailableSelections.push({
            productId,
            storeId,
            sku: row?.sku ?? "",
            quantity: inactive?.quantity ?? null,
            wasExported,
            outsideAssortment: !inactive,
          });
        }
        if (!available && !inactive) continue;
        const members = included.get(productId) ?? new Map<string, boolean>();
        members.set(storeId, wasExported);
        included.set(productId, members);
      }
      // A disconnected assortment can have no visible product row left. Resolve only
      // the SKU for local selections belonging to an authorized, mapped store.
      const orphanIds = [
        ...new Set(
          unavailableSelections
            .filter((item) => !byProduct.has(item.productId))
            .map((item) => item.productId),
        ),
      ];
      if (orphanIds.length) {
        const products = await tx.product.findMany({
          where: { organizationId, id: { in: orphanIds } },
          select: { id: true, sku: true },
        });
        const skus = new Map(products.map((p) => [p.id, p.sku.trim()]));
        for (const item of unavailableSelections)
          if (!item.sku) item.sku = skus.get(item.productId) ?? "";
      }
      const scopedRows = source.rows.filter((row) =>
        selectedOnly ? included.has(row.productId) : includeUnavailable || row.storeIds.length > 0,
      );
      const drafts = await readDraftSnapshot(
        scope,
        scopedRows.map((r) => r.productId),
        tx,
        includeWorkspaceSummaries,
        !!scopedProductIds,
      );

      const identities: { productId: string; sku: string; storeId: string; branchId: string }[] =
        [];
      const products: MMarketPayloadProduct[] = [];
      const covered = new Map<string, Set<string>>();
      const emitted = new Map<string, Set<string>>();
      const evaluate = (
        row: (typeof scopedRows)[number],
        selectedScope: boolean,
        emit: boolean,
      ) => {
        const { productId, sku } = row;
        const selected = included.get(productId);
        const selectedStores = selected ? [...selected.keys()] : [];
        const exportedStores = selectedStores.filter((id) => selected?.get(id));
        const zeros = retainedZeros.get(productId);
        const storeIds = selectedScope
          ? selectedStores.filter((id) => row.storeIds.includes(id) || zeros?.has(id))
          : row.storeIds;
        const selectedBranches = new Set(storeIds.map((id) => branches.get(id)!));
        const offer = offers.get(productId)!;
        const draft = drafts.get(productId);
        const reasons = new Set<CatalogReason>(row.issues);
        let price = offer.price;
        if (selectedScope) {
          // The channel has one price per SKU. Only the explicitly selected offers
          // participate in this export, while the catalog still reports issues for all stores.
          const selectedPrices = offer.branches
            .filter((branch) => storeIds.includes(branch.storeId))
            .map((branch) => branch.price);
          const positivePrices = new Set(
            selectedPrices.filter((value): value is number => value !== null && value > 0),
          );
          reasons.delete("missingPrice");
          reasons.delete("priceConflict");
          reasons.delete("suspiciousPrice");
          if (selectedPrices.some(isSuspiciousMMarketPrice)) reasons.add("suspiciousPrice");
          if (
            selectedPrices.length !== storeIds.length ||
            selectedPrices.some((value) => value === null || value <= 0)
          )
            reasons.add("missingPrice");
          if (positivePrices.size > 1) reasons.add("priceConflict");
          price =
            reasons.has("missingPrice") || reasons.has("priceConflict")
              ? null
              : (selectedPrices[0] ?? null);
        }
        if (!storeIds.length) reasons.add("unavailable");
        const name = draft?.listing.listingTitle || row.name;
        if (name.length >= 7 && name.length <= 250) reasons.delete("invalidName");
        else reasons.add("invalidName");
        const images = draft?.listing.photoUrls.length ? draft.listing.photoUrls : offer.images;
        if (draft?.listing.photoUrls.length) {
          reasons.delete("missingPhotos");
          reasons.delete("invalidPhotoLinks");
        }
        const stock: MMarketPayloadProduct["stock"] = [];
        for (const { branch_id, quantity } of offer.stock) {
          if (!selectedBranches.has(branch_id)) continue;
          if (quantity === null || !Number.isSafeInteger(quantity) || quantity <= 0)
            reasons.add("quantity");
          else stock.push({ branch_id, quantity });
        }
        // Never infer a zero from an absent row. These are exact previously exported pairs.
        if (selectedScope && zeros?.size) {
          for (const storeId of zeros)
            stock.push({ branch_id: branches.get(storeId)!, quantity: 0 });
          stock.sort((a, b) => a.branch_id.localeCompare(b.branch_id));
        }
        if (stock.length !== storeIds.length) reasons.add("quantity");
        let retainedCategory = false;
        if (!draft) reasons.add("absent");
        else {
          const { status, content, busy } = draft;
          if (busy) reasons.add("busy");
          if (status.stale) reasons.add("stale");
          if (status.photoCheck) reasons.add("photoCheck");
          // A conflict remains an error for any new branch, changed draft or uncertain identity.
          // Only a confirmed repeat may preserve a historical detector or plumbing mapping.
          // Never force a different category or drop a previously sent pair from a full import.
          retainedCategory =
            selectedScope &&
            !!status.categoryConflict &&
            (draft.categoryId === 3928 || draft.categoryId === 3949) &&
            storeIds.length > 0 &&
            storeIds.every((id) => {
              const sentAt = previous.get(productId)?.get(id);
              return sentAt && draft.updatedAt <= sentAt;
            });
          if (status.categoryCheck && !retainedCategory) reasons.add("categoryCheck");
          if (status.templateCheck) reasons.add("templateCheck");
          if (!manufacturerInput.safeParse(content.manufacturer).success)
            reasons.add("manufacturer");
          if (
            status.missing.some(
              (key) => key !== "manufacturer" && key !== "category" && key !== "description",
            )
          )
            reasons.add("incomplete");
          if (status.missing.includes("description")) reasons.add("shortDescription");
          if (!reasons.size && price !== null && !source.hasDuplicateBranches && !limited) {
            if (selectedScope || !lastExport.has(productId))
              covered.set(productId, new Set(storeIds));
            if (emit && !reportOnly) {
              emitted.set(productId, new Set(storeIds));
              products.push({
                sku,
                name,
                price,
                category: content.category,
                description: content.description,
                stock,
                images,
                specs: {
                  Тип: content.type,
                  Цвет: content.color,
                  Производители: content.manufacturer,
                  Модель: content.model,
                },
              });
              for (const storeId of storeIds) {
                const branchId = branches.get(storeId)!;
                identities.push({ productId, storeId, branchId, sku });
              }
            }
          }
        }
        return {
          ...(retainedCategory ? { retainedCategory: true } : {}),
          ...(lastExport.has(productId) ? { coveredHistory: [] as string[] } : {}),
          lastExportedAt: lastExport.get(productId) ?? null,
          unavailable: row.unavailable,
          barcodes: row.barcodes,
          missingPhotos: images.length ? 0 : 1,
          productId,
          sku,
          name,
          storeIds,
          selectedStores,
          exportedStores,
          category: draft?.content.category || row.category,
          image: images.length ? images[0] : null,
          reasons: [...reasons],
          revision: draft?.status.revision ?? null,
          draftSummary: includeWorkspaceSummaries ? (draft?.status ?? null) : undefined,
          branchOffers: offer.branches,
          price,
          stock,
        };
      };
      const rows = scopedRows.map((row) => {
        const entry = evaluate(row, selectedOnly, true);
        if (!lastExport.has(row.productId)) return entry;
        // Use the same branch-specific checks for history in the catalog and in final review.
        // Unselected stores can lack a price. They must never become part of the payload.
        if (!selectedOnly) evaluate(row, true, false);
        return { ...entry, coveredHistory: [...(covered.get(row.productId) ?? [])] };
      });
      const counts = new Map<string, { count: number; passed: number }>();
      for (const row of rows) {
        for (const storeId of row.storeIds) {
          const entry = counts.get(storeId) ?? { count: 0, passed: 0 };
          entry.count++;
          if (!row.reasons.length) entry.passed++;
          counts.set(storeId, entry);
        }
      }
      const stores = source.stores.map((store) => {
        const entry = counts.get(store.id) ?? { count: 0, passed: 0 };
        return {
          ...store,
          branchId: branches.get(store.id)!,
          ...entry,
        };
      });
      const omitted = history.filter(
        (h) =>
          !h.storeId ||
          !covered.get(h.productId)?.has(h.storeId) ||
          (h.sentSku !== null && h.sentSku !== byProduct.get(h.productId)?.sku) ||
          (h.sentBranchId !== null && h.sentBranchId !== branches.get(h.storeId)),
      ).length;
      const restricted = limited || source.hasDuplicateBranches;
      const report = {
        requiredPhotos: source.requiredPhotos,
        rows,
        stores,
        unavailableSelections,
        limited,
        duplicate: source.hasDuplicateBranches,
        omitted: restricted ? null : omitted,
        passed: rows.filter((r) => !r.reasons.length).length,
        workspaceMatches: includeWorkspaceSummaries ? drafts.matches : undefined,
      };
      // A candidate with missing historical listings must never masquerade as a full catalog.
      const candidate =
        reportOnly ||
        restricted ||
        omitted ||
        unavailableSelections.length ||
        (!selectedOnly &&
          history.some((h) => !h.storeId || !emitted.get(h.productId)?.has(h.storeId))) ||
        !products.length
          ? null
          : { products: products.sort((a, b) => a.sku.localeCompare(b.sku, "en")) };
      return {
        report,
        candidate,
        identities,
        history,
        matchInputs: scopedProductIds ? drafts.matchInputs : undefined,
      };
    },
    // Always reconcile the entire selection. The UI's positive-stock filter is applied above.
    true,
    scopedProductIds,
    maxProducts,
  );
}

// A projection worker supplies bounded product IDs from the authorized mapped
// assortment. Partial results never create an export candidate.
export function readCatalogProjectionChunk(scope: Scope, productIds: string[]) {
  if (productIds.length > 2000 || new Set(productIds).size !== productIds.length)
    throw new Error("Invalid catalog projection batch");
  return previewDraftCatalog(scope, false, true, true, true, productIds);
}
