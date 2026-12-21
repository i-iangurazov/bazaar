// A POS catalog row represents a base product and aggregates variant stock.
export const canDirectlyAddPosBaseProduct = (product: {
  variantCount?: number;
  effectivePriceKgs?: number | null;
  basePriceKgs?: number | null;
  inventorySnapshots?: readonly { variantId?: string | null; onHand: number }[];
}): boolean => {
  const price = product.effectivePriceKgs ?? product.basePriceKgs;
  const snapshots = product.inventorySnapshots;
  if (!product.variantCount || !(price != null && price > 0) || !snapshots) return false;
  // The catalog query is scoped to the active store. A missing balance is not zero.
  return (
    snapshots.some((snapshot) => snapshot.variantId === null && snapshot.onHand > 0) &&
    snapshots.every((snapshot) => snapshot.variantId === null ||
      (typeof snapshot.variantId === "string" && snapshot.onHand === 0))
  );
};

export const posCartVariantKey = (line: { variantKey?: string | null; variantId?: string | null }) =>
  line.variantKey ?? line.variantId ?? "BASE";
