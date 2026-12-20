import { randomUUID } from "node:crypto";

import { Role, type User } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db/prisma";
import { getLogger } from "@/server/logging";
import { MMARKET_BASE_TEMPLATE_DEFINITIONS } from "@/server/services/mMarketCatalogFields";
import { previewDraftCatalog } from "@/server/services/mMarketDraftPreview";
import { MMarketSnapshotTooLargeError } from "@/server/services/mMarketPreparation";
import { mMarketRouter } from "@/server/trpc/routers/mMarket";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

const callerFor = (user: User) =>
  mMarketRouter.createCaller({
    prisma,
    user: {
      id: user.id,
      organizationId: user.organizationId!,
      email: user.email,
      role: user.role,
      isOrgOwner: user.isOrgOwner,
      isPlatformOwner: false,
    },
    requestId: randomUUID(),
    logger: getLogger("m-market-preparation-test"),
    impersonator: null,
    impersonationSessionId: null,
    ip: null,
  });

describeDb("MMarket catalog preparation", () => {
  beforeEach(resetDatabase);
  afterEach(() => vi.unstubAllGlobals());

  it("bounds exact bootstrap snapshots using active products and historical listings", async () => {
    const { org, store, product, baseUnit, adminUser } = await seedBase({ plan: "ENTERPRISE" });
    await prisma.mMarketBranchMapping.create({
      data: { orgId: org.id, storeId: store.id, mmarketBranchId: "11" },
    });
    const archived = await prisma.product.create({
      data: {
        organizationId: org.id,
        baseUnitId: baseUnit.id,
        unit: baseUnit.code,
        sku: "OLD-MARKET-SKU",
        name: "Previously listed product",
        isDeleted: true,
      },
    });
    await prisma.mMarketIncludedProduct.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        productId: archived.id,
        lastExportedAt: new Date(),
        sentSku: archived.sku,
        sentBranchId: "11",
      },
    });
    const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
    await expect(
      previewDraftCatalog(scope, false, true, true, true, undefined, 1),
    ).rejects.toBeInstanceOf(MMarketSnapshotTooLargeError);
    const bounded = await previewDraftCatalog(scope, false, true, true, true, undefined, 2);
    const original = await previewDraftCatalog(scope, false, true, true, true);
    expect(bounded.report).toEqual(original.report);
    expect(bounded.report.rows.map((row) => row.productId)).toContain(product.id);
    expect(bounded.report.unavailableSelections).toMatchObject([{ productId: archived.id }]);
  });

  it("checks unmapped stock, store restrictions, photos and prices without saving or contacting MMarket", async () => {
    const { org, store, product, baseUnit, adminUser, managerUser, staffUser } = await seedBase({
      plan: "ENTERPRISE",
    });
    await prisma.organization.update({
      where: { id: org.id },
      data: { retailWholesaleEnabled: true },
    });
    const [secondStore, unmappedStore] = await Promise.all([
      prisma.store.create({
        data: { organizationId: org.id, name: "Connected branch", code: "TST-2" },
      }),
      prisma.store.create({
        data: { organizationId: org.id, name: "Unmapped branch", code: "TST-3" },
      }),
    ]);
    await prisma.mMarketBranchMapping.createMany({
      data: [
        { orgId: org.id, storeId: store.id, mmarketBranchId: "11" },
        { orgId: org.id, storeId: secondStore.id, mmarketBranchId: "22" },
      ],
    });

    const description = "Компактный шаровый кран для холодной воды с присоединительной резьбой.";
    const category = "Запорная арматура";
    const productData = { organizationId: org.id, baseUnitId: baseUnit.id, unit: baseUnit.code };
    const [noPhotos, unmapped, inactive, variantsOnly, duplicate] = await Promise.all([
      prisma.product.create({
        data: {
          ...productData,
          sku: "NO-PHOTO",
          name: "Муфта без фото",
          photoUrl: "data:image/png;base64,AAAA",
        },
      }),
      prisma.product.create({
        data: { ...productData, sku: "UNMAPPED", name: "Товар без привязки" },
      }),
      prisma.product.create({
        data: { ...productData, sku: "INACTIVE", name: "Убрано из ассортимента" },
      }),
      prisma.product.create({
        data: { ...productData, sku: "VARIANT", name: "Труба с вариантами" },
      }),
      prisma.product.create({
        data: { ...productData, sku: "test-1", name: "Товар с повторным артикулом" },
      }),
    ]);
    await prisma.product.update({
      where: { id: product.id },
      data: {
        name: "Шаровый кран 20 мм",
        basePriceKgs: 121,
        category,
        description,
        photoUrl: "https://images.example.invalid/valve-1.jpg",
      },
    });
    await prisma.productBarcode.create({
      data: { organizationId: org.id, productId: product.id, value: "0012345678" },
    });
    await prisma.productImage.createMany({
      data: [
        {
          organizationId: org.id,
          productId: product.id,
          url: "https://images.example.invalid/valve-1.jpg#same",
          position: 0,
        },
      ],
    });
    await prisma.storeProduct.createMany({
      data: [
        { organizationId: org.id, productId: product.id, storeId: secondStore.id },
        { organizationId: org.id, productId: noPhotos.id, storeId: store.id },
        { organizationId: org.id, productId: unmapped.id, storeId: unmappedStore.id },
        { organizationId: org.id, productId: inactive.id, storeId: store.id, isActive: false },
        { organizationId: org.id, productId: variantsOnly.id, storeId: secondStore.id },
        { organizationId: org.id, productId: duplicate.id, storeId: secondStore.id },
      ],
    });
    const variant = await prisma.productVariant.create({
      data: { productId: variantsOnly.id, name: "20 мм", isActive: true, attributes: {} },
    });
    const specVariant = await prisma.productVariant.create({
      data: { productId: product.id, name: "Базовый", isActive: true, attributes: {} },
    });
    const stock = [
      { storeId: store.id, productId: product.id, onHand: 4 },
      { storeId: secondStore.id, productId: product.id, onHand: 6 },
      { storeId: store.id, productId: noPhotos.id, onHand: 2 },
      { storeId: unmappedStore.id, productId: unmapped.id, onHand: 5 },
      { storeId: store.id, productId: inactive.id, onHand: 7 },
      { storeId: secondStore.id, productId: duplicate.id, onHand: 1 },
      {
        storeId: secondStore.id,
        productId: variantsOnly.id,
        variantId: variant.id,
        variantKey: variant.id,
        onHand: 4,
      },
    ];
    await prisma.inventorySnapshot.createMany({
      data: stock.map((row) => ({ ...row, onOrder: 0, allowNegativeStock: false })),
    });
    await prisma.attributeDefinition.createMany({
      data: MMARKET_BASE_TEMPLATE_DEFINITIONS.map((definition) => ({
        ...definition,
        organizationId: org.id,
      })),
    });
    await prisma.categoryAttributeTemplate.createMany({
      data: MMARKET_BASE_TEMPLATE_DEFINITIONS.map((definition, order) => ({
        organizationId: org.id,
        category,
        attributeKey: definition.key,
        order,
      })),
    });
    await prisma.variantAttributeValue.createMany({
      data: MMARKET_BASE_TEMPLATE_DEFINITIONS.map((definition) => ({
        organizationId: org.id,
        productId: product.id,
        variantId: specVariant.id,
        key: definition.key,
        value: "Из каталога производителя",
      })),
    });
    await prisma.storePriceTypes.createMany({
      data: [
        { organizationId: org.id, storeId: store.id, productId: product.id, retailPriceKgs: 125 },
        {
          organizationId: org.id,
          storeId: secondStore.id,
          productId: product.id,
          wholesalePriceKgs: 80,
        },
      ],
    });

    const otherOrg = await prisma.organization.create({
      data: { name: "Other org", plan: "ENTERPRISE" },
    });
    const otherStore = await prisma.store.create({
      data: { organizationId: otherOrg.id, code: "OTHER", name: "Other org branch" },
    });
    await prisma.mMarketBranchMapping.create({
      data: { orgId: otherOrg.id, storeId: otherStore.id, mmarketBranchId: "33" },
    });
    const externalFetch = vi.fn(() => {
      throw new Error("Unexpected provider call");
    });
    vi.stubGlobal("fetch", externalFetch);

    const admin = callerFor(adminUser);
    const all = await admin.drafts.preview();
    expect(all.requiredPhotos).toBe(1);
    expect(all.stores.map(({ id }) => id)).toEqual(
      expect.arrayContaining([store.id, secondStore.id]),
    );
    expect(all.stores).toHaveLength(2);
    expect(all.rows).toHaveLength(4);
    const find = (id: string) => all.rows.find((row) => row.productId === id);
    expect(find(product.id)).toMatchObject({
      price: null,
      branchOffers: expect.arrayContaining([
        expect.objectContaining({ storeId: store.id, price: 125, quantity: 4 }),
        expect.objectContaining({ storeId: secondStore.id, price: 121, quantity: 6 }),
      ]),
      storeIds: expect.arrayContaining([store.id, secondStore.id]),
      barcodes: ["0012345678"],
      missingPhotos: 0,
      reasons: expect.arrayContaining(["priceConflict", "duplicateSku"]),
    });
    expect(find(noPhotos.id)).toMatchObject({
      missingPhotos: 1,
      reasons: expect.arrayContaining(["missingPhotos", "invalidPhotoLinks"]),
    });
    expect(find(variantsOnly.id)?.reasons).toContain("variantStock");
    expect(find(duplicate.id)?.reasons).toContain("duplicateSku");
    expect(find(inactive.id)).toBeUndefined();
    expect(find(unmapped.id)).toBeUndefined();

    const manager = callerFor(managerUser);
    const scoped = await manager.drafts.preview();
    expect(scoped.stores.map(({ id }) => id)).toEqual([store.id]);
    expect(scoped.rows.map(({ productId }) => productId)).toEqual(
      expect.arrayContaining([noPhotos.id, product.id]),
    );
    expect(scoped.rows).toHaveLength(2);
    expect(scoped.rows.find(({ productId }) => productId === product.id)?.reasons).toEqual([
      "absent",
    ]);
    await expect(callerFor(staffUser).drafts.preview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      callerFor({ ...managerUser, role: Role.CASHIER }).drafts.preview(),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await prisma.productImage.create({
      data: {
        organizationId: org.id,
        productId: product.id,
        url: "https://images.example.invalid/valve-3.webp",
        position: 2,
      },
    });
    const refreshed = await manager.drafts.preview();
    expect(refreshed.rows.find(({ productId }) => productId === product.id)?.reasons).toEqual([
      "absent",
    ]);
    expect(externalFetch).not.toHaveBeenCalled();
    expect(await prisma.mMarketIntegration.count()).toBe(0);
    expect(await prisma.mMarketIncludedProduct.count()).toBe(0);
    expect(await prisma.mMarketExportJob.count()).toBe(0);
  });

  it("distinguishes missing branch mappings from a connected branch with no available stock", async () => {
    const { org, store, adminUser } = await seedBase({ plan: "ENTERPRISE" });
    const caller = callerFor(adminUser);
    expect(await caller.drafts.preview()).toMatchObject({ stores: [], rows: [] });
    await prisma.mMarketBranchMapping.create({
      data: { orgId: org.id, storeId: store.id, mmarketBranchId: "11" },
    });
    expect(await caller.drafts.preview()).toMatchObject({ stores: [{ id: store.id }], rows: [] });
  });
});
