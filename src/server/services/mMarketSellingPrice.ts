import type { Prisma } from "@prisma/client";
import { resolveStrictStoreSellingPrice } from "./storeSellingPrice";

// Use the same sale price as Bazaar. No commissions or shipping adjustments.
// Load overrides in bulk so one price lookup never means one query per SKU.
export async function mMarketSellingPrices(
  tx: Prisma.TransactionClient,
  organizationId: string,
  storeIds: string[],
  productIds: string[],
  retailEnabled?: boolean,
) {
  const enabled =
    retailEnabled ??
    (
      await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { retailWholesaleEnabled: true },
      })
    ).retailWholesaleEnabled;
  const overrides =
    enabled && productIds.length
      ? await tx.storePriceTypes.findMany({
          where: {
            organizationId,
            storeId: { in: storeIds },
            productId: { in: productIds },
            variantKey: "BASE",
            retailPriceKgs: { not: null },
          },
          select: { productId: true, storeId: true, retailPriceKgs: true },
        })
      : [];
  const byProduct = new Map<string, Map<string, Prisma.Decimal | null>>();
  for (const row of overrides) {
    const prices = byProduct.get(row.productId) ?? new Map();
    prices.set(row.storeId, row.retailPriceKgs);
    byProduct.set(row.productId, prices);
  }
  return (productId: string, storeId: string, standard: Prisma.Decimal | null) => {
    const price = resolveStrictStoreSellingPrice({
      enabled,
      mode: "RETAIL",
      standard,
      retail: byProduct.get(productId)?.get(storeId),
    }).price?.toNumber();
    return price !== undefined && Number.isFinite(price) && price >= 0 ? price : null;
  };
}
