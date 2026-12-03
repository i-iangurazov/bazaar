import { Prisma } from "@prisma/client";

import { eventBus } from "@/server/events/eventBus";
import { getLogger } from "@/server/logging";

import { writeAssortmentPrices, type AssortmentPriceWrite } from "./assortmentPrices";
import { writeAuditLog } from "./audit";
import { toJson } from "./json";
import { getOrganizationPlan, resolveOrganizationAccessState } from "./planLimits";
import { resolveStrictStoreSellingPrice } from "./storeSellingPrice";

type Tx = Prisma.TransactionClient;
type Scope = { organizationId: string; storeId: string; productId: string };
type Link = { id: string; sourceStoreId: string; targetStoreId: string };
type Prices = Pick<AssortmentPriceWrite, "retail" | "wholesale">;

export type WarehousePriceEditField = {
  variantKey: string;
  retail?: true;
  wholesale?: true;
};

const priceKey = (storeId: string, variantKey: string) => JSON.stringify([storeId, variantKey]);
const configurationLockKey = (organizationId: string) => `warehouse-prices:${organizationId}`;

async function readPrices(tx: Tx, scope: Scope, storeIds: string[], variantKeys?: string[]) {
  const { organizationId, productId } = scope;
  const where = {
    organizationId,
    productId,
    storeId: { in: storeIds },
    ...(variantKeys ? { variantKey: { in: variantKeys } } : {}),
  };
  const [organization, product, standard, typed] = await Promise.all([
    tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { retailWholesaleEnabled: true },
    }),
    tx.product.findFirst({
      where: { organizationId, id: productId, isDeleted: false },
      select: { basePriceKgs: true },
    }),
    tx.storePrice.findMany({
      where,
      select: { storeId: true, variantKey: true, priceKgs: true },
    }),
    tx.storePriceTypes.findMany({
      where,
      select: { storeId: true, variantKey: true, retailPriceKgs: true, wholesalePriceKgs: true },
    }),
  ]);
  if (!product) return null;

  const { retailWholesaleEnabled } = organization;
  const standards = new Map(standard.map((row) => [priceKey(row.storeId, row.variantKey), row]));
  const types = new Map(typed.map((row) => [priceKey(row.storeId, row.variantKey), row]));
  return {
    retailWholesaleEnabled,
    at(storeId: string, variantKey: string): Prices {
      const key = priceKey(storeId, variantKey);
      const local = types.get(key);
      const fallback = variantKey === "BASE" ? product.basePriceKgs : null;
      const retail = resolveStrictStoreSellingPrice({
        enabled: retailWholesaleEnabled,
        mode: "RETAIL",
        standard: standards.get(key)?.priceKgs ?? fallback,
        retail: local?.retailPriceKgs,
      }).price;
      return {
        retail: retail?.toString() ?? null,
        wholesale: retailWholesaleEnabled ? local?.wholesalePriceKgs?.toString() ?? null : null,
      };
    },
  };
}

type EditContext = {
  scope: Scope;
  links: Link[];
  before: NonNullable<Awaited<ReturnType<typeof readPrices>>>;
};

export async function lockWarehousePrices(
  tx: Pick<Tx, "$executeRaw">,
  organizationId: string,
) {
  const key = configurationLockKey(organizationId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Capture the directly edited store's selling prices before the ordinary writer runs. */
export async function prepareWarehousePriceEdit(tx: Tx, scope: Scope): Promise<EditContext | null> {
  // Lock order for an ordinary edit is configuration (shared), product, then
  // price rows. Other products can save concurrently while configuration is stable.
  const configurationKey = configurationLockKey(scope.organizationId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${configurationKey}, 0))`;
  const links = await tx.warehousePriceLink.findMany({
    where: {
      organizationId: scope.organizationId,
      OR: [{ sourceStoreId: scope.storeId }, { targetStoreId: scope.storeId }],
    },
    select: { id: true, sourceStoreId: true, targetStoreId: true },
    orderBy: [{ targetStoreId: "asc" }, { id: "asc" }],
  });
  if (!links.length) return null;
  const productKey = `warehouse-price-edit:${JSON.stringify([scope.organizationId, scope.productId])}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${productKey}, 0))`;

  // The full editor can still save a local price on a plan without this feature.
  // Keep configured links dormant until store pricing is available again.
  if (links.some((link) => link.sourceStoreId === scope.storeId)) {
    const organization = await getOrganizationPlan(scope.organizationId, tx);
    if (!organization.entitlements.features.storePrices || !resolveOrganizationAccessState(organization).hasAccess)
      return null;
  }
  const before = await readPrices(tx, scope, [scope.storeId]);
  return before ? { scope, links, before } : null;
}

export async function finishWarehousePriceEdit(
  tx: Tx,
  context: EditContext | null,
  edit: { actorId: string; requestId: string; fields: readonly WarehousePriceEditField[] },
): Promise<string[]> {
  if (!context || !edit.fields.length) return [];
  const { scope, links, before } = context;
  const { organizationId, productId, storeId } = scope;
  const { actorId, requestId } = edit;
  const storeIds = [...new Set(links.flatMap((link) => [link.sourceStoreId, link.targetStoreId]))].sort();
  const product = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Product"
    WHERE id = ${productId} AND "organizationId" = ${organizationId} AND NOT "isDeleted"
    FOR SHARE
  `;
  if (!product.length) return [];

  // Hold the participating assignments until commit so a concurrent removal or
  // hide cannot turn an ordinary price update into a write for an absent card.
  const assignments = await tx.$queryRaw<{ storeId: string }[]>`
    SELECT "storeId" FROM "StoreProduct"
    WHERE "organizationId" = ${organizationId} AND "productId" = ${productId}
      AND "storeId" IN (${Prisma.join(storeIds)})
      AND "isActive" AND NOT "isHidden"
    ORDER BY "storeId"
    FOR SHARE
  `;
  const visibleStores = new Set(assignments.map((row) => row.storeId));
  const incoming = links.find((link) => link.targetStoreId === storeId);
  const eligible = links.filter(
    (link) => visibleStores.has(link.sourceStoreId) && visibleStores.has(link.targetStoreId),
  );
  if (!visibleStores.has(storeId) || (!incoming && !eligible.length)) return [];

  const fields = new Map<string, WarehousePriceEditField>();
  for (const field of edit.fields) {
    const prior = fields.get(field.variantKey);
    fields.set(field.variantKey, {
      variantKey: field.variantKey,
      retail: prior?.retail || field.retail,
      wholesale: prior?.wholesale || field.wholesale,
    });
  }
  const variants = [...fields.keys()].filter((key) => key !== "BASE").sort();
  const activeVariants = variants.length
    ? await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "ProductVariant"
      WHERE "productId" = ${productId} AND "isActive" AND id IN (${Prisma.join(variants)})
      ORDER BY id
      FOR SHARE
    `
    : [];
  const activeKeys = new Set(["BASE", ...activeVariants.map((row) => row.id)]);
  const after = await readPrices(tx, scope, [...visibleStores], [...activeKeys]);
  if (!after) return [];

  const changes = [...fields.values()].flatMap((field) => {
    const { variantKey } = field;
    if (!activeKeys.has(variantKey)) return [];
    const previous = before.at(storeId, variantKey);
    const current = after.at(storeId, variantKey);
    const retail = Boolean(field.retail && previous.retail !== current.retail);
    const wholesale = Boolean(
      field.wholesale && after.retailWholesaleEnabled && previous.wholesale !== current.wholesale,
    );
    return retail || wholesale ? [{ variantKey, previous, current, retail, wholesale }] : [];
  });
  if (!changes.length) return [];

  if (incoming) {
    for (const change of changes) {
      const key = { linkId: incoming.id, productId, variantKey: change.variantKey };
      await tx.warehousePriceOverride.upsert({
        where: { linkId_productId_variantKey: key },
        create: { ...key, retail: change.retail, wholesale: change.wholesale },
        update: {
          retail: change.retail ? true : undefined,
          wholesale: change.wholesale ? true : undefined,
        },
      });
    }
    await writeAuditLog(tx, {
      organizationId,
      actorId,
      requestId,
      action: "WAREHOUSE_PRICE_OVERRIDE",
      entity: "Product",
      entityId: productId,
      after: toJson({ storeId, changes }),
    });
    return [];
  }

  const targetIds = eligible.map((link) => link.targetStoreId);
  const bindingKeys = [...new Set(["BASE", ...changes.map((change) => change.variantKey)])];
  const [overrides, bindings] = await Promise.all([
    tx.warehousePriceOverride.findMany({
      where: { productId, linkId: { in: eligible.map((link) => link.id) } },
      select: { linkId: true, variantKey: true, retail: true, wholesale: true },
    }),
    // Ordinary linked edits and price book publications are Serializable.
    // Hold existing protections through commit and detect concurrent insertions.
    tx.$queryRaw<Array<{
      storeId: string; variantKey: string; retailShared: boolean; wholesaleShared: boolean;
    }>>`
      SELECT "storeId", "variantKey", "retailShared", "wholesaleShared"
      FROM "PriceBookStoreItem"
      WHERE "organizationId" = ${organizationId} AND "productId" = ${productId}
        AND "storeId" IN (${Prisma.join(targetIds)}) AND "variantKey" IN (${Prisma.join(bindingKeys)})
      ORDER BY "storeId", "variantKey"
      FOR SHARE
    `,
  ]);
  const local = new Map(overrides.map((row) => [priceKey(row.linkId, row.variantKey), row]));
  const shared = new Map(bindings.map((row) => [priceKey(row.storeId, row.variantKey), row]));
  const updates: Array<{
    storeId: string;
    prices: Array<{ variantKey: string; before: Prices; after: Prices }>;
  }> = [];

  for (const link of eligible) {
    const targetStoreId = link.targetStoreId;
    const writes: AssortmentPriceWrite[] = [];
    const clears: string[] = [];
    const prices: (typeof updates)[number]["prices"] = [];
    for (const change of changes) {
      const { variantKey, current } = change;
      const previous = after.at(targetStoreId, variantKey);
      const override = local.get(priceKey(link.id, variantKey));
      const binding = shared.get(priceKey(targetStoreId, variantKey));
      const inherited = variantKey === "BASE" ? null : shared.get(priceKey(targetStoreId, "BASE"));
      const retail = change.retail && current.retail !== null &&
        previous.retail !== current.retail && !override?.retail && !binding?.retailShared &&
        !(previous.retail === null && inherited?.retailShared);
      const wholesale = change.wholesale &&
        previous.wholesale !== current.wholesale && !override?.wholesale && !binding?.wholesaleShared &&
        !(previous.wholesale === null && inherited?.wholesaleShared);
      if (!retail && !wholesale) continue;

      // A null in the normal batch writer preserves a field. Clearing wholesale
      // only updates a row which already has an explicit target wholesale price.
      if (retail || (wholesale && current.wholesale !== null)) {
        writes.push({
          productId,
          variantKey,
          retail: retail ? current.retail : null,
          wholesale: wholesale ? current.wholesale : null,
        });
      }
      if (wholesale && current.wholesale === null) clears.push(variantKey);
      prices.push({
        variantKey,
        before: previous,
        after: {
          retail: retail ? current.retail : previous.retail,
          wholesale: wholesale ? current.wholesale : previous.wholesale,
        },
      });
    }
    if (!prices.length) continue;
    await writeAssortmentPrices(
      tx,
      { organizationId, toStoreId: targetStoreId, actorId },
      writes,
      after.retailWholesaleEnabled,
    );
    if (clears.length) {
      await tx.storePriceTypes.updateMany({
        where: {
          organizationId,
          storeId: targetStoreId,
          productId,
          variantKey: { in: clears },
          wholesalePriceKgs: { not: null },
        },
        data: { wholesalePriceKgs: null, updatedById: actorId },
      });
    }
    updates.push({ storeId: targetStoreId, prices });
  }

  if (updates.length) {
    await writeAuditLog(tx, {
      organizationId,
      actorId,
      requestId,
      action: "WAREHOUSE_PRICES_SYNC",
      entity: "Product",
      entityId: productId,
      after: toJson({ sourceStoreId: storeId, targets: updates }),
    });
  }
  return updates.map((update) => update.storeId);
}

/** Catalog and POS clients already refresh through the existing pricing event. */
export async function publishWarehousePriceUpdates(organizationId: string, storeIds: readonly string[]) {
  if (!storeIds.length) return;
  try {
    const [{ invalidateBazaarCatalogCacheForStore }, { invalidateBazaarApiProductsCacheForStore }] =
      await Promise.all([import("./bazaarCatalog"), import("./bazaarApi")]);
    await Promise.all([...new Set(storeIds)].map(async (storeId) => {
      try {
        eventBus.publish({ type: "pricing.updated", payload: { storeId } });
        await Promise.all([
          invalidateBazaarCatalogCacheForStore(organizationId, storeId),
          invalidateBazaarApiProductsCacheForStore(organizationId, storeId),
        ]);
      } catch {
        getLogger().warn({ storeId }, "committed warehouse price notification failed");
      }
    }));
  } catch {
    getLogger().warn({ organizationId }, "could not publish committed warehouse prices");
  }
}
