import { defaultProductsTableState, parseProductsTableState, productsTableStoragePrefix } from "./products-table-state";
import { buildScopedStorageKey } from "./scoped-storage-key";

export const productsMobileEntryParam = "restoreCatalog";
export const productsMobileEntryHref = `/products?${productsMobileEntryParam}=1`;
export const productsMobileEntryCookie = "bazaar-products-mobile-entry";

/** Read a preference transfer for this navigation and authenticated account. */
export function readProductsMobileEntry(
  cookie: string | undefined,
  requestKey: string | null,
  identity: { id: string; organizationId: string },
) {
  if (!cookie || !requestKey || !/^[a-f0-9-]{36}$/.test(requestKey)) return undefined;
  const scopeKey = buildScopedStorageKey({
    prefix: productsTableStoragePrefix,
    userId: identity.id,
    organizationId: identity.organizationId,
  });
  try {
    const entry: unknown = JSON.parse(cookie);
    if (!Array.isArray(entry) || entry[0] !== requestKey || entry[1] !== scopeKey) return undefined;
    if (entry[2] === null) return defaultProductsTableState;
    return typeof entry[2] === "string" ? (parseProductsTableState(entry[2]) ?? undefined) : undefined;
  } catch {
    return undefined;
  }
}
