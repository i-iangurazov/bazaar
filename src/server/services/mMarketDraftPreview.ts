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

// No selection from the browser, no POST and no media I/O. This is one consistent
// view of the connected catalog, including rows outside the current editor filter.
export function previewDraftCatalog(
  scope: Scope,
  selectedOnly = false,
  includeUnavailable = false,
) {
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
      const drafts = await readDraftSnapshot(
        scope,
        source.rows.map((r) => r.productId),
        tx,
      );
      const selection = await tx.mMarketIncludedProduct.findMany({
        where: { orgId: organizationId, ...(storeIds ? { storeId: { in: storeIds } } : {}) },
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
      const included = new Map<string, Set<string>>();
      for (const item of selection) {
        if (!item.storeId) continue;
        const members = included.get(item.productId) ?? new Set<string>();
        members.add(item.storeId);
        included.set(item.productId, members);
      }
      const ids = new Map(source.rows.map((row) => [row.productId, row.sku]));

      const identities: { productId: string; sku: string; storeId: string; branchId: string }[] =
        [];
      const products: MMarketPayloadProduct[] = [];
      const covered = new Map<string, Set<string>>();
      const rows = source.rows
        .filter(
          (row) =>
            !selectedOnly ||
            row.storeIds.some((storeId) => included.get(row.productId)?.has(storeId)),
        )
        .map((row) => {
          const { productId, sku } = row;
          const selectedStores = row.storeIds.filter((id) => included.get(productId)?.has(id));
          const storeIds = selectedOnly ? selectedStores : row.storeIds;
          const selectedBranches = new Set(storeIds.map((id) => branches.get(id)!));
          const offer = offers.get(productId)!;
          const draft = drafts.get(productId);
          const reasons = new Set<CatalogReason>(row.issues);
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
          if (!draft) reasons.add("absent");
          else {
            const { status, content, busy } = draft;
            if (busy) reasons.add("busy");
            if (status.stale) reasons.add("stale");
            if (status.photoCheck) reasons.add("photoCheck");
            if (status.categoryCheck) reasons.add("categoryCheck");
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
            if (!reasons.size && offer.price !== null && !source.hasDuplicateBranches && !limited) {
              products.push({
                sku,
                name,
                price: offer.price,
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
              covered.set(productId, new Set(storeIds));
              for (const storeId of storeIds) {
                const branchId = branches.get(storeId)!;

                identities.push({ productId, storeId, branchId, sku });
              }
            }
          }
          return {
            lastExportedAt: lastExport.get(productId) ?? null,
            unavailable: row.unavailable,
            barcodes: row.barcodes,
            missingPhotos: images.length ? 0 : 1,
            productId,
            sku,
            name,
            storeIds,
            selectedStores,
            category: draft?.content.category || row.category,
            image: images[0] ?? null,
            reasons: [...reasons],
            revision: draft?.status.revision ?? null,
            branchOffers: offer.branches,
            price: offer.price,
            stock,
          };
        });
      const stores = source.stores.map((store) => {
        const entries = rows.filter((r) => r.storeIds.includes(store.id));
        return {
          ...store,
          branchId: branches.get(store.id)!,
          count: entries.length,
          passed: entries.filter((r) => !r.reasons.length).length,
        };
      });
      const omitted = history.filter(
        (h) =>
          !h.storeId ||
          !covered.get(h.productId)?.has(h.storeId) ||
          (h.sentSku !== null && h.sentSku !== ids.get(h.productId)) ||
          (h.sentBranchId !== null && h.sentBranchId !== branches.get(h.storeId)),
      ).length;
      const restricted = limited || source.hasDuplicateBranches;
      const report = {
        requiredPhotos: source.requiredPhotos,
        rows,
        stores,
        limited,
        duplicate: source.hasDuplicateBranches,
        omitted: restricted ? null : omitted,
        passed: rows.filter((r) => !r.reasons.length).length,
      };
      // A candidate with missing historical listings must never masquerade as a full catalog.
      const candidate =
        restricted || omitted || !products.length
          ? null
          : { products: products.sort((a, b) => a.sku.localeCompare(b.sku, "en")) };
      return { report, candidate, identities, history };
    },
    includeUnavailable,
  );
}
