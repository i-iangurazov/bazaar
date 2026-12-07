import { prisma } from "@/server/db/prisma";
import { refreshProductPhotoIndex } from "@/server/services/productPhotoIndexSnapshot";
import { photoSearchStreamingEnabled } from "@/server/services/productPhotoSearchEngine";
import { assertPhotoStore } from "@/server/services/productPhotoSearchScope";

const [userId, storeId, root] = process.argv.slice(2);

try {
  if (!userId || !storeId || !root || !photoSearchStreamingEnabled())
    throw new Error("Usage: PRODUCT_PHOTO_SEARCH_STREAMING=1 tsx scripts/product-photo-index.ts <user> <store> <index directory>");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId, isActive: true, deletedAt: null },
    select: { id: true, organizationId: true, role: true, isOrgOwner: true } });
  const { organizationId } = user;
  if (!organizationId || (user.role !== "ADMIN" && !user.isOrgOwner))
    throw new Error("An organization administrator is required");
  await assertPhotoStore({ ...user, organizationId }, storeId);
  const result = await refreshProductPhotoIndex({ organizationId, storeId, root });
  console.log(JSON.stringify(result ?? { refreshed: false }));
} finally {
  await prisma.$disconnect();
}
