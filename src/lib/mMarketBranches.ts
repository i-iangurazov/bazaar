import type { previewDraftCatalog } from "@/server/services/mMarketDraftPreview";

export type MarketReport = Awaited<ReturnType<typeof previewDraftCatalog>>["report"];
export type MarketRow = MarketReport["rows"][number];
type CountRow = Pick<
  MarketRow,
  "storeIds" | "unavailable" | "selectedStores" | "reasons" | "productId"
>;

// Input contains one listing per product. The branch filter changes the visible
// memberships, never the underlying stock or the all-store export scope.
export function branchSummary(rows: CountRow[], store: string | null = null) {
  const additions = new Map<string, string[]>();
  let pairs = 0;
  let available = 0;
  let toAdd = 0;
  let products = 0;
  for (const row of rows) {
    const eligible = store === null ? row.storeIds : row.storeIds.filter((id) => id === store);
    const unavailable =
      store === null
        ? row.unavailable.length
        : Number(row.unavailable.some((s) => s.storeId === store));
    if (!eligible.length && !unavailable) continue;
    products++;
    available += eligible.length;
    pairs += eligible.length + unavailable;
    if (row.reasons.length) continue;
    for (const id of eligible) {
      if (row.selectedStores.includes(id)) continue;
      const list = additions.get(id) ?? [];
      list.push(row.productId);
      additions.set(id, list);
      toAdd++;
    }
  }
  return { products, pairs, available, additions, toAdd };
}
