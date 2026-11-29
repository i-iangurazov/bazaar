import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { inventoryAssortmentRowKey, parseInventoryAssortmentRowKey } from "@/lib/inventoryAssortmentRowKey";
import { prisma } from "@/server/db/prisma";
import { postStockReceiving } from "@/server/services/inventory";
import { createProduct, type CreateProductInput } from "@/server/services/products";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

describeDb("store card totals and inventory rows", () => {
  beforeEach(resetDatabase);

  it("shows linked products in the stock overview and zeros only the selected destination rows", async () => {
    const fixture = await seedBase({ plan: "ENTERPRISE" });
    const organizationId = fixture.org.id;
    const sourceId = fixture.store.id;
    const actorId = fixture.adminUser.id;
    const caller = createTestCaller({ ...fixture.adminUser, organizationId });
    const { id: storeId } = await prisma.store.create({
      data: { organizationId, name: "Destination", code: "RET" },
    });
    const create = (
      input: Pick<CreateProductInput, "storeId" | "name" | "sku" | "initialOnHand" | "variants">,
    ) => createProduct({
      ...input,
      organizationId,
      actorId,
      requestId: randomUUID(),
      baseUnitId: fixture.baseUnit.id,
      basePriceKgs: 100,
    });
    const cap = await create({ storeId: sourceId, name: "Cap", sku: "CAP", initialOnHand: 9 });
    const shirt = await create({
      storeId: sourceId,
      name: "Shirt",
      sku: "SHIRT",
      variants: [
        { name: "S", sku: "SHIRT-S", attributes: { Size: "S" }, initialOnHand: 7 },
        { name: "M", sku: "SHIRT-M", attributes: { Size: "M" }, initialOnHand: 2 },
      ],
    });
    const mug = await create({ storeId, name: "Mug", sku: "MUG", initialOnHand: 12 });
    const sourceKey = `store:${sourceId}`;
    const { settings } = await caller.stores.catalogSettings({ storeId });
    if (!settings) throw new Error("Missing destination catalogue settings");
    const change = {
      ...settings,
      connections: [{ key: sourceKey, enabled: true, scope: "SELECTED" as const, productIds: [cap.id, shirt.id] }],
    };
    const { token } = await caller.stores.previewCatalogSettings(change);
    await caller.stores.saveCatalogSettings({ change, token, idempotencyKey: randomUUID() });
    await postStockReceiving({
      organizationId,
      actorId,
      storeId,
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
      lines: [{ productId: cap.id, quantity: 4, unitCost: 20 }],
    });
    const sourceState = async () => {
      const where = { storeId: sourceId };
      return {
        balances: await prisma.inventorySnapshot.findMany({ where, orderBy: { id: "asc" } }),
        movements: await prisma.stockMovement.findMany({ where, orderBy: { id: "asc" } }),
        lots: await prisma.stockLot.findMany({ where, orderBy: { id: "asc" } }),
      };
    };
    const sourceBefore = await sourceState();
    const destination = { storeId, includeAssortment: true };
    const overview = await caller.inventory.list(destination);
    expect(overview.total).toBe(4);
    expect(overview.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        product: expect.objectContaining({ id: mug.id }),
        snapshot: expect.objectContaining({ storeId, onHand: 12 }),
        isAssortmentPlaceholder: false,
      }),
      expect.objectContaining({
        product: expect.objectContaining({ id: cap.id }),
        snapshot: expect.objectContaining({ storeId, onHand: 4 }),
        isAssortmentPlaceholder: false,
      }),
    ]));
    const variants = await prisma.productVariant.findMany({ where: { productId: shirt.id } });
    const virtualIds = variants.map((variant) => inventoryAssortmentRowKey(shirt.id, variant.id));
    const sourceOnly = { ...destination, assortmentSourceKey: sourceKey };
    const selected = await caller.inventory.list(sourceOnly);
    expect(selected.total).toBe(3);
    const missing = selected.items.filter((row) => row.isAssortmentPlaceholder);
    expect(missing.map((row) => row.snapshot.id)).toEqual(expect.arrayContaining(virtualIds));
    expect(missing.map((row) => row.snapshot.onHand)).toEqual([0, 0]);
    expect(await caller.inventory.listIds({ ...sourceOnly, stockFilter: "outOfStock" }))
      .toEqual(expect.arrayContaining(virtualIds));
    const selection = await caller.inventory.listIds(sourceOnly);
    expect(selection).toHaveLength(3);
    expect(new Set(selection)).toEqual(new Set(selected.items.map((row) => row.snapshot.id)));
    expect(await caller.inventory.listIds({ ...sourceOnly, search: "Mug" })).toEqual([]);
    expect(await prisma.inventorySnapshot.count({ where: { storeId, productId: shirt.id } })).toBe(0);

    const snapshotIds = selection.filter((id) => !parseInventoryAssortmentRowKey(id));
    const assortmentRows = virtualIds.map((id) => parseInventoryAssortmentRowKey(id)!);
    const adjustment = {
      storeId,
      snapshotIds,
      assortmentRows,
      targetOnHand: 0,
      reason: "Recount destination only",
      idempotencyKey: randomUUID(),
    };
    const result = await caller.inventory.bulkSetOnHand(adjustment);
    expect(result).toEqual({ requestedCount: 3, updatedCount: 1, unchangedCount: 2, targetOnHand: 0 });
    expect(await caller.inventory.bulkSetOnHand(adjustment)).toEqual(result);
    const after = await caller.inventory.list(sourceOnly);
    expect(after.items.map((row) => row.snapshot.onHand)).toEqual([0, 0, 0]);
    expect(await prisma.inventorySnapshot.count({ where: { storeId, productId: shirt.id } })).toBe(0);
    expect(await prisma.inventorySnapshot.findUnique({
      where: { storeId_productId_variantKey: { storeId, productId: mug.id, variantKey: "BASE" } },
      select: { onHand: true },
    })).toEqual({ onHand: 12 });

    const [variant] = assortmentRows;
    const assignVariantStock = {
      ...adjustment,
      snapshotIds: [],
      assortmentRows: [variant],
      targetOnHand: 3,
      idempotencyKey: randomUUID(),
    };
    expect(await caller.inventory.bulkSetOnHand(assignVariantStock)).toMatchObject({ updatedCount: 1 });
    await expect(caller.inventory.bulkSetOnHand({
      ...assignVariantStock,
      targetOnHand: 0,
      idempotencyKey: randomUUID(),
    })).rejects.toMatchObject({ code: "CONFLICT", message: "inventoryStockConflict" });
    expect(await prisma.inventorySnapshot.findUnique({
      where: { storeId_productId_variantKey: { storeId, productId: shirt.id, variantKey: variant.variantId! } },
      select: { onHand: true },
    })).toEqual({ onHand: 3 });
    expect(await sourceState()).toEqual(sourceBefore);
  });

  it("counts available cards once and keeps warehouse rows and balances scoped to the shop", async () => {
    const fixture = await seedBase({ plan: "ENTERPRISE" });
    const source = fixture.store;
    const organizationId = fixture.org.id;
    const actorId = fixture.adminUser.id;
    const caller = createTestCaller({ ...fixture.adminUser, organizationId });
    const destination = await prisma.store.create({
      data: { organizationId, name: "Retail shop", code: "RETAIL" },
    });
    const storeId = destination.id;
    const sourceKey = `store:${source.id}`;
    const create = (
      input: Pick<CreateProductInput, "storeId" | "name" | "sku" | "initialOnHand" | "variants">,
    ) =>
      createProduct({
        ...input,
        organizationId,
        actorId,
        requestId: randomUUID(),
        baseUnitId: fixture.baseUnit.id,
        basePriceKgs: 100,
      });
    const cap = await create({ storeId: source.id, name: "Cap", sku: "CAP", initialOnHand: 9 });
    const belt = await create({ storeId: source.id, name: "Belt", sku: "BELT", initialOnHand: 7 });
    const shirt = await create({
      storeId,
      name: "Shirt",
      sku: "SHIRT",
      variants: [
        { name: "S", sku: "SHIRT-S", attributes: { Size: "S" }, initialOnHand: 0 },
        { name: "M", sku: "SHIRT-M", attributes: { Size: "M" }, initialOnHand: 2 },
      ],
    });
    const archived = await create({ storeId, name: "Archived mug", sku: "MUG" });

    const connectSelected = async (productIds: string[]) => {
      const { settings } = await caller.stores.catalogSettings({ storeId });
      if (!settings) throw new Error("Missing destination catalogue settings");
      const change = {
        ...settings,
        connections: [{ key: sourceKey, enabled: true, scope: "SELECTED" as const, productIds }],
      };
      const { token } = await caller.stores.previewCatalogSettings(change);
      await caller.stores.saveCatalogSettings({ change, token, idempotencyKey: randomUUID() });
    };
    const stockState = async (shopId: string) => {
      const where = { storeId: shopId };
      return {
        balances: await prisma.inventorySnapshot.findMany({ where, orderBy: { id: "asc" } }),
        movements: await prisma.stockMovement.findMany({ where, orderBy: { id: "asc" } }),
      };
    };
    const sourceStock = await stockState(source.id);

    await connectSelected([cap.id, belt.id]);
    const beforeMissingCardsRead = await stockState(storeId);
    const missing = await caller.inventory.cardsWithoutStockRows({ storeId });
    expect(missing).toMatchObject({ storeId, total: 2, items: [] });
    const missingQuery = { storeId, includeItems: true, pageSize: 10 } as const;
    const firstMissingPage = await caller.inventory.cardsWithoutStockRows(missingQuery);
    expect(firstMissingPage).toMatchObject({
      total: 2,
      page: 1,
      pageSize: 10,
      items: [
        { id: belt.id, name: "Belt", sku: "BELT" },
        { id: cap.id, name: "Cap", sku: "CAP" },
      ],
    });
    expect(
      await caller.inventory.cardsWithoutStockRows({ ...missingQuery, page: 2 }),
    ).toMatchObject({
      total: 2,
      page: 2,
      items: [],
    });
    expect(
      await caller.inventory.cardsWithoutStockRows({ ...missingQuery, search: "BELT" }),
    ).toMatchObject({
      total: 1,
      items: [{ id: belt.id }],
    });
    expect(await stockState(storeId)).toEqual(beforeMissingCardsRead);

    await postStockReceiving({
      organizationId,
      actorId,
      storeId,
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
      lines: [{ productId: belt.id, quantity: 2, unitCost: 20 }],
    });
    const missingAfterReceipt = await caller.inventory.cardsWithoutStockRows(missingQuery);
    expect(missingAfterReceipt.total).toBe(1);
    expect(missingAfterReceipt.items.map(({ id }) => id)).toEqual([cap.id]);
    expect(await stockState(source.id)).toEqual(sourceStock);
    await caller.products.archive({ productId: archived.id });

    const destinationStock = await stockState(storeId);

    await connectSelected([cap.id]);

    const { total, stores } = await caller.stores.catalogSettings({ storeId });
    expect(total).toBe(2);
    expect(stores.find((store) => store.id === storeId)?.availableCount).toBe(total);
    expect(await caller.products.listContext({ storeId })).toMatchObject({
      selectedStoreId: storeId,
      activeStoreCardCount: total,
    });
    const catalog = await caller.products.list({ storeId, pageSize: 1 });
    expect(catalog.total).toBe(total);
    expect(catalog.items).toHaveLength(1);
    expect(new Set((await caller.products.list({ storeId })).items.map(({ id }) => id))).toEqual(
      new Set([shirt.id, cap.id]),
    );

    const filtered = await caller.products.bootstrap({ storeId, search: "CAP" });
    expect(filtered.activeStoreCardCount).toBe(total);
    expect(filtered.list.total).toBe(1);
    expect(filtered.list.items.map(({ id }) => id)).toEqual([cap.id]);

    const withArchive = await caller.products.bootstrap({
      storeId,
      search: "MUG",
      includeArchived: true,
    });
    expect(withArchive.activeStoreCardCount).toBe(total);
    expect(withArchive.list.items.map(({ id }) => id)).toEqual([archived.id]);

    const inventory = await caller.inventory.list({ storeId });
    expect(inventory.total).toBe(4);
    expect(
      inventory.items.map(({ snapshot, product, inAssortment, isBaseVariantRow }) => ({
        id: product.id,
        variantId: snapshot.variantId,
        onHand: snapshot.onHand,
        inAssortment,
        isBaseVariantRow,
      })),
    ).toEqual(
      expect.arrayContaining([
        { id: shirt.id, variantId: null, onHand: 0, inAssortment: true, isBaseVariantRow: true },
        {
          id: shirt.id,
          variantId: expect.any(String),
          onHand: 0,
          inAssortment: true,
          isBaseVariantRow: false,
        },
        {
          id: shirt.id,
          variantId: expect.any(String),
          onHand: 2,
          inAssortment: true,
          isBaseVariantRow: false,
        },
        { id: belt.id, variantId: null, onHand: 2, inAssortment: false, isBaseVariantRow: false },
      ]),
    );
    const membership = new Map(
      inventory.items.map(({ snapshot, inAssortment }) => [snapshot.id, inAssortment]),
    );
    const advanced = await caller.inventory.list({ storeId, sortKey: "minStock" });
    expect(advanced.total).toBe(inventory.total);
    expect(
      new Map(advanced.items.map(({ snapshot, inAssortment }) => [snapshot.id, inAssortment])),
    ).toEqual(membership);
    await prisma.reorderPolicy.create({
      data: {
        storeId,
        productId: belt.id,
        minStock: 3,
        leadTimeDays: 2,
        reviewPeriodDays: 7,
        safetyStockDays: 0,
      },
    });
    for (const filter of [
      { stockFilter: "notInAssortment" },
      { stockFilter: "notInAssortment", sortKey: "minStock" },
      { stockFilter: "lowStock" },
    ] as const) {
      const filteredInventory = await caller.inventory.list({ storeId, ...filter });
      expect(filteredInventory.total).toBe(1);
      expect(filteredInventory.items).toHaveLength(1);
      expect(filteredInventory.items[0]).toMatchObject({
        product: { id: belt.id },
        snapshot: { onHand: 2 },
        inAssortment: false,
      });
    }
    expect(await stockState(storeId)).toEqual(destinationStock);

    const preview = await caller.inventory.previewStoreStockReset({ storeId });
    expect(preview.nonZeroCount).toBe(2);
    const reset = await caller.inventory.resetStoreStock({
      storeId,
      previewToken: preview.previewToken,
      reason: "Recount retail opening balances",
      idempotencyKey: randomUUID(),
    });
    expect(reset.updatedCount).toBe(2);
    const afterReset = await stockState(storeId);
    expect(afterReset.balances.map(({ onHand }) => onHand)).toEqual(
      destinationStock.balances.map(() => 0),
    );
    expect(await stockState(source.id)).toEqual(sourceStock);
    expect((await caller.products.listContext({ storeId })).activeStoreCardCount).toBe(total);
    expect((await caller.stores.catalogSettings({ storeId })).total).toBe(total);
  });
});
