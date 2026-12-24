import {
  getEffectiveProductPrice,
  type CatalogPercentageDiscount,
} from "@/server/services/effectiveProductPrice";

const START = Date.parse("2026-12-26T09:00:00.000Z");
const END = Date.parse("2027-01-02T00:00:00.000Z");
const PERCENTAGE = 15;

type PricingInput = Parameters<typeof getEffectiveProductPrice>[0] & { storeId: string };

/**
 * One-time storefront-only discount, evaluated at price-read and order-create
 * time. No catalogue mutations, no new store-price rows, no impact on POS or
 * other stores. The pre-existing discount record remains authoritative after
 * the campaign. Preserve any already-better active discount without stacking.
 */
export function getBazaarApiEffectivePrice({ storeId, ...input }: PricingInput) {
  const ordinary = getEffectiveProductPrice(input);
  if (
    process.env.SKLAD_BOXING_DAY_ENABLED !== "1" ||
    !process.env.SKLAD_BOXING_DAY_STORE_ID?.trim() ||
    storeId !== process.env.SKLAD_BOXING_DAY_STORE_ID.trim() ||
    input.now.getTime() < START ||
    input.now.getTime() >= END ||
    !ordinary.basePrice.gt(0) ||
    (ordinary.hasActiveDiscount && ordinary.discountPercentage?.gte(PERCENTAGE))
  ) {
    return ordinary;
  }
  const campaign: CatalogPercentageDiscount = {
    type: "PERCENTAGE",
    percentage: PERCENTAGE,
    startsAt: new Date(START),
    endsAt: new Date(END),
  };
  return getEffectiveProductPrice({ ...input, discount: campaign });
}
