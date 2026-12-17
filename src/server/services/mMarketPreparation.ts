import { directMMarketPhoto as directPhotoUrl, MMARKET_REQUIRED_PHOTOS as REQUIRED_PHOTOS } from "./mMarketPhotoSource";
import { Prisma } from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import {
  MMARKET_BASE_TEMPLATE_DEFINITIONS,
  normalizeSpecLabel,
  toSpecString,
} from "./mMarketCatalogFields";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { resolveStrictStoreSellingPrice } from "./storeSellingPrice";

const MIN_NAME_LENGTH = 7;
const MAX_NAME_LENGTH = 250;
const MIN_DESCRIPTION_LENGTH = 50;
const READ_BATCH_SIZE = 1_000;

type PreparationIssue =
  | "missingSku"
  | "duplicateSku"
  | "invalidName"
  | "missingPrice"
  | "priceConflict"
  | "variantStock"
  | "missingCategory"
  | "shortDescription"
  | "missingPhotos"
  | "invalidPhotoLinks"
  | "missingSpecs";

type PreparationRow = {
  productId: string;
  sku: string;
  name: string;
  category: string;
  barcodes: string[];
  storeIds: string[];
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
      SELECT id AS "productId", "photoUrl" AS url FROM "Product"
      WHERE "organizationId" = ${organizationId} AND id IN (${Prisma.join(productIds)})
      UNION ALL
      SELECT "productId", url FROM "ProductImage"
      WHERE "organizationId" = ${organizationId} AND "productId" IN (${Prisma.join(productIds)})
    ) AS photos
    WHERE photos.url ~ '[^[:space:]]'
  `;

export const getMMarketPreparation = async (
  organizationId: string,
  accessibleStoreIds: string[] | null,
): Promise<MMarketPreparation> => {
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
      if (!stores.length) return result;

      const storeIds = stores.map(({ id }) => id);
      const stockRows = await loadCandidateStock(tx, organizationId, storeIds);
      const stockByProduct = new Map<string, CandidateStock[]>();
      for (const stock of stockRows) {
        const previous = stockByProduct.get(stock.productId) ?? [];
        previous.push(stock);
        stockByProduct.set(stock.productId, previous);
      }
      const productIds = [...stockByProduct.keys()];
      if (!productIds.length) return result;

      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { retailWholesaleEnabled: true },
      });
      const requiredSpecKeys = new Set<string>(
        MMARKET_BASE_TEMPLATE_DEFINITIONS.map(({ labelRu }) => normalizeSpecLabel(labelRu)),
      );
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
            description: true,
            basePriceKgs: true,
            barcodes: {
              where: { organizationId },
              orderBy: { value: "asc" },
              select: { value: true },
            },
            attributeValues: { where: { organizationId }, select: { key: true, value: true } },
            storePrices: {
              where: { organizationId, storeId: { in: storeIds }, variantKey: "BASE" },
              select: { storeId: true, priceKgs: true },
            },
          },
        });
        const [photos, retailPrices, templates] = await Promise.all([
          loadPhotoLinks(tx, organizationId, ids),
          organization.retailWholesaleEnabled
            ? tx.storePriceTypes.findMany({
                where: {
                  organizationId,
                  storeId: { in: storeIds },
                  productId: { in: ids },
                  variantKey: "BASE",
                  retailPriceKgs: { not: null },
                },
                select: { storeId: true, productId: true, retailPriceKgs: true },
              })
            : [],
          tx.categoryAttributeTemplate.findMany({
            where: {
              organizationId,
              category: {
                in: [
                  ...new Set(
                    products.map(({ category }) => category?.trim() ?? "").filter(Boolean),
                  ),
                ],
              },
            },
            select: {
              category: true,
              attributeKey: true,
              definition: { select: { labelRu: true } },
            },
          }),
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
        const retailPricesByProduct = new Map<string, Map<string, Prisma.Decimal | null>>();
        for (const price of retailPrices) {
          const prices = retailPricesByProduct.get(price.productId) ?? new Map();
          prices.set(price.storeId, price.retailPriceKgs);
          retailPricesByProduct.set(price.productId, prices);
        }
        const templatesByCategory = new Map<string, Map<string, string>>();
        for (const template of templates) {
          const attributes = templatesByCategory.get(template.category) ?? new Map();
          const label = normalizeSpecLabel(template.definition?.labelRu?.trim() || template.attributeKey);
          attributes.set(
            template.attributeKey,
            label === "производитель" ? "производители" : label === "модели" ? "модель" : label,
          );
          templatesByCategory.set(template.category, attributes);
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
          if (!category) issues.push("missingCategory");
          if ((product.description?.trim().length ?? 0) < MIN_DESCRIPTION_LENGTH)
            issues.push("shortDescription");

          const stock = stockByProduct.get(product.id) ?? [];
          const baseStock = stock.filter(({ hasBaseStock }) => hasBaseStock);
          const pricingStock = baseStock.length ? baseStock : stock;
          const storePrices = new Map(
            product.storePrices.map(({ storeId, priceKgs }) => [storeId, priceKgs]),
          );
          const retail = retailPricesByProduct.get(product.id);
          const prices = pricingStock.map(
            ({ storeId }) =>
              resolveStrictStoreSellingPrice({
                enabled: organization.retailWholesaleEnabled,
                mode: "RETAIL",
                standard: storePrices.get(storeId) ?? product.basePriceKgs,
                retail: retail?.get(storeId),
              }).price?.toNumber() ?? null,
          );
          if (
            !prices.length ||
            prices.some((price) => price === null || !Number.isFinite(price) || price < 0)
          ) {
            issues.push("missingPrice");
          }
          if (new Set(prices.filter((price) => price !== null)).size > 1)
            issues.push("priceConflict");
          if (stock.some(({ hasVariantStock }) => hasVariantStock)) issues.push("variantStock");

          const media = photosByProduct.get(product.id);
          const missingPhotos = Math.max(0, REQUIRED_PHOTOS - (media?.direct.size ?? 0));
          if (missingPhotos) issues.push("missingPhotos");
          if (media?.hasInvalid) issues.push("invalidPhotoLinks");

          const attributes = templatesByCategory.get(category);
          const filledKeys = new Set(
            product.attributeValues
              .filter(({ value }) => toSpecString(value) !== null)
              .map(({ key }) => key),
          );
          const filledSpecKeys = new Set([...filledKeys].map((key) => attributes?.get(key)));
          if (
            !attributes ||
            [...attributes.keys()].some((key) => !filledKeys.has(key)) ||
            [...requiredSpecKeys].some((key) => !filledSpecKeys.has(key))
          )
            issues.push("missingSpecs");

          rows.push({
            productId: product.id,
            sku,
            name,
            category,
            barcodes: product.barcodes.map(({ value }) => value),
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
      return result;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
  );
};
