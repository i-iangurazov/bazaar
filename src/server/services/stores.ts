import { lockAssortment } from "@/server/services/assortmentPolicy";
import { StockMovementType, type InventorySnapshot, type LegalEntityType } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { isPlatformOwnerEmail } from "@/server/auth/platformOwner";
import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { writeAuditLog } from "@/server/services/audit";
import { toJson } from "@/server/services/json";
import { assertWithinLimits, assertFeatureCanBeConfigured } from "@/server/services/planLimits";
import { assertUserCanAccessStore, userHasAllStoreAccess } from "@/server/services/storeAccess";
import {
  createDefaultProductCatalog,
  resolveProductCatalog,
  syncProductCatalogAssignments,
} from "@/server/services/productCatalogs";

export type UpdateStorePolicyInput = {
  storeId: string;
  allowNegativeStock: boolean;
  trackExpiryLots: boolean;
  organizationId: string;
  actorId: string;
  requestId: string;
};

export type CreateStoreInput = {
  organizationId: string;
  actorId: string;
  impersonating?: boolean;
  requestId: string;
  name: string;
  code: string;
  allowNegativeStock: boolean;
  trackExpiryLots: boolean;
  legalEntityType?: LegalEntityType | null;
  legalName?: string | null;
  inn?: string | null;
  address?: string | null;
  phone?: string | null;
  cloneFromStoreId?: string | null;
  copyInventory?: boolean;
  stockQuantityDelta?: number;
  priceAdjustmentMode?: "none" | "percentage" | "amount";
  priceAdjustmentValue?: number;
  enableSku?: boolean;
  enableBarcode?: boolean;
  enableSimilarProductCheck?: boolean;
  productCatalogId?: string | null;
};

export type UpdateStoreProductSettingsInput = {
  storeId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  enableSku: boolean;
  enableBarcode: boolean;
  enableSimilarProductCheck: boolean;
};

const roundMoney = (value: number) => Math.round(value * 100) / 100;

const resolveAdjustedPrice = ({
  price,
  mode,
  value,
}: {
  price: number;
  mode: "none" | "percentage" | "amount";
  value: number;
}) => {
  let next = price;
  if (mode === "percentage") {
    next = price * (1 + value / 100);
  } else if (mode === "amount") {
    next = price + value;
  }
  if (!Number.isFinite(next) || next < 0) {
    return 0;
  }
  return roundMoney(next);
};

export const createStore = async (input: CreateStoreInput) =>
  prisma.$transaction(async (tx) => {
    // Role and shop assignments are edited under the same organization lock.
    // Keep it compatible with the foreign keys of independent operations.
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${input.organizationId} FOR NO KEY UPDATE`;
    const creator = await tx.user.findFirst({
      where: {
        id: input.actorId,
        organizationId: input.organizationId,
        isActive: true,
        deletedAt: null,
        role: { in: ["ADMIN", "MANAGER"] },
      },
      select: { id: true, email: true, role: true, isOrgOwner: true },
    });
    if (!creator) throw new AppError("forbidden", "FORBIDDEN", 403);

    const actor = {
      ...creator,
      organizationId: input.organizationId,
      isPlatformOwner: !input.impersonating && isPlatformOwnerEmail(creator.email),
    };
    const creatorHasAllStores = userHasAllStoreAccess(actor);
    const customProductSettingsRequested =
      input.enableSku !== undefined ||
      input.enableBarcode !== undefined ||
      input.enableSimilarProductCheck !== undefined ||
      Boolean(input.productCatalogId);
    if (customProductSettingsRequested && creator.role !== "ADMIN" && !creator.isOrgOwner) {
      throw new AppError("forbidden", "FORBIDDEN", 403);
    }
    if ((input.copyInventory || input.stockQuantityDelta) && creator.role !== "ADMIN") {
      throw new AppError("inventoryAdminRequired", "FORBIDDEN", 403);
    }

    await assertWithinLimits({ organizationId: input.organizationId, kind: "stores", db: tx });
    if (input.trackExpiryLots)
      await assertFeatureCanBeConfigured(input.organizationId, "expiryLots", tx);
    const inn = normalizeOptional(input.inn);
    if (inn && !/^\d{10,14}$/.test(inn)) {
      throw new AppError("invalidInn", "BAD_REQUEST", 400);
    }
    const requestedCatalog = await resolveProductCatalog(tx, {
      organizationId: input.organizationId,
      productCatalogId: normalizeOptional(input.productCatalogId),
    });
    const productCatalog =
      requestedCatalog ??
      (await createDefaultProductCatalog(tx, {
        organizationId: input.organizationId,
        name: input.name,
      }));

    const store = await tx.store.create({
      data: {
        organizationId: input.organizationId,
        productCatalogId: productCatalog.id,
        name: input.name,
        code: input.code,
        allowNegativeStock: input.allowNegativeStock,
        trackExpiryLots: input.trackExpiryLots,
        legalEntityType: input.legalEntityType ?? null,
        legalName: normalizeOptional(input.legalName),
        inn,
        address: normalizeOptional(input.address),
        phone: normalizeOptional(input.phone),
        enableSku: input.enableSku ?? true,
        enableBarcode: input.enableBarcode ?? true,
        enableSimilarProductCheck: input.enableSimilarProductCheck ?? true,
      },
    });

    let cloneSummary: {
      sourceStoreId: string;
      inventorySnapshots: number;
      stockMovements: number;
      storePrices: number;
      reorderPolicies: number;
      storeProducts: number;
    } | null = null;

    const cloneFromStoreId = normalizeOptional(input.cloneFromStoreId);
    if (cloneFromStoreId) {
      const sourceStore = await tx.store.findFirst({
        where: { id: cloneFromStoreId, organizationId: input.organizationId },
        select: { id: true, name: true },
      });
      if (!sourceStore) {
        throw new AppError("storeNotFound", "NOT_FOUND", 404);
      }
      if (!creatorHasAllStores) await assertUserCanAccessStore(tx, actor, sourceStore.id);

      const copyInventory = input.copyInventory ?? false;
      const stockQuantityDelta = Math.trunc(input.stockQuantityDelta ?? 0);
      const priceAdjustmentMode = input.priceAdjustmentMode ?? "none";
      const priceAdjustmentValue = input.priceAdjustmentValue ?? 0;

      const [sourceSnapshots, sourcePrices, sourceReorderPolicies, sourceStoreProducts] =
        await Promise.all([
          copyInventory
            ? tx.inventorySnapshot.findMany({
                where: {
                  storeId: cloneFromStoreId,
                  product: {
                    organizationId: input.organizationId,
                    isDeleted: false,
                  },
                },
                select: {
                  productId: true,
                  variantId: true,
                  variantKey: true,
                  onHand: true,
                  onOrder: true,
                  variant: { select: { productId: true } },
                },
              })
            : Promise.resolve([]),
          tx.storePrice.findMany({
            where: {
              organizationId: input.organizationId,
              storeId: cloneFromStoreId,
              product: { isDeleted: false },
            },
            select: {
              productId: true,
              variantId: true,
              variantKey: true,
              priceKgs: true,
            },
          }),
          tx.reorderPolicy.findMany({
            where: {
              storeId: cloneFromStoreId,
              product: {
                organizationId: input.organizationId,
                isDeleted: false,
              },
            },
            select: {
              productId: true,
              minStock: true,
              leadTimeDays: true,
              reviewPeriodDays: true,
              safetyStockDays: true,
              minOrderQty: true,
            },
          }),
          tx.storeProduct.findMany({
            where: {
              organizationId: input.organizationId,
              storeId: cloneFromStoreId,
              isActive: true,
              product: { isDeleted: false },
            },
            select: { productId: true },
          }),
        ]);

      if (
        sourceSnapshots.some(
          (snapshot) =>
            snapshot.variantKey !== (snapshot.variantId ?? "BASE") ||
            (snapshot.variantId && snapshot.variant?.productId !== snapshot.productId),
        )
      ) {
        throw new AppError("inventoryReconciliationRequired", "CONFLICT", 409);
      }
      const nextSnapshots = sourceSnapshots.map((snapshot) => ({
        storeId: store.id,
        productId: snapshot.productId,
        variantId: snapshot.variantId,
        variantKey: snapshot.variantKey,
        onHand: Math.max(0, snapshot.onHand + stockQuantityDelta),
        // Purchase commitments belong to documents in the source store.
        onOrder: 0,
        allowNegativeStock: input.allowNegativeStock,
      }));

      if (nextSnapshots.length) {
        // This store is new and not visible outside the transaction. Initialize
        // snapshots, journal and lots together in batches; per-row posting would
        // exceed the transaction deadline for ordinary multi-thousand-item stores.
        await tx.inventorySnapshot.createMany({ data: nextSnapshots });
      }

      const stockOpenedAt = new Date();
      const stockMovements = nextSnapshots
        .filter((snapshot) => snapshot.onHand !== 0)
        .map((snapshot) => ({
          storeId: store.id,
          productId: snapshot.productId,
          variantId: snapshot.variantId,
          type: StockMovementType.ADJUSTMENT,
          qtyDelta: snapshot.onHand,
          postedAt: stockOpenedAt,
          onHandBefore: 0,
          onHandAfter: snapshot.onHand,
          stockVersion: 0,
          referenceType: "STORE_CLONE",
          referenceId: store.id,
          note: `Copied from ${sourceStore.name}`,
          createdById: input.actorId,
          stockLotId: input.trackExpiryLots ? randomUUID() : undefined,
        }));
      if (stockMovements.length) {
        if (input.trackExpiryLots) {
          await tx.stockLot.createMany({
            data: stockMovements.map((movement) => ({
              id: movement.stockLotId!,
              organizationId: input.organizationId,
              storeId: store.id,
              productId: movement.productId,
              variantId: movement.variantId,
              variantKey: movement.variantId ?? "BASE",
              onHandQty: movement.qtyDelta,
            })),
          });
        }
        await tx.stockMovement.createMany({ data: stockMovements });
      }

      const nextPrices = sourcePrices.map((price) => ({
        organizationId: input.organizationId,
        storeId: store.id,
        productId: price.productId,
        variantId: price.variantId,
        variantKey: price.variantKey,
        priceKgs: resolveAdjustedPrice({
          price: Number(price.priceKgs),
          mode: priceAdjustmentMode,
          value: priceAdjustmentValue,
        }),
        updatedById: input.actorId,
      }));
      if (nextPrices.length) {
        await tx.storePrice.createMany({ data: nextPrices });
      }

      const nextReorderPolicies = sourceReorderPolicies.map((policy) => ({
        storeId: store.id,
        productId: policy.productId,
        minStock: policy.minStock,
        leadTimeDays: policy.leadTimeDays,
        reviewPeriodDays: policy.reviewPeriodDays,
        safetyStockDays: policy.safetyStockDays,
        minOrderQty: policy.minOrderQty,
      }));
      if (nextReorderPolicies.length) {
        await tx.reorderPolicy.createMany({ data: nextReorderPolicies });
      }

      const assignedProductIds = Array.from(
        new Set([
          ...sourceStoreProducts.map((row) => row.productId),
          ...sourceSnapshots.map((row) => row.productId),
          ...sourcePrices.map((row) => row.productId),
          ...sourceReorderPolicies.map((row) => row.productId),
        ]),
      );
      if (assignedProductIds.length) {
        await tx.storeProduct.createMany({
          data: assignedProductIds.map((productId) => ({
            organizationId: input.organizationId,
            storeId: store.id,
            productId,
            assignedById: input.actorId,
            isActive: true,
          })),
          skipDuplicates: true,
        });
      }

      cloneSummary = {
        sourceStoreId: sourceStore.id,
        inventorySnapshots: nextSnapshots.length,
        stockMovements: stockMovements.length,
        storePrices: nextPrices.length,
        reorderPolicies: nextReorderPolicies.length,
        storeProducts: assignedProductIds.length,
      };
    }

    const catalogSyncSummary = requestedCatalog
      ? await syncProductCatalogAssignments(tx, {
          organizationId: input.organizationId,
          productCatalogId: productCatalog.id,
          actorId: input.actorId,
        })
      : null;

    if (!creatorHasAllStores) {
      await tx.userStoreAccess.create({
        data: { organizationId: input.organizationId, userId: creator.id, storeId: store.id },
      });
    }

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_CREATE",
      entity: "Store",
      entityId: store.id,
      before: null,
      after: toJson({
        store,
        cloneSummary,
        productCatalogId: productCatalog.id,
        catalogSyncSummary,
        creatorStoreAccessGranted: !creatorHasAllStores,
      }),
      requestId: input.requestId,
    });

    return { ...store, cloneSummary };
  });

export type UpdateStoreInput = {
  storeId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  name: string;
  code: string;
};

export type UpdateStoreProductCatalogInput = {
  storeId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  productCatalogId?: string | null;
};

export const updateStore = async (input: UpdateStoreInput) =>
  prisma.$transaction(async (tx) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId } });
    if (!store || store.organizationId !== input.organizationId) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }

    const updated = await tx.store.update({
      where: { id: input.storeId },
      data: { name: input.name, code: input.code },
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_UPDATE",
      entity: "Store",
      entityId: updated.id,
      before: toJson(store),
      after: toJson(updated),
      requestId: input.requestId,
    });

    return updated;
  });

export const updateStoreProductCatalog = async (input: UpdateStoreProductCatalogInput) =>
  prisma.$transaction(async (tx) => {
    await lockAssortment(tx, input.organizationId);
    const store = await tx.store.findUnique({ where: { id: input.storeId } });
    if (!store || store.organizationId !== input.organizationId) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }
    if (store.directedAssortment)
      throw new AppError("assortmentUseDirectedEditor", "CONFLICT", 409);
    const requestedCatalogId = normalizeOptional(input.productCatalogId);
    const catalog =
      requestedCatalogId !== null
        ? await resolveProductCatalog(tx, {
            organizationId: input.organizationId,
            productCatalogId: requestedCatalogId,
          })
        : await createDefaultProductCatalog(tx, {
            organizationId: input.organizationId,
            name: store.name,
          });
    if (!catalog) {
      throw new AppError("productCatalogNotFound", "NOT_FOUND", 404);
    }

    const updated = await tx.store.update({
      where: { id: input.storeId },
      data: { productCatalogId: catalog.id },
    });
    const syncSummary = await syncProductCatalogAssignments(tx, {
      organizationId: input.organizationId,
      productCatalogId: catalog.id,
      actorId: input.actorId,
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_PRODUCT_CATALOG_UPDATE",
      entity: "Store",
      entityId: updated.id,
      before: toJson({ productCatalogId: store.productCatalogId }),
      after: toJson({ productCatalogId: updated.productCatalogId, syncSummary }),
      requestId: input.requestId,
    });

    return updated;
  });

export const updateStorePolicy = async (input: UpdateStorePolicyInput) =>
  prisma.$transaction(
    async (tx) => {
      const store = await tx.store.findUnique({ where: { id: input.storeId } });
      if (!store || store.organizationId !== input.organizationId) {
        throw new AppError("storeNotFound", "NOT_FOUND", 404);
      }

      if (!store.trackExpiryLots && input.trackExpiryLots)
        await assertFeatureCanBeConfigured(input.organizationId, "expiryLots", tx);

      const updated = await tx.store.update({
        where: { id: input.storeId },
        data: {
          allowNegativeStock: input.allowNegativeStock,
          trackExpiryLots: input.trackExpiryLots,
        },
      });

      if (!store.trackExpiryLots && input.trackExpiryLots) {
        const snapshots = await tx.$queryRaw<InventorySnapshot[]>`
        SELECT * FROM "InventorySnapshot" WHERE "storeId" = ${input.storeId}
        ORDER BY "productId", "variantKey" FOR UPDATE
      `;
        for (const snapshot of snapshots) {
          const identity = {
            storeId: input.storeId,
            productId: snapshot.productId,
            variantId: snapshot.variantId,
          };
          const journal = await tx.stockMovement.aggregate({
            where: identity,
            _sum: { qtyDelta: true },
          });
          if ((journal._sum.qtyDelta ?? 0) !== snapshot.onHand) {
            throw new AppError("inventoryReconciliationRequired", "CONFLICT", 409);
          }
          const total = await tx.stockLot.aggregate({ where: identity, _sum: { onHandQty: true } });
          const delta = snapshot.onHand - (total._sum.onHandQty ?? 0);
          if (!delta) continue;
          // Enabling/re-enabling expiry tracking must include stock that moved
          // while it was disabled. Only the unallocated bucket can be inferred;
          // dated lots, physical quantities and movement history stay intact.
          const before = await tx.stockLot.findFirst({ where: { ...identity, expiryDate: null } });
          const lot = before
            ? await tx.stockLot.update({
                where: { id: before.id },
                data: { onHandQty: { increment: delta } },
              })
            : await tx.stockLot.create({
                data: {
                  ...identity,
                  organizationId: input.organizationId,
                  variantKey: snapshot.variantKey,
                  onHandQty: delta,
                },
              });
          await writeAuditLog(tx, {
            organizationId: input.organizationId,
            actorId: input.actorId,
            action: "STOCK_LOT_TRACKING_BASELINE",
            entity: "StockLot",
            entityId: lot.id,
            before: before ? toJson(before) : null,
            after: toJson({
              ...lot,
              snapshotId: snapshot.id,
              sourceOnHand: snapshot.onHand,
              sourceVersion: snapshot.version,
            }),
            requestId: input.requestId,
          });
        }
      }

      await tx.inventorySnapshot.updateMany({
        where: {
          storeId: input.storeId,
          ...(input.allowNegativeStock ? {} : { onHand: { gte: 0 } }),
        },
        data: { allowNegativeStock: input.allowNegativeStock },
      });

      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "STORE_POLICY_UPDATE",
        entity: "Store",
        entityId: updated.id,
        before: toJson(store),
        after: toJson(updated),
        requestId: input.requestId,
      });

      return updated;
    },
    { isolationLevel: "Serializable", timeout: 120_000 },
  );

export const updateStoreProductSettings = async (input: UpdateStoreProductSettingsInput) =>
  prisma.$transaction(async (tx) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId } });
    if (!store || store.organizationId !== input.organizationId) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }

    const updated = await tx.store.update({
      where: { id: input.storeId },
      data: {
        enableSku: input.enableSku,
        enableBarcode: input.enableBarcode,
        enableSimilarProductCheck: input.enableSimilarProductCheck,
      },
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_PRODUCT_SETTINGS_UPDATE",
      entity: "Store",
      entityId: updated.id,
      before: toJson({
        enableSku: store.enableSku,
        enableBarcode: store.enableBarcode,
        enableSimilarProductCheck: store.enableSimilarProductCheck,
      }),
      after: toJson({
        enableSku: updated.enableSku,
        enableBarcode: updated.enableBarcode,
        enableSimilarProductCheck: updated.enableSimilarProductCheck,
      }),
      requestId: input.requestId,
    });

    return updated;
  });

export type UpdateStoreLegalDetailsInput = {
  storeId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  legalEntityType?: LegalEntityType | null;
  legalName?: string | null;
  inn?: string | null;
  address?: string | null;
  phone?: string | null;
};

const normalizeOptional = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

export const updateStoreLegalDetails = async (input: UpdateStoreLegalDetailsInput) =>
  prisma.$transaction(async (tx) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId } });
    if (!store || store.organizationId !== input.organizationId) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }

    const inn = normalizeOptional(input.inn);
    if (inn && !/^\d{10,14}$/.test(inn)) {
      throw new AppError("invalidInn", "BAD_REQUEST", 400);
    }

    const updated = await tx.store.update({
      where: { id: input.storeId },
      data: {
        legalEntityType: input.legalEntityType ?? null,
        legalName: normalizeOptional(input.legalName),
        inn,
        address: normalizeOptional(input.address),
        phone: normalizeOptional(input.phone),
      },
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_LEGAL_UPDATE",
      entity: "Store",
      entityId: updated.id,
      before: toJson(store),
      after: toJson(updated),
      requestId: input.requestId,
    });

    return updated;
  });
