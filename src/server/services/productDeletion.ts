import { createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { AppError } from "./errors";

type Scope = { organizationId: string; actorId: string; productId: string };
const secret = () => {
  if (!process.env.NEXTAUTH_SECRET)
    throw new AppError("serviceUnavailable", "INTERNAL_SERVER_ERROR", 503);
  return process.env.NEXTAUTH_SECRET;
};
// A net zero alone is not evidence of a mistaken entry. Require an intact
// opening and its exact reversal in each affected store/variant ledger.
async function reviewedCorrections(tx: Prisma.TransactionClient, scope: Scope, count: number) {
  if (!count || count % 2) return [];
  const snapshots = await tx.inventorySnapshot.findMany({
    where: { productId: scope.productId, version: { not: 0 } },
    select: {
      id: true,
      version: true,
      storeId: true,
      variantId: true,
      variantKey: true,
      store: { select: { organizationId: true } },
    },
    orderBy: { id: "asc" },
  });
  if (
    snapshots.length * 2 !== count ||
    snapshots.some(
      (s) =>
        s.version !== 2 ||
        s.store.organizationId !== scope.organizationId ||
        s.variantKey !== (s.variantId ?? "BASE"),
    )
  )
    return [];

  const movements = await tx.stockMovement.findMany({
    where: { productId: scope.productId },
    orderBy: [{ storeId: "asc" }, { variantId: "asc" }, { stockVersion: "asc" }, { id: "asc" }],
  });
  if (
    movements.length !== count ||
    movements.some(
      (m) =>
        m.type !== "ADJUSTMENT" ||
        !m.createdById ||
        !m.postedAt ||
        m.stockLotId !== null ||
        m.linePosition !== null ||
        m.unitCostKgs !== null ||
        m.lineTotalKgs !== null,
    )
  )
    return [];

  const audits = await tx.auditLog.findMany({
    where: {
      organizationId: scope.organizationId,
      entity: "InventorySnapshot",
      entityId: { in: snapshots.map((s) => s.id) },
      action: { in: ["INVENTORY_SET_ON_HAND", "INVENTORY_ADJUST"] },
    },
    select: { entityId: true, actorId: true, action: true, after: true },
  });
  const key = (store: string, variant: string | null) => JSON.stringify([store, variant]);
  const ledgers = new Map(snapshots.map((s) => [key(s.storeId, s.variantId), s.id]));
  const evidence = new Set<string>();
  for (const entry of audits) {
    const data = entry.after;
    if (
      data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      data.productId === scope.productId
    ) {
      evidence.add(
        JSON.stringify([entry.entityId, entry.actorId, entry.action, data.version, data.onHand]),
      );
    }
  }
  for (let i = 0; i < count; i += 2) {
    const first = movements[i],
      last = movements[i + 1];
    const ledger = key(first.storeId, first.variantId);
    const snapshotId = ledgers.get(ledger);
    if (
      !snapshotId ||
      last.storeId !== first.storeId ||
      last.variantId !== first.variantId ||
      first.stockVersion !== 1 ||
      last.stockVersion !== 2 ||
      first.onHandBefore !== 0 ||
      !(first.qtyDelta > 0) ||
      !Number.isFinite(first.qtyDelta) ||
      first.onHandAfter !== first.qtyDelta ||
      last.onHandBefore !== first.qtyDelta ||
      last.qtyDelta !== -first.qtyDelta ||
      last.onHandAfter !== 0
    )
      return [];
    ledgers.delete(ledger);
    const manual = (m: typeof first) => {
      const inline = m.referenceType === "INLINE_STOCK" && Boolean(m.referenceId);
      if (!inline && (m.referenceType !== null || m.referenceId !== null)) return false;
      return evidence.has(
        JSON.stringify([
          snapshotId,
          m.createdById,
          inline ? "INVENTORY_SET_ON_HAND" : "INVENTORY_ADJUST",
          m.stockVersion,
          m.onHandAfter,
        ]),
      );
    };
    const initial =
      first.variantId === null
        ? first.referenceType === "Product" && first.referenceId === scope.productId
        : first.referenceType === "ProductVariant" && first.referenceId === first.variantId;
    if ((!initial && !manual(first)) || !manual(last)) return [];
  }
  return movements;
}

async function state(tx: Prisma.TransactionClient, scope: Scope) {
  const actor = await tx.user.findFirst({
    where: {
      id: scope.actorId,
      organizationId: scope.organizationId,
      isActive: true,
      role: "ADMIN",
    },
    select: { id: true },
  });
  if (!actor) throw new AppError("forbidden", "FORBIDDEN", 403);
  const product = await tx.product.findFirst({
    where: { id: scope.productId, organizationId: scope.organizationId },
    select: {
      id: true,
      name: true,
      sku: true,
      updatedAt: true,
      isDeleted: true,
      catalogMemberships: { select: { catalogId: true }, orderBy: { catalogId: "asc" } },
      assortmentGrants: { select: { ruleId: true }, orderBy: { ruleId: "asc" } },
      storeProducts: {
        select: {
          storeId: true,
          isActive: true,
          isHidden: true,
          updatedAt: true,
          store: { select: { name: true } },
        },
        orderBy: { storeId: "asc" },
      },
      _count: {
        select: {
          stockMovements: true,
          purchaseOrderLines: true,
          customerOrderLines: true,
          saleReturnLines: true,
          stockCounts: true,
          stockLots: true,
          bundleParents: true,
          priceBookEntries: true,
          priceBookItems: true,
        },
      },
    },
  });
  if (!product) throw new AppError("productNotFound", "NOT_FOUND", 404);
  const balances = await tx.inventorySnapshot.count({
    where: { productId: product.id, OR: [{ onHand: { not: 0 } }, { onOrder: { not: 0 } }] },
  });
  const { stockMovements, ...documents } = product._count;
  const corrections =
    balances === 0 && !Object.values(documents).some(Boolean)
      ? await reviewedCorrections(tx, scope, stockMovements)
      : [];
  const reasons = Object.entries({
    ...product._count,
    stockMovements: stockMovements - corrections.length,
    balances,
  })
    .filter(([, count]) => count > 0)
    .map(([key, count]) => ({ key, count }));
  return { product, corrections, reasons, canDelete: reasons.length === 0 };
}
const sign = (scope: Scope, value: Awaited<ReturnType<typeof state>>, expires: number) =>
  createHmac("sha256", secret())
    .update(
      JSON.stringify({
        scope: {
          organizationId: scope.organizationId,
          actorId: scope.actorId,
          productId: scope.productId,
        },
        value,
        expires,
      }),
    )
    .digest("hex");

export async function previewProductDeletion(scope: Scope) {
  return prisma.$transaction(
    async (tx) => {
      const value = await state(tx, scope),
        expires = Date.now() + 600_000;
      return {
        productId: value.product.id,
        productName: value.product.name,
        sku: value.product.sku,
        stores: value.product.storeProducts.map((s) => ({ id: s.storeId, name: s.store.name })),
        canDelete: value.canDelete,
        reasons: value.reasons,
        correctionCount: value.corrections.length,
        token: `${expires}.${sign(scope, value, expires)}`,
      };
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 15_000 },
  );
}

/** Called under the product lock in the same transaction as the deletion. */
export async function assertProductDeletionReview(
  tx: Prisma.TransactionClient,
  scope: Scope,
  token: string,
) {
  const [rawExpiry, signature, extra] = token.split("."),
    expires = Number(rawExpiry);
  if (
    extra ||
    !Number.isSafeInteger(expires) ||
    expires < Date.now() ||
    !/^[a-f0-9]{64}$/.test(signature ?? "")
  )
    throw new AppError("productDeletionStale", "CONFLICT", 409);
  const value = await state(tx, scope),
    expected = sign(scope, value, expires);
  if (
    signature.length !== expected.length ||
    !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  )
    throw new AppError("productDeletionStale", "CONFLICT", 409);
  if (!value.canDelete) throw new AppError("productDeleteBlockedByHistory", "CONFLICT", 409);
  return value.corrections;
}
