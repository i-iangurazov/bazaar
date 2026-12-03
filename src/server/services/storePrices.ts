import { OperationRequestPrincipalType, Prisma } from "@prisma/client";
import {
  saveProductPriceTypes,
  syncExistingRetailPrice,
} from "@/server/services/productPriceTypes";
import { resolveStoreSellingPrice } from "@/server/services/storeSellingPrice";

import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { writeAuditLog } from "@/server/services/audit";
import { toJson } from "@/server/services/json";
import { assignProductToStore, productStoreAssignmentWhere } from "@/server/services/storeAccess";
import { classifyDatabaseOperationFailure } from "@/server/services/databaseOperationFailure";
import { runOperationRequest } from "@/server/services/operationRequests";
import {
  finishWarehousePriceEdit,
  prepareWarehousePriceEdit,
  publishWarehousePriceUpdates,
} from "@/server/services/warehousePriceSync";

const resolveVariantKey = (variantId?: string | null) => variantId ?? "BASE";

export const upsertStorePrice = async (input: {
  storeId: string;
  productId: string;
  variantId?: string | null;
  priceKgs?: number;
  retailPriceKgs?: number | null;
  wholesalePriceKgs?: number | null;
  actorId: string;
  organizationId: string;
  requestId: string;
}) => {
  const retail = input.priceKgs !== undefined || input.retailPriceKgs !== undefined;
  const wholesale = input.wholesalePriceKgs !== undefined;
  const changesPrice = retail || wholesale;
  const variantKey = resolveVariantKey(input.variantId);
  const write = async (tx: Prisma.TransactionClient) => {
    const warehouseEdit = changesPrice
      ? await prepareWarehousePriceEdit(tx, {
          organizationId: input.organizationId,
          storeId: input.storeId,
          productId: input.productId,
        })
      : null;
    const store = await tx.store.findUnique({ where: { id: input.storeId } });
    if (!store || store.organizationId !== input.organizationId) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }
    const product = await tx.product.findUnique({ where: { id: input.productId } });
    if (!product || product.organizationId !== input.organizationId) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }

    if (input.variantId) {
      const variant = await tx.productVariant.findUnique({ where: { id: input.variantId } });
      if (!variant || variant.productId !== input.productId || !variant.isActive) {
        throw new AppError("variantNotFound", "NOT_FOUND", 404);
      }
    }
    await assignProductToStore(tx, {
      organizationId: input.organizationId,
      storeId: input.storeId,
      productId: input.productId,
      actorId: input.actorId,
    });

    const before = await tx.storePrice.findUnique({
      where: {
        organizationId_storeId_productId_variantKey: {
          organizationId: input.organizationId,
          storeId: input.storeId,
          productId: input.productId,
          variantKey,
        },
      },
    });

    const key = {
      organizationId: input.organizationId,
      storeId: input.storeId,
      productId: input.productId,
      variantKey,
    };
    const extraBefore = await tx.storePriceTypes.findUnique({
      where: { organizationId_storeId_productId_variantKey: key },
    });
    if (input.priceKgs !== undefined) {
      await tx.storePrice.upsert({
        where: { organizationId_storeId_productId_variantKey: key },
        create: {
          ...key,
          variantId: input.variantId,
          priceKgs: input.priceKgs,
          updatedById: input.actorId,
        },
        update: { priceKgs: input.priceKgs, updatedById: input.actorId },
      });
      await syncExistingRetailPrice(tx, {
        ...key,
        priceKgs: input.priceKgs,
        actorId: input.actorId,
      });
    }
    if (input.retailPriceKgs !== undefined || input.wholesalePriceKgs !== undefined) {
      await saveProductPriceTypes(tx, {
        ...input,
        prices: [
          {
            variantId: input.variantId ?? undefined,
            retailPriceKgs: input.retailPriceKgs,
            wholesalePriceKgs: input.wholesalePriceKgs,
          },
        ],
        audit: false,
        // Older settings clients may prepare or clear overrides before enabling
        // the feature. The full product editor has its own retail requirement.
        allowDisabled: true,
      });
    }
    const standard = await tx.storePrice.findUnique({
      where: { organizationId_storeId_productId_variantKey: key },
    });
    const extras = await tx.storePriceTypes.findUnique({
      where: { organizationId_storeId_productId_variantKey: key },
    });
    const price = {
      ...standard,
      ...key,
      id: standard?.id ?? extras?.id ?? product.id,
      priceKgs: standard?.priceKgs ?? null,
      retailPriceKgs: extras?.retailPriceKgs ?? null,
      wholesalePriceKgs: extras?.wholesalePriceKgs ?? null,
    };

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_PRICE_UPDATE",
      entity: "StorePrice",
      entityId: price.id,
      before: toJson({ standard: before, extras: extraBefore }),
      after: toJson(price),
      requestId: input.requestId,
    });

    const updatedStoreIds = warehouseEdit
      ? await finishWarehousePriceEdit(tx, warehouseEdit, {
          actorId: input.actorId,
          requestId: input.requestId,
          fields: [{ variantKey, retail: retail || undefined, wholesale: wholesale || undefined }],
        })
      : [];
    return { price, updatedStoreIds };
  };

  for (let attempt = 0; ; attempt++) {
    const committed = await prisma.$transaction(
      write,
      changesPrice ? { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 } : undefined,
    ).catch((error) => {
      const concurrent = changesPrice &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" ||
          (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code))));
      if (!concurrent) throw error;
      if (attempt >= 2) throw new AppError("productChangedElsewhere", "CONFLICT", 409);
      return null;
    });
    if (!committed) continue;
    await publishWarehousePriceUpdates(input.organizationId, committed.updatedStoreIds);
    return committed.price;
  }
};

export const bulkUpdateStorePrices = async (input: {
  storeId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  idempotencyKey?: string;
  filter?: {
    search?: string;
    category?: string;
    type?: "all" | "product" | "bundle";
    includeArchived?: boolean;
  };
  mode: "set" | "increasePct" | "increaseAbs";
  value: number;
}) => {
  const executeBulkUpdate = async (tx: Prisma.TransactionClient) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId } });
    if (!store || store.organizationId !== input.organizationId) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }

    const products = await tx.product.findMany({
      where: {
        organizationId: input.organizationId,
        ...productStoreAssignmentWhere(input.storeId),
        ...(input.filter?.includeArchived ? {} : { isDeleted: false }),
        ...(input.filter?.search
          ? {
              OR: [
                { name: { contains: input.filter.search, mode: "insensitive" } },
                { sku: { contains: input.filter.search, mode: "insensitive" } },
              ],
            }
          : {}),
        ...(input.filter?.category ? { category: input.filter.category } : {}),
        ...(input.filter?.type === "product"
          ? { isBundle: false }
          : input.filter?.type === "bundle"
            ? { isBundle: true }
            : {}),
      },
      select: { id: true, basePriceKgs: true },
      orderBy: { name: "asc" },
    });

    if (!products.length) {
      return {
        response: { updated: 0 },
        responseStatus: 200,
        resource: { type: "Store", id: input.storeId },
      };
    }

    const existingPrices = await tx.storePrice.findMany({
      where: {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId: { in: products.map((product) => product.id) },
        variantKey: "BASE",
      },
    });

    const priceMap = new Map(existingPrices.map((price) => [price.productId, price]));
    const organization = await tx.organization.findUniqueOrThrow({
      where: { id: input.organizationId },
      select: { retailWholesaleEnabled: true },
    });
    const extras = organization.retailWholesaleEnabled
      ? await tx.storePriceTypes.findMany({
          where: {
            organizationId: input.organizationId,
            storeId: input.storeId,
            productId: { in: products.map((product) => product.id) },
            variantKey: "BASE",
          },
        })
      : [];
    const extrasByProduct = new Map(extras.map((row) => [row.productId, row]));
    let updated = 0;

    for (const product of products) {
      const existing = priceMap.get(product.id);
      const basePrice = product.basePriceKgs ? Number(product.basePriceKgs) : 0;
      const extra = extrasByProduct.get(product.id);
      const current = resolveStoreSellingPrice({
        enabled: organization.retailWholesaleEnabled,
        mode: "RETAIL",
        standard: existing?.priceKgs != null ? Number(existing.priceKgs) : basePrice,
        retail: extra?.retailPriceKgs == null ? null : Number(extra.retailPriceKgs),
        wholesale: extra?.wholesalePriceKgs == null ? null : Number(extra.wholesalePriceKgs),
      }).price;
      let next = current;
      if (input.mode === "set") {
        next = input.value;
      } else if (input.mode === "increasePct") {
        next = current * (1 + input.value / 100);
      } else {
        next = current + input.value;
      }
      if (Number.isNaN(next) || !Number.isFinite(next)) {
        continue;
      }
      if (next < 0) {
        next = 0;
      }
      if (existing?.priceKgs != null && Number(existing.priceKgs) === next) {
        continue;
      }

      await tx.storePrice.upsert({
        where: {
          organizationId_storeId_productId_variantKey: {
            organizationId: input.organizationId,
            storeId: input.storeId,
            productId: product.id,
            variantKey: "BASE",
          },
        },
        update: {
          priceKgs: next,
          updatedById: input.actorId,
        },
        create: {
          organizationId: input.organizationId,
          storeId: input.storeId,
          productId: product.id,
          variantKey: "BASE",
          priceKgs: next,
          updatedById: input.actorId,
        },
      });
      await assignProductToStore(tx, {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId: product.id,
        actorId: input.actorId,
      });

      await syncExistingRetailPrice(tx, {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId: product.id,
        variantKey: "BASE",
        priceKgs: next,
        actorId: input.actorId,
      });
      updated += 1;
    }

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "STORE_PRICE_BULK_UPDATE",
      entity: "StorePrice",
      entityId: input.storeId,
      before: null,
      after: toJson({ mode: input.mode, value: input.value, updated }),
      requestId: input.requestId,
    });

    return {
      response: { updated },
      responseStatus: 200,
      resource: { type: "Store", id: input.storeId },
    };
  };
  const operation = await runOperationRequest<{ updated: number }>(
    {
      organizationId: input.organizationId,
      storeId: input.storeId,
      scope: "storePrices.bulkUpdate",
      principal: {
        type: OperationRequestPrincipalType.AUTHENTICATED_USER,
        id: input.actorId,
      },
      idempotencyKey: input.idempotencyKey ?? input.requestId,
      payload: {
        version: "storePrices.bulkUpdate.v1",
        value: toJson({
          storeId: input.storeId,
          filter: {
            search: input.filter?.search ?? null,
            category: input.filter?.category ?? null,
            type: input.filter?.type ?? "all",
            includeArchived: input.filter?.includeArchived ?? false,
          },
          mode: input.mode,
          value: input.value,
        }),
      },
      allowedResponsePaths: ["updated"],
      classifyFailure: (error) =>
        classifyDatabaseOperationFailure(error, "storePricesBulkUpdateFailed"),
    },
    executeBulkUpdate,
  );
  return operation.response;
};
