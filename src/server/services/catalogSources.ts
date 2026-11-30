import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import { eventBus } from "@/server/events/eventBus";
import { getLogger } from "@/server/logging";
import { AppError } from "./errors";
import { lockAssortment, publishAssortmentChange } from "./assortmentPolicy";
import { planMissingAssortmentPrices, writeMissingAssortmentPrices } from "./assortmentPrices";
import { assertTrialActive } from "./planLimits";
import { assertUserCanAccessStore } from "./storeAccess";
import { withIdempotency } from "./idempotency";
import { writeAuditLog } from "./audit";
import { toJson } from "./json";
import { countActiveStoreCards } from "./storeCardCounts";

type Tx = Prisma.TransactionClient;
const unique = (ids: string[]) => [...new Set(ids)].sort();
export const catalogSettingsSchema = z
  .object({
    storeId: z.string().min(1),
    connections: z
      .array(
        z
          .object({
            key: z.string().min(1).max(200),
            enabled: z.boolean(),
            scope: z.enum(["ALL", "SELECTED"]),
            productIds: z.array(z.string().min(1)).max(20_000).default([]),
          })
          .strict(),
      )
      .max(100),
    confirmProductIds: z.array(z.string().min(1)).max(20_000).default([]),
    copyPricesFromSourceKey: z.string().min(1).max(200).optional(),
  })
  .strict();
export type CatalogSettings = z.infer<typeof catalogSettingsSchema>;
type Source = {
  key: string;
  catalogId: string | null;
  name: string;
  sourceStoreId: string | null;
  sourceName: string | null;
  includeFuture: boolean;
  productIds: string[];
  memberIds: string[];
  shared: boolean;
};

/** Read-only compatibility projection. Never infers ownership from stock or group membership. */
async function graph(tx: Tx, organizationId: string) {
  const [stores, allAssignments, catalogs, rules, subscriptions] = await Promise.all([
    tx.store.findMany({
      where: { organizationId },
      select: {
        id: true,
        name: true,
        code: true,
        productCatalogId: true,
        directedAssortment: true,
        catalogSourcesConfigured: true,
        updatedAt: true,
      },
      orderBy: { name: "asc" },
    }),
    // One join avoids hydrating the same nested Product up to once per store.
    // Preserve archived assignments in the compatibility fingerprint.
    tx.$queryRaw<
      Array<{
        storeId: string;
        productId: string;
        isDeleted: boolean;
        isActive: boolean;
        isHidden: boolean;
        isDirect: boolean;
        isHistorical: boolean;
        updatedAt: Date;
      }>
    >`SELECT a."storeId", a."productId", p."isDeleted", a."isActive", a."isHidden",
        a."isDirect", a."isHistorical", a."updatedAt"
      FROM "StoreProduct" a JOIN "Product" p ON p.id=a."productId" AND p."organizationId"=a."organizationId"
      WHERE a."organizationId"=${organizationId}
      ORDER BY a."storeId", a."productId"`.then((rows) =>
      rows.map(({ isDeleted, ...a }) => ({ ...a, product: { isDeleted } })),
    ),
    tx.productCatalog.findMany({
      where: { organizationId },
      include: {
        products: {
          where: { product: { organizationId } },
          select: { productId: true, product: { select: { isDeleted: true } } },
          orderBy: { productId: "asc" },
        },
      },
      orderBy: { id: "asc" },
    }),
    tx.assortmentRule.findMany({
      where: { organizationId },
      include: {
        grants: {
          where: { product: { organizationId } },
          select: { productId: true, product: { select: { isDeleted: true } } },
          orderBy: { productId: "asc" },
        },
      },
      orderBy: { id: "asc" },
    }),
    tx.storeCatalog.findMany({
      where: { store: { organizationId }, catalog: { organizationId } },
      orderBy: [{ storeId: "asc" }, { catalogId: "asc" }],
    }),
  ]);
  const assignments = allAssignments.filter((a) => !a.product.isDeleted);
  const visibleIds = new Set(assignments.map((a) => a.productId));
  for (const c of catalogs)
    for (const p of c.products) if (!p.product.isDeleted) visibleIds.add(p.productId);
  for (const r of rules)
    for (const p of r.grants) if (!p.product.isDeleted) visibleIds.add(p.productId);
  const sources = new Map<string, Source>();
  for (const c of catalogs) {
    const legacyIds = stores
      .filter((s) => !s.directedAssortment && s.productCatalogId === c.id)
      .map((s) => s.id);
    sources.set(c.sourceKey ?? `catalog:${c.id}`, {
      key: c.sourceKey ?? `catalog:${c.id}`,
      catalogId: c.id,
      name: c.name,
      sourceStoreId: c.sourceStoreId,
      sourceName: stores.find((s) => s.id === c.sourceStoreId)?.name ?? null,
      includeFuture: c.includeFuture,
      shared: !c.sourceStoreId,
      memberIds: unique([
        ...c.products.map((p) => p.productId),
        ...allAssignments
          .filter((a) => (a.isActive || a.isHidden) && legacyIds.includes(a.storeId))
          .map((a) => a.productId),
      ]),
      productIds: unique([
        ...c.products.filter((p) => !p.product.isDeleted).map((p) => p.productId),
        ...assignments
          .filter((a) => (a.isActive || a.isHidden) && legacyIds.includes(a.storeId))
          .map((a) => a.productId),
      ]),
    });
  }
  for (const s of stores) {
    const key = `store:${s.id}`,
      prior = sources.get(key),
      baseline = sources.get(`baseline:${s.id}`);
    sources.set(key, {
      key,
      catalogId: prior?.catalogId ?? null,
      name: s.name,
      sourceStoreId: s.id,
      sourceName: s.name,
      includeFuture: true,
      shared: false,
      memberIds: unique([
        ...(baseline?.memberIds ?? []),
        ...allAssignments
          .filter((a) => a.storeId === s.id && a.isDirect && (a.isActive || a.isHidden))
          .map((a) => a.productId),
      ]),
      productIds: unique([
        ...(baseline?.productIds ?? []),
        ...assignments
          .filter((a) => a.storeId === s.id && a.isDirect && (a.isActive || a.isHidden))
          .map((a) => a.productId),
      ]),
    });
    if (!s.catalogSourcesConfigured && !s.productCatalogId) {
      const history = allAssignments
        .filter((a) => a.storeId === s.id && a.isActive && !a.isDirect && a.isHistorical)
        .map((a) => a.productId);
      // Also represent unproven assignments which have no recorded granting rule.
      const granted = new Set(
        rules
          .filter((r) => r.targetStoreId === s.id)
          .flatMap((r) => r.grants.map((g) => g.productId)),
      );
      const unmatched = allAssignments
        .filter(
          (a) =>
            a.storeId === s.id &&
            a.isActive &&
            !a.isDirect &&
            !a.isHistorical &&
            !granted.has(a.productId),
        )
        .map((a) => a.productId);
      if (history.length || unmatched.length)
        sources.set(`history:${s.id}`, {
          key: `history:${s.id}`,
          catalogId: null,
          name: `Сохранённый общий каталог · ${s.name}`,
          sourceStoreId: null,
          sourceName: null,
          includeFuture: false,
          shared: true,
          memberIds: unique([...history, ...unmatched]),
          productIds: unique([...history, ...unmatched]).filter((id) => visibleIds.has(id)),
        });
    }
  }
  const ruleKeys = new Map<string, string>();
  for (const r of rules) {
    const direct = sources.get(`store:${r.sourceStoreId}`)!;
    const granted = r.grants.map((g) => g.productId);
    const directMembers = new Set(direct.memberIds);
    if (granted.every((id) => directMembers.has(id))) {
      ruleKeys.set(r.id, direct.key);
      continue;
    }
    const key = `rule:${r.id}`;
    ruleKeys.set(r.id, key);
    if (!sources.has(key))
      sources.set(key, {
        key,
        catalogId: null,
        name: `Подборка · ${direct.sourceName}`,
        sourceStoreId: r.sourceStoreId,
        sourceName: direct.sourceName,
        includeFuture: r.active && r.scope === "ALL" && r.includeFuture,
        shared: false,
        memberIds: unique([
          ...granted,
          ...(r.active && r.scope === "ALL" && r.includeFuture ? direct.memberIds : []),
        ]),
        productIds: unique([
          ...granted.filter((id) => visibleIds.has(id)),
          ...(r.active && r.scope === "ALL" && r.includeFuture ? direct.productIds : []),
        ]),
      });
  }
  const settings = (storeId: string): CatalogSettings => {
    const store = stores.find((s) => s.id === storeId);
    if (!store) throw new AppError("storeNotFound", "NOT_FOUND", 404);
    if (store.catalogSourcesConfigured)
      return {
        storeId,
        confirmProductIds: [],
        connections: subscriptions
          .filter((s) => s.storeId === storeId)
          .map((s) => ({
            key: [...sources.values()].find((c) => c.catalogId === s.catalogId)!.key,
            enabled: s.enabled,
            scope: s.scope as "ALL" | "SELECTED",
            productIds: s.selectedProductIds,
          })),
      };
    const connections: CatalogSettings["connections"] = [];
    const hasPeers = stores.some(
      (s) =>
        s.id !== storeId && !s.directedAssortment && s.productCatalogId === store.productCatalogId,
    );
    const ownIds = new Set(sources.get(`store:${storeId}`)!.memberIds);
    const needsShared =
      store.productCatalogId &&
      (hasPeers ||
        sources.get(`catalog:${store.productCatalogId}`)!.memberIds.some((id) => !ownIds.has(id)));
    if (needsShared)
      connections.push({
        key: `catalog:${store.productCatalogId}`,
        enabled: true,
        scope: "ALL",
        productIds: [],
      });
    if (sources.has(`history:${storeId}`))
      connections.push({ key: `history:${storeId}`, enabled: true, scope: "ALL", productIds: [] });
    for (const rule of rules.filter((r) => r.targetStoreId === storeId)) {
      const key = ruleKeys.get(rule.id)!;
      const ids = rule.grants.map((g) => g.productId);
      const grantedIds = new Set(ids);
      const activeIds = allAssignments
        .filter((a) => a.storeId === storeId && a.isActive && grantedIds.has(a.productId))
        .map((a) => a.productId);
      connections.push({
        key,
        enabled: activeIds.length > 0 || rule.active,
        scope: rule.active && rule.scope === "ALL" && rule.includeFuture ? "ALL" : "SELECTED",
        productIds: unique(ids),
      });
    }
    return { storeId, confirmProductIds: [], connections };
  };
  return { stores, assignments, catalogs, rules, subscriptions, sources, settings };
}
const metadata = (s: Source, selectedIds: string[] = []) => {
  const { productIds, memberIds, ...rest } = s;
  void memberIds;
  const available = new Set(productIds);
  return {
    ...rest,
    total: productIds.length,
    unavailableSelectedIds: selectedIds.filter((id) => !available.has(id)),
  };
};
export async function getCatalogSettings(
  organizationId: string,
  storeId?: string,
  productId?: string,
) {
  return prisma.$transaction(
    async (tx) => {
      const g = await graph(tx, organizationId);
      const cardCounts = await countActiveStoreCards(tx, organizationId, g.stores.map((s) => s.id));
      const stores = g.stores.map((s) => ({
        ...s,
        baseCount: g.sources.get(`store:${s.id}`)!.productIds.length,
        availableCount: cardCounts.get(s.id) ?? 0,
        hasBaseline: g.sources.has(`baseline:${s.id}`),
      }));
      const store = g.stores.find((s) => s.id === storeId) ?? (!storeId ? g.stores[0] : null);
      if (!store) {
        if (storeId) throw new AppError("storeNotFound", "NOT_FOUND", 404);
        return {
          stores,
          store: null,
          sources: [],
          settings: null,
          total: 0,
          ownCount: 0,
        };
      }
      const settings = g.settings(store.id);
      const selectedBySource = new Map(settings.connections.map((c) => [c.key, c.productIds]));
      return {
        stores,
        store,
        sources: [...g.sources.values()].map((s) => ({
          ...metadata(s, selectedBySource.get(s.key) ?? []),
          containsRequestedProduct: Boolean(productId && s.productIds.includes(productId)),
        })),
        receivingStores: g.stores
          .filter(
            (s) =>
              s.id !== store.id &&
              g
                .settings(s.id)
                .connections.some(
                  (c) =>
                    c.key === `store:${store.id}` &&
                    c.enabled &&
                    (c.scope === "ALL" || c.productIds.length > 0),
                ),
          )
          .map((s) => ({ id: s.id, name: s.name })),
        settings,
        total: cardCounts.get(store.id) ?? 0,
        ownCount: g.sources.get(`store:${store.id}`)!.productIds.length,
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10_000,
      timeout: 30_000,
    },
  );
}
// Resolve the same enabled membership that is shown in the store's source settings.
export async function resolveInventoryAssortmentProductIds(
  organizationId: string,
  storeId: string,
  sourceKey: string,
): Promise<string[]> {
  return prisma.$transaction(async (tx) => {
    const g = await graph(tx, organizationId);
    const connections = g.settings(storeId).connections.filter(
      (connection) => connection.key === sourceKey && connection.enabled,
    );
    const members = g.sources.get(sourceKey)?.productIds;
    if (!members || !connections.length) return [];
    if (connections.some((connection) => connection.scope === "ALL")) return members;
    const selectedIds = new Set(connections.flatMap((connection) => connection.productIds));
    return members.filter((id) => selectedIds.has(id));
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}

export async function getCatalogProducts(input: {
  organizationId: string;
  storeId: string;
  key: string;
  search?: string;
  page: number;
  allIds?: boolean;
}) {
  return prisma.$transaction(
    async (tx) => {
      const g = await graph(tx, input.organizationId);
      const settings = g.settings(input.storeId);
      const source = g.sources.get(input.key);
      if (!source) throw new AppError("productCatalogNotFound", "NOT_FOUND", 404);
      const where: Prisma.ProductWhereInput = {
        organizationId: input.organizationId,
        isDeleted: false,
        id: { in: source.productIds },
        ...(input.search
          ? {
              OR: [
                { name: { contains: input.search, mode: "insensitive" } },
                { sku: { contains: input.search, mode: "insensitive" } },
                { barcodes: { some: { value: { contains: input.search } } } },
              ],
            }
          : {}),
      };
      const total = await tx.product.count({ where });
      if (input.allIds && total > 20_000)
        throw new AppError("assortmentSelectionLimit", "BAD_REQUEST", 400);
      const items = await tx.product.findMany({
        where,
        select: { id: true, name: true, sku: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...(input.allIds ? {} : { skip: (input.page - 1) * 50, take: 50 }),
      });
      // Build membership lookups once, including for the bulk selection response.
      const activeAssignments = g.assignments.filter(
        (a) => a.storeId === input.storeId && a.isActive,
      );
      const available = new Set(activeAssignments.map((a) => a.productId));
      const own = new Set(activeAssignments.filter((a) => a.isDirect).map((a) => a.productId));
      const connections = settings.connections
        .filter((c) => c.enabled)
        .map((c) => ({
          key: c.key,
          members: new Set(g.sources.get(c.key)?.productIds ?? []),
          selected: c.scope === "SELECTED" ? new Set(c.productIds) : null,
        }));
      const reasons = (id: string) => [
        ...(own.has(id) ? ["OWN"] : []),
        ...connections
          .filter((c) => c.members.has(id) && (!c.selected || c.selected.has(id)))
          .map((c) => c.key),
      ];
      return {
        total,
        page: input.page,
        pageSize: 50,
        items: items.map((p) => ({
          ...p,
          available: available.has(p.id),
          reasons: reasons(p.id),
        })),
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10_000,
      timeout: 30_000,
    },
  );
}

async function planCatalogPriceCopy(
  tx: Tx,
  input: {
    organizationId: string;
    actorId: string;
    change: CatalogSettings;
    sources: ReadonlyMap<string, Source>;
    desired: ReadonlySet<string>;
  },
) {
  const { organizationId, actorId, change, sources, desired } = input;
  const key = change.copyPricesFromSourceKey;
  const connection = change.connections.find((candidate) => candidate.key === key && candidate.enabled);
  const source = key ? sources.get(key) : undefined;
  const fromStoreId = source?.sourceStoreId;
  if (!connection || !source || !fromStoreId || fromStoreId === change.storeId) {
    throw new AppError("assortmentPriceSourceUnavailable", "BAD_REQUEST", 400);
  }
  const actor = await tx.user.findFirst({
    where: { id: actorId, organizationId, isActive: true, deletedAt: null },
    select: { id: true, role: true, isOrgOwner: true },
  });
  if (!actor || (actor.role !== "ADMIN" && !actor.isOrgOwner)) {
    throw new AppError("forbidden", "FORBIDDEN", 403);
  }
  for (const storeId of [change.storeId, fromStoreId]) {
    await assertUserCanAccessStore(tx, { ...actor, organizationId }, storeId);
  }
  const organization = await assertTrialActive(organizationId, tx);
  if (!organization.entitlements.features.storePrices) {
    throw new AppError("featureLockedStorePrices", "FORBIDDEN", 403);
  }

  const selected = connection.scope === "SELECTED" ? new Set(connection.productIds) : null;
  const productIds = source.productIds.filter((id) => desired.has(id) && (!selected || selected.has(id)));
  const products = await tx.product.findMany({
    where: {
      organizationId,
      id: { in: productIds },
      isDeleted: false,
      storeProducts: { some: { organizationId, storeId: fromStoreId, isActive: true, isHidden: false } },
    },
    select: {
      id: true,
      name: true,
      sku: true,
      basePriceKgs: true,
      variants: { where: { isActive: true }, select: { id: true, name: true }, orderBy: { id: "asc" } },
    },
    orderBy: { id: "asc" },
  });
  const scope = { organizationId, fromStoreId, toStoreId: change.storeId, actorId };
  const plan = await planMissingAssortmentPrices(tx, { ...scope, products });
  const retail = plan.rows.filter((row) => row.reasons.retail === "copy").length;
  const wholesale = plan.rows.filter((row) => row.reasons.wholesale === "copy").length;
  return {
    scope,
    plan,
    summary: {
      sourceName: source.sourceName ?? source.name,
      retail,
      wholesale,
      wholesaleEnabled: plan.retailWholesaleEnabled,
    },
  };
}

async function impact(
  tx: Tx,
  input: { organizationId: string; actorId: string; change: CatalogSettings },
  existingGraph?: Awaited<ReturnType<typeof graph>>,
) {
  const { organizationId, actorId } = input;
  const change = catalogSettingsSchema.parse(input.change),
    g = existingGraph ?? (await graph(tx, organizationId));
  const before = g.settings(change.storeId),
    store = g.stores.find((s) => s.id === change.storeId)!;
  // A reviewed pre-sharing snapshot is the store's base assortment. It is not
  // inferred ownership, and incoming shares never enter this exportable set.
  if (g.sources.has(`baseline:${store.id}`)) {
    const baseline = change.connections.find((c) => c.key === `baseline:${store.id}`);
    if (!baseline?.enabled || baseline.scope !== "ALL" || baseline.productIds.length)
      throw new AppError("assortmentBaselineRequired", "BAD_REQUEST", 400);
  }
  if (new Set(change.connections.map((c) => c.key)).size !== change.connections.length)
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  const current = new Set(
    g.assignments.filter((a) => a.storeId === store.id && a.isActive).map((a) => a.productId),
  );
  if (change.confirmProductIds.some((id) => !current.has(id)))
    throw new AppError("productAccessDenied", "FORBIDDEN", 403);
  const own = new Set([
    ...g.sources.get(`store:${store.id}`)!.productIds,
    ...change.confirmProductIds,
  ]);
  const desired = new Set(own);
  const materializedIds = new Set([
    ...g.sources.get(`store:${store.id}`)!.memberIds,
    ...change.confirmProductIds,
  ]);
  for (const c of change.connections) {
    const source = g.sources.get(c.key);
    if (!source || c.key === `store:${store.id}`)
      throw new AppError("productCatalogNotFound", "NOT_FOUND", 404);
    const members = new Set(source.memberIds);
    const visible = new Set(source.productIds);
    if (c.scope === "SELECTED" && c.productIds.some((id) => !members.has(id)))
      throw new AppError("productAccessDenied", "FORBIDDEN", 403);
    if (c.enabled) {
      for (const id of c.scope === "ALL" ? source.memberIds : c.productIds) {
        materializedIds.add(id);
        if (visible.has(id)) desired.add(id);
      }
    }
  }
  // A local exclusion does not change the shared source's membership.
  for (const assignment of g.assignments)
    if (assignment.storeId === store.id && assignment.isHidden)
      desired.delete(assignment.productId);
  const priceCopy = change.copyPricesFromSourceKey
    ? await planCatalogPriceCopy(tx, {
        organizationId,
        actorId,
        change,
        sources: g.sources,
        desired,
      })
    : null;
  const removed = [...current].filter((id) => !desired.has(id)),
    added = [...desired].filter((id) => !current.has(id));
  const [stock, documents, products] = await Promise.all([
    tx.inventorySnapshot.findMany({
      where: {
        storeId: store.id,
        productId: { in: removed },
        OR: [{ onHand: { not: 0 } }, { onOrder: { not: 0 } }],
      },
      select: { productId: true, onHand: true, onOrder: true, updatedAt: true },
      orderBy: { id: "asc" },
    }),
    tx.customerOrder.findMany({
      where: {
        organizationId,
        storeId: store.id,
        status: { notIn: ["COMPLETED", "CANCELED"] },
        lines: { some: { productId: { in: removed } } },
      },
      select: {
        id: true,
        number: true,
        status: true,
        isHeld: true,
        isPosSale: true,
        updatedAt: true,
      },
      orderBy: { id: "asc" },
    }),
    tx.product.findMany({
      where: { organizationId, id: { in: [...desired] } },
      select: {
        id: true,
        updatedAt: true,
        barcodes: { select: { value: true } },
        packs: { select: { packBarcode: true } },
      },
      orderBy: { id: "asc" },
    }),
  ]);
  const collision = new Map<string, Set<string>>();
  for (const p of products)
    for (const value of [
      ...p.barcodes.map((b) => b.value),
      ...p.packs.flatMap((p) => (p.packBarcode ? [p.packBarcode] : [])),
    ]) {
      const ids = collision.get(value) ?? new Set();
      ids.add(p.id);
      collision.set(value, ids);
    }
  const confirmed = change.confirmProductIds.filter(
    (id) => !g.sources.get(`store:${store.id}`)!.productIds.includes(id),
  );
  const otherImpacts = g.stores
    .filter((s) => s.id !== store.id)
    .flatMap((s) => {
      const ids = new Set<string>();
      for (const c of g.settings(s.id).connections) {
        const source = g.sources.get(c.key)!;
        if (c.enabled && source.sourceStoreId === store.id && source.includeFuture)
          for (const id of confirmed)
            if (c.scope === "ALL" || c.productIds.includes(id)) ids.add(id);
      }
      for (const r of g.rules.filter(
        (r) =>
          r.sourceStoreId === store.id &&
          r.targetStoreId === s.id &&
          r.active &&
          r.scope === "ALL" &&
          r.includeFuture,
      )) {
        void r;
        for (const id of confirmed) ids.add(id);
      }
      const fresh = [...ids].filter(
        (id) =>
          !g.assignments.some(
            (a) => a.storeId === s.id && a.productId === id && (a.isActive || a.isHidden),
          ),
      );
      return fresh.length ? [{ storeId: s.id, name: s.name, added: fresh.length }] : [];
    });
  const legacyReceivers = unique([
    ...g.stores
      .filter(
        (s) =>
          s.id !== store.id &&
          !s.directedAssortment &&
          s.productCatalogId &&
          s.productCatalogId === store.productCatalogId,
      )
      .map((s) => s.id),
    ...g.subscriptions
      .filter((s) => s.storeId !== store.id && s.enabled && s.catalogId === store.productCatalogId)
      .map((s) => s.storeId),
  ]);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        change,
        stores: g.stores,
        assignments: g.assignments,
        catalogs: g.catalogs,
        rules: g.rules,
        subscriptions: g.subscriptions,
        stock,
        documents,
        products,
        ...(priceCopy ? { priceCopy: priceCopy.plan } : {}),
      }),
    )
    .digest("hex");
  return {
    g,
    change,
    before,
    store,
    desired: [...materializedIds],
    visibleIds: [...desired],
    removed,
    added,
    fingerprint,
    priceCopy,
    summary: {
      current: current.size,
      result: desired.size,
      added: added.length,
      hidden: removed.length,
      ...(priceCopy ? { priceCopy: priceCopy.summary } : {}),
      stockPositions: unique(stock.map((s) => s.productId)).length,
      documents,
      otherImpacts,
      confirmed: confirmed.length,
      barcodeConflicts: [...collision.values()].filter((ids) => ids.size > 1).length,
      legacyExit:
        !store.catalogSourcesConfigured &&
        Boolean(store.productCatalogId) &&
        legacyReceivers.length > 0,
      legacyPeers: g.stores.filter((s) => legacyReceivers.includes(s.id)).map((s) => s.name),
    },
  };
}
const sign = (body: string) => {
  if (!process.env.NEXTAUTH_SECRET)
    throw new AppError("unexpectedError", "INTERNAL_SERVER_ERROR", 500);
  return createHmac("sha256", process.env.NEXTAUTH_SECRET).update(body).digest("hex");
};
function catalogPreview(
  organizationId: string,
  actorId: string,
  r: Awaited<ReturnType<typeof impact>>,
) {
  const expires = Date.now() + 15 * 60_000;
  return {
    ...r.summary,
    token: `${expires}.${r.fingerprint}.${sign(`${organizationId}:${actorId}:${expires}:${r.fingerprint}`)}`,
  };
}

/** Explicit selections extend one recipient only; inherited goods retain their real source. */
export async function getCatalogProductOptions(
  organizationId: string,
  storeId: string,
  productIds: string[],
) {
  return prisma.$transaction(
    async (tx) => {
      const g = await graph(tx, organizationId);
      g.settings(storeId); // validates tenant/store
      const products = await tx.product.findMany({
        where: { organizationId, id: { in: unique(productIds) }, isDeleted: false },
        select: { id: true, name: true, sku: true },
      });
      if (products.length !== unique(productIds).length)
        throw new AppError("productAccessDenied", "FORBIDDEN", 403);
      return products.map((p) => ({
        ...p,
        available: g.assignments.some(
          (a) => a.storeId === storeId && a.productId === p.id && a.isActive,
        ),
        hidden: g.assignments.some(
          (a) => a.storeId === storeId && a.productId === p.id && a.isHidden,
        ),
        sources: [...g.sources.values()]
          .filter((s) => s.key !== `store:${storeId}` && s.productIds.includes(p.id))
          .sort(
            (a, b) =>
              Number(b.key.startsWith("store:")) - Number(a.key.startsWith("store:")) ||
              a.name.localeCompare(b.name),
          )
          .map((s) => ({ key: s.key, name: s.name })),
      }));
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 30_000 },
  );
}

export type SelectedCatalogProductsInput = {
  organizationId: string;
  actorId: string;
  storeId: string;
  selections: Array<{ productId: string; sourceKey: string }>;
};

/** Shared transaction layer for the explicitly reviewed transfer preparation. */
export async function previewSelectedCatalogProductsTx(
  tx: Tx,
  input: SelectedCatalogProductsInput,
) {
  const g = await graph(tx, input.organizationId);
  const change = catalogSettingsSchema.parse(g.settings(input.storeId));
  const selected = new Set(input.selections.map((s) => s.productId));
  if (selected.size !== input.selections.length)
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  for (const item of input.selections) {
    if (
      g.assignments.some(
        (a) => a.storeId === input.storeId && a.productId === item.productId && a.isHidden,
      )
    )
      throw new AppError("assortmentUseSourceEditor", "CONFLICT", 409);
    const source = g.sources.get(item.sourceKey);
    if (
      !source ||
      source.key === `store:${input.storeId}` ||
      !source.productIds.includes(item.productId)
    )
      throw new AppError("productAccessDenied", "FORBIDDEN", 403);
    let connection = change.connections.find((c) => c.key === source.key);
    if (!connection) {
      connection = { key: source.key, enabled: true, scope: "SELECTED", productIds: [] };
      change.connections.push(connection);
    } else if (!connection.enabled) {
      // Re-enabling a disabled ALL source must never reopen its whole catalog.
      connection.enabled = true;
      connection.scope = "SELECTED";
      connection.productIds = [];
    }
    if (connection.scope === "SELECTED")
      connection.productIds = unique([...connection.productIds, item.productId]);
  }
  const r = await impact(tx, { ...input, change }, g);
  if (r.removed.length || r.added.some((id) => !selected.has(id)) || r.summary.otherImpacts.length)
    throw new AppError("assortmentUseSourceEditor", "CONFLICT", 409);
  return { change, ...catalogPreview(input.organizationId, input.actorId, r) };
}

export async function previewSelectedCatalogProducts(input: SelectedCatalogProductsInput) {
  return prisma.$transaction((tx) => previewSelectedCatalogProductsTx(tx, input), {
    isolationLevel: "RepeatableRead",
    maxWait: 10_000,
    timeout: 30_000,
  });
}
export async function previewCatalogSettings(input: {
  organizationId: string;
  actorId: string;
  change: CatalogSettings;
}) {
  const r = await prisma.$transaction(
    (tx) => impact(tx, input),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
  );
  return catalogPreview(input.organizationId, input.actorId, r);
}
async function materialize(tx: Tx, organizationId: string, source: Source) {
  const catalog = source.catalogId
    ? await tx.productCatalog.findUniqueOrThrow({ where: { id: source.catalogId } })
    : await tx.productCatalog.upsert({
        where: { sourceKey: source.key },
        create: {
          organizationId,
          name: source.name,
          sourceKey: source.key,
          sourceStoreId: source.sourceStoreId,
          includeFuture: source.includeFuture,
        },
        update: {},
      });
  if (source.memberIds.length)
    await tx.productCatalogProduct.createMany({
      data: source.memberIds.map((productId) => ({ catalogId: catalog.id, productId })),
      skipDuplicates: true,
    });
  return catalog;
}
export type ApplyCatalogSettingsInput = {
  organizationId: string;
  actorId: string;
  requestId: string;
  change: CatalogSettings;
  token: string;
};

async function applyCatalogMembership(
  tx: Tx,
  input: ApplyCatalogSettingsInput,
  r: Awaited<ReturnType<typeof impact>>,
) {
  // Capture each old path before detaching, including disabled sources for later reconnection.
  if (r.store.productCatalogId)
    await materialize(
      tx,
      input.organizationId,
      r.g.sources.get(`catalog:${r.store.productCatalogId}`)!,
    );
  for (const c of r.before.connections)
    await materialize(tx, input.organizationId, r.g.sources.get(c.key)!);
  await materialize(tx, input.organizationId, r.g.sources.get(`store:${r.store.id}`)!);
  const connections = [];
  for (const c of r.change.connections) {
    const catalog = await materialize(tx, input.organizationId, r.g.sources.get(c.key)!);
    connections.push({ ...c, catalogId: catalog.id });
  }
  await tx.assortmentRule.updateMany({
    where: { organizationId: input.organizationId, targetStoreId: r.store.id },
    data: { active: false },
  });
  await tx.store.update({
    where: { id: r.store.id },
    data: {
      directedAssortment: true,
      productCatalogId: null,
      catalogSourcesConfigured: true,
    },
  });
  await tx.storeCatalog.updateMany({
    where: { storeId: r.store.id },
    data: { enabled: false },
  });
  for (const c of connections)
    await tx.storeCatalog.upsert({
      where: { storeId_catalogId: { storeId: r.store.id, catalogId: c.catalogId } },
      create: {
        storeId: r.store.id,
        catalogId: c.catalogId,
        enabled: c.enabled,
        scope: c.scope,
        selectedProductIds: unique(c.productIds),
      },
      update: {
        enabled: c.enabled,
        scope: c.scope,
        selectedProductIds: unique(c.productIds),
      },
    });
  if (r.change.confirmProductIds.length)
    await tx.storeProduct.updateMany({
      where: {
        organizationId: input.organizationId,
        storeId: r.store.id,
        productId: { in: r.change.confirmProductIds },
      },
      data: {
        isDirect: true,
        isHistorical: false,
        isActive: true,
        assignedById: input.actorId,
      },
    });
  await tx.storeProduct.createMany({
    data: r.desired.map((productId) => ({
      organizationId: input.organizationId,
      storeId: r.store.id,
      productId,
      isActive: true,
      isDirect: false,
      isHistorical: false,
    })),
    skipDuplicates: true,
  });
  const baselineIds = r.g.sources.get(`baseline:${r.store.id}`)?.memberIds ?? [];
  await tx.storeProduct.updateMany({
    where: {
      storeId: r.store.id,
      isDirect: false,
      ...(baselineIds.length ? { productId: { notIn: baselineIds } } : {}),
    },
    data: { isActive: false, isHistorical: false },
  });
  // Retain the baseline's existing editing permissions. Configured stores
  // derive visibility from enabled subscriptions, never this historical flag.
  if (baselineIds.length)
    await tx.storeProduct.updateMany({
      where: {
        storeId: r.store.id,
        isDirect: false,
        productId: { in: baselineIds },
      },
      data: { isActive: false },
    });
  // The BEFORE trigger computes the exact union from enabled catalogues on this update.
  const actual = await tx.storeProduct.findMany({
    where: {
      storeId: r.store.id,
      isActive: true,
      product: { organizationId: input.organizationId, isDeleted: false },
    },
    select: { productId: true },
  });
  if (unique(actual.map((p) => p.productId)).join(",") !== unique(r.visibleIds).join(","))
    throw new AppError("assortmentPreviewStale", "CONFLICT", 409);
}

/** Caller owns the assortment lock and idempotency transaction. */
export async function applyCatalogSettingsTx(tx: Tx, input: ApplyCatalogSettingsInput) {
  const r = await impact(tx, input);
  const [expires, hash, signature] = input.token.split("."),
    expected = sign(`${input.organizationId}:${input.actorId}:${expires}:${hash}`);
  if (
    !signature ||
    signature.length !== expected.length ||
    !timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ||
    Number(expires) < Date.now() ||
    hash !== r.fingerprint
  )
    throw new AppError("assortmentPreviewStale", "CONFLICT", 409);
  const priceCopyOnly = r.priceCopy &&
    !r.change.confirmProductIds.length &&
    JSON.stringify(r.change.connections) === JSON.stringify(r.before.connections);
  if (!priceCopyOnly) await applyCatalogMembership(tx, input, r);
  if (r.priceCopy) await writeMissingAssortmentPrices(tx, r.priceCopy.scope, r.priceCopy.plan);

  await writeAuditLog(tx, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    requestId: input.requestId,
    action: "CATALOG_SOURCES_SAVE",
    entity: "StoreCatalogSettings",
    entityId: r.store.id,
    before: toJson(r.before),
    after: toJson({ settings: r.change, summary: r.summary }),
  });
  return r.summary;
}

export async function saveCatalogSettings(input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  change: CatalogSettings;
  token: string;
  idempotencyKey: string;
}) {
  let committed;
  for (let attempt = 0; ; attempt++) {
    try {
      committed = await prisma.$transaction(
        async (tx) => {
          await lockAssortment(tx, input.organizationId);
          const result = await withIdempotency(
            tx,
            {
              key: input.idempotencyKey,
              route: "catalogSources.save",
              userId: input.actorId,
              request: toJson({
                change: input.change,
                token: input.token,
              }) as Prisma.InputJsonValue,
            },
            async () => {
              return applyCatalogSettingsTx(tx, input);
            },
          );
          return result.result;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60_000 },
      );
      break;
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== "P2034" ||
        attempt >= 2
      )
        throw error;
    }
  }
  await publishAssortmentChange(input.organizationId);
  if (committed.priceCopy && (committed.priceCopy.retail || committed.priceCopy.wholesale)) {
    const storeId = input.change.storeId;
    try {
      const [{ invalidateBazaarCatalogCacheForStore }, { invalidateBazaarApiProductsCacheForStore }] =
        await Promise.all([import("./bazaarCatalog"), import("./bazaarApi")]);
      await Promise.all([
        invalidateBazaarCatalogCacheForStore(input.organizationId, storeId),
        invalidateBazaarApiProductsCacheForStore(input.organizationId, storeId),
      ]);
      eventBus.publish({ type: "pricing.updated", payload: { storeId } });
    } catch {
      getLogger().warn({ storeId }, "committed assortment price copy notification failed");
    }
  }
  return committed;
}
export async function catalogSettingsHistory(
  organizationId: string,
  storeId: string,
  page: number,
) {
  if (!(await prisma.store.findFirst({ where: { id: storeId, organizationId } })))
    throw new AppError("storeNotFound", "NOT_FOUND", 404);
  const where = { organizationId, entity: "StoreCatalogSettings", entityId: storeId };
  const [items, total] = await prisma.$transaction([
    prisma.auditLog.findMany({
      where,
      select: {
        id: true,
        createdAt: true,
        actor: { select: { name: true } },
        before: true,
        after: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * 20,
      take: 20,
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { items, total };
}
