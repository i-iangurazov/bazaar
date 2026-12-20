import {
  directMMarketPhoto as directPhotoUrl,
  MMARKET_REQUIRED_PHOTOS as REQUIRED_PHOTOS,
} from "./mMarketPhotoSource";
import { Prisma } from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { mMarketSellingPrices } from "./mMarketSellingPrice";

const MIN_NAME_LENGTH = 7;
const MAX_NAME_LENGTH = 250;
const READ_BATCH_SIZE = 1_000;

type PreparationIssue =
  | "missingSku"
  | "duplicateSku"
  | "invalidName"
  | "missingPrice"
  | "priceConflict"
  | "variantStock"
  | "shortDescription"
  | "missingPhotos"
  | "invalidPhotoLinks";

type PreparationRow = {
  productId: string;
  sku: string;
  name: string;
  category: string;
  barcodes: string[];
  storeIds: string[];
  unavailable: { storeId: string; quantity: number | null }[];
  issues: PreparationIssue[];
  missingPhotos: number;
};

export type MMarketPreparation = {
  stores: Array<{ id: string; name: string }>;
  rows: PreparationRow[];
  requiredPhotos: number;
  hasDuplicateBranches: boolean;
};

type CandidateStock = {
  productId: string;
  storeId: string;
  quantity: number | null;
  hasBaseStock: boolean;
  hasVariantStock: boolean;
};

const loadCandidateStock = (
  tx: Prisma.TransactionClient,
  organizationId: string,
  storeIds: string[],
) =>
  tx.$queryRaw<CandidateStock[]>`
    SELECT stock."productId", stock."storeId",
      max(stock."onHand") FILTER (WHERE stock."variantId" IS NULL) AS quantity,
      bool_or(stock."variantId" IS NULL) AS "hasBaseStock",
      bool_or(stock."variantId" IS NOT NULL) AS "hasVariantStock"
    FROM "InventorySnapshot" AS stock
    JOIN "StoreProduct" AS membership
      ON membership."storeId" = stock."storeId" AND membership."productId" = stock."productId"
    JOIN "Product" AS product ON product.id = stock."productId"
    LEFT JOIN "ProductVariant" AS variant
      ON variant.id = stock."variantId" AND variant."productId" = product.id
    WHERE stock."storeId" IN (${Prisma.join(storeIds)})
      AND membership."organizationId" = ${organizationId} AND membership."isActive"
      AND product."organizationId" = membership."organizationId" AND NOT product."isDeleted"
      AND stock."onHand" > 0 AND stock."onHand" < 'Infinity'::float8
      AND ((stock."variantId" IS NULL AND stock."variantKey" = 'BASE') OR variant."isActive")
    GROUP BY stock."productId", stock."storeId"
  `;

const loadPhotoLinks = (
  tx: Prisma.TransactionClient,
  organizationId: string,
  productIds: string[],
) =>
  // Keep legacy inline images out of the query result while still flagging them.
  tx.$queryRaw<Array<{ productId: string; url: string | null }>>`
    SELECT photos."productId",
      CASE WHEN photos.url ~* '^[[:space:]]*https?://' THEN photos.url END AS url
    FROM (
      SELECT id AS "productId", "photoUrl" AS url, 0 AS priority, 0 AS position, id FROM "Product"
      WHERE "organizationId" = ${organizationId} AND id IN (${Prisma.join(productIds)})
      UNION ALL
      SELECT "productId", url, 1, position, id FROM "ProductImage"
      WHERE "organizationId" = ${organizationId} AND "productId" IN (${Prisma.join(productIds)})
    ) AS photos
    WHERE photos.url ~ '[^[:space:]]'
    ORDER BY photos.priority, photos.position, photos.id
  `;

type Offer = {
  price: number | null;
  branches: {
    storeId: string;
    quantity: number | null;
    price: number | null;
    hasVariantStock: boolean;
  }[];
  images: string[];
  stock: { branch_id: string; quantity: number | null }[];
};

// Run draft and historical checks against exactly the same snapshot as the offer data.

export async function withPreparationSnapshot<T>(
  organizationId: string,
  accessibleStoreIds: string[] | null,
  inspect: (
    tx: Prisma.TransactionClient,
    result: MMarketPreparation,
    branches: Map<string, string>,
    offers: Map<string, Offer>,
  ) => Promise<T>,
  includeUnavailable = false,
): Promise<T> {
  await assertMarketplaceFeature(organizationId);

  return prisma.$transaction(
    async (tx) => {
      const mappings = await tx.mMarketBranchMapping.findMany({
        where: {
          orgId: organizationId,
          store: { organizationId },
          ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
        },
        select: { storeId: true, mmarketBranchId: true, store: { select: { name: true } } },
        orderBy: [{ store: { name: "asc" } }, { storeId: "asc" }],
      });
      const stores = mappings
        .filter(({ mmarketBranchId }) => mmarketBranchId.trim())
        .map((mapping) => ({
          id: mapping.storeId,
          name: mapping.store.name,
          branchId: mapping.mmarketBranchId.trim(),
        }));
      const hasDuplicateBranches =
        new Set(stores.map(({ branchId }) => branchId)).size < stores.length;
      const rows: PreparationRow[] = [];
      const result = {
        stores: stores.map(({ id, name }) => ({ id, name })),
        rows,
        requiredPhotos: REQUIRED_PHOTOS,
        hasDuplicateBranches,
      };
      const branches = new Map(stores.map((store) => [store.id, store.branchId]));
      const offers = new Map<string, Offer>();
      const finish = () => inspect(tx, result, branches, offers);
      if (!stores.length) return finish();

      const storeIds = stores.map(({ id }) => id);
      const stockRows = await loadCandidateStock(tx, organizationId, storeIds);
      const stockByProduct = new Map<string, CandidateStock[]>();
      for (const stock of stockRows) {
        const previous = stockByProduct.get(stock.productId) ?? [];
        previous.push(stock);
        stockByProduct.set(stock.productId, previous);
      }
      // Keep the working assortment visible even before an inventory record exists.
      const inactiveStock = new Map<string, PreparationRow["unavailable"]>();
      if (includeUnavailable) {
        const entries = await tx.$queryRaw<
          { productId: string; storeId: string; quantity: number | null }[]
        >`
         SELECT m."productId",m."storeId",i."onHand" AS quantity
         FROM "StoreProduct" m INNER JOIN "Product" p ON p.id=m."productId" AND p."organizationId"=m."organizationId"
         LEFT JOIN "InventorySnapshot" i ON i."productId"=p.id AND i."storeId"=m."storeId" AND i."variantKey"='BASE' AND i."variantId" IS NULL
         WHERE m."organizationId"=${organizationId} AND m."isActive" AND NOT p."isDeleted"
           AND m."storeId" IN (${Prisma.join(storeIds)}) AND (i."onHand" IS NULL OR i."onHand"<=0)
         ORDER BY m."productId",m."storeId"`;
        for (const entry of entries) {
          const stock = stockByProduct.get(entry.productId) ?? [];
          if (stock.some((x) => x.storeId === entry.storeId)) continue;
          stockByProduct.set(entry.productId, stock);
          const list = inactiveStock.get(entry.productId) ?? [];
          list.push({ storeId: entry.storeId, quantity: entry.quantity });
          inactiveStock.set(entry.productId, list);
        }
      }
      const productIds = [...stockByProduct.keys()];
      if (!productIds.length) return finish();

      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { retailWholesaleEnabled: true },
      });
      const skuCounts = new Map<string, number>();

      for (let offset = 0; offset < productIds.length; offset += READ_BATCH_SIZE) {
        const ids = productIds.slice(offset, offset + READ_BATCH_SIZE);
        const products = await tx.product.findMany({
          where: { organizationId, id: { in: ids } },
          select: {
            id: true,
            sku: true,
            name: true,
            category: true,

            basePriceKgs: true,
            barcodes: {
              where: { organizationId },
              orderBy: { value: "asc" },
              select: { value: true },
            },

            storePrices: {
              where: { organizationId, storeId: { in: storeIds }, variantKey: "BASE" },
              select: { storeId: true, priceKgs: true },
            },
          },
        });
        const [photos, sellingPrice] = await Promise.all([
          loadPhotoLinks(tx, organizationId, ids),
          mMarketSellingPrices(
            tx,
            organizationId,
            storeIds,
            ids,
            organization.retailWholesaleEnabled,
          ),
        ]);

        const photosByProduct = new Map<string, { direct: Set<string>; hasInvalid: boolean }>();
        for (const photo of photos) {
          if (photo.url !== null && !photo.url.trim()) continue;
          const media = photosByProduct.get(photo.productId) ?? {
            direct: new Set<string>(),
            hasInvalid: false,
          };
          const url = photo.url && directPhotoUrl(photo.url.trim());
          if (url) media.direct.add(url);
          else media.hasInvalid = true;
          photosByProduct.set(photo.productId, media);
        }
        for (const product of products) {
          const sku = product.sku.trim();
          if (sku) skuCounts.set(sku.toUpperCase(), (skuCounts.get(sku.toUpperCase()) ?? 0) + 1);
          const name = product.name.trim();
          const category = product.category?.trim() ?? "";
          const issues: PreparationIssue[] = [];
          if (!sku) issues.push("missingSku");
          if (name.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH)
            issues.push("invalidName");
          const stock = stockByProduct.get(product.id) ?? [];
          const storePrices = new Map(
            product.storePrices.map(({ storeId, priceKgs }) => [storeId, priceKgs]),
          );
          const branchOffer = (item: {
            storeId: string;
            quantity: number | null;
            hasVariantStock?: boolean;
          }) => ({
            storeId: item.storeId,
            quantity: item.quantity,
            price: sellingPrice(
              product.id,
              item.storeId,
              storePrices.get(item.storeId) ?? product.basePriceKgs,
            ),
            hasVariantStock: item.hasVariantStock ?? false,
          });
          const available = stock.map(branchOffer);
          const prices = available.map((entry) => entry.price);
          if (prices.some((price) => price === null || price <= 0)) issues.push("missingPrice");
          if (new Set(prices.filter((price) => price !== null && price > 0)).size > 1)
            issues.push("priceConflict");
          if (stock.some(({ hasVariantStock }) => hasVariantStock)) issues.push("variantStock");

          const media = photosByProduct.get(product.id);
          const missingPhotos = Math.max(0, REQUIRED_PHOTOS - (media?.direct.size ?? 0));
          if (missingPhotos) issues.push("missingPhotos");
          if (media?.hasInvalid) issues.push("invalidPhotoLinks");

          offers.set(product.id, {
            price:
              issues.includes("priceConflict") || issues.includes("missingPrice")
                ? null
                : (prices[0] ?? null),
            branches: [
              ...available,
              ...(inactiveStock.get(product.id) ?? []).map(branchOffer),
            ].sort((a, b) => a.storeId.localeCompare(b.storeId)),
            images: [...(media?.direct ?? [])],
            stock: stock
              .map((item) => ({ branch_id: branches.get(item.storeId)!, quantity: item.quantity }))
              .sort((a, b) => a.branch_id.localeCompare(b.branch_id)),
          });
          rows.push({
            productId: product.id,
            sku,
            name,
            category,
            barcodes: product.barcodes.map(({ value }) => value),
            unavailable: inactiveStock.get(product.id) ?? [],
            storeIds: stock.map(({ storeId }) => storeId).sort(),
            issues,
            missingPhotos,
          });
        }
      }

      for (const row of rows) {
        if ((skuCounts.get(row.sku.toUpperCase()) ?? 0) > 1) row.issues.push("duplicateSku");
      }
      const collator = new Intl.Collator("ru", { numeric: true });
      rows.sort(
        (a, b) =>
          collator.compare(a.name, b.name) ||
          collator.compare(a.sku, b.sku) ||
          a.productId.localeCompare(b.productId),
      );
      return finish();
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
  );
}
