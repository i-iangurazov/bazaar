// Bazaar safeguard against placeholder prices, not a provider minimum.
// Keep the original value visible for review. Missing/non-positive prices have their own issue.
export const isSuspiciousMMarketPrice = (price: number | null) =>
  price !== null && price > 0 && price <= 1;
