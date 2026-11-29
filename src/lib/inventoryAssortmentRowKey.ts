export type InventoryAssortmentRow = {
  productId: string;
  variantId: string | null;
};

const prefix = "assortment:";

export const inventoryAssortmentRowKey = (productId: string, variantId: string | null) =>
  `${prefix}${encodeURIComponent(productId)}:${encodeURIComponent(variantId ?? "")}`;

export const parseInventoryAssortmentRowKey = (id: string): InventoryAssortmentRow | null => {
  if (!id.startsWith(prefix)) return null;
  const parts = id.slice(prefix.length).split(":");
  if (parts.length !== 2 || !parts[0]) return null;
  try {
    return { productId: decodeURIComponent(parts[0]), variantId: decodeURIComponent(parts[1]) || null };
  } catch {
    return null;
  }
};
