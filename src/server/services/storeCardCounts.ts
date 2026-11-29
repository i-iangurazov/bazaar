import type { Prisma, PrismaClient } from "@prisma/client";

export async function countActiveStoreCards(
  client: PrismaClient | Prisma.TransactionClient,
  organizationId: string,
  storeIds: string[],
) {
  if (!storeIds.length) return new Map<string, number>();

  // StoreProduct is unique per store and card, even when several sources grant access.
  const counts = await client.storeProduct.groupBy({
    by: ["storeId"],
    where: {
      organizationId,
      storeId: { in: storeIds },
      isActive: true,
      product: { organizationId, isDeleted: false },
    },
    _count: { _all: true },
  });

  return new Map(counts.map(({ storeId, _count }) => [storeId, _count._all]));
}
